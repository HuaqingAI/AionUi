/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tokenUsageFromAcpUsage, useAcpMessage } from '@/renderer/pages/conversation/platforms/acp/useAcpMessage';
import {
  getConversationOrNull,
  getConversationRecoverySnapshot,
} from '@/renderer/pages/conversation/utils/conversationCache';
import { resetConversationTurnClockForTests } from '@/renderer/pages/conversation/utils/conversationTurnClock';
import { resetEnsureConversationRuntimeStateForTests } from '@/renderer/pages/conversation/utils/ensureConversationRuntime';
import type { IResponseMessage } from '@/common/adapter/ipcBridge';

const {
  addOrUpdateMessageMock,
  ensureRuntimeInvokeMock,
  getSlashCommandsInvokeMock,
  getUsageInvokeMock,
  responseStreamOnMock,
  responseStreamHandlerRef,
  recoveryHandlerRef,
} = vi.hoisted(() => ({
  addOrUpdateMessageMock: vi.fn(),
  ensureRuntimeInvokeMock: vi.fn(),
  getSlashCommandsInvokeMock: vi.fn(),
  getUsageInvokeMock: vi.fn(),
  responseStreamOnMock: vi.fn(),
  responseStreamHandlerRef: {
    current: undefined as ((message: IResponseMessage) => void) | undefined,
  },
  recoveryHandlerRef: { current: undefined as ((event: { timestamp: number }) => void) | undefined },
}));

vi.mock('@/renderer/pages/conversation/Messages/hooks', () => ({
  useAddOrUpdateMessage: () => addOrUpdateMessageMock,
  useMergeLiveMessage: () => addOrUpdateMessageMock,
}));

vi.mock('@/renderer/pages/conversation/utils/conversationCache', () => ({
  getConversationOrNull: vi.fn(),
  getConversationRecoverySnapshot: vi.fn(),
}));

