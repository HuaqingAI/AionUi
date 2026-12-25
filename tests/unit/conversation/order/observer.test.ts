import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { webcrypto } from 'node:crypto';
import type { IConversationTurnCompletedEvent, IResponseMessage } from '@/common/adapter/ipcBridge';
import { createConversationOrderDatabase } from '@/renderer/services/runtime/ConversationOrder/database';
import { ConversationOrderObserver } from '@/renderer/services/runtime/ConversationOrder/observer';
import { projectConversationOrder } from '@/renderer/services/runtime/ConversationOrder/projection';
import type { TMessage } from '@/common/chat/chatLib';

const disposals: Array<() => void> = [];

function setup(now?: () => number) {
  const factory = new IDBFactory();
  const database = createConversationOrderDatabase({ factory, databaseName: 'observer-test', now });
  const digest = async (value: string) => {
    const hash = await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    return Buffer.from(hash).toString('hex');
  };
  const observer = new ConversationOrderObserver(database, { digest, now });
  observer.setScope('account');
  disposals.push(() => {
    observer.setScope(null);
    database.close();
  });
  const stream = (type: string, data: unknown = '', extra: Partial<IResponseMessage> = {}) =>
    observer.stream({
      type,
      data,
      conversation_id: 'conversation',
      msg_id: 'shared',
      turn_id: 'turn',
      ...extra,
    });
  const load = () => database.loadConversation('account', 'conversation');
  return { factory, database, observer, stream, load, digest };
}

