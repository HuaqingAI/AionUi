/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createInstance, type i18n } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import GuidActionRow from '@/renderer/pages/guid/components/GuidActionRow';
import type { MobileActionSheetEntry } from '@/renderer/components/chat/MobileActionSheet/types';
import type { IMcpServer } from '@/common/config/storage';
import { ipcBridge } from '@/common';
import enSettings from '@/renderer/services/i18n/locales/en-US/settings.json';
import zhSettings from '@/renderer/services/i18n/locales/zh-CN/settings.json';

const environment = vi.hoisted(() => ({ isMobile: false, isDesktop: true }));
let testI18n: i18n;

vi.mock('@/common', () => ({
  ipcBridge: {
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
          <button key={option.key} type='button' onClick={() => submenu.onSelect(option.key)}>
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
    FolderOpen: Icon,
    FolderUpload: Icon,
    Lightning: Icon,
    Paperclip: Icon,
    Plus: Icon,
    Search: Icon,
    Shield: Icon,
    UploadOne: Icon,
  };
});

vi.mock('@arco-design/web-react', () => {
  const Menu = Object.assign(
    ({ children, className }: { children?: React.ReactNode; className?: string }) => (
      <div data-testid='dropdown-menu' className={className}>
        {children}
      </div>
    ),
    {
      Item: ({
        children,
        className,
        onClick,
      }: {
        children?: React.ReactNode;
        className?: string;
        onClick?: (e: React.MouseEvent) => void;
      }) => (
        <div role='menuitem' className={className} onClick={onClick}>
          {children}
        </div>
      ),
      // SubMenu renders both the title row and its children so tests can inspect both levels.
      SubMenu: ({ children, title }: { children?: React.ReactNode; title?: React.ReactNode }) => (
        <div role='group'>
          <div data-testid='submenu-title'>{title}</div>
          <div data-testid='submenu-body'>{children}</div>
        </div>
      ),
    }
  );
  return {
    Button: ({
      children,
      disabled,
      onClick,
      ...props
    }: {
      children?: React.ReactNode;
      disabled?: boolean;
      onClick?: () => void;
      [key: string]: unknown;
    }) => (
      <button type='button' disabled={disabled} onClick={onClick} {...props}>
        {children}
      </button>
    ),
    Checkbox: ({
      children,
      checked,
      onChange,
    }: {
      children?: React.ReactNode;
      checked?: boolean;
      onChange?: () => void;
    }) => (
      <label>
        <input type='checkbox' checked={checked ?? false} onChange={() => onChange?.()} />
        {children}
      </label>
    ),
    Dropdown: ({ children, droplist }: { children?: React.ReactNode; droplist?: React.ReactNode }) => (
      <div>
        {children}
        {droplist}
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

const renderActionRow = (overrides: Partial<React.ComponentProps<typeof GuidActionRow>> = {}) =>
  render(
    <I18nextProvider i18n={testI18n}>
      <GuidActionRow
        files={[]}
        onFilesUploaded={vi.fn()}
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
  );

describe('GuidActionRow skill/MCP submenu search', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    environment.isMobile = false;
    environment.isDesktop = true;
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

  it('offers both host files and device upload in the mobile WebUI action sheet', () => {
    environment.isMobile = true;
    environment.isDesktop = false;
    renderActionRow({ allSkills: [], mcpServers: [] });

    expect(screen.getByTestId('attach-host-files')).toHaveTextContent('Add files');
    expect(screen.getByTestId('attach-my-device')).toHaveTextContent('Upload from device');
  });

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
