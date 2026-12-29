/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type { BrowserWindow } from 'electron';
import { app, powerMonitor, session, shell } from 'electron';
import { ipcBridge } from '@/common';
import { setMainProcessHttpFetch } from '@/common/adapter/httpBridge';
import { getSystemDir, ProcessConfig } from '@process/utils/initStorage';
import { getZoomFactor, setZoomFactor } from '@process/utils/zoom';
import { getCdpStatus, updateCdpConfig } from '@process/utils/configureChromium';
import { getGpuStatus, setGpuUserOverride } from '@process/utils/gpuRecovery';
import { initApplicationBridgeCore, initConnectorBridge, initSkillMarketBridge } from './applicationBridgeCore';
import type { IStartOnBootStatus } from '@/common/adapter/ipcBridge';
import { restartApplication } from './restartApplication';
import { HTHAuthService } from '@process/services/hth/authService';
import { HTHClientHeartbeatService } from '@process/services/hth/client/clientHeartbeatService';
import { ModelsDevCatalogService } from '@process/services/hth/client/modelsDevCatalogService';
import { HTHClientLogUploadService } from '@process/services/hth/client/clientLogUploadService';
import { HTHClientNotificationService } from '@process/services/hth/client/clientNotificationService';
import { HTHClientNotificationReadStore } from '@process/services/hth/client/clientNotificationReadStore';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { shouldRunClientHeartbeat } from '@process/services/hth/client/clientEnvironment';
import { HTHCoreIdentityService } from '@process/services/hth/coreIdentityService';
import { HTHConfigSyncService } from '@process/services/hth/configSyncService';
import { HTHWorkspacePreparationServer } from '@process/services/hth/runtime/workspacePreparationServer';
import { readCodexContextWindow } from '@process/services/hth/runtime/codexContextWindow';
import { connectorService } from '@process/services/connectors';
import { HTHQuotaService } from '@process/services/hth/quotaService';
import { BROWSER_SESSION_PARTITION } from '@/common/config/constants';
import { browserControlService } from '@process/resources/builtinMcp/browser/BrowserControlService';
import { getComputerUseSessionMcpServer } from '@process/resources/builtinMcp/computerUse';
import type { HTHSyncAgentConfigsRequest, HTHSyncProgressEvent } from '@/common/types/hth';
import {
  configureDesktopWebUIIdentity,
  restoreDesktopWebUIFromPreferences,
  stopDesktopWebUI,
} from '@process/utils/webuiConfig';

let mainWindowRef: BrowserWindow | null = null;
let clientNotificationService: HTHClientNotificationService | undefined;
let workspacePreparationServer: HTHWorkspacePreparationServer | undefined;
let resolveWorkspacePreparationBackendReady!: () => void;
const workspacePreparationBackendReady = new Promise<void>((resolve) => {
  resolveWorkspacePreparationBackendReady = resolve;
});

/** Release startup cron requests once the Core port and identity bridge are available. */
export function notifyHTHWorkspacePreparationBackendReady(): void {
  resolveWorkspacePreparationBackendReady();
}

/** Start the preparation channel before the backend inherits its runtime environment. */
export async function startHTHWorkspacePreparation(): Promise<void> {
  if (!workspacePreparationServer) throw new Error('HTH workspace preparation is unavailable');
  const connection = await workspacePreparationServer.start();
  process.env.AIONUI_WORKSPACE_PREPARATION_PIPE = connection.pipe;
  process.env.AIONUI_WORKSPACE_PREPARATION_TOKEN = connection.token;
}

const START_ON_BOOT_UNSUPPORTED_MESSAGE = 'Start on boot is only available in packaged macOS and Windows apps.';
export const START_ON_BOOT_WINDOWS_ARG = '--start-on-boot';

const isStartOnBootSupported = (): boolean => {
  return app.isPackaged && (process.platform === 'darwin' || process.platform === 'win32');
};

const getStartOnBootWindowsArgs = (): string[] => [START_ON_BOOT_WINDOWS_ARG];

const getLoginItemSettings = () => {
  return process.platform === 'win32'
    ? app.getLoginItemSettings({ args: getStartOnBootWindowsArgs() })
    : app.getLoginItemSettings();
};

