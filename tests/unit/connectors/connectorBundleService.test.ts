import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildWorkbuddyMcpPayload,
  ConnectorBundleError,
  ConnectorBundleService,
  hasWorkbuddyMcp,
} from '@process/services/connectors/connectorBundleService';
import { getConnectorSearchText, getLocalizedConnectorName } from '@/renderer/pages/ConnectorMarket/localization';

const bundleUrl = 'https://hq-public-read.oss-cn-hangzhou.aliyuncs.com/hqbuddy-connectors/connectors.zip';

type ArchiveFile = { name: string | Buffer; content: string | Buffer; utf8?: boolean };

// Small deterministic ZIP fixtures keep the tests independent of network and bundled resources.
function createConnectorArchive(files: ArchiveFile[]): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = typeof file.name === 'string' ? Buffer.from(file.name) : file.name;
    const content = Buffer.from(file.content);
    const compressed = deflateRawSync(content);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(file.utf8 === false ? 0 : 0x800, 6);
    header.writeUInt16LE(8, 8);
    header.writeUInt32LE(crc32(content), 14);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(content.length, 22);
    header.writeUInt16LE(name.length, 26);
    local.push(header, name, compressed);
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50);
    directory.writeUInt16LE(20, 4);
    header.copy(directory, 6, 4, 30);
    directory.writeUInt32LE(offset, 42);
    central.push(directory, name);
    offset += header.length + name.length + compressed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

function connectorFiles(version = '1.0.0'): ArchiveFile[] {
  return [
    {
      name: 'connectors/example/.codebuddy-plugin/plugin.json',
      content: JSON.stringify({
        name: 'example',
        version,
        extensions: { 'ai.workbuddy': { display: { name_zh: '\u793a\u4f8b\u8fde\u63a5\u5668' } } },
      }),
    },
    { name: 'connectors/example/ai.workbuddy/cli.json', content: '{"runtime":"node"}' },
    { name: 'connectors/example/skills/example/SKILL.md', content: '# Example' },
    { name: 'connectors/example/ai.workbuddy/assets/icon.svg', content: '<svg />' },
  ];
}

function mockDownload(archive: Buffer, etag = 'version-1'): ReturnType<typeof vi.fn> {
  const request = vi.fn(async (_url: unknown, options?: RequestInit) => {
    if (options?.method === 'HEAD') return new Response(null, { headers: { etag } });
    return new Response(archive, { headers: { etag, 'content-length': String(archive.length) } });
  });
  vi.stubGlobal('fetch', request);
  return request;
}

