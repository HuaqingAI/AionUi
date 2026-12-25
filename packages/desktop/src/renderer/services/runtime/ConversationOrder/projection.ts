/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type { TMessage } from '@/common/chat/chatLib';
import { digestOrderText, getOrderMessageAliases } from './identity';
import type { OrderCoverage, OrderEntry, OrderWindow } from './types';

export type ProjectedOrderMessage = TMessage & {
  orderBlockKey?: string;
  orderSequence?: number;
  sourceMessageIds?: readonly string[];
};

export type ProjectionResult = {
  messages: ProjectedOrderMessage[];
  coverage: OrderCoverage;
};

type ProjectionUnit = { message: ProjectedOrderMessage; entry?: OrderEntry };

const isDisplayEntry = (entry: OrderEntry): boolean => entry.kind !== 'turnBoundary' && entry.kind !== 'gap';
const aliasKey = (namespace: string, value: string): string => JSON.stringify([namespace, value]);

function entryMatchesMessage(entry: OrderEntry, message: TMessage): boolean {
  if (entry.conversationId !== message.conversation_id) return false;
  if (message.turn_id && entry.turnKey !== message.turn_id) return false;
  if (entry.messageType && entry.messageType !== message.type) return false;
  if (entry.kind === 'user' && message.position !== 'right') return false;
  if (entry.kind === 'text' && (message.type !== 'text' || message.position === 'right')) return false;
  if (entry.kind === 'thinking' && message.type !== 'thinking') return false;
  const backendAliases = entry.aliases.filter((alias) => alias.namespace === 'turn:backend');
  return (
    !message.backend_turn_id ||
    backendAliases.length === 0 ||
    backendAliases.some((alias) => alias.value === message.backend_turn_id)
  );
}

function candidatesForMessage(
  message: TMessage,
  aliasEntries: ReadonlyMap<string, OrderEntry[]>,
  parentEntries: ReadonlyMap<string, OrderEntry[]>
): OrderEntry[] {
  const byPriority = [new Map<string, OrderEntry>(), new Map<string, OrderEntry>(), new Map<string, OrderEntry>()];
  for (const alias of getOrderMessageAliases(message)) {
    if (alias.namespace === 'turn:backend') continue;
    const priority = alias.namespace.startsWith('row:') ? 0 : alias.namespace.startsWith('msg:') ? 2 : 1;
    for (const entry of aliasEntries.get(aliasKey(alias.namespace, alias.value)) ?? []) {
      if (entryMatchesMessage(entry, message)) byPriority[priority].set(entry.blockKey, entry);
    }
  }
  for (const entry of parentEntries.get(message.id) ?? []) {
    if (entryMatchesMessage(entry, message)) {
      byPriority[0].set(entry.blockKey, entry);
    }
  }
  return [...(byPriority.find((candidates) => candidates.size > 0)?.values() ?? [])];
}

function messageText(message: TMessage): string | undefined {
  return message.type === 'text' || message.type === 'thinking' ? message.content.content : undefined;
}

function inferAnchoredTextTurns(
  messages: readonly TMessage[],
  candidates: ReadonlyMap<TMessage, OrderEntry[]>,
  aliasEntries: ReadonlyMap<string, OrderEntry[]>
): Map<TMessage, string> {
  const turns = new Map<TMessage, string>();
  for (let start = 0; start < messages.length; ) {
    const user = messages[start];
    if (user.position !== 'right') {
      start++;
      continue;
    }
    let end = start + 1;
    while (end < messages.length && messages[end].position !== 'right') end++;
    const userMatches = candidates.get(user) ?? [];
    if (userMatches.length !== 1 || userMatches[0].kind !== 'user') {
      start = end;
      continue;
    }
    const turnKey = userMatches[0].turnKey;
    let hasToolAnchor = false;
    let conflict = false;
    for (let index = start + 1; index < end; index++) {
      const message = messages[index];
      if (message.conversation_id !== user.conversation_id || (message.turn_id && message.turn_id !== turnKey)) {
        conflict = true;
        break;
      }
      if ((candidates.get(message) ?? []).some((entry) => entry.turnKey !== turnKey)) {
        conflict = true;
        break;
      }
      for (const alias of getOrderMessageAliases(message, false)) {
        if (!alias.namespace.startsWith('tool:')) continue;
        const matches = aliasEntries.get(aliasKey(alias.namespace, alias.value)) ?? [];
        for (const entry of matches) {
          if (entry.conversationId !== user.conversation_id || entry.kind !== 'tool') continue;
          if (entry.turnKey !== turnKey) conflict = true;
          else hasToolAnchor = true;
        }
      }
    }
    if (hasToolAnchor && !conflict) {
      for (let index = start + 1; index < end; index++) turns.set(messages[index], turnKey);
    }
    start = end;
  }
  return turns;
}

