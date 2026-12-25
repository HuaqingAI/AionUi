/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { ipcBridge } from '@/common';
import type { TMessage } from '@/common/chat/chatLib';
import { normalizeTextMessageContent } from '@/common/chat/chatLib';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createConversationOrderDatabase } from './database';
import { getOrderMessageAliases } from './identity';
import { ConversationOrderObserver } from './observer';
import { projectConversationOrder, type ProjectionResult } from './projection';
import type { OrderDatabaseChange, OrderWindow } from './types';

export { getOrderMessageAliases, isContiguousStreamingBlock } from './identity';
export { projectConversationOrder } from './projection';
export type { ProjectedOrderMessage, ProjectionResult } from './projection';
export type { OrderCoverage } from './types';

const listeners = new Set<() => void>();
let revision = 0;
let activeScope: string | null = null;
let channel: BroadcastChannel | undefined;
const activeConversations = new Set<string>();
const activeTurnIds = new Map<string, string>();
const endedTurns = new Map<string, Set<string>>();
const windows = new Map<string, { revision: number; signature: string; window: OrderWindow }>();
const lastAccesses = new Map<string, number>();
const conversationVersions = new Map<string, number>();
const fullMessages = new Map<
  string,
  { scope: string; conversationId: string; source: TMessage; preview: string; full: TMessage; bytes: number }
>();
let fullMessageBytes = 0;
const MAX_FULL_MESSAGE_BYTES = 4 * 1024 * 1024;
const deletedConversations = new Set<string>();

function observeTurnStarted(conversationId: string, turnId?: string): void {
  if (turnId && endedTurns.get(conversationId)?.has(turnId)) return;
  activeConversations.add(conversationId);
  if (turnId) activeTurnIds.set(conversationId, turnId);
}

function observeTurnEnded(conversationId: string, turnId?: string): void {
  if (turnId) {
    const completed = endedTurns.get(conversationId) ?? new Set<string>();
    completed.add(turnId);
    if (completed.size > 100) completed.delete(completed.values().next().value ?? '');
    endedTurns.set(conversationId, completed);
    if (endedTurns.size > 128) {
      const oldest = [...endedTurns.keys()].find((id) => !activeTurnIds.has(id) && id !== conversationId);
      if (oldest) endedTurns.delete(oldest);
    }
  }
  if (!turnId || !activeTurnIds.has(conversationId) || activeTurnIds.get(conversationId) === turnId) {
    activeConversations.delete(conversationId);
    activeTurnIds.delete(conversationId);
  }
}

function publishChange(change?: OrderDatabaseChange, broadcast = true): void {
  if (change) {
    const key = `${change.scopeKey}\n${change.conversationId}`;
    if (change.type === 'deleted' || change.type === 'evicted') deletedConversations.add(key);
    else deletedConversations.delete(key);
    conversationVersions.set(key, (conversationVersions.get(key) ?? 0) + 1);
    windows.delete(key);
    for (const [cacheKey, cached] of fullMessages) {
      if (cached.scope !== change.scopeKey || cached.conversationId !== change.conversationId) continue;
      fullMessages.delete(cacheKey);
      fullMessageBytes -= cached.bytes;
    }
  } else {
    windows.clear();
    conversationVersions.clear();
    fullMessages.clear();
    fullMessageBytes = 0;
  }
  revision++;
  for (const listener of listeners) listener();
  if (change && broadcast) channel?.postMessage(change);
}

const orderDatabase = createConversationOrderDatabase({
  onChange: (change) => {
    if (change.scopeKey === activeScope && change.type === 'evicted') observer.forgetEvicted(change.conversationId);
    publishChange(change);
  },
});
const observer = new ConversationOrderObserver(orderDatabase);

/** Observe background conversations in the same authenticated renderer lifecycle. */
export function startConversationOrderObserver(scope: string): () => void {
  activeScope = scope;
  deletedConversations.clear();
  observer.setScope(scope);
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel('aionui-conversation-order');
      channel.addEventListener('message', (event: MessageEvent<OrderDatabaseChange>) => {
        if (event.data?.scopeKey === activeScope) {
          if (event.data.type === 'deleted') observer.forgetDeleted([event.data.conversationId]);
          if (event.data.type === 'evicted') observer.forgetEvicted(event.data.conversationId);
          publishChange(event.data, false);
        }
      });
    } catch {
      channel = undefined;
    }
  }
  const stream = ipcBridge.conversation.responseStream.on((message) => {
    if (message.type === 'start') observeTurnStarted(message.conversation_id, message.turn_id);
    if (message.type === 'finish' || message.type === 'error')
      observeTurnEnded(message.conversation_id, message.turn_id);
    observer.stream(message);
  });
  const user = ipcBridge.conversation.userCreated.on((message) => observer.userCreated(message));
  const completed = ipcBridge.conversation.turnCompleted.on((event) => {
    if (
      event.status === 'finished' &&
      !['ai_generating', 'ai_waiting_confirmation', 'initializing'].includes(event.state)
    ) {
      observeTurnEnded(event.session_id, event.turn_id);
    }
    observer.completed(event);
  });
  const deleted = ipcBridge.conversation.listChanged.on((event) => {
    if (event.action === 'deleted') void observer.deleteConversations([event.conversation_id]);
  });
  const reconnect = ipcBridge.realtime.reconnected.on(() => observer.reconnected());
  const flushOnHide = () => {
    if (document.visibilityState === 'hidden') void observer.settle();
  };
  globalThis.document?.addEventListener('visibilitychange', flushOnHide);
  publishChange();
  return () => {
    stream();
    user();
    completed();
    deleted();
    reconnect();
    globalThis.document?.removeEventListener('visibilitychange', flushOnHide);
    channel?.close();
    channel = undefined;
    activeConversations.clear();
    activeTurnIds.clear();
    endedTurns.clear();
    activeScope = null;
    observer.setScope(null);
    publishChange();
  };
}

