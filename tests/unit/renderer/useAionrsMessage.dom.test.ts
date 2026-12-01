/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAionrsMessage } from '@/renderer/pages/conversation/platforms/aionrs/useAionrsMessage';
import {
  getConversationOrNull,
  getConversationRecoverySnapshot,
} from '@/renderer/pages/conversation/utils/conversationCache';
import { resetConversationTurnClockForTests } from '@/renderer/pages/conversation/utils/conversationTurnClock';
import type { IResponseMessage } from '@/common/adapter/ipcBridge';

const {
  addOrUpdateMessageMock,
  conversationUpdateInvokeMock,
  responseStreamOnMock,
  responseStreamHandlerRef,
  recoveryHandlerRef,
} = vi.hoisted(() => ({
  addOrUpdateMessageMock: vi.fn(),
  conversationUpdateInvokeMock: vi.fn(),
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
    conversation: {
      responseStream: {
        on: responseStreamOnMock.mockImplementation((handler: (message: IResponseMessage) => void) => {
          responseStreamHandlerRef.current = handler;
          return vi.fn();
        }),
      },
      update: {
        invoke: conversationUpdateInvokeMock,
      },
    },
  },
}));

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

describe('useAionrsMessage turn clock', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetConversationTurnClockForTests();
    conversationUpdateInvokeMock.mockResolvedValue(undefined);
    responseStreamHandlerRef.current = undefined;
    recoveryHandlerRef.current = undefined;
    vi.mocked(getConversationRecoverySnapshot).mockReset().mockResolvedValue(null);
  });

  it('preserves the turn start timestamp when switching away and back to a running conversation', async () => {
    vi.mocked(getConversationOrNull).mockResolvedValue(null);

    const { result, rerender } = renderHook(({ id }) => useAionrsMessage(id), {
      initialProps: { id: 'conv-1' },
    });
    await waitFor(() => {
      expect(result.current.hasHydratedRunningState).toBe(true);
    });
    expect(result.current.turnStartedAtMs).toBeNull();

    // User sends a message at t=100s — the send box flips waitingResponse on.
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(100_000);
    act(() => {
      result.current.setWaitingResponse(true);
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
      expect(result.current.running).toBe(false);
    });
    expect(result.current.turnStartedAtMs).toBeNull();

    // Switch back — hydration restores processing state with the ORIGINAL start
    // time, so the elapsed indicator does not restart from zero.
    rerender({ id: 'conv-1' });
    await waitFor(() => {
      expect(result.current.running).toBe(true);
    });
    expect(result.current.turnStartedAtMs).toBe(100_000);
    nowSpy.mockRestore();
  });

  it('keeps the persisted origin when entering a running conversation from an idle one', async () => {
    // conv-2 recorded an origin during its own send earlier in the session.
    vi.mocked(getConversationOrNull).mockImplementation((id: string) =>
      Promise.resolve(id === 'conv-2' ? ({ runtime: { is_processing: true } } as never) : null)
    );

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(100_000);
    const first = renderHook(() => useAionrsMessage('conv-2'));
    await waitFor(() => {
      expect(first.result.current.running).toBe(true);
    });
    expect(first.result.current.turnStartedAtMs).toBe(100_000);
    first.unmount();

    // A fresh mount starts on an idle conversation, then navigates to conv-2.
    nowSpy.mockReturnValue(250_000);
    const { result, rerender } = renderHook(({ id }) => useAionrsMessage(id), {
      initialProps: { id: 'conv-1' },
    });
    await waitFor(() => {
      expect(result.current.hasHydratedRunningState).toBe(true);
    });
    expect(result.current.running).toBe(false);

    rerender({ id: 'conv-2' });
    await waitFor(() => {
      expect(result.current.running).toBe(true);
    });
    expect(result.current.turnStartedAtMs).toBe(100_000);
    nowSpy.mockRestore();
  });

  it('drops a stale turn start timestamp when hydration reports the conversation idle', async () => {
    vi.mocked(getConversationOrNull).mockResolvedValue(null);

    const { result, rerender } = renderHook(({ id }) => useAionrsMessage(id), {
      initialProps: { id: 'conv-1' },
    });
    await waitFor(() => {
      expect(result.current.hasHydratedRunningState).toBe(true);
    });

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(100_000);
    act(() => {
      result.current.setWaitingResponse(true);
    });
    expect(result.current.turnStartedAtMs).toBe(100_000);
    nowSpy.mockRestore();

    // Turn ends while the user is on another conversation: switching back finds
    // the backend idle, so the recorded origin must be discarded.
    rerender({ id: 'conv-2' });
    await waitFor(() => {
      expect(result.current.hasHydratedRunningState).toBe(true);
      expect(result.current.running).toBe(false);
    });
    rerender({ id: 'conv-1' });
    await waitFor(() => {
      expect(result.current.hasHydratedRunningState).toBe(true);
    });
    expect(result.current.running).toBe(false);
    expect(result.current.turnStartedAtMs).toBeNull();

    // A later turn starts from its own send time, not the stale origin.
    const nowSpy2 = vi.spyOn(Date, 'now').mockReturnValue(500_000);
    act(() => {
      result.current.setWaitingResponse(true);
    });
    expect(result.current.turnStartedAtMs).toBe(500_000);
    nowSpy2.mockRestore();
  });

  it('clears the turn start timestamp when the turn finishes', async () => {
    vi.mocked(getConversationOrNull).mockResolvedValue(null);

    const { result } = renderHook(() => useAionrsMessage('conv-1'));
    await waitFor(() => {
      expect(result.current.hasHydratedRunningState).toBe(true);
    });

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(100_000);
    act(() => {
      result.current.setWaitingResponse(true);
    });
    expect(result.current.turnStartedAtMs).toBe(100_000);

    act(() => {
      responseStreamHandlerRef.current?.({
        type: 'finish',
        data: null,
        conversation_id: 'conv-1',
      } as unknown as IResponseMessage);
    });
    expect(result.current.running).toBe(false);
    expect(result.current.turnStartedAtMs).toBeNull();

    // The next turn gets a fresh origin instead of inheriting the stale one.
    nowSpy.mockReturnValue(300_000);
    act(() => {
      result.current.setWaitingResponse(true);
    });
    expect(result.current.turnStartedAtMs).toBe(300_000);
    nowSpy.mockRestore();
  });
});

