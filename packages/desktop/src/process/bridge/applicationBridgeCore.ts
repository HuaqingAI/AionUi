/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Platform-agnostic application bridge handlers.
 * Safe to use in both Electron and WebUI server mode.
 * Electron-only handlers (restart, devtools, zoom, CDP) remain in applicationBridge.ts.
 */
import os from 'os';
import path from 'path';
import { ipcBridge } from '@/common';
import { createSkillFileService } from '@process/services/skills';
import { getSystemDir, ProcessEnv } from '@process/utils/initStorage';
import { copyDirectoryRecursively, getConfigPath, getDataPath, resolveCliSafePath } from '@process/utils';
import { BackendHttpError, isBackendHttpError } from '@/common/adapter/httpBridge';
import type { SkillImportResult, SkillMarketResult, SkillMutationResult } from '@/common/types/agent/skillMarket';
import type { CoreRequestContext } from '@process/services/hth/coreIdentityService';
import { createSkillMarketService, SkillMarketError, toSkillMarketError } from '@process/services/skills/market';

/** Register desktop marketplace providers against the existing, account-bound Core transport. */
export function initSkillMarketBridge(options: {
  dataDir: string;
  captureContext: () => Promise<CoreRequestContext>;
}): void {
  const service = createSkillMarketService({
    dataDir: options.dataDir,
    captureContext: async () => {
      let bound: CoreRequestContext;
      try {
        bound = await options.captureContext();
      } catch {
        throw new SkillMarketError('SKILL_MARKET_BACKEND_UNAVAILABLE', undefined, true);
      }
      const assertCurrent = () => {
        try {
          bound.assertCurrent();
        } catch {
          throw new SkillMarketError('SKILL_MARKET_IDENTITY_CHANGED');
        }
      };
      return {
        scope: bound.scope,
        generation: bound.generation,
        assertCurrent,
        request: async <T>(method: 'GET' | 'POST' | 'DELETE', apiPath: string, body?: unknown): Promise<T> => {
          assertCurrent();
          let response: Response;
          try {
            response = await bound.fetch(apiPath, {
              method,
              headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
              body: body === undefined ? undefined : JSON.stringify(body),
              signal: AbortSignal.timeout(60_000),
            });
          } catch {
            assertCurrent();
            throw new SkillMarketError('SKILL_MARKET_BACKEND_UNAVAILABLE', undefined, true);
          }
          assertCurrent();
          const raw: unknown = response.headers.get('content-type')?.includes('application/json')
            ? await response.json()
            : undefined;
          if (!response.ok || (raw && typeof raw === 'object' && 'success' in raw && raw.success === false)) {
            throw new BackendHttpError({ method, path: apiPath, status: response.status, body: raw });
          }
          if (raw && typeof raw === 'object' && 'data' in raw) return raw.data as T;
          return raw as T;
        },
      };
    },
  });
  const respond = async <T>(action: () => Promise<T>): Promise<SkillMarketResult<T>> => {
    try {
      return { success: true, data: await action() };
    } catch (error) {
      const safe = toSkillMarketError(error);
      return { success: false, error: { code: safe.code, retryable: safe.retryable, details: safe.details } };
    }
  };
  const mutate = async <T>(action: () => Promise<T>): Promise<SkillMutationResult<T>> => {
    try {
      return { success: true, data: await action() };
    } catch (error) {
      return {
        success: false,
        error: isBackendHttpError(error)
          ? { code: error.code || 'SKILL_IMPORT_FAILED', status: error.status, details: error.details }
          : { code: error instanceof SkillMarketError ? error.code : 'SKILL_IMPORT_FAILED', status: 500 },
      };
    }
  };
  ipcBridge.skillMarket.capabilities.provider(() => ({
    success: true,
    data: { supported: true, installSupported: true },
  }));
  ipcBridge.skillMarket.categories.provider(() => respond(() => service.categories()));
  ipcBridge.skillMarket.list.provider((request) => respond(() => service.list(request)));
  ipcBridge.skillMarket.detail.provider((request) => respond(() => service.detail(request)));
  ipcBridge.skillMarket.files.provider((request) => respond(() => service.files(request)));
  ipcBridge.skillMarket.file.provider((request) => respond(() => service.file(request)));
  ipcBridge.skillMarket.versions.provider((request) => respond(() => service.versions(request)));
  ipcBridge.skillMarket.evaluation.provider((request) => respond(() => service.evaluation(request)));
  ipcBridge.skillMarket.install.provider((request) => respond(() => service.install(request)));
  ipcBridge.skillMarket.status.provider((request) => respond(() => service.status(request)));
  ipcBridge.skillMarket.active.provider(() => respond(() => service.active()));
  ipcBridge.skillMarket.recover.provider((request) => respond(() => service.recover(request)));
  ipcBridge.skillMarket.localMetadata.provider(() => respond(() => service.localMetadata()));
  ipcBridge.skillMutations.import.provider((request) =>
    mutate(() =>
      service.withSkillMutation(async (context) => {
        if (!request || typeof request.skill_path !== 'string' || !path.isAbsolute(request.skill_path)) {
          throw new SkillMarketError('SKILL_MARKET_INVALID_REQUEST');
        }
        const result = await context.request<SkillImportResult>('POST', '/api/skills/import', request);
        for (const name of result.skill_names ?? [result.skill_name]) {
          if (name) await service.invalidateLocalSkill(name, context);
        }
        return result;
      })
    )
  );
  ipcBridge.skillMutations.delete.provider((request) =>
    mutate(() =>
      service.withSkillMutation(async (context) => {
        if (
          !request ||
          typeof request.skill_name !== 'string' ||
          !request.skill_name ||
          /[\\/]/.test(request.skill_name) ||
          [...request.skill_name].some((character) => character.charCodeAt(0) < 32)
        ) {
          throw new SkillMarketError('SKILL_MARKET_INVALID_REQUEST');
        }
        await context.request('DELETE', `/api/skills/${encodeURIComponent(request.skill_name)}`);
        await service.invalidateLocalSkill(request.skill_name, context);
      })
    )
  );
}

