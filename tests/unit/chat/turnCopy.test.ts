/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it } from 'vitest';
import { buildTurnClipboardText, collectAiCopyRows } from '@/renderer/utils/chat/turnCopy';
import { getTurnActivity } from '@/renderer/pages/conversation/Messages/MessageList/turnActivity';
import { hydrateSucceededConversationRuntimeView } from '@/renderer/pages/conversation/runtime/conversationRuntimeViewStore';
import {
  createConversationTurnIndex,
  resolveConversationMessageTurnId,
} from '@/renderer/services/runtime/conversationTurnIndex';
import { groupMessageTurns, type TurnTimelineItem } from '@/renderer/pages/conversation/Messages/MessageList/turns';

const user = (id: string) => ({ id, type: 'text', position: 'right', content: { content: 'q' } });
const aiText = (id: string, content: string) => ({ id, type: 'text', position: 'left', content: { content } });
const tool = (id: string) => ({ id, type: 'tool_call', position: 'left', content: {} });
const thinking = (id: string) => ({ id, type: 'thinking', position: 'left', content: { content: 'hmm' } });

const activityTool = (id: string, status = 'running', name = id): TurnTimelineItem => ({
  id,
  type: 'tool_call',
  content: { call_id: id, name, status },
});

describe('getTurnActivity', () => {
  it('keeps concurrent tools active when model text arrives', () => {
    expect(
      getTurnActivity([activityTool('search'), activityTool('read'), aiText('progress', 'Found a result')])
    ).toEqual({
      kind: 'tool',
      tools: ['search', 'read'],
    });
  });

  it('removes completed tool updates while retaining other active tools', () => {
    expect(
      getTurnActivity([activityTool('search'), activityTool('read'), activityTool('search', 'completed')])
    ).toEqual({
      kind: 'tool',
      tools: ['read'],
    });
  });

  it.each(['completed', 'error', 'canceled'])('waits for the model after a tool becomes %s', (status) => {
    expect(getTurnActivity([aiText('progress', 'Checking'), activityTool('search', status)])).toEqual({
      kind: 'waiting',
    });
  });

  it('shows reply generation for meaningful text following earlier completed tools', () => {
    expect(getTurnActivity([activityTool('search', 'completed'), aiText('reply', 'The result is ready')])).toEqual({
      kind: 'responding',
    });
  });

  it('waits after a file change summary instead of retaining the earlier text hint', () => {
    expect(getTurnActivity([aiText('progress', 'Updating the file'), { id: 'files', type: 'file_summary' }])).toEqual({
      kind: 'waiting',
    });
  });

  it('normalizes pending ACP and grouped tool calls inside a summary', () => {
    expect(
      getTurnActivity([
        {
          id: 'summary',
          type: 'tool_summary',
          messages: [
            {
              id: 'acp',
              type: 'acp_tool_call',
              content: { update: { tool_call_id: 'read', title: 'Read file', status: 'pending', kind: 'read' } },
            },
            { id: 'group', type: 'tool_group', content: [{ call_id: 'search', name: 'Search', status: 'Executing' }] },
          ],
        },
      ])
    ).toEqual({ kind: 'tool', tools: ['Read file', 'Search'] });
  });

  it('shows thinking only while the latest thinking step is active', () => {
    expect(getTurnActivity([{ id: 'active', type: 'thinking', content: { status: 'thinking' } }])).toEqual({
      kind: 'thinking',
    });
    expect(
      getTurnActivity([{ id: 'done', type: 'thinking', content: { status: 'done', content: 'Finished' } }])
    ).toEqual({ kind: 'waiting' });
  });

  it('clears an earlier active thinking hint when its completion arrives', () => {
    expect(
      getTurnActivity([
        { id: 'active', type: 'thinking', content: { status: 'thinking' } },
        { id: 'done', type: 'thinking', content: { status: 'done' } },
      ])
    ).toEqual({ kind: 'waiting' });
  });

  it('does not mistake blank or hidden text for reply generation', () => {
    expect(getTurnActivity([aiText('blank', ' '), aiText('hidden', '<think>Internal only</think>')])).toEqual({
      kind: 'waiting',
    });
  });

  it('uses explicit pending confirmation state and ignores historical permission cards', () => {
    expect(getTurnActivity([activityTool('search')], true)).toEqual({ kind: 'confirmation' });
    expect(getTurnActivity([{ id: 'old', type: 'permission' }, aiText('reply', 'Continuing')])).toEqual({
      kind: 'responding',
    });
  });

  it('ignores malformed tool payloads and waits when no activity is available', () => {
    expect(
      getTurnActivity([
        { id: 'bad-call', type: 'tool_call', content: null },
        { id: 'bad-acp', type: 'acp_tool_call', content: {} },
        { id: 'bad-group', type: 'tool_group', content: [null, 'invalid'] },
      ])
    ).toEqual({ kind: 'waiting' });
    expect(getTurnActivity([])).toEqual({ kind: 'waiting' });
  });
});

