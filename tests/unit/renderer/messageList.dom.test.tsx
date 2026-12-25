/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { type PropsWithChildren } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ipcBridge } from '@/common';
import type { IMessageAcpToolCall, IMessageText, IMessageToolGroup, TMessage } from '@/common/chat/chatLib';
import type { IConversationArtifact } from '@/common/adapter/ipcBridge';
import type { MessageFileChangesProps } from '@/renderer/pages/conversation/Messages/MessageFileChanges';
import {
  MessageListLoadingProvider,
  MessageListProvider,
  MessagePaginationProvider,
  type MessagePaginationState,
  useUpdateMessageList,
} from '@/renderer/pages/conversation/Messages/hooks';
import MessageList from '@/renderer/pages/conversation/Messages/MessageList';
import TurnProcess from '@/renderer/pages/conversation/Messages/MessageList/TurnProcess';
import type { ConversationTurnSnapshot } from '@/renderer/services/runtime/conversationTurnIndex';
import { getConversationTurnSnapshot } from '@/renderer/services/runtime/conversationTurnIndex';
import {
  getConversationRuntimeViewSnapshot,
  localSendAccepted,
  localSendStarted,
  localStopAcknowledged,
  localStopRequested,
  resetConversationRuntimeViewStoreForTest,
} from '@/renderer/pages/conversation/runtime/conversationRuntimeViewStore';
import type { TConversationRuntimeSummary } from '@/common/config/storage';
import zhMessages from '@/renderer/services/i18n/locales/zh-CN/messages.json';
import { CHAT_MESSAGE_JUMP_EVENT } from '@/renderer/utils/chat/chatMinimapEvents';

const {
  parseDiffMock,
  useTeamPermissionMock,
  scrollElementIntoViewMock,
  preserveScrollAnchorMock,
  loadMessagePageMock,
  orderProjectionMock,
} = vi.hoisted(() => ({
  parseDiffMock: vi.fn(),
  useTeamPermissionMock: vi.fn(),
  scrollElementIntoViewMock: vi.fn(),
  preserveScrollAnchorMock: vi.fn(),
  loadMessagePageMock: vi.fn(),
  orderProjectionMock: vi.fn(),
}));
let mockLocationState: { targetMessageId?: string } = {};
let mockTurnSnapshot: ConversationTurnSnapshot;
let mockArtifacts: IConversationArtifact[] = [];

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options?: { defaultValue?: string; tool?: string }) => {
      const durationKey = _key.slice('messages.turnProcess.'.length);
      if (
        _key.startsWith('messages.turnProcess.') &&
        ['hourUnit', 'minuteUnit', 'secondUnit', 'estimatedDuration'].includes(durationKey)
      ) {
        return zhMessages.turnProcess[durationKey as keyof typeof zhMessages.turnProcess];
      }
      if (_key.startsWith('messages.turnProcess.activity.')) {
        const key = _key.slice('messages.turnProcess.activity.'.length) as keyof typeof zhMessages.turnProcess.activity;
        return zhMessages.turnProcess.activity[key].replace('{{tool}}', options?.tool ?? '');
      }
      if (_key === 'messages.turnProcess.cancelled') return zhMessages.turnProcess.cancelled;
      if (_key === 'messages.turnProcess.userCancelled') return zhMessages.turnProcess.userCancelled;
      return options?.defaultValue ?? _key;
    },
  }),
}));

vi.mock('react-router-dom', () => ({
  useLocation: () => ({
    key: 'location-key',
    state: mockLocationState,
  }),
}));

vi.mock('@arco-design/web-react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@arco-design/web-react')>()),
  Image: {
    PreviewGroup: ({ children }: PropsWithChildren) => <>{children}</>,
  },
}));

vi.mock('@/renderer/hooks/context/ConversationContext', () => ({
  useConversationContextSafe: () => ({ conversation_id: 'conversation-1', type: 'aionrs' }),
}));

vi.mock('@/renderer/pages/team/hooks/TeamPermissionContext', () => ({
  useTeamPermission: useTeamPermissionMock,
}));

let mockIsProcessing = false;
let mockPendingConfirmations = 0;
let mockActiveTurnId: string | null = null;
vi.mock('@/renderer/pages/conversation/runtime/useConversationRuntimeView', () => ({
  useConversationRuntimeView: () => ({
    isProcessing: mockIsProcessing,
    activeTurnId: mockActiveTurnId,
    view: { pendingConfirmations: mockPendingConfirmations },
  }),
}));

vi.mock('@/renderer/services/runtime/conversationTurnIndex', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/renderer/services/runtime/conversationTurnIndex')>()),
  useConversationTurnIndex: () => mockTurnSnapshot,
}));

vi.mock('@/renderer/pages/conversation/Messages/artifacts', () => ({
  useConversationArtifacts: () => mockArtifacts,
}));

vi.mock('@/renderer/services/runtime/ConversationOrder', () => ({
  useConversationOrderProjection: orderProjectionMock,
  recordConversationOrderAccepted: vi.fn(),
  recordConversationOrderCancelled: vi.fn(),
}));

vi.mock('@/renderer/pages/conversation/Messages/anchorRail', () => ({
  MessageAnchorRail: () => null,
}));

vi.mock('@/renderer/utils/chat/messagePagination', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/renderer/utils/chat/messagePagination')>()),
  loadConversationMessagePage: loadMessagePageMock,
}));

vi.mock('@/renderer/pages/conversation/Messages/useAutoScroll', () => ({
  useAutoScroll: () => ({
    handleScrollerRef: () => {},
    handleContentRef: () => {},
    handleScroll: () => {},
    handleWheel: () => {},
    handlePointerDown: () => {},
    showScrollButton: false,
    scrollToBottom: () => {},
    scrollElementIntoView: scrollElementIntoViewMock,
    preserveScrollAnchor: preserveScrollAnchorMock,
    hideScrollButton: () => {},
  }),
}));

vi.mock('@/renderer/pages/conversation/Messages/components/MessageText', () => ({
  default: ({
    message,
    showCopyRow,
    turnTexts,
  }: {
    message: IMessageText;
    showCopyRow?: boolean;
    turnTexts?: string[];
  }) => (
    <div
      data-testid={`msgtext-${message.id}`}
      data-copy-row={String(showCopyRow ?? true)}
      data-copy-texts={turnTexts?.join('|')}
    >
      {message.content.content}
    </div>
  ),
}));

vi.mock('@/renderer/pages/conversation/Messages/components/MessageTips', () => ({
  default: () => <div>tips</div>,
}));

vi.mock('@/renderer/pages/conversation/Messages/components/MessageToolCall', () => ({
  default: () => <div>tool_call</div>,
}));

vi.mock('@/renderer/pages/conversation/Messages/components/MessageToolGroup', () => ({
  default: ({ message }: { message: IMessageToolGroup }) => (
    <div data-testid='tool-group' data-message-id={message.id}>
      tool_group
    </div>
  ),
}));

vi.mock('@/renderer/pages/conversation/Messages/components/MessageAgentStatus', () => ({
  default: () => <div>agent_status</div>,
}));

vi.mock('@/renderer/pages/conversation/Messages/components/MessagePermission', () => ({
  default: () => <div>permission</div>,
}));

vi.mock('@/renderer/pages/conversation/Messages/acp/MessageAcpPermission', () => ({
  default: () => <div>acp_permission</div>,
}));

vi.mock('@/renderer/pages/conversation/Messages/acp/MessageAcpToolCall', () => ({
  default: ({ message }: { message: IMessageAcpToolCall }) => (
    <div
      data-testid='acp-tool-call'
      data-message-id={message.id}
      data-diff-count={message.content.update.content?.filter((item) => item.type === 'diff').length ?? 0}
    >
      acp_tool_call
    </div>
  ),
}));

vi.mock('@/renderer/pages/conversation/Messages/components/MessagePlan', () => ({
  default: () => <div>plan</div>,
}));

vi.mock('@/renderer/pages/conversation/Messages/components/MessageThinking', () => ({
  default: () => <div>thinking</div>,
}));

vi.mock('@/renderer/pages/conversation/Messages/components/MessageCronTrigger', () => ({
  default: () => <div>cron_trigger</div>,
}));

vi.mock('@/renderer/pages/conversation/Messages/components/MessageSkillSuggest', () => ({
  default: () => <div>skill_suggest</div>,
}));

vi.mock('@/renderer/pages/conversation/Messages/components/MessageToolGroupSummary', () => ({
  default: ({ messages }: { messages: Array<IMessageToolGroup | IMessageAcpToolCall> }) => (
    <div data-testid='tool-summary'>{messages.map((message) => message.id).join(',')}</div>
  ),
}));

vi.mock('@/renderer/pages/conversation/Messages/MessageFileChanges', () => ({
  __esModule: true,
  default: ({ diffsChanges }: MessageFileChangesProps) => (
    <div data-testid='file-changes' data-file-count={diffsChanges?.length ?? 0}>
      file_changes
    </div>
  ),
  parseDiff: parseDiffMock,
}));

vi.mock('@/renderer/pages/conversation/Messages/components/SelectionReplyButton', () => ({
  default: () => null,
}));

vi.mock('@icon-park/react', () => ({
  Down: () => <span>down</span>,
  Right: () => <span />,
}));

function createTextMessage(): IMessageText {
  return {
    id: 'message-1',
    msg_id: 'msg-1',
    conversation_id: 'conversation-1',
    type: 'text',
    position: 'left',
    content: {
      content: 'streaming reply',
    },
    created_at: 1,
  };
}

