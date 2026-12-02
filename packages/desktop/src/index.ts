/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

// configureChromium sets app name (dev isolation) and Chromium flags — must run before
// ANY module that calls app.getPath('userData'), because Electron caches the path on first call.
import { getDevelopmentDesktopIconPath } from './process/utils/configureChromium';
import { browserControlService } from './process/resources/builtinMcp/browser/BrowserControlService';
import { ensureComputerUseReadyOnStartup } from './process/resources/builtinMcp/computerUse';
import { installGpuCrashHandler } from './process/utils/gpuRecovery';
import { captureBackendStartupFailure, initSentry, scheduleStartupLogReport, setSentryDeviceId } from './sentry';

initSentry();

import './process/utils/configureConsoleLog';
import { app, BrowserWindow, ipcMain, nativeImage, powerMonitor } from 'electron';
import { randomBytes } from 'crypto';
import fixPath from 'fix-path';
import * as fs from 'fs';
import * as path from 'path';
import { initMainAdapterWithWindow } from './common/adapter/main';
import { ipcBridge } from './common';
import { initializeProcess } from './process';
import { startBackendOrExit } from './process/startup/backendStartup';
import { assertStartupArchitectureCompatible } from './process/startup/architectureCompatibility';
import { classifyBackendStartupFailure } from './process/startup/backendStartupFailure';
import {
  addStartupManagedAcpToolBinsToPath,
  checkCodexManagedAgentHealthOnStartup,
  checkDwsManagedAgentHealthOnStartup,
  checkOfficeCliManagedAgentHealthOnStartup,
  checkOpenCodeManagedAgentHealthOnStartup,
  ensureBeisenCliReadyOnStartup,
  ensureCodexReadyOnStartup,
  ensureDwsReadyOnStartup,
  ensureGoogleWorkspaceCliReadyOnStartup,
  ensureNoxinfluencerCliReadyOnStartup,
  ensureOfficeCliReadyOnStartup,
  ensureManagedNodeEnvironmentMarker,
  ensureOpenCodeReadyOnStartup,
  ensureShopifyCliReadyOnStartup,
  ensureZiniaoOpenReadyOnStartup,
  type OpenCodeBootstrapResult,
  type OpenCodeManagedAgentHealthResult,
} from './process/startup/opencodeStartup';
import { ensureManagedPythonOnStartup, ensureUvReadyOnStartup } from './process/startup/uvStartup';
import { installQuitCleanup } from './process/startup/quitCleanup';
import { shouldRegisterBackendStartup } from './process/startup/singleInstanceGating';
import { ProcessConfig } from './process/utils/initStorage';
import { DEFAULT_INITIAL_LANGUAGE } from './common/config/i18n';
import type { BackendStartupFailureInfo } from './common/types/platform/electron';
import { registerWindowMaximizeListeners } from '@process/bridge';
import { BackendLifecycleManager } from '@aionui/web-host';
import { resolveBinaryPath } from '@process/backend';
import './process/bridge/feedbackBridge';
import {
  notifyHTHWorkspacePreparationBackendReady,
  startHTHWorkspacePreparation,
  wasLaunchedAtLogin,
} from '@process/bridge/applicationBridge';
import { onLanguageChanged } from './process/bridge/systemSettingsBridge';
import { setInitialLanguage } from '@process/services/i18n';
import { setupApplicationMenu, setupImageContextMenu } from './process/utils/appMenu';
import { startWebHost } from '@aionui/web-host';
import { initializeZoomFactor, setupZoomForWindow } from './process/utils/zoom';
import { hydrateWindowsProcessPath } from './process/startup/windowsPath';
import {
  MIN_WINDOW_WIDTH,
  MIN_WINDOW_HEIGHT,
  attachWindowBoundsPersistence,
  loadSavedWindowBounds,
  resolveInitialBounds,
} from './process/utils/windowBounds';
import {
  clearPendingDeepLinkUrl,
  getPendingDeepLinkUrl,
  handleDeepLinkUrl,
  PROTOCOL_SCHEME,
} from './process/utils/deepLink';
import {
  bindMainWindowReferences,
  showAndFocusMainWindow,
  showOrCreateMainWindow,
} from './process/utils/mainWindowLifecycle';
import {
  loadUserWebUIConfig,
  resolveRemoteAccess,
  resolveWebUIPort,
  restoreDesktopWebUIFromPreferences,
  suspendDesktopWebUI,
} from './process/utils/webuiConfig';
import {
  createOrUpdateTray,
  destroyTray,
  getCloseToTrayEnabled,
  getIsQuitting,
  refreshTrayMenu,
  setCloseToTrayEnabled,
  setIsQuitting,
} from './process/utils/tray';
import { readCloseToTraySetting } from './process/utils/closeToTraySetting';
import { DESKTOP_PET_FEATURE_ENABLED } from './common/config/constants';
// @ts-expect-error - electron-squirrel-startup doesn't have types
import electronSquirrelStartup from 'electron-squirrel-startup';

// ============ Single Instance Lock ============
// Acquire lock early so the second instance quits before doing unnecessary work.
// When a second instance starts (e.g. from protocol URL), it sends its data
// to the first instance via second-instance event, then quits.
const isE2ETestMode = process.env.AIONUI_E2E_TEST === '1';
const skipSingleInstanceLock = isE2ETestMode || process.env.AIONUI_MULTI_INSTANCE === '1';
const deepLinkFromArgv = process.argv.find((arg) => arg.startsWith(`${PROTOCOL_SCHEME}://`));
const gotTheLock = skipSingleInstanceLock ? true : app.requestSingleInstanceLock({ deepLinkUrl: deepLinkFromArgv });
if (!gotTheLock) {
  console.warn('[HQBuddy] Another instance is already running; current process will exit.');
  app.quit();
} else {
  app.on('second-instance', (_event, argv, _workingDirectory, additionalData) => {
    // Prefer additionalData (reliable on all platforms), fallback to argv scan
    const deepLinkUrl =
      (additionalData as { deepLinkUrl?: string })?.deepLinkUrl ||
      argv.find((arg) => arg.startsWith(`${PROTOCOL_SCHEME}://`));
    if (deepLinkUrl) {
      handleDeepLinkUrl(deepLinkUrl);
    }
    // Focus existing window or recreate one if needed.
    if (isWebUIMode || isResetPasswordMode) {
      return;
    }

    // Skip window creation if app hasn't finished initializing
    if (!appReadyDone) return;

    if (app.isReady()) {
      showOrCreateMainWindow({
        mainWindow,
        createWindow: () => {
          console.log('[HQBuddy] second-instance received with no active main window, recreating main window');
          createWindow();
        },
      });
    }
  });
}

