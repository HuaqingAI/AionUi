import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IConversationTurnCompletedEvent, IResponseMessage } from '@/common/adapter/ipcBridge';
import { transformMessage } from '@/common/chat/chatLib';
import { getBaseUrl } from '@/common/adapter/httpBridge';
import { groupMessageTurns, type TurnTimelineItem } from '@/renderer/pages/conversation/Messages/MessageList/turns';
import {
  createConversationTurnIndex,
  createConversationTurnScope,
  getConversationTurnSnapshot,
  resolveConversationMessageTurnId,
} from '@/renderer/services/runtime/conversationTurnIndex';
import type { TConversationRuntimeSummary } from '@/common/config/storage';
import {
  getConversationRuntimeViewSnapshot,
  hydrateSucceeded,
  localSendAccepted,
  localSendStarted,
  localStopAcknowledged,
  localStopRequested,
  resetConversationRuntimeViewStoreForTest,
  resetLocalGate,
  turnCompleted,
} from '@/renderer/pages/conversation/runtime/conversationRuntimeViewStore';

const idleRuntime = (): TConversationRuntimeSummary => ({
  state: 'idle',
  can_send_message: true,
  has_task: true,
  task_status: 'finished',
  is_processing: false,
  pending_confirmations: 0,
  turn_id: null,
});

const runningRuntime = (turn_id: string): TConversationRuntimeSummary => ({
  state: 'running',
  can_send_message: false,
  has_task: true,
  task_status: 'running',
  is_processing: true,
  pending_confirmations: 0,
  turn_id,
});

const cancellingRuntime = (turn_id: string): TConversationRuntimeSummary => ({
  state: 'cancelling',
  can_send_message: true,
  has_task: true,
  task_status: 'running',
  is_processing: false,
  pending_confirmations: 0,
  turn_id,
});

