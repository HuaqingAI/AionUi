/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createSkillMarketService,
  SkillMarketError,
  type MarketAccountContext,
  type SkillMarketService,
} from '@process/services/skills/market';
import { extractSkillPackage, verifySkillPackage } from '@process/services/skills/market/packageSecurity';
import { MarketStore } from '@process/services/skills/market/marketStore';
import { SkillHubClient } from '@process/services/skills/market/skillHubClient';
import type { SkillMarketOperation } from '@/common/types/agent/skillMarket';

const README =
  '---\nname: local-pdf\ndescription: Edit PDF files\nmetadata: {"clawdbot":{"requires":{"bins":["nano-pdf"],"env":["GEMINI_API_KEY"]}}}\n---\n\n# PDF editing\n';
const REF = { namespace: 'publisher', slug: 'remote-pdf' };
const INSTALL = { ...REF, expectedVersion: '1.0.0', requestId: 'install-request-1' };
const GENERATED_METADATA = { ownerId: '825470', slug: REF.slug, version: '1.0.0', publishedAt: 1794913827750 };
const EVALUATION = {
  createdAt: 1795052394782,
  updatedAt: 1795052413343,
  versionId: 527394,
  summary: 'Technical summary',
  userSummary: 'Reader summary',
  dimensions: Object.fromEntries(
    ['trust', 'reliability', 'adaptability', 'convention', 'effectiveness'].map((key) => [
      key,
      {
        reason: 'Technical dimension',
        userReason: 'Reader dimension',
        items: { sample: { score: 4.7, reason: 'Technical item', userReason: 'Reader item' } },
      },
    ])
  ),
};
const ICON_URL = 'https://skillhub-1388575217.cos.accelerate.myqcloud.com/skill-icons/test.png';
const ICON = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2LkAAAAASUVORK5CYII=',
  'base64'
);

function storedZip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [entry, text] of Object.entries(files)) {
    const name = Buffer.from(entry);
    const data = Buffer.from(text);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50, 0);
    directory.writeUInt16LE(20, 4);
    directory.writeUInt16LE(20, 6);
    directory.writeUInt32LE(crc32(data), 16);
    directory.writeUInt32LE(data.length, 20);
    directory.writeUInt32LE(data.length, 24);
    directory.writeUInt16LE(name.length, 28);
    directory.writeUInt32LE(offset, 42);
    locals.push(local, name, data);
    central.push(directory, name);
    offset += local.length + name.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(
    central.reduce((bytes, part) => bytes + part.length, 0),
    12
  );
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...central, end]);
}

