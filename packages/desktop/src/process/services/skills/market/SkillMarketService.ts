/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  LocalSkillInfo,
  SkillDisplayMetadata,
  SkillMarketCategory,
  SkillMarketDetail,
  SkillMarketDetailRequest,
  SkillMarketDownload,
  SkillMarketEvaluation,
  SkillMarketFile,
  SkillMarketFileContent,
  SkillMarketFileRequest,
  SkillMarketFilesRequest,
  SkillMarketInstallRequest,
  SkillMarketItem,
  SkillMarketLocalState,
  SkillMarketOperation,
  SkillMarketOperationRequest,
  SkillMarketPage,
  SkillMarketPhase,
  SkillMarketQuery,
  SkillMarketRef,
  SkillMarketVersion,
} from '@/common/types/agent/skillMarket';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { marketError, SkillMarketError } from './errors';
import { MarketStore, type MarketReceipt, type StoredOperation } from './marketStore';
import { extractSkillPackage, verifyInstalledSkill, verifySkillPackage, type PackageLimits } from './packageSecurity';
import { SkillHubClient, skillCoordinate, validateRef, validateQuery, validateFilesRequest } from './skillHubClient';

export type MarketAccountContext = {
  scope: string;
  generation: string;
  assertCurrent: () => void | Promise<void>;
  request: <T>(method: 'GET' | 'POST' | 'DELETE', apiPath: string, body?: unknown) => Promise<T>;
};
export type SkillMarketServiceOptions = {
  dataDir: string;
  captureContext: () => Promise<MarketAccountContext>;
  fetchPublic?: typeof fetch;
};
type PublicCache<T> = { value: T; updatedAt: number };
type RunningOperation = { scope: string; operation: StoredOperation };
const DISPLAY_METADATA_VERSION = 1;
const TERMINAL_PHASES = new Set<SkillMarketPhase>([
  'succeeded',
  'failed',
  'cancelled',
  'interrupted',
  'registration_pending',
]);
const validateOperation = (request: SkillMarketOperationRequest): void => {
  if (
    !request ||
    typeof request.operationId !== 'string' ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(request.operationId)
  )
    throw new SkillMarketError('SKILL_MARKET_INVALID_REQUEST');
};

/** Desktop-owned marketplace orchestration; all Core mutations use an injected, identity-bound transport. */
export class SkillMarketService {
  private readonly client: SkillHubClient;
  private readonly store: MarketStore;
  private readonly running = new Map<string, RunningOperation>();
  private readonly initialized = new Map<string, Promise<void>>();
  private readonly queues = new Map<string, Promise<void>>();
  private writeQueue: Promise<void> = Promise.resolve();
  private categoriesCache?: PublicCache<SkillMarketCategory[]>;
  private readonly pageCache = new Map<string, PublicCache<SkillMarketPage>>();
  private readonly detailCache = new Map<string, PublicCache<SkillMarketDetail>>();
  private readonly metadataRequests = new Map<string, Promise<Record<string, SkillDisplayMetadata>>>();

  constructor(private readonly options: SkillMarketServiceOptions) {
    this.client = new SkillHubClient(options.fetchPublic);
    this.store = new MarketStore(options.dataDir);
  }

  async categories(): Promise<SkillMarketCategory[]> {
    if (this.categoriesCache && Date.now() - this.categoriesCache.updatedAt < 3_600_000)
      return structuredClone(this.categoriesCache.value);
    try {
      const value = await this.client.categories();
      this.categoriesCache = { value, updatedAt: Date.now() };
      return structuredClone(value);
    } catch (error) {
      if (this.categoriesCache) return structuredClone(this.categoriesCache.value);
      throw error;
    }
  }

