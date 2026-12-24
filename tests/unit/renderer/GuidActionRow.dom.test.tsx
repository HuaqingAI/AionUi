/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createInstance, type i18n } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import GuidActionRow from '@/renderer/pages/guid/components/GuidActionRow';
import type { MobileActionSheetEntry } from '@/renderer/components/chat/MobileActionSheet/types';
import type { IMcpServer } from '@/common/config/storage';
import type { ConnectorInstalledItem } from '@/common/types/agent/connector';
import { ipcBridge } from '@/common';
import { SWRConfig } from 'swr';
import enSettings from '@/renderer/services/i18n/locales/en-US/settings.json';
import zhSettings from '@/renderer/services/i18n/locales/zh-CN/settings.json';

const environment = vi.hoisted(() => ({ isMobile: false, isDesktop: true, realMenu: false }));
let testI18n: i18n;

vi.mock('@/common', () => ({
  ipcBridge: {
    connectors: {
      installed: { invoke: vi.fn().mockResolvedValue([]) },
      icon: { invoke: vi.fn().mockResolvedValue({}) },
    },
    dialog: {
      showOpen: { invoke: vi.fn().mockResolvedValue([]) },
    },
  },
}));

vi.mock('@/renderer/hooks/context/LayoutContext', () => ({
  useLayoutContext: () => ({ isMobile: environment.isMobile }),
}));

vi.mock('@/renderer/components/agent/AgentModeSelector', () => ({
  default: () => <div data-testid='agent-mode-selector' />,
}));

vi.mock('@/renderer/components/chat/MobileActionSheet', () => ({
  default: ({ entries }: { entries: MobileActionSheetEntry[] }) => {
    const [submenuKey, setSubmenuKey] = React.useState<string | null>(null);
    const submenu = entries.find((entry) => entry.key === submenuKey)?.submenu;
    return (
      <div data-testid='mobile-action-sheet'>
        {entries.map((entry) => (
          <button
            key={entry.key}
            type='button'
            data-testid={entry.key}
            data-meta={entry.meta}
            onClick={() => (entry.submenu ? setSubmenuKey(entry.key) : entry.onClick?.())}
          >
            {entry.label}
          </button>
        ))}
        {submenu?.options.map((option) => (
          <button
            key={option.key}
            type='button'
            disabled={option.disabled}
            aria-checked={option.active}
            onClick={() => submenu.onSelect(option.key)}
          >
            <span>{option.label}</span>
            <span>{option.description}</span>
          </button>
        ))}
      </div>
    );
  },
}));

vi.mock('@/renderer/services/FileService', () => ({
  getCleanFileNames: (files: string[]) => files,
  FileService: { processDroppedFiles: vi.fn().mockResolvedValue([]) },
}));

vi.mock('@/renderer/utils/platform', () => ({
  isElectronDesktop: () => environment.isDesktop,
}));

vi.mock('@icon-park/react', () => {
  const Icon = () => <span aria-hidden='true' />;
  return {
    ArrowUp: Icon,
    Brain: Icon,
    Connection: Icon,
    FolderOpen: Icon,
    FolderUpload: Icon,
    Lightning: () => <span aria-hidden='true' data-testid='skill-default-icon' />,
    Paperclip: Icon,
    Plus: Icon,
    Puzzle: Icon,
    Right: Icon,
    Search: Icon,
    Shield: Icon,
    UploadOne: Icon,
  };
});

vi.mock('@/renderer/pages/guid/components/GuidSearchableSubMenu', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/renderer/pages/guid/components/GuidSearchableSubMenu')>();
  return {
    default: (props: React.ComponentProps<typeof actual.default>) =>
      environment.realMenu ? (
        <actual.default {...props} />
      ) : (
        <div role='group'>
          <div data-testid='submenu-title'>{props.title}</div>
          <div data-testid='submenu-body'>{props.children}</div>
        </div>
      ),
  };
});

