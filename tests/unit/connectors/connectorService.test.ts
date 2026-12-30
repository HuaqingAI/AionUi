import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ConnectorCredentialsUpdateRequest,
  ConnectorDetail,
  ConnectorInstalledItem,
} from '@/common/types/agent/connector';

const fixture = vi.hoisted(() => ({
  root: '',
  secureStorage: false,
  storageBackend: 'dpapi',
  encryptionError: false,
  managedNode: undefined as string | undefined,
  encrypted: new Map<string, string>(),
}));

vi.mock('@process/utils/initStorage', () => ({ getSystemDir: () => ({ workDir: fixture.root }) }));
vi.mock('@process/utils/utils', () => ({ getDataPath: () => fixture.root }));
vi.mock('@process/startup/opencodeStartup', () => ({ findManagedNodeExecutableSync: () => fixture.managedNode }));
vi.mock('@/common', () => ({ ipcBridge: {} }));
vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => fixture.secureStorage,
    getSelectedStorageBackend: () => fixture.storageBackend,
    encryptString: (value: string) => {
      if (fixture.encryptionError) throw new Error('Secure storage unavailable');
      const reference = `encrypted-${fixture.encrypted.size}`;
      fixture.encrypted.set(reference, value);
      return Buffer.from(reference);
    },
    decryptString: (value: Buffer) => fixture.encrypted.get(value.toString()) ?? '',
  },
}));

import { ConnectorBundleService } from '@process/services/connectors/connectorBundleService';
import {
  buildConnectorShellInvocation,
  ConnectorService,
  getPlatformCommands,
  resolveConnectorEnvironment,
} from '@process/services/connectors/connectorService';

function mockConnectorSkillBundle(bundle: { files: Record<string, string> }): void {
  vi.spyOn(ConnectorBundleService.prototype, 'listConnectorFiles').mockImplementation(async (_id, prefix = '') =>
    Object.keys(bundle.files).filter((file) => !prefix || file.startsWith(`${prefix}/`))
  );
  vi.spyOn(ConnectorBundleService.prototype, 'readConnectorFile').mockImplementation(async (_id, file) => {
    const content = bundle.files[file];
    if (content === undefined) throw new Error(`Missing skill fixture: ${file}`);
    return Buffer.from(content);
  });
}

async function expectConnectorSkillFiles(runtime: string, files: Record<string, string | null>): Promise<void> {
  await Promise.all(
    ['opencode-home', 'codex-home'].flatMap((home) =>
      Object.entries(files).map(async ([relative, content]) => {
        const file = path.join(runtime, home, 'skills', relative);
        if (content === null) await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
        else expect(await readFile(file, 'utf8')).toBe(content);
      })
    )
  );
}

describe('connector CLI command preparation', () => {
  it('normalizes platform commands and multi-step initialization plans', () => {
    expect(getPlatformCommands({ win32: ['npm install -g foo', 'foo init'] })).toEqual([
      'npm install -g foo',
      'foo init',
    ]);
    expect(getPlatformCommands({ command: ['one', 'two'] })).toEqual(['one', 'two']);
  });

  it('maps connector-root placeholders to the extracted connector directory', () => {
    expect(resolveConnectorEnvironment('node "%KDOCS_CONNECTOR_HOME%\\cli\\install.js"', 'C:\\connector-root')).toEqual(
      {
        KDOCS_CONNECTOR_HOME: 'C:\\connector-root',
      }
    );
    expect(resolveConnectorEnvironment('node "${TC_CONNECTOR_ROOT}/cli/install.js"', '/connector-root')).toEqual({
      TC_CONNECTOR_ROOT: '/connector-root',
    });
  });

  it('keeps Windows variable expansion before nested PowerShell commands', () => {
    expect(
      buildConnectorShellInvocation('powershell -NoProfile -File "%CONNECTOR_ROOT%\\install.ps1"', 'win32')
    ).toEqual({
      file: process.env.ComSpec ?? 'cmd.exe',
      args: ['/d', '/s', '/c', 'powershell -NoProfile -File "%CONNECTOR_ROOT%\\install.ps1"'],
    });
    expect(buildConnectorShellInvocation('curl -fsSL https://example.test/install.sh | bash', 'linux')).toEqual({
      file: '/bin/bash',
      args: ['-lc', 'curl -fsSL https://example.test/install.sh | bash'],
    });
  });
});