beforeEach(() => {
  vi.stubGlobal('IDBKeyRange', IDBKeyRange);
});
afterEach(() => {
  for (const dispose of disposals.splice(0)) dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('observed conversation order', () => {
  it('keeps interrupted same-id text separate while old tool updates retain their position', async () => {
    const { observer, stream, load, digest } = setup();
    stream('start');
    stream('text', 'before');
    stream('tool_call', { call_id: 'call', name: 'exec', status: 'running' });
    stream('text', 'after');
    stream('tool_call', { call_id: 'call', name: 'exec', status: 'completed', result: 'large tool output' });
    stream('text', '!');
    stream('finish');
    await observer.settle();
    const entries = (await load()).entries.filter((entry) => entry.kind !== 'turnBoundary');
    expect(entries.map((entry) => entry.kind)).toEqual(['text', 'tool', 'text']);
    expect(entries.filter((entry) => entry.kind === 'text').map((entry) => entry.textManifest?.digest)).toEqual([
      await digest('before'),
      await digest('after!'),
    ]);
    expect(JSON.stringify(entries)).not.toMatch(/before|after!|large tool output/);
  });

  it('updates thinking completion without creating another display block', async () => {
    const { observer, stream, load } = setup();
    stream('start');
    stream('thinking', { content: 'thinking', status: 'thinking' });
    stream('tool_call', { call_id: 'call', name: 'exec' });
    stream('thinking', { content: '', status: 'done' });
    stream('text', 'answer');
    stream('finish');
    await observer.settle();
    const entries = (await load()).entries.filter((entry) => entry.kind !== 'turnBoundary');
    expect(entries.map((entry) => entry.kind)).toEqual(['thinking', 'tool', 'text']);
    expect(entries[0].textManifest?.lengthUtf16).toBe(8);
  });

  it('appends newly introduced grouped tools while updating existing calls in place', async () => {
    const { observer, stream, load, digest } = setup();
    stream('start');
    stream('tool_group', [{ call_id: 'A', name: 'exec' }]);
    stream('text', 'X');
    stream('tool_group', [
      { call_id: 'A', name: 'exec' },
      { call_id: 'B', name: 'exec' },
    ]);
    stream('text', 'Y');
    stream('finish');
    await observer.settle();
    const entries = (await load()).entries.filter((entry) => entry.kind !== 'turnBoundary');
    expect(entries.map((entry) => entry.kind)).toEqual(['tool', 'text', 'tool', 'text']);
    expect(
      entries
        .filter((entry) => entry.kind === 'tool')
        .map((entry) => entry.aliases.filter((alias) => alias.namespace === 'tool:call').map((alias) => alias.value))
    ).toEqual([['A'], ['B']]);
    expect(entries.filter((entry) => entry.kind === 'text').map((entry) => entry.textManifest?.digest)).toEqual([
      await digest('X'),
      await digest('Y'),
    ]);
  });

  it('does not close a new turn tail when an older turn completion arrives late', async () => {
    const { observer, stream, load, digest } = setup();
    stream('start');
    stream('text', 'old');
    stream('finish');
    stream('start', '', { turn_id: 'new' });
    stream('text', 'new', { turn_id: 'new' });
    stream('finish');
    stream('text', ' tail', { turn_id: 'new' });
    stream('finish', '', { turn_id: 'new' });
    await observer.settle();
    const texts = (await load()).entries.filter((entry) => entry.kind === 'text' && entry.turnKey === 'new');
    expect(texts).toHaveLength(1);
    expect(texts[0].textManifest?.digest).toBe(await digest('new tail'));
  });

  it('invalidates a pending digest when the final text is replaced after completion', async () => {
    const { observer, stream, load, digest } = setup();
    stream('start');
    stream('text', 'old');
    stream('finish');
    stream('text', 'replacement', { replace: true });
    await observer.settle();
    const texts = (await load()).entries.filter((entry) => entry.kind === 'text');
    expect(texts).toHaveLength(1);
    expect(texts[0].textManifest?.digest).toBe(await digest('replacement'));
    expect(texts[0].textManifest?.lengthUtf16).toBe(11);
  });

  it('binds a canonical user message once and preserves confirmed cancellation after ordinary completion', async () => {
    const { observer, stream, load } = setup();
    const user = { conversation_id: 'conversation', msg_id: 'user', content: 'input', created_at: 1, hidden: false };
    observer.userCreated(user);
    observer.accepted('conversation', 'turn', 'user');
    observer.userCreated(user);
    stream('start');
    stream('text', 'partial');
    observer.cancelled('conversation', 'turn');
    observer.completed({
      session_id: 'conversation',
      turn_id: 'turn',
      status: 'finished',
      state: 'ai_waiting_input',
    } as IConversationTurnCompletedEvent);
    await observer.settle();
    const window = await load();
    expect(window.entries.filter((entry) => entry.kind === 'user').map((entry) => entry.turnKey)).toEqual(['turn']);
    expect(window.entries.find((entry) => entry.blockKey === 'end:turn')?.boundary?.phase).toBe('cancelled');
    expect(window.head?.active).toBe(false);
  });

  it('keeps a delete final when old queued text or tool results arrive afterwards', async () => {
    const { observer, stream, load } = setup();
    stream('start');
    stream('text', 'partial');
    await observer.deleteConversations(['conversation']);
    stream('tool_call', { call_id: 'late', name: 'exec' });
    stream('finish');
    await observer.settle();
    const window = await load();
    expect(window.deleted).toBe(true);
    expect(window.entries).toEqual([]);
  });

  it('marks a reconnect as partial without manufacturing a complete observation', async () => {
    const { observer, stream, load } = setup();
    stream('start');
    stream('text', 'before');
    await observer.settle();
    observer.reconnected();
    stream('text', 'after');
    stream('finish');
    await observer.settle();
    const window = await load();
    expect(window.entries.some((entry) => entry.kind === 'gap')).toBe(true);
    expect(window.head?.coverage).toBe('partial');
  });

  it('retains separate gaps when a turn reconnects twice with new blocks between them', async () => {
    const { observer, stream, load } = setup();
    stream('start');
    stream('tool_call', { call_id: 'A', name: 'exec' });
    await observer.settle();
    observer.reconnected();
    stream('tool_call', { call_id: 'B', name: 'exec' });
    await observer.settle();
    observer.reconnected();
    stream('tool_call', { call_id: 'C', name: 'exec' });
    stream('finish');
    await observer.settle();
    expect((await load()).entries.filter((entry) => entry.kind !== 'turnBoundary').map((entry) => entry.kind)).toEqual([
      'tool',
      'gap',
      'tool',
      'gap',
      'tool',
    ]);
  });

  it('records a gap when reconnect happens before initial storage loading finishes', async () => {
    const { observer, stream, load } = setup();
    stream('start');
    stream('tool_call', { call_id: 'A', name: 'exec' });
    observer.reconnected();
    stream('tool_call', { call_id: 'B', name: 'exec' });
    stream('finish');
    await observer.settle();
    expect((await load()).entries.filter((entry) => entry.kind !== 'turnBoundary').map((entry) => entry.kind)).toEqual([
      'tool',
      'gap',
      'tool',
    ]);
  });

  it('persists the writer handoff gap when this window later regains its lease', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let timestamp = 100;
    const { observer, stream, load, database } = setup(() => timestamp);
    stream('start');
    stream('tool_call', { call_id: 'A', name: 'exec' });
    await observer.settle();
    timestamp += 10001;
    const other = await database.acquireWriter('account', 'other-window');
    expect(other).not.toBeNull();
    await vi.advanceTimersByTimeAsync(3000);
    await load();
    if (other) await database.releaseWriter(other);
    await vi.advanceTimersByTimeAsync(3000);
    await load();
    stream('tool_call', { call_id: 'B', name: 'exec' });
    stream('finish');
    await observer.settle();
    const window = await load();
    expect(window.entries.filter((entry) => entry.kind !== 'turnBoundary').map((entry) => entry.kind)).toEqual([
      'tool',
      'gap',
      'tool',
    ]);
    expect(window.head?.coverage).toBe('partial');
  });

  it('binds a new canonical user to the next start despite a late previous acceptance', async () => {
    const { observer, stream, load } = setup();
    observer.userCreated({
      conversation_id: 'conversation',
      msg_id: 'first',
      content: 'one',
      created_at: 1,
      hidden: false,
    });
    observer.accepted('conversation', 'turn', 'first');
    stream('text', 'done');
    stream('finish');
    observer.userCreated({
      conversation_id: 'conversation',
      msg_id: 'next',
      content: 'two',
      created_at: 2,
      hidden: false,
    });
    observer.accepted('conversation', 'turn', 'first');
    stream('start', '', { turn_id: 'next-turn' });
    stream('text', 'next', { turn_id: 'next-turn' });
    stream('finish', '', { turn_id: 'next-turn' });
    await observer.settle();
    expect((await load()).entries.filter((entry) => entry.kind === 'user').map((entry) => entry.turnKey)).toEqual([
      'turn',
      'next-turn',
    ]);
  });

  it('drops work captured for an account that was replaced before its transaction began', async () => {
    const { observer, stream, database } = setup();
    stream('start');
    stream('text', 'old account');
    observer.setScope('other-account');
    observer.stream({ type: 'start', data: '', conversation_id: 'other', turn_id: 'other-turn', msg_id: 'other' });
    await observer.settle();
    expect((await database.loadConversation('account', 'conversation')).entries).toEqual([]);
    expect((await database.loadConversation('other-account', 'other')).entries.map((entry) => entry.turnKey)).toEqual([
      'other-turn',
    ]);
  });

  it('ignores hidden system inputs and non-display metadata', async () => {
    const { observer, stream, load } = setup();
    observer.userCreated({
      conversation_id: 'conversation',
      msg_id: 'system',
      content: 'private system',
      created_at: 1,
      hidden: true,
    });
    stream('start');
    stream('available_commands', { commands: [] });
    stream('text', 'answer');
    stream('finish');
    await observer.settle();
    expect((await load()).entries.filter((entry) => entry.kind !== 'turnBoundary').map((entry) => entry.kind)).toEqual([
      'text',
    ]);
  });

  it('stops collecting an oversized text segment and retains only a partial-coverage gap', async () => {
    const { observer, stream, load } = setup();
    stream('start');
    await observer.settle();
    stream('text', 'x'.repeat(5 * 1024 * 1024));
    stream('text', 'tail');
    await observer.settle();
    const window = await load();
    expect(window.entries.filter((entry) => entry.kind !== 'turnBoundary').map((entry) => entry.kind)).toEqual(['gap']);
    expect(window.head?.coverage).toBe('partial');
    expect(JSON.stringify(window.entries).length).toBeLessThan(5000);
  });

  it('restores an observed aggregate from the same records after reopening storage', async () => {
    const { observer, stream, database, factory } = setup();
    stream('start');
    stream('text', 'A');
    stream('tool_call', { call_id: 'call', name: 'exec' });
    stream('text', 'B');
    stream('finish');
    await observer.settle();
    observer.setScope(null);
    database.close();
    const reopened = createConversationOrderDatabase({ factory, databaseName: 'observer-test' });
    disposals.push(() => reopened.close());
    const window = await reopened.loadConversation('account', 'conversation');
    const raw: TMessage[] = [
      {
        id: 'parent',
        msg_id: 'shared',
        turn_id: 'turn',
        conversation_id: 'conversation',
        type: 'text',
        position: 'left',
        content: { content: 'AB' },
      },
      {
        id: 'call',
        msg_id: 'shared',
        turn_id: 'turn',
        conversation_id: 'conversation',
        type: 'tool_call',
        position: 'left',
        content: { call_id: 'call', name: 'exec', args: {}, status: 'completed' },
      },
    ];
    const projected = await projectConversationOrder(raw, window);
    expect(
      projected.messages.map((message) => (message.type === 'text' ? message.content.content : message.type))
    ).toEqual(['A', 'tool_call', 'B']);
    expect(projected.coverage).toBe('verified');
  });
});
