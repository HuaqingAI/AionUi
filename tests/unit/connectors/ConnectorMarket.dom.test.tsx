/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { Message } from '@arco-design/web-react';
import type {
  ConnectorCatalogItem,
  ConnectorCatalogResponse,
  ConnectorDetail,
  ConnectorInstalledItem,
  ConnectorUpdateCheckResult,
} from '@/common/types/agent/connector';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  icon: vi.fn(),
  get: vi.fn(),
  installed: vi.fn(),
  uninstall: vi.fn(),
  bundleStatus: vi.fn(),
  checkUpdates: vi.fn(),
  credentialsSchema: vi.fn(),
  updateCredentials: vi.fn(),
  install: vi.fn(),
  openExternalUrl: vi.fn(),
}));

vi.mock('@/common', () => ({
  ipcBridge: {
    connectors: {
      list: { invoke: mocks.list },
      icon: { invoke: mocks.icon },
      get: { invoke: mocks.get },
      installed: { invoke: mocks.installed },
      uninstall: { invoke: mocks.uninstall },
      bundleStatus: { invoke: mocks.bundleStatus },
      checkUpdates: { invoke: mocks.checkUpdates },
      credentialsSchema: { invoke: mocks.credentialsSchema },
      updateCredentials: { invoke: mocks.updateCredentials },
      install: { invoke: mocks.install },
    },
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number; downloaded?: string; total?: string }) => {
      if (key === 'settings.connectorMarket.skillsCount') return `${options?.count} 个技能`;
      if (key === 'settings.connectorMarket.cli') return 'CLI';
      if (key === 'settings.connectorMarket.mcp') return 'MCP';
      if (key === 'settings.connectorMarket.downloadProgress') return `${options?.downloaded} / ${options?.total}`;
      return key;
    },
    i18n: { language: 'zh-CN' },
  }),
}));

vi.mock('@/renderer/utils/platform', () => ({
  openExternalUrl: mocks.openExternalUrl,
}));

vi.mock('@/renderer/pages/settings/components/SettingsPageWrapper', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import ConnectorMarket from '@/renderer/pages/ConnectorMarket';
import ConnectorDetailPage from '@/renderer/pages/ConnectorMarket/ConnectorDetailPage';
import ConnectorSettings from '@/renderer/pages/settings/ConnectorSettings';
import ConnectorCredentialsModal from '@/renderer/pages/ConnectorMarket/ConnectorCredentialsModal';

class MarketIntersectionObserver implements IntersectionObserver {
  static instances: MarketIntersectionObserver[] = [];
  readonly root: Element | Document | null;
  readonly rootMargin: string;
  readonly thresholds = [0];
  readonly targets = new Set<Element>();

  constructor(
    private readonly callback: IntersectionObserverCallback,
    options?: IntersectionObserverInit
  ) {
    this.root = options?.root ?? null;
    this.rootMargin = options?.rootMargin ?? '0px';
    MarketIntersectionObserver.instances.push(this);
  }

  observe(target: Element): void {
    this.targets.add(target);
  }

  unobserve(target: Element): void {
    this.targets.delete(target);
  }

  disconnect(): void {
    this.targets.clear();
  }

  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }

  notify(target: Element): void {
    this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this);
  }
}

function LocationProbe(): React.ReactElement {
  const location = useLocation();
  return <output data-testid='route'>{location.pathname}</output>;
}

const items: ConnectorCatalogItem[] = Array.from({ length: 48 }, (_, index) => ({
  id: `connector-${index + 1}`,
  name: `connector-${index + 1}`,
  description: `Description ${index + 1}`,
  display: {
    nameZh: `连接器 ${index + 1}`,
    descriptionZh: `连接器描述 ${index + 1}`,
  },
  hasMcp: true,
  hasCli: false,
  hasSkills: false,
  hasIcon: false,
  hasTokenSchema: false,
  skillCount: 0,
}));

