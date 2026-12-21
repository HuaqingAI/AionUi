/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import type { RemoteAuthControllerOptions } from '@aionui/web-host';
import type { CoreRequestContext } from '@process/services/hth/coreIdentityService';
import type {
  MarketAccountContext,
  SkillMarketServiceOptions,
} from '@process/services/skills/market/SkillMarketService';
import { initSkillMarketBridge } from '@process/bridge/applicationBridgeCore';

const mocks = vi.hoisted(() => ({
  createService: vi.fn(),
  handlers: new Map<string, (params?: unknown) => unknown>(),
  invoke: vi.fn(),
}));

vi.mock('@/common', () => {
  const providers = (group: string, names: string[]) =>
    Object.fromEntries(
      names.map((name) => [
        name,
        {
          provider: (handler: (params?: unknown) => unknown) => mocks.handlers.set(`${group}.${name}`, handler),
          invoke: mocks.invoke,
        },
      ])
    );
  return {
    ipcBridge: {
      skillMarket: providers('market', [
        'capabilities',
        'categories',
        'list',
        'detail',
        'files',
        'file',
        'download',
        'versions',
        'evaluation',
        'install',
        'status',
        'active',
        'recover',
        'localMetadata',
      ]),
      skillMutations: providers('mutation', ['import', 'delete']),
    },
  };
});
vi.mock('@process/services/skills', () => ({ createSkillFileService: vi.fn() }));
vi.mock('@process/utils/initStorage', () => ({ getSystemDir: vi.fn(), ProcessEnv: {} }));
vi.mock('@process/utils', () => ({
  copyDirectoryRecursively: vi.fn(),
  getConfigPath: vi.fn(),
  getDataPath: vi.fn(),
  resolveCliSafePath: vi.fn(),
}));
vi.mock('@process/services/skills/market', async () => {
  const errors = await import('@process/services/skills/market/errors');
  return {
    createSkillMarketService: mocks.createService,
    SkillMarketError: errors.SkillMarketError,
    toSkillMarketError: errors.marketError,
  };
});

type RemoteContext = Parameters<NonNullable<RemoteAuthControllerOptions['skillMarket']>>[2];
const QUERY = { page: 1, pageSize: 24, keyword: 'PDF', category: 'office', sort: 'stars' };
const INSTALL = { namespace: 'publisher', slug: 'pdf', expectedVersion: '1.0.0', requestId: 'web-install-request' };

function remoteContext(id: string, assertActive = vi.fn(async () => undefined)): RemoteContext {
  return { identity: { id, username: id }, assertActive };
}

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

/** Emulate Core's scan endpoint for the simple, explicitly authored frontmatter fixtures below. */
async function scanSkillFixtures(root: string): Promise<Array<{ name: string; path: string; description: string }>> {
  const skills: Array<{ name: string; path: string; description: string }> = [];
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    const entryPath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      skills.push(...(await scanSkillFixtures(entryPath)));
    } else if (entry.isFile() && entry.name.toLowerCase() === 'skill.md') {
      const content = await fs.readFile(entryPath, 'utf8');
      const name = /^name: (.+)$/m.exec(content)?.[1];
      if (!name) throw new Error('Invalid skill test fixture');
      skills.push({ name, path: root, description: 'Import fixture' });
    }
  }
  return skills;
}