// Align GUI-launched PATH with what local CLIs expect on each desktop OS.
if (process.platform === 'darwin' || process.platform === 'linux') {
  fixPath();

  // Supplement nvm paths that fix-path might miss (nvm is often only in .zshrc, not .zshenv)
  const nvmDir = process.env.NVM_DIR || path.join(process.env.HOME || '', '.nvm');
  const nvmVersionsDir = path.join(nvmDir, 'versions', 'node');
  if (fs.existsSync(nvmVersionsDir)) {
    try {
      const versions = fs.readdirSync(nvmVersionsDir);
      const nvmPaths = versions.map((v) => path.join(nvmVersionsDir, v, 'bin')).filter((p) => fs.existsSync(p));
      if (nvmPaths.length > 0) {
        const currentPath = process.env.PATH || '';
        const missingPaths = nvmPaths.filter((p) => !currentPath.includes(p));
        if (missingPaths.length > 0) {
          process.env.PATH = [...missingPaths, currentPath].join(path.delimiter);
        }
      }
    } catch {
      // Ignore errors when reading nvm directory
    }
  }
} else if (process.platform === 'win32') {
  hydrateWindowsProcessPath();
}

// Handle Squirrel startup events (Windows installer)
if (electronSquirrelStartup) {
  app.quit();
}

// Global error handlers for main process
// Sentry automatically captures these, but we keep the handlers to prevent Electron's default error dialog
process.on('uncaughtException', (_error) => {
  // Sentry captures this automatically
});

process.on('unhandledRejection', (_reason, _promise) => {
  // Sentry captures this automatically
});

const hasSwitch = (flag: string) => process.argv.includes(`--${flag}`) || app.commandLine.hasSwitch(flag);
const getSwitchValue = (flag: string): string | undefined => {
  const withEqualsPrefix = `--${flag}=`;
  const equalsArg = process.argv.find((arg) => arg.startsWith(withEqualsPrefix));
  if (equalsArg) {
    return equalsArg.slice(withEqualsPrefix.length);
  }

  const argIndex = process.argv.indexOf(`--${flag}`);
  if (argIndex !== -1) {
    const nextArg = process.argv[argIndex + 1];
    if (nextArg && !nextArg.startsWith('--')) {
      return nextArg;
    }
  }

  const cliValue = app.commandLine.getSwitchValue(flag);
  return cliValue || undefined;
};
const hasCommand = (cmd: string) => process.argv.includes(cmd);

const isWebUIMode = hasSwitch('webui');
const isRemoteMode = hasSwitch('remote');
const isResetPasswordMode = hasCommand('--resetpass');
const isVersionMode = hasCommand('--version') || hasCommand('-v');
const aioncoreBootstrapSecret = randomBytes(32).toString('base64url');
const desktopCoreLaunchFlags =
  isWebUIMode || isResetPasswordMode
    ? {}
    : { identityMode: 'aionpro' as const, bootstrapSecret: aioncoreBootstrapSecret };
(globalThis as typeof globalThis & { __aioncoreBootstrapSecret?: string }).__aioncoreBootstrapSecret =
  aioncoreBootstrapSecret;

// Flag to distinguish intentional quit from unexpected exit in WebUI mode
let isExplicitQuit = false;

// Guard against premature window creation (e.g. macOS 'activate' firing during init).
// The activate event fires on first launch before handleAppReady finishes initializeProcess(),
// causing the renderer to load and compete with initStorage on the serial configFile queue,
// which blocks startup for 100-265 seconds.
let appReadyDone = false;

let mainWindow: BrowserWindow;
const backendManager = new BackendLifecycleManager(
  {
    version: app.getVersion(),
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    userDataPath: app.getPath('userData'),
  },
  resolveBinaryPath
);
let disposeCronResumeListener: (() => void) | null = null;

// Flag tracking whether the backend subprocess started successfully. Read by
// the deferred runBackendMigrations trigger in createWindow().
let backendStartedOk = false;
let backendStartupFailed = false;
let backendStartupFailureInfo: BackendStartupFailureInfo | null = null;
let rendererInitialLanguage: string | null = null;
let openCodeBootstrapResult: OpenCodeBootstrapResult | null = null;
let codexBootstrapResult: OpenCodeBootstrapResult | null = null;
let dwsBootstrapResult: OpenCodeBootstrapResult | null = null;
let officeCliBootstrapResult: OpenCodeBootstrapResult | null = null;
let openCodeRuntimeDataPath: string | null = null;
let backendMigrationsScheduled = false;
let ensureAdminUserPromise: Promise<void> | null = null;
let openCodeManagedAgentHealthPromise: Promise<OpenCodeManagedAgentHealthResult> | null = null;
let codexManagedAgentHealthPromise: Promise<OpenCodeManagedAgentHealthResult> | null = null;
let dwsManagedAgentHealthPromise: Promise<OpenCodeManagedAgentHealthResult> | null = null;
let officeCliManagedAgentHealthPromise: Promise<OpenCodeManagedAgentHealthResult> | null = null;
let rendererReadyForRuntimeStatus = false;
let managedPythonBootstrapScheduled = false;

ipcMain.on('get-backend-port', (event) => {
  event.returnValue = backendManager.port;
});

ipcMain.on('get-initial-language', (event) => {
  event.returnValue = rendererInitialLanguage;
});

ipcMain.on('get-backend-startup-failed', (event) => {
  event.returnValue = backendStartupFailed;
});

ipcMain.on('get-backend-startup-failure', (event) => {
  event.returnValue = backendStartupFailureInfo;
});