describe('collectAiCopyRows', () => {
  it('puts the row on a simple single-text turn and carries its text', () => {
    const { copyRowIds, turnTextsById } = collectAiCopyRows([user('u1'), aiText('a1', 'hello')], false);
    expect([...copyRowIds]).toEqual(['a1']);
    expect(turnTextsById.get('a1')).toEqual(['hello']);
  });

  it('collects EVERY text segment of a turn split by tool calls and thinking', () => {
    // The bug: copying the turn only yielded segment B; A was lost.
    const { copyRowIds, turnTextsById } = collectAiCopyRows(
      [user('u1'), aiText('a1', 'part A'), tool('t1'), thinking('th1'), aiText('a2', 'part B')],
      false
    );
    expect([...copyRowIds]).toEqual(['a2']);
    expect(turnTextsById.get('a2')).toEqual(['part A', 'part B']);
  });

  it('keeps turns separated by user messages independent', () => {
    const { copyRowIds, turnTextsById } = collectAiCopyRows(
      [user('u1'), aiText('a1', 'first'), user('u2'), aiText('b1', 'second-1'), tool('t1'), aiText('b2', 'second-2')],
      false
    );
    expect([...copyRowIds]).toEqual(['a1', 'b2']);
    expect(turnTextsById.get('a1')).toEqual(['first']);
    expect(turnTextsById.get('b2')).toEqual(['second-1', 'second-2']);
  });

  it('withholds the final turn while streaming, texts included', () => {
    const { copyRowIds, turnTextsById } = collectAiCopyRows(
      [user('u1'), aiText('a1', 'done turn'), user('u2'), aiText('b1', 'still streaming')],
      true
    );
    expect([...copyRowIds]).toEqual(['a1']);
    expect(turnTextsById.has('b1')).toBe(false);
  });

  it('ignores pseudo entries without breaking the turn', () => {
    const { turnTextsById } = collectAiCopyRows(
      [
        user('u1'),
        aiText('a1', 'part A'),
        { id: 's1', type: 'tool_summary', position: 'left', content: {} },
        aiText('a2', 'part B'),
      ],
      false
    );
    expect(turnTextsById.get('a2')).toEqual(['part A', 'part B']);
  });

  it('skips empty text segments', () => {
    const { turnTextsById } = collectAiCopyRows([user('u1'), aiText('a1', '  '), aiText('a2', 'real')], false);
    expect(turnTextsById.get('a2')).toEqual(['real']);
  });
});