vi.mock('@/common', () => ({
  ipcBridge: {
    realtime: {
      recovery: {
        on: vi.fn((handler: (event: { timestamp: number }) => void) => {
          recoveryHandlerRef.current = handler;
          return vi.fn();
        }),
      },
    },
    acpConversation: {
      responseStream: {
        on: responseStreamOnMock.mockImplementation((handler: (message: IResponseMessage) => void) => {
          responseStreamHandlerRef.current = handler;
          return vi.fn();
        }),
      },
    },
    conversation: {
      ensureRuntime: {
        invoke: ensureRuntimeInvokeMock,
      },
      getSlashCommands: {
        invoke: getSlashCommandsInvokeMock,
      },
      getUsage: {
        invoke: getUsageInvokeMock,
      },
    },
  },
}));

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('useAcpMessage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetConversationTurnClockForTests();
    resetEnsureConversationRuntimeStateForTests();
    ensureRuntimeInvokeMock.mockResolvedValue({ recovered: false, config_options: [], runtime: null });
    getSlashCommandsInvokeMock.mockResolvedValue([]);
    getUsageInvokeMock.mockResolvedValue(null);
    responseStreamHandlerRef.current = undefined;
    recoveryHandlerRef.current = undefined;
    vi.mocked(getConversationRecoverySnapshot).mockReset().mockResolvedValue(null);
  });

  it('completes hydration when the conversation lookup fails', async () => {
    vi.mocked(getConversationOrNull).mockRejectedValue(new TypeError('Failed to fetch'));

    const { result } = renderHook(() => useAcpMessage('conv-1'));

    await waitFor(() => {
      expect(result.current.hasHydratedRunningState).toBe(true);
    });

    expect(result.current.running).toBe(false);
    expect(result.current.aiProcessing).toBe(false);
  });

  it('emits a synthetic thinking done update on finish when the stream never sends one', async () => {
    vi.mocked(getConversationOrNull).mockResolvedValue(null);

    const now = Date.now();
    renderHook(() => useAcpMessage('conv-1'));

    expect(responseStreamHandlerRef.current).toBeTypeOf('function');

    responseStreamHandlerRef.current?.({
      type: 'request_trace',
      data: {
        timestamp: now - 4200,
        backend: 'claude',
        model_id: 'model-1',
      },
      msg_id: 'msg-1',
      conversation_id: 'conv-1',
    });

    responseStreamHandlerRef.current?.({
      type: 'thinking',
      data: {
        content: 'alpha',
        status: 'thinking',
      },
      msg_id: 'msg-1',
      conversation_id: 'conv-1',
    });

    responseStreamHandlerRef.current?.({
      type: 'finish',
      data: null,
      msg_id: 'msg-1',
      conversation_id: 'conv-1',
    });

    expect(addOrUpdateMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'thinking',
        msg_id: 'msg-1',
        conversation_id: 'conv-1',
        content: expect.objectContaining({
          status: 'done',
          duration: expect.any(Number),
        }),
      })
    );
  });

  it('completes thinking as soon as the first non-thinking message arrives', async () => {
    vi.mocked(getConversationOrNull).mockResolvedValue(null);

    renderHook(() => useAcpMessage('conv-1'));

    responseStreamHandlerRef.current?.({
      type: 'thinking',
      data: {
        content: 'alpha',
        status: 'thinking',
      },
      msg_id: 'msg-1',
      conversation_id: 'conv-1',
      created_at: 1_000,
    });

    responseStreamHandlerRef.current?.({
      type: 'text',
      data: 'beta',
      msg_id: 'msg-1',
      conversation_id: 'conv-1',
      created_at: 4_200,
    });

    expect(addOrUpdateMessageMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        type: 'thinking',
        msg_id: 'msg-1',
        content: expect.objectContaining({
          status: 'thinking',
        }),
      })
    );
    expect(addOrUpdateMessageMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        type: 'thinking',
        msg_id: 'msg-1',
        content: expect.objectContaining({
          status: 'done',
          duration: 3200,
        }),
      })
    );
    expect(addOrUpdateMessageMock).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        type: 'text',
        msg_id: 'msg-1',
      })
    );
  });

  it('preserves slash-command metadata from available_commands stream updates', async () => {
    vi.mocked(getConversationOrNull).mockResolvedValue(null);

    const { result } = renderHook(() => useAcpMessage('conv-1'));

    act(() => {
      responseStreamHandlerRef.current?.({
        type: 'available_commands',
        data: {
          commands: [
            {
              name: 'review',
              description: 'Review the current diff',
              input: {
                hint: '⌘R',
              },
              _meta: {
                completion_behavior: 'neutral_tip_on_empty',
                empty_turn_tip_code: 'acp.empty_turn.choose_command',
                empty_turn_tip_params: {
                  command_count: 1,
                },
              },
            },
          ],
        },
        msg_id: 'cmd-1',
        conversation_id: 'conv-1',
      });
    });

    await waitFor(() => {
      expect(result.current.slashCommands).toEqual([
        {
          name: 'review',
          description: 'Review the current diff',
          hint: '⌘R',
          kind: 'template',
          source: 'acp',
          selectionBehavior: 'insert',
          completionBehavior: 'neutral_tip_on_empty',
          emptyTurnTipCode: 'acp.empty_turn.choose_command',
          emptyTurnTipParams: {
            command_count: 1,
          },
        },
      ]);
    });
  });

  it('loads initial slash commands after runtime ensure without legacy warmup', async () => {
    vi.mocked(getConversationOrNull).mockResolvedValue(null);
    getSlashCommandsInvokeMock.mockResolvedValue([
      {
        command: 'review',
        description: 'Review the current diff',
        completion_behavior: 'neutral_tip_on_empty',
      },
    ]);

    const { result } = renderHook(() => useAcpMessage('conv-1'));

    await waitFor(() => {
      expect(ensureRuntimeInvokeMock).toHaveBeenCalledWith({ conversation_id: 'conv-1' });
      expect(getSlashCommandsInvokeMock).toHaveBeenCalledWith({ conversation_id: 'conv-1' });
    });
    await waitFor(() => {
      expect(result.current.slashCommands).toEqual([
        {
          name: 'review',
          description: 'Review the current diff',
          kind: 'template',
          source: 'acp',
          selectionBehavior: 'insert',
          completionBehavior: 'neutral_tip_on_empty',
        },
      ]);
    });
  });

  it('uses injected runtime preparation for initial slash commands in team mode', async () => {
    vi.mocked(getConversationOrNull).mockResolvedValue(null);
    const prepareRuntime = vi.fn().mockResolvedValue(undefined);
    getSlashCommandsInvokeMock.mockResolvedValue([
      {
        command: 'review',
        description: 'Review the current diff',
      },
    ]);

    const { result } = renderHook(() => useAcpMessage('conv-1', { prepareRuntime }));

    await waitFor(() => {
      expect(prepareRuntime).toHaveBeenCalled();
      expect(getSlashCommandsInvokeMock).toHaveBeenCalledWith({ conversation_id: 'conv-1' });
    });
    expect(ensureRuntimeInvokeMock).not.toHaveBeenCalled();

    act(() => {
      result.current.fetchSlashCommands();
    });

    await waitFor(() => {
      expect(prepareRuntime).toHaveBeenCalledTimes(2);
    });
    expect(ensureRuntimeInvokeMock).not.toHaveBeenCalled();
  });

  it('deduplicates slash command fetches while a request is in flight', async () => {
    vi.mocked(getConversationOrNull).mockResolvedValue(null);
    const slashCommandsDeferred = deferred<
      Array<{
        command: string;
        description: string;
      }>
    >();
    getSlashCommandsInvokeMock.mockReturnValue(slashCommandsDeferred.promise);

    const { result } = renderHook(() => useAcpMessage('conv-1'));

    await waitFor(() => {
      expect(getSlashCommandsInvokeMock).toHaveBeenCalledTimes(1);
    });

    act(() => {
      result.current.fetchSlashCommands();
    });

    await waitFor(() => {
      expect(getSlashCommandsInvokeMock).toHaveBeenCalledTimes(1);
    });

    await act(async () => {
      slashCommandsDeferred.resolve([
        {
          command: 'review',
          description: 'Review the current diff',
        },
      ]);
      await slashCommandsDeferred.promise;
    });

    await waitFor(() => {
      expect(result.current.slashCommands).toEqual([
        {
          name: 'review',
          description: 'Review the current diff',
          kind: 'template',
          source: 'acp',
          selectionBehavior: 'insert',
        },
      ]);
    });
  });

  it('normalizes team teammate messages before inserting them into the message list', async () => {
    vi.mocked(getConversationOrNull).mockResolvedValue(null);

    renderHook(() => useAcpMessage('leader-conversation-1'));

    act(() => {
      responseStreamHandlerRef.current?.({
        type: 'teammate_message',
        data: {
          id: 'projected-message-1',
          type: 'text',
          msg_id: 'projected-message-1',
          conversation_id: 'leader-conversation-1',
          position: 'left',
          status: 'finish',
          content: {
            content: '[Codex Assistant] idle',
            teammate_message: true,
            sender_name: 'Codex Assistant',
            sender_backend: 'codex',
            sender_conversation_id: 'teammate-conversation-1',
          },
        },
        msg_id: 'projected-message-1',
        conversation_id: 'leader-conversation-1',
      } as unknown as IResponseMessage);
    });

    expect(addOrUpdateMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'text',
        msg_id: 'projected-message-1',
        conversation_id: 'leader-conversation-1',
        content: {
          content: '[Codex Assistant] idle',
          teammateMessage: true,
          senderName: 'Codex Assistant',
          senderAgentType: 'codex',
          senderConversationId: 'teammate-conversation-1',
        },
      })
    );
  });

  it('renders an advisory tips notice without lighting the running timer', async () => {
    vi.mocked(getConversationOrNull).mockResolvedValue(null);

    const { result } = renderHook(() => useAcpMessage('conv-1'));

    await waitFor(() => {
      expect(result.current.hasHydratedRunningState).toBe(true);
    });
    expect(result.current.running).toBe(false);

    // A backend Notice (a rejected mode/model/effort switch, or a codex out-of-turn
    // warning) arrives as a `tips` frame while the conversation is idle. It must merge
    // for display but must NOT set running — falling through to the `default` arm's
    // setRunning(true) would light a spurious timer bar with no terminal to clear it.
    act(() => {
      responseStreamHandlerRef.current?.({
        type: 'tips',
        data: {
          content: 'set effort: rejected by agent',
          type: 'warning',
        },
        msg_id: 'msg-tip-1',
        conversation_id: 'conv-1',
      } as unknown as IResponseMessage);
    });

    expect(addOrUpdateMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'tips',
        msg_id: 'msg-tip-1',
        conversation_id: 'conv-1',
        content: expect.objectContaining({
          content: 'set effort: rejected by agent',
          type: 'warning',
        }),
      })
    );
    expect(result.current.running).toBe(false);
  });

  it('hydrates the context-usage indicator from the backend snapshot after runtime ensure', async () => {
    vi.mocked(getConversationOrNull).mockResolvedValue(null);
    getUsageInvokeMock.mockResolvedValue({ used: 52_000, size: 1_048_576 });

    const { result } = renderHook(() => useAcpMessage('conv-1'));

    await waitFor(() => {
      expect(result.current.tokenUsage).toEqual({ total_tokens: 52_000 });
    });
    expect(result.current.context_limit).toBe(1_048_576);
  });

  it('keeps the indicator hidden when the backend has no usage snapshot yet', async () => {
    vi.mocked(getConversationOrNull).mockResolvedValue(null);
    getUsageInvokeMock.mockResolvedValue(null);

    const { result } = renderHook(() => useAcpMessage('conv-1'));

    await waitFor(() => {
      expect(getUsageInvokeMock).toHaveBeenCalledWith({ conversation_id: 'conv-1' });
    });
    expect(result.current.tokenUsage).toBeNull();
    expect(result.current.context_limit).toBe(0);
  });

  it('does not clobber live stream usage with a slower HTTP snapshot', async () => {
    vi.mocked(getConversationOrNull).mockResolvedValue(null);
    const usageDeferred = deferred<{ used: number; size: number }>();
    getUsageInvokeMock.mockReturnValue(usageDeferred.promise);

    const { result } = renderHook(() => useAcpMessage('conv-1'));

    await waitFor(() => {
      expect(getUsageInvokeMock).toHaveBeenCalledTimes(1);
    });

    // A live acp_context_usage frame lands before the HTTP snapshot resolves.
    act(() => {
      responseStreamHandlerRef.current?.({
        type: 'acp_context_usage',
        data: { used: 90_000, size: 0 },
        msg_id: 'usage-1',
        conversation_id: 'conv-1',
      } as unknown as IResponseMessage);
    });

    await act(async () => {
      usageDeferred.resolve({ used: 50, size: 200_000 });
      await usageDeferred.promise;
    });

    await waitFor(() => {
      // The stale snapshot must not overwrite the live counter, but it may
      // still fill in the context window the live frame did not carry.
      expect(result.current.context_limit).toBe(200_000);
    });
    expect(result.current.tokenUsage).toEqual({ total_tokens: 90_000 });
  });

  it('survives a failing usage snapshot request without touching indicator state', async () => {
    vi.mocked(getConversationOrNull).mockResolvedValue(null);
    getUsageInvokeMock.mockRejectedValue(new Error('no active task'));

    const { result } = renderHook(() => useAcpMessage('conv-1'));

    await waitFor(() => {
      expect(result.current.hasHydratedRunningState).toBe(true);
    });
    expect(result.current.tokenUsage).toBeNull();
    expect(result.current.context_limit).toBe(0);
  });

  it('preserves the turn start timestamp when switching away and back to a running conversation', async () => {
    vi.mocked(getConversationOrNull).mockResolvedValue(null);

    const { result, rerender } = renderHook(({ id }) => useAcpMessage(id), {
      initialProps: { id: 'conv-1' },
    });
    await waitFor(() => {
      expect(result.current.hasHydratedRunningState).toBe(true);
    });
    expect(result.current.turnStartedAtMs).toBeNull();

    // User sends a message at t=100s — the send box flips aiProcessing on.
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(100_000);
    act(() => {
      result.current.setAiProcessing(true);
    });
    expect(result.current.turnStartedAtMs).toBe(100_000);

    // Switch to another conversation while the backend keeps processing conv-1.
    vi.mocked(getConversationOrNull).mockImplementation((id: string) =>
      Promise.resolve(id === 'conv-1' ? ({ runtime: { is_processing: true } } as never) : null)
    );
    nowSpy.mockReturnValue(200_000);
    rerender({ id: 'conv-2' });
    await waitFor(() => {
      expect(result.current.hasHydratedRunningState).toBe(true);
    });
    expect(result.current.turnStartedAtMs).toBeNull();

    // Switch back — hydration restores processing state with the ORIGINAL start
    // time, so the elapsed indicator does not restart from zero.
    rerender({ id: 'conv-1' });
    await waitFor(() => {
      expect(result.current.aiProcessing).toBe(true);
    });
    expect(result.current.turnStartedAtMs).toBe(100_000);
    nowSpy.mockRestore();
  });

  it('clears the turn start timestamp when the turn finishes', async () => {
    vi.mocked(getConversationOrNull).mockResolvedValue(null);

    const { result } = renderHook(() => useAcpMessage('conv-1'));
    await waitFor(() => {
      expect(result.current.hasHydratedRunningState).toBe(true);
    });

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(100_000);
    act(() => {
      result.current.setAiProcessing(true);
    });
    expect(result.current.turnStartedAtMs).toBe(100_000);

    act(() => {
      responseStreamHandlerRef.current?.({
        type: 'finish',
        data: null,
        msg_id: 'msg-1',
        conversation_id: 'conv-1',
      });
    });
    expect(result.current.turnStartedAtMs).toBeNull();

    // The next turn gets a fresh origin instead of inheriting the stale one.
    nowSpy.mockReturnValue(300_000);
    act(() => {
      result.current.setAiProcessing(true);
    });
    expect(result.current.turnStartedAtMs).toBe(300_000);
    nowSpy.mockRestore();
  });

  it('drops a stale turn start timestamp when hydration reports the conversation idle', async () => {
    vi.mocked(getConversationOrNull).mockResolvedValue(null);

    const { result, rerender } = renderHook(({ id }) => useAcpMessage(id), {
      initialProps: { id: 'conv-1' },
    });
    await waitFor(() => {
      expect(result.current.hasHydratedRunningState).toBe(true);
    });

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(100_000);
    act(() => {
      result.current.setAiProcessing(true);
    });
    expect(result.current.turnStartedAtMs).toBe(100_000);
    nowSpy.mockRestore();

    // Turn ends while the user is on another conversation: switching back finds
    // the backend idle, so the recorded origin must be discarded.
    rerender({ id: 'conv-2' });
    await waitFor(() => {
      expect(result.current.hasHydratedRunningState).toBe(true);
    });
    rerender({ id: 'conv-1' });
    await waitFor(() => {
      expect(result.current.hasHydratedRunningState).toBe(true);
    });
    expect(result.current.aiProcessing).toBe(false);
    expect(result.current.turnStartedAtMs).toBeNull();

    // A later turn starts from its own send time, not the stale origin.
    const nowSpy2 = vi.spyOn(Date, 'now').mockReturnValue(500_000);
    act(() => {
      result.current.setAiProcessing(true);
    });
    expect(result.current.turnStartedAtMs).toBe(500_000);
    nowSpy2.mockRestore();
  });
});

