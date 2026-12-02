import { spawn, execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import type { TunnelRuntime } from './RemoteTunnelService';
import { TunnelError, tunnelDelay, type PublicIngress, type TunnelLease } from './validation';

const execFileAsync = promisify(execFile);
const VERSION = '0.72.0';
const WATCHDOG = String.raw`
const { spawn } = require('node:child_process');
const child = spawn(process.argv[2], ['-c', process.argv[3]], {
  shell: false, windowsHide: true, detached: false, stdio: 'ignore',
});
let closing = false;
function close() {
  if (closing) return;
  closing = true;
  child.kill();
  setTimeout(() => { child.kill('SIGKILL'); process.exit(0); }, 1500).unref();
}
process.stdin.resume();
process.stdin.once('end', close);
process.stdin.once('close', close);
process.once('SIGTERM', close);
process.once('SIGINT', close);
child.once('error', () => process.exit(1));
child.once('exit', (code) => process.exit(closing ? 0 : code || 1));
process.once('exit', () => { try { child.kill('SIGKILL'); } catch {} });
`;

type RuntimePaths = { resourcesPath: string; userDataPath: string; isPackaged: boolean; appPath: string };

/** Locate and verify the bundled official binary before executing it. */
export async function resolveFrpc(paths: RuntimePaths): Promise<string> {
  const root = paths.isPackaged
    ? path.join(paths.resourcesPath, 'bundled-frp')
    : path.join(paths.appPath, 'resources', 'bundled-frp');
  const key = process.platform + '-' + process.arch;
  try {
    const manifest = JSON.parse(await fs.readFile(path.join(root, key, 'manifest.json'), 'utf8')) as {
      version?: string;
      platform?: string;
      arch?: string;
      sha256?: string;
    };
    const binary = path.join(root, key, process.platform === 'win32' ? 'frpc.exe' : 'frpc');
    const hash = createHash('sha256')
      .update(await fs.readFile(binary))
      .digest('hex');
    if (
      manifest.version !== VERSION ||
      manifest.platform !== process.platform ||
      manifest.arch !== process.arch ||
      !manifest.sha256 ||
      hash !== manifest.sha256
    ) {
      throw new Error('Invalid bundled binary');
    }
    return binary;
  } catch {
    throw new TunnelError('binaryUnavailable');
  }
}

async function reserveAdminPort(): Promise<number> {
  const server = net.createServer();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Unable to select admin port'));
        return;
      }
      server.close((error) => (error ? reject(error) : resolve(address.port)));
    });
  });
}

/** Restrict runtime secrets to the current account, including on Windows. */
async function privateDirectory(directory: string): Promise<void> {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    await fs.chmod(directory, 0o700);
    return;
  }
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot) throw new TunnelError('privateStorageFailed');
  // Elevated Windows accounts can create directories owned by Administrators.
  // Normalize only that enabled group to the current user before restricting access.
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$windowsIdentity = [System.Security.Principal.WindowsIdentity]::GetCurrent()',
    '$identity = $windowsIdentity.User',
    '$directory = [System.IO.DirectoryInfo]::new($env:AIONUI_FRP_PRIVATE_DIRECTORY)',
    "if ($directory.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { throw 'Private directory cannot be a reparse point' }",
    '$ownership = $directory.GetAccessControl([System.Security.AccessControl.AccessControlSections]::Owner)',
    '$owner = $ownership.GetOwner([System.Security.Principal.SecurityIdentifier])',
    '$principal = [System.Security.Principal.WindowsPrincipal]::new($windowsIdentity)',
    "if ($owner.Value -eq 'S-1-5-32-544' -and $principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)) { $ownership.SetOwner($identity); $directory.SetAccessControl($ownership); $owner = $directory.GetAccessControl([System.Security.AccessControl.AccessControlSections]::Owner).GetOwner([System.Security.Principal.SecurityIdentifier]) }",
    "if ($owner -ne $identity) { throw 'Private directory is owned by another account' }",
    '$acl = $directory.GetAccessControl([System.Security.AccessControl.AccessControlSections]::Access)',
    '$acl.SetAccessRuleProtection($true, $false)',
    'foreach ($existing in @($acl.GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier]))) { $acl.RemoveAccessRuleSpecific($existing) }',
    "$rule = [System.Security.AccessControl.FileSystemAccessRule]::new($identity, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')",
    '$acl.AddAccessRule($rule)',
    '$directory.SetAccessControl($acl)',
  ].join('; ');
  await execFileAsync(
    path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', script],
    {
      windowsHide: true,
      timeout: 5000,
      env: { SystemRoot: systemRoot, AIONUI_FRP_PRIVATE_DIRECTORY: directory },
    }
  );
}

async function cleanStoppedRuntimes(parent: string): Promise<void> {
  for (const entry of await fs.readdir(parent, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^run-[A-Za-z0-9]+$/.test(entry.name)) continue;
    const directory = path.join(parent, entry.name);
    try {
      const owner = JSON.parse(await fs.readFile(path.join(directory, 'owner.json'), 'utf8')) as { pid?: number };
      if (!owner.pid || !Number.isSafeInteger(owner.pid) || owner.pid < 1) continue;
      try {
        process.kill(owner.pid, 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
          await fs.rm(directory, { recursive: true, force: true });
        }
      }
    } catch {
      // Unknown directories are not removed without ownership metadata.
    }
  }
}