type AcpToolCallOptions = {
  id?: string;
  status?: IMessageAcpToolCall['content']['update']['status'];
  content?: IMessageAcpToolCall['content']['update']['content'];
  truncated?: boolean;
};

function createAcpToolCall({
  id = 'acp-edit-1',
  status = 'completed',
  content,
  truncated = false,
}: AcpToolCallOptions = {}): IMessageAcpToolCall {
  return {
    id,
    msg_id: id,
    conversation_id: 'conversation-1',
    type: 'acp_tool_call',
    position: 'left',
    content: {
      session_id: 'session-1',
      ...(truncated
        ? {
            _compact: {
              truncated: true,
              original_size: 90000,
              preview_chars: 4096,
            },
          }
        : {}),
      update: {
        sessionUpdate: 'tool_call_update',
        tool_call_id: id,
        status,
        title: 'Edit file',
        kind: 'edit',
        content,
      },
    },
    created_at: 2,
  } as IMessageAcpToolCall;
}

function createToolGroup(content: IMessageToolGroup['content'], id = 'tool-group-1'): IMessageToolGroup {
  return {
    id,
    msg_id: id,
    conversation_id: 'conversation-1',
    type: 'tool_group',
    position: 'left',
    content,
    created_at: 2,
  };
}

function Wrapper({
  children,
  messages = [createTextMessage()],
  loading = false,
  pagination,
}: PropsWithChildren<{
  messages?: TMessage[];
  loading?: boolean;
  pagination?: Partial<MessagePaginationState>;
}>): JSX.Element {
  return (
    <MessageListLoadingProvider value={loading}>
      <MessagePaginationProvider
        value={{
          hasMoreBefore: false,
          hasMoreAfter: false,
          isLoadingBefore: false,
          isLoadingAnchor: false,
          ...pagination,
        }}
      >
        <MessageListProvider value={messages}>{children}</MessageListProvider>
      </MessagePaginationProvider>
    </MessageListLoadingProvider>
  );
}

function ReplaceMessagesButton({ messages }: { messages: TMessage[] }): JSX.Element {
  const updateMessages = useUpdateMessageList();
  return <button onClick={() => updateMessages(messages)}>replace messages</button>;
}

