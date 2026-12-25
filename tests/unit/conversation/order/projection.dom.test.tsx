/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TMessage } from '@/common/chat/chatLib';
import type { IResponseMessage } from '@/common/adapter/ipcBridge';
import type { OrderDatabaseChange, OrderWindow } from '@/renderer/services/runtime/ConversationOrder/types';
import type { ProjectionResult } from '@/renderer/services/runtime/ConversationOrder/projection';
import {
  recordConversationOrderAccepted,
  startConversationOrderObserver,
  useConversationOrderProjection,
} from '@/renderer/services/runtime/ConversationOrder';
import { getOrderMessageAliases } from '@/renderer/services/runtime/ConversationOrder/identity';

const mocks = vi.hoisted(() => ({
  loadConversation: vi.fn(),
  projectConversationOrder: vi.fn(),
  fullMessage: vi.fn(),
  onChange: undefined as ((change: OrderDatabaseChange) => void) | undefined,
  streamListeners: new Set<(message: IResponseMessage) => void>(),
}));

vi.mock('@/common', () => ({
  ipcBridge: {
    conversation: {
      responseStream: {
        on: (listener: (message: IResponseMessage) => void) => {
          mocks.streamListeners.add(listener);
          return () => mocks.streamListeners.delete(listener);
        },
      },
      userCreated: { on: () => () => {} },
      turnCompleted: { on: () => () => {} },
      listChanged: { on: () => () => {} },
    },
    realtime: { reconnected: { on: () => () => {} } },
    database: { getConversationMessage: { invoke: mocks.fullMessage } },
  },
}));

vi.mock('@/renderer/services/runtime/ConversationOrder/database', () => ({
  createConversationOrderDatabase: (options: { onChange: (change: OrderDatabaseChange) => void }) => {
    mocks.onChange = options.onChange;
    return {
      loadConversation: mocks.loadConversation,
      deleteConversations: vi.fn(),
      touchConversation: vi.fn().mockResolvedValue(undefined),
    };
  },
}));

vi.mock('@/renderer/services/runtime/ConversationOrder/observer', () => ({
  ConversationOrderObserver: class {
    setScope = vi.fn();
    stream = vi.fn();
    userCreated = vi.fn();
    completed = vi.fn();
    reconnected = vi.fn();
    settle = vi.fn().mockResolvedValue(undefined);
    accepted = vi.fn();
    cancelled = vi.fn();
    forgetDeleted = vi.fn();
    forgetEvicted = vi.fn();
    deleteConversations = vi.fn().mockResolvedValue(undefined);
  },
}));

vi.mock('@/renderer/services/runtime/ConversationOrder/projection', () => ({
  projectConversationOrder: mocks.projectConversationOrder,
}));

function history(conversationId = 'conversation-1'): TMessage[] {
  return [
    {
      id: `${conversationId}-answer`,
      msg_id: `${conversationId}-answer`,
      conversation_id: conversationId,
      turn_id: 'turn-1',
      type: 'text',
      position: 'left',
      created_at: 1,
      content: { content: 'Final answer' },
    },
    {
      id: `${conversationId}-tool`,
      msg_id: `${conversationId}-tool`,
      conversation_id: conversationId,
      turn_id: 'turn-1',
      type: 'tool_call',
      position: 'left',
      created_at: 2,
      content: { call_id: `${conversationId}-call`, name: 'ReadFile', args: {}, status: 'completed' },
    },
  ];
}

