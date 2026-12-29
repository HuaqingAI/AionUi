/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConfigProvider } from '@arco-design/web-react';
import { SWRConfig } from 'swr';

const {
  systemInfoMock,
  updateSystemInfoMock,
  restartMock,
  showOpenMock,
  messageInfoMock,
  configServiceMock,
  getCloseToTrayMock,
} = vi.hoisted(() => ({
  systemInfoMock: vi.fn(),
  updateSystemInfoMock: vi.fn(),
  restartMock: vi.fn(),
  showOpenMock: vi.fn(),
  messageInfoMock: vi.fn(),
  configServiceMock: {
    get: vi.fn(() => undefined),
    set: vi.fn(() => Promise.resolve()),
    setLocal: vi.fn(),
  },
  getCloseToTrayMock: vi.fn(() => Promise.resolve(true)),
}));
const clientBusinessSettingsMocks = vi.hoisted(() => ({
  getClientBusinessSetting: vi.fn(),
  setClientBusinessSetting: vi.fn(() => Promise.resolve()),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'en' } }),
}));

vi.mock('@/renderer/utils/platform', () => ({
  isElectronDesktop: () => true,
}));

vi.mock('@/renderer/components/base/AionScrollArea', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock('@/renderer/components/base/FeedbackButton', () => ({
  default: () => <button type='button'>settings.oneClickFeedback</button>,
}));

vi.mock('@/renderer/components/settings/LanguageSwitcher', () => ({
  default: () => <div>LanguageSwitcher</div>,
}));

vi.mock('@/renderer/components/settings/SettingsModal/contents/SystemModalContent/DevSettings', () => ({
  default: () => <div>DevSettings</div>,
}));

vi.mock('@/renderer/services/clientBusinessSettings', () => ({
  getClientBusinessSetting: clientBusinessSettingsMocks.getClientBusinessSetting,
  setClientBusinessSetting: clientBusinessSettingsMocks.setClientBusinessSetting,
  removeClientBusinessSetting: vi.fn(() => Promise.resolve()),
}));

vi.mock('@/common/config/configService', () => ({
  configService: configServiceMock,
}));

vi.mock('@/common', () => ({
  ipcBridge: {
    application: {
      systemInfo: { invoke: systemInfoMock },
      updateSystemInfo: { invoke: updateSystemInfoMock },
      restart: { invoke: restartMock },
      getStartOnBootStatus: { invoke: vi.fn(() => Promise.resolve({ success: false })) },
      getGpuStatus: { invoke: vi.fn(() => Promise.resolve({ success: false })) },
    },
    systemSettings: {
      getCloseToTray: { invoke: getCloseToTrayMock },
      setCloseToTray: { invoke: vi.fn(() => Promise.resolve()) },
    },
    dialog: {
      showOpen: { invoke: showOpenMock },
    },
    shell: {
      openFolderWith: { invoke: vi.fn(() => Promise.resolve()) },
    },
  },
}));

vi.mock('@arco-design/web-react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@arco-design/web-react')>();
  return {
    ...actual,
    Message: {
      ...actual.Message,
      info: messageInfoMock,
    },
    Modal: {
      ...actual.Modal,
      useModal: () => [
        {
          confirm: ({ onOk }: { onOk?: () => void }) => {
            onOk?.();
          },
        },
        null,
      ],
    },
  };
});

import SystemModalContent from '@/renderer/components/settings/SettingsModal/contents/SystemModalContent';

const defaultSystemInfo = {
  cacheDir: '/cache',
  workDir: '/work',
  logDir: '/logs',
  platform: 'darwin',
  arch: 'arm64',
};

const renderContent = () =>
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <ConfigProvider>
        <SystemModalContent />
      </ConfigProvider>
    </SWRConfig>
  );