ipcMain.handle('backend:recover-corrupted-database', async () => {
  const { recoverCorruptedDatabaseAfterUserConfirmation } = await import('./process/startup/recoverCorruptedDatabase');

  await recoverCorruptedDatabaseAfterUserConfirmation({
    getFailure: () => backendStartupFailureInfo,
    stopBackend: () => backendManager.stop(),
    startBackendWithRecovery: async () => {
      try {
        const { getDataPath } = await import('./process/utils/utils');
        const { getSystemDir } = await import('./process/utils/initStorage');
        const sysDir = getSystemDir();
        openCodeRuntimeDataPath = sysDir.workDir;
        addStartupManagedAcpToolBinsToPath(sysDir.workDir);
        await ensureUvReadyOnStartup({ dataPath: sysDir.workDir });
        return await backendManager.start(
          getDataPath(),
          sysDir.logDir,
          {
            cacheDir: sysDir.cacheDir,
            workDir: sysDir.workDir,
            logDir: sysDir.logDir,
          },
          {
            allowPendingOnHealthTimeout: false,
            onHealthTimeout: async (error) => {
              markBackendStartupFailed(error);
              await captureBackendStartupFailure(error);
            },
            onPendingExit: async (error) => {
              markBackendStartupFailed(error);
              await captureBackendStartupFailure(error);
            },
            onReady: (backendPort) => {
              markBackendReady(backendPort, 'backendManager.recoverCorruptedDatabase.lateReady');
            },
          },
          undefined,
          { ...desktopCoreLaunchFlags, recoverCorruptedDatabase: true }
        );
      } catch (error) {
        markBackendStartupFailed(error);
        await captureBackendStartupFailure(error);
        throw error;
      }
    },
    markReady: markBackendReady,
    reloadMainWindow: () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.reload();
      }
    },
    logInfo: console.info,
    logWarn: console.warn,
  });
});

function markBackendStartupFailed(error: unknown): void {
  backendStartupFailed = true;
  backendStartupFailureInfo = classifyBackendStartupFailure(error);
  (globalThis as typeof globalThis & { __backendStartupFailed?: boolean }).__backendStartupFailed = true;
}

function registerCronResumeBridge(backendPort: number): void {
  disposeCronResumeListener?.();

  const onResume = () => {
    void fetch(`http://127.0.0.1:${backendPort}/api/cron/internal/system-resume`, {
      method: 'POST',
      headers: {
        'x-aionui-internal': '1',
      },
    }).catch((error) => {
      console.error('[HQBuddy] Failed to notify backend about system resume:', error);
    });
  };

  powerMonitor.on('resume', onResume);
  disposeCronResumeListener = () => {
    powerMonitor.removeListener('resume', onResume);
  };
}

/**
 * Run one-shot backend migrations after the renderer has loaded. Some steps
 * (ConfigStorage.get, ipcBridge.listProviders) route through the renderer via
 * BroadcastChannel, so invoking them before the renderer exists deadlocks the
 * main process. Called from did-finish-load.
 */
const scheduleBackendMigrations = (): void => {
  if (backendMigrationsScheduled || !backendStartedOk) return;
  backendMigrationsScheduled = true;
  void (async () => {
    try {
      const { runBackendMigrations } = await import('./process/utils/runBackendMigrations');
      await runBackendMigrations(ProcessConfig);
      console.info('[HQBuddy] runBackendMigrations completed');
    } catch (error) {
      console.error('[HQBuddy] Backend migration hook threw:', error);
    }
  })();
};

function exposeBackendPort(backendPort: number): void {
  // Expose the backend port to main-process callers of httpBridge (e.g. the
  // one-shot assistant migration hook below). Must land BEFORE any
  // ipcBridge.* invoke from the main process — the renderer side reads
  // window.__backendPort via preload, but main has no `window`.
  (globalThis as typeof globalThis & { __backendPort?: number }).__backendPort = backendPort;
}

function ensureAdminUserOnce(backendPort: number): Promise<void> {
  if (!ensureAdminUserPromise) {
    ensureAdminUserPromise = (async () => {
      try {
        const { ensureAdminUser } = await import('./process/utils/ensureAdminUser');
        await ensureAdminUser(backendPort);
      } catch (err) {
        console.error('[WebUI] ensureAdminUser failed:', err);
      }
    })();
  }
  return ensureAdminUserPromise;
}

function checkOpenCodeManagedAgentHealthOnce(backendPort: number): Promise<OpenCodeManagedAgentHealthResult> {
  if (!openCodeManagedAgentHealthPromise) {
    openCodeManagedAgentHealthPromise = (async () => {
      try {
        openCodeBootstrapResult = await ensureOpenCodeReadyOnStartup({
          dataPath: openCodeRuntimeDataPath ?? undefined,
        });
      } catch (error) {
        console.warn('[OpenCode] unexpected startup bootstrap error:', error);
        openCodeBootstrapResult = { status: 'failed', error: error instanceof Error ? error.message : String(error) };
      }

      const result = await checkOpenCodeManagedAgentHealthOnStartup({
        backendPort,
        bootstrapResult: openCodeBootstrapResult,
      });
      if (result.checked) {
        void ipcBridge.acpConversation.managedAgentHealthChanged.emit({
          id: result.agentId,
          status: result.status,
        });
      }
      return result;
    })();
  }
  return openCodeManagedAgentHealthPromise;
}

function checkCodexManagedAgentHealthOnce(backendPort: number): Promise<OpenCodeManagedAgentHealthResult> {
  if (!codexManagedAgentHealthPromise) {
    codexManagedAgentHealthPromise = (async () => {
      try {
        codexBootstrapResult = await ensureCodexReadyOnStartup({
          dataPath: openCodeRuntimeDataPath ?? undefined,
        });
      } catch (error) {
        console.warn('[Codex] unexpected startup bootstrap error:', error);
        codexBootstrapResult = { status: 'failed', error: error instanceof Error ? error.message : String(error) };
      }

      const result = await checkCodexManagedAgentHealthOnStartup({
        backendPort,
        bootstrapResult: codexBootstrapResult,
      });
      if (result.checked) {
        void ipcBridge.acpConversation.managedAgentHealthChanged.emit({
          id: result.agentId,
          status: result.status,
        });
      }
      return result;
    })();
  }
  return codexManagedAgentHealthPromise;
}

function checkDwsManagedAgentHealthOnce(backendPort: number): Promise<OpenCodeManagedAgentHealthResult> {
  if (!dwsManagedAgentHealthPromise) {
    dwsManagedAgentHealthPromise = (async () => {
      try {
        dwsBootstrapResult = await ensureDwsReadyOnStartup({
          dataPath: openCodeRuntimeDataPath ?? undefined,
        });
      } catch (error) {
        console.warn('[DingTalk DWS] unexpected startup bootstrap error:', error);
        dwsBootstrapResult = { status: 'failed', error: error instanceof Error ? error.message : String(error) };
      }

      const result = await checkDwsManagedAgentHealthOnStartup({
        backendPort,
        bootstrapResult: dwsBootstrapResult,
      });
      if (result.checked) {
        void ipcBridge.acpConversation.managedAgentHealthChanged.emit({
          id: result.agentId,
          status: result.status,
        });
      }
      return result;
    })();
  }
  return dwsManagedAgentHealthPromise;
}