describe('desktop SkillHub marketplace', () => {
  let temporary = '';
  let owner = 'user-a';
  let identityGeneration = 0;
  let files: Record<string, string>;
  let manifestFiles: Record<string, string>;
  let locals: Array<{ name: string; location: string; source: string }>;
  let service: SkillMarketService;
  let publicFetch: ReturnType<typeof vi.fn>;
  let coreRequest: ReturnType<typeof vi.fn>;
  let captureContext: () => Promise<MarketAccountContext>;
  let displayName: string;
  let iconUrl: string | undefined;
  let labels: unknown;
  let tags: unknown;
  let trendingSkills: unknown[];

  function rankedSkill(index: number): Record<string, unknown> {
    return {
      namespace: { handle: 'ranker', publicSlug: `skill-${index}` },
      name: `Skill ${index}`,
      description: 'Needle ranked skill',
      category: index % 2 === 0 ? 'education' : 'office',
      downloads: index + 1,
      version: '1.0.0',
    };
  }

  function restartService(): void {
    service = createSkillMarketService({
      dataDir: path.join(temporary, 'market'),
      fetchPublic: publicFetch as typeof fetch,
      captureContext,
    });
  }

  beforeEach(async () => {
    temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'aion-market-test-'));
    owner = 'user-a';
    identityGeneration = 0;
    displayName = 'PDF editor';
    iconUrl = undefined;
    labels = undefined;
    tags = undefined;
    trendingSkills = [rankedSkill(0), rankedSkill(1), rankedSkill(2)];
    locals = [];
    files = { 'SKILL.md': README, '_meta.json': JSON.stringify({ version: '1.0.0' }) };
    manifestFiles = { ...files };
    publicFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.href === ICON_URL) return new Response(ICON, { headers: { 'content-type': 'image/png' } });
      if (url.pathname === '/api/v1/showcase/trending')
        return Response.json({ section: 'trending', skills: trendingSkills, total: trendingSkills.length });
      if (url.pathname === '/api/v1/categories')
        return Response.json({
          items: [{ key: 'office', name: 'Office', nameEn: 'Office', active: true, sortOrder: 1 }],
        });
      if (url.pathname.endsWith('/versions'))
        return Response.json({
          versions: [
            { version: '1.0.1', versionId: 2, createdAt: 1795052394782, changelog: 'Improved guidance' },
            { version: '1.0.0', versionId: 1, createdAt: 1794913827750, changelog: 'Initial release' },
          ],
        });
      if (url.pathname.endsWith('/evaluation')) return Response.json(EVALUATION);
      if (url.pathname === '/api/skills')
        return Response.json({
          code: 0,
          data: {
            total: 52,
            skills: [
              {
                namespace: { handle: REF.namespace, publicSlug: REF.slug, displayName: 'Publisher' },
                name: 'PDF editor',
                description_zh: 'PDF editor',
                version: '1.0.0',
                downloads: 100,
                labels,
                tags,
              },
            ],
          },
        });
      if (url.pathname.endsWith('/files'))
        return Response.json({
          version: '1.0.0',
          files: Object.entries(manifestFiles).map(([name, text]) => ({
            path: name,
            size: Buffer.byteLength(text),
            sha256: createHash('sha256').update(text).digest('hex'),
          })),
        });
      if (url.pathname.endsWith('/file')) return new Response(README);
      if (url.pathname === '/api/v1/download') return new Response(storedZip(files));
      return Response.json({
        namespace: { handle: REF.namespace, publicSlug: REF.slug },
        latestVersion: { version: '1.0.0' },
        skill: { displayName, iconUrl, labels, tags, summary: 'PDF editing', sourceUrl: 'https://example.com/source' },
      });
    });
    coreRequest = vi.fn(async (_method: string, apiPath: string, body?: { skill_path: string }) => {
      if (apiPath === '/api/skills') return locals;
      if (apiPath === '/api/skills/import-limits')
        return { max_file_bytes: 50 * 1024 * 1024, max_total_bytes: 200 * 1024 * 1024 };
      if (apiPath === '/api/skills/info') return { name: 'local-pdf' };
      if (apiPath === '/api/skills/import') {
        const target = path.join(temporary, 'core', owner, 'local-pdf');
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.cp(body?.skill_path ?? '', target, { recursive: true });
        locals.push({ name: 'local-pdf', source: 'custom', location: target });
        return { skill_name: 'local-pdf', skill_names: ['local-pdf'] };
      }
      throw new Error('Unexpected core API');
    });
    captureContext = async () => {
      const captured = owner;
      const capturedGeneration = identityGeneration;
      const assertCurrent = (): void => {
        if (owner !== captured || identityGeneration !== capturedGeneration)
          throw new SkillMarketError('SKILL_MARKET_IDENTITY_CHANGED');
      };
      return {
        scope: captured,
        generation: `${captured}:${capturedGeneration}`,
        assertCurrent,
        request: (async (...args: [string, string, { skill_path: string }?]) => {
          assertCurrent();
          return coreRequest(...args);
        }) as MarketAccountContext['request'],
      };
    };
    restartService();
  });

  afterEach(async () => {
    // Terminal status can arrive before the installer's staging cleanup completes.
    await vi.waitFor(
      async () => {
        const staging = await fs
          .readdir(path.join(temporary, 'market', 'staging'))
          .catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return [];
            throw error;
          });
        expect(staging).toEqual([]);
      },
      { interval: 10, timeout: 5000 }
    );
    vi.restoreAllMocks();
    await fs.rm(temporary, { recursive: true, force: true });
  });

  async function finished(operation: SkillMarketOperation): Promise<SkillMarketOperation> {
    let result = operation;
    await vi.waitFor(
      async () => {
        result = await service.status({ operationId: operation.operationId });
        expect(['succeeded', 'failed', 'cancelled', 'registration_pending']).toContain(result.phase);
      },
      { interval: 10 }
    );
    return result;
  }

  it('uses the real paginated endpoint and keeps authentication headers away from SkillHub', async () => {
    const page = await service.list({ page: 2, pageSize: 24, keyword: 'pdf', category: 'office', sort: 'stars' });
    const request = new URL(String(publicFetch.mock.calls[0][0]));
    expect(request.searchParams.get('page')).toBe('2');
    expect(request.searchParams.get('sortBy')).toBe('stars');
    expect(page).toMatchObject({
      total: 52,
      items: [{ coordinate: '@publisher/remote-pdf', installation: { state: 'not_installed' } }],
    });
    expect(publicFetch.mock.calls[0][1]).toMatchObject({ credentials: 'omit', redirect: 'manual' });
  });

  it.each([
    { sort: undefined, expected: 'stars' },
    { sort: 'stars' as const, expected: 'stars' },
    { sort: 'downloads' as const, expected: 'downloads' },
    { sort: 'updated_at' as const, expected: 'updated_at' },
  ])('defaults to most starred while retaining explicit catalog sorts: $expected', async ({ sort, expected }) => {
    await service.list({ page: 1, pageSize: 24, sort });
    const url = new URL(String(publicFetch.mock.calls[0][0]));
    expect(url.pathname).toBe('/api/skills');
    expect(url.searchParams.get('sortBy')).toBe(expected);
  });

  it('preserves official trending order while discarding invalid entries and later duplicate coordinates', async () => {
    trendingSkills = [
      rankedSkill(0),
      null,
      rankedSkill(1),
      { ...rankedSkill(0), name: 'Later duplicate' },
      { namespace: { handle: '../invalid', publicSlug: 'unsafe' } },
      rankedSkill(2),
    ];
    const page = await service.list({ page: 1, pageSize: 24, sort: 'trending' });
    expect(page.items.map((item) => item.name)).toEqual(['Skill 0', 'Skill 1', 'Skill 2']);
    expect(page.total).toBe(3);
    expect(new URL(String(publicFetch.mock.calls[0][0])).pathname).toBe('/api/v1/showcase/trending');
  });

  it.each([
    {
      pageSize: 24,
      firstCount: 24,
      secondSlugs: ['skill-48', 'skill-50', 'skill-52', 'skill-54', 'skill-56', 'skill-58'],
    },
    { pageSize: 48, firstCount: 30, secondSlugs: [] },
  ])(
    'filters trending skills before counting and paging in batches of $pageSize',
    async ({ pageSize, firstCount, secondSlugs }) => {
      trendingSkills = Array.from({ length: 60 }, (_, index) => rankedSkill(index));
      const query = { pageSize, sort: 'trending' as const, keyword: ' NEEDLE ', category: 'education' };
      const first = await service.list({ ...query, page: 1 });
      const second = await service.list({ ...query, page: 2 });
      const beyond = await service.list({ ...query, page: 3 });
      expect(first.total).toBe(30);
      expect(first.items).toHaveLength(firstCount);
      expect(second.items.map((item) => item.slug)).toEqual(secondSlugs);
      expect(beyond.items).toEqual([]);
    }
  );

  it.each([
    '中文技能',
    'ORIGINAL NAME',
    '中文描述',
    'searchable-slug',
    'PUBLISHED USER',
    'alternate author',
    'feature-token',
  ])('searches trending metadata without mixing in catalog results: %s', async (keyword) => {
    trendingSkills = [
      {
        namespace: { handle: 'publisher', publicSlug: 'searchable-slug', displayName: 'Published User' },
        displayName: '中文技能',
        name: 'Original Name',
        description_zh: '中文描述',
        ownerName: 'Alternate Author',
        tags: ['feature-token'],
      },
    ];
    const page = await service.list({ page: 1, pageSize: 24, sort: 'trending', keyword });
    expect(page.total).toBe(1);
    expect(page.items[0].coordinate).toBe('@publisher/searchable-slug');
  });

  it('returns an empty filtered ranking without searching outside the official trending snapshot', async () => {
    const page = await service.list({ page: 1, pageSize: 24, sort: 'trending', keyword: 'PDF editor' });
    expect(page).toMatchObject({ total: 0, items: [] });
    expect(publicFetch.mock.calls.map((call) => new URL(String(call[0])).pathname)).toEqual([
      '/api/v1/showcase/trending',
    ]);
  });

  it('shares a short trending snapshot across searches without sharing returned skill objects', async () => {
    const first = await service.list({ page: 1, pageSize: 24, sort: 'trending' });
    first.items[0].name = 'Changed by caller';
    first.items[0].installation = { state: 'modified' };
    trendingSkills = [rankedSkill(99)];
    const second = await service.list({ page: 1, pageSize: 24, sort: 'trending', keyword: 'Needle' });
    expect(second.items[0]).toMatchObject({ name: 'Skill 0', installation: { state: 'not_installed' } });
    expect(second.total).toBe(3);
    expect(publicFetch).toHaveBeenCalledTimes(1);
  });

  it('keeps a failed trending refresh visibly stale and rejects errors once the snapshot is too old', async () => {
    const query = { page: 1, pageSize: 24, sort: 'trending' as const };
    const first = await service.list(query);
    const now = vi.spyOn(Date, 'now').mockReturnValue(first.fetchedAt + 60_001);
    publicFetch.mockRejectedValue(new Error('Offline'));
    const stale = await service.list(query);
    expect(stale).toMatchObject({ isStale: true, total: 3 });
    now.mockReturnValue(first.fetchedAt + 86_400_000 + 30_000);
    await expect(service.list(query)).rejects.toMatchObject({
      code: 'SKILL_MARKET_NETWORK_ERROR',
    });
  });

  it('keeps malformed trending responses as retryable errors instead of empty rankings', async () => {
    publicFetch.mockResolvedValue(Response.json({ section: 'trending', skills: {} }));
    await expect(service.list({ page: 1, pageSize: 24, sort: 'trending' })).rejects.toMatchObject({
      code: 'SKILL_MARKET_NETWORK_ERROR',
      retryable: true,
    });
  });

  it.each([
    { labels: { requires_api_key: 'true' }, tags: undefined, expected: true },
    { labels: { requires_api_key: 'false' }, tags: { requires_api_key: 'true' }, expected: true },
    { labels: { requires_api_key: 'false' }, tags: undefined, expected: false },
    { labels: { requires_api_key: true }, tags: undefined, expected: false },
    { labels: undefined, tags: undefined, expected: false },
  ])('uses the same upstream API-key flag for marketplace lists and details: $expected', async (input) => {
    labels = input.labels;
    tags = input.tags;
    expect((await service.list({ page: 1, pageSize: 24 })).items[0].requiresApiKey).toBe(input.expected);
    expect((await service.detail(REF)).requiresApiKey).toBe(input.expected);
  });

  it('returns fixed-version files and previews only the content listed by that manifest', async () => {
    const request = { ...REF, version: '1.0.0' };
    const listing = await service.files(request);
    expect(listing).toContainEqual({
      path: 'SKILL.md',
      size: Buffer.byteLength(README),
      sha256: createHash('sha256').update(README).digest('hex'),
    });
    expect(await service.file({ ...request, path: 'SKILL.md' })).toEqual({ path: 'SKILL.md', content: README });
    const fileUrl = new URL(String(publicFetch.mock.calls.at(-1)?.[0]));
    expect(Object.fromEntries(fileUrl.searchParams)).toEqual({
      namespace: REF.namespace,
      version: '1.0.0',
      path: 'SKILL.md',
    });
  });

  it.each([
    '../SKILL.md',
    '/SKILL.md',
    'C:/SKILL.md',
    'docs/../SKILL.md',
    'docs\\..\\SKILL.md',
    'SKILL.md%00',
    'unlisted.md',
  ])('rejects traversal or unlisted preview paths before requesting file contents: %s', async (filePath) => {
    await expect(service.file({ ...REF, version: '1.0.0', path: filePath })).rejects.toMatchObject({
      code: 'SKILL_MARKET_INVALID_REQUEST',
    });
    expect(publicFetch.mock.calls.some((call) => new URL(String(call[0])).pathname.endsWith('/file'))).toBe(false);
  });

  it.each(['manifest', 'header', 'stream'])(
    'bounds file previews using the declared manifest and actual response: %s',
    async (limit) => {
      const oversized = Buffer.alloc(1024 * 1024 + 1);
      if (limit === 'manifest') manifestFiles['SKILL.md'] = oversized.toString('utf8');
      const original = publicFetch.getMockImplementation();
      publicFetch.mockImplementation((...args) =>
        new URL(String(args[0])).pathname.endsWith('/file')
          ? Promise.resolve(
              new Response(oversized, {
                headers: limit === 'header' ? { 'content-length': String(oversized.length) } : {},
              })
            )
          : original?.(...args)
      );
      await expect(service.file({ ...REF, version: '1.0.0', path: 'SKILL.md' })).rejects.toMatchObject({
        code: 'SKILL_MARKET_SIZE_LIMIT_EXCEEDED',
      });
    }
  );

  it.each([
    {
      body: Buffer.from('<script>throw new Error("never execute")</script>'),
      mime: 'text/html',
      content: '<script>throw new Error("never execute")</script>',
    },
    { body: Buffer.from('\0binary'), mime: 'application/octet-stream', content: null },
    { body: Buffer.from([0xff, 0xfe, 0xfd]), mime: 'application/octet-stream', content: null },
    { body: Buffer.from('binary image'), mime: 'image/png', content: null },
    { body: Buffer.alloc(0), mime: 'text/plain', content: '' },
  ])('returns inert text or no binary preview for $mime', async ({ body, mime, content }) => {
    publicFetch.mockImplementation(async (input) =>
      new URL(String(input)).pathname.endsWith('/files')
        ? Response.json({
            version: '1.0.0',
            files: [{ path: 'preview', size: body.length, sha256: createHash('sha256').update(body).digest('hex') }],
          })
        : new Response(body, { headers: { 'content-type': mime } })
    );
    expect(await service.file({ ...REF, version: '1.0.0', path: 'preview' })).toEqual({ path: 'preview', content });
  });

  it('rejects a preview when the returned bytes do not match its fixed-version file hash', async () => {
    const original = publicFetch.getMockImplementation();
    publicFetch.mockImplementation((...args) =>
      new URL(String(args[0])).pathname.endsWith('/file')
        ? Promise.resolve(new Response(README.replace('PDF editing', 'PDF editiNg')))
        : original?.(...args)
    );
    await expect(service.file({ ...REF, version: '1.0.0', path: 'SKILL.md' })).rejects.toMatchObject({
      code: 'SKILL_MARKET_INTEGRITY_MISMATCH',
    });
  });

  it('downloads the selected version as a ZIP without importing a local skill', async () => {
    const downloaded = await service.download({ ...REF, version: '1.0.0' });
    expect(downloaded).toEqual({ fileName: 'remote-pdf-1.0.0.zip', content: storedZip(files).toString('base64') });
    const request = new URL(String(publicFetch.mock.calls[0][0]));
    expect([request.pathname, Object.fromEntries(request.searchParams)]).toEqual([
      '/api/v1/download',
      { ...REF, version: '1.0.0' },
    ]);
    expect(coreRequest).not.toHaveBeenCalled();
  });

  it.each([
    { response: () => new Response(null, { status: 404 }), code: 'SKILL_MARKET_VERSION_UNAVAILABLE' },
    {
      response: () => new Response('large', { headers: { 'content-length': String(100 * 1024 * 1024 + 1) } }),
      code: 'SKILL_MARKET_SIZE_LIMIT_EXCEEDED',
    },
    { response: () => new Response(''), code: 'SKILL_MARKET_INVALID_PACKAGE' },
  ])('rejects failed or empty package downloads and clears staging: $code', async ({ response, code }) => {
    publicFetch.mockResolvedValueOnce(response());
    await expect(service.download({ ...REF, version: '1.0.0' })).rejects.toMatchObject({ code });
    expect(await fs.readdir(path.join(temporary, 'market', 'staging'))).toEqual([]);
  });

  it.each([
    { ...REF, version: '' },
    { ...REF, version: '1.0.0\n' },
    { ...REF, slug: '../other', version: '1.0.0' },
  ])('rejects invalid package download references before requesting upstream: %j', async (request) => {
    await expect(service.download(request)).rejects.toMatchObject({ code: 'SKILL_MARKET_INVALID_REQUEST' });
    expect(publicFetch).not.toHaveBeenCalled();
  });

  it('discards a downloaded archive if the account changes while downloading', async () => {
    publicFetch.mockImplementationOnce(async () => {
      owner = 'user-b';
      return new Response(storedZip(files));
    });
    await expect(service.download({ ...REF, version: '1.0.0' })).rejects.toMatchObject({
      code: 'SKILL_MARKET_IDENTITY_CHANGED',
    });
    expect(await fs.readdir(path.join(temporary, 'market', 'staging'))).toEqual([]);
  });

  it('returns the complete version history while preserving timestamps in milliseconds', async () => {
    expect(await service.versions(REF)).toEqual([
      { version: '1.0.1', versionId: 2, createdAt: 1795052394782, changelog: 'Improved guidance' },
      { version: '1.0.0', versionId: 1, createdAt: 1794913827750, changelog: 'Initial release' },
    ]);
    expect(new URL(String(publicFetch.mock.calls[0][0])).searchParams.get('namespace')).toBe(REF.namespace);
  });

  it.each([{ versions: {} }, { versions: [{ changelog: 'Missing version' }] }])(
    'keeps malformed version history responses as errors',
    async (payload) => {
      publicFetch.mockResolvedValue(Response.json(payload));
      await expect(service.versions(REF)).rejects.toMatchObject({
        code: 'SKILL_MARKET_NETWORK_ERROR',
        retryable: true,
      });
    }
  );

  it('returns TRACE dimension details separately from security scan reports', async () => {
    const evaluation = await service.evaluation(REF);
    expect(evaluation).toMatchObject({
      createdAt: EVALUATION.createdAt,
      updatedAt: EVALUATION.updatedAt,
      versionId: EVALUATION.versionId,
      summary: 'Technical summary',
      userSummary: 'Reader summary',
    });
    expect(evaluation?.dimensions).toEqual(
      Object.entries(EVALUATION.dimensions).map(([key, value]) => ({
        key,
        reason: value.reason,
        userReason: value.userReason,
        items: [{ key: 'sample', ...value.items.sample }],
      }))
    );
  });

  it.each([
    { timestamp: 0, expected: null },
    { timestamp: 1795052394782.5, expected: null },
    { timestamp: 8_640_000_000_000_001, expected: null },
    { timestamp: 8_640_000_000_000_000, expected: 8_640_000_000_000_000 },
  ])(
    'keeps report and version dates within the valid JavaScript Date range: $timestamp',
    async ({ timestamp, expected }) => {
      publicFetch.mockImplementation(async (input) =>
        new URL(String(input)).pathname.endsWith('/versions')
          ? Response.json({ versions: [{ version: '1.0.0', createdAt: timestamp }] })
          : Response.json({ ...EVALUATION, createdAt: timestamp, updatedAt: timestamp })
      );
      expect((await service.versions(REF))[0].createdAt).toBe(expected);
      expect(await service.evaluation(REF)).toMatchObject({ createdAt: expected, updatedAt: expected });
    }
  );

  it.each([
    { score: 0, expected: 0 },
    { score: 5, expected: 5 },
    { score: -1, expected: null },
    { score: 5.1, expected: null },
    { score: Infinity, expected: null },
    { score: '5', expected: null },
  ])('preserves valid TRACE scores and rejects invalid score values: $score', async ({ score, expected }) => {
    const payload = structuredClone(EVALUATION);
    Object.assign(payload.dimensions.trust.items.sample, { score });
    publicFetch.mockResolvedValue(Response.json(payload));
    expect((await service.evaluation(REF))?.dimensions[0].items[0].score).toBe(expected);
  });

  it('returns no TRACE report for HTTP 404 without concealing network or malformed-response failures', async () => {
    publicFetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
    expect(await service.evaluation(REF)).toBeNull();
    publicFetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(service.evaluation(REF)).rejects.toMatchObject({
      code: 'SKILL_MARKET_NETWORK_ERROR',
      retryable: true,
    });
    publicFetch.mockResolvedValueOnce(Response.json({ securityReports: {} }));
    await expect(service.evaluation(REF)).rejects.toMatchObject({
      code: 'SKILL_MARKET_NETWORK_ERROR',
      retryable: true,
    });
  });

  it('loads the exact displayed version and extracts declared dependencies', async () => {
    const detail = await service.detail(REF);
    expect(detail.dependencies).toEqual({ bins: ['nano-pdf'], env: ['GEMINI_API_KEY'], platforms: [] });
    expect(publicFetch.mock.calls.map((call) => String(call[0])).find((url) => url.includes('/file?'))).toContain(
      'version=1.0.0'
    );
  });

  it('preserves basic details after a README failure and fetches it again on retry', async () => {
    const original = publicFetch.getMockImplementation();
    let failReadme = true;
    publicFetch.mockImplementation((...args) => {
      if (failReadme && new URL(String(args[0])).pathname.endsWith('/file')) {
        return Promise.resolve(new Response(null, { status: 503 }));
      }
      return original?.(...args);
    });
    const detail = await service.detail({ ...REF, language: 'zh-CN' });
    expect(detail).toMatchObject({
      coordinate: '@publisher/remote-pdf',
      name: 'PDF editor',
      version: '1.0.0',
      readme: '',
      readmeZh: null,
    });
    expect(detail.dependencies).toEqual({ bins: [], env: [], platforms: [] });
    failReadme = false;
    expect((await service.detail({ ...REF, language: 'zh-CN' })).readme).toBe(README);
  });

  it('keeps a missing fixed README version as an explicit error', async () => {
    const original = publicFetch.getMockImplementation();
    publicFetch.mockImplementation((...args) =>
      new URL(String(args[0])).pathname.endsWith('/file')
        ? Promise.resolve(new Response(null, { status: 404 }))
        : original?.(...args)
    );
    await expect(service.detail(REF)).rejects.toMatchObject({ code: 'SKILL_MARKET_VERSION_UNAVAILABLE' });
  });

  it('follows the official COS redirect for a versioned skill README', async () => {
    const original = publicFetch.getMockImplementation();
    publicFetch.mockImplementation((...args) => {
      const url = new URL(String(args[0]));
      if (url.hostname === 'skillhub-1388575217.cos.accelerate.myqcloud.com')
        return Promise.resolve(new Response(README));
      if (url.pathname.endsWith('/file'))
        return Promise.resolve(
          new Response(null, {
            status: 302,
            headers: {
              location:
                'https://skillhub-1388575217.cos.accelerate.myqcloud.com/skills/remote-pdf/1.0.0/files/SKILL.md',
            },
          })
        );
      return original?.(...args);
    });
    expect((await service.detail(REF)).readme).toBe(README);
    expect(publicFetch.mock.calls.some((call) => String(call[0]).includes('.cos.accelerate.myqcloud.com/'))).toBe(true);
  });

  it.each([true, false])(
    'registers a verified skill and remembers its local name when metadata is declared: %s',
    async (metadataDeclared) => {
      if (!metadataDeclared) delete manifestFiles['_meta.json'];
      const result = await finished(await service.install(INSTALL));
      expect(result).toMatchObject({ phase: 'succeeded', localSkillName: 'local-pdf', version: '1.0.0' });
      expect(coreRequest.mock.calls.filter((call) => call[1] === '/api/skills/import')).toHaveLength(1);
      const detail = await service.detail(REF);
      expect(detail.installation).toEqual({
        state: 'installed',
        localSkillName: 'local-pdf',
        installedVersion: '1.0.0',
      });
    }
  );

  it('accepts marketplace-generated root metadata and detects later changes to its actual installed bytes', async () => {
    files['_meta.json'] = JSON.stringify(GENERATED_METADATA, null, 2);
    manifestFiles['_meta.json'] = JSON.stringify(
      { ...GENERATED_METADATA, ownerId: '739420', version: '1.0.11', publishedAt: 1792771199378 },
      null,
      2
    );

    expect((await finished(await service.install(INSTALL))).phase).toBe('succeeded');
    await fs.writeFile(
      path.join(locals[0].location, '_meta.json'),
      JSON.stringify({ ...GENERATED_METADATA, ownerId: '825471' }, null, 2)
    );
    expect((await service.detail(REF)).installation.state).toBe('modified');
  });

  it.each([
    { issue: 'a different skill', metadata: { ...GENERATED_METADATA, slug: 'another-skill' } },
    { issue: 'a different version', metadata: { ...GENERATED_METADATA, version: '2.0.0' } },
    { issue: 'extra executable data', metadata: { ...GENERATED_METADATA, script: 'process.exit(1)' } },
    { issue: 'an invalid owner type', metadata: { ...GENERATED_METADATA, ownerId: 825470 } },
    { issue: 'an invalid publication time', metadata: { ...GENERATED_METADATA, publishedAt: '1794913827750' } },
  ])('rejects generated-looking metadata with $issue before import', async ({ metadata }) => {
    files['_meta.json'] = JSON.stringify(metadata);
    expect(await finished(await service.install(INSTALL))).toMatchObject({
      phase: 'failed',
      error: { code: 'SKILL_MARKET_INTEGRITY_MISMATCH' },
    });
    expect(coreRequest.mock.calls.some((call) => call[1] === '/api/skills/import')).toBe(false);
  });

  it.each([
    {
      issue: 'skill content with a different hash but the same size',
      archive: { 'SKILL.md': README.replace('PDF editing', 'PDF editiNg') },
      manifest: { 'SKILL.md': README },
    },
    {
      issue: 'a missing manifest file even when metadata keeps the file count equal',
      archive: { 'SKILL.md': README },
      manifest: { 'SKILL.md': README, 'references/guide.md': 'Required guide' },
    },
    {
      issue: 'an undeclared script',
      archive: { 'SKILL.md': README, 'scripts/install.js': 'process.exit(1);' },
      manifest: { 'SKILL.md': README },
    },
    {
      issue: 'undeclared metadata outside the skill root',
      archive: { 'SKILL.md': README, 'references/_meta.json': '{}' },
      manifest: { 'SKILL.md': README },
    },
    {
      issue: 'declared metadata with a different hash but the same size',
      archive: { 'SKILL.md': README, '_meta.json': '{"version":"1.0.0","ownerId":"b"}' },
      manifest: { 'SKILL.md': README, '_meta.json': '{"version":"1.0.0","ownerId":"a"}' },
    },
    {
      issue: 'a missing business file beside generated metadata',
      archive: { 'SKILL.md': README, '_meta.json': JSON.stringify(GENERATED_METADATA) },
      manifest: { 'SKILL.md': README, '_meta.json': '{"version":"1.0.0"}', 'scripts/required.js': 'Required script' },
    },
    {
      issue: 'an undeclared script beside generated metadata',
      archive: {
        'SKILL.md': README,
        '_meta.json': JSON.stringify(GENERATED_METADATA),
        'scripts/extra.js': 'process.exit(1)',
      },
      manifest: { 'SKILL.md': README, '_meta.json': '{"version":"1.0.0"}' },
    },
  ])('rejects $issue before import', async ({ archive, manifest }) => {
    files = { '_meta.json': JSON.stringify({ version: '1.0.0' }), ...archive };
    manifestFiles = manifest;
    const result = await finished(await service.install(INSTALL));
    expect(result).toMatchObject({ phase: 'failed', error: { code: 'SKILL_MARKET_INTEGRITY_MISMATCH' } });
    expect(coreRequest.mock.calls.some((call) => call[1] === '/api/skills/import')).toBe(false);
  });

  it('persists marketplace display metadata under the internal name and serves its icon offline after restart', async () => {
    displayName = '育儿专家';
    iconUrl = ICON_URL;
    await finished(await service.install(INSTALL));
    restartService();
    publicFetch.mockClear();
    publicFetch.mockRejectedValue(new Error('Offline'));

    expect(await service.localMetadata()).toEqual({
      'local-pdf': { displayName: '育儿专家', iconUrl: `data:image/png;base64,${ICON.toString('base64')}` },
    });
    expect(locals[0].name).toBe('local-pdf');
    expect(publicFetch).not.toHaveBeenCalled();
  });

  it('backfills a verified legacy receipt without reinstalling or fetching a README', async () => {
    await finished(await service.install(INSTALL));
    const store = new MarketStore(path.join(temporary, 'market'));
    await store.update(owner, (data) => {
      const receipt = data.receipts['@publisher/remote-pdf'];
      delete receipt.displayName;
      delete receipt.iconUrl;
      delete receipt.metadataAttemptedAt;
    });
    displayName = '育儿专家';
    restartService();
    publicFetch.mockClear();

    const [first, second] = await Promise.all([service.localMetadata(), service.localMetadata()]);

    expect(first).toEqual({ 'local-pdf': { displayName: '育儿专家', iconUrl: null } });
    expect(second).toEqual(first);
    expect(publicFetch.mock.calls.map((call) => new URL(String(call[0])).pathname)).toEqual([
      '/api/v1/skills/remote-pdf',
    ]);
  });

  it.each([false, true])(
    'preserves the name after an icon failure and retries after recovery, including a legacy null receipt: %s',
    async (legacyReceipt) => {
      displayName = '育儿专家';
      iconUrl = ICON_URL;
      const original = publicFetch.getMockImplementation();
      publicFetch.mockImplementation((...args) =>
        String(args[0]) === ICON_URL ? Promise.resolve(new Response(null, { status: 503 })) : original?.(...args)
      );
      await finished(await service.install(INSTALL));
      if (legacyReceipt) {
        await new MarketStore(path.join(temporary, 'market')).update(owner, (data) => {
          const receipt = data.receipts['@publisher/remote-pdf'];
          receipt.iconUrl = null;
          delete receipt.displayMetadataVersion;
        });
        restartService();
      }
      expect(await service.localMetadata()).toEqual({ 'local-pdf': { displayName: '育儿专家', iconUrl: null } });
      publicFetch.mockImplementation(original!);
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 900_001);

      expect(await service.localMetadata()).toEqual({
        'local-pdf': { displayName: '育儿专家', iconUrl: `data:image/png;base64,${ICON.toString('base64')}` },
      });
    }
  );

  it('immediately repairs a recent legacy null icon with a valid PNG larger than the previous cache limit', async () => {
    displayName = '育儿专家';
    await finished(await service.install(INSTALL));
    await new MarketStore(path.join(temporary, 'market')).update(owner, (data) => {
      const receipt = data.receipts['@publisher/remote-pdf'];
      receipt.metadataAttemptedAt = Date.now();
      delete receipt.displayMetadataVersion;
    });
    iconUrl = ICON_URL;
    const comment = Buffer.from(`Comment\0${'x'.repeat(768 * 1024)}`);
    const chunk = Buffer.alloc(comment.length + 12);
    chunk.writeUInt32BE(comment.length);
    chunk.write('tEXt', 4);
    comment.copy(chunk, 8);
    chunk.writeUInt32BE(crc32(chunk.subarray(4, comment.length + 8)), comment.length + 8);
    const png = Buffer.concat([ICON.subarray(0, -12), chunk, ICON.subarray(-12)]);
    const original = publicFetch.getMockImplementation();
    publicFetch.mockImplementation((...args) =>
      String(args[0]) === ICON_URL
        ? Promise.resolve(new Response(png, { headers: { 'content-type': 'image/png' } }))
        : original?.(...args)
    );
    restartService();

    const metadata = (await service.localMetadata())['local-pdf'];
    const cachedIcon = Buffer.from(metadata.iconUrl?.split(',')[1] ?? '', 'base64');
    expect(metadata.displayName).toBe('育儿专家');
    expect(createHash('sha256').update(cachedIcon).digest('hex')).toBe(createHash('sha256').update(png).digest('hex'));
    expect(coreRequest.mock.calls.filter((call) => call[1] === '/api/skills/import')).toHaveLength(1);
  });

  it('keeps failed legacy metadata backfills optional and throttles retries across restarts', async () => {
    await finished(await service.install(INSTALL));
    await new MarketStore(path.join(temporary, 'market')).update(owner, (data) => {
      const receipt = data.receipts['@publisher/remote-pdf'];
      delete receipt.displayName;
      delete receipt.metadataAttemptedAt;
    });
    restartService();
    publicFetch.mockClear();
    publicFetch.mockRejectedValue(new Error('Offline'));

    expect(await service.localMetadata()).toEqual({});
    restartService();
    expect(await service.localMetadata()).toEqual({});
    expect(publicFetch).toHaveBeenCalledTimes(1);
  });

  it('never attaches marketplace metadata to altered, invalidated, unmanaged, or other-account skills', async () => {
    await finished(await service.install(INSTALL));
    owner = 'user-b';
    expect(await service.localMetadata()).toEqual({});
    owner = 'user-a';
    await fs.writeFile(path.join(locals[0].location, 'SKILL.md'), 'Changed locally');
    expect(await service.localMetadata()).toEqual({});
    await fs.writeFile(path.join(locals[0].location, 'SKILL.md'), README);
    await service.invalidateLocalSkill('local-pdf');
    expect(await service.localMetadata()).toEqual({});
  });

  it.each([
    { mime: 'image/svg+xml', body: Buffer.from('<svg/>'), length: undefined },
    { mime: 'image/png', body: Buffer.from('<svg/>'), length: undefined },
    { mime: 'image/png', body: ICON, length: String(2 * 1024 * 1024 + 1) },
    { mime: 'image/png', body: Buffer.alloc(2 * 1024 * 1024 + 1), length: undefined },
  ])('rejects unsupported, forged, or oversized cached icon data: $mime / $length', async ({ mime, body, length }) => {
    const fetchIcon = vi.fn(
      async () =>
        new Response(body, { headers: { 'content-type': mime, ...(length ? { 'content-length': length } : {}) } })
    );
    const client = new SkillHubClient(fetchIcon as typeof fetch);
    expect(await client.iconData(ICON_URL)).toBeNull();
  });

  it.each(['https://127.0.0.1/icon.png', 'http://api.skillhub.cn/icon.png', 'https://api.skillhub.cn:8443/icon.png'])(
    'never fetches an icon from an untrusted target %s',
    async (url) => {
      const fetchIcon = vi.fn();
      const client = new SkillHubClient(fetchIcon as typeof fetch);
      await expect(client.iconData(url)).rejects.toMatchObject({ code: 'SKILL_MARKET_NETWORK_ERROR' });
      expect(fetchIcon).not.toHaveBeenCalled();
    }
  );

  it('rejects icon redirects to private or untrusted destinations before fetching them', async () => {
    const fetchIcon = vi.fn(
      async () => new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/private' } })
    );
    const client = new SkillHubClient(fetchIcon as typeof fetch);
    await expect(client.iconData(ICON_URL)).rejects.toMatchObject({ code: 'SKILL_MARKET_NETWORK_ERROR' });
    expect(fetchIcon).toHaveBeenCalledTimes(1);
  });

  it.each([
    { metadata: '{"version":"2.0.0"}', code: 'SKILL_MARKET_INTEGRITY_MISMATCH' },
    { metadata: '{invalid', code: 'SKILL_MARKET_INVALID_PACKAGE' },
    { metadata: 'null', code: 'SKILL_MARKET_INVALID_PACKAGE' },
    { metadata: '[]', code: 'SKILL_MARKET_INVALID_PACKAGE' },
    { metadata: '42', code: 'SKILL_MARKET_INVALID_PACKAGE' },
  ])('rejects invalid platform metadata $metadata before import', async ({ metadata, code }) => {
    delete manifestFiles['_meta.json'];
    files['_meta.json'] = metadata;
    const result = await finished(await service.install(INSTALL));
    expect(result).toMatchObject({ phase: 'failed', error: { code } });
    expect(coreRequest.mock.calls.some((call) => call[1] === '/api/skills/import')).toBe(false);
  });

  it('detects local changes to platform metadata that was absent from the manifest', async () => {
    delete manifestFiles['_meta.json'];
    expect((await finished(await service.install(INSTALL))).phase).toBe('succeeded');
    await fs.writeFile(path.join(locals[0].location, '_meta.json'), '{"version":"2.0.0"}');
    expect((await service.detail(REF)).installation.state).toBe('modified');
  });

  it('deduplicates simultaneous submissions and does not reinstall the same source', async () => {
    const [first, second] = await Promise.all([service.install(INSTALL), service.install(INSTALL)]);
    expect(first.operationId).toBe(second.operationId);
    await finished(first);
    const repeated = await service.install({ ...INSTALL, requestId: 'install-request-2' });
    expect(repeated.phase).toBe('succeeded');
    expect(coreRequest.mock.calls.filter((call) => call[1] === '/api/skills/import')).toHaveLength(1);
  });

  it('rejects a different source or unmanaged skill that has the same frontmatter name', async () => {
    locals.push({ name: 'local-pdf', location: path.join(temporary, 'existing'), source: 'custom' });
    const result = await finished(await service.install(INSTALL));
    expect(result).toMatchObject({
      phase: 'failed',
      error: { code: 'SKILL_MARKET_NAME_CONFLICT', details: { localSkillName: 'local-pdf' } },
    });
    expect(coreRequest.mock.calls.some((call) => call[1] === '/api/skills/import')).toBe(false);
  });

  it('stops before import when the account changes during download', async () => {
    const original = publicFetch.getMockImplementation();
    publicFetch.mockImplementation(async (...args) => {
      const response = await original?.(...args);
      if (String(args[0]).includes('/download?')) {
        owner = 'user-b';
        identityGeneration += 1;
      }
      return response;
    });
    const operation = await service.install(INSTALL);
    await vi.waitFor(() => expect(owner).toBe('user-b'), { interval: 10 });
    owner = 'user-a';
    const result = await finished(operation);
    expect(result.phase).toBe('cancelled');
    expect(coreRequest.mock.calls.some((call) => call[1] === '/api/skills/import')).toBe(false);
  });

  it('keeps an imported skill recoverable when source registration cannot be persisted', async () => {
    displayName = '育儿专家';
    iconUrl = ICON_URL;
    const original = fs.rename.bind(fs);
    let blockRegistration = true;
    vi.spyOn(fs, 'rename').mockImplementation(async (source, target) => {
      if (blockRegistration && locals.length && String(target).endsWith('installations.json'))
        throw new Error('Disk unavailable');
      return original(source, target);
    });
    const result = await finished(await service.install(INSTALL));
    expect(result.phase).toBe('registration_pending');
    expect((await service.active())[0].operationId).toBe(result.operationId);
    blockRegistration = false;
    expect((await service.recover({ operationId: result.operationId })).phase).toBe('succeeded');
    expect(await service.localMetadata()).toEqual({
      'local-pdf': { displayName: '育儿专家', iconUrl: `data:image/png;base64,${ICON.toString('base64')}` },
    });
  });

  it('does not falsely claim ownership after a registered skill is changed', async () => {
    await finished(await service.install(INSTALL));
    await fs.writeFile(path.join(locals[0].location, 'SKILL.md'), 'Changed locally');
    expect((await service.detail(REF)).installation.state).toBe('modified');
  });

  it('rejects wrong-version manifests without calling import', async () => {
    const original = publicFetch.getMockImplementation();
    publicFetch.mockImplementation((...args) =>
      String(args[0]).includes('/files?')
        ? Promise.resolve(Response.json({ version: '2.0.0', files: [] }))
        : original?.(...args)
    );
    const result = await finished(await service.install(INSTALL));
    expect(result.error?.code).toBe('SKILL_MARKET_INTEGRITY_MISMATCH');
    expect(coreRequest.mock.calls.some((call) => call[1] === '/api/skills/import')).toBe(false);
  });

  it('rejects redirect destinations outside the official package hosts', async () => {
    const original = publicFetch.getMockImplementation();
    publicFetch.mockImplementation((...args) =>
      String(args[0]).includes('/download?')
        ? Promise.resolve(
            new Response(null, { status: 302, headers: { location: 'https://attacker.example/package.zip' } })
          )
        : original?.(...args)
    );
    expect((await finished(await service.install(INSTALL))).phase).toBe('failed');
    expect(publicFetch.mock.calls.some((call) => String(call[0]).includes('attacker.example'))).toBe(false);
  });

  it.each(['../escape.txt', '/absolute.txt', 'C:/escape.txt', 'folder/CON.txt'])(
    'rejects unsafe ZIP member %s',
    async (member) => {
      const archive = path.join(temporary, 'bad.zip');
      await fs.writeFile(archive, storedZip({ [member]: 'bad', 'SKILL.md': README }));
      await expect(
        extractSkillPackage(archive, path.join(temporary, 'unpacked'), { maxFileBytes: 1024, maxTotalBytes: 2048 })
      ).rejects.toMatchObject({ code: 'SKILL_MARKET_INVALID_PACKAGE' });
    }
  );

  it('rejects expanded-size limits and package contents that do not match the manifest', async () => {
    const archive = path.join(temporary, 'large.zip');
    await fs.writeFile(archive, storedZip({ 'SKILL.md': README }));
    await expect(
      extractSkillPackage(archive, path.join(temporary, 'unpacked'), { maxFileBytes: 10, maxTotalBytes: 100 })
    ).rejects.toMatchObject({ code: 'SKILL_MARKET_SIZE_LIMIT_EXCEEDED' });
    expect(() =>
      verifySkillPackage([{ path: 'SKILL.md', size: 10, sha256: 'a' }], [{ path: 'SKILL.md', size: 10, sha256: 'b' }])
    ).toThrow('SKILL_MARKET_INTEGRITY_MISMATCH');
  });

  it('returns an explicit rate-limit error with bounded retry metadata', async () => {
    publicFetch.mockResolvedValue(new Response(null, { status: 429, headers: { 'retry-after': '30' } }));
    await expect(service.categories()).rejects.toMatchObject({
      code: 'SKILL_MARKET_RATE_LIMITED',
      details: { retryAfter: 30 },
    });
  });

  it('rejects malformed IPC references, query shapes and operation dictionary keys', async () => {
    await expect(
      service.detail({ namespace: undefined, slug: undefined } as unknown as typeof REF)
    ).rejects.toMatchObject({ code: 'SKILL_MARKET_INVALID_REQUEST' });
    await expect(
      service.list({ page: 1, pageSize: 24, keyword: 123 } as unknown as Parameters<typeof service.list>[0])
    ).rejects.toMatchObject({ code: 'SKILL_MARKET_INVALID_REQUEST' });
    await expect(
      service.list({ page: 1, pageSize: 24, sort: 'score' } as unknown as Parameters<typeof service.list>[0])
    ).rejects.toMatchObject({ code: 'SKILL_MARKET_INVALID_REQUEST' });
    await expect(service.status({ operationId: 'constructor' })).rejects.toMatchObject({
      code: 'SKILL_MARKET_INVALID_REQUEST',
    });
    await expect(service.recover({ operationId: '__proto__' })).rejects.toMatchObject({
      code: 'SKILL_MARKET_INVALID_REQUEST',
    });
    expect(publicFetch).not.toHaveBeenCalled();
  });
});
