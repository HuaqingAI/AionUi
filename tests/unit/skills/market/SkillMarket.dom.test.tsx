/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { SWRConfig } from 'swr';
import type {
  SkillMarketDetail,
  SkillMarketEvaluation,
  SkillMarketItem,
  SkillMarketOperation,
  SkillMarketPage as SkillMarketPageData,
} from '@/common/types/agent/skillMarket';

const mocks = vi.hoisted(() => ({
  capabilities: vi.fn(),
  categories: vi.fn(),
  list: vi.fn(),
  detail: vi.fn(),
  download: vi.fn(),
  install: vi.fn(),
  status: vi.fn(),
  active: vi.fn(),
  recover: vi.fn(),
  files: vi.fn(),
  file: vi.fn(),
  versions: vi.fn(),
  evaluation: vi.fn(),
}));

vi.mock('@/common', () => ({
  ipcBridge: {
    skillMarket: Object.fromEntries(
      [
        'capabilities',
        'categories',
        'list',
        'detail',
        'download',
        'install',
        'status',
        'active',
        'recover',
        'files',
        'file',
        'versions',
        'evaluation',
      ].map((name) => [name, { invoke: mocks[name as keyof typeof mocks] }])
    ),
  },
}));
vi.mock('@/renderer/hooks/context/ThemeContext', () => ({ useThemeContext: () => ({ fontScale: 1 }) }));
vi.mock('@/renderer/components/Markdown', () => ({
  default: ({ children, remoteOnly }: { children: string; remoteOnly?: boolean }) => (
    <div data-testid='remote-markdown' data-remote-only={remoteOnly}>
      {children}
    </div>
  ),
}));
vi.mock('@/renderer/pages/conversation/Preview/components/editors/CodeEditor', () => ({
  default: ({ value, fileName, readOnly }: { value: string; fileName?: string; readOnly?: boolean }) => (
    <pre data-testid='file-code-editor' data-file-name={fileName} data-read-only={readOnly}>
      {value}
    </pre>
  ),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { score?: string }) =>
      key === 'settings.skillMarket.scoreOutOfFive' ? `${options?.score} / 5` : key,
    i18n: { language: 'en-US' },
  }),
}));

import SkillMarketPage, { SkillMarketDetailPage } from '@/renderer/pages/SkillMarket';

const item: SkillMarketItem = {
  namespace: 'steipete',
  slug: 'nano-pdf',
  coordinate: '@steipete/nano-pdf',
  name: 'Nano PDF',
  author: 'steipete',
  description: 'Edit PDF documents.',
  category: 'office-efficiency',
  iconUrl: null,
  version: '1.0.0',
  downloads: 1200,
  stars: 12,
  updatedAt: 1797574715306,
  installation: { state: 'not_installed' },
};
const detail: SkillMarketDetail = {
  ...item,
  readme: '---\nname: nano-pdf\ndescription: Edit PDF documents.\n---\n# Edit PDFs\nUse nano-pdf.',
  readmeZh: null,
  sourceUrl: null,
  dependencies: { bins: ['nano-pdf'], env: [], platforms: [] },
  securityReports: null,
};
const page: SkillMarketPageData = {
  items: [item],
  page: 1,
  pageSize: 24,
  total: 48,
  fetchedAt: 1797574715306,
  isStale: false,
};
const operation: SkillMarketOperation = {
  operationId: 'operation-1',
  coordinate: item.coordinate,
  version: '1.0.0',
  phase: 'succeeded',
  localSkillName: 'nano-pdf',
  createdAt: 1,
  updatedAt: 2,
};

const nextItem: SkillMarketItem = {
  ...item,
  slug: 'pdf-tables',
  coordinate: '@steipete/pdf-tables',
  name: 'PDF Tables',
};

