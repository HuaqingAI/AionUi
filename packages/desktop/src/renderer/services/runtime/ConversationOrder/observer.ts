/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type { IConversationTurnCompletedEvent, IResponseMessage } from '@/common/adapter/ipcBridge';
import { mergeTextMessageContent, transformMessage, type TMessage } from '@/common/chat/chatLib';
import type { createConversationOrderDatabase } from './database';
import { digestOrderText, getOrderMessageAliases, isContiguousStreamingBlock } from './identity';
import type { OrderAlias, OrderEntryDraft, OrderWriterLease, TextSegmentManifest } from './types';

type OrderDatabase = ReturnType<typeof createConversationOrderDatabase>;
type ObservedMessage = {
  type: string;
  msg_id?: string;
  turnId?: string;
  aliases: OrderAlias[];
  position?: string;
  text?: string;
  replace?: boolean;
  done?: boolean;
  complete?: boolean;
};
type OrderAction =
  | { type: 'message'; message: ObservedMessage }
  | { type: 'accepted'; turnId: string; msgId?: string }
  | { type: 'start'; turnId: string }
  | { type: 'end'; turnId?: string; phase: 'completed' | 'cancelled' | 'error' }
  | { type: 'gap' };
type TextState = { value: string; revision: number; ordinal: number };
type ConversationObservation = {
  id: string;
  epoch: number;
  entries: Map<string, OrderEntryDraft>;
  aliases: Map<string, Set<string>>;
  segmentCounts: Map<string, number>;
  dirty: Set<string>;
  texts: Map<string, TextState>;
  queue: OrderAction[];
  queuedBytes: number;
  draining: boolean;
  ready: boolean;
  lastBlockKey?: string;
  pendingUserBlockKey?: string;
  lastGapBlockKey?: string;
  gapAfterBlockKey?: string;
  turnId?: string;
  generation?: number;
  activeTurns: Set<string>;
  partialTurns: Set<string>;
  paused: boolean;
  failures: number;
  touchedAt: number;
};

