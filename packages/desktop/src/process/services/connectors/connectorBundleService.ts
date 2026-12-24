/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import yauzl from 'yauzl';
import type { ConnectorBundleStatus, ConnectorDisplay } from '@/common/types/agent/connector';
import { getDataPath } from '@process/utils/utils';

const MARKETPLACE_PATH = '.codebuddy-plugin/marketplace.json';
const PLUGIN_MANIFEST_SUFFIX = '.codebuddy-plugin/plugin.json';
const CONNECTORS_PREFIX = 'connectors/';
const BUNDLE_URL = 'https://hq-public-read.oss-cn-hangzhou.aliyuncs.com/hqbuddy-connectors/connectors.zip';
const CHECK_STATE_FILE = 'check-state.json';
const MAX_ENTRY_COUNT = 100_000;
const MAX_ENTRY_BYTES = 512 * 1024 * 1024;
const MAX_TOTAL_BYTES = 4 * 1024 * 1024 * 1024;
const MAX_DOWNLOAD_BYTES = 1024 * 1024 * 1024;
const MAX_JSON_BYTES = 2 * 1024 * 1024;
const ICON_CANDIDATES = [
  'ai.workbuddy/assets/icon.png',
  'ai.workbuddy/assets/icon.svg',
  'ai.workbuddy/assets/icon.webp',
  'ai.workbuddy/assets/icon.jpg',
  'ai.workbuddy/assets/icon.jpeg',
  'assets/icon.png',
  'assets/icon.svg',
  'assets/icon.webp',
  'assets/icon.jpg',
  'assets/icon.jpeg',
] as const;

export type ConnectorBundlePlugin = {
  name: string;
  source: string;
  version?: string;
  description?: string;
};

export type ConnectorBundleSummary = ConnectorBundlePlugin & {
  id: string;
  display?: ConnectorDisplay;
  iconPath?: string;
  hasMcp: boolean;
  hasCli: boolean;
  hasSkills: boolean;
  skillCount: number;
  hasIcon: boolean;
  hasTokenSchema: boolean;
};

export type ConnectorBundleSnapshot = {
  archivePath: string;
  bundleSha256: string;
  marketplace: {
    name: string;
    description?: string;
    owner?: unknown;
    plugins: ConnectorBundlePlugin[];
  };
  connectors: ConnectorBundleSummary[];
  origin: 'builtin' | 'remote';
};

export type ConnectorBundleRefreshResult = {
  checkedAt: number;
  changed: boolean;
  bundleSha256: string;
};

export type ConnectorBundleServiceOptions = {
  dataPath?: string;
};

export class ConnectorBundleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConnectorBundleError';
  }
}

function workbuddyExtension(plugin: unknown): Record<string, unknown> | undefined {
  if (!isObject(plugin) || !isObject(plugin.extensions)) return undefined;
  const extension = plugin.extensions['ai.workbuddy'];
  return isObject(extension) ? extension : undefined;
}

function workbuddyMcpSources(plugin: unknown): Record<string, unknown>[] {
  const extension = workbuddyExtension(plugin);
  if (!extension) return [];
  const entries = extension.urlTemplatedMcpServers;
  return isObject(entries) ? [entries] : [];
}

export function hasWorkbuddyMcp(plugin: unknown): boolean {
  return workbuddyMcpSources(plugin).some((entries) => Object.keys(entries).length > 0);
}

