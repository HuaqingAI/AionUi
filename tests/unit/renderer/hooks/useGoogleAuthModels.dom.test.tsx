/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { SWRConfig } from 'swr';

const { getClientBusinessSettingMock, googleAuthStatusMock, googleSubscriptionStatusMock } = vi.hoisted(() => ({
  getClientBusinessSettingMock: vi.fn(),
  googleAuthStatusMock: vi.fn(),
  googleSubscriptionStatusMock: vi.fn(),
}));

vi.mock('@/renderer/services/clientBusinessSettings', () => ({
  getClientBusinessSetting: getClientBusinessSettingMock,
}));

vi.mock('@/common', () => ({
  ipcBridge: {
    googleAuth: {
      status: {
        invoke: googleAuthStatusMock,
      },
    },
    google: {
      subscriptionStatus: {
        invoke: googleSubscriptionStatusMock,
      },
    },
  },
}));

import { useGoogleAuthModels } from '@/renderer/hooks/agent/useGoogleAuthModels';

const createWrapper = () => {
  const cache = new Map<string, { data: unknown }>([
    ['google.auth.status', { data: true }],
    ['google.subscription.status', { data: { isSubscriber: true, tier: 'pro', lastChecked: 123 } }],
  ]);
  return ({ children }: { children: React.ReactNode }) => (
    <SWRConfig value={{ provider: () => cache }}>{children}</SWRConfig>
  );
};

const desktopAPI = window.electronAPI;

describe('useGoogleAuthModels', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getClientBusinessSettingMock.mockResolvedValue({ proxy: 'http://proxy.local' });
    googleAuthStatusMock.mockResolvedValue({ success: true });
    googleSubscriptionStatusMock.mockResolvedValue({
      isSubscriber: true,
      tier: 'pro',
      lastChecked: 123,
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it.each([
    { platform: 'desktop', electronAPI: desktopAPI },
    { platform: 'WebUI', electronAPI: undefined },
  ])('keeps Google CLI unauthorized on $platform despite cached authentication', async (host) => {
    vi.stubGlobal('electronAPI', host.electronAPI);
    const { result } = renderHook(() => useGoogleAuthModels(), { wrapper: createWrapper() });

    await act(async () => {});

    expect(googleAuthStatusMock).not.toHaveBeenCalled();
    expect(googleSubscriptionStatusMock).not.toHaveBeenCalled();
    expect(result.current).toEqual({ isGoogleAuth: false, subscriptionStatus: undefined });
  });
});