describe('SystemModalContent directory settings', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    configServiceMock.get.mockImplementation(() => undefined);
    configServiceMock.set.mockResolvedValue(undefined);
    getCloseToTrayMock.mockResolvedValue(true);
    clientBusinessSettingsMocks.getClientBusinessSetting.mockImplementation(async (key: string) => {
      if (key === 'acp.promptTimeout') return undefined;
      if (key === 'acp.agentIdleTimeout') return undefined;
      return undefined;
    });
    clientBusinessSettingsMocks.setClientBusinessSetting.mockResolvedValue(undefined);
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
    systemInfoMock.mockResolvedValue(defaultSystemInfo);
    updateSystemInfoMock.mockResolvedValue(undefined);
    restartMock.mockResolvedValue({ restarted: true, manualRestartRequired: false });
    showOpenMock.mockResolvedValue(['/new-logs']);
  });

  it.each([
    { label: 'settings.workDir', path: '/work' },
    { label: 'settings.logDir', path: '/logs' },
  ])('displays $label as read-only without a directory change button', async ({ label, path }) => {
    renderContent();

    const input = await screen.findByDisplayValue(path);

    expect(input).toHaveAccessibleName(label);
    expect(input).toHaveAttribute('readonly');
    expect(within(input.closest('.arco-form-item') as HTMLElement).queryByRole('button')).not.toBeInTheDocument();
  });

  it.each(['/work', '/logs'])(
    'prevents changes to %s through typing, keyboard activation, and clicks',
    async (path) => {
      const user = userEvent.setup();
      renderContent();

      const input = await screen.findByDisplayValue(path);
      await user.click(input);
      await user.type(input, '/new-directory{Enter} ');

      expect(input).toHaveValue(path);
      expect(showOpenMock).not.toHaveBeenCalled();
      expect(updateSystemInfoMock).not.toHaveBeenCalled();
      expect(restartMock).not.toHaveBeenCalled();
    }
  );

  it('keeps both directory fields read-only while system information is loading', () => {
    systemInfoMock.mockImplementation(() => new Promise<typeof defaultSystemInfo>(() => {}));
    renderContent();

    for (const label of ['settings.workDir', 'settings.logDir']) {
      const input = screen.getByRole('textbox', { name: label });
      expect(input).toHaveValue('settings.dirNotConfigured');
      expect(input).toHaveAttribute('readonly');
    }
  });

  it('uses the disabled fallback while close-to-tray settings are loading', async () => {
    getCloseToTrayMock.mockImplementation(() => new Promise<boolean>(() => {}));
    renderContent();

    const label = await screen.findByText('settings.closeToTray');
    const preferenceRow = label.parentElement?.parentElement;
    expect(preferenceRow).not.toBeNull();
    expect(within(preferenceRow as HTMLElement).getByRole('switch')).toHaveAttribute('aria-checked', 'false');
  });

  it('displays the close-to-tray value returned by the main process', async () => {
    renderContent();

    const label = await screen.findByText('settings.closeToTray');
    const preferenceRow = label.parentElement?.parentElement;
    expect(preferenceRow).not.toBeNull();
    await waitFor(() => {
      expect(within(preferenceRow as HTMLElement).getByRole('switch')).toHaveAttribute('aria-checked', 'true');
    });
  });

  it('does not render speech-to-text settings', async () => {
    renderContent();

    await screen.findByText('settings.workDir');

    expect(screen.queryByText('settings.speechToText')).not.toBeInTheDocument();
  });

  it('loads ACP timeouts from backend client settings', async () => {
    clientBusinessSettingsMocks.getClientBusinessSetting.mockImplementation(async (key: string) => {
      if (key === 'acp.promptTimeout') return 640;
      if (key === 'acp.agentIdleTimeout') return 9;
      return undefined;
    });

    renderContent();

    expect(await screen.findByDisplayValue('640')).toBeInTheDocument();
    expect(await screen.findByDisplayValue('9')).toBeInTheDocument();
  });

  it('does not fall back to legacy configService ACP timeout keys', async () => {
    configServiceMock.get.mockImplementation((key: string) => {
      if (key === 'acp.promptTimeout') return 777;
      if (key === 'acp.agentIdleTimeout') return 13;
      return undefined;
    });

    renderContent();

    expect(await screen.findByDisplayValue('300')).toBeInTheDocument();
    expect(await screen.findByDisplayValue('5')).toBeInTheDocument();
    expect(configServiceMock.get).not.toHaveBeenCalledWith('acp.promptTimeout');
    expect(configServiceMock.get).not.toHaveBeenCalledWith('acp.agentIdleTimeout');
  });

  it('persists ACP timeout changes through backend client settings', async () => {
    const user = userEvent.setup();
    renderContent();

    const timeoutInputs = await screen.findAllByRole('spinbutton');
    const promptTimeoutInput = timeoutInputs[0];
    const agentIdleTimeoutInput = timeoutInputs[1];

    await user.clear(promptTimeoutInput);
    await user.type(promptTimeoutInput, '450');
    fireEvent.blur(promptTimeoutInput);

    await waitFor(() => {
      expect(clientBusinessSettingsMocks.setClientBusinessSetting).toHaveBeenCalledWith('acp.promptTimeout', 450);
    });

    await user.clear(agentIdleTimeoutInput);
    await user.type(agentIdleTimeoutInput, '7');
    fireEvent.blur(agentIdleTimeoutInput);

    await waitFor(() => {
      expect(clientBusinessSettingsMocks.setClientBusinessSetting).toHaveBeenCalledWith('acp.agentIdleTimeout', 7);
    });
  });
});
