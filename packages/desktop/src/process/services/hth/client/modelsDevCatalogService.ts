/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'fs/promises';
import path from 'path';
import { randomUUID } from 'crypto';
import { promisify } from 'util';
import { brotliDecompress } from 'zlib';

const decompressBrotli = promisify(brotliDecompress);

const MODELS_DEV_URL = 'https://models.dev/api.json';
const REQUEST_TIMEOUT_MS = 60_000;
const MAX_CATALOG_BYTES = 32 * 1024 * 1024;
/** The cached copy is replaced once it is older than this. */
const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** How often a running client checks whether the cached copy has gone stale. */
const STALE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** Without any local copy, a session waits this long for the first download before falling back to defaults. */
const FIRST_LOAD_WAIT_MS = 5_000;
/** Without any local copy, a failed download is not retried by new sessions for this long. */
const FAILED_DOWNLOAD_RETRY_MS = 5 * 60 * 1000;

/**
 * Vendor providers are authoritative for their own models. Matched against the model name without
 * any "vendor/" prefix; a vendor missing here is still found through the fallbacks below.
 */
const OFFICIAL_PROVIDERS: Array<[RegExp, string[]]> = [
  [/^gpt/, ['openai']],
  [/^deepseek/, ['deepseek']],
  [/^qwen/, ['alibaba', 'alibaba-cn']],
  [/^glm/, ['zhipuai', 'zai']],
  [/^claude/, ['anthropic']],
  [/^gemini/, ['google']],
  [/^kimi/, ['moonshotai', 'moonshotai-cn']],
  [/^minimax/, ['minimax']],
  [/^grok/, ['xai']],
];
/** Aggregators cover most models that no vendor provider lists; every other provider is tried after them. */
const FALLBACK_PROVIDERS = ['llmgateway', 'openrouter'];
const OPENCODE_MODALITIES = new Set(['text', 'audio', 'image', 'video', 'pdf']);

export type ModelsDevCapabilities = {
  limit: { context: number; input?: number; output: number };
  modalities: { input: string[]; output: string[] };
};

/** Resolve models.dev capabilities for gateway model ids; ids without data are absent from the result. */
export type ModelCapabilityResolver = (modelIds: string[]) => Promise<Map<string, ModelsDevCapabilities>>;

type CatalogIndex = Map<string, Map<string, ModelsDevCapabilities>>;

type ModelsDevCatalogServiceOptions = {
  /** File that keeps the complete models.dev payload between runs. */
  cacheFile: string;
  /** Read-only brotli (.br) or plain JSON snapshot shipped with the app, used until a cache exists. */
  bundledFile?: string;
  fetch?: typeof fetch;
  now?: () => number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

function openCodeModalities(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is string => typeof item === 'string'))].filter((item) =>
    OPENCODE_MODALITIES.has(item)
  );
}

function parseCapabilities(model: unknown): ModelsDevCapabilities | undefined {
  if (!isRecord(model) || !isRecord(model.limit) || !isRecord(model.modalities)) return undefined;
  const context = positiveInteger(model.limit.context);
  const output = positiveInteger(model.limit.output);
  const input = openCodeModalities(model.modalities.input);
  const outputModalities = openCodeModalities(model.modalities.output);
  if (!context || !output || input.length === 0 || outputModalities.length === 0) return undefined;
  const inputLimit = positiveInteger(model.limit.input);
  return {
    limit: { context, ...(inputLimit ? { input: inputLimit } : {}), output },
    modalities: { input, output: outputModalities },
  };
}

/** Keep every provider but only the fields the opencode config needs; returns null for an unusable payload. */
function buildIndex(payload: unknown): CatalogIndex | null {
  if (!isRecord(payload)) return null;
  const index: CatalogIndex = new Map();
  for (const [providerId, provider] of Object.entries(payload)) {
    if (!isRecord(provider) || !isRecord(provider.models)) continue;
    const models = new Map<string, ModelsDevCapabilities>();
    for (const [key, model] of Object.entries(provider.models)) {
      const capabilities = parseCapabilities(model);
      if (!capabilities) continue;
      const modelKey = key.toLowerCase();
      models.set(modelKey, capabilities);
      // Aggregators prefix ids with the vendor, e.g. "openai/gpt-6-sol".
      const bareKey = modelKey.slice(modelKey.lastIndexOf('/') + 1);
      if (!models.has(bareKey)) models.set(bareKey, capabilities);
    }
    if (models.size > 0) index.set(providerId, models);
  }
  return index.size > 0 ? index : null;
}

async function readIndex(file: string): Promise<CatalogIndex | null> {
  try {
    const content = await fs.readFile(file);
    const json = file.endsWith('.br') ? await decompressBrotli(content) : content;
    return buildIndex(JSON.parse(json.toString('utf8')) as unknown);
  } catch {
    return null;
  }
}

