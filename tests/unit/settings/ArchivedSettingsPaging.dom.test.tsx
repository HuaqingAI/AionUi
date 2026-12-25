/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const {
  getMock,
  itemsMock,
  unarchiveMock,
  deleteItemMock,
  deleteProjectMock,
  prepareDeletionMock,
  clearOrderMock,
  confirmMock,
  mutationErrorMock,
} = vi.hoisted(() => ({
  getMock: vi.fn(),
  itemsMock: vi.fn(),
  unarchiveMock: vi.fn(),
  deleteItemMock: vi.fn(),
  deleteProjectMock: vi.fn(),
  prepareDeletionMock: vi.fn(),
  clearOrderMock: vi.fn(),
  confirmMock: vi.fn(),
  mutationErrorMock: vi.fn(),
}));

// The component reads `ipcBridge` from `@/common`. Only the sidebar surface is
// exercised here; the mutation endpoints are stubbed so per-row buttons render.
vi.mock('@/common', () => ({
  ipcBridge: {
    sidebar: {
      get: { invoke: getMock },
      items: { invoke: itemsMock },
      unarchive: { invoke: unarchiveMock },
      deleteArchivedItem: { invoke: deleteItemMock },
      deleteArchivedProject: { invoke: deleteProjectMock },
    },
  },
}));

vi.mock('@/renderer/services/runtime/ConversationOrder', () => ({
  prepareConversationOrderDeletion: prepareDeletionMock,
}));

vi.mock('@arco-design/web-react', async () => {
  const actual = await vi.importActual<typeof import('@arco-design/web-react')>('@arco-design/web-react');
  return {
    ...actual,
    Modal: { ...actual.Modal, confirm: confirmMock },
    Message: { ...actual.Message, success: vi.fn(), error: mutationErrorMock },
  };
});

// Keep the real `scopeToToken` — the token grammar it produces is exactly what
// the paging assertions verify. Only i18n / logos / passthrough shells are mocked.
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts && 'count' in opts ? `${key}:${String(opts.count)}` : key,
    i18n: { language: 'en-US' },
  }),
}));

vi.mock('@/renderer/utils/model/agentLogo', () => ({ useAgentLogos: () => ({}) }));

vi.mock('@/renderer/utils/emitter', () => ({ emitter: { emit: vi.fn() } }));

vi.mock('@/renderer/pages/conversation/utils/conversationAssistantIdentity', () => ({
  resolveConversationLeadingMark: () => ({ kind: 'assistant_fallback' as const }),
}));

vi.mock('@/renderer/pages/settings/components/SettingsPageWrapper', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock('@/renderer/pages/settings/components/SettingsPageHeader', () => ({
  default: ({ title, actions }: { title: React.ReactNode; actions?: React.ReactNode }) => (
    <div>
      <div>{title}</div>
      <div>{actions}</div>
    </div>
  ),
}));

import ArchivedSettings from '@/renderer/pages/settings/ArchivedSettings';

type Conv = { id: string; name: string; created_at: number };

const conv = (id: string, name: string): { type: 'conversation'; conversation: Conv } => ({
  type: 'conversation',
  conversation: { id, name, created_at: 1_700_000_000_000 },
});

/** A project group with the given items / paging signals. */
const projectGroup = (
  projectId: string,
  name: string,
  items: ReturnType<typeof conv>[],
  hasMore: boolean,
  nextCursor?: string
) => ({
  scope: { type: 'project' as const, project_id: projectId, name },
  items,
  has_more: hasMore,
  next_cursor: nextCursor,
});

const renderPage = () =>
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <ArchivedSettings />
    </SWRConfig>
  );

