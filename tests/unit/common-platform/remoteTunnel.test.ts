import { execFile } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import nodePath from 'node:path';
import { PassThrough } from 'node:stream';
import { promisify } from 'node:util';
import { parse } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RemoteTunnelService } from '@/process/services/remote-tunnel/RemoteTunnelService';
import { createFrpcRuntime } from '@/process/services/remote-tunnel/runtime';
import { validateTunnelLease, type PublicIngress, type TunnelLease } from '@/process/services/remote-tunnel/validation';

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: spawnMock,
}));

const bundledFrpc = nodePath.join(
  process.cwd(),
  'resources',
  'bundled-frp',
  process.platform + '-' + process.arch,
  process.platform === 'win32' ? 'frpc.exe' : 'frpc'
);

const config = {
  enabled: true,
  environment: 'remote',
  domain: 'remote.huaqing.run',
  serverAddr: 'tunnel.remote.huaqing.run',
  serverPort: 443,
  transport: 'tcp',
  renewAfterSeconds: 60,
  leaseTTLSeconds: 300,
};

function lease(id = 'lease-one'): TunnelLease {
  return {
    leaseId: id,
    publicUrl: 'https://d-abcdefghijklmnopqrstuvwx12.remote.huaqing.run',
    subdomain: 'd-abcdefghijklmnopqrstuvwx12',
    proxyName: 'webui-' + id,
    serverAddr: config.serverAddr,
    serverPort: 443,
    transport: 'tcp',
    credential: 'header.payload.signature',
    expiresAt: new Date(Date.now() + 300000).toISOString(),
    renewAfterSeconds: 60,
  };
}

async function windowsDirectoryAcl(directory: string): Promise<{
  user: string;
  owner: string;
  administrator: boolean;
  protected: boolean;
  sddl: string;
  rules: Array<{ sid: string; rights: string; access: string }>;
}> {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()',
    '$principal = [System.Security.Principal.WindowsPrincipal]::new($identity)',
    '$acl = Get-Acl -LiteralPath $env:AIONUI_TEST_ACL_DIRECTORY',
    '$rules = @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) | ForEach-Object { @{ sid = $_.IdentityReference.Value; rights = $_.FileSystemRights.ToString(); access = $_.AccessControlType.ToString() } })',
    '@{ user = $identity.User.Value; owner = $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value; administrator = $principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator); protected = $acl.AreAccessRulesProtected; sddl = $acl.Sddl; rules = $rules } | ConvertTo-Json -Depth 3 -Compress',
  ].join('; ');
  const { stdout } = await promisify(execFile)(
    nodePath.join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', script],
    {
      windowsHide: true,
      timeout: 5000,
      env: { SystemRoot: process.env.SystemRoot, AIONUI_TEST_ACL_DIRECTORY: directory },
    }
  );
  return JSON.parse(stdout);
}

