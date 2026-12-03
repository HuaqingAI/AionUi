/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import useFontScale, { FONT_SCALE_DEFAULT } from '@/renderer/hooks/ui/font/useFontScale';

const zoom = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));

vi.mock('@/common', () => ({
  ipcBridge: {
    application: {
      getZoomFactor: { invoke: zoom.get },
      setZoomFactor: { invoke: zoom.set },
    },
  },
}));

const desktopAPI = window.electronAPI;

describe('platform-specific window scaling', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('electronAPI', desktopAPI);
    zoom.get.mockResolvedValue(1.1);
    zoom.set.mockResolvedValue(0.85);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('does not request desktop window zoom when starting in a browser', async () => {
    vi.stubGlobal('electronAPI', undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    zoom.get.mockRejectedValue(new Error('Desktop operation is not supported in the browser'));

    renderHook(() => useFontScale());
    await act(async () => {});

    expect(zoom.get).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it('leaves window scaling unchanged without desktop support', async () => {
    vi.stubGlobal('electronAPI', undefined);
    const { result } = renderHook(() => useFontScale());

    await act(async () => result.current[1](1.2));

    expect(zoom.set).not.toHaveBeenCalled();
    expect(result.current[0]).toBe(FONT_SCALE_DEFAULT);
  });

  it('reads desktop zoom and applies the confirmed factor after clamping a change', async () => {
    const { result } = renderHook(() => useFontScale());
    await waitFor(() => expect(result.current[0]).toBe(1.1));

    await act(async () => result.current[1](0.5));

    expect(zoom.set).toHaveBeenCalledWith({ factor: 0.8 });
    expect(result.current[0]).toBe(0.85);
  });

  it('reports an actual desktop zoom read failure while retaining the default', async () => {
    const failure = new Error('Window unavailable');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    zoom.get.mockRejectedValue(failure);
    const { result } = renderHook(() => useFontScale());

    await waitFor(() => expect(error).toHaveBeenCalledWith('Failed to fetch zoom factor:', failure));

    expect(result.current[0]).toBe(FONT_SCALE_DEFAULT);
  });
});