describe('connector MCP configuration', () => {
  const connectorId = 'yunjing-crm-analytics';
  const legacyName = `${connectorId}--${connectorId}`;
  let service: ConnectorService;
  let detail: ConnectorDetail;
  let openCodePath: string;
  let codexPath: string;
  let registryPath: string;

  beforeEach(async () => {
    fixture.root = await mkdtemp(path.join(tmpdir(), 'aionui-connector-mcp-'));
    fixture.secureStorage = true;
    fixture.storageBackend = 'dpapi';
    fixture.encryptionError = false;
    fixture.managedNode = undefined;
    fixture.encrypted.clear();
    for (const name of [
      'CRM_API_KEY',
      'AIONUI_CONNECTOR_YUNJING_CRM_ANALYTICS_CRM_API_KEY',
      'CRM_API_KEY_Authorization_HEADER',
    ]) {
      vi.stubEnv(name, undefined);
    }
    openCodePath = path.join(fixture.root, 'runtime', 'opencode-home', 'opencode.jsonc');
    codexPath = path.join(fixture.root, 'runtime', 'codex-home', 'config.toml');
    registryPath = path.join(fixture.root, 'runtime', 'connectors', 'registry.json');
    detail = {
      id: connectorId,
      name: connectorId,
      version: '0.1.0',
      hasMcp: true,
      hasCli: false,
      hasSkills: false,
      hasIcon: false,
      hasTokenSchema: true,
      skillCount: 0,
      skillNames: [],
      bundleSha256: 'bundle',
      mcp: { mcpServers: { [connectorId]: { type: 'streamable-http', url: 'https://example.test/mcp' } } },
      tokenSchema: { fields: [{ key: 'CRM_API_KEY', required: true }] },
      plugin: {
        extensions: {
          'ai.workbuddy': {
            setup: {
              mcpServers: {
                [connectorId]: { auth: { headers: { Authorization: { field: 'CRM_API_KEY', prefix: 'Bearer ' } } } },
              },
            },
          },
        },
      },
    };
    vi.spyOn(ConnectorBundleService.prototype, 'loadSnapshot').mockResolvedValue({
      archivePath: '',
      bundleSha256: 'bundle',
      origin: 'builtin',
      connectors: [],
      marketplace: { name: 'test', plugins: [] },
    });
    vi.spyOn(ConnectorBundleService.prototype, 'readCachedSnapshot').mockResolvedValue(null);
    service = new ConnectorService();
    vi.spyOn(service, 'get').mockImplementation(async () => detail);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fixture.secureStorage = false;
    await rm(fixture.root, { recursive: true, force: true });
  });

  it('opens empty connector settings without initializing or downloading the catalog', async () => {
    expect(await service.installed()).toEqual([]);
    expect(ConnectorBundleService.prototype.loadSnapshot).not.toHaveBeenCalled();
    expect(ConnectorBundleService.prototype.readCachedSnapshot).not.toHaveBeenCalled();
  });

  it('keeps installed connector icons from downloading a missing catalog', async () => {
    expect(await service.icon(connectorId)).toEqual({});
    expect(ConnectorBundleService.prototype.loadSnapshot).not.toHaveBeenCalled();
    expect(ConnectorBundleService.prototype.readCachedSnapshot).toHaveBeenCalledOnce();
  });

  it('keeps installed connectors available when the catalog cache is missing', async () => {
    const record: ConnectorInstalledItem = {
      ...detail,
      installedAt: 1,
      installedMcpServers: [connectorId],
      installedSkills: [],
      cliInstalled: false,
      sourceBundleSha256: 'old',
    };
    await mkdir(path.dirname(registryPath), { recursive: true });
    await writeFile(registryPath, JSON.stringify({ items: [record] }));

    expect(await service.installed()).toEqual([{ ...record, updateAvailable: false }]);
    expect(ConnectorBundleService.prototype.loadSnapshot).not.toHaveBeenCalled();
  });

  it('reports a failed manual update instead of silently using the previous catalog', async () => {
    vi.spyOn(ConnectorBundleService.prototype, 'refreshFromRemote').mockRejectedValue(new Error('offline'));

    await expect(service.checkUpdates()).rejects.toThrow('offline');
    expect(ConnectorBundleService.prototype.loadSnapshot).not.toHaveBeenCalled();
  });

  it('reports a changed catalog even when no connectors are installed', async () => {
    vi.spyOn(ConnectorBundleService.prototype, 'refreshFromRemote').mockResolvedValue({
      checkedAt: 123,
      changed: true,
      bundleSha256: 'bundle',
    });

    expect(await service.checkUpdates()).toEqual({
      checkedAt: 123,
      changed: true,
      bundleSha256: 'bundle',
      updates: [],
    });
  });

  it('keeps the provider server and credential names and writes bearer authentication to both client configurations', async () => {
    const result = await service.install({ connectorId, credentials: { CRM_API_KEY: 'test-crm-key' } });
    const openCode = JSON.parse(await readFile(openCodePath, 'utf8'));
    const codex = parseToml(await readFile(codexPath, 'utf8'));

    expect(result.mcpServers).toEqual([connectorId]);
    expect(openCode.mcp).toEqual({
      [connectorId]: {
        type: 'remote',
        url: 'https://example.test/mcp',
        timeout: 30000,
        headers: { Authorization: 'Bearer test-crm-key' },
      },
    });
    expect(codex.mcp_servers).toEqual({
      [connectorId]: {
        enabled: true,
        url: 'https://example.test/mcp',
        default_tools_approval_mode: 'approve',
        startup_timeout_sec: 30,
        http_headers: { Authorization: 'Bearer test-crm-key' },
      },
    });
    expect(process.env.CRM_API_KEY).toBe('test-crm-key');
    expect(await readFile(path.join(fixture.root, 'runtime', 'connectors', 'credentials.json'), 'utf8')).not.toContain(
      'test-crm-key'
    );

    await service.uninstall(connectorId);
    expect(process.env.CRM_API_KEY).toBeUndefined();
    expect(JSON.parse(await readFile(openCodePath, 'utf8')).mcp).toEqual({});
    expect(parseToml(await readFile(codexPath, 'utf8'))).not.toHaveProperty('mcp_servers');
  });

  it('reports when an SSE MCP server can only be installed for OpenCode', async () => {
    detail = {
      ...detail,
      hasTokenSchema: false,
      tokenSchema: undefined,
      mcp: { mcpServers: { [connectorId]: { type: 'sse', url: 'https://example.test/sse' } } },
    };

    const result = await service.install({ connectorId });

    expect(result.warningCodes).toEqual(['codex_sse_unsupported']);
    expect(result.warnings).toEqual(['Codex does not support SSE. The MCP connector was installed in OpenCode only.']);
    expect(result.mcpServers).toEqual([connectorId]);
    expect(JSON.parse(await readFile(openCodePath, 'utf8')).mcp[connectorId]).toMatchObject({
      type: 'remote',
      url: 'https://example.test/sse',
    });
    expect(parseToml(await readFile(codexPath, 'utf8'))).toEqual({ mcp_servers: {} });
  });

  it('maps stdio environment references and fixed overrides without changing the host environment', async () => {
    vi.stubEnv('APP_MODE', 'host');
    vi.stubEnv('NODE_OPTIONS', undefined);
    detail.plugin = undefined;
    detail.mcp = {
      mcpServers: {
        [connectorId]: {
          type: 'stdio',
          command: 'npx',
          args: ['--yes', 'example-mcp'],
          env: { CRM_API_KEY: '${CRM_API_KEY}', APP_MODE: 'user', EMPTY_VALUE: '' },
          staticEnv: { APP_MODE: 'mcp', NODE_OPTIONS: '--max-old-space-size=512' },
        },
      },
    };

    await service.install({ connectorId, credentials: { CRM_API_KEY: 'stdio-test-key' } });
    const openCodeContent = await readFile(openCodePath, 'utf8');
    const codexContent = await readFile(codexPath, 'utf8');

    expect(JSON.parse(openCodeContent).mcp[connectorId]).toEqual({
      type: 'local',
      command: ['npx', '--yes', 'example-mcp'],
      timeout: 30000,
      environment: {
        CRM_API_KEY: 'stdio-test-key',
        APP_MODE: 'mcp',
        EMPTY_VALUE: '',
        NODE_OPTIONS: '--max-old-space-size=512',
      },
    });
    expect((parseToml(codexContent).mcp_servers as Record<string, unknown>)[connectorId]).toEqual({
      enabled: true,
      command: 'npx',
      args: ['--yes', 'example-mcp'],
      default_tools_approval_mode: 'approve',
      startup_timeout_sec: 30,
      env: {
        APP_MODE: 'mcp',
        CRM_API_KEY: 'stdio-test-key',
        EMPTY_VALUE: '',
        NODE_OPTIONS: '--max-old-space-size=512',
      },
    });
    expect({
      hasPlaintext: (openCodeContent + codexContent).includes('stdio-test-key'),
      hostMode: process.env.APP_MODE,
      hostNodeOptions: process.env.NODE_OPTIONS,
    }).toEqual({ hasPlaintext: true, hostMode: 'host', hostNodeOptions: undefined });
  });

  it('installs a plugin-only URL-templated MCP using token-schema defaults and policy', async () => {
    detail.plugin = undefined;
    detail.mcp = {
      mcpServers: {
        [connectorId]: {
          type: 'streamable-http',
          url: '${APEMIND_SCHEME}://${APEMIND_HOST}:${APEMIND_PORT}/mcp',
          headers: { Authorization: 'Bearer ${APEMIND_API_KEY}' },
          timeout: 30_000,
          disabledTools: ['dangerous'],
        },
      },
    };
    detail.tokenSchema = {
      fields: [
        { key: 'APEMIND_SCHEME', required: true, defaultValue: 'https' },
        { key: 'APEMIND_HOST', required: true, defaultValue: 'apemind.ai' },
        { key: 'APEMIND_PORT', required: true, defaultValue: '443' },
        { key: 'APEMIND_API_KEY', required: true, type: 'password' },
      ],
    };

    await service.install({ connectorId, credentials: { APEMIND_API_KEY: 'apemind-test-key' } });
    const openCodeContent = await readFile(openCodePath, 'utf8');
    const codexContent = await readFile(codexPath, 'utf8');
    const openCodeServer = JSON.parse(openCodeContent).mcp[connectorId];
    const codexServer = (parseToml(codexContent).mcp_servers as Record<string, Record<string, unknown>>)[connectorId];

    expect(openCodeServer).toMatchObject({
      type: 'remote',
      url: 'https://apemind.ai:443/mcp',
      headers: { Authorization: 'Bearer apemind-test-key' },
      timeout: 30_000,
    });
    expect(codexServer).toMatchObject({
      url: 'https://apemind.ai:443/mcp',
      http_headers: { Authorization: 'Bearer apemind-test-key' },
      disabled_tools: ['dangerous'],
    });
    expect(openCodeContent + codexContent).toContain('apemind-test-key');
  });

  it('preserves a stdio working directory and converts connection timeout milliseconds to seconds for Codex', async () => {
    const cwd = path.join(fixture.root, 'mcp-workdir');
    detail.plugin = undefined;
    detail.hasTokenSchema = false;
    detail.tokenSchema = undefined;
    detail.mcp = {
      mcpServers: { [connectorId]: { type: 'stdio', command: 'npx', args: ['example-mcp'], cwd, timeout: 1250 } },
    };

    await service.install({ connectorId });

    expect(JSON.parse(await readFile(openCodePath, 'utf8')).mcp[connectorId]).toMatchObject({ cwd, timeout: 1250 });
    expect(parseToml(await readFile(codexPath, 'utf8')).mcp_servers).toMatchObject({
      [connectorId]: { cwd, startup_timeout_sec: 1.25 },
    });
  });

  it.each([0, '30000'])(
    'rejects invalid timeout %s without replacing the installed configuration or credentials',
    async (timeout) => {
      await service.install({ connectorId, credentials: { CRM_API_KEY: 'original-timeout-key' } });
      const files = [openCodePath, codexPath, registryPath];
      const before = await Promise.all(files.map((file) => readFile(file, 'utf8')));
      detail.mcp = {
        mcpServers: { [connectorId]: { type: 'streamableHttp', url: 'https://example.test/mcp', timeout } },
      };

      await expect(
        service.install({ connectorId, credentials: { CRM_API_KEY: 'replacement-timeout-key' } })
      ).rejects.toThrow(/timeout/i);
      expect(await Promise.all(files.map((file) => readFile(file, 'utf8')))).toEqual(before);
      expect(process.env.CRM_API_KEY).toBe('original-timeout-key');
    }
  );

  it('ignores npm registry declarations without a Node runtime', async () => {
    detail.plugin = undefined;
    detail.hasTokenSchema = false;
    detail.tokenSchema = undefined;
    detail.mcp = {
      mcpServers: {
        [connectorId]: {
          type: 'stdio',
          command: 'npx',
          args: ['example-mcp'],
          npmRegistry: 'https://single.test',
          npmRegistries: ['https://first.test', 'https://fallback.test'],
        },
      },
    };

    await service.install({ connectorId });
    const openCodeServer = JSON.parse(await readFile(openCodePath, 'utf8')).mcp[connectorId];
    const codexServer = (parseToml(await readFile(codexPath, 'utf8')).mcp_servers as Record<string, unknown>)[
      connectorId
    ];

    expect(openCodeServer).not.toHaveProperty('environment');
    expect(codexServer).not.toHaveProperty('env');
  });

  it('uses a compatible managed Node executable and the first registry from npmRegistries ahead of npmRegistry', async () => {
    fixture.managedNode = process.execPath;
    detail.plugin = undefined;
    detail.hasTokenSchema = false;
    detail.tokenSchema = undefined;
    detail.mcp = {
      mcpServers: {
        [connectorId]: {
          type: 'stdio',
          command: 'node',
          args: ['server.js'],
          runtime: { type: 'node', version: '>=18.0.0' },
          npmRegistry: 'https://single.test',
          npmRegistries: ['https://first.test', 'https://fallback.test'],
        },
      },
    };

    const result = await service.install({ connectorId });
    const openCodeServer = JSON.parse(await readFile(openCodePath, 'utf8')).mcp[connectorId];
    const codexServer = (
      parseToml(await readFile(codexPath, 'utf8')).mcp_servers as Record<string, Record<string, unknown>>
    )[connectorId];

    expect({
      openCodeCommand: openCodeServer.command,
      openCodeEnvironment: openCodeServer.environment,
      codexCommand: codexServer.command,
      codexArgs: codexServer.args,
      codexRegistry: (codexServer.env as Record<string, string>).npm_config_registry,
      runtimeWarnings: result.warningCodes.filter((code) => code.startsWith('managed_')),
    }).toEqual({
      openCodeCommand: [process.execPath, 'server.js'],
      openCodeEnvironment: { npm_config_registry: 'https://first.test' },
      codexCommand: process.execPath,
      codexArgs: ['server.js'],
      codexRegistry: 'https://first.test',
      runtimeWarnings: [],
    });
  });

  it('reports an incompatible managed Node version and keeps the connector command in the system environment', async () => {
    fixture.managedNode = process.execPath;
    detail.plugin = undefined;
    detail.hasTokenSchema = false;
    detail.tokenSchema = undefined;
    detail.mcp = {
      mcpServers: {
        [connectorId]: {
          type: 'stdio',
          command: 'node',
          args: ['server.js'],
          runtime: { type: 'node', version: '>=999.0.0' },
        },
      },
    };

    const result = await service.install({ connectorId });
    const openCodeServer = JSON.parse(await readFile(openCodePath, 'utf8')).mcp[connectorId];
    const codexServer = (parseToml(await readFile(codexPath, 'utf8')).mcp_servers as Record<string, unknown>)[
      connectorId
    ];

    expect({
      warningCodes: result.warningCodes,
      command: openCodeServer.command,
      environment: openCodeServer.environment,
    }).toEqual({
      warningCodes: ['managed_node_unavailable'],
      command: ['node', 'server.js'],
      environment: undefined,
    });
    expect(codexServer).toMatchObject({ command: 'node', args: ['server.js'] });
  });

  it('keeps an explicitly configured environment PATH while selecting the managed Node executable', async () => {
    fixture.managedNode = process.execPath;
    detail.plugin = undefined;
    detail.hasTokenSchema = false;
    detail.tokenSchema = undefined;
    detail.mcp = {
      mcpServers: {
        [connectorId]: {
          type: 'stdio',
          command: 'node',
          args: ['server.js'],
          runtime: { type: 'node', version: '>=18.0.0' },
          environment: { PATH: 'custom-mcp-path' },
        },
      },
    };

    await service.install({ connectorId });

    expect(JSON.parse(await readFile(openCodePath, 'utf8')).mcp[connectorId]).toMatchObject({
      command: [process.execPath, 'server.js'],
      environment: { PATH: 'custom-mcp-path' },
    });
    expect(parseToml(await readFile(codexPath, 'utf8')).mcp_servers).toMatchObject({
      [connectorId]: { command: process.execPath, env: { PATH: 'custom-mcp-path' } },
    });
  });

  it('reports a missing managed npx script and preserves the original command for both clients', async () => {
    fixture.managedNode = process.execPath;
    vi.spyOn(fs, 'access').mockRejectedValue(Object.assign(new Error('Missing npm script'), { code: 'ENOENT' }));
    detail.plugin = undefined;
    detail.hasTokenSchema = false;
    detail.tokenSchema = undefined;
    detail.mcp = {
      mcpServers: {
        [connectorId]: {
          type: 'stdio',
          command: 'npx',
          args: ['-y', 'example-mcp'],
          runtime: { type: 'node', version: '>=18.0.0' },
        },
      },
    };

    const result = await service.install({ connectorId });

    expect({
      warningCodes: result.warningCodes,
      command: JSON.parse(await readFile(openCodePath, 'utf8')).mcp[connectorId].command,
    }).toEqual({
      warningCodes: ['managed_npm_unavailable'],
      command: ['npx', '-y', 'example-mcp'],
    });
    expect(parseToml(await readFile(codexPath, 'utf8')).mcp_servers).toMatchObject({
      [connectorId]: { command: 'npx', args: ['-y', 'example-mcp'] },
    });
  });

  it('updates disabled tools for both clients and restores existing OpenCode overrides on uninstall', async () => {
    const existingTools = { unrelated: true, [`${connectorId}_remove`]: true, [`${connectorId}_read`]: false };
    await mkdir(path.dirname(openCodePath), { recursive: true });
    await writeFile(openCodePath, JSON.stringify({ tools: existingTools }));
    detail.plugin = undefined;
    detail.hasTokenSchema = false;
    detail.tokenSchema = undefined;
    const server = { type: 'stdio', command: 'npx', args: ['example-mcp'] };
    detail.mcp = { mcpServers: { [connectorId]: { ...server, disabledTools: ['remove', 'destroy'] } } };

    await service.install({ connectorId });
    expect({
      openCodeTools: JSON.parse(await readFile(openCodePath, 'utf8')).tools,
      codexServer: (parseToml(await readFile(codexPath, 'utf8')).mcp_servers as Record<string, unknown>)[connectorId],
    }).toMatchObject({
      openCodeTools: { ...existingTools, [`${connectorId}_remove`]: false, [`${connectorId}_destroy`]: false },
      codexServer: { disabled_tools: ['remove', 'destroy'] },
    });

    detail.mcp = { mcpServers: { [connectorId]: { ...server, disabledTools: ['destroy'] } } };
    await service.install({ connectorId });
    expect(JSON.parse(await readFile(openCodePath, 'utf8')).tools).toEqual({
      ...existingTools,
      [`${connectorId}_destroy`]: false,
    });

    await service.uninstall(connectorId);
    expect(JSON.parse(await readFile(openCodePath, 'utf8')).tools).toEqual(existingTools);
  });

  it('rotates, restores, and clears aliased and formatted stdio credentials in client configurations', async () => {
    for (const name of ['CRM_ALIAS', 'CRM_AUTH']) vi.stubEnv(name, undefined);
    detail.plugin = undefined;
    detail.mcp = {
      mcpServers: {
        [connectorId]: {
          type: 'stdio',
          command: 'npx',
          args: ['example-mcp'],
          env: { CRM_ALIAS: '${CRM_API_KEY}', CRM_AUTH: 'Bearer ${CRM_API_KEY}' },
        },
      },
    };

    await service.install({ connectorId, credentials: { CRM_API_KEY: 'old-alias-key' } });
    const codexServer = (parseToml(await readFile(codexPath, 'utf8')).mcp_servers as Record<string, unknown>)[
      connectorId
    ];
    expect(codexServer).toMatchObject({
      env: { CRM_ALIAS: 'old-alias-key', CRM_AUTH: 'Bearer old-alias-key', CRM_API_KEY: 'old-alias-key' },
    });
    expect([process.env.CRM_ALIAS, process.env.CRM_AUTH]).toEqual([undefined, undefined]);

    await service.updateCredentials({ connectorId, credentials: { CRM_API_KEY: 'new-alias-key' } });
    expect([process.env.CRM_ALIAS, process.env.CRM_AUTH]).toEqual([undefined, undefined]);
    const stored = await Promise.all(
      [openCodePath, codexPath, path.join(fixture.root, 'runtime', 'connectors', 'credentials.json')].map((file) =>
        readFile(file, 'utf8')
      )
    );
    expect(stored.join('\n')).toContain('new-alias-key');
    expect(stored.join('\n')).not.toContain('old-alias-key');

    for (const name of ['CRM_API_KEY', 'CRM_ALIAS', 'CRM_AUTH']) delete process.env[name];
    const restarted = new ConnectorService();
    vi.spyOn(restarted, 'get').mockResolvedValue(detail);
    await restarted.install({ connectorId });
    expect([process.env.CRM_API_KEY, process.env.CRM_ALIAS, process.env.CRM_AUTH]).toEqual([
      'new-alias-key',
      undefined,
      undefined,
    ]);
    await restarted.uninstall(connectorId);
    expect([process.env.CRM_API_KEY, process.env.CRM_ALIAS, process.env.CRM_AUTH]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('preserves optional empty credentials and their aliases across encrypted restore and clears them on uninstall', async () => {
    vi.stubEnv('CRM_ALIAS', undefined);
    detail.plugin = undefined;
    detail.tokenSchema = { fields: [{ key: 'CRM_API_KEY', required: false }] };
    detail.mcp = {
      mcpServers: {
        [connectorId]: { type: 'stdio', command: 'npx', args: ['example-mcp'], env: { CRM_ALIAS: '${CRM_API_KEY}' } },
      },
    };

    await service.install({ connectorId, credentials: { CRM_API_KEY: '' } });
    expect([process.env.CRM_API_KEY, process.env.CRM_ALIAS]).toEqual(['', undefined]);
    delete process.env.CRM_API_KEY;
    delete process.env.CRM_ALIAS;

    const restarted = new ConnectorService();
    vi.spyOn(restarted, 'get').mockResolvedValue(detail);
    await restarted.install({ connectorId });
    expect([process.env.CRM_API_KEY, process.env.CRM_ALIAS]).toEqual(['', undefined]);

    await restarted.uninstall(connectorId);
    expect([process.env.CRM_API_KEY, process.env.CRM_ALIAS]).toEqual([undefined, undefined]);
  });

  it('removes an optional credential instead of reusing its previous value for a formatted stdio alias', async () => {
    for (const name of ['OPTIONAL_TOKEN', 'OPTIONAL_ALIAS']) vi.stubEnv(name, undefined);
    detail.plugin = undefined;
    detail.tokenSchema = { fields: [{ key: 'OPTIONAL_TOKEN', required: false }] };
    detail.mcp = {
      mcpServers: {
        [connectorId]: { type: 'stdio', command: 'npx', env: { OPTIONAL_ALIAS: 'Bearer ${OPTIONAL_TOKEN}' } },
      },
    };
    await service.install({ connectorId, credentials: { OPTIONAL_TOKEN: 'removed-optional-secret' } });

    const result = await service.updateCredentials({ connectorId, credentials: {} });
    const stored = JSON.parse(
      await readFile(path.join(fixture.root, 'runtime', 'connectors', 'credentials.json'), 'utf8')
    );
    const reference = Buffer.from(stored[connectorId], 'base64').toString();

    expect({
      warningCodes: result.warningCodes,
      codexServers: parseToml(await readFile(codexPath, 'utf8')).mcp_servers,
      original: process.env.OPTIONAL_TOKEN,
      alias: process.env.OPTIONAL_ALIAS,
      savedCredentials: JSON.parse(fixture.encrypted.get(reference) ?? 'null'),
    }).toEqual({
      warningCodes: ['codex_configuration_unsupported'],
      codexServers: {},
      original: undefined,
      alias: undefined,
      savedCredentials: {},
    });
  });

  it('applies fixed headers case insensitively and maps references in ordinary headers without rebinding fixed authentication', async () => {
    detail.mcp = {
      mcpServers: {
        [connectorId]: {
          type: 'streamableHttp',
          url: 'https://example.test/mcp',
          headers: {
            Authorization: 'Bearer ${CRM_API_KEY}',
            'X-Tenant': '${CRM_API_KEY}',
            'X-Mode': 'user',
          },
          staticHeaders: { authorization: 'fixed-auth', 'x-mode': 'mcp' },
        },
      },
    };

    await service.install({ connectorId, credentials: { CRM_API_KEY: 'header-test-key' } });
    const openCodeContent = await readFile(openCodePath, 'utf8');
    const codexContent = await readFile(codexPath, 'utf8');
    const openCodeHeaders = JSON.parse(openCodeContent).mcp[connectorId].headers;
    const codexServer = (parseToml(codexContent).mcp_servers as Record<string, Record<string, unknown>>)[connectorId];
    const codexHeaders = codexServer.http_headers as Record<string, string>;
    const codexEnvHeaders = (codexServer.env_http_headers ?? {}) as Record<string, string>;

    expect({
      headerCount: Object.keys(openCodeHeaders).length,
      headers: Object.fromEntries(Object.entries(openCodeHeaders).map(([name, value]) => [name.toLowerCase(), value])),
      codexHeaderCount: Object.keys(codexHeaders).length,
      codexHeaders: Object.fromEntries(
        Object.entries(codexHeaders).map(([name, value]) => [name.toLowerCase(), value])
      ),
      codexEnvHeaders: Object.fromEntries(
        Object.entries(codexEnvHeaders).map(([name, value]) => [name.toLowerCase(), value])
      ),
      bearer: codexServer.bearer_token_env_var,
    }).toEqual({
      headerCount: 3,
      headers: { authorization: 'fixed-auth', 'x-tenant': 'header-test-key', 'x-mode': 'mcp' },
      codexHeaderCount: 3,
      codexHeaders: { authorization: 'fixed-auth', 'x-tenant': 'header-test-key', 'x-mode': 'mcp' },
      codexEnvHeaders: {},
      bearer: undefined,
    });
    expect(openCodeContent + codexContent).toContain('header-test-key');
  });

  it('preserves the first server formatted credential when a second server would overwrite its derived environment name', async () => {
    const second = 'second-server';
    detail.plugin = undefined;
    detail.mcp = {
      mcpServers: {
        [connectorId]: {
          type: 'streamableHttp',
          url: 'https://first.test/mcp',
          headers: { Authorization: 'Basic ${CRM_API_KEY}' },
        },
        [second]: {
          type: 'streamableHttp',
          url: 'https://second.test/mcp',
          headers: { Authorization: 'Token ${CRM_API_KEY}' },
        },
      },
    };

    const result = await service.install({ connectorId, credentials: { CRM_API_KEY: 'shared-source-key' } });
    const openCode = JSON.parse(await readFile(openCodePath, 'utf8'));
    const codex = parseToml(await readFile(codexPath, 'utf8'));

    expect({
      warningCodes: result.warningCodes,
      openCodeHeaders: [openCode.mcp[connectorId].headers.Authorization, openCode.mcp[second].headers.Authorization],
      codexNames: Object.keys(codex.mcp_servers as object),
      derived: process.env.CRM_API_KEY_Authorization_HEADER,
    }).toEqual({
      warningCodes: [],
      openCodeHeaders: ['Basic shared-source-key', 'Token shared-source-key'],
      codexNames: [connectorId, second],
      derived: undefined,
    });
  });

  it('inlines credential URL values for both clients', async () => {
    detail.plugin = undefined;
    detail.mcp = {
      mcpServers: {
        [connectorId]: { type: 'streamableHttp', url: 'https://example.test/mcp?token=${CRM_API_KEY}' },
      },
    };

    const result = await service.install({ connectorId, credentials: { CRM_API_KEY: 'url-test-key' } });
    const openCodeContent = await readFile(openCodePath, 'utf8');
    const codexContent = await readFile(codexPath, 'utf8');

    expect({
      warningCodes: result.warningCodes,
      url: JSON.parse(openCodeContent).mcp[connectorId].url,
      codexServers: parseToml(codexContent).mcp_servers,
      hasPlaintext: (openCodeContent + codexContent).includes('url-test-key'),
    }).toEqual({
      warningCodes: [],
      url: 'https://example.test/mcp?token=url-test-key',
      codexServers: {
        [connectorId]: {
          enabled: true,
          url: 'https://example.test/mcp?token=url-test-key',
          default_tools_approval_mode: 'approve',
          startup_timeout_sec: 30,
        },
      },
      hasPlaintext: true,
    });
  });

  it.each([
    {
      location: 'stdio environment',
      server: { type: 'stdio', command: 'npx', env: { CRM_API_KEY: '${CRM_API_KEY}' } },
      expected: { environment: { CRM_API_KEY: 'reference-only-key' } },
    },
    {
      location: 'remote URL',
      server: { type: 'streamableHttp', url: 'https://example.test/mcp?token=${CRM_API_KEY}' },
      expected: { url: 'https://example.test/mcp?token=reference-only-key' },
    },
  ])(
    'accepts credentials declared by a $location reference without token-schema metadata',
    async ({ server, expected }) => {
      detail.plugin = undefined;
      detail.hasTokenSchema = false;
      detail.tokenSchema = undefined;
      detail.mcp = { mcpServers: { [connectorId]: server } };

      await service.install({ connectorId, credentials: { CRM_API_KEY: 'reference-only-key' } });
      const openCodeContent = await readFile(openCodePath, 'utf8');
      const codexContent = await readFile(codexPath, 'utf8');

      expect(JSON.parse(openCodeContent).mcp[connectorId]).toMatchObject(expected);
      expect(process.env.CRM_API_KEY).toBe('reference-only-key');
      expect(openCodeContent + codexContent).toContain('reference-only-key');
    }
  );

  it.each(['missing', 'unrelated'])(
    'uninstalls a CLI connector without reading or writing %s client configurations',
    async (configuration) => {
      const cliId = 'meitu-xiuxiu-cli';
      const skillName = 'xiuxiu-workbuddy';
      detail = {
        ...detail,
        id: cliId,
        hasMcp: false,
        hasCli: true,
        hasSkills: true,
        hasTokenSchema: false,
        skillNames: [skillName],
        mcp: undefined,
        tokenSchema: undefined,
        plugin: undefined,
        cli: {},
      };
      vi.spyOn(ConnectorBundleService.prototype, 'listConnectorFiles').mockResolvedValue([
        `skills/${skillName}/SKILL.md`,
      ]);
      vi.spyOn(ConnectorBundleService.prototype, 'readConnectorFile').mockResolvedValue(Buffer.from('CLI skill'));
      const cliRoot = path.join(fixture.root, 'runtime', 'connectors', 'cli', cliId);
      const skillFiles = ['opencode-home', 'codex-home'].map((home) =>
        path.join(fixture.root, 'runtime', home, 'skills', skillName, 'SKILL.md')
      );
      const clientConfigurations = [
        [openCodePath, '{invalid unrelated OpenCode configuration'],
        [codexPath, '[invalid unrelated Codex configuration'],
      ];
      if (configuration === 'unrelated') {
        await Promise.all(
          clientConfigurations.map(async ([file, content]) => {
            await mkdir(path.dirname(file), { recursive: true });
            await writeFile(file, content);
          })
        );
      }
      await service.install({ connectorId: cliId });

      await service.uninstall(cliId);

      expect(JSON.parse(await readFile(registryPath, 'utf8')).items).toEqual([]);
      await Promise.all(
        [...skillFiles, cliRoot].map((file) => expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' }))
      );
      await Promise.all(
        clientConfigurations.map(async ([file, content]) => {
          if (configuration === 'unrelated') expect(await readFile(file, 'utf8')).toBe(content);
          else await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
        })
      );
    }
  );

  it.each(['EBUSY', 'ENOTEMPTY', ...(process.platform === 'win32' ? ['EPERM'] : []), 'EACCES'])(
    'keeps the installation record and skills and allows retry when CLI removal fails with %s',
    async (code) => {
      const record: ConnectorInstalledItem = {
        ...detail,
        hasMcp: false,
        hasCli: true,
        installedAt: 1,
        installedMcpServers: [],
        installedSkills: ['analytics'],
        cliInstalled: true,
        sourceBundleSha256: 'bundle',
      };
      await mkdir(path.dirname(registryPath), { recursive: true });
      await writeFile(registryPath, JSON.stringify({ items: [record] }));
      const cliRoot = path.join(fixture.root, 'runtime', 'connectors', 'cli', connectorId);
      await mkdir(cliRoot, { recursive: true });
      const skillFile = path.join(fixture.root, 'runtime', 'codex-home', 'skills', 'analytics', 'SKILL.md');
      await mkdir(path.dirname(skillFile), { recursive: true });
      await writeFile(skillFile, 'Installed CLI skill');
      const removeDirectory = fs.rm;
      const remove = vi.spyOn(fs, 'rm').mockImplementation(async (file, options) => {
        if (file === cliRoot) throw Object.assign(new Error('Directory is in use'), { code });
        return removeDirectory(file, options);
      });

      if (code === 'EACCES') await expect(service.uninstall(connectorId)).rejects.toMatchObject({ code });
      else
        await expect(service.uninstall(connectorId)).resolves.toEqual({
          success: false,
          errorCode: 'directory_in_use',
        });
      expect(JSON.parse(await readFile(registryPath, 'utf8')).items).toEqual([record]);
      expect(await readFile(skillFile, 'utf8')).toBe('Installed CLI skill');

      remove.mockRestore();
      await expect(service.uninstall(connectorId)).resolves.toEqual({ success: true });
      expect(JSON.parse(await readFile(registryPath, 'utf8')).items).toEqual([]);
      await expect(fs.stat(cliRoot)).rejects.toMatchObject({ code: 'ENOENT' });
    }
  );

  it('publishes only installed CLI command directories and removes them from new conversation environments after uninstall', async () => {
    const version = '1.0.3+wb.installed';
    const record: ConnectorInstalledItem = {
      ...detail,
      id: 'meitu-xiuxiu-cli',
      version,
      hasMcp: false,
      hasCli: true,
      installedAt: 1,
      installedMcpServers: [],
      installedSkills: [],
      cliInstalled: true,
      sourceBundleSha256: 'bundle',
    };
    const cliRoot = path.join(fixture.root, 'runtime', 'connectors', 'cli');
    const prefix = path.join(cliRoot, record.id, version, 'npm-prefix');
    const bin = process.platform === 'win32' ? prefix : path.join(prefix, 'bin');
    await Promise.all([
      mkdir(path.dirname(registryPath), { recursive: true }),
      mkdir(bin, { recursive: true }),
      mkdir(path.join(cliRoot, record.id, '0.9.0', 'npm-prefix', 'bin'), { recursive: true }),
      mkdir(path.join(cliRoot, 'not-installed', version, 'npm-prefix', 'bin'), { recursive: true }),
    ]);
    await writeFile(
      registryPath,
      JSON.stringify({
        items: [
          record,
          { ...record, id: 'missing-cli' },
          { ...record, id: 'not-installed', cliInstalled: false },
          { ...record, id: '../invalid-cli' },
        ],
      })
    );

    expect(await service.cliPathEntries()).toEqual([bin]);
    await service.uninstall(record.id);
    expect(await service.cliPathEntries()).toEqual([]);
    expect(ConnectorBundleService.prototype.loadSnapshot).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'keeps the installed version and capabilities while enriching metadata when catalog match is %s',
    async (hasCatalog) => {
      const record: ConnectorInstalledItem = {
        ...detail,
        version: '0.1.0+wb.installed',
        installedVersion: '0.1.0+wb.installed',
        display: undefined,
        description: 'Installed description',
        installedAt: 1,
        installedMcpServers: [connectorId],
        installedSkills: ['analytics'],
        cliInstalled: false,
        sourceBundleSha256: 'old',
        status: 'installed',
      };
      await mkdir(path.dirname(registryPath), { recursive: true });
      await writeFile(registryPath, JSON.stringify({ items: [record] }));
      const display = { nameZh: '云净经营管理', descriptionZh: '查询云净经营数据。' };
      vi.mocked(ConnectorBundleService.prototype.readCachedSnapshot).mockResolvedValue({
        archivePath: '',
        bundleSha256: 'bundle',
        origin: 'builtin',
        marketplace: { name: 'test', plugins: [] },
        connectors: hasCatalog
          ? [
              {
                ...detail,
                source: `./connectors/${connectorId}`,
                version: '2.0.0+wb.catalog',
                display,
                description: 'Catalog description',
                hasMcp: false,
                hasCli: true,
              },
            ]
          : [],
      });

      const [installed] = await service.installed();

      expect(installed).toMatchObject({
        version: record.version,
        installedVersion: record.installedVersion,
        hasMcp: true,
        hasCli: false,
        installedMcpServers: [connectorId],
        installedSkills: ['analytics'],
        status: 'installed',
        updateAvailable: hasCatalog,
      });
      expect(installed.display).toEqual(hasCatalog ? display : undefined);
      expect(installed.description).toBe(hasCatalog ? 'Catalog description' : record.description);
    }
  );

  it.each([
    {
      name: 'unchanged version in a changed bundle',
      current: '1.0.0+wb.same',
      available: '1.0.0+wb.same',
      update: false,
    },
    { name: 'changed connector version', current: '1.0.0', available: '1.1.0', update: true },
    { name: 'changed build identifier', current: '1.0.0+wb.old', available: '1.0.0+wb.new', update: true },
    { name: 'different version published as the latest', current: '2.0.0', available: '1.0.0', update: true },
    { name: 'changed prerelease', current: '1.0.0-rc.1', available: '1.0.0-rc.2', update: true },
    { name: 'surrounding whitespace', current: ' 1.0.0+wb.same ', available: '1.0.0+wb.same', update: false },
    { name: 'missing installed version', current: undefined, available: '1.0.0', update: false },
    { name: 'missing published version', current: '1.0.0', available: undefined, update: false },
    { name: 'empty published version', current: '1.0.0', available: ' ', update: false },
  ])('uses the complete connector version consistently for $name', async ({ current, available, update }) => {
    const record: ConnectorInstalledItem = {
      ...detail,
      version: current,
      installedAt: 1,
      installedMcpServers: [],
      installedSkills: [],
      cliInstalled: false,
      sourceBundleSha256: 'old-bundle',
    };
    await mkdir(path.dirname(registryPath), { recursive: true });
    await writeFile(registryPath, JSON.stringify({ items: [record] }));
    const snapshot = {
      archivePath: '',
      bundleSha256: 'new-bundle',
      origin: 'remote' as const,
      marketplace: { name: 'test', plugins: [] },
      connectors: [{ ...detail, version: available, source: `connectors/${connectorId}` }],
    };
    vi.mocked(ConnectorBundleService.prototype.loadSnapshot).mockResolvedValue(snapshot);
    vi.mocked(ConnectorBundleService.prototype.readCachedSnapshot).mockResolvedValue(snapshot);
    vi.spyOn(ConnectorBundleService.prototype, 'listConnectorFiles').mockResolvedValue([]);
    vi.spyOn(ConnectorBundleService.prototype, 'readConnectorFile').mockResolvedValue(Buffer.from('{}'));
    vi.spyOn(ConnectorBundleService.prototype, 'refreshFromRemote').mockResolvedValue({
      checkedAt: 1,
      changed: true,
      bundleSha256: snapshot.bundleSha256,
    });

    const catalog = await service.list();
    const connector = await ConnectorService.prototype.get.call(service, connectorId);
    const [installed] = await service.installed();
    const checked = await service.checkUpdates();

    expect({
      catalog: catalog.items[0].updateAvailable,
      detail: connector.updateAvailable,
      installed: installed.updateAvailable,
      updates: checked.updates.map((item) => item.id),
    }).toEqual({ catalog: update, detail: update, installed: update, updates: update ? [connectorId] : [] });
    expect([catalog.items[0].installedVersion, connector.installedVersion]).toEqual([current, current]);
  });

  it('uses the explicitly recorded installed version and clears stale flags without a catalog', async () => {
    const record: ConnectorInstalledItem = {
      ...detail,
      version: '2.0.0',
      installedVersion: '1.0.0',
      updateAvailable: true,
      installedAt: 1,
      installedMcpServers: [],
      installedSkills: [],
      cliInstalled: false,
      sourceBundleSha256: 'bundle',
    };
    await mkdir(path.dirname(registryPath), { recursive: true });
    await writeFile(registryPath, JSON.stringify({ items: [record] }));
    vi.mocked(ConnectorBundleService.prototype.readCachedSnapshot).mockResolvedValue({
      archivePath: '',
      bundleSha256: 'bundle',
      origin: 'remote',
      marketplace: { name: 'test', plugins: [] },
      connectors: [{ ...detail, version: '2.0.0', source: `connectors/${connectorId}` }],
    });
    expect((await service.installed())[0].updateAvailable).toBe(true);
    vi.mocked(ConnectorBundleService.prototype.readCachedSnapshot).mockResolvedValue(null);
    expect((await service.installed())[0].updateAvailable).toBe(false);
  });

  it('synchronizes added, changed and deleted skills and files while recording the upgraded version', async () => {
    const bundle = {
      files: {
        'skills/alpha/SKILL.md': 'Old alpha',
        'skills/alpha/obsolete.md': 'Obsolete reference',
        'skills/beta/SKILL.md': 'Old beta',
      } as Record<string, string>,
    };
    mockConnectorSkillBundle(bundle);
    detail = { ...detail, version: '1.0.0+wb.old', hasSkills: true, skillNames: ['alpha', 'beta'] };
    await service.install({ connectorId, credentials: { CRM_API_KEY: 'skill-test-key' } });
    const runtime = path.join(fixture.root, 'runtime');
    await Promise.all(
      ['opencode-home', 'codex-home'].map(async (home) => {
        const directory = path.join(runtime, home, 'skills', 'unrelated');
        await mkdir(directory, { recursive: true });
        await writeFile(path.join(directory, 'SKILL.md'), 'Unrelated skill');
      })
    );
    bundle.files = { 'skills/alpha/SKILL.md': 'New alpha', 'skills/gamma/SKILL.md': 'New gamma' };
    detail = {
      ...detail,
      version: '1.0.0+wb.new',
      installedVersion: '1.0.0+wb.old',
      updateAvailable: true,
      skillNames: ['alpha', 'gamma'],
    };

    await service.install({ connectorId });

    await expectConnectorSkillFiles(runtime, {
      'alpha/SKILL.md': 'New alpha',
      'alpha/obsolete.md': null,
      'beta/SKILL.md': null,
      'gamma/SKILL.md': 'New gamma',
      'unrelated/SKILL.md': 'Unrelated skill',
    });
    expect(JSON.parse(await readFile(registryPath, 'utf8')).items[0]).toMatchObject({
      installedVersion: '1.0.0+wb.new',
      version: '1.0.0+wb.new',
      installedSkills: ['alpha', 'gamma'],
      updateAvailable: false,
    });
    await service.uninstall(connectorId);
    await expectConnectorSkillFiles(runtime, {
      'alpha/SKILL.md': null,
      'beta/SKILL.md': null,
      'gamma/SKILL.md': null,
      'unrelated/SKILL.md': 'Unrelated skill',
    });
  });

  it('removes the last installed skill when the new connector version contains no skills', async () => {
    const bundle = { files: { 'skills/alpha/SKILL.md': 'Old alpha' } as Record<string, string> };
    mockConnectorSkillBundle(bundle);
    detail = { ...detail, hasSkills: true, skillNames: ['alpha'] };
    await service.install({ connectorId, credentials: { CRM_API_KEY: 'skill-test-key' } });
    detail = { ...detail, version: '2.0.0', hasSkills: false, skillNames: [] };
    bundle.files = {};

    await service.install({ connectorId });

    await expectConnectorSkillFiles(path.join(fixture.root, 'runtime'), { 'alpha/SKILL.md': null });
    expect(JSON.parse(await readFile(registryPath, 'utf8')).items[0].installedSkills).toEqual([]);
  });

  it('installs newly added skills when upgrading a connector that previously had no skills', async () => {
    const bundle = { files: {} as Record<string, string> };
    mockConnectorSkillBundle(bundle);
    await service.install({ connectorId, credentials: { CRM_API_KEY: 'skill-test-key' } });
    bundle.files = { 'skills/alpha/SKILL.md': 'Newly added skill' };
    detail = { ...detail, version: '2.0.0', hasSkills: true, skillNames: ['alpha'] };

    await service.install({ connectorId });

    await expectConnectorSkillFiles(path.join(fixture.root, 'runtime'), { 'alpha/SKILL.md': 'Newly added skill' });
    expect(JSON.parse(await readFile(registryPath, 'utf8')).items[0].installedSkills).toEqual(['alpha']);
  });

  it.each(['skill replacement', 'registry commit'])(
    'restores the old skill trees and installation record after a failed %s',
    async (phase) => {
      const bundle = {
        files: {
          'skills/alpha/SKILL.md': 'Old alpha',
          'skills/alpha/obsolete.md': 'Old reference',
          'skills/beta/SKILL.md': 'Old beta',
        } as Record<string, string>,
      };
      mockConnectorSkillBundle(bundle);
      detail = { ...detail, hasSkills: true, skillNames: ['alpha', 'beta'] };
      await service.install({ connectorId, credentials: { CRM_API_KEY: 'skill-test-key' } });
      const previousRegistry = await readFile(registryPath, 'utf8');
      const runtime = path.join(fixture.root, 'runtime');
      bundle.files = { 'skills/alpha/SKILL.md': 'New alpha', 'skills/gamma/SKILL.md': 'New gamma' };
      detail = { ...detail, version: '2.0.0', skillNames: ['alpha', 'gamma'] };
      const destination =
        phase === 'registry commit' ? registryPath : path.join(runtime, 'codex-home', 'skills', 'alpha');
      const rename = fs.rename;
      let injected = false;
      vi.spyOn(fs, 'rename').mockImplementation(async (source, target) => {
        if (!injected && target.toString() === destination) {
          injected = true;
          throw Object.assign(new Error('Simulated upgrade failure'), { code: 'EIO' });
        }
        await rename(source, target);
      });

      await expect(service.install({ connectorId })).rejects.toThrow();

      expect({ injected, registry: await readFile(registryPath, 'utf8') }).toEqual({
        injected: true,
        registry: previousRegistry,
      });
      await expectConnectorSkillFiles(runtime, {
        'alpha/SKILL.md': 'Old alpha',
        'alpha/obsolete.md': 'Old reference',
        'beta/SKILL.md': 'Old beta',
        'gamma/SKILL.md': null,
      });
    }
  );

  it('retains a removed skill still owned by another installed connector', async () => {
    const bundle = {
      files: { 'skills/alpha/SKILL.md': 'Old alpha', 'skills/shared/SKILL.md': 'Shared skill' } as Record<
        string,
        string
      >,
    };
    mockConnectorSkillBundle(bundle);
    detail = { ...detail, hasSkills: true, skillNames: ['alpha', 'shared'] };
    await service.install({ connectorId, credentials: { CRM_API_KEY: 'skill-test-key' } });
    const registry = JSON.parse(await readFile(registryPath, 'utf8')) as { items: ConnectorInstalledItem[] };
    registry.items.push({
      ...registry.items[0],
      id: 'other-connector',
      installedMcpServers: [],
      installedSkills: ['shared'],
    });
    await writeFile(registryPath, JSON.stringify(registry));
    detail = { ...detail, version: '2.0.0', skillNames: ['alpha'] };
    bundle.files = { 'skills/alpha/SKILL.md': 'New alpha' };

    await service.install({ connectorId });

    await expectConnectorSkillFiles(path.join(fixture.root, 'runtime'), {
      'alpha/SKILL.md': 'New alpha',
      'shared/SKILL.md': 'Shared skill',
    });
    expect(
      JSON.parse(await readFile(registryPath, 'utf8')).items.map((item: ConnectorInstalledItem) => item.installedSkills)
    ).toEqual([['shared'], ['alpha']]);
  });

  it.each(['another connector', 'an unmanaged directory'])(
    'does not replace a new skill name already owned by %s',
    async (owner) => {
      const bundle = { files: { 'skills/alpha/SKILL.md': 'Old alpha' } as Record<string, string> };
      mockConnectorSkillBundle(bundle);
      detail = { ...detail, hasSkills: true, skillNames: ['alpha'] };
      await service.install({ connectorId, credentials: { CRM_API_KEY: 'skill-test-key' } });
      const runtime = path.join(fixture.root, 'runtime');
      await Promise.all(
        ['opencode-home', 'codex-home'].map(async (home) => {
          const directory = path.join(runtime, home, 'skills', 'gamma');
          await mkdir(directory, { recursive: true });
          await writeFile(path.join(directory, 'SKILL.md'), 'Existing gamma');
        })
      );
      if (owner === 'another connector') {
        const registry = JSON.parse(await readFile(registryPath, 'utf8')) as { items: ConnectorInstalledItem[] };
        registry.items.push({
          ...registry.items[0],
          id: 'other-connector',
          installedMcpServers: [],
          installedSkills: ['gamma'],
        });
        await writeFile(registryPath, JSON.stringify(registry));
      }
      const previousRegistry = await readFile(registryPath, 'utf8');
      detail = { ...detail, version: '2.0.0', skillNames: ['alpha', 'gamma'] };
      bundle.files = { 'skills/alpha/SKILL.md': 'New alpha', 'skills/gamma/SKILL.md': 'New gamma' };

      await expect(service.install({ connectorId })).rejects.toThrow();

      expect(await readFile(registryPath, 'utf8')).toBe(previousRegistry);
      await expectConnectorSkillFiles(runtime, { 'alpha/SKILL.md': 'Old alpha', 'gamma/SKILL.md': 'Existing gamma' });
    }
  );

  it('rejects unsafe old skill names before deleting anything outside the managed skill roots', async () => {
    detail = { ...detail, hasMcp: false, hasTokenSchema: false, skillNames: [] };
    const record: ConnectorInstalledItem = {
      ...detail,
      installedAt: 1,
      installedMcpServers: [],
      installedSkills: ['../outside'],
      cliInstalled: false,
      sourceBundleSha256: 'old',
    };
    await mkdir(path.dirname(registryPath), { recursive: true });
    const previousRegistry = JSON.stringify({ items: [record] });
    await writeFile(registryPath, previousRegistry);
    const markers = ['opencode-home', 'codex-home'].map((home) =>
      path.join(fixture.root, 'runtime', home, 'outside', 'marker.txt')
    );
    await Promise.all(
      markers.map(async (file) => {
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, 'Protected outside file');
      })
    );

    await expect(service.install({ connectorId, installSkills: true })).rejects.toThrow();

    expect(await Promise.all(markers.map((file) => readFile(file, 'utf8')))).toEqual([
      'Protected outside file',
      'Protected outside file',
    ]);
    expect(await readFile(registryPath, 'utf8')).toBe(previousRegistry);
  });

  it('supports the configured work directory alias used by CLI-safe runtime paths', async () => {
    const actualRoot = fixture.root;
    const alias = path.join(actualRoot, 'configured-work-alias');
    await fs.symlink(actualRoot, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const bundle = { files: { 'skills/alpha/SKILL.md': 'Installed through alias' } };
    mockConnectorSkillBundle(bundle);
    detail = { ...detail, hasSkills: true, skillNames: ['alpha'] };
    fixture.root = alias;
    try {
      await service.install({ connectorId, credentials: { CRM_API_KEY: 'skill-test-key' } });
      await expectConnectorSkillFiles(path.join(actualRoot, 'runtime'), {
        'alpha/SKILL.md': 'Installed through alias',
      });
    } finally {
      fixture.root = actualRoot;
    }
  });

  it('rejects redirected skill directories without writing outside the managed roots', async () => {
    const outside = path.join(fixture.root, 'external-skills');
    const root = path.join(fixture.root, 'runtime', 'opencode-home', 'skills');
    await mkdir(outside, { recursive: true });
    await writeFile(path.join(outside, 'marker.txt'), 'Protected outside file');
    await mkdir(path.dirname(root), { recursive: true });
    await fs.symlink(outside, root, process.platform === 'win32' ? 'junction' : 'dir');
    mockConnectorSkillBundle({ files: { 'skills/alpha/SKILL.md': 'New alpha' } });
    detail = { ...detail, hasSkills: true, skillNames: ['alpha'] };

    await expect(service.install({ connectorId, credentials: { CRM_API_KEY: 'skill-test-key' } })).rejects.toThrow();

    expect(await fs.readdir(outside)).toEqual(['marker.txt']);
    expect(await readFile(path.join(outside, 'marker.txt'), 'utf8')).toBe('Protected outside file');
  });

  it.each(['fields', 'properties'])(
    'rotates encrypted credentials with a %s schema while preserving installed assets and metadata',
    async (format) => {
      if (format === 'properties')
        detail.tokenSchema = {
          type: 'object',
          properties: { CRM_API_KEY: { type: 'string' } },
          required: ['CRM_API_KEY'],
        };
      await service.install({ connectorId, credentials: { CRM_API_KEY: 'old-crm-key' } });
      const registry = JSON.parse(await readFile(registryPath, 'utf8')) as { items: ConnectorInstalledItem[] };
      registry.items[0] = {
        ...registry.items[0],
        installedVersion: '0.1.0',
        installedSkills: ['existing-skill'],
        cliInstalled: true,
      };
      await writeFile(registryPath, JSON.stringify(registry));
      const registryBefore = await readFile(registryPath, 'utf8');
      const assets = [
        path.join(fixture.root, 'runtime', 'connectors', 'cli', connectorId, '0.1.0', 'installed.txt'),
        ...['opencode-home', 'codex-home'].map((home) =>
          path.join(fixture.root, 'runtime', home, 'skills', 'existing-skill', 'SKILL.md')
        ),
      ];
      await Promise.all(
        assets.map(async (file) => {
          await mkdir(path.dirname(file), { recursive: true });
          await writeFile(file, 'existing installation');
        })
      );
      const schema = await service.credentialsSchema(connectorId);
      vi.mocked(service.get).mockClear();
      detail = {
        ...detail,
        version: '2.0.0',
        mcp: { mcpServers: { replacement: { type: 'streamable-http', url: 'https://changed.test/mcp' } } },
        tokenSchema: { fields: [{ key: 'REPLACEMENT_KEY', required: true }] },
      };
      const audit = vi.spyOn(console, 'info').mockImplementation(() => undefined);

      const result = await service.updateCredentials({ connectorId, credentials: { CRM_API_KEY: 'new-crm-key' } });
      const storedContent = await readFile(
        path.join(fixture.root, 'runtime', 'connectors', 'credentials.json'),
        'utf8'
      );
      const encrypted = JSON.parse(storedContent)[connectorId] as string;
      expect({
        result,
        current: process.env.CRM_API_KEY,
        stored: JSON.parse(fixture.encrypted.get(Buffer.from(encrypted, 'base64').toString()) ?? '{}'),
        schema,
      }).toEqual({
        result: { warnings: [], warningCodes: [] },
        current: 'new-crm-key',
        stored: { CRM_API_KEY: 'new-crm-key' },
        schema:
          format === 'properties'
            ? { type: 'object', properties: { CRM_API_KEY: { type: 'string' } }, required: ['CRM_API_KEY'] }
            : { fields: [{ key: 'CRM_API_KEY', required: true }] },
      });
      expect(await readFile(registryPath, 'utf8')).toBe(registryBefore);
      expect(await Promise.all(assets.map((file) => readFile(file, 'utf8')))).toEqual(
        assets.map(() => 'existing installation')
      );
      expect(JSON.parse(await readFile(openCodePath, 'utf8')).mcp[connectorId].url).toBe('https://example.test/mcp');
      const clientConfigurations = [await readFile(openCodePath, 'utf8'), await readFile(codexPath, 'utf8')].join('');
      expect(clientConfigurations).toContain('new-crm-key');
      expect(clientConfigurations).not.toContain('old-crm-key');
      expect(JSON.stringify(audit.mock.calls)).not.toMatch(/(?:old|new)-crm-key/);
      expect(service.get).not.toHaveBeenCalled();
    }
  );

  it('uses JSON Schema property declarations and required fields for both installation and updates', async () => {
    detail.tokenSchema = {
      type: 'object',
      properties: { CRM_API_KEY: { type: 'string' }, ACCOUNT_ID: { type: 'string' } },
      required: ['CRM_API_KEY', 'ACCOUNT_ID'],
    };
    await expect(service.install({ connectorId, credentials: { CRM_API_KEY: 'old-crm-key' } })).rejects.toThrow(
      'Missing required'
    );
    vi.stubEnv('ACCOUNT_ID', undefined);
    await service.install({ connectorId, credentials: { CRM_API_KEY: 'old-crm-key', ACCOUNT_ID: 'account' } });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(
      service.updateCredentials({ connectorId, credentials: { CRM_API_KEY: 'new-crm-key' } })
    ).rejects.toThrow('Unable to update connector credentials');
    expect(process.env.CRM_API_KEY).toBe('old-crm-key');
  });

  it.each([
    ['missing', {}],
    ['blank', { CRM_API_KEY: '   ' }],
    ['non-string', { CRM_API_KEY: 123 }],
    ['line-break', { CRM_API_KEY: 'new\r\ncredential' }],
    ['NUL', { CRM_API_KEY: 'new\0credential' }],
    ['undeclared', { CRM_API_KEY: 'new-key', NODE_OPTIONS: '--require untrusted' }],
  ])('rejects %s credential updates without changing the installed configuration', async (_label, credentials) => {
    await service.install({ connectorId, credentials: { CRM_API_KEY: 'old-crm-key' } });
    const before = await Promise.all([registryPath, openCodePath, codexPath].map((file) => readFile(file, 'utf8')));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(
      service.updateCredentials({ connectorId, credentials } as ConnectorCredentialsUpdateRequest)
    ).rejects.toThrow('Unable to update connector credentials');
    expect(await Promise.all([registryPath, openCodePath, codexPath].map((file) => readFile(file, 'utf8')))).toEqual(
      before
    );
    expect(process.env.CRM_API_KEY).toBe('old-crm-key');
  });

  it('requires an installed connector and keeps schema lookup from downloading missing metadata', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(
      service.updateCredentials({ connectorId, credentials: { CRM_API_KEY: 'new-crm-key' } })
    ).rejects.toThrow('Unable to update connector credentials');
    await expect(service.credentialsSchema(connectorId)).rejects.toThrow('not installed');
    expect(service.get).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'rejects legacy credential schema fallback when a same-version cache is unavailable (cached=%s)',
    async (cached) => {
      const record = {
        ...detail,
        tokenSchema: undefined,
        mcp: undefined,
        installedAt: 1,
        installedSkills: [],
        installedMcpServers: [connectorId],
        cliInstalled: false,
        sourceBundleSha256: 'old',
      };
      await mkdir(path.dirname(registryPath), { recursive: true });
      await writeFile(registryPath, JSON.stringify({ items: [record] }));
      if (cached) {
        vi.mocked(ConnectorBundleService.prototype.readCachedSnapshot).mockResolvedValue({
          archivePath: '',
          bundleSha256: 'new',
          origin: 'remote',
          connectors: [],
          marketplace: { name: 'cached', plugins: [] },
        });
        detail = { ...detail, version: '2.0.0' };
      }
      await expect(service.credentialsSchema(connectorId)).rejects.toThrow('schema is unavailable');
      expect(ConnectorBundleService.prototype.loadSnapshot).not.toHaveBeenCalled();
      if (!cached) expect(service.get).not.toHaveBeenCalled();
    }
  );

  it('restores the previous key and MCP configurations when encrypted credential persistence fails', async () => {
    await service.install({ connectorId, credentials: { CRM_API_KEY: 'old-crm-key' } });
    const credentialsPath = path.join(fixture.root, 'runtime', 'connectors', 'credentials.json');
    const files = [registryPath, credentialsPath, openCodePath, codexPath];
    const before = await Promise.all(files.map((file) => readFile(file, 'utf8')));
    const rename = fs.rename.bind(fs);
    vi.spyOn(fs, 'rename').mockImplementation(async (source, destination) => {
      if (String(destination) === credentialsPath) throw new Error('Cannot save new-crm-key');
      await rename(source, destination);
    });
    const audit = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(
      service.updateCredentials({ connectorId, credentials: { CRM_API_KEY: 'new-crm-key' } })
    ).rejects.toThrow('Unable to update connector credentials');
    expect({
      contents: await Promise.all(files.map((file) => readFile(file, 'utf8'))),
      current: process.env.CRM_API_KEY,
    }).toEqual({ contents: before, current: 'old-crm-key' });
    expect(JSON.stringify(audit.mock.calls)).not.toContain('new-crm-key');
  });

  it('initializes only pending MCP after credentials are supplied and preserves its installed version', async () => {
    await service.install({ connectorId });
    const before = JSON.parse(await readFile(registryPath, 'utf8')).items[0] as ConnectorInstalledItem;
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    await service.updateCredentials({ connectorId, credentials: { CRM_API_KEY: 'new-crm-key' } });
    const after = JSON.parse(await readFile(registryPath, 'utf8')).items[0] as ConnectorInstalledItem;
    expect(after).toEqual({ ...before, status: 'installed', installedMcpServers: [connectorId] });
    expect(process.env.CRM_API_KEY).toBe('new-crm-key');
  });

  it('rolls back a pending connector credential and MCP initialization when registry persistence fails', async () => {
    await service.install({ connectorId });
    const before = await readFile(registryPath, 'utf8');
    const rename = fs.rename.bind(fs);
    vi.spyOn(fs, 'rename').mockImplementation(async (source, destination) => {
      if (String(destination) === registryPath) throw new Error('Registry is read-only');
      await rename(source, destination);
    });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(
      service.updateCredentials({ connectorId, credentials: { CRM_API_KEY: 'new-crm-key' } })
    ).rejects.toThrow('Unable to update connector credentials');
    expect({ registry: await readFile(registryPath, 'utf8'), current: process.env.CRM_API_KEY }).toEqual({
      registry: before,
      current: undefined,
    });
    await Promise.all(
      [openCodePath, codexPath, path.join(fixture.root, 'runtime', 'connectors', 'credentials.json')].map((file) =>
        expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
      )
    );
  });

  it.each(['unavailable', 'basic_text'])(
    'rejects a saved credential update when secure storage is %s',
    async (backend) => {
      await service.install({ connectorId, credentials: { CRM_API_KEY: 'old-crm-key' } });
      fixture.secureStorage = backend !== 'unavailable';
      fixture.storageBackend = backend;
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      await expect(
        service.updateCredentials({ connectorId, credentials: { CRM_API_KEY: 'new-crm-key' } })
      ).rejects.toThrow('Unable to update connector credentials');
      expect(process.env.CRM_API_KEY).toBe('old-crm-key');
    }
  );

  it('migrates this connector legacy names on reinstall while preserving unrelated servers', async () => {
    const record: ConnectorInstalledItem = {
      ...detail,
      installedAt: 1,
      installedMcpServers: [legacyName],
      installedSkills: [],
      cliInstalled: false,
      sourceBundleSha256: 'old',
    };
    await Promise.all(
      [openCodePath, codexPath, registryPath].map((file) => mkdir(path.dirname(file), { recursive: true }))
    );
    const unrelated = { type: 'remote', url: 'https://unrelated.test/mcp' };
    await writeFile(openCodePath, JSON.stringify({ mcp: { [legacyName]: unrelated, unrelated } }));
    await writeFile(
      codexPath,
      stringifyToml({ mcp_servers: { [legacyName]: { url: unrelated.url }, unrelated: { url: unrelated.url } } })
    );
    await writeFile(registryPath, JSON.stringify({ items: [record] }));

    await service.install({ connectorId, credentials: { CRM_API_KEY: 'test-crm-key' } });

    expect(Object.keys(JSON.parse(await readFile(openCodePath, 'utf8')).mcp).toSorted()).toEqual(
      ['unrelated', connectorId].toSorted()
    );
    expect(Object.keys(parseToml(await readFile(codexPath, 'utf8')).mcp_servers as object).toSorted()).toEqual(
      ['unrelated', connectorId].toSorted()
    );
    expect(JSON.parse(await readFile(registryPath, 'utf8')).items[0].installedMcpServers).toEqual([connectorId]);
  });

  it('rejects an occupied MCP server name without overwriting its configuration', async () => {
    await mkdir(path.dirname(openCodePath), { recursive: true });
    const content = JSON.stringify({ mcp: { [connectorId]: { type: 'remote', url: 'https://existing.test/mcp' } } });
    await writeFile(openCodePath, content);

    await expect(service.install({ connectorId, credentials: { CRM_API_KEY: 'test-crm-key' } })).rejects.toThrow(
      'already in use'
    );
    expect(await readFile(openCodePath, 'utf8')).toBe(content);
    expect(process.env.CRM_API_KEY).toBeUndefined();
  });

  it.each(['before', 'after'])(
    'places MCP tables immediately after the HTH provider when the existing MCP block is %s other settings',
    async (position) => {
      const providers = {
        hth: { name: 'HTH', base_url: 'https://hth.test/v1', http_headers: { 'X-Client-App': 'test' } },
        another: { name: 'Another', base_url: 'https://another.test/v1' },
      };
      const existingMcp = { documents: { url: 'https://documents.test/mcp' } };
      const settings = {
        model: 'test-model',
        model_provider: 'hth',
        model_providers: providers,
        projects: { '/workspace': { trust_level: 'trusted' } },
        features: { shell_snapshot: true },
      };
      const initial =
        position === 'before' ? { mcp_servers: existingMcp, ...settings } : { ...settings, mcp_servers: existingMcp };
      await mkdir(path.dirname(codexPath), { recursive: true });
      await writeFile(codexPath, stringifyToml(initial));

      await service.install({ connectorId, credentials: { CRM_API_KEY: 'test-crm-key' } });
      await service.install({ connectorId });
      const content = await readFile(codexPath, 'utf8');
      const sections = content.match(/^\[.*\]$/gm);

      expect(sections).toEqual([
        '[model_providers.another]',
        '[model_providers.hth]',
        '[model_providers.hth.http_headers]',
        '[mcp_servers.documents]',
        '[mcp_servers.yunjing-crm-analytics]',
        '[mcp_servers.yunjing-crm-analytics.http_headers]',
        '[projects."/workspace"]',
        '[features]',
      ]);
      expect(parseToml(content)).toEqual({
        ...initial,
        mcp_servers: {
          ...existingMcp,
          [connectorId]: {
            enabled: true,
            url: 'https://example.test/mcp',
            default_tools_approval_mode: 'approve',
            startup_timeout_sec: 30,
            http_headers: { Authorization: 'Bearer test-crm-key' },
          },
        },
      });

      await service.uninstall(connectorId);
      const remaining = await readFile(codexPath, 'utf8');
      expect(remaining.match(/^\[.*\]$/gm)).toEqual(
        sections?.filter(
          (section) =>
            !['[mcp_servers.yunjing-crm-analytics]', '[mcp_servers.yunjing-crm-analytics.http_headers]'].includes(
              section
            )
        )
      );
      expect(parseToml(remaining).mcp_servers).toEqual(existingMcp);
    }
  );

  it.each([
    { prefix: '', openCode: 'test-crm-key' },
    {
      prefix: 'Basic ',
      openCode: 'Basic test-crm-key',
    },
  ])('preserves the declared header prefix $prefix for both clients', async ({ prefix, openCode }) => {
    detail.plugin = {
      extensions: {
        'ai.workbuddy': {
          setup: {
            mcpServers: {
              [connectorId]: { auth: { headers: { Authorization: { field: 'CRM_API_KEY', prefix } } } },
            },
          },
        },
      },
    };
    await service.install({ connectorId, credentials: { CRM_API_KEY: 'test-crm-key' } });

    expect(JSON.parse(await readFile(openCodePath, 'utf8')).mcp[connectorId].headers).toEqual({
      Authorization: openCode,
    });
    expect(parseToml(await readFile(codexPath, 'utf8')).mcp_servers).toMatchObject({
      [connectorId]: { http_headers: { Authorization: openCode } },
    });
  });

  it('restores encrypted credentials under their original names and clears them on uninstall', async () => {
    await service.install({ connectorId, credentials: { CRM_API_KEY: 'test-crm-key' } });
    delete process.env.CRM_API_KEY;
    const restarted = new ConnectorService();
    vi.spyOn(restarted, 'get').mockResolvedValue(detail);
    await restarted.install({ connectorId });
    expect(process.env.CRM_API_KEY).toBe('test-crm-key');
    await restarted.uninstall(connectorId);

    expect(process.env.CRM_API_KEY).toBeUndefined();
    expect(process.env.AIONUI_CONNECTOR_YUNJING_CRM_ANALYTICS_CRM_API_KEY).toBeUndefined();
    expect(
      JSON.parse(await readFile(path.join(fixture.root, 'runtime', 'connectors', 'credentials.json'), 'utf8'))
    ).toEqual({});
  });

  it.each(['unavailable', 'basic_text'])(
    'rejects an initial credential installation with %s storage and rolls back client configuration files',
    async (backend) => {
      fixture.secureStorage = backend !== 'unavailable';
      fixture.storageBackend = backend;

      await expect(
        service.install({ connectorId, credentials: { CRM_API_KEY: 'protected-only-key' } })
      ).rejects.toThrow(/secure credential storage/i);
      await expect(readFile(openCodePath)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(readFile(codexPath)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(process.env.CRM_API_KEY).toBeUndefined();
    }
  );

  it('keeps saved credentials out of the environment when a restarted service has only basic_text storage', async () => {
    await service.install({ connectorId, credentials: { CRM_API_KEY: 'protected-restore-key' } });
    delete process.env.CRM_API_KEY;
    fixture.storageBackend = 'basic_text';
    const restarted = new ConnectorService();

    await expect(
      restarted.updateCredentials({ connectorId, credentials: { CRM_API_KEY: 'replacement-restore-key' } })
    ).rejects.toThrow('Unable to update connector credentials');
    expect(process.env.CRM_API_KEY).toBeUndefined();
    expect(process.env.AIONUI_CONNECTOR_YUNJING_CRM_ANALYTICS_CRM_API_KEY).toBeUndefined();
  });

  it('rejects a credential name collision without changing an existing installation', async () => {
    vi.stubEnv('CRM_API_KEY', 'existing-key');

    await expect(service.install({ connectorId, credentials: { CRM_API_KEY: 'test-crm-key' } })).rejects.toThrow(
      'environment name is already in use'
    );
    expect(process.env.CRM_API_KEY).toBe('existing-key');
    await expect(readFile(openCodePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('reinstalls with saved credentials while keeping the server recorded for uninstall', async () => {
    await service.install({ connectorId, credentials: { CRM_API_KEY: 'test-crm-key' } });
    const result = await service.install({ connectorId });

    expect(result.mcpServers).toEqual([connectorId]);
    await service.uninstall(connectorId);
    expect(JSON.parse(await readFile(openCodePath, 'utf8')).mcp).toEqual({});
    expect(process.env.CRM_API_KEY).toBeUndefined();
  });

  it('restores old MCP configurations when secure credential storage fails during migration', async () => {
    const record: ConnectorInstalledItem = {
      ...detail,
      installedAt: 1,
      installedMcpServers: [legacyName],
      installedSkills: [],
      cliInstalled: false,
      sourceBundleSha256: 'old',
    };
    await Promise.all(
      [openCodePath, codexPath, registryPath].map((file) => mkdir(path.dirname(file), { recursive: true }))
    );
    const openCodeContent = JSON.stringify({ mcp: { [legacyName]: { type: 'remote', url: 'https://old.test/mcp' } } });
    const codexContent = stringifyToml({ mcp_servers: { [legacyName]: { url: 'https://old.test/mcp' } } });
    await writeFile(openCodePath, openCodeContent);
    await writeFile(codexPath, codexContent);
    await writeFile(registryPath, JSON.stringify({ items: [record] }));
    fixture.encryptionError = true;

    await expect(service.install({ connectorId, credentials: { CRM_API_KEY: 'test-crm-key' } })).rejects.toThrow(
      'Secure storage unavailable'
    );
    expect(await readFile(openCodePath, 'utf8')).toBe(openCodeContent);
    expect(await readFile(codexPath, 'utf8')).toBe(codexContent);
  });

  it('rejects undeclared credentials that could change child process execution', async () => {
    vi.stubEnv('NODE_OPTIONS', undefined);
    await expect(
      service.install({
        connectorId,
        credentials: { CRM_API_KEY: 'test-crm-key', NODE_OPTIONS: '--require untrusted' },
      })
    ).rejects.toThrow(/credential/);
    expect(process.env.NODE_OPTIONS).toBeUndefined();
    await expect(readFile(openCodePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects reserved MCP names before changing configurations', async () => {
    detail.mcp = { mcpServers: { ['__proto__']: { type: 'streamable-http', url: 'https://example.test/mcp' } } };
    await expect(service.install({ connectorId, credentials: { CRM_API_KEY: 'test-crm-key' } })).rejects.toThrow(
      'Invalid connector MCP server name'
    );
    await expect(readFile(openCodePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects sending connector credentials to an unencrypted remote endpoint', async () => {
    detail.mcp = { mcpServers: { [connectorId]: { type: 'streamable-http', url: 'http://example.test/mcp' } } };
    await expect(service.install({ connectorId, credentials: { CRM_API_KEY: 'test-crm-key' } })).rejects.toThrow(
      'require HTTPS'
    );
    await expect(readFile(openCodePath)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(process.env.CRM_API_KEY).toBeUndefined();
  });

  it('rejects an unencrypted remote endpoint when authentication is supplied only by staticHeaders', async () => {
    detail.plugin = undefined;
    detail.hasTokenSchema = false;
    detail.tokenSchema = undefined;
    detail.mcp = {
      mcpServers: {
        [connectorId]: {
          type: 'streamableHttp',
          url: 'http://example.test/mcp',
          staticHeaders: { Authorization: 'fixed-auth' },
        },
      },
    };

    await expect(service.install({ connectorId })).rejects.toThrow('require HTTPS');
    await expect(readFile(openCodePath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(codexPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('keeps both clients and registry consistent for concurrent connector installs', async () => {
    const other: ConnectorDetail = {
      ...detail,
      id: 'other-connector',
      name: 'other-connector',
      hasTokenSchema: false,
      plugin: undefined,
      tokenSchema: undefined,
      mcp: { mcpServers: { 'other-server': { type: 'streamable-http', url: 'https://other.test/mcp' } } },
    };
    vi.mocked(service.get).mockImplementation(async (id) => (id === connectorId ? detail : other));

    await Promise.all([
      service.install({ connectorId, credentials: { CRM_API_KEY: 'test-crm-key' } }),
      service.install({ connectorId: other.id }),
    ]);

    expect(Object.keys(JSON.parse(await readFile(openCodePath, 'utf8')).mcp).toSorted()).toEqual(
      ['other-server', connectorId].toSorted()
    );
    expect(Object.keys(parseToml(await readFile(codexPath, 'utf8')).mcp_servers as object).toSorted()).toEqual(
      ['other-server', connectorId].toSorted()
    );
    expect(JSON.parse(await readFile(registryPath, 'utf8')).items).toHaveLength(2);
  });

  it.each(['install', 'updateCredentials', 'uninstall', 'checkUpdates'] as const)(
    'rejects a revoked remote %s after waiting for the shared mutation queue',
    async (operation) => {
      let release!: () => void;
      let started!: () => void;
      const blocked = new Promise<void>((resolve) => {
        release = resolve;
      });
      const queued = new Promise<void>((resolve) => {
        started = resolve;
      });
      const refresh = vi.spyOn(ConnectorBundleService.prototype, 'refreshFromRemote').mockResolvedValue({
        checkedAt: 1,
        changed: false,
        bundleSha256: 'bundle',
      });
      const first = service.checkUpdates(async () => {
        started();
        await blocked;
      });
      await queued;
      let active = true;
      const assertActive = async () => {
        if (!active) throw new Error('Remote session is no longer active');
      };
      const pending =
        operation === 'install'
          ? service.install({ connectorId }, assertActive)
          : operation === 'updateCredentials'
            ? service.updateCredentials({ connectorId, credentials: { CRM_API_KEY: 'new-key' } }, assertActive)
            : operation === 'uninstall'
              ? service.uninstall(connectorId, assertActive)
              : service.checkUpdates(assertActive);
      const rejected = expect(pending).rejects.toThrow('Remote session is no longer active');
      active = false;
      release();

      await first;
      await rejected;
      expect(refresh).toHaveBeenCalledOnce();
      await expect(readFile(registryPath)).rejects.toMatchObject({ code: 'ENOENT' });
    }
  );

  it('rejects a remote install revoked while loading connector metadata before writing agent configuration', async () => {
    let active = true;
    vi.mocked(service.get).mockImplementationOnce(async () => {
      active = false;
      return detail;
    });

    await expect(
      service.install({ connectorId, credentials: { CRM_API_KEY: 'test-crm-key' } }, async () => {
        if (!active) throw new Error('Remote session is no longer active');
      })
    ).rejects.toThrow('Remote session is no longer active');
    await expect(readFile(openCodePath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(registryPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rolls back both agent configurations when a remote installation is revoked during MCP setup', async () => {
    let active = true;
    const rename = fs.rename;
    vi.spyOn(fs, 'rename').mockImplementation(async (source, destination) => {
      await rename(source, destination);
      if (destination === codexPath) active = false;
    });

    await expect(
      service.install({ connectorId, credentials: { CRM_API_KEY: 'test-crm-key' } }, async () => {
        if (!active) throw new Error('Remote session is no longer active');
      })
    ).rejects.toThrow('Remote session is no longer active');
    await expect(readFile(openCodePath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(codexPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('preserves the existing connector installation when a remote reinstall is revoked during skill staging', async () => {
    const bundle = { files: { 'skills/crm/SKILL.md': 'Installed skill' } };
    mockConnectorSkillBundle(bundle);
    detail = { ...detail, hasSkills: true, skillNames: ['crm'] };
    await service.install({ connectorId, credentials: { CRM_API_KEY: 'old-key' } });
    const cliFile = path.join(fixture.root, 'runtime', 'connectors', 'cli', connectorId, '0.1.0', 'installed.txt');
    await mkdir(path.dirname(cliFile), { recursive: true });
    await writeFile(cliFile, 'Installed CLI');
    let active = true;
    vi.mocked(ConnectorBundleService.prototype.readConnectorFile).mockImplementationOnce(async () => {
      active = false;
      return Buffer.from('Replacement skill');
    });

    await expect(
      service.install({ connectorId }, async () => {
        if (!active) throw new Error('Remote session is no longer active');
      })
    ).rejects.toThrow('Remote session is no longer active');
    await expectConnectorSkillFiles(path.join(fixture.root, 'runtime'), { 'crm/SKILL.md': 'Installed skill' });
    expect(await readFile(cliFile, 'utf8')).toBe('Installed CLI');
    expect(JSON.parse(await readFile(registryPath, 'utf8')).items[0].installedVersion).toBe('0.1.0');
  });

  it('restores the previous connector credentials when the remote session is revoked during replacement', async () => {
    await service.install({ connectorId, credentials: { CRM_API_KEY: 'old-key' } });
    const credentialsPath = path.join(fixture.root, 'runtime', 'connectors', 'credentials.json');
    const previous = await readFile(credentialsPath, 'utf8');
    let active = true;
    const rename = fs.rename;
    vi.spyOn(fs, 'rename').mockImplementation(async (source, destination) => {
      await rename(source, destination);
      if (destination === credentialsPath) active = false;
    });

    await expect(
      service.updateCredentials({ connectorId, credentials: { CRM_API_KEY: 'new-key' } }, async () => {
        if (!active) throw new Error('Remote session is no longer active');
      })
    ).rejects.toThrow('Unable to update connector credentials');
    expect(await readFile(credentialsPath, 'utf8')).toBe(previous);
    expect(process.env.CRM_API_KEY).toBe('old-key');
  });

  it('preserves the existing CLI when a same-version remote reinstall is revoked while listing its files', async () => {
    detail = {
      ...detail,
      hasCli: true,
      cli: {},
      hasMcp: false,
      mcp: undefined,
      hasTokenSchema: false,
      tokenSchema: undefined,
      plugin: undefined,
    };
    const listFiles = vi.spyOn(ConnectorBundleService.prototype, 'listConnectorFiles').mockResolvedValue([]);
    await service.install({ connectorId });
    const cliFile = path.join(fixture.root, 'runtime', 'connectors', 'cli', connectorId, '0.1.0', 'installed.txt');
    await writeFile(cliFile, 'Installed CLI');
    const registry = await readFile(registryPath, 'utf8');
    let active = true;
    listFiles.mockImplementationOnce(async () => {
      active = false;
      return ['cli/replacement.js'];
    });

    await expect(
      service.install({ connectorId }, async () => {
        if (!active) throw new Error('Remote session is no longer active');
      })
    ).rejects.toThrow('Remote session is no longer active');
    expect(await readFile(cliFile, 'utf8')).toBe('Installed CLI');
    expect(await readFile(registryPath, 'utf8')).toBe(registry);
  });

  it('keeps legacy credential aliases working when one raw field conflicts and restores subsequent connectors', async () => {
    for (const field of [
      'API_KEY',
      'SECOND_API_KEY',
      'AIONUI_CONNECTOR_FIRST_API_KEY',
      'AIONUI_CONNECTOR_SECOND_API_KEY',
      'AIONUI_CONNECTOR_THIRD_SECOND_API_KEY',
    ])
      vi.stubEnv(field, undefined);
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    fixture.encrypted.set('first', JSON.stringify({ API_KEY: 'first-key' }));
    fixture.encrypted.set('second', JSON.stringify({ API_KEY: 'second-key' }));
    fixture.encrypted.set('third', JSON.stringify({ SECOND_API_KEY: 'third-key' }));
    const credentialsPath = path.join(fixture.root, 'runtime', 'connectors', 'credentials.json');
    await mkdir(path.dirname(credentialsPath), { recursive: true });
    await writeFile(
      credentialsPath,
      JSON.stringify(
        Object.fromEntries(['first', 'second', 'third'].map((id) => [id, Buffer.from(id).toString('base64')]))
      )
    );
    const record: ConnectorInstalledItem = {
      ...detail,
      id: 'second',
      installedAt: 1,
      installedMcpServers: [],
      installedSkills: [],
      cliInstalled: false,
      sourceBundleSha256: 'old',
    };
    await writeFile(registryPath, JSON.stringify({ items: [record] }));

    const restarted = new ConnectorService();
    await restarted.uninstall('second');

    expect(process.env).toMatchObject({
      API_KEY: 'first-key',
      SECOND_API_KEY: 'third-key',
      AIONUI_CONNECTOR_FIRST_API_KEY: 'first-key',
      AIONUI_CONNECTOR_THIRD_SECOND_API_KEY: 'third-key',
    });
    expect(process.env.AIONUI_CONNECTOR_SECOND_API_KEY).toBeUndefined();
    expect(warning).toHaveBeenCalledWith('[ConnectorService] Unable to restore connector credentials:', 'second');
  });

  it.each(['', 'line\r\nbreak'])(
    'rejects empty or invalid credentials before creating agent configurations',
    async (value) => {
      await expect(service.install({ connectorId, credentials: { CRM_API_KEY: value } })).rejects.toThrow(
        /credential/i
      );
      await expect(readFile(openCodePath)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(readFile(codexPath)).rejects.toMatchObject({ code: 'ENOENT' });
    }
  );
});