const credentialsSchema = {
  title: 'Connector API credentials',
  fields: [{ key: 'API_KEY', type: 'password', label: 'API key', required: true }],
};

const installedWithCredentials: ConnectorInstalledItem = {
  ...items[0],
  id: 'configured-connector',
  hasTokenSchema: true,
  installedAt: 1,
  installedMcpServers: ['configured-connector'],
  installedSkills: [],
  cliInstalled: false,
  sourceBundleSha256: 'bundle',
};

function renderMarket(initialEntry = '/connectors-market'): void {
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <LocationProbe />
        <Routes>
          <Route path='/connectors-market' element={<ConnectorMarket />} />
          <Route path='/connectors-market/:id' element={<ConnectorDetailPage />} />
          <Route path='/settings/connectors' element={<ConnectorSettings />} />
        </Routes>
      </MemoryRouter>
    </SWRConfig>
  );
}

function renderDetail(): void {
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <MemoryRouter initialEntries={['/connectors-market/lingxing']}>
        <Routes>
          <Route path='/connectors-market/:id' element={<ConnectorDetailPage />} />
        </Routes>
      </MemoryRouter>
    </SWRConfig>
  );
}

function notifyLoadMore(): void {
  const target = screen.getByTestId('connector-market-load-more');
  const observer = MarketIntersectionObserver.instances.find((candidate) => candidate.targets.has(target));
  if (!observer) throw new Error('The connector load-more sentinel must be observed');
  observer.notify(target);
}

