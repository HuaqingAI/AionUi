/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Platform-agnostic application bridge handlers.
 * Safe to use in both Electron and WebUI server mode.
 * Electron-only handlers (restart, devtools, zoom, CDP) remain in applicationBridge.ts.
 */
import os from 'os';
import path from 'path';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { RemoteAuthControllerOptions } from '@aionui/web-host';
import { ipcBridge } from '@/common';
import { createSkillFileService } from '@process/services/skills';
import { assertSkillImportAllowed } from '@process/services/skills/skillImportGuard';
import { getSystemDir, ProcessEnv } from '@process/utils/initStorage';
import { copyDirectoryRecursively, getConfigPath, getDataPath, resolveCliSafePath } from '@process/utils';
import { BackendHttpError, isBackendHttpError } from '@/common/adapter/httpBridge';
import { deleteSkillAndDetachAssistants } from '@/common/adapter/ipcBridge';
import { connectorService } from '@process/services/connectors';
import type { ConnectorCredentialsUpdateRequest, ConnectorInstallRequest } from '@/common/types/agent/connector';
import type {
  SkillDisplayMetadata,
  SkillImportResult,
  SkillMarketDetailRequest,
  SkillMarketFileRequest,
  SkillMarketFilesRequest,
  SkillMarketInstallRequest,
  SkillMarketOperationRequest,
  SkillMarketQuery,
  SkillMarketRef,
  SkillMarketResult,
  SkillMutationResult,
} from '@/common/types/agent/skillMarket';
import type { CoreRequestContext } from '@process/services/hth/coreIdentityService';
import { createSkillMarketService, SkillMarketError, toSkillMarketError } from '@process/services/skills/market';

type RemoteSkillMarketHandler = NonNullable<RemoteAuthControllerOptions['skillMarket']>;
type RemoteConnectorHandler = NonNullable<RemoteAuthControllerOptions['connectors']>;

const REMOTE_SKILL_MARKET_FIELDS: Record<Parameters<RemoteSkillMarketHandler>[0], readonly string[]> = {
  capabilities: [],
  categories: [],
  list: ['page', 'pageSize', 'keyword', 'category', 'sort'],
  detail: ['namespace', 'slug', 'language'],
  files: ['namespace', 'slug', 'version'],
  download: ['namespace', 'slug', 'version'],
  file: ['namespace', 'slug', 'version', 'path'],
  versions: ['namespace', 'slug'],
  evaluation: ['namespace', 'slug'],
  install: ['namespace', 'slug', 'expectedVersion', 'requestId'],
  status: ['operationId'],
  active: [],
  recover: ['operationId'],
  'import-local': ['skill_path'],
  'delete-local': ['skill_name'],
};