describe('desktop-hosted Web marketplace bridge', () => {
  let serviceOptions: SkillMarketServiceOptions;
  let captureCore: ReturnType<typeof vi.fn<() => Promise<CoreRequestContext>>>;
  let fetchCore: ReturnType<typeof vi.fn<CoreRequestContext['fetch']>>;
  let afterCapture: ReturnType<typeof vi.fn<(context: MarketAccountContext) => Promise<void>>>;
  let withSkillMutation: ReturnType<typeof vi.fn>;
  let invalidateLocalSkill: ReturnType<typeof vi.fn>;

  function coreContext(scope: string): CoreRequestContext {
    return {
      scope,
      generation: `${scope}:1`,
      assertCurrent: vi.fn(),
      fetch: (path, init) => fetchCore(path, init),
    };
  }

  async function readFromCore(): Promise<unknown> {
    const context = await serviceOptions.captureContext();
    await afterCapture(context);
    return context.request('GET', '/api/skills');
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.handlers.clear();
    mocks.invoke.mockImplementation(() => {
      throw new Error('Main process must not invoke its own IPC provider');
    });
    fetchCore = vi.fn(async () => Response.json({ success: true, data: { skills: ['pdf'] } }));
    captureCore = vi.fn(async () => coreContext('account-a'));
    afterCapture = vi.fn(async () => undefined);
    withSkillMutation = vi.fn(async (action: (context: MarketAccountContext) => Promise<unknown>) =>
      action(await serviceOptions.captureContext())
    );
    invalidateLocalSkill = vi.fn(async () => undefined);
    mocks.createService.mockImplementation((options: SkillMarketServiceOptions) => {
      serviceOptions = options;
      return {
        categories: vi.fn(async () => [{ key: 'office', name: 'Office', nameEn: 'Office' }]),
        list: vi.fn(readFromCore),
        detail: vi.fn(readFromCore),
        files: vi.fn(readFromCore),
        file: vi.fn(readFromCore),
        download: vi.fn(readFromCore),
        versions: vi.fn(readFromCore),
        evaluation: vi.fn(readFromCore),
        status: vi.fn(readFromCore),
        active: vi.fn(readFromCore),
        recover: vi.fn(readFromCore),
        localMetadata: vi.fn(readFromCore),
        install: vi.fn(async (request: unknown) => {
          const context = await serviceOptions.captureContext();
          await afterCapture(context);
          return context.request('POST', '/api/skills/import', request);
        }),
        withSkillMutation,
        invalidateLocalSkill,
      };
    });
  });

  it('shares one service between the direct metadata reader, native provider and Web reader', async () => {
    const bridge = initSkillMarketBridge({ dataDir: '/market', captureContext: captureCore });
    const expected = { success: true, data: { skills: ['pdf'] } };

    expect(await bridge.localMetadata()).toEqual(expected);
    expect(await mocks.handlers.get('market.localMetadata')?.()).toEqual(expected);
    expect(await bridge.remoteRequest('list', QUERY, remoteContext('account-a'))).toEqual(expected);
    expect(mocks.createService).toHaveBeenCalledOnce();
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it('shares version-pinned ZIP downloads between native and remote readers', async () => {
    const bridge = initSkillMarketBridge({ dataDir: '/market', captureContext: captureCore });
    const archive = { fileName: 'pdf-1.0.0.zip', content: 'UEs=' };
    const download = mocks.createService.mock.results[0].value.download;
    download.mockResolvedValue(archive);
    const request = { namespace: 'publisher', slug: 'pdf', version: '1.0.0' };

    expect(await mocks.handlers.get('market.download')?.(request)).toEqual({ success: true, data: archive });
    expect(await bridge.remoteRequest('download', request, remoteContext('account-a'))).toEqual({
      success: true,
      data: archive,
    });
    expect(download).toHaveBeenCalledWith(request);
  });

  it('keeps the marketplace mutation result envelope and sends only the supplied request to Core', async () => {
    fetchCore.mockResolvedValueOnce(
      Response.json({ success: true, data: { operationId: 'operation-1', phase: 'queued' } })
    );
    const bridge = initSkillMarketBridge({ dataDir: '/market', captureContext: captureCore });

    expect(await bridge.remoteRequest('install', INSTALL, remoteContext('account-a'))).toEqual({
      success: true,
      data: { operationId: 'operation-1', phase: 'queued' },
    });
    expect(fetchCore).toHaveBeenCalledWith(
      '/api/skills/import',
      expect.objectContaining({ method: 'POST', body: JSON.stringify(INSTALL) })
    );
  });

  it.each([{ phase: 'succeeded' }, { localSkillName: 'existing-user-skill' }])(
    'rejects untrusted internal installation fields before dispatching a Core mutation: %j',
    async (internalFields) => {
      const bridge = initSkillMarketBridge({ dataDir: '/market', captureContext: captureCore });

      expect(
        await bridge.remoteRequest('install', { ...INSTALL, ...internalFields }, remoteContext('account-a'))
      ).toMatchObject({ success: false, error: { code: 'SKILL_MARKET_INVALID_REQUEST' } });
      expect(fetchCore).not.toHaveBeenCalled();
    }
  );

  it('rejects an account mismatch before Core can mutate and does not retain the remote identity for native calls', async () => {
    const context = remoteContext('account-b');
    const bridge = initSkillMarketBridge({ dataDir: '/market', captureContext: captureCore });

    expect(await bridge.remoteRequest('install', INSTALL, context)).toMatchObject({
      success: false,
      error: { code: 'SKILL_MARKET_IDENTITY_CHANGED' },
    });
    expect(fetchCore).not.toHaveBeenCalled();
    vi.mocked(context.assertActive).mockClear();

    expect(await mocks.handlers.get('market.list')?.(QUERY)).toEqual({ success: true, data: { skills: ['pdf'] } });
    expect(context.assertActive).not.toHaveBeenCalled();
  });

  it('keeps overlapping remote account contexts separate while an earlier account capture is pending', async () => {
    let releaseFirst!: (context: CoreRequestContext) => void;
    captureCore
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseFirst = resolve;
          })
      )
      .mockResolvedValueOnce(coreContext('account-b'));
    const bridge = initSkillMarketBridge({ dataDir: '/market', captureContext: captureCore });
    const first = bridge.remoteRequest('list', QUERY, remoteContext('account-a'));
    await vi.waitFor(() => expect(captureCore).toHaveBeenCalledOnce());

    expect(await bridge.remoteRequest('list', QUERY, remoteContext('account-b'))).toEqual({
      success: true,
      data: { skills: ['pdf'] },
    });
    releaseFirst(coreContext('account-a'));
    expect(await first).toEqual({ success: true, data: { skills: ['pdf'] } });
  });

  it('awaits remote session validation immediately before a Core mutation and blocks revoked requests', async () => {
    const context = remoteContext('account-a');
    afterCapture.mockImplementationOnce(async () => {
      vi.mocked(context.assertActive).mockImplementation(async () => {
        await Promise.resolve();
        throw new Error('Session revoked');
      });
    });
    const bridge = initSkillMarketBridge({ dataDir: '/market', captureContext: captureCore });

    expect(await bridge.remoteRequest('install', INSTALL, context)).toMatchObject({ success: false });
    expect(fetchCore).not.toHaveBeenCalled();
  });

  it('withholds a Core response if the browser session expires while Core is responding', async () => {
    const context = remoteContext('account-a');
    fetchCore.mockImplementationOnce(async () => {
      vi.mocked(context.assertActive).mockRejectedValue(new Error('Session expired'));
      return Response.json({ success: true, data: { privateData: 'original-account-skills' } });
    });
    const bridge = initSkillMarketBridge({ dataDir: '/market', captureContext: captureCore });

    const result = await bridge.remoteRequest('list', QUERY, context);
    expect(result).toMatchObject({ success: false });
    expect(JSON.stringify(result)).not.toContain('original-account-skills');
  });

  it('sanitizes private transport failures before returning them to a browser', async () => {
    fetchCore.mockRejectedValueOnce(new Error('Bearer usable-secret-token C:/private/credentials.json'));
    const bridge = initSkillMarketBridge({ dataDir: '/market', captureContext: captureCore });

    const result = await bridge.remoteRequest('list', QUERY, remoteContext('account-a'));
    expect(result).toMatchObject({ success: false, error: { code: 'SKILL_MARKET_BACKEND_UNAVAILABLE' } });
    expect(JSON.stringify(result)).not.toMatch(/usable-secret-token|credentials\.json/);
  });

  it('coordinates Web deletion with marketplace writes and invalidates the affected receipt', async () => {
    fetchCore.mockResolvedValueOnce(Response.json({ success: true, data: { skill_name: 'demo' } }));
    const bridge = initSkillMarketBridge({ dataDir: '/market', captureContext: captureCore });

    expect(
      await bridge.remoteRequest('delete-local', { skill_name: 'demo' }, remoteContext('account-a'))
    ).toMatchObject({
      success: true,
    });
    expect(withSkillMutation).toHaveBeenCalledOnce();
    expect(fetchCore).toHaveBeenCalledWith('/api/skills/demo', expect.objectContaining({ method: 'DELETE' }));
    expect(invalidateLocalSkill).toHaveBeenCalledWith('demo', expect.objectContaining({ scope: 'account-a' }));
  });

  describe('built-in skill import protection', () => {
    let sandbox = '';
    let builtinRoot = '';
    let sourceRoot = '';
    let sourceSkill = '';

    beforeEach(async () => {
      sandbox = await fs.mkdtemp(path.join(os.tmpdir(), 'aionui-import-guard-'));
      builtinRoot = path.join(sandbox, 'builtin');
      sourceRoot = path.join(sandbox, 'source');
      sourceSkill = path.join(sourceRoot, 'renamed-directory');
      const builtinSkill = path.join(builtinRoot, 'auto-inject', 'skill-creator');
      await fs.mkdir(builtinSkill, { recursive: true });
      await fs.mkdir(sourceSkill, { recursive: true });
      await fs.writeFile(path.join(builtinSkill, 'SKILL.md'), '---\nname: skill-creator\n---\n\nBuiltin');
      await fs.writeFile(path.join(sourceSkill, 'SKILL.md'), '---\nname: skill-creator\n---\n\nImported override');
      fetchCore.mockImplementation(async (apiPath, init) => {
        if (apiPath === '/api/skills/paths') {
          return Response.json({
            data: { builtin_skills_dir: builtinRoot, user_skills_dir: path.join(sandbox, 'users') },
          });
        }
        if (apiPath === '/api/skills/import-limits') {
          return Response.json({ data: { max_file_bytes: 50 * 1024 * 1024, max_total_bytes: 200 * 1024 * 1024 } });
        }
        if (apiPath === '/api/skills/scan') {
          const params = JSON.parse(String(init?.body)) as { folder_path: string };
          return Response.json({ data: { skills: await scanSkillFixtures(params.folder_path) } });
        }
        if (apiPath === '/api/skills/import') {
          return Response.json({ data: { skill_name: 'user-demo', skill_names: ['user-demo'] } });
        }
        throw new Error('Unexpected Core request');
      });
    });

    afterEach(async () => {
      if (
        path.dirname(sandbox) !== path.resolve(os.tmpdir()) ||
        !path.basename(sandbox).startsWith('aionui-import-guard-')
      ) {
        throw new Error('Refusing to clean up outside the generated import sandbox');
      }
      await fs.rm(sandbox, { recursive: true, force: true });
    });

    it.each(['native', 'hosted-web'] as const)(
      'rejects a declared built-in name in a differently named directory for %s',
      async (transport) => {
        const bridge = initSkillMarketBridge({ dataDir: path.join(sandbox, 'market'), captureContext: captureCore });
        const request = { skill_path: sourceSkill };
        const result =
          transport === 'native'
            ? await mocks.handlers.get('mutation.import')?.(request)
            : await bridge.remoteRequest('import-local', request, remoteContext('account-a'));

        expect(result).toMatchObject({
          success: false,
          error: {
            code: 'SKILL_IMPORT_BUILTIN_NAME_CONFLICT',
            status: 400,
            details: { skill_names: ['skill-creator'] },
          },
        });
        expect(fetchCore.mock.calls.some(([apiPath]) => apiPath === '/api/skills/import')).toBe(false);
        expect(invalidateLocalSkill).not.toHaveBeenCalled();
      }
    );

    it('rejects the entire parent-directory batch when any member conflicts', async () => {
      const safe = path.join(sourceRoot, 'user-demo');
      await fs.mkdir(safe);
      await fs.writeFile(path.join(safe, 'SKILL.md'), '---\nname: user-demo\n---\n\nSafe');
      for (const [directory, name] of [
        ['second-copy', 'skill-creator'],
        ['a-reserved', 'a-reserved'],
      ]) {
        const candidate = path.join(sourceRoot, directory);
        await fs.mkdir(candidate);
        await fs.writeFile(path.join(candidate, 'SKILL.md'), `---\nname: ${name}\n---\n\nConflicting member`);
      }
      await fs.mkdir(path.join(builtinRoot, 'a-reserved'));
      const bridge = initSkillMarketBridge({ dataDir: path.join(sandbox, 'market'), captureContext: captureCore });

      expect(
        await bridge.remoteRequest('import-local', { skill_path: sourceRoot }, remoteContext('account-a'))
      ).toMatchObject({
        success: false,
        error: {
          code: 'SKILL_IMPORT_BUILTIN_NAME_CONFLICT',
          details: { skill_names: ['a-reserved', 'skill-creator'] },
        },
      });
      expect(fetchCore.mock.calls.some(([apiPath]) => apiPath === '/api/skills/import')).toBe(false);
      await expect(fs.readFile(path.join(safe, 'SKILL.md'), 'utf8')).resolves.toContain('name: user-demo');
    });

    it('protects builtin directory names even when the builtin frontmatter declares a different name', async () => {
      await fs.writeFile(
        path.join(builtinRoot, 'auto-inject', 'skill-creator', 'SKILL.md'),
        '---\nname: builtin-alias\n---'
      );
      const bridge = initSkillMarketBridge({ dataDir: path.join(sandbox, 'market'), captureContext: captureCore });

      expect(
        await bridge.remoteRequest('import-local', { skill_path: sourceRoot }, remoteContext('account-a'))
      ).toMatchObject({
        success: false,
        error: { code: 'SKILL_IMPORT_BUILTIN_NAME_CONFLICT' },
      });
      expect(fetchCore.mock.calls.some(([apiPath]) => apiPath === '/api/skills')).toBe(false);
      expect(fetchCore.mock.calls.some(([apiPath]) => apiPath === '/api/skills/import')).toBe(false);
    });

    it.each(['SKILL-CREATOR', 'auto-inject'])('rejects reserved or case-varied builtin names: %s', async (name) => {
      await fs.writeFile(path.join(sourceSkill, 'SKILL.md'), `---\nname: ${name}\n---\n\nConflicting member`);
      const bridge = initSkillMarketBridge({ dataDir: path.join(sandbox, 'market'), captureContext: captureCore });

      expect(
        await bridge.remoteRequest('import-local', { skill_path: sourceRoot }, remoteContext('account-a'))
      ).toMatchObject({
        success: false,
        error: { code: 'SKILL_IMPORT_BUILTIN_NAME_CONFLICT', details: { skill_names: [name] } },
      });
      expect(fetchCore.mock.calls.some(([apiPath]) => apiPath === '/api/skills/import')).toBe(false);
    });

    it('normalizes an individual SKILL.md selection to its skill directory before scanning', async () => {
      const selected = path.join(sourceSkill, 'SKILL.md');
      const bridge = initSkillMarketBridge({ dataDir: path.join(sandbox, 'market'), captureContext: captureCore });

      expect(
        await bridge.remoteRequest('import-local', { skill_path: selected }, remoteContext('account-a'))
      ).toMatchObject({
        success: false,
        error: { code: 'SKILL_IMPORT_BUILTIN_NAME_CONFLICT' },
      });
      expect(fetchCore).toHaveBeenCalledWith(
        '/api/skills/scan',
        expect.objectContaining({
          body: JSON.stringify({ folder_path: sourceSkill }),
        })
      );
    });

    it('imports an allowed directory using the original request and invalidates its receipt', async () => {
      await fs.writeFile(path.join(sourceSkill, 'SKILL.md'), '---\nname: user-demo\n---\n\nAllowed');
      const request = { skill_path: sourceSkill };
      const bridge = initSkillMarketBridge({ dataDir: path.join(sandbox, 'market'), captureContext: captureCore });

      expect(await bridge.remoteRequest('import-local', request, remoteContext('account-a'))).toMatchObject({
        success: true,
        data: { skill_name: 'user-demo', skill_names: ['user-demo'] },
      });
      expect(fetchCore).toHaveBeenCalledWith(
        '/api/skills/import',
        expect.objectContaining({ method: 'POST', body: JSON.stringify(request) })
      );
      expect(invalidateLocalSkill).toHaveBeenCalledWith('user-demo', expect.objectContaining({ scope: 'account-a' }));
    });

    it.each(['safe-directory/SKILL.md', './safe-directory//SKILL.md'])(
      'scans staged ZIP frontmatter and rejects a hidden builtin name at %s',
      async (entryPath) => {
        const archive = path.join(sandbox, 'skills.zip');
        await fs.writeFile(
          archive,
          storedZip({
            [entryPath]: '---\nname: skill-creator\n---\n\nConflicting archive',
            'safe-directory/notes.txt': 'Do not extract unrelated package files',
          })
        );
        const bridge = initSkillMarketBridge({ dataDir: path.join(sandbox, 'market'), captureContext: captureCore });

        expect(
          await bridge.remoteRequest('import-local', { skill_path: archive }, remoteContext('account-a'))
        ).toMatchObject({
          success: false,
          error: { code: 'SKILL_IMPORT_BUILTIN_NAME_CONFLICT', details: { skill_names: ['skill-creator'] } },
        });
        expect(fetchCore.mock.calls.some(([apiPath]) => apiPath === '/api/skills/import')).toBe(false);
        const sourceScan = fetchCore.mock.calls
          .filter(([apiPath]) => apiPath === '/api/skills/scan')
          .map(([, init]) => (JSON.parse(String(init?.body)) as { folder_path: string }).folder_path)
          .find((folder) => folder !== builtinRoot);
        await expect(fs.stat(sourceScan!)).rejects.toMatchObject({ code: 'ENOENT' });
      }
    );

    it('passes an allowed ZIP to Core with its original archive path after scanning temporary frontmatter', async () => {
      const archive = path.join(sandbox, 'allowed-skills.zip');
      const files = { './user-demo//SKILL.md': '---\nname: user-demo\n---\n\nAllowed archive' };
      await fs.writeFile(archive, storedZip(files));
      const request = { skill_path: archive };
      const bridge = initSkillMarketBridge({ dataDir: path.join(sandbox, 'market'), captureContext: captureCore });

      expect(await bridge.remoteRequest('import-local', request, remoteContext('account-a'))).toMatchObject({
        success: true,
      });
      expect(fetchCore).toHaveBeenCalledWith(
        '/api/skills/import',
        expect.objectContaining({ method: 'POST', body: JSON.stringify(request) })
      );
      await expect(fs.readFile(archive)).resolves.toEqual(storedZip(files));
    });

    it('leaves oversized ZIP resources to Core while preflighting only bounded manifest metadata', async () => {
      const archive = path.join(sandbox, 'resource-heavy.zip');
      await fs.writeFile(
        archive,
        storedZip({
          'user-demo/SKILL.md': '---\nname: user-demo\n---\n',
          'user-demo/resource.txt': 'x'.repeat(256),
        })
      );
      const fetchFixture = fetchCore.getMockImplementation()!;
      fetchCore.mockImplementation((apiPath, init) =>
        apiPath === '/api/skills/import-limits'
          ? Promise.resolve(Response.json({ data: { max_file_bytes: 64, max_total_bytes: 64 } }))
          : fetchFixture(apiPath, init)
      );
      const request = { skill_path: archive };
      const bridge = initSkillMarketBridge({ dataDir: path.join(sandbox, 'market'), captureContext: captureCore });

      expect(await bridge.remoteRequest('import-local', request, remoteContext('account-a'))).toMatchObject({
        success: true,
      });
      expect(fetchCore).toHaveBeenCalledWith(
        '/api/skills/import',
        expect.objectContaining({ method: 'POST', body: JSON.stringify(request) })
      );
    });

    it('rejects cumulative ZIP manifest metadata above its total budget and cleans its staging directory', async () => {
      const archive = path.join(sandbox, 'too-much-metadata.zip');
      await fs.writeFile(
        archive,
        storedZip({
          'user-demo-a/SKILL.md': '---\nname: user-demo-a\n---\n\nFirst manifest',
          'user-demo-b/SKILL.md': '---\nname: user-demo-b\n---\n\nSecond manifest',
        })
      );
      const fetchFixture = fetchCore.getMockImplementation()!;
      fetchCore.mockImplementation((apiPath, init) =>
        apiPath === '/api/skills/import-limits'
          ? Promise.resolve(Response.json({ data: { max_file_bytes: 64, max_total_bytes: 64 } }))
          : fetchFixture(apiPath, init)
      );
      const createStaging = vi.spyOn(fs, 'mkdtemp');
      try {
        const bridge = initSkillMarketBridge({ dataDir: path.join(sandbox, 'market'), captureContext: captureCore });

        expect(
          await bridge.remoteRequest('import-local', { skill_path: archive }, remoteContext('account-a'))
        ).toMatchObject({ success: false });
        expect(fetchCore.mock.calls.some(([apiPath]) => apiPath === '/api/skills/import')).toBe(false);
        const staging = await createStaging.mock.results[0].value;
        await expect(fs.stat(staging)).rejects.toMatchObject({ code: 'ENOENT' });
      } finally {
        createStaging.mockRestore();
      }
    });

    it('fails closed if Core cannot scan the built-in corpus', async () => {
      const fetchFixture = fetchCore.getMockImplementation()!;
      fetchCore.mockImplementation((apiPath, init) =>
        apiPath === '/api/skills/scan'
          ? Promise.resolve(
              Response.json({ success: false, code: 'SCAN_FAILED', error: 'Cannot scan skills' }, { status: 500 })
            )
          : fetchFixture(apiPath, init)
      );
      const bridge = initSkillMarketBridge({ dataDir: path.join(sandbox, 'market'), captureContext: captureCore });

      expect(
        await bridge.remoteRequest('import-local', { skill_path: sourceSkill }, remoteContext('account-a'))
      ).toMatchObject({ success: false });
      expect(fetchCore.mock.calls.some(([apiPath]) => apiPath === '/api/skills/import')).toBe(false);
      expect(invalidateLocalSkill).not.toHaveBeenCalled();
    });

    it('does not import after the browser session expires during the source scan', async () => {
      const context = remoteContext('account-a');
      const fetchFixture = fetchCore.getMockImplementation()!;
      fetchCore.mockImplementation(async (apiPath, init) => {
        const response = await fetchFixture(apiPath, init);
        if (apiPath === '/api/skills/scan' && String(init?.body).includes('renamed-directory')) {
          vi.mocked(context.assertActive).mockRejectedValue(new Error('Session expired'));
        }
        return response;
      });
      const bridge = initSkillMarketBridge({ dataDir: path.join(sandbox, 'market'), captureContext: captureCore });

      expect(await bridge.remoteRequest('import-local', { skill_path: sourceSkill }, context)).toMatchObject({
        success: false,
        error: { code: 'SKILL_MARKET_IDENTITY_CHANGED' },
      });
      expect(fetchCore.mock.calls.some(([apiPath]) => apiPath === '/api/skills/import')).toBe(false);
      expect(invalidateLocalSkill).not.toHaveBeenCalled();
    });
  });
});
