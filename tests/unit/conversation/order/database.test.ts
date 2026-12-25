import { IDBFactory, IDBIndex, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createConversationOrderDatabase } from '@/renderer/services/runtime/ConversationOrder/database';
import type { OrderEntryDraft, OrderWriterLease } from '@/renderer/services/runtime/ConversationOrder/types';

function draft(blockKey: string, turnKey = 'turn-1'): OrderEntryDraft {
  return {
    blockKey,
    turnKey,
    kind: 'tool',
    messageType: 'acp_tool_call',
    aliases: [{ namespace: 'tool:acp', value: blockKey }],
    observedAt: 100,
    observationSessionId: 'observer-1',
    finalized: true,
  };
}

describe('conversation order persistence', () => {
  let factory: IDBFactory;
  const databases: ReturnType<typeof createConversationOrderDatabase>[] = [];

  beforeEach(() => {
    factory = new IDBFactory();
    vi.stubGlobal('IDBKeyRange', IDBKeyRange);
  });

  afterEach(() => {
    for (const connection of databases) connection.close();
    databases.length = 0;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function database(options: Parameters<typeof createConversationOrderDatabase>[0] = {}) {
    const value = createConversationOrderDatabase({ factory, ...options });
    databases.push(value);
    return value;
  }

  async function lease(value: ReturnType<typeof database>, scopeKey = 'scope-a', ownerId = 'window-a') {
    const writer = await value.acquireWriter(scopeKey, ownerId);
    expect(writer).not.toBeNull();
    return writer as OrderWriterLease;
  }

  it('keeps a tool in its first position after updates and a database reopen', async () => {
    const value = database();
    const writer = await lease(value);
    await value.writeBatch('scope-a', 'conversation', [draft('tool-a'), draft('tool-b')], { lease: writer });
    await value.writeBatch('scope-a', 'conversation', [{ ...draft('tool-a'), finalized: false }], { lease: writer });
    value.close();

    const restored = await database().loadConversation('scope-a', 'conversation');
    expect(restored.entries.map((entry) => [entry.blockKey, entry.sequence])).toEqual([
      ['tool-a', 1],
      ['tool-b', 2],
    ]);
    expect(restored.entries[0].finalized).toBe(false);
    expect(restored.head?.nextSequence).toBe(3);
  });

  it('serializes concurrent batches without allocating two positions to the same block', async () => {
    const value = database();
    const writer = await lease(value);
    await Promise.all([
      value.writeBatch('scope-a', 'conversation', [draft('tool-a')], { lease: writer }),
      value.writeBatch('scope-a', 'conversation', [draft('tool-a'), draft('tool-b')], { lease: writer }),
    ]);

    const restored = await value.loadConversation('scope-a', 'conversation');
    expect(restored.entries.map((entry) => entry.sequence)).toEqual([1, 2]);
    expect(restored.head?.nextSequence).toBe(3);
  });

  it('rejects an expired writer after another window takes ownership', async () => {
    let timestamp = 100;
    const value = database({ now: () => timestamp });
    const original = await lease(value);
    expect(await value.acquireWriter('scope-a', 'window-b')).toBeNull();
    timestamp += 10001;
    const replacement = await lease(value, 'scope-a', 'window-b');
    const rejected = await value.writeBatch('scope-a', 'conversation', [draft('old')], { lease: original });
    const accepted = await value.writeBatch('scope-a', 'conversation', [draft('new')], { lease: replacement });
    expect(rejected.status).toBe('stale-lease');
    expect(accepted.status).toBe('committed');
  });

  it('preserves one-to-many typed aliases and restricts reads to the requested turns', async () => {
    const value = database();
    const writer = await lease(value);
    const first = { ...draft('segment-1'), aliases: [{ namespace: 'message:text', value: 'shared-id' }] };
    const second = { ...draft('segment-2'), aliases: first.aliases };
    await value.writeBatch('scope-a', 'conversation', [first, draft('other', 'turn-2'), second], { lease: writer });

    const aliases = await value.loadConversation('scope-a', 'conversation', { aliases: first.aliases });
    const otherTurn = await value.loadConversation('scope-a', 'conversation', { turnKeys: ['turn-2'] });
    expect(aliases.entries.map((entry) => entry.blockKey)).toEqual(['segment-1', 'segment-2']);
    expect(otherTurn.entries.map((entry) => entry.blockKey)).toEqual(['other']);
  });

  it('uses sequence-index order and reports when a bounded window has more entries', async () => {
    const value = database();
    const writer = await lease(value);
    await value.writeBatch('scope-a', 'conversation', [draft('z'), draft('a'), draft('m')], { lease: writer });

    const first = await value.loadConversation('scope-a', 'conversation', { limit: 1 });
    const next = await value.loadConversation('scope-a', 'conversation', { afterSequence: 1, limit: 1 });
    expect(first.entries.map((entry) => entry.blockKey)).toEqual(['z']);
    expect(next.entries.map((entry) => entry.blockKey)).toEqual(['a']);
    expect(first.hasMore && next.hasMore).toBe(true);
  });

  it('deduplicates alias reads and reuses rows already loaded through their turn', async () => {
    const value = database();
    const writer = await lease(value);
    await value.writeBatch('scope-a', 'conversation', [draft('a', 'turn-a'), draft('b', 'turn-b')], { lease: writer });
    const reads = vi.spyOn(IDBObjectStore.prototype, 'get');
    const aliases = vi.spyOn(IDBIndex.prototype, 'openCursor');
    const restored = await value.loadConversation('scope-a', 'conversation', {
      turnKeys: ['turn-a'],
      aliases: [
        { namespace: 'tool:acp', value: 'b' },
        { namespace: 'tool:acp', value: 'a' },
        { namespace: 'tool:acp', value: 'b' },
        { namespace: 'tool:acp', value: 'a' },
      ],
    });
    expect(restored.entries.map((entry) => entry.blockKey)).toEqual(['a', 'b']);
    expect({
      entryReads: reads.mock.contexts.filter((store) => store.name === 'entries').length,
      aliasQueries: aliases.mock.contexts.filter((index) => index.objectStore.name === 'aliases').length,
    }).toEqual({ entryReads: 1, aliasQueries: 2 });
    expect(restored.hasMore).toBe(false);
  });

  it('stops reading other turns and aliases after the global candidate window overflows', async () => {
    const value = database();
    const writer = await lease(value);
    await value.writeBatch(
      'scope-a',
      'conversation',
      [draft('a', 'turn-a'), draft('b', 'turn-a'), draft('c', 'turn-b')],
      { lease: writer }
    );
    const aliases = vi.spyOn(IDBIndex.prototype, 'openCursor');
    const restored = await value.loadConversation('scope-a', 'conversation', {
      turnKeys: ['turn-a', 'turn-b'],
      aliases: [{ namespace: 'tool:acp', value: 'c' }],
      limit: 1,
    });
    expect(restored.entries.map((entry) => entry.blockKey)).toEqual(['a']);
    expect(restored.hasMore).toBe(true);
    expect(aliases).not.toHaveBeenCalled();
  });

  it('bounds one-to-many alias materialization and preserves sequence sorting of the loaded candidates', async () => {
    const value = database();
    const writer = await lease(value);
    const shared = [{ namespace: 'message:text', value: 'shared' }];
    await value.writeBatch(
      'scope-a',
      'conversation',
      [
        { ...draft('z'), aliases: shared },
        { ...draft('a'), aliases: shared },
        { ...draft('b'), aliases: shared },
        draft('not-needed'),
      ],
      { lease: writer }
    );
    const reads = vi.spyOn(IDBObjectStore.prototype, 'get');
    const queries = vi.spyOn(IDBIndex.prototype, 'openCursor');
    const restored = await value.loadConversation('scope-a', 'conversation', {
      aliases: [...shared, { namespace: 'tool:acp', value: 'not-needed' }],
      limit: 1,
    });
    expect(restored.entries.map((entry) => entry.sequence)).toEqual([2]);
    expect(restored.hasMore).toBe(true);
    expect({
      entryReads: reads.mock.contexts.filter((store) => store.name === 'entries').length,
      aliasQueries: queries.mock.contexts.filter((index) => index.objectStore.name === 'aliases').length,
    }).toEqual({ entryReads: 2, aliasQueries: 1 });
  });

  it('applies sequence filters before counting alias candidates against the global limit', async () => {
    const value = database();
    const writer = await lease(value);
    const shared = [{ namespace: 'message:text', value: 'shared' }];
    await value.writeBatch(
      'scope-a',
      'conversation',
      [
        { ...draft('a'), aliases: shared },
        { ...draft('b'), aliases: shared },
      ],
      { lease: writer }
    );
    const restored = await value.loadConversation('scope-a', 'conversation', {
      aliases: shared,
      afterSequence: 1,
      limit: 1,
    });
    expect(restored.entries.map((entry) => entry.blockKey)).toEqual(['b']);
    expect(restored.hasMore).toBe(false);
  });

  it('deletes only the selected scope and permanently rejects late writes to its conversation', async () => {
    const value = database();
    const writerA = await lease(value);
    const writerB = await lease(value, 'scope-b');
    await value.writeBatch('scope-a', 'conversation', [draft('a')], { lease: writerA });
    await value.writeBatch('scope-b', 'conversation', [draft('b')], { lease: writerB });
    await value.deleteConversations('scope-a', ['conversation']);

    const rejected = await value.writeBatch('scope-a', 'conversation', [draft('late')], { lease: writerA });
    expect(rejected.status).toBe('deleted');
    expect((await value.loadConversation('scope-a', 'conversation')).deleted).toBe(true);
    expect((await value.loadConversation('scope-b', 'conversation')).entries.map((entry) => entry.blockKey)).toEqual([
      'b',
    ]);
  });

  it('keeps a deletion tombstone when deletion races a queued write', async () => {
    const value = database();
    const writer = await lease(value);
    await value.writeBatch('scope-a', 'conversation', [draft('a')], { lease: writer });
    await Promise.all([
      value.deleteConversations('scope-a', ['conversation']),
      value.writeBatch('scope-a', 'conversation', [draft('late')], { lease: writer }),
    ]);

    const restored = await value.loadConversation('scope-a', 'conversation');
    expect(restored.deleted).toBe(true);
    expect(restored.entries).toEqual([]);
  });

  it('aborts an oversized batch without losing its existing rows or advancing the sequence', async () => {
    const value = database({ scopeBudgetBytes: 2000 });
    const writer = await lease(value);
    await value.writeBatch('scope-a', 'conversation', [draft('saved')], { lease: writer });
    const tooLarge = { ...draft('new'), aliases: [{ namespace: 'message:text', value: 'x'.repeat(2000) }] };
    const rejected = await value.writeBatch('scope-a', 'conversation', [tooLarge], { lease: writer });
    const restored = await value.loadConversation('scope-a', 'conversation');
    expect(rejected.status).toBe('capacity');
    expect(restored.entries.map((entry) => entry.blockKey)).toEqual(['saved']);
    expect(restored.head?.nextSequence).toBe(2);
  });

  it('evicts idle conversations before active ones when a scope reaches its budget', async () => {
    let timestamp = 100;
    const original = database({ now: () => timestamp });
    const writer = await lease(original);
    await original.writeBatch('scope-a', 'idle', [draft('idle')], { lease: writer, active: false });
    timestamp++;
    await original.writeBatch('scope-a', 'active', [draft('active')], { lease: writer, active: true });
    const first = await original.loadConversation('scope-a', 'idle');
    const second = await original.loadConversation('scope-a', 'active');
    original.close();
    const constrained = database({
      now: () => timestamp,
      scopeBudgetBytes: first.head!.estimatedBytes + second.head!.estimatedBytes + 100,
    });
    const renewed = await lease(constrained);
    const result = await constrained.writeBatch('scope-a', 'new', [draft('new')], { lease: renewed, active: true });
    expect(result.status).toBe('committed');
    expect((await constrained.loadConversation('scope-a', 'idle')).head).toBeUndefined();
    expect((await constrained.loadConversation('scope-a', 'active')).entries.map((entry) => entry.blockKey)).toEqual([
      'active',
    ]);
  });

  it('does not allow a late digest to overwrite a newer text revision', async () => {
    const value = database();
    const writer = await lease(value);
    const current: OrderEntryDraft = {
      ...draft('text'),
      kind: 'text',
      textManifest: {
        segmentOrdinal: 0,
        contentRevision: 2,
        lengthUtf16: 3,
        digest: 'current',
        digestVersion: 1,
        boundaryReason: 'turnEnd',
        finalized: true,
      },
    };
    await value.writeBatch('scope-a', 'conversation', [current], { lease: writer });
    await value.writeBatch(
      'scope-a',
      'conversation',
      [{ ...current, textManifest: { ...current.textManifest!, contentRevision: 1, digest: 'stale' } }],
      { lease: writer }
    );
    expect((await value.loadConversation('scope-a', 'conversation')).entries[0].textManifest?.digest).toBe('current');
  });

  it('uses an origin budget across scopes while retaining deletion tombstones', async () => {
    const original = database();
    const writerA = await lease(original);
    const writerB = await lease(original, 'scope-b');
    await original.writeBatch('scope-a', 'idle', [draft('idle')], { lease: writerA, active: false });
    await original.writeBatch('scope-b', 'active', [draft('active')], { lease: writerB, active: true });
    await original.deleteConversations('scope-a', ['deleted']);
    const first = await original.loadConversation('scope-a', 'idle');
    const second = await original.loadConversation('scope-b', 'active');
    original.close();

    const constrained = database({ originBudgetBytes: first.head!.estimatedBytes + second.head!.estimatedBytes + 400 });
    const writer = await lease(constrained, 'scope-b');
    const result = await constrained.writeBatch('scope-b', 'new', [draft('new')], { lease: writer, active: true });
    expect(result.status).toBe('committed');
    expect((await constrained.loadConversation('scope-a', 'idle')).head).toBeUndefined();
    expect((await constrained.loadConversation('scope-a', 'deleted')).deleted).toBe(true);
  });

  it('refuses new persistence when only active conversations can be evicted', async () => {
    const original = database();
    const writer = await lease(original);
    await original.writeBatch('scope-a', 'running', [draft('running')], { lease: writer, active: true });
    const existing = await original.loadConversation('scope-a', 'running');
    original.close();
    const constrained = database({ scopeBudgetBytes: existing.head!.estimatedBytes + 100 });
    const renewed = await lease(constrained);
    const result = await constrained.writeBatch('scope-a', 'new', [draft('new')], { lease: renewed });
    expect(result.status).toBe('capacity');
    expect((await constrained.loadConversation('scope-a', 'running')).entries.map((entry) => entry.blockKey)).toEqual([
      'running',
    ]);
    expect((await constrained.loadConversation('scope-a', 'new')).head).toBeUndefined();
  });

  it('does not report a durable write as failed when a change subscriber throws', async () => {
    const value = database({
      onChange: () => {
        throw new Error('detached subscriber');
      },
    });
    const writer = await lease(value);
    const result = await value.writeBatch('scope-a', 'conversation', [draft('saved')], { lease: writer });
    expect(result.status).toBe('committed');
    expect((await value.loadConversation('scope-a', 'conversation')).entries.map((entry) => entry.blockKey)).toEqual([
      'saved',
    ]);
  });

  it('retains a recently accessed conversation before an older unvisited one during LRU eviction', async () => {
    let timestamp = 100;
    const changes = vi.fn();
    const original = database({ now: () => timestamp, onChange: changes });
    const writer = await lease(original);
    await original.writeBatch('scope-a', 'visited', [draft('visited')], { lease: writer, active: false });
    timestamp++;
    await original.writeBatch('scope-a', 'unvisited', [draft('unvisited')], { lease: writer, active: false });
    const visited = await original.loadConversation('scope-a', 'visited');
    const unvisited = await original.loadConversation('scope-a', 'unvisited');
    timestamp++;
    changes.mockClear();
    await original.touchConversation('scope-a', 'visited');
    expect(changes).not.toHaveBeenCalled();
    original.close();

    const constrained = database({
      now: () => timestamp,
      scopeBudgetBytes: visited.head!.estimatedBytes + unvisited.head!.estimatedBytes + 100,
    });
    const renewed = await lease(constrained);
    await constrained.writeBatch('scope-a', 'new', [draft('new')], { lease: renewed });
    expect((await constrained.loadConversation('scope-a', 'visited')).head?.revision).toBe(visited.head!.revision);
    expect((await constrained.loadConversation('scope-a', 'unvisited')).head).toBeUndefined();
  });

  it('never recreates a missing or permanently deleted conversation when touching its access time', async () => {
    const value = database();
    const writer = await lease(value);
    await value.writeBatch('scope-a', 'deleted', [draft('deleted')], { lease: writer });
    await value.deleteConversations('scope-a', ['deleted']);
    await value.touchConversation('scope-a', 'deleted');
    await value.touchConversation('scope-a', 'missing');

    const removed = await value.loadConversation('scope-a', 'deleted');
    expect(removed.deleted).toBe(true);
    expect(removed.head).toBeUndefined();
    expect((await value.loadConversation('scope-a', 'missing')).head).toBeUndefined();
  });

  it('degrades safely when IndexedDB cannot be opened', async () => {
    const unavailable = database({
      factory: {
        open: () => {
          throw new Error('storage disabled');
        },
      } as unknown as IDBFactory,
    });
    expect(await unavailable.acquireWriter('scope-a', 'window-a')).toBeNull();
    expect(await unavailable.loadConversation('scope-a', 'conversation')).toEqual({
      entries: [],
      deleted: false,
      hasMore: false,
    });
    expect(await unavailable.deleteConversations('scope-a', ['conversation'])).toBe(false);
  });
});