/** Start official frpc under a pipe-bound watchdog; parent death closes stdin. */
export async function createFrpcRuntime(
  paths: RuntimePaths,
  lease: TunnelLease,
  ingress: PublicIngress,
  port: number,
  deviceId: string,
  signal: AbortSignal
): Promise<TunnelRuntime> {
  const binary = await resolveFrpc(paths);
  const parent = path.join(paths.userDataPath, 'remote-tunnel');
  await privateDirectory(parent);
  await cleanStoppedRuntimes(parent);
  const directory = await fs.mkdtemp(path.join(parent, 'run-'));
  try {
    await privateDirectory(directory);
    const tokenFile = path.join(directory, 'lease.jwt');
    const configFile = path.join(directory, 'frpc.toml');
    const watchdogFile = path.join(directory, 'watchdog.cjs');
    const adminPort = await reserveAdminPort();
    const adminUser = randomBytes(16).toString('hex');
    const adminPassword = randomBytes(32).toString('hex');
    const quoted = (value: string) => JSON.stringify(value);
    const config = [
      'serverAddr = ' + quoted(lease.serverAddr),
      'serverPort = 443',
      'loginFailExit = false',
      'metadatas.leaseId = ' + quoted(lease.leaseId),
      'metadatas.deviceId = ' + quoted(deviceId),
      'metadatas.environment = "remote"',
      'auth.method = "oidc"',
      'auth.additionalScopes = ["HeartBeats", "NewWorkConns"]',
      'auth.oidc.tokenSource.type = "file"',
      'auth.oidc.tokenSource.file.path = ' + quoted(tokenFile),
      'transport.protocol = "tcp"',
      'transport.tls.enable = true',
      'transport.tls.useSystemCa = true',
      'transport.tls.serverName = ' + quoted(lease.serverAddr),
      'transport.tcpMux = true',
      'transport.heartbeatInterval = 30',
      'transport.heartbeatTimeout = 90',
      'webServer.addr = "127.0.0.1"',
      'webServer.port = ' + adminPort,
      'webServer.user = ' + quoted(adminUser),
      'webServer.password = ' + quoted(adminPassword),
      'log.to = "console"',
      'log.level = "warn"',
      'log.disablePrintColor = true',
      '[[proxies]]',
      'name = ' + quoted(lease.proxyName),
      'type = "http"',
      'subdomain = ' + quoted(lease.subdomain),
      '[proxies.plugin]',
      'type = "http2http"',
      'localAddr = ' + quoted('127.0.0.1:' + port),
      '[proxies.plugin.requestHeaders.set]',
      '"X-AionUi-Tunnel-Secret" = ' + quoted(ingress.secret),
      '',
    ].join('\n');
    try {
      if (signal.aborted) throw signal.reason;
      await Promise.all([
        fs.writeFile(path.join(directory, 'owner.json'), JSON.stringify({ pid: process.pid }), { mode: 0o600 }),
        fs.writeFile(tokenFile, lease.credential, { mode: 0o600 }),
        fs.writeFile(configFile, config, { mode: 0o600 }),
        fs.writeFile(watchdogFile, WATCHDOG, { mode: 0o600 }),
      ]);
      if (signal.aborted) throw signal.reason;
    } catch (error) {
      await fs.rm(directory, { recursive: true, force: true });
      throw error;
    }
    const child = spawn(process.execPath, [watchdogFile, binary, configFile], {
      shell: false,
      windowsHide: true,
      detached: false,
      stdio: ['pipe', 'ignore', 'ignore'],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        ...(process.env.TEMP ? { TEMP: process.env.TEMP } : {}),
      },
    });
    let exited = false;
    child.stdin.on('error', () => {});
    child.once('error', () => {
      exited = true;
    });
    child.once('exit', () => {
      exited = true;
    });
    let closing: Promise<void> | undefined;
    const close = (): Promise<void> => {
      closing ??= (async () => {
        child.stdin.end();
        if (!exited) {
          await Promise.race([
            new Promise<void>((resolve) => child.once('exit', () => resolve())),
            new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, 2000);
              timer.unref?.();
            }),
          ]);
        }
        if (!exited) child.kill('SIGKILL');
        await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
        signal.removeEventListener('abort', abort);
      })();
      return closing;
    };
    const abort = () => {
      void close();
    };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) await close();
    return {
      close,
      async updateCredential(credential) {
        const temporary = path.join(directory, 'next-' + randomBytes(8).toString('hex'));
        await fs.writeFile(temporary, credential, { mode: 0o600 });
        try {
          for (let attempt = 0; ; attempt++) {
            if (signal.aborted || exited || closing) throw new TunnelError('connectionFailed', true);
            try {
              await fs.rename(temporary, tokenFile);
              break;
            } catch (error) {
              if (attempt >= 4) throw error;
              await tunnelDelay(50 * (attempt + 1), signal);
            }
          }
        } finally {
          await fs.rm(temporary, { force: true }).catch(() => {});
        }
      },
      async isProxyRunning() {
        if (exited) throw new TunnelError('connectionFailed', true);
        const response = await fetch('http://127.0.0.1:' + adminPort + '/api/status', {
          headers: { Authorization: 'Basic ' + Buffer.from(adminUser + ':' + adminPassword).toString('base64') },
          redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]),
        });
        if (!response.ok) return false;
        const status = (await response.json()) as { http?: Array<{ name?: string; status?: string }> };
        return status.http?.some((proxy) => proxy.name === lease.proxyName && proxy.status === 'running') === true;
      },
    };
  } catch (error) {
    await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}
