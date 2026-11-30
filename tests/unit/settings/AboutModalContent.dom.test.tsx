/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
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
}));

vi.mock('@/renderer/components/settings/SettingsModal/settingsViewContext', () => ({
  useSettingsViewMode: () => 'modal',
}));

vi.mock('@/renderer/components/settings/SettingsModal/contents/FeedbackReportModal', () => ({
  default: () => null,
}));

import AboutModalContent from '@/renderer/components/settings/SettingsModal/contents/AboutModalContent';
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

function expandRuntimeDiagnostics() {
  fireEvent.click(screen.getByText('settings.runtimeDiagnostics.title'));
}

describe('AboutModalContent update ready state', () => {
  beforeEach(() => {
    vi.stubGlobal('__APP_VERSION__', '2.1.13');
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
    mocks.runtimeDiagnosticsProbeMock.mockResolvedValue(createDiagnosticItems());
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

  it('keeps runtime diagnostics collapsed until the user expands it', async () => {
    render(<AboutModalContent />);

    expect(screen.getByText('settings.runtimeDiagnostics.title')).toBeInTheDocument();
    expect(mocks.runtimeDiagnosticsListMock).not.toHaveBeenCalled();
    expect(mocks.runtimeDiagnosticsProbeMock).not.toHaveBeenCalled();
    expect(screen.queryByText('uv 0.11.31')).not.toBeInTheDocument();

    expandRuntimeDiagnostics();

    await waitFor(() => {
      expect(mocks.runtimeDiagnosticsListMock).toHaveBeenCalledTimes(1);
      expect(mocks.runtimeDiagnosticsProbeMock).toHaveBeenCalledWith({
        ids: expect.arrayContaining(['uv', 'python', 'codex', 'ziniao-open']),
      });
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.checkAll' })).not.toBeDisabled();
    });
    expect(screen.getByText('uv 0.11.31')).toBeInTheDocument();
    expect(screen.getByText('version command failed')).toBeInTheDocument();
  });

  it('repairs unavailable runtime diagnostic items', async () => {
    render(<AboutModalContent />);
    expandRuntimeDiagnostics();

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
    render(<AboutModalContent />);
    expandRuntimeDiagnostics();

    await waitFor(() => {
      expect(
        screen.getAllByRole('button', { name: /settings.runtimeDiagnostics.actions.installUpgrade$/ })
      ).toHaveLength(9);
    });
    expect(screen.getByRole('button', { name: 'uv settings.runtimeDiagnostics.actions.repair' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Python 3.14 settings.runtimeDiagnostics.actions.repair' })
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
    mocks.runtimeDiagnosticsProbeMock.mockResolvedValue(
      createDiagnosticItems().map((item) =>
        Object.assign(item, { latestVersion: '2.0.0', updateAvailable: true }, overrides[item.id])
      )
    );
    render(<AboutModalContent />);
    expandRuntimeDiagnostics();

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
    render(<AboutModalContent />);
    expandRuntimeDiagnostics();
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
    let finishInstall!: (result: RuntimeDiagnosticBatchInstallResult) => void;
    mocks.runtimeDiagnosticsProbeMock.mockResolvedValue(updates);
    mocks.runtimeDiagnosticsInstallMock.mockImplementation(
      () =>
        new Promise<RuntimeDiagnosticBatchInstallResult>((resolve) => {
          finishInstall = resolve;
        })
    );
    render(<AboutModalContent />);
    expandRuntimeDiagnostics();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' })).not.toBeDisabled()
    );
    const upgradeButton = screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' });

    fireEvent.click(upgradeButton);

    expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.upgradeAll' })).toHaveClass(
      'arco-btn-loading'
    );
    expect(screen.getByRole('button', { name: 'settings.runtimeDiagnostics.checkAll' })).toBeDisabled();
    await act(async () => {
      finishInstall({
        failedIds: [],
        items: updates.map((item) =>
          Object.assign(item, {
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
    expect(within(screen.getByRole('group', { name: 'Beisen CLI' })).getByText('beisen-cli 2.0.0')).toBeInTheDocument();
    expect(
      within(screen.getByRole('group', { name: 'Ziniao Open' })).getByText('ziniao-cli 2.0.0')
    ).toBeInTheDocument();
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
    mocks.runtimeDiagnosticsProbeMock.mockResolvedValue([beisen, ziniao]);
    mocks.runtimeDiagnosticsInstallMock.mockResolvedValueOnce({
      failedIds: ['ziniao-open'],
      items: [
        { ...beisen, installedVersion: '2.0.0', updateAvailable: false },
        { ...ziniao, status: 'failed', error: 'registry request timed out' },
      ],
    });
    render(<AboutModalContent />);
    expandRuntimeDiagnostics();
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
    mocks.runtimeDiagnosticsProbeMock.mockResolvedValue(
      createDiagnosticItems().map((item) =>
        item.id === 'ziniao-open' ? Object.assign(item, { latestVersion: '2.0.0', updateAvailable: true }) : item
      )
    );
    mocks.runtimeDiagnosticsInstallMock.mockRejectedValueOnce(new Error('IPC unavailable'));
    render(<AboutModalContent />);
    expandRuntimeDiagnostics();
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
    render(<AboutModalContent />);
    expandRuntimeDiagnostics();
    const checkButton = await screen.findByRole('button', {
      name: 'Ziniao Open settings.runtimeDiagnostics.actions.check',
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

    const row = screen.getByRole('group', { name: 'Ziniao Open' });
    await waitFor(() => expect(within(row).getByText('2.0.0')).toBeInTheDocument());
    expect(mocks.runtimeDiagnosticsProbeMock).toHaveBeenLastCalledWith({ ids: ['ziniao-open'] });
    expect(
      within(row).getByRole('button', { name: 'Ziniao Open settings.runtimeDiagnostics.actions.installUpgrade' })
    ).toHaveAccessibleDescription('settings.runtimeDiagnostics.updateAvailable:2.0.0');
    expect(row.querySelector('.arco-badge-dot')).toBeInTheDocument();
  });

  it('displays the Codex latest version and fixed version without an upgrade badge', async () => {
    mocks.runtimeDiagnosticsProbeMock.mockResolvedValue(
      createDiagnosticItems().map((item) =>
        item.id === 'codex' ? Object.assign(item, { latestVersion: '0.200.0', updateAvailable: true }) : item
      )
    );
    render(<AboutModalContent />);
    expandRuntimeDiagnostics();

    const row = await screen.findByRole('group', { name: 'Codex' });
    await waitFor(() => expect(within(row).getByText('0.200.0')).toBeInTheDocument());
    expect(within(row).getByText('0.151.0')).toBeInTheDocument();
    expect(row.querySelector('.arco-badge-dot')).not.toBeInTheDocument();
  });

  it('shows a latest-version query failure alongside the healthy installed CLI', async () => {
    mocks.runtimeDiagnosticsProbeMock.mockResolvedValue(
      createDiagnosticItems().map((item) =>
        item.id === 'ziniao-open' ? Object.assign(item, { latestVersionError: 'registry request timed out' }) : item
      )
    );
    render(<AboutModalContent />);
    expandRuntimeDiagnostics();

    const row = await screen.findByRole('group', { name: 'Ziniao Open' });
    await waitFor(() =>
      expect(within(row).getByText('settings.runtimeDiagnostics.latestVersionFailed')).toBeInTheDocument()
    );
    expect(within(row).getByText('ziniao-cli 1.0.0')).toBeInTheDocument();
    expect(
      within(row).getByRole('button', { name: 'Ziniao Open settings.runtimeDiagnostics.actions.installUpgrade' })
    ).not.toBeDisabled();
  });

  it('installs the selected CLI and clears the upgrade badge without another probe', async () => {
    const ziniao = createDiagnosticItems().find((item) => item.id === 'ziniao-open')!;
    mocks.runtimeDiagnosticsProbeMock.mockResolvedValue(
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
    render(<AboutModalContent />);
    expandRuntimeDiagnostics();
    const installButton = await screen.findByRole('button', {
      name: 'Ziniao Open settings.runtimeDiagnostics.actions.installUpgrade',
    });
    await waitFor(() => expect(installButton).not.toBeDisabled());

    fireEvent.click(installButton);

    const row = screen.getByRole('group', { name: 'Ziniao Open' });
    await waitFor(() => expect(installButton).not.toHaveAttribute('aria-description'));
    expect(mocks.runtimeDiagnosticsInstallMock).toHaveBeenLastCalledWith({ ids: ['ziniao-open'] });
    expect(mocks.runtimeDiagnosticsProbeMock).toHaveBeenCalledTimes(1);
    expect(row.querySelector('.arco-badge-dot')).not.toBeInTheDocument();
  });

  it('shows a CLI installation failure while retaining its latest version and upgrade badge', async () => {
    const ziniao = {
      ...createDiagnosticItems().find((item) => item.id === 'ziniao-open')!,
      installedVersion: '1.0.0',
      latestVersion: '2.0.0',
      updateAvailable: true,
    };
    mocks.runtimeDiagnosticsProbeMock.mockResolvedValue([ziniao]);
    mocks.runtimeDiagnosticsInstallMock.mockResolvedValue({
      failedIds: ['ziniao-open'],
      items: [{ ...ziniao, status: 'failed', error: 'npm install failed: registry request timed out' }],
    });
    render(<AboutModalContent />);
    expandRuntimeDiagnostics();
    const installButton = await screen.findByRole('button', {
      name: 'Ziniao Open settings.runtimeDiagnostics.actions.installUpgrade',
    });
    await waitFor(() => expect(installButton).not.toBeDisabled());

    fireEvent.click(installButton);

    const row = screen.getByRole('group', { name: 'Ziniao Open' });
    await waitFor(() =>
      expect(within(row).getByText('npm install failed: registry request timed out')).toBeInTheDocument()
    );
    expect(within(row).getByText('2.0.0')).toBeInTheDocument();
    expect(row.querySelector('.arco-badge-dot')).toBeInTheDocument();
  });

  it('shows automatic check switches for only the nine CLIs with OfficeCLI off', async () => {
    render(<AboutModalContent />);
    expandRuntimeDiagnostics();

    await waitFor(() => {
      expect(screen.getAllByRole('switch')).toHaveLength(9);
    });
    expect(screen.getByRole('switch', { name: 'OfficeCLI settings.runtimeDiagnostics.autoCheck' })).not.toBeChecked();
    expect(screen.getByRole('switch', { name: 'Codex settings.runtimeDiagnostics.autoCheck' })).toBeChecked();
  });

  it('saves a CLI switch without starting another diagnostic probe', async () => {
    let finishSave!: (item: RuntimeDiagnosticItem) => void;
    mocks.runtimeDiagnosticsSetBootstrapMock.mockImplementation(
      () =>
        new Promise<RuntimeDiagnosticItem>((resolve) => {
          finishSave = resolve;
        })
    );
    render(<AboutModalContent />);
    expandRuntimeDiagnostics();
    const toggle = await screen.findByRole('switch', { name: 'Codex settings.runtimeDiagnostics.autoCheck' });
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
      render(<AboutModalContent />);
      expandRuntimeDiagnostics();
      const toggle = await screen.findByRole('switch', { name: 'OfficeCLI settings.runtimeDiagnostics.autoCheck' });
      await waitFor(() => expect(toggle).not.toBeDisabled());
      fireEvent.click(toggle);

      await waitFor(() => {
        expect(mocks.messageErrorMock).toHaveBeenCalledWith('settings.runtimeDiagnostics.saveFailed');
        expect(toggle).not.toBeDisabled();
      });
      expect(toggle).not.toBeChecked();
    }
  );

  it('removes the runtime diagnostic summary copy action', async () => {
    render(<AboutModalContent />);
    expandRuntimeDiagnostics();
    await screen.findByRole('button', { name: 'settings.runtimeDiagnostics.checkAll' });

    expect(screen.queryByRole('button', { name: 'settings.runtimeDiagnostics.copySummary' })).not.toBeInTheDocument();
  });
});