describe('ConnectorBundleService', () => {
  let dataPath: string;
  let service: ConnectorBundleService;

  beforeEach(async () => {
    dataPath = await mkdtemp(path.join(os.tmpdir(), 'aionui-connector-bundle-'));
    service = new ConnectorBundleService({ dataPath });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await rm(dataPath, { recursive: true, force: true });
  });

  it('recognizes and normalizes WorkBuddy plugin-only MCP declarations', () => {
    const plugin = {
      extensions: {
        'ai.workbuddy': {
          policy: { mcpServers: { templated: { timeout: 15_000, disabledTools: ['dangerous'] } } },
          urlTemplatedMcpServers: {
            templated: {
              type: 'streamable-http',
              urlTemplate: '${SCHEME}://${HOST}:${PORT}/mcp',
              auth: { headers: { Authorization: { field: 'API_KEY', prefix: 'Bearer ' } } },
            },
          },
        },
      },
    };

    expect(hasWorkbuddyMcp(plugin)).toBe(true);
    expect(buildWorkbuddyMcpPayload(plugin)).toEqual({
      mcpServers: {
        templated: {
          type: 'streamable-http',
          url: '${SCHEME}://${HOST}:${PORT}/mcp',
          headers: { Authorization: 'Bearer ${API_KEY}' },
          timeout: 15_000,
          disabledTools: ['dangerous'],
        },
      },
    });
  });

  it('marks plugin-only WorkBuddy MCP connectors as MCP capabilities', async () => {
    mockDownload(
      createConnectorArchive([
        {
          name: 'connectors/plugin-only/.codebuddy-plugin/plugin.json',
          content: JSON.stringify({
            name: 'plugin-only',
            extensions: {
              'ai.workbuddy': { urlTemplatedMcpServers: { plugin: { urlTemplate: 'https://example.test/mcp' } } },
            },
          }),
        },
        { name: 'connectors/plugin-only/ai.workbuddy/token-schema.json', content: '{"fields":[]}' },
      ])
    );

    const snapshot = await service.loadSnapshot();
    expect(snapshot.connectors[0]).toMatchObject({ hasMcp: true, hasCli: false, hasTokenSchema: true });
  });

  it('keeps status and installed-catalog reads offline before the market is opened', async () => {
    const request = vi.fn().mockRejectedValue(new Error('Unexpected network request'));
    vi.stubGlobal('fetch', request);
    expect(service.getStatus()).toEqual({ phase: 'idle', downloadedBytes: 0 });
    expect(await service.readCachedSnapshot()).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it('downloads once for concurrent first visits and indexes every plugin without a marketplace manifest', async () => {
    const files = connectorFiles();
    files.push({
      name: 'connectors/additional/.codebuddy-plugin/plugin.json',
      content: '{"name":"additional","version":"2.0.0"}',
    });
    const archive = createConnectorArchive(files);
    const request = mockDownload(archive);
    const [snapshot, concurrent] = await Promise.all([service.loadSnapshot(), service.loadSnapshot()]);
    expect(snapshot.connectors.map(({ id, version }) => ({ id, version }))).toEqual([
      { id: 'example', version: '1.0.0' },
      { id: 'additional', version: '2.0.0' },
    ]);
    expect(concurrent.bundleSha256).toBe(snapshot.bundleSha256);
    expect(request.mock.calls.map(([url]) => url)).toEqual([bundleUrl, bundleUrl]);
  });

  it('loads the persisted company catalog offline on subsequent launches', async () => {
    mockDownload(createConnectorArchive(connectorFiles()));
    const initial = await service.loadSnapshot();
    const request = vi.fn().mockRejectedValue(new Error('Offline'));
    vi.stubGlobal('fetch', request);
    const restarted = await new ConnectorBundleService({ dataPath }).loadSnapshot();
    expect(restarted.bundleSha256).toBe(initial.bundleSha256);
    expect(restarted.connectors[0]).toMatchObject({
      display: { nameZh: '\u793a\u4f8b\u8fde\u63a5\u5668' },
      hasCli: true,
      hasSkills: true,
      hasIcon: true,
      skillCount: 1,
    });
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    {
      label: 'legacy connector metadata',
      display: undefined,
      expected: {
        name: '空运报价查询',
        nameEn: 'Air Freight Quotes',
        nameZh: '空运报价查询',
        descriptionEn: 'Query air freight rates.',
        descriptionZh: '按航线查询空运报价。',
        examplesEn: ['Get a quote from SZX to LAX.'],
        examplesZh: ['查询深圳到洛杉矶的空运报价。'],
      },
    },
    {
      label: 'display metadata overriding individual legacy fields',
      display: {
        name: '新版空运报价',
        name_zh: '新版空运报价查询',
        description_en: 'Query current air freight rates.',
        examples_zh: ['查询最新空运报价。'],
      },
      expected: {
        name: '新版空运报价',
        nameEn: 'Air Freight Quotes',
        nameZh: '新版空运报价查询',
        descriptionEn: 'Query current air freight rates.',
        descriptionZh: '按航线查询空运报价。',
        examplesEn: ['Get a quote from SZX to LAX.'],
        examplesZh: ['查询最新空运报价。'],
      },
    },
    {
      label: 'invalid or blank display fields falling back to legacy metadata',
      display: { name: ' ', name_en: 123, name_zh: null, description_zh: '', examples_zh: [null, ' '] },
      expected: {
        name: '空运报价查询',
        nameEn: 'Air Freight Quotes',
        nameZh: '空运报价查询',
        descriptionEn: 'Query air freight rates.',
        descriptionZh: '按航线查询空运报价。',
        examplesEn: ['Get a quote from SZX to LAX.'],
        examplesZh: ['查询深圳到洛杉矶的空运报价。'],
      },
    },
  ])('keeps Chinese names searchable with $label', async ({ display, expected }) => {
    mockDownload(
      createConnectorArchive([
        {
          name: 'connectors/air-quote/.codebuddy-plugin/plugin.json',
          content: JSON.stringify({
            name: 'air-quote',
            description: 'Air freight connector',
            extensions: {
              'ai.workbuddy': {
                display,
                connector: {
                  name: '空运报价查询',
                  name_en: 'Air Freight Quotes',
                  name_zh: '空运报价查询',
                  description_en: 'Query air freight rates.',
                  description_zh: '按航线查询空运报价。',
                  examples_en: ['Get a quote from SZX to LAX.'],
                  examples_zh: ['查询深圳到洛杉矶的空运报价。'],
                },
              },
            },
          }),
        },
        { name: 'connectors/air-quote/.mcp.json', content: '{"mcpServers":{}}' },
      ])
    );

    const { connectors } = await service.loadSnapshot();
    expect(connectors[0]).toMatchObject({ id: 'air-quote', name: 'air-quote', hasMcp: true, display: expected });
    expect(getLocalizedConnectorName(connectors[0], 'zh-CN')).toBe(expected.nameZh);
    expect(getConnectorSearchText(connectors[0])).toEqual(expect.stringContaining('空运报价查询'));
  });

  it('reports streamed bytes before initialization completes without buffering the response', async () => {
    const archive = createConnectorArchive(connectorFiles());
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start: (stream) => {
        controller = stream;
        stream.enqueue(archive.subarray(0, 80));
      },
    });
    const request = vi.fn(async (_url: unknown, options?: RequestInit) =>
      options?.method === 'HEAD'
        ? new Response(null, { headers: { etag: 'one' } })
        : new Response(body, { headers: { 'content-length': String(archive.length) } })
    );
    vi.stubGlobal('fetch', request);
    const initialization = service.loadSnapshot();
    await vi.waitFor(() =>
      expect(service.getStatus()).toMatchObject({
        phase: 'downloading',
        downloadedBytes: 80,
        totalBytes: archive.length,
      })
    );
    controller?.enqueue(archive.subarray(80));
    controller?.close();
    await initialization;
    expect(service.getStatus().phase).toBe('ready');
  });

  it('removes a partial download after a stream failure and permits retry', async () => {
    const archive = createConnectorArchive(connectorFiles());
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start: (stream) => {
        controller = stream;
        stream.enqueue(archive.subarray(0, 80));
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, options?: RequestInit) =>
        options?.method === 'HEAD'
          ? new Response(null)
          : new Response(body, { headers: { 'content-length': String(archive.length) } })
      )
    );
    const initialization = service.loadSnapshot();
    const failure = expect(initialization).rejects.toThrow('Connection interrupted');
    await vi.waitFor(() => expect(service.getStatus().downloadedBytes).toBe(80));
    controller?.error(new Error('Connection interrupted'));
    await failure;
    expect(await readdir(service.runtimeBundleDirectory)).toEqual([]);
    mockDownload(archive);
    expect((await service.loadSnapshot()).connectors).toHaveLength(1);
  });

  it('checks the server on every manual click and skips unchanged downloads', async () => {
    const archive = createConnectorArchive(connectorFiles());
    mockDownload(archive);
    await service.loadSnapshot();
    const request = mockDownload(archive);
    const first = await service.refreshFromRemote();
    const second = await service.refreshFromRemote();
    expect(first.changed || second.changed).toBe(false);
    expect(request.mock.calls.map(([, options]) => options?.method)).toEqual(['HEAD', 'HEAD']);
  });

  it('preserves the working catalog after a rejected update and allows an immediate retry', async () => {
    const oldArchive = createConnectorArchive(connectorFiles());
    mockDownload(oldArchive);
    const original = await service.loadSnapshot();
    mockDownload(Buffer.from('not a zip'), 'version-2');
    await expect(service.refreshFromRemote()).rejects.toBeInstanceOf(ConnectorBundleError);
    expect(await readFile(path.join(service.runtimeBundleDirectory, 'current.zip'))).toEqual(oldArchive);
    mockDownload(createConnectorArchive(connectorFiles('2.0.0')), 'version-2');
    const result = await service.refreshFromRemote();
    expect(result.changed && result.bundleSha256 !== original.bundleSha256).toBe(true);
  });

  it('migrates a legacy WorkBuddy cache instead of treating it as the complete company collection', async () => {
    await mkdir(service.runtimeBundleDirectory, { recursive: true });
    await writeFile(
      path.join(service.runtimeBundleDirectory, 'current.zip'),
      createConnectorArchive(connectorFiles('legacy'))
    );
    await writeFile(
      path.join(service.runtimeBundleDirectory, 'check-state.json'),
      JSON.stringify({ lastCheckedAt: Date.now(), etag: 'legacy' })
    );
    mockDownload(createConnectorArchive(connectorFiles('company')), 'company');
    expect((await service.loadSnapshot()).connectors[0].version).toBe('company');
  });

  it('cleans failed first downloads and retries without an artificial cooldown', async () => {
    const request = vi.fn().mockRejectedValue(new Error('Offline'));
    vi.stubGlobal('fetch', request);
    await expect(service.loadSnapshot()).rejects.toThrow('Offline');
    expect(await readdir(service.runtimeBundleDirectory)).toEqual([]);
    mockDownload(createConnectorArchive(connectorFiles()));
    expect((await service.loadSnapshot()).connectors).toHaveLength(1);
  });

  it('recovers from an invalid local check state on first initialization', async () => {
    await mkdir(service.runtimeBundleDirectory, { recursive: true });
    await writeFile(path.join(service.runtimeBundleDirectory, 'check-state.json'), 'null');
    mockDownload(createConnectorArchive(connectorFiles()));

    expect((await service.loadSnapshot()).connectors).toHaveLength(1);
  });

  it('reads runtime files larger than 8 MiB and preserves GBK Chinese filenames', async () => {
    const files = connectorFiles();
    files.push({ name: 'connectors/example/cli/runtime.wasm', content: Buffer.alloc(10 * 1024 * 1024, 7) });
    files.push({
      name: Buffer.concat([
        Buffer.from('connectors/example/skills/example/'),
        Buffer.from([0xb2, 0xd6, 0xbf, 0xe2]),
        Buffer.from('.md'),
      ]),
      utf8: false,
      content: '# Reference',
    });
    mockDownload(createConnectorArchive(files));
    expect(await service.listConnectorFiles('example', 'skills')).toContain('skills/example/\u4ed3\u5e93.md');
    expect((await service.readConnectorFile('example', 'cli/runtime.wasm')).length).toBe(10 * 1024 * 1024);
    expect((await service.readConnectorFile('example', 'skills/example/\u4ed3\u5e93.md')).toString()).toBe(
      '# Reference'
    );
  });

  it.each([
    ['path traversal', [{ name: '../escape.txt', content: 'escape' }]],
    [
      'duplicate filenames',
      [
        { name: 'connectors/example/SAME', content: 'one' },
        { name: 'connectors/example/same', content: 'two' },
      ],
    ],
    ['invalid plugin JSON', [{ name: 'connectors/example/.codebuddy-plugin/plugin.json', content: '{invalid' }]],
  ])('rejects %s before replacing the catalog', async (_reason, files) => {
    const archivePath = path.join(dataPath, 'invalid.zip');
    await writeFile(archivePath, createConnectorArchive(files as ArchiveFile[]));
    await expect(service.inspectArchive(archivePath)).rejects.toBeInstanceOf(ConnectorBundleError);
  });
});