export function wasLaunchedAtLogin(): boolean {
  if (!app.isPackaged) {
    return false;
  }

  if (process.platform === 'darwin') {
    return Boolean(getLoginItemSettings().wasOpenedAtLogin);
  }

  if (process.platform === 'win32') {
    return process.argv.includes(START_ON_BOOT_WINDOWS_ARG);
  }

  return false;
}

export function getStartOnBootStatus(): IStartOnBootStatus {
  if (!isStartOnBootSupported()) {
    return {
      supported: false,
      enabled: false,
      isPackaged: app.isPackaged,
      platform: process.platform,
    };
  }

  const settings = getLoginItemSettings();
  const enabled =
    process.platform === 'win32'
      ? Boolean(settings.openAtLogin || settings.executableWillLaunchAtLogin)
      : Boolean(settings.openAtLogin);

  return {
    supported: true,
    enabled,
    isPackaged: app.isPackaged,
    platform: process.platform,
  };
}

export function setStartOnBootEnabled(enabled: boolean): IStartOnBootStatus {
  const currentStatus = getStartOnBootStatus();
  if (!currentStatus.supported) {
    return currentStatus;
  }

  app.setLoginItemSettings({
    openAtLogin: enabled,
    ...(process.platform === 'win32'
      ? {
          args: getStartOnBootWindowsArgs(),
          enabled: true,
        }
      : {}),
  });

  return getStartOnBootStatus();
}

export function setApplicationMainWindow(win: BrowserWindow): void {
  mainWindowRef = win;
  const updateVisibility = () => {
    if (mainWindowRef !== win) return;
    clientNotificationService?.setVisible(!win.isDestroyed() && win.isVisible() && !win.isMinimized());
  };
  win.on('show', updateVisibility);
  win.on('hide', updateVisibility);
  win.on('minimize', updateVisibility);
  win.on('restore', updateVisibility);
  win.on('closed', updateVisibility);
  updateVisibility();
}

function showHTHLoginWindow(): void {
  if (!mainWindowRef || mainWindowRef.isDestroyed()) {
    return;
  }
  if (process.platform === 'darwin' && app.dock) {
    void app.dock.show();
  }
  if (mainWindowRef.isMinimized()) {
    mainWindowRef.restore();
  }
  mainWindowRef.show();
  mainWindowRef.focus();
}

