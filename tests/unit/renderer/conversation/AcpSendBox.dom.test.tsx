/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { SWRConfig } from 'swr';
import { BackendHttpError } from '@/common/adapter/httpBridge';
import type { MobileActionSheetEntry } from '@/renderer/components/chat/MobileActionSheet';
import AcpSendBox from '@/renderer/pages/conversation/platforms/acp/AcpSendBox';
import type { UseAcpMessageReturn } from '@/renderer/pages/conversation/platforms/acp/useAcpMessage';
import type { TeamSendBoxRuntime } from '@/renderer/pages/team/components/teamSendRuntime';
import type { IConversationTurnCompletedEvent, IResponseMessage } from '@/common/adapter/ipcBridge';
import type { TConversationRuntimeSummary } from '@/common/config/storage';
import {
  getConversationRuntimeViewSnapshot,
  localSendAccepted,
  resetConversationRuntimeViewStoreForTest,
} from '@/renderer/pages/conversation/runtime/conversationRuntimeViewStore';
import {
  getConversationTurnSnapshot,
  observeConversationTurns,
  resolveConversationMessageTurnId,
} from '@/renderer/services/runtime/conversationTurnIndex';
import { groupMessageTurns, type TurnTimelineItem } from '@/renderer/pages/conversation/Messages/MessageList/turns';

const {
  sendMessageInvokeMock,
  addOrUpdateMessageMock,
  resetStateMock,
  emitterEmitMock,
  useAddEventListenerMock,
  setSendBoxHandlerMock,
  useAcpConfigOptionsMock,
  useTeamPermissionMock,
  isMobileMock,
  mobileActionSheetEntries,
  sendBoxPropsSpy,
  runtimeViewMock,
  useConversationCommandQueueSpy,
  enqueueMock,
  removeMock,
  prioritizeMock,
  commandQueuePanelPropsSpy,
  clearFilesMock,
  draftMutateMock,
  draftContentRef,
  messageWarningMock,
  stopInvokeMock,
  listAvailableSkillsMock,
  useConversationContextMock,
  runtimeViewHookMock,
  runtimeGetMock,
  codexContextWindowMock,
  streamListeners,
  completionListeners,
} = vi.hoisted(() => ({
  sendMessageInvokeMock: vi.fn(),
  addOrUpdateMessageMock: vi.fn(),
  resetStateMock: vi.fn(),
  emitterEmitMock: vi.fn(),
  useAddEventListenerMock: vi.fn(),
  setSendBoxHandlerMock: vi.fn(),
  useAcpConfigOptionsMock: vi.fn(),
  useTeamPermissionMock: vi.fn(),
  sendBoxPropsSpy: vi.fn(),
  isMobileMock: { current: false },
  mobileActionSheetEntries: {
    current: [] as MobileActionSheetEntry[],
  },
  runtimeViewMock: {
    hydrated: true,
    state: 'idle' as const,
    isProcessing: false,
    canSendMessage: true,
    activeTurnId: null as string | null,
    supportsMidturnDelivery: false,
    markSendStarted: vi.fn(),
    markSendAccepted: vi.fn(),
    markSendFailed: vi.fn(),
    markStopRequested: vi.fn(),
    markStopAcknowledged: vi.fn(),
    resetLocalGate: vi.fn(),
  },
  useConversationCommandQueueSpy: vi.fn(),
  enqueueMock: vi.fn(),
  removeMock: vi.fn(),
  prioritizeMock: vi.fn(),
  commandQueuePanelPropsSpy: vi.fn(),
  clearFilesMock: vi.fn(),
  draftMutateMock: vi.fn(),
  draftContentRef: { current: '' },
  messageWarningMock: vi.fn(),
  stopInvokeMock: vi.fn().mockResolvedValue(undefined),
  listAvailableSkillsMock: vi.fn(),
  useConversationContextMock: vi.fn(),
  runtimeViewHookMock: vi.fn(),
  runtimeGetMock: vi.fn(),
  codexContextWindowMock: vi.fn(),
  streamListeners: new Set<(message: IResponseMessage) => void>(),
  completionListeners: new Set<(event: IConversationTurnCompletedEvent) => void>(),
}));

vi.mock('@/common', () => ({
  ipcBridge: {
    hth: { codexContextWindow: { invoke: codexContextWindowMock } },
    fs: { listAvailableSkills: { invoke: listAvailableSkillsMock } },
    connectors: { installed: { invoke: vi.fn().mockResolvedValue([]) } },
    acpConversation: {
      sendMessage: {
        invoke: sendMessageInvokeMock,
      },
    },
    conversation: {
      get: { invoke: runtimeGetMock },
      responseStream: {
        on: (listener: (message: IResponseMessage) => void) => {
          streamListeners.add(listener);
          return () => streamListeners.delete(listener);
        },
      },
      turnCompleted: {
        on: (listener: (event: IConversationTurnCompletedEvent) => void) => {
          completionListeners.add(listener);
          return () => completionListeners.delete(listener);
        },
      },
      listChanged: { on: () => () => {} },
      stop: {
        invoke: stopInvokeMock,
      },
    },
  },
}));

vi.mock('@/renderer/components/chat/SendBox', () => ({
  default: ({
    onSend,
    onChange,
    rightTools,
    sendButtonPrefix,
    topRightOverlay,
    active,
    onFocused,
    disabled,
    sendDisabled,
    onAddToDraft,
    addToDraftDisabled,
    selectedSessions,
    onSelectedSessionsChange,
    crossSessionEnabled,
    isTeamConversation,
    loading,
    onStop,
  }: {
    onSend: (message: string) => Promise<void>;
    onChange?: (value: string) => void;
    rightTools?: React.ReactNode;
    sendButtonPrefix?: React.ReactNode;
    topRightOverlay?: React.ReactNode;
    active?: boolean;
    onFocused?: () => void;
    disabled?: boolean;
    sendDisabled?: boolean;
    onAddToDraft?: () => void;
    addToDraftDisabled?: boolean;
    selectedSessions?: Array<{ id: string }>;
    onSelectedSessionsChange?: (sessions: Array<{ id: string }>) => void;
    crossSessionEnabled?: boolean;
    isTeamConversation?: boolean;
    loading?: boolean;
    onStop?: () => Promise<void>;
  }) => {
    sendBoxPropsSpy({
      active,
      onFocused,
      disabled,
      sendDisabled,
      onAddToDraft,
      addToDraftDisabled,
      selectedSessions,
      crossSessionEnabled,
      isTeamConversation,
    });
    return (
      <div>
        {rightTools}
        {sendButtonPrefix}
        {topRightOverlay}
        {loading && (
          <button type='button' onClick={() => void onStop?.()}>
            stop
          </button>
        )}
        <button type='button' onClick={() => onChange?.('hello')}>
          change
        </button>
        {/* Stands in for choosing a conversation in the `@@` picker. */}
        <button type='button' onClick={() => onSelectedSessionsChange?.([{ id: 'conv_target' }])}>
          pick-session
        </button>
        <button type='button' onClick={() => onAddToDraft?.()}>
          add-to-draft
        </button>
        <button
          type='button'
          onClick={() => {
            // Models the Enter-key submit path: in the real component Enter
            // reaches `onSend` regardless of the button's visual `sendDisabled`
            // state (only a mouse click on the real, disabled button is
            // blocked natively) — the parent decides whether to block+toast.
            void onSend('Hello').catch(() => {});
          }}
        >
          send
        </button>
      </div>
    );
  },
}));

