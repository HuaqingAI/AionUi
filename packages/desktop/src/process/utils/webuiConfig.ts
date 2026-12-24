/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { resolvePreferredLanIPv4 } from '@process/services/hth/client/clientEnvironment';
import { getSystemDir } from './initStorage';
import {
  FileRemoteSessionStore,
  RemoteAuthController,
  startWebHost,
  type WebHostHandle,
  type RemoteAuthControllerOptions,
} from '@aionui/web-host';
import type { HTHCoreIdentityService } from '@process/services/hth/coreIdentityService';
import { webui } from '@/common/adapter/ipcBridge';
import { getDataPath } from './utils';
import { RemoteTunnelService } from '@process/services/remote-tunnel/RemoteTunnelService';
import { createFrpcRuntime } from '@process/services/remote-tunnel/runtime';
import type { TunnelAccess } from '@process/services/remote-tunnel/validation';
import type { RemoteTunnelStatus } from '@/common/types/remoteTunnel';

const WEBUI_CONFIG_FILE = 'webui.config.json';
const DESKTOP_WEBUI_ENABLED_KEY = 'webui.desktop.enabled';
const DESKTOP_WEBUI_ALLOW_REMOTE_KEY = 'webui.desktop.allowRemote';
const DESKTOP_WEBUI_PORT_KEY = 'webui.desktop.port';

let identityService: Pick<HTHCoreIdentityService, 'fetch' | 'getRemoteIdentity' | 'createRemoteSession'> | undefined;
let readDesktopInfo: RemoteAuthControllerOptions['getDesktopInfo'];
let runAssistantSync: RemoteAuthControllerOptions['syncAssistants'];
let runCheckin: RemoteAuthControllerOptions['checkin'];
let runSkillMarket: RemoteAuthControllerOptions['skillMarket'];
let runConnectors: RemoteAuthControllerOptions['connectors'];
let tunnelService: RemoteTunnelService | undefined;

/** Attach the authenticated desktop identity before WebUI can be enabled. */
export function configureDesktopWebUIIdentity(
  service: NonNullable<typeof identityService>,
  getDesktopInfo: NonNullable<RemoteAuthControllerOptions['getDesktopInfo']>,
  syncAssistants?: RemoteAuthControllerOptions['syncAssistants'],
  getTunnelAccess?: () => Promise<TunnelAccess | null>,
  checkin?: RemoteAuthControllerOptions['checkin'],
  skillMarket?: RemoteAuthControllerOptions['skillMarket'],
  connectors?: RemoteAuthControllerOptions['connectors']
): void {
  identityService = service;
  readDesktopInfo = getDesktopInfo;
  runAssistantSync = syncAssistants;
  runCheckin = checkin;
  runSkillMarket = skillMarket;
  runConnectors = connectors;
  if (getTunnelAccess) {
    tunnelService = new RemoteTunnelService({
      getAccess: getTunnelAccess,
      createRuntime: (lease, ingress, port, deviceId, signal) =>
        createFrpcRuntime(
          {
            resourcesPath: process.resourcesPath,
            appPath: app.getAppPath(),
            userDataPath: app.getPath('userData'),
            isPackaged: app.isPackaged,
          },
          lease,
          ingress,
          port,
          deviceId,
          signal
        ),
      onStatus: () => {
        if (currentHandle) webui.statusChanged.emit(getDesktopWebUIStatus());
      },
    });
  }
}

/** Return only the public identity associated with the desktop account. */
export const getDesktopWebUIIdentity = () => identityService?.getRemoteIdentity() ?? Promise.resolve(null);

/**
 * Read WebUI preferences from the backend's /api/settings/client store.
 *
 * Historical note: this used to read from `ProcessConfig` (a local JSON file).
 * The renderer's `configService` was migrated to the backend HTTP store, but
 * this main-process path was not, so `webui.desktop.enabled` that the user
 * toggled via Settings was only ever persisted to SQLite — the next launch's
 * auto-restore always read `undefined` from the local file and did nothing,
 * yet the Settings page still showed the Switch as "on" (reading the SQLite
 * value), so users clicked the saved URL and got ERR_CONNECTION_REFUSED.
 */
