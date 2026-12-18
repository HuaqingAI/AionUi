/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  IRuntimeStatusEvent,
  RuntimeDiagnosticBatchInstallResult,
  RuntimeDiagnosticItem,
  RuntimeDiagnosticStatus,
} from '@/common/adapter/ipcBridge';

const mocks = vi.hoisted(() => ({
  quitAndInstallMock: vi.fn(),
  autoUpdateCheckMock: vi.fn(),
  updateCheckMock: vi.fn(),
  messageInfoMock: vi.fn(),
  messageErrorMock: vi.fn(),
  messageSuccessMock: vi.fn(),
  modalConfirmMock: vi.fn(),
  uploadClientLogsMock: vi.fn(),
  runtimeDiagnosticsListMock: vi.fn(),
  runtimeDiagnosticsProbeMock: vi.fn(),
  runtimeDiagnosticsInstallMock: vi.fn(),
  runtimeDiagnosticsSetBootstrapMock: vi.fn(),
  runtimeDiagnosticsStatusOnMock: vi.fn(),
  runtimeLocalStatusOnMock: vi.fn(),
  shellOpenFileMock: vi.fn(),
  useAgentLogosMock: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en-US' },
    t: (key: string, params?: Record<string, string | number>) =>
      key === 'login.brand'
        ? '华青智能助手'
        : key === 'settings.appDescription'
          ? '一个桌面。你的 AI 智能体，真正实现协同工作。'
          : key === 'update.preparingInstall'
            ? '准备安装...'
            : key === 'settings.updateReadyInstall'
              ? `${params?.version} 已就绪, 立即安装`
              : key === 'settings.clientLogUpload.success'
                ? `${key}:${params?.bytes}`
                : key === 'settings.runtimeDiagnostics.updateAvailable'
                  ? `${key}:${params?.version}`
                  : key === 'settings.agentManagement.testConnectionOnline' ||
                      key === 'settings.runtimeDiagnostics.testConnectionFailed' ||
                      key.startsWith('settings.runtimeDiagnostics.installResult.')
                    ? `${key}:${params?.name}`
                    : key,
  }),
}));

vi.mock('@arco-design/web-react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@arco-design/web-react')>();
  return {
    ...actual,
    Message: {
      ...actual.Message,
      info: mocks.messageInfoMock,
      error: mocks.messageErrorMock,
      success: mocks.messageSuccessMock,
    },
    Modal: { ...actual.Modal, confirm: mocks.modalConfirmMock },
  };
});

vi.mock('@/common', () => ({
  ipcBridge: {
    autoUpdate: {
      quitAndInstall: {
        invoke: mocks.quitAndInstallMock,
      },
      check: { invoke: mocks.autoUpdateCheckMock },
    },
    update: {
      check: { invoke: mocks.updateCheckMock },
    },
    hth: {
      uploadClientLogs: { invoke: mocks.uploadClientLogsMock },
    },
    shell: {
      openFile: { invoke: mocks.shellOpenFileMock },
    },
    runtime: {
      localStatusChanged: { on: mocks.runtimeLocalStatusOnMock },
    },
    systemSettings: {
      runtimeDiagnosticsList: { invoke: mocks.runtimeDiagnosticsListMock },
      runtimeDiagnosticsProbe: { invoke: mocks.runtimeDiagnosticsProbeMock },
      runtimeDiagnosticsInstall: { invoke: mocks.runtimeDiagnosticsInstallMock },
      runtimeDiagnosticsSetBootstrap: { invoke: mocks.runtimeDiagnosticsSetBootstrapMock },
      runtimeDiagnosticsStatusChanged: { on: mocks.runtimeDiagnosticsStatusOnMock },
    },
  },
}));

vi.mock('@/renderer/utils/platform', () => ({
  isElectronDesktop: () => true,
  openExternalUrl: vi.fn(),
  resolveBackendAssetUrl: (url: string) => url,
}));

vi.mock('@/renderer/utils/model/agentLogo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/renderer/utils/model/agentLogo')>()),
  useAgentLogos: mocks.useAgentLogosMock,
}));

vi.mock('@/renderer/components/settings/SettingsModal/settingsViewContext', () => ({
  useSettingsViewMode: () => 'modal',
}));

vi.mock('@/renderer/components/settings/SettingsModal/contents/FeedbackReportModal', () => ({
  default: () => null,
}));

import AboutModalContent from '@/renderer/components/settings/SettingsModal/contents/AboutModalContent';
import BuiltinTools from '@/renderer/pages/settings/ToolsSettings/BuiltinTools';
import { setUpdateReadyState } from '@/renderer/components/settings/updateReadyState';

function createDiagnosticItems(): RuntimeDiagnosticItem[] {
  const toolItems: Array<{
    args: string[];
    command: string;
    id: string;
    label: string;
    status: RuntimeDiagnosticStatus;
  }> = [
    { id: 'beisen-cli', label: 'Beisen CLI', command: 'beisen-cli', args: ['version'], status: 'ready' },
    { id: 'codex', label: 'Codex', command: 'codex', args: ['--version'], status: 'broken' },
    { id: 'dws', label: 'DingTalk DWS', command: 'dws', args: ['--version'], status: 'ready' },
    { id: 'googleworkspace-cli', label: 'Google Workspace CLI', command: 'gws', args: ['--version'], status: 'ready' },
    {
      id: 'noxinfluencer-cli',
      label: 'Noxinfluencer CLI',
      command: 'noxinfluencer',
      args: ['--version'],
      status: 'ready',
    },
    { id: 'officecli', label: 'OfficeCLI', command: 'officecli', args: ['--version'], status: 'ready' },
    { id: 'opencode', label: 'OpenCode', command: 'opencode', args: ['--version'], status: 'ready' },
    { id: 'shopify-cli', label: 'Shopify CLI', command: 'shopify', args: ['--version'], status: 'ready' },
    { id: 'ziniao-open', label: 'Ziniao Open', command: 'ziniao-cli', args: ['--version'], status: 'ready' },
  ];

  return [
    {
      args: ['--version'],
      command: 'uv',
      expectedPath: 'C:\\AionUi\\runtime\\uv\\uv.exe',
      id: 'uv',
      installable: true,
      kind: 'uv',
      label: 'uv',
      lastCheckedAt: 1_800_000_000_000,
      resolvedPath: 'C:\\AionUi\\runtime\\uv\\uv.exe',
      status: 'ready',
      versionOutput: 'uv 0.11.31',
    },
    {
      args: ['--version'],
      command: 'python',
      expectedPath: 'C:\\AionUi\\runtime\\uv-python-bin\\python.exe',
      id: 'python',
      installable: true,
      kind: 'python',
      label: 'Python 3.14',
      status: 'ready',
      versionOutput: 'Python 3.14.0',
    },
    ...toolItems.map(({ args, command, id, label, status }) => ({
      args,
      bootstrapEnabled: id !== 'officecli',
      command,
      expectedPath: `C:\\AionUi\\runtime\\npm-global\\${id}\\${command}.cmd`,
      id,
      installable: true,
      kind: 'managed-node-tool',
      label,
      requiredVersion: id === 'codex' ? '0.151.0' : undefined,
      status,
      versionOutput: status === 'ready' ? `${command} 1.0.0` : undefined,
      error: status === 'broken' ? 'version command failed' : undefined,
    })),
  ];
}

const BUILTIN_TOOL_DISPLAY_NAMES = [
  'UV',
  'Python',
  'OpenCode CLI',
  'Codex CLI',
  'Shopify CLI',
  'Ziniao CLI',
  'DingTalk DWS CLI',
  'Google Workspace CLI',
  'Noxinfluencer CLI',
  'Office CLI',
  'Beisen CLI',
];