const evaluation: SkillMarketEvaluation = {
  createdAt: Date.UTC(2026, 0, 2, 3, 4, 5),
  updatedAt: null,
  versionId: 1,
  summary: 'Technical evaluation summary',
  userSummary: 'A useful skill with clear limits',
  dimensions: (['trust', 'reliability', 'adaptability', 'convention', 'effectiveness'] as const).map((key, index) => ({
    key,
    reason: `${key} review`,
    userReason: '',
    items: [
      { key: 'workspace_scope', score: [5, 4, 3, 4, 4][index], reason: 'Uses the declared workspace', userReason: '' },
    ],
  })),
};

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

function loadMoreNotification(): () => void {
  const target = screen.getByTestId('skill-market-load-more');
  const observer = MarketIntersectionObserver.instances.find((candidate) => candidate.targets.has(target));
  if (!observer) throw new Error('The load-more sentinel must be observed');
  return () => observer.notify(target);
}

function LocationProbe(): React.ReactElement {
  const location = useLocation();
  return (
    <output data-testid='route'>
      {location.pathname}
      {location.search}
    </output>
  );
}

function renderMarket(path: string): void {
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <MemoryRouter initialEntries={[path]}>
        <LocationProbe />
        <Routes>
          <Route path='/skills-market' element={<SkillMarketPage />} />
          <Route path='/skills-market/:namespace/:slug' element={<SkillMarketDetailPage />} />
          <Route path='/settings/skills/detail/:skillName' element={<div>Local skill details</div>} />
          <Route path='/settings/skills' element={<div>Local skills</div>} />
        </Routes>
      </MemoryRouter>
    </SWRConfig>
  );
}

