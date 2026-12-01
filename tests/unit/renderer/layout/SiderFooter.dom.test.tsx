/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HTHQuotaSummary } from '@/common/types/hth';
import SiderFooter from '@renderer/components/layout/Sider/SiderFooter';

const ipcMocks = vi.hoisted(() => ({
  quotaSummaryInvoke: vi.fn(),
  refreshQuotaSummaryInvoke: vi.fn(),
  showQuotaPromptIfSummaryExhausted: vi.fn(),
  turnCompletedHandler: undefined as undefined | (() => void),
  turnCompletedUnsubscribe: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/common', () => {
  const hth = {
    quotaSummary: {
      invoke: ipcMocks.quotaSummaryInvoke,
    },
    refreshQuotaSummary: {
      invoke: ipcMocks.refreshQuotaSummaryInvoke,
    },
  };

  return {
    ipcBridge: {
      hth,
      conversation: {
        turnCompleted: {
          on: (handler: () => void) => {
            ipcMocks.turnCompletedHandler = handler;
            return ipcMocks.turnCompletedUnsubscribe;
          },
        },
      },
    },
  };
});

vi.mock('@renderer/pages/conversation/platforms/quotaErrorPrompt', () => ({
  showQuotaPromptIfSummaryExhausted: ipcMocks.showQuotaPromptIfSummaryExhausted,
}));

const siderTooltipProps = {
  disabled: true,
};

function quotaSummary(totalAvailable: number): HTHQuotaSummary {
  return {
    wallet: { remain_quota: totalAvailable, used_quota: 0 },
    subscriptions: [],
    total_available: totalAvailable,
    total_available_display: totalAvailable.toFixed(2),
    refreshed_at: 1800000000,
  };
}

function renderFooter() {
  return render(
    <SiderFooter
      isMobile={false}
      isSettings={false}
      collapsed={false}
      theme='light'
      siderTooltipProps={siderTooltipProps}
      onSettingsClick={vi.fn()}
      onThemeToggle={vi.fn()}
    />
  );
}

describe('SiderFooter quota refresh', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    ipcMocks.turnCompletedHandler = undefined;
    ipcMocks.showQuotaPromptIfSummaryExhausted.mockResolvedValue(false);
    ipcMocks.quotaSummaryInvoke.mockResolvedValue(null);
    ipcMocks.refreshQuotaSummaryInvoke.mockResolvedValue(quotaSummary(100));
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('displays the refreshed model quota after a conversation turn completes', async () => {
    renderFooter();
    expect(await screen.findByText('100.00')).toBeInTheDocument();
    const updatedSummary = quotaSummary(90);
    ipcMocks.refreshQuotaSummaryInvoke.mockResolvedValueOnce(updatedSummary);

    await act(async () => ipcMocks.turnCompletedHandler?.());

    expect(await screen.findByText('90.00')).toBeInTheDocument();
    expect(ipcMocks.showQuotaPromptIfSummaryExhausted).toHaveBeenCalledWith(updatedSummary, expect.any(Function));
  });

  it('displays the refreshed balance after clicking the quota refresh button', async () => {
    renderFooter();
    expect(await screen.findByText('100.00')).toBeInTheDocument();
    ipcMocks.refreshQuotaSummaryInvoke.mockResolvedValueOnce(quotaSummary(80));

    fireEvent.click(screen.getByRole('button', { name: 'common.refresh' }));

    expect(await screen.findByText('80.00')).toBeInTheDocument();
    expect(ipcMocks.refreshQuotaSummaryInvoke).toHaveBeenCalledTimes(2);
  });

  it('keeps the previous balance after a failed refresh and allows retrying', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    renderFooter();
    expect(await screen.findByText('100.00')).toBeInTheDocument();
    ipcMocks.refreshQuotaSummaryInvoke.mockRejectedValueOnce(new Error('Quota unavailable'));

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'common.refresh' })));
    expect(screen.getByText('100.00')).toBeInTheDocument();
    ipcMocks.refreshQuotaSummaryInvoke.mockResolvedValueOnce(quotaSummary(70));
    fireEvent.click(screen.getByRole('button', { name: 'common.refresh' }));

    expect(await screen.findByText('70.00')).toBeInTheDocument();
  });

  it('ignores an initial cached balance that arrives after a fresh balance', async () => {
    let finishCachedRead!: (summary: HTHQuotaSummary) => void;
    ipcMocks.quotaSummaryInvoke.mockReturnValueOnce(
      new Promise<HTHQuotaSummary>((resolve) => {
        finishCachedRead = resolve;
      })
    );
    renderFooter();
    expect(await screen.findByText('100.00')).toBeInTheDocument();

    await act(async () => finishCachedRead(quotaSummary(200)));

    expect(screen.getByText('100.00')).toBeInTheDocument();
    expect(screen.queryByText('200.00')).not.toBeInTheDocument();
  });

  it('keeps the newest refresh result when earlier requests finish later', async () => {
    let finishEarlierRefresh!: (summary: HTHQuotaSummary) => void;
    renderFooter();
    expect(await screen.findByText('100.00')).toBeInTheDocument();
    ipcMocks.refreshQuotaSummaryInvoke
      .mockReturnValueOnce(
        new Promise<HTHQuotaSummary>((resolve) => {
          finishEarlierRefresh = resolve;
        })
      )
      .mockResolvedValueOnce(quotaSummary(60));

    await act(async () => {
      ipcMocks.turnCompletedHandler?.();
      ipcMocks.turnCompletedHandler?.();
    });
    expect(await screen.findByText('60.00')).toBeInTheDocument();
    await act(async () => finishEarlierRefresh(quotaSummary(90)));

    expect(screen.getByText('60.00')).toBeInTheDocument();
  });

  it('shows only the remaining model quota line in the expanded footer', async () => {
    renderFooter();

    expect(await screen.findByText('common.totalAvailableQuota')).toBeInTheDocument();
    expect(screen.queryByText('common.walletQuota')).not.toBeInTheDocument();
    expect(screen.queryByText('common.enterpriseSubscriptionQuota')).not.toBeInTheDocument();
    expect(screen.queryByText('common.personalSubscriptionQuota')).not.toBeInTheDocument();
  });
});
