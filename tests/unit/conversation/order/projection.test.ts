/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TMessage } from '@/common/chat/chatLib';
import { digestOrderText, getOrderMessageAliases } from '@/renderer/services/runtime/ConversationOrder/identity';
import { projectConversationOrder } from '@/renderer/services/runtime/ConversationOrder/projection';
import type { OrderEntry, OrderWindow } from '@/renderer/services/runtime/ConversationOrder/types';

const text = (id: string, body: string, turn = 'turn-1'): TMessage => ({
  id,
  msg_id: id,
  conversation_id: 'conversation-1',
  turn_id: turn,
  type: 'text',
  position: 'left',
  created_at: 1,
  content: { content: body },
});

const tool = (id: string, turn = 'turn-1'): TMessage => ({
  id,
  msg_id: 'shared-tool-message',
  conversation_id: 'conversation-1',
  turn_id: turn,
  type: 'tool_call',
  position: 'left',
  created_at: 2,
  content: { call_id: id, name: 'Bash', args: {}, status: 'completed' },
});

async function entryFor(message: TMessage, sequence: number): Promise<OrderEntry> {
  const isText = message.type === 'text' || message.type === 'thinking';
  return {
    scopeKey: 'scope-1',
    conversationId: message.conversation_id,
    blockKey: `block-${sequence}`,
    turnKey: message.turn_id ?? 'turn-1',
    sequence,
    generation: 0,
    kind: message.position === 'right' ? 'user' : isText ? message.type : 'tool',
    messageType: message.type,
    aliases: getOrderMessageAliases(message, false),
    observedAt: sequence,
    observationSessionId: 'session-1',
    finalized: true,
    ...(isText
      ? {
          textManifest: {
            segmentOrdinal: sequence,
            contentRevision: 1,
            lengthUtf16: message.content.content.length,
            digest: (await digestOrderText(message.content.content)) ?? '',
            digestVersion: 1,
            boundaryReason: 'tool',
            finalized: true,
          },
        }
      : {}),
  };
}

