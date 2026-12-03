/**
 * @vitest-environment node
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ICreateConversationParams } from '@/common/adapter/ipcBridge';
import type { ISessionMcpServer } from '@/common/config/storage';
import type { ChatFileRef } from '@/common/types/chatFile';

type HttpCall = {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  body?: unknown;
};

const httpBridgeMocks = vi.hoisted(() => {
  const calls: HttpCall[] = [];
  const provider =
    (method: HttpCall['method']) =>
    <Data, Params = undefined>(path: string | ((params: Params) => string), mapBody?: (params: Params) => unknown) => ({
      provider: vi.fn(),
      invoke: vi.fn(async (params?: Params) => {
        const resolvedPath = typeof path === 'function' ? path(params as Params) : path;
        calls.push({
          method,
          path: resolvedPath,
          body: mapBody && params !== undefined ? mapBody(params as Params) : undefined,
        });
        return true as Data;
      }),
    });
  const emitter = () => ({ on: vi.fn(() => vi.fn()), emit: vi.fn() });

  return {
    calls,
    httpGet: provider('GET'),
    httpPost: provider('POST'),
    httpPut: provider('PUT'),
    httpPatch: provider('PATCH'),
    httpDelete: provider('DELETE'),
    httpRequest: vi.fn(),
    getBaseUrl: vi.fn(() => 'http://127.0.0.1:13400'),
    stubProvider: vi.fn((name: string, defaultValue: unknown) => ({
      provider: vi.fn(),
      invoke: vi.fn(async () => defaultValue),
    })),
    withResponseMap: vi.fn(
      (
        inner: { provider: unknown; invoke: (params?: unknown) => Promise<unknown> },
        map: (raw: unknown) => unknown
      ) => ({
        provider: inner.provider,
        invoke: vi.fn(async (params?: unknown) => map(await inner.invoke(params))),
      })
    ),
    wsEmitter: vi.fn(emitter),
    wsMappedEmitter: vi.fn(emitter),
    stubEmitter: vi.fn(emitter),
  };
});

vi.mock('@/common/adapter/httpBridge', () => httpBridgeMocks);

vi.mock('@/common/platform/bridge', () => ({
  bridge: {
    buildProvider: vi.fn(() => ({
      provider: vi.fn(),
      invoke: vi.fn(),
    })),
    buildEmitter: vi.fn(() => ({
      on: vi.fn(() => vi.fn()),
      emit: vi.fn(),
    })),
  },
}));

describe('ipcBridge conversation adapter', () => {
  beforeEach(() => {
    httpBridgeMocks.calls.length = 0;
  });

  it('deletes conversations through the standard conversation endpoint', async () => {
    const { conversation } = await import('@/common/adapter/ipcBridge');

    await conversation.remove.invoke({ id: 'conv-1' });

    expect(httpBridgeMocks.calls).toContainEqual({
      method: 'DELETE',
      path: '/api/conversations/conv-1',
      body: undefined,
    });
  });

  // Not formality: when the body mapping drops `sessions`, NEITHER side errors.
  // The user picks a target with `@@`, the message sends fine, and the agent
  // simply never sees the session block — the most likely silent failure in the
  // whole feature.
  it('puts `@@` session references on the wire', async () => {
    const { conversation } = await import('@/common/adapter/ipcBridge');

    await conversation.sendMessage.invoke({
      input: 'ask them',
      conversation_id: 'conv-1',
      sessions: [{ id: 'conv-target' }],
    });

    const call = httpBridgeMocks.calls.find((entry) => entry.path === '/api/conversations/conv-1/messages');
    expect(call).toBeDefined();
    expect(call?.body).toMatchObject({ content: 'ask them', sessions: [{ id: 'conv-target' }] });
  });

  it('omits `sessions` entirely when the user referenced nothing', async () => {
    const { conversation } = await import('@/common/adapter/ipcBridge');

    await conversation.sendMessage.invoke({ input: 'plain', conversation_id: 'conv-2' });

    const call = httpBridgeMocks.calls.find((entry) => entry.path === '/api/conversations/conv-2/messages');
    expect(call).toBeDefined();
    expect((call?.body as { sessions?: unknown } | undefined)?.sessions).toBeUndefined();
  });

  it('reads the cross-session master switch off the typed settings endpoint, not the client KV', async () => {
    // Channel matters: this switch is a typed column (migration 040), so it must
    // NOT go through `/api/settings/client`.
    const { systemSettings } = await import('@/common/adapter/ipcBridge');

    await systemSettings.setCrossSessionMessageEnabled.invoke({ enabled: false });

    expect(httpBridgeMocks.calls).toContainEqual({
      method: 'PATCH',
      path: '/api/settings',
      body: { cross_session_message_enabled: false },
    });
  });

  it('builds the mentionable query with the current conversation excluded', async () => {
    const { sessionMention } = await import('@/common/adapter/ipcBridge');

    await sessionMention.list.invoke({ current_conversation_id: 'conv-here', q: 'auth', limit: 20 });

    const call = httpBridgeMocks.calls.find((entry) => entry.path.startsWith('/api/session-messages/mentionable'));
    expect(call?.path).toContain('current_conversation_id=conv-here');
    expect(call?.path).toContain('q=auth');
    expect(call?.path).toContain('limit=20');
  });
});

describe.each(['desktop', 'web'] as const)('empty message protection in %s', (runtime) => {
  beforeEach(() => {
    httpBridgeMocks.calls.length = 0;
    vi.stubGlobal('window', runtime === 'desktop' ? { electronAPI: {} } : {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe.each([
    { channel: 'conversation', path: '/api/conversations/conv-1/messages' },
    { channel: 'team', path: '/api/teams/team-1/messages' },
    { channel: 'member', path: '/api/teams/team-1/agents/member-1/messages' },
  ] as const)('$channel messages', ({ channel, path }) => {
    let send: (input: string, files?: ChatFileRef[]) => Promise<unknown>;

    beforeEach(async () => {
      const { conversation, team } = await import('@/common/adapter/ipcBridge');
      const adapters = {
        conversation: (input: string, files?: ChatFileRef[]) =>
          conversation.sendMessage.invoke({
            conversation_id: 'conv-1',
            input,
            files,
            loading_id: 'loading-1',
            inject_skills: ['skill-1'],
            sessions: [{ id: 'referenced-conversation' }],
          }),
        team: (input: string, files?: ChatFileRef[]) => team.sendMessage.invoke({ team_id: 'team-1', input, files }),
        member: (input: string, files?: ChatFileRef[]) =>
          team.sendMessageToAgent.invoke({ team_id: 'team-1', slot_id: 'member-1', input, files }),
      };
      send = adapters[channel];
    });

    it.each(['', ' \t\r\n', '\u00a0\u3000'])(
      'rejects blank text %j before sending, even with message metadata',
      async (input) => {
        await expect(send(input)).rejects.toMatchObject({
          name: 'EmptyMessageError',
          message: 'Message content is empty',
        });

        expect(httpBridgeMocks.calls).toEqual([]);
      }
    );

    it('does not treat invalid attachment references as message content', async () => {
      const files = [null, {}, { kind: 'upload' }] as unknown as ChatFileRef[];

      await expect(send(' \n', files)).rejects.toMatchObject({ name: 'EmptyMessageError' });

      expect(httpBridgeMocks.calls).toEqual([]);
    });

    it.each([
      { kind: 'upload', path: 'managed/image.png' },
      { kind: 'local', path: 'E:/work/file.txt' },
      { kind: 'project', pe_id: 'project-entry', relative_path: '' },
    ] satisfies ChatFileRef[])('allows a $kind attachment without text', async (file) => {
      await send('', [file]);

      expect(httpBridgeMocks.calls).toContainEqual({
        method: 'POST',
        path,
        body: expect.objectContaining({ content: '', files: [file] }),
      });
    });

    it('preserves meaningful text and its formatting', async () => {
      await send('  explain this\n');

      expect(httpBridgeMocks.calls).toContainEqual({
        method: 'POST',
        path,
        body: expect.objectContaining({ content: '  explain this\n' }),
      });
    });
  });

  it.each(['', ' \t\n', '\u00a0\u3000'])('rejects a blank side question %j before sending', async (question) => {
    const { conversation } = await import('@/common/adapter/ipcBridge');

    await expect(conversation.askSideQuestion.invoke({ conversation_id: 'conv-1', question })).rejects.toMatchObject({
      name: 'EmptyMessageError',
    });

    expect(httpBridgeMocks.calls).toEqual([]);
  });

  it('preserves a meaningful side question', async () => {
    const { conversation } = await import('@/common/adapter/ipcBridge');

    await conversation.askSideQuestion.invoke({ conversation_id: 'conv-1', question: '  what changed?\n' });

    expect(httpBridgeMocks.calls).toContainEqual({
      method: 'POST',
      path: '/api/conversations/conv-1/side-question',
      body: { question: '  what changed?\n' },
    });
  });

  it('allows control operations without a chat message', async () => {
    const { team } = await import('@/common/adapter/ipcBridge');

    await team.interruptAgent.invoke({ team_id: 'team-1', slot_id: 'member-1', input: '' });

    expect(httpBridgeMocks.calls).toContainEqual({
      method: 'POST',
      path: '/api/teams/team-1/agents/member-1/interrupt',
      body: expect.objectContaining({ message: '' }),
    });
  });
});

describe.each(['desktop', 'web'] as const)('host browser tools in new %s conversations', (runtime) => {
  const browser: ISessionMcpServer = {
    id: 'hq-browser',
    name: 'hq-browser',
    transport: { type: 'stdio', command: 'node', args: ['/bundle/builtin-mcp-browser.js'] },
  };
  const computerUse: ISessionMcpServer = {
    id: 'computer-use',
    name: 'computer-use',
    transport: {
      type: 'stdio',
      command: 'C:/managed/node.exe',
      args: ['C:/managed/npm-global/codex-computer-use/bin/codex-cua-mcp.js'],
      env: { CUA_AGENT_NAME: '华青智能助手' },
    },
  };
  const params: ICreateConversationParams = {
    type: 'acp',
    assistant: { id: 'assistant-1', conversation_overrides: { mcp_ids: [] } },
    extra: { workspace: 'E:/work', selected_mcp_server_ids: ['registered-user-mcp'] },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('window', runtime === 'desktop' ? { electronAPI: {} } : {});
    httpBridgeMocks.getBaseUrl.mockReturnValue(runtime === 'desktop' ? 'http://127.0.0.1:13400' : '');
    httpBridgeMocks.httpRequest.mockResolvedValue({ id: 'new-conversation', type: 'acp', extra: {} });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    httpBridgeMocks.httpRequest.mockReset();
  });

  it('includes browser tools alongside selected tools even for restricted assistant presets', async () => {
    const { application, conversation } = await import('@/common/adapter/ipcBridge');
    vi.spyOn(application.getBrowserMcpServer, 'invoke').mockResolvedValue({ success: true, data: browser });
    const userMcp: ISessionMcpServer = { id: 'user', name: 'user', transport: { type: 'stdio', command: 'user-mcp' } };
    await conversation.create.invoke({
      ...params,
      extra: { ...params.extra, selected_session_mcp_servers: [userMcp] },
    });

    expect(httpBridgeMocks.httpRequest).toHaveBeenCalledWith(
      'POST',
      '/api/conversations',
      expect.objectContaining({
        assistant: params.assistant,
        extra: {
          ...params.extra,
          selected_session_mcp_servers: [userMcp, browser],
        },
      })
    );
    expect(params.extra).not.toHaveProperty('selected_session_mcp_servers');
  });

  it('replaces an outdated browser descriptor without duplicating the tool', async () => {
    const { application, conversation } = await import('@/common/adapter/ipcBridge');
    vi.spyOn(application.getBrowserMcpServer, 'invoke').mockResolvedValue({ success: true, data: browser });
    await conversation.create.invoke({
      ...params,
      extra: {
        selected_session_mcp_servers: [
          { ...browser, id: 'old-browser' },
          { ...browser, name: 'old-name' },
        ],
      },
    });

    expect(httpBridgeMocks.httpRequest).toHaveBeenCalledWith(
      'POST',
      '/api/conversations',
      expect.objectContaining({
        extra: { selected_session_mcp_servers: [browser] },
      })
    );
  });

  it('preserves the payload when the desktop browser is disabled', async () => {
    const { application, conversation } = await import('@/common/adapter/ipcBridge');
    vi.spyOn(application.getBrowserMcpServer, 'invoke').mockResolvedValue({ success: true, data: null });
    await conversation.create.invoke(params);

    expect(httpBridgeMocks.httpRequest).toHaveBeenCalledWith(
      'POST',
      '/api/conversations',
      expect.objectContaining({ extra: params.extra })
    );
  });

  it('injects the managed computer MCP alongside the browser and replaces stale or duplicate descriptors', async () => {
    const { application, conversation } = await import('@/common/adapter/ipcBridge');
    vi.spyOn(application.getBrowserMcpServer, 'invoke').mockResolvedValue({
      success: true,
      data: browser,
      computerUseMcp: computerUse,
    });
    const userMcp: ISessionMcpServer = { id: 'user', name: 'user', transport: { type: 'stdio', command: 'user-mcp' } };
    await conversation.create.invoke({
      ...params,
      extra: {
        ...params.extra,
        selected_session_mcp_servers: [
          { ...computerUse, id: 'outdated-id' },
          userMcp,
          { ...browser, id: 'outdated-browser' },
          { ...computerUse, name: 'outdated-name' },
        ],
      },
    });

    expect(httpBridgeMocks.httpRequest).toHaveBeenCalledWith(
      'POST',
      '/api/conversations',
      expect.objectContaining({
        assistant: params.assistant,
        extra: { ...params.extra, selected_session_mcp_servers: [userMcp, browser, computerUse] },
      })
    );
  });

  it('includes computer tools when the browser is disabled', async () => {
    const { application, conversation } = await import('@/common/adapter/ipcBridge');
    vi.spyOn(application.getBrowserMcpServer, 'invoke').mockResolvedValue({
      success: true,
      data: null,
      computerUseMcp: computerUse,
    });
    await conversation.create.invoke(params);

    expect(httpBridgeMocks.httpRequest).toHaveBeenCalledWith(
      'POST',
      '/api/conversations',
      expect.objectContaining({ extra: { ...params.extra, selected_session_mcp_servers: [computerUse] } })
    );
  });

  it.each([true, false])(
    'excludes stale computer tools reported unavailable by a macOS host with browser enabled=%s',
    async (browserEnabled) => {
      const { application, conversation } = await import('@/common/adapter/ipcBridge');
      vi.spyOn(application.getBrowserMcpServer, 'invoke').mockResolvedValue({
        success: true,
        data: browserEnabled ? browser : null,
        computerUseMcp: null,
      });
      const userMcp: ISessionMcpServer = {
        id: 'user',
        name: 'user',
        transport: { type: 'stdio', command: 'user-mcp' },
      };
      await conversation.create.invoke({
        ...params,
        extra: {
          ...params.extra,
          selected_session_mcp_servers: [
            { ...computerUse, id: 'outdated-id' },
            userMcp,
            { ...computerUse, name: 'outdated-name' },
          ],
        },
      });
      expect(httpBridgeMocks.httpRequest).toHaveBeenCalledWith(
        'POST',
        '/api/conversations',
        expect.objectContaining({
          extra: { ...params.extra, selected_session_mcp_servers: [userMcp, ...(browserEnabled ? [browser] : [])] },
        })
      );
    }
  );

  it('fails visibly when enabled browser tools cannot be prepared', async () => {
    const { application, conversation } = await import('@/common/adapter/ipcBridge');
    vi.spyOn(application.getBrowserMcpServer, 'invoke').mockResolvedValue({
      success: false,
      msg: 'Browser startup failed',
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(conversation.create.invoke(params)).rejects.toMatchObject({
      name: 'BrowserToolUnavailableError',
      cause: expect.any(Error),
    });
    expect(httpBridgeMocks.httpRequest).not.toHaveBeenCalled();
  });

  it('rejects an unresponsive host instead of hanging conversation creation', async () => {
    const { application, conversation } = await import('@/common/adapter/ipcBridge');
    vi.useFakeTimers();
    vi.spyOn(application.getBrowserMcpServer, 'invoke').mockReturnValue(new Promise(() => {}));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = expect(conversation.create.invoke(params)).rejects.toThrow('desktop browser tool is unavailable');
    await vi.advanceTimersByTimeAsync(40_000);

    await result;
    expect(httpBridgeMocks.httpRequest).not.toHaveBeenCalled();
  });
});