function savedWindow(raw: TMessage[], scopeKey = 'account-1'): OrderWindow {
  return {
    deleted: false,
    entries: raw.toReversed().map((message, sequence) => ({
      scopeKey,
      conversationId: message.conversation_id,
      blockKey: `block-${message.id}`,
      turnKey: 'turn-1',
      sequence,
      generation: 0,
      kind: message.type === 'text' ? 'text' : 'tool',
      messageType: message.type,
      aliases: getOrderMessageAliases(message),
      observedAt: sequence,
      observationSessionId: 'observation-1',
      finalized: true,
    })),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function stream(type: 'start' | 'finish', turnId: string): void {
  for (const listener of mocks.streamListeners)
    listener({ type, turn_id: turnId, conversation_id: 'conversation-1', msg_id: 'stream-message', data: '' });
}

let stopObserver: () => void;

beforeEach(() => {
  vi.stubGlobal('BroadcastChannel', undefined);
  mocks.fullMessage.mockReset();
  mocks.loadConversation
    .mockReset()
    .mockImplementation((_scope: string, conversationId: string) =>
      Promise.resolve(savedWindow(history(conversationId)))
    );
  mocks.projectConversationOrder
    .mockReset()
    .mockImplementation((raw: TMessage[]) => Promise.resolve({ messages: raw.toReversed(), coverage: 'verified' }));
  stopObserver = startConversationOrderObserver('account-1');
});

afterEach(() => {
  cleanup();
  stopObserver();
  vi.unstubAllGlobals();
});

describe('persisted conversation order in the message view', () => {
  it('loads the recorded order while retaining the original history for pagination and merging', async () => {
    const raw = history();
    const { result } = renderHook(() => useConversationOrderProjection('conversation-1', raw));

    await waitFor(() => expect(result.current.coverage).toBe('verified'));
    expect(result.current.messages.map((message) => message.id)).toEqual([
      'conversation-1-tool',
      'conversation-1-answer',
    ]);
    expect(raw.map((message) => message.id)).toEqual(['conversation-1-answer', 'conversation-1-tool']);
  });

  it('includes turn coverage records when legacy history only matches message aliases', async () => {
    const raw = history();
    for (const message of raw) message.turn_id = undefined;
    const aliasesOnly = savedWindow(raw);
    const complete = {
      ...aliasesOnly,
      entries: [
        ...aliasesOnly.entries,
        {
          ...aliasesOnly.entries[0],
          blockKey: 'gap-after-reconnect',
          kind: 'gap' as const,
          aliases: [],
          sequence: 50,
        },
      ],
    };
    mocks.loadConversation.mockResolvedValueOnce(aliasesOnly).mockResolvedValueOnce(complete);
    mocks.projectConversationOrder.mockImplementation((messages: TMessage[], window: OrderWindow) =>
      Promise.resolve({
        messages,
        coverage: window.entries.some((entry) => entry.kind === 'gap') ? 'partial' : 'verified',
      })
    );
    const { result } = renderHook(() => useConversationOrderProjection('conversation-1', raw));

    await waitFor(() => expect(result.current.coverage).toBe('partial'));
    expect(result.current.messages.map((message) => message.id)).toEqual(raw.map((message) => message.id));
  });

  it('keeps the recovered timeline visible while another conversation invalidates the shared cache', async () => {
    const raw = history();
    const refresh = deferred<OrderWindow>();
    mocks.loadConversation.mockResolvedValueOnce(savedWindow(raw)).mockReturnValueOnce(refresh.promise);
    const rendered: string[][] = [];
    const { result } = renderHook(() => {
      const projection = useConversationOrderProjection('conversation-1', raw);
      rendered.push(projection.messages.map((message) => message.id));
      return projection;
    });
    await waitFor(() => expect(result.current.coverage).toBe('verified'));
    rendered.length = 0;

    act(() =>
      mocks.onChange?.({
        scopeKey: 'account-1',
        conversationId: 'background-conversation',
        revision: 2,
        type: 'updated',
      })
    );
    await act(async () => refresh.resolve(savedWindow(raw)));

    expect(rendered).not.toContainEqual(['conversation-1-answer', 'conversation-1-tool']);
    expect(result.current.messages.map((message) => message.id)).toEqual([
      'conversation-1-tool',
      'conversation-1-answer',
    ]);
    expect([mocks.loadConversation.mock.calls.length, mocks.projectConversationOrder.mock.calls.length]).toEqual([
      1, 1,
    ]);
  });

  it('drops the verified cache grade when its persisted order was evicted', async () => {
    const raw = history();
    const { result } = renderHook(() => useConversationOrderProjection('conversation-1', raw));
    await waitFor(() => expect(result.current.coverage).toBe('verified'));
    mocks.loadConversation.mockResolvedValue({ entries: [], deleted: false, hasMore: false });
    act(() =>
      mocks.onChange?.({ scopeKey: 'account-1', conversationId: 'conversation-1', revision: 2, type: 'evicted' })
    );
    await waitFor(() => expect(result.current.coverage).toBe('unavailable'));
    expect(result.current.messages.map((message) => message.id)).toEqual(raw.map((message) => message.id));
  });

  it('fetches a new full body when a refreshed history preview has the same length', async () => {
    const raw = history();
    const parent = raw[0];
    if (parent.type !== 'text') throw new Error('Expected a text fixture');
    parent.content = { content: 'A' };
    const window = savedWindow(raw);
    const textEntry = window.entries.find((entry) => entry.kind === 'text');
    if (!textEntry) throw new Error('Expected a text entry');
    textEntry.textManifest = {
      segmentOrdinal: 0,
      contentRevision: 1,
      lengthUtf16: 15,
      digest: 'digest',
      digestVersion: 1,
      boundaryReason: 'turnEnd',
      finalized: true,
    };
    mocks.loadConversation.mockResolvedValue(window);
    mocks.fullMessage
      .mockResolvedValueOnce({ ...parent, content: { content: 'first full text' } })
      .mockResolvedValueOnce({ ...parent, content: { content: 'other full text' } });
    const { result, rerender } = renderHook(
      ({ messages }) => useConversationOrderProjection('conversation-1', messages),
      { initialProps: { messages: raw } }
    );
    await waitFor(() =>
      expect(result.current.messages.find((message) => message.type === 'text')?.content.content).toBe(
        'first full text'
      )
    );
    const refreshed: TMessage[] = [{ ...parent, content: { content: 'B' } }, raw[1]];
    rerender({ messages: refreshed });
    await waitFor(() =>
      expect(result.current.messages.find((message) => message.type === 'text')?.content.content).toBe(
        'other full text'
      )
    );
    expect(mocks.fullMessage).toHaveBeenCalledTimes(2);
  });

  it('discards a pending projection when the user opens another conversation', async () => {
    const oldResult = deferred<ProjectionResult>();
    const started = deferred<void>();
    const first = history();
    const second = history('conversation-2');
    mocks.projectConversationOrder.mockImplementationOnce(() => {
      started.resolve();
      return oldResult.promise;
    });
    const { result, rerender } = renderHook(
      ({ conversationId, raw }) => useConversationOrderProjection(conversationId, raw),
      { initialProps: { conversationId: 'conversation-1', raw: first } }
    );
    await act(async () => started.promise);
    rerender({ conversationId: 'conversation-2', raw: second });
    await waitFor(() => expect(result.current.messages[0]?.id).toBe('conversation-2-tool'));

    await act(async () => oldResult.resolve({ messages: first.toReversed(), coverage: 'verified' }));

    expect(result.current.messages.map((message) => message.conversation_id)).toEqual([
      'conversation-2',
      'conversation-2',
    ]);
  });

  it('discards a pending projection from the previous account even if message identifiers collide', async () => {
    const raw = history();
    const oldResult = deferred<ProjectionResult>();
    const started = deferred<void>();
    mocks.projectConversationOrder
      .mockImplementationOnce(() => {
        started.resolve();
        return oldResult.promise;
      })
      .mockResolvedValueOnce({ messages: raw, coverage: 'partial' });
    const { result } = renderHook(() => useConversationOrderProjection('conversation-1', raw));
    await act(async () => started.promise);

    act(() => {
      stopObserver();
      stopObserver = startConversationOrderObserver('account-2');
    });
    await waitFor(() => expect(result.current.coverage).toBe('partial'));
    await act(async () => oldResult.resolve({ messages: raw.toReversed(), coverage: 'verified' }));

    expect(result.current.coverage).toBe('partial');
    expect(result.current.messages).toBe(raw);
  });

  it('keeps history readable when local storage fails', async () => {
    const raw = history().toReversed();
    const read = deferred<OrderWindow>();
    mocks.loadConversation.mockReturnValue(read.promise);
    const { result } = renderHook(() => useConversationOrderProjection('conversation-1', raw));

    await act(async () => read.reject(new Error('IndexedDB is unavailable')));

    expect(result.current.coverage).toBe('unavailable');
    expect(result.current.messages.map((message) => message.id)).toEqual([
      'conversation-1-answer',
      'conversation-1-tool',
    ]);
    expect(raw.map((message) => message.id)).toEqual(['conversation-1-tool', 'conversation-1-answer']);
  });

  it('continues displaying live arrival order while persistent storage is unavailable', async () => {
    const raw = history().toReversed();
    mocks.loadConversation.mockRejectedValue(new Error('IndexedDB is unavailable'));
    recordConversationOrderAccepted('conversation-1', 'turn-1');
    const { result, rerender } = renderHook(
      ({ messages }) => useConversationOrderProjection('conversation-1', messages),
      { initialProps: { messages: raw } }
    );
    const next = [...raw, { ...raw[1], id: 'new-live-text', content: { content: 'More output' } } as TMessage];
    rerender({ messages: next });
    await act(async () => {});

    expect(result.current.messages).toBe(next);
    expect(result.current.coverage).toBe('unavailable');
  });

  it('restores recorded history when the send acknowledgement arrives after the turn already finished', async () => {
    const raw = history();
    stream('start', 'turn-1');
    stream('finish', 'turn-1');
    recordConversationOrderAccepted('conversation-1', 'turn-1');
    const { result } = renderHook(() => useConversationOrderProjection('conversation-1', raw));

    await waitFor(() => expect(result.current.coverage).toBe('verified'));
    expect(result.current.messages.map((message) => message.id)).toEqual([
      'conversation-1-tool',
      'conversation-1-answer',
    ]);
  });

  it('keeps the new turn streaming when an older turn sends a late finish', async () => {
    const raw = history();
    stream('start', 'turn-1');
    stream('start', 'turn-2');
    stream('finish', 'turn-1');
    const { result } = renderHook(() => useConversationOrderProjection('conversation-1', raw));
    await act(async () => {});

    expect(result.current.messages).toBe(raw);
    expect(result.current.coverage).toBe('unavailable');
  });
});