describe('automatic public WebUI connection', () => {
  let ingress: PublicIngress | null;
  let service: RemoteTunnelService;
  let configValue: unknown;
  let createResponse: (body: Record<string, unknown>) => Response | Promise<Response>;
  let renewResponse: () => Response;
  let proofValid: boolean;
  let runtime: {
    close: ReturnType<typeof vi.fn>;
    updateCredential: ReturnType<typeof vi.fn>;
    isProxyRunning: ReturnType<typeof vi.fn>;
  };
  let createRuntime: ReturnType<typeof vi.fn>;
  let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;
  const envelope = (data: unknown) => Response.json({ success: true, data });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
    spawnMock.mockReset();
    ingress = null;
    configValue = config;
    proofValid = true;
    createResponse = () => envelope(lease());
    renewResponse = () => envelope(lease());
    runtime = {
      close: vi.fn().mockResolvedValue(undefined),
      updateCredential: vi.fn().mockResolvedValue(undefined),
      isProxyRunning: vi.fn().mockResolvedValue(true),
    };
    createRuntime = vi.fn().mockResolvedValue(runtime);
    fetcher = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      const target = new URL(String(url));
      if (target.pathname.endsWith('/config')) return envelope(configValue);
      if (target.pathname.endsWith('/leases')) return createResponse(JSON.parse(String(init?.body)));
      if (target.pathname.endsWith('/renew')) return renewResponse();
      if (target.pathname.endsWith('/revoke')) return envelope({ revoked: true });
      const challenge = new Headers(init?.headers).get('X-AionUi-Probe-Challenge');
      return Response.json({
        proof:
          ingress && proofValid
            ? createHmac('sha256', ingress.probeKey)
                .update(challenge + '|' + ingress.leaseId)
                .digest('hex')
            : '0'.repeat(64),
      });
    });
    service = new RemoteTunnelService({
      getAccess: async () => ({ baseUrl: 'https://hth.example.test', token: 'desktop-secret', deviceId: 'device-one' }),
      createRuntime,
      onStatus: () => {},
      fetch: fetcher,
    });
  });

  afterEach(async () => {
    await service.stop();
    vi.useRealTimers();
  });

  const start = async () => {
    service.start(25809, (context) => {
      ingress = context;
    });
    await vi.advanceTimersByTimeAsync(1);
  };

  it('keeps local service independent when company public access is disabled', async () => {
    configValue = { enabled: false };
    await start();
    expect(service.getStatus().tunnelState).toBe('unavailable');
    expect(createRuntime).not.toHaveBeenCalled();
  });

  it('rejects a server-directed destination outside the fixed trust configuration', async () => {
    configValue = { ...config, serverAddr: 'untrusted.example' };
    await start();
    expect(service.getStatus().tunnelErrorCode).toBe('invalidConfiguration');
    expect(createRuntime).not.toHaveBeenCalled();
  });

  it('rejects the retired test environment before creating a public tunnel', async () => {
    configValue = { ...config, environment: 'remote-test' };
    await start();
    expect(service.getStatus().tunnelErrorCode).toBe('invalidConfiguration');
    expect(createRuntime).not.toHaveBeenCalled();
    expect(fetcher.mock.calls.some(([url]) => new URL(String(url)).pathname.endsWith('/leases'))).toBe(false);
  });

  it.each([{ renewAfterSeconds: 30 }, { renewAfterSeconds: 61 }, { leaseTTLSeconds: 120 }, { leaseTTLSeconds: 301 }])(
    'rejects incompatible server lease timing %j before requesting a lease',
    async (timing) => {
      configValue = { ...config, ...timing };
      await start();
      expect(service.getStatus().tunnelErrorCode).toBe('invalidConfiguration');
      expect(createRuntime).not.toHaveBeenCalled();
      expect(fetcher.mock.calls.some(([url]) => new URL(String(url)).pathname.endsWith('/leases'))).toBe(false);
    }
  );

  it('uses the remote environment for lease creation, renewal and revocation', async () => {
    await start();
    await vi.advanceTimersByTimeAsync(60010);
    await service.stop();
    const operations = fetcher.mock.calls
      .filter(([, init]) => init?.method === 'POST')
      .map(([url, init]) => ({ path: new URL(String(url)).pathname, body: JSON.parse(String(init?.body)) }));
    expect(operations.map(({ path }) => path)).toEqual([
      '/api/aionui/remote-tunnels/leases',
      '/api/aionui/remote-tunnels/leases/lease-one/renew',
      '/api/aionui/remote-tunnels/leases/lease-one/revoke',
    ]);
    expect(operations.map(({ body }) => body.environment)).toEqual(['remote', 'remote', 'remote']);
  });

  it('never accepts a public URL with a different origin or embedded credentials', () => {
    for (const publicUrl of ['https://evil.example', 'https://token@d-abcdefghijklmnopqrstuvwx12.remote.huaqing.run']) {
      expect(() => validateTunnelLease({ ...lease(), publicUrl }, Date.now())).toThrow('invalidConfiguration');
    }
  });

  it.each([
    { renewAfterSeconds: 30 },
    { expiresAt: new Date(Date.parse('2026-12-01T00:00:00Z') + 305001).toISOString() },
  ])('rejects a lease that violates the agreed renewal or expiry limits %j', (timing) => {
    expect(() => validateTunnelLease({ ...lease(), ...timing }, Date.now())).toThrow('invalidConfiguration');
  });

  it('exposes a link only after the current local gateway proves its identity', async () => {
    proofValid = false;
    await start();
    expect(service.getStatus().publicUrl).toBeUndefined();
    proofValid = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(service.getStatus()).toMatchObject({ tunnelState: 'ready', publicUrl: lease().publicUrl });
    expect(JSON.stringify(service.getStatus())).not.toContain('secret');
  });

  it('passes the actual WebHost port to the runtime and keeps credentials out of status', async () => {
    await start();
    expect(createRuntime).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      25809,
      'device-one',
      expect.any(AbortSignal)
    );
    expect(JSON.stringify(service.getStatus())).not.toContain(lease().credential);
  });

  it('invalidates public ingress before waiting for a remote revoke response', async () => {
    await start();
    const closing = service.stop();
    expect(ingress).toBeNull();
    expect(service.getStatus()).toEqual({ tunnelState: 'disabled' });
    await closing;
    expect(runtime.close).toHaveBeenCalled();
  });

  it('does not revive ingress from a create response that arrives after stop', async () => {
    let resolve!: (response: Response) => void;
    createResponse = () =>
      new Promise<Response>((complete) => {
        resolve = complete;
      });
    await start();
    await service.stop();
    resolve(envelope(lease()));
    await vi.advanceTimersByTimeAsync(1);
    expect(ingress).toBeNull();
    expect(createRuntime).not.toHaveBeenCalled();
  });

  it('renews credentials without restarting the proxy process', async () => {
    await start();
    await vi.advanceTimersByTimeAsync(59000);
    expect(runtime.updateCredential).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1010);
    expect(runtime.updateCredential).toHaveBeenCalledWith(lease().credential);
    expect(createRuntime).toHaveBeenCalledTimes(1);
    expect(Date.parse(service.getStatus().leaseExpiresAt!)).toBeGreaterThan(Date.now() + 290000);
  });

  it('closes existing access when a renewal loses its authenticated identity', async () => {
    renewResponse = () => Response.json({}, { status: 401 });
    await start();
    await vi.advanceTimersByTimeAsync(60010);
    expect(ingress).toBeNull();
    expect(runtime.close).toHaveBeenCalled();
    expect(service.getStatus().tunnelErrorCode).toBe('signInRequired');
  });

  it('uses a new create key after the server reports an expired operation', async () => {
    const keys: unknown[] = [];
    createResponse = (body) => {
      keys.push(body.idempotencyKey);
      return keys.length === 1 ? Response.json({}, { status: 410 }) : envelope(lease());
    };
    await start();
    await vi.advanceTimersByTimeAsync(1500);
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
    expect(service.getStatus().tunnelState).toBe('ready');
  });

  it('recreates a lease after a server-side renewal expiry', async () => {
    let created = 0;
    createResponse = () => envelope(lease('lease-' + ++created));
    renewResponse = () => Response.json({}, { status: 410 });
    await start();
    await vi.advanceTimersByTimeAsync(62000);
    expect(runtime.close).toHaveBeenCalled();
    expect(created).toBe(2);
    expect(service.getStatus().tunnelState).toBe('ready');
  });

  it('keeps the current link until its five-minute lease expires when renewal is unavailable', async () => {
    renewResponse = () => Response.json({}, { status: 503 });
    await start();
    await vi.advanceTimersByTimeAsync(299998);
    expect(runtime.close).not.toHaveBeenCalled();
    expect(service.getStatus().publicUrl).toBe(lease().publicUrl);
    await vi.advanceTimersByTimeAsync(1);
    expect(runtime.close).toHaveBeenCalled();
    expect(service.getStatus().publicUrl).toBeUndefined();
  });

  it.skipIf(!existsSync(bundledFrpc)).for([
    { name: 'generates a private configuration accepted by the bundled official frpc', administratorsDefault: false },
    { name: 'normalizes an elevated Windows Administrators default owner', administratorsDefault: true },
  ])('$name', async ({ administratorsDefault }, context) => {
    if (administratorsDefault && process.platform !== 'win32') context.skip();
    vi.useRealTimers();
    const userDataPath = await fs.mkdtemp(nodePath.join(os.tmpdir(), 'hqbuddy-frpc-config-'));
    const parent = nodePath.join(userDataPath, 'remote-tunnel');
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), kill: vi.fn() });
    child.stdin.once('finish', () => child.emit('exit', 0));
    spawnMock.mockReturnValueOnce(child);
    let officialRuntime: Awaited<ReturnType<typeof createFrpcRuntime>> | undefined;
    try {
      if (administratorsDefault) {
        await fs.mkdir(parent);
        const acl = await windowsDirectoryAcl(parent);
        // This branch requires a Windows token whose default owner is Administrators.
        if (!acl.administrator || acl.owner !== 'S-1-5-32-544') context.skip();
      }
      const currentLease = lease();
      officialRuntime = await createFrpcRuntime(
        { resourcesPath: '', userDataPath, isPackaged: false, appPath: process.cwd() },
        currentLease,
        {
          origin: currentLease.publicUrl,
          leaseId: currentLease.leaseId,
          secret: 'a'.repeat(64),
          probeKey: 'b'.repeat(64),
        },
        25809,
        'device-one',
        new AbortController().signal
      );
      const [, binary, configFile] = spawnMock.mock.calls[0][1] as string[];
      expect(parse(await fs.readFile(configFile, 'utf8'))).toMatchObject({
        auth: { additionalScopes: ['HeartBeats', 'NewWorkConns'] },
        transport: { heartbeatInterval: 30, heartbeatTimeout: 90 },
      });
      const result = await promisify(execFile)(binary, ['verify', '-c', configFile], {
        windowsHide: true,
        timeout: 5000,
      });
      expect(result.stdout).toContain('syntax is ok');
      if (process.platform === 'win32') {
        const permissions = await Promise.all(
          [parent, nodePath.dirname(configFile), configFile].map(windowsDirectoryAcl)
        );
        expect(permissions.slice(0, 2).every((acl) => acl.owner === acl.user && acl.protected)).toBe(true);
        for (const acl of permissions) {
          expect(acl.rules).toEqual([{ sid: acl.user, rights: 'FullControl', access: 'Allow' }]);
        }
      }
    } finally {
      await officialRuntime?.close();
      await fs.rm(userDataPath, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform !== 'win32' || !existsSync(bundledFrpc))(
    'rejects a junction without changing the target ACL or writing runtime credentials',
    async () => {
      vi.useRealTimers();
      const userDataPath = await fs.mkdtemp(nodePath.join(os.tmpdir(), 'hqbuddy-frpc-junction-'));
      const target = nodePath.join(userDataPath, 'target');
      const parent = nodePath.join(userDataPath, 'remote-tunnel');
      try {
        await fs.mkdir(target);
        await fs.symlink(target, parent, 'junction');
        const before = await windowsDirectoryAcl(target);
        const currentLease = lease();
        await expect(
          createFrpcRuntime(
            { resourcesPath: '', userDataPath, isPackaged: false, appPath: process.cwd() },
            currentLease,
            {
              origin: currentLease.publicUrl,
              leaseId: currentLease.leaseId,
              secret: 'a'.repeat(64),
              probeKey: 'b'.repeat(64),
            },
            25809,
            'device-one',
            new AbortController().signal
          )
        ).rejects.toThrow('Private directory cannot be a reparse point');
        expect((await windowsDirectoryAcl(target)).sddl).toBe(before.sddl);
        expect(await fs.readdir(target)).toEqual([]);
        expect(spawnMock).not.toHaveBeenCalled();
      } finally {
        await fs.rm(parent, { force: true });
        await fs.rm(userDataPath, { recursive: true, force: true });
      }
    }
  );
});