/**
 * Serves model limits and modalities from models.dev. The complete payload is cached on disk and
 * read first, falling back to the snapshot shipped with the app; the network is only used to refresh
 * the cache once it gets old, and to create it when neither copy exists.
 */
export class ModelsDevCatalogService {
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private index: CatalogIndex | null = null;
  /** False while only the bundled snapshot is loaded, so that a missing cache still gets downloaded. */
  private indexFromCache = false;
  private refreshing: Promise<boolean> | null = null;
  private lastFailedDownloadAt = 0;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly options: ModelsDevCatalogServiceOptions) {
    this.fetchFn = options.fetch ?? ((url, init) => fetch(url, init));
    this.now = options.now ?? Date.now;
  }

  /** Load the cache, refresh it in the background when stale, and keep checking while the app runs. */
  start(): void {
    if (this.timer) return;
    void this.refreshIfStale();
    this.timer = setInterval(() => void this.refreshIfStale(), STALE_CHECK_INTERVAL_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Capabilities for each id that models.dev knows; the cache is used without any network call. */
  async lookup(modelIds: string[]): Promise<Map<string, ModelsDevCapabilities>> {
    const result = new Map<string, ModelsDevCapabilities>();
    const index = await this.getIndex();
    if (!index) return result;
    for (const id of modelIds) {
      const modelKey = id.trim().toLowerCase();
      const bareName = modelKey.slice(modelKey.lastIndexOf('/') + 1);
      const official = OFFICIAL_PROVIDERS.find(([pattern]) => pattern.test(bareName))?.[1] ?? [];
      const providers = new Set([...official, ...FALLBACK_PROVIDERS, ...index.keys()]);
      for (const provider of providers) {
        const capabilities = index.get(provider)?.get(modelKey);
        if (!capabilities) continue;
        result.set(id, capabilities);
        break;
      }
    }
    return result;
  }

  private async getIndex(): Promise<CatalogIndex | null> {
    if (this.index) return this.index;
    await this.loadLocalCatalog();
    if (this.index) return this.index;
    if (this.now() - this.lastFailedDownloadAt < FAILED_DOWNLOAD_RETRY_MS) return null;

    let waitTimer: ReturnType<typeof setTimeout> | undefined;
    const wait = new Promise<void>((resolve) => {
      waitTimer = setTimeout(resolve, FIRST_LOAD_WAIT_MS);
    });
    try {
      await Promise.race([this.refresh(), wait]);
    } finally {
      clearTimeout(waitTimer);
    }
    return this.index;
  }

  /** A missing or damaged cache is replaced by the next successful download. */
  private async loadLocalCatalog(): Promise<void> {
    const cached = await readIndex(this.options.cacheFile);
    if (cached) {
      this.index = cached;
      this.indexFromCache = true;
      return;
    }
    if (this.options.bundledFile) this.index = await readIndex(this.options.bundledFile);
  }

  private async refreshIfStale(): Promise<void> {
    if (!this.index) await this.loadLocalCatalog();
    try {
      const { mtimeMs } = await fs.stat(this.options.cacheFile);
      if (this.indexFromCache && this.now() - mtimeMs < CACHE_MAX_AGE_MS) return;
    } catch {
      // No cache file yet.
    }
    await this.refresh();
  }

  /** Download the whole payload and replace the cache; the previous cache survives any failure. */
  private refresh(): Promise<boolean> {
    this.refreshing ??= this.download().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async download(): Promise<boolean> {
    try {
      const response = await this.fetchFn(MODELS_DEV_URL, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`models.dev responded with ${response.status}`);
      const body = await response.text();
      if (body.length > MAX_CATALOG_BYTES) throw new Error('models.dev payload is too large');
      const index = buildIndex(JSON.parse(body) as unknown);
      if (!index) throw new Error('models.dev payload has no usable models');
      await this.writeCache(body);
      this.index = index;
      this.indexFromCache = true;
      return true;
    } catch (error) {
      this.lastFailedDownloadAt = this.now();
      console.warn('[HTH] models.dev catalog refresh failed:', error instanceof Error ? error.message : error);
      return false;
    }
  }

  private async writeCache(body: string): Promise<void> {
    const directory = path.dirname(this.options.cacheFile);
    await fs.mkdir(directory, { recursive: true });
    const temporaryFile = path.join(directory, `.${path.basename(this.options.cacheFile)}.${randomUUID()}.tmp`);
    try {
      await fs.writeFile(temporaryFile, body, 'utf8');
      await fs.rename(temporaryFile, this.options.cacheFile);
    } finally {
      await fs.rm(temporaryFile, { force: true });
    }
  }
}