/** Attach a canonical user row without recording the optimistic copy twice. */
export function recordConversationOrderAccepted(conversationId: string, turnId: string, msgId?: string): void {
  observeTurnStarted(conversationId, turnId);
  observer.accepted(conversationId, turnId, msgId);
}

/** A confirmed user stop closes the observed range but does not change core state. */
export function recordConversationOrderCancelled(conversationId: string, turnId: string): void {
  observeTurnEnded(conversationId, turnId);
  observer.cancelled(conversationId, turnId);
}

/** Called only after a successful permanent delete, never after archive. */
export function deleteConversationOrder(conversationIds: string[]): Promise<void> {
  return observer.deleteConversations(conversationIds);
}

/** Capture account identity before the delete request can race an account switch. */
export function prepareConversationOrderDeletion(conversationIds: string[]): () => Promise<void> {
  const scope = activeScope;
  const ids = [...new Set(conversationIds.filter(Boolean))];
  return async () => {
    if (!scope || !ids.length) return;
    try {
      if (activeScope === scope) await observer.deleteConversations(ids);
      else await orderDatabase.deleteConversations(scope, ids);
    } catch {
      // A local cache failure cannot turn a successful server delete into an error.
    }
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

async function readOrderWindow(scope: string, conversationId: string, raw: TMessage[]): Promise<OrderWindow> {
  const aliases = [
    ...new Map(
      raw
        .filter((message) => !message.turn_id)
        .flatMap((message) => getOrderMessageAliases(message))
        .map((alias) => [JSON.stringify([alias.namespace, alias.value]), alias] as const)
    ).values(),
  ];
  const turns = [...new Set(raw.flatMap((message) => (message.turn_id ? [message.turn_id] : [])))];
  const signature = JSON.stringify([turns, aliases]);
  const key = `${scope}\n${conversationId}`;
  const cached = windows.get(key);
  const version = conversationVersions.get(key) ?? 0;
  if (cached?.revision === version && cached.signature === signature) return cached.window;
  let window = await orderDatabase.loadConversation(scope, conversationId, {
    turnKeys: turns,
    aliases,
    limit: 5000,
  });
  // Legacy rows often omit host turn ids. Alias hits identify their turns, but
  // the gap/start/end records have no message aliases and must also be loaded.
  const relatedTurns = [...new Set(window.entries.map((entry) => entry.turnKey))];
  if (relatedTurns.some((turn) => !turns.includes(turn))) {
    window = await orderDatabase.loadConversation(scope, conversationId, {
      turnKeys: [...new Set([...turns, ...relatedTurns])],
      limit: 5000,
    });
  }
  if (window.head && Date.now() - (lastAccesses.get(key) ?? 0) >= 60000) {
    if (lastAccesses.size >= 128) lastAccesses.delete(lastAccesses.keys().next().value ?? '');
    lastAccesses.set(key, Date.now());
    void orderDatabase.touchConversation(scope, conversationId);
  }
  if (activeScope === scope && (conversationVersions.get(key) ?? 0) === version) {
    if (windows.size >= 8) windows.delete(windows.keys().next().value ?? '');
    windows.set(key, { revision: version, signature, window });
  }
  return window;
}

async function hydrateTextCandidates(
  scope: string,
  conversationId: string,
  raw: TMessage[],
  window: OrderWindow
): Promise<TMessage[]> {
  let requests = 0;
  const messages: TMessage[] = [];
  for (const message of raw) {
    if (message.type !== 'text' || message.hidden || message.position === 'right' || requests >= 4) {
      messages.push(message);
      continue;
    }
    const aliases = getOrderMessageAliases(message);
    const candidates = window.entries.filter(
      (entry) =>
        entry.kind === 'text' &&
        entry.textManifest?.finalized &&
        (message.turn_id === entry.turnKey ||
          entry.aliases.some(
            (alias) =>
              !alias.namespace.startsWith('turn:') &&
              aliases.some((source) => source.namespace === alias.namespace && source.value === alias.value)
          ))
    );
    const turnIds = new Set(candidates.map((entry) => entry.turnKey));
    const expectedLength = window.entries
      .filter((entry) => turnIds.has(entry.turnKey) && entry.kind === 'text')
      .reduce((length, entry) => length + (entry.textManifest?.lengthUtf16 ?? 0), 0);
    if (
      !candidates.length ||
      expectedLength <= message.content.content.length ||
      candidates.some((entry) => entry.textManifest?.lengthUtf16 === message.content.content.length)
    ) {
      messages.push(message);
      continue;
    }
    const key = `${scope}\n${conversationId}\n${message.id}\n${message.content.content.length}`;
    const cached = fullMessages.get(key);
    let complete = cached?.source === message && cached.preview === message.content.content ? cached.full : undefined;
    if (!complete) {
      requests++;
      try {
        // Limit verification traffic to one full-content request at a time.
        // eslint-disable-next-line no-await-in-loop
        const loaded = await ipcBridge.database.getConversationMessage.invoke({
          conversation_id: conversationId,
          message_id: message.id,
        });
        if (activeScope !== scope) return raw;
        if (
          loaded.type === 'text' &&
          !loaded.hidden &&
          loaded.conversation_id === conversationId &&
          loaded.id === message.id
        ) {
          complete = { ...loaded, content: normalizeTextMessageContent(loaded.content) };
          const bytes = complete.content.content.length * 2;
          if (cached) {
            fullMessageBytes -= cached.bytes;
            fullMessages.delete(key);
          }
          while (fullMessages.size && (fullMessages.size >= 32 || fullMessageBytes + bytes > MAX_FULL_MESSAGE_BYTES)) {
            const first = fullMessages.entries().next().value;
            if (!first) break;
            fullMessages.delete(first[0]);
            fullMessageBytes -= first[1].bytes;
          }
          if (bytes <= MAX_FULL_MESSAGE_BYTES) {
            fullMessages.set(key, {
              scope,
              conversationId,
              source: message,
              preview: message.content.content,
              full: complete,
              bytes,
            });
            fullMessageBytes += bytes;
          }
        }
      } catch {
        // A missing or truncated parent remains visible once; projection will degrade.
      }
    }
    messages.push(complete ?? message);
  }
  return messages;
}

/** Keep persisted pages untouched; order and text splitting are view projections. */
export function useConversationOrderProjection(
  conversationId: string,
  raw: TMessage[],
  beforeProject?: () => void
): ProjectionResult {
  const version = useSyncExternalStore(
    subscribe,
    () => revision,
    () => revision
  );
  const scope = activeScope;
  const beforeRef = useRef(beforeProject);
  beforeRef.current = beforeProject;
  const fallback = useMemo<ProjectionResult>(
    () => ({
      messages: activeConversations.has(conversationId)
        ? raw
        : raw.toSorted((left, right) => (left.created_at ?? 0) - (right.created_at ?? 0)),
      coverage: 'unavailable',
    }),
    [raw, conversationId, version]
  );
  const [projected, setProjected] = useState<{
    raw: TMessage[];
    scope: string;
    version: number;
    result: ProjectionResult;
  }>();
  const displayed =
    projected?.raw === raw &&
    projected.scope === scope &&
    !activeConversations.has(conversationId) &&
    !deletedConversations.has(`${scope}\n${conversationId}`)
      ? projected.result
      : fallback;
  const displayedRef = useRef(displayed);
  const lastProjection = useRef<{ raw: TMessage[]; scope: string; window: OrderWindow } | undefined>(undefined);
  displayedRef.current = displayed;
  useEffect(() => {
    if (!scope || !conversationId || !raw.length || activeConversations.has(conversationId)) return;
    let cancelled = false;
    void (async () => {
      const window = await readOrderWindow(scope, conversationId, raw);
      if (cancelled || activeScope !== scope || window.deleted || !window.entries.length) return;
      if (
        lastProjection.current?.raw === raw &&
        lastProjection.current.scope === scope &&
        lastProjection.current.window === window
      )
        return;
      const hydrated = await hydrateTextCandidates(scope, conversationId, raw, window);
      const result = await projectConversationOrder(hydrated, window);
      if (cancelled || activeScope !== scope) return;
      const previous = displayedRef.current.messages;
      const structuralChange =
        result.messages.length !== previous.length ||
        result.messages.some((message, index) => message.id !== previous[index]?.id);
      if (structuralChange) beforeRef.current?.();
      lastProjection.current = { raw, scope, window };
      setProjected({ raw, scope, version, result });
    })().catch(() => {
      // Storage and verification failures never block history or live replies.
    });
    return () => {
      cancelled = true;
    };
  }, [conversationId, raw, scope, version, fallback]);
  return displayed;
}