const MAX_MEMORY_BYTES = 8 * 1024 * 1024;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Capture only display structure; never retain command or tool-output payloads. */
export class ConversationOrderObserver {
  private scope: string | null = null;
  private epoch = 0;
  private serial = 0;
  private readonly owner = `observer-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  private sessionId = this.owner;
  private lease: OrderWriterLease | null = null;
  private ready: Promise<void> = Promise.resolve();
  private heartbeat?: ReturnType<typeof setInterval>;
  private flushTimer?: ReturnType<typeof setTimeout>;
  private flushing?: Promise<void>;
  private readonly conversations = new Map<string, ConversationObservation>();
  private readonly digestTasks = new Set<Promise<void>>();
  private readonly drainTasks = new Set<Promise<void>>();
  private digestBytes = 0;
  private readonly deleted = new Set<string>();

  constructor(
    private readonly database: OrderDatabase,
    private readonly options: {
      now?: () => number;
      digest?: typeof digestOrderText;
      onChange?: () => void;
    } = {}
  ) {}

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  /** A scope switch invalidates queued work before another account is observed. */
  setScope(scope: string | null): void {
    const oldLease = this.lease;
    const previousReady = this.ready;
    this.epoch++;
    this.scope = scope;
    this.sessionId = `${this.owner}-${this.epoch}`;
    this.lease = null;
    this.conversations.clear();
    this.deleted.clear();
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    const epoch = this.epoch;
    this.ready = (async () => {
      await previousReady;
      if (oldLease) await this.database.releaseWriter(oldLease);
      if (scope && epoch === this.epoch) await this.renewLease(scope, epoch);
    })();
    if (!scope) return;
    this.heartbeat = setInterval(() => void this.renewLease(scope, epoch), 3000);
  }

  private async renewLease(scope: string, epoch: number): Promise<void> {
    const lease = await this.database.acquireWriter(scope, `${this.owner}-${epoch}`);
    if (epoch !== this.epoch) {
      if (lease) await this.database.releaseWriter(lease);
      return;
    }
    const changedWriter = this.lease && (!lease || lease.fence !== this.lease.fence);
    if (changedWriter) {
      for (const state of this.conversations.values()) {
        state.dirty.clear();
        state.texts.clear();
        this.addGap(state);
      }
    }
    this.lease = lease;
    if (lease) {
      for (const state of this.conversations.values()) {
        if (state.dirty.size) this.scheduleFlush();
      }
    }
  }

  private enqueue(conversationId: string, action: OrderAction): void {
    if (!this.scope || !conversationId || this.deleted.has(conversationId)) return;
    let state = this.conversations.get(conversationId);
    if (!state) {
      if (this.memoryBytes() >= MAX_MEMORY_BYTES) {
        this.reclaimMemory();
        if (this.memoryBytes() >= MAX_MEMORY_BYTES) return;
      }
      state = {
        id: conversationId,
        epoch: this.epoch,
        entries: new Map(),
        aliases: new Map(),
        segmentCounts: new Map(),
        dirty: new Set(),
        texts: new Map(),
        queue: [],
        queuedBytes: 0,
        draining: false,
        ready: false,
        activeTurns: new Set(),
        partialTurns: new Set(),
        paused: false,
        failures: 0,
        touchedAt: this.now(),
      };
      this.conversations.set(conversationId, state);
    }
    if (state.paused && action.type !== 'start' && action.type !== 'accepted') return;
    const bytes = action.type === 'message' ? (action.message.text?.length ?? 0) * 2 + 512 : 256;
    if (this.memoryBytes() + bytes > MAX_MEMORY_BYTES) {
      this.reclaimMemory();
      if (this.memoryBytes() + bytes > MAX_MEMORY_BYTES) {
        state.queue = [];
        state.queuedBytes = 0;
        state.texts.clear();
        state.paused = true;
        this.addGap(state);
        this.scheduleFlush();
        return;
      }
    }
    state.queue.push(action);
    state.queuedBytes += bytes;
    state.touchedAt = this.now();
    if (!state.draining) {
      const task = this.drain(state);
      this.drainTasks.add(task);
      void task.finally(() => this.drainTasks.delete(task));
    }
  }

  private memoryBytes(): number {
    let bytes = this.digestBytes;
    for (const state of this.conversations.values()) {
      bytes += state.queuedBytes + state.entries.size * 768;
      for (const text of state.texts.values()) bytes += text.value.length * 2;
    }
    return bytes;
  }

  private reclaimMemory(): void {
    const inactive = [...this.conversations.values()]
      .filter((state) => !state.activeTurns.size && !state.dirty.size && !state.queue.length)
      .toSorted((left, right) => left.touchedAt - right.touchedAt);
    for (const state of inactive) {
      if (this.memoryBytes() < MAX_MEMORY_BYTES / 2) break;
      this.conversations.delete(state.id);
    }
  }

  private async drain(state: ConversationObservation): Promise<void> {
    if (state.draining) return;
    state.draining = true;
    try {
      await this.ready;
      if (!this.scope || state.epoch !== this.epoch || this.deleted.has(state.id)) return;
      if (!this.lease) {
        state.queue = [];
        state.queuedBytes = 0;
        return;
      }
      if (!state.ready) {
        const firstMessage = state.queue.find((action) => action.type === 'message');
        const firstTurn = state.queue.find((action) => action.type === 'start' || action.type === 'accepted');
        const turnId =
          firstTurn?.type === 'start' || firstTurn?.type === 'accepted'
            ? firstTurn.turnId
            : firstMessage?.type === 'message'
              ? firstMessage.message.turnId
              : undefined;
        const window = await this.database.loadConversation(this.scope, state.id, {
          turnKeys: turnId ? [turnId] : undefined,
          aliases: firstMessage?.type === 'message' ? firstMessage.message.aliases : undefined,
          limit: 1000,
        });
        if (state.epoch !== this.epoch || this.deleted.has(state.id)) return;
        if (window.deleted) {
          this.deleted.add(state.id);
          this.conversations.delete(state.id);
          return;
        }
        state.generation = window.head?.generation;
        state.turnId = turnId;
        for (const entry of window.entries) {
          this.rememberEntry(state, entry);
          if (entry.boundary?.phase === 'start') state.activeTurns.add(entry.turnKey);
          else if (entry.kind === 'turnBoundary' && entry.boundary) state.activeTurns.delete(entry.turnKey);
        }
        state.ready = true;
        if (window.hasMore || window.head?.active) this.addGap(state);
      }
      while (state.queue.length && state.epoch === this.epoch && !this.deleted.has(state.id)) {
        const action = state.queue.shift();
        if (!action) break;
        state.queuedBytes = Math.max(
          0,
          state.queuedBytes - (action.type === 'message' ? (action.message.text?.length ?? 0) * 2 + 512 : 256)
        );
        if (action.type === 'message') {
          // Queue order is the evidence being persisted; these operations are dependent.
          // eslint-disable-next-line no-await-in-loop
          await this.observeMessage(state, action.message);
        } else if (action.type === 'accepted') {
          this.bindAccepted(state, action.turnId, action.msgId);
        } else if (action.type === 'start') {
          this.beginTurn(state, action.turnId);
        } else if (action.type === 'end') {
          this.endTurn(state, action.turnId ?? state.turnId, action.phase);
        } else {
          this.addGap(state);
        }
      }
      if (state.dirty.size) this.scheduleFlush();
    } catch {
      this.addGap(state);
      state.queue = [];
      state.queuedBytes = 0;
    } finally {
      state.draining = false;
    }
  }

  private markDirty(state: ConversationObservation, entry: OrderEntryDraft): void {
    this.rememberEntry(state, entry);
    state.dirty.add(entry.blockKey);
  }

  private rememberEntry(state: ConversationObservation, entry: OrderEntryDraft): void {
    state.entries.set(entry.blockKey, entry);
    for (const alias of entry.aliases) {
      const key = JSON.stringify([alias.namespace, alias.value]);
      const blocks = state.aliases.get(key) ?? new Set<string>();
      blocks.add(entry.blockKey);
      state.aliases.set(key, blocks);
    }
    const messageId = entry.aliases.find((alias) => alias.namespace.startsWith('msg:'))?.value;
    if (entry.textManifest && messageId) {
      const key = JSON.stringify([entry.turnKey, entry.messageType, messageId]);
      state.segmentCounts.set(key, Math.max(state.segmentCounts.get(key) ?? 0, entry.textManifest.segmentOrdinal + 1));
    }
  }

  private newEntry(
    state: ConversationObservation,
    turnKey: string,
    kind: OrderEntryDraft['kind'],
    messageType?: string,
    aliases: OrderAlias[] = []
  ): OrderEntryDraft {
    return {
      blockKey: `${this.sessionId}-${++this.serial}`,
      turnKey,
      kind,
      messageType,
      aliases,
      observedAt: this.now(),
      observationSessionId: this.sessionId,
      finalized: kind !== 'text' && kind !== 'thinking',
    };
  }

  private addGap(state: ConversationObservation): void {
    const turnKey = state.turnId ?? 'unbound';
    state.partialTurns.add(turnKey);
    this.closeText(state, 'message');
    const previous = state.lastGapBlockKey ? state.entries.get(state.lastGapBlockKey) : undefined;
    if (previous?.turnKey === turnKey && state.gapAfterBlockKey === state.lastBlockKey) {
      state.dirty.add(previous.blockKey);
      return;
    }
    const entry = this.newEntry(state, turnKey, 'gap');
    state.lastGapBlockKey = entry.blockKey;
    state.gapAfterBlockKey = state.lastBlockKey;
    this.markDirty(state, entry);
  }

  private beginTurn(state: ConversationObservation, turnId: string): void {
    if (!turnId || state.entries.has(`end:${turnId}`)) return;
    state.turnId = turnId;
    state.paused = false;
    if (state.pendingUserBlockKey) {
      const user = state.entries.get(state.pendingUserBlockKey);
      if (user) this.markDirty(state, { ...user, turnKey: turnId });
      state.pendingUserBlockKey = undefined;
    }
    if (state.entries.has(`start:${turnId}`)) {
      if (!state.entries.has(`end:${turnId}`)) state.activeTurns.add(turnId);
      return;
    }
    state.activeTurns.add(turnId);
    const entry = this.newEntry(state, turnId, 'turnBoundary');
    entry.blockKey = `start:${turnId}`;
    entry.boundary = { phase: 'start', coverage: state.partialTurns.has(turnId) ? 'partial' : 'verified' };
    this.markDirty(state, entry);
  }

  private bindAccepted(state: ConversationObservation, turnId: string, msgId?: string): void {
    if (msgId) {
      for (const entry of state.entries.values()) {
        if (entry.kind !== 'user' || !entry.aliases.some((alias) => alias.value === msgId)) continue;
        this.markDirty(state, { ...entry, turnKey: turnId });
      }
    }
    this.beginTurn(state, turnId);
  }

  private endTurn(
    state: ConversationObservation,
    turnId: string | undefined,
    phase: 'completed' | 'cancelled' | 'error'
  ): void {
    if (!turnId) return;
    const last = state.lastBlockKey ? state.entries.get(state.lastBlockKey) : undefined;
    if (last?.turnKey === turnId) this.closeText(state, 'turnEnd');
    state.activeTurns.delete(turnId);
    const key = `end:${turnId}`;
    const previous = state.entries.get(key);
    const entry = previous ?? this.newEntry(state, turnId, 'turnBoundary');
    const final = [...state.entries.values()].findLast(
      (candidate) => candidate.turnKey === turnId && candidate.kind !== 'turnBoundary' && candidate.kind !== 'gap'
    );
    this.markDirty(state, {
      ...entry,
      blockKey: key,
      boundary: {
        phase: previous?.boundary?.phase === 'cancelled' ? 'cancelled' : phase,
        finalTextBlockKeys: final?.kind === 'text' ? [final.blockKey] : [],
        coverage: state.partialTurns.has(turnId) ? 'partial' : 'verified',
      },
    });
  }

  private matchingEntry(state: ConversationObservation, message: ObservedMessage): OrderEntryDraft | undefined {
    const strong = message.aliases.filter(
      (alias) => alias.namespace.startsWith('tool:') || alias.namespace.startsWith('interaction:')
    );
    const aliases = strong.length ? strong : message.aliases.filter((alias) => alias.namespace.startsWith('msg:'));
    for (const alias of aliases) {
      const blocks = state.aliases.get(JSON.stringify([alias.namespace, alias.value]));
      if (!blocks) continue;
      for (const key of [...blocks].toReversed()) {
        const entry = state.entries.get(key);
        if (
          entry?.messageType === message.type &&
          (strong.length > 0 || !message.turnId || entry.turnKey === message.turnId)
        )
          return entry;
      }
    }
    return undefined;
  }

  private async observeMessage(state: ConversationObservation, message: ObservedMessage): Promise<void> {
    let turnId = message.turnId ?? state.turnId;
    if (message.position === 'right' && !state.activeTurns.size) turnId = `user:${message.msg_id}`;
    if (!turnId) turnId = message.position === 'right' ? `user:${message.msg_id}` : `unbound:${this.sessionId}`;
    if (!state.turnId && message.position !== 'right') state.turnId = turnId;
    if (message.turnId) {
      if (!state.entries.has(`end:${message.turnId}`)) state.turnId = message.turnId;
      if (!state.entries.has(`start:${turnId}`)) {
        state.partialTurns.add(turnId);
        this.beginTurn(state, turnId);
      }
    }
    const isText = message.type === 'text' || message.type === 'thinking';
    const wholeMessage = message.position === 'right' || message.complete;
    let existing = !isText || wholeMessage || message.done ? this.matchingEntry(state, message) : undefined;
    const stableAliases = message.aliases.filter(
      (alias) => alias.namespace.startsWith('tool:') || alias.namespace.startsWith('interaction:')
    );
    const unknownAliases = stableAliases.filter(
      (alias) => !state.aliases.has(JSON.stringify([alias.namespace, alias.value]))
    );
    if (unknownAliases.length && this.scope) {
      const previous = await this.database.loadConversation(this.scope, state.id, {
        aliases: unknownAliases,
        limit: 32,
      });
      if (state.epoch !== this.epoch || this.deleted.has(state.id)) return;
      for (const entry of previous.entries) {
        if (!state.entries.has(entry.blockKey)) this.rememberEntry(state, entry);
      }
      existing = this.matchingEntry(state, message);
    }
    if (message.type === 'tool_group') {
      const newCalls = stableAliases.filter(
        (alias) => !state.aliases.has(JSON.stringify([alias.namespace, alias.value]))
      );
      const groupAliases = newCalls.length
        ? newCalls
        : stableAliases.filter((alias) =>
            existing?.aliases.some((known) => known.namespace === alias.namespace && known.value === alias.value)
          );
      message = {
        ...message,
        aliases: [...message.aliases.filter((alias) => !alias.namespace.startsWith('tool:')), ...groupAliases],
      };
      if (newCalls.length) existing = undefined;
    }
    if (wholeMessage && existing) return;
    if (message.done && existing) {
      this.closeText(state, 'message', existing.blockKey);
      return;
    }
    const last = state.lastBlockKey ? state.entries.get(state.lastBlockKey) : undefined;
    const contiguous =
      isText &&
      !wholeMessage &&
      last?.turnKey === turnId &&
      state.texts.has(last.blockKey) &&
      isContiguousStreamingBlock(
        last
          ? {
              type: last.messageType ?? '',
              msg_id: last.aliases.find((alias) => alias.namespace.startsWith('msg:'))?.value,
            }
          : undefined,
        message
      );
    if (contiguous) existing = last;
    else if (isText && !wholeMessage) existing = undefined;
    if (existing) {
      const aliases = [...existing.aliases];
      for (const alias of message.aliases) {
        if (!aliases.some((known) => known.namespace === alias.namespace && known.value === alias.value))
          aliases.push(alias);
      }
      if (aliases.length !== existing.aliases.length) this.markDirty(state, { ...existing, aliases });
    } else {
      this.closeText(state, message.type === 'thinking' ? 'thinking' : stableAliases.length ? 'tool' : 'message');
      const kind =
        wholeMessage && message.position === 'right'
          ? 'user'
          : isText
            ? (message.type as 'text' | 'thinking')
            : stableAliases.some((alias) => alias.namespace.startsWith('tool:'))
              ? 'tool'
              : 'interaction';
      existing = this.newEntry(state, turnId, kind, message.type, message.aliases);
      if (isText) {
        const segmentKey = JSON.stringify([turnId, message.type, message.msg_id]);
        const ordinal = state.segmentCounts.get(segmentKey) ?? 0;
        state.segmentCounts.set(segmentKey, ordinal + 1);
        state.texts.set(existing.blockKey, { value: '', revision: 0, ordinal });
      }
      state.lastBlockKey = existing.blockKey;
      this.markDirty(state, existing);
      if (existing.kind === 'user' && !state.activeTurns.size) state.pendingUserBlockKey = existing.blockKey;
    }
    if (isText && message.text !== undefined) {
      const text = state.texts.get(existing.blockKey);
      if (!text) return;
      text.value = mergeTextMessageContent(
        { content: text.value },
        { content: message.text, replace: message.replace }
      ).content;
      text.revision++;
      existing.finalized = false;
      existing.textManifest = {
        segmentOrdinal: text.ordinal,
        contentRevision: text.revision,
        lengthUtf16: text.value.length,
        digest: '',
        digestVersion: 1,
        boundaryReason: 'message',
        finalized: false,
      };
      // Delta text stays in memory; only first structure and closed manifests are queued.
      if (wholeMessage || message.done || state.entries.has(`end:${turnId}`)) {
        this.closeText(state, 'turnEnd', existing.blockKey);
        const end = state.entries.get(`end:${turnId}`);
        if (end?.boundary && existing.kind === 'text') {
          this.markDirty(state, { ...end, boundary: { ...end.boundary, finalTextBlockKeys: [existing.blockKey] } });
        }
      }
    }
  }

  private closeText(
    state: ConversationObservation,
    reason: TextSegmentManifest['boundaryReason'],
    blockKey = state.lastBlockKey
  ): void {
    if (!blockKey) return;
    const entry = state.entries.get(blockKey);
    const text = state.texts.get(blockKey);
    if (!entry || !text) return;
    if (entry.finalized) {
      if (reason !== 'turnEnd') state.texts.delete(blockKey);
      return;
    }
    const revision = text.revision;
    const value = text.value;
    const manifest: TextSegmentManifest = {
      segmentOrdinal: text.ordinal,
      contentRevision: revision,
      lengthUtf16: value.length,
      digest: '',
      digestVersion: 1,
      boundaryReason: reason,
      finalized: true,
    };
    entry.finalized = true;
    entry.textManifest = manifest;
    // A turn-end notification can precede the final delta. Keep only that tail
    // until the next display block/turn or bounded-cache eviction.
    if (reason !== 'turnEnd' || entry.kind === 'user') state.texts.delete(blockKey);
    const epoch = this.epoch;
    const digestBytes = value.length * 4 + 256;
    this.digestBytes += digestBytes;
    const task = (this.options.digest ?? digestOrderText)(value)
      .then((digest) => {
        const current = state.entries.get(blockKey);
        if (
          epoch !== this.epoch ||
          state.epoch !== this.epoch ||
          this.deleted.has(state.id) ||
          current?.textManifest?.contentRevision !== revision ||
          !current.finalized
        )
          return;
        this.markDirty(state, { ...current, textManifest: { ...manifest, digest: digest ?? '' } });
        this.scheduleFlush();
      })
      .catch(() => {
        state.partialTurns.add(entry.turnKey);
      });
    this.digestTasks.add(task);
    void task.finally(() => {
      this.digestTasks.delete(task);
      this.digestBytes -= digestBytes;
    });
  }

  private scheduleFlush(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      void this.flush();
    }, 225);
    if ([...this.conversations.values()].reduce((count, state) => count + state.dirty.size, 0) >= 64) {
      clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
      void this.flush();
    }
  }

  /** Commit queued metadata without waiting for a network operation or blocking UI. */
  async flush(): Promise<void> {
    await this.ready;
    if (this.flushing) {
      await this.flushing;
      if ([...this.conversations.values()].some((state) => state.dirty.size)) return this.flush();
      return;
    }
    const scope = this.scope;
    const lease = this.lease;
    if (!scope || !lease) return;
    const epoch = this.epoch;
    this.flushing = (async () => {
      for (const state of this.conversations.values()) {
        if (state.epoch !== epoch || !state.dirty.size || this.deleted.has(state.id)) continue;
        const drafts = [...state.dirty].flatMap((key) => {
          const entry = state.entries.get(key);
          return entry
            ? [
                {
                  ...entry,
                  aliases: [...entry.aliases],
                  textManifest: entry.textManifest ? { ...entry.textManifest } : undefined,
                },
              ]
            : [];
        });
        state.dirty.clear();
        // Capacity and lease state can change after each committed conversation.
        // eslint-disable-next-line no-await-in-loop
        const result = await this.database.writeBatch(scope, state.id, drafts, {
          lease,
          generation: state.generation,
          active: state.activeTurns.size > 0,
          coverage: state.partialTurns.size ? 'partial' : 'verified',
        });
        if (epoch !== this.epoch || this.deleted.has(state.id)) return;
        if (result.status === 'committed') {
          state.generation = result.head.generation;
          state.failures = 0;
          this.options.onChange?.();
        } else if (result.status === 'deleted') {
          this.deleted.add(state.id);
          this.conversations.delete(state.id);
        } else {
          state.failures++;
          this.addGap(state);
          if (state.failures < 3 && result.status !== 'capacity' && result.status !== 'stale-lease') {
            for (const draft of drafts) state.dirty.add(draft.blockKey);
            this.scheduleFlush();
          } else {
            state.dirty.clear();
            state.texts.clear();
            state.paused = true;
          }
        }
      }
      this.reclaimMemory();
    })();
    try {
      await this.flushing;
    } finally {
      this.flushing = undefined;
    }
  }

  /** Wait for accepted events and closed manifests; used for explicit checkpoints. */
  async settle(): Promise<void> {
    await this.ready;
    await Promise.allSettled(this.drainTasks);
    await Promise.allSettled(this.digestTasks);
    await this.flush();
  }

  stream(event: IResponseMessage): void {
    if (event.type === 'start') {
      if (event.turn_id) this.enqueue(event.conversation_id, { type: 'start', turnId: event.turn_id });
      return;
    }
    if (event.type === 'finish') {
      this.enqueue(event.conversation_id, { type: 'end', turnId: event.turn_id, phase: 'completed' });
      return;
    }
    let message: TMessage | undefined;
    if (event.hidden) return;
    if (event.type === 'teammate_message' && isRecord(event.data)) message = event.data as unknown as TMessage;
    else message = transformMessage(event.type === 'acp_permission' ? { ...event, type: 'permission' } : event);
    if (message && message.type !== 'available_commands') {
      this.enqueue(event.conversation_id, {
        type: 'message',
        message: {
          type: message.type,
          msg_id: message.msg_id,
          turnId: message.turn_id ?? event.turn_id,
          aliases: getOrderMessageAliases(message, false),
          position: message.position,
          text: message.type === 'text' || message.type === 'thinking' ? message.content.content : undefined,
          replace: message.type === 'text' ? message.content.replace : undefined,
          done: message.type === 'thinking' && message.content.status === 'done',
          complete: message.type === 'text' && Boolean(message.content.teammateMessage),
        },
      });
    }
    if (event.type === 'error')
      this.enqueue(event.conversation_id, { type: 'end', turnId: event.turn_id, phase: 'error' });
  }

  userCreated(event: {
    conversation_id: string;
    msg_id: string;
    hidden: boolean;
    created_at: number;
    content: string;
  }): void {
    if (event.hidden) return;
    const message: TMessage = {
      id: event.msg_id,
      msg_id: event.msg_id,
      conversation_id: event.conversation_id,
      type: 'text',
      position: 'right',
      hidden: event.hidden,
      created_at: event.created_at,
      content: { content: event.content },
    };
    this.enqueue(event.conversation_id, {
      type: 'message',
      message: {
        type: 'text',
        msg_id: event.msg_id,
        aliases: getOrderMessageAliases(message),
        position: 'right',
        text: event.content,
        complete: true,
      },
    });
  }

  accepted(conversationId: string, turnId: string, msgId?: string): void {
    this.enqueue(conversationId, { type: 'accepted', turnId, msgId });
  }

  cancelled(conversationId: string, turnId: string): void {
    this.enqueue(conversationId, { type: 'end', turnId, phase: 'cancelled' });
    void this.settle();
  }

  completed(event: IConversationTurnCompletedEvent): void {
    if (
      event.status !== 'finished' ||
      ['ai_generating', 'ai_waiting_confirmation', 'initializing'].includes(event.state)
    )
      return;
    this.enqueue(event.session_id, {
      type: 'end',
      turnId: event.turn_id,
      phase: event.state === 'error' ? 'error' : 'completed',
    });
    void this.settle();
  }

  reconnected(): void {
    for (const state of this.conversations.values()) {
      if (
        state.activeTurns.size ||
        state.queue.some((action) => action.type === 'start' || action.type === 'accepted' || action.type === 'message')
      )
        this.enqueue(state.id, { type: 'gap' });
    }
  }

  /** Keep a tombstone even when another tab still holds old queued tool updates. */
  forgetDeleted(conversationIds: string[]): void {
    for (const id of conversationIds) {
      this.deleted.add(id);
      this.conversations.delete(id);
    }
  }

  /** Capacity eviction invalidates cached drafts without forbidding future observation. */
  forgetEvicted(conversationId: string): void {
    const state = this.conversations.get(conversationId);
    if (!state) return;
    state.epoch = -1;
    state.queue = [];
    state.queuedBytes = 0;
    state.dirty.clear();
    state.texts.clear();
    this.conversations.delete(conversationId);
  }

  /** Keep a tombstone even when another tab still holds old queued tool updates. */
  async deleteConversations(conversationIds: string[]): Promise<void> {
    const scope = this.scope;
    if (!scope) return;
    this.forgetDeleted(conversationIds);
    await this.database.deleteConversations(scope, conversationIds);
    this.options.onChange?.();
  }
}