async function readWebUIDesktopPreferences(): Promise<{
  enabled: boolean;
  allowRemote: boolean;
  port: number | undefined;
} | null> {
  try {
    const backendPort = (globalThis as typeof globalThis & { __backendPort?: number }).__backendPort;
    if (!identityService || !backendPort) return null;
    const response = await identityService.fetch(`http://127.0.0.1:${backendPort}/api/settings/client`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`WebUI preferences request failed (${response.status})`);
    const { data: settings = {} } = (await response.json()) as { data?: Record<string, unknown> };
    const enabled = settings?.[DESKTOP_WEBUI_ENABLED_KEY] === true;
    const allowRemote = settings?.[DESKTOP_WEBUI_ALLOW_REMOTE_KEY] === true;
    const rawPort = settings?.[DESKTOP_WEBUI_PORT_KEY];
    const port = typeof rawPort === 'number' && rawPort > 0 ? rawPort : undefined;
    return { enabled, allowRemote, port };
  } catch (error) {
    console.error('[WebUI] Failed to read preferences from backend:', error);
    return null;
  }
}

export async function persistDesktopWebUIEnabled(enabled: boolean): Promise<void> {
  const backendPort = (globalThis as typeof globalThis & { __backendPort?: number }).__backendPort;
  if (!identityService || !backendPort) throw new Error('The desktop identity is unavailable');
  const response = await identityService.fetch(`http://127.0.0.1:${backendPort}/api/settings/client`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ [DESKTOP_WEBUI_ENABLED_KEY]: enabled }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`WebUI preference update failed (${response.status})`);
}

export type WebUIUserConfig = {
  port?: number | string;
  allowRemote?: boolean;
  // Legacy fields, retired in favor of SQLite users table. Present only when
  // reading an older webui.config.json; stripped on every rewrite.
  passwordHash?: string;
  passwordUpdatedAt?: string;
  adminUsername?: string;
};

export const parsePortValue = (value: unknown): number | null => {
  if (value === undefined || value === null || value === '') {
    return null;
  }

  const portNumber = typeof value === 'number' ? value : parseInt(String(value), 10);
  if (!Number.isFinite(portNumber) || portNumber < 1 || portNumber > 65535) {
    return null;
  }
  return portNumber;
};

export const parseBooleanEnv = (value?: string): boolean | null => {
  if (!value) return null;
  const normalized = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return null;
};

export const loadUserWebUIConfig = (): { config: WebUIUserConfig; path: string | null; exists: boolean } => {
  try {
    const userDataPath = app.getPath('userData');
    const configPath = path.join(userDataPath, WEBUI_CONFIG_FILE);
    if (!fs.existsSync(configPath)) {
      return { config: {}, path: configPath, exists: false };
    }

    const raw = fs.readFileSync(configPath, 'utf-8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return { config: {}, path: configPath, exists: false };
    }
    return { config: parsed as WebUIUserConfig, path: configPath, exists: true };
  } catch {
    return { config: {}, path: null, exists: false };
  }
};

/**
 * Atomic write of webui.config.json into the Electron userData dir.
 * Drops legacy password fields (passwordHash / passwordUpdatedAt); the SQLite
 * users table is now the single source of truth for credentials.
 * Write-to-tmp-then-rename prevents corruption if the process is killed mid-write.
 */
export const saveUserWebUIConfig = async (config: WebUIUserConfig): Promise<void> => {
  const userDataPath = app.getPath('userData');
  const configPath = path.join(userDataPath, WEBUI_CONFIG_FILE);
  const tmpPath = `${configPath}.tmp`;

  const sanitized: WebUIUserConfig = {};
  if (config.port !== undefined) sanitized.port = config.port;
  if (config.allowRemote !== undefined) sanitized.allowRemote = config.allowRemote;
  if (config.adminUsername !== undefined) sanitized.adminUsername = config.adminUsername;

  await fs.promises.mkdir(userDataPath, { recursive: true });
  const payload = JSON.stringify(sanitized, null, 2) + '\n';
  await fs.promises.writeFile(tmpPath, payload, { encoding: 'utf-8', mode: 0o600 });
  await fs.promises.rename(tmpPath, configPath);
};

// Keep aligned with renderer's WEBUI_DEFAULT_PORT (common/config/constants.ts):
//   production -> 25808, dev -> 25809, multi-instance dev -> 25810
const DEFAULT_WEBUI_PORT = (() => {
  if (process.env.NODE_ENV === 'production') return 25808;
  if (process.env.AIONUI_MULTI_INSTANCE === '1') return 25810;
  return 25809;
})();