describe('conversationRuntimeViewStore turn id contract', () => {
  beforeEach(() => {
    resetConversationRuntimeViewStoreForTest();
  });

  it('ignores a stale turn.completed for a turn that is no longer active (codex background exec)', () => {
    // codex ends its prompt turn while unified exec keeps the command running;
    // the trailing CLI-initiated turn's completion lands AFTER the user's next
    // turn started and used to clear that new turn's pending gate.
    localSendStarted('conv-1');
    localSendAccepted('conv-1', 'turn-new', runningRuntime('turn-new'), 'msg-1');
    expect(getConversationRuntimeViewSnapshot('conv-1').activeTurnId).toBe('turn-new');

    const logs = turnCompleted('conv-1', 'turn-orphan', idleRuntime());

    const view = getConversationRuntimeViewSnapshot('conv-1');
    expect(view.activeTurnId).toBe('turn-new');
    expect(view.isProcessing).toBe(true);
    expect(view.canSendMessage).toBe(false);
    expect(logs.map((l) => l.event)).toContain('turn_completed_ignored_for_other_turn');
  });

  it('still applies turn.completed for the active turn', () => {
    localSendStarted('conv-1');
    localSendAccepted('conv-1', 'turn-1', runningRuntime('turn-1'), 'msg-1');

    const logs = turnCompleted('conv-1', 'turn-1', idleRuntime());

    const view = getConversationRuntimeViewSnapshot('conv-1');
    expect(view.canSendMessage).toBe(true);
    expect(view.isProcessing).toBe(false);
    expect(logs.map((l) => l.event)).toContain('turn_completed_applied');
  });

  it('keeps idle when turn.completed arrives before local send accepted', () => {
    localSendStarted('conv-1');
    turnCompleted('conv-1', 'turn-1', idleRuntime());
    localSendAccepted('conv-1', 'turn-1', runningRuntime('turn-1'), 'msg-1');

    const view = getConversationRuntimeViewSnapshot('conv-1');
    expect(view.state).toBe('idle');
    expect(view.isProcessing).toBe(false);
    expect(view.canSendMessage).toBe(true);
    expect(view.localSubmitting).toBe(false);
    expect(view.activeTurnId).toBeNull();
  });

  it('keeps idle when a stale running hydrate arrives after turn.completed', () => {
    localSendStarted('conv-1');
    localSendAccepted('conv-1', 'turn-1', runningRuntime('turn-1'), 'msg-1');
    turnCompleted('conv-1', 'turn-1', idleRuntime());
    const logs = hydrateSucceeded('conv-1', runningRuntime('turn-1'));

    const view = getConversationRuntimeViewSnapshot('conv-1');
    expect(view.state).toBe('idle');
    expect(view.isProcessing).toBe(false);
    expect(view.canSendMessage).toBe(true);
    expect(view.activeTurnId).toBeNull();
    expect(logs[0]).toMatchObject({
      event: 'runtime_hydrated',
      data: {
        stale_after_completed: true,
        source: 'hydrate',
      },
    });
  });

  it('keeps idle when a stale stop acknowledgement arrives after turn.completed', () => {
    hydrateSucceeded('conv-1', runningRuntime('turn-1'));
    localStopRequested('conv-1', 'turn-1');
    turnCompleted('conv-1', 'turn-1', idleRuntime());
    const logs = localStopAcknowledged('conv-1', 'turn-1', runningRuntime('turn-1'));

    const view = getConversationRuntimeViewSnapshot('conv-1');
    expect(view.state).toBe('idle');
    expect(view.isProcessing).toBe(false);
    expect(view.canSendMessage).toBe(true);
    expect(view.localStopping).toBe(false);
    expect(view.activeTurnId).toBeNull();
    expect(logs[0]).toMatchObject({
      event: 'local_stop_acknowledged',
      data: {
        stale_after_completed: true,
        source: 'stop_response',
      },
    });
  });

  it('uses send response runtime summary as authoritative active turn', () => {
    localSendStarted('conv-1');
    localSendAccepted('conv-1', 'turn-1', runningRuntime('turn-1'), 'msg-1');

    const view = getConversationRuntimeViewSnapshot('conv-1');
    expect(view.state).toBe('running');
    expect(view.isProcessing).toBe(true);
    expect(view.canSendMessage).toBe(false);
    expect(view.localSubmitting).toBe(false);
    expect(view.activeTurnId).toBe('turn-1');
  });

  it('keeps cancelling runtime gated from new sends', () => {
    hydrateSucceeded('conv-1', cancellingRuntime('turn-cancel'));

    const view = getConversationRuntimeViewSnapshot('conv-1');
    expect(view.state).toBe('cancelling');
    expect(view.isProcessing).toBe(true);
    expect(view.canSendMessage).toBe(false);
    expect(view.activeTurnId).toBe('turn-cancel');
  });

  it('ignores stale stop ack for an older turn', () => {
    hydrateSucceeded('conv-1', runningRuntime('turn-2'));
    localStopRequested('conv-1', 'turn-1');
    localStopAcknowledged('conv-1', 'turn-1', runningRuntime('turn-2'));

    const view = getConversationRuntimeViewSnapshot('conv-1');
    expect(view.activeTurnId).toBe('turn-2');
    expect(view.isProcessing).toBe(true);
    expect(view.localStopping).toBe(false);
  });

  it('uses cancel response runtime summary as authoritative state', () => {
    hydrateSucceeded('conv-1', runningRuntime('turn-1'));
    localStopRequested('conv-1', 'turn-1');
    localStopAcknowledged('conv-1', 'turn-1', runningRuntime('turn-2'));

    const view = getConversationRuntimeViewSnapshot('conv-1');
    expect(view.activeTurnId).toBe('turn-2');
    expect(view.isProcessing).toBe(true);
    expect(view.localStopping).toBe(false);
  });
});