describe('buildTurnClipboardText', () => {
  it('joins segments with a blank line', () => {
    expect(buildTurnClipboardText(['part A', 'part B'])).toBe('part A\n\npart B');
  });

  it('strips think tags and skill-suggest blocks per segment', () => {
    const joined = buildTurnClipboardText([
      '<think>draft</think>answer',
      'tail [SKILL_SUGGEST]{"skills":[]}[/SKILL_SUGGEST]',
    ]);
    expect(joined).not.toContain('draft');
    expect(joined).not.toContain('SKILL_SUGGEST');
    expect(joined).toContain('answer');
    expect(joined).toContain('tail');
  });

  it('drops segments that clean down to nothing', () => {
    expect(buildTurnClipboardText(['<think>only draft</think>', 'kept'])).toBe('kept');
  });
});

const turnUser = (id: string): TurnTimelineItem => ({ id, type: 'text', position: 'right', content: { content: id } });
const text = (id: string, turn_id?: string): TurnTimelineItem => ({
  id,
  type: 'text',
  position: 'left',
  turn_id,
  content: { content: id },
});
const turnTool = (id: string, turn_id?: string): TurnTimelineItem => ({ id, type: 'acp_tool_call', turn_id });
const ids = (items: readonly TurnTimelineItem[]): string[] => items.map((item) => item.id);