vi.mock('@/renderer/components/agent/AgentModeSelector', () => ({ default: () => null }));
vi.mock('@/renderer/components/chat/CommandQueuePanel', () => ({
  default: (props: { onSendNow: (item: unknown) => void }) => {
    commandQueuePanelPropsSpy(props);
    return null;
  },
}));
vi.mock('@/renderer/components/chat/MobileActionSheet', () => ({
  default: ({ entries }: { entries?: MobileActionSheetEntry[] }) => {
    mobileActionSheetEntries.current = entries ?? [];
    const skillsMenu = entries?.find((entry) => entry.key === 'skills')?.submenu;
    return skillsMenu?.options.map((option) => (
      <button key={option.key} type='button' onClick={() => skillsMenu.onSelect(option.key)}>
        {option.label}
      </button>
    ));
  },
  useAttachEntry: () => ({ entries: [], hiddenFileInput: null }),
}));
vi.mock('@/renderer/components/media/FileAttachButton', () => ({ default: () => null }));
vi.mock('@/renderer/components/media/FilePreview', () => ({ default: () => null }));
vi.mock('@/renderer/components/media/HorizontalFileList', () => ({
  default: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));
vi.mock('@/renderer/hooks/agent/useAcpModelInfo', () => ({
  useAcpModelInfo: () => ({
    model_info: null,
    canSwitch: false,
    selectModel: vi.fn(),
  }),
}));
vi.mock('@/renderer/hooks/agent/useAcpConfigOptions', () => ({
  classifyConfigSetError: () => 'unknown',
  useAcpConfigOptions: useAcpConfigOptionsMock,
}));
vi.mock('@/renderer/hooks/chat/useSendBoxDraft', () => ({
  getSendBoxDraftHook: () => () => ({
    data: {
      atPath: [],
      uploadFile: [],
      content: draftContentRef.current,
    },
    mutate: draftMutateMock,
  }),
}));
vi.mock('@/renderer/hooks/chat/useSendBoxFiles', () => ({
  useSendBoxFiles: () => ({
    handleFilesAdded: vi.fn(),
    clearFiles: clearFilesMock,
  }),
  createSetUploadFile: () => vi.fn(),
}));
vi.mock('@/renderer/hooks/chat/useAutoTitle', () => ({
  useAutoTitle: () => ({
    checkAndUpdateTitle: vi.fn(),
  }),
}));
vi.mock('@/renderer/hooks/context/ConversationContext', () => ({
  useConversationContextSafe: useConversationContextMock,
}));
vi.mock('@/renderer/hooks/context/LayoutContext', () => ({
  useLayoutContext: () => ({ isMobile: isMobileMock.current }),
}));
vi.mock('@/renderer/hooks/file/useOpenFileSelector', () => ({
  useOpenFileSelector: () => ({
    openFileSelector: vi.fn(),
    onSlashBuiltinCommand: vi.fn(),
  }),
}));
vi.mock('@/renderer/hooks/ui/useLatestRef', () => ({
  useLatestRef: <T,>(value: T) => ({ current: value }),
}));
vi.mock('@/renderer/pages/conversation/Messages/hooks', () => ({
  useAddOrUpdateMessage: () => addOrUpdateMessageMock,
}));
vi.mock('@/renderer/pages/conversation/platforms/useConversationCommandQueue', () => ({
  useConversationCommandQueue: (args: unknown) => {
    useConversationCommandQueueSpy(args);
    return {
      items: [],
      isPaused: false,
      isInteractionLocked: false,
      hasPendingCommands: false,
      enqueue: enqueueMock,
      remove: removeMock,
      prioritize: prioritizeMock,
      clear: vi.fn(),
      reorder: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      lockInteraction: vi.fn(),
      unlockInteraction: vi.fn(),
      resetActiveExecution: vi.fn(),
    };
  },
}));
vi.mock('@/renderer/pages/conversation/runtime/useConversationRuntimeView', () => ({
  useConversationRuntimeView: runtimeViewHookMock,
}));
vi.mock('@/renderer/pages/conversation/GroupedHistory/hooks/useConversationListSync', () => ({
  reconcileGeneratingFromRuntime: vi.fn(),
  reconcileWaitingConfirmationFromRuntime: vi.fn(),
  reconcileRecoveredConversationRuntime: vi.fn(),
}));
vi.mock('@/renderer/pages/conversation/Preview', () => ({
  usePreviewContext: () => ({
    setSendBoxHandler: setSendBoxHandlerMock,
  }),
}));
vi.mock('@/renderer/pages/team/hooks/TeamPermissionContext', () => ({
  useTeamPermission: useTeamPermissionMock,
}));
vi.mock('@/renderer/services/FileService', () => ({
  allSupportedExts: [],
}));
vi.mock('@/renderer/utils/emitter', () => ({
  emitter: {
    emit: emitterEmitMock,
  },
  useAddEventListener: useAddEventListenerMock,
}));
vi.mock('@/renderer/utils/file/fileSelection', () => ({
  mergeFileSelectionItems: vi.fn(),
}));
vi.mock('@/renderer/utils/file/messageFiles', () => ({
  collectChatFileRefs: () => [],
  splitChatFileRefs: () => ({ uploadFiles: [], atPath: [] }),
}));
vi.mock('@/renderer/pages/conversation/platforms/acp/useAcpInitialMessage', () => ({
  useAcpInitialMessage: vi.fn(),
}));
vi.mock('@arco-design/web-react', () => ({
  Spin: () => <span data-testid='send-box-status-spinner' />,
  Message: {
    success: vi.fn(),
    error: vi.fn(),
    warning: messageWarningMock,
  },
  Tag: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  Popover: ({ children, content }: { children?: React.ReactNode; content?: React.ReactNode }) => (
    <>
      {children}
      {content}
    </>
  ),
  Button: ({
    children,
    onClick,
    disabled,
  }: {
    children?: React.ReactNode;
    onClick?: () => void;
    disabled?: boolean;
  }) => (
    <button type='button' onClick={onClick} disabled={disabled}>
      {children}
    </button>
  ),
}));

const makeMessageState = (): UseAcpMessageReturn => ({
  thought: { subject: '', description: '' },
  setThought: vi.fn(),
  running: true,
  hasHydratedRunningState: true,
  acpStatus: null,
  aiProcessing: false,
  setAiProcessing: vi.fn(),
  resetState: resetStateMock,
  tokenUsage: null,
  context_limit: 0,
  hasThinkingMessage: false,
  slashCommands: [],
  fetchSlashCommands: vi.fn(),
});

const makeRuntimeConfig = (modelId: string | null = null) => ({
  setStatus: { state: 'idle' },
  mode: null,
  model: modelId ? { id: 'model', currentValue: modelId } : null,
  thoughtLevel: null,
  reload: vi.fn(),
  setConfigOption: vi.fn(),
});

function pendingContextWindow() {
  let resolve!: (limit: number | null) => void;
  const promise = new Promise<number | null>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe('AcpSendBox', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    runtimeViewHookMock.mockImplementation(() => runtimeViewMock);
    runtimeGetMock.mockResolvedValue(null);
    codexContextWindowMock.mockReset().mockResolvedValue(null);
    stopInvokeMock.mockResolvedValue(undefined);
    isMobileMock.current = false;
    mobileActionSheetEntries.current = [];
    runtimeViewMock.hydrated = true;
    runtimeViewMock.state = 'idle';
    runtimeViewMock.isProcessing = false;
    runtimeViewMock.canSendMessage = true;
    runtimeViewMock.activeTurnId = null;
    runtimeViewMock.supportsMidturnDelivery = false;
    draftContentRef.current = '';
    listAvailableSkillsMock.mockResolvedValue([]);
    useConversationContextMock.mockReturnValue(null);
    useTeamPermissionMock.mockReturnValue(null);
    useAcpConfigOptionsMock.mockReturnValue(makeRuntimeConfig());
  });

  it.each([
    { skillIndex: [{ name: 'cron', displayName: '定时任务' }], label: '定时任务' },
    { skillIndex: [], label: 'cron' },
  ])('shows skill label "$label" on mobile and inserts its original command', async ({ skillIndex, label }) => {
    isMobileMock.current = true;
    useConversationContextMock.mockReturnValue({ loadedSkills: ['cron'] });
    listAvailableSkillsMock.mockResolvedValue(skillIndex);

    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <AcpSendBox conversation_id='conv-1' backend='claude' messageState={makeMessageState()} />
      </SWRConfig>
    );

    const skillOption = await screen.findByRole('button', { name: label, exact: true });
    await act(async () => {
      skillOption.click();
    });

    const updateDraft = draftMutateMock.mock.calls.at(-1)?.[0] as (draft: { content: string }) => { content: string };
    expect(updateDraft({ content: '' })).toMatchObject({ content: '/cron ' });
  });

  it('resets ACP loading state when sendMessage fails before any stream error arrives', async () => {
    sendMessageInvokeMock.mockRejectedValue(
      new BackendHttpError({
        method: 'POST',
        path: '/api/conversations/conv-1/messages',
        status: 400,
        body: {
          success: false,
          code: 'WORKSPACE_PATH_RUNTIME_UNAVAILABLE',
          error: 'Workspace path is unavailable during execution: /tmp/missing',
          details: { workspace_path: '/tmp/missing' },
        },
      })
    );

    render(
      <AcpSendBox
        conversation_id='conv-1'
        backend='claude'
        workspacePath='/tmp/missing'
        messageState={makeMessageState()}
      />
    );

    await act(async () => {
      screen.getByRole('button', { name: 'send' }).click();
    });

    await waitFor(() => {
      expect(resetStateMock).toHaveBeenCalledTimes(1);
    });
  });

  it('replaces the conversation draft when a recommended instruction is selected', () => {
    render(
      <AcpSendBox
        conversation_id='conv-1'
        backend='claude'
        workspacePath='/tmp/workspace'
        messageState={makeMessageState()}
      />
    );

    const replaceHandler = useAddEventListenerMock.mock.calls.find(([event]) => event === 'sendbox.replace')?.[1] as
      | ((text: string) => void)
      | undefined;
    expect(replaceHandler).toBeDefined();
    draftMutateMock.mockClear();

    act(() => {
      replaceHandler?.('Recommended instruction');
    });

    const replaceDraft = draftMutateMock.mock.calls.at(-1)?.[0] as (draft: { content: string }) => { content: string };
    expect(replaceDraft({ content: 'Existing draft' })).toMatchObject({ content: 'Recommended instruction' });
  });

  it('shows a progress ring with a window size, a hollow ring without one, and nothing without usage', () => {
    const { container, rerender } = render(
      <AcpSendBox
        conversation_id='conv-1'
        backend='gemini'
        workspacePath='/tmp/workspace'
        messageState={{ ...makeMessageState(), tokenUsage: { total_tokens: 500_000 }, context_limit: 1_000_000 }}
      />
    );
    expect(container.querySelector('.context-usage-indicator')).not.toBeNull();
    expect(container.querySelectorAll('.context-usage-indicator circle')).toHaveLength(2);

    // Usage without an agent-reported denominator renders a hollow ring
    // (track circle only) — the count is real, but a percentage against a
    // made-up window size would lie.
    rerender(
      <AcpSendBox
        conversation_id='conv-1'
        backend='gemini'
        workspacePath='/tmp/workspace'
        messageState={{ ...makeMessageState(), tokenUsage: { total_tokens: 500_000 }, context_limit: 0 }}
      />
    );
    expect(container.querySelector('.context-usage-indicator')).not.toBeNull();
    expect(container.querySelectorAll('.context-usage-indicator circle')).toHaveLength(1);

    rerender(
      <AcpSendBox
        conversation_id='conv-1'
        backend='gemini'
        workspacePath='/tmp/workspace'
        messageState={makeMessageState()}
      />
    );
    expect(container.querySelector('.context-usage-indicator')).toBeNull();
  });

  it('uses the current Codex model catalog window until the backend reports its own window', async () => {
    useAcpConfigOptionsMock.mockReturnValue(makeRuntimeConfig('gpt-6.1-sol'));
    codexContextWindowMock.mockResolvedValue(100_000);
    const messageState = { ...makeMessageState(), tokenUsage: { total_tokens: 10_000 } };
    const { rerender } = render(<AcpSendBox conversation_id='conv-1' backend='codex' messageState={messageState} />);

    expect(await screen.findByText(/10\.0K \/ 100K/)).toBeInTheDocument();
    expect(codexContextWindowMock).toHaveBeenCalledWith({ modelId: 'gpt-6.1-sol' });

    rerender(
      <AcpSendBox conversation_id='conv-1' backend='codex' messageState={{ ...messageState, context_limit: 200_000 }} />
    );
    expect(screen.getByText(/10\.0K \/ 200K/)).toBeInTheDocument();
  });

  it.each([
    { backend: 'gemini', modelId: 'gpt-6.1-sol', contextLimit: 0 },
    { backend: 'codex', modelId: 'gpt-6.1-sol', contextLimit: 100_000 },
    { backend: 'codex', modelId: null, contextLimit: 0 },
  ])(
    'does not request a catalog window for $backend with model $modelId and limit $contextLimit',
    ({ backend, modelId, contextLimit }) => {
      useAcpConfigOptionsMock.mockReturnValue(makeRuntimeConfig(modelId));
      render(
        <AcpSendBox
          conversation_id='conv-1'
          backend={backend}
          messageState={{ ...makeMessageState(), tokenUsage: { total_tokens: 10_000 }, context_limit: contextLimit }}
        />
      );

      expect(codexContextWindowMock).not.toHaveBeenCalled();
    }
  );

  it.each(['empty', 'failed'])('keeps the window unknown when the catalog lookup is %s', async (result) => {
    useAcpConfigOptionsMock.mockReturnValue(makeRuntimeConfig('gpt-6.1-sol'));
    if (result === 'failed') codexContextWindowMock.mockRejectedValue(new Error('IPC unavailable'));
    await act(async () => {
      render(
        <AcpSendBox
          conversation_id='conv-1'
          backend='codex'
          messageState={{ ...makeMessageState(), tokenUsage: { total_tokens: 10_000 } }}
        />
      );
    });

    expect(screen.getByText('Context window size unknown')).toBeInTheDocument();
  });

  it.each(['conversation', 'model'])(
    'clears the catalog window on a %s switch and ignores an older response',
    async (switchType) => {
      const olderRequest = pendingContextWindow();
      const currentRequest = pendingContextWindow();
      codexContextWindowMock
        .mockResolvedValueOnce(100_000)
        .mockReturnValueOnce(olderRequest.promise)
        .mockReturnValueOnce(currentRequest.promise);
      useAcpConfigOptionsMock.mockReturnValue(makeRuntimeConfig('model-1'));
      const messageState = { ...makeMessageState(), tokenUsage: { total_tokens: 10_000 } };
      const { rerender } = render(<AcpSendBox conversation_id='conv-1' backend='codex' messageState={messageState} />);
      await screen.findByText(/10\.0K \/ 100K/);

      useAcpConfigOptionsMock.mockReturnValue(makeRuntimeConfig(switchType === 'model' ? 'model-2' : 'model-1'));
      rerender(
        <AcpSendBox
          conversation_id={switchType === 'conversation' ? 'conv-2' : 'conv-1'}
          backend='codex'
          messageState={messageState}
        />
      );
      expect(screen.getByText('Context window size unknown')).toBeInTheDocument();

      useAcpConfigOptionsMock.mockReturnValue(makeRuntimeConfig(switchType === 'model' ? 'model-3' : 'model-1'));
      rerender(
        <AcpSendBox
          conversation_id={switchType === 'conversation' ? 'conv-3' : 'conv-1'}
          backend='codex'
          messageState={messageState}
        />
      );
      await act(async () => currentRequest.resolve(200_000));
      expect(screen.getByText(/10\.0K \/ 200K/)).toBeInTheDocument();

      await act(async () => olderRequest.resolve(300_000));
      expect(screen.getByText(/10\.0K \/ 200K/)).toBeInTheDocument();
    }
  );

  it('sends messages while the catalog window lookup is pending', async () => {
    useAcpConfigOptionsMock.mockReturnValue(makeRuntimeConfig('gpt-6.1-sol'));
    codexContextWindowMock.mockReturnValue(pendingContextWindow().promise);
    sendMessageInvokeMock.mockResolvedValue({ turn_id: 'turn-1', runtime: null, msg_id: 'msg-1' });
    render(<AcpSendBox conversation_id='conv-1' backend='codex' messageState={makeMessageState()} />);

    await act(async () => screen.getByRole('button', { name: 'send' }).click());

    expect(runtimeViewMock.markSendAccepted).toHaveBeenCalledWith('turn-1', null, 'msg-1');
  });

  it('suppresses internal error cards and loading reset for active-turn busy conflicts', async () => {
    sendMessageInvokeMock.mockRejectedValue(
      new BackendHttpError({
        method: 'POST',
        path: '/api/conversations/conv-1/messages',
        status: 409,
        body: {
          success: false,
          code: 'CONFLICT',
          error: 'conversation conv-1 is already running',
        },
      })
    );

    render(
      <AcpSendBox
        conversation_id='conv-1'
        backend='codex'
        workspacePath='/tmp/workspace'
        messageState={makeMessageState()}
      />
    );

    await act(async () => {
      screen.getByRole('button', { name: 'send' }).click();
    });

    await waitFor(() => {
      expect(sendMessageInvokeMock).toHaveBeenCalledTimes(1);
    });
    expect(addOrUpdateMessageMock).not.toHaveBeenCalled();
    expect(resetStateMock).not.toHaveBeenCalled();
  });

  it('uses container-responsive fluid width instead of a fixed max width', () => {
    render(
      <AcpSendBox
        conversation_id='conv-1'
        backend='codex'
        workspacePath='/tmp/workspace'
        messageState={makeMessageState()}
      />
    );

    const wrapper = screen.getByRole('button', { name: 'send' }).closest('.chat-surface-fluid');
    expect(wrapper?.className).toContain('chat-surface-fluid');
    expect(wrapper?.className).not.toContain('w-[calc(100%-24px)]');
    expect(wrapper?.className).not.toContain('md:w-[calc(100%-clamp(80px,10vw,240px))]');
    expect(wrapper?.className).not.toContain('max-w-800px');
  });

  it('uses the same container-responsive width in team mode', () => {
    // The send box shares one width class with standalone mode; the container query
    // decides whether gutters appear, so a narrow team column still fills its width.
    useTeamPermissionMock.mockReturnValue({
      isTeamMode: true,
      isLeaderAgent: true,
      leaderConversationId: 'conv-1',
      allConversationIds: ['conv-1'],
      propagateMode: vi.fn(),
      warmupSession: vi.fn().mockResolvedValue(undefined),
    });

    render(
      <AcpSendBox
        conversation_id='conv-1'
        backend='codex'
        workspacePath='/tmp/workspace'
        messageState={makeMessageState()}
      />
    );

    const wrapper = screen.getByRole('button', { name: 'send' }).closest('.chat-surface-fluid');
    expect(wrapper?.className).toContain('chat-surface-fluid');
    expect(wrapper?.className).not.toContain('w-[calc(100%-24px)]');
    expect(wrapper?.className).not.toContain('md:w-[calc(100%-clamp(80px,10vw,240px))]');
  });

  it('does not warm up team session on mount or draft content changes', async () => {
    const warmupSession = vi.fn().mockResolvedValue(undefined);
    useTeamPermissionMock.mockReturnValue({
      isTeamMode: true,
      isLeaderAgent: true,
      leaderConversationId: 'conv-1',
      allConversationIds: ['conv-1'],
      propagateMode: vi.fn(),
      warmupSession,
    });

    render(
      <AcpSendBox
        conversation_id='conv-1'
        backend='codex'
        workspacePath='/tmp/workspace'
        messageState={makeMessageState()}
      />
    );

    expect(warmupSession).not.toHaveBeenCalled();

    await act(async () => {
      screen.getByRole('button', { name: 'change' }).click();
    });

    expect(warmupSession).not.toHaveBeenCalled();
  });

  it('does not warm up team session when config options prepare runtime runs', async () => {
    const warmupSession = vi.fn().mockResolvedValue(undefined);
    useTeamPermissionMock.mockReturnValue({
      isTeamMode: true,
      isLeaderAgent: true,
      leaderConversationId: 'conv-1',
      allConversationIds: ['conv-1'],
      propagateMode: vi.fn(),
      warmupSession,
    });

    render(
      <AcpSendBox
        conversation_id='conv-1'
        backend='codex'
        workspacePath='/tmp/workspace'
        messageState={makeMessageState()}
      />
    );

    const configOptionsArgs = useAcpConfigOptionsMock.mock.calls[0]?.[0] as
      | { prepareRuntime?: () => Promise<void> }
      | undefined;
    await configOptionsArgs?.prepareRuntime?.();

    expect(warmupSession).not.toHaveBeenCalled();
  });

  it('still warms up team session before sending a message', async () => {
    sendMessageInvokeMock.mockResolvedValue({ turn_id: 'turn-1', runtime: null, msg_id: 'msg-1' });
    const warmupSession = vi.fn().mockResolvedValue(undefined);
    useTeamPermissionMock.mockReturnValue({
      isTeamMode: true,
      isLeaderAgent: true,
      leaderConversationId: 'conv-1',
      allConversationIds: ['conv-1'],
      propagateMode: vi.fn(),
      warmupSession,
    });

    render(
      <AcpSendBox
        conversation_id='conv-1'
        backend='codex'
        workspacePath='/tmp/workspace'
        messageState={makeMessageState()}
      />
    );

    await act(async () => {
      screen.getByRole('button', { name: 'send' }).click();
    });

    await waitFor(() => {
      expect(warmupSession).toHaveBeenCalledTimes(1);
    });
  });

  it('keeps ACP config options enabled on desktop without rendering a standalone thought selector', () => {
    useAcpConfigOptionsMock.mockReturnValue({
      setStatus: { state: 'idle' },
      mode: null,
      model: null,
      thoughtLevel: {
        id: 'reasoning_effort',
        category: 'thought_level',
        currentValue: 'high',
        options: [{ value: 'high', label: 'High' }],
      },
      reload: vi.fn(),
      setConfigOption: vi.fn(),
    });

    render(
      <AcpSendBox
        conversation_id='conv-1'
        backend='codex'
        workspacePath='/tmp/workspace'
        messageState={makeMessageState()}
      />
    );

    expect(useAcpConfigOptionsMock).toHaveBeenCalledWith(expect.objectContaining({ enabled: true }));
    expect(screen.queryByTestId('mock-thought-selector')).not.toBeInTheDocument();
  });

  it('applies runtime thought level from the mobile action sheet without persisting a global preference', async () => {
    isMobileMock.current = true;
    const setConfigOption = vi.fn().mockResolvedValue([]);
    useAcpConfigOptionsMock.mockReturnValue({
      mode: null,
      model: null,
      thoughtLevel: {
        id: 'reasoning_effort',
        category: 'thought_level',
        currentValue: 'medium',
        options: [
          { value: 'medium', label: 'Medium' },
          { value: 'high', label: 'High' },
        ],
      },
      setStatus: { state: 'idle' },
      setConfigOption,
      reload: vi.fn(),
      isLoading: false,
      configOptions: [],
    });

    render(
      <AcpSendBox
        conversation_id='conv-1'
        backend='codex'
        workspacePath='/tmp/workspace'
        messageState={makeMessageState()}
      />
    );

    await act(async () => {
      mobileActionSheetEntries.current.find((entry) => entry.key === 'thought-level')?.submenu?.onSelect?.('high');
    });

    // This branch dropped global-preference persistence: only the runtime
    // config option is set; nothing is saved to a global agent preference.
    await waitFor(() => {
      expect(setConfigOption).toHaveBeenCalledWith('reasoning_effort', 'high');
    });
  });

  it('does not apply runtime thought level when observed confirmation fails', async () => {
    isMobileMock.current = true;
    const setConfigOption = vi.fn().mockRejectedValue(new Error('command_ack'));
    useAcpConfigOptionsMock.mockReturnValue({
      mode: null,
      model: null,
      thoughtLevel: {
        id: 'reasoning_effort',
        category: 'thought_level',
        currentValue: 'medium',
        options: [{ value: 'high', label: 'High' }],
      },
      setStatus: { state: 'idle' },
      setConfigOption,
      reload: vi.fn(),
      isLoading: false,
      configOptions: [],
    });

    render(
      <AcpSendBox
        conversation_id='conv-1'
        backend='codex'
        workspacePath='/tmp/workspace'
        messageState={makeMessageState()}
      />
    );

    await act(async () => {
      mobileActionSheetEntries.current.find((entry) => entry.key === 'thought-level')?.submenu?.onSelect?.('high');
    });

    await waitFor(() => {
      expect(setConfigOption).toHaveBeenCalledWith('reasoning_effort', 'high');
    });
  });

  it('keeps the send-box status and recovery controls only for team conversations', async () => {
    const messageState = { ...makeMessageState(), aiProcessing: true };
    const view = render(<AcpSendBox conversation_id='conv-1' backend='claude' messageState={messageState} />);
    expect(screen.queryByTestId('send-box-status-spinner')).not.toBeInTheDocument();

    const onRetryStart = vi.fn().mockResolvedValue(undefined);
    const teamRuntime: TeamSendBoxRuntime = {
      runtimeGate: { hydrated: true, canSendMessage: true, isProcessing: false },
      loading: false,
      queuedCount: 0,
      startedAtMs: null,
      statusText: 'Team runtime failed',
      onRetryStart,
    };
    view.rerender(
      <AcpSendBox conversation_id='conv-1' backend='claude' messageState={messageState} teamRuntime={teamRuntime} />
    );
    expect(screen.getByText('Team runtime failed')).toBeInTheDocument();
    await act(async () => screen.getByRole('button', { name: 'Retry start' }).click());
    expect(onRetryStart).toHaveBeenCalledOnce();
  });

  it('passes teamRuntime.isActive and onFocus down to SendBox as active/onFocused', () => {
    const onFocus = vi.fn();
    render(
      <AcpSendBox
        conversation_id='conv-1'
        backend='claude'
        workspacePath='/tmp/workspace'
        messageState={makeMessageState()}
        teamRuntime={{ loading: false, startedAtMs: null, isActive: true, onFocus } as unknown as TeamSendBoxRuntime}
      />
    );
    const props = sendBoxPropsSpy.mock.calls.at(-1)?.[0] as { active?: boolean; onFocused?: () => void };
    expect(props.active).toBe(true);
    props.onFocused?.();
    expect(onFocus).toHaveBeenCalledTimes(1);
  });

  it('keeps the client command queue enabled for backends that can deliver mid-turn (queued items still auto-send)', () => {
    runtimeViewMock.supportsMidturnDelivery = true;

    render(
      <AcpSendBox
        conversation_id='conv-1'
        backend='claude'
        workspacePath='/tmp/workspace'
        messageState={makeMessageState()}
      />
    );

    expect(useConversationCommandQueueSpy).toHaveBeenCalledWith(expect.objectContaining({ enabled: true }));
  });

  it('keeps the client command queue enabled for backends that cannot deliver mid-turn', () => {
    runtimeViewMock.supportsMidturnDelivery = false;

    render(
      <AcpSendBox
        conversation_id='conv-1'
        backend='antigravity'
        workspacePath='/tmp/workspace'
        messageState={makeMessageState()}
      />
    );

    expect(useConversationCommandQueueSpy).toHaveBeenCalledWith(expect.objectContaining({ enabled: true }));
  });

  describe('mid-turn interjection controls', () => {
    it('shows the add-to-draft-box entry for a supporting agent with a non-empty draft, and clicking it enqueues without executing', async () => {
      runtimeViewMock.supportsMidturnDelivery = true;
      runtimeViewMock.isProcessing = true;
      runtimeViewMock.canSendMessage = true;
      draftContentRef.current = 'hello world';

      render(
        <AcpSendBox
          conversation_id='conv-1'
          backend='claude'
          workspacePath='/tmp/workspace'
          messageState={makeMessageState()}
        />
      );

      const props = sendBoxPropsSpy.mock.calls.at(-1)?.[0] as { onAddToDraft?: () => void };
      expect(props.onAddToDraft).toBeDefined();
      await act(async () => {
        props.onAddToDraft?.();
      });

      expect(enqueueMock).toHaveBeenCalledWith({ input: 'hello world', files: [] });
      expect(sendMessageInvokeMock).not.toHaveBeenCalled();
      expect(clearFilesMock).toHaveBeenCalled();
      // setContent('') clears the draft the same way a send would.
      const updater = draftMutateMock.mock.calls.at(-1)?.[0] as (prev: { content: string }) => { content: string };
      expect(updater({ content: 'hello world' })).toEqual(expect.objectContaining({ content: '' }));
    });

    it('shows the add-to-draft-box option for a supporting agent that is idle, as long as the draft is non-empty', async () => {
      // Visibility is keyed only to the draft, not to the agent's busy state —
      // clicking while idle is semantically fine (the queue's own mode governs).
      runtimeViewMock.supportsMidturnDelivery = true;
      runtimeViewMock.isProcessing = false;
      draftContentRef.current = 'hello world';

      render(
        <AcpSendBox
          conversation_id='conv-1'
          backend='claude'
          workspacePath='/tmp/workspace'
          messageState={makeMessageState()}
        />
      );

      const props = sendBoxPropsSpy.mock.calls.at(-1)?.[0] as { onAddToDraft?: () => void };
      expect(props.onAddToDraft).toBeDefined();
    });

    it('disables the Draft box action for a supporting agent with an empty draft, even while replying', () => {
      runtimeViewMock.supportsMidturnDelivery = true;
      runtimeViewMock.isProcessing = true;
      draftContentRef.current = '';

      render(
        <AcpSendBox
          conversation_id='conv-1'
          backend='claude'
          workspacePath='/tmp/workspace'
          messageState={makeMessageState()}
        />
      );

      const props = sendBoxPropsSpy.mock.calls.at(-1)?.[0] as {
        onAddToDraft?: () => void;
        addToDraftDisabled?: boolean;
      };
      expect(props.onAddToDraft).toBeDefined();
      expect(props.addToDraftDisabled).toBe(true);
    });

    it('disables the send button and blocks Enter with a toast for a non-supporting agent while replying, without implicitly enqueuing', async () => {
      runtimeViewMock.supportsMidturnDelivery = false;
      runtimeViewMock.isProcessing = true;
      runtimeViewMock.canSendMessage = true;
      draftContentRef.current = 'hello world';

      render(
        <AcpSendBox
          conversation_id='conv-1'
          backend='antigravity'
          workspacePath='/tmp/workspace'
          messageState={makeMessageState()}
        />
      );

      const props = sendBoxPropsSpy.mock.calls.at(-1)?.[0] as { sendDisabled?: boolean };
      expect(props.sendDisabled).toBe(true);

      await act(async () => {
        screen.getByRole('button', { name: 'send' }).click();
      });

      expect(sendMessageInvokeMock).not.toHaveBeenCalled();
      expect(enqueueMock).not.toHaveBeenCalled();
      expect(clearFilesMock).not.toHaveBeenCalled();
      expect(messageWarningMock).toHaveBeenCalledWith(
        'This agent is still working, so the message can’t be sent directly. Save it to Draft box and send it later.'
      );
    });

    it('sends normally for a non-supporting agent while idle', async () => {
      runtimeViewMock.supportsMidturnDelivery = false;
      runtimeViewMock.isProcessing = false;
      runtimeViewMock.canSendMessage = true;
      sendMessageInvokeMock.mockResolvedValue({ turn_id: 'turn-1', runtime: null, msg_id: 'msg-1' });

      render(
        <AcpSendBox
          conversation_id='conv-1'
          backend='antigravity'
          workspacePath='/tmp/workspace'
          messageState={makeMessageState()}
        />
      );

      const props = sendBoxPropsSpy.mock.calls.at(-1)?.[0] as { sendDisabled?: boolean };
      expect(props.sendDisabled).toBe(false);

      await act(async () => {
        screen.getByRole('button', { name: 'send' }).click();
      });

      await waitFor(() => {
        expect(sendMessageInvokeMock).toHaveBeenCalledTimes(1);
      });
      expect(enqueueMock).not.toHaveBeenCalled();
      expect(messageWarningMock).not.toHaveBeenCalled();
    });
  });

  describe('stop button with the real runtime', () => {
    const conversationId = 'stop-button-conversation';
    const turnId = 'stop-button-turn';
    const question: TurnTimelineItem = {
      id: 'stop-question',
      msg_id: 'stop-question-msg',
      type: 'text',
      position: 'right',
      content: { content: 'Check this project' },
    };
    const runtime = (processing: boolean): TConversationRuntimeSummary => ({
      state: processing ? 'running' : 'idle',
      can_send_message: !processing,
      has_task: true,
      task_status: processing ? 'running' : 'finished',
      is_processing: processing,
      pending_confirmations: 0,
      turn_id: processing ? turnId : null,
    });
    let stopObserving: (() => void) | undefined;

    beforeEach(async () => {
      const actualRuntime = await vi.importActual<
        typeof import('@/renderer/pages/conversation/runtime/useConversationRuntimeView')
      >('@/renderer/pages/conversation/runtime/useConversationRuntimeView');
      runtimeViewHookMock.mockImplementation(actualRuntime.useConversationRuntimeView);
      resetConversationRuntimeViewStoreForTest();
      localStorage.removeItem('aionui.conversation-turns.v1:stop-button-regression');
      stopObserving = observeConversationTurns('stop-button-regression');
      localSendAccepted(conversationId, turnId, runtime(true), question.msg_id);
      runtimeGetMock.mockResolvedValue({ id: conversationId, runtime: runtime(true) });
    });

    afterEach(() => {
      stopObserving?.();
      stopObserving = undefined;
    });

    it.each([
      { phase: 'before the first assistant event', processItems: [] },
      {
        phase: 'during tool execution',
        processItems: [
          {
            id: 'stop-draft',
            type: 'text',
            position: 'left',
            turn_id: turnId,
            content: { content: 'Checking the project' },
          },
          {
            id: 'stop-tool',
            type: 'tool_call',
            turn_id: turnId,
            content: { call_id: 'stop-tool-call', name: 'ReadFile', status: 'running' },
          },
        ],
      },
    ])('records cancellation after clicking Stop $phase without a stopped event', async ({ processItems }) => {
      stopInvokeMock.mockResolvedValue({ runtime: runtime(false) });
      render(<AcpSendBox conversation_id={conversationId} backend='claude' messageState={makeMessageState()} />);
      await act(async () => screen.getByRole('button', { name: 'stop' }).click());

      expect(stopInvokeMock).toHaveBeenCalledWith({ conversation_id: conversationId, turn_id: turnId });
      await waitFor(() => expect(screen.queryByRole('button', { name: 'stop' })).not.toBeInTheDocument());
      const snapshot = getConversationTurnSnapshot(conversationId);
      const view = getConversationRuntimeViewSnapshot(conversationId);
      const turns = groupMessageTurns<TurnTimelineItem>([question, ...processItems], {
        isProcessing: view.isProcessing,
        activeTurnId: view.activeTurnId,
        resolveTurnId: (item) => resolveConversationMessageTurnId(item, snapshot),
        getTurnState: (id) => snapshot.records.get(id)?.state,
      });
      expect(turns.filter((turn) => turn.kind === 'turn')).toMatchObject([
        { state: 'stopped', isRunning: false, processItems, finalItems: [] },
      ]);

      act(() => {
        streamListeners.forEach((listener) =>
          listener({
            conversation_id: conversationId,
            turn_id: turnId,
            msg_id: 'late-finish',
            type: 'finish',
            data: {},
          })
        );
        completionListeners.forEach((listener) =>
          listener({
            session_id: conversationId,
            turn_id: turnId,
            status: 'finished',
            state: 'ai_waiting_input',
            detail: '',
            can_send_message: true,
            runtime: runtime(false),
            workspace: '',
            model: { platform: '', name: '', use_model: '' },
            last_message: { id: 'late-answer', type: 'text', content: null, created_at: Date.now() },
          })
        );
      });
      expect(getConversationTurnSnapshot(conversationId).records.get(turnId)?.state).toBe('stopped');
    });

    it('does not label the task cancelled when the Stop request fails', async () => {
      stopInvokeMock.mockRejectedValue(new Error('Stop request unavailable'));
      render(<AcpSendBox conversation_id={conversationId} backend='claude' messageState={makeMessageState()} />);
      await act(async () => screen.getByRole('button', { name: 'stop' }).click());

      expect(getConversationTurnSnapshot(conversationId).records.get(turnId)?.state).toBe('running');
      expect(getConversationRuntimeViewSnapshot(conversationId).isProcessing).toBe(true);
      expect(screen.getByRole('button', { name: 'stop' })).toBeInTheDocument();
    });
  });

  describe('queued command send-now', () => {
    const queuedItem = { id: 'q1', input: 'queued draft', files: [], created_at: 1 };

    const getOnSendNow = () => {
      const props = commandQueuePanelPropsSpy.mock.calls.at(-1)?.[0] as {
        onSendNow: (item: typeof queuedItem) => void;
      };
      return props.onSendNow;
    };

    it('delivers mid-turn for a supporting agent instead of stopping the turn', async () => {
      runtimeViewMock.supportsMidturnDelivery = true;
      sendMessageInvokeMock.mockResolvedValue({ turn_id: 'turn-1', runtime: null, msg_id: 'msg-1' });

      render(
        <AcpSendBox
          conversation_id='conv-1'
          backend='claude'
          workspacePath='/tmp/workspace'
          messageState={makeMessageState()}
        />
      );

      await act(async () => {
        await getOnSendNow()(queuedItem);
      });

      expect(removeMock).toHaveBeenCalledWith('q1');
      expect(stopInvokeMock).not.toHaveBeenCalled();
      expect(sendMessageInvokeMock).toHaveBeenCalledWith(expect.objectContaining({ input: 'queued draft', files: [] }));
      expect(prioritizeMock).not.toHaveBeenCalled();
      expect(enqueueMock).not.toHaveBeenCalled();
    });

    it('keeps the stop-then-prioritize path for a non-supporting agent', async () => {
      runtimeViewMock.supportsMidturnDelivery = false;
      runtimeViewMock.activeTurnId = 'turn-9';

      render(
        <AcpSendBox
          conversation_id='conv-1'
          backend='antigravity'
          workspacePath='/tmp/workspace'
          messageState={makeMessageState()}
        />
      );

      await act(async () => {
        await getOnSendNow()(queuedItem);
      });

      expect(stopInvokeMock).toHaveBeenCalledWith({ conversation_id: 'conv-1', turn_id: 'turn-9' });
      expect(prioritizeMock).toHaveBeenCalledWith('q1');
      expect(removeMock).not.toHaveBeenCalled();
      expect(sendMessageInvokeMock).not.toHaveBeenCalled();
    });

    it('re-enqueues at the front when a supporting agent fails to deliver mid-turn', async () => {
      runtimeViewMock.supportsMidturnDelivery = true;
      sendMessageInvokeMock.mockRejectedValue(new Error('boom'));
      enqueueMock.mockReturnValue({ id: 'restored-1', input: 'queued draft', files: [], created_at: 123 });

      render(
        <AcpSendBox
          conversation_id='conv-1'
          backend='claude'
          workspacePath='/tmp/workspace'
          messageState={makeMessageState()}
        />
      );

      await act(async () => {
        await getOnSendNow()(queuedItem);
      });

      expect(removeMock).toHaveBeenCalledWith('q1');
      expect(enqueueMock).toHaveBeenCalledWith({ input: 'queued draft', files: [], sessions: undefined });
      expect(prioritizeMock).toHaveBeenCalledWith('restored-1');
    });

    it('keeps the `@@` references when a failed mid-turn send is re-enqueued', async () => {
      // The restore path re-creates the queue item from scratch, so dropping
      // `sessions` here would silently strip the references the user picked.
      runtimeViewMock.supportsMidturnDelivery = true;
      sendMessageInvokeMock.mockRejectedValue(new Error('boom'));
      enqueueMock.mockReturnValue({ id: 'restored-1', input: 'queued draft', files: [], created_at: 123 });

      render(
        <AcpSendBox
          conversation_id='conv-1'
          backend='claude'
          workspacePath='/tmp/workspace'
          messageState={makeMessageState()}
        />
      );

      await act(async () => {
        await getOnSendNow()({ ...queuedItem, sessions: [{ id: 'conv_target' }] });
      });

      expect(enqueueMock).toHaveBeenCalledWith({
        input: 'queued draft',
        files: [],
        sessions: [{ id: 'conv_target' }],
      });
    });
  });

  describe('`@@` session references', () => {
    it('forwards them to sendMessage on a direct send and clears them afterwards', async () => {
      sendMessageInvokeMock.mockResolvedValue({ msg_id: 'm1', turn_id: 't1', runtime: {} });
      render(
        <AcpSendBox
          conversation_id='conv-1'
          backend='claude'
          workspacePath='/tmp/workspace'
          messageState={makeMessageState()}
        />
      );

      await act(async () => {
        screen.getByText('pick-session').click();
      });
      await act(async () => {
        screen.getByText('send').click();
      });

      expect(sendMessageInvokeMock).toHaveBeenCalledWith(
        expect.objectContaining({ sessions: [{ id: 'conv_target' }] })
      );

      // Released with the draft: a leftover reference would silently attach
      // itself to the user's next, unrelated message.
      sendMessageInvokeMock.mockClear();
      await act(async () => {
        screen.getByText('send').click();
      });
      expect(sendMessageInvokeMock).toHaveBeenCalledWith(expect.objectContaining({ sessions: undefined }));
    });

    it('carries them into the draft box and clears them from the send box', async () => {
      // The draft box is the path most likely to lose them: enqueue rebuilds the
      // item, and a message that reaches the agent without its session block
      // fails silently on both sides.
      render(
        <AcpSendBox
          conversation_id='conv-1'
          backend='claude'
          workspacePath='/tmp/workspace'
          messageState={makeMessageState()}
        />
      );

      await act(async () => {
        screen.getByText('pick-session').click();
      });
      await act(async () => {
        screen.getByText('add-to-draft').click();
      });

      expect(enqueueMock).toHaveBeenCalledWith(expect.objectContaining({ sessions: [{ id: 'conv_target' }] }));

      const props = sendBoxPropsSpy.mock.calls.at(-1)?.[0] as { selectedSessions?: Array<{ id: string }> };
      expect(props.selectedSessions).toEqual([]);
    });

    it('offers the picker in an ordinary conversation but not in a team one', () => {
      const { unmount } = render(
        <AcpSendBox
          conversation_id='conv-1'
          backend='claude'
          workspacePath='/tmp/workspace'
          messageState={makeMessageState()}
        />
      );
      let props = sendBoxPropsSpy.mock.calls.at(-1)?.[0] as {
        crossSessionEnabled?: boolean;
        isTeamConversation?: boolean;
      };
      expect(props.crossSessionEnabled).toBe(true);
      expect(props.isTeamConversation).toBe(false);
      unmount();

      render(
        <AcpSendBox
          conversation_id='conv-1'
          backend='claude'
          workspacePath='/tmp/workspace'
          messageState={makeMessageState()}
          teamRuntime={{ loading: false, startedAtMs: null } as unknown as TeamSendBoxRuntime}
        />
      );
      props = sendBoxPropsSpy.mock.calls.at(-1)?.[0] as {
        crossSessionEnabled?: boolean;
        isTeamConversation?: boolean;
      };
      expect(props.isTeamConversation).toBe(true);
    });
  });
});