/** Convert WorkBuddy plugin-only MCP declarations into the common connector MCP shape. */
export function buildWorkbuddyMcpPayload(
  plugin: unknown
): { mcpServers: Record<string, Record<string, unknown>> } | undefined {
  const extension = workbuddyExtension(plugin);
  const sources = workbuddyMcpSources(plugin);
  if (!extension || sources.length === 0) return undefined;
  const policy = isObject(extension.policy) && isObject(extension.policy.mcpServers) ? extension.policy.mcpServers : {};
  const mcpServers: Record<string, Record<string, unknown>> = {};
  for (const entries of sources) {
    for (const [name, raw] of Object.entries(entries)) {
      if (!isObject(raw) || Object.hasOwn(mcpServers, name))
        throw new ConnectorBundleError(`Invalid WorkBuddy MCP server: ${name}`);
      const url = typeof raw.urlTemplate === 'string' ? raw.urlTemplate : raw.url;
      if (typeof url !== 'string' || !url.trim())
        throw new ConnectorBundleError(`WorkBuddy MCP server has no URL: ${name}`);
      const type = typeof raw.type === 'string' ? raw.type : 'streamable-http';
      const server: Record<string, unknown> = {
        type,
        url: url.trim(),
      };
      const auth = isObject(raw.auth) ? raw.auth : undefined;
      const authHeaders = auth && isObject(auth.headers) ? auth.headers : undefined;
      if (authHeaders) {
        const headers: Record<string, string> = {};
        for (const [header, descriptor] of Object.entries(authHeaders)) {
          if (!isObject(descriptor) || typeof descriptor.field !== 'string' || !descriptor.field.trim())
            throw new ConnectorBundleError(`Invalid WorkBuddy MCP auth header: ${name}/${header}`);
          const prefix = typeof descriptor.prefix === 'string' ? descriptor.prefix : '';
          headers[header] = `${prefix}\${${descriptor.field.trim()}}`;
        }
        if (Object.keys(headers).length > 0) server.headers = headers;
      }
      const serverPolicy = isObject(policy[name]) ? policy[name] : undefined;
      if (serverPolicy?.timeout !== undefined) server.timeout = serverPolicy.timeout;
      if (Array.isArray(serverPolicy?.disabledTools)) server.disabledTools = serverPolicy.disabledTools;
      mcpServers[name] = server;
    }
  }
  return Object.keys(mcpServers).length > 0 ? { mcpServers } : undefined;
}