describe('groupMessageTurns', () => {
  it('keeps all intermediate messages together and retains consecutive final answer blocks', () => {
    const turns = groupMessageTurns(
      [
        turnUser('question'),
        text('progress'),
        turnTool('check'),
        { id: 'thought', type: 'thinking' },
        text('answer'),
        text('tail'),
      ],
      { isProcessing: false }
    );

    expect(ids(turns[1].processItems)).toEqual(['progress', 'check', 'thought']);
    expect(ids(turns[1].finalItems)).toEqual(['answer', 'tail']);
    expect(turns[0].kind).toBe('standalone');
  });

  it('does not add a process for a plain text reply', () => {
    const turns = groupMessageTurns([turnUser('question'), text('answer')], { isProcessing: false });

    expect(turns[1].processItems).toEqual([]);
    expect(ids(turns[1].finalItems)).toEqual(['answer']);
  });

  it('ignores an empty trailing text frame without hiding the actual answer', () => {
    const turns = groupMessageTurns(
      [turnUser('question'), text('answer'), { ...text('empty'), content: { content: '  ' } }],
      { isProcessing: false }
    );

    expect(ids(turns[1].finalItems)).toEqual(['answer']);
    expect(turns[1].processItems).toEqual([]);
    expect(ids(turns[1].items)).toEqual(['answer', 'empty']);
  });

  it('keeps the live turn open while earlier replies remain final', () => {
    const turns = groupMessageTurns(
      [turnUser('one'), text('answer-one'), turnUser('two'), text('progress'), turnTool('running')],
      {
        isProcessing: true,
      }
    );

    expect(ids(turns[1].finalItems)).toEqual(['answer-one']);
    expect(turns[3]).toMatchObject({ state: 'running', isRunning: true, finalItems: [] });
    expect(ids(turns[3].processItems)).toEqual(['progress', 'running']);
  });

  it('does not mistake mid-turn follow-ups for completion', () => {
    const items = [
      turnUser('first'),
      text('progress', 'turn-a'),
      turnUser('follow-up'),
      text('more-progress', 'turn-a'),
    ];
    const turns = groupMessageTurns(items, { isProcessing: true, activeTurnId: 'turn-a' });

    expect(turns.filter((turn) => turn.kind === 'turn').map((turn) => turn.isRunning)).toEqual([true, true]);
    expect(turns.filter((turn) => turn.kind === 'turn').flatMap((turn) => turn.finalItems)).toEqual([]);
    expect(ids(turns.filter((turn) => turn.kind === 'standalone').flatMap((turn) => turn.items))).toEqual([
      'first',
      'follow-up',
    ]);
  });

  it('only promotes the last display segment of a completed real turn to its answer', () => {
    const turns = groupMessageTurns(
      [turnUser('first'), text('progress', 'turn-a'), turnUser('follow-up'), text('answer', 'turn-a')],
      { isProcessing: false, getTurnState: () => 'completed' }
    );

    expect(ids(turns[1].processItems)).toEqual(['progress']);
    expect(turns[1].finalItems).toEqual([]);
    expect(ids(turns[3].finalItems)).toEqual(['answer']);
  });

  it('keeps a late tool attached to its original turn instead of the current answer', () => {
    const turns = groupMessageTurns(
      [
        turnUser('one'),
        turnTool('first-tool', 'turn-a'),
        text('first-answer', 'turn-a'),
        turnUser('two'),
        text('second-answer', 'turn-b'),
        turnTool('late-tool', 'turn-a'),
      ],
      { isProcessing: true, activeTurnId: 'turn-b', getTurnState: (id) => (id === 'turn-a' ? 'completed' : 'running') }
    );

    expect(ids(turns[1].items)).toEqual(['first-tool', 'late-tool', 'first-answer']);
    expect(ids(turns[3].items)).toEqual(['second-answer']);
    expect(ids(turns[1].finalItems)).toEqual(['first-answer']);
  });

  it.each(['ask', 'permission', 'acp_permission'])('keeps %s outside a running process', (type) => {
    const turns = groupMessageTurns([turnUser('question'), turnTool('check'), { id: 'confirmation', type }], {
      isProcessing: true,
    });

    expect(ids(turns[1].finalItems)).toEqual(['confirmation']);
    expect(ids(turns[1].processItems)).toEqual(['check']);
  });

  it('keeps an error visible and does not present progress text as a successful final answer', () => {
    const turns = groupMessageTurns(
      [
        turnUser('question'),
        text('progress'),
        turnTool('check'),
        { id: 'failure', type: 'tips', content: { type: 'error' } },
      ],
      { isProcessing: false }
    );

    expect(turns[1].state).toBe('error');
    expect(ids(turns[1].finalItems)).toEqual(['failure']);
    expect(ids(turns[1].processItems)).toEqual(['progress', 'check']);
  });

  it('does not promote a stopped or partially loaded reply to a successful final answer', () => {
    const items = [turnUser('question'), text('progress', 'turn-a')];
    const stopped = groupMessageTurns(items, { isProcessing: false, getTurnState: () => 'stopped' });
    const partial = groupMessageTurns(items, { isProcessing: false, hasMoreAfter: true });

    expect(stopped[1]).toMatchObject({ state: 'stopped', finalItems: [] });
    expect(partial[1]).toMatchObject({ state: 'incomplete', finalItems: [] });
  });

  it.each([
    { taggedFrames: true, withFollowup: false },
    { taggedFrames: false, withFollowup: false },
    { taggedFrames: false, withFollowup: true },
  ])(
    'honors stopped metadata while the backend is still cancelling (tagged=$taggedFrames, follow-up=$withFollowup)',
    ({ taggedFrames, withFollowup }) => {
      const conversationId = 'cancelled-conversation';
      const turnId = 'cancelled-turn';
      const runtime = {
        state: 'cancelling' as const,
        can_send_message: true,
        has_task: true,
        task_status: 'running' as const,
        is_processing: false,
        pending_confirmations: 0,
        turn_id: turnId,
        supports_midturn_delivery: false,
      };
      const { view } = hydrateSucceededConversationRuntimeView(undefined, conversationId, runtime);
      const index = createConversationTurnIndex();
      index.accepted(conversationId, turnId, 'accepted-message', 1);
      if (withFollowup) index.accepted(conversationId, turnId, 'followup-message', 2);
      index.completed({
        session_id: conversationId,
        turn_id: turnId,
        status: 'finished',
        state: 'stopped',
        detail: 'Cancelled by user',
        can_send_message: false,
        runtime,
        workspace: '',
        model: { platform: '', name: '', use_model: '' },
        last_message: { content: null, created_at: 3 },
      });
      const snapshot = index.getSnapshot(conversationId);
      const assistantTurnId = taggedFrames ? turnId : undefined;
      const items = [
        { ...turnUser('question'), msg_id: 'accepted-message' },
        text('progress', assistantTurnId),
        turnTool('tool', assistantTurnId),
        ...(withFollowup
          ? [{ ...turnUser('followup'), msg_id: 'followup-message' }, text('more-progress', assistantTurnId)]
          : []),
      ];

      const turns = groupMessageTurns(items, {
        isProcessing: view.isProcessing,
        activeTurnId: view.activeTurnId,
        resolveTurnId: (item) => resolveConversationMessageTurnId(item, snapshot),
        getTurnState: (id) => snapshot.records.get(id)?.state,
      });
      const assistantTurns = turns.filter((turn) => turn.kind === 'turn');

      expect(view).toMatchObject({ state: 'cancelling', isProcessing: true, canSendMessage: false });
      expect(assistantTurns).toEqual(
        Array.from({ length: withFollowup ? 2 : 1 }, () =>
          expect.objectContaining({ turnId, state: 'stopped', isRunning: false, finalItems: [] })
        )
      );
      expect(ids(assistantTurns.flatMap((turn) => turn.processItems))).toEqual(
        withFollowup ? ['progress', 'tool', 'more-progress'] : ['progress', 'tool']
      );
    }
  );

  it('keeps an empty stopped turn after its user row when cancelled before the first assistant event', () => {
    const turns = groupMessageTurns([{ ...turnUser('question'), turn_id: 'cancelled-turn' }], {
      isProcessing: false,
      getTurnState: () => 'stopped',
    });

    expect(turns).toHaveLength(2);
    expect(turns[1]).toEqual({
      id: 'turn:cancelled-turn:stopped',
      turnId: 'cancelled-turn',
      kind: 'turn',
      items: [],
      processItems: [],
      finalItems: [],
      sourceMessageIds: [],
      state: 'stopped',
      isRunning: false,
    });
  });

  it('retains the previous completed answer when the next turn is cancelled before its first output', () => {
    const turns = groupMessageTurns(
      [
        { ...turnUser('first-question'), turn_id: 'first-turn' },
        text('first-answer', 'first-turn'),
        { ...turnUser('next-question'), turn_id: 'cancelled-turn' },
      ],
      {
        isProcessing: false,
        getTurnState: (id) => (id === 'cancelled-turn' ? 'stopped' : 'completed'),
      }
    );

    expect(turns.map((turn) => turn.id)).toEqual([
      'row:first-question',
      'turn:first-turn:first-answer',
      'row:next-question',
      'turn:cancelled-turn:stopped',
    ]);
    expect(turns[1]).toMatchObject({ state: 'completed', finalItems: [text('first-answer', 'first-turn')] });
  });

  it('adds only one empty cancellation after the last same-turn user row', () => {
    const turns = groupMessageTurns(
      [
        { ...turnUser('first'), turn_id: 'cancelled-turn' },
        { ...turnUser('follow-up'), turn_id: 'cancelled-turn' },
      ],
      { isProcessing: false, getTurnState: () => 'stopped' }
    );

    expect(turns.map((turn) => turn.id)).toEqual(['row:first', 'row:follow-up', 'turn:cancelled-turn:stopped']);
  });

  it('does not add an empty cancellation when an untagged assistant group already belongs to the user boundary', () => {
    const turns = groupMessageTurns([{ ...turnUser('question'), turn_id: 'cancelled-turn' }, text('progress')], {
      isProcessing: false,
      getTurnState: () => 'stopped',
    });

    expect(turns).toHaveLength(2);
    expect(ids(turns[1].items)).toEqual(['progress']);
  });

  it('keeps a newly accepted turn running after a stopped legacy turn', () => {
    const turns = groupMessageTurns(
      [
        { ...turnUser('first-question'), turn_id: 'stopped-turn' },
        text('stopped-progress'),
        { ...turnUser('next-question'), turn_id: 'next-turn' },
        text('next-progress'),
      ],
      {
        isProcessing: true,
        activeTurnId: 'next-turn',
        getTurnState: (id) => (id === 'stopped-turn' ? 'stopped' : 'running'),
      }
    );

    expect(turns.filter((turn) => turn.kind === 'turn')).toEqual([
      expect.objectContaining({ turnId: 'stopped-turn', state: 'stopped', isRunning: false }),
      expect.objectContaining({ turnId: 'next-turn', state: 'running', isRunning: true }),
    ]);
  });

  it('retains an explicit assistant identity when following frames omit their turn id', () => {
    const assistantItems = [text('progress', 'explicit-turn'), turnTool('untagged-tool'), text('untagged-reply')];
    const turns = groupMessageTurns([{ ...turnUser('question'), turn_id: 'accepted-turn' }, ...assistantItems], {
      isProcessing: true,
      activeTurnId: 'explicit-turn',
    });

    expect(turns.filter((turn) => turn.kind === 'turn')).toEqual([
      expect.objectContaining({ turnId: 'explicit-turn', isRunning: true, items: assistantItems }),
    ]);
  });

  it('folds every item of a stopped turn even when historical confirmation and error cards remain', () => {
    const items: TurnTimelineItem[] = [
      text('progress', 'cancelled-turn'),
      { id: 'permission', type: 'permission', turn_id: 'cancelled-turn' },
      { id: 'acp-permission', type: 'acp_permission', turn_id: 'cancelled-turn' },
      { id: 'question', type: 'ask', turn_id: 'cancelled-turn' },
      { id: 'warning', type: 'tips', turn_id: 'cancelled-turn', content: { type: 'warning' } },
      { id: 'error', type: 'tips', turn_id: 'cancelled-turn', content: { type: 'error' } },
      { id: 'agent-error', type: 'agent_status', turn_id: 'cancelled-turn', content: { status: 'error' } },
    ];
    const [turn] = groupMessageTurns(items, { isProcessing: false, getTurnState: () => 'stopped' });

    expect(turn.state).toBe('stopped');
    expect(turn.finalItems).toEqual([]);
    expect(turn.processItems).toEqual(items);
  });

  it('does not treat cached completion as proof that an anchor window contains the final answer', () => {
    const turns = groupMessageTurns([text('progress', 'turn-a')], {
      isProcessing: false,
      hasMoreAfter: true,
      getTurnState: () => 'completed',
    });

    expect(turns[0]).toMatchObject({ state: 'incomplete', finalItems: [] });
    expect(ids(turns[0].processItems)).toEqual(['progress']);
  });

  it('keeps a partial turn open when its anchor window ends with a same-turn follow-up', () => {
    const turns = groupMessageTurns([text('progress', 'turn-a'), { ...turnUser('followup'), turn_id: 'turn-a' }], {
      isProcessing: false,
      hasMoreAfter: true,
      getTurnState: () => 'completed',
    });

    expect(turns[0]).toMatchObject({ state: 'incomplete', finalItems: [] });
  });

  it('recognizes a loaded user boundary even when later pages are missing', () => {
    const turns = groupMessageTurns([text('answer'), turnUser('next-question')], {
      isProcessing: false,
      hasMoreAfter: true,
    });

    expect(ids(turns[0].finalItems)).toEqual(['answer']);
  });

  it('keeps the previous answer visible while waiting for the next turn to emit its first message', () => {
    const turns = groupMessageTurns([turnUser('question'), text('answer'), turnUser('next-question')], {
      isProcessing: true,
      activeTurnId: 'next-turn',
    });

    expect(turns[1].isRunning).toBe(false);
    expect(ids(turns[1].finalItems)).toEqual(['answer']);
  });

  it('retains a tool-only reply without inventing a final answer from earlier progress', () => {
    const turns = groupMessageTurns([turnUser('question'), text('progress'), turnTool('last-tool')], {
      isProcessing: false,
    });

    expect(turns[1].finalItems).toEqual([]);
    expect(ids(turns[1].processItems)).toEqual(['progress', 'last-tool']);
  });

  it('keeps artifacts and teammate notifications visible independently', () => {
    const turns = groupMessageTurns(
      [
        text('answer'),
        { id: 'artifact', type: 'artifact' },
        { ...text('teammate'), content: { content: 'notice', teammateMessage: true } },
      ],
      { isProcessing: false }
    );

    expect(turns.slice(1).map((turn) => turn.kind)).toEqual(['standalone', 'standalone']);
    expect(ids(turns.flatMap((turn) => turn.finalItems))).toEqual(['answer', 'artifact', 'teammate']);
  });

  it('folds status notifications together with the rest of the process', () => {
    const items = [
      turnUser('question'),
      text('progress'),
      { id: 'status', type: 'agent_status' },
      turnTool('check'),
      text('answer'),
    ];
    const turns = groupMessageTurns(items, { isProcessing: false });

    expect(turns).toHaveLength(2);
    expect(ids(turns[1].processItems)).toEqual(['progress', 'status', 'check']);
    expect(ids(turns[1].finalItems)).toEqual(['answer']);
  });

  it('keeps every interrupted segment of a live legacy turn open', () => {
    const turns = groupMessageTurns(
      [turnUser('question'), text('progress'), { id: 'artifact', type: 'artifact' }, text('more-progress')],
      { isProcessing: true }
    );

    expect(turns.filter((turn) => turn.kind === 'turn').map((turn) => turn.isRunning)).toEqual([true, true]);
    expect(turns.filter((turn) => turn.kind === 'turn').flatMap((turn) => turn.finalItems)).toEqual([]);
  });

  it('keeps a final answer visible when a status notification arrives after it', () => {
    const turns = groupMessageTurns(
      [
        turnTool('check'),
        text('answer'),
        { id: 'status', type: 'agent_status', content: { status: 'session_active' } },
      ],
      { isProcessing: false }
    );

    expect(ids(turns[0].processItems)).toEqual(['check', 'status']);
    expect(ids(turns[0].finalItems)).toEqual(['answer']);
  });

  it('keeps an agent connection error visible outside the process', () => {
    const turns = groupMessageTurns(
      [turnTool('check'), { id: 'failure', type: 'agent_status', content: { status: 'error' } }],
      { isProcessing: false }
    );

    expect(turns[0].state).toBe('error');
    expect(ids(turns[0].processItems)).toEqual(['check']);
    expect(ids(turns[0].finalItems)).toEqual(['failure']);
  });

  it('lets authoritative idle state end a turn whose cached completion was missed', () => {
    const turns = groupMessageTurns([turnUser('question'), turnTool('check', 'turn-a'), text('answer', 'turn-a')], {
      isProcessing: false,
      getTurnState: () => 'running',
    });

    expect(turns[1]).toMatchObject({ state: 'completed', isRunning: false });
    expect(ids(turns[1].finalItems)).toEqual(['answer']);
  });

  it('preserves original source ids for collapsed search targets and resolves summary turn ownership', () => {
    const summary: TurnTimelineItem = {
      id: 'summary',
      type: 'tool_summary',
      sourceMessageIds: ['stored-tool'],
      messages: [turnTool('stored-tool', 'turn-a')],
    };
    const turns = groupMessageTurns([summary, text('answer', 'turn-a')], {
      isProcessing: false,
      resolveTurnId: (item) => item.messages?.[0]?.turn_id,
    });

    expect(turns[0].turnId).toBe('turn-a');
    expect(turns[0].sourceMessageIds).toEqual(['summary', 'stored-tool', 'answer']);
  });

  it('returns no rows for an empty timeline', () => {
    expect(groupMessageTurns([], { isProcessing: false })).toEqual([]);
  });
});