describe('ConnectorMarket page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cleanup();
    MarketIntersectionObserver.instances = [];
    vi.stubGlobal('IntersectionObserver', MarketIntersectionObserver);
    mocks.list.mockResolvedValue({ items, total: items.length, bundleSha256: 'bundle', origin: 'builtin' });
    mocks.icon.mockResolvedValue({});
    mocks.get.mockResolvedValue({});
    mocks.installed.mockResolvedValue([]);
    mocks.uninstall.mockResolvedValue({ success: true });
    mocks.bundleStatus.mockResolvedValue({ phase: 'ready', downloadedBytes: 0 });
    mocks.checkUpdates.mockResolvedValue({ checkedAt: 1, changed: false, bundleSha256: 'bundle', updates: [] });
    mocks.credentialsSchema.mockResolvedValue(credentialsSchema);
    mocks.updateCredentials.mockResolvedValue({ warnings: [] });
    mocks.install.mockResolvedValue({ warnings: [] });
    mocks.openExternalUrl.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('renders one page first and navigates to installed connectors', async () => {
    renderMarket();

    await screen.findByText('连接器 1');
    expect(screen.getByText('连接器 24')).toBeInTheDocument();
    expect(screen.queryByText('连接器 25')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'settings.connectorMarket.myConnectors' }));
    expect(screen.getByTestId('route')).toHaveTextContent('/settings/connectors');
  });

  it('shows the first-download notice and live progress until the connector catalog is initialized', async () => {
    let finishDownload!: (result: ConnectorCatalogResponse) => void;
    mocks.list.mockReturnValue(
      new Promise<ConnectorCatalogResponse>((resolve) => {
        finishDownload = resolve;
      })
    );
    mocks.bundleStatus.mockResolvedValue({
      phase: 'downloading',
      downloadedBytes: 150 * 1024 ** 2,
      totalBytes: 300 * 1024 ** 2,
    });
    renderMarket();

    expect(await screen.findByText('150 MB / 300 MB')).toBeInTheDocument();
    expect(screen.getByText('settings.connectorMarket.firstDownloadHint')).toBeInTheDocument();

    await act(async () => finishDownload({ items, total: items.length, bundleSha256: 'bundle', origin: 'remote' }));
    await screen.findByText('连接器 1');
    expect(screen.queryByText('settings.connectorMarket.firstDownloadHint')).not.toBeInTheDocument();
  });

  it('keeps download failure retryable and does not restart without a user action', async () => {
    mocks.list.mockRejectedValueOnce(new Error('Download interrupted'));
    renderMarket();

    await screen.findByText('settings.connectorMarket.loadFailed');
    expect(mocks.list).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));

    await screen.findByText('连接器 1');
    expect(mocks.list).toHaveBeenCalledTimes(2);
  });

  it('shows a neutral initialization status while opening the cached connector bundle', async () => {
    mocks.list.mockReturnValue(new Promise<ConnectorCatalogResponse>(() => undefined));
    mocks.bundleStatus.mockResolvedValue({ phase: 'initializing', downloadedBytes: 0 });
    renderMarket();

    await waitFor(() => expect(mocks.bundleStatus).toHaveBeenCalled());
    expect(screen.getByText('settings.connectorMarket.initializing')).toBeInTheDocument();
    expect(screen.queryByText('settings.connectorMarket.firstDownloadHint')).not.toBeInTheDocument();
  });

  it('checks connector updates only on click and prevents duplicate checks while downloading', async () => {
    let finishCheck!: (result: ConnectorUpdateCheckResult) => void;
    mocks.checkUpdates.mockReturnValue(
      new Promise<ConnectorUpdateCheckResult>((resolve) => {
        finishCheck = resolve;
      })
    );
    mocks.bundleStatus.mockResolvedValue({ phase: 'downloading', downloadedBytes: 1, totalBytes: 10 });
    const showSuccess = vi.spyOn(Message, 'success').mockImplementation(() => vi.fn());
    renderMarket('/settings/connectors');
    await screen.findByText('settings.connectorSettings.empty');
    expect(mocks.checkUpdates).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'settings.connectorSettings.checkUpdates' }));
    const checkingButton = await screen.findByRole('button', { name: 'settings.connectorSettings.checkingUpdates' });
    fireEvent.click(checkingButton);
    expect(checkingButton).toBeDisabled();
    expect(mocks.checkUpdates).toHaveBeenCalledTimes(1);

    await act(async () =>
      finishCheck({ checkedAt: 1, changed: true, bundleSha256: 'new-bundle', updates: items.slice(0, 1) })
    );
    await waitFor(() => expect(showSuccess).toHaveBeenCalledWith('settings.connectorSettings.updatesAvailable'));
    expect(screen.getByRole('button', { name: 'settings.connectorSettings.checkUpdates' })).toBeEnabled();
  });

  it('explains a failed update check and allows a new manual check', async () => {
    mocks.checkUpdates.mockRejectedValueOnce(new Error('Network unavailable'));
    const showError = vi.spyOn(Message, 'error').mockImplementation(() => vi.fn());
    const showSuccess = vi.spyOn(Message, 'success').mockImplementation(() => vi.fn());
    renderMarket('/settings/connectors');
    await screen.findByText('settings.connectorSettings.empty');
    fireEvent.click(screen.getByRole('button', { name: 'settings.connectorSettings.checkUpdates' }));

    await waitFor(() => expect(showError).toHaveBeenCalledWith('settings.connectorSettings.checkUpdatesFailed'));
    fireEvent.click(screen.getByRole('button', { name: 'settings.connectorSettings.checkUpdates' }));

    await waitFor(() => expect(showSuccess).toHaveBeenCalledWith('settings.connectorSettings.upToDate'));
    expect(mocks.checkUpdates).toHaveBeenCalledTimes(2);
  });

  it('appends the next page when the scroll sentinel becomes visible', async () => {
    renderMarket();
    await screen.findByText('连接器 1');

    await act(async () => notifyLoadMore());

    await waitFor(() => expect(screen.getByText('连接器 25')).toBeInTheDocument());
    expect(screen.getByText('连接器 48')).toBeInTheDocument();
  });

  it('shows localized installed connector names, release versions, capabilities after skills and descriptions', async () => {
    const installed: ConnectorInstalledItem = {
      ...items[0],
      name: 'qq-mail',
      version: '2.0.0+wb.latest',
      installedVersion: '1.2.3+wb.installed',
      hasCli: true,
      display: { nameZh: 'QQ邮箱', descriptionZh: '通过 WorkBuddy 收发和管理邮箱消息。' },
      installedAt: 1,
      installedMcpServers: ['qq-mail'],
      installedSkills: ['mail', 'search'],
      cliInstalled: true,
      sourceBundleSha256: 'bundle',
      status: 'installed',
    };
    mocks.installed.mockResolvedValue([installed]);
    renderMarket();
    fireEvent.click(screen.getByRole('button', { name: 'settings.connectorMarket.myConnectors' }));

    await screen.findByText('QQ邮箱');
    const metadata = screen.getByText('1.2.3 · 2 个技能').parentElement;
    expect(metadata).toHaveTextContent('1.2.3 · 2 个技能CLIMCP');
    expect(within(metadata!).getByText('CLI')).toBeInTheDocument();
    expect(within(metadata!).getByText('MCP')).toBeInTheDocument();
    expect(screen.getByText('通过 华青智能助手 收发和管理邮箱消息。')).toBeInTheDocument();
    expect(screen.queryByText('installed')).not.toBeInTheDocument();
    expect(screen.queryByText(/\+wb\./)).not.toBeInTheDocument();
  });

  it('allows newly added skills to be installed when upgrading an older connector without skills', async () => {
    const installed: ConnectorInstalledItem = {
      ...installedWithCredentials,
      hasTokenSchema: false,
      installedVersion: '1.0.0',
      hasSkills: false,
      updateAvailable: true,
    };
    mocks.installed.mockResolvedValueOnce([installed]).mockResolvedValue([
      {
        ...installed,
        installedVersion: '2.0.0',
        hasSkills: true,
        skillCount: 1,
        installedSkills: ['connector-new-skill'],
        updateAvailable: false,
      },
    ]);
    vi.spyOn(Message, 'success').mockImplementation(() => vi.fn());
    renderMarket('/settings/connectors');
    fireEvent.click(await screen.findByRole('button', { name: 'settings.connectorSettings.upgrade' }));

    await screen.findByText('2.0.0 · 1 个技能');
    expect(mocks.install).toHaveBeenCalledWith({
      connectorId: installed.id,
      installMcp: installed.hasMcp,
      installCli: installed.hasCli,
    });
  });

  it('shows an installed connector icon and falls back when its image cannot load', async () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    const installed: ConnectorInstalledItem = {
      ...items[0],
      id: 'installed-with-icon',
      hasIcon: true,
      installedAt: 1,
      installedMcpServers: [],
      installedSkills: [],
      cliInstalled: false,
      sourceBundleSha256: 'bundle',
    };
    const iconUrl = 'data:image/png;base64,aWNvbg==';
    mocks.icon.mockResolvedValue({ dataUrl: iconUrl });
    mocks.installed.mockResolvedValue([installed]);
    renderMarket();
    fireEvent.click(screen.getByRole('button', { name: 'settings.connectorMarket.myConnectors' }));

    const row = await screen.findByRole('listitem');
    await waitFor(() => expect(row.querySelector('img')).toHaveAttribute('src', iconUrl));
    fireEvent.error(row.querySelector('img')!);

    expect(row.querySelector('img')).not.toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'settings.connectorSettings.uninstall' })).toBeEnabled();
  });

  it('loads a previously unavailable installed icon after a manual catalog update', async () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    const installed: ConnectorInstalledItem = {
      ...items[0],
      id: 'installed-icon-after-update',
      hasIcon: true,
      installedAt: 1,
      installedMcpServers: [],
      installedSkills: [],
      cliInstalled: false,
      sourceBundleSha256: 'bundle',
    };
    const iconUrl = 'data:image/png;base64,cmVmcmVzaGVk';
    mocks.installed.mockResolvedValueOnce([installed]).mockResolvedValue([{ ...installed }]);
    mocks.icon.mockResolvedValueOnce({}).mockResolvedValue({ dataUrl: iconUrl });
    vi.spyOn(Message, 'success').mockImplementation(() => vi.fn());
    renderMarket('/settings/connectors');

    const row = await screen.findByRole('listitem');
    await waitFor(() => expect(mocks.icon).toHaveBeenCalledWith({ id: installed.id }));
    expect(row.querySelector('img')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'settings.connectorSettings.checkUpdates' }));

    await waitFor(() => expect(row.querySelector('img')).toHaveAttribute('src', iconUrl));
  });

  it('configures credentials on the settings page using only the dedicated update API', async () => {
    mocks.installed.mockResolvedValue([installedWithCredentials]);
    vi.spyOn(Message, 'success').mockImplementation(() => vi.fn());
    renderMarket('/settings/connectors');
    fireEvent.click(await screen.findByRole('button', { name: 'settings.connectorSettings.configure' }));

    const input = await screen.findByLabelText('API key');
    expect(input).toHaveAttribute('type', 'password');
    expect(input).toHaveValue('');
    fireEvent.change(input, { target: { value: 'replacement-test-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mocks.updateCredentials).toHaveBeenCalledWith({
      connectorId: 'configured-connector',
      credentials: { API_KEY: 'replacement-test-key' },
    });
    expect(mocks.install).not.toHaveBeenCalled();
    expect(mocks.get).not.toHaveBeenCalled();
    expect(screen.getByTestId('route')).toHaveTextContent('/settings/connectors');
  });

  it('rejects missing required credentials before submitting an update', async () => {
    mocks.installed.mockResolvedValue([installedWithCredentials]);
    const showError = vi.spyOn(Message, 'error').mockImplementation(() => vi.fn());
    renderMarket('/settings/connectors');
    fireEvent.click(await screen.findByRole('button', { name: 'settings.connectorSettings.configure' }));
    const input = await screen.findByLabelText('API key');
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

    expect(showError).toHaveBeenCalledWith('settings.connectorMarket.credentialsRequired');
    expect(mocks.updateCredentials).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('prevents repeated metadata requests and duplicate credential saves while pending', async () => {
    let finishSchema!: (schema: typeof credentialsSchema) => void;
    let finishSave!: (result: { warnings: string[] }) => void;
    mocks.installed.mockResolvedValue([installedWithCredentials]);
    mocks.credentialsSchema.mockReturnValue(
      new Promise<typeof credentialsSchema>((resolve) => {
        finishSchema = resolve;
      })
    );
    mocks.updateCredentials.mockReturnValue(
      new Promise<{ warnings: string[] }>((resolve) => {
        finishSave = resolve;
      })
    );
    vi.spyOn(Message, 'success').mockImplementation(() => vi.fn());
    renderMarket('/settings/connectors');
    const configure = await screen.findByRole('button', { name: 'settings.connectorSettings.configure' });
    fireEvent.click(configure);
    fireEvent.click(configure);
    expect(mocks.credentialsSchema).toHaveBeenCalledTimes(1);
    await act(async () => finishSchema(credentialsSchema));
    fireEvent.change(await screen.findByLabelText('API key'), { target: { value: 'pending-test-key' } });
    const save = screen.getByRole('button', { name: 'common.save' });
    fireEvent.click(save);
    fireEvent.click(save);

    expect(save).toBeDisabled();
    expect(screen.getByRole('button', { name: 'common.cancel' })).toBeDisabled();
    expect(mocks.updateCredentials).toHaveBeenCalledTimes(1);
    await act(async () => finishSave({ warnings: [] }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('keeps a failed credential update retryable without exposing the server error', async () => {
    mocks.installed.mockResolvedValue([installedWithCredentials]);
    mocks.updateCredentials.mockRejectedValueOnce(new Error('Secret must never appear in the error notification'));
    const showError = vi.spyOn(Message, 'error').mockImplementation(() => vi.fn());
    vi.spyOn(Message, 'success').mockImplementation(() => vi.fn());
    renderMarket('/settings/connectors');
    fireEvent.click(await screen.findByRole('button', { name: 'settings.connectorSettings.configure' }));
    const input = await screen.findByLabelText('API key');
    fireEvent.change(input, { target: { value: 'retry-test-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

    await waitFor(() => expect(showError).toHaveBeenCalledWith('common.saveFailed'));
    expect(input).toHaveValue('retry-test-key');
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mocks.updateCredentials).toHaveBeenCalledTimes(2);
  });

  it('clears entered credentials when the modal is cancelled and reopened', async () => {
    mocks.installed.mockResolvedValue([installedWithCredentials]);
    renderMarket('/settings/connectors');
    fireEvent.click(await screen.findByRole('button', { name: 'settings.connectorSettings.configure' }));
    fireEvent.change(await screen.findByLabelText('API key'), { target: { value: 'cancelled-test-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'settings.connectorSettings.configure' }));

    expect(await screen.findByLabelText('API key')).toHaveValue('');
    expect(mocks.updateCredentials).not.toHaveBeenCalled();
    expect(mocks.install).not.toHaveBeenCalled();
  });

  it('discards credential inputs when changing connectors or leaving the page', async () => {
    const submit = vi.fn().mockResolvedValue(undefined);
    const view = render(
      <ConnectorCredentialsModal
        key='first'
        schema={credentialsSchema}
        onCancel={(): void => undefined}
        onSubmit={submit}
      />
    );
    fireEvent.change(await screen.findByLabelText('API key'), { target: { value: 'first-connector-test-key' } });
    view.rerender(
      <ConnectorCredentialsModal
        key='second'
        schema={credentialsSchema}
        onCancel={(): void => undefined}
        onSubmit={submit}
      />
    );

    expect(await screen.findByLabelText('API key')).toHaveValue('');
    view.unmount();
    expect(screen.queryByLabelText('API key')).not.toBeInTheDocument();
    expect(submit).not.toHaveBeenCalled();
  });

  it('reports unavailable credential metadata and allows fetching it again without reinstalling', async () => {
    mocks.installed.mockResolvedValue([installedWithCredentials]);
    mocks.credentialsSchema.mockRejectedValueOnce(new Error('Metadata is unavailable'));
    const showError = vi.spyOn(Message, 'error').mockImplementation(() => vi.fn());
    renderMarket('/settings/connectors');
    fireEvent.click(await screen.findByRole('button', { name: 'settings.connectorSettings.configure' }));

    await waitFor(() => expect(showError).toHaveBeenCalledWith('settings.connectorSettings.credentialsLoadFailed'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'settings.connectorSettings.configure' }));

    expect(await screen.findByLabelText('API key')).toHaveValue('');
    expect(mocks.install).not.toHaveBeenCalled();
  });

  it('does not allow saving a connector with no supported credential fields', async () => {
    mocks.installed.mockResolvedValue([installedWithCredentials]);
    mocks.credentialsSchema.mockResolvedValue({});
    const showError = vi.spyOn(Message, 'error').mockImplementation(() => vi.fn());
    renderMarket('/settings/connectors');
    fireEvent.click(await screen.findByRole('button', { name: 'settings.connectorSettings.configure' }));

    await waitFor(() => expect(showError).toHaveBeenCalledWith('settings.connectorMarket.credentialsUnavailable'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mocks.updateCredentials).not.toHaveBeenCalled();
  });

  it('supports required credential properties from JSON Schema', async () => {
    mocks.installed.mockResolvedValue([installedWithCredentials]);
    mocks.credentialsSchema.mockResolvedValue({
      properties: { API_KEY: { type: 'string', format: 'password', title: 'Property API key' } },
      required: ['API_KEY'],
    });
    const showError = vi.spyOn(Message, 'error').mockImplementation(() => vi.fn());
    renderMarket('/settings/connectors');
    fireEvent.click(await screen.findByRole('button', { name: 'settings.connectorSettings.configure' }));
    const input = await screen.findByLabelText('Property API key');
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

    expect(input).toHaveAttribute('type', 'password');
    expect(showError).toHaveBeenCalledWith('settings.connectorMarket.credentialsRequired');
    expect(mocks.updateCredentials).not.toHaveBeenCalled();
  });

  it.each([
    { failure: 'directory in use', message: 'settings.connectorSettings.directoryInUse' },
    { failure: 'unknown error', message: 'settings.connectorSettings.uninstallFailed' },
  ])(
    'keeps the connector installed and explains an uninstall failure caused by $failure',
    async ({ failure, message }) => {
      const installed: ConnectorInstalledItem = {
        ...items[0],
        installedAt: 1,
        installedMcpServers: [],
        installedSkills: [],
        cliInstalled: true,
        sourceBundleSha256: 'bundle',
      };
      mocks.installed.mockResolvedValue([installed]);
      if (failure === 'directory in use') {
        mocks.uninstall.mockResolvedValue({ success: false, errorCode: 'directory_in_use' });
      } else {
        mocks.uninstall.mockRejectedValue(new Error('Bridge provider failed'));
      }
      const showError = vi.spyOn(Message, 'error').mockImplementation(() => vi.fn());
      const showSuccess = vi.spyOn(Message, 'success').mockImplementation(() => vi.fn());
      renderMarket();
      fireEvent.click(screen.getByRole('button', { name: 'settings.connectorMarket.myConnectors' }));
      await screen.findByText('连接器 1');

      fireEvent.click(screen.getByRole('button', { name: 'settings.connectorSettings.uninstall' }));

      await waitFor(() => expect(showError).toHaveBeenCalledWith(message));
      expect(showSuccess).not.toHaveBeenCalled();
      expect(mocks.installed).toHaveBeenCalledTimes(1);
      expect(screen.getByText('连接器 1')).toBeInTheDocument();
    }
  );

  it('allows keyboard uninstall through the icon button and refreshes the installed list', async () => {
    const user = userEvent.setup();
    const installed: ConnectorInstalledItem = {
      ...items[0],
      installedAt: 1,
      installedMcpServers: [],
      installedSkills: [],
      cliInstalled: true,
      sourceBundleSha256: 'bundle',
    };
    mocks.installed.mockResolvedValueOnce([installed]).mockResolvedValue([]);
    const showSuccess = vi.spyOn(Message, 'success').mockImplementation(() => vi.fn());
    const showError = vi.spyOn(Message, 'error').mockImplementation(() => vi.fn());
    renderMarket();
    fireEvent.click(screen.getByRole('button', { name: 'settings.connectorMarket.myConnectors' }));
    await screen.findByText('连接器 1');

    await user.tab();
    await user.tab();
    expect(screen.getByRole('button', { name: 'settings.connectorSettings.uninstall' })).toHaveFocus();
    await user.keyboard('{Enter}');

    await screen.findByText('settings.connectorSettings.empty');
    expect(showSuccess).toHaveBeenCalledWith('settings.connectorSettings.uninstallSuccess');
    expect(showError).not.toHaveBeenCalled();
    expect(screen.queryByText('连接器 1')).not.toBeInTheDocument();
  });

  it('shows recommended prompts and token schema guidance in the credentials dialog', async () => {
    const detail: ConnectorDetail = {
      ...items[0],
      display: {
        nameZh: '领星 ERP',
        descriptionZh: '管理领星 ERP 数据。',
        examplesZh: ['查看我的店铺', '分析最近 7 天表现'],
      },
      hasTokenSchema: true,
      tokenSchema: {
        title: '领星 ERP MCP 连接配置',
        description: 'WorkBuddy 连接您的领星 ERP 账号。',
        docLabel: '如何获取鉴权密钥？',
        docUrl: 'https://example.test/docs/mcp',
        fields: [
          {
            key: 'LINGXING_MCP_KEY',
            type: 'password',
            label: 'X-Mcp-Key',
            label_en: 'X-Mcp-Key',
            placeholder: '在领星 ERP AI 助手中复制鉴权密钥',
            placeholder_en: 'Copy the authentication key',
            description: '密钥与当前领星账号绑定。',
            required: true,
          },
        ],
      },
      skillNames: [],
      bundleSha256: 'bundle',
    };
    mocks.get.mockResolvedValue(detail);
    renderDetail();

    await screen.findByText('查看我的店铺');
    fireEvent.click(screen.getByRole('button', { name: 'settings.connectorMarket.install' }));

    expect(await screen.findByText('领星 ERP MCP 连接配置')).toBeInTheDocument();
    expect(screen.getByText('华青智能助手 连接您的领星 ERP 账号。')).toBeInTheDocument();
    expect(screen.getByText('如何获取鉴权密钥？')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('在领星 ERP AI 助手中复制鉴权密钥')).toBeInTheDocument();
    expect(screen.getByText('密钥与当前领星账号绑定。')).toBeInTheDocument();
    const documentationLink = screen.getByRole('link', { name: '如何获取鉴权密钥？' });
    expect(documentationLink).toHaveAttribute('href', 'https://example.test/docs/mcp');
    fireEvent.click(documentationLink);
    expect(mocks.openExternalUrl).toHaveBeenCalledWith('https://example.test/docs/mcp');
  });

  it('uses the shared credential form for initial installation and clears it after success', async () => {
    mocks.get.mockResolvedValue({
      ...items[0],
      id: 'lingxing',
      hasTokenSchema: true,
      tokenSchema: credentialsSchema,
      skillNames: [],
      bundleSha256: 'bundle',
    });
    vi.spyOn(Message, 'success').mockImplementation(() => vi.fn());
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'settings.connectorMarket.install' }));
    fireEvent.change(await screen.findByLabelText('API key'), { target: { value: 'initial-install-test-key' } });
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'settings.connectorMarket.install' })
    );

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mocks.install).toHaveBeenCalledWith(
      expect.objectContaining({ connectorId: 'lingxing', credentials: { API_KEY: 'initial-install-test-key' } })
    );
    expect(mocks.updateCredentials).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'settings.connectorMarket.install' }));
    expect(await screen.findByLabelText('API key')).toHaveValue('');
  });

  it('shows the Codex SSE compatibility warning returned by connector installation', async () => {
    mocks.get.mockResolvedValue({
      ...items[0],
      id: 'baike-oauth',
      display: { nameZh: '红人百科', descriptionZh: '查询人物百科数据。' },
      hasTokenSchema: false,
      skillNames: ['baike'],
      bundleSha256: 'bundle',
    });
    mocks.install.mockResolvedValue({
      connectorId: 'baike-oauth',
      status: 'unsupported',
      installedVersion: '1.0.0',
      skillsInstalled: ['baike'],
      mcpServers: ['baike-oauth'],
      cliInstalled: false,
      warnings: ['Codex does not support SSE. The MCP connector was installed in OpenCode only.'],
      warningCodes: ['codex_sse_unsupported'],
    });
    const showWarning = vi.spyOn(Message, 'warning').mockImplementation(() => vi.fn());
    renderDetail();

    fireEvent.click(await screen.findByRole('button', { name: 'settings.connectorMarket.install' }));

    await waitFor(() => expect(showWarning).toHaveBeenCalledWith('settings.connectorMarket.installWarningCodexSse'));
  });
});