describe('MessageList', () => {
  beforeEach(() => {
    mockIsProcessing = false;
    mockPendingConfirmations = 0;
    mockActiveTurnId = null;
    mockLocationState = {};
    mockArtifacts = [];
    orderProjectionMock.mockReset().mockImplementation((_conversationId: string, messages: TMessage[]) => ({
      messages: messages.toSorted((left, right) => (left.created_at ?? 0) - (right.created_at ?? 0)),
      coverage: 'unavailable',
    }));
    mockTurnSnapshot = {
      records: new Map(),
      messageTurnIds: new Map(),
      toolTurnIds: new Map(),
      backendTurnIds: new Map(),
    };
    scrollElementIntoViewMock.mockReset();
    preserveScrollAnchorMock.mockReset();
    loadMessagePageMock.mockReset();
    parseDiffMock.mockReset();
    parseDiffMock.mockReturnValue({
      file_name: 'file.ts',
      fullPath: '/workspace/file.ts',
      insertions: 1,
      deletions: 1,
      diff: 'diff',
    });
    useTeamPermissionMock.mockReturnValue(null);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    [4830000, '1小时 20分钟 30秒'],
    [105000, '1分钟 45秒'],
    [23000, '23秒'],
    [3600000, '1小时 0秒'],
    [60000, '1分钟 0秒'],
    [59999, '59秒'],
    [0, '0秒'],
  ])('shows %i milliseconds in hours, minutes and seconds', (durationMs, expected) => {
    render(<TurnProcess id='duration' expanded={false} durationMs={durationMs} onExpandedChange={() => {}} />);

    expect(screen.getByRole('button')).toHaveTextContent(`· ${expected}`);
  });

  it.each([undefined, -1, NaN, Infinity])('hides an unavailable or invalid duration: %s', (durationMs) => {
    render(<TurnProcess id='duration' expanded={false} durationMs={durationMs} onExpandedChange={() => {}} />);

    expect(screen.getByRole('button')).toHaveTextContent(/^messages.turnProcess.title$/);
  });

  it('keeps elapsed time anchored when activity changes and stops it on completion', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-24T04:00:00Z'));
    const startedAtMs = Date.now() - 5000;
    const props = { id: 'live-clock', expanded: false, onExpandedChange: () => {}, startedAtMs };
    const view = render(<TurnProcess {...props} isRunning activity={{ kind: 'waiting' }} />);
    expect(screen.getByRole('button', { name: /messages.turnProcess.running/ })).toHaveTextContent('· 5秒');

    act(() => vi.advanceTimersByTime(2000));
    view.rerender(<TurnProcess {...props} isRunning activity={{ kind: 'responding' }} />);
    expect(screen.getByRole('button')).toHaveTextContent('· 7秒');

    view.rerender(<TurnProcess {...props} outcome='completed' durationMs={7000} />);
    act(() => vi.advanceTimersByTime(3000));
    expect(screen.getByRole('button', { name: /messages.turnProcess.completed/ })).toHaveTextContent('· 7秒');
  });

  it('rotates concurrent tool names without expanding their details', () => {
    vi.useFakeTimers();
    const props = { id: 'tools', expanded: false, onExpandedChange: () => {}, isRunning: true };
    const view = render(<TurnProcess {...props} activity={{ kind: 'tool', tools: ['ReadFile', 'Search'] }} />);
    const summary = within(screen.getByTestId('turn-process-tools'));
    expect(summary.getByRole('status')).toHaveTextContent('正在调用工具：ReadFile');

    act(() => vi.advanceTimersByTime(2000));
    expect(summary.getByRole('status')).toHaveTextContent('正在调用工具：Search');

    view.rerender(<TurnProcess {...props} activity={{ kind: 'tool', tools: ['ReadFile'] }} />);
    expect(summary.getByRole('status')).toHaveTextContent('正在调用工具：ReadFile');
    expect(summary.getByRole('button')).toHaveAttribute('aria-expanded', 'false');
  });

  it('uses the recorded duration instead of the message timestamp estimate', () => {
    mockTurnSnapshot = {
      ...mockTurnSnapshot,
      records: new Map([['turn-1', { turnId: 'turn-1', state: 'completed', startedAt: 1000, completedAt: 106000 }]]),
    };
    const messages = [
      { ...createTextMessage(), id: 'user', turn_id: 'turn-1', position: 'right', created_at: 1000 },
      { ...createAcpToolCall(), turn_id: 'turn-1', created_at: 2000 },
      { ...createTextMessage(), id: 'answer', turn_id: 'turn-1', created_at: 24000 },
    ] as TMessage[];
    render(<MessageList />, { wrapper: ({ children }) => <Wrapper messages={messages}>{children}</Wrapper> });

    expect(screen.getByRole('button', { name: /messages.turnProcess.completed/ })).toHaveTextContent('· 1分钟 45秒');
    expect(screen.queryByTitle('根据消息时间估算')).not.toBeInTheDocument();
  });

  it('estimates older history from the user message through the final answer', () => {
    const messages = [
      { ...createTextMessage(), id: 'user', position: 'right', created_at: 1000 },
      { ...createAcpToolCall(), created_at: 2000 },
      { ...createTextMessage(), id: 'answer', created_at: 24000 },
    ] as TMessage[];
    render(<MessageList />, { wrapper: ({ children }) => <Wrapper messages={messages}>{children}</Wrapper> });

    expect(screen.getByTitle('根据消息时间估算')).toHaveTextContent('· ≈ 23秒');
  });

  it('keeps the same whole-turn duration across a mid-turn follow-up', () => {
    const messages = [
      { ...createTextMessage(), id: 'user', turn_id: 'turn-1', position: 'right', created_at: 1000 },
      { ...createAcpToolCall(), turn_id: 'turn-1', created_at: 2000 },
      { ...createTextMessage(), id: 'followup', turn_id: 'turn-1', position: 'right', created_at: 10000 },
      { ...createTextMessage(), id: 'more-progress', turn_id: 'turn-1', created_at: 11000 },
      { ...createAcpToolCall(), id: 'second-tool', turn_id: 'turn-1', created_at: 12000 },
      { ...createTextMessage(), id: 'answer', turn_id: 'turn-1', created_at: 24000 },
    ] as TMessage[];
    render(<MessageList />, { wrapper: ({ children }) => <Wrapper messages={messages}>{children}</Wrapper> });

    const durations = screen.getAllByTitle('根据消息时间估算');
    expect(durations).toHaveLength(1);
    for (const duration of durations) expect(duration).toHaveTextContent('· ≈ 23秒');
  });

  it('does not include an earlier turn in the next turn duration', () => {
    const messages = [
      { ...createTextMessage(), id: 'first-user', position: 'right', created_at: 1000 },
      { ...createAcpToolCall(), id: 'first-tool', created_at: 2000 },
      { ...createTextMessage(), id: 'first-answer', created_at: 24000 },
      { ...createTextMessage(), id: 'second-user', position: 'right', created_at: 60000 },
      { ...createAcpToolCall(), id: 'second-tool', created_at: 61000 },
      { ...createTextMessage(), id: 'second-answer', created_at: 165000 },
    ] as TMessage[];
    render(<MessageList />, { wrapper: ({ children }) => <Wrapper messages={messages}>{children}</Wrapper> });

    expect(screen.getAllByTitle('根据消息时间估算').map((element) => element.textContent)).toEqual([
      '· ≈ 23秒',
      '· ≈ 1分钟 45秒',
    ]);
  });

  it('does not invent a history duration when the start of the turn is missing', () => {
    const messages = [createAcpToolCall(), { ...createTextMessage(), id: 'answer', created_at: 24000 }];
    render(<MessageList />, { wrapper: ({ children }) => <Wrapper messages={messages}>{children}</Wrapper> });

    expect(screen.getByRole('button', { name: 'messages.turnProcess.completed' })).toHaveTextContent(
      /^messages.turnProcess.completed$/
    );
  });

  it('never renders a plan as a stream row (it belongs to ConversationPlanBar)', () => {
    // A plan is a replaceable snapshot pinned above the send box, not a message.
    // Filtered rather than rendered as null: a null row still occupies a slot.
    render(
      <>
        <MessageList />
        <ReplaceMessagesButton
          messages={[
            {
              id: 'text-before',
              msg_id: 'turn-a',
              conversation_id: 'conversation-1',
              type: 'text',
              position: 'left',
              created_at: 1,
              content: { content: 'before the plan' },
            } as TMessage,
            {
              id: 'plan:turn-a',
              msg_id: 'turn-a',
              conversation_id: 'conversation-1',
              type: 'plan',
              position: 'left',
              created_at: 2,
              content: { entries: [{ content: 'PLAN_ENTRY_MARKER', status: 'pending' }] },
            } as TMessage,
            {
              id: 'text-after',
              msg_id: 'turn-b',
              conversation_id: 'conversation-1',
              type: 'text',
              position: 'left',
              created_at: 3,
              content: { content: 'after the plan' },
            } as TMessage,
          ]}
        />
      </>,
      { wrapper: ({ children }) => <Wrapper>{children}</Wrapper> }
    );

    fireEvent.click(screen.getByText('replace messages'));

    // Assert on the ROW, not on rendered entry text: this file stubs the message
    // components, so entry text would be absent either way and the test would
    // pass against the unfixed code.
    const content = screen.getByTestId('message-list-content');
    expect(content.querySelectorAll('[data-message-type="plan"]')).toHaveLength(0);
    expect(content.querySelectorAll('[data-message-type="text"]')).toHaveLength(2);
    expect(screen.getByText('before the plan')).toBeInTheDocument();
    expect(screen.getByText('after the plan')).toBeInTheDocument();
  });

  it('renders message rows with external margin spacing in the plain scroll list', () => {
    render(<MessageList />, {
      wrapper: ({ children }) => <Wrapper>{children}</Wrapper>,
    });

    expect(screen.getByTestId('message-list-scroller')).toBeInTheDocument();
    expect(screen.getByTestId('message-list-content')).toBeInTheDocument();

    const messageRow = screen.getByTestId('message-text-left');
    expect(messageRow.className).toContain('m-t-10px');
    expect(messageRow.className).not.toContain('pt-10px');
  });

  it('uses container-responsive fluid width for standalone message rows', () => {
    render(<MessageList />, {
      wrapper: ({ children }) => <Wrapper>{children}</Wrapper>,
    });

    const messageRow = screen.getByTestId('message-text-left');
    expect(messageRow.className).toContain('chat-surface-fluid');
    expect(messageRow.className).not.toContain('w-[calc(100%-24px)]');
    expect(messageRow.className).not.toContain('md:w-[calc(100%-clamp(80px,10vw,240px))]');
    expect(messageRow.className).not.toContain('max-w-780px');
  });

  it('uses the same container-responsive width in team mode', () => {
    // Team and standalone rows share one class. Width is decided by the column the
    // rows are given, not by the mode: `.chat-surface-fluid` is full-width until
    // its container passes the gutter threshold. A team parallel column (~400px)
    // therefore still renders full width, while team single view — which fills the
    // chat area — gets the same gutters as a standalone conversation, leaving room
    // for the anchor rail instead of crowding the text.
    useTeamPermissionMock.mockReturnValue({
      isTeamMode: true,
      isLeaderAgent: true,
      leaderConversationId: 'conversation-1',
      allConversationIds: ['conversation-1'],
      propagateMode: vi.fn(),
      warmupSession: vi.fn().mockResolvedValue(undefined),
    });

    render(<MessageList />, {
      wrapper: ({ children }) => <Wrapper>{children}</Wrapper>,
    });

    const messageRow = screen.getByTestId('message-text-left');
    expect(messageRow.className).toContain('chat-surface-fluid');
    // No hardcoded viewport-based widths: the container query owns the breakpoint.
    expect(messageRow.className).not.toContain('w-[calc(100%-24px)]');
    expect(messageRow.className).not.toContain('md:w-[calc(100%-clamp(80px,10vw,240px))]');
  });

  it('shows the copy row only on the last AI text of each turn', () => {
    // Turn 1: thinking + text(a) + tool + text(b) -> row only on text(b).
    // A user message ends the turn. Turn 2: text(c) -> row on text(c).
    const messages = [
      { id: 'think-1', type: 'thinking', position: 'left', content: { content: 'thinking' }, created_at: 1 },
      { id: 'text-a', type: 'text', position: 'left', content: { content: 'a' }, created_at: 2 },
      { id: 'tool-1', type: 'tool_call', position: 'left', content: { content: 't' }, created_at: 3 },
      { id: 'text-b', type: 'text', position: 'left', content: { content: 'b' }, created_at: 4 },
      { id: 'user-1', type: 'text', position: 'right', content: { content: 'q' }, created_at: 5 },
      { id: 'text-c', type: 'text', position: 'left', content: { content: 'c' }, created_at: 6 },
    ] as unknown as IMessageText[];

    render(<MessageList />, {
      wrapper: ({ children }) => <Wrapper messages={messages}>{children}</Wrapper>,
    });

    expect(screen.queryByTestId('msgtext-text-a')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'messages.turnProcess.completed' }));
    // Expanding the process does not add an answer-level copy row to progress.
    expect(screen.getByTestId('msgtext-text-a').getAttribute('data-copy-row')).toBe('false');
    // Last AI text of turn 1 (after the tool block) keeps the row — fallback strategy.
    expect(screen.getByTestId('msgtext-text-b').getAttribute('data-copy-row')).toBe('true');
    // User message always keeps its own row.
    expect(screen.getByTestId('msgtext-user-1').getAttribute('data-copy-row')).toBe('true');
    // Turn 2's only/last text keeps the row.
    expect(screen.getByTestId('msgtext-text-c').getAttribute('data-copy-row')).toBe('true');
  });

  it('withholds the streaming turn copy row but keeps earlier finished turns', () => {
    mockIsProcessing = true;
    // Turn 1 finished (text-a), then a user message, then turn 2 still streaming (text-b).
    const messages = [
      { id: 'text-a', type: 'text', position: 'left', content: { content: 'a' }, created_at: 1 },
      { id: 'user-1', type: 'text', position: 'right', content: { content: 'q' }, created_at: 2 },
      { id: 'text-b', type: 'text', position: 'left', content: { content: 'b' }, created_at: 3 },
    ] as unknown as IMessageText[];

    render(<MessageList />, {
      wrapper: ({ children }) => <Wrapper messages={messages}>{children}</Wrapper>,
    });

    // Earlier finished turn keeps its row even while a later turn streams.
    expect(screen.getByTestId('msgtext-text-a').getAttribute('data-copy-row')).toBe('true');
    // The in-progress final turn withholds its row until streaming ends.
    expect(screen.getByTestId('msgtext-text-b').getAttribute('data-copy-row')).toBe('false');
  });

  it('renders the empty slot when there are no messages', () => {
    render(<MessageList emptySlot={<div>empty state</div>} />, {
      wrapper: ({ children }) => <Wrapper messages={[]}>{children}</Wrapper>,
    });

    expect(screen.getByText('empty state')).toBeInTheDocument();
  });

  it('collapses a completed turn into one process and copies only its trailing answer', () => {
    const messages = [
      { ...createTextMessage(), id: 'progress-a', content: { content: 'checking files' }, created_at: 1 },
      { ...createAcpToolCall(), id: 'read-a', created_at: 2 },
      { ...createTextMessage(), id: 'progress-b', content: { content: 'checking results' }, created_at: 3 },
      { ...createAcpToolCall(), id: 'read-b', created_at: 4 },
      { ...createTextMessage(), id: 'answer-a', content: { content: 'result one' }, created_at: 5 },
      { ...createTextMessage(), id: 'answer-b', content: { content: 'result two' }, created_at: 6 },
    ];
    render(<MessageList />, { wrapper: ({ children }) => <Wrapper messages={messages}>{children}</Wrapper> });

    expect(screen.queryByText('checking files')).not.toBeInTheDocument();
    expect(screen.getByTestId('msgtext-answer-b')).toHaveAttribute('data-copy-texts', 'result one|result two');
    const disclosure = screen.getByRole('button', { name: 'messages.turnProcess.completed' });
    expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(disclosure);
    expect(screen.getByText('checking files')).toBeInTheDocument();
    expect(screen.getByText('checking results')).toBeInTheDocument();
    fireEvent.keyDown(disclosure, { key: ' ' });
    expect(screen.queryByText('checking files')).not.toBeInTheDocument();
  });

  it('keeps the recovered answer after tools even when history timestamps place it earlier', () => {
    const progress = { ...createTextMessage(), id: 'progress', content: { content: 'checking files' }, created_at: 1 };
    const answer = { ...createTextMessage(), id: 'answer', content: { content: 'final result' }, created_at: 2 };
    const tool = { ...createAcpToolCall(), id: 'read-a', created_at: 3 };
    orderProjectionMock.mockReturnValue({ messages: [progress, tool, answer], coverage: 'verified' });
    render(<MessageList />, {
      wrapper: ({ children }) => <Wrapper messages={[progress, answer, tool]}>{children}</Wrapper>,
    });

    expect(screen.getByTestId('msgtext-answer')).toHaveAttribute('data-copy-texts', 'final result');
    expect(screen.queryByText('checking files')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'messages.turnProcess.completed' }));
    const toolElement = screen.getByTestId('tool-summary');
    const answerElement = screen.getByTestId('msgtext-answer');
    expect(toolElement.compareDocumentPosition(answerElement) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('locates a recovered text segment by its hidden source without duplicating message anchors', async () => {
    const parent = { ...createTextMessage(), id: 'parent-text', content: { content: 'progress and final result' } };
    const hidden = { ...createTextMessage(), id: 'hidden-answer', hidden: true, content: { content: 'hidden source' } };
    const progress = {
      ...parent,
      content: { content: 'progress' },
      sourceMessageIds: ['parent-text'],
    };
    const answer = {
      ...parent,
      id: 'view-answer',
      content: { content: 'final result' },
      sourceMessageIds: ['parent-text', 'hidden-answer'],
    };
    orderProjectionMock.mockReturnValue({
      messages: [progress, createAcpToolCall(), answer, hidden],
      coverage: 'verified',
    });
    mockLocationState = { targetMessageId: 'hidden-answer' };
    const { container } = render(<MessageList />, {
      wrapper: ({ children }) => <Wrapper messages={[parent, createAcpToolCall(), hidden]}>{children}</Wrapper>,
    });

    await waitFor(() =>
      expect(scrollElementIntoViewMock.mock.calls.at(-1)?.[0]).toHaveAttribute('id', 'message-view-answer')
    );
    const ids = [...container.querySelectorAll('[id^="message-"]')].map((element) => element.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(screen.queryByText('hidden source')).not.toBeInTheDocument();
  });

  it('inserts artifacts without changing the relative order of recovered messages', () => {
    const messages = [
      { ...createTextMessage(), id: 'first-user', position: 'right', created_at: 10 },
      { ...createTextMessage(), id: 'second-user', position: 'right', created_at: 2 },
      { ...createTextMessage(), id: 'third-user', position: 'right', created_at: 3 },
    ] as TMessage[];
    mockArtifacts = [
      {
        id: 'schedule-card',
        conversation_id: 'conversation-1',
        kind: 'cron_trigger',
        status: 'active',
        payload: { cron_job_id: 'job-1', cron_job_name: 'Scheduled task', triggered_at: 5 },
        created_at: 5,
        updated_at: 5,
      },
    ];
    orderProjectionMock.mockReturnValue({ messages, coverage: 'verified' });
    render(<MessageList />, { wrapper: ({ children }) => <Wrapper messages={messages}>{children}</Wrapper> });

    expect(screen.getAllByTestId('message-text-right').map((element) => element.id)).toEqual([
      'message-first-user',
      'message-second-user',
      'message-third-user',
    ]);
    expect(screen.getByTestId('conversation-artifact-cron_trigger')).toBeInTheDocument();
  });

  it('preserves the reading anchor before an asynchronous order projection', () => {
    render(<MessageList />, { wrapper: Wrapper });
    const scroller = screen.getByTestId('message-list-scroller');
    const message = screen.getByTestId('message-text-left');
    Object.defineProperties(scroller, {
      scrollHeight: { configurable: true, value: 2000 },
      clientHeight: { configurable: true, value: 600 },
      scrollTop: { configurable: true, writable: true, value: 200 },
    });
    vi.spyOn(message, 'getBoundingClientRect').mockReturnValue({
      top: 40,
      bottom: 100,
      left: 0,
      right: 100,
      width: 100,
      height: 60,
      x: 0,
      y: 40,
      toJSON: () => ({}),
    });
    const beforeProject = orderProjectionMock.mock.calls.at(-1)?.[2] as (() => void) | undefined;
    act(() => beforeProject?.());

    expect(preserveScrollAnchorMock).toHaveBeenLastCalledWith(message);
  });

  it('keeps a visible descendant in place when splitting moves the reading anchor into the folded process', () => {
    const parent = {
      ...createTextMessage(),
      id: 'parent-text',
      content: { content: 'progress and final result' },
      created_at: 3,
    };
    const tool = createAcpToolCall();
    let projectedMessages: TMessage[] = [tool, parent];
    orderProjectionMock.mockImplementation(() => ({ messages: projectedMessages, coverage: 'verified' }));
    const view = render(<MessageList />, {
      wrapper: ({ children }) => <Wrapper messages={[tool, parent]}>{children}</Wrapper>,
    });
    const scroller = screen.getByTestId('message-list-scroller');
    Object.defineProperties(scroller, {
      scrollHeight: { configurable: true, value: 2000 },
      clientHeight: { configurable: true, value: 600 },
      scrollTop: { configurable: true, writable: true, value: 200 },
    });
    const anchor = screen.getByTestId('message-text-left');
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue({
      top: 80,
      bottom: 160,
      left: 0,
      right: 100,
      width: 100,
      height: 80,
      x: 0,
      y: 80,
      toJSON: () => ({}),
    });
    const beforeProject = orderProjectionMock.mock.calls.at(-1)?.[2] as (() => void) | undefined;
    act(() => beforeProject?.());
    projectedMessages = [
      { ...parent, content: { content: 'progress' } },
      tool,
      {
        ...parent,
        id: 'view-answer',
        content: { content: 'final result' },
        sourceMessageIds: ['parent-text'],
      } as TMessage,
    ];
    view.rerender(<MessageList />);

    expect(document.getElementById('message-parent-text')).not.toBeInTheDocument();
    expect(scroller.scrollTop).toBe(120);
    expect(screen.getByText('final result')).toBeInTheDocument();
  });

  it('keeps running tools folded and shows intermediate text until the turn completes', () => {
    mockIsProcessing = true;
    const messages = [
      { ...createTextMessage(), id: 'progress', content: { content: 'working' }, created_at: 1 },
      createAcpToolCall(),
      { ...createTextMessage(), id: 'answer', content: { content: 'finished result' }, created_at: 3 },
    ];
    const view = render(<MessageList />, {
      wrapper: ({ children }) => <Wrapper messages={messages}>{children}</Wrapper>,
    });
    expect(screen.getByText('working')).toBeInTheDocument();
    expect(screen.queryByTestId('tool-summary')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'messages.turnProcess.running' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
    mockIsProcessing = false;
    view.rerender(<MessageList />);
    expect(screen.queryByText('working')).not.toBeInTheDocument();
    expect(screen.getByText('finished result')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'messages.turnProcess.completed' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
  });

  it.each(['completed', 'error', 'incomplete'] as const)(
    'labels a shared process using the outcome of all follow-up segments: %s',
    (state) => {
      const messages: TMessage[] = [
        { ...createAcpToolCall({ id: 'first-tool' }), turn_id: 'shared-turn', created_at: 1 },
        { ...createTextMessage(), id: 'follow-up', turn_id: 'shared-turn', position: 'right', created_at: 2 },
        { ...createAcpToolCall({ id: 'last-tool' }), turn_id: 'shared-turn', created_at: 3 },
        { ...createTextMessage(), id: 'answer', turn_id: 'shared-turn', created_at: 4 },
      ];
      if (state === 'error') {
        messages.push({
          ...createTextMessage(),
          id: 'error',
          turn_id: 'shared-turn',
          type: 'tips',
          content: { type: 'error', content: 'Request failed' },
          created_at: 5,
        });
      }
      render(<MessageList />, {
        wrapper: ({ children }) => (
          <Wrapper messages={messages} pagination={{ hasMoreAfter: state === 'incomplete' }}>
            {children}
          </Wrapper>
        ),
      });

      const label = state === 'completed' ? /messages.turnProcess.completed/ : /messages.turnProcess.title/;
      expect(screen.getAllByRole('button', { name: label })).toHaveLength(1);
    }
  );

  it('shows a waiting status before the first assistant event', () => {
    mockIsProcessing = true;
    mockActiveTurnId = 'accepted-turn';
    mockTurnSnapshot.records = new Map([
      ['accepted-turn', { turnId: 'accepted-turn', state: 'running', startedAt: Date.now() - 5000 }],
    ]);
    render(<MessageList emptySlot={<div>empty state</div>} />, {
      wrapper: ({ children }) => <Wrapper messages={[]}>{children}</Wrapper>,
    });

    expect(screen.getByRole('status')).toHaveTextContent('等待模型响应');
    expect(screen.getByTestId('turn-process-accepted-turn')).toHaveTextContent('· 5秒');
    expect(screen.queryByText('empty state')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('keeps one user-controlled process as later tools arrive without duplicating prose', () => {
    mockIsProcessing = true;
    const first = createAcpToolCall({ id: 'first-tool', status: 'in_progress' });
    const nextMessages = [
      createAcpToolCall({ id: 'first-tool' }),
      { ...createTextMessage(), id: 'progress', content: { content: 'found the files' }, created_at: 3 },
      { ...createAcpToolCall({ id: 'next-tool', status: 'in_progress' }), created_at: 4 },
    ];
    render(
      <Wrapper messages={[first]}>
        <MessageList />
        <ReplaceMessagesButton messages={nextMessages} />
      </Wrapper>
    );
    expect(screen.getByRole('status')).toHaveTextContent('正在调用工具：Edit file');
    fireEvent.click(screen.getByRole('button', { name: 'messages.turnProcess.running' }));
    fireEvent.click(screen.getByText('replace messages'));

    expect(screen.getByText('found the files')).toBeInTheDocument();
    expect(screen.getAllByTestId('tool-summary').map((item) => item.textContent)).toEqual(['first-tool', 'next-tool']);
    expect(screen.getByRole('button', { name: 'messages.turnProcess.running' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    expect(screen.getAllByText('found the files')).toHaveLength(1);
  });

  it.each([false, true])('uses one execution process for interleaved replies (follow-up=%s)', (withFollowup) => {
    mockIsProcessing = true;
    mockActiveTurnId = 'one-turn';
    const messages = [
      { ...createAcpToolCall({ id: 'first-tool' }), turn_id: 'one-turn' },
      { ...createTextMessage(), id: 'progress', turn_id: 'one-turn', created_at: 3 },
      ...(withFollowup
        ? [{ ...createTextMessage(), id: 'follow-up', turn_id: 'one-turn', position: 'right', created_at: 4 }]
        : []),
      { ...createAcpToolCall({ id: 'second-tool', status: 'in_progress' }), turn_id: 'one-turn', created_at: 5 },
    ] as TMessage[];
    render(<MessageList />, {
      wrapper: ({ children }) => <Wrapper messages={messages}>{children}</Wrapper>,
    });

    expect(screen.getAllByRole('button', { name: /messages.turnProcess.(running|title)/ })).toHaveLength(1);
    expect(screen.getByTestId('msgtext-progress')).toBeInTheDocument();
    if (withFollowup) expect(screen.getByTestId('msgtext-follow-up')).toBeInTheDocument();
    expect(screen.queryByTestId('tool-summary')).not.toBeInTheDocument();
  });

  it('preserves an expanded running segment when an ACP update adds a file diff', () => {
    mockIsProcessing = true;
    const first = createAcpToolCall({ status: 'in_progress' });
    const completed = createAcpToolCall({
      content: [{ type: 'diff', path: '/workspace/file.ts', old_text: 'old', new_text: 'new' }],
    });
    render(
      <Wrapper messages={[first]}>
        <MessageList />
        <ReplaceMessagesButton messages={[completed]} />
      </Wrapper>
    );
    fireEvent.click(screen.getByRole('button', { name: 'messages.turnProcess.running' }));
    fireEvent.click(screen.getByText('replace messages'));

    expect(screen.getByTestId('acp-tool-call')).toHaveAttribute('data-message-id', completed.id);
    expect(screen.getByRole('button', { name: 'messages.turnProcess.running' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
  });

  it('opens a tool targeted by search while the turn is still running', async () => {
    mockIsProcessing = true;
    mockLocationState = { targetMessageId: 'searched-tool' };
    render(<MessageList />, {
      wrapper: ({ children }) => (
        <Wrapper messages={[createAcpToolCall({ id: 'searched-tool', status: 'in_progress' })]}>{children}</Wrapper>
      ),
    });

    await waitFor(() => expect(scrollElementIntoViewMock).toHaveBeenCalled());
    expect(screen.getByTestId('tool-summary')).toHaveTextContent('searched-tool');
  });

  it('folds an expanded running process on cancellation and keeps its details available', () => {
    mockIsProcessing = true;
    mockActiveTurnId = 'cancelled-turn';
    const startedAt = Date.now();
    mockTurnSnapshot.records = new Map([['cancelled-turn', { turnId: 'cancelled-turn', state: 'running', startedAt }]]);
    const messages = [
      { ...createTextMessage(), turn_id: 'cancelled-turn', content: { content: 'checking the project' } },
      { ...createAcpToolCall({ status: 'in_progress' }), turn_id: 'cancelled-turn' },
    ];
    const view = render(<MessageList />, {
      wrapper: ({ children }) => <Wrapper messages={messages}>{children}</Wrapper>,
    });
    fireEvent.click(screen.getByRole('button', { name: /messages.turnProcess.running/ }));
    mockIsProcessing = false;
    mockActiveTurnId = null;
    mockTurnSnapshot.records = new Map([
      ['cancelled-turn', { turnId: 'cancelled-turn', state: 'stopped', startedAt, completedAt: startedAt + 8000 }],
    ]);
    view.rerender(<MessageList />);

    const disclosure = screen.getByRole('button', { name: /已取消/ });
    expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    expect(disclosure).toHaveTextContent('· 8秒');
    expect(screen.getByRole('status')).toHaveTextContent('用户已取消');
    expect(screen.queryByText('checking the project')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tool-summary')).not.toBeInTheDocument();

    fireEvent.click(disclosure);
    expect(screen.getByText('checking the project')).toBeInTheDocument();
    expect(screen.getByTestId('tool-summary')).toBeInTheDocument();
  });

  it('shows cancellation when the user stops before the first assistant event', () => {
    mockTurnSnapshot.records = new Map([
      ['cancelled-turn', { turnId: 'cancelled-turn', state: 'stopped', startedAt: 1000, completedAt: 9000 }],
    ]);
    const user = { ...createTextMessage(), turn_id: 'cancelled-turn', position: 'right' } as IMessageText;
    render(<MessageList />, {
      wrapper: ({ children }) => <Wrapper messages={[user]}>{children}</Wrapper>,
    });

    expect(screen.getByText('streaming reply')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('用户已取消');
    expect(screen.getByText('已取消')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('keeps late partial output inside the cancelled process', () => {
    mockTurnSnapshot.records = new Map([['cancelled-turn', { turnId: 'cancelled-turn', state: 'stopped' }]]);
    const tool = { ...createAcpToolCall(), turn_id: 'cancelled-turn' };
    render(
      <Wrapper messages={[tool]}>
        <MessageList />
        <ReplaceMessagesButton
          messages={[tool, { ...createTextMessage(), id: 'late-draft', turn_id: 'cancelled-turn', created_at: 3 }]}
        />
      </Wrapper>
    );
    fireEvent.click(screen.getByText('replace messages'));

    expect(screen.queryByTestId('msgtext-late-draft')).not.toBeInTheDocument();
    expect(screen.getAllByText('用户已取消')).toHaveLength(1);
    expect(screen.getByRole('button', { name: /已取消/ })).toHaveAttribute('aria-expanded', 'false');
  });

  it('archives the real acknowledged stop while the backend is still cancelling', () => {
    resetConversationRuntimeViewStoreForTest();
    const running: TConversationRuntimeSummary = {
      state: 'running',
      can_send_message: false,
      has_task: true,
      task_status: 'running',
      is_processing: true,
      pending_confirmations: 0,
      turn_id: 'real-stop-turn',
    };
    localSendStarted('conversation-1');
    localSendAccepted('conversation-1', 'real-stop-turn', running, 'accepted-user');
    mockTurnSnapshot = getConversationTurnSnapshot('conversation-1');
    mockIsProcessing = true;
    mockActiveTurnId = 'real-stop-turn';
    // These legacy assistant frames have no per-frame turn id.
    const messages = [
      { ...createTextMessage(), id: 'user', msg_id: 'accepted-user', position: 'right', created_at: 0 },
      createAcpToolCall({ id: 'first-tool' }),
      { ...createTextMessage(), id: 'progress', content: { content: 'still researching' }, created_at: 3 },
      { ...createAcpToolCall({ id: 'next-tool', status: 'in_progress' }), created_at: 4 },
    ] as TMessage[];
    const view = render(<MessageList />, {
      wrapper: ({ children }) => <Wrapper messages={messages}>{children}</Wrapper>,
    });
    expect(screen.getByRole('status')).toHaveTextContent('正在调用工具：Edit file');
    expect(screen.getAllByRole('button', { name: /messages.turnProcess.running/ })).toHaveLength(1);

    localStopRequested('conversation-1', 'real-stop-turn');
    localStopAcknowledged('conversation-1', 'real-stop-turn', {
      ...running,
      state: 'cancelling',
      is_processing: false,
      can_send_message: true,
    });
    const runtime = getConversationRuntimeViewSnapshot('conversation-1');
    mockIsProcessing = runtime.isProcessing;
    mockActiveTurnId = runtime.activeTurnId;
    mockTurnSnapshot = getConversationTurnSnapshot('conversation-1');
    view.rerender(<MessageList />);

    expect(runtime.isProcessing).toBe(true);
    expect(screen.getAllByRole('button', { name: /已取消/ })).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent('用户已取消');
    expect(screen.queryByText('still researching')).not.toBeInTheDocument();
    expect(screen.queryByText('等待模型响应')).not.toBeInTheDocument();
  });

  it('does not offer empty cancelled history when earlier pages exist', () => {
    mockTurnSnapshot.records = new Map([['empty-cancel', { turnId: 'empty-cancel', state: 'stopped' }]]);
    render(<MessageList />, {
      wrapper: ({ children }) => (
        <Wrapper
          messages={[{ ...createTextMessage(), turn_id: 'empty-cancel', position: 'right' }]}
          pagination={{ hasMoreBefore: true, oldestCursor: 'older' }}
        >
          {children}
        </Wrapper>
      ),
    });
    expect(screen.getByRole('status')).toHaveTextContent('用户已取消');
    expect(screen.queryByRole('button', { name: /已取消/ })).not.toBeInTheDocument();
    expect(loadMessagePageMock).not.toHaveBeenCalled();
  });

  it('opens a searched progress message before scrolling to its DOM node', async () => {
    mockLocationState = { targetMessageId: 'searched-progress' };
    const messages = [
      { ...createTextMessage(), id: 'searched-progress', content: { content: 'search target' }, created_at: 1 },
      createAcpToolCall(),
      { ...createTextMessage(), id: 'answer', content: { content: 'final result' }, created_at: 3 },
    ];
    render(<MessageList />, { wrapper: ({ children }) => <Wrapper messages={messages}>{children}</Wrapper> });
    await waitFor(() => expect(scrollElementIntoViewMock).toHaveBeenCalled());
    expect(scrollElementIntoViewMock.mock.calls[0][0]).toBe(document.getElementById('message-searched-progress'));
    expect(screen.getByText('search target')).toBeInTheDocument();
  });

  it('collapses after a final answer is flushed later than the completion state', () => {
    mockIsProcessing = true;
    const progress = {
      ...createTextMessage(),
      id: 'late-progress',
      content: { content: 'still checking' },
      created_at: 1,
    };
    const messages = [progress, createAcpToolCall()];
    const view = render(
      <>
        <MessageList />
        <ReplaceMessagesButton
          messages={[
            ...messages,
            { ...createTextMessage(), id: 'late-answer', content: { content: 'late result' }, created_at: 3 },
          ]}
        />
      </>,
      {
        wrapper: ({ children }) => <Wrapper messages={messages}>{children}</Wrapper>,
      }
    );
    mockIsProcessing = false;
    view.rerender(
      <>
        <MessageList />
        <ReplaceMessagesButton
          messages={[
            ...messages,
            { ...createTextMessage(), id: 'late-answer', content: { content: 'late result' }, created_at: 3 },
          ]}
        />
      </>
    );
    expect(screen.queryByText('still checking')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tool-summary')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'replace messages' }));
    expect(screen.queryByText('still checking')).not.toBeInTheDocument();
    expect(screen.getByText('late result')).toBeInTheDocument();
  });

  it.each([
    { withFollowup: false, running: false },
    { withFollowup: true, running: false },
    { withFollowup: false, running: true },
    { withFollowup: true, running: true },
  ])(
    'loads a missing process from an answer page (follow-up=$withFollowup, running=$running)',
    async ({ withFollowup, running }) => {
      mockIsProcessing = running;
      mockActiveTurnId = running ? 'paged-turn' : null;
      const answer = {
        ...createTextMessage(),
        id: 'paged-answer',
        turn_id: 'paged-turn',
        content: { content: 'paged result' },
        created_at: 4,
      };
      const followup = {
        ...createTextMessage(),
        id: 'paged-followup',
        turn_id: 'paged-turn',
        position: 'right',
        content: { content: 'more detail' },
        created_at: 3,
      } as IMessageText;
      const historyMessages: TMessage[] = [
        {
          ...createTextMessage(),
          id: 'paged-user',
          position: 'right',
          content: { content: 'question' },
          created_at: 0,
        },
        {
          ...createTextMessage(),
          id: 'paged-progress',
          turn_id: 'paged-turn',
          content: { content: 'earlier work' },
          created_at: 1,
        },
        { ...createAcpToolCall(), turn_id: 'paged-turn' },
      ];
      loadMessagePageMock.mockResolvedValueOnce({
        items: historyMessages,
        oldest_cursor: null,
        newest_cursor: 'c2',
        has_more_before: false,
        has_more_after: true,
      });
      render(
        <>
          <MessageList />
          {running && (
            <ReplaceMessagesButton
              messages={[
                ...historyMessages,
                ...(withFollowup ? [followup] : []),
                answer,
                {
                  ...createAcpToolCall({ id: 'live-tool', status: 'in_progress' }),
                  turn_id: 'paged-turn',
                  created_at: 5,
                },
              ]}
            />
          )}
        </>,
        {
          wrapper: ({ children }) => (
            <Wrapper
              messages={withFollowup ? [followup, answer] : [answer]}
              pagination={{ oldestCursor: 'c1', hasMoreBefore: true }}
            >
              {children}
            </Wrapper>
          ),
        }
      );
      expect(screen.queryByTitle('根据消息时间估算')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /messages.turnProcess.(completed|running)/ }));
      await waitFor(() => expect(screen.getByText('earlier work')).toBeInTheDocument());
      expect(screen.getByText('paged result')).toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: /messages.turnProcess.(completed|running)/ })).toHaveLength(1);
      await waitFor(() => expect(screen.getByTestId('tool-summary')).toHaveTextContent('acp-edit-1'));
      if (running) {
        fireEvent.click(screen.getByRole('button', { name: 'replace messages' }));
        expect(screen.getAllByTestId('tool-summary').map((item) => item.textContent)).toEqual([
          'acp-edit-1',
          'live-tool',
        ]);
        expect(screen.getByRole('button', { name: /messages.turnProcess.running/ })).toHaveAttribute(
          'aria-expanded',
          'true'
        );
      }
    }
  );

  describe('history viewport backfill', () => {
    let viewportHeight: number;
    let contentHeight: () => number;
    const resizeCallbacks = new Set<ResizeObserverCallback>();

    function historyText(id: string, content: string, createdAt: number, position: 'left' | 'right' = 'left') {
      return {
        ...createTextMessage(),
        id,
        msg_id: id,
        position,
        content: { content },
        created_at: createdAt,
      };
    }

    async function notifyResize() {
      await act(async () => {
        for (const callback of resizeCallbacks) callback([], {} as ResizeObserver);
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      });
    }

    beforeEach(() => {
      viewportHeight = 600;
      contentHeight = () => 200;
      resizeCallbacks.clear();
      vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
        return this.dataset.testid === 'message-list-scroller' ? viewportHeight : 0;
      });
      vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
        return ['message-list-scroller', 'message-list-content'].includes(this.dataset.testid ?? '')
          ? contentHeight()
          : 0;
      });
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(private readonly callback: ResizeObserverCallback) {
            resizeCallbacks.add(callback);
          }
          observe() {}
          unobserve() {}
          disconnect() {
            resizeCallbacks.delete(this.callback);
          }
        }
      );
    });

    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });

    it('restores earlier questions when the latest 50 messages belong to a collapsed final turn', async () => {
      const process: TMessage[] = Array.from({ length: 49 }, (_, index) =>
        index % 2 === 0
          ? {
              ...createAcpToolCall({ id: `latest-tool-${index}` }),
              turn_id: 'latest-turn',
              created_at: index + 5,
            }
          : {
              id: `latest-thought-${index}`,
              msg_id: `latest-thought-${index}`,
              conversation_id: 'conversation-1',
              type: 'thinking',
              position: 'left',
              turn_id: 'latest-turn',
              content: { content: 'working', status: 'done' },
              created_at: index + 5,
            }
      );
      const answer = { ...historyText('latest-answer', 'latest answer', 54), turn_id: 'latest-turn' };
      loadMessagePageMock.mockResolvedValueOnce({
        items: [
          historyText('earlier-question', 'earlier question', 1, 'right'),
          historyText('earlier-answer', 'earlier answer', 2),
          { ...historyText('latest-question', 'latest question', 3, 'right'), turn_id: 'latest-turn' },
          { ...createAcpToolCall({ id: 'first-tool' }), turn_id: 'latest-turn', created_at: 4 },
        ],
        oldest_cursor: 'beginning',
        newest_cursor: 'before-latest',
        has_more_before: false,
        has_more_after: true,
      });
      render(<MessageList />, {
        wrapper: ({ children }) => (
          <Wrapper messages={[...process, answer]} pagination={{ oldestCursor: 'latest', hasMoreBefore: true }}>
            {children}
          </Wrapper>
        ),
      });

      await waitFor(() => expect(screen.getByText('earlier question')).toBeInTheDocument());
      expect(screen.getAllByTestId(/^msgtext-/).map((element) => element.textContent)).toEqual([
        'earlier question',
        'earlier answer',
        'latest question',
        'latest answer',
      ]);
      expect(screen.queryByTestId('tool-summary')).not.toBeInTheDocument();
    });

    it('continues through short pages and stops once earlier messages fill the viewport', async () => {
      contentHeight = () => (document.getElementById('message-older-question') ? 900 : 200);
      loadMessagePageMock
        .mockResolvedValueOnce({
          items: [{ ...createAcpToolCall({ id: 'more-process' }), created_at: 2 }],
          oldest_cursor: 'middle',
          newest_cursor: 'middle',
          has_more_before: true,
          has_more_after: true,
        })
        .mockResolvedValueOnce({
          items: [historyText('older-question', 'older question', 1, 'right')],
          oldest_cursor: 'older',
          newest_cursor: 'older',
          has_more_before: true,
          has_more_after: true,
        });
      render(<MessageList />, {
        wrapper: ({ children }) => (
          <Wrapper
            messages={[historyText('latest-answer', 'latest answer', 3)]}
            pagination={{ oldestCursor: 'latest', hasMoreBefore: true }}
          >
            {children}
          </Wrapper>
        ),
      });

      await waitFor(() => expect(screen.getByText('older question')).toBeInTheDocument());
      await notifyResize();
      expect(loadMessagePageMock.mock.calls.map(([, options]) => options.before)).toEqual(['latest', 'middle']);
      expect(screen.queryByTestId('tool-summary')).not.toBeInTheDocument();
    });

    it('loads older messages after a resize makes the existing content shorter than the viewport', async () => {
      viewportHeight = 100;
      loadMessagePageMock.mockResolvedValueOnce({
        items: [historyText('older-question', 'older question', 1, 'right')],
        oldest_cursor: 'beginning',
        newest_cursor: 'beginning',
        has_more_before: false,
        has_more_after: true,
      });
      render(<MessageList />, {
        wrapper: ({ children }) => (
          <Wrapper
            messages={[historyText('latest-answer', 'latest answer', 2)]}
            pagination={{ oldestCursor: 'latest', hasMoreBefore: true }}
          >
            {children}
          </Wrapper>
        ),
      });
      expect(loadMessagePageMock).not.toHaveBeenCalled();

      viewportHeight = 600;
      await notifyResize();

      await waitFor(() => expect(screen.getByText('older question')).toBeInTheDocument());
      expect(loadMessagePageMock).toHaveBeenCalledTimes(1);
    });

    it('stops automatic retries after a failed page but lets a scroll retry it', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      loadMessagePageMock.mockRejectedValueOnce(new Error('history unavailable')).mockResolvedValueOnce({
        items: [historyText('older-question', 'older question', 1, 'right')],
        oldest_cursor: 'beginning',
        newest_cursor: 'beginning',
        has_more_before: false,
        has_more_after: true,
      });
      render(<MessageList />, {
        wrapper: ({ children }) => (
          <Wrapper
            messages={[historyText('latest-answer', 'latest answer', 2)]}
            pagination={{ oldestCursor: 'latest', hasMoreBefore: true }}
          >
            {children}
          </Wrapper>
        ),
      });

      await waitFor(() => expect(consoleError).toHaveBeenCalled());
      await notifyResize();
      expect(loadMessagePageMock).toHaveBeenCalledTimes(1);
      fireEvent.scroll(screen.getByTestId('message-list-scroller'));

      await waitFor(() => expect(screen.getByText('older question')).toBeInTheDocument());
    });

    it.each([false, true])(
      'waits for a pending viewport page before loading an expanded process (cancelled: %s)',
      async (cancelled) => {
        let finishFirstPage!: () => void;
        loadMessagePageMock
          .mockReturnValueOnce(
            new Promise((resolve) => {
              finishFirstPage = () =>
                resolve({
                  items: [{ ...createAcpToolCall({ id: 'middle-tool' }), created_at: 2 }],
                  oldest_cursor: 'middle',
                  newest_cursor: 'middle',
                  has_more_before: true,
                  has_more_after: true,
                });
            })
          )
          .mockResolvedValueOnce({
            items: [
              historyText('older-question', 'older question', 0, 'right'),
              historyText('earlier-work', 'earlier work', 1),
            ],
            oldest_cursor: 'beginning',
            newest_cursor: 'earlier-work',
            has_more_before: false,
            has_more_after: true,
          });
        render(<MessageList />, {
          wrapper: ({ children }) => (
            <Wrapper
              messages={[historyText('latest-answer', 'latest answer', 3)]}
              pagination={{ oldestCursor: 'latest', hasMoreBefore: true }}
            >
              {children}
            </Wrapper>
          ),
        });
        await waitFor(() => expect(loadMessagePageMock).toHaveBeenCalledTimes(1));
        fireEvent.click(screen.getByRole('button', { name: /messages.turnProcess.completed/ }));
        if (cancelled) fireEvent.click(screen.getByRole('button', { name: /messages.turnProcess.completed/ }));
        expect(loadMessagePageMock).toHaveBeenCalledTimes(1);

        contentHeight = () => 900;
        await act(async () => finishFirstPage());
        await notifyResize();

        if (cancelled) {
          expect(loadMessagePageMock).toHaveBeenCalledTimes(1);
        } else {
          await waitFor(() => expect(screen.getByText('earlier work')).toBeInTheDocument());
          expect(loadMessagePageMock.mock.calls.map(([, options]) => options.before)).toEqual(['latest', 'middle']);
        }
      }
    );

    it('preserves the message visible when a delayed history page arrives after expanding the process', async () => {
      let finishPage!: () => void;
      loadMessagePageMock.mockReturnValueOnce(
        new Promise((resolve) => {
          finishPage = () =>
            resolve({
              items: [historyText('older-question', 'older question', 1, 'right')],
              oldest_cursor: 'beginning',
              newest_cursor: 'beginning',
              has_more_before: false,
              has_more_after: true,
            });
        })
      );
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        if (this.dataset.testid === 'message-list-scroller') return new DOMRect(0, 0, 100, 600);
        return new DOMRect(0, this.id === 'message-current-progress' ? 20 : -100, 100, 100);
      });
      render(<MessageList />, {
        wrapper: ({ children }) => (
          <Wrapper
            messages={[
              historyText('current-progress', 'current progress', 2),
              { ...createAcpToolCall({ id: 'current-tool' }), created_at: 3 },
              historyText('latest-answer', 'latest answer', 4),
            ]}
            pagination={{ oldestCursor: 'latest', hasMoreBefore: true }}
          >
            {children}
          </Wrapper>
        ),
      });
      await waitFor(() => expect(loadMessagePageMock).toHaveBeenCalledTimes(1));
      expect(preserveScrollAnchorMock).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: /messages.turnProcess.completed/ }));
      preserveScrollAnchorMock.mockClear();

      await act(async () => finishPage());
      await notifyResize();

      expect(preserveScrollAnchorMock).toHaveBeenCalledExactlyOnceWith(
        document.getElementById('message-current-progress')
      );
    });

    it('loads the searched message window before attempting viewport backfill', async () => {
      mockLocationState = { targetMessageId: 'searched-history' };
      const loadAnchorPage = vi
        .spyOn(ipcBridge.database.getConversationMessages, 'invoke')
        .mockReturnValue(new Promise(() => {}));
      const view = render(<MessageList />, {
        wrapper: ({ children }) => (
          <Wrapper
            messages={[historyText('latest-answer', 'latest answer', 2)]}
            pagination={{ oldestCursor: 'latest', hasMoreBefore: true }}
          >
            {children}
          </Wrapper>
        ),
      });

      await waitFor(() => expect(loadAnchorPage).toHaveBeenCalledTimes(1));
      expect(
        loadAnchorPage.mock.calls.map(([params]) => ({
          anchorMessageId: params.anchor_message_id,
          before: params.before,
        }))
      ).toEqual([{ anchorMessageId: 'searched-history', before: undefined }]);
      expect(loadMessagePageMock).not.toHaveBeenCalled();
      view.unmount();
    });

    it('resumes viewport backfill after locating a user message already in the current page', async () => {
      mockLocationState = { targetMessageId: 'current-question' };
      loadMessagePageMock.mockResolvedValueOnce({
        items: [historyText('older-question', 'older question', 1, 'right')],
        oldest_cursor: 'beginning',
        newest_cursor: 'beginning',
        has_more_before: false,
        has_more_after: true,
      });
      render(<MessageList />, {
        wrapper: ({ children }) => (
          <Wrapper
            messages={[
              historyText('current-question', 'current question', 2, 'right'),
              historyText('latest-answer', 'latest answer', 3),
            ]}
            pagination={{ oldestCursor: 'latest', hasMoreBefore: true }}
          >
            {children}
          </Wrapper>
        ),
      });

      await waitFor(() => expect(screen.getByText('older question')).toBeInTheDocument());
      expect(loadMessagePageMock).toHaveBeenCalledTimes(1);
    });

    it('stops backfilling when an older page does not advance its cursor', async () => {
      loadMessagePageMock.mockResolvedValueOnce({
        items: [],
        oldest_cursor: 'latest',
        newest_cursor: 'latest',
        has_more_before: true,
        has_more_after: true,
      });
      render(<MessageList />, {
        wrapper: ({ children }) => (
          <Wrapper
            messages={[historyText('latest-answer', 'latest answer', 2)]}
            pagination={{ oldestCursor: 'latest', hasMoreBefore: true }}
          >
            {children}
          </Wrapper>
        ),
      });

      await waitFor(() => expect(loadMessagePageMock).toHaveBeenCalledTimes(1));
      await notifyResize();
      expect(loadMessagePageMock).toHaveBeenCalledTimes(1);
      expect(screen.getByText('latest answer')).toBeInTheDocument();
    });
  });

  it('reveals a collapsed process when the conversation anchor requests its message', async () => {
    const messages = [
      { ...createTextMessage(), id: 'jump-progress', content: { content: 'jump target' }, created_at: 1 },
      createAcpToolCall(),
      { ...createTextMessage(), id: 'answer', content: { content: 'final result' }, created_at: 3 },
    ];
    render(<MessageList />, { wrapper: ({ children }) => <Wrapper messages={messages}>{children}</Wrapper> });
    act(() => {
      window.dispatchEvent(
        new CustomEvent(CHAT_MESSAGE_JUMP_EVENT, {
          detail: { conversation_id: 'conversation-1', messageId: 'jump-progress' },
        })
      );
    });
    await waitFor(() => expect(scrollElementIntoViewMock).toHaveBeenCalled());
    expect(screen.getByText('jump target')).toBeInTheDocument();
  });

  it('keeps permission requests and streamed text visible while the running process is folded', () => {
    mockIsProcessing = true;
    mockPendingConfirmations = 1;
    const messages = [
      createTextMessage(),
      createAcpToolCall({ status: 'in_progress' }),
      {
        id: 'permission',
        type: 'permission',
        position: 'left',
        conversation_id: 'conversation-1',
        content: {},
        created_at: 3,
      },
    ] as TMessage[];
    render(<MessageList />, { wrapper: ({ children }) => <Wrapper messages={messages}>{children}</Wrapper> });
    const disclosure = screen.getByRole('button', { name: 'messages.turnProcess.running' });
    fireEvent.click(disclosure);
    fireEvent.click(disclosure);
    expect(screen.queryByTestId('tool-summary')).not.toBeInTheDocument();
    expect(screen.getByText('streaming reply')).toBeInTheDocument();
    expect(screen.getByText('permission')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('等待确认');
  });

  it('renders a skeleton while the initial message batch is loading', () => {
    render(<MessageList emptySlot={<div>empty state</div>} />, {
      wrapper: ({ children }) => (
        <Wrapper messages={[]} loading>
          {children}
        </Wrapper>
      ),
    });

    expect(screen.getByTestId('message-list-skeleton')).toBeInTheDocument();
    expect(screen.queryByText('empty state')).not.toBeInTheDocument();
  });

  it('renders complete ACP diffs through the specialized file-change message', () => {
    const message = createAcpToolCall({
      content: [
        { type: 'content', content: { type: 'text', text: 'updated both files' } },
        { type: 'diff', path: '/workspace/a.ts', old_text: 'old a', new_text: 'new a' },
        { type: 'diff', path: '/workspace/b.ts', old_text: 'old b', new_text: 'new b' },
      ],
    });

    render(<MessageList />, {
      wrapper: ({ children }) => <Wrapper messages={[message]}>{children}</Wrapper>,
    });

    expect(screen.getByTestId('acp-tool-call')).toHaveAttribute('data-diff-count', '2');
    expect(screen.queryByTestId('tool-summary')).not.toBeInTheDocument();
  });

  it('renders a newly created file when only new text is present', () => {
    const message = createAcpToolCall({
      content: [{ type: 'diff', path: '/workspace/new-file.ts', new_text: 'export const created = true;' }],
    });

    render(<MessageList />, {
      wrapper: ({ children }) => <Wrapper messages={[message]}>{children}</Wrapper>,
    });

    expect(screen.getByTestId('acp-tool-call')).toHaveAttribute('data-diff-count', '1');
    expect(screen.queryByTestId('tool-summary')).not.toBeInTheDocument();
  });

  it('keeps ACP calls without diffs in View Steps', () => {
    const message = createAcpToolCall({
      id: 'acp-read-1',
      content: [{ type: 'content', content: { type: 'text', text: 'file contents' } }],
    });

    render(<MessageList />, {
      wrapper: ({ children }) => <Wrapper messages={[message]}>{children}</Wrapper>,
    });

    expect(screen.getByTestId('tool-summary')).toHaveTextContent('acp-read-1');
    expect(screen.queryByTestId('acp-tool-call')).not.toBeInTheDocument();
  });

  it('keeps malformed ACP diffs in View Steps instead of showing misleading stats', () => {
    const message = createAcpToolCall({
      content: [
        { type: 'diff', path: '/workspace/valid.ts', old_text: 'old', new_text: 'new' },
        null,
        { type: 'diff', new_text: 'missing path' },
      ] as unknown as IMessageAcpToolCall['content']['update']['content'],
    });

    render(<MessageList />, {
      wrapper: ({ children }) => <Wrapper messages={[message]}>{children}</Wrapper>,
    });

    expect(screen.getByTestId('tool-summary')).toHaveTextContent(message.id);
    expect(screen.queryByTestId('acp-tool-call')).not.toBeInTheDocument();
  });

  it('keeps an ACP message without an update in View Steps', () => {
    const message = {
      ...createAcpToolCall({ id: 'acp-missing-update' }),
      content: { session_id: 'session-1' },
    } as unknown as IMessageAcpToolCall;

    render(<MessageList />, {
      wrapper: ({ children }) => <Wrapper messages={[message]}>{children}</Wrapper>,
    });

    expect(screen.getByTestId('tool-summary')).toHaveTextContent(message.id);
    expect(screen.queryByTestId('acp-tool-call')).not.toBeInTheDocument();
  });

  it('keeps truncated ACP diffs in View Steps instead of calculating stats from the preview', () => {
    const message = createAcpToolCall({
      truncated: true,
      content: [{ type: 'diff', path: '/workspace/file.ts', old_text: 'partial old', new_text: 'partial new' }],
    });

    render(<MessageList />, {
      wrapper: ({ children }) => <Wrapper messages={[message]}>{children}</Wrapper>,
    });

    expect(screen.getByTestId('tool-summary')).toHaveTextContent(message.id);
    expect(screen.queryByTestId('acp-tool-call')).not.toBeInTheDocument();
  });

  it('switches a running tool from View Steps when its completed update adds a diff', () => {
    const runningMessage = createAcpToolCall({ status: 'in_progress' });
    const completedMessage = createAcpToolCall({
      content: [{ type: 'diff', path: '/workspace/file.ts', old_text: 'old', new_text: 'new' }],
    });
    render(
      <Wrapper messages={[runningMessage]}>
        <MessageList />
        <ReplaceMessagesButton messages={[completedMessage]} />
      </Wrapper>
    );

    expect(screen.getByTestId('tool-summary')).toHaveTextContent(runningMessage.id);

    fireEvent.click(screen.getByText('replace messages'));

    expect(screen.getByTestId('acp-tool-call')).toHaveAttribute('data-message-id', completedMessage.id);
    expect(screen.queryByTestId('tool-summary')).not.toBeInTheDocument();
  });

  it('preserves surrounding tool summaries when an ACP edit contains multiple diffs', () => {
    const readMessage = createAcpToolCall({ id: 'acp-read-1' });
    const editMessage = createAcpToolCall({
      id: 'acp-edit-1',
      content: [
        { type: 'diff', path: '/workspace/a.ts', old_text: 'old a', new_text: 'new a' },
        { type: 'diff', path: '/workspace/b.ts', old_text: 'old b', new_text: 'new b' },
      ],
    });
    const executeMessage = createAcpToolCall({ id: 'acp-execute-1' });

    render(<MessageList />, {
      wrapper: ({ children }) => <Wrapper messages={[readMessage, editMessage, executeMessage]}>{children}</Wrapper>,
    });

    expect(screen.getByTestId('acp-tool-call')).toHaveAttribute('data-diff-count', '2');
    expect(screen.getAllByTestId('tool-summary')).toHaveLength(2);
    expect(screen.getAllByTestId('tool-summary').map((item) => item.textContent)).toEqual([
      'acp-read-1',
      'acp-execute-1',
    ]);
  });

  it('preserves the legacy single WriteFile summary path', () => {
    const message = createToolGroup([
      {
        call_id: 'write-1',
        description: 'Write file',
        name: 'WriteFile',
        render_output_as_markdown: false,
        result_display: {
          file_diff: 'diff --git a/file.ts b/file.ts\n-old\n+new',
          file_name: '/workspace/file.ts',
        },
        status: 'Success',
      },
    ]);

    render(<MessageList />, {
      wrapper: ({ children }) => <Wrapper messages={[message]}>{children}</Wrapper>,
    });

    expect(screen.getByTestId('file-changes')).toHaveAttribute('data-file-count', '1');
    expect(parseDiffMock).toHaveBeenCalledWith('diff --git a/file.ts b/file.ts\n-old\n+new', '/workspace/file.ts');
    expect(screen.queryByTestId('tool-summary')).not.toBeInTheDocument();
  });

  it('aggregates legacy groups containing only structured WriteFile results', () => {
    const message = createToolGroup([
      {
        call_id: 'write-1',
        description: 'Write file',
        name: 'WriteFile',
        render_output_as_markdown: false,
        result_display: {
          file_diff: 'diff --git a/file.ts b/file.ts\n-old\n+new',
          file_name: '/workspace/file.ts',
        },
        status: 'Success',
      },
      {
        call_id: 'write-2',
        description: 'Write second file',
        name: 'WriteFile',
        render_output_as_markdown: false,
        result_display: {
          file_diff: 'diff --git a/second.ts b/second.ts\n-old\n+new',
          file_name: '/workspace/second.ts',
        },
        status: 'Success',
      },
    ]);

    render(<MessageList />, {
      wrapper: ({ children }) => <Wrapper messages={[message]}>{children}</Wrapper>,
    });

    expect(screen.getByTestId('file-changes')).toHaveAttribute('data-file-count', '2');
    expect(screen.queryByTestId('tool-summary')).not.toBeInTheDocument();
  });

  it('keeps mixed legacy tool groups in View Steps without dropping non-file tools', () => {
    const message = createToolGroup([
      {
        call_id: 'write-1',
        description: 'Write file',
        name: 'WriteFile',
        render_output_as_markdown: false,
        result_display: {
          file_diff: 'diff --git a/file.ts b/file.ts\n-old\n+new',
          file_name: '/workspace/file.ts',
        },
        status: 'Success',
      },
      {
        call_id: 'read-1',
        description: 'Read file',
        name: 'ReadFile',
        render_output_as_markdown: false,
        result_display: 'done',
        status: 'Success',
      },
    ]);

    render(<MessageList />, {
      wrapper: ({ children }) => <Wrapper messages={[message]}>{children}</Wrapper>,
    });

    expect(screen.getByTestId('tool-summary')).toHaveTextContent(message.id);
    expect(screen.queryByTestId('file-changes')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tool-group')).not.toBeInTheDocument();
  });
});