describe('acknowledged user cancellation metadata', () => {
  beforeEach(() => {
    resetConversationRuntimeViewStoreForTest();
    vi.spyOn(Date, 'now').mockReturnValue(1000);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('records a successful local stop acknowledgement while keeping cancelling runtime gated', () => {
    const conversationId = 'cancel-ack';
    localSendStarted(conversationId);
    localSendAccepted(conversationId, 'turn-1', runningRuntime('turn-1'), 'user-1');
    localStopRequested(conversationId, 'turn-1');
    expect(getConversationTurnSnapshot(conversationId).records.get('turn-1')?.state).toBe('running');
    vi.mocked(Date.now).mockReturnValue(9000);

    localStopAcknowledged(conversationId, 'turn-1', cancellingRuntime('turn-1'));

    expect(getConversationTurnSnapshot(conversationId).records.get('turn-1')).toEqual({
      turnId: 'turn-1',
      state: 'stopped',
      startedAt: 1000,
      completedAt: 9000,
      userCancelledAt: 9000,
    });
    expect(getConversationRuntimeViewSnapshot(conversationId)).toMatchObject({
      state: 'cancelling',
      isProcessing: true,
      canSendMessage: false,
      activeTurnId: 'turn-1',
    });
  });

  it('does not record cancellation for a failed request or a later unmatched acknowledgement', () => {
    const conversationId = 'cancel-failed';
    localSendAccepted(conversationId, 'turn-1', runningRuntime('turn-1'), 'user-1');
    localStopRequested(conversationId, 'turn-1');
    resetLocalGate(conversationId, 'stop_failed');
    localStopAcknowledged(conversationId, 'turn-1', idleRuntime());

    expect(getConversationTurnSnapshot(conversationId).records.get('turn-1')).toEqual({
      turnId: 'turn-1',
      state: 'running',
      startedAt: 1000,
    });
  });

  it('records the requested old turn without letting its acknowledgement replace the new active runtime', () => {
    const conversationId = 'cancel-new-turn';
    localSendAccepted(conversationId, 'turn-old', runningRuntime('turn-old'), 'user-old');
    localStopRequested(conversationId, 'turn-old');
    localSendStarted(conversationId);
    localSendAccepted(conversationId, 'turn-new', runningRuntime('turn-new'), 'user-new');

    localStopAcknowledged(conversationId, 'turn-old', idleRuntime());

    const snapshot = getConversationTurnSnapshot(conversationId);
    expect(snapshot.records.get('turn-old')?.state).toBe('stopped');
    expect(snapshot.records.get('turn-new')?.state).toBe('running');
    expect(getConversationRuntimeViewSnapshot(conversationId)).toMatchObject({
      activeTurnId: 'turn-new',
      isProcessing: true,
      canSendMessage: false,
    });
  });

  it('does not release a pending new send when the old stop acknowledgement arrives', () => {
    const conversationId = 'cancel-pending-send';
    localSendAccepted(conversationId, 'turn-old', runningRuntime('turn-old'), 'user-old');
    localStopRequested(conversationId, 'turn-old');
    localSendStarted(conversationId);

    localStopAcknowledged(conversationId, 'turn-old', idleRuntime());

    expect(getConversationTurnSnapshot(conversationId).records.get('turn-old')?.state).toBe('stopped');
    expect(getConversationRuntimeViewSnapshot(conversationId)).toMatchObject({
      localSubmitting: true,
      isProcessing: true,
      canSendMessage: false,
    });
  });

  it('retains the real stop request when an ordinary completion arrives before its successful acknowledgement', () => {
    const conversationId = 'cancel-completed-race';
    localSendAccepted(conversationId, 'turn-1', runningRuntime('turn-1'), 'user-1');
    localStopRequested(conversationId, 'turn-1');
    turnCompleted(conversationId, 'turn-1', idleRuntime());
    localStopAcknowledged(conversationId, 'turn-1', runningRuntime('turn-1'));

    expect(getConversationTurnSnapshot(conversationId).records.get('turn-1')?.state).toBe('stopped');
    expect(getConversationRuntimeViewSnapshot(conversationId)).toMatchObject({
      state: 'idle',
      activeTurnId: null,
      isProcessing: false,
      canSendMessage: true,
    });
  });

  it('does not cancel an unrelated turn without a matching active stop request', () => {
    const conversationId = 'cancel-unrelated';
    localSendAccepted(conversationId, 'turn-new', runningRuntime('turn-new'), 'user-new');
    localStopRequested(conversationId, 'turn-old');
    localStopAcknowledged(conversationId, 'turn-old', idleRuntime());

    expect(getConversationTurnSnapshot(conversationId).records.get('turn-old')).toBeUndefined();
    expect(getConversationRuntimeViewSnapshot(conversationId)).toMatchObject({
      activeTurnId: 'turn-new',
      isProcessing: true,
      canSendMessage: false,
    });
  });
});

function frame(type: string, turnId: string, data: unknown = {}, msgId = turnId): IResponseMessage {
  return { type, turn_id: turnId, msg_id: msgId, conversation_id: 'conversation-1', data };
}

function completed(
  turnId: string,
  state: IConversationTurnCompletedEvent['state'] = 'ai_waiting_input'
): IConversationTurnCompletedEvent {
  return {
    session_id: 'conversation-1',
    turn_id: turnId,
    status: 'finished',
    state,
    detail: '',
    can_send_message: true,
    runtime: {
      state: 'idle',
      can_send_message: true,
      has_task: false,
      is_processing: false,
      pending_confirmations: 0,
      turn_id: null,
      supports_midturn_delivery: false,
    },
    workspace: '',
    model: { platform: '', name: '', use_model: '' },
    last_message: { id: 'persisted-final', type: 'text', content: null, created_at: 20 },
  };
}

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  };
}