function normalizeArchivePath(value: string): string {
  const normalized = value.replace(/\\/g, '/').replace(/\/$/, '');
  const parts = normalized.split('/');
  if (
    !normalized ||
    normalized.startsWith('/') ||
    /^[a-zA-Z]:/.test(normalized) ||
    parts.some(
      (part) =>
        !part ||
        part === '.' ||
        part === '..' ||
        [...part].some((character) => character.charCodeAt(0) < 32) ||
        /[<>:"|?*]/.test(part) ||
        /[. ]$/.test(part) ||
        /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
    )
  ) {
    throw new ConnectorBundleError(`Invalid connector archive path: ${value}`);
  }
  return normalized;
}

function parseJson<T>(raw: Buffer, filePath: string): T {
  if (raw.byteLength > MAX_JSON_BYTES) throw new ConnectorBundleError(`JSON file is too large: ${filePath}`);
  try {
    return JSON.parse(raw.toString('utf8')) as T;
  } catch (error) {
    throw new ConnectorBundleError(
      `Invalid JSON in ${filePath}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(record: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = record?.[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function readStringArray(record: Record<string, unknown> | undefined, key: string): string[] | undefined {
  const value = record?.[key];
  if (!Array.isArray(value)) return undefined;
  const result = value
    .filter((entry): entry is string => typeof entry === 'string' && Boolean(entry.trim()))
    .map((entry) => entry.trim());
  return result.length > 0 ? result : undefined;
}

function readPluginDisplay(content: Buffer, filePath: string): ConnectorDisplay | undefined {
  try {
    const plugin = parseJson<Record<string, unknown>>(content, filePath);
    const extensions = isObject(plugin.extensions) ? plugin.extensions : undefined;
    const workbuddy = isObject(extensions?.['ai.workbuddy']) ? extensions['ai.workbuddy'] : undefined;
    const display = isObject(workbuddy?.display) ? workbuddy.display : undefined;
    const legacyConnector = isObject(workbuddy?.connector) ? workbuddy.connector : undefined;
    const name = readString(display, 'name') ?? readString(legacyConnector, 'name') ?? readString(plugin, 'name');
    const nameEn =
      readString(display, 'name_en') ??
      readString(display, 'nameEn') ??
      readString(legacyConnector, 'name_en') ??
      readString(legacyConnector, 'nameEn') ??
      name;
    const nameZh =
      readString(display, 'name_zh') ??
      readString(display, 'nameZh') ??
      readString(legacyConnector, 'name_zh') ??
      readString(legacyConnector, 'nameZh') ??
      name ??
      nameEn;
    const description =
      readString(display, 'description') ??
      readString(legacyConnector, 'description') ??
      readString(plugin, 'description');
    const descriptionEn =
      readString(display, 'description_en') ??
      readString(display, 'descriptionEn') ??
      readString(legacyConnector, 'description_en') ??
      readString(legacyConnector, 'descriptionEn') ??
      description;
    const descriptionZh =
      readString(display, 'description_zh') ??
      readString(display, 'descriptionZh') ??
      readString(legacyConnector, 'description_zh') ??
      readString(legacyConnector, 'descriptionZh') ??
      description ??
      descriptionEn;
    const examplesEn =
      readStringArray(display, 'examples_en') ??
      readStringArray(display, 'examplesEn') ??
      readStringArray(legacyConnector, 'examples_en') ??
      readStringArray(legacyConnector, 'examplesEn');
    const examplesZh =
      readStringArray(display, 'examples_zh') ??
      readStringArray(display, 'examplesZh') ??
      readStringArray(legacyConnector, 'examples_zh') ??
      readStringArray(legacyConnector, 'examplesZh');
    const result: ConnectorDisplay = {
      name,
      nameEn,
      nameZh,
      descriptionEn,
      descriptionZh,
      examplesEn,
      examplesZh,
    };
    return Object.values(result).some((value) => value !== undefined) ? result : undefined;
  } catch {
    return undefined;
  }
}

function findIconPath(entries: Map<string, yauzl.Entry>, source: string): string | undefined {
  return ICON_CANDIDATES.find((suffix) => entries.has(`${source}/${suffix}`));
}

function connectorIdFromSource(source: string): string {
  const normalized = source.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!normalized.startsWith(CONNECTORS_PREFIX)) throw new ConnectorBundleError(`Invalid connector source: ${source}`);
  const id = normalized.slice(CONNECTORS_PREFIX.length).split('/')[0] ?? '';
  if (!id || normalized !== `${CONNECTORS_PREFIX}${id}`) {
    throw new ConnectorBundleError(`Invalid connector source: ${source}`);
  }
  return id;
}

/** Index ZIP metadata without inflating runtime binaries or retaining the archive in memory. */
async function readZipEntries(archivePath: string): Promise<Map<string, yauzl.Entry>> {
  return new Promise((resolve, reject) => {
    yauzl.open(archivePath, { lazyEntries: true, decodeStrings: false, validateEntrySizes: true }, (error, zip) => {
      if (error || !zip) {
        reject(new ConnectorBundleError(`Unable to open connector bundle: ${error?.message ?? 'invalid ZIP'}`));
        return;
      }
      const entries = new Map<string, yauzl.Entry>();
      const seen = new Set<string>();
      let totalBytes = 0;
      let settled = false;
      const fail = (reason: unknown): void => {
        if (settled) return;
        settled = true;
        zip.close();
        reject(reason instanceof ConnectorBundleError ? reason : new ConnectorBundleError(String(reason)));
      };
      zip.on('error', fail);
      if (zip.entryCount > MAX_ENTRY_COUNT) {
        fail(new ConnectorBundleError(`Connector bundle has too many files: ${zip.entryCount}`));
        return;
      }
      zip.on('end', () => {
        if (settled) return;
        settled = true;
        resolve(entries);
      });
      zip.on('entry', (entry: yauzl.Entry) => {
        if (settled) return;
        try {
          // Community ZIP tools may use GBK for Chinese names without the UTF-8 flag.
          const rawName = entry.fileName as unknown as Buffer;
          const decodedName = new TextDecoder((entry.generalPurposeBitFlag & 0x800) !== 0 ? 'utf-8' : 'gb18030', {
            fatal: true,
          }).decode(rawName);
          const relativePath = normalizeArchivePath(decodedName);
          const unixType = (entry.externalFileAttributes >>> 16) & 0xf000;
          if ((entry.generalPurposeBitFlag & 1) !== 0 || (unixType && unixType !== 0x8000 && unixType !== 0x4000)) {
            throw new ConnectorBundleError(`Unsupported connector archive entry: ${entry.fileName}`);
          }
          if (!decodedName.endsWith('/')) {
            const key = relativePath.toLowerCase();
            if (seen.has(key)) throw new ConnectorBundleError(`Duplicate connector archive entry: ${relativePath}`);
            seen.add(key);
            if (entry.uncompressedSize > MAX_ENTRY_BYTES || totalBytes + entry.uncompressedSize > MAX_TOTAL_BYTES) {
              throw new ConnectorBundleError(`Connector bundle size limit exceeded at ${relativePath}`);
            }
            totalBytes += entry.uncompressedSize;
            entries.set(relativePath, entry);
          }
          zip.readEntry();
        } catch (reason) {
          fail(reason);
        }
      });
      zip.readEntry();
    });
  });
}

async function readZipEntry(archivePath: string, entry: yauzl.Entry, limit = MAX_ENTRY_BYTES): Promise<Buffer> {
  if (entry.uncompressedSize > limit) throw new ConnectorBundleError(`Connector file is too large: ${entry.fileName}`);
  return new Promise((resolve, reject) => {
    yauzl.open(archivePath, { lazyEntries: true, autoClose: false, validateEntrySizes: true }, (error, zip) => {
      if (error || !zip) {
        reject(new ConnectorBundleError(`Unable to open connector bundle: ${error?.message ?? 'invalid ZIP'}`));
        return;
      }
      const fail = (reason: unknown): void => {
        zip.close();
        reject(reason instanceof ConnectorBundleError ? reason : new ConnectorBundleError(String(reason)));
      };
      zip.on('error', fail);
      zip.openReadStream(entry, (streamError, stream) => {
        if (streamError || !stream) {
          fail(streamError ?? new Error(`Unable to read ${entry.fileName}`));
          return;
        }
        const chunks: Buffer[] = [];
        let bytes = 0;
        stream.on('error', fail);
        stream.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > entry.uncompressedSize || bytes > limit) {
            stream.destroy(new ConnectorBundleError(`Connector file size limit exceeded: ${entry.fileName}`));
            return;
          }
          chunks.push(chunk);
        });
        stream.on('end', () => {
          zip.close();
          resolve(Buffer.concat(chunks));
        });
      });
    });
  });
}

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  const handle = await fs.open(filePath, 'r');
  try {
    for await (const chunk of handle.readableWebStream() as AsyncIterable<Uint8Array>) hash.update(chunk);
    return hash.digest('hex');
  } finally {
    await handle.close();
  }
}

function getRuntimeBundleDirectory(options: ConnectorBundleServiceOptions): string {
  return path.join(options.dataPath ?? getDataPath(), 'runtime', 'connectors', 'bundles');
}

async function writeBufferAtomically(destination: string, content: Buffer): Promise<void> {
  const directory = path.dirname(destination);
  await fs.mkdir(directory, { recursive: true });
  const temporary = `${destination}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.writeFile(temporary, content);
    await fs.rename(temporary, destination);
  } finally {
    await fs.rm(temporary, { force: true }).catch((): void => undefined);
  }
}

type BundleCheckState = {
  sourceUrl?: string;
  lastCheckedAt?: number;
  etag?: string;
};

export class ConnectorBundleService {
  private snapshot: ConnectorBundleSnapshot | null = null;
  private snapshotPromise: Promise<ConnectorBundleSnapshot> | null = null;
  private refreshPromise: Promise<ConnectorBundleRefreshResult> | null = null;
  private entriesCache: { archivePath: string; entries: Map<string, yauzl.Entry> } | null = null;
  private status: ConnectorBundleStatus = { phase: 'idle', downloadedBytes: 0 };
  private archiveAccess: Promise<void> = Promise.resolve();

  constructor(private readonly options: ConnectorBundleServiceOptions = {}) {}

  get runtimeBundleDirectory(): string {
    return getRuntimeBundleDirectory(this.options);
  }

  /** Return download progress without starting initialization or network requests. */
  getStatus(): ConnectorBundleStatus {
    return { ...this.status };
  }

  private async readCheckState(): Promise<BundleCheckState> {
    try {
      const state: unknown = JSON.parse(
        await fs.readFile(path.join(this.runtimeBundleDirectory, CHECK_STATE_FILE), 'utf8')
      );
      return isObject(state) ? (state as BundleCheckState) : {};
    } catch {
      return {};
    }
  }

  private async getArchiveEntries(archivePath: string): Promise<Map<string, yauzl.Entry>> {
    if (this.entriesCache?.archivePath === archivePath) return this.entriesCache.entries;
    const physicalEntries = await readZipEntries(archivePath);
    const entries = new Map<string, yauzl.Entry>();
    const connectorDirectories = [...physicalEntries.keys()]
      .filter((file) => file.endsWith(`/${PLUGIN_MANIFEST_SUFFIX}`))
      .map((file) => file.slice(0, -`/${PLUGIN_MANIFEST_SUFFIX}`.length));
    const ids = new Set<string>();
    const directories = new Map<string, string>();
    for (const directory of connectorDirectories) {
      const id = directory.split('/').at(-1) ?? '';
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) || ids.has(id.toLowerCase())) {
        throw new ConnectorBundleError(`Invalid or duplicate connector directory: ${directory}`);
      }
      ids.add(id.toLowerCase());
      directories.set(directory, id);
    }
    for (const [file, entry] of physicalEntries) {
      let separator = file.lastIndexOf('/');
      while (separator > 0) {
        const directory = file.slice(0, separator);
        const id = directories.get(directory);
        if (id) {
          entries.set(`${CONNECTORS_PREFIX}${id}/${file.slice(separator + 1)}`, entry);
          break;
        }
        separator = file.lastIndexOf('/', separator - 1);
      }
    }
    const marketplace = [...physicalEntries].find(
      ([file]) => file === MARKETPLACE_PATH || file.endsWith(`/${MARKETPLACE_PATH}`)
    );
    if (marketplace) entries.set(MARKETPLACE_PATH, marketplace[1]);
    this.entriesCache = { archivePath, entries };
    return entries;
  }

  private withArchiveAccess<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.archiveAccess.then(operation);
    this.archiveAccess = result.then(
      (): void => undefined,
      (): void => undefined
    );
    return result;
  }

  /** Return an existing company catalog without triggering a download, including from settings. */
  async readCachedSnapshot(): Promise<ConnectorBundleSnapshot | null> {
    if (this.snapshot) return structuredClone(this.snapshot);
    return this.withArchiveAccess(async () => {
      if (this.snapshot) return structuredClone(this.snapshot);
      const state = await this.readCheckState();
      if (state.sourceUrl !== BUNDLE_URL) return null;
      const archivePath = path.join(this.runtimeBundleDirectory, 'current.zip');
      try {
        const snapshot = await this.buildSnapshot(archivePath, await sha256File(archivePath));
        this.snapshot = snapshot;
        return structuredClone(snapshot);
      } catch {
        return null;
      }
    });
  }

  async ensureSeeded(): Promise<{ archivePath: string; origin: 'remote'; bundleSha256: string }> {
    const snapshot = await this.loadSnapshot();
    return { archivePath: snapshot.archivePath, origin: 'remote', bundleSha256: snapshot.bundleSha256 };
  }

  refreshFromRemote(): Promise<ConnectorBundleRefreshResult> {
    if (this.refreshPromise) return this.refreshPromise;
    const promise = this.downloadLatest();
    this.refreshPromise = promise;
    void promise
      .finally(() => {
        if (this.refreshPromise === promise) this.refreshPromise = null;
      })
      .catch((): void => undefined);
    return promise;
  }

  private async downloadLatest(): Promise<ConnectorBundleRefreshResult> {
    const currentPath = path.join(this.runtimeBundleDirectory, 'current.zip');
    const temporary = path.join(this.runtimeBundleDirectory, `download-${process.pid}-${Date.now()}.zip`);
    const controller = new AbortController();
    let idleTimer = setTimeout(() => controller.abort(), 60_000);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60 * 60 * 1000)]);
    this.status = { phase: 'downloading', downloadedBytes: 0 };
    try {
      await fs.mkdir(this.runtimeBundleDirectory, { recursive: true });
      const state = await this.readCheckState();
      const head = await fetch(BUNDLE_URL, { method: 'HEAD', signal });
      if (!head.ok) throw new ConnectorBundleError(`Connector bundle HEAD failed: ${head.status}`);
      const etag = head.headers.get('etag') ?? undefined;
      clearTimeout(idleTimer);
      const checkedAt = Date.now();
      if (etag && state.sourceUrl === BUNDLE_URL && etag === state.etag) {
        const cached = await this.readCachedSnapshot();
        if (cached) {
          await writeBufferAtomically(
            path.join(this.runtimeBundleDirectory, CHECK_STATE_FILE),
            Buffer.from(JSON.stringify({ sourceUrl: BUNDLE_URL, lastCheckedAt: checkedAt, etag }))
          );
          this.status = { phase: 'ready', downloadedBytes: 0 };
          return { checkedAt, changed: false, bundleSha256: cached.bundleSha256 };
        }
      }
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => controller.abort(), 60_000);
      const response = await fetch(BUNDLE_URL, { signal });
      if (!response.ok || !response.body)
        throw new ConnectorBundleError(`Connector bundle download failed: ${response.status}`);
      const contentLength = Number(response.headers.get('content-length') ?? 0);
      if (!Number.isFinite(contentLength) || contentLength < 0 || contentLength > MAX_DOWNLOAD_BYTES) {
        controller.abort();
        throw new ConnectorBundleError('Connector bundle is too large');
      }
      this.status = { phase: 'downloading', downloadedBytes: 0, totalBytes: contentLength || undefined };
      const progress = new Transform({
        transform: (chunk: Buffer, _encoding, callback): void => {
          clearTimeout(idleTimer);
          idleTimer = setTimeout(() => controller.abort(), 90_000);
          this.status.downloadedBytes += chunk.length;
          if (this.status.downloadedBytes > MAX_DOWNLOAD_BYTES) {
            callback(new ConnectorBundleError('Connector bundle is too large'));
            return;
          }
          callback(null, chunk);
        },
      });
      await pipeline(
        Readable.from(response.body as unknown as AsyncIterable<Uint8Array>),
        progress,
        createWriteStream(temporary, { flags: 'wx' }),
        { signal }
      );
      clearTimeout(idleTimer);
      if (contentLength && this.status.downloadedBytes !== contentLength)
        throw new ConnectorBundleError('Incomplete connector bundle download');
      this.status = { ...this.status, phase: 'initializing' };
      const bundleSha256 = await sha256File(temporary);
      const next = await this.buildSnapshot(temporary, bundleSha256);
      const previousSha256 = this.snapshot?.bundleSha256 ?? (await sha256File(currentPath).catch(() => ''));
      await this.withArchiveAccess(async () => {
        await fs.rename(temporary, currentPath);
        this.entriesCache = null;
        this.snapshot = { ...next, archivePath: currentPath };
        await writeBufferAtomically(
          path.join(this.runtimeBundleDirectory, CHECK_STATE_FILE),
          Buffer.from(
            JSON.stringify({
              sourceUrl: BUNDLE_URL,
              lastCheckedAt: checkedAt,
              etag: response.headers.get('etag') ?? etag,
            })
          )
        );
      });
      this.status = { ...this.status, phase: 'ready' };
      return { checkedAt, changed: bundleSha256 !== previousSha256, bundleSha256 };
    } catch (error) {
      controller.abort();
      this.status = { ...this.status, phase: 'error', error: error instanceof Error ? error.message : String(error) };
      if (this.entriesCache?.archivePath === temporary) this.entriesCache = null;
      if (error instanceof ConnectorBundleError) throw error;
      throw new ConnectorBundleError(error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(idleTimer);
      await fs.rm(temporary, { force: true }).catch((): void => undefined);
    }
  }

  async inspectArchive(archivePath: string): Promise<void> {
    await this.buildSnapshot(archivePath, '');
  }

  private async buildSnapshot(archivePath: string, bundleSha256: string): Promise<ConnectorBundleSnapshot> {
    const entries = await this.getArchiveEntries(archivePath);
    const marketplaceEntry = entries.get(MARKETPLACE_PATH);
    const marketplace = marketplaceEntry
      ? parseJson<Record<string, unknown>>(
          await readZipEntry(archivePath, marketplaceEntry, MAX_JSON_BYTES),
          MARKETPLACE_PATH
        )
      : undefined;
    if (marketplace && (!Array.isArray(marketplace.plugins) || typeof marketplace.name !== 'string')) {
      throw new ConnectorBundleError('Invalid marketplace manifest');
    }
    const listedPlugins = new Map<string, ConnectorBundlePlugin>();
    for (const raw of (marketplace?.plugins as unknown[]) ?? []) {
      if (!isObject(raw) || typeof raw.source !== 'string' || typeof raw.name !== 'string') {
        throw new ConnectorBundleError('Invalid marketplace connector entry');
      }
      const id = connectorIdFromSource(raw.source);
      if (listedPlugins.has(id) || !entries.has(`${CONNECTORS_PREFIX}${id}/${PLUGIN_MANIFEST_SUFFIX}`)) {
        throw new ConnectorBundleError(`Missing or duplicate plugin manifest for ${id}`);
      }
      listedPlugins.set(id, {
        name: raw.name,
        source: `${CONNECTORS_PREFIX}${id}`,
        version: readString(raw, 'version'),
        description: readString(raw, 'description'),
      });
    }
    const skillsByConnector = new Map<string, Set<string>>();
    for (const file of entries.keys()) {
      const parts = file.split('/');
      if (parts[0] !== 'connectors' || parts[2] !== 'skills' || !parts[3]) continue;
      const source = `${CONNECTORS_PREFIX}${parts[1]}`;
      const skills = skillsByConnector.get(source) ?? new Set<string>();
      skills.add(parts[3]);
      skillsByConnector.set(source, skills);
    }
    const connectors: ConnectorBundleSummary[] = [];
    for (const [file, entry] of entries) {
      if (!file.endsWith(`/${PLUGIN_MANIFEST_SUFFIX}`)) continue;
      const source = file.slice(0, -`/${PLUGIN_MANIFEST_SUFFIX}`.length);
      const id = connectorIdFromSource(source);
      // Sequential reads bound file handles when the collection contains thousands of plugins.
      // eslint-disable-next-line no-await-in-loop
      const content = await readZipEntry(archivePath, entry, MAX_JSON_BYTES);
      const manifest = parseJson<Record<string, unknown>>(content, file);
      if (!isObject(manifest) || !readString(manifest, 'name'))
        throw new ConnectorBundleError(`Invalid plugin manifest: ${file}`);
      const listed = listedPlugins.get(id);
      const plugin = {
        name: listed?.name ?? readString(manifest, 'name') ?? id,
        source,
        version: listed?.version ?? readString(manifest, 'version'),
        description: listed?.description ?? readString(manifest, 'description'),
      };
      const skillNames = skillsByConnector.get(source) ?? new Set<string>();
      const hasEntry = (suffix: string): boolean => entries.has(`${source}/${suffix}`);
      const iconPath = findIconPath(entries, source);
      connectors.push({
        ...plugin,
        id,
        display: readPluginDisplay(content, file),
        iconPath,
        hasMcp: hasEntry('mcp.json') || hasEntry('.mcp.json') || hasWorkbuddyMcp(manifest),
        hasCli: hasEntry('ai.workbuddy/cli.json'),
        hasSkills: skillNames.size > 0,
        skillCount: skillNames.size,
        hasIcon: Boolean(iconPath),
        hasTokenSchema: hasEntry('ai.workbuddy/token-schema.json'),
      });
    }
    if (!connectors.length) throw new ConnectorBundleError('Connector bundle contains no plugin manifests');
    return {
      archivePath,
      bundleSha256,
      marketplace: {
        name: typeof marketplace?.name === 'string' ? marketplace.name : 'hqbuddy-connectors',
        description: typeof marketplace?.description === 'string' ? marketplace.description : undefined,
        owner: marketplace?.owner,
        plugins: connectors.map(({ name, source, version, description }) => ({ name, source, version, description })),
      },
      connectors,
      origin: 'remote',
    };
  }

  loadSnapshot(): Promise<ConnectorBundleSnapshot> {
    if (this.snapshot) return Promise.resolve(structuredClone(this.snapshot));
    if (this.snapshotPromise) return this.snapshotPromise.then((snapshot) => structuredClone(snapshot));
    const promise = this.initialize();
    this.snapshotPromise = promise;
    void promise
      .finally(() => {
        if (this.snapshotPromise === promise) this.snapshotPromise = null;
      })
      .catch((): void => undefined);
    return promise.then((snapshot) => structuredClone(snapshot));
  }

  private async initialize(): Promise<ConnectorBundleSnapshot> {
    this.status = { phase: 'initializing', downloadedBytes: 0 };
    const cached = await this.readCachedSnapshot();
    if (cached) {
      this.status = { phase: 'ready', downloadedBytes: 0 };
      return cached;
    }
    await this.refreshFromRemote();
    if (!this.snapshot) throw new ConnectorBundleError('Connector bundle initialization failed');
    return structuredClone(this.snapshot);
  }

  async readConnectorFile(connectorId: string, relativePath: string): Promise<Buffer> {
    await this.loadSnapshot();
    return this.withArchiveAccess(async () => {
      // Capture the current generation under the same lock that protects its replacement.
      const snapshot = this.snapshot;
      const connector = snapshot?.connectors.find((item) => item.id === connectorId);
      if (!snapshot || !connector) throw new ConnectorBundleError(`Unknown connector: ${connectorId}`);
      const normalized = normalizeArchivePath(relativePath);
      const entries = await this.getArchiveEntries(snapshot.archivePath);
      const entry = entries.get(`${connector.source}/${normalized}`);
      if (!entry) throw new ConnectorBundleError(`Connector file not found: ${connectorId}/${relativePath}`);
      return readZipEntry(snapshot.archivePath, entry);
    });
  }

  async listConnectorFiles(connectorId: string, relativePrefix = ''): Promise<string[]> {
    await this.loadSnapshot();
    return this.withArchiveAccess(async () => {
      const snapshot = this.snapshot;
      const connector = snapshot?.connectors.find((item) => item.id === connectorId);
      if (!snapshot || !connector) throw new ConnectorBundleError(`Unknown connector: ${connectorId}`);
      const normalizedPrefix = relativePrefix ? `${normalizeArchivePath(relativePrefix)}/` : '';
      const entries = await this.getArchiveEntries(snapshot.archivePath);
      const prefix = `${connector.source}/${normalizedPrefix}`;
      return [...entries.keys()]
        .filter((entry) => entry.startsWith(prefix))
        .map((entry) => entry.slice(`${connector.source}/`.length))
        .toSorted();
    });
  }
}

export { getRuntimeBundleDirectory, sha256File };
