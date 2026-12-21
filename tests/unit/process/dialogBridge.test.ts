/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShowOpenOptions } from '@/common/adapter/ipcBridge';
import { initDialogBridge } from '@process/bridge/dialogBridge';

const mocks = vi.hoisted(() => ({
  provider: vi.fn(),
  focusedWindow: vi.fn(),
  allWindows: vi.fn(),
  showOpenDialog: vi.fn(),
}));

vi.mock('@/common', () => ({
  ipcBridge: { dialog: { showOpen: { provider: mocks.provider } } },
}));
vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: mocks.focusedWindow, getAllWindows: mocks.allWindows },
  dialog: { showOpenDialog: mocks.showOpenDialog },
}));

describe('native file selection bridge', () => {
  let showOpen: (options: ShowOpenOptions) => Promise<string[]>;
  const options: ShowOpenOptions = {
    defaultPath: 'F:\\skills',
    properties: ['openFile'],
    filters: [{ name: 'ZIP archives', extensions: ['zip'] }],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.focusedWindow.mockReturnValue(undefined);
    mocks.allWindows.mockReturnValue([]);
    mocks.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: ['F:\\skills\\sample.zip'] });
    initDialogBridge();
    showOpen = mocks.provider.mock.calls[0][0];
  });

  it.each([true, false])('selects a ZIP with its file filter when a focused parent exists: %s', async (hasParent) => {
    const parent = { id: 1 };
    if (hasParent) mocks.focusedWindow.mockReturnValue(parent);

    await expect(showOpen(options)).resolves.toEqual(['F:\\skills\\sample.zip']);
    expect(mocks.showOpenDialog).toHaveBeenCalledExactlyOnceWith(...(hasParent ? [parent, options] : [options]));
  });

  it('returns no paths when selection is cancelled and uses the first available window as parent', async () => {
    const parent = { id: 2 };
    mocks.allWindows.mockReturnValue([parent]);
    mocks.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] });

    await expect(showOpen(options)).resolves.toEqual([]);
    expect(mocks.showOpenDialog).toHaveBeenCalledExactlyOnceWith(parent, options);
  });
});