describe('Skill marketplace in WebUI', () => {
  const createObjectURL = vi.fn((_blob: Blob) => 'blob:skill-package');
  const revokeObjectURL = vi.fn();
  const saveArchive = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    MarketIntersectionObserver.instances = [];
    vi.stubGlobal('IntersectionObserver', MarketIntersectionObserver);
    vi.stubGlobal('electronAPI', undefined);
    vi.stubGlobal(
      'URL',
      class extends URL {
        static createObjectURL = createObjectURL;
        static revokeObjectURL = revokeObjectURL;
      }
    );
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saveArchive({ fileName: this.download, href: this.href });
    });
    mocks.capabilities.mockResolvedValue({ success: true, data: { supported: true, installSupported: true } });
    mocks.categories.mockResolvedValue({
      success: true,
      data: [{ key: 'office-efficiency', name: '办公效率', nameEn: 'Office' }],
    });
    mocks.list.mockResolvedValue({ success: true, data: page });
    mocks.detail.mockResolvedValue({ success: true, data: detail });
    mocks.download.mockResolvedValue({
      success: true,
      data: { fileName: 'steipete-nano-pdf-1.0.0.zip', content: 'UEsDBA==' },
    });
    mocks.install.mockResolvedValue({ success: true, data: operation });
    mocks.active.mockResolvedValue({ success: true, data: [] });
    mocks.status.mockResolvedValue({ success: true, data: operation });
    mocks.recover.mockResolvedValue({ success: true, data: operation });
    mocks.files.mockResolvedValue({
      success: true,
      data: [
        { path: 'docs/guide.md', size: 20 },
        { path: 'SKILL.md', size: 40 },
        { path: 'preview.html', size: 30 },
        { path: 'icon.png', size: 10 },
      ],
    });
    mocks.file.mockImplementation(({ path }: { path: string }) =>
      Promise.resolve({
        success: true,
        data: {
          path,
          content:
            path === 'icon.png'
              ? null
              : path === 'preview.html'
                ? '<button>Remote action</button>'
                : '# Packaged instructions',
        },
      })
    );
    mocks.versions.mockResolvedValue({
      success: true,
      data: [
        {
          version: '1.0.0',
          versionId: 1,
          createdAt: new Date(2026, 0, 2, 3, 4, 5).getTime(),
          changelog: '# Release notes\nAdded PDF tools.',
        },
      ],
    });
    mocks.evaluation.mockResolvedValue({ success: true, data: evaluation });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('starts at page one and restores appended cards, results scroll and focus after visiting a later batch', async () => {
    mocks.list.mockImplementation(({ page: requestedPage }: { page: number }) =>
      Promise.resolve({
        success: true,
        data: requestedPage === 1 ? page : { ...page, page: 2, items: [nextItem] },
      })
    );
    mocks.detail.mockResolvedValue({ success: true, data: { ...detail, ...nextItem } });
    renderMarket('/skills-market?q=pdf&sort=trending&page=2');
    await screen.findByRole('button', { name: /Nano PDF/ });
    await act(async () => loadMoreNotification()());
    await screen.findByRole('button', { name: /PDF Tables/ });
    screen.getByTestId('skill-market-results').scrollTop = 387;
    fireEvent.click(screen.getByRole('button', { name: /PDF Tables/ }));
    await screen.findByTestId('skill-market-detail');
    expect(mocks.list).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, pageSize: 24, keyword: 'pdf', sort: 'trending' })
    );
    expect(mocks.detail).toHaveBeenCalledWith({ namespace: 'steipete', slug: 'pdf-tables', language: 'en-US' });
    fireEvent.click(screen.getByRole('button', { name: 'settings.skillMarket.back' }));
    const restoredCard = await screen.findByRole('button', { name: /PDF Tables/ });
    expect(screen.getByRole('button', { name: /Nano PDF/ })).toBeInTheDocument();
    await waitFor(() => expect(restoredCard).toHaveFocus());
    expect(screen.getByTestId('skill-market-results').scrollTop).toBe(387);
    expect(screen.getByTestId('route')).toHaveTextContent('/skills-market?q=pdf&sort=trending&page=2');
  });

  it('appends the next page on intersection without repeating skills or showing page numbers', async () => {
    mocks.list.mockImplementation(({ page: requestedPage }: { page: number }) =>
      Promise.resolve({
        success: true,
        data: requestedPage === 1 ? page : { ...page, page: 2, items: [item, nextItem] },
      })
    );
    renderMarket('/skills-market?sort=downloads');
    await screen.findByRole('button', { name: /Nano PDF/ });
    expect(mocks.list).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, sort: 'downloads' }));

    await act(async () => loadMoreNotification()());

    await screen.findByRole('button', { name: /PDF Tables/ });
    expect(screen.getAllByRole('button', { name: /Nano PDF/ })).toHaveLength(1);
    expect(screen.queryByText('2', { exact: true })).not.toBeInTheDocument();
    expect(mocks.list).toHaveBeenCalledWith(expect.objectContaining({ page: 2, pageSize: 24 }));
  });

  it('does not request extra pages when the sentinel fires repeatedly during a pending load', async () => {
    let finishNext!: (value: { success: true; data: SkillMarketPageData }) => void;
    const pendingNext = new Promise<{ success: true; data: SkillMarketPageData }>((resolve) => {
      finishNext = resolve;
    });
    mocks.list.mockImplementation(({ page: requestedPage }: { page: number }) =>
      requestedPage === 1 ? Promise.resolve({ success: true, data: page }) : pendingNext
    );
    renderMarket('/skills-market');
    await screen.findByRole('button', { name: /Nano PDF/ });
    const notify = loadMoreNotification();

    await act(async () => {
      notify();
      notify();
      notify();
    });

    expect(mocks.list).toHaveBeenCalledTimes(2);
    await act(async () => finishNext({ success: true, data: { ...page, page: 2, items: [nextItem] } }));
    await screen.findByRole('button', { name: /PDF Tables/ });
    expect(mocks.list).toHaveBeenCalledTimes(2);
  });

  it('restarts at the first page and keeps trending sorting when the search changes', async () => {
    const searchedItem = { ...nextItem, slug: 'sheets', coordinate: '@steipete/sheets', name: 'Sheets Skill' };
    mocks.list.mockImplementation(({ page: requestedPage, keyword }: { page: number; keyword: string }) =>
      Promise.resolve({
        success: true,
        data:
          keyword === 'sheets'
            ? { ...page, total: 1, items: [searchedItem] }
            : requestedPage === 1
              ? page
              : { ...page, page: 2, items: [nextItem] },
      })
    );
    renderMarket('/skills-market?sort=trending');
    await screen.findByRole('button', { name: /Nano PDF/ });
    await act(async () => loadMoreNotification()());
    await screen.findByRole('button', { name: /PDF Tables/ });
    const input = screen.getByRole('textbox', { name: 'settings.skillMarket.searchPlaceholder' });
    screen.getByTestId('skill-market-results').scrollTop = 731;

    fireEvent.change(input, { target: { value: 'sheets' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await screen.findByRole('button', { name: /Sheets Skill/ });
    expect(mocks.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ keyword: 'sheets', page: 1, sort: 'trending' })
    );
    expect(screen.queryByRole('button', { name: /Nano PDF/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /PDF Tables/ })).not.toBeInTheDocument();
    expect(screen.getByTestId('skill-market-results').scrollTop).toBe(0);
  });

  it('selects trending sorting from the dropdown and keeps it when changing categories', async () => {
    renderMarket('/skills-market?page=2');
    await screen.findByRole('button', { name: /Nano PDF/ });
    expect(mocks.list).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, sort: 'stars' }));

    fireEvent.click(screen.getByText('settings.skillMarket.sortStars'));
    fireEvent.click(await screen.findByRole('option', { name: 'settings.skillMarket.sortTrending' }));
    await waitFor(() =>
      expect(mocks.list).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, sort: 'trending' }))
    );
    fireEvent.click(screen.getByText('settings.skillMarket.allCategories'));
    fireEvent.click(await screen.findByRole('option', { name: 'Office' }));

    await waitFor(() =>
      expect(mocks.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, category: 'office-efficiency', sort: 'trending' })
      )
    );
    expect(screen.getByTestId('route')).toHaveTextContent('/skills-market?sort=trending&category=office-efficiency');
  });

  it('keeps loaded cards when the next page fails and retries the missing page', async () => {
    let nextPageFailed = false;
    mocks.list.mockImplementation(({ page: requestedPage }: { page: number }) => {
      if (requestedPage === 1) return Promise.resolve({ success: true, data: page });
      if (!nextPageFailed) {
        nextPageFailed = true;
        return Promise.resolve({ success: false, error: { code: 'SKILL_MARKET_NETWORK_ERROR', retryable: true } });
      }
      return Promise.resolve({ success: true, data: { ...page, page: 2, items: [nextItem] } });
    });
    renderMarket('/skills-market');
    await screen.findByRole('button', { name: /Nano PDF/ });

    await act(async () => loadMoreNotification()());

    await screen.findByRole('alert');
    expect(screen.getByRole('button', { name: /Nano PDF/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
    await screen.findByRole('button', { name: /PDF Tables/ });
    expect(screen.getAllByRole('button', { name: /Nano PDF/ })).toHaveLength(1);
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('waits for Chinese composition to finish and resets a search to page one', async () => {
    renderMarket('/skills-market?page=2');
    await screen.findByRole('button', { name: /Nano PDF/ });
    vi.useFakeTimers();
    const input = screen.getByRole('textbox', { name: 'settings.skillMarket.searchPlaceholder' });
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: '文' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(mocks.list).toHaveBeenCalledTimes(1);
    fireEvent.change(input, { target: { value: '文档' } });
    fireEvent.compositionEnd(input, { data: '文档' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(mocks.list).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: '文档', page: 1 }));
  });

  it('requires confirmation, installs the displayed version, and links to the existing local detail', async () => {
    renderMarket('/skills-market/steipete/nano-pdf');
    fireEvent.click(await screen.findByRole('button', { name: 'settings.skillMarket.install' }));
    expect(mocks.install).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'settings.skillMarket.confirmInstall' }));
    fireEvent.click(await screen.findByRole('button', { name: 'settings.skillMarket.attach' }));
    expect(mocks.install).toHaveBeenCalledWith({
      namespace: 'steipete',
      slug: 'nano-pdf',
      expectedVersion: '1.0.0',
      requestId: expect.any(String),
    });
    expect(screen.getByTestId('route')).toHaveTextContent('/settings/skills/detail/nano-pdf');
  });

  it.each(['not_installed', 'installed', 'conflict'] as const)(
    'downloads the displayed ZIP without installing when the local skill is %s',
    async (state) => {
      mocks.capabilities.mockResolvedValue({ success: true, data: { supported: true, installSupported: false } });
      mocks.detail.mockResolvedValue({ success: true, data: { ...detail, installation: { state } } });
      renderMarket('/skills-market/steipete/nano-pdf');

      fireEvent.click(await screen.findByRole('button', { name: 'settings.skillMarket.downloadPackage' }));

      await waitFor(() =>
        expect(saveArchive).toHaveBeenCalledWith({
          fileName: 'steipete-nano-pdf-1.0.0.zip',
          href: 'blob:skill-package',
        })
      );
      expect(mocks.download).toHaveBeenCalledWith({ namespace: 'steipete', slug: 'nano-pdf', version: '1.0.0' });
      expect(mocks.install).not.toHaveBeenCalled();
      const blob = createObjectURL.mock.calls[0][0] as Blob;
      expect({ type: blob.type, size: blob.size }).toEqual({ type: 'application/zip', size: 4 });
    }
  );

  it('keeps the download button busy until the ZIP is ready', async () => {
    let finishDownload!: (value: { success: true; data: { fileName: string; content: string } }) => void;
    mocks.download.mockReturnValueOnce(
      new Promise((resolve) => {
        finishDownload = resolve;
      })
    );
    renderMarket('/skills-market/steipete/nano-pdf');
    const button = await screen.findByRole('button', { name: 'settings.skillMarket.downloadPackage' });

    fireEvent.click(button);
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(mocks.download).toHaveBeenCalledOnce();
    await act(async () => finishDownload({ success: true, data: { fileName: 'nano-pdf.zip', content: 'UEsDBA==' } }));

    expect(button).toBeEnabled();
    expect(saveArchive).toHaveBeenCalledOnce();
  });

  it('retries a failed package download without starting an installation', async () => {
    mocks.download.mockResolvedValueOnce({
      success: false,
      error: { code: 'SKILL_MARKET_NETWORK_ERROR', retryable: true },
    });
    renderMarket('/skills-market/steipete/nano-pdf');
    fireEvent.click(await screen.findByRole('button', { name: 'settings.skillMarket.downloadPackage' }));

    const error = await screen.findByRole('alert');
    expect(saveArchive).not.toHaveBeenCalled();
    fireEvent.click(within(error).getByRole('button', { name: 'common.retry' }));

    await waitFor(() => expect(saveArchive).toHaveBeenCalledOnce());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(mocks.install).not.toHaveBeenCalled();
  });

  it('blocks package downloads when the displayed version is unavailable', async () => {
    mocks.detail.mockResolvedValue({ success: true, data: { ...detail, version: '' } });
    renderMarket('/skills-market/steipete/nano-pdf');
    const button = await screen.findByRole('button', { name: 'settings.skillMarket.downloadPackage' });

    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it('submits installation over LAN HTTP when only crypto.getRandomValues is available', async () => {
    vi.stubGlobal('crypto', { getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto) });
    renderMarket('/skills-market/steipete/nano-pdf');
    fireEvent.click(await screen.findByRole('button', { name: 'settings.skillMarket.install' }));
    fireEvent.click(await screen.findByRole('button', { name: 'settings.skillMarket.confirmInstall' }));

    await screen.findByRole('button', { name: 'settings.skillMarket.attach' });
    expect(mocks.install).toHaveBeenCalledWith({
      namespace: 'steipete',
      slug: 'nano-pdf',
      expectedVersion: '1.0.0',
      requestId: expect.stringMatching(/^[a-f0-9]{36}$/),
    });
  });

  it('keeps a cleared search from being restored by an earlier debounce', async () => {
    renderMarket('/skills-market');
    await screen.findByRole('button', { name: /Nano PDF/ });
    vi.useFakeTimers();
    fireEvent.change(screen.getByRole('textbox', { name: 'settings.skillMarket.searchPlaceholder' }), {
      target: { value: 'discard-me' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'common.clear' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(screen.getByTestId('route')).not.toHaveTextContent('discard-me');
    expect(mocks.list).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: '' }));
  });

  it('preserves a local name conflict and never offers an overwrite action', async () => {
    mocks.detail.mockResolvedValue({
      success: true,
      data: { ...detail, installation: { state: 'conflict', localSkillName: 'nano-pdf' } },
    });
    renderMarket('/skills-market/steipete/nano-pdf');
    fireEvent.click(await screen.findByRole('button', { name: 'settings.skillMarket.viewConflict' }));
    expect(mocks.install).not.toHaveBeenCalled();
    expect(screen.getByTestId('route')).toHaveTextContent('/settings/skills/detail/nano-pdf');
  });

  it('recovers imported skills without downloading them again', async () => {
    mocks.detail.mockResolvedValue({
      success: true,
      data: { ...detail, installation: { state: 'registration_pending', localSkillName: 'nano-pdf' } },
    });
    mocks.active.mockResolvedValue({ success: true, data: [{ ...operation, phase: 'registration_pending' }] });
    renderMarket('/skills-market/steipete/nano-pdf');
    fireEvent.click(await screen.findByRole('button', { name: 'settings.skillMarket.recover' }));
    await screen.findByRole('button', { name: 'settings.skillMarket.attach' });
    expect(mocks.recover).toHaveBeenCalledWith({ operationId: operation.operationId });
    expect(mocks.install).not.toHaveBeenCalled();
  });

  it('shows network failures as errors rather than an empty catalog and allows retry', async () => {
    mocks.list.mockResolvedValueOnce({
      success: false,
      error: { code: 'SKILL_MARKET_NETWORK_ERROR', retryable: true },
    });
    renderMarket('/skills-market');
    await screen.findByRole('alert');
    expect(screen.queryByText('settings.skillMarket.empty')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
    await screen.findByRole('button', { name: /Nano PDF/ });
    expect(mocks.list).toHaveBeenCalledTimes(2);
  });

  it.each(['/skills-market', '/skills-market/steipete/nano-pdf'])(
    'shows unavailable capabilities without requesting market data at %s',
    async (path) => {
      mocks.capabilities.mockResolvedValue({ success: true, data: { supported: false, installSupported: false } });
      renderMarket(path);

      await screen.findByText('settings.skillMarket.unsupported');
      expect(mocks.capabilities).toHaveBeenCalledOnce();
      expect([mocks.list, mocks.detail, mocks.active].map((mock) => mock.mock.calls.length)).toEqual([0, 0, 0]);
    }
  );

  it.each(['/skills-market', '/skills-market/steipete/nano-pdf'])(
    'retries capabilities failures before requesting market data at %s',
    async (path) => {
      mocks.capabilities.mockRejectedValueOnce(new Error('Service unavailable'));
      renderMarket(path);

      await screen.findByRole('alert');
      expect([mocks.list, mocks.detail].map((mock) => mock.mock.calls.length)).toEqual([0, 0]);
      fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
      await screen.findByText(path === '/skills-market' ? 'Nano PDF' : '@steipete/nano-pdf');
      expect(mocks.capabilities).toHaveBeenCalledTimes(2);
    }
  );

  it.each(['not_installed', 'registration_pending'] as const)(
    'retains browsing while blocking %s mutations when installation is unavailable',
    async (state) => {
      mocks.capabilities.mockResolvedValue({ success: true, data: { supported: true, installSupported: false } });
      mocks.detail.mockResolvedValue({ success: true, data: { ...detail, installation: { state } } });
      if (state === 'registration_pending')
        mocks.active.mockResolvedValue({ success: true, data: [{ ...operation, phase: 'registration_pending' }] });
      renderMarket('/skills-market/steipete/nano-pdf');

      const button = await screen.findByRole('button', {
        name: state === 'not_installed' ? 'settings.skillMarket.install' : 'settings.skillMarket.recover',
      });
      expect(screen.getByTestId('remote-markdown')).toHaveTextContent('# Edit PDFs');
      expect(button).toBeDisabled();
      fireEvent.click(button);
      expect([mocks.install, mocks.recover].map((mock) => mock.mock.calls.length)).toEqual([0, 0]);
    }
  );

  it('continues an active installation through progress polling after opening the Web detail', async () => {
    let completeActive!: (value: { success: true; data: SkillMarketOperation[] }) => void;
    mocks.active.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          completeActive = resolve;
        })
    );
    renderMarket('/skills-market/steipete/nano-pdf');
    await screen.findByTestId('remote-markdown');
    vi.useFakeTimers();
    await act(async () =>
      completeActive({ success: true, data: [{ ...operation, phase: 'downloading', progress: 35 }] })
    );
    expect(screen.getByText('35%')).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(mocks.status).toHaveBeenCalledWith({ operationId: operation.operationId });
    expect(screen.getByRole('button', { name: 'settings.skillMarket.attach' })).toBeInTheDocument();
    expect(mocks.install).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'uses the explicit API key flag beside the author and detail coordinate: required=%s',
    async (required) => {
      const description = 'API Key 配置说明仅供参考，不代表此技能需要密钥。';
      mocks.list.mockResolvedValue({
        success: true,
        data: { ...page, total: 1, items: [{ ...item, description, requiresApiKey: required }] },
      });
      mocks.detail.mockResolvedValue({ success: true, data: { ...detail, description, requiresApiKey: required } });
      renderMarket('/skills-market');
      const card = await screen.findByRole('button', { name: /Nano PDF/ });
      const authorRow = within(card).getByText('steipete').parentElement!;
      expect(Boolean(within(authorRow).queryByText('settings.skillMarket.requiresApiKey'))).toBe(required);
      expect(card).toHaveTextContent(description);

      fireEvent.click(card);

      await screen.findByTestId('skill-market-detail');
      const coordinateRow = screen.getByText(item.coordinate).parentElement!;
      expect(Boolean(within(coordinateRow).queryByText('settings.skillMarket.requiresApiKey'))).toBe(required);
      if (!required) expect(screen.queryByText('settings.skillMarket.requiresApiKey')).not.toBeInTheDocument();
    }
  );

  it('shows the full skill description on hover while keeping the header compact', async () => {
    const description =
      'Summarize long articles, research documents, local files, video transcripts, and web pages with configurable summary lengths and detailed extraction of their key points.';
    mocks.detail.mockResolvedValue({ success: true, data: { ...detail, description } });
    renderMarket('/skills-market/steipete/nano-pdf');

    const summary = await screen.findByText(description);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    fireEvent.mouseEnter(summary);

    expect(await screen.findByRole('tooltip')).toHaveTextContent(description);
    expect(screen.getByText(item.coordinate)).toBeInTheDocument();
  });

  it('renders remote instructions without exposing their frontmatter as the main body', async () => {
    renderMarket('/skills-market/steipete/nano-pdf');
    const markdown = await screen.findByTestId('remote-markdown');
    expect(markdown).toHaveAttribute('data-remote-only', 'true');
    expect(markdown).toHaveTextContent('# Edit PDFs');
    expect(markdown).not.toHaveTextContent('name: nano-pdf');
    expect(screen.getByRole('tab', { name: 'settings.skillMarket.readme' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByText('settings.skillMarket.rawContent')).not.toBeInTheDocument();
    expect([mocks.files, mocks.versions, mocks.evaluation].map((mock) => mock.mock.calls.length)).toEqual([0, 0, 0]);
  });

  it('loads remote files on demand and previews HTML as read-only source and binary files as unavailable', async () => {
    renderMarket('/skills-market/steipete/nano-pdf');
    fireEvent.click(await screen.findByRole('tab', { name: 'settings.skillMarket.files' }));
    await screen.findByText('# Packaged instructions');
    expect(mocks.file).toHaveBeenCalledWith({
      namespace: 'steipete',
      slug: 'nano-pdf',
      version: '1.0.0',
      path: 'SKILL.md',
    });
    expect([mocks.versions, mocks.evaluation].map((mock) => mock.mock.calls.length)).toEqual([0, 0]);

    const tree = within(screen.getByTestId('skill-market-file-tree'));
    fireEvent.click(tree.getByText('preview.html'));
    const source = await screen.findByTestId('file-code-editor');
    expect(source).toHaveTextContent('<button>Remote action</button>');
    expect(source).toHaveAttribute('data-read-only', 'true');
    expect(screen.queryByRole('button', { name: 'Remote action' })).not.toBeInTheDocument();

    fireEvent.click(tree.getByText('icon.png'));
    await screen.findByText('settings.skillMarket.binaryFile');
    expect(screen.queryByTestId('file-code-editor')).not.toBeInTheDocument();
  });

  it('retries a failed remote file read without changing the selected version or file', async () => {
    mocks.file.mockResolvedValueOnce({
      success: false,
      error: { code: 'SKILL_MARKET_NETWORK_ERROR', retryable: true },
    });
    renderMarket('/skills-market/steipete/nano-pdf');
    fireEvent.click(await screen.findByRole('tab', { name: 'settings.skillMarket.files' }));
    await screen.findByRole('alert');

    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));

    await screen.findByText('# Packaged instructions');
    expect(mocks.file).toHaveBeenCalledTimes(2);
    expect(mocks.file).toHaveBeenLastCalledWith({
      namespace: 'steipete',
      slug: 'nano-pdf',
      version: '1.0.0',
      path: 'SKILL.md',
    });
  });

  it('loads version dates and remote changelog notes when the version history is opened', async () => {
    renderMarket('/skills-market/steipete/nano-pdf');
    fireEvent.click(await screen.findByRole('tab', { name: 'settings.skillMarket.versions' }));

    await screen.findByRole('heading', { name: '1.0.0' });
    expect(screen.getByText('1/2/2026, 3:04:05 AM')).toBeInTheDocument();
    expect(screen.getByTestId('remote-markdown')).toHaveTextContent('Added PDF tools.');
    expect(screen.getByTestId('remote-markdown')).toHaveAttribute('data-remote-only', 'true');
    expect(mocks.versions).toHaveBeenCalledWith({ namespace: 'steipete', slug: 'nano-pdf' });
  });

  it.each([false, true])(
    'shows evaluation scores and details without fabricating missing scores: incomplete=%s',
    async (incomplete) => {
      if (incomplete) {
        mocks.evaluation.mockResolvedValue({
          success: true,
          data: { ...evaluation, dimensions: evaluation.dimensions.slice(0, 4) },
        });
      }
      renderMarket('/skills-market/steipete/nano-pdf');
      fireEvent.click(await screen.findByRole('tab', { name: 'settings.skillMarket.evaluation' }));

      await screen.findByText('A useful skill with clear limits');
      expect(screen.getByRole('img', { name: 'settings.skillMarket.evaluationRadar' })).toBeInTheDocument();
      const overall = screen.getByRole('heading', { name: 'settings.skillMarket.overallScore' }).parentElement;
      expect(overall).toHaveTextContent(incomplete ? '—' : '4.0 / 5');
      expect(screen.getAllByText('Uses the declared workspace')).toHaveLength(incomplete ? 4 : 5);
      expect(screen.queryByText('0 / 5')).not.toBeInTheDocument();
    }
  );

  it('allows retry after an evaluation network failure and represents an absent report as empty', async () => {
    mocks.evaluation
      .mockResolvedValueOnce({ success: false, error: { code: 'SKILL_MARKET_NETWORK_ERROR', retryable: true } })
      .mockResolvedValueOnce({ success: true, data: null });
    renderMarket('/skills-market/steipete/nano-pdf');
    fireEvent.click(await screen.findByRole('tab', { name: 'settings.skillMarket.evaluation' }));
    await screen.findByRole('alert');

    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));

    await screen.findByText('settings.skillMarket.noEvaluation');
    expect(screen.queryByRole('img', { name: 'settings.skillMarket.evaluationRadar' })).not.toBeInTheDocument();
    expect(mocks.evaluation).toHaveBeenCalledTimes(2);
  });
});