export function initApplicationBridgeCore(): void {
  const skillFiles = createSkillFileService();
  ipcBridge.fs.listSkillFiles.provider(({ skill_location }) => skillFiles.list(skill_location));
  ipcBridge.fs.readSkillFile.provider(({ skill_location, relative_path }) =>
    skillFiles.read(skill_location, relative_path)
  );

  // application.systemInfo is served by the backend via HTTP; updateSystemInfo
  // and getPath below remain buildProvider (true IPC) because they need
  // main-process-only APIs (copyDirectoryRecursively, os.homedir()).
  ipcBridge.application.updateSystemInfo.provider(async ({ cacheDir, workDir, logDir }) => {
    const oldDir = getSystemDir();
    const safeCacheDir = resolveCliSafePath(cacheDir, getConfigPath());
    const safeWorkDir = resolveCliSafePath(workDir, getDataPath());
    const safeLogDir = logDir ? resolveCliSafePath(logDir, oldDir.logDir) : oldDir.logDir;

    if (oldDir.cacheDir !== safeCacheDir) {
      await copyDirectoryRecursively(oldDir.cacheDir, safeCacheDir);
    }
    await ProcessEnv.set('aionui.dir', { cacheDir: safeCacheDir, workDir: safeWorkDir, logDir: safeLogDir });
  });

  ipcBridge.application.getPath.provider(({ name }) => {
    // Resolve common paths without Electron
    const home = os.homedir();
    const map: Record<string, string> = {
      home,
      desktop: path.join(home, 'Desktop'),
      downloads: path.join(home, 'Downloads'),
    };
    return Promise.resolve(map[name] ?? home);
  });
}