  async list(query: SkillMarketQuery): Promise<SkillMarketPage> {
    validateQuery(query);
    const key = JSON.stringify(query);
    const cached = this.pageCache.get(key);
    let page: SkillMarketPage;
    if (cached && Date.now() - cached.updatedAt < 60_000) page = structuredClone(cached.value);
    else {
      try {
        page = await this.client.list(query);
        if (!page.isStale) this.pageCache.set(key, { value: structuredClone(page), updatedAt: Date.now() });
        if (this.pageCache.size > 64) this.pageCache.delete(this.pageCache.keys().next().value as string);
      } catch (error) {
        if (!cached || Date.now() - cached.updatedAt > 86_400_000) throw error;
        page = { ...structuredClone(cached.value), isStale: true };
      }
    }
    const context = await this.context();
    const locals = await this.localSkills(context);
    const data = await this.store.read(context.scope);
    for (const item of page.items)
      item.installation = await this.installation(item, data.receipts[item.coordinate], locals, data.operations);
    await context.assertCurrent();
    return page;
  }

  async detail(request: SkillMarketDetailRequest): Promise<SkillMarketDetail> {
    validateRef(request);
    if (request.language !== undefined && (typeof request.language !== 'string' || request.language.length > 32))
      throw new SkillMarketError('SKILL_MARKET_INVALID_REQUEST');
    const key = `${skillCoordinate(request)}:${request.language ?? ''}`;
    const cached = this.detailCache.get(key);
    let detail: SkillMarketDetail;
    if (cached && Date.now() - cached.updatedAt < 300_000) detail = structuredClone(cached.value);
    else {
      detail = await this.client.detail(request);
      if (detail.readme) this.detailCache.set(key, { value: structuredClone(detail), updatedAt: Date.now() });
      else this.detailCache.delete(key);
      if (this.detailCache.size > 32) this.detailCache.delete(this.detailCache.keys().next().value as string);
    }
    const context = await this.context();
    const data = await this.store.read(context.scope);
    detail.installation = await this.installation(
      detail,
      data.receipts[detail.coordinate],
      await this.localSkills(context),
      data.operations
    );
    await context.assertCurrent();
    return detail;
  }

  async files(request: SkillMarketFilesRequest): Promise<SkillMarketFile[]> {
    validateFilesRequest(request);
    return this.client.manifest(request, request.version);
  }

  async file(request: SkillMarketFileRequest): Promise<SkillMarketFileContent> {
    return this.client.file(request);
  }

  async download(request: SkillMarketFilesRequest): Promise<SkillMarketDownload> {
    validateFilesRequest(request);
    const context = await this.context();
    const stagingRoot = path.join(this.options.dataDir, 'staging');
    await fs.mkdir(stagingRoot, { recursive: true });
    const staging = await fs.mkdtemp(path.join(stagingRoot, 'download-'));
    const archive = path.join(staging, 'package.zip');
    try {
      await this.client.download(request, request.version, archive, () => undefined);
      await context.assertCurrent();
      const content = await fs.readFile(archive, 'base64');
      if (!content) throw new SkillMarketError('SKILL_MARKET_INVALID_PACKAGE');
      await context.assertCurrent();
      const version = request.version.replace(/[^a-zA-Z0-9._-]/g, '_');
      return { fileName: `${request.slug}-${version}.zip`, content };
    } finally {
      await fs.unlink(archive).catch((): void => undefined);
      await fs.rmdir(staging).catch((): void => undefined);
    }
  }

  async versions(ref: SkillMarketRef): Promise<SkillMarketVersion[]> {
    return this.client.versions(ref);
  }

  async evaluation(ref: SkillMarketRef): Promise<SkillMarketEvaluation | null> {
    return this.client.evaluation(ref);
  }

  /** Return display metadata only for receipts that still match the current account's installed files. */
  async localMetadata(): Promise<Record<string, SkillDisplayMetadata>> {
    const context = await this.context();
    let pending = this.metadataRequests.get(context.scope);
    if (!pending) {
      pending = this.installedDisplayMetadata(context);
      this.metadataRequests.set(context.scope, pending);
    }
    try {
      const metadata = await pending;
      await context.assertCurrent();
      return metadata;
    } finally {
      if (this.metadataRequests.get(context.scope) === pending) this.metadataRequests.delete(context.scope);
    }
  }