function projectedMessage(
  message: TMessage,
  entry: OrderEntry,
  sourceIds: ReadonlyMap<string, readonly string[]>
): ProjectedOrderMessage {
  const sources = new Set([message.id]);
  for (const source of (message as ProjectedOrderMessage).sourceMessageIds ?? []) sources.add(source);
  for (const alias of entry.aliases) {
    if (alias.namespace.startsWith('row:') || alias.namespace.startsWith('msg:')) sources.add(alias.value);
  }
  for (const id of sourceIds.get(entry.blockKey) ?? []) sources.add(id);
  return {
    ...message,
    turn_id: message.turn_id ?? entry.turnKey,
    orderBlockKey: entry.blockKey,
    orderSequence: entry.sequence,
    sourceMessageIds: [...sources],
  };
}

function observedSpanIsComplete(
  selected: readonly OrderEntry[],
  entries: readonly OrderEntry[],
  represented: ReadonlySet<string>
): boolean {
  const first = selected[0];
  if (!first) return false;
  const minimum = Math.min(...selected.map((entry) => entry.sequence));
  const maximum = Math.max(...selected.map((entry) => entry.sequence));
  for (const entry of entries) {
    if (entry.conversationId !== first.conversationId || entry.sequence < minimum || entry.sequence > maximum) {
      continue;
    }
    if (entry.kind === 'gap') return false;
    if (!isDisplayEntry(entry)) continue;
    if (
      entry.turnKey !== first.turnKey ||
      entry.observationSessionId !== first.observationSessionId ||
      !represented.has(entry.blockKey)
    ) {
      return false;
    }
  }
  return true;
}