describe('useAionrsMessage foreground recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetConversationTurnClockForTests();
    conversationUpdateInvokeMock.mockResolvedValue(undefined);
    vi.mocked(getConversationOrNull).mockReset().mockResolvedValue(null);
    vi.mocked(getConversationRecoverySnapshot)
      .mockReset()
      .mockResolvedValue({ runtime: { is_processing: false } } as never);
  });

  it('clears stale tools, thoughts and turn clock when the desktop turn has ended', async () => {
    const { result } = renderHook(() => useAionrsMessage('conv-1'));
    await waitFor(() => expect(result.current.hasHydratedRunningState).toBe(true));
    act(() => {
      result.current.setWaitingResponse(true);
      responseStreamHandlerRef.current?.({
        type: 'tool_group',
        data: [{ status: 'Executing', name: 'old tool' }],
        conversation_id: 'conv-1',
      } as IResponseMessage);
    });
    expect(result.current.running).toBe(true);
    const event = { timestamp: 10 };
    vi.mocked(getConversationRecoverySnapshot).mockResolvedValue({
      type: 'aionrs',
      runtime: { is_processing: false },
      extra: { last_token_usage: { total_tokens: 123 } },
    } as never);

    await act(async () => recoveryHandlerRef.current?.(event));

    expect({
      running: result.current.running,
      thought: result.current.thought,
      start: result.current.turnStartedAtMs,
    }).toEqual({ running: false, thought: { subject: '', description: '' }, start: null });
    expect(result.current.tokenUsage).toEqual({ total_tokens: 123 });
    expect(getConversationRecoverySnapshot).toHaveBeenCalledWith('conv-1', event);
    expect(conversationUpdateInvokeMock).not.toHaveBeenCalled();
  });

  it('restores running state while preserving the clock when desktop execution continues', async () => {
    const { result } = renderHook(() => useAionrsMessage('conv-1'));
    await waitFor(() => expect(result.current.hasHydratedRunningState).toBe(true));
    act(() => result.current.setWaitingResponse(true));
    const started = result.current.turnStartedAtMs;
    vi.mocked(getConversationRecoverySnapshot).mockResolvedValue({ runtime: { is_processing: true } } as never);

    await act(async () => recoveryHandlerRef.current?.({ timestamp: 11 }));

    expect(result.current.running).toBe(true);
    expect(result.current.turnStartedAtMs).toBe(started);
  });

  it.each(['send', 'start', 'finish', 'reset'] as const)(
    'ignores stale recovery when a newer %s occurs',
    async (action) => {
      const pending = deferred<never>();
      const { result } = renderHook(() => useAionrsMessage('conv-1'));
      await waitFor(() => expect(result.current.hasHydratedRunningState).toBe(true));
      act(() => result.current.setWaitingResponse(true));
      vi.mocked(getConversationRecoverySnapshot).mockReturnValue(pending.promise);
      act(() => recoveryHandlerRef.current?.({ timestamp: 12 }));
      act(() => {
        if (action === 'send') result.current.setWaitingResponse(true);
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

      expect(result.current.running).toBe(expected);
    }
  );

  it('retains running state after recovery failure and recovers on the next signal', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { result } = renderHook(() => useAionrsMessage('conv-1'));
    await waitFor(() => expect(result.current.hasHydratedRunningState).toBe(true));
    act(() => result.current.setWaitingResponse(true));
    vi.mocked(getConversationRecoverySnapshot)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ runtime: { is_processing: false } } as never);
    await act(async () => recoveryHandlerRef.current?.({ timestamp: 13 }));
    expect(result.current.running).toBe(true);
    await act(async () => recoveryHandlerRef.current?.({ timestamp: 14 }));
    expect(result.current.running).toBe(false);
    warning.mockRestore();
  });

  it('discards older recovery responses and responses for a previous conversation', async () => {
    const old = deferred<never>();
    const switched = deferred<never>();
    const { result, rerender } = renderHook(({ id }) => useAionrsMessage(id), { initialProps: { id: 'conv-1' } });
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

  it('does not let a slow initial snapshot clear a newer local send', async () => {
    const initial = deferred<never>();
    vi.mocked(getConversationOrNull).mockReturnValue(initial.promise);
    const { result } = renderHook(() => useAionrsMessage('conv-1'));
    act(() => result.current.setWaitingResponse(true));
    await act(async () => initial.resolve(null as never));
    expect(result.current.running).toBe(true);
  });

  it.each([null, {}, { runtime: null }, { runtime: {} }])(
    'preserves an active task when the recovery response lacks authoritative runtime (%j)',
    async (conversation) => {
      const { result } = renderHook(() => useAionrsMessage('conv-1'));
      await waitFor(() => expect(result.current.hasHydratedRunningState).toBe(true));
      act(() => {
        result.current.setWaitingResponse(true);
        result.current.setThought({ subject: 'Working', description: 'keep progress' });
      });
      const started = result.current.turnStartedAtMs;
      vi.mocked(getConversationRecoverySnapshot).mockResolvedValue(conversation as never);

      await act(async () => recoveryHandlerRef.current?.({ timestamp: 19 }));

      expect(result.current.running).toBe(true);
      expect(result.current.thought).toEqual({ subject: 'Working', description: 'keep progress' });
      expect(result.current.turnStartedAtMs).toBe(started);
    }
  );
});