vi.mock('@arco-design/web-react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@arco-design/web-react')>();
  const Menu = Object.assign(
    (props: React.ComponentProps<typeof actual.Menu>) =>
      environment.realMenu ? (
        <actual.Menu {...props} />
      ) : (
        <div data-testid='dropdown-menu' className={props.className}>
          {props.children}
        </div>
      ),
    {
      __ARCO_MENU__: true,
      Item: Object.assign(
        (props: React.ComponentProps<typeof actual.Menu.Item>) =>
          environment.realMenu ? (
            <actual.Menu.Item {...props} />
          ) : (
            <div role='menuitem' className={props.className} onClick={props.onClick}>
              {props.children}
            </div>
          ),
        { menuType: 'MenuItem' }
      ),
      // SubMenu renders both the title row and its children so tests can inspect both levels.
      SubMenu: Object.assign(
        (props: React.ComponentProps<typeof actual.Menu.SubMenu>) =>
          environment.realMenu ? (
            <actual.Menu.SubMenu {...props} />
          ) : (
            <div role='group'>
              <div data-testid='submenu-title'>{props.title}</div>
              <div data-testid='submenu-body'>{props.children}</div>
            </div>
          ),
        { menuType: 'SubMenu' }
      ),
    }
  );
  return {
    Button: actual.Button,
    Checkbox: (props: React.ComponentProps<typeof actual.Checkbox>) =>
      environment.realMenu ? (
        <actual.Checkbox {...props} />
      ) : (
        <label>
          <input
            type='checkbox'
            checked={props.checked ?? false}
            disabled={props.disabled}
            onChange={(event) => props.onChange?.(event.target.checked, event)}
          />
          {props.children}
        </label>
      ),
    Dropdown: (props: React.ComponentProps<typeof actual.Dropdown>) =>
      environment.realMenu ? (
        <actual.Dropdown {...props} />
      ) : (
        <div>
          {props.children}
          {props.droplist}
        </div>
      ),
    Menu,
    Message: { success: vi.fn(), error: vi.fn() },
    Tooltip: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  };
});

const makeSkills = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ name: `skill-${i}`, description: '', isAuto: false }));

const makeMcpServers = (count: number): IMcpServer[] =>
  Array.from({ length: count }, (_, i) => ({ id: `mcp-${i}`, name: `server-${i}` }) as IMcpServer);

const installedConnectors: ConnectorInstalledItem[] = [
  {
    id: 'calendar',
    name: 'Calendar connector',
    hasMcp: true,
    hasCli: false,
    hasSkills: false,
    hasIcon: true,
    hasTokenSchema: false,
    skillCount: 0,
    installedAt: 1,
    installedMcpServers: ['calendar-mcp'],
    installedSkills: [],
    cliInstalled: false,
    sourceBundleSha256: 'bundle',
  },
  {
    id: 'documents',
    name: 'Documents connector',
    hasMcp: false,
    hasCli: false,
    hasSkills: true,
    hasIcon: false,
    hasTokenSchema: false,
    skillCount: 1,
    installedAt: 1,
    installedMcpServers: [],
    installedSkills: ['documents'],
    cliInstalled: false,
    sourceBundleSha256: 'bundle',
  },
];

const renderActionRow = (overrides: Partial<React.ComponentProps<typeof GuidActionRow>> = {}) =>
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <I18nextProvider i18n={testI18n}>
        <GuidActionRow
          files={[]}
          onFilesUploaded={vi.fn()}
          onFilesPicked={vi.fn()}
          modelSelectorNode={null}
          isGeminiMode={false}
          modelList={[]}
          current_model={undefined}
          setCurrentModel={vi.fn()}
          currentAcpCachedModelInfo={null}
          selectedAcpModel={null}
          setSelectedAcpModel={vi.fn()}
          selectedMode=''
          onModeSelect={vi.fn()}
          allSkills={makeSkills(8)}
          disabledBuiltinSkills={[]}
          enabledSkills={[]}
          onToggleSkill={vi.fn()}
          mcpServers={makeMcpServers(8)}
          selectedMcpServerIds={[]}
          onToggleMcpServer={vi.fn()}
          loading={false}
          isButtonDisabled={false}
          onSend={vi.fn()}
          {...overrides}
        />
      </I18nextProvider>
    </SWRConfig>
  );