describe('conversation turn metadata', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps the server turn id when a text frame becomes a renderer message', () => {
    const message = transformMessage(frame('content', 'turn-1', 'reply'));
    expect(message?.turn_id).toBe('turn-1');
    expect(transformMessage({ ...frame('content', '', 'reply'), turn_id: undefined })?.turn_id).toBeUndefined();
  });

  it('associates an accepted user message with its turn without a stream frame', () => {
    const index = createConversationTurnIndex();
    index.accepted('conversation-1', 'turn-1', 'canonical-user-message', 10);
    const snapshot = index.getSnapshot('conversation-1');
    expect(resolveConversationMessageTurnId({ type: 'text', msg_id: 'canonical-user-message' }, snapshot)).toBe(
      'turn-1'
    );
    expect(snapshot.records.get('turn-1')?.startedAt).toBe(10);
  });

  it('keeps a late tool result in its original turn while preserving the new turn message id', () => {
    const index = createConversationTurnIndex();
    index.stream(frame('acp_tool_call', 'turn-1', { update: { tool_call_id: 'exec-1' } }));
    index.completed(completed('turn-1'), 20);
    index.stream(frame('acp_tool_call', 'turn-2', { update: { tool_call_id: 'exec-1' } }, 'turn-2-message'));
    const snapshot = index.getSnapshot('conversation-1');
    expect(
      resolveConversationMessageTurnId(
        { type: 'acp_tool_call', turn_id: 'turn-2', content: { update: { tool_call_id: 'exec-1' } } },
        snapshot
      )
    ).toBe('turn-1');
    expect(snapshot.messageTurnIds.get('turn-2-message')).toBe('turn-2');
    expect(snapshot.records.get('turn-1')?.state).toBe('completed');
  });

  it('does not reopen a completed turn when late start or content frames arrive', () => {
    const index = createConversationTurnIndex();
    index.stream({ ...frame('start', 'turn-1'), created_at: 10 });
    index.completed(completed('turn-1', 'stopped'), 20);
    index.stream(frame('start', 'turn-1'), 30);
    index.stream(frame('content', 'turn-1', 'late content'), 40);
    expect(index.getSnapshot('conversation-1').records.get('turn-1')).toEqual({
      turnId: 'turn-1',
      state: 'stopped',
      startedAt: 10,
      completedAt: 20,
      lastMessageId: 'persisted-final',
    });
  });

  it('keeps acknowledged user cancellation when ordinary finish and completion events arrive later', () => {
    const index = createConversationTurnIndex();
    index.accepted('conversation-1', 'turn-1', 'user-1', 10);
    index.cancelled('conversation-1', 'turn-1', 20);
    index.stream(frame('finish', 'turn-1'), 30);
    index.completed(completed('turn-1'), 40);
    index.completed(completed('turn-1', 'error'), 50);

    expect(index.getSnapshot('conversation-1').records.get('turn-1')).toEqual({
      turnId: 'turn-1',
      state: 'stopped',
      startedAt: 10,
      completedAt: 20,
      userCancelledAt: 20,
      lastMessageId: 'persisted-final',
    });
  });

  it('preserves an earlier completion time when cancellation acknowledgement arrives after finish', () => {
    const index = createConversationTurnIndex();
    index.accepted('conversation-1', 'turn-1', 'user-1', 10);
    index.stream(frame('finish', 'turn-1'), 20);
    index.cancelled('conversation-1', 'turn-1', 30);

    expect(index.getSnapshot('conversation-1').records.get('turn-1')).toEqual({
      turnId: 'turn-1',
      state: 'stopped',
      startedAt: 10,
      completedAt: 20,
      userCancelledAt: 30,
    });
  });

  it('restores acknowledged cancellation metadata in the same scope and keeps it through later completion', () => {
    const storage = memoryStorage();
    const index = createConversationTurnIndex(storage);
    index.setScope('backend/account-cancel');
    index.accepted('conversation-1', 'turn-1', 'user-1', 10);
    index.cancelled('conversation-1', 'turn-1', 20);
    const restored = createConversationTurnIndex(storage);
    restored.setScope('backend/account-cancel');
    restored.completed(completed('turn-1'), 30);

    expect(restored.getSnapshot('conversation-1').records.get('turn-1')).toMatchObject({
      state: 'stopped',
      startedAt: 10,
      completedAt: 20,
      userCancelledAt: 20,
    });
  });

  it('restores a cancelled transcript after a desktop restart chooses another backend port', () => {
    const storage = memoryStorage();
    const account = {
      desktop: true,
      userId: 'local-user',
      accountBaseUrl: 'https://accounts.example.test',
      accountEmail: 'reader@example.test',
    };
    vi.stubGlobal('window', { __backendPort: 31001 });
    const firstStartup = createConversationTurnIndex(storage);
    firstStartup.setScope(createConversationTurnScope({ ...account, backendUrl: getBaseUrl() }));
    firstStartup.accepted('conversation-1', 'turn-1', 'canonical-user-message', 10);
    firstStartup.stream(
      {
        ...frame('acp_tool_call', 'turn-1', { update: { tool_call_id: 'read-1' } }, 'assistant-message'),
        backend_turn_id: 'backend-turn-1',
      },
      15
    );
    firstStartup.cancelled('conversation-1', 'turn-1', 20);
    firstStartup.setScope(null);

    vi.stubGlobal('window', { __backendPort: 31099 });
    const secondStartup = createConversationTurnIndex(storage);
    secondStartup.setScope(createConversationTurnScope({ ...account, backendUrl: getBaseUrl() }));
    const snapshot = secondStartup.getSnapshot('conversation-1');
    const messages: (TurnTimelineItem & { backend_turn_id?: string })[] = [
      { id: 'user-row', msg_id: 'canonical-user-message', type: 'text', position: 'right' },
      { id: 'progress', msg_id: 'assistant-message', type: 'text', content: { content: 'Checking files' } },
      { id: 'tool-row', type: 'acp_tool_call', content: { update: { tool_call_id: 'read-1' } } },
      { id: 'backend-row', type: 'thinking', backend_turn_id: 'backend-turn-1' },
    ];
    const turns = groupMessageTurns(messages, {
      isProcessing: false,
      resolveTurnId: (item) => resolveConversationMessageTurnId(item, snapshot),
      getTurnState: (id) => snapshot.records.get(id)?.state,
    });

    expect(snapshot.records.get('turn-1')).toMatchObject({ state: 'stopped', userCancelledAt: 20 });
    expect(messages.map((message) => resolveConversationMessageTurnId(message, snapshot))).toEqual([
      'turn-1',
      'turn-1',
      'turn-1',
      'turn-1',
    ]);
    expect(turns.filter((turn) => turn.kind === 'turn')).toEqual([
      expect.objectContaining({ state: 'stopped', isRunning: false, finalItems: [], processItems: messages.slice(1) }),
    ]);
  });

  it.each([
    { userId: 'another-local-user' },
    { accountBaseUrl: 'https://another-account-service.example.test' },
    { accountEmail: 'another-reader@example.test' },
  ])('isolates desktop cancellation history when account identity changes: %j', (changedIdentity) => {
    const storage = memoryStorage();
    const identity = {
      desktop: true,
      backendUrl: 'http://127.0.0.1:31001',
      userId: 'local-user',
      accountBaseUrl: 'https://accounts.example.test',
      accountEmail: 'reader@example.test',
    };
    const original = createConversationTurnIndex(storage);
    original.setScope(createConversationTurnScope(identity));
    original.accepted('conversation-1', 'turn-1', 'user-1', 10);
    original.cancelled('conversation-1', 'turn-1', 20);

    const switched = createConversationTurnIndex(storage);
    switched.setScope(createConversationTurnScope({ ...identity, ...changedIdentity }));
    expect(switched.getSnapshot('conversation-1').records.size).toBe(0);
    switched.setScope(createConversationTurnScope(identity));
    expect(switched.getSnapshot('conversation-1').records.get('turn-1')?.state).toBe('stopped');
  });

  it.each(['http://web.example.test:31099', 'http://another-web.example.test:31001'])(
    'does not restore WebUI cancellation history on another origin: %s',
    (backendUrl) => {
      const storage = memoryStorage();
      const identity = { desktop: false, backendUrl: 'http://web.example.test:31001', userId: 'web-user' };
      const original = createConversationTurnIndex(storage);
      original.setScope(createConversationTurnScope(identity));
      original.accepted('conversation-1', 'turn-1', 'user-1', 10);
      original.cancelled('conversation-1', 'turn-1', 20);

      const anotherOrigin = createConversationTurnIndex(storage);
      anotherOrigin.setScope(createConversationTurnScope({ ...identity, backendUrl }));
      expect(anotherOrigin.getSnapshot('conversation-1').records.size).toBe(0);
      anotherOrigin.setScope(createConversationTurnScope(identity));
      expect(anotherOrigin.getSnapshot('conversation-1').records.get('turn-1')?.state).toBe('stopped');
    }
  );

  it('migrates matching old desktop ports once without losing cancellation or message links', () => {
    const storage = memoryStorage();
    const account = ['local-user', 'https://accounts.example.test', 'reader@example.test'];
    const oldScope = JSON.stringify(['http://127.0.0.1:31001', ...account]);
    const legacy = createConversationTurnIndex(storage);
    legacy.setScope(oldScope);
    legacy.accepted('conversation-1', 'turn-1', 'user-1', 10);
    legacy.stream(frame('acp_tool_call', 'turn-1', { update: { tool_call_id: 'read-1' } }), 15);
    legacy.cancelled('conversation-1', 'turn-1', 20);
    const oldPayload = storage.getItem(`aionui.conversation-turns.v1:${oldScope}`);
    const laterPort = createConversationTurnIndex(storage);
    laterPort.setScope(JSON.stringify(['http://127.0.0.1:31002', ...account]));
    laterPort.accepted('conversation-1', 'turn-1', 'later-message', 10);
    laterPort.completed(completed('turn-1'), 30);
    const stableScope = createConversationTurnScope({
      desktop: true,
      backendUrl: 'http://127.0.0.1:31099',
      userId: account[0],
      accountBaseUrl: account[1],
      accountEmail: account[2],
    });
    const migrated = createConversationTurnIndex(storage);
    migrated.setScope(stableScope);
    const snapshot = migrated.getSnapshot('conversation-1');

    expect(snapshot.records.get('turn-1')).toMatchObject({ state: 'stopped', userCancelledAt: 20 });
    expect([
      resolveConversationMessageTurnId({ type: 'text', msg_id: 'user-1' }, snapshot),
      resolveConversationMessageTurnId({ type: 'text', msg_id: 'later-message' }, snapshot),
      resolveConversationMessageTurnId(
        { type: 'acp_tool_call', content: { update: { tool_call_id: 'read-1' } } },
        snapshot
      ),
    ]).toEqual(['turn-1', 'turn-1', 'turn-1']);
    expect(storage.getItem(`aionui.conversation-turns.v1:${oldScope}`)).toBe(oldPayload);
    const save = vi.spyOn(storage, 'setItem');
    const restarted = createConversationTurnIndex(storage);
    restarted.setScope(stableScope);
    expect(restarted.getSnapshot('conversation-1').records.get('turn-1')?.state).toBe('stopped');
    expect(save).not.toHaveBeenCalled();
  });

  it.each([
    { backendUrl: 'http://remote.example.test:31001' },
    { userId: 'another-local-user' },
    { accountBaseUrl: 'https://another-service.example.test' },
    { accountEmail: 'another-reader@example.test' },
  ])('does not import an old cache belonging to another origin or account: %j', (legacyIdentity) => {
    const storage = memoryStorage();
    const identity = {
      desktop: true,
      backendUrl: 'http://127.0.0.1:31099',
      userId: 'local-user',
      accountBaseUrl: 'https://accounts.example.test',
      accountEmail: 'reader@example.test',
    };
    const source = { ...identity, backendUrl: 'http://127.0.0.1:31001', ...legacyIdentity };
    const legacy = createConversationTurnIndex(storage);
    legacy.setScope(JSON.stringify([source.backendUrl, source.userId, source.accountBaseUrl, source.accountEmail]));
    legacy.cancelled('conversation-1', 'turn-1', 20);

    const migrated = createConversationTurnIndex(storage);
    migrated.setScope(createConversationTurnScope(identity));
    expect(migrated.getSnapshot('conversation-1').records.size).toBe(0);
  });

  it.each([
    { accountBaseUrl: '', accountEmail: 'reader@example.test' },
    { accountBaseUrl: 'https://accounts.example.test', accountEmail: '' },
  ])('does not migrate an old desktop cache before the account is known: %j', (account) => {
    const storage = memoryStorage();
    const legacy = createConversationTurnIndex(storage);
    legacy.setScope(
      JSON.stringify(['http://127.0.0.1:31001', 'local-user', account.accountBaseUrl, account.accountEmail])
    );
    legacy.cancelled('conversation-1', 'turn-1', 20);
    const restored = createConversationTurnIndex(storage);
    restored.setScope(
      createConversationTurnScope({
        ...account,
        desktop: true,
        backendUrl: 'http://127.0.0.1:31099',
        userId: 'local-user',
      })
    );
    expect(restored.getSnapshot('conversation-1').records.size).toBe(0);
  });

  it('keeps an existing empty stable cache authoritative instead of resurrecting old cancellations', () => {
    const storage = memoryStorage();
    const identity = {
      desktop: true,
      backendUrl: 'http://127.0.0.1:31099',
      userId: 'local-user',
      accountBaseUrl: 'https://accounts.example.test',
      accountEmail: 'reader@example.test',
    };
    const legacy = createConversationTurnIndex(storage);
    legacy.setScope(
      JSON.stringify(['http://127.0.0.1:31001', identity.userId, identity.accountBaseUrl, identity.accountEmail])
    );
    legacy.cancelled('conversation-1', 'turn-1', 20);
    const stableScope = createConversationTurnScope(identity);
    storage.setItem(`aionui.conversation-turns.v1:${stableScope}`, JSON.stringify({ version: 1, conversations: [] }));

    const restored = createConversationTurnIndex(storage);
    restored.setScope(stableScope);
    expect(restored.getSnapshot('conversation-1').records.size).toBe(0);
    const restarted = createConversationTurnIndex(storage);
    restarted.setScope(stableScope);
    expect(restarted.getSnapshot('conversation-1').records.size).toBe(0);
  });

  it('rejects a malformed cancellation timestamp from stored display metadata', () => {
    const storage = memoryStorage();
    storage.setItem(
      'aionui.conversation-turns.v1:scope',
      JSON.stringify({
        version: 1,
        conversations: [
          ['conversation-1', { records: [{ turnId: 'turn-1', state: 'completed', userCancelledAt: '20' }] }],
        ],
      })
    );
    const index = createConversationTurnIndex(storage);
    index.setScope('scope');

    expect(index.getSnapshot('conversation-1').records.get('turn-1')).toEqual({ turnId: 'turn-1', state: 'completed' });
  });

  it('does not invent a start time when only a completion was observed', () => {
    const index = createConversationTurnIndex();
    index.completed(completed('turn-1', 'error'), 20);
    expect(index.getSnapshot('conversation-1').records.get('turn-1')?.startedAt).toBeUndefined();
    expect(index.getSnapshot('conversation-1').records.get('turn-1')?.state).toBe('error');
  });

  it('does not treat waiting for confirmation as normal completion', () => {
    const index = createConversationTurnIndex();
    index.accepted('conversation-1', 'turn-1', 'user-1', 10);
    index.completed(completed('turn-1', 'ai_waiting_confirmation'), 20);
    expect(index.getSnapshot('conversation-1').records.get('turn-1')?.state).toBe('running');
  });

  it('restores metadata only in the same backend and account scope, without persisting bodies', () => {
    const storage = memoryStorage();
    const save = vi.spyOn(storage, 'setItem');
    const index = createConversationTurnIndex(storage);
    index.setScope('backend/account-1');
    index.stream(frame('start', 'turn-1'), 10);
    index.stream(frame('content', 'turn-1', 'private body'), 11);
    index.completed(completed('turn-1'), 20);
    index.setScope('backend/account-2');
    expect(index.getSnapshot('conversation-1').records.size).toBe(0);
    index.setScope('backend/account-1');
    expect(index.getSnapshot('conversation-1').records.get('turn-1')?.completedAt).toBe(20);
    expect(save.mock.calls.some(([, payload]) => payload.includes('private body'))).toBe(false);
  });

  it('does not publish or write storage again for subsequent tokens with unchanged metadata', () => {
    const storage = memoryStorage();
    const save = vi.spyOn(storage, 'setItem');
    const index = createConversationTurnIndex(storage);
    index.setScope('scope');
    index.stream(frame('content', 'turn-1', 'first'));
    const listener = vi.fn();
    index.subscribe(listener);
    save.mockClear();
    index.stream(frame('content', 'turn-1', 'second'));
    expect(listener).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it('keeps live grouping available when local storage is corrupt or unavailable', () => {
    const storage = {
      getItem: () => 'invalid JSON',
      setItem: () => {
        throw new Error('storage unavailable');
      },
    };
    const index = createConversationTurnIndex(storage);
    index.setScope('scope');
    index.accepted('conversation-1', 'turn-1', 'user-1', 10);
    index.completed(completed('turn-1'), 20);
    expect(index.getSnapshot('conversation-1').records.get('turn-1')?.state).toBe('completed');
    expect(index.getSnapshot('missing').records.size).toBe(0);
  });
});
