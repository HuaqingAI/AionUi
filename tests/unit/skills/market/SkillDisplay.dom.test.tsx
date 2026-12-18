/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SWRConfig } from 'swr';
import type { TChatConversation } from '@/common/config/storage';
import FileAttachButton from '@/renderer/components/media/FileAttachButton';
import ConversationSkillsIndicator from '@/renderer/pages/conversation/components/ConversationSkillsIndicator';

const mocks = vi.hoisted(() => ({ listSkills: vi.fn(), emit: vi.fn(), navigate: vi.fn() }));

vi.mock('@/common', () => ({ ipcBridge: { fs: { listAvailableSkills: { invoke: mocks.listSkills } } } }));
vi.mock('@/renderer/hooks/context/ConversationContext', () => ({ useConversationContextSafe: () => null }));
vi.mock('@/renderer/utils/platform', () => ({ isElectronDesktop: () => true }));
vi.mock('@/renderer/utils/emitter', () => ({ emitter: { emit: mocks.emit } }));
vi.mock('@/renderer/services/FileService', () => ({ FileService: {} }));
vi.mock('react-router-dom', () => ({ useNavigate: () => mocks.navigate }));
vi.mock('@arco-design/web-react', () => ({
  Button: ({ children }: { children?: React.ReactNode }) => <button>{children}</button>,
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
    mocks.listSkills.mockResolvedValue([
      { name: 'parenting-expert', displayName: '育儿专家', description: 'Parenting support', source: 'custom' },
      { name: 'unknown-skill', displayName: 'English display name', description: '', source: 'custom' },
    ]);
  });
  afterEach(cleanup);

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
});
