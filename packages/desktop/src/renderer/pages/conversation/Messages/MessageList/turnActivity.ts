/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { normalizeToolMessages, type NormalizedToolCall, type ToolMessage } from '@/common/chat/normalizeToolCall';
import { buildTurnClipboardText } from '@/renderer/utils/chat/turnCopy';
import type { TurnTimelineItem } from './turns';

export type TurnActivity =
  | { kind: 'tool'; tools: string[] }
  | { kind: 'thinking' | 'responding' | 'waiting' | 'confirmation' };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Derive a display hint from observed content; the runtime still owns turn completion. */
export function getTurnActivity(items: readonly TurnTimelineItem[], pendingConfirmation = false): TurnActivity {
  if (pendingConfirmation) return { kind: 'confirmation' };

  const tools = new Map<string, NormalizedToolCall>();
  let kind: 'thinking' | 'responding' | 'waiting' = 'waiting';
  const timeline = items.flatMap((item) => (item.type === 'tool_summary' ? (item.messages ?? []) : [item]));

  for (const item of timeline) {
    if (item.position === 'right') continue;
    const content = item.content;
    if (item.type === 'text' && isRecord(content) && typeof content.content === 'string') {
      if (buildTurnClipboardText([content.content]).length > 0) kind = 'responding';
      continue;
    }
    if (item.type === 'thinking' && isRecord(content)) {
      kind = content.status === 'done' ? 'waiting' : 'thinking';
      continue;
    }
    if (item.type === 'file_summary') {
      kind = 'waiting';
      continue;
    }

    let message: ToolMessage | undefined;
    if (item.type === 'tool_call' && isRecord(content) && typeof content.call_id === 'string') {
      message = item as ToolMessage;
    } else if (
      item.type === 'acp_tool_call' &&
      isRecord(content) &&
      isRecord(content.update) &&
      typeof content.update.tool_call_id === 'string'
    ) {
      message = item as ToolMessage;
    } else if (item.type === 'tool_group' && Array.isArray(content)) {
      message = {
        ...item,
        content: content.filter((tool) => isRecord(tool) && typeof tool.call_id === 'string'),
      } as ToolMessage;
    }
    if (!message) continue;

    const normalizedTools = normalizeToolMessages([message]);
    if (normalizedTools.length === 0) continue;
    kind = 'waiting';
    for (const tool of normalizedTools) {
      const key = `${item.type === 'acp_tool_call' ? 'acp' : 'call'}:${tool.key}`;
      tools.set(key, tool);
    }
  }

  const activeTools = [...tools.values()].filter((tool) => tool.status === 'running' || tool.status === 'pending');
  if (activeTools.length > 0) {
    return { kind: 'tool', tools: activeTools.map((tool) => tool.name).filter((name) => typeof name === 'string') };
  }
  return { kind };
}