export const resolveWebUIPort = (
  config: WebUIUserConfig,
  getSwitchValue: (flag: string) => string | undefined
): number => {
  const cliPort = parsePortValue(getSwitchValue('port') ?? getSwitchValue('webui-port'));
  if (cliPort) return cliPort;

  const envPort = parsePortValue(process.env.AIONUI_PORT ?? process.env.PORT);
  if (envPort) return envPort;

  const configPort = parsePortValue(config.port);
  if (configPort) return configPort;

  return DEFAULT_WEBUI_PORT;
};

export const resolveRemoteAccess = (config: WebUIUserConfig, isRemoteMode: boolean): boolean => {
  const envRemote = parseBooleanEnv(process.env.AIONUI_ALLOW_REMOTE || process.env.AIONUI_REMOTE);
  const hostHint = process.env.AIONUI_HOST?.trim();
  const hostRequestsRemote = hostHint ? ['0.0.0.0', '::', '::0'].includes(hostHint) : false;
  const configRemote = config.allowRemote === true;

  return isRemoteMode || hostRequestsRemote || envRemote === true || configRemote;
};

// ---------------------------------------------------------------------------
// Desktop-managed WebUI lifecycle
// ---------------------------------------------------------------------------

export type DesktopWebUIHandle = {
  port: number;
  allowRemote: boolean;
  localUrl: string;
  networkUrl?: string;
  lanIP?: string;
  authMode: 'pairing';
} & Partial<RemoteTunnelStatus>;

type ActiveWebUI = WebHostHandle & DesktopWebUIHandle & { remoteAuth: RemoteAuthController };
let currentHandle: ActiveWebUI | null = null;
let lifecycleOperation: Promise<unknown> = Promise.resolve();
let lifecycleGeneration = 0;
let autoRestoredIdentity: string | undefined;
let restoringPreferences = false;
let sessionStore: FileRemoteSessionStore | undefined;

function getRemoteSessionStore(): FileRemoteSessionStore {
  sessionStore ??= new FileRemoteSessionStore(path.join(app.getPath('userData'), 'webui', 'sessions.json'));
  return sessionStore;
}

async function closeDesktopWebUI(handle: ActiveWebUI): Promise<void> {
  try {
    await handle.remoteAuth.stop();
  } finally {
    try {
      await handle.stop();
    } finally {
      webui.statusChanged.emit({ running: false });
    }
  }
}

/** Start or restart the HTTP gateway using the active desktop identity. */
export function startDesktopWebUI(opts: { port?: number; allowRemote?: boolean }): Promise<DesktopWebUIHandle> {
  const generation = ++lifecycleGeneration;
  const stoppedTunnel = tunnelService?.stop();
  const operation = lifecycleOperation.then(async () => {
    await stoppedTunnel;
    const service = identityService;
    const identity = await service?.getRemoteIdentity();
    if (!service || !identity) throw new Error('Sign in on the desktop before enabling WebUI');
    const backendPort = (globalThis as typeof globalThis & { __backendPort?: number }).__backendPort;
    if (!backendPort) throw new Error('The desktop backend is not running');
    const allowRemote = opts.allowRemote === true;
    if (currentHandle) {
      const previous = currentHandle;
      currentHandle = null;
      await closeDesktopWebUI(previous);
    }
    const preferredPort = parsePortValue(opts.port) ?? DEFAULT_WEBUI_PORT;
    const sysDir = getSystemDir();
    const remoteAuth = new RemoteAuthController({
      sessionStore: getRemoteSessionStore(),
      getIdentity: async () => {
        const active = await service.getRemoteIdentity();
        return active?.id === identity.id ? active : null;
      },
      createBackendSession: (expected) => service.createRemoteSession(expected),
      syncAssistants: runAssistantSync,
      checkin: runCheckin,
      skillMarket: runSkillMarket,
      connectors: runConnectors,
      getDesktopInfo: (desktopOperation, query) => {
        if (!readDesktopInfo) throw new Error('Remote desktop information is unavailable');
        return readDesktopInfo(desktopOperation, query);
      },
    });
    try {
      await remoteAuth.initialize();
      const handle = await startWebHost({
        app: {
          version: app.getVersion(),
          isPackaged: app.isPackaged,
          resourcesPath: app.getAppPath(),
          userDataPath: getDataPath(),
        },
        staticDir: path.join(__dirname, '../renderer'),
        port: preferredPort,
        allowRemote,
        remoteAuth,
        dataDir: getDataPath(),
        logDir: sysDir.logDir,
        dirs: { cacheDir: sysDir.cacheDir, workDir: sysDir.workDir, logDir: sysDir.logDir },
        backend: { kind: 'useExistingBackend', port: backendPort },
      });
      currentHandle = Object.assign(handle, {
        allowRemote,
        authMode: 'pairing' as const,
        remoteAuth,
      });
      console.info('[WebUI] HTTP gateway started', { port: handle.port, allowRemote });
      if (generation === lifecycleGeneration) {
        tunnelService?.start(handle.port, (context) => remoteAuth.setPublicIngress(context));
      }
      webui.statusChanged.emit({ ...getDesktopWebUIStatus(), running: true });
      return getDesktopWebUIStatus();
    } catch (error) {
      await remoteAuth.stop();
      console.error('[WebUI] HTTP gateway startup failed', error instanceof Error ? error.name : 'UnknownError');
      throw error;
    }
  });
  lifecycleOperation = operation.catch((): void => {});
  return operation;
}