describe('ArchivedSettings paging', () => {
  beforeEach(() => {
    getMock.mockReset();
    itemsMock.mockReset();
    unarchiveMock.mockReset().mockResolvedValue(undefined);
    deleteItemMock.mockReset().mockResolvedValue(undefined);
    deleteProjectMock.mockReset().mockResolvedValue(undefined);
    clearOrderMock.mockReset().mockResolvedValue(undefined);
    prepareDeletionMock.mockReset().mockImplementation((ids: string[]) => () => clearOrderMock(ids));
    mutationErrorMock.mockReset();
    confirmMock.mockReset().mockImplementation((config: { onOk: () => Promise<void> }) => {
      void config.onOk();
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('requests the first screen with an explicit page-size limit and the archived flag', async () => {
    getMock.mockResolvedValue({
      groups: [projectGroup('P1', 'Alpha', [conv('c1', 'Chat One')], false)],
      has_more_groups: false,
    });

    renderPage();

    await waitFor(() => expect(getMock).toHaveBeenCalled());
    expect(getMock).toHaveBeenCalledWith({ archived: true, limit: 5 });
    // A fully-loaded group (has_more false) shows no "load more" affordance.
    await screen.findByText('Chat One');
    expect(screen.queryByText('settings.archived.loadMore')).toBeNull();
  });

  it('renders a load-more button only for a group with more archived items', async () => {
    getMock.mockResolvedValue({
      groups: [projectGroup('P1', 'Alpha', [conv('c1', 'Chat One')], true, 'cursor-1')],
      has_more_groups: false,
    });

    renderPage();

    await screen.findByText('Chat One');
    expect(screen.getByText('settings.archived.loadMore')).toBeTruthy();
  });

  it('pages the group via sidebar.items with the derived scope token, appends the window, and clears the button when drained', async () => {
    getMock.mockResolvedValue({
      groups: [projectGroup('P1', 'Alpha', [conv('c1', 'Chat One')], true, 'cursor-1')],
      has_more_groups: false,
    });
    itemsMock.mockResolvedValue({ items: [conv('c2', 'Chat Two')], has_more: false, next_cursor: undefined });

    renderPage();

    fireEvent.click(await screen.findByText('settings.archived.loadMore'));

    await screen.findByText('Chat Two');
    expect(itemsMock).toHaveBeenCalledWith({ scope: 'project:P1', cursor: 'cursor-1', limit: 10, archived: true });
    // Both the first-screen and appended rows are present…
    expect(screen.getByText('Chat One')).toBeTruthy();
    // …and with the group drained, the button is gone.
    await waitFor(() => expect(screen.queryByText('settings.archived.loadMore')).toBeNull());
  });

  it('keeps paging when the appended window still reports more', async () => {
    getMock.mockResolvedValue({
      groups: [projectGroup('P1', 'Alpha', [conv('c1', 'Chat One')], true, 'cursor-1')],
      has_more_groups: false,
    });
    itemsMock.mockResolvedValue({ items: [conv('c2', 'Chat Two')], has_more: true, next_cursor: 'cursor-2' });

    renderPage();

    fireEvent.click(await screen.findByText('settings.archived.loadMore'));

    await screen.findByText('Chat Two');
    // Still more to page: the next click carries the advanced cursor.
    fireEvent.click(screen.getByText('settings.archived.loadMore'));
    await waitFor(() =>
      expect(itemsMock).toHaveBeenLastCalledWith({ scope: 'project:P1', cursor: 'cursor-2', limit: 10, archived: true })
    );
  });

  it('clears known conversation and team-member logs after their archived rows are permanently deleted', async () => {
    getMock.mockResolvedValue({
      groups: [
        {
          scope: { type: 'chats' },
          items: [
            conv('conversation-1', 'Archived conversation'),
            {
              type: 'team',
              team_id: 'team-1',
              name: 'Archived team',
              member_conversation_ids: ['leader', 'member'],
              updated_at: 1,
            },
          ],
          has_more: false,
        },
      ],
      has_more_groups: false,
    });
    renderPage();
    fireEvent.click(await screen.findByText('settings.archived.multiSelect'));
    fireEvent.click(screen.getByText('settings.archived.selectAll'));
    fireEvent.click(screen.getByText('settings.archived.deleteSelected'));

    await waitFor(() => expect(clearOrderMock).toHaveBeenCalledWith(['conversation-1']));
    expect(clearOrderMock).toHaveBeenCalledWith(['leader', 'member']);
    expect(prepareDeletionMock.mock.invocationCallOrder[0]).toBeLessThan(deleteItemMock.mock.invocationCallOrder[0]);
  });

  it('retains order logs when an archived deletion fails', async () => {
    getMock.mockResolvedValue({
      groups: [{ scope: { type: 'chats' }, items: [conv('failed', 'Failed conversation')], has_more: false }],
      has_more_groups: false,
    });
    deleteItemMock.mockRejectedValue(new Error('delete failed'));
    renderPage();
    fireEvent.click(await screen.findByText('settings.archived.multiSelect'));
    fireEvent.click(screen.getByText('settings.archived.selectAll'));
    fireEvent.click(screen.getByText('settings.archived.deleteSelected'));

    await waitFor(() => expect(mutationErrorMock).toHaveBeenCalled());
    expect(clearOrderMock).not.toHaveBeenCalled();
  });

  it('clears each successful selection even when another archived deletion fails', async () => {
    getMock.mockResolvedValue({
      groups: [
        {
          scope: { type: 'chats' },
          items: [conv('saved', 'Deleted row'), conv('failed', 'Remaining row')],
          has_more: false,
        },
      ],
      has_more_groups: false,
    });
    deleteItemMock.mockImplementation(({ item_id }: { item_id: string }) =>
      item_id === 'saved' ? Promise.resolve() : Promise.reject(new Error('delete failed'))
    );
    renderPage();
    fireEvent.click(await screen.findByText('settings.archived.multiSelect'));
    fireEvent.click(screen.getByText('settings.archived.selectAll'));
    fireEvent.click(screen.getByText('settings.archived.deleteSelected'));

    await waitFor(() => expect(mutationErrorMock).toHaveBeenCalled());
    expect(clearOrderMock.mock.calls).toEqual([[['saved']]]);
  });

  it('clears the loaded ids after an archived project cascade without guessing unloaded ids', async () => {
    getMock.mockResolvedValue({
      groups: [projectGroup('P1', 'Project', [conv('known', 'Known conversation')], true, 'next')],
      has_more_groups: false,
    });
    renderPage();
    fireEvent.click(await screen.findByText('settings.archived.multiSelect'));
    fireEvent.click(screen.getByText('settings.archived.selectAll'));
    fireEvent.click(screen.getByText('settings.archived.deleteSelected'));

    await waitFor(() => expect(clearOrderMock).toHaveBeenCalledWith(['known']));
    expect(deleteProjectMock).toHaveBeenCalledWith({ project_id: 'P1' });
    expect(deleteItemMock).not.toHaveBeenCalled();
  });

  it('retains order logs when restoring an archived conversation', async () => {
    getMock.mockResolvedValue({
      groups: [{ scope: { type: 'chats' }, items: [conv('restored', 'Restored conversation')], has_more: false }],
      has_more_groups: false,
    });
    renderPage();
    fireEvent.click(await screen.findByText('settings.archived.restore'));

    await waitFor(() => expect(unarchiveMock).toHaveBeenCalledWith({ item_type: 'conversation', item_id: 'restored' }));
    expect(prepareDeletionMock).not.toHaveBeenCalled();
    expect(clearOrderMock).not.toHaveBeenCalled();
  });
});
