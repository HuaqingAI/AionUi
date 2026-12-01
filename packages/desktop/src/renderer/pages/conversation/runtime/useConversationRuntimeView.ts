/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { ipcBridge } from '@/common';
import type { TConversationRuntimeSummary } from '@/common/config/storage';
import {
  reconcileGeneratingFromRuntime,
  reconcileRecoveredConversationRuntime,
  reconcileWaitingConfirmationFromRuntime,
} from '@/renderer/pages/conversation/GroupedHistory/hooks/useConversationListSync';
import {
  getConversationOrNull,
  getConversationRecoverySnapshot,
} from '@/renderer/pages/conversation/utils/conversationCache';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import {
  conversationDeleted,
  getConversationRuntimeViewSnapshot,
  hydrateFailed,
  hydrateStarted,
  hydrateSucceeded,
  localSendAccepted,
  localSendFailed,
  localSendStarted,
  localRestartFailed,
  localRestartStarted,
  localRestartSucceeded,
  localStopAcknowledged,
  localStopRequested,
  resetLocalGate,
  subscribeConversationRuntimeView,
  turnCompleted,
  type ConversationRuntimeView,
  type ConversationRuntimeViewLogEntry,
  type ConversationRuntimeSendFailure,
} from './conversationRuntimeViewStore';

type UseConversationRuntimeViewReturn = {
  view: ConversationRuntimeView;
  hydrated: boolean;
  state: ConversationRuntimeView['state'];
  isProcessing: boolean;
  canSendMessage: boolean;
  activeTurnId: string | null;
  supportsMidturnDelivery: boolean;
  markSendStarted: () => void;
  markSendAccepted: (turn_id: string, runtime: TConversationRuntimeSummary, msg_id?: string) => void;
  markSendFailed: (failure: ConversationRuntimeSendFailure) => void;
  markStopRequested: (turn_id: string) => void;
  markStopAcknowledged: (turn_id: string, runtime: TConversationRuntimeSummary) => void;
  markRestartStarted: () => void;
  markRestartSucceeded: (runtime: TConversationRuntimeSummary) => void;
  markRestartFailed: (runtime: TConversationRuntimeSummary | null, reason: string) => void;
  resetLocalGate: (reason: string) => void;
};

const normalizeReason = (reason: string): string => reason.trim().slice(0, 200) || 'unknown';

const logConversationRuntimeView = (entry: ConversationRuntimeViewLogEntry): void => {
  const rendererLogger = ipcBridge.application?.writeRendererLog;
  if (!rendererLogger) {
    return;
  }

  void rendererLogger
    .invoke({
      level: entry.level,
      tag: 'conversationRuntimeView',
      message: entry.event,
      data: entry.data,
    })
    .catch(() => {});
};

const flushRuntimeViewLogs = (logs: ConversationRuntimeViewLogEntry[]): void => {
  logs.forEach(logConversationRuntimeView);
};

const getRuntimeOrNull = (runtime: TConversationRuntimeSummary | undefined): TConversationRuntimeSummary | null =>
  runtime && typeof runtime.is_processing === 'boolean' ? runtime : null;