export function initApplicationBridge(): void {
  // Platform-agnostic handlers: systemInfo, updateSystemInfo, getPath
  initApplicationBridgeCore();

  ipcBridge.application.restart.provider(async () => {
    // Backend subprocess shutdown is handled by backendManager.stop() in the
    // main window's before-quit hook; agent children are killed transitively
    // when backend exits.
    return restartApplication(app);
  });

  ipcBridge.application.isDevToolsOpened.provider(() => {
    if (mainWindowRef && !mainWindowRef.isDestroyed()) {
      return Promise.resolve(mainWindowRef.webContents.isDevToolsOpened());
    }
    return Promise.resolve(false);
  });

  ipcBridge.application.openDevTools.provider(() => {
    if (mainWindowRef && !mainWindowRef.isDestroyed()) {
      const win = mainWindowRef;
      const wasOpen = win.webContents.isDevToolsOpened();

      if (wasOpen) {
        win.webContents.closeDevTools();
        return Promise.resolve(false);
      } else {
        return new Promise((resolve) => {
          const onOpened = () => {
            win.webContents.off('devtools-opened', onOpened);
            resolve(true);
          };

          win.webContents.once('devtools-opened', onOpened);
          win.webContents.openDevTools();

          setTimeout(() => {
            win.webContents.off('devtools-opened', onOpened);
            if (win.isDestroyed()) {
              resolve(false);
              return;
            }
            resolve(win.webContents.isDevToolsOpened());
          }, 500);
        });
      }
    }
    return Promise.resolve(false);
  });

  ipcBridge.application.getZoomFactor.provider(() => Promise.resolve(getZoomFactor()));

  ipcBridge.application.setZoomFactor.provider(async ({ factor }) => {
    const updatedFactor = setZoomFactor(factor);
    try {
      await ProcessConfig.set('ui.zoomFactor', updatedFactor);
    } catch (error) {
      console.error('[ApplicationBridge] Failed to persist zoom factor:', error);
    }
    return updatedFactor;
  });

  ipcBridge.application.writeRendererLog.provider(async ({ level, tag, message, data }) => {
    const prefix = `[Renderer:${tag}] ${message}`;
    const args = data === undefined ? [prefix] : [prefix, data];
    if (level === 'error') {
      console.error(...args);
    } else if (level === 'warn') {
      console.warn(...args);
    } else if (level === 'debug') {
      console.debug(...args);
    } else {
      console.info(...args);
    }
  });

  // CDP status and configuration
  ipcBridge.application.getCdpStatus.provider(async () => {
    try {
      const status = getCdpStatus();
      // If port is set, CDP is considered enabled (verification is optional)
      return { success: true, data: status };
    } catch (e) {
      return { success: false, msg: e.message || e.toString() };
    }
  });

  ipcBridge.application.updateCdpConfig.provider(async (config) => {
    try {
      const updatedConfig = updateCdpConfig(config);
      return { success: true, data: updatedConfig };
    } catch (e) {
      return { success: false, msg: e.message || e.toString() };
    }
  });

  ipcBridge.application.getBrowserMcpServer.provider(async () => ({
    success: true,
    data: browserControlService.getSessionMcpServer(),
    computerUseMcp: await getComputerUseSessionMcpServer(),
  }));

  ipcBridge.application.reportBrowserWebContentsId.provider(({ webContentsId, requestId }) =>
    browserControlService.reportView(webContentsId, requestId)
  );

  ipcBridge.application.browserOpenResult.provider(({ requestId, error }) => {
    browserControlService.failView(requestId, error);
    return { success: true };
  });

  ipcBridge.application.clearBrowserData.provider(async () => {
    try {
      const browserSession = session.fromPartition(BROWSER_SESSION_PARTITION);
      await browserSession.clearStorageData();
      await browserSession.clearCache();
      await browserSession.cookies.flushStore();
      return { success: true };
    } catch {
      return { success: false };
    }
  });

  ipcBridge.application.getStartOnBootStatus.provider(async () => {
    try {
      return { success: true, data: getStartOnBootStatus() };
    } catch (e) {
      return { success: false, msg: e.message || e.toString() };
    }
  });

  ipcBridge.application.setStartOnBoot.provider(async ({ enabled }) => {
    try {
      const status = setStartOnBootEnabled(enabled);
      if (!status.supported) {
        return { success: false, msg: START_ON_BOOT_UNSUPPORTED_MESSAGE, data: status };
      }
      return { success: true, data: status };
    } catch (e) {
      return { success: false, msg: e.message || e.toString() };
    }
  });

  ipcBridge.application.getGpuStatus.provider(async () => {
    try {
      return { success: true, data: getGpuStatus() };
    } catch (e) {
      return { success: false, msg: e.message || e.toString() };
    }
  });

  ipcBridge.application.setGpuOverride.provider(async ({ override }) => {
    try {
      return { success: true, data: setGpuUserOverride(override) };
    } catch (e) {
      return { success: false, msg: e.message || e.toString() };
    }
  });

  const coreIdentityService = new HTHCoreIdentityService({
    getBackendPort: () => (globalThis as typeof globalThis & { __backendPort?: number }).__backendPort,
    getBootstrapSecret: () =>
      (globalThis as typeof globalThis & { __aioncoreBootstrapSecret?: string }).__aioncoreBootstrapSecret,
    onIdentityChanged: stopDesktopWebUI,
    registerRequestHeadersInterceptor: (interceptor) => {
      const register = () => {
        session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
          callback({ requestHeaders: interceptor(details.url, details.requestHeaders) });
        });
      };
      if (app.isReady()) {
        register();
      } else {
        app.once('ready', register);
      }
    },
  });
  setMainProcessHttpFetch((url, init) => coreIdentityService.fetch(url, init));
  const skillMarketBridge = initSkillMarketBridge({
    dataDir: path.join(getSystemDir().cacheDir, 'skill-market'),
    captureContext: () => coreIdentityService.captureRequestContext(),
  });
  const connectorBridge = initConnectorBridge({ captureContext: () => coreIdentityService.captureRequestContext() });
  const syncAssistants = async (
    request: HTHSyncAgentConfigsRequest,
    reportProgress?: (event: HTHSyncProgressEvent) => void
  ) => {
    const access = await hthAuthService.getAccess();
    if (access) await coreIdentityService.establish(access);
    return hthConfigSyncService.syncAgentConfigs(request, (event) => {
      ipcBridge.hth.syncAgentConfigsProgress.emit(event);
      reportProgress?.(event);
    });
  };
  configureDesktopWebUIIdentity(
    coreIdentityService,
    async (operation, query) => {
      switch (operation) {
        case 'account': {
          const status = await hthAuthService.getStatus();
          return { loggedIn: status.loggedIn, baseUrl: status.baseUrl, email: status.email };
        }
        case 'browser-mcp':
          return {
            success: true,
            data: browserControlService.getSessionMcpServer(),
            computerUseMcp: await getComputerUseSessionMcpServer(),
          };
        case 'model-catalog':
          return hthConfigSyncService.getInitialModelCatalog();
        case 'runtime-model-choices': {
          const assistantId = query.get('assistant_id');
          if (!assistantId || assistantId.length > 256) throw new Error('An assistant is required');
          return hthConfigSyncService.getRuntimeModelChoices({ assistant_id: assistantId });
        }
        case 'model-pricing': {
          const models: unknown = JSON.parse(query.get('model_ids') ?? '[]');
          if (
            !Array.isArray(models) ||
            models.length > 100 ||
            models.some((model) => typeof model !== 'string' || model.length > 256)
          ) {
            throw new Error('Invalid model list');
          }
          return hthConfigSyncService.getModelPricingDescriptions(models as string[]);
        }
        case 'environment-status': {
          const { ensureManagedNodeEnvironmentMarker } = await import('@process/startup/opencodeStartup');
          return ensureManagedNodeEnvironmentMarker({ dataPath: getSystemDir().workDir });
        }
        case 'quota-summary':
          return query.get('refresh') === 'true' ? hthQuotaService.refreshSummary() : hthQuotaService.getSummary();
        case 'checkin-status':
          return hthQuotaService.getCheckinStatus();
        case 'assistant-updates':
          return hthConfigSyncService.checkAgentUpdates();
        case 'skill-display-metadata':
          return skillMarketBridge.localMetadata();
        case 'filesystem-roots': {
          if (process.platform !== 'win32') return { platform: process.platform, paths: ['/'] };
          const paths = Array.from({ length: 26 }, (_, index) => `${String.fromCharCode(65 + index)}:\\`);
          const results = await Promise.allSettled(paths.map((directory) => stat(directory)));
          return {
            platform: process.platform,
            paths: results.flatMap((result, index) =>
              result.status === 'fulfilled' && result.value.isDirectory() ? [paths[index]] : []
            ),
          };
        }
      }
    },
    (request, reportProgress) => syncAssistants({ ...request, force: false, incremental: true }, reportProgress),
    () => hthAuthService.getTunnelAccess(),
    (identity) => {
      if (!identity.email) throw new Error('The paired account has no email identity');
      return hthQuotaService.checkin(identity.email);
    },
    skillMarketBridge.remoteRequest,
    connectorBridge.remoteRequest
  );
  let repairLegacyAssistantAvatars = (): void => undefined;
  let hthAuthService: HTHAuthService;
  let clientHeartbeatService: HTHClientHeartbeatService;
  hthAuthService = new HTHAuthService(undefined, {
    onLoginComplete: async () => {
      clientNotificationService?.restart();
      await coreIdentityService.establish(await hthAuthService.getAccess());
      void restoreDesktopWebUIFromPreferences().catch(() => {
        console.error('[WebUI] Failed to restore remote access after login');
      });
      repairLegacyAssistantAvatars();
      if (shouldRunClientHeartbeat()) {
        clientHeartbeatService.start();
      }
      const { autoUpdaterService } = await import('../services/autoUpdaterService');
      void autoUpdaterService.checkForUpdates();
      showHTHLoginWindow();
    },
  });
  clientHeartbeatService = new HTHClientHeartbeatService(hthAuthService);
  clientNotificationService = new HTHClientNotificationService({
    getAccess: () => hthAuthService.getDesktopUpdateAccess(),
    readStore: new HTHClientNotificationReadStore(path.join(app.getPath('userData'), 'hth', 'notifications')),
    onChanged: (event) => ipcBridge.hth.notifications.changed.emit(event),
  });
  clientNotificationService.setVisible(
    Boolean(mainWindowRef && !mainWindowRef.isDestroyed() && mainWindowRef.isVisible() && !mainWindowRef.isMinimized())
  );
  const notificationService = clientNotificationService;
  const resumeNotifications = () => {
    notificationService.setVisible(
      Boolean(
        mainWindowRef && !mainWindowRef.isDestroyed() && mainWindowRef.isVisible() && !mainWindowRef.isMinimized()
      )
    );
    notificationService.resume();
  };
  const suspendNotifications = () => notificationService.setVisible(false);
  void app.whenReady().then(() => notificationService.start());
  powerMonitor.on('resume', resumeNotifications);
  powerMonitor.on('suspend', suspendNotifications);
  app.once('before-quit', () => {
    notificationService.stop();
    powerMonitor.removeListener('resume', resumeNotifications);
    powerMonitor.removeListener('suspend', suspendNotifications);
  });
  const clientLogUploadService = new HTHClientLogUploadService(hthAuthService);
  if (shouldRunClientHeartbeat()) {
    void app.whenReady().then(() => clientHeartbeatService.start());
    powerMonitor.on('resume', () => clientHeartbeatService.resume());
    app.once('before-quit', () => clientHeartbeatService.stop());
  }
  const modelsDevCatalogService = new ModelsDevCatalogService({
    cacheFile: path.join(app.getPath('userData'), 'hth', 'models-dev', 'api.json'),
    bundledFile: path.join(
      app.isPackaged ? process.resourcesPath : path.join(process.cwd(), 'resources'),
      'models-dev',
      'api.json.br'
    ),
  });
  void app.whenReady().then(() => modelsDevCatalogService.start());
  app.once('before-quit', () => modelsDevCatalogService.stop());
  const hthConfigSyncService = new HTHConfigSyncService(
    hthAuthService,
    undefined,
    undefined,
    undefined,
    coreIdentityService.fetch.bind(coreIdentityService),
    undefined,
    (modelIds) => modelsDevCatalogService.lookup(modelIds)
  );
  workspacePreparationServer = new HTHWorkspacePreparationServer(
    async (request) => {
      // Core can recover overdue cron jobs while its router is still starting.
      await workspacePreparationBackendReady;
      const access = await hthAuthService.getAccess();
      if (!access) throw new Error('HTH login is required for workspace preparation');
      await coreIdentityService.establish(access);
      const runtime = await hthConfigSyncService.prepareConversationWorkspace(request);
      if (!runtime) return;
      const browser = browserControlService.getSessionMcpServer();
      const computerUse = await getComputerUseSessionMcpServer();
      const browserMcp = browser?.transport.type === 'stdio' ? browser.transport : undefined;
      const computerUseMcp = computerUse?.transport.type === 'stdio' ? computerUse.transport : undefined;
      if (!browserMcp && !computerUseMcp) {
        return runtime.model ||
          runtime.thoughtLevel ||
          runtime.observeOnly ||
          runtime.validateSelection ||
          runtime.suppressSkillSuggestion ||
          runtime.skillNames?.length
          ? runtime
          : undefined;
      }
      return {
        ...runtime,
        ...(browserMcp ? { browserMcp: { command: browserMcp.command, args: browserMcp.args ?? [] } } : {}),
        ...(computerUseMcp
          ? {
              computerUseMcp: {
                command: computerUseMcp.command,
                args: computerUseMcp.args ?? [],
                env: computerUseMcp.env ?? {},
              },
            }
          : {}),
      };
    },
    async (request, confirmation) => {
      const access = await hthAuthService.getAccess();
      if (!access) throw new Error('HTH login is required for runtime confirmation');
      await coreIdentityService.establish(access);
      await hthConfigSyncService.confirmConversationWorkspaceRuntime(request, confirmation);
    },
    async (request, selection) => {
      const access = await hthAuthService.getAccess();
      if (!access) throw new Error('HTH login is required for runtime validation');
      await coreIdentityService.establish(access);
      await hthConfigSyncService.validateConversationRuntimeSelection(request, selection);
    },
    () => connectorService.cliPathEntries()
  );
  app.once('before-quit', () => {
    delete process.env.AIONUI_WORKSPACE_PREPARATION_PIPE;
    delete process.env.AIONUI_WORKSPACE_PREPARATION_TOKEN;
    void workspacePreparationServer?.close().catch(() => {
      console.warn('[HTHWorkspacePreparation] Failed to close local preparation channel');
    });
  });
  repairLegacyAssistantAvatars = () => {
    void hthConfigSyncService.repairLegacyAssistantAvatars().catch((error) => {
      console.warn('[HTH] Failed to repair legacy assistant avatars:', error);
    });
  };
  const hthQuotaService = new HTHQuotaService(hthAuthService);

  ipcBridge.hth.authStatus.provider(async () => {
    const status = await hthAuthService.getStatus();
    if (status.loggedIn) {
      await coreIdentityService.establish(await hthAuthService.getAccess());
      void restoreDesktopWebUIFromPreferences().catch(() => {
        console.error('[WebUI] Failed to restore remote access after identity setup');
      });
      repairLegacyAssistantAvatars();
    }
    return status;
  });
  ipcBridge.hth.startLogin.provider((request) => hthAuthService.startLogin(request));
  ipcBridge.hth.openDefaultBrowserSettings.provider(async () => {
    try {
      await shell.openExternal('ms-settings:defaultapps');
      return true;
    } catch (error) {
      console.error('[HTHAuth] Failed to open default apps settings:', error);
      return false;
    }
  });
  ipcBridge.hth.exchangeLoginCode.provider((request) => hthAuthService.exchangeLoginCode(request));
  ipcBridge.hth.logout.provider(async () => {
    notificationService.stop();
    clientHeartbeatService.stop();
    hthConfigSyncService.clearModelReasoningState();
    await coreIdentityService.clear();
    return hthAuthService.logout();
  });
  ipcBridge.hth.syncAgentConfigs.provider((request) => syncAssistants(request));
  ipcBridge.hth.checkAgentUpdates.provider(() => hthConfigSyncService.checkAgentUpdates());
  ipcBridge.hth.injectProjectConfig.provider(async (request) => {
    const access = await hthAuthService.getAccess();
    if (access) {
      await coreIdentityService.establish(access);
    }
    return hthConfigSyncService.injectProjectConfig(request);
  });
  ipcBridge.hth.modelPricingDescriptions.provider((request) =>
    hthConfigSyncService.getModelPricingDescriptions(request.modelIds)
  );
  ipcBridge.hth.initialModelCatalog.provider(async () => {
    const access = await hthAuthService.getAccess();
    if (access) await coreIdentityService.establish(access);
    return hthConfigSyncService.getInitialModelCatalog();
  });
  ipcBridge.hth.runtimeModelChoices.provider(async (request) => {
    const access = await hthAuthService.getAccess();
    if (access) await coreIdentityService.establish(access);
    return hthConfigSyncService.getRuntimeModelChoices(request);
  });
  ipcBridge.hth.codexContextWindow.provider((request) =>
    readCodexContextWindow(path.join(getSystemDir().workDir, 'runtime', 'codex-home'), request?.modelId)
  );
  ipcBridge.hth.quotaSummary.provider(() => hthQuotaService.getSummary());
  ipcBridge.hth.refreshQuotaSummary.provider(() => hthQuotaService.refreshSummary());
  ipcBridge.hth.checkinStatus.provider(() => hthQuotaService.getCheckinStatus());
  ipcBridge.hth.checkin.provider(() => hthQuotaService.checkin());
  ipcBridge.hth.uploadClientLogs.provider((request) => clientLogUploadService.upload(request));
  ipcBridge.hth.notifications.snapshot.provider(() => notificationService.snapshot());
  ipcBridge.hth.notifications.refresh.provider(() => notificationService.refresh());
  ipcBridge.hth.notifications.detail.provider((request) => notificationService.detail(request));
  ipcBridge.hth.notifications.markRead.provider((request) => notificationService.markRead(request));
  ipcBridge.hth.notifications.markAllRead.provider((request) => notificationService.markAllRead(request));
}