beforeEach(() => {
  vi.stubGlobal('__APP_VERSION__', '2.1.13');
  mocks.useAgentLogosMock.mockReturnValue({});
  mocks.quitAndInstallMock.mockResolvedValue(undefined);
  mocks.autoUpdateCheckMock.mockResolvedValue({ success: true });
  mocks.updateCheckMock.mockResolvedValue({
    success: true,
    data: { currentVersion: '2.1.13', updateAvailable: false, latest: null },
  });
  mocks.uploadClientLogsMock.mockResolvedValue({
    outcome: 'uploaded',
    date: '2026-09-10',
    fileCount: 2,
    totalBytes: 268_560,
  });
  mocks.runtimeDiagnosticsStatusOnMock.mockReturnValue(() => {});
  mocks.runtimeLocalStatusOnMock.mockReturnValue(() => {});
  mocks.runtimeDiagnosticsListMock.mockResolvedValue(createDiagnosticItems());
  mocks.runtimeDiagnosticsProbeMock.mockImplementation(async () => {
    const cachedResult = mocks.runtimeDiagnosticsListMock.mock.results.at(-1);
    return (cachedResult ? await cachedResult.value : createDiagnosticItems()) as RuntimeDiagnosticItem[];
  });
  mocks.runtimeDiagnosticsSetBootstrapMock.mockImplementation(
    async ({ id, enabled }: { id: string; enabled: boolean }) => ({
      ...createDiagnosticItems().find((item) => item.id === id),
      bootstrapEnabled: enabled,
    })
  );
  mocks.runtimeDiagnosticsInstallMock.mockResolvedValue({
    failedIds: [],
    items: createDiagnosticItems().map((item) => {
      if (item.id !== 'codex') {
        return item;
      }
      return Object.assign({}, item, {
        error: undefined,
        status: 'ready' as const,
        versionOutput: 'codex 0.151.0',
      });
    }),
  });
});

afterEach(() => {
  setUpdateReadyState({ ready: false, version: '' });
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('AboutModalContent update ready state', () => {
  it('replaces check update with ready-to-install when an update package is ready', async () => {
    render(<AboutModalContent />);

    expect(screen.getByRole('button', { name: 'settings.checkForUpdates' })).toBeInTheDocument();

    await act(async () => {
      window.dispatchEvent(
        new CustomEvent('aionui-update-ready-state-changed', {
          detail: {
            ready: true,
            version: '2.1.14',
          },
        })
      );
    });

    fireEvent.click(await screen.findByRole('button', { name: '2.1.14 已就绪, 立即安装' }));

    expect(mocks.quitAndInstallMock).toHaveBeenCalledTimes(1);
  });

  it('renders the 华青智能助手 about page without prerelease or resource links', () => {
    render(<AboutModalContent />);

    expect(screen.getByText('华青智能助手')).toBeInTheDocument();
    expect(screen.getByText('一个桌面。你的 AI 智能体，真正实现协同工作。')).toBeInTheDocument();
    expect(screen.queryByText('AionUi')).not.toBeInTheDocument();
    expect(screen.queryByText('settings.includePrereleaseUpdates')).not.toBeInTheDocument();
    expect(screen.queryByText('settings.helpDocumentation')).not.toBeInTheDocument();
    expect(screen.queryByText('settings.updateLog')).not.toBeInTheDocument();
    expect(screen.queryByText('settings.bugReport')).not.toBeInTheDocument();
    expect(screen.queryByText('settings.contactMe')).not.toBeInTheDocument();
    expect(screen.queryByText('settings.officialWebsite')).not.toBeInTheDocument();
  });

  it('shows preparing loading state for ready auto-update install from About', async () => {
    let rejectInstall!: (error: Error) => void;
    mocks.quitAndInstallMock.mockImplementation(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectInstall = reject;
        })
    );

    render(<AboutModalContent />);

    await act(async () => {
      window.dispatchEvent(
        new CustomEvent('aionui-update-ready-state-changed', {
          detail: {
            ready: true,
            version: '2.1.14',
          },
        })
      );
    });

    fireEvent.click(await screen.findByRole('button', { name: '2.1.14 已就绪, 立即安装' }));

    expect(await screen.findByRole('button', { name: '准备安装...' })).toBeDisabled();
    expect(mocks.quitAndInstallMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      rejectInstall(new Error('prepare failed'));
    });

    expect(await screen.findByRole('button', { name: '2.1.14 已就绪, 立即安装' })).not.toBeDisabled();
  });

  it('reveals the notification card only when an update is available, with no toast', async () => {
    localStorage.setItem('update.includePrerelease', 'true');
    mocks.autoUpdateCheckMock.mockResolvedValue({
      success: true,
      data: {
        updateInfo: {
          version: '2.1.14',
          releaseNotes: 'notes',
        },
      },
    });
    const availableListener = vi.fn();
    window.addEventListener('aionui-update-available', availableListener);

    render(<AboutModalContent />);
    fireEvent.click(screen.getByRole('button', { name: 'settings.checkForUpdates' }));

    await waitFor(() => {
      expect(availableListener).toHaveBeenCalledTimes(1);
    });
    const detail = (availableListener.mock.calls[0][0] as CustomEvent).detail;
    expect(detail.kind).toBe('available');
    expect(detail.autoUpdateInfo.version).toBe('2.1.14');
    expect(detail.updateInfo).toBeNull();
    expect(mocks.autoUpdateCheckMock).toHaveBeenCalledWith({ includePrerelease: false });
    expect(mocks.updateCheckMock).not.toHaveBeenCalled();
    expect(mocks.messageInfoMock).not.toHaveBeenCalled();

    window.removeEventListener('aionui-update-available', availableListener);
  });

  it('shows an up-to-date toast and no card when there is no update', async () => {
    const availableListener = vi.fn();
    window.addEventListener('aionui-update-available', availableListener);

    render(<AboutModalContent />);
    fireEvent.click(screen.getByRole('button', { name: 'settings.checkForUpdates' }));

    await waitFor(() => {
      expect(mocks.messageInfoMock).toHaveBeenCalledWith('update.alreadyLatest');
    });
    expect(mocks.autoUpdateCheckMock).toHaveBeenCalledWith({ includePrerelease: false });
    expect(mocks.updateCheckMock).not.toHaveBeenCalled();
    expect(availableListener).not.toHaveBeenCalled();

    window.removeEventListener('aionui-update-available', availableListener);
  });

  it('confirms and delegates the selected client log date through the IPC bridge', async () => {
    render(<AboutModalContent />);

    fireEvent.click(screen.getByRole('button', { name: 'settings.clientLogUpload.action' }));

    expect(mocks.modalConfirmMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'settings.clientLogUpload.confirmTitle',
        content: 'settings.clientLogUpload.confirmContent',
      })
    );
    const confirmation = mocks.modalConfirmMock.mock.calls[0][0] as { onOk: () => Promise<void> };
    await act(async () => {
      await confirmation.onOk();
    });

    expect(mocks.uploadClientLogsMock).toHaveBeenCalledWith({ date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    expect(mocks.messageSuccessMock).toHaveBeenCalledWith('settings.clientLogUpload.success:262.3 KB');
  });

  it('leaves built-in tool management out of About', () => {
    render(<AboutModalContent />);

    expect(screen.queryByText('settings.runtimeDiagnostics.title')).not.toBeInTheDocument();
    expect(mocks.runtimeDiagnosticsListMock).not.toHaveBeenCalled();
    expect(mocks.runtimeDiagnosticsProbeMock).not.toHaveBeenCalled();
  });
});