function orderWindow(entries: OrderEntry[]): OrderWindow {
  return {
    deleted: false,
    hasMore: false,
    entries,
    head: {
      scopeKey: 'scope-1',
      conversationId: 'conversation-1',
      nextSequence: entries.length,
      generation: 0,
      revision: 1,
      accessedAt: 1,
      estimatedBytes: 100,
      active: false,
      coverage: 'verified',
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('observed conversation order projection', () => {
  it('marks an unclosed persisted turn as partial after the client restarts', async () => {
    const message = tool('tool-a');
    const window = orderWindow([await entryFor(message, 1)]);
    if (window.head) window.head.active = true;
    const result = await projectConversationOrder([message], window);
    expect(result.coverage).toBe('partial');
  });
  it('restores tools and final text by observed order without changing the input history', async () => {
    const first = tool('tool-a');
    const middle = text('middle', 'Working');
    const second = tool('tool-b');
    const final = text('final', 'Done');
    const history = [final, second, middle, first];
    const entries = await Promise.all([first, middle, second, final].map(entryFor));
    const result = await projectConversationOrder(history, orderWindow(entries));

    expect(result.messages.map((message) => message.id)).toEqual(['tool-a', 'middle', 'tool-b', 'final']);
    expect(history.map((message) => message.id)).toEqual(['final', 'tool-b', 'middle', 'tool-a']);
    expect(result.coverage).toBe('verified');
  });

  it('uses typed tool identifiers when live and persisted row identifiers differ', async () => {
    const first = tool('tool-a');
    const final = text('final', 'Done');
    const observed = await entryFor(first, 0);
    observed.aliases = [{ namespace: 'tool:call', value: 'tool-a' }];
    const result = await projectConversationOrder(
      [final, { ...first, id: 'persisted-tool' }],
      orderWindow([observed, await entryFor(final, 1)])
    );

    expect(result.messages.map((message) => message.id)).toEqual(['persisted-tool', 'final']);
  });

  it('keeps unknown messages as fixed anchors instead of moving them to the end', async () => {
    const first = tool('tool-a');
    const final = text('final', 'Done');
    const unknown = tool('unknown');
    const result = await projectConversationOrder(
      [final, unknown, first],
      orderWindow([await entryFor(first, 0), await entryFor(final, 1)])
    );

    expect(result.messages.map((message) => message.id)).toEqual(['final', 'unknown', 'tool-a']);
    expect(result.coverage).toBe('partial');
  });

  it('never moves messages across an intervening user row', async () => {
    const first = tool('tool-a');
    const final = text('final', 'Done');
    const user = { ...text('user', 'Another input'), position: 'right' as const };
    const result = await projectConversationOrder(
      [final, user, first],
      orderWindow([await entryFor(first, 0), await entryFor(user, 1), await entryFor(final, 2)])
    );

    expect(result.messages.map((message) => message.id)).toEqual(['final', 'user', 'tool-a']);
    expect(result.coverage).toBe('partial');
  });

  it.each(['gap', 'missing-message', 'different-session', 'different-turn'] as const)(
    'keeps history order when the known span has a %s boundary',
    async (boundary) => {
      const first = tool('tool-a');
      const final = text('final', 'Done');
      const entries = [await entryFor(first, 0), await entryFor(tool('middle-tool'), 1), await entryFor(final, 2)];
      if (boundary === 'gap') entries[1] = { ...entries[1], kind: 'gap' };
      if (boundary === 'different-session') entries[2].observationSessionId = 'session-2';
      if (boundary === 'different-turn') {
        entries[2].turnKey = 'turn-2';
        final.turn_id = 'turn-2';
      }
      const result = await projectConversationOrder([final, first], orderWindow(entries));

      expect(result.messages.map((message) => message.id)).toEqual(['final', 'tool-a']);
      expect(result.coverage).toBe('partial');
    }
  );

  it('rejects another scope and explicit host-turn mismatches', async () => {
    const first = tool('tool-a');
    const final = text('final', 'Done');
    const entries = [await entryFor(first, 0), await entryFor(final, 1)];
    entries[0].scopeKey = 'other-scope';
    entries[1].turnKey = 'other-turn';
    const result = await projectConversationOrder([final, first], orderWindow(entries));

    expect(result.messages.map((message) => message.id)).toEqual(['final', 'tool-a']);
    expect(result.coverage).toBe('unavailable');
  });

  it('uses original visible history when no order record is available or the conversation was deleted', async () => {
    const raw = [text('visible', 'Body'), { ...text('hidden', 'Hidden'), hidden: true }];
    const unavailable = await projectConversationOrder(raw, { deleted: false, entries: [], hasMore: false });
    const deleted = await projectConversationOrder(raw, {
      deleted: true,
      entries: [await entryFor(raw[0], 0)],
      hasMore: false,
    });

    expect(unavailable.messages.map((message) => message.id)).toEqual(['visible']);
    expect(deleted.coverage).toBe('unavailable');
  });

  it('orders independently identified rows without Web Crypto while reporting partial verification', async () => {
    const first = tool('tool-a');
    const final = text('final', 'Done');
    const entries = [await entryFor(first, 0), await entryFor(final, 1)];
    entries[1].textManifest!.digest = '';
    vi.stubGlobal('crypto', undefined);
    const result = await projectConversationOrder([final, first], orderWindow(entries));

    expect(result.messages.map((message) => message.id)).toEqual(['tool-a', 'final']);
    expect(result.coverage).toBe('partial');
  });

  it('does not reorder a truncated window that could have omitted an observation gap', async () => {
    const first = tool('tool-a');
    const final = text('final', 'Done');
    const window = orderWindow([await entryFor(first, 0), await entryFor(final, 2)]);
    window.hasMore = true;
    const result = await projectConversationOrder([final, first], window);

    expect(result.messages.map((message) => message.id)).toEqual(['final', 'tool-a']);
    expect(result.coverage).toBe('partial');
  });
});

describe('verifiable aggregated text projection', () => {
  async function aggregateFixture() {
    const before = text('before', '准备执行。\n');
    const firstTool = tool('tool-a');
    const between = text('between', '继续检查😀\n');
    const secondTool = tool('tool-b');
    const final = text('final', '完成。');
    const entries = await Promise.all([before, firstTool, between, secondTool, final].map(entryFor));
    const parent = text('before', '准备执行。\n继续检查😀\n完成。');
    const raw = [parent, firstTool, { ...between, hidden: true }, secondTool, { ...final, hidden: true }];
    return { raw, entries };
  }

  it('splits the visible parent around tools without making hidden source rows visible', async () => {
    const { raw, entries } = await aggregateFixture();
    const result = await projectConversationOrder(raw, orderWindow(entries));

    expect(result.messages.map((message) => (message.type === 'text' ? message.content.content : message.id))).toEqual([
      '准备执行。\n',
      'tool-a',
      '继续检查😀\n',
      'tool-b',
      '完成。',
    ]);
    expect(result.messages.filter((message) => message.hidden)).toHaveLength(0);
    expect(result.coverage).toBe('verified');
  });

  it('retains the first parent anchor and creates stable unique ids and source relationships for later segments', async () => {
    const { raw, entries } = await aggregateFixture();
    const result = await projectConversationOrder(raw, orderWindow(entries));
    const repeated = await projectConversationOrder(raw, orderWindow(entries));

    expect(result.messages.map((message) => message.id)).toEqual(repeated.messages.map((message) => message.id));
    expect(new Set(result.messages.map((message) => message.id)).size).toBe(5);
    expect(result.messages[4].sourceMessageIds).toEqual(expect.arrayContaining(['before', 'final']));
  });

  it.each([
    'rewritten',
    'rewritten-same-length',
    'missing-digest',
    'wrong-range',
    'observation-gap',
    'hidden-parent',
  ] as const)('keeps an aggregate once and declines splitting when %s prevents full verification', async (failure) => {
    const { raw, entries } = await aggregateFixture();
    if (failure === 'rewritten' && raw[0].type === 'text') raw[0].content.content += 'Edited';
    if (failure === 'rewritten-same-length' && raw[0].type === 'text')
      raw[0].content.content = raw[0].content.content.replace('准备', '开始');
    if (failure === 'missing-digest') entries[2].textManifest!.digest = '';
    if (failure === 'wrong-range') entries[2].textManifest!.startUtf16 = 0;
    if (failure === 'observation-gap') entries.push({ ...entries[1], blockKey: 'gap', kind: 'gap', sequence: 1.5 });
    if (failure === 'hidden-parent') raw[0].hidden = true;
    const result = await projectConversationOrder(raw, orderWindow(entries));
    const bodies = result.messages.filter((message) => message.type === 'text');

    expect(bodies).toHaveLength(failure === 'hidden-parent' ? 0 : 1);
    expect(result.coverage).toBe('partial');
  });

  it('recovers multiple segments that reused one stream message id while preserving hidden source anchors', async () => {
    const before = { ...text('before', 'Before'), msg_id: 'shared-text' };
    const after = { ...text('after', 'After'), msg_id: 'shared-text' };
    const call = tool('tool-a');
    const entries = [await entryFor(before, 0), await entryFor(call, 1), await entryFor(after, 2)];
    const parent = { ...before, content: { content: 'BeforeAfter' } };
    const result = await projectConversationOrder([parent, call, { ...after, hidden: true }], orderWindow(entries));

    expect(result.messages.map((message) => (message.type === 'text' ? message.content.content : message.id))).toEqual([
      'Before',
      'tool-a',
      'After',
    ]);
    expect(result.messages[2].sourceMessageIds).toContain('after');
    expect(result.coverage).toBe('verified');
  });

  it('declines aggregate splitting when Web Crypto becomes unavailable', async () => {
    const { raw, entries } = await aggregateFixture();
    vi.stubGlobal('crypto', undefined);
    const result = await projectConversationOrder(raw, orderWindow(entries));

    expect(result.messages.filter((message) => message.type === 'text')).toHaveLength(1);
    expect(result.coverage).toBe('partial');
  });

  it('keeps a parent intact when placing its segments would cross an unknown history anchor', async () => {
    const { raw, entries } = await aggregateFixture();
    raw.splice(1, 0, tool('unknown-tool'));
    const result = await projectConversationOrder(raw, orderWindow(entries));

    expect(result.messages.filter((message) => message.type === 'text')).toHaveLength(1);
    expect(result.coverage).toBe('partial');
  });

  it('does not split an aggregate using an incomplete metadata window', async () => {
    const { raw, entries } = await aggregateFixture();
    const window = orderWindow(entries);
    window.hasMore = true;
    const result = await projectConversationOrder(raw, window);

    expect(result.messages.filter((message) => message.type === 'text')).toHaveLength(1);
    expect(result.coverage).toBe('partial');
  });

  it('does not choose between identical text segments sharing one ambiguous message id', async () => {
    const repeated = { ...text('row-1', 'Same'), msg_id: 'shared' };
    const entries = [await entryFor(repeated, 0), await entryFor(repeated, 1)];
    for (const entry of entries) entry.aliases = [{ namespace: 'msg:text:left', value: 'shared' }];
    const result = await projectConversationOrder([repeated], orderWindow(entries));

    expect(result.messages[0].orderBlockKey).toBeUndefined();
    expect(result.coverage).toBe('partial');
  });
});

describe('historical text identity changes', () => {
  async function anchoredFixture() {
    const user = { ...text('user', 'Input'), position: 'right' as const };
    const before = { ...text('live-before', 'Before'), msg_id: 'shared-live-text' };
    const call = tool('tool-a');
    const final = { ...text('live-final', 'After'), msg_id: 'shared-live-text' };
    const entries = await Promise.all([user, before, call, final].map(entryFor));
    const parent = { ...text('persisted-parent', 'BeforeAfter'), turn_id: undefined };
    const raw = [
      { ...user, turn_id: undefined },
      parent,
      { ...call, id: 'persisted-tool', msg_id: 'persisted-tool-message', turn_id: undefined },
      { ...text('persisted-final', 'After'), turn_id: undefined, hidden: true },
    ];
    return { raw, entries };
  }

  it('uses an explicit host turn to verify text whose persisted identifiers all changed', async () => {
    const before = text('live-before', 'Before');
    const final = text('live-final', 'After');
    const raw = [text('persisted-final', 'After'), text('persisted-before', 'Before')];
    const result = await projectConversationOrder(
      raw,
      orderWindow([await entryFor(before, 0), await entryFor(final, 1)])
    );

    expect(result.messages.map((message) => message.id)).toEqual(['persisted-before', 'persisted-final']);
    expect(result.coverage).toBe('verified');
  });

  it('verifies an aggregate with new text ids using its canonical user and stable tool anchors', async () => {
    const { raw, entries } = await anchoredFixture();
    const result = await projectConversationOrder(raw, orderWindow(entries));

    expect(result.messages.map((message) => (message.type === 'text' ? message.content.content : message.id))).toEqual([
      'Input',
      'Before',
      'persisted-tool',
      'After',
    ]);
    expect(result.messages[3].sourceMessageIds).toContain('persisted-final');
    expect(result.coverage).toBe('verified');
  });

  it('does not infer a text turn when stable tool anchors conflict with the canonical user', async () => {
    const { raw, entries } = await anchoredFixture();
    const foreign = tool('foreign-tool', 'turn-2');
    entries.push(await entryFor(foreign, 4));
    raw.splice(3, 0, { ...foreign, turn_id: undefined });
    const result = await projectConversationOrder(raw, orderWindow(entries));

    expect(result.messages.find((message) => message.id === 'persisted-parent')?.orderBlockKey).toBeUndefined();
    expect(result.messages.filter((message) => message.type === 'text')).toHaveLength(2);
    expect(result.coverage).toBe('partial');
  });

  it('does not carry a preceding user anchor across an unknown user boundary', async () => {
    const { raw, entries } = await anchoredFixture();
    raw.splice(1, 0, { ...text('unknown-user', 'Another input'), position: 'right', turn_id: undefined });
    const result = await projectConversationOrder(raw, orderWindow(entries));

    expect(result.messages.find((message) => message.id === 'persisted-parent')?.orderBlockKey).toBeUndefined();
    expect(result.coverage).toBe('partial');
  });

  it('keeps duplicate text candidates ambiguous even when user and tool anchors agree', async () => {
    const user = { ...text('user', 'Input'), position: 'right' as const };
    const call = tool('tool-a');
    const entries = await Promise.all(
      [user, text('live-before', 'Same'), call, text('live-after', 'Same')].map(entryFor)
    );
    const raw = [
      { ...user, turn_id: undefined },
      { ...text('persisted-text', 'Same'), turn_id: undefined },
      { ...call, turn_id: undefined },
    ];
    const result = await projectConversationOrder(raw, orderWindow(entries));

    expect(result.messages.find((message) => message.id === 'persisted-text')?.orderBlockKey).toBeUndefined();
    expect(result.coverage).toBe('partial');
  });

  it('never matches a new text id solely because its content equals an observed segment', async () => {
    const observed = text('live-text', 'Same');
    const raw = [{ ...text('persisted-text', 'Same'), turn_id: undefined }];
    const result = await projectConversationOrder(raw, orderWindow([await entryFor(observed, 0)]));

    expect(result.messages[0].orderBlockKey).toBeUndefined();
    expect(result.coverage).toBe('unavailable');
  });

  it('does not attach an unverified contextual row as the source of another visible text', async () => {
    const user = { ...text('user', 'Input'), position: 'right' as const };
    const call = tool('tool-a');
    const final = text('live-final', 'Good');
    const entries = await Promise.all([user, call, final].map(entryFor));
    const raw = [
      { ...user, turn_id: undefined },
      { ...text('unverified-row', 'Evil'), turn_id: undefined },
      { ...call, turn_id: undefined },
      { ...final, turn_id: undefined },
    ];
    const result = await projectConversationOrder(raw, orderWindow(entries));

    expect(result.messages.find((message) => message.id === 'live-final')?.sourceMessageIds).not.toContain(
      'unverified-row'
    );
    expect(result.coverage).toBe('partial');
  });

  it.each(['explicit-turn', 'anchored-turn'] as const)(
    'requires an exact digest for a new text id with an %s candidate',
    async (source) => {
      const user = { ...text('user', 'Input'), position: 'right' as const };
      const call = tool('tool-a');
      const final = text('live-final', 'Done');
      const entries = await Promise.all([user, call, final].map(entryFor));
      const raw = [
        { ...user, turn_id: undefined },
        { ...text('persisted-final', 'Done'), turn_id: source === 'explicit-turn' ? 'turn-1' : undefined },
        { ...call, turn_id: undefined },
      ];
      vi.stubGlobal('crypto', undefined);
      const result = await projectConversationOrder(raw, orderWindow(entries));

      expect(result.messages.map((message) => message.id)).toEqual(['user', 'persisted-final', 'tool-a']);
      expect(result.messages[1].orderBlockKey).toBeUndefined();
      expect(result.coverage).toBe('partial');
    }
  );
});
