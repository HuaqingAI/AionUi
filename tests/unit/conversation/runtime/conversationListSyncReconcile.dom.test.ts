/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Reconcile wiring: `reconcileGeneratingFromRuntime` lets an authoritative
 * runtime summary (hydrate / send-accepted) relight the sidebar spinner when a
 * WS stream frame was missed (window reload/reconnect race). It must only
 * ever turn the flag ON — clearing stays exclusively with terminal stream
 * frames / turn.completed.
 */

import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TConversationRuntimeSummary } from '@/common/config/storage';
import type {
  IConversationTurnCompletedEvent,
  IRealtimeReconnectedEvent,
  IResponseMessage,
} from '@/common/adapter/ipcBridge';
import { useConversationRuntimeView } from '@/renderer/pages/conversation/runtime/useConversationRuntimeView';
import {
  getConversationRuntimeViewSnapshot,
  resetConversationRuntimeViewStoreForTest,
} from '@/renderer/pages/conversation/runtime/conversationRuntimeViewStore';

const recoveryMocks = vi.hoisted(() => ({
  get: vi.fn(),
  send: vi.fn(),
  listeners: new Set<(event: IRealtimeReconnectedEvent) => void>(),
  completions: new Set<(event: IConversationTurnCompletedEvent) => void>(),
  streams: new Set<(event: IResponseMessage) => void>(),
}));

vi.mock('@/common', () => ({
  ipcBridge: {
    database: {
      getUserConversations: { invoke: vi.fn(() => new Promise(() => {})) },
    },
    conversation: {
      get: { invoke: recoveryMocks.get },
      sendMessage: { invoke: recoveryMocks.send },
      listChanged: { on: () => () => {} },
      responseStream: {
        on: (listener: (event: IResponseMessage) => void) => {
          recoveryMocks.streams.add(listener);
          return () => recoveryMocks.streams.delete(listener);
        },
      },
      turnCompleted: {
        on: (listener: (event: IConversationTurnCompletedEvent) => void) => {
          recoveryMocks.completions.add(listener);
          return () => recoveryMocks.completions.delete(listener);
        },
      },
      confirmation: { remove: { on: () => () => {} } },
    },
    realtime: {
      recovery: {
        on: (listener: (event: IRealtimeReconnectedEvent) => void) => {
          recoveryMocks.listeners.add(listener);
          return () => recoveryMocks.listeners.delete(listener);
        },
      },
    },
    application: {
      writeRendererLog: { invoke: vi.fn().mockResolvedValue(undefined) },
    },
  },
}));

vi.mock('@/renderer/utils/emitter', () => ({ addEventListener: () => () => {} }));

import {
  reconcileGeneratingFromRuntime,
  useConversationListSync,
} from '@/renderer/pages/conversation/GroupedHistory/hooks/useConversationListSync';