describe('GuidActionRow skill/MCP submenu search', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    environment.isMobile = false;
    environment.isDesktop = true;
    environment.realMenu = false;
    vi.mocked(ipcBridge.connectors.installed.invoke).mockResolvedValue([]);
    vi.mocked(ipcBridge.connectors.icon.invoke).mockResolvedValue({});
    testI18n = createInstance();
    await testI18n.init({
      lng: 'en-US',
      fallbackLng: 'en-US',
      resources: {
        'en-US': { translation: { settings: enSettings } },
        'zh-CN': { translation: { settings: zhSettings } },
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('offers both host files and device upload in the mobile WebUI action sheet', () => {
    environment.isMobile = true;
    environment.isDesktop = false;
    renderActionRow({ allSkills: [], mcpServers: [] });

    expect(screen.getByTestId('attach-host-files')).toHaveTextContent('Add files');
    expect(screen.getByTestId('attach-my-device')).toHaveTextContent('Upload from device');
  });

  it.each([false, true])('shows marketplace skill icons and a default for other skills on mobile=%s', (isMobile) => {
    environment.isMobile = isMobile;
    renderActionRow({
      allSkills: [
        { name: 'market-skill', description: '', isAuto: false, iconUrl: 'https://example.test/market.png' },
        { name: 'uploaded-skill', description: '', source: 'custom', isAuto: false },
        { name: 'builtin-skill', description: '', source: 'builtin', isAuto: true },
      ],
      mcpServers: [],
    });
    if (isMobile) fireEvent.click(screen.getByTestId('skills'));
    const rowFor = (name: string) =>
      isMobile ? screen.getByRole('button', { name }) : screen.getByRole('checkbox', { name }).closest('label')!;

    const image = rowFor('market-skill').querySelector('img');
    expect(image).toHaveAttribute('src', 'https://example.test/market.png');
    expect(within(rowFor('uploaded-skill')).getByTestId('skill-default-icon')).toBeInTheDocument();
    expect(within(rowFor('builtin-skill')).getByTestId('skill-default-icon')).toBeInTheDocument();
    fireEvent.error(image!);
    expect(within(rowFor('market-skill')).getByTestId('skill-default-icon')).toBeInTheDocument();
  });

  it.each([false, true])(
    'lists all installed connectors as permanently checked with icons on mobile=%s',
    async (isMobile) => {
      environment.isMobile = isMobile;
      vi.stubGlobal(
        'IntersectionObserver',
        class {
          constructor(private readonly callback: IntersectionObserverCallback) {}
          observe(target: Element): void {
            this.callback(
              [{ isIntersecting: true, target } as IntersectionObserverEntry],
              this as unknown as IntersectionObserver
            );
          }
          disconnect(): void {}
          unobserve(): void {}
        }
      );
      vi.mocked(ipcBridge.connectors.installed.invoke).mockResolvedValue(installedConnectors);
      vi.mocked(ipcBridge.connectors.icon.invoke).mockResolvedValue({ dataUrl: 'data:image/png;base64,aWNvbg==' });
      const onToggleSkill = vi.fn();
      const onToggleMcpServer = vi.fn();
      renderActionRow({ allSkills: [], mcpServers: [], onToggleSkill, onToggleMcpServer });
      if (isMobile) fireEvent.click(await screen.findByTestId('connectors'));

      const rows = await Promise.all(
        installedConnectors.map((connector) =>
          screen.findByRole(isMobile ? 'button' : 'checkbox', { name: connector.name })
        )
      );
      for (const row of rows) {
        if (isMobile) expect(row).toHaveAttribute('aria-checked', 'true');
        else expect(row).toBeChecked();
        expect(row).toBeDisabled();
        fireEvent.click(row);
      }
      const calendarLabel = isMobile
        ? screen.getByRole('button', { name: 'Calendar connector' })
        : screen.getByRole('checkbox', { name: 'Calendar connector' }).closest('label')!;
      await waitFor(() =>
        expect(calendarLabel.querySelector('img')).toHaveAttribute('src', 'data:image/png;base64,aWNvbg==')
      );
      expect(onToggleSkill).not.toHaveBeenCalled();
      expect(onToggleMcpServer).not.toHaveBeenCalled();
    }
  );

  it('adds files selected from the host picker in mobile WebUI', async () => {
    environment.isMobile = true;
    environment.isDesktop = false;
    const onFilesPicked = vi.fn();
    vi.mocked(ipcBridge.dialog.showOpen.invoke).mockResolvedValue(['/host/project/a.txt']);
    renderActionRow({ allSkills: [], mcpServers: [], onFilesPicked });

    fireEvent.click(screen.getByTestId('attach-host-files'));

    await waitFor(() => expect(onFilesPicked).toHaveBeenCalledWith(['/host/project/a.txt']));
  });

  it.each([
    { name: 'officecli', isAuto: true },
    { name: 'session-message', isAuto: true },
    { name: 'skill-creator', isAuto: true },
    { name: 'cron', isAuto: true },
    { name: 'officecli-xlsx', isAuto: false },
    { name: 'pdf', isAuto: false },
  ] as const)('shows the Chinese description for the mobile builtin skill $name', async ({ name, isAuto }) => {
    environment.isMobile = true;
    environment.isDesktop = false;
    await testI18n.changeLanguage('zh-CN');
    const skill = Object.freeze({ name, isAuto, source: 'builtin', description: 'Original English skill metadata.' });
    renderActionRow({ allSkills: [skill], mcpServers: [] });

    fireEvent.click(screen.getByTestId('skills'));

    expect(screen.getByText(zhSettings.skillsHub.builtinDescriptions[name])).toBeInTheDocument();
    expect(screen.queryByText(skill.description)).not.toBeInTheDocument();
    expect(skill.description).toBe('Original English skill metadata.');
  });

  it('updates an open mobile skill description when the interface language changes', async () => {
    environment.isMobile = true;
    environment.isDesktop = false;
    renderActionRow({
      allSkills: [{ name: 'pdf', isAuto: false, source: 'builtin', description: 'Original skill metadata.' }],
      mcpServers: [],
    });
    fireEvent.click(screen.getByTestId('skills'));
    expect(screen.getByText(enSettings.skillsHub.builtinDescriptions.pdf)).toBeInTheDocument();

    await act(async () => {
      await testI18n.changeLanguage('zh-CN');
    });

    expect(screen.getByText(zhSettings.skillsHub.builtinDescriptions.pdf)).toBeInTheDocument();
    expect(screen.queryByText(enSettings.skillsHub.builtinDescriptions.pdf)).not.toBeInTheDocument();
  });

  it.each([
    { name: 'pdf', source: 'custom' },
    { name: 'pdf', source: 'extension' },
    { name: 'pdf', source: undefined },
    { name: 'new-builtin-skill', source: 'builtin' },
  ])('preserves the mobile description for $name from source $source', async ({ name, source }) => {
    environment.isMobile = true;
    environment.isDesktop = false;
    await testI18n.changeLanguage('zh-CN');
    renderActionRow({
      allSkills: [{ name, source, isAuto: false, description: 'Original custom or unknown skill description.' }],
      mcpServers: [],
    });

    fireEvent.click(screen.getByTestId('skills'));

    expect(screen.getByText('Original custom or unknown skill description.')).toBeInTheDocument();
  });

  it('shows both search boxes when skills and MCP servers exceed the threshold', () => {
    renderActionRow();

    expect(screen.getByTestId('guid-skill-search')).toBeInTheDocument();
    expect(screen.getByTestId('guid-mcp-search')).toBeInTheDocument();
  });

  it.each([
    { kind: 'skills', isDesktop: true },
    { kind: 'skills', isDesktop: false },
    { kind: 'mcp', isDesktop: true },
    { kind: 'mcp', isDesktop: false },
  ] as const)(
    'opens the real $kind submenu on hover and keeps its focused search open on desktop=$isDesktop',
    async ({ kind, isDesktop }) => {
      environment.realMenu = true;
      environment.isDesktop = isDesktop;
      const onToggleSkill = vi.fn();
      const onToggleMcpServer = vi.fn();
      renderActionRow({
        allSkills: [
          { name: 'parenting-expert', displayName: '育儿专家', description: '', isAuto: false },
          ...makeSkills(6),
        ],
        mcpServers: [{ id: 'target-server', name: 'target 中文服务器' } as IMcpServer, ...makeMcpServers(6)],
        onToggleSkill,
        onToggleMcpServer,
      });

      const plus = screen.getByTestId('file-upload-btn').parentElement!;
      fireEvent.click(plus);
      const title = await screen.findByText(kind === 'skills' ? 'Skills (0/7)' : 'mcp.label (0/7)');
      const submenu = title.closest('[aria-haspopup]')!;
      fireEvent.mouseEnter(submenu);
      const input = await screen.findByTestId(kind === 'skills' ? 'guid-skill-search' : 'guid-mcp-search');
      const popup = input.closest('.arco-trigger')!;
      await waitFor(() => expect(popup).toHaveStyle({ pointerEvents: 'auto' }));

      vi.useFakeTimers();
      fireEvent.mouseEnter(popup);
      fireEvent.mouseLeave(popup, { relatedTarget: document.body });
      act(() => input.focus());
      fireEvent.change(input, { target: { value: kind === 'skills' ? 'parenting' : 'target' } });
      fireEvent.change(input, { target: { value: kind === 'skills' ? '育儿' : '中文' } });

      fireEvent.mouseLeave(plus, { relatedTarget: document.body });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(input).toBeVisible();
      expect(input).toHaveFocus();
      expect(input).toHaveValue(kind === 'skills' ? '育儿' : '中文');
      expect(
        screen.queryByRole('checkbox', { name: kind === 'skills' ? 'skill-0' : 'server-0' })
      ).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('checkbox', { name: kind === 'skills' ? '育儿专家' : 'target 中文服务器' }));
      expect(input).toBeVisible();
      expect(kind === 'skills' ? onToggleSkill : onToggleMcpServer).toHaveBeenCalledWith(
        kind === 'skills' ? 'parenting-expert' : 'target-server',
        ...(kind === 'skills' ? [false] : [])
      );
      act(() => input.blur());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(input).not.toBeVisible();
      vi.useRealTimers();

      fireEvent.mouseEnter(submenu);
      const reopenedInput = await screen.findByTestId(kind === 'skills' ? 'guid-skill-search' : 'guid-mcp-search');
      vi.useFakeTimers();
      fireEvent.mouseDown(document.body);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(reopenedInput).not.toBeVisible();
      vi.useRealTimers();

      fireEvent.click(plus);
      const reopenedTitle = await screen.findByText(kind === 'skills' ? 'Skills (0/7)' : 'mcp.label (0/7)');
      fireEvent.mouseEnter(reopenedTitle.closest('[aria-haspopup]')!);
      expect(await screen.findByTestId(kind === 'skills' ? 'guid-skill-search' : 'guid-mcp-search')).toHaveValue('');
    }
  );

  it('closes an unfocused skill submenu when the pointer leaves without closing the outer menu', async () => {
    environment.realMenu = true;
    renderActionRow();
    fireEvent.click(screen.getByTestId('file-upload-btn').parentElement!);
    const title = await screen.findByText('Skills (0/8)');
    fireEvent.mouseEnter(title.closest('[aria-haspopup]')!);
    const input = await screen.findByTestId('guid-skill-search');
    const popup = input.closest('.arco-trigger')!;
    await waitFor(() => expect(popup).toHaveStyle({ pointerEvents: 'auto' }));

    vi.useFakeTimers();
    fireEvent.mouseEnter(popup);
    fireEvent.mouseLeave(popup, { relatedTarget: document.body });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });

    expect(input).not.toBeVisible();
    expect(title).toBeVisible();
  });

  it.each([false, true])('shows Chinese skill names while selecting internal IDs on mobile=%s', (isMobile) => {
    environment.isMobile = isMobile;
    const onToggleSkill = vi.fn();
    renderActionRow({
      allSkills: [
        { name: 'parenting-expert', displayName: '育儿专家', description: '', isAuto: false },
        { name: 'unknown-skill', displayName: 'English display name', description: '', isAuto: false },
      ],
      mcpServers: [],
      onToggleSkill,
    });
    if (isMobile) fireEvent.click(screen.getByTestId('skills'));

    expect(screen.getByText('unknown-skill')).toBeInTheDocument();
    const skill = screen.getByText('育儿专家');
    fireEvent.click(isMobile ? skill : skill.closest('[role="menuitem"]')!);

    expect(onToggleSkill).toHaveBeenCalledWith('parenting-expert', false);
  });

  it.each(['育儿', 'parenting'])('finds the same skill by the display name or internal ID: %s', (query) => {
    renderActionRow({
      allSkills: [
        { name: 'parenting-expert', displayName: '育儿专家', description: '', isAuto: false },
        ...makeSkills(6),
      ],
      mcpServers: [],
    });

    fireEvent.change(screen.getByTestId('guid-skill-search'), { target: { value: query } });

    expect(screen.getByText('育儿专家')).toBeInTheDocument();
    expect(screen.queryByText('skill-0')).not.toBeInTheDocument();
  });

  it('hides the search boxes when the lists are at or below the threshold', () => {
    renderActionRow({ allSkills: makeSkills(5), mcpServers: makeMcpServers(5) });

    expect(screen.queryByTestId('guid-skill-search')).not.toBeInTheDocument();
    expect(screen.queryByTestId('guid-mcp-search')).not.toBeInTheDocument();
    // Lists still render in full.
    expect(screen.getByText('skill-4')).toBeInTheDocument();
    expect(screen.getByText('server-4')).toBeInTheDocument();
  });

  it('filters skills case-insensitively and keeps other items hidden', () => {
    renderActionRow();

    fireEvent.change(screen.getByTestId('guid-skill-search'), { target: { value: 'SKILL-3' } });

    expect(screen.getByText('skill-3')).toBeInTheDocument();
    expect(screen.queryByText('skill-4')).not.toBeInTheDocument();
    // MCP list is untouched by the skill query.
    expect(screen.getByText('server-4')).toBeInTheDocument();
  });

  it('filters MCP servers independently from skills', () => {
    renderActionRow();

    fireEvent.change(screen.getByTestId('guid-mcp-search'), { target: { value: 'server-2' } });

    expect(screen.getByText('server-2')).toBeInTheDocument();
    expect(screen.queryByText('server-3')).not.toBeInTheDocument();
    expect(screen.getByText('skill-3')).toBeInTheDocument();
  });

  it('shows an empty state when no skill matches', () => {
    renderActionRow();

    fireEvent.change(screen.getByTestId('guid-skill-search'), { target: { value: 'zzz' } });

    expect(screen.getByText('No matching skills.')).toBeInTheDocument();
  });

  it('shows an empty state when no MCP server matches', () => {
    renderActionRow();

    fireEvent.change(screen.getByTestId('guid-mcp-search'), { target: { value: 'zzz' } });

    expect(screen.getByText('No servers found matching your criteria')).toBeInTheDocument();
  });

  it('still toggles a skill from a filtered list', () => {
    const onToggleSkill = vi.fn();
    renderActionRow({ onToggleSkill });

    fireEvent.change(screen.getByTestId('guid-skill-search'), { target: { value: 'skill-3' } });
    fireEvent.click(screen.getByText('skill-3').closest('[role="menuitem"]')!);

    expect(onToggleSkill).toHaveBeenCalledWith('skill-3', false);
  });

  it('counts only selected MCP servers present in mcpServers and ignores stale deleted IDs', () => {
    renderActionRow({
      allSkills: [],
      mcpServers: [{ id: 'cua-driver', name: 'cua-driver' } as IMcpServer],
      selectedMcpServerIds: ['deleted-playwright', 'deleted-open-computer-use', 'cua-driver'],
    });

    expect(screen.getByTestId('submenu-title')).toHaveTextContent('(1/1)');
  });

  it('counts only available selected MCP servers in the mobile action sheet meta', () => {
    environment.isMobile = true;
    renderActionRow({
      allSkills: [],
      mcpServers: [{ id: 'cua-driver', name: 'cua-driver' } as IMcpServer],
      selectedMcpServerIds: ['deleted-playwright', 'deleted-open-computer-use', 'cua-driver'],
    });

    expect(screen.getByTestId('mcp')).toHaveAttribute('data-meta', 'Selected 1');
  });
});