/** Register desktop marketplace providers against the existing, account-bound Core transport. */
export function initSkillMarketBridge(options: {
  dataDir: string;
  captureContext: () => Promise<CoreRequestContext>;
}): {
  localMetadata: () => Promise<SkillMarketResult<Record<string, SkillDisplayMetadata>>>;
  remoteRequest: RemoteSkillMarketHandler;
} {
  const remoteRequests = new AsyncLocalStorage<Parameters<RemoteSkillMarketHandler>[2]>();
  const service = createSkillMarketService({
    dataDir: options.dataDir,
    captureContext: async () => {
      const remote = remoteRequests.getStore();
      await remote?.assertActive();
      let bound: CoreRequestContext;
      try {
        bound = await options.captureContext();
      } catch {
        throw new SkillMarketError('SKILL_MARKET_BACKEND_UNAVAILABLE', undefined, true);
      }
      const assertCurrent = async () => {
        try {
          bound.assertCurrent();
          if (remote && bound.scope !== remote.identity.id) throw new Error('Remote account changed');
          await remote?.assertActive();
          bound.assertCurrent();
        } catch {
          throw new SkillMarketError('SKILL_MARKET_IDENTITY_CHANGED');
        }
      };
      await assertCurrent();
      return {
        scope: bound.scope,
        generation: bound.generation,
        assertCurrent,
        request: async <T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', apiPath: string, body?: unknown): Promise<T> => {
          await assertCurrent();
          let response: Response;
          try {
            response = await bound.fetch(apiPath, {
              method,
              headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
              body: body === undefined ? undefined : JSON.stringify(body),
              signal: AbortSignal.timeout(60_000),
            });
          } catch {
            await assertCurrent();
            throw new SkillMarketError('SKILL_MARKET_BACKEND_UNAVAILABLE', undefined, true);
          }
          await assertCurrent();
          const raw: unknown = response.headers.get('content-type')?.includes('application/json')
            ? await response.json()
            : undefined;
          await assertCurrent();
          if (!response.ok || (raw && typeof raw === 'object' && 'success' in raw && raw.success === false)) {
            throw new BackendHttpError({ method, path: apiPath, status: response.status, body: raw });
          }
          if (raw && typeof raw === 'object' && 'data' in raw) return raw.data as T;
          return raw as T;
        },
      };
    },
  });
  const respond = async <T>(action: () => Promise<T>): Promise<SkillMarketResult<T>> => {
    try {
      return { success: true, data: await action() };
    } catch (error) {
      const safe = toSkillMarketError(error);
      return { success: false, error: { code: safe.code, retryable: safe.retryable, details: safe.details } };
    }
  };
  const mutate = async <T>(action: () => Promise<T>): Promise<SkillMutationResult<T>> => {
    try {
      return { success: true, data: await action() };
    } catch (error) {
      return {
        success: false,
        error: isBackendHttpError(error)
          ? { code: error.code || 'SKILL_IMPORT_FAILED', status: error.status, details: error.details }
          : { code: error instanceof SkillMarketError ? error.code : 'SKILL_IMPORT_FAILED', status: 500 },
      };
    }
  };
  const handlers = {
    capabilities: () => ({ success: true as const, data: { supported: true, installSupported: true } }),
    categories: () => respond(() => service.categories()),
    list: (request: SkillMarketQuery) => respond(() => service.list(request)),
    detail: (request: SkillMarketDetailRequest) => respond(() => service.detail(request)),
    files: (request: SkillMarketFilesRequest) => respond(() => service.files(request)),
    file: (request: SkillMarketFileRequest) => respond(() => service.file(request)),
    download: (request: SkillMarketFilesRequest) => respond(() => service.download(request)),
    versions: (request: SkillMarketRef) => respond(() => service.versions(request)),
    evaluation: (request: SkillMarketRef) => respond(() => service.evaluation(request)),
    install: (request: SkillMarketInstallRequest) => respond(() => service.install(request)),
    status: (request: SkillMarketOperationRequest) => respond(() => service.status(request)),
    active: () => respond(() => service.active()),
    recover: (request: SkillMarketOperationRequest) => respond(() => service.recover(request)),
    localMetadata: () => respond(() => service.localMetadata()),
  };
  ipcBridge.skillMarket.capabilities.provider(handlers.capabilities);
  ipcBridge.skillMarket.categories.provider(handlers.categories);
  ipcBridge.skillMarket.list.provider(handlers.list);
  ipcBridge.skillMarket.detail.provider(handlers.detail);
  ipcBridge.skillMarket.files.provider(handlers.files);
  ipcBridge.skillMarket.file.provider(handlers.file);
  ipcBridge.skillMarket.download.provider(handlers.download);
  ipcBridge.skillMarket.versions.provider(handlers.versions);
  ipcBridge.skillMarket.evaluation.provider(handlers.evaluation);
  ipcBridge.skillMarket.install.provider(handlers.install);
  ipcBridge.skillMarket.status.provider(handlers.status);
  ipcBridge.skillMarket.active.provider(handlers.active);
  ipcBridge.skillMarket.recover.provider(handlers.recover);
  ipcBridge.skillMarket.localMetadata.provider(handlers.localMetadata);
  const importLocal = (request: { skill_path: string }) =>
    mutate(() =>
      service.withSkillMutation(async (context) => {
        if (!request || typeof request.skill_path !== 'string' || !path.isAbsolute(request.skill_path)) {
          throw new SkillMarketError('SKILL_MARKET_INVALID_REQUEST');
        }
        await assertSkillImportAllowed(request.skill_path, context);
        const result = await context.request<SkillImportResult>('POST', '/api/skills/import', request);
        for (const name of result.skill_names ?? [result.skill_name]) {
          if (name) await service.invalidateLocalSkill(name, context);
        }
        return result;
      })
    );
  ipcBridge.skillMutations.import.provider(importLocal);
  const deleteLocal = (request: { skill_name: string }) =>
    mutate(() =>
      service.withSkillMutation(async (context) => {
        if (
          !request ||
          typeof request.skill_name !== 'string' ||
          !request.skill_name ||
          /[\\/]/.test(request.skill_name) ||
          [...request.skill_name].some((character) => character.charCodeAt(0) < 32)
        ) {
          throw new SkillMarketError('SKILL_MARKET_INVALID_REQUEST');
        }
        await deleteSkillAndDetachAssistants(request.skill_name, context.request);
        await service.invalidateLocalSkill(request.skill_name, context);
      })
    );
  ipcBridge.skillMutations.delete.provider(deleteLocal);

  const remoteRequest: RemoteSkillMarketHandler = (operation, params, context) =>
    remoteRequests.run(context, async () => {
      await context.assertActive();
      if (params && Object.keys(params).some((key) => !REMOTE_SKILL_MARKET_FIELDS[operation].includes(key))) {
        return {
          success: false,
          error: { code: 'SKILL_MARKET_INVALID_REQUEST', retryable: false, status: 400 },
        };
      }
      // Marketplace service methods validate untrusted request fields before using them.
      switch (operation) {
        case 'capabilities':
          return handlers.capabilities();
        case 'categories':
          return handlers.categories();
        case 'list':
          return handlers.list(params as SkillMarketQuery);
        case 'detail':
          return handlers.detail(params as SkillMarketDetailRequest);
        case 'files':
          return handlers.files(params as SkillMarketFilesRequest);
        case 'file':
          return handlers.file(params as SkillMarketFileRequest);
        case 'download':
          return handlers.download(params as SkillMarketFilesRequest);
        case 'versions':
          return handlers.versions(params as SkillMarketRef);
        case 'evaluation':
          return handlers.evaluation(params as SkillMarketRef);
        case 'install':
          return handlers.install(params as SkillMarketInstallRequest);
        case 'status':
          return handlers.status(params as SkillMarketOperationRequest);
        case 'active':
          return handlers.active();
        case 'recover':
          return handlers.recover(params as SkillMarketOperationRequest);
        case 'import-local':
          return importLocal(params as { skill_path: string });
        case 'delete-local':
          return deleteLocal(params as { skill_name: string });
      }
    });
  return { localMetadata: handlers.localMetadata, remoteRequest };
}

