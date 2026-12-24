/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SWRConfig } from 'swr';
import type { TChatConversation } from '@/common/config/storage';
import FileAttachButton from '@/renderer/components/media/FileAttachButton';
import ConversationSkillsIndicator from '@/renderer/pages/conversation/components/ConversationSkillsIndicator';

const mocks = vi.hoisted(() => ({
  listSkills: vi.fn(),
  installedConnectors: vi.fn(),
  connectorIcon: vi.fn(),
  emit: vi.fn(),
  navigate: vi.fn(),
}));

vi.mock('@/common', () => ({
  ipcBridge: {
    fs: { listAvailableSkills: { invoke: mocks.listSkills } },
    connectors: {
      installed: { invoke: mocks.installedConnectors },
      icon: { invoke: mocks.connectorIcon },
    },
  },
}));
vi.mock('@/renderer/hooks/context/ConversationContext', () => ({ useConversationContextSafe: () => null }));
vi.mock('@/renderer/utils/platform', () => ({ isElectronDesktop: () => true }));
vi.mock('@/renderer/utils/emitter', () => ({ emitter: { emit: mocks.emit } }));
vi.mock('@/renderer/services/FileService', () => ({ FileService: {} }));
vi.mock('react-router-dom', () => ({ useNavigate: () => mocks.navigate }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
    i18n: { language: 'zh-CN' },
  }),
}));
vi.mock('@arco-design/web-react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@arco-design/web-react')>()),
  Message: { error: vi.fn() },
  Trigger: ({ children, popup }: { children: React.ReactNode; popup: () => React.ReactNode }) => (
    <>
      {children}
      {popup()}
    </>
  ),
  Popover: ({ children, content }: { children: React.ReactNode; content: React.ReactNode }) => (
    <>
      {children}
      {content}
    </>
  ),
}));

const renderSkillDisplay = (element: React.ReactElement) =>
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      {element}
    </SWRConfig>
  );

describe('conversation skill display names', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('IntersectionObserver', undefined);
    mocks.installedConnectors.mockResolvedValue([]);
    mocks.connectorIcon.mockResolvedValue({ dataUrl: 'data:image/png;base64,Y29ubmVjdG9y' });
    mocks.listSkills.mockResolvedValue([
      { name: 'parenting-expert', displayName: '育儿专家', description: 'Parenting support', source: 'custom' },
      { name: 'unknown-skill', displayName: 'English display name', description: '', source: 'custom' },
    ]);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('uses Chinese labels in the selected-skills menu and inserts the internal slash command', async () => {
    renderSkillDisplay(
      <FileAttachButton openFileSelector={vi.fn()} loadedSkills={['parenting-expert', 'unknown-skill']} />
    );

    fireEvent.click(await screen.findByText('育儿专家'));

    expect(screen.getByText('unknown-skill')).toBeInTheDocument();
    expect(mocks.emit).toHaveBeenCalledWith('sendbox.fill', '/parenting-expert ');
  });

  it('uses Chinese labels in the conversation indicator and navigates using the internal name', async () => {
    const conversation = { extra: { skills: ['parenting-expert'] } } as TChatConversation;
    renderSkillDisplay(<ConversationSkillsIndicator conversation={conversation} />);

    fireEvent.click(await screen.findByText('育儿专家'));

    expect(mocks.navigate).toHaveBeenCalledWith('/settings/skills?highlight=parenting-expert');
  });

  it('keeps the original name usable when skill metadata cannot be loaded', async () => {
    mocks.listSkills.mockRejectedValue(new Error('Offline'));
    renderSkillDisplay(<FileAttachButton openFileSelector={vi.fn()} loadedSkills={['parenting-expert']} />);

    fireEvent.click(await screen.findByText('parenting-expert'));

    expect(mocks.emit).toHaveBeenCalledWith('sendbox.fill', '/parenting-expert ');
  });

  it.each(['menu', 'indicator'] as const)('shows marketplace icons and default icons in the %s', async (view) => {
    const iconUrl = 'data:image/png;base64,c2tpbGw=';
    mocks.listSkills.mockResolvedValue([
      { name: 'market-skill', description: '', source: 'custom', iconUrl },
      { name: 'builtin-fixture', description: '', source: 'builtin' },
      { name: 'uploaded-fixture', description: '', source: 'custom' },
    ]);
    const names = ['market-skill', 'builtin-fixture', 'uploaded-fixture'];
    const { container } = renderSkillDisplay(
      view === 'menu' ? (
        <FileAttachButton openFileSelector={vi.fn()} loadedSkills={names} />
      ) : (
        <ConversationSkillsIndicator conversation={{ extra: { skills: names } } as TChatConversation} />
      )
    );

    await waitFor(() => expect(container.querySelector('img')).toHaveAttribute('src', iconUrl));
    for (const name of ['builtin-fixture', 'uploaded-fixture']) {
      expect(screen.getByText(name).closest('div')?.querySelector('svg')).toBeInTheDocument();
    }
    fireEvent.error(container.querySelector('img')!);
    expect(container.querySelector('img')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('market-skill'));
    expect(view === 'menu' ? mocks.emit : mocks.navigate).toHaveBeenCalled();
  });

  it('lists every installed connector with its icon and name without selection controls', async () => {
    mocks.installedConnectors.mockResolvedValue([
      { id: 'calendar', name: 'Calendar', hasIcon: true, hasMcp: true, hasCli: false, hasSkills: false },
      { id: 'cli-only', name: 'CLI connector', hasIcon: false, hasMcp: false, hasCli: true, hasSkills: false },
    ]);
    const { container } = renderSkillDisplay(<FileAttachButton openFileSelector={vi.fn()} />);

    const calendar = await screen.findByText('Calendar');
    expect(screen.getByText('CLI connector')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    fireEvent.click(calendar);
    await waitFor(() =>
      expect(container.querySelector('img')).toHaveAttribute('src', 'data:image/png;base64,Y29ubmVjdG9y')
    );
    expect(mocks.emit).not.toHaveBeenCalled();
  });

  it('keeps file attachment usable when installed connectors cannot be loaded', async () => {
    mocks.installedConnectors.mockRejectedValue(new Error('Offline'));
    const openFileSelector = vi.fn();
    renderSkillDisplay(<FileAttachButton openFileSelector={openFileSelector} />);

    fireEvent.click(screen.getByTestId('aionrs-attach-folder-btn'));

    expect(openFileSelector).toHaveBeenCalledOnce();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });
});
