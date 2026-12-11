/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type { BrowserWindow } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { handlers, setContextMenu, popUpContextMenu, activeCount, getRunningCount, stopAll, getUserConversations } =
  vi.hoisted(() => ({
    handlers: new Map<string, () => void>(),
    setContextMenu: vi.fn(),
    popUpContextMenu: vi.fn(),
    activeCount: vi.fn<() => Promise<{ count: number }>>(),
    getRunningCount: vi.fn<() => Promise<{ success: boolean; count: number }>>(),
    stopAll: vi.fn<() => Promise<{ success: boolean; count: number }>>(),
    getUserConversations: vi.fn<() => Promise<{ items: Array<{ id: string; name: string }> }>>(),
  }));

vi.mock('@/common/electronSafe', () => ({
  electronApp: { isPackaged: false, dock: { show: vi.fn(), hide: vi.fn() } },
  electronMenu: { buildFromTemplate: vi.fn((template: unknown[]) => template) },
  electronNativeImage: { createFromPath: () => ({ resize: () => ({}) }) },
  electronTray: class {
    setToolTip = vi.fn();
    setContextMenu = setContextMenu;
    popUpContextMenu = popUpContextMenu;
    destroy = vi.fn();
    on(event: string, handler: () => void) {
      handlers.set(event, handler);
    }
  },
}));
vi.mock('@/common', () => ({
  ipcBridge: {
    database: { getUserConversations: { invoke: getUserConversations } },
    conversation: { activeCount: { invoke: activeCount } },
    task: { getRunningCount: { invoke: getRunningCount }, stopAll: { invoke: stopAll } },
  },
}));
vi.mock('@process/services/i18n', () => ({ default: { t: (key: string) => key } }));
vi.mock('@/common/config/constants', () => ({ DESKTOP_PET_FEATURE_ENABLED: false }));

import { createOrUpdateTray, destroyTray, refreshTrayMenu, setTrayMainWindow } from '@/process/utils/tray';

const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;

const mainWindow = {
  isDestroyed: vi.fn(() => false),
  isMinimized: vi.fn(() => false),
  restore: vi.fn(),
  show: vi.fn(),
  focus: vi.fn(),
  hide: vi.fn(),
  webContents: { send: vi.fn() },
};

