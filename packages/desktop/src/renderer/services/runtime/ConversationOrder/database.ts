/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  OrderAlias,
  OrderConversationHead,
  OrderDatabaseChange,
  OrderEntry,
  OrderEntryDraft,
  OrderReadWindow,
  OrderWindow,
  OrderWriteOptions,
  OrderWriteResult,
  OrderWriterLease,
} from './types';

type ScopeMeta = {
  scopeKey: string;
  estimatedBytes: number;
  tombstoneBytes?: number;
  leaseVersion: number;
  lease?: OrderWriterLease;
};
type AliasRecord = OrderAlias & { scopeKey: string; conversationId: string; blockKey: string };
type Tombstone = { scopeKey: string; conversationId: string; generation: number; deletedAt: number };

type DatabaseOptions = {
  factory?: IDBFactory;
  databaseName?: string;
  now?: () => number;
  scopeBudgetBytes?: number;
  originBudgetBytes?: number;
  onChange?: (change: OrderDatabaseChange) => void;
};

const STORES = ['scopeMeta', 'conversationHeads', 'entries', 'aliases', 'tombstones'];
const EMPTY_WINDOW: OrderWindow = { entries: [], deleted: false, hasMore: false };
const MIB = 1024 * 1024;

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

async function transactionResult<T>(
  database: IDBDatabase,
  mode: IDBTransactionMode,
  operation: (transaction: IDBTransaction) => Promise<T>
): Promise<T> {
  const transaction = database.transaction(STORES, mode);
  const completed = new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted'));
    transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB transaction failed'));
  });
  // A failed request can abort the transaction before the operation unwinds.
  void completed.catch((): void => undefined);
  try {
    const result = await operation(transaction);
    await completed;
    return result;
  } catch (error) {
    try {
      transaction.abort();
    } catch {
      // The request may already have aborted its transaction.
    }
    await completed.catch((): void => undefined);
    throw error;
  }
}

function estimatedEntryBytes(entry: OrderEntry): number {
  // Include duplicated keys and alias-index payloads; physical page usage varies.
  return JSON.stringify(entry).length * 2 + JSON.stringify(entry.aliases).length * 4 + 160;
}

async function deleteConversationRows(
  transaction: IDBTransaction,
  scopeKey: string,
  conversationId: string
): Promise<void> {
  for (const storeName of ['entries', 'aliases']) {
    const request = transaction.objectStore(storeName).index('byConversation').openCursor([scopeKey, conversationId]);
    await new Promise<void>((resolve, reject) => {
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) {
          resolve();
          return;
        }
        cursor.delete();
        cursor.continue();
      };
    });
  }
  transaction.objectStore('conversationHeads').delete([scopeKey, conversationId]);
}

function mergeAliases(previous: readonly OrderAlias[], next: readonly OrderAlias[]): OrderAlias[] {
  const aliases = new Map<string, OrderAlias>();
  for (const alias of [...previous, ...next]) {
    if (alias.namespace && alias.value) aliases.set(JSON.stringify([alias.namespace, alias.value]), alias);
  }
  return [...aliases.values()];
}

