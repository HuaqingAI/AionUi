/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebuiModalContent from '@/renderer/components/settings/SettingsModal/contents/WebuiModalContent';
import type { IWebUIStatus } from '@/common/adapter/ipcBridge';

const { getStatus, generatePairingCode, start, stop, setConfig, statusChanged, messageError, translate } = vi.hoisted(
  () => ({
    getStatus: vi.fn(),
    generatePairingCode: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
    setConfig: vi.fn(),
    statusChanged: { handler: undefined as ((status: Partial<IWebUIStatus>) => void) | undefined },
    messageError: vi.fn(),
    translate: (key: string, options?: { seconds: number }) => (options ? `${key}:${options.seconds}` : key),
  })
);

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: translate }) }));
vi.mock('@/renderer/utils/platform', () => ({ isElectronDesktop: () => true }));
vi.mock('@/common/config/configService', () => ({ configService: { get: () => false, set: setConfig } }));
vi.mock('@/common/adapter/ipcBridge', () => ({
  shell: { openExternal: { invoke: vi.fn() } },
  webui: {
    getStatus: { invoke: getStatus },
    generatePairingCode: { invoke: generatePairingCode },
    start: { invoke: start },
    stop: { invoke: stop },
    statusChanged: {
      on: (handler: (status: Partial<IWebUIStatus>) => void) => {
        statusChanged.handler = handler;
        return () => {
          statusChanged.handler = undefined;
        };
      },
    },
  },
}));
vi.mock('@/renderer/components/settings/SettingsModal/settingsViewContext', () => ({
  useSettingsViewMode: () => 'modal',
}));
vi.mock('@/renderer/components/base/AionScrollArea', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@arco-design/web-react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@arco-design/web-react')>()),
  Message: { success: vi.fn(), error: messageError },
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const runningStatus = {
  running: true,
  port: 25808,
  localUrl: 'http://localhost:25808',
  networkUrl: 'http://192.168.1.10:25808',
  allowRemote: false,
  adminUsername: '',
};

describe('desktop remote pairing code', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
    getStatus.mockReset().mockResolvedValue(runningStatus);
    generatePairingCode
      .mockReset()
      .mockImplementation(async () => ({ code: '012345', expires_at_ms: Date.now() + 180000 }));
    start.mockReset().mockResolvedValue(runningStatus);
    stop.mockReset().mockResolvedValue(undefined);
    setConfig.mockReset().mockResolvedValue(undefined);
    messageError.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('enables WebUI while retaining the independent LAN preference', async () => {
    getStatus.mockResolvedValue({ ...runningStatus, running: false });
    start.mockResolvedValue({ ...runningStatus, allowRemote: false });
    await act(async () => {
      render(<WebuiModalContent />);
    });

    await act(async () => {
      fireEvent.click(screen.getAllByRole('switch')[0]);
    });

    expect(setConfig).not.toHaveBeenCalled();
    expect(start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ allowRemote: false }));
    expect(screen.getAllByRole('switch')[1]).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('button', { name: runningStatus.localUrl })).toBeInTheDocument();
  });

  it('restores the previous remote access preference when WebUI startup fails', async () => {
    getStatus.mockResolvedValue({ ...runningStatus, running: false });
    start.mockRejectedValueOnce(new Error('Listener unavailable'));
    await act(async () => {
      render(<WebuiModalContent />);
    });

    await act(async () => {
      fireEvent.click(screen.getAllByRole('switch')[0]);
    });

    expect(setConfig).not.toHaveBeenCalled();
    expect(screen.getAllByRole('switch').every((toggle) => toggle.getAttribute('aria-checked') === 'false')).toBe(true);
    expect(messageError).toHaveBeenCalledWith('settings.webui.operationFailed');
  });

  it('still allows remote access to be disabled while WebUI is running', async () => {
    getStatus.mockResolvedValue({ ...runningStatus, allowRemote: true });
    await act(async () => {
      render(<WebuiModalContent />);
    });

    await act(async () => {
      fireEvent.click(screen.getAllByRole('switch')[1]);
    });

    expect(start).toHaveBeenCalledExactlyOnceWith({ port: runningStatus.port, allowRemote: false });
    expect(setConfig).toHaveBeenCalledWith('webui.desktop.allowRemote', false);
    expect(screen.getAllByRole('switch')[1]).toHaveAttribute('aria-checked', 'false');
  });

  it('shows the pairing field and counts down the three-minute server expiry before refreshing once', async () => {
    await act(async () => {
      render(
        <StrictMode>
          <WebuiModalContent />
        </StrictMode>
      );
    });
    expect(screen.getByText('settings.webui.pairingCode:')).toBeInTheDocument();
    expect(screen.getByLabelText('settings.webui.pairingCode')).toHaveTextContent('012345');
    expect(screen.getByText('settings.webui.pairingExpires:180')).toBeInTheDocument();
    generatePairingCode.mockImplementation(async () => ({ code: '654321', expires_at_ms: Date.now() + 180000 }));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(179000);
    });
    expect(screen.getByText('settings.webui.pairingExpires:1')).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(screen.getByLabelText('settings.webui.pairingCode')).toHaveTextContent('654321');
    expect(generatePairingCode).toHaveBeenCalledTimes(2);
  });

  it('does not repeatedly retry a failed automatic refresh and allows a manual retry', async () => {
    await act(async () => {
      render(<WebuiModalContent />);
    });
    generatePairingCode.mockRejectedValueOnce(new Error('Core unavailable'));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(180000);
    });
    expect(screen.getByText('settings.webui.pairingGenerateFailed')).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(180000);
    });
    expect(generatePairingCode).toHaveBeenCalledTimes(2);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'settings.webui.pairingRefresh' }));
    });

    expect(screen.getByLabelText('settings.webui.pairingCode')).toHaveTextContent('012345');
    expect(generatePairingCode).toHaveBeenCalledTimes(3);
  });

  it('clears pairing on stop and ignores an earlier generation response', async () => {
    let finishGeneration!: (value: { code: string; expires_at_ms: number }) => void;
    generatePairingCode.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishGeneration = resolve;
        })
    );
    await act(async () => {
      render(<WebuiModalContent />);
    });

    await act(async () => {
      statusChanged.handler?.({ running: false });
    });
    await act(async () => {
      finishGeneration({ code: '012345', expires_at_ms: Date.now() + 180000 });
    });

    expect(screen.getByText('settings.webui.pairingIdle')).toBeInTheDocument();
    expect(screen.queryByLabelText('settings.webui.pairingCode')).not.toBeInTheDocument();
    expect(generatePairingCode).toHaveBeenCalledTimes(1);
  });

  it('regenerates after a restart even when the listener address stays the same', async () => {
    await act(async () => {
      render(<WebuiModalContent />);
    });
    generatePairingCode.mockImplementation(async () => ({ code: '654321', expires_at_ms: Date.now() + 180000 }));

    await act(async () => {
      statusChanged.handler?.({ running: false });
      statusChanged.handler?.(runningStatus);
    });

    expect(screen.getByLabelText('settings.webui.pairingCode')).toHaveTextContent('654321');
    expect(generatePairingCode).toHaveBeenCalledTimes(2);
  });

  it('does not copy a public address before the authenticated probe is ready', async () => {
    const publicUrl = 'https://d-abcdefghijklmnopqrstuvwx12.remote.huaqing.run';
    getStatus.mockResolvedValue({ ...runningStatus, publicUrl, tunnelState: 'checking' });
    await act(async () => {
      render(<WebuiModalContent />);
    });
    expect(screen.queryByRole('button', { name: publicUrl })).not.toBeInTheDocument();
    await act(async () => {
      statusChanged.handler?.({ ...runningStatus, publicUrl, tunnelState: 'ready' });
    });
    expect(screen.getByRole('button', { name: publicUrl })).toBeInTheDocument();
    await act(async () => {
      statusChanged.handler?.({ running: false });
    });
    expect(screen.queryByRole('button', { name: publicUrl })).not.toBeInTheDocument();
  });

  it('retains a ready event when an older WebUI start response arrives later', async () => {
    let finishStart!: (value: typeof runningStatus) => void;
    getStatus.mockResolvedValue({ ...runningStatus, running: false });
    start.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishStart = resolve;
        })
    );
    await act(async () => {
      render(<WebuiModalContent />);
    });
    await act(async () => {
      fireEvent.click(screen.getAllByRole('switch')[0]);
    });
    const publicUrl = 'https://d-abcdefghijklmnopqrstuvwx12.remote.huaqing.run';
    await act(async () => {
      statusChanged.handler?.({ ...runningStatus, publicUrl, tunnelState: 'ready' });
    });
    await act(async () => {
      finishStart(runningStatus);
    });
    expect(screen.getByRole('button', { name: publicUrl })).toBeInTheDocument();
  });
});
