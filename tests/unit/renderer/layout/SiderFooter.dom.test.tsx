/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { Message } from '@arco-design/web-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HTHQuotaSummary } from '@/common/types/hth';
import SiderFooter from '@renderer/components/layout/Sider/SiderFooter';

const ipcMocks = vi.hoisted(() => ({
  quotaSummaryInvoke: vi.fn(),
  refreshQuotaSummaryInvoke: vi.fn(),
  checkinStatusInvoke: vi.fn(),
  checkinInvoke: vi.fn(),
  authStatusInvoke: vi.fn(),
  openExternalUrl: vi.fn(),
  isDesktop: true,
  showQuotaPromptIfSummaryExhausted: vi.fn(),
  turnCompletedHandler: undefined as undefined | (() => void),
  turnCompletedUnsubscribe: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en-US' } }),
}));

vi.mock('@renderer/utils/platform', () => ({
  openExternalUrl: ipcMocks.openExternalUrl,
  isElectronDesktop: () => ipcMocks.isDesktop,
}));

vi.mock('@/common', () => {
  const hth = {
    quotaSummary: {
      invoke: ipcMocks.quotaSummaryInvoke,
    },
    refreshQuotaSummary: {
      invoke: ipcMocks.refreshQuotaSummaryInvoke,
    },
    checkinStatus: { invoke: ipcMocks.checkinStatusInvoke },
    checkin: { invoke: ipcMocks.checkinInvoke },
    authStatus: { invoke: ipcMocks.authStatusInvoke },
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

vi.mock('@renderer/pages/conversation/platforms/quotaErrorPrompt', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@renderer/pages/conversation/platforms/quotaErrorPrompt')>()),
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

function renderFooter(collapsed = false, onLogoutClick?: () => void) {
  return render(
    <SiderFooter
      isMobile={false}
      isSettings={false}
      collapsed={collapsed}
      theme='light'
      siderTooltipProps={siderTooltipProps}
      onSettingsClick={vi.fn()}
      onThemeToggle={vi.fn()}
      showLogout={Boolean(onLogoutClick)}
      onLogoutClick={onLogoutClick}
    />
  );
}

describe('SiderFooter quota refresh', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    ipcMocks.isDesktop = true;
    ipcMocks.turnCompletedHandler = undefined;
    ipcMocks.showQuotaPromptIfSummaryExhausted.mockResolvedValue(false);
    ipcMocks.quotaSummaryInvoke.mockResolvedValue(null);
    ipcMocks.refreshQuotaSummaryInvoke.mockResolvedValue(quotaSummary(100));
    ipcMocks.checkinStatusInvoke.mockResolvedValue({ enabled: true, checked_in_today: false, quota_awarded: 0 });
    ipcMocks.openExternalUrl.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('keeps the WebUI logout action and hides the desktop quota entry', async () => {
    ipcMocks.isDesktop = false;
    const onLogoutClick = vi.fn();
    renderFooter(false, onLogoutClick);
    await act(async () => {});

    expect(screen.getByText('common.settings')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'conversation.chat.quotaApplyOk' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('settings.googleLogout'));
    expect(onLogoutClick).toHaveBeenCalledOnce();
  });

  it.each([
    ['http://127.0.0.1:3001', 'http://127.0.0.1:3001/wallet', false],
    ['https://hth.huaqing.run/', 'https://hth.huaqing.run/wallet', true],
    ['https://dev.example.test/hth/', 'https://dev.example.test/hth/wallet', false],
  ])('opens the wallet for the configured HTH server %s', async (baseUrl, expected, collapsed) => {
    ipcMocks.authStatusInvoke.mockResolvedValue({ loggedIn: true, baseUrl });
    ipcMocks.refreshQuotaSummaryInvoke.mockResolvedValue(null);
    renderFooter(collapsed);

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'conversation.chat.quotaApplyOk' })));

    expect(ipcMocks.openExternalUrl).toHaveBeenCalledWith(expected);
  });

  it('does not open a different environment when the HTH address cannot be read', async () => {
    const error = new Error('HTH account unavailable');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    ipcMocks.authStatusInvoke.mockRejectedValue(error);
    renderFooter();

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'conversation.chat.quotaApplyOk' })));

    expect(ipcMocks.openExternalUrl).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledWith('[HTHQuota] Failed to open quota application page:', error);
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

  it('shows the check-in reward and refreshed balance after checking in', async () => {
    ipcMocks.checkinInvoke.mockResolvedValue({
      quota_awarded: 3800000,
      quota_awarded_display: '$7.600000',
      checkin_date: '2026-12-03',
    });
    renderFooter();
    const button = await screen.findByRole('button', { name: 'common.checkinNow' });
    ipcMocks.refreshQuotaSummaryInvoke.mockResolvedValueOnce(quotaSummary(107.6));

    fireEvent.click(button);

    expect(await screen.findByRole('button', { name: 'common.checkedIn' })).toBeDisabled();
    expect(screen.getByText('+$7.6')).toBeInTheDocument();
    expect(await screen.findByText('107.60')).toBeInTheDocument();
  });

  it('prevents another check-in when the account already checked in elsewhere', async () => {
    ipcMocks.checkinStatusInvoke.mockResolvedValue({
      enabled: true,
      checked_in_today: true,
      quota_awarded: 3800000,
      quota_awarded_display: '$7.600000',
    });
    renderFooter();

    fireEvent.click(await screen.findByRole('button', { name: 'common.checkedIn' }));

    expect(screen.getByRole('button', { name: 'common.checkedIn' })).toBeDisabled();
    expect(screen.getByText('+$7.6')).toBeInTheDocument();
    expect(ipcMocks.checkinInvoke).not.toHaveBeenCalled();
  });

  it('updates the check-in state and balance on window focus', async () => {
    renderFooter();
    await screen.findByRole('button', { name: 'common.checkinNow' });
    ipcMocks.checkinStatusInvoke.mockResolvedValueOnce({ enabled: true, checked_in_today: true, quota_awarded: 0 });
    ipcMocks.refreshQuotaSummaryInvoke.mockResolvedValueOnce(quotaSummary(110));

    fireEvent(window, new Event('focus'));

    expect(await screen.findByRole('button', { name: 'common.checkedIn' })).toBeDisabled();
    expect(await screen.findByText('110.00')).toBeInTheDocument();
  });

  it('reconciles a rejected check-in with an award already claimed by another client', async () => {
    const errorMessage = vi.spyOn(Message, 'error');
    ipcMocks.checkinInvoke.mockRejectedValue(new Error('Already checked in today'));
    renderFooter();
    const button = await screen.findByRole('button', { name: 'common.checkinNow' });
    ipcMocks.checkinStatusInvoke.mockResolvedValueOnce({
      enabled: true,
      checked_in_today: true,
      quota_awarded: 500000,
      quota_awarded_display: '$1.000000',
    });

    fireEvent.click(button);

    expect(await screen.findByRole('button', { name: 'common.checkedIn' })).toBeDisabled();
    expect(screen.getByText('+$1')).toBeInTheDocument();
    expect(errorMessage).not.toHaveBeenCalled();
  });

  it('shows a translated error and allows retrying after check-in fails', async () => {
    const errorMessage = vi.spyOn(Message, 'error').mockImplementation(() => ({ close: vi.fn() }));
    ipcMocks.checkinInvoke.mockRejectedValueOnce(new Error('Network unavailable'));
    renderFooter();

    const button = await screen.findByRole('button', { name: 'common.checkinNow' });
    await act(async () => fireEvent.click(button));

    expect(errorMessage).toHaveBeenCalledWith('common.checkinFailed');
    expect(screen.getByRole('button', { name: 'common.checkinNow' })).toBeEnabled();
  });

  it('hides check-in when the server has disabled it', async () => {
    ipcMocks.checkinStatusInvoke.mockResolvedValue({ enabled: false, checked_in_today: false, quota_awarded: 0 });
    renderFooter();

    expect(await screen.findByText('100.00')).toBeInTheDocument();
    expect(screen.queryByText('common.dailyCheckin')).not.toBeInTheDocument();
  });

  it.each([
    ['＄7.595700', '+$7.6'],
    ['$0.010946', '+$0.01'],
    ['$0.015000', '+$0.02'],
    ['$9.999960', '+$10'],
    ['¥2.500000', '+¥2.5'],
    ['500000', '+500000'],
  ])('displays check-in reward %s with at most two decimals as %s', async (display, expected) => {
    ipcMocks.checkinStatusInvoke.mockResolvedValue({
      enabled: true,
      checked_in_today: true,
      quota_awarded: 500000,
      quota_awarded_display: display,
    });
    renderFooter();

    const reward = await screen.findByText(expected);

    expect(reward).toHaveAttribute('title', expected);
  });

  it('sends only one check-in request while a claim is pending', async () => {
    let finishCheckin!: (result: { quota_awarded: number; checkin_date: string }) => void;
    ipcMocks.checkinInvoke.mockReturnValueOnce(
      new Promise((resolve) => {
        finishCheckin = resolve;
      })
    );
    renderFooter();
    const button = await screen.findByRole('button', { name: 'common.checkinNow' });

    fireEvent.click(button);
    fireEvent.click(button);
    await act(async () => finishCheckin({ quota_awarded: 0, checkin_date: '2026-12-03' }));

    expect(await screen.findByRole('button', { name: 'common.checkedIn' })).toBeDisabled();
    expect(ipcMocks.checkinInvoke).toHaveBeenCalledTimes(1);
  });

  it('enables the next daily check-in at the reset time returned by the server', async () => {
    vi.useFakeTimers();
    ipcMocks.checkinStatusInvoke.mockResolvedValueOnce({
      enabled: true,
      checked_in_today: true,
      quota_awarded: 0,
      next_checkin_at: Math.floor(Date.now() / 1000) + 1,
    });
    renderFooter();
    await act(async () => {});
    expect(screen.getByRole('button', { name: 'common.checkedIn' })).toBeDisabled();

    await act(async () => vi.advanceTimersByTimeAsync(1000));

    expect(screen.getByRole('button', { name: 'common.checkinNow' })).toBeEnabled();
  });
});