/** Explicitly disable remote access and revoke saved pairings, including while the gateway is stopped. */
export function stopDesktopWebUI(): Promise<void> {
  lifecycleGeneration += 1;
  const stoppedTunnel = tunnelService?.stop();
  const operation = lifecycleOperation.then(async () => {
    await stoppedTunnel;
    const handle = currentHandle;
    currentHandle = null;
    autoRestoredIdentity = undefined;
    try {
      if (handle) await handle.remoteAuth.revokeSessions();
      else await getRemoteSessionStore().save([]);
    } finally {
      if (handle) {
        await closeDesktopWebUI(handle);
      }
    }
    console.info('[WebUI] HTTP gateway stopped');
  });
  lifecycleOperation = operation.catch((): void => {});
  return operation;
}

/** Close the listener for a failed start without discarding existing device pairings. */
export function suspendDesktopWebUI(): Promise<void> {
  lifecycleGeneration += 1;
  const stoppedTunnel = tunnelService?.stop();
  const operation = lifecycleOperation.then(async () => {
    await stoppedTunnel;
    const handle = currentHandle;
    currentHandle = null;
    if (!handle) return;
    await closeDesktopWebUI(handle);
  });
  lifecycleOperation = operation.catch((): void => {});
  return operation;
}

/** Create a short-lived pairing code only through the trusted desktop IPC. */
export async function createDesktopWebUIPairingCode(): Promise<{ code: string; expires_at_ms: number }> {
  if (!currentHandle) throw new Error('Enable WebUI before generating a pairing code');
  return currentHandle.remoteAuth.createPairingCode();
}

/** Read public gateway status without returning backend or browser credentials. */
export function getDesktopWebUIStatus(): DesktopWebUIHandle & { running: boolean } {
  if (!currentHandle) {
    return {
      running: false,
      port: DEFAULT_WEBUI_PORT,
      allowRemote: false,
      localUrl: `http://localhost:${DEFAULT_WEBUI_PORT}`,
      lanIP: resolvePreferredLanIPv4() || undefined,
      authMode: 'pairing',
      tunnelState: 'disabled',
    };
  }
  const { port, allowRemote, localUrl, networkUrl, lanIP } = currentHandle;
  return {
    running: true,
    port,
    allowRemote,
    localUrl,
    networkUrl,
    lanIP,
    authMode: 'pairing',
    ...(tunnelService?.getStatus() ?? { tunnelState: 'unavailable' as const }),
  };
}

/** Restore once the desktop account is authenticated, never before identity setup. */
export const restoreDesktopWebUIFromPreferences = async (): Promise<void> => {
  if (restoringPreferences) return;
  restoringPreferences = true;
  try {
    const identity = await identityService?.getRemoteIdentity();
    if (!identity || autoRestoredIdentity === identity.id) return;
    const preferences = await readWebUIDesktopPreferences();
    if (!preferences) return;
    autoRestoredIdentity = identity.id;
    if (!preferences.enabled || currentHandle) return;
    try {
      await startDesktopWebUI({ port: preferences.port ?? DEFAULT_WEBUI_PORT, allowRemote: preferences.allowRemote });
    } catch (error) {
      console.error('[WebUI] Failed to restore HTTP gateway', error instanceof Error ? error.name : 'UnknownError');
      await persistDesktopWebUIEnabled(false);
    }
  } finally {
    restoringPreferences = false;
  }
};
