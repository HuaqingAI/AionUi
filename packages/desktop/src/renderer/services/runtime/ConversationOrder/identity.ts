/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type { TMessage } from '@/common/chat/chatLib';
import type { OrderAlias } from './types';

/** Keep protocol identifiers separate even when a turn reuses its message id. */
export function getOrderMessageAliases(message: TMessage, includeRowId = true): OrderAlias[] {
  const aliases: OrderAlias[] = [];
  const suffix = `${message.type}:${message.position ?? 'left'}`;
  if (includeRowId && message.id) aliases.push({ namespace: `row:${suffix}`, value: message.id });
  if (message.msg_id) aliases.push({ namespace: `msg:${suffix}`, value: message.msg_id });
  if (message.backend_turn_id) aliases.push({ namespace: 'turn:backend', value: message.backend_turn_id });
  if (message.type === 'acp_tool_call' && message.content.update?.tool_call_id) {
    aliases.push({ namespace: 'tool:acp', value: message.content.update.tool_call_id });
  } else if (message.type === 'tool_call' && message.content.call_id) {
    aliases.push({ namespace: 'tool:call', value: message.content.call_id });
  } else if (message.type === 'tool_group') {
    for (const tool of message.content) {
      if (tool.call_id) aliases.push({ namespace: 'tool:call', value: tool.call_id });
    }
  } else if (message.type === 'acp_terminal_output' && message.content.terminal_id) {
    aliases.push({ namespace: 'tool:terminal', value: message.content.terminal_id });
  } else if (message.type === 'permission' && message.content.call_id) {
    aliases.push({ namespace: 'interaction:permission', value: message.content.call_id });
  } else if (message.type === 'ask' && message.content.request_id) {
    aliases.push({ namespace: 'interaction:ask', value: message.content.request_id });
  } else if (message.type === 'tips' && message.content.supersedes_key) {
    aliases.push({ namespace: 'interaction:tip', value: message.content.supersedes_key });
  }
  return aliases;
}

/** Match the same contiguous text/thinking boundary used by the live composer. */
export function isContiguousStreamingBlock(
  previous: { type: string; msg_id?: string } | undefined,
  incoming: { type: string; msg_id?: string }
): boolean {
  return Boolean(incoming.msg_id && previous?.type === incoming.type && previous.msg_id === incoming.msg_id);
}

/** Hash exact UTF-8 text without changing whitespace or punctuation. */
export async function digestOrderText(text: string): Promise<string | null> {
  try {
    if (!globalThis.crypto?.subtle) return null;
    const bytes = new TextEncoder().encode(text);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}