describe('useAcpMessage foreground recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetConversationTurnClockForTests();
    resetEnsureConversationRuntimeStateForTests();
    ensureRuntimeInvokeMock.mockResolvedValue({ recovered: false, config_options: [], runtime: null });
    getSlashCommandsInvokeMock.mockResolvedValue([]);
    getUsageInvokeMock.mockResolvedValue(null);
    vi.mocked(getConversationOrNull).mockReset().mockResolvedValue(null);
    vi.mocked(getConversationRecoverySnapshot)
      .mockReset()
      .mockResolvedValue({ runtime: { is_processing: false } } as never);
  });

  it('clears a completed turn and restores usage without preparing the runtime again', async () => {
    const { result } = renderHook(() => useAcpMessage('conv-1'));
    await waitFor(() => expect(result.current.hasHydratedRunningState).toBe(true));
    act(() => {
      result.current.setAiProcessing(true);
      result.current.setThought({ subject: 'Working', description: 'old progress' });
      responseStreamHandlerRef.current?.({
        type: 'thinking',
        data: { content: 'thinking' },
        msg_id: 'thinking-1',
        conversation_id: 'conv-1',
      } as IResponseMessage);
    });
    const event = { timestamp: 10 };
    vi.mocked(getConversationRecoverySnapshot).mockResolvedValue({
      type: 'acp',
      runtime: { is_processing: false },
      extra: { last_token_usage: { total_tokens: 240 }, last_context_limit: 1024 },
    } as never);

    await act(async () => recoveryHandlerRef.current?.(event));

    expect({
      running: result.current.running,
      processing: result.current.aiProcessing,
      thought: result.current.thought,
      started: result.current.turnStartedAtMs,
      thinking: result.current.hasThinkingMessage,
    }).toEqual({
      running: false,
      processing: false,
      thought: { subject: '', description: '' },
      started: null,
      thinking: false,
    });
    expect({ usage: result.current.tokenUsage, limit: result.current.context_limit }).toEqual({
      usage: { total_tokens: 240 },
      limit: 1024,
    });
    expect(getConversationRecoverySnapshot).toHaveBeenCalledWith('conv-1', event);
    expect(ensureRuntimeInvokeMock).toHaveBeenCalledOnce();
  });

  it('keeps an executing turn running with its original clock', async () => {
    const { result } = renderHook(() => useAcpMessage('conv-1'));
    await waitFor(() => expect(result.current.hasHydratedRunningState).toBe(true));
    act(() => result.current.setAiProcessing(true));
    const start = result.current.turnStartedAtMs;
    vi.mocked(getConversationRecoverySnapshot).mockResolvedValue({ runtime: { is_processing: true } } as never);

    await act(async () => recoveryHandlerRef.current?.({ timestamp: 11 }));

    expect(result.current.running).toBe(true);
    expect(result.current.aiProcessing).toBe(true);
    expect(result.current.turnStartedAtMs).toBe(start);
  });

  it.each(['send', 'start', 'finish', 'reset'] as const)(
    'ignores a recovery read when a newer %s changes local state',
    async (action) => {
      const pending = deferred<never>();
      const { result } = renderHook(() => useAcpMessage('conv-1'));
      await waitFor(() => expect(result.current.hasHydratedRunningState).toBe(true));
      act(() => result.current.setAiProcessing(true));
      vi.mocked(getConversationRecoverySnapshot).mockReturnValue(pending.promise);
      act(() => recoveryHandlerRef.current?.({ timestamp: 12 }));
      act(() => {
        if (action === 'send') result.current.setAiProcessing(true);
        else if (action === 'reset') result.current.resetState();
        else
          responseStreamHandlerRef.current?.({
            type: action,
            data: null,
            conversation_id: 'conv-1',
          } as IResponseMessage);
      });
      const expected = action === 'send' || action === 'start';
      await act(async () => pending.resolve({ runtime: { is_processing: !expected } } as never));

      expect(result.current.running || result.current.aiProcessing).toBe(expected);
    }
  );

  it('keeps current state after a failed recovery and succeeds on the next signal', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { result } = renderHook(() => useAcpMessage('conv-1'));
    await waitFor(() => expect(result.current.hasHydratedRunningState).toBe(true));
    act(() => result.current.setAiProcessing(true));
    vi.mocked(getConversationRecoverySnapshot)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ runtime: { is_processing: false } } as never);
    await act(async () => recoveryHandlerRef.current?.({ timestamp: 13 }));
    expect(result.current.aiProcessing).toBe(true);
    await act(async () => recoveryHandlerRef.current?.({ timestamp: 14 }));
    expect(result.current.aiProcessing).toBe(false);
    warning.mockRestore();
  });

  it('discards superseded recovery responses and responses for a previous conversation', async () => {
    const old = deferred<never>();
    const switched = deferred<never>();
    const { result, rerender } = renderHook(({ id }) => useAcpMessage(id), { initialProps: { id: 'conv-1' } });
    await waitFor(() => expect(result.current.hasHydratedRunningState).toBe(true));
    vi.mocked(getConversationRecoverySnapshot)
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce({ runtime: { is_processing: false } } as never)
      .mockReturnValueOnce(switched.promise);
    act(() => recoveryHandlerRef.current?.({ timestamp: 15 }));
    await act(async () => recoveryHandlerRef.current?.({ timestamp: 16 }));
    await act(async () => old.resolve({ runtime: { is_processing: true } } as never));
    expect(result.current.running).toBe(false);
    act(() => recoveryHandlerRef.current?.({ timestamp: 17 }));
    rerender({ id: 'conv-2' });
    await waitFor(() => expect(result.current.hasHydratedRunningState).toBe(true));
    await act(async () => switched.resolve({ runtime: { is_processing: true } } as never));
    expect(result.current.running).toBe(false);
  });

  it('does not let an old initial hydration overwrite a send or a recovered snapshot', async () => {
    const initial = deferred<never>();
    vi.mocked(getConversationOrNull).mockReturnValue(initial.promise);
    const { result } = renderHook(() => useAcpMessage('conv-1'));
    act(() => result.current.setAiProcessing(true));
    await act(async () => initial.resolve(null as never));
    expect(result.current.aiProcessing).toBe(true);
    await act(async () => recoveryHandlerRef.current?.({ timestamp: 18 }));
    expect(result.current.aiProcessing).toBe(false);
  });

  it.each([null, {}, { runtime: null }, { runtime: {} }])(
    'preserves an active task when the recovery response lacks authoritative runtime (%j)',
    async (conversation) => {
      const { result } = renderHook(() => useAcpMessage('conv-1'));
      await waitFor(() => expect(result.current.hasHydratedRunningState).toBe(true));
      act(() => {
        result.current.setAiProcessing(true);
        result.current.setThought({ subject: 'Working', description: 'keep progress' });
      });
      const started = result.current.turnStartedAtMs;
      vi.mocked(getConversationRecoverySnapshot).mockResolvedValue(conversation as never);

      await act(async () => recoveryHandlerRef.current?.({ timestamp: 19 }));

      expect(result.current.aiProcessing).toBe(true);
      expect(result.current.thought).toEqual({ subject: 'Working', description: 'keep progress' });
      expect(result.current.turnStartedAtMs).toBe(started);
    }
  );
});

describe('tokenUsageFromAcpUsage', () => {
  it('maps used, cost, and _meta breakdown from a UsageUpdate payload', () => {
    const usage = tokenUsageFromAcpUsage({
      used: 14_118,
      cost: { amount: 0.42, currency: 'USD' },
      _meta: {
        input_tokens: 14_088,
        output_tokens: 30,
        cached_read_tokens: 14_080,
        not_a_counter: 'ignore-me',
      },
    });

    expect(usage.total_tokens).toBe(14_118);
    expect(usage.cost).toEqual({ amount: 0.42, currency: 'USD' });
    expect(usage.breakdown).toEqual({
      input_tokens: 14_088,
      output_tokens: 30,
      cached_read_tokens: 14_080,
    });
  });

  it('omits cost and breakdown when the payload carries neither', () => {
    const usage = tokenUsageFromAcpUsage({ used: 12_600 });
    expect(usage).toEqual({ total_tokens: 12_600 });
  });

  it('drops a zero-amount cost as unreported', () => {
    const usage = tokenUsageFromAcpUsage({ used: 10, cost: { amount: 0, currency: 'USD' } });
    expect(usage.cost).toBeUndefined();
  });
});
