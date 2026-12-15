/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { brotliCompressSync } from 'node:zlib';
import { ModelsDevCatalogService } from '@/process/services/hth/client/modelsDevCatalogService';

const DAY_MS = 24 * 60 * 60 * 1000;

function model(context: number, output: number, input: string[], inputLimit?: number) {
  return {
    limit: { context, ...(inputLimit ? { input: inputLimit } : {}), output },
    modalities: { input, output: ['text'] },
  };
}

const catalog = {
  openai: { models: { 'gpt-6-sol': model(1_050_000, 128_000, ['text', 'image', 'pdf'], 922_000) } },
  deepseek: { models: { 'deepseek-v4-flash': model(1_048_576, 393_216, ['text', 'image']) } },
  llmgateway: {
    models: {
      'deepseek-v4-flash': model(1_048_576, 384_000, ['text']),
      'deepseek-v4.1-flash': model(1_048_576, 384_000, ['text', 'image']),
      'weird-model': model(1000, 100, ['text', 'hologram', 'audio']),
    },
  },
  openrouter: { models: { 'qwen/qwen3.8-max': model(1_000_000, 131_072, ['text', 'image']) } },
  unrelated: { models: { 'gpt-6-sol': model(1, 1, ['text']), 'acme-pro': model(500_000, 64_000, ['text', 'image']) } },
  anthropic: { models: { 'claude-x': model(1_000_000, 64_000, ['text', 'image', 'pdf']) } },
};

let directory: string;
let cacheFile: string;

function response(body: unknown, status = 200): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
}

function createService(fetchMock: ReturnType<typeof vi.fn>, now = Date.now) {
  return new ModelsDevCatalogService({ cacheFile, fetch: fetchMock as unknown as typeof fetch, now });
}

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'aion-models-dev-'));
  cacheFile = path.join(directory, 'models-dev', 'api.json');
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(directory, { recursive: true, force: true });
});