  private async installedDisplayMetadata(context: MarketAccountContext): Promise<Record<string, SkillDisplayMetadata>> {
    const locals = await this.localSkills(context);
    const data = await this.store.read(context.scope);
    const missing: MarketReceipt[] = [];
    for (const receipt of Object.values(data.receipts)) {
      const staleIcon = receipt.iconUrl === null && receipt.displayMetadataVersion !== DISPLAY_METADATA_VERSION;
      if (receipt.invalidated || (!staleIcon && receipt.displayName !== undefined && receipt.iconUrl !== undefined))
        continue;
      if (!staleIcon && Date.now() - (receipt.metadataAttemptedAt ?? 0) < 900_000) continue;
      const local = locals.find((skill) => skill.name === receipt.localSkillName && skill.source === 'custom');
      if (local && (await verifyInstalledSkill(local.location, receipt.files))) missing.push(receipt);
    }
    // Backfill four at a time within one short network budget; failures are retried after fifteen minutes.
    const signal = AbortSignal.timeout(3000);
    for (let start = 0; start < missing.length && !signal.aborted; start += 4) {
      await Promise.all(
        missing.slice(start, start + 4).map(async (receipt) => {
          const metadata = await this.displayMetadata(receipt, signal);
          await context.assertCurrent();
          await this.store.update(context.scope, (draft) => {
            const current = draft.receipts[receipt.coordinate];
            if (current?.operationId === receipt.operationId && !current.invalidated) Object.assign(current, metadata);
          });
        })
      );
    }
    await context.assertCurrent();
    const current = await this.store.read(context.scope);
    const metadata = new Map<string, SkillDisplayMetadata>();
    for (const receipt of Object.values(current.receipts)) {
      if (receipt.invalidated || !receipt.displayName) continue;
      const local = locals.find((skill) => skill.name === receipt.localSkillName && skill.source === 'custom');
      if (!local || !(await verifyInstalledSkill(local.location, receipt.files))) continue;
      metadata.set(receipt.localSkillName, { displayName: receipt.displayName, iconUrl: receipt.iconUrl ?? null });
    }
    await context.assertCurrent();
    return Object.fromEntries(metadata);
  }

  private async displayMetadata(
    ref: SkillMarketRef,
    signal = AbortSignal.timeout(3000)
  ): Promise<SkillDisplayMetadata & { metadataAttemptedAt: number; displayMetadataVersion: number }> {
    const metadataAttemptedAt = Date.now();
    const displayMetadataVersion = DISPLAY_METADATA_VERSION;
    try {
      const coordinate = skillCoordinate(ref);
      const cached = [...this.detailCache.values()].find(
        (entry) => entry.value.coordinate === coordinate && Date.now() - entry.updatedAt < 300_000
      );
      const item = cached?.value ?? (await this.client.item(ref, signal));
      const displayName = Array.from(item.name.trim()).slice(0, 200).join('');
      const iconUrl = item.iconUrl
        ? await this.client.iconData(item.iconUrl, signal).catch((): undefined => undefined)
        : null;
      return { displayName, iconUrl, metadataAttemptedAt, displayMetadataVersion };
    } catch {
      return { iconUrl: undefined, metadataAttemptedAt, displayMetadataVersion };
    }
  }