export const useConversationRuntimeView = (conversation_id: string): UseConversationRuntimeViewReturn => {
  const getSnapshot = useCallback(() => getConversationRuntimeViewSnapshot(conversation_id), [conversation_id]);
  const view = useSyncExternalStore(subscribeConversationRuntimeView, getSnapshot, getSnapshot);

  useEffect(() => {
    if (!conversation_id) {
      return;
    }

    let cancelled = false;
    let requestSequence = 0;
    let streamRevision = 0;
    flushRuntimeViewLogs(hydrateStarted(conversation_id));

    const hydrate = (recovery?: object): void => {
      const sequence = ++requestSequence;
      const revision = streamRevision;
      const before = getConversationRuntimeViewSnapshot(conversation_id);
      const snapshot = recovery
        ? getConversationRecoverySnapshot(conversation_id, recovery)
        : getConversationOrNull(conversation_id);
      void snapshot
        .then((conversation) => {
          // A local send, stop, completion or newer read owns the view now.
          if (
            cancelled ||
            sequence !== requestSequence ||
            revision !== streamRevision ||
            getConversationRuntimeViewSnapshot(conversation_id) !== before
          ) {
            return;
          }
          const runtime = getRuntimeOrNull(conversation?.runtime);
          flushRuntimeViewLogs(hydrateSucceeded(conversation_id, runtime));
          if (runtime) {
            if (recovery) {
              reconcileRecoveredConversationRuntime(conversation_id, runtime, before.activeTurnId);
            } else {
              reconcileGeneratingFromRuntime(conversation_id, runtime.is_processing === true);
              reconcileWaitingConfirmationFromRuntime(conversation_id, runtime.pending_confirmations ?? 0);
            }
          }
        })
        .catch((error: unknown) => {
          if (
            cancelled ||
            sequence !== requestSequence ||
            revision !== streamRevision ||
            getConversationRuntimeViewSnapshot(conversation_id) !== before
          ) {
            return;
          }
          const reason = error instanceof Error ? error.message : String(error);
          flushRuntimeViewLogs(hydrateFailed(conversation_id, normalizeReason(reason)));
        });
    };

    hydrate();
    const disposeStream = ipcBridge.conversation.responseStream?.on((message) => {
      if (message.conversation_id === conversation_id) streamRevision++;
    });
    const disposeRecovery = ipcBridge.realtime?.recovery?.on((event) => hydrate(event));

    return () => {
      cancelled = true;
      disposeStream?.();
      disposeRecovery?.();
    };
  }, [conversation_id]);

  useEffect(() => {
    if (!conversation_id) {
      return;
    }

    const turnCompletedEmitter = ipcBridge.conversation.turnCompleted;
    const listChangedEmitter = ipcBridge.conversation.listChanged;
    if (!turnCompletedEmitter || !listChangedEmitter) {
      return;
    }

    const disposeTurnCompleted = turnCompletedEmitter.on((event) => {
      if (event.session_id !== conversation_id) {
        return;
      }
      flushRuntimeViewLogs(turnCompleted(conversation_id, event.turn_id, event.runtime));
    });

    const disposeListChanged = listChangedEmitter.on((event) => {
      if (event.conversation_id !== conversation_id || event.action !== 'deleted') {
        return;
      }
      flushRuntimeViewLogs(conversationDeleted(conversation_id));
    });

    return () => {
      disposeTurnCompleted();
      disposeListChanged();
    };
  }, [conversation_id]);

  const markSendStarted = useCallback(() => {
    flushRuntimeViewLogs(localSendStarted(conversation_id));
  }, [conversation_id]);

  const markSendAccepted = useCallback(
    (turn_id: string, runtime: TConversationRuntimeSummary, msg_id?: string) => {
      flushRuntimeViewLogs(localSendAccepted(conversation_id, turn_id, runtime, msg_id));
      reconcileGeneratingFromRuntime(conversation_id, runtime.is_processing === true);
    },
    [conversation_id]
  );

  const markSendFailed = useCallback(
    (failure: ConversationRuntimeSendFailure) => {
      flushRuntimeViewLogs(
        localSendFailed(conversation_id, {
          ...failure,
          reason: normalizeReason(failure.reason),
        })
      );
    },
    [conversation_id]
  );

  const markStopRequested = useCallback(
    (turn_id: string) => {
      flushRuntimeViewLogs(localStopRequested(conversation_id, turn_id));
    },
    [conversation_id]
  );

  const markStopAcknowledged = useCallback(
    (turn_id: string, runtime: TConversationRuntimeSummary) => {
      flushRuntimeViewLogs(localStopAcknowledged(conversation_id, turn_id, runtime));
    },
    [conversation_id]
  );

  const markRestartStarted = useCallback(() => {
    flushRuntimeViewLogs(localRestartStarted(conversation_id));
  }, [conversation_id]);

  const markRestartSucceeded = useCallback(
    (runtime: TConversationRuntimeSummary) => {
      flushRuntimeViewLogs(localRestartSucceeded(conversation_id, runtime));
    },
    [conversation_id]
  );

  const markRestartFailed = useCallback(
    (runtime: TConversationRuntimeSummary | null, reason: string) => {
      flushRuntimeViewLogs(localRestartFailed(conversation_id, runtime, normalizeReason(reason)));
    },
    [conversation_id]
  );

  const resetLocalRuntimeGate = useCallback(
    (reason: string) => {
      flushRuntimeViewLogs(resetLocalGate(conversation_id, normalizeReason(reason)));
    },
    [conversation_id]
  );

  return {
    view,
    hydrated: view.hydrated,
    state: view.state,
    isProcessing: view.isProcessing,
    canSendMessage: view.canSendMessage,
    activeTurnId: view.activeTurnId,
    supportsMidturnDelivery: view.supportsMidturnDelivery,
    markSendStarted,
    markSendAccepted,
    markSendFailed,
    markStopRequested,
    markStopAcknowledged,
    markRestartStarted,
    markRestartSucceeded,
    markRestartFailed,
    resetLocalGate: resetLocalRuntimeGate,
  };
};

export const logStreamTerminalObserved = (
  conversation_id: string,
  turn_id: string | undefined,
  platform: 'acp' | 'aionrs',
  stream_type: string
): void => {
  const rendererLogger = ipcBridge.application?.writeRendererLog;
  if (!rendererLogger) {
    return;
  }

  void rendererLogger
    .invoke({
      level: 'info',
      tag: 'conversationRuntimeView',
      message: 'stream_terminal_observed',
      data: {
        conversation_id,
        turn_id,
        platform,
        stream_type,
      },
    })
    .catch(() => {});
};