describe('tray window controls and task counts', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    activeCount.mockReset().mockResolvedValue({ count: 1 });
    getRunningCount.mockReset().mockResolvedValue({ success: true, count: 0 });
    stopAll.mockReset().mockResolvedValue({ success: true, count: 1 });
    getUserConversations.mockReset().mockResolvedValue({ items: [] });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    handlers.clear();
    mainWindow.isDestroyed.mockReturnValue(false);
    mainWindow.isMinimized.mockReturnValue(false);
    setTrayMainWindow(mainWindow as unknown as BrowserWindow);
    createOrUpdateTray();
    await vi.advanceTimersByTimeAsync(0);
  });

  afterEach(() => {
    destroyTray();
    Object.defineProperty(process, 'platform', platformDescriptor);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('shows and focuses the window on double click', () => {
    handlers.get('double-click')!();

    expect(mainWindow.show).toHaveBeenCalledOnce();
    expect(mainWindow.focus).toHaveBeenCalledOnce();
    expect(mainWindow.hide).not.toHaveBeenCalled();
  });

  it('restores a minimized window before showing it', () => {
    mainWindow.isMinimized.mockReturnValue(true);
    handlers.get('double-click')!();

    expect(mainWindow.restore).toHaveBeenCalledOnce();
    expect(mainWindow.show).toHaveBeenCalledOnce();
    expect(mainWindow.restore.mock.invocationCallOrder[0]).toBeLessThan(mainWindow.show.mock.invocationCallOrder[0]);
  });

  it('ignores double clicks when the main window has been destroyed', () => {
    mainWindow.isDestroyed.mockReturnValue(true);
    handlers.get('double-click')!();

    expect(mainWindow.show).not.toHaveBeenCalled();
    expect(mainWindow.focus).not.toHaveBeenCalled();
  });

  it('refreshes task counts on right click without changing window visibility', async () => {
    getRunningCount.mockResolvedValue({ success: true, count: 1 });
    handlers.get('right-click')!();

    await vi.advanceTimersByTimeAsync(0);
    expect(popUpContextMenu.mock.lastCall?.[0]).toContainEqual({
      label: 'common.tray.runningTasks: 1',
      enabled: false,
    });
    expect(mainWindow.show).not.toHaveBeenCalled();
    expect(mainWindow.hide).not.toHaveBeenCalled();
  });

  it('only fetches task counts when the Windows tray menu is opened', async () => {
    await refreshTrayMenu();
    await vi.advanceTimersByTimeAsync(60000);

    expect(getRunningCount).not.toHaveBeenCalled();
    expect(setContextMenu).not.toHaveBeenCalled();
    expect(popUpContextMenu).not.toHaveBeenCalled();
  });

  it('shows completed tasks as zero even while the old runtime count remains one', async () => {
    handlers.get('right-click')!();
    await vi.advanceTimersByTimeAsync(0);
    expect(popUpContextMenu.mock.lastCall?.[0]).toContainEqual({
      label: 'common.tray.runningTasks: 0',
      enabled: false,
    });

    getRunningCount.mockResolvedValue({ success: true, count: 1 });
    handlers.get('right-click')!();
    await vi.advanceTimersByTimeAsync(0);
    expect(popUpContextMenu.mock.lastCall?.[0]).toContainEqual({
      label: 'common.tray.runningTasks: 1',
      enabled: false,
    });

    getRunningCount.mockResolvedValue({ success: true, count: 0 });
    handlers.get('right-click')!();
    await vi.advanceTimersByTimeAsync(0);
    expect(popUpContextMenu.mock.lastCall?.[0]).toContainEqual({
      label: 'common.tray.runningTasks: 0',
      enabled: false,
    });
    expect(activeCount).not.toHaveBeenCalled();
  });

  it('opens with the last count on backend failure and recovers on the next right click', async () => {
    getRunningCount
      .mockResolvedValueOnce({ success: true, count: 1 })
      .mockRejectedValueOnce(new Error('Backend unavailable'));
    handlers.get('right-click')!();
    await vi.advanceTimersByTimeAsync(0);
    popUpContextMenu.mockClear();

    handlers.get('right-click')!();
    await vi.advanceTimersByTimeAsync(0);
    expect(popUpContextMenu).toHaveBeenCalledOnce();
    expect(popUpContextMenu.mock.lastCall?.[0]).toContainEqual({
      label: 'common.tray.runningTasks: 1',
      enabled: false,
    });

    handlers.get('right-click')!();
    await vi.advanceTimersByTimeAsync(0);
    expect(popUpContextMenu.mock.lastCall?.[0]).toContainEqual({
      label: 'common.tray.runningTasks: 0',
      enabled: false,
    });
  });

  it('waits for fresh counts and coalesces right clicks until the menu is ready', async () => {
    let resolveCount!: (value: { success: boolean; count: number }) => void;
    let resolveConversations!: (value: { items: Array<{ id: string; name: string }> }) => void;
    getRunningCount.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCount = resolve;
        })
    );
    getUserConversations.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveConversations = resolve;
        })
    );

    handlers.get('right-click')!();
    handlers.get('right-click')!();
    await vi.advanceTimersByTimeAsync(0);
    expect(popUpContextMenu).not.toHaveBeenCalled();

    resolveCount({ success: true, count: 1 });
    await vi.advanceTimersByTimeAsync(0);
    handlers.get('right-click')!();
    await vi.advanceTimersByTimeAsync(0);
    expect(getRunningCount).toHaveBeenCalledOnce();

    resolveConversations({ items: [] });
    await vi.advanceTimersByTimeAsync(0);
    expect(popUpContextMenu).toHaveBeenCalledOnce();
    expect(popUpContextMenu.mock.lastCall?.[0]).toContainEqual({
      label: 'common.tray.runningTasks: 1',
      enabled: false,
    });
  });

  it('does not open an old menu or overwrite the count after recreating the tray', async () => {
    let resolveCount!: (value: { success: boolean; count: number }) => void;
    getRunningCount.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCount = resolve;
        })
    );
    handlers.get('right-click')!();
    await vi.advanceTimersByTimeAsync(0);
    destroyTray();
    createOrUpdateTray();
    getRunningCount.mockResolvedValueOnce({ success: true, count: 1 });
    handlers.get('right-click')!();
    await vi.advanceTimersByTimeAsync(0);

    resolveCount({ success: true, count: 9 });
    await vi.advanceTimersByTimeAsync(0);
    expect(popUpContextMenu).toHaveBeenCalledOnce();
    expect(popUpContextMenu.mock.lastCall?.[0]).toContainEqual({
      label: 'common.tray.runningTasks: 1',
      enabled: false,
    });

    getRunningCount.mockRejectedValueOnce(new Error('Backend unavailable'));
    handlers.get('right-click')!();
    await vi.advanceTimersByTimeAsync(0);
    expect(popUpContextMenu.mock.lastCall?.[0]).toContainEqual({
      label: 'common.tray.runningTasks: 1',
      enabled: false,
    });
  });

  it('pauses tasks directly without showing the window or forwarding a renderer event', async () => {
    handlers.get('right-click')!();
    await vi.advanceTimersByTimeAsync(0);
    const menu = popUpContextMenu.mock.lastCall?.[0] as Array<{ label?: string; click?: () => void }>;
    menu.find((item) => item.label === 'common.tray.pauseAll')!.click!();
    await vi.advanceTimersByTimeAsync(0);

    expect(stopAll).toHaveBeenCalledOnce();
    expect(mainWindow.webContents.send).not.toHaveBeenCalled();
    expect(mainWindow.show).not.toHaveBeenCalled();
  });

  it('coalesces repeated pause clicks until the stop operation completes', async () => {
    let resolveStop!: (value: { success: boolean; count: number }) => void;
    stopAll.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStop = resolve;
        })
    );
    handlers.get('right-click')!();
    await vi.advanceTimersByTimeAsync(0);
    const menu = popUpContextMenu.mock.lastCall?.[0] as Array<{ label?: string; click?: () => void }>;
    const pauseAll = menu.find((item) => item.label === 'common.tray.pauseAll')!.click!;
    pauseAll();
    pauseAll();
    expect(stopAll).toHaveBeenCalledOnce();

    resolveStop({ success: true, count: 1 });
    await vi.advanceTimersByTimeAsync(0);
    pauseAll();
    await vi.advanceTimersByTimeAsync(0);
    expect(stopAll).toHaveBeenCalledTimes(2);
  });

  it.each(['rejected request', 'partial failure'])('allows pause retry after a %s', async (failure) => {
    if (failure === 'rejected request') {
      stopAll.mockRejectedValueOnce(new Error('Backend unavailable'));
    } else {
      stopAll.mockResolvedValueOnce({ success: false, count: 0 });
    }
    handlers.get('right-click')!();
    await vi.advanceTimersByTimeAsync(0);
    const menu = popUpContextMenu.mock.lastCall?.[0] as Array<{ label?: string; click?: () => void }>;
    const pauseAll = menu.find((item) => item.label === 'common.tray.pauseAll')!.click!;
    pauseAll();
    await vi.advanceTimersByTimeAsync(0);
    pauseAll();
    await vi.advanceTimersByTimeAsync(0);

    expect(stopAll).toHaveBeenCalledTimes(2);
    expect(failure === 'rejected request' ? console.error : console.warn).toHaveBeenCalledOnce();
  });

  it('keeps the native context menu on Linux', async () => {
    destroyTray();
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    createOrUpdateTray();
    await vi.advanceTimersByTimeAsync(0);
    expect(setContextMenu).toHaveBeenCalledOnce();

    getRunningCount.mockResolvedValue({ success: true, count: 1 });
    handlers.get('right-click')!();
    await vi.advanceTimersByTimeAsync(0);
    expect(setContextMenu.mock.lastCall?.[0]).toContainEqual({
      label: 'common.tray.runningTasks: 1',
      enabled: false,
    });
    expect(popUpContextMenu).not.toHaveBeenCalled();
  });
});