  async install(request: SkillMarketInstallRequest): Promise<SkillMarketOperation> {
    validateRef(request);
    if (
      typeof request.expectedVersion !== 'string' ||
      !request.expectedVersion ||
      request.expectedVersion.length > 100 ||
      [...request.expectedVersion].some((character) => character.charCodeAt(0) < 32) ||
      typeof request.requestId !== 'string' ||
      !/^[a-zA-Z0-9_-]{8,128}$/.test(request.requestId)
    )
      throw new SkillMarketError('SKILL_MARKET_INVALID_REQUEST');
    const context = await this.context();
    return this.serialMutation(async () => {
      await context.assertCurrent();
      const coordinate = skillCoordinate(request);
      const data = await this.store.read(context.scope);
      const existing = Object.values(data.operations).find(
        (operation) =>
          operation.requestId === request.requestId ||
          (operation.coordinate === coordinate && !TERMINAL_PHASES.has(operation.phase))
      );
      if (existing) {
        if (existing.coordinate !== coordinate || existing.version !== request.expectedVersion)
          throw new SkillMarketError('SKILL_MARKET_INVALID_REQUEST');
        return this.publicOperation(existing);
      }
      const receipt = data.receipts[coordinate];
      if (receipt) {
        const state = await this.installation(
          { coordinate, slug: request.slug } as SkillMarketItem,
          receipt,
          await this.localSkills(context),
          data.operations
        );
        if (state.state === 'installed') {
          const completed: StoredOperation = {
            ...request,
            coordinate,
            version: receipt.version,
            phase: 'succeeded',
            localSkillName: receipt.localSkillName,
            operationId: randomUUID(),
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
          await this.store.update(context.scope, (draft) => {
            draft.operations[completed.operationId] = completed;
          });
          return this.publicOperation(completed);
        }
        if (state.state === 'modified' || state.state === 'registration_pending')
          throw new SkillMarketError('SKILL_MARKET_NAME_CONFLICT', { localSkillName: receipt.localSkillName });
      }
      const operation: StoredOperation = {
        ...request,
        coordinate,
        version: request.expectedVersion,
        operationId: randomUUID(),
        phase: 'queued',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      await this.store.update(context.scope, (draft) => {
        draft.operations[operation.operationId] = operation;
      });
      this.running.set(operation.operationId, { scope: context.scope, operation });
      const previous = this.queues.get(context.scope) ?? Promise.resolve();
      const next = previous.catch((): void => undefined).then(() => this.runInstall(context, operation));
      this.queues.set(context.scope, next);
      void next.finally(() => {
        if (this.queues.get(context.scope) === next) this.queues.delete(context.scope);
      });
      return this.publicOperation(operation);
    });
  }

  async status(request: SkillMarketOperationRequest): Promise<SkillMarketOperation> {
    validateOperation(request);
    const context = await this.context();
    const running = this.running.get(request.operationId);
    if (running?.scope === context.scope) {
      await context.assertCurrent();
      return this.publicOperation(running.operation);
    }
    const operation = (await this.store.read(context.scope)).operations[request.operationId];
    if (!operation) throw new SkillMarketError('SKILL_MARKET_NOT_FOUND');
    await context.assertCurrent();
    return this.publicOperation(operation);
  }

  async active(): Promise<SkillMarketOperation[]> {
    const context = await this.context();
    const data = await this.store.read(context.scope);
    const operations = new Map(Object.values(data.operations).map((operation) => [operation.operationId, operation]));
    for (const item of this.running.values())
      if (item.scope === context.scope) operations.set(item.operation.operationId, item.operation);
    await context.assertCurrent();
    return [...operations.values()]
      .filter((operation) => !TERMINAL_PHASES.has(operation.phase) || operation.phase === 'registration_pending')
      .map((operation) => this.publicOperation(operation));
  }

  async recover(request: SkillMarketOperationRequest): Promise<SkillMarketOperation> {
    validateOperation(request);
    const context = await this.context();
    return this.serialMutation(async () => {
      await context.assertCurrent();
      const operation =
        this.running.get(request.operationId)?.scope === context.scope
          ? this.running.get(request.operationId)?.operation
          : (await this.store.read(context.scope)).operations[request.operationId];
      if (
        !operation ||
        operation.phase !== 'registration_pending' ||
        !operation.localSkillName ||
        !operation.files?.length ||
        !operation.packageSha256
      )
        throw new SkillMarketError('SKILL_MARKET_NOT_FOUND');
      const local = (await this.localSkills(context)).find((skill) => skill.name === operation.localSkillName);
      if (!local || !(await verifyInstalledSkill(local.location, operation.files)))
        throw new SkillMarketError('SKILL_MARKET_INTEGRITY_MISMATCH');
      await this.register(context, operation);
      return this.publicOperation(operation);
    });
  }

  async withSkillMutation<T>(action: (context: MarketAccountContext) => Promise<T>): Promise<T> {
    const context = await this.context();
    return this.serialMutation(async () => {
      await context.assertCurrent();
      return action(context);
    });
  }

  async invalidateLocalSkill(name: string, context?: MarketAccountContext): Promise<void> {
    const owner = context ?? (await this.context());
    await owner.assertCurrent();
    await this.store.update(owner.scope, (data) => {
      for (const receipt of Object.values(data.receipts))
        if (receipt.localSkillName === name) receipt.invalidated = true;
    });
  }

  private async context(): Promise<MarketAccountContext> {
    const context = await this.options.captureContext();
    await context.assertCurrent();
    if (!context.scope || !context.generation) throw new SkillMarketError('SKILL_MARKET_BACKEND_UNAVAILABLE');
    let initialized = this.initialized.get(context.scope);
    if (!initialized) {
      initialized = this.store.update(context.scope, (data) => {
        for (const operation of Object.values(data.operations)) {
          if (TERMINAL_PHASES.has(operation.phase)) continue;
          operation.phase =
            ['importing', 'registering'].includes(operation.phase) && operation.files?.length
              ? 'registration_pending'
              : 'interrupted';
          operation.updatedAt = Date.now();
        }
      });
      this.initialized.set(context.scope, initialized);
    }
    try {
      await initialized;
    } catch (error) {
      this.initialized.delete(context.scope);
      throw error;
    }
    return context;
  }

  private async localSkills(context: MarketAccountContext): Promise<LocalSkillInfo[]> {
    await context.assertCurrent();
    try {
      const response = await context.request<LocalSkillInfo[]>('GET', '/api/skills');
      if (!Array.isArray(response)) throw new Error('Invalid local skill list');
      return response;
    } catch (error) {
      if (error instanceof SkillMarketError) throw error;
      throw new SkillMarketError('SKILL_MARKET_BACKEND_UNAVAILABLE', undefined, true);
    }
  }

  private async installation(
    item: Pick<SkillMarketItem, 'coordinate' | 'slug'>,
    receipt: MarketReceipt | undefined,
    locals: LocalSkillInfo[],
    operations: Record<string, StoredOperation>
  ): Promise<SkillMarketLocalState> {
    const pending =
      Object.values(operations).find(
        (operation) => operation.coordinate === item.coordinate && operation.phase === 'registration_pending'
      ) ??
      [...this.running.values()].find(
        (entry) =>
          entry.operation.coordinate === item.coordinate &&
          entry.operation.phase === 'registration_pending' &&
          operations[entry.operation.operationId]
      )?.operation;
    if (pending)
      return {
        state: 'registration_pending',
        localSkillName: pending.localSkillName,
        installedVersion: pending.version,
      };
    if (receipt) {
      const local = locals.find((skill) => skill.name === receipt.localSkillName);
      if (!local) return { state: 'not_installed' };
      const verified = !receipt.invalidated && (await verifyInstalledSkill(local.location, receipt.files));
      return {
        state: verified ? 'installed' : 'modified',
        localSkillName: receipt.localSkillName,
        installedVersion: receipt.version,
      };
    }
    const matching = locals.find((skill) => skill.name.toLowerCase() === item.slug.toLowerCase());
    return matching ? { state: 'conflict', localSkillName: matching.name } : { state: 'not_installed' };
  }

  private publicOperation(operation: StoredOperation): SkillMarketOperation {
    return {
      operationId: operation.operationId,
      coordinate: operation.coordinate,
      version: operation.version,
      phase: operation.phase,
      progress: operation.progress,
      error: operation.error,
      localSkillName: operation.localSkillName,
      createdAt: operation.createdAt,
      updatedAt: operation.updatedAt,
    };
  }

  private serialMutation<T>(action: () => Promise<T>): Promise<T> {
    const result = this.writeQueue.catch((): void => undefined).then(action);
    this.writeQueue = result.then(
      (): void => undefined,
      (): void => undefined
    );
    return result;
  }

  private async phase(
    context: MarketAccountContext,
    operation: StoredOperation,
    phase: SkillMarketPhase
  ): Promise<void> {
    operation.phase = phase;
    operation.updatedAt = Date.now();
    await this.store.update(context.scope, (data) => {
      data.operations[operation.operationId] = structuredClone(operation);
    });
  }

  private async register(context: MarketAccountContext, operation: StoredOperation): Promise<void> {
    await context.assertCurrent();
    const receipt: MarketReceipt = {
      namespace: operation.namespace,
      slug: operation.slug,
      coordinate: operation.coordinate,
      version: operation.version,
      localSkillName: operation.localSkillName ?? '',
      packageSha256: operation.packageSha256 ?? '',
      files: operation.files ?? [],
      operationId: operation.operationId,
      installedAt: Date.now(),
      displayName: operation.displayName,
      iconUrl: operation.iconUrl,
      metadataAttemptedAt: operation.metadataAttemptedAt,
      displayMetadataVersion: operation.displayMetadataVersion,
    };
    const completed: StoredOperation = { ...operation, phase: 'succeeded', error: undefined, updatedAt: Date.now() };
    await this.store.update(context.scope, (data) => {
      data.receipts[operation.coordinate] = receipt;
      data.operations[operation.operationId] = structuredClone(completed);
    });
    Object.assign(operation, completed);
  }

  private async runInstall(context: MarketAccountContext, operation: StoredOperation): Promise<void> {
    let staging: string | undefined;
    let importStarted = false;
    try {
      await context.assertCurrent();
      Object.assign(operation, await this.displayMetadata(operation));
      await context.assertCurrent();
      await fs.mkdir(path.join(this.options.dataDir, 'staging'), { recursive: true });
      staging = await fs.mkdtemp(path.join(this.options.dataDir, 'staging', 'install-'));
      await this.phase(context, operation, 'downloading');
      const manifest = await this.client.manifest(operation, operation.version);
      operation.packageSha256 = await this.client.download(
        operation,
        operation.version,
        path.join(staging, 'package.zip'),
        (progress) => {
          operation.progress = progress;
        }
      );
      await context.assertCurrent();
      await this.phase(context, operation, 'validating');
      const limits = await context.request<{ max_file_bytes: number; max_total_bytes: number }>(
        'GET',
        '/api/skills/import-limits'
      );
      if (!(limits.max_file_bytes > 0 && limits.max_total_bytes > 0))
        throw new SkillMarketError('SKILL_MARKET_BACKEND_UNAVAILABLE');
      const packageLimits: PackageLimits = {
        maxFileBytes: Math.min(limits.max_file_bytes, 50 * 1024 * 1024),
        maxTotalBytes: Math.min(limits.max_total_bytes, 200 * 1024 * 1024),
      };
      const extracted = await extractSkillPackage(
        path.join(staging, 'package.zip'),
        path.join(staging, 'content'),
        packageLimits
      );
      const readmePath = extracted.find((file) => path.posix.basename(file.path).toLowerCase() === 'skill.md')?.path;
      const metadataPath = readmePath ? path.posix.join(path.posix.dirname(readmePath), '_meta.json') : undefined;
      const metadataFile = extracted.find((file) => file.path === metadataPath);
      const metadataContent = metadataFile
        ? await fs.readFile(path.join(staging, 'content', metadataFile.path), 'utf8')
        : undefined;
      const checked = verifySkillPackage(
        extracted,
        manifest,
        metadataContent === undefined
          ? undefined
          : { content: metadataContent, slug: operation.slug, version: operation.version }
      );
      operation.files = checked.files;
      const skillRoot = path.join(staging, 'content', checked.prefix);
      if (metadataContent !== undefined) {
        let metadata: unknown;
        try {
          metadata = JSON.parse(metadataContent);
        } catch {
          throw new SkillMarketError('SKILL_MARKET_INVALID_PACKAGE');
        }
        if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata))
          throw new SkillMarketError('SKILL_MARKET_INVALID_PACKAGE');
        if ('version' in metadata && metadata.version !== operation.version)
          throw new SkillMarketError('SKILL_MARKET_INTEGRITY_MISMATCH');
      }
      const info = await context.request<{ name: string }>('POST', '/api/skills/info', { skill_path: skillRoot });
      if (
        !info.name ||
        info.name.length > 200 ||
        /[\\/]/.test(info.name) ||
        [...info.name].some((character) => character.charCodeAt(0) < 32) ||
        info.name === '.' ||
        info.name === '..'
      )
        throw new SkillMarketError('SKILL_MARKET_INVALID_PACKAGE');
      operation.localSkillName = info.name;
      await this.serialMutation(async () => {
        await context.assertCurrent();
        const locals = await this.localSkills(context);
        const conflict = locals.find((skill) => skill.name.toLowerCase() === info.name.toLowerCase());
        if (conflict) throw new SkillMarketError('SKILL_MARKET_NAME_CONFLICT', { localSkillName: conflict.name });
        await this.phase(context, operation, 'importing');
        await context.assertCurrent();
        importStarted = true;
        const imported = await context.request<{ skill_name: string; skill_names?: string[]; failed?: unknown[] }>(
          'POST',
          '/api/skills/import',
          { skill_path: skillRoot }
        );
        if (
          imported.skill_name !== info.name ||
          imported.failed?.length ||
          (imported.skill_names && (imported.skill_names.length !== 1 || imported.skill_names[0] !== info.name))
        )
          throw new SkillMarketError('SKILL_MARKET_IMPORT_FAILED');
        await this.phase(context, operation, 'registering');
        const local = (await this.localSkills(context)).find((skill) => skill.name === info.name);
        if (!local || !(await verifyInstalledSkill(local.location, checked.files)))
          throw new SkillMarketError('SKILL_MARKET_INTEGRITY_MISMATCH');
        await this.register(context, operation);
      });
    } catch (error) {
      const failure =
        error instanceof SkillMarketError
          ? error
          : importStarted
            ? new SkillMarketError('SKILL_MARKET_IMPORT_FAILED', undefined, true)
            : marketError(error);
      operation.error = {
        code: importStarted ? 'SKILL_MARKET_REGISTRATION_PENDING' : failure.code,
        retryable: failure.retryable,
        details: failure.details,
      };
      const phase = importStarted
        ? 'registration_pending'
        : failure.code === 'SKILL_MARKET_IDENTITY_CHANGED'
          ? 'cancelled'
          : 'failed';
      await this.phase(context, operation, phase).catch(() => {
        operation.phase = phase;
      });
    } finally {
      if (staging) await fs.rm(staging, { recursive: true, force: true }).catch((): void => undefined);
      if (this.running.size > 128) {
        for (const [id, running] of this.running) {
          if (this.running.size <= 128) break;
          if (TERMINAL_PHASES.has(running.operation.phase) && running.operation.phase !== 'registration_pending')
            this.running.delete(id);
        }
      }
    }
  }
}

export function createSkillMarketService(options: SkillMarketServiceOptions): SkillMarketService {
  return new SkillMarketService(options);
}