const runtime = (processing: boolean, turnId: string | null = null): TConversationRuntimeSummary => ({
  state: processing ? 'running' : 'idle',
  can_send_message: !processing,
  has_task: true,
  task_status: processing ? 'running' : 'finished',
  is_processing: processing,
  pending_confirmations: 0,
  turn_id: turnId,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

describe('conversation runtime recovery', () => {
  beforeEach(() => {
    resetConversationRuntimeViewStoreForTest();
    recoveryMocks.get.mockReset();
    recoveryMocks.send.mockReset();
  });

  it('releases the same mounted conversation and sidebar after completion was missed', async () => {
    const id = 'recovery-finished';
    recoveryMocks.get.mockResolvedValue({ id, runtime: runtime(true, 'turn-1') });
    const { result } = renderHook(() => ({ view: useConversationRuntimeView(id), sidebar: useConversationListSync() }));
    await waitFor(() => expect(result.current.view.isProcessing).toBe(true));
    expect(result.current.sidebar.isConversationGenerating(id)).toBe(true);

    recoveryMocks.get.mockResolvedValue({ id, runtime: runtime(false) });
    act(() => recoveryMocks.listeners.forEach((listener) => listener({ timestamp: 1 })));

    await waitFor(() => expect(result.current.view.canSendMessage).toBe(true));
    expect(result.current.sidebar.isConversationGenerating(id)).toBe(false);
    expect(recoveryMocks.send).not.toHaveBeenCalled();
  });

  it('keeps a recovered running task busy and restores pending confirmation indicators', async () => {
    const id = 'recovery-running';
    recoveryMocks.get.mockResolvedValue({ id, runtime: runtime(true, 'turn-1') });
    const { result } = renderHook(() => ({ view: useConversationRuntimeView(id), sidebar: useConversationListSync() }));
    await waitFor(() => expect(result.current.view.isProcessing).toBe(true));
    recoveryMocks.get.mockResolvedValue({
      id,
      runtime: { ...runtime(true, 'turn-1'), state: 'waiting_confirmation', pending_confirmations: 1 },
    });
    act(() => recoveryMocks.listeners.forEach((listener) => listener({ timestamp: 2 })));

    await waitFor(() => expect(result.current.view.state).toBe('waiting_confirmation'));
    expect(result.current.view.canSendMessage).toBe(false);
    expect(result.current.sidebar.isConversationWaitingConfirmation(id)).toBe(true);
  });

  it('retains the current runtime on failure and recovers on the next signal', async () => {
    const id = 'recovery-retry';
    recoveryMocks.get.mockResolvedValue({ id, runtime: runtime(true, 'turn-1') });
    const { result } = renderHook(() => useConversationRuntimeView(id));
    await waitFor(() => expect(result.current.isProcessing).toBe(true));
    recoveryMocks.get.mockRejectedValueOnce(new Error('Network unavailable'));
    await act(async () => recoveryMocks.listeners.forEach((listener) => listener({ timestamp: 3 })));
    expect(result.current.isProcessing).toBe(true);
    recoveryMocks.get.mockResolvedValue({ id, runtime: runtime(false) });
    act(() => recoveryMocks.listeners.forEach((listener) => listener({ timestamp: 4 })));

    await waitFor(() => expect(result.current.isProcessing).toBe(false));
  });

  it('does not let an older recovery release a newly accepted turn', async () => {
    const id = 'recovery-new-send';
    recoveryMocks.get.mockResolvedValue({ id, runtime: runtime(true, 'turn-old') });
    const { result } = renderHook(() => useConversationRuntimeView(id));
    await waitFor(() => expect(result.current.isProcessing).toBe(true));
    const pending = deferred<{ id: string; runtime: TConversationRuntimeSummary }>();
    recoveryMocks.get.mockReturnValueOnce(pending.promise);
    act(() => recoveryMocks.listeners.forEach((listener) => listener({ timestamp: 5 })));
    act(() => {
      result.current.markSendStarted();
      result.current.markSendAccepted('turn-new', runtime(true, 'turn-new'));
    });
    await act(async () => pending.resolve({ id, runtime: runtime(false) }));

    expect(result.current.activeTurnId).toBe('turn-new');
    expect(result.current.isProcessing).toBe(true);
  });

  it('does not resurrect a task when a live completion arrives before its recovery read', async () => {
    const id = 'recovery-live-finish';
    recoveryMocks.get.mockResolvedValue({ id, runtime: runtime(true, 'turn-1') });
    const { result } = renderHook(() => useConversationRuntimeView(id));
    await waitFor(() => expect(result.current.isProcessing).toBe(true));
    const pending = deferred<{ id: string; runtime: TConversationRuntimeSummary }>();
    recoveryMocks.get.mockReturnValueOnce(pending.promise);
    act(() => recoveryMocks.listeners.forEach((listener) => listener({ timestamp: 6 })));
    act(() =>
      recoveryMocks.completions.forEach((listener) =>
        listener({ session_id: id, turn_id: 'turn-1', runtime: runtime(false) } as IConversationTurnCompletedEvent)
      )
    );
    await act(async () => pending.resolve({ id, runtime: runtime(true, 'turn-1') }));

    expect(result.current.isProcessing).toBe(false);
    expect(result.current.canSendMessage).toBe(true);
  });

  it('does not clear execution when a new live turn starts during its recovery read', async () => {
    const id = 'recovery-stream-start';
    recoveryMocks.get.mockResolvedValue({ id, runtime: runtime(true, 'turn-1') });
    const { result } = renderHook(() => useConversationRuntimeView(id));
    await waitFor(() => expect(result.current.isProcessing).toBe(true));
    const pending = deferred<{ id: string; runtime: TConversationRuntimeSummary }>();
    recoveryMocks.get.mockReturnValueOnce(pending.promise);
    act(() => recoveryMocks.listeners.forEach((listener) => listener({ timestamp: 10 })));
    act(() =>
      recoveryMocks.streams.forEach((listener) =>
        listener({ conversation_id: id, type: 'start', turn_id: 'turn-new', data: {} } as IResponseMessage)
      )
    );
    await act(async () => pending.resolve({ id, runtime: runtime(false) }));

    expect(result.current.isProcessing).toBe(true);
    expect(result.current.canSendMessage).toBe(false);
  });

  it('applies only the newest recovery read and ignores a read after changing conversations', async () => {
    const id = 'recovery-latest';
    recoveryMocks.get.mockResolvedValue({ id, runtime: runtime(true, 'turn-1') });
    const { result, rerender } = renderHook(({ conversationId }) => useConversationRuntimeView(conversationId), {
      initialProps: { conversationId: id },
    });
    await waitFor(() => expect(result.current.isProcessing).toBe(true));
    const older = deferred<{ id: string; runtime: TConversationRuntimeSummary }>();
    recoveryMocks.get.mockReturnValueOnce(older.promise).mockResolvedValueOnce({ id, runtime: runtime(false) });
    act(() => {
      recoveryMocks.listeners.forEach((listener) => listener({ timestamp: 7 }));
      recoveryMocks.listeners.forEach((listener) => listener({ timestamp: 8 }));
    });
    await waitFor(() => expect(result.current.isProcessing).toBe(false));
    await act(async () => older.resolve({ id, runtime: runtime(true, 'turn-1') }));
    expect(result.current.isProcessing).toBe(false);

    const afterSwitch = deferred<{ id: string; runtime: TConversationRuntimeSummary }>();
    recoveryMocks.get
      .mockReturnValueOnce(afterSwitch.promise)
      .mockResolvedValueOnce({ id: 'other', runtime: runtime(false) });
    act(() => recoveryMocks.listeners.forEach((listener) => listener({ timestamp: 9 })));
    const before = getConversationRuntimeViewSnapshot(id);
    rerender({ conversationId: 'other' });
    await act(async () => afterSwitch.resolve({ id, runtime: runtime(true, 'turn-1') }));
    expect(getConversationRuntimeViewSnapshot(id)).toBe(before);
    expect(result.current.isProcessing).toBe(false);
  });
});

describe('reconcileGeneratingFromRuntime', () => {
  // Each test uses a distinct conversation id (conv-a/b/c/d) since the store
  // backing this hook is module-level and persists across tests in this file.

  it('marks a conversation generating when isProcessing is true', () => {
    const { result } = renderHook(() => useConversationListSync());

    act(() => {
      reconcileGeneratingFromRuntime('conv-a', true);
    });

    expect(result.current.isConversationGenerating('conv-a')).toBe(true);
  });

  it('does not touch other conversations when reconciling one id', () => {
    const { result } = renderHook(() => useConversationListSync());

    act(() => {
      reconcileGeneratingFromRuntime('conv-b', true);
    });

    expect(result.current.isConversationGenerating('conv-b')).toBe(true);
    expect(result.current.isConversationGenerating('conv-c')).toBe(false);
  });

  it('leaves the generating state unchanged when isProcessing is false', () => {
    const { result } = renderHook(() => useConversationListSync());

    act(() => {
      reconcileGeneratingFromRuntime('conv-d', false);
    });

    expect(result.current.isConversationGenerating('conv-d')).toBe(false);
  });
});