describe('ModelsDevCatalogService', () => {
  it('serves the cached catalog without touching the network and prefers vendor providers', async () => {
    await fs.mkdir(path.dirname(cacheFile), { recursive: true });
    await fs.writeFile(cacheFile, JSON.stringify(catalog));
    const fetchMock = vi.fn();

    const result = await createService(fetchMock).lookup([
      'gpt-6-sol',
      'deepseek-v4-flash',
      'deepseek-v4.1-flash',
      'qwen3.8-max',
      'weird-model',
      'unknown-model',
    ]);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.get('gpt-6-sol')).toEqual({
      limit: { context: 1_050_000, input: 922_000, output: 128_000 },
      modalities: { input: ['text', 'image', 'pdf'], output: ['text'] },
    });
    expect(result.get('deepseek-v4-flash')).toEqual({
      limit: { context: 1_048_576, output: 393_216 },
      modalities: { input: ['text', 'image'], output: ['text'] },
    });
    expect(result.get('deepseek-v4.1-flash')?.limit).toEqual({ context: 1_048_576, output: 384_000 });
    expect(result.get('qwen3.8-max')?.limit).toEqual({ context: 1_000_000, output: 131_072 });
    expect(result.get('weird-model')?.modalities.input).toEqual(['text', 'audio']);
    expect(result.has('unknown-model')).toBe(false);
  });

  it('matches models of any provider in the catalog, trying vendor providers and aggregators first', async () => {
    await fs.mkdir(path.dirname(cacheFile), { recursive: true });
    await fs.writeFile(
      cacheFile,
      JSON.stringify({
        ...catalog,
        llmgateway: { models: { ...catalog.llmgateway.models, 'claude-x': model(1, 1, ['text']) } },
      })
    );

    const result = await createService(vi.fn()).lookup(['claude-x', 'acme-pro']);

    expect(result.get('claude-x')?.limit.context).toBe(1_000_000);
    expect(result.get('acme-pro')?.limit).toEqual({ context: 500_000, output: 64_000 });
  });

  it('uses the bundled snapshot without waiting for the network, then downloads a cache in the background', async () => {
    const bundledFile = path.join(directory, 'bundled', 'api.json.br');
    await fs.mkdir(path.dirname(bundledFile), { recursive: true });
    await fs.writeFile(bundledFile, brotliCompressSync(Buffer.from(JSON.stringify(catalog))));
    const updated = { openai: { models: { 'gpt-6-sol': model(2_000_000, 256_000, ['text']) } } };
    const fetchMock = vi.fn(async () => response(updated));
    const service = new ModelsDevCatalogService({
      cacheFile,
      bundledFile,
      fetch: fetchMock as unknown as typeof fetch,
    });

    const bundled = await service.lookup(['gpt-6-sol']);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(bundled.get('gpt-6-sol')?.limit.context).toBe(1_050_000);

    service.start();
    await vi.waitFor(async () =>
      expect((await service.lookup(['gpt-6-sol'])).get('gpt-6-sol')?.limit.context).toBe(2_000_000)
    );
    service.stop();
    expect(JSON.parse(await fs.readFile(cacheFile, 'utf8'))).toEqual(updated);
  });

  it('downloads the whole payload once when there is no cache and reuses it from disk afterwards', async () => {
    const fetchMock = vi.fn(async () => response(catalog));

    const first = await createService(fetchMock).lookup(['gpt-6-sol']);
    const second = await createService(fetchMock).lookup(['gpt-6-sol']);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('https://models.dev/api.json', expect.objectContaining({ method: 'GET' }));
    expect(first.get('gpt-6-sol')?.limit.context).toBe(1_050_000);
    expect(second.get('gpt-6-sol')?.limit.context).toBe(1_050_000);
    expect(JSON.parse(await fs.readFile(cacheFile, 'utf8'))).toEqual(catalog);
  });

  it('falls back to no data without retrying every session when the first download fails', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('network down');
    });
    const service = createService(fetchMock);

    await expect(service.lookup(['gpt-6-sol'])).resolves.toEqual(new Map());
    await expect(service.lookup(['gpt-6-sol'])).resolves.toEqual(new Map());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expect(fs.stat(cacheFile)).rejects.toThrow();
  });

  it('refreshes a stale cache on start and keeps serving the old cache when the refresh fails', async () => {
    await fs.mkdir(path.dirname(cacheFile), { recursive: true });
    await fs.writeFile(cacheFile, JSON.stringify(catalog));
    const staleSeconds = (Date.now() - 8 * DAY_MS) / 1000;
    await fs.utimes(cacheFile, staleSeconds, staleSeconds);
    const fetchMock = vi.fn(async () => response('upstream error', 503));
    const service = createService(fetchMock);

    service.start();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    service.stop();

    const result = await service.lookup(['gpt-6-sol']);
    expect(result.get('gpt-6-sol')?.limit.context).toBe(1_050_000);
    expect(JSON.parse(await fs.readFile(cacheFile, 'utf8'))).toEqual(catalog);
  });

  it('replaces a stale cache with the new download and leaves a fresh cache alone', async () => {
    const updated = { openai: { models: { 'gpt-6-sol': model(2_000_000, 256_000, ['text']) } } };
    await fs.mkdir(path.dirname(cacheFile), { recursive: true });
    await fs.writeFile(cacheFile, JSON.stringify(catalog));
    const freshSeconds = (Date.now() - 6 * DAY_MS) / 1000;
    await fs.utimes(cacheFile, freshSeconds, freshSeconds);
    const fetchMock = vi.fn(async () => response(updated));

    const fresh = createService(fetchMock);
    fresh.start();
    await fresh.lookup([]);
    fresh.stop();
    expect(fetchMock).not.toHaveBeenCalled();

    const staleSeconds = (Date.now() - 8 * DAY_MS) / 1000;
    await fs.utimes(cacheFile, staleSeconds, staleSeconds);
    const stale = createService(fetchMock);
    stale.start();
    await vi.waitFor(async () =>
      expect((await stale.lookup(['gpt-6-sol'])).get('gpt-6-sol')?.limit.context).toBe(2_000_000)
    );
    stale.stop();
    expect(JSON.parse(await fs.readFile(cacheFile, 'utf8'))).toEqual(updated);
  });

  it('rejects a payload without usable models and keeps the existing cache', async () => {
    await fs.mkdir(path.dirname(cacheFile), { recursive: true });
    await fs.writeFile(cacheFile, JSON.stringify(catalog));
    const staleSeconds = (Date.now() - 8 * DAY_MS) / 1000;
    await fs.utimes(cacheFile, staleSeconds, staleSeconds);
    const fetchMock = vi.fn(async () => response({ object: 'list', data: [{ id: 'gpt-6-sol' }] }));
    const service = createService(fetchMock);

    service.start();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    service.stop();

    expect(JSON.parse(await fs.readFile(cacheFile, 'utf8'))).toEqual(catalog);
    expect((await service.lookup(['gpt-6-sol'])).has('gpt-6-sol')).toBe(true);
  });
});