/** Share the desktop connector runtime with paired browsers through the authenticated WebUI gateway. */
export function initConnectorBridge(options: { captureContext: () => Promise<CoreRequestContext> }): {
  remoteRequest: RemoteConnectorHandler;
} {
  ipcBridge.connectors.bundleStatus.provider(() => connectorService.bundleStatus());
  ipcBridge.connectors.list.provider(() => connectorService.list());
  ipcBridge.connectors.get.provider(({ id }) => connectorService.get(id));
  ipcBridge.connectors.icon.provider(({ id }) => connectorService.icon(id));
  ipcBridge.connectors.install.provider((request) => connectorService.install(request));
  ipcBridge.connectors.credentialsSchema.provider(({ id }) => connectorService.credentialsSchema(id));
  ipcBridge.connectors.updateCredentials.provider((request) => connectorService.updateCredentials(request));
  ipcBridge.connectors.uninstall.provider(({ id }) => connectorService.uninstall(id));
  ipcBridge.connectors.installed.provider(() => connectorService.installed());
  ipcBridge.connectors.checkUpdates.provider(() => connectorService.checkUpdates());

  const remoteRequest: RemoteConnectorHandler = async (operation, params, context) => {
    await context.assertActive();
    const fields: Record<Parameters<RemoteConnectorHandler>[0], readonly string[]> = {
      'bundle-status': [],
      list: [],
      get: ['id'],
      icon: ['id'],
      install: ['connectorId', 'installMcp', 'installCli', 'installSkills', 'credentials'],
      'credentials-schema': ['id'],
      'update-credentials': ['connectorId', 'credentials'],
      uninstall: ['id'],
      installed: [],
      'check-updates': [],
    };
    if (
      !Object.hasOwn(fields, operation) ||
      (params !== undefined &&
        (!params ||
          Array.isArray(params) ||
          ![Object.prototype, null].includes(Object.getPrototypeOf(params)) ||
          Object.keys(params).some((key) => !fields[operation].includes(key))))
    ) {
      throw new Error('Invalid remote connector request');
    }
    const request = params ?? {};
    const idField = fields[operation].includes('id')
      ? 'id'
      : fields[operation].includes('connectorId')
        ? 'connectorId'
        : undefined;
    if (
      idField &&
      (!Object.hasOwn(request, idField) ||
        typeof request[idField] !== 'string' ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/.test(request[idField]))
    ) {
      throw new Error('Invalid remote connector request');
    }
    for (const flag of ['installMcp', 'installCli', 'installSkills']) {
      if (Object.hasOwn(request, flag) && typeof request[flag] !== 'boolean') {
        throw new Error('Invalid remote connector request');
      }
    }
    if (operation === 'update-credentials' && !Object.hasOwn(request, 'credentials')) {
      throw new Error('Invalid remote connector request');
    }
    if (Object.hasOwn(request, 'credentials')) {
      const credentials = request.credentials;
      if (
        !credentials ||
        typeof credentials !== 'object' ||
        Array.isArray(credentials) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(credentials)) ||
        Object.keys(credentials).length > 128 ||
        Object.entries(credentials).some(
          ([name, value]) =>
            !/^[A-Za-z_][A-Za-z0-9_]{0,255}$/.test(name) ||
            ['__proto__', 'prototype', 'constructor'].includes(name) ||
            typeof value !== 'string' ||
            value.length > 32768 ||
            /[\r\n]/.test(value) ||
            value.includes(String.fromCharCode(0))
        )
      ) {
        throw new Error('Invalid remote connector request');
      }
    }

    let bound: CoreRequestContext;
    try {
      bound = await options.captureContext();
    } catch {
      await context.assertActive();
      throw new Error('Desktop connector service is unavailable');
    }
    const assertCurrent = async () => {
      bound.assertCurrent();
      if (bound.scope !== context.identity.id) throw new Error('Remote connector identity changed');
      await context.assertActive();
      bound.assertCurrent();
    };
    await assertCurrent();
    let result: unknown;
    try {
      switch (operation) {
        case 'bundle-status':
          result = connectorService.bundleStatus();
          break;
        case 'list':
          result = await connectorService.list();
          break;
        case 'get':
          result = await connectorService.get(request.id as string);
          break;
        case 'icon':
          result = await connectorService.icon(request.id as string);
          break;
        case 'credentials-schema':
          result = await connectorService.credentialsSchema(request.id as string);
          break;
        case 'installed':
          result = await connectorService.installed();
          break;
        case 'install':
          result = await connectorService.install(request as ConnectorInstallRequest, assertCurrent);
          break;
        case 'update-credentials':
          result = await connectorService.updateCredentials(
            request as ConnectorCredentialsUpdateRequest,
            assertCurrent
          );
          break;
        case 'uninstall':
          result = await connectorService.uninstall(request.id as string, assertCurrent);
          break;
        case 'check-updates':
          result = await connectorService.checkUpdates(assertCurrent);
          break;
      }
    } catch {
      await assertCurrent();
      throw new Error('Connector operation failed');
    }
    await assertCurrent();
    return result;
  };
  return { remoteRequest };
}