/** Restore only observed, unambiguous spans; unknown rows remain fixed anchors. */
export async function projectConversationOrder(
  rawMessages: TMessage[],
  window: OrderWindow
): Promise<ProjectionResult> {
  const visibleMessages = rawMessages.filter((message) => !message.hidden);
  if (window.deleted || window.entries.length === 0 || window.head?.coverage === 'unavailable') {
    return { messages: visibleMessages, coverage: 'unavailable' };
  }
  if (window.hasMore) {
    // A bounded read may have omitted a gap or a competing text segment.
    // Retain the original view until the complete relevant window is available.
    return { messages: visibleMessages, coverage: 'partial' };
  }

  const scopeKey = window.head?.scopeKey ?? window.entries[0].scopeKey;
  const entries = window.entries.filter(
    (entry) => entry.scopeKey === scopeKey && (!window.head || entry.generation === window.head.generation)
  );
  const displayEntries = entries.filter(isDisplayEntry).toSorted((left, right) => left.sequence - right.sequence);
  const aliasEntries = new Map<string, OrderEntry[]>();
  const parentEntries = new Map<string, OrderEntry[]>();
  for (const entry of displayEntries) {
    const parentId = entry.textManifest?.parentMessageId;
    if (parentId) {
      const segments = parentEntries.get(parentId) ?? [];
      segments.push(entry);
      parentEntries.set(parentId, segments);
    }
    for (const alias of entry.aliases) {
      if (alias.namespace === 'turn:backend') continue;
      const key = aliasKey(alias.namespace, alias.value);
      const matches = aliasEntries.get(key) ?? [];
      matches.push(entry);
      aliasEntries.set(key, matches);
    }
  }
  const candidates = new Map(
    rawMessages.map((message) => [message, candidatesForMessage(message, aliasEntries, parentEntries)])
  );
  // Historical text rows may receive new ids after the core combines them.
  // Content validation is allowed only after independent turn anchors establish
  // their candidate set; identical content alone never establishes identity.
  const anchoredTurns = inferAnchoredTextTurns(
    rawMessages.filter((message) => !message.hidden || message.position !== 'right'),
    candidates,
    aliasEntries
  );
  const textEntriesByTurn = new Map<string, OrderEntry[]>();
  const contextualMessages = new Set<TMessage>();
  for (const entry of displayEntries) {
    if (entry.kind !== 'text' && entry.kind !== 'thinking') continue;
    const key = JSON.stringify([entry.conversationId, entry.turnKey, entry.kind]);
    const segments = textEntriesByTurn.get(key) ?? [];
    segments.push(entry);
    textEntriesByTurn.set(key, segments);
  }
  for (const message of rawMessages) {
    if (message.position === 'right' || messageText(message) === undefined || candidates.get(message)?.length) {
      continue;
    }
    const turnKey = message.turn_id ?? anchoredTurns.get(message);
    if (!turnKey) continue;
    const key = JSON.stringify([message.conversation_id, turnKey, message.type]);
    const matches = (textEntriesByTurn.get(key) ?? []).filter((entry) => entryMatchesMessage(entry, message));
    if (matches.length > 0) {
      candidates.set(message, matches);
      contextualMessages.add(message);
    }
  }
  const sourceIds = new Map<string, string[]>();
  for (const [message, matches] of candidates) {
    if (matches.length !== 1 || contextualMessages.has(message)) continue;
    const ids = sourceIds.get(matches[0].blockKey) ?? [];
    ids.push(message.id);
    sourceIds.set(matches[0].blockKey, ids);
  }
  const bindings = new Map<TMessage, OrderEntry>();
  const visibleIndices = new Map(visibleMessages.map((message, index) => [message, index]));
  const digests = new Map<string, Promise<string | null>>();
  for (const message of rawMessages) {
    const text = message.position === 'right' ? undefined : messageText(message);
    if (text !== undefined && candidates.get(message)?.length && !digests.has(text)) {
      digests.set(text, digestOrderText(text));
    }
  }
  const completedDigests = new Map(
    await Promise.all([...digests].map(async ([text, pending]) => [text, await pending] as const))
  );
  for (const message of rawMessages) {
    const matches = candidates.get(message) ?? [];
    if (!contextualMessages.has(message) && (!message.hidden || matches.length < 2)) continue;
    const text = messageText(message);
    const digest = text === undefined ? null : completedDigests.get(text);
    if (!digest) continue;
    const verified = matches.filter(
      (entry) =>
        entry.textManifest?.finalized &&
        entry.textManifest.digestVersion === 1 &&
        entry.textManifest.lengthUtf16 === text?.length &&
        entry.textManifest.digest === digest
    );
    if (verified.length === 1) {
      const ids = sourceIds.get(verified[0].blockKey) ?? [];
      ids.push(message.id);
      sourceIds.set(verified[0].blockKey, ids);
    }
  }
  let partial = window.head?.coverage === 'partial' || window.head?.active === true;
  let sawCandidate = false;

  for (const message of visibleMessages) {
    const matches = candidates.get(message) ?? [];
    if (matches.length === 0) {
      partial = true;
      continue;
    }
    sawCandidate = true;
    const text = message.position === 'right' ? undefined : messageText(message);
    if (text === undefined) {
      if (matches.length === 1) bindings.set(message, matches[0]);
      else partial = true;
      continue;
    }
    const lengthMatches = matches.filter((entry) => entry.textManifest?.lengthUtf16 === text.length);
    const digest = completedDigests.get(text) ?? null;
    const exactMatches = lengthMatches.filter(
      (entry) =>
        entry.textManifest?.finalized &&
        entry.textManifest.digestVersion === 1 &&
        digest !== null &&
        entry.textManifest.digest === digest
    );
    if (exactMatches.length === 1) {
      bindings.set(message, exactMatches[0]);
    } else if (
      !contextualMessages.has(message) &&
      matches.length === 1 &&
      (!matches[0].textManifest ||
        ((!matches[0].textManifest.digest || digest === null) && matches[0].textManifest.lengthUtf16 === text.length))
    ) {
      // Stable independent rows can still be ordered without Web Crypto, but
      // cannot establish verified text coverage or authorize an aggregate split.
      bindings.set(message, matches[0]);
      partial = true;
    }
  }

  const owners = new Map<string, TMessage[]>();
  for (const [message, entry] of bindings) {
    const rows = owners.get(entry.blockKey) ?? [];
    rows.push(message);
    owners.set(entry.blockKey, rows);
  }
  const reserved = new Set<string>();
  for (const [blockKey, rows] of owners) {
    reserved.add(blockKey);
    if (rows.length > 1) {
      rows.forEach((message) => bindings.delete(message));
      partial = true;
    }
  }

  const units: ProjectionUnit[] = [];
  for (const message of visibleMessages) {
    const bound = bindings.get(message);
    if (bound) {
      units.push({ message: projectedMessage(message, bound, sourceIds), entry: bound });
      continue;
    }
    const text = message.position === 'right' ? undefined : messageText(message);
    const starts = candidates.get(message) ?? [];
    const splits: Array<{ entries: OrderEntry[]; texts: string[] }> = [];
    if (text !== undefined && text.length > 0) {
      for (const start of starts) {
        if (!start.textManifest?.finalized || !start.textManifest.digest || reserved.has(start.blockKey)) continue;
        const segments = displayEntries.filter(
          (entry) =>
            entry.kind === start.kind &&
            entry.turnKey === start.turnKey &&
            entry.conversationId === start.conversationId &&
            entry.observationSessionId === start.observationSessionId &&
            entry.sequence >= start.sequence
        );
        const selected: OrderEntry[] = [];
        const texts: string[] = [];
        let offset = 0;
        for (const entry of segments) {
          const manifest = entry.textManifest;
          if (
            !manifest?.finalized ||
            !manifest.digest ||
            manifest.digestVersion !== 1 ||
            manifest.lengthUtf16 < 1 ||
            reserved.has(entry.blockKey) ||
            (manifest.parentMessageId && manifest.parentMessageId !== message.id) ||
            (manifest.startUtf16 !== undefined && manifest.startUtf16 !== offset) ||
            (manifest.endUtf16 !== undefined && manifest.endUtf16 !== offset + manifest.lengthUtf16) ||
            offset + manifest.lengthUtf16 > text.length
          ) {
            break;
          }
          const piece = text.slice(offset, offset + manifest.lengthUtf16);
          if (!digests.has(piece)) digests.set(piece, digestOrderText(piece));
          // Each next slice depends on the preceding manifest being valid;
          // stop promptly rather than queueing hashes for invalid candidates.
          // eslint-disable-next-line no-await-in-loop
          if ((await digests.get(piece)) !== manifest.digest) break;
          selected.push(entry);
          texts.push(piece);
          offset += manifest.lengthUtf16;
          if (offset === text.length) break;
        }
        const represented = new Set(selected.map((entry) => entry.blockKey));
        const parentIndex = visibleIndices.get(message) ?? 0;
        for (const direction of [-1, 1]) {
          for (let index = parentIndex + direction; index >= 0 && index < visibleMessages.length; index += direction) {
            const row = visibleMessages[index];
            const neighbor = bindings.get(row);
            if (
              !neighbor ||
              row.position === 'right' ||
              neighbor.turnKey !== start.turnKey ||
              neighbor.observationSessionId !== start.observationSessionId
            )
              break;
            represented.add(neighbor.blockKey);
          }
        }
        const crossesUser =
          selected.length > 0 &&
          displayEntries.some(
            (entry) =>
              entry.kind === 'user' &&
              entry.conversationId === start.conversationId &&
              entry.sequence > start.sequence &&
              entry.sequence < selected[selected.length - 1].sequence
          );
        if (
          selected.length > 1 &&
          offset === text.length &&
          !crossesUser &&
          observedSpanIsComplete(selected, entries, represented)
        ) {
          splits.push({ entries: selected, texts });
        }
      }
    }
    if (splits.length !== 1 || (message.type !== 'text' && message.type !== 'thinking')) {
      units.push({ message });
      partial = true;
      continue;
    }
    const split = splits[0];
    for (let index = 0; index < split.entries.length; index++) {
      const entry = split.entries[index];
      const segment = {
        ...message,
        id:
          index === 0
            ? message.id
            : `order:${encodeURIComponent(message.conversation_id)}:${encodeURIComponent(entry.blockKey)}`,
        content: { ...message.content, content: split.texts[index] },
      } as TMessage;
      const projected = projectedMessage(segment, entry, sourceIds);
      projected.sourceMessageIds = [...new Set([message.id, ...(projected.sourceMessageIds ?? [])])];
      units.push({ message: projected, entry });
      reserved.add(entry.blockKey);
    }
  }

  const ordered: ProjectedOrderMessage[] = [];
  for (let index = 0; index < units.length; ) {
    const first = units[index];
    if (!first.entry || first.message.position === 'right') {
      ordered.push(first.message);
      index++;
      continue;
    }
    let end = index + 1;
    while (end < units.length) {
      const next = units[end];
      if (
        !next.entry ||
        next.message.position === 'right' ||
        next.entry.turnKey !== first.entry.turnKey ||
        next.entry.observationSessionId !== first.entry.observationSessionId ||
        next.entry.conversationId !== first.entry.conversationId
      )
        break;
      end++;
    }
    const run = units.slice(index, end);
    const selected = run.map((unit) => unit.entry as OrderEntry);
    const represented = new Set(selected.map((entry) => entry.blockKey));
    if (observedSpanIsComplete(selected, entries, represented)) {
      run.sort((left, right) => (left.entry as OrderEntry).sequence - (right.entry as OrderEntry).sequence);
    } else {
      partial = true;
    }
    ordered.push(...run.map((unit) => unit.message));
    index = end;
  }
  const lastSequenceByConversation = new Map<string, number>();
  for (const message of ordered) {
    if (message.orderSequence === undefined) continue;
    const previous = lastSequenceByConversation.get(message.conversation_id);
    if (previous !== undefined && previous > message.orderSequence) partial = true;
    lastSequenceByConversation.set(message.conversation_id, message.orderSequence);
  }
  const hasBinding = units.some((unit) => unit.entry !== undefined);
  return {
    messages: ordered,
    coverage: !hasBinding && !sawCandidate ? 'unavailable' : partial ? 'partial' : 'verified',
  };
}