describe('BuiltinTools management', () => {
  it('shows the corresponding agent catalog logos for Codex and OpenCode', async () => {
    mocks.useAgentLogosMock.mockReturnValue({
      codex: '/api/assets/logos/codex.png',
      opencode: '/api/assets/logos/opencode.png',
    });
    render(<BuiltinTools />);

    const codexRow = await screen.findByRole('group', { name: 'Codex CLI' });
    const opencodeRow = screen.getByRole('group', { name: 'OpenCode CLI' });

    expect(codexRow.querySelector('img')).toHaveAttribute('src', '/api/assets/logos/codex.png');
    expect(opencodeRow.querySelector('img')).toHaveAttribute('src', '/api/assets/logos/opencode.png');
  });

  it('retains a generic icon for an unknown CLI without an available logo', async () => {
    mocks.runtimeDiagnosticsListMock.mockResolvedValue([
      {
        ...createDiagnosticItems().find((item) => item.id === 'opencode'),
        id: 'custom-cli',
        label: 'Custom CLI',
      },
    ]);
    render(<BuiltinTools />);

    const customRow = await screen.findByRole('group', { name: 'Custom CLI' });

    expect(within(customRow).getByText('Custom CLI')).toBeInTheDocument();
    expect(customRow.querySelector('svg')).toBeInTheDocument();
    expect(customRow.querySelector('img')).toBeNull();
  });

  it('automatically checks all eleven tools once when the list is opened without connection notifications', async () => {
    render(<BuiltinTools />);

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.checkAll' })).not.toBeDisabled()
    );
    expect(screen.getAllByRole('group').map((row) => row.getAttribute('aria-label'))).toEqual(
      BUILTIN_TOOL_DISPLAY_NAMES
    );
    expect(mocks.runtimeDiagnosticsListMock).toHaveBeenCalledTimes(1);
    expect(mocks.runtimeDiagnosticsProbeMock).toHaveBeenCalledTimes(1);
    expect(mocks.runtimeDiagnosticsProbeMock).toHaveBeenCalledWith({
      ids: createDiagnosticItems().map((item) => item.id),
    });
    expect(mocks.messageSuccessMock).not.toHaveBeenCalled();
    expect(mocks.messageErrorMock).not.toHaveBeenCalled();
  });

  it('disables actions without spinning buttons while cached tools load and the initial check runs', async () => {
    let finishLoad!: (items: RuntimeDiagnosticItem[]) => void;
    let finishProbe!: (items: RuntimeDiagnosticItem[]) => void;
    mocks.runtimeDiagnosticsListMock.mockImplementationOnce(
      () =>
        new Promise<RuntimeDiagnosticItem[]>((resolve) => {
          finishLoad = resolve;
        })
    );
    mocks.runtimeDiagnosticsProbeMock.mockImplementationOnce(
      () =>
        new Promise<RuntimeDiagnosticItem[]>((resolve) => {
          finishProbe = resolve;
        })
    );
    render(<BuiltinTools />);

    expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.checkAll' })).toBeDisabled();
    expect(screen.getAllByRole('button').filter((button) => button.classList.contains('arco-btn-loading'))).toEqual([]);
    await act(async () => {
      finishLoad(createDiagnosticItems());
    });
    expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.checkAll' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Ziniao CLI settings.runtimeDiagnostics.actions.check' })).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Ziniao CLI settings.runtimeDiagnostics.actions.installUpgrade' })
    ).toBeDisabled();
    expect(screen.getAllByRole('button').filter((button) => button.classList.contains('arco-btn-loading'))).toEqual([]);
    await act(async () => {
      finishProbe(createDiagnosticItems());
    });
    expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.checkAll' })).not.toBeDisabled();
  });

  it('automatically checks the tools once again when the page is reopened', async () => {
    const firstPage = render(<BuiltinTools />);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.checkAll' })).not.toBeDisabled()
    );
    firstPage.unmount();

    render(<BuiltinTools />);

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.checkAll' })).not.toBeDisabled()
    );
    expect(mocks.runtimeDiagnosticsListMock).toHaveBeenCalledTimes(2);
    expect(mocks.runtimeDiagnosticsProbeMock).toHaveBeenCalledTimes(2);
  });

  it('refreshes unknown cached tools to ready and displays detected CLI versions on entry', async () => {
    mocks.runtimeDiagnosticsListMock.mockResolvedValue(
      createDiagnosticItems().map((item) =>
        Object.assign(item, {
          status: 'unknown',
          versionOutput: undefined,
          installedVersion: undefined,
          latestVersion: undefined,
        })
      )
    );
    const detectedItems = createDiagnosticItems().map((item) =>
      Object.assign(item, {
        status: 'ready',
        installedVersion: item.kind === 'managed-node-tool' ? '1.2.3' : undefined,
        latestVersion: item.kind === 'managed-node-tool' ? '2.0.0' : undefined,
      })
    );
    mocks.runtimeDiagnosticsProbeMock.mockResolvedValueOnce(detectedItems);
    render(<BuiltinTools />);

    await waitFor(() => expect(screen.getAllByText('settings.runtimeDiagnostics.status.ready')).toHaveLength(11));
    const row = screen.getByRole('group', { name: 'Ziniao CLI' });
    expect(within(row).getByText('1.2.3')).toBeInTheDocument();
    expect(within(row).getByText('2.0.0')).toBeInTheDocument();
    expect(mocks.messageSuccessMock).not.toHaveBeenCalled();
  });

  it('allows a manual retry after the automatic check fails', async () => {
    mocks.runtimeDiagnosticsProbeMock.mockRejectedValueOnce(new Error('IPC unavailable'));
    render(<BuiltinTools />);
    await waitFor(() => expect(mocks.messageErrorMock).toHaveBeenCalledWith('settings.runtimeDiagnostics.checkFailed'));
    const checkAllButton = screen.getByRole('button', { name: 'settings.runtimeDiagnostics.checkAll' });
    await waitFor(() => expect(checkAllButton).not.toBeDisabled());

    fireEvent.click(checkAllButton);

    await waitFor(() => expect(mocks.runtimeDiagnosticsProbeMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(checkAllButton).not.toBeDisabled());
    expect(mocks.messageSuccessMock).not.toHaveBeenCalled();
    expect(mocks.messageErrorMock).toHaveBeenCalledTimes(1);
  });

  it.each(['ready', 'unknown', 'checking', 'installing'] as const)(
    'shows %s availability without exposing progress as availability after the initial check',
    async (status) => {
      mocks.runtimeDiagnosticsListMock.mockResolvedValue(
        createDiagnosticItems().map((item) => (item.id === 'ziniao-open' ? Object.assign(item, { status }) : item))
      );
      render(<BuiltinTools />);

      const row = await screen.findByRole('group', { name: 'Ziniao CLI' });
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.checkAll' })).not.toBeDisabled()
      );
      const checkButton = within(row).getByRole('button', {
        name: 'Ziniao CLI settings.runtimeDiagnostics.actions.check',
      });
      const inProgress = status === 'checking' || status === 'installing';
      if (inProgress) {
        expect(checkButton).toBeDisabled();
        expect(within(row).queryByText('settings.runtimeDiagnostics.status.ready')).not.toBeInTheDocument();
      } else {
        expect(checkButton).not.toBeDisabled();
      }
      expect(
        within(row).getByText(`settings.runtimeDiagnostics.status.${inProgress ? 'unknown' : status}`)
      ).toBeInTheDocument();
      expect(within(row).queryByText('settings.runtimeDiagnostics.status.checking')).not.toBeInTheDocument();
      expect(within(row).queryByText('settings.runtimeDiagnostics.status.installing')).not.toBeInTheDocument();
      expect(mocks.runtimeDiagnosticsProbeMock).toHaveBeenCalledTimes(1);
    }
  );

  it('checks all tools without showing individual connection notifications', async () => {
    render(<BuiltinTools />);
    const checkAllButton = screen.getByRole('button', { name: 'settings.runtimeDiagnostics.checkAll' });
    await waitFor(() => expect(checkAllButton).not.toBeDisabled());

    fireEvent.click(checkAllButton);

    await waitFor(() => expect(mocks.runtimeDiagnosticsProbeMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(checkAllButton).not.toBeDisabled());
    expect(mocks.runtimeDiagnosticsProbeMock).toHaveBeenCalledWith({
      ids: createDiagnosticItems().map((item) => item.id),
    });
    expect(mocks.messageSuccessMock).not.toHaveBeenCalled();
    expect(mocks.messageErrorMock).not.toHaveBeenCalled();
  });

  it('reports a generic error when a manual check of all tools fails', async () => {
    render(<BuiltinTools />);
    const checkAllButton = screen.getByRole('button', { name: 'settings.runtimeDiagnostics.checkAll' });
    await waitFor(() => expect(checkAllButton).not.toBeDisabled());
    mocks.runtimeDiagnosticsProbeMock.mockRejectedValueOnce(new Error('IPC unavailable'));

    fireEvent.click(checkAllButton);

    await waitFor(() => expect(mocks.messageErrorMock).toHaveBeenCalledWith('settings.runtimeDiagnostics.checkFailed'));
    expect(mocks.runtimeDiagnosticsProbeMock).toHaveBeenCalledTimes(2);
    expect(mocks.messageSuccessMock).not.toHaveBeenCalled();
  });

  it.each([
    { id: 'uv', label: 'UV' },
    { id: 'python', label: 'Python' },
    { id: 'ziniao-open', label: 'Ziniao CLI' },
  ])('confirms a successful connection test for $label', async ({ id, label }) => {
    render(<BuiltinTools />);
    const checkButton = await screen.findByRole('button', {
      name: `${label} settings.runtimeDiagnostics.actions.check`,
    });
    await waitFor(() => expect(checkButton).not.toBeDisabled());
    const item = createDiagnosticItems().find((candidate) => candidate.id === id)!;
    mocks.runtimeDiagnosticsProbeMock.mockResolvedValueOnce([item]);

    fireEvent.click(checkButton);

    await waitFor(() =>
      expect(mocks.messageSuccessMock).toHaveBeenCalledWith(`settings.agentManagement.testConnectionOnline:${label}`)
    );
    expect(mocks.runtimeDiagnosticsProbeMock).toHaveBeenLastCalledWith({ ids: [id] });
    expect(mocks.runtimeDiagnosticsProbeMock).toHaveBeenCalledTimes(2);
    expect(mocks.messageErrorMock).not.toHaveBeenCalled();
  });

  it.each([
    { id: 'uv', label: 'UV', status: 'missing' },
    { id: 'python', label: 'Python', status: 'failed' },
    { id: 'ziniao-open', label: 'Ziniao CLI', status: 'broken' },
    { id: 'ziniao-open', label: 'Ziniao CLI', status: 'unsupported' },
    { id: 'ziniao-open', label: 'Ziniao CLI', status: 'unknown' },
    { id: 'ziniao-open', label: 'Ziniao CLI', status: 'skipped' },
    { id: 'ziniao-open', label: 'Ziniao CLI', status: 'checking' },
    { id: 'ziniao-open', label: 'Ziniao CLI', status: 'installing' },
  ] satisfies Array<{ id: string; label: string; status: RuntimeDiagnosticStatus }>)(
    'reports a failed connection when $label returns $status',
    async ({ id, label, status }) => {
      render(<BuiltinTools />);
      const checkButton = await screen.findByRole('button', {
        name: `${label} settings.runtimeDiagnostics.actions.check`,
      });
      await waitFor(() => expect(checkButton).not.toBeDisabled());
      const item = createDiagnosticItems().find((candidate) => candidate.id === id)!;
      mocks.runtimeDiagnosticsProbeMock.mockResolvedValueOnce([Object.assign(item, { status })]);

      fireEvent.click(checkButton);

      await waitFor(() =>
        expect(mocks.messageErrorMock).toHaveBeenCalledWith(`settings.runtimeDiagnostics.testConnectionFailed:${label}`)
      );
      expect(mocks.messageSuccessMock).not.toHaveBeenCalled();
    }
  );

  it('reports a failed connection when the selected tool is missing from the response', async () => {
    render(<BuiltinTools />);
    const checkButton = await screen.findByRole('button', {
      name: 'Ziniao CLI settings.runtimeDiagnostics.actions.check',
    });
    await waitFor(() => expect(checkButton).not.toBeDisabled());
    mocks.runtimeDiagnosticsProbeMock.mockResolvedValueOnce([createDiagnosticItems()[0]]);

    fireEvent.click(checkButton);

    await waitFor(() =>
      expect(mocks.messageErrorMock).toHaveBeenCalledWith('settings.runtimeDiagnostics.testConnectionFailed:Ziniao CLI')
    );
    expect(mocks.messageSuccessMock).not.toHaveBeenCalled();
  });

  it('shows only CLI version numbers and omits command, path, and check-time details', async () => {
    const items = createDiagnosticItems().map((item) => {
      if (item.id === 'uv') {
        return Object.assign(item, { versionOutput: 'uv 0.11.31 (b7fdec626 2026-07-21 x86_64-pc-windows-msvc)' });
      }
      if (item.id === 'beisen-cli') {
        return Object.assign(item, {
          versionOutput: 'beisen-cli version 1.0.10 (built 2026-09-01)\nFetching API metadata...',
          latestVersion: '1.0.11',
        });
      }
      return item;
    });
    mocks.runtimeDiagnosticsListMock.mockResolvedValue(items);
    render(<BuiltinTools />);

    const uv = await screen.findByRole('group', { name: 'UV' });
    const python = screen.getByRole('group', { name: 'Python' });
    const beisen = screen.getByRole('group', { name: 'Beisen CLI' });
    await waitFor(() => expect(within(beisen).getByText('1.0.10')).toBeInTheDocument());
    for (const runtime of [uv, python]) {
      expect(within(runtime).queryByText('settings.runtimeDiagnostics.columns.version')).not.toBeInTheDocument();
      expect(within(runtime).queryByText('settings.runtimeDiagnostics.columns.latestVersion')).not.toBeInTheDocument();
    }
    expect(uv).not.toHaveTextContent('0.11.31');
    expect(python).not.toHaveTextContent('3.14');
    expect(within(beisen).getByText('1.0.11')).toBeInTheDocument();
    expect(screen.queryByText(/b7fdec626|built 2026|Fetching API metadata/)).not.toBeInTheDocument();
    expect(screen.queryByText(/C:\\AionUi/)).not.toBeInTheDocument();
    expect(screen.queryByText('settings.runtimeDiagnostics.columns.command')).not.toBeInTheDocument();
    expect(screen.queryByText('settings.runtimeDiagnostics.columns.path')).not.toBeInTheDocument();
    expect(screen.queryByText('settings.runtimeDiagnostics.columns.lastChecked')).not.toBeInTheDocument();
  });

  it('reports a list loading failure without starting a probe', async () => {
    mocks.runtimeDiagnosticsListMock.mockRejectedValue(new Error('IPC unavailable'));
    render(<BuiltinTools />);

    await waitFor(() => expect(mocks.messageErrorMock).toHaveBeenCalledWith('settings.runtimeDiagnostics.loadFailed'));
    expect(mocks.runtimeDiagnosticsProbeMock).not.toHaveBeenCalled();
  });

  it('reloads the tool list after an initial loading failure', async () => {
    mocks.runtimeDiagnosticsListMock.mockRejectedValueOnce(new Error('IPC unavailable'));
    render(<BuiltinTools />);
    const retryButton = screen.getByRole('button', { name: 'settings.runtimeDiagnostics.checkAll' });
    await waitFor(() => expect(retryButton).not.toBeDisabled());

    fireEvent.click(retryButton);

    await waitFor(() => expect(screen.getAllByRole('group')).toHaveLength(11));
    expect(mocks.runtimeDiagnosticsListMock).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(mocks.runtimeDiagnosticsProbeMock).toHaveBeenCalledTimes(1));
    expect(mocks.runtimeDiagnosticsProbeMock).toHaveBeenCalledWith({
      ids: createDiagnosticItems().map((item) => item.id),
    });
  });

  it('prefers installed package metadata and strips prefixes from the latest version', async () => {
    mocks.runtimeDiagnosticsListMock.mockResolvedValue(
      createDiagnosticItems().map((item) =>
        item.id === 'ziniao-open' ? Object.assign(item, { installedVersion: '1.2.3', latestVersion: 'v2.3.4' }) : item
      )
    );
    render(<BuiltinTools />);

    const row = await screen.findByRole('group', { name: 'Ziniao CLI' });
    await waitFor(() => expect(within(row).getByText('1.2.3')).toBeInTheDocument());
    expect(within(row).getByText('2.3.4')).toBeInTheDocument();
    expect(within(row).queryByText('1.0.0')).not.toBeInTheDocument();
  });

  it('reports a connection test failure and allows retrying it', async () => {
    render(<BuiltinTools />);
    const checkButton = await screen.findByRole('button', {
      name: 'Ziniao CLI settings.runtimeDiagnostics.actions.check',
    });
    await waitFor(() => expect(checkButton).not.toBeDisabled());
    mocks.runtimeDiagnosticsProbeMock.mockRejectedValueOnce(new Error('IPC unavailable'));

    fireEvent.click(checkButton);

    await waitFor(() =>
      expect(mocks.messageErrorMock).toHaveBeenCalledWith('settings.runtimeDiagnostics.testConnectionFailed:Ziniao CLI')
    );
    await waitFor(() => expect(checkButton).not.toBeDisabled());
    fireEvent.click(checkButton);
    await waitFor(() =>
      expect(mocks.messageSuccessMock).toHaveBeenCalledWith('settings.agentManagement.testConnectionOnline:Ziniao CLI')
    );
    expect(mocks.runtimeDiagnosticsProbeMock).toHaveBeenCalledTimes(3);
  });

  it.each([
    {
      action: 'single connection test',
      name: 'Ziniao CLI settings.runtimeDiagnostics.actions.check',
      request: 'probe',
    },
    {
      action: 'single installation',
      name: 'Ziniao CLI settings.runtimeDiagnostics.actions.installUpgrade',
      request: 'install',
    },
    { action: 'check all', name: 'settings.runtimeDiagnostics.checkAll', request: 'probe' },
    { action: 'repair unavailable', name: 'settings.runtimeDiagnostics.repairUnavailable', request: 'install' },
  ])('spins only the $action button and clears it after a failure', async ({ action, name, request }) => {
    const items = createDiagnosticItems();
    let rejectRequest!: (error: Error) => void;
    const pendingRequest = new Promise<never>((_resolve, reject) => {
      rejectRequest = reject;
    });
    const requestMock = request === 'probe' ? mocks.runtimeDiagnosticsProbeMock : mocks.runtimeDiagnosticsInstallMock;
    render(<BuiltinTools />);
    const actionButton = await screen.findByRole('button', { name });
    await waitFor(() => expect(actionButton).not.toBeDisabled());
    requestMock.mockReturnValueOnce(pendingRequest);

    fireEvent.click(actionButton);

    expect(screen.getAllByRole('button').filter((button) => button.classList.contains('arco-btn-loading'))).toEqual([
      screen.getByRole('button', { name }),
    ]);
    expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.checkAll' })).toBeDisabled();
    if (action === 'single connection test') {
      expect(
        screen.getByRole('button', { name: 'Ziniao CLI settings.runtimeDiagnostics.actions.installUpgrade' })
      ).toBeDisabled();
    }
    const item = items.find(
      (candidate) => candidate.id === (action === 'repair unavailable' ? 'codex' : 'ziniao-open')
    )!;
    const displayName = action === 'repair unavailable' ? 'Codex CLI' : 'Ziniao CLI';
    const row = screen.getByRole('group', { name: displayName });
    const onDiagnosticStatus = mocks.runtimeDiagnosticsStatusOnMock.mock.calls[0][0] as (
      item: RuntimeDiagnosticItem
    ) => void;
    const onRuntimeStatus = mocks.runtimeLocalStatusOnMock.mock.calls[0][0] as (event: IRuntimeStatusEvent) => void;
    if (action === 'single connection test') {
      act(() => {
        onDiagnosticStatus(items.find((candidate) => candidate.id === 'beisen-cli')!);
        onDiagnosticStatus(items.find((candidate) => candidate.id === 'uv')!);
      });
      expect(screen.getAllByRole('group').map((toolRow) => toolRow.getAttribute('aria-label'))).toEqual(
        BUILTIN_TOOL_DISPLAY_NAMES
      );
    }
    act(() => {
      onDiagnosticStatus(Object.assign({}, item, { status: 'checking' }));
    });
    expect(within(row).getByText(`settings.runtimeDiagnostics.status.${item.status}`)).toBeInTheDocument();
    expect(within(row).queryByText('settings.runtimeDiagnostics.status.checking')).not.toBeInTheDocument();
    act(() => {
      onDiagnosticStatus(Object.assign({}, item, { status: 'installing' }));
    });
    expect(within(row).getByText(`settings.runtimeDiagnostics.status.${item.status}`)).toBeInTheDocument();
    expect(within(row).queryByText('settings.runtimeDiagnostics.status.installing')).not.toBeInTheDocument();
    act(() => {
      onRuntimeStatus({
        resource: 'acp_tool',
        resource_id: item.id,
        scope: { kind: 'custom_agent', id: item.id },
        phase: 'validating',
      });
    });
    expect(within(row).getByText(`settings.runtimeDiagnostics.status.${item.status}`)).toBeInTheDocument();
    expect(
      within(row).getByRole('button', { name: `${displayName} settings.runtimeDiagnostics.actions.check` })
    ).toBeDisabled();
    expect(within(row).queryByText('settings.runtimeDiagnostics.status.checking')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button').filter((button) => button.classList.contains('arco-btn-loading'))).toEqual([
      screen.getByRole('button', { name }),
    ]);
    act(() => {
      onDiagnosticStatus(Object.assign({}, item, { status: 'failed' }));
    });
    expect(within(row).getByText('settings.runtimeDiagnostics.status.failed')).toBeInTheDocument();

    await act(async () => {
      rejectRequest(new Error('IPC unavailable'));
    });

    expect(screen.getAllByRole('button').filter((button) => button.classList.contains('arco-btn-loading'))).toEqual([]);
    const retryButton = screen.getByRole('button', { name });
    expect(retryButton).not.toBeDisabled();
    fireEvent.click(retryButton);
    await waitFor(() => expect(requestMock).toHaveBeenCalledTimes(request === 'probe' ? 3 : 2));
    await waitFor(() =>
      expect(screen.getAllByRole('button').filter((button) => button.classList.contains('arco-btn-loading'))).toEqual(
        []
      )
    );
    expect(within(row).getByText('settings.runtimeDiagnostics.status.ready')).toBeInTheDocument();
  });

  it.each([
    { action: 'connection test', name: 'Ziniao CLI settings.runtimeDiagnostics.actions.check', request: 'probe' },
    {
      action: 'installation',
      name: 'Ziniao CLI settings.runtimeDiagnostics.actions.installUpgrade',
      request: 'install',
    },
  ])('keeps batch upgrade available during a row $action until its result arrives', async ({ name, request }) => {
    const items = createDiagnosticItems().map((item) =>
      item.id === 'ziniao-open' ? Object.assign(item, { latestVersion: '2.0.0', updateAvailable: true }) : item
    );
    const item = items.find((candidate) => candidate.id === 'ziniao-open')!;
    let finishRequest!: (result: RuntimeDiagnosticItem[] | RuntimeDiagnosticBatchInstallResult) => void;
    const pendingRequest = new Promise<RuntimeDiagnosticItem[] | RuntimeDiagnosticBatchInstallResult>((resolve) => {
      finishRequest = resolve;
    });
    const requestMock = request === 'probe' ? mocks.runtimeDiagnosticsProbeMock : mocks.runtimeDiagnosticsInstallMock;
    mocks.runtimeDiagnosticsListMock.mockResolvedValue(items);
    render(<BuiltinTools />);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' })).not.toBeDisabled()
    );
    requestMock.mockReturnValueOnce(pendingRequest);

    fireEvent.click(screen.getByRole('button', { name }));

    const onDiagnosticStatus = mocks.runtimeDiagnosticsStatusOnMock.mock.calls[0][0] as (
      item: RuntimeDiagnosticItem
    ) => void;
    act(() => {
      onDiagnosticStatus(
        Object.assign({}, item, {
          status: request === 'probe' ? 'checking' : 'installing',
          latestVersion: '1.0.0',
          updateAvailable: false,
        })
      );
    });
    expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' })).not.toHaveClass(
      'arco-btn-loading'
    );
    const finalItem = Object.assign({}, item, {
      status: 'ready' as const,
      latestVersion: '1.0.0',
      updateAvailable: false,
    });
    await act(async () => {
      finishRequest(request === 'probe' ? [finalItem] : { failedIds: [], items: [finalItem] });
    });

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' })).toBeDisabled()
    );
    expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' })).not.toHaveClass(
      'arco-btn-loading'
    );
  });

  it('keeps batch upgrade disabled during a row check until a newly discovered update is confirmed', async () => {
    const item = createDiagnosticItems().find((candidate) => candidate.id === 'ziniao-open')!;
    let finishProbe!: (items: RuntimeDiagnosticItem[]) => void;
    render(<BuiltinTools />);
    const checkButton = await screen.findByRole('button', {
      name: 'Ziniao CLI settings.runtimeDiagnostics.actions.check',
    });
    await waitFor(() => expect(checkButton).not.toBeDisabled());
    mocks.runtimeDiagnosticsProbeMock.mockImplementationOnce(
      () =>
        new Promise<RuntimeDiagnosticItem[]>((resolve) => {
          finishProbe = resolve;
        })
    );
    expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' })).toBeDisabled();

    fireEvent.click(checkButton);

    const update = Object.assign({}, item, { latestVersion: '2.0.0', updateAvailable: true });
    const onDiagnosticStatus = mocks.runtimeDiagnosticsStatusOnMock.mock.calls[0][0] as (
      item: RuntimeDiagnosticItem
    ) => void;
    act(() => {
      onDiagnosticStatus(Object.assign({}, update, { status: 'checking' }));
    });
    expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' })).not.toHaveClass(
      'arco-btn-loading'
    );
    await act(async () => {
      finishProbe([update]);
    });

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' })).not.toBeDisabled()
    );
  });

  it('keeps a row disabled until an overlapping batch installation also finishes', async () => {
    const items = createDiagnosticItems()
      .filter((item) => item.id === 'beisen-cli' || item.id === 'ziniao-open')
      .map((item) => Object.assign(item, { latestVersion: '2.0.0', updateAvailable: true }));
    const item = items[0];
    let finishRow!: (result: RuntimeDiagnosticBatchInstallResult) => void;
    let finishBatch!: (result: RuntimeDiagnosticBatchInstallResult) => void;
    mocks.runtimeDiagnosticsListMock.mockResolvedValue(items);
    mocks.runtimeDiagnosticsInstallMock
      .mockImplementationOnce(
        () =>
          new Promise<RuntimeDiagnosticBatchInstallResult>((resolve) => {
            finishRow = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<RuntimeDiagnosticBatchInstallResult>((resolve) => {
            finishBatch = resolve;
          })
      );
    render(<BuiltinTools />);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' })).not.toBeDisabled()
    );

    fireEvent.click(
      screen.getByRole('button', { name: 'Beisen CLI settings.runtimeDiagnostics.actions.installUpgrade' })
    );
    const onDiagnosticStatus = mocks.runtimeDiagnosticsStatusOnMock.mock.calls[0][0] as (
      item: RuntimeDiagnosticItem
    ) => void;
    act(() => {
      onDiagnosticStatus(Object.assign({}, item, { status: 'installing', updateAvailable: false }));
    });
    fireEvent.click(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' }));

    expect(mocks.runtimeDiagnosticsInstallMock.mock.calls.map(([params]) => params)).toEqual([
      { ids: ['beisen-cli'] },
      { ids: ['beisen-cli', 'ziniao-open'] },
    ]);
    const finishedItems = items.map((candidate) =>
      Object.assign({}, candidate, { installedVersion: '2.0.0', updateAvailable: false })
    );
    await act(async () => {
      finishRow({ failedIds: [], items: [finishedItems[0]] });
    });

    expect(
      screen.getByRole('button', { name: 'Beisen CLI settings.runtimeDiagnostics.actions.installUpgrade' })
    ).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Beisen CLI settings.runtimeDiagnostics.actions.check' })).toBeDisabled();
    expect(screen.getAllByRole('button').filter((button) => button.classList.contains('arco-btn-loading'))).toEqual([
      screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' }),
    ]);
    await act(async () => {
      finishBatch({ failedIds: [], items: finishedItems });
    });

    expect(
      screen.getByRole('button', { name: 'Beisen CLI settings.runtimeDiagnostics.actions.installUpgrade' })
    ).not.toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Ziniao CLI settings.runtimeDiagnostics.actions.installUpgrade' })
    ).not.toBeDisabled();
    expect(screen.getAllByRole('button').filter((button) => button.classList.contains('arco-btn-loading'))).toEqual([]);
  });

  it('repairs unavailable runtime diagnostic items', async () => {
    render(<BuiltinTools />);

    const repairButton = await screen.findByRole('button', { name: 'settings.runtimeDiagnostics.repairUnavailable' });
    await waitFor(() => {
      expect(repairButton).not.toBeDisabled();
    });
    fireEvent.click(repairButton);

    await waitFor(() => {
      expect(mocks.runtimeDiagnosticsInstallMock).toHaveBeenCalledWith({ ids: ['codex'] });
    });
  });

  it('offers install/upgrade for the nine CLIs and keeps install/repair for uv and Python', async () => {
    render(<BuiltinTools />);

    await waitFor(() => {
      expect(
        screen.getAllByRole('button', { name: /settings.runtimeDiagnostics.actions.installUpgrade$/ })
      ).toHaveLength(9);
    });
    expect(screen.getByRole('button', { name: 'UV settings.runtimeDiagnostics.actions.repair' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Python settings.runtimeDiagnostics.actions.repair' })
    ).toBeInTheDocument();
  });

  it('upgrades only eligible CLIs while excluding uv, Python, pinned, current and unavailable targets', async () => {
    const overrides: Record<string, Partial<RuntimeDiagnosticItem>> = {
      dws: { updateAvailable: false },
      'googleworkspace-cli': { installable: false },
      'noxinfluencer-cli': { status: 'unsupported' },
      opencode: { status: 'checking' },
      'shopify-cli': { status: 'installing' },
    };
    mocks.runtimeDiagnosticsListMock.mockResolvedValue(
      createDiagnosticItems().map((item) =>
        Object.assign(item, { latestVersion: '2.0.0', updateAvailable: true }, overrides[item.id])
      )
    );
    render(<BuiltinTools />);

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' })).not.toBeDisabled()
    );
    const upgradeButton = screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' });
    fireEvent.click(upgradeButton);

    await waitFor(() => {
      expect(mocks.runtimeDiagnosticsInstallMock).toHaveBeenCalledWith({
        ids: ['beisen-cli', 'officecli', 'ziniao-open'],
      });
    });
  });

  it('disables batch upgrade when no CLI has an eligible update', async () => {
    render(<BuiltinTools />);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.checkAll' })).not.toBeDisabled()
    );

    const upgradeButton = screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' });
    expect(upgradeButton).toBeDisabled();
    fireEvent.click(upgradeButton);
    expect(mocks.runtimeDiagnosticsInstallMock).not.toHaveBeenCalled();
  });

  it('disables batch actions during upgrade and merges the completed CLI versions', async () => {
    const updates = createDiagnosticItems()
      .filter((item) => item.id === 'beisen-cli' || item.id === 'ziniao-open')
      .map((item) => Object.assign(item, { latestVersion: '2.0.0', updateAvailable: true }));
    updates[0].status = 'broken';
    let finishInstall!: (result: RuntimeDiagnosticBatchInstallResult) => void;
    mocks.runtimeDiagnosticsListMock.mockResolvedValue(updates);
    mocks.runtimeDiagnosticsInstallMock.mockImplementation(
      () =>
        new Promise<RuntimeDiagnosticBatchInstallResult>((resolve) => {
          finishInstall = resolve;
        })
    );
    render(<BuiltinTools />);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' })).not.toBeDisabled()
    );
    const upgradeButton = screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' });

    fireEvent.click(upgradeButton);

    expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' })).toHaveClass(
      'arco-btn-loading'
    );
    expect(screen.getAllByRole('button').filter((button) => button.classList.contains('arco-btn-loading'))).toEqual([
      screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' }),
    ]);
    expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.checkAll' })).toBeDisabled();
    const row = screen.getByRole('group', { name: 'Beisen CLI' });
    const onDiagnosticStatus = mocks.runtimeDiagnosticsStatusOnMock.mock.calls[0][0] as (
      item: RuntimeDiagnosticItem
    ) => void;
    const onRuntimeStatus = mocks.runtimeLocalStatusOnMock.mock.calls[0][0] as (event: IRuntimeStatusEvent) => void;
    act(() => {
      onDiagnosticStatus(Object.assign({}, updates[0], { status: 'installing' }));
      onRuntimeStatus({
        resource: 'acp_tool',
        resource_id: updates[0].id,
        scope: { kind: 'custom_agent', id: updates[0].id },
        phase: 'validating',
      });
    });
    expect(within(row).getByText('settings.runtimeDiagnostics.status.broken')).toBeInTheDocument();
    expect(within(row).queryByText('settings.runtimeDiagnostics.status.checking')).not.toBeInTheDocument();
    expect(within(row).queryByText('settings.runtimeDiagnostics.status.installing')).not.toBeInTheDocument();
    await act(async () => {
      finishInstall({
        failedIds: [],
        items: updates.map((item) =>
          Object.assign(item, {
            status: 'ready',
            versionOutput: `${item.command} 2.0.0`,
            installedVersion: '2.0.0',
            updateAvailable: false,
          })
        ),
      });
    });

    expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' })).not.toHaveClass(
      'arco-btn-loading'
    );
    expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' })).toBeDisabled();
    expect(within(screen.getByRole('group', { name: 'Beisen CLI' })).getAllByText('2.0.0')[0]).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'Ziniao CLI' })).getAllByText('2.0.0')[0]).toBeInTheDocument();
    expect(within(row).getByText('settings.runtimeDiagnostics.status.ready')).toBeInTheDocument();
    expect(mocks.messageSuccessMock).not.toHaveBeenCalled();
  });

  it('retains only failed CLI upgrades for retry after a partial batch failure', async () => {
    const beisen = {
      ...createDiagnosticItems().find((item) => item.id === 'beisen-cli')!,
      latestVersion: '2.0.0',
      updateAvailable: true,
    };
    const ziniao = {
      ...createDiagnosticItems().find((item) => item.id === 'ziniao-open')!,
      latestVersion: '2.0.0',
      updateAvailable: true,
    };
    mocks.runtimeDiagnosticsListMock.mockResolvedValue([beisen, ziniao]);
    mocks.runtimeDiagnosticsInstallMock.mockResolvedValueOnce({
      failedIds: ['ziniao-open'],
      items: [
        { ...beisen, installedVersion: '2.0.0', updateAvailable: false },
        { ...ziniao, status: 'failed', error: 'registry request timed out' },
      ],
    });
    render(<BuiltinTools />);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' })).not.toBeDisabled()
    );
    const upgradeButton = screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' });
    fireEvent.click(upgradeButton);
    await waitFor(() =>
      expect(mocks.messageErrorMock).toHaveBeenCalledWith('settings.runtimeDiagnostics.repairFailed')
    );

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' })).not.toBeDisabled()
    );
    fireEvent.click(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' }));

    await waitFor(() => expect(mocks.runtimeDiagnosticsInstallMock).toHaveBeenLastCalledWith({ ids: ['ziniao-open'] }));
  });

  it('allows retrying the pending CLI updates after a batch transport error', async () => {
    mocks.runtimeDiagnosticsListMock.mockResolvedValue(
      createDiagnosticItems().map((item) =>
        item.id === 'ziniao-open' ? Object.assign(item, { latestVersion: '2.0.0', updateAvailable: true }) : item
      )
    );
    mocks.runtimeDiagnosticsInstallMock.mockRejectedValueOnce(new Error('IPC unavailable'));
    render(<BuiltinTools />);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' })).not.toBeDisabled()
    );
    const upgradeButton = screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' });
    fireEvent.click(upgradeButton);
    await waitFor(() =>
      expect(mocks.messageErrorMock).toHaveBeenCalledWith('settings.runtimeDiagnostics.repairFailed')
    );

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' })).not.toBeDisabled()
    );
    fireEvent.click(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' }));

    await waitFor(() => expect(mocks.runtimeDiagnosticsInstallMock).toHaveBeenCalledTimes(2));
    expect(mocks.runtimeDiagnosticsInstallMock).toHaveBeenLastCalledWith({ ids: ['ziniao-open'] });
  });

  it('checks the selected CLI and displays its latest version with an upgrade badge', async () => {
    render(<BuiltinTools />);
    const checkButton = await screen.findByRole('button', {
      name: 'Ziniao CLI settings.runtimeDiagnostics.actions.check',
    });
    await waitFor(() => expect(checkButton).not.toBeDisabled());
    mocks.runtimeDiagnosticsProbeMock.mockResolvedValue([
      {
        ...createDiagnosticItems().find((item) => item.id === 'ziniao-open')!,
        installedVersion: '1.0.0',
        latestVersion: '2.0.0',
        updateAvailable: true,
      },
    ]);

    fireEvent.click(checkButton);

    const row = screen.getByRole('group', { name: 'Ziniao CLI' });
    await waitFor(() => expect(within(row).getByText('2.0.0')).toBeInTheDocument());
    expect(mocks.runtimeDiagnosticsProbeMock).toHaveBeenLastCalledWith({ ids: ['ziniao-open'] });
    expect(
      within(row).getByRole('button', { name: 'Ziniao CLI settings.runtimeDiagnostics.actions.installUpgrade' })
    ).toHaveAccessibleDescription('settings.runtimeDiagnostics.updateAvailable:2.0.0');
    expect(within(row).getByText('settings.runtimeDiagnostics.updateAvailableLabel')).toBeInTheDocument();
  });

  it('displays a pinned CLI installed and latest version without offering an update', async () => {
    mocks.runtimeDiagnosticsListMock.mockResolvedValue(
      createDiagnosticItems().map((item) =>
        item.id === 'codex'
          ? Object.assign(item, { installedVersion: '0.151.0', latestVersion: '0.200.0', updateAvailable: true })
          : item
      )
    );
    render(<BuiltinTools />);

    const row = await screen.findByRole('group', { name: 'Codex CLI' });
    await waitFor(() => expect(within(row).getByText('0.200.0')).toBeInTheDocument());
    expect(within(row).getByText('0.151.0')).toBeInTheDocument();
    expect(within(row).queryByText('settings.runtimeDiagnostics.updateAvailableLabel')).not.toBeInTheDocument();
  });

  it('keeps the installed CLI usable when the latest-version lookup fails', async () => {
    mocks.runtimeDiagnosticsListMock.mockResolvedValue(
      createDiagnosticItems().map((item) =>
        item.id === 'ziniao-open' ? Object.assign(item, { latestVersionError: 'registry request timed out' }) : item
      )
    );
    render(<BuiltinTools />);

    const row = await screen.findByRole('group', { name: 'Ziniao CLI' });
    await waitFor(() =>
      expect(
        within(row).getByRole('button', { name: 'Ziniao CLI settings.runtimeDiagnostics.actions.installUpgrade' })
      ).not.toBeDisabled()
    );
    expect(within(row).getByText('—')).toBeInTheDocument();
    expect(within(row).getByText('1.0.0')).toBeInTheDocument();
  });

  it.each([
    { id: 'uv', label: 'UV' },
    { id: 'python', label: 'Python' },
  ])('confirms a successful installation repair for $label', async ({ id, label }) => {
    const item = createDiagnosticItems().find((candidate) => candidate.id === id)!;
    mocks.runtimeDiagnosticsInstallMock.mockResolvedValueOnce({ failedIds: [], items: [item] });
    render(<BuiltinTools />);
    const installButton = await screen.findByRole('button', {
      name: `${label} settings.runtimeDiagnostics.actions.repair`,
    });
    await waitFor(() => expect(installButton).not.toBeDisabled());

    fireEvent.click(installButton);

    await waitFor(() =>
      expect(mocks.messageSuccessMock).toHaveBeenCalledWith(
        `settings.runtimeDiagnostics.installResult.repairSuccess:${label}`
      )
    );
    expect(mocks.runtimeDiagnosticsInstallMock).toHaveBeenLastCalledWith({ ids: [id] });
    expect(mocks.messageErrorMock).not.toHaveBeenCalled();
  });

  it.each([
    { id: 'uv', label: 'UV', failure: 'unready result' },
    { id: 'python', label: 'Python', failure: 'transport error' },
    { id: 'ziniao-open', label: 'Ziniao CLI', failure: 'transport error' },
    { id: 'uv', label: 'UV', failure: 'empty result' },
    { id: 'ziniao-open', label: 'Ziniao CLI', failure: 'missing target' },
    { id: 'python', label: 'Python', failure: 'ready flagged failed' },
  ])('reports $label installation failure on $failure and allows retrying', async ({ id, label, failure }) => {
    const item = createDiagnosticItems().find((candidate) => candidate.id === id)!;
    const isCli = item.kind === 'managed-node-tool';
    const action = isCli ? 'installUpgrade' : 'repair';
    const operation = isCli ? 'upgrade' : 'repair';
    if (failure === 'transport error') {
      mocks.runtimeDiagnosticsInstallMock.mockRejectedValueOnce(new Error('IPC unavailable'));
    } else {
      const items =
        failure === 'empty result'
          ? []
          : failure === 'missing target'
            ? [createDiagnosticItems()[0]]
            : [Object.assign({}, item, { status: failure === 'unready result' ? 'failed' : 'ready' })];
      mocks.runtimeDiagnosticsInstallMock.mockResolvedValueOnce({
        failedIds: failure === 'ready flagged failed' ? [id] : [],
        items,
      });
    }
    render(<BuiltinTools />);
    const installButton = await screen.findByRole('button', {
      name: `${label} settings.runtimeDiagnostics.actions.${action}`,
    });
    await waitFor(() => expect(installButton).not.toBeDisabled());

    fireEvent.click(installButton);

    await waitFor(() =>
      expect(mocks.messageErrorMock).toHaveBeenCalledWith(
        `settings.runtimeDiagnostics.installResult.${operation}Failed:${label}`
      )
    );
    expect(mocks.messageSuccessMock).not.toHaveBeenCalled();
    const retryButton = screen.getByRole('button', {
      name: `${label} settings.runtimeDiagnostics.actions.${action}`,
    });
    await waitFor(() => expect(retryButton).not.toBeDisabled());
    mocks.runtimeDiagnosticsInstallMock.mockResolvedValueOnce({ failedIds: [], items: [item] });

    fireEvent.click(retryButton);

    await waitFor(() =>
      expect(mocks.messageSuccessMock).toHaveBeenCalledWith(
        `settings.runtimeDiagnostics.installResult.${operation}Success:${label}`
      )
    );
  });

  it('installs the selected CLI and clears the upgrade badge without another probe', async () => {
    const ziniao = createDiagnosticItems().find((item) => item.id === 'ziniao-open')!;
    mocks.runtimeDiagnosticsListMock.mockResolvedValue(
      createDiagnosticItems().map((item) =>
        item.id === 'ziniao-open' ? Object.assign(item, { latestVersion: '2.0.0', updateAvailable: true }) : item
      )
    );
    mocks.runtimeDiagnosticsInstallMock.mockResolvedValue({
      failedIds: [],
      items: [
        {
          ...ziniao,
          versionOutput: undefined,
          installedVersion: '2.0.0',
          latestVersion: '2.0.0',
          updateAvailable: false,
        },
      ],
    });
    render(<BuiltinTools />);
    const installButton = await screen.findByRole('button', {
      name: 'Ziniao CLI settings.runtimeDiagnostics.actions.installUpgrade',
    });
    await waitFor(() => expect(installButton).not.toBeDisabled());

    fireEvent.click(installButton);

    const row = screen.getByRole('group', { name: 'Ziniao CLI' });
    await waitFor(() =>
      expect(
        within(row).getByRole('button', { name: 'Ziniao CLI settings.runtimeDiagnostics.actions.installUpgrade' })
      ).not.toHaveAttribute('aria-description')
    );
    expect(mocks.runtimeDiagnosticsInstallMock).toHaveBeenLastCalledWith({ ids: ['ziniao-open'] });
    expect(mocks.runtimeDiagnosticsProbeMock).toHaveBeenCalledTimes(1);
    expect(within(row).queryByText('settings.runtimeDiagnostics.updateAvailableLabel')).not.toBeInTheDocument();
    expect(mocks.messageSuccessMock).toHaveBeenCalledWith(
      'settings.runtimeDiagnostics.installResult.upgradeSuccess:Ziniao CLI'
    );
  });

  it('shows a CLI installation failure while retaining its latest version and upgrade badge', async () => {
    const ziniao = {
      ...createDiagnosticItems().find((item) => item.id === 'ziniao-open')!,
      installedVersion: '1.0.0',
      latestVersion: '2.0.0',
      updateAvailable: true,
    };
    mocks.runtimeDiagnosticsListMock.mockResolvedValue([ziniao]);
    mocks.runtimeDiagnosticsInstallMock.mockResolvedValue({
      failedIds: ['ziniao-open'],
      items: [{ ...ziniao, status: 'failed', error: 'npm install failed: registry request timed out' }],
    });
    render(<BuiltinTools />);
    const installButton = await screen.findByRole('button', {
      name: 'Ziniao CLI settings.runtimeDiagnostics.actions.installUpgrade',
    });
    await waitFor(() => expect(installButton).not.toBeDisabled());

    fireEvent.click(installButton);

    const row = screen.getByRole('group', { name: 'Ziniao CLI' });
    await waitFor(() => expect(within(row).getByText('settings.runtimeDiagnostics.status.failed')).toBeInTheDocument());
    expect(within(row).getByText('2.0.0')).toBeInTheDocument();
    expect(within(row).getByText('settings.runtimeDiagnostics.updateAvailableLabel')).toBeInTheDocument();
    expect(mocks.messageErrorMock).toHaveBeenCalledWith(
      'settings.runtimeDiagnostics.installResult.upgradeFailed:Ziniao CLI'
    );
  });

  it('shows automatic check switches for only the nine CLIs with OfficeCLI off', async () => {
    render(<BuiltinTools />);

    await waitFor(() => {
      expect(screen.getAllByRole('switch')).toHaveLength(9);
    });
    expect(screen.getByRole('switch', { name: 'Office CLI settings.runtimeDiagnostics.autoCheck' })).not.toBeChecked();
    expect(screen.getByRole('switch', { name: 'Codex CLI settings.runtimeDiagnostics.autoCheck' })).toBeChecked();
  });

  it('saves a CLI switch without starting another diagnostic probe', async () => {
    let finishSave!: (item: RuntimeDiagnosticItem) => void;
    mocks.runtimeDiagnosticsSetBootstrapMock.mockImplementation(
      () =>
        new Promise<RuntimeDiagnosticItem>((resolve) => {
          finishSave = resolve;
        })
    );
    render(<BuiltinTools />);
    const toggle = await screen.findByRole('switch', { name: 'Codex CLI settings.runtimeDiagnostics.autoCheck' });
    await waitFor(() => expect(toggle).not.toBeDisabled());
    fireEvent.click(toggle);

    expect(mocks.runtimeDiagnosticsSetBootstrapMock).toHaveBeenCalledWith({ id: 'codex', enabled: false });
    expect(toggle).toBeDisabled();
    await act(async () => {
      finishSave({ ...createDiagnosticItems().find((item) => item.id === 'codex')!, bootstrapEnabled: false });
    });

    expect(toggle).not.toBeChecked();
    expect(toggle).not.toBeDisabled();
    expect(mocks.runtimeDiagnosticsProbeMock).toHaveBeenCalledTimes(1);
  });

  it.each(['failure response', 'transport error'] as const)(
    'keeps the saved CLI switch value on %s',
    async (failure) => {
      if (failure === 'failure response') {
        mocks.runtimeDiagnosticsSetBootstrapMock.mockResolvedValue(null);
      } else {
        mocks.runtimeDiagnosticsSetBootstrapMock.mockRejectedValue(new Error('settings write failed'));
      }
      render(<BuiltinTools />);
      const toggle = await screen.findByRole('switch', { name: 'Office CLI settings.runtimeDiagnostics.autoCheck' });
      await waitFor(() => expect(toggle).not.toBeDisabled());
      fireEvent.click(toggle);

      await waitFor(() => {
        expect(mocks.messageErrorMock).toHaveBeenCalledWith('settings.runtimeDiagnostics.saveFailed');
        expect(toggle).not.toBeDisabled();
      });
      expect(toggle).not.toBeChecked();
    }
  );
});