export function initApplicationBridgeCore(): void {
  const skillFiles = createSkillFileService();
  ipcBridge.fs.listSkillFiles.provider(({ skill_location }) => skillFiles.list(skill_location));
  ipcBridge.fs.readSkillFile.provider(({ skill_location, relative_path }) =>
    skillFiles.read(skill_location, relative_path)
  );

  // application.systemInfo is served by the backend via HTTP; updateSystemInfo
  // and getPath below remain buildProvider (true IPC) because they need
  // main-process-only APIs (copyDirectoryRecursively, os.homedir()).
  ipcBridge.application.updateSystemInfo.provider(async ({ cacheDir, workDir, logDir }) => {
    const oldDir = getSystemDir();
    const safeCacheDir = resolveCliSafePath(cacheDir, getConfigPath());
    const safeWorkDir = resolveCliSafePath(workDir, getDataPath());
    const safeLogDir = logDir ? resolveCliSafePath(logDir, oldDir.logDir) : oldDir.logDir;

    if (oldDir.cacheDir !== safeCacheDir) {
      await copyDirectoryRecursively(oldDir.cacheDir, safeCacheDir);
    }
    await ProcessEnv.set('aionui.dir', { cacheDir: safeCacheDir, workDir: safeWorkDir, logDir: safeLogDir });
  });

  ipcBridge.application.getPath.provider(({ name }) => {
    // Resolve common paths without Electron
    const home = os.homedir();
    const map: Record<string, string> = {
      home,
      desktop: path.join(home, 'Desktop'),
      downloads: path.join(home, 'Downloads'),
    };
    return Promise.resolve(map[name] ?? home);
  });
}
