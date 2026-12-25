/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type { IConversationArtifact } from '@/common/adapter/ipcBridge';
import type { IMessageAcpToolCall, IMessageToolCall, IMessageToolGroup, TMessage } from '@/common/chat/chatLib';
import { useConversationContextSafe } from '@/renderer/hooks/context/ConversationContext';
import { useConversationRuntimeView } from '@/renderer/pages/conversation/runtime/useConversationRuntimeView';
import { getChatSurfaceWidthClass } from '@/renderer/pages/conversation/utils/chatSurfaceWidth';
import { getConversationTurnStart } from '@/renderer/pages/conversation/utils/conversationTurnClock';
import { iconColors } from '@/renderer/styles/colors';
import { CHAT_MESSAGE_JUMP_EVENT, type ChatMessageJumpDetail } from '@/renderer/utils/chat/chatMinimapEvents';
import {
  resolveConversationMessageTurnId,
  useConversationTurnIndex,
} from '@/renderer/services/runtime/conversationTurnIndex';
import {
  useConversationOrderProjection,
  type ProjectedOrderMessage,
} from '@/renderer/services/runtime/ConversationOrder';
import { Image } from '@arco-design/web-react';
import { Down } from '@icon-park/react';
import MessageAcpPermission from '@renderer/pages/conversation/Messages/acp/MessageAcpPermission';
import MessageQuestion from '../MessageQuestion';
import MessagePermission from '../components/MessagePermission';
import MessageAcpTerminalOutput from '@renderer/pages/conversation/Messages/acp/MessageAcpTerminalOutput';
import MessageAcpToolCall from '@renderer/pages/conversation/Messages/acp/MessageAcpToolCall';
import classNames from 'classnames';
import React, { createContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';
import '../messages.css';
import HOC from '@renderer/utils/ui/HOC';
import type { FileChangeInfo } from '../MessageFileChanges';
import MessageFileChanges, { parseDiff } from '../MessageFileChanges';
import { useConversationArtifacts } from '../artifacts';
import { MessageAnchorRail } from '../anchorRail';
import {
  useLoadAnchorMessageWindow,
  useLoadPreviousMessagePage,
  useMessageList,
  useMessageListLoading,
  useMessagePaginationState,
} from '../hooks';
import MessageAgentStatus from '../components/MessageAgentStatus';
import MessageTips from '../components/MessageTips';
import MessageToolCall from '../components/MessageToolCall';
import MessageToolGroup from '../components/MessageToolGroup';
import MessageToolGroupSummary from '../components/MessageToolGroupSummary';
import MessageCronTrigger from '../components/MessageCronTrigger';
import MessageSkillSuggest from '../components/MessageSkillSuggest';
import MessageText from '../components/MessageText';
import MessageThinking from '../components/MessageThinking';
import type { WriteFileResult } from '../types';
import { useAutoScroll } from '../useAutoScroll';
import SelectionReplyButton from '../components/SelectionReplyButton';
import TurnProcess from './TurnProcess';
import { groupMessageTurns, type MessageTurn } from './turns';
import { getTurnActivity } from './turnActivity';
import { useTurnHistory } from './useTurnHistory';

type IMessageVO =
  | TMessage
  | { type: 'file_summary'; id: string; diffs: FileChangeInfo[]; sourceMessageIds: string[]; created_at: number }
  | {
      type: 'tool_summary';
      id: string;
      messages: Array<IMessageToolGroup | IMessageAcpToolCall | IMessageToolCall>;
      sourceMessageIds: string[];
      created_at: number;
    };
type IArtifactVO = { type: 'artifact'; id: string; artifact: IConversationArtifact; created_at: number };
type IProcessedItem = IMessageVO | IArtifactVO;

type CompactAcpToolCallContent = IMessageAcpToolCall['content'] & {
  _compact?: {
    truncated?: boolean;
  };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasRenderableAcpDiff = (message: IMessageAcpToolCall): boolean => {
  const content = message.content as CompactAcpToolCallContent | undefined;
  if (!content?.update) return false;

  // Compact history may truncate either side of a diff, making its line counts unreliable.
  if (content._compact?.truncated === true) return false;

  const updateContent: unknown = content.update.content;
  if (!Array.isArray(updateContent)) return false;

  const contentItems = updateContent.filter(isRecord);
  if (contentItems.length !== updateContent.length) return false;

  const diffItems = contentItems.filter((item) => item.type === 'diff');
  return (
    diffItems.length > 0 &&
    diffItems.every(
      (item) =>
        typeof item.path === 'string' &&
        item.path.trim().length > 0 &&
        (typeof item.old_text === 'string' || typeof item.new_text === 'string')
    )
  );
};

const isWriteFileResult = (value: unknown): value is WriteFileResult =>
  isRecord(value) &&
  'file_diff' in value &&
  typeof value.file_diff === 'string' &&
  value.file_diff.length > 0 &&
  'file_name' in value &&
  typeof value.file_name === 'string';

type ConversationLocationState = {
  targetMessageId?: string;
  fromConversationSearch?: boolean;
};

const getProcessedItemSourceMessageIds = (item: IProcessedItem): string[] => {
  if ('type' in item && item.type === 'artifact') {
    return [item.id];
  }
  if ('type' in item && item.type === 'tool_summary') {
    return item.sourceMessageIds;
  }
  if ('type' in item && item.type === 'file_summary') {
    return item.sourceMessageIds;
  }
  const sourceIds = (item as ProjectedOrderMessage).sourceMessageIds;
  return sourceIds?.length ? [...new Set([item.id, ...sourceIds])] : [item.id];
};

const matchesTargetMessage = (item: IProcessedItem, targetMessageId?: string): boolean => {
  if (!targetMessageId) {
    return false;
  }
  return getProcessedItemSourceMessageIds(item).includes(targetMessageId);
};

const getProcessedItemAnchorId = (item: IProcessedItem): string => {
  if (item.type === 'tool_summary' || item.type === 'file_summary') return item.sourceMessageIds[0] || item.id;
  return item.id;
};

const getProcessedItemCreatedAt = (item: IProcessedItem): number => {
  if ('type' in item && ['file_summary', 'tool_summary', 'artifact'].includes(item.type)) {
    return item.created_at;
  }
  return item.created_at ?? 0;
};

const getTurnIdentityKeys = (turn: MessageTurn<IProcessedItem>): string[] =>
  turn.turnId ? [`host-turn:${turn.turnId}`, ...turn.sourceMessageIds] : turn.sourceMessageIds;

const highlightStyle: React.CSSProperties = {
  backgroundColor: 'var(--color-aou-1)',
  boxShadow: '0 0 0 1px var(--color-aou-6-brand) inset',
  borderRadius: '12px',
};

const getUnhandledMessageType = (_message: never): string => 'unknown';

// Image preview context
export const ImagePreviewContext = createContext<{ inPreviewGroup: boolean }>({ inPreviewGroup: false });

const MessageListSkeleton: React.FC<{ rowWidthClass: string }> = ({ rowWidthClass }) => {
  const rows = [
    { align: 'left', bubbleWidth: '100%', lines: [72, 58, 64] },
    { align: 'right', bubbleWidth: '82%', lines: [54, 48] },
    { align: 'left', bubbleWidth: '100%', lines: [68, 76, 44] },
    { align: 'left', bubbleWidth: '100%', lines: [46, 52] },
    { align: 'right', bubbleWidth: '78%', lines: [60, 42, 36] },
    { align: 'left', bubbleWidth: '100%', lines: [74, 62] },
    { align: 'right', bubbleWidth: '84%', lines: [52, 66] },
    { align: 'left', bubbleWidth: '100%', lines: [64, 56, 40] },
    { align: 'right', bubbleWidth: '80%', lines: [58, 46] },
  ] as const;

  return (
    <div
      className='flex-1 h-full overflow-y-auto pb-10px box-border'
      data-testid='message-list-skeleton'
      style={{ minHeight: '100%' }}
    >
      <div className='min-h-full flex flex-col justify-between py-10px box-border'>
        {rows.map((row, index) => (
          <div
            key={index}
            className={classNames(`${rowWidthClass} min-w-0 flex items-start message-item px-8px m-t-10px`, {
              'justify-start': row.align === 'left',
              'justify-end': row.align === 'right',
            })}
          >
            <div
              className='flex-none min-w-0 rd-16px p-14px'
              style={{
                width: row.bubbleWidth,
                maxWidth: '100%',
                background: 'var(--color-fill-1)',
                border: '1px solid var(--color-border-2)',
              }}
            >
              <div className='flex flex-col gap-10px'>
                {row.lines.map((width, lineIndex) => (
                  <div
                    key={lineIndex}
                    className='h-12px rd-999px'
                    style={{
                      width: `${width}%`,
                      background:
                        'linear-gradient(90deg, var(--color-fill-2) 0%, var(--color-fill-3) 50%, var(--color-fill-2) 100%)',
                      backgroundSize: '200% 100%',
                      animation: 'message-list-skeleton-shimmer 1.4s ease-in-out infinite',
                    }}
                  />
                ))}
              </div>
            </div>
          </div>
        ))}
      </div>
      <style>{`
        @keyframes message-list-skeleton-shimmer {
          0% { background-position: 200% 0; }
          100% { background-position: -200% 0; }
        }
      `}</style>
    </div>
  );
};

const MessageItem: React.FC<{
  message: TMessage;
  highlighted?: boolean;
  rowWidthClass: string;
  showCopyRow?: boolean;
  isLastMessage?: boolean;
  hasForkAnchor?: boolean;
  turnTexts?: string[];
}> = React.memo(
  HOC((props) => {
    const { message, highlighted, rowWidthClass } = props as {
      message: TMessage;
      highlighted?: boolean;
      rowWidthClass: string;
    };
    return (
      <div
        id={`message-${message.id}`}
        data-testid={`message-${message.type}-${message.position}`}
        data-message-type={message.type}
        data-message-position={message.position}
        className={classNames(
          `${rowWidthClass} min-w-0 flex items-start message-item [&>div]:max-w-full px-8px m-t-10px`,
          message.type,
          {
            'justify-center': message.position === 'center',
            'justify-end': message.position === 'right',
            'justify-start': message.position === 'left',
          }
        )}
        style={highlighted ? highlightStyle : undefined}
      >
        {props.children}
      </div>
    );
  })(
    ({
      message,
      showCopyRow,
      isLastMessage,
      hasForkAnchor,
      turnTexts,
    }: {
      message: TMessage;
      highlighted?: boolean;
      rowWidthClass: string;
      showCopyRow?: boolean;
      isLastMessage?: boolean;
      hasForkAnchor?: boolean;
      turnTexts?: string[];
    }) => {
      const { t } = useTranslation();
      switch (message.type) {
        case 'text':
          return (
            <MessageText
              message={message}
              showCopyRow={showCopyRow}
              isLastMessage={isLastMessage}
              hasForkAnchor={hasForkAnchor}
              turnTexts={turnTexts}
            ></MessageText>
          );
        case 'tips':
          return <MessageTips message={message}></MessageTips>;
        case 'tool_call':
          return <MessageToolCall message={message}></MessageToolCall>;
        case 'tool_group':
          return <MessageToolGroup message={message}></MessageToolGroup>;
        case 'agent_status':
          return <MessageAgentStatus message={message}></MessageAgentStatus>;
        case 'permission':
          return <MessagePermission message={message}></MessagePermission>;
        case 'acp_permission':
          return <MessageAcpPermission message={message}></MessageAcpPermission>;
        case 'ask':
          return <MessageQuestion message={message}></MessageQuestion>;
        case 'acp_tool_call':
          return <MessageAcpToolCall message={message}></MessageAcpToolCall>;
        case 'acp_terminal_output':
          return <MessageAcpTerminalOutput message={message}></MessageAcpTerminalOutput>;
        case 'thinking':
          return <MessageThinking message={message}></MessageThinking>;
        // Both are filtered out of `processedList` above and never reach this
        // switch. These arms exist only to keep the `default` branch's
        // exhaustiveness check (`getUnhandledMessageType`) satisfied — a plan
        // renders in ConversationPlanBar, not as a stream row.
        case 'available_commands':
        case 'plan':
          return null;
        default:
          return <div>{t('messages.unknownMessageType', { type: getUnhandledMessageType(message) })}</div>;
      }
    }
  ),
  (prev, next) =>
    prev.message.id === next.message.id &&
    prev.message.content === next.message.content &&
    prev.message.position === next.message.position &&
    prev.message.type === next.message.type &&
    prev.highlighted === next.highlighted &&
    prev.rowWidthClass === next.rowWidthClass &&
    prev.showCopyRow === next.showCopyRow &&
    prev.isLastMessage === next.isLastMessage &&
    prev.hasForkAnchor === next.hasForkAnchor &&
    // Compare by content: the map is rebuilt per render, so reference equality
    // would defeat the memo for the one row that carries the copy button.
    (prev.turnTexts === next.turnTexts ||
      (prev.turnTexts?.length === next.turnTexts?.length &&
        (prev.turnTexts ?? []).every((segment, i) => segment === next.turnTexts?.[i])))
);

const MessageList: React.FC<{
  className?: string;
  emptySlot?: React.ReactNode;
  topSlot?: React.ReactNode;
}> = ({ emptySlot, topSlot }) => {
  const list = useMessageList();
  const isMessageListLoading = useMessageListLoading();
  const pagination = useMessagePaginationState();
  const artifacts = useConversationArtifacts();
  const conversationContext = useConversationContextSafe();
  const rowWidthClass = getChatSurfaceWidthClass();
  const loadAnchorMessageWindow = useLoadAnchorMessageWindow(conversationContext?.conversation_id);
  // While the agent is still streaming, the in-progress turn's last text keeps
  // moving down, so we defer its copy/timestamp row until the turn finishes to
  // avoid the row flashing in and the layout reflowing mid-stream.
  const {
    isProcessing,
    activeTurnId,
    view: runtimeView,
  } = useConversationRuntimeView(conversationContext?.conversation_id ?? '');
  const turnIndex = useConversationTurnIndex(conversationContext?.conversation_id ?? '');
  const { t } = useTranslation();
  const location = useLocation();
  const locationState = (location.state || {}) as ConversationLocationState;
  const targetMessageId = locationState.targetMessageId;
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | undefined>();
  const handledTargetKeyRef = useRef<string>('');
  const loadingTargetKeyRef = useRef<string>('');
  const scrollerElementRef = useRef<HTMLDivElement | null>(null);
  const contentElementRef = useRef<HTMLDivElement | null>(null);
  const [processExpansion, setProcessExpansion] = useState<Map<string, boolean>>(() => new Map());
  const previousRunningRef = useRef(new Set<string>());
  const previousConversationRef = useRef(conversationContext?.conversation_id);
  const pendingRevealRef = useRef<string | undefined>(undefined);
  const previousPageRequestRef = useRef<object | null>(null);
  const [isLoadingPreviousPage, setIsLoadingPreviousPage] = useState(false);
  const [pendingTurnHistoryMessageId, setPendingTurnHistoryMessageId] = useState<string>();
  const automaticHistoryCursorsRef = useRef(new Set<string>());
  const preserveProjectionPositionRef = useRef<() => void>(() => {});
  const projectionAnchorRef = useRef<{ messageId: string; top: number } | undefined>(undefined);
  const beforeOrderProjection = useCallback(() => {
    const scroller = scrollerElementRef.current;
    if (!scroller || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 100) return;
    const top = scroller.getBoundingClientRect().top;
    const anchor = Array.from(scroller.querySelectorAll<HTMLElement>('[id^="message-"]')).find(
      (element) => element.getBoundingClientRect().bottom > top
    );
    if (anchor)
      projectionAnchorRef.current = {
        messageId: anchor.id.slice('message-'.length),
        top: anchor.getBoundingClientRect().top,
      };
    preserveProjectionPositionRef.current();
  }, []);
  const { messages: orderedList } = useConversationOrderProjection(
    conversationContext?.conversation_id ?? '',
    list,
    beforeOrderProjection
  );

  // Pre-process message list to group tool outputs into summary cards
  const processedList = useMemo(() => {
    const result: Array<IMessageVO> = [];
    let diffsChanges: FileChangeInfo[] = [];
    let diffsSourceMessageIds: string[] = [];
    let toolList: Array<IMessageToolGroup | IMessageAcpToolCall | IMessageToolCall> = [];
    let toolSourceMessageIds: string[] = [];

    const pushFileDiffChanges = (changes: FileChangeInfo, sourceMessageId: string, created_at: number) => {
      if (!diffsChanges.length) {
        diffsSourceMessageIds = [];
        result.push({
          type: 'file_summary',
          id: `summary-${sourceMessageId}`,
          diffs: diffsChanges,
          sourceMessageIds: diffsSourceMessageIds,
          created_at,
        });
      }
      diffsChanges.push(changes);
      diffsSourceMessageIds.push(sourceMessageId);
      toolList = [];
      toolSourceMessageIds = [];
    };
    const pushToolList = (message: IMessageToolGroup | IMessageAcpToolCall | IMessageToolCall) => {
      if (!toolList.length) {
        toolSourceMessageIds = [];
        result.push({
          type: 'tool_summary',
          id: `tool-summary-${message.id}`,
          messages: toolList,
          sourceMessageIds: toolSourceMessageIds,
          created_at: message.created_at ?? 0,
        });
      }
      toolList.push(message);
      toolSourceMessageIds.push(...getProcessedItemSourceMessageIds(message));
      diffsChanges = [];
      diffsSourceMessageIds = [];
    };
    const pushStandaloneMessage = (message: TMessage) => {
      toolList = [];
      toolSourceMessageIds = [];
      diffsChanges = [];
      diffsSourceMessageIds = [];
      result.push(message);
    };

    let previousTurnId: string | undefined;
    for (let i = 0, len = orderedList.length; i < len; i++) {
      const message = orderedList[i];
      // Skip hidden and available_commands messages
      if (message.hidden) continue;
      if (message.type === 'available_commands') continue;
      // A plan renders in ConversationPlanBar, never in the stream. Filtered
      // here rather than rendered as null: a null row still occupies a slot.
      if (message.type === 'plan') continue;
      const turnId = resolveConversationMessageTurnId(message, turnIndex);
      if (turnId !== previousTurnId) {
        toolList = [];
        toolSourceMessageIds = [];
        diffsChanges = [];
        diffsSourceMessageIds = [];
      }
      previousTurnId = turnId;
      if (message.type === 'tool_group') {
        const writeFileResults = message.content.flatMap((item) =>
          item.name === 'WriteFile' && isWriteFileResult(item.result_display) ? [item.result_display] : []
        );
        if (writeFileResults.length > 0 && writeFileResults.length === message.content.length) {
          writeFileResults.forEach((writeFileResult) => {
            pushFileDiffChanges(
              parseDiff(writeFileResult.file_diff, writeFileResult.file_name),
              message.id,
              message.created_at ?? 0
            );
          });
          continue;
        }
        pushToolList(message);
        continue;
      }
      if (message.type === 'acp_tool_call') {
        if (hasRenderableAcpDiff(message)) {
          pushStandaloneMessage(message);
          continue;
        }
        pushToolList(message);
        continue;
      }
      if (message.type === 'tool_call') {
        pushToolList(message);
        continue;
      }
      pushStandaloneMessage(message);
    }
    const visibleArtifacts = artifacts
      .filter((artifact) => {
        if (artifact.kind === 'cron_trigger') return artifact.status === 'active';
        if (artifact.kind === 'skill_suggest') return artifact.status === 'pending';
        return false;
      })
      .map<IArtifactVO>((artifact) => ({
        type: 'artifact',
        id: artifact.id,
        artifact,
        created_at: artifact.created_at,
      }));

    // Artifacts have no observed message order. Insert them by time while
    // preserving the relative order of all projected messages and summaries.
    const timeline: IProcessedItem[] = [...result];
    for (const artifact of visibleArtifacts.toSorted((left, right) => left.created_at - right.created_at)) {
      const index = timeline.findIndex((item) => getProcessedItemCreatedAt(item) > artifact.created_at);
      if (index < 0) timeline.push(artifact);
      else timeline.splice(index, 0, artifact);
    }
    return timeline;
  }, [artifacts, orderedList, turnIndex]);
  const processedListRef = useRef(processedList);
  processedListRef.current = processedList;

  const turns = useMemo(() => {
    const sourceTurns = new Map(
      orderedList.flatMap((message) => {
        const turnId = resolveConversationMessageTurnId(message, turnIndex);
        return getProcessedItemSourceMessageIds(message).map((id) => [id, turnId] as const);
      })
    );
    return groupMessageTurns(processedList, {
      isProcessing,
      activeTurnId,
      hasMoreAfter: pagination.hasMoreAfter,
      resolveTurnId: (item) => {
        if (item.type === 'artifact') return undefined;
        if (item.type === 'tool_summary' || item.type === 'file_summary') {
          return item.sourceMessageIds.map((id) => sourceTurns.get(id)).find(Boolean);
        }
        return resolveConversationMessageTurnId(item, turnIndex);
      },
      getTurnState: (id) => {
        const state = turnIndex.records.get(id)?.state;
        // Cached running records are observations, not current backend state.
        return state === 'running' && (!isProcessing || (activeTurnId && id !== activeTurnId)) ? undefined : state;
      },
    });
  }, [activeTurnId, isProcessing, orderedList, pagination.hasMoreAfter, processedList, turnIndex]);

  useLayoutEffect(() => {
    const anchor = projectionAnchorRef.current;
    const scroller = scrollerElementRef.current;
    if (!anchor || !scroller) return;
    projectionAnchorRef.current = undefined;
    if (document.getElementById(`message-${anchor.messageId}`)) return;
    // A verified split may move the original parent into a folded process.
    // Preserve its visible descendant, or the process header, in that case.
    let replacement: HTMLElement | null = null;
    for (const item of processedList) {
      if (matchesTargetMessage(item, anchor.messageId))
        replacement = document.getElementById(`message-${getProcessedItemAnchorId(item)}`);
      if (replacement) break;
    }
    if (!replacement) {
      const turn = turns.find((entry) => entry.sourceMessageIds.includes(anchor.messageId));
      if (turn) replacement = document.getElementById(`turn-${turn.id}`);
    }
    if (replacement) scroller.scrollTop += replacement.getBoundingClientRect().top - anchor.top;
  }, [orderedList, processedList, turns]);

  // Follow-up user messages split display rows, but share one execution disclosure.
  const processTurns = useMemo(() => {
    const byIdentity = new Map<string, MessageTurn<IProcessedItem> & { isCompleted: boolean }>();
    const bySegment = new Map<string, MessageTurn<IProcessedItem> & { isCompleted: boolean }>();
    for (const turn of turns) {
      if (turn.kind !== 'turn') continue;
      const identity = turn.turnId ?? turn.id;
      let processTurn = byIdentity.get(identity);
      if (!processTurn) {
        processTurn = { ...turn, items: [], processItems: [], finalItems: [], sourceMessageIds: [], isCompleted: true };
        byIdentity.set(identity, processTurn);
      }
      processTurn.isCompleted &&= turn.state === 'completed';
      processTurn.items.push(...turn.items);
      processTurn.processItems.push(...turn.processItems);
      processTurn.finalItems.push(...turn.finalItems);
      processTurn.sourceMessageIds.push(...turn.sourceMessageIds);
      bySegment.set(turn.id, processTurn);
    }
    return bySegment;
  }, [turns]);

  // The answer's copy action copies only the visible answer, including all of
  // its trailing text blocks, rather than the progress text inside the process.
  const { aiCopyRowTextIds, aiTurnTextsById } = useMemo(() => {
    const ids = new Set<string>();
    const texts = new Map<string, string[]>();
    for (const turn of turns) {
      if (turn.isRunning) continue;
      const answers = turn.finalItems.filter((item) => item.type === 'text' && item.position === 'left');
      const last = answers.at(-1);
      if (!last) continue;
      ids.add(last.id);
      texts.set(
        last.id,
        answers.flatMap((item) => (item.type === 'text' ? [item.content.content] : []))
      );
    }
    return { aiCopyRowTextIds: ids, aiTurnTextsById: texts };
  }, [turns]);

  // The last REAL message in the visible timeline (pseudo entries like
  // file/tool summaries don't count). HEAD-fork backends (claude/ACP) only
  // show the fork entry point here — see `isForkEnabled`.
  const lastMessageId = useMemo(() => {
    for (let i = processedList.length - 1; i >= 0; i--) {
      const item = processedList[i];
      if (
        'type' in item &&
        (item.type === 'file_summary' || item.type === 'tool_summary' || item.type === 'artifact')
      ) {
        continue;
      }
      return (item as TMessage).id;
    }
    return undefined;
  }, [processedList]);

  // Mirror of the server's fork-anchor resolution ("nearest backend_turn_id at
  // or before the message"): a message is mid-history forkable once ANY message
  // at-or-before it carries a turn anchor. Legacy/copied rows before the first
  // anchor stay un-forkable and their entry is hidden instead of 422-ing.
  const forkAnchoredIds = useMemo(() => {
    const ids = new Set<string>();
    let seenAnchor = false;
    for (const item of processedList) {
      if (
        'type' in item &&
        (item.type === 'file_summary' || item.type === 'tool_summary' || item.type === 'artifact')
      ) {
        continue;
      }
      const message = item as TMessage;
      if (message.backend_turn_id) seenAnchor = true;
      if (seenAnchor) ids.add(message.id);
    }
    return ids;
  }, [processedList]);

  // Use auto-scroll hook
  const {
    handleScrollerRef,
    handleContentRef,
    handleScroll,
    handleWheel,
    handlePointerDown,
    showScrollButton,
    scrollToBottom,
    scrollElementIntoView,
    hideScrollButton,
    preserveScrollAnchor,
  } = useAutoScroll({
    messages: list,
    itemCount: processedList.length,
  });

  const preserveReadingPosition = useCallback(() => {
    const scroller = scrollerElementRef.current;
    if (!scroller) return;
    const top = scroller.getBoundingClientRect().top;
    const anchor = Array.from(scroller.querySelectorAll<HTMLElement>('[id^="message-"]')).find(
      (element) => element.getBoundingClientRect().bottom > top
    );
    preserveScrollAnchor?.(anchor ?? null);
  }, [preserveScrollAnchor]);
  preserveProjectionPositionRef.current = preserveReadingPosition;
  const loadPreviousMessagePage = useLoadPreviousMessagePage(
    conversationContext?.conversation_id,
    preserveReadingPosition
  );
  const turnHistory = useTurnHistory(conversationContext?.conversation_id, preserveReadingPosition);

  const setTurnExpanded = useCallback((turn: MessageTurn<IProcessedItem>, expanded: boolean) => {
    setProcessExpansion((current) => {
      const next = new Map(current);
      for (const id of getTurnIdentityKeys(turn)) next.set(id, expanded);
      return next;
    });
  }, []);

  const getTurnHistoryDirections = useCallback(
    (turn: MessageTurn<IProcessedItem>) => {
      const position = turns.findIndex((entry) => entry.id === turn.id);
      const lastPosition = turn.turnId
        ? turns.findLastIndex((entry) => entry.kind === 'turn' && entry.turnId === turn.turnId)
        : position;
      const isBoundary = (message: TMessage) =>
        !message.hidden &&
        message.position === 'right' &&
        (!turn.turnId || resolveConversationMessageTurnId(message, turnIndex) !== turn.turnId);
      const hasBoundary = (entry: MessageTurn<IProcessedItem>) =>
        entry.items.some(
          (item) =>
            item.type !== 'tool_summary' && item.type !== 'file_summary' && item.type !== 'artifact' && isBoundary(item)
        );
      const hasHistoryAnchor = turn.sourceMessageIds.length > 0;
      const before = hasHistoryAnchor && pagination.hasMoreBefore && !turns.slice(0, position).some(hasBoundary);
      const after = hasHistoryAnchor && pagination.hasMoreAfter && !turns.slice(lastPosition + 1).some(hasBoundary);
      return { before, after, isBoundary };
    },
    [pagination.hasMoreAfter, pagination.hasMoreBefore, turnIndex, turns]
  );

  const loadTurnHistory = useCallback(
    (turn: MessageTurn<IProcessedItem>) => {
      if (turn.sourceMessageIds.length === 0) return;
      if (previousPageRequestRef.current || pagination.isLoadingBefore) {
        setPendingTurnHistoryMessageId(turn.sourceMessageIds[0]);
        return;
      }
      const { before, after, isBoundary } = getTurnHistoryDirections(turn);
      void turnHistory.load({
        messageId: turn.sourceMessageIds[0],
        before,
        after,
        isBoundary,
      });
    },
    [getTurnHistoryDirections, pagination.isLoadingBefore, turnHistory.load]
  );

  useEffect(() => {
    if (!pendingTurnHistoryMessageId || isLoadingPreviousPage || pagination.isLoadingBefore) return;
    setPendingTurnHistoryMessageId(undefined);
    const turn = turns.find((entry) => entry.sourceMessageIds.includes(pendingTurnHistoryMessageId));
    if (turn) loadTurnHistory(turn);
  }, [isLoadingPreviousPage, loadTurnHistory, pagination.isLoadingBefore, pendingTurnHistoryMessageId, turns]);

  // Older history has no recorded turn clock. Estimate only when the loaded
  // messages include the user boundary and the final answer of the whole turn.
  const estimatedTurnDurations = useMemo(() => {
    const timings = new Map<string, { startedAt?: number; completedAt?: number; partial?: boolean }>();
    let precedingUser: TMessage | undefined;
    for (const turn of turns) {
      if (turn.kind === 'standalone') {
        const message = turn.items[0];
        if ('position' in message && message.position === 'right') precedingUser = message as TMessage;
        continue;
      }
      const key = turn.turnId ?? turn.id;
      const timing = timings.get(key) ?? {};
      const directions = getTurnHistoryDirections(turn);
      timing.partial ||= directions.before || directions.after || turn.isRunning || turn.state === 'incomplete';
      const userTurnId = precedingUser && resolveConversationMessageTurnId(precedingUser, turnIndex);
      const startedAt = precedingUser?.created_at;
      if (
        startedAt !== undefined &&
        Number.isFinite(startedAt) &&
        startedAt > 0 &&
        (!turn.turnId || !userTurnId || turn.turnId === userTurnId)
      ) {
        timing.startedAt = Math.min(timing.startedAt ?? startedAt, startedAt);
      }
      if (!turn.isRunning && turn.state !== 'incomplete' && !turn.hasLaterSegment) {
        for (const item of turn.finalItems) {
          if (item.type !== 'text' || item.position === 'right') continue;
          const completedAt = item.created_at;
          if (completedAt !== undefined && Number.isFinite(completedAt) && completedAt > 0) {
            timing.completedAt = Math.max(timing.completedAt ?? completedAt, completedAt);
          }
        }
      }
      timings.set(key, timing);
    }
    const durations = new Map<string, number>();
    for (const [key, timing] of timings) {
      if (
        timing.startedAt !== undefined &&
        timing.completedAt !== undefined &&
        !timing.partial &&
        timing.completedAt >= timing.startedAt
      ) {
        durations.set(key, timing.completedAt - timing.startedAt);
      }
    }
    return durations;
  }, [getTurnHistoryDirections, turnIndex, turns]);

  useEffect(() => {
    if (previousConversationRef.current === conversationContext?.conversation_id) return;
    previousConversationRef.current = conversationContext?.conversation_id;
    setProcessExpansion(new Map());
    previousRunningRef.current = new Set();
    previousPageRequestRef.current = null;
    setIsLoadingPreviousPage(false);
    setPendingTurnHistoryMessageId(undefined);
    automaticHistoryCursorsRef.current.clear();
  }, [conversationContext?.conversation_id]);

  useEffect(
    () => () => {
      previousPageRequestRef.current = null;
    },
    [conversationContext?.conversation_id]
  );

  useLayoutEffect(() => {
    const previous = previousRunningRef.current;
    for (const turn of turns) {
      if (turn.isRunning) for (const id of getTurnIdentityKeys(turn)) previous.add(id);
    }
    // Archive on completion even if the provider flushes its last text later.
    const completed = turns.filter(
      (turn) => !turn.isRunning && getTurnIdentityKeys(turn).some((id) => previous.has(id))
    );
    for (const turn of completed) for (const id of getTurnIdentityKeys(turn)) previous.delete(id);
    if (completed.length) {
      const scroller = scrollerElementRef.current;
      if (scroller && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 100)
        preserveReadingPosition();
    }
    setProcessExpansion((current) => {
      let next = current;
      for (const turn of completed) {
        for (const id of getTurnIdentityKeys(turn)) {
          if (next.get(id) === false) continue;
          if (next === current) next = new Map(current);
          next.set(id, false);
        }
      }
      return next;
    });
  }, [preserveReadingPosition, turns]);

  const revealMessage = useCallback(
    (messageId: string) => {
      const turn = turns.find((entry) => entry.sourceMessageIds.includes(messageId));
      if (!turn || turn.kind !== 'turn') return;
      setTurnExpanded(turn, true);
      loadTurnHistory(turn);
    },
    [loadTurnHistory, setTurnExpanded, turns]
  );

  useEffect(() => {
    const id = pendingRevealRef.current;
    if (!id || !turns.some((turn) => turn.sourceMessageIds.includes(id))) return;
    pendingRevealRef.current = undefined;
    revealMessage(id);
  }, [revealMessage, turns]);

  const setScrollerRef = useCallback(
    (element: HTMLDivElement | null) => {
      scrollerElementRef.current = element;
      handleScrollerRef(element);
    },
    [handleScrollerRef]
  );

  const setContentRef = useCallback(
    (element: HTMLDivElement | null) => {
      contentElementRef.current = element;
      handleContentRef(element);
    },
    [handleContentRef]
  );

  const loadPreviousMessages = useCallback(async () => {
    const scroller = scrollerElementRef.current;
    const content = contentElementRef.current;
    if (
      !scroller ||
      !content ||
      previousPageRequestRef.current ||
      isMessageListLoading ||
      pagination.isLoadingBefore ||
      pagination.isLoadingAnchor ||
      !pagination.hasMoreBefore ||
      !pagination.oldestCursor ||
      turnHistory.status.loading
    ) {
      return;
    }

    const request = {};
    previousPageRequestRef.current = request;
    setIsLoadingPreviousPage(true);
    try {
      const loaded = await loadPreviousMessagePage();
      if (loaded && previousPageRequestRef.current === request) {
        // Let the merge and scroll anchoring settle before another page or a
        // queued process disclosure can change the timeline again.
        await new Promise<void>((resolve) => {
          requestAnimationFrame(() => resolve());
        });
      }
    } finally {
      if (previousPageRequestRef.current === request) {
        previousPageRequestRef.current = null;
        setIsLoadingPreviousPage(false);
      }
    }
  }, [
    isMessageListLoading,
    loadPreviousMessagePage,
    pagination.hasMoreBefore,
    pagination.isLoadingAnchor,
    pagination.isLoadingBefore,
    pagination.oldestCursor,
    turnHistory.status.loading,
  ]);

  // Raw history pages can contain only one turn's hidden process. Fill the
  // viewport after loading, collapsing, or resizing so older turns stay reachable.
  useEffect(() => {
    if (
      isMessageListLoading ||
      isLoadingPreviousPage ||
      pagination.isLoadingBefore ||
      pagination.isLoadingAnchor ||
      !pagination.hasMoreBefore ||
      !pagination.oldestCursor ||
      pendingTurnHistoryMessageId ||
      turnHistory.status.loading ||
      (targetMessageId && handledTargetKeyRef.current !== `${location.key}:${targetMessageId}`)
    ) {
      return;
    }
    const scroller = scrollerElementRef.current;
    const content = contentElementRef.current;
    if (!scroller || !content) return;
    const cursor = pagination.oldestCursor;
    const fillViewport = () => {
      if (
        scroller.clientHeight <= 0 ||
        scroller.scrollHeight > scroller.clientHeight ||
        automaticHistoryCursorsRef.current.has(cursor)
      ) {
        return;
      }
      // A failed or non-advancing page must wait for an explicit retry.
      automaticHistoryCursorsRef.current.add(cursor);
      void loadPreviousMessages();
    };
    const observer = new ResizeObserver(fillViewport);
    observer.observe(scroller);
    observer.observe(content);
    fillViewport();
    return () => observer.disconnect();
  }, [
    highlightedMessageId,
    isLoadingPreviousPage,
    isMessageListLoading,
    loadPreviousMessages,
    location.key,
    pagination.hasMoreBefore,
    pagination.isLoadingAnchor,
    pagination.isLoadingBefore,
    pagination.oldestCursor,
    pendingTurnHistoryMessageId,
    processExpansion,
    targetMessageId,
    turnHistory.status.loading,
    turns,
  ]);

  const handleMessageListScroll = useCallback(
    (event: React.UIEvent<HTMLDivElement>) => {
      handleScroll(event);
      if (event.currentTarget.scrollTop <= 160) void loadPreviousMessages();
    },
    [handleScroll, loadPreviousMessages]
  );

  useEffect(() => {
    if (!targetMessageId || processedList.length === 0) {
      return;
    }

    const targetKey = `${location.key}:${targetMessageId}`;
    if (handledTargetKeyRef.current === targetKey) {
      return;
    }

    const targetIndex = processedList.findIndex((item) => matchesTargetMessage(item, targetMessageId));
    if (targetIndex === -1) {
      if (loadingTargetKeyRef.current !== targetKey) {
        loadingTargetKeyRef.current = targetKey;
        void loadAnchorMessageWindow(targetMessageId).then((loaded) => {
          if (!loaded) {
            loadingTargetKeyRef.current = '';
          }
        });
      }
      return;
    }

    handledTargetKeyRef.current = targetKey;
    loadingTargetKeyRef.current = '';
    setHighlightedMessageId(targetMessageId);
    revealMessage(targetMessageId);
    hideScrollButton();

    requestAnimationFrame(() => {
      const targetElement = document.getElementById(`message-${getProcessedItemAnchorId(processedList[targetIndex])}`);
      scrollElementIntoView(targetElement, {
        behavior: 'smooth',
        block: 'center',
      });
    });

    const timer = window.setTimeout(() => {
      setHighlightedMessageId((current) => (current === targetMessageId ? undefined : current));
    }, 2400);

    return () => window.clearTimeout(timer);
  }, [
    hideScrollButton,
    loadAnchorMessageWindow,
    location.key,
    processedList,
    revealMessage,
    scrollElementIntoView,
    targetMessageId,
  ]);

  useEffect(() => {
    const handleMessageJump = (event: Event) => {
      const detail = (event as CustomEvent<ChatMessageJumpDetail>).detail;
      if (!detail || !detail.conversation_id) return;
      if (!conversationContext?.conversation_id || detail.conversation_id !== conversationContext.conversation_id)
        return;

      const targetIndex = processedList.findIndex((item) => {
        if (detail.messageId && matchesTargetMessage(item, detail.messageId)) return true;
        if (
          (item as { type?: string }).type === 'file_summary' ||
          (item as { type?: string }).type === 'tool_summary' ||
          (item as { type?: string }).type === 'artifact'
        ) {
          return false;
        }
        const message = item as TMessage;
        if (detail.messageId && message.id === detail.messageId) return true;
        if (detail.msgId && message.msg_id === detail.msgId) return true;
        return false;
      });
      if (targetIndex < 0) {
        const anchorMessageId = detail.messageId;
        if (!anchorMessageId) return;
        pendingRevealRef.current = anchorMessageId;
        void loadAnchorMessageWindow(anchorMessageId).then((loaded) => {
          if (!loaded) return;
          setHighlightedMessageId(anchorMessageId);
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              const target = processedListRef.current.find((item) => matchesTargetMessage(item, anchorMessageId));
              const targetElement = document.getElementById(
                `message-${target ? getProcessedItemAnchorId(target) : anchorMessageId}`
              );
              scrollElementIntoView(targetElement, {
                block: detail.align || 'start',
                behavior: detail.behavior || 'smooth',
              });
            });
          });
        });
        return;
      }

      hideScrollButton();
      revealMessage(detail.messageId ?? getProcessedItemAnchorId(processedList[targetIndex]));
      requestAnimationFrame(() => {
        const targetElement = document.getElementById(
          `message-${getProcessedItemAnchorId(processedList[targetIndex])}`
        );
        scrollElementIntoView(targetElement, {
          block: detail.align || 'start',
          behavior: detail.behavior || 'smooth',
        });
      });
    };

    window.addEventListener(CHAT_MESSAGE_JUMP_EVENT, handleMessageJump);
    return () => {
      window.removeEventListener(CHAT_MESSAGE_JUMP_EVENT, handleMessageJump);
    };
  }, [
    conversationContext?.conversation_id,
    hideScrollButton,
    loadAnchorMessageWindow,
    processedList,
    revealMessage,
    scrollElementIntoView,
  ]);

  // Click scroll button
  const handleScrollButtonClick = () => {
    hideScrollButton();
    scrollToBottom('smooth');
  };

  const renderItem = (_index: number, item: (typeof processedList)[0], inProcess = false) => {
    const highlighted = matchesTargetMessage(item, highlightedMessageId);
    const itemWidthClass = inProcess ? 'w-full' : rowWidthClass;
    if ('type' in item && item.type === 'artifact') {
      return (
        <div
          key={item.id}
          id={`message-${getProcessedItemAnchorId(item)}`}
          data-conversation-artifact-kind={item.artifact.kind}
          data-testid={`conversation-artifact-${item.artifact.kind}`}
          className={`${itemWidthClass} min-w-0 message-item px-8px m-t-10px`}
          style={highlighted ? highlightStyle : undefined}
        >
          {item.artifact.kind === 'cron_trigger' ? (
            <MessageCronTrigger artifact={item.artifact} />
          ) : (
            <MessageSkillSuggest artifact={item.artifact} />
          )}
        </div>
      );
    }
    if ('type' in item && ['file_summary', 'tool_summary'].includes(item.type)) {
      return (
        <div
          key={item.id}
          id={`message-${getProcessedItemAnchorId(item)}`}
          className={`${itemWidthClass} min-w-0 message-item px-8px m-t-10px ${item.type}`}
          style={highlighted ? highlightStyle : undefined}
        >
          {item.type === 'file_summary' && <MessageFileChanges diffsChanges={item.diffs} />}
          {item.type === 'tool_summary' && <MessageToolGroupSummary messages={item.messages}></MessageToolGroupSummary>}
        </div>
      );
    }
    const message = item as TMessage;
    // User messages keep their own copy row; AI text only shows it at the turn end.
    const showCopyRow = message.position !== 'left' || message.type !== 'text' || aiCopyRowTextIds.has(message.id);
    return (
      <MessageItem
        message={message}
        key={message.id}
        highlighted={highlighted}
        rowWidthClass={itemWidthClass}
        showCopyRow={showCopyRow}
        isLastMessage={message.id === lastMessageId}
        hasForkAnchor={forkAnchoredIds.has(message.id)}
        turnTexts={aiTurnTextsById.get(message.id)}
      ></MessageItem>
    );
  };

  if (processedList.length === 0 && isMessageListLoading) {
    return <MessageListSkeleton rowWidthClass={rowWidthClass} />;
  }

  if (processedList.length === 0 && emptySlot && !topSlot && !isProcessing) {
    return <div className='relative flex-1 h-full flex items-center justify-center'>{emptySlot}</div>;
  }

  return (
    <div className='relative flex-1 h-full'>
      {/* Use PreviewGroup to wrap all messages for cross-message image preview */}
      <Image.PreviewGroup actionsLayout={['zoomIn', 'zoomOut', 'originalSize', 'rotateLeft', 'rotateRight']}>
        <ImagePreviewContext.Provider value={{ inPreviewGroup: true }}>
          <div
            ref={setScrollerRef}
            data-testid='message-list-scroller'
            // Break out of the parent's 20px horizontal padding so the scrollbar hugs the
            // window edge, while re-applying that padding inside to keep message content inset.
            className='flex-1 h-full overflow-y-auto pb-10px box-border -mx-20px px-20px'
            style={{ overflowAnchor: 'none' }}
            onPointerDown={handlePointerDown}
            onScroll={handleMessageListScroll}
            onWheel={handleWheel}
          >
            <div
              ref={setContentRef}
              data-testid='message-list-content'
              style={{
                overflowAnchor: 'none',
                fontFamily: 'var(--chat-font-family, inherit)',
                fontWeight: 'var(--chat-font-weight, inherit)',
              }}
            >
              <div className='h-10px' />
              {topSlot ? <div className={`${rowWidthClass} mx-auto pb-12px`}>{topSlot}</div> : null}
              {turns.map((turn) => {
                const processTurn = processTurns.get(turn.id) ?? turn;
                const ownsProcess = turn.kind === 'turn' && processTurn.id === turn.id;
                const directions = getTurnHistoryDirections(processTurn);
                const hasPartialHistory = ownsProcess && (directions.before || directions.after);
                const overrideId = getTurnIdentityKeys(processTurn).find((id) => processExpansion.has(id));
                const expanded = overrideId
                  ? processExpansion.get(overrideId) === true
                  : !processTurn.isRunning &&
                    processTurn.state !== 'stopped' &&
                    (processTurn.state === 'incomplete' || processTurn.finalItems.length === 0);
                const record = processTurn.turnId ? turnIndex.records.get(processTurn.turnId) : undefined;
                const durationMs =
                  record?.startedAt !== undefined && record.completedAt !== undefined
                    ? Math.max(0, record.completedAt - record.startedAt)
                    : estimatedTurnDurations.get(processTurn.turnId ?? processTurn.id);
                const startedAtMs =
                  record?.startedAt ??
                  getConversationTurnStart(conversationContext?.conversation_id ?? '') ??
                  undefined;
                const estimatedDuration = record?.startedAt === undefined || record.completedAt === undefined;
                const isHistoryTarget =
                  !!turnHistory.status.messageId && processTurn.sourceMessageIds.includes(turnHistory.status.messageId);
                // Live prose appears once, outside the process. On completion its
                // intermediate blocks join the archived execution transcript.
                const processItems = processTurn.isRunning
                  ? processTurn.processItems.filter((item) => item.type !== 'text')
                  : processTurn.processItems;
                const visibleIds = new Set(turn.finalItems.map((item) => item.id));
                if (turn.isRunning) {
                  for (const item of turn.processItems) if (item.type === 'text') visibleIds.add(item.id);
                }
                const visibleItems = turn.items.filter((item) => visibleIds.has(item.id));
                const showActivity = turn.isRunning && !turn.hasLaterSegment;
                const sourceIds = new Set(processTurn.sourceMessageIds);
                const activity = showActivity
                  ? getTurnActivity(
                      orderedList.filter((message) => {
                        if (message.hidden) return false;
                        const messageTurnId = resolveConversationMessageTurnId(message, turnIndex);
                        return processTurn.turnId && messageTurnId
                          ? messageTurnId === processTurn.turnId
                          : sourceIds.has(message.id);
                      }),
                      (runtimeView?.pendingConfirmations ?? 0) > 0
                    )
                  : undefined;
                return (
                  <div key={turn.id} id={`turn-${turn.id}`} data-turn-container>
                    {ownsProcess &&
                      (processTurn.isRunning ||
                        processTurn.state === 'stopped' ||
                        processItems.length > 0 ||
                        hasPartialHistory) && (
                        <TurnProcess
                          id={processTurn.id}
                          className={rowWidthClass}
                          expanded={expanded}
                          isRunning={processTurn.isRunning}
                          outcome={
                            processTurn.state === 'stopped'
                              ? 'stopped'
                              : processTurns.get(turn.id)?.isCompleted
                                ? 'completed'
                                : undefined
                          }
                          collapsible={processItems.length > 0 || hasPartialHistory}
                          startedAtMs={startedAtMs}
                          durationMs={durationMs}
                          estimatedDuration={!processTurn.isRunning && estimatedDuration}
                          loading={isHistoryTarget && turnHistory.status.loading}
                          loadError={isHistoryTarget && turnHistory.status.error}
                          onRetry={() => loadTurnHistory(processTurn)}
                          onExpandedChange={(next) => {
                            preserveScrollAnchor?.(document.getElementById(`turn-${processTurn.id}`));
                            setTurnExpanded(processTurn, next);
                            if (next) loadTurnHistory(processTurn);
                            else if (processTurn.sourceMessageIds.includes(pendingTurnHistoryMessageId ?? ''))
                              setPendingTurnHistoryMessageId(undefined);
                          }}
                        >
                          {processItems.map((item, index) => renderItem(index, item, true))}
                        </TurnProcess>
                      )}
                    {visibleItems.map((item, index) => renderItem(index, item))}
                    {showActivity && (
                      <TurnProcess
                        id={`${processTurn.id}:activity`}
                        className={rowWidthClass}
                        expanded={false}
                        onExpandedChange={() => {}}
                        isRunning
                        collapsible={false}
                        showHeader={false}
                        activity={activity}
                      />
                    )}
                    {turn.state === 'stopped' && !turn.hasLaterSegment && (
                      <div
                        className={`${rowWidthClass} min-w-0 px-8px mt-10px text-14px text-t-secondary`}
                        role='status'
                      >
                        {t('messages.turnProcess.userCancelled')}
                      </div>
                    )}
                  </div>
                );
              })}
              {isProcessing &&
                !turns.some((turn) => turn.isRunning) &&
                !(activeTurnId && turnIndex.records.get(activeTurnId)?.state === 'stopped') && (
                  <TurnProcess
                    id={activeTurnId ?? 'pending'}
                    className={rowWidthClass}
                    expanded={false}
                    onExpandedChange={() => {}}
                    isRunning
                    collapsible={false}
                    startedAtMs={
                      (activeTurnId ? turnIndex.records.get(activeTurnId)?.startedAt : undefined) ??
                      getConversationTurnStart(conversationContext?.conversation_id ?? '') ??
                      undefined
                    }
                    activity={getTurnActivity([], (runtimeView?.pendingConfirmations ?? 0) > 0)}
                  />
                )}
              <div className='h-20px' />
            </div>
          </div>
        </ImagePreviewContext.Provider>
      </Image.PreviewGroup>

      {showScrollButton && (
        <>
          {/* Gradient mask */}
          <div className='absolute bottom-0 start-0 end-0 h-100px pointer-events-none' />
          {/* Scroll button */}
          <div className='absolute bottom-20px left-50% transform -translate-x-50% z-100'>
            <div
              className='flex items-center justify-center w-40px h-40px rd-full bg-base shadow-lg cursor-pointer hover:bg-1 transition-all hover:scale-110 border-1 border-solid border-3'
              onClick={handleScrollButtonClick}
              title={t('messages.scrollToBottom')}
              style={{ lineHeight: 0 }}
            >
              <Down theme='filled' size='20' fill={iconColors.secondary} style={{ display: 'block' }} />
            </div>
          </div>
        </>
      )}

      <SelectionReplyButton messages={list} />

      <MessageAnchorRail />
    </div>
  );
};

export default MessageList;