function checkOfficeCliManagedAgentHealthOnce(backendPort: number): Promise<OpenCodeManagedAgentHealthResult> {
  if (!officeCliManagedAgentHealthPromise) {
    officeCliManagedAgentHealthPromise = (async () => {
      try {
        officeCliBootstrapResult = await ensureOfficeCliReadyOnStartup({
          dataPath: openCodeRuntimeDataPath ?? undefined,
        });
      } catch (error) {
        console.warn('[OfficeCLI] unexpected startup bootstrap error:', error);
        officeCliBootstrapResult = { status: 'failed', error: error instanceof Error ? error.message : String(error) };
      }

      const result = await checkOfficeCliManagedAgentHealthOnStartup({
        backendPort,
        bootstrapResult: officeCliBootstrapResult,
      });
      if (result.checked) {
        void ipcBridge.acpConversation.managedAgentHealthChanged.emit({
          id: result.agentId,
          status: result.status,
        });
      }
      return result;
    })();
  }
  return officeCliManagedAgentHealthPromise;
}

function scheduleOpenCodeManagedAgentHealthAfterRendererReady(backendPort: number): void {
  if (!rendererReadyForRuntimeStatus || !mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  const managedEnvironmentDataPath = openCodeRuntimeDataPath ?? undefined;
  void ensureManagedNodeEnvironmentMarker({ dataPath: managedEnvironmentDataPath })
    .then((ready) => {
      console.log(`[HQBuddy:ready] managedEnvironment:initial-${ready ? 'ready' : 'pending'}`);
    })
    .catch((error) => {
      console.warn('[HQBuddy] Failed to check managed environment marker:', error);
    });
  const opencodeBootstrap = checkOpenCodeManagedAgentHealthOnce(backendPort).then((healthResult) => {
    console.log(
      `[HQBuddy:ready] opencodeHealth:${healthResult.checked ? healthResult.status || 'checked' : 'skipped'}`
    );
    return openCodeBootstrapResult;
  });
  const codexBootstrap = checkCodexManagedAgentHealthOnce(backendPort).then((healthResult) => {
    console.log(`[HQBuddy:ready] codexHealth:${healthResult.checked ? healthResult.status || 'checked' : 'skipped'}`);
    return codexBootstrapResult;
  });
  const dwsBootstrap = checkDwsManagedAgentHealthOnce(backendPort).then((healthResult) => {
    console.log(`[HQBuddy:ready] dwsHealth:${healthResult.checked ? healthResult.status || 'checked' : 'skipped'}`);
    return dwsBootstrapResult;
  });
  const officeCliBootstrap = checkOfficeCliManagedAgentHealthOnce(backendPort).then((healthResult) => {
    console.log(
      `[HQBuddy:ready] officecliHealth:${healthResult.checked ? healthResult.status || 'checked' : 'skipped'}`
    );
    return officeCliBootstrapResult;
  });
  const ziniaoBootstrap = ensureZiniaoOpenReadyOnStartup({ dataPath: openCodeRuntimeDataPath ?? undefined }).then(
    (result) => {
      console.log(`[HQBuddy:ready] ziniaoOpen:${result.status}`);
      return result;
    }
  );
  const shopifyBootstrap = ensureShopifyCliReadyOnStartup({ dataPath: openCodeRuntimeDataPath ?? undefined }).then(
    (result) => {
      console.log(`[HQBuddy:ready] shopifyCli:${result.status}`);
      return result;
    }
  );
  const beisenBootstrap = ensureBeisenCliReadyOnStartup({ dataPath: openCodeRuntimeDataPath ?? undefined }).then(
    (result) => {
      console.log(`[HQBuddy:ready] beisenCli:${result.status}`);
      return result;
    }
  );
  const googleWorkspaceBootstrap = ensureGoogleWorkspaceCliReadyOnStartup({
    dataPath: openCodeRuntimeDataPath ?? undefined,
  }).then((result) => {
    console.log(`[HQBuddy:ready] googleWorkspaceCli:${result.status}`);
    return result;
  });
  const noxinfluencerBootstrap = ensureNoxinfluencerCliReadyOnStartup({
    dataPath: openCodeRuntimeDataPath ?? undefined,
  }).then((result) => {
    console.log(`[HQBuddy:ready] noxinfluencerCli:${result.status}`);
    return result;
  });

  void Promise.allSettled([
    opencodeBootstrap,
    codexBootstrap,
    dwsBootstrap,
    officeCliBootstrap,
    ziniaoBootstrap,
    shopifyBootstrap,
    beisenBootstrap,
    googleWorkspaceBootstrap,
    noxinfluencerBootstrap,
  ])
    .then(async (results) => {
      const rejected = results.filter((result) => result.status === 'rejected');
      if (rejected.length > 0) {
        console.warn(`[HQBuddy] ${rejected.length} managed environment bootstrap task(s) rejected`);
      }
      const ready = await ensureManagedNodeEnvironmentMarker({ dataPath: managedEnvironmentDataPath });
      console.log(`[HQBuddy:ready] managedEnvironment:${ready ? 'ready' : 'pending'}`);
    })
    .catch((error) => {
      console.warn('[HQBuddy] Failed to persist managed environment marker:', error);
    });
}

function scheduleManagedPythonAfterStartup(): void {
  if (
    managedPythonBootstrapScheduled ||
    !backendStartedOk ||
    (!rendererReadyForRuntimeStatus && !isWebUIMode) ||
    !openCodeRuntimeDataPath
  ) {
    return;
  }

  managedPythonBootstrapScheduled = true;
  void ensureManagedPythonOnStartup({
    dataPath: openCodeRuntimeDataPath,
    emitStatus: ipcBridge.runtime.localStatusChanged.emit,
  }).catch((error) => {
    console.warn('[HQBuddy] Managed Python bootstrap unexpectedly rejected:', error);
  });
}

function markBackendReady(backendPort: number, source: string): void {
  if (backendStartedOk) return;
  console.log(`[HQBuddy] ${source} ready (port=${backendPort})`);
  exposeBackendPort(backendPort);
  notifyHTHWorkspacePreparationBackendReady();
  registerCronResumeBridge(backendPort);
  backendStartedOk = true;
  void ensureComputerUseReadyOnStartup({ dataPath: openCodeRuntimeDataPath ?? undefined }).catch((error) => {
    console.warn('[ComputerUse] Failed to prepare source-built runtime:', error);
  });
  backendStartupFailed = false;
  backendStartupFailureInfo = null;
  (globalThis as typeof globalThis & { __backendStartupFailed?: boolean }).__backendStartupFailed = false;
  void ensureAdminUserOnce(backendPort);
  scheduleOpenCodeManagedAgentHealthAfterRendererReady(backendPort);
  scheduleManagedPythonAfterStartup();
  scheduleBackendMigrations();
}

function resolveDebugBackendStartupFailure(): BackendStartupFailureInfo | null {
  const reason = process.env.AIONUI_DEBUG_BACKEND_STARTUP_FAILURE as BackendStartupFailureInfo['reason'] | undefined;
  if (!reason) {
    return null;
  }
  if ((app.isPackaged && !isE2ETestMode) || isWebUIMode || isResetPasswordMode) {
    console.warn('[HQBuddy] Ignoring AIONUI_DEBUG_BACKEND_STARTUP_FAILURE outside desktop dev/e2e mode.');
    return null;
  }

  if (reason === 'backend_incompatible_runtime') {
    return { reason, runtime: 'glibc', requiredVersions: ['2.28'] };
  }
  if (reason === 'backend_package_architecture_mismatch') {
    return {
      reason,
      deviceArch: process.arch === 'arm64' ? 'arm64' : 'x64',
      expectedDownloadArch: process.arch === 'arm64' ? 'arm64' : 'x64',
      packageArch: process.arch === 'arm64' ? 'x64' : 'arm64',
    };
  }
  if (reason === 'backend_startup_failed') {
    return {
      reason,
      backendBoundaryCode: 'E2E_DEBUG_BACKEND_STARTUP_FAILURE',
      backendBoundaryStage: 'debug_injection',
    };
  }
  if (reason === 'backend_incomplete_installation') {
    return {
      reason,
      incompleteInstallationKind: 'missing_directory_resources',
      missingRuntimeDir: true,
      missingResources: ['managed node runtime', 'ACP adapters'],
    };
  }

  console.warn(`[HQBuddy] Ignoring unknown AIONUI_DEBUG_BACKEND_STARTUP_FAILURE value: ${reason}`);
  return null;
}

function applyDebugBackendStartupFailure(failure: BackendStartupFailureInfo): void {
  backendStartupFailed = true;
  backendStartupFailureInfo = failure;
  (globalThis as typeof globalThis & { __backendStartupFailed?: boolean }).__backendStartupFailed = true;
}

const createWindow = ({ showOnReady = true }: { showOnReady?: boolean } = {}): void => {
  console.log('[HQBuddy] Creating main window...');
  rendererReadyForRuntimeStatus = false;
  const { x: windowX, y: windowY, width: windowWidth, height: windowHeight } = resolveInitialBounds();

  // Get app icon for development mode (Windows/Linux need icon in BrowserWindow)
  // In production, icons are set via forge.config.ts packagerConfig
  let devIcon: Electron.NativeImage | undefined;
  if (!app.isPackaged) {
    try {
      const iconPath = getDevelopmentDesktopIconPath();
      if (iconPath) {
        devIcon = nativeImage.createFromPath(iconPath);
        if (devIcon.isEmpty()) devIcon = undefined;
      }
    } catch {
      // Ignore icon loading errors in development
    }
  }

  // Create the browser window.
  mainWindow = new BrowserWindow({
    title: '华青智能助手',
    width: windowWidth,
    height: windowHeight,
    ...(windowX !== undefined && windowY !== undefined ? { x: windowX, y: windowY } : {}),
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    show: false, // Hide until CSS is loaded to prevent FOUC
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
    // Set icon for Windows/Linux in development mode
    ...(devIcon && process.platform !== 'darwin' ? { icon: devIcon } : {}),
    // Custom titlebar configuration / 自定义标题栏配置
    ...(process.platform === 'darwin'
      ? {
          titleBarStyle: 'hidden',
          // Align traffic-light vertical center with the titlebar button centers.
          // Titlebar is 45px; buttons are 36px flex-centered → button center y≈22.5.
          // Empirically y=13 places the traffic lights on the same horizontal line
          // as the sidebar / back / forward icons.
          // NOTE: requires a full app restart to take effect (BrowserWindow option).
          trafficLightPosition: { x: 10, y: 13 },
        }
      : { frame: false }),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      webviewTag: true, // 启用 webview 标签用于 HTML 预览 / Enable webview tag for HTML preview
    },
  });
  console.log(`[HQBuddy] Main window created (id=${mainWindow.id})`);

  scheduleStartupLogReport(mainWindow);

  mainWindow.webContents.once('did-finish-load', () => {
    rendererReadyForRuntimeStatus = true;
    const backendPort = (globalThis as typeof globalThis & { __backendPort?: number }).__backendPort;
    if (backendStartedOk && backendPort) {
      scheduleOpenCodeManagedAgentHealthAfterRendererReady(backendPort);
      scheduleManagedPythonAfterStartup();
    }
  });

  // Show window after content is ready to prevent FOUC (Flash of Unstyled Content)
  // Use 'ready-to-show' which fires when renderer has painted first frame,
  // combined with 'did-finish-load' as belt-and-suspenders approach.
  if (showOnReady) {
    const showWindow = () => {
      if (!mainWindow.isDestroyed() && !mainWindow.isVisible()) {
        console.log('[HQBuddy] Showing main window');
        mainWindow.show();
        mainWindow.focus();
      }
    };
    mainWindow.once('ready-to-show', () => {
      console.log('[HQBuddy] Window ready-to-show');
      showWindow();
    });
    // Belt-and-suspenders: also show on did-finish-load in case ready-to-show already fired
    mainWindow.webContents.once('did-finish-load', () => {
      console.log('[HQBuddy] Renderer did-finish-load');
      showWindow();
      scheduleBackendMigrations();
    });
    // Fallback: show window after 5s even if events don't fire (e.g. loadURL failure)
    setTimeout(showWindow, 5000);
  } else if (process.platform === 'darwin' && app.dock) {
    void app.dock.hide();
  }

  initMainAdapterWithWindow(mainWindow);
  bindMainWindowReferences(mainWindow);

  setupApplicationMenu();
  setupImageContextMenu(mainWindow);

  setupZoomForWindow(mainWindow);
  registerWindowMaximizeListeners(mainWindow);
  attachWindowBoundsPersistence(mainWindow, (bounds) => ProcessConfig.set('window.bounds', bounds));

  // Initialize auto-updater service (skip when disabled via env, e.g. E2E / CI)
  // 初始化自动更新服务（通过环境变量禁用时跳过，例如 E2E / CI 场景）
  const isCiRuntime = process.env.CI === 'true' || process.env.CI === '1' || process.env.GITHUB_ACTIONS === 'true';
  const disableAutoUpdater =
    process.env.AIONUI_DISABLE_AUTO_UPDATE === '1' || process.env.AIONUI_E2E_TEST === '1' || isCiRuntime;
  if (!disableAutoUpdater) {
    Promise.all([import('./process/services/autoUpdaterService'), import('./process/bridge/updateBridge')])
      .then(([{ autoUpdaterService }, { createAutoUpdateStatusBroadcast }]) => {
        // Create status broadcast callback that emits via ipcBridge (pure emitter, no window binding)
        const statusBroadcast = createAutoUpdateStatusBroadcast();
        autoUpdaterService.initialize(statusBroadcast);
        autoUpdaterService.setBeforeQuitAndInstall(async () => {
          await backendManager.stop();
        });
        // Check for updates after 3 seconds delay
        // 3秒后检查更新
        setTimeout(() => {
          void autoUpdaterService.checkForUpdates();
        }, 3000);
      })
      .catch((error) => {
        console.error('[App] Failed to initialize autoUpdaterService:', error);
      });
  } else {
    console.log('[HQBuddy] Auto-updater disabled via env/CI guard');
  }

  // Load the renderer: dev server URL in development, built HTML file in production
  const rendererUrl = process.env['ELECTRON_RENDERER_URL'];
  const fallbackFile = path.join(__dirname, '../renderer/index.html');

  if (!app.isPackaged && rendererUrl) {
    console.log(`[HQBuddy] Loading renderer URL: ${rendererUrl}`);
    mainWindow.loadURL(rendererUrl).catch((error) => {
      console.error('[HQBuddy] loadURL failed, falling back to file:', error.message || error);
      mainWindow.loadFile(fallbackFile).catch((e2) => {
        console.error('[HQBuddy] loadFile fallback also failed:', e2.message || e2);
      });
    });
  } else {
    console.log(`[HQBuddy] Loading renderer file: ${fallbackFile}`);
    mainWindow.loadFile(fallbackFile).catch((error) => {
      console.error('[HQBuddy] loadFile failed:', error.message || error);
    });
  }

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    console.error('[HQBuddy] did-fail-load:', { errorCode, errorDescription, validatedURL, isMainFrame });
  });

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error('[HQBuddy] render-process-gone:', details);

    // Reload the renderer to recover from the crash.
    // The isDestroyed() guard in adapter/main.ts prevents further sends
    // to the dead webContents while the reload is in progress.
    if (!mainWindow.isDestroyed()) {
      console.log('[HQBuddy] Attempting to recover from renderer crash by reloading...');

      if (!app.isPackaged && rendererUrl) {
        mainWindow.loadURL(rendererUrl).catch((error) => {
          console.error('[HQBuddy] Recovery loadURL failed:', error.message || error);
        });
      } else {
        mainWindow.loadFile(fallbackFile).catch((error) => {
          console.error('[HQBuddy] Recovery loadFile failed:', error.message || error);
        });
      }
    }
  });

  mainWindow.webContents.on('unresponsive', () => {
    console.warn('[HQBuddy] Renderer became unresponsive');
  });

  mainWindow.on('closed', () => {
    console.log('[HQBuddy] Main window closed');
  });

  // DevTools is no longer auto-opened at startup.
  // Use the DevTools toggle in Settings > System (dev mode only) to open it.

  // Listen to DevTools state changes and notify Renderer
  mainWindow.webContents.on('devtools-opened', () => {
    ipcBridge.application.devToolsStateChanged.emit({ isOpen: true });
  });

  mainWindow.webContents.on('devtools-closed', () => {
    ipcBridge.application.devToolsStateChanged.emit({ isOpen: false });
  });

  // 关闭拦截：当启用"关闭到托盘"时，隐藏窗口而非关闭
  // Close interception: hide window instead of closing when "close to tray" is enabled
  mainWindow.on('close', (event) => {
    if (mainWindow.isDestroyed()) return;
    if (getCloseToTrayEnabled() && !getIsQuitting()) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
};

const handleAppReady = async (): Promise<void> => {
  const t0 = performance.now();
  const mark = (label: string) => console.log(`[HQBuddy:ready] ${label} +${Math.round(performance.now() - t0)}ms`);
  mark('start');

  if (!app.isPackaged) {
    try {
      const { default: installExtension, REACT_DEVELOPER_TOOLS } = await import('electron-devtools-installer');
      await installExtension(REACT_DEVELOPER_TOOLS);
      console.log('[DevTools] React Developer Tools installed');
    } catch (e) {
      console.warn('[DevTools] Failed to install React DevTools:', e);
    }
  }

  // CLI mode: print app version and exit immediately (used by CI smoke tests)
  if (isVersionMode) {
    console.log(app.getVersion());
    app.exit(0);
    return;
  }

  // Set dock icon in development mode on macOS
  // In production, the icon is set via forge.config.ts packagerConfig.icon
  if (process.platform === 'darwin' && !app.isPackaged && app.dock) {
    try {
      const iconPath = path.join(process.cwd(), 'resources', 'app_dev.png');
      if (fs.existsSync(iconPath)) {
        const icon = nativeImage.createFromPath(iconPath);
        if (!icon.isEmpty()) {
          app.dock.setIcon(icon);
        }
      }
    } catch {
      // Ignore dock icon errors in development
    }
  }

  setSentryDeviceId();

  try {
    await initializeProcess();
    if (!isWebUIMode && !isResetPasswordMode) await startHTHWorkspacePreparation();
    if (!isWebUIMode && !isResetPasswordMode) {
      try {
        await browserControlService.start();
      } catch {
        console.warn('[BrowserControl] In-app browser agent control could not be started.');
      }
    }
    rendererInitialLanguage = ProcessConfig.getSync('language') ?? DEFAULT_INITIAL_LANGUAGE;
    mark('initializeProcess');
  } catch (error) {
    console.error('Failed to initialize process:', error);
    app.exit(1);
    return;
  }

  const debugBackendStartupFailure = resolveDebugBackendStartupFailure();
  if (debugBackendStartupFailure) {
    applyDebugBackendStartupFailure(debugBackendStartupFailure);
    mark(`debugBackendStartupFailure:${debugBackendStartupFailure.reason}`);
  } else {
    // Start aioncore only after initializeProcess(). initStorage may open
    // the legacy Electron SQLite catalog for a one-shot v26 migration and must
    // close it before the backend touches the same file.
    const backendStartup = await startBackendOrExit({
      startBackend: async () => {
        assertStartupArchitectureCompatible({
          arch: process.arch,
          isPackaged: app.isPackaged,
          platform: process.platform,
        });
        const { getDataPath } = await import('./process/utils/utils');
        const { getSystemDir } = await import('./process/utils/initStorage');
        const sysDir = getSystemDir();
        openCodeRuntimeDataPath = sysDir.workDir;
        addStartupManagedAcpToolBinsToPath(sysDir.workDir);
        await ensureUvReadyOnStartup({ dataPath: sysDir.workDir });
        return backendManager.start(
          getDataPath(),
          sysDir.logDir,
          {
            cacheDir: sysDir.cacheDir,
            workDir: sysDir.workDir,
            logDir: sysDir.logDir,
          },
          {
            allowPendingOnHealthTimeout: !(isWebUIMode || isResetPasswordMode),
            onHealthTimeout: async (error) => {
              markBackendStartupFailed(error);
              await captureBackendStartupFailure(error);
            },
            onPendingExit: async (error) => {
              markBackendStartupFailed(error);
              await captureBackendStartupFailure(error);
            },
            onReady: (backendPort) => {
              markBackendReady(backendPort, 'backendManager.lateReady');
            },
          },
          undefined,
          desktopCoreLaunchFlags
        );
      },
      onStarted: (backendPort) => {
        exposeBackendPort(backendPort);
        if (backendManager.status === 'running') {
          markBackendReady(backendPort, 'backendManager.start');
          return;
        }
        mark(`backendManager.start pending health (port=${backendPort})`);
      },
      captureFailure: async (error) => {
        markBackendStartupFailed(error);
        await captureBackendStartupFailure(error);
      },
      exitApp: (code) => app.exit(code),
      exitOnFailure: isWebUIMode || isResetPasswordMode,
      logError: console.error,
    });
    if (!backendStartup.ok) {
      if (isWebUIMode || isResetPasswordMode) {
        return;
      }
    }

    // One-shot WebUI admin credential migration. Must run after the backend is
    // up (__backendPort set) and before any mode branch below that might log the
    // user in. Swallows its own errors; the next boot retries.
    const bootBackendPort = (globalThis as typeof globalThis & { __backendPort?: number }).__backendPort;
    if (backendStartedOk && bootBackendPort) {
      await ensureAdminUserOnce(bootBackendPort);
    }
  }

  // One-shot backend migrations are deferred until after the renderer finishes
  // loading. Some migration steps (ConfigStorage.get, ipcBridge.listProviders)
  // route through the renderer via BroadcastChannel; running them here would
  // deadlock because the renderer does not exist yet. See scheduleBackendMigrations().

  try {
    initializeZoomFactor(await ProcessConfig.get('ui.zoomFactor'));
    mark('initializeZoomFactor');
  } catch (error) {
    console.error('[HQBuddy] Failed to restore zoom factor:', error);
    initializeZoomFactor(undefined);
  }

  try {
    loadSavedWindowBounds(await ProcessConfig.get('window.bounds'));
    mark('restoreWindowBounds');
  } catch (error) {
    console.error('[HQBuddy] Failed to restore window bounds:', error);
    loadSavedWindowBounds(undefined);
  }

  if (isResetPasswordMode) {
    // Handle password reset without creating window
    try {
      const { resetPasswordCLI, resolveResetPasswordUsername } = await import('./process/utils/resetPasswordCLI');
      const username = resolveResetPasswordUsername(process.argv);

      await resetPasswordCLI(username);

      app.quit();
    } catch {
      app.exit(1);
    }
  } else if (isWebUIMode) {
    const userConfigInfo = loadUserWebUIConfig();
    if (userConfigInfo.exists && userConfigInfo.path) {
      // Config file loaded from user directory
    }
    const resolvedPort = resolveWebUIPort(userConfigInfo.config, getSwitchValue);
    const allowRemote = resolveRemoteAccess(userConfigInfo.config, isRemoteMode);
    try {
      // Inside Electron (`AionUi --webui` or packaged `aionui-web` mode that
      // launches via the Electron shell), reuse the desktop app's data-dir so
      // that conversations / cron jobs created in any path show up everywhere.
      // Matches the desktop IPC path at line 493 above.
      const { getDataPath } = await import('./process/utils/utils');
      const { getSystemDir } = await import('./process/utils/initStorage');
      const sysDirWebUI = getSystemDir();
      // M6: Switch to @aionui/web-host
      const handle = await startWebHost({
        app: {
          version: app.getVersion(),
          isPackaged: app.isPackaged,
          resourcesPath: app.getAppPath(),
          // Same reason as dataDir below: webui.config.json must live next to
          // the DB under the CLI-safe symlink path, so every password-change
          // entry point (CLI --resetpass, settings-toggle IPC, browser login)
          // reads the same file.
          userDataPath: getDataPath(),
        },
        staticDir: path.join(__dirname, '../renderer'),
        port: resolvedPort,
        allowRemote,
        dataDir: getDataPath(),
        logDir: sysDirWebUI.logDir,
        // Expose the same AIONUI_{CACHE,WORK,LOG}_DIR env the desktop IPC path
        // passes at line 493, so /api/system/info reports the symlink workDir
        // instead of the path-with-spaces userData root.
        dirs: {
          cacheDir: sysDirWebUI.cacheDir,
          workDir: sysDirWebUI.workDir,
          logDir: sysDirWebUI.logDir,
        },
        backend: {
          kind: 'useExistingBackend',
          port: (() => {
            // Reuse the backend already spawned by backendManager.start() above.
            // Spawning a second backend here would race the first on SQLite.
            const port = (globalThis as typeof globalThis & { __backendPort?: number }).__backendPort;
            if (!port) {
              throw new Error('[WebUI] Cannot start: aioncore is not running (globalThis.__backendPort unset)');
            }
            return port;
          })(),
        },
      });
      console.log(`[WebUI] Headless server started (port=${handle.port}, backendPort=${handle.backendPort})`);
    } catch (err) {
      console.error(`[WebUI] Failed to start server on port ${resolvedPort}:`, err);
      app.exit(1);
      return;
    }

    // Keep the process alive in WebUI mode by preventing default quit behavior.
    // On Linux headless (systemd), Electron may attempt to quit when no windows exist.
    app.on('will-quit', (event) => {
      // Only prevent quit if this is an unexpected exit (server still running).
      // Explicit app.exit() calls bypass will-quit, so they are unaffected.
      if (!isExplicitQuit) {
        event.preventDefault();
        console.warn('[WebUI] Prevented unexpected quit — server is still running');
      }
    });
  } else {
    // 初始化关闭到托盘设置 / Initialize close-to-tray setting
    if (isE2ETestMode) {
      setCloseToTrayEnabled(false);
      destroyTray();
    } else {
      try {
        const savedCloseToTray = await readCloseToTraySetting();
        setCloseToTrayEnabled(savedCloseToTray);
        if (getCloseToTrayEnabled()) {
          createOrUpdateTray();
        }
      } catch {
        // Ignore storage read errors, default to false
      }
    }

    const showMainWindowOnReady = !(wasLaunchedAtLogin() && getCloseToTrayEnabled());

    createWindow({ showOnReady: showMainWindowOnReady });
    appReadyDone = true;
    mark('createWindow');

    // Initialize desktop pet (delayed to not block main window)
    if (DESKTOP_PET_FEATURE_ENABLED) {
      setTimeout(() => {
        void (async () => {
          try {
            const petEnabled = await ProcessConfig.get('pet.enabled');
            if (petEnabled === true) {
              // Read pet sub-settings before creating the pet so flags are honored
              // on the first createPetWindow() call (which is sync).
              const confirmEnabled = (await ProcessConfig.get('pet.confirmEnabled')) ?? true;
              const { createPetWindow, setPetConfirmEnabled } = await import('./process/pet/petManager');
              setPetConfirmEnabled(confirmEnabled);
              createPetWindow();
            }
          } catch (error) {
            console.error('[Pet] Failed to initialize:', error);
          }
        })();
      }, 3000);
    }

    // 读取语言设置并初始化主进程 i18n，然后刷新托盘菜单
    // Read language setting and initialize main process i18n, then refresh tray menu
    try {
      const savedLanguage = await ProcessConfig.get('language');
      await setInitialLanguage(savedLanguage);
      // After language is set, refresh tray menu if it exists
      await refreshTrayMenu();
    } catch (error) {
      console.error('[index] Failed to initialize i18n language:', error);
    }

    // 监听语言变更，刷新托盘菜单文案 / Listen for language changes to refresh tray menu labels
    onLanguageChanged(() => {
      void refreshTrayMenu();
    });

    if (!isE2ETestMode) {
      // 窗口创建后异步恢复 WebUI，不阻塞 UI / Restore WebUI async after window creation, non-blocking
      restoreDesktopWebUIFromPreferences().catch((error) => {
        console.error('[WebUI] Failed to auto-restore:', error);
      });
    }

    // Flush pending deep-link URL (received before window was ready)
    const pendingUrl = getPendingDeepLinkUrl();
    if (pendingUrl) {
      clearPendingDeepLinkUrl();
      mainWindow.webContents.once('did-finish-load', () => {
        handleDeepLinkUrl(pendingUrl);
      });
    }
  }
};

// ============ Protocol Registration ============
// Register aionui:// as the default protocol client
if (process.defaultApp) {
  // Dev mode: need to pass execPath explicitly
  app.setAsDefaultProtocolClient(PROTOCOL_SCHEME, process.execPath, [path.resolve(process.argv[1])]);
} else {
  app.setAsDefaultProtocolClient(PROTOCOL_SCHEME);
}

// macOS: handle aionui:// URLs via the open-url event
app.on('open-url', (event, url) => {
  event.preventDefault();
  handleDeepLinkUrl(url);
  if (isWebUIMode || isResetPasswordMode || !app.isReady()) {
    return;
  }
  // Focus existing window so user sees the result
  showOrCreateMainWindow({ mainWindow, createWindow });
});

// 监听 GPU 子进程崩溃，连续多次后下次启动自动关闭硬件加速（参见 ELECTRON-9A / ELECTRON-9D）。
installGpuCrashHandler();

// Register the backend startup flow only when this process owns the single
// instance lock. A lock-losing instance must NOT spawn a competing aioncore
// backend — doing so races the first instance's aioncore over the same data
// directory and produced the "local data repair failed" false alarm
// (Sentry 135525166). Gating here (rather than at the top-level second-instance
// block) keeps it after handleAppReady is declared.
if (shouldRegisterBackendStartup(gotTheLock)) {
  void app
    .whenReady()
    .then(handleAppReady)
    .catch((error) => {
      // App initialization failed
      console.error('[HQBuddy] App initialization failed:', error);
      app.quit();
    });
}

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on('window-all-closed', () => {
  // 当关闭到托盘启用时，不退出应用 / Don't quit when close-to-tray is enabled
  if (getCloseToTrayEnabled()) {
    return;
  }
  // In WebUI mode, don't quit when windows are closed since we're running a web server
  if (!isWebUIMode && process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  // On OS X it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open.
  // Skip if handleAppReady hasn't finished — it will create the window itself.
  if (!appReadyDone) return;
  if (!isWebUIMode && app.isReady()) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      // 从托盘恢复隐藏的窗口 / Restore hidden window from tray
      showAndFocusMainWindow(mainWindow);
      if (process.platform === 'darwin' && app.dock) {
        void app.dock.show();
      }
    } else {
      createWindow();
    }
  }
});

installQuitCleanup({
  onBeforeQuit: (handler) => app.on('before-quit', (event) => handler(event)),
  quitApp: () => app.quit(),
  setIsQuitting,
  markExplicitQuit: () => {
    isExplicitQuit = true;
  },
  destroyTray,
  disposeCronResumeListener: () => {
    disposeCronResumeListener?.();
    disposeCronResumeListener = null;
  },
  stopWebUI: suspendDesktopWebUI,
  // Stop aioncore subprocess — backend shutdown kills all agent children
  // transitively (no separate frontend workerTaskManager remains).
  stopBackend: async () => {
    try {
      await backendManager.stop();
    } finally {
      await browserControlService.close();
    }
  },
  destroyPetWindow: async () => {
    const { destroyPetWindow } = await import('./process/pet/petManager');
    destroyPetWindow();
  },
  logInfo: console.log,
  logWarn: console.warn,
  logError: console.error,
});

app.on('will-quit', () => {
  console.log('[HQBuddy] will-quit — all cleanup should be complete');
});

app.on('quit', (_event, exitCode) => {
  console.log(`[HQBuddy] quit (exitCode=${exitCode})`);
});

// In this file you can include the rest of your app's specific main process
// code. You can also put them in separate files and import them here.
