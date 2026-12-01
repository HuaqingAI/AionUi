/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { ipcBridge } from '@/common';
import { isBackendHttpError } from '@/common/adapter/httpBridge';
import type { TChatConversation } from '@/common/config/storage';
import { mutate } from 'swr';

const recoverySnapshots = new WeakMap<object, Map<string, Promise<TChatConversation | null>>>();

export async function getConversationOrNull(conversation_id: string): Promise<TChatConversation | null> {
  try {
    return await ipcBridge.conversation.get.invoke({ id: conversation_id });
  } catch (error) {
    if (isBackendHttpError(error) && error.status === 404 && error.code === 'NOT_FOUND') {
      return null;
    }
    throw error;
  }
}

export async function refreshConversationCache(conversation_id: string): Promise<void> {
  const conversation = await getConversationOrNull(conversation_id);
  if (!conversation) return;

  await mutate<TChatConversation>(`conversation/${conversation_id}`, conversation, false);
}

/** Share an authoritative read across consumers of the same recovery signal. */
export function getConversationRecoverySnapshot(
  conversation_id: string,
  recovery: object
): Promise<TChatConversation | null> {
  let snapshots = recoverySnapshots.get(recovery);
  if (!snapshots) {
    snapshots = new Map();
    recoverySnapshots.set(recovery, snapshots);
  }
  const existing = snapshots.get(conversation_id);
  if (existing) return existing;
  const snapshot = getConversationOrNull(conversation_id);
  snapshots.set(conversation_id, snapshot);
  return snapshot;
}