/** Persist display-order metadata without depending on Electron or message bodies. */
export function createConversationOrderDatabase(options: DatabaseOptions = {}) {
  let factory = options.factory;
  try {
    factory ??= globalThis.indexedDB;
  } catch {
    // Some sandboxed browser contexts deny even access to the storage factory.
  }
  const now = options.now ?? Date.now;
  const scopeBudget = options.scopeBudgetBytes ?? 64 * MIB;
  const originBudget = options.originBudgetBytes ?? 128 * MIB;
  let connection: Promise<IDBDatabase | null> | undefined;
  let closed = false;

  const notify = (change: OrderDatabaseChange): void => {
    try {
      options.onChange?.(change);
    } catch {
      // Subscriber failures cannot change the outcome of an already committed transaction.
    }
  };

  const open = (): Promise<IDBDatabase | null> => {
    if (closed || !factory) return Promise.resolve(null);
    if (connection) return connection;
    connection = new Promise((resolve) => {
      let settled = false;
      const finish = (database: IDBDatabase | null) => {
        if (settled) {
          database?.close();
          return;
        }
        settled = true;
        resolve(database);
      };
      try {
        const request = factory.open(options.databaseName ?? 'aionui-conversation-order', 1);
        request.onupgradeneeded = () => {
          const database = request.result;
          database.createObjectStore('scopeMeta', { keyPath: 'scopeKey' });
          const heads = database.createObjectStore('conversationHeads', { keyPath: ['scopeKey', 'conversationId'] });
          heads.createIndex('byScopeAccess', ['scopeKey', 'accessedAt']);
          heads.createIndex('byScope', 'scopeKey');
          const entries = database.createObjectStore('entries', {
            keyPath: ['scopeKey', 'conversationId', 'blockKey'],
          });
          entries.createIndex('byConversation', ['scopeKey', 'conversationId']);
          entries.createIndex('bySequence', ['scopeKey', 'conversationId', 'sequence']);
          entries.createIndex('byTurn', ['scopeKey', 'conversationId', 'turnKey', 'sequence']);
          const aliases = database.createObjectStore('aliases', {
            keyPath: ['scopeKey', 'conversationId', 'namespace', 'value', 'blockKey'],
          });
          aliases.createIndex('byConversation', ['scopeKey', 'conversationId']);
          aliases.createIndex('byAlias', ['scopeKey', 'conversationId', 'namespace', 'value']);
          database.createObjectStore('tombstones', { keyPath: ['scopeKey', 'conversationId'] });
        };
        request.onerror = () => finish(null);
        request.onblocked = () => finish(null);
        request.onsuccess = () => {
          const database = request.result;
          database.onversionchange = () => {
            database.close();
            connection = undefined;
          };
          if (closed) {
            database.close();
            finish(null);
          } else {
            finish(database);
          }
        };
      } catch {
        finish(null);
      }
    });
    return connection.then((database) => {
      if (!database) connection = undefined;
      return database;
    });
  };

  return {
    /** Acquire or renew a scope's writer lease in one atomic transaction. */
    async acquireWriter(scopeKey: string, ownerId: string, ttlMs = 10000): Promise<OrderWriterLease | null> {
      if (!scopeKey || !ownerId) return null;
      const database = await open();
      if (!database) return null;
      try {
        return await transactionResult(database, 'readwrite', async (transaction) => {
          const store = transaction.objectStore('scopeMeta');
          const previous = await requestResult<ScopeMeta | undefined>(store.get(scopeKey));
          const timestamp = now();
          if (previous?.lease && previous.lease.ownerId !== ownerId && previous.lease.expiresAt > timestamp)
            return null;
          const lease: OrderWriterLease = {
            scopeKey,
            ownerId,
            fence:
              previous?.lease?.ownerId === ownerId && previous.lease.expiresAt > timestamp
                ? previous.lease.fence
                : (previous?.leaseVersion ?? 0) + 1,
            expiresAt: timestamp + Math.max(1000, ttlMs),
          };
          store.put({
            ...previous,
            scopeKey,
            estimatedBytes: previous?.estimatedBytes ?? 0,
            leaseVersion: lease.fence,
            lease,
          });
          return lease;
        });
      } catch {
        return null;
      }
    },

    /** Release only the matching generation of a writer lease. */
    async releaseWriter(lease: OrderWriterLease): Promise<void> {
      const database = await open();
      if (!database) return;
      try {
        await transactionResult(database, 'readwrite', async (transaction) => {
          const store = transaction.objectStore('scopeMeta');
          const previous = await requestResult<ScopeMeta | undefined>(store.get(lease.scopeKey));
          if (previous?.lease?.ownerId !== lease.ownerId || previous.lease.fence !== lease.fence) return;
          const { lease: _lease, ...released } = previous;
          store.put(released);
        });
      } catch {
        // A lease expires independently when storage is unavailable.
      }
    },

    /** Atomically assign new sequence numbers and preserve existing block positions. */
    async writeBatch(
      scopeKey: string,
      conversationId: string,
      drafts: readonly OrderEntryDraft[],
      writeOptions: OrderWriteOptions
    ): Promise<OrderWriteResult> {
      const database = await open();
      if (!database || !scopeKey || !conversationId) return { status: 'unavailable' };
      const changes: OrderDatabaseChange[] = [];
      try {
        const result = await transactionResult<OrderWriteResult>(database, 'readwrite', async (transaction) => {
          const tombstone = await requestResult<Tombstone | undefined>(
            transaction.objectStore('tombstones').get([scopeKey, conversationId])
          );
          if (tombstone) return { status: 'deleted' };
          const scopes = transaction.objectStore('scopeMeta');
          const meta = await requestResult<ScopeMeta | undefined>(scopes.get(scopeKey));
          const lease = writeOptions.lease;
          if (
            lease.scopeKey !== scopeKey ||
            meta?.lease?.ownerId !== lease.ownerId ||
            meta.lease.fence !== lease.fence ||
            meta.lease.expiresAt <= now()
          )
            return { status: 'stale-lease' };
          const heads = transaction.objectStore('conversationHeads');
          const previousHead = await requestResult<OrderConversationHead | undefined>(
            heads.get([scopeKey, conversationId])
          );
          const head: OrderConversationHead = previousHead
            ? { ...previousHead }
            : {
                scopeKey,
                conversationId,
                nextSequence: 1,
                generation: 1,
                revision: 0,
                accessedAt: now(),
                estimatedBytes: 0,
                active: false,
                coverage: 'partial',
              };
          if (writeOptions.generation !== undefined && writeOptions.generation !== head.generation)
            return { status: 'stale-generation' };
          const entriesStore = transaction.objectStore('entries');
          const committed = new Map<string, OrderEntry>();
          let deltaBytes = 0;
          for (const draft of drafts) {
            if (!draft.blockKey || !draft.turnKey) continue;
            const previous =
              committed.get(draft.blockKey) ??
              (await requestResult<OrderEntry | undefined>(
                entriesStore.get([scopeKey, conversationId, draft.blockKey])
              ));
            // An asynchronous digest of an old body must not replace a newer manifest.
            if (
              previous?.textManifest &&
              draft.textManifest &&
              previous.textManifest.contentRevision > draft.textManifest.contentRevision
            )
              continue;
            const entry: OrderEntry = {
              ...draft,
              scopeKey,
              conversationId,
              sequence: previous?.sequence ?? head.nextSequence++,
              generation: head.generation,
              aliases: mergeAliases(previous?.aliases ?? [], draft.aliases),
            };
            if (previous) deltaBytes -= estimatedEntryBytes(previous);
            deltaBytes += estimatedEntryBytes(entry);
            committed.set(entry.blockKey, entry);
            // Queue the write before awaiting the next request, keeping duplicate keys visible.
            entriesStore.put(entry);
            for (const alias of entry.aliases) {
              transaction.objectStore('aliases').put({ ...alias, scopeKey, conversationId, blockKey: entry.blockKey });
            }
          }

          const nextScopeBytes = (meta.estimatedBytes ?? 0) + deltaBytes;
          // Capacity cleanup scans heads only when needed; it never scans every entry.
          if (nextScopeBytes > scopeBudget) {
            const candidates = await requestResult<OrderConversationHead[]>(heads.index('byScope').getAll(scopeKey));
            candidates.sort((left, right) => left.accessedAt - right.accessedAt);
            let remaining = nextScopeBytes;
            for (const candidate of candidates) {
              if (remaining <= scopeBudget) break;
              if (candidate.active || candidate.conversationId === conversationId) continue;
              await deleteConversationRows(transaction, scopeKey, candidate.conversationId);
              remaining -= candidate.estimatedBytes;
              changes.push({
                scopeKey,
                conversationId: candidate.conversationId,
                revision: candidate.revision + 1,
                type: 'evicted',
              });
            }
            if (remaining > scopeBudget) throw new DOMException('Order metadata budget exceeded', 'QuotaExceededError');
            meta.estimatedBytes = remaining;
          } else {
            meta.estimatedBytes = nextScopeBytes;
          }

          // Origin budget is a soft sum of per-scope payload estimates, not disk usage.
          const allScopes = await requestResult<ScopeMeta[]>(scopes.getAll());
          let originBytes = allScopes.reduce(
            (total, scope) => total + (scope.scopeKey === scopeKey ? meta.estimatedBytes : scope.estimatedBytes),
            0
          );
          if (originBytes > originBudget) {
            const candidates = await requestResult<OrderConversationHead[]>(heads.getAll());
            candidates.sort((left, right) => left.accessedAt - right.accessedAt);
            const scopeCounters = new Map(allScopes.map((scope) => [scope.scopeKey, scope]));
            scopeCounters.set(scopeKey, meta);
            for (const candidate of candidates) {
              if (originBytes <= originBudget) break;
              if (candidate.active || (candidate.scopeKey === scopeKey && candidate.conversationId === conversationId))
                continue;
              // Entries already evicted by the scope budget are absent now.
              if (!(await requestResult(heads.get([candidate.scopeKey, candidate.conversationId])))) continue;
              await deleteConversationRows(transaction, candidate.scopeKey, candidate.conversationId);
              originBytes -= candidate.estimatedBytes;
              const scope = scopeCounters.get(candidate.scopeKey);
              if (scope) scope.estimatedBytes = Math.max(0, scope.estimatedBytes - candidate.estimatedBytes);
              changes.push({
                scopeKey: candidate.scopeKey,
                conversationId: candidate.conversationId,
                revision: candidate.revision + 1,
                type: 'evicted',
              });
            }
            if (originBytes > originBudget)
              throw new DOMException('Order metadata budget exceeded', 'QuotaExceededError');
            for (const scope of scopeCounters.values()) scopes.put(scope);
          }

          head.estimatedBytes = Math.max(0, head.estimatedBytes + deltaBytes);
          head.accessedAt = now();
          head.revision++;
          head.active = writeOptions.active ?? head.active;
          head.coverage = writeOptions.coverage ?? head.coverage;
          heads.put(head);
          scopes.put(meta);
          changes.push({ scopeKey, conversationId, revision: head.revision, type: 'updated' });
          return { status: 'committed', entries: [...committed.values()], head };
        });
        for (const change of changes) notify(change);
        return result;
      } catch (error) {
        return {
          status: error instanceof DOMException && error.name === 'QuotaExceededError' ? 'capacity' : 'unavailable',
        };
      }
    },

    /** Read only the requested turns, aliases or sequence window, with bounded results. */
    async loadConversation(
      scopeKey: string,
      conversationId: string,
      window: OrderReadWindow = {}
    ): Promise<OrderWindow> {
      const database = await open();
      if (!database) return EMPTY_WINDOW;
      try {
        return await transactionResult(database, 'readonly', async (transaction) => {
          const tombstone = await requestResult<Tombstone | undefined>(
            transaction.objectStore('tombstones').get([scopeKey, conversationId])
          );
          if (tombstone) return { ...EMPTY_WINDOW, deleted: true };
          const head = await requestResult<OrderConversationHead | undefined>(
            transaction.objectStore('conversationHeads').get([scopeKey, conversationId])
          );
          if (!head) return EMPTY_WINDOW;
          const store = transaction.objectStore('entries');
          const candidates = new Map<string, OrderEntry>();
          const limit = Math.min(5000, Math.max(0, window.limit ?? 1000));
          if (limit === 0) return { head, entries: [], deleted: false, hasMore: head.nextSequence > 1 };
          if (window.turnKeys || window.aliases) {
            for (const turnKey of new Set(window.turnKeys)) {
              if (candidates.size > limit) break;
              const range = IDBKeyRange.bound(
                [scopeKey, conversationId, turnKey, window.afterSequence ?? 0],
                [scopeKey, conversationId, turnKey, window.beforeSequence ?? Number.MAX_SAFE_INTEGER],
                true,
                true
              );
              const entries = await requestResult<OrderEntry[]>(
                store.index('byTurn').getAll(range, limit + 1 - candidates.size)
              );
              for (const entry of entries) candidates.set(entry.blockKey, entry);
            }
            for (const alias of mergeAliases([], window.aliases ?? [])) {
              if (candidates.size > limit) break;
              const request = transaction
                .objectStore('aliases')
                .index('byAlias')
                .openCursor([scopeKey, conversationId, alias.namespace, alias.value]);
              await new Promise<void>((resolve, reject) => {
                request.onerror = () => reject(request.error);
                request.onsuccess = () => {
                  const cursor = request.result;
                  if (!cursor || candidates.size > limit) {
                    resolve();
                    return;
                  }
                  const binding = cursor.value as AliasRecord;
                  if (candidates.has(binding.blockKey)) {
                    cursor.continue();
                    return;
                  }
                  const entryRequest = store.get([scopeKey, conversationId, binding.blockKey]);
                  entryRequest.onerror = () => reject(entryRequest.error);
                  entryRequest.onsuccess = () => {
                    const entry = entryRequest.result as OrderEntry | undefined;
                    if (
                      entry &&
                      (window.afterSequence === undefined || entry.sequence > window.afterSequence) &&
                      (window.beforeSequence === undefined || entry.sequence < window.beforeSequence)
                    )
                      candidates.set(entry.blockKey, entry);
                    if (candidates.size > limit) {
                      // The truncated OR union is partial; stop fetching additional rows or aliases.
                      resolve();
                    } else {
                      cursor.continue();
                    }
                  };
                };
              });
            }
          } else {
            const range = IDBKeyRange.bound(
              [scopeKey, conversationId, window.afterSequence ?? 0],
              [scopeKey, conversationId, window.beforeSequence ?? Number.MAX_SAFE_INTEGER],
              true,
              true
            );
            const entries = await requestResult<OrderEntry[]>(store.index('bySequence').getAll(range, limit + 1));
            for (const entry of entries) candidates.set(entry.blockKey, entry);
          }
          const sorted = [...candidates.values()]
            .filter(
              (entry) =>
                (window.afterSequence === undefined || entry.sequence > window.afterSequence) &&
                (window.beforeSequence === undefined || entry.sequence < window.beforeSequence)
            )
            .toSorted((left, right) => left.sequence - right.sequence);
          return { head, entries: sorted.slice(0, limit), deleted: false, hasMore: sorted.length > limit };
        });
      } catch {
        return EMPTY_WINDOW;
      }
    },

    /** Update LRU access time without invalidating message projections or recreating missing records. */
    async touchConversation(scopeKey: string, conversationId: string): Promise<void> {
      if (!scopeKey || !conversationId) return;
      const database = await open();
      if (!database) return;
      try {
        await transactionResult(database, 'readwrite', async (transaction) => {
          const heads = transaction.objectStore('conversationHeads');
          const head = await requestResult<OrderConversationHead | undefined>(heads.get([scopeKey, conversationId]));
          if (head) heads.put({ ...head, accessedAt: now() });
        });
      } catch {
        // Access accounting is best-effort and must not affect history reads.
      }
    },

    /** Tombstone permanent deletions before removing rows, preventing late writes from resurrecting them. */
    async deleteConversations(scopeKey: string, conversationIds: readonly string[]): Promise<boolean> {
      const ids = [...new Set(conversationIds.filter(Boolean))];
      if (!scopeKey || ids.length === 0) return true;
      const database = await open();
      if (!database) return false;
      try {
        await transactionResult(database, 'readwrite', async (transaction) => {
          const scopes = transaction.objectStore('scopeMeta');
          const meta = (await requestResult<ScopeMeta | undefined>(scopes.get(scopeKey))) ?? {
            scopeKey,
            estimatedBytes: 0,
            tombstoneBytes: 0,
            leaseVersion: 0,
          };
          for (const conversationId of ids) {
            const head = await requestResult<OrderConversationHead | undefined>(
              transaction.objectStore('conversationHeads').get([scopeKey, conversationId])
            );
            const previous = await requestResult<Tombstone | undefined>(
              transaction.objectStore('tombstones').get([scopeKey, conversationId])
            );
            const tombstone: Tombstone = {
              scopeKey,
              conversationId,
              generation: previous?.generation ?? (head?.generation ?? 0) + 1,
              deletedAt: previous?.deletedAt ?? now(),
            };
            transaction.objectStore('tombstones').put(tombstone);
            await deleteConversationRows(transaction, scopeKey, conversationId);
            const tombstoneBytes = previous ? 0 : JSON.stringify(tombstone).length * 2;
            meta.estimatedBytes = Math.max(0, meta.estimatedBytes - (head?.estimatedBytes ?? 0)) + tombstoneBytes;
            meta.tombstoneBytes = (meta.tombstoneBytes ?? 0) + tombstoneBytes;
          }
          scopes.put(meta);
        });
        for (const conversationId of ids) notify({ scopeKey, conversationId, revision: 0, type: 'deleted' });
        return true;
      } catch {
        return false;
      }
    },

    close(): void {
      closed = true;
      void connection?.then((database) => database?.close());
      connection = undefined;
    },
  };
}
