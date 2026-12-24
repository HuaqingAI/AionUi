/**
 * @vitest-environment node
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assistants, connectors, conversation, fs, skillMarket } from '@/common/adapter/ipcBridge';
import type { AssistantDetail } from '@/common/types/agent/assistantTypes';
import { BackendHttpError } from '@/common/adapter/httpBridge';
import { detachedAssistantSkillSettingKey } from '@/common/config/clientSettings';
import { fromBackendSkillFileNodes, resolveWebSkillFile } from '@/common/adapter/workspaceMapper';

// Keep these spies available when Vitest runs the hoisted module factories before imports.
const mocks = vi.hoisted(() => ({
  nativeListSkillFiles: vi.fn(async () => [{ name: 'native', relativePath: 'native', type: 'file' }]),
  nativeReadSkillFile: vi.fn(async () => 'native content'),
  webListSkillFiles: vi.fn(),
  webReadSkillFile: vi.fn(),
  webImportSkill: vi.fn(),
  webDeleteSkill: vi.fn(),
  webListSkills: vi.fn(),
  webListAssistants: vi.fn(),
  webGetAssistant: vi.fn(),
  webUpdateAssistant: vi.fn(),
  webGetConversation: vi.fn(),
  webSkillMetadata: vi.fn(),
  nativeSkillMetadata: vi.fn(),
  nativeMarket: vi.fn(),
  nativeConnector: vi.fn(),
  nativeImportSkill: vi.fn(),
  nativeDeleteSkill: vi.fn(),
  httpRequest: vi.fn(),
  getBaseUrl: vi.fn(),
}));

// The adapter creates native providers during module evaluation, so expose
// deterministic implementations for the two skill-file IPC channels.
vi.mock('@/common/platform/bridge', () => ({
  bridge: {
    buildProvider: vi.fn((channel: string) => {
      const invoke =
        {
          'skills.files.list': mocks.nativeListSkillFiles,
          'skills.files.read': mocks.nativeReadSkillFile,
          'skill-market.local-metadata': mocks.nativeSkillMetadata,
          'skills.mutate.import': mocks.nativeImportSkill,
          'skills.mutate.delete': mocks.nativeDeleteSkill,
        }[channel] ?? (channel.startsWith('connectors.') ? mocks.nativeConnector : mocks.nativeMarket);
      return { provider: vi.fn(), invoke };
    }),
    buildEmitter: vi.fn(() => ({
      on: vi.fn(() => vi.fn()),
      emit: vi.fn(),
    })),
  },
}));

// WebUI falls back to the generic filesystem endpoints; unrelated HTTP
// providers stay inert so importing the shared adapter has no side effects.
vi.mock('@/common/adapter/httpBridge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/common/adapter/httpBridge')>();
  const provider = () => ({ provider: vi.fn(), invoke: vi.fn() });
  const emitter = () => ({ on: vi.fn(() => vi.fn()), emit: vi.fn() });
  return {
    BackendHttpError: actual.BackendHttpError,
    isBackendHttpError: actual.isBackendHttpError,
    httpGet: vi.fn((path: string | ((params: { id: string; locale?: string }) => string)) => {
      if (path === '/api/skills') return { provider: vi.fn(), invoke: mocks.webListSkills };
      if (path === '/api/assistants') return { provider: vi.fn(), invoke: mocks.webListAssistants };
      if (typeof path === 'function') {
        return {
          provider: vi.fn(),
          invoke: vi.fn((params: { id: string; locale?: string }) => {
            const resolvedPath = path(params);
            if (resolvedPath.startsWith('/api/assistants/')) return mocks.webGetAssistant(params);
            if (resolvedPath.startsWith('/api/conversations/')) return mocks.webGetConversation(params);
            return undefined;
          }),
        };
      }
      if (path === '/api/remote/skill-display-metadata') return { provider: vi.fn(), invoke: mocks.webSkillMetadata };
      return provider();
    }),
    httpPost: vi.fn((path: string) => {
      if (path === '/api/fs/dir') return { provider: vi.fn(), invoke: mocks.webListSkillFiles };
      if (path === '/api/fs/read') return { provider: vi.fn(), invoke: mocks.webReadSkillFile };
      if (path === '/api/skills/import') return { provider: vi.fn(), invoke: mocks.webImportSkill };
      return provider();
    }),
    httpPut: vi.fn((path: string | ((params: { id: string }) => string)) => {
      if (typeof path === 'function' && path({ id: 'example' }).startsWith('/api/assistants/')) {
        return { provider: vi.fn(), invoke: mocks.webUpdateAssistant };
      }
      return provider();
    }),
    httpPatch: vi.fn(provider),
    httpDelete: vi.fn(() => ({ provider: vi.fn(), invoke: mocks.webDeleteSkill })),
    httpRequest: mocks.httpRequest,
    getBaseUrl: mocks.getBaseUrl,
    stubProvider: vi.fn(() => ({ provider: vi.fn(), invoke: vi.fn() })),
    withResponseMap: vi.fn((inner: unknown) => inner),
    wsEmitter: vi.fn(emitter),
    wsMappedEmitter: vi.fn(emitter),
    stubEmitter: vi.fn(emitter),
  };
});

type WindowWithElectron = { electronAPI?: unknown; location?: URL };

const setElectron = (present: boolean): void => {
  // The production adapter detects Electron through the preload API exposed on window.
  const win = globalThis as unknown as { window?: WindowWithElectron };
  if (!win.window) win.window = { location: new URL('https://remote.example.test') };
  if (present) win.window.electronAPI = { emit: vi.fn(), on: vi.fn() };
  else delete win.window.electronAPI;
  mocks.getBaseUrl.mockReturnValue(present ? 'http://127.0.0.1:13400' : '');
};

const skillAssistantDetail = (): AssistantDetail => ({
  id: 'assistant-example',
  source: 'user',
  agent_status: 'online',
  team_selectable: true,
  deletable: true,
  profile: { name: 'Example', name_i18n: {}, description_i18n: {} },
  state: { enabled: true, sort_order: 0 },
  engine: { agent_id: 'agent-example' },
  rules: { content: 'Keep these rules', storage_mode: 'user_file' },
  prompts: { recommended: ['Keep this prompt'], recommended_i18n: {} },
  defaults: {
    model: { mode: 'auto' },
    permission: { mode: 'auto' },
    thought_level: { mode: 'auto' },
    skills: { mode: 'fixed', value: ['installed', 'deleted'] },
    mcps: { mode: 'fixed', value: ['mcp-example'] },
  },
  capabilities: {
    default_skill_ids: ['installed', 'deleted'],
    custom_skill_names: ['deleted'],
    default_disabled_builtin_skill_ids: ['builtin-opt-out'],
  },
  preferences: {
    last_skill_ids: ['deleted', 'installed'],
    last_disabled_builtin_skill_ids: ['builtin-opt-out'],
    last_mcp_ids: ['mcp-example'],
  },
});

describe('installed skill selections', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.webListSkills.mockReset().mockResolvedValue([{ name: 'installed' }]);
    mocks.webGetAssistant.mockReset().mockResolvedValue(skillAssistantDetail());
    mocks.webListAssistants.mockReset();
    mocks.webUpdateAssistant.mockReset().mockResolvedValue({ id: 'assistant-example' });
    mocks.httpRequest.mockReset().mockImplementation(async (method: string, path: string) => {
      if (method === 'GET' && path.startsWith('/api/settings/client?keys=')) return {};
      return { id: 'new-conversation', type: 'acp', extra: {} };
    });
  });

  it('removes deleted skill references from assistant catalogs without changing the source data', async () => {
    const source = [{ id: 'example', enabled_skills: ['deleted', 'installed'], custom_skill_names: ['deleted'] }];
    mocks.webListAssistants.mockResolvedValue(source);

    await expect(assistants.list.invoke()).resolves.toEqual([
      { id: 'example', enabled_skills: ['installed'], custom_skill_names: [] },
    ]);
    expect(source[0].enabled_skills).toEqual(['deleted', 'installed']);
  });

  it.each(['fixed', 'auto'])('reconciles assistant defaults and remembered skills in %s mode', async (mode) => {
    const detail = skillAssistantDetail();
    detail.defaults.skills.mode = mode;
    mocks.webGetAssistant.mockResolvedValue(detail);

    await expect(assistants.get.invoke({ id: detail.id })).resolves.toEqual({
      ...detail,
      defaults: { ...detail.defaults, skills: { mode, value: ['installed'] } },
      capabilities: { ...detail.capabilities, default_skill_ids: ['installed'], custom_skill_names: [] },
      preferences: { ...detail.preferences, last_skill_ids: ['installed'] },
    });
    expect(detail.capabilities.default_skill_ids).toEqual(['installed', 'deleted']);
  });

  it('keeps assistant selections intact when the installed catalog cannot be read', async () => {
    const detail = skillAssistantDetail();
    const error = new Error('Catalog unavailable');
    mocks.webListSkills.mockRejectedValue(error);
    mocks.webGetAssistant.mockResolvedValue(detail);

    await expect(assistants.get.invoke({ id: detail.id })).rejects.toBe(error);
    expect(detail.defaults.skills.value).toEqual(['installed', 'deleted']);
  });

  it('rechecks cached skill overrides before creating a conversation', async () => {
    const assistant = {
      id: 'example',
      conversation_overrides: { skill_ids: ['deleted', 'installed'], mcp_ids: ['mcp-example'] },
    };

    await conversation.create.invoke({ assistant, extra: {} });

    expect(mocks.httpRequest).toHaveBeenCalledWith(
      'POST',
      '/api/conversations',
      expect.objectContaining({
        assistant: {
          ...assistant,
          conversation_overrides: { ...assistant.conversation_overrides, skill_ids: ['installed'] },
        },
      })
    );
    expect(assistant.conversation_overrides.skill_ids).toEqual(['deleted', 'installed']);
  });

  it.each(['fixed', 'auto'])('does not inherit deleted skills when %s defaults are left to Core', async (mode) => {
    const detail = skillAssistantDetail();
    detail.defaults.skills.mode = mode;
    mocks.webGetAssistant.mockResolvedValue(detail);

    await conversation.create.invoke({ assistant: { id: detail.id }, extra: {} });

    expect(mocks.httpRequest).toHaveBeenCalledWith(
      'POST',
      '/api/conversations',
      expect.objectContaining({
        assistant: { id: detail.id, conversation_overrides: { skill_ids: ['installed'] } },
      })
    );
  });

  it('keeps an explicit empty skill selection instead of restoring assistant defaults', async () => {
    const assistant = { id: 'example', conversation_overrides: { skill_ids: [] } };

    await conversation.create.invoke({ assistant, extra: {} });

    expect(mocks.httpRequest).toHaveBeenCalledWith(
      'POST',
      '/api/conversations',
      expect.objectContaining({ assistant })
    );
    expect(mocks.webGetAssistant).not.toHaveBeenCalled();
  });

  it('filters legacy preset skill selections while preserving existing conversation snapshots', async () => {
    mocks.webGetConversation.mockResolvedValue({ id: 'existing', type: 'acp', extra: { skills: ['deleted'] } });
    await conversation.create.invoke({ type: 'acp', extra: { preset_enabled_skills: ['deleted', 'installed'] } });

    expect(mocks.httpRequest).toHaveBeenCalledWith(
      'POST',
      '/api/conversations',
      expect.objectContaining({
        extra: { preset_enabled_skills: ['installed'] },
      })
    );
    await expect(conversation.get.invoke({ id: 'existing' })).resolves.toMatchObject({
      extra: { skills: ['deleted'] },
    });
  });

  it('does not create a conversation with stale selections when the catalog request fails', async () => {
    mocks.webListSkills.mockRejectedValue(new Error('Catalog unavailable'));

    await expect(
      conversation.create.invoke({
        assistant: { id: 'example', conversation_overrides: { skill_ids: ['deleted'] } },
        extra: {},
      })
    ).rejects.toThrow('Catalog unavailable');
    expect(mocks.httpRequest).not.toHaveBeenCalledWith('POST', '/api/conversations', expect.anything());
  });

  it.each([true, false])('keeps a reinstalled skill detached from the assistant on Electron=%s', async (electron) => {
    setElectron(electron);
    const detachedKey = detachedAssistantSkillSettingKey('assistant-example', 'deleted');
    const settings = { [detachedKey]: true };
    mocks.httpRequest.mockResolvedValue(settings);
    mocks.webListAssistants.mockResolvedValue([
      { id: 'assistant-example', enabled_skills: ['installed', 'deleted'], custom_skill_names: ['deleted'] },
      { id: 'another-assistant', enabled_skills: ['deleted'], custom_skill_names: [] },
    ]);
    mocks.webListSkills.mockResolvedValue([{ name: 'installed' }, { name: 'deleted' }]);

    await expect(assistants.list.invoke()).resolves.toEqual([
      { id: 'assistant-example', enabled_skills: ['installed'], custom_skill_names: [] },
      { id: 'another-assistant', enabled_skills: ['deleted'], custom_skill_names: [] },
    ]);
    await expect(assistants.get.invoke({ id: 'assistant-example' })).resolves.toMatchObject({
      defaults: { skills: { value: ['installed'] } },
      capabilities: { default_skill_ids: ['installed'], custom_skill_names: [] },
      preferences: { last_skill_ids: ['installed'] },
    });
    expect(settings).toEqual({ [detachedKey]: true });
    delete (globalThis as unknown as { window?: WindowWithElectron }).window;
  });

  it('reads current account settings again when a skill is explicitly reattached elsewhere', async () => {
    const key = detachedAssistantSkillSettingKey('assistant-example', 'installed');
    mocks.httpRequest.mockResolvedValueOnce({ [key]: true }).mockResolvedValueOnce({});

    const detached = await assistants.get.invoke({ id: 'assistant-example' });
    const reattached = await assistants.get.invoke({ id: 'assistant-example' });

    expect(detached.preferences.last_skill_ids).toEqual([]);
    expect(reattached.preferences.last_skill_ids).toEqual(['installed']);
  });

  it('requests only the encoded binding keys and deduplicates repeated skill references', async () => {
    const detail = skillAssistantDetail();
    detail.id = 'assistant:one, two';
    detail.defaults.skills.value = ['skill/one, two'];
    detail.capabilities.default_skill_ids = ['skill/one, two'];
    detail.capabilities.custom_skill_names = [];
    detail.preferences.last_skill_ids = [];
    mocks.webGetAssistant.mockResolvedValue(detail);

    await assistants.get.invoke({ id: detail.id });

    expect(mocks.httpRequest).toHaveBeenCalledWith(
      'GET',
      `/api/settings/client?keys=${encodeURIComponent('assistants.detachedSkill.assistant%3Aone%2C%20two:skill%2Fone%2C%20two')}`
    );
  });

  it('does not query binding settings when the assistant has no selected skills', async () => {
    const detail = skillAssistantDetail();
    detail.defaults.skills.value = [];
    detail.capabilities.default_skill_ids = [];
    detail.capabilities.custom_skill_names = [];
    detail.preferences.last_skill_ids = [];
    mocks.webGetAssistant.mockResolvedValue(detail);
    mocks.webListAssistants.mockResolvedValue([{ id: detail.id }]);

    await assistants.get.invoke({ id: detail.id });
    await assistants.list.invoke();

    expect(mocks.httpRequest).not.toHaveBeenCalled();
  });

  it.each(['fixed', 'auto', 'cached'])(
    'excludes a reinstalled detached skill from %s conversation selections',
    async (mode) => {
      const detail = skillAssistantDetail();
      detail.defaults.skills.mode = mode === 'auto' ? 'auto' : 'fixed';
      mocks.webGetAssistant.mockResolvedValue(detail);
      mocks.webListSkills.mockResolvedValue([{ name: 'installed' }, { name: 'deleted' }]);
      mocks.httpRequest.mockImplementation(async (method: string) => {
        if (method === 'GET') return { [detachedAssistantSkillSettingKey(detail.id, 'deleted')]: true };
        return { id: 'new-conversation', type: 'acp', extra: {} };
      });
      const assistant = {
        id: detail.id,
        ...(mode === 'cached' ? { conversation_overrides: { skill_ids: ['installed', 'deleted'] } } : {}),
      };

      await conversation.create.invoke({ assistant, extra: { preset_enabled_skills: ['installed', 'deleted'] } });

      expect(mocks.httpRequest).toHaveBeenCalledWith(
        'POST',
        '/api/conversations',
        expect.objectContaining({
          assistant: { id: detail.id, conversation_overrides: { skill_ids: ['installed'] } },
          extra: { preset_enabled_skills: ['installed'] },
        })
      );
    }
  );

  it('does not create a conversation if persisted binding settings cannot be read', async () => {
    mocks.httpRequest.mockRejectedValue(new Error('Settings unavailable'));

    await expect(
      conversation.create.invoke({
        assistant: { id: 'assistant-example', conversation_overrides: { skill_ids: ['installed'] } },
        extra: {},
      })
    ).rejects.toThrow('Settings unavailable');
    expect(mocks.httpRequest).not.toHaveBeenCalledWith('POST', '/api/conversations', expect.anything());
  });

  it('restores a manually selected installed skill while leaving untouched cached selections detached', async () => {
    const assistantId = 'assistant-example';
    const settings = {
      [detachedAssistantSkillSettingKey(assistantId, 'reinstalled')]: true,
      [detachedAssistantSkillSettingKey(assistantId, 'cached')]: true,
    };
    mocks.webListSkills.mockResolvedValue([{ name: 'reinstalled' }, { name: 'cached' }]);
    mocks.httpRequest.mockImplementation(async (method: string) => {
      if (method === 'GET') return settings;
      return { id: 'new-conversation', type: 'acp', extra: {} };
    });
    const assistant = {
      id: assistantId,
      conversation_overrides: { skill_ids: ['reinstalled', 'cached'] },
      explicit_skill_ids: ['reinstalled'],
    };

    await conversation.create.invoke({ assistant, extra: {} });

    expect(mocks.httpRequest).toHaveBeenCalledWith('PUT', '/api/settings/client', {
      [detachedAssistantSkillSettingKey(assistantId, 'reinstalled')]: null,
    });
    expect(mocks.httpRequest).toHaveBeenLastCalledWith(
      'POST',
      '/api/conversations',
      expect.objectContaining({
        assistant: { id: assistantId, conversation_overrides: { skill_ids: ['reinstalled'] } },
      })
    );
    expect(assistant).toEqual({
      id: assistantId,
      conversation_overrides: { skill_ids: ['reinstalled', 'cached'] },
      explicit_skill_ids: ['reinstalled'],
    });
  });

  it.each([
    { selected: ['installed'], explicit: ['unselected', 'missing'], installed: ['installed', 'unselected'] },
    { selected: ['missing'], explicit: ['missing'], installed: ['installed'] },
    { selected: [], explicit: ['installed'], installed: ['installed'] },
  ])('does not restore an unavailable or unselected manually flagged skill (%j)', async (scenario) => {
    mocks.webListSkills.mockResolvedValue(scenario.installed.map((name) => ({ name })));
    mocks.httpRequest.mockImplementation(async (method: string) => {
      if (method === 'GET') return {};
      return { id: 'new-conversation', type: 'acp', extra: {} };
    });

    await conversation.create.invoke({
      assistant: {
        id: 'assistant-example',
        conversation_overrides: { skill_ids: scenario.selected },
        explicit_skill_ids: scenario.explicit,
      },
      extra: {},
    });

    expect(mocks.httpRequest).not.toHaveBeenCalledWith('PUT', '/api/settings/client', expect.anything());
    expect(mocks.httpRequest).toHaveBeenLastCalledWith(
      'POST',
      '/api/conversations',
      expect.objectContaining({
        assistant: {
          id: 'assistant-example',
          conversation_overrides: {
            skill_ids: scenario.selected.filter((skill) => scenario.installed.includes(skill)),
          },
        },
      })
    );
  });

  it('does not create a conversation if manually restoring its skill cannot be persisted', async () => {
    mocks.httpRequest.mockImplementation(async (method: string) => {
      if (method === 'GET') return {};
      throw new Error('Binding update failed');
    });

    await expect(
      conversation.create.invoke({
        assistant: {
          id: 'assistant-example',
          conversation_overrides: { skill_ids: ['installed'] },
          explicit_skill_ids: ['installed'],
        },
        extra: {},
      })
    ).rejects.toThrow('Binding update failed');
    expect(mocks.httpRequest).not.toHaveBeenCalledWith('POST', '/api/conversations', expect.anything());
  });

  it('clears only explicitly reattached bindings after the assistant update succeeds', async () => {
    await assistants.update.invoke({
      id: 'assistant-example',
      enabled_skills: ['installed'],
      custom_skill_names: ['custom'],
      defaults: { skills: { mode: 'fixed', value: ['selected'] } },
    });

    expect(mocks.httpRequest).toHaveBeenCalledWith('PUT', '/api/settings/client', {
      [detachedAssistantSkillSettingKey('assistant-example', 'installed')]: null,
      [detachedAssistantSkillSettingKey('assistant-example', 'custom')]: null,
      [detachedAssistantSkillSettingKey('assistant-example', 'selected')]: null,
    });
    expect(mocks.webUpdateAssistant.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.httpRequest.mock.invocationCallOrder[0]
    );
  });

  it.each([{ name: 'New name' }, { enabled_skills: [], defaults: { skills: { mode: 'auto', value: [] } } }])(
    'keeps detached bindings when saving unrelated fields or an empty selection (%j)',
    async (changes) => {
      await assistants.update.invoke({ id: 'assistant-example', ...changes });

      expect(mocks.httpRequest).not.toHaveBeenCalled();
    }
  );

  it('keeps bindings detached when updating the assistant fails', async () => {
    mocks.webUpdateAssistant.mockRejectedValue(new Error('Assistant update failed'));

    await expect(assistants.update.invoke({ id: 'assistant-example', enabled_skills: ['installed'] })).rejects.toThrow(
      'Assistant update failed'
    );
    expect(mocks.httpRequest).not.toHaveBeenCalled();
  });

  it('reports a failed persisted reattachment instead of claiming success', async () => {
    mocks.httpRequest.mockRejectedValue(new Error('Binding update failed'));

    await expect(assistants.update.invoke({ id: 'assistant-example', enabled_skills: ['installed'] })).rejects.toThrow(
      'Binding update failed'
    );
  });
});

describe('ipcBridge connector platform dispatch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.httpRequest.mockReset().mockResolvedValue({});
    mocks.nativeConnector.mockReset();
    setElectron(false);
  });

  afterEach(() => {
    delete (globalThis as unknown as { window?: WindowWithElectron }).window;
  });

  it.each([
    { operation: 'bundle-status', invoke: () => connectors.bundleStatus.invoke() },
    { operation: 'list', invoke: () => connectors.list.invoke() },
    { operation: 'installed', invoke: () => connectors.installed.invoke() },
    { operation: 'get', invoke: () => connectors.get.invoke({ id: 'crm' }), params: { id: 'crm' } },
    { operation: 'icon', invoke: () => connectors.icon.invoke({ id: 'crm' }), params: { id: 'crm' } },
    {
      operation: 'credentials-schema',
      invoke: () => connectors.credentialsSchema.invoke({ id: 'crm' }),
      params: { id: 'crm' },
    },
  ])(
    'reads connector $operation through the desktop HTTP gateway in a browser',
    async ({ operation, invoke, params }) => {
      const result = { operation };
      mocks.httpRequest.mockResolvedValueOnce(result);
      await expect(invoke()).resolves.toEqual(result);
      const query = params ? `?params=${encodeURIComponent(JSON.stringify(params))}` : '';
      expect(mocks.httpRequest).toHaveBeenCalledWith('GET', `/api/remote/connectors/${operation}${query}`);
      expect(mocks.nativeConnector).not.toHaveBeenCalled();
    }
  );

  it.each([
    {
      operation: 'install',
      invoke: () => connectors.install.invoke({ connectorId: 'crm', credentials: { API_KEY: 'connector-secret' } }),
      body: { connectorId: 'crm', credentials: { API_KEY: 'connector-secret' } },
    },
    {
      operation: 'update-credentials',
      invoke: () =>
        connectors.updateCredentials.invoke({ connectorId: 'crm', credentials: { API_KEY: 'connector-secret' } }),
      body: { connectorId: 'crm', credentials: { API_KEY: 'connector-secret' } },
    },
    {
      operation: 'uninstall',
      invoke: () => connectors.uninstall.invoke({ id: 'crm' }),
      body: { id: 'crm' },
    },
    { operation: 'check-updates', invoke: () => connectors.checkUpdates.invoke(), body: {} },
  ])(
    'submits connector $operation as POST without putting credentials in the URL',
    async ({ operation, invoke, body }) => {
      await invoke();
      expect(mocks.httpRequest).toHaveBeenCalledWith('POST', `/api/remote/connectors/${operation}`, body);
      expect(mocks.nativeConnector).not.toHaveBeenCalled();
    }
  );

  it('retains native connector installation inside Electron', async () => {
    setElectron(true);
    const request = { connectorId: 'crm', installMcp: true };
    const result = { connectorId: 'crm', status: 'installed' };
    mocks.nativeConnector.mockResolvedValueOnce(result);
    await expect(connectors.install.invoke(request)).resolves.toEqual(result);
    expect(mocks.nativeConnector).toHaveBeenCalledWith(request);
    expect(mocks.httpRequest).not.toHaveBeenCalled();
  });

  it.each(['https://remote.example.test', 'http://localhost:25809', 'http://127.0.0.1:25809', 'http://[::1]:25809'])(
    'allows connector credentials over %s',
    async (origin) => {
      (globalThis as unknown as { window: WindowWithElectron }).window.location = new URL(origin);
      const request = { connectorId: 'crm', credentials: { TOKEN: 'connector-token' } };

      await connectors.updateCredentials.invoke(request);

      expect(mocks.httpRequest).toHaveBeenCalledWith('POST', '/api/remote/connectors/update-credentials', request);
    }
  );

  it.each(['http://192.168.1.10:25809', 'http://localhost.evil.test', 'http://127.0.0.1.evil.test'])(
    'blocks connector credential submission before sending over %s',
    async (origin) => {
      (globalThis as unknown as { window: WindowWithElectron }).window.location = new URL(origin);
      const request = { connectorId: 'crm', credentials: { TOKEN: 'connector-token' } };

      await expect(connectors.install.invoke(request)).rejects.toThrow('Connector credentials require HTTPS');
      await expect(connectors.updateCredentials.invoke(request)).rejects.toThrow('Connector credentials require HTTPS');
      expect(mocks.httpRequest).not.toHaveBeenCalled();
    }
  );

  it('allows connector installation without submitted credentials on a local network', async () => {
    (globalThis as unknown as { window: WindowWithElectron }).window.location = new URL('http://192.168.1.10:25809');
    const request = { connectorId: 'crm', credentials: {} };

    await connectors.install.invoke(request);

    expect(mocks.httpRequest).toHaveBeenCalledWith('POST', '/api/remote/connectors/install', request);
  });

  it('propagates gateway failures instead of falling back to desktop IPC in a browser', async () => {
    const error = new BackendHttpError({
      method: 'POST',
      path: '/api/remote/connectors/uninstall',
      status: 403,
      body: {},
    });
    mocks.httpRequest.mockRejectedValueOnce(error);
    await expect(connectors.uninstall.invoke({ id: 'crm' })).rejects.toBe(error);
    expect(mocks.nativeConnector).not.toHaveBeenCalled();
  });
});

describe('ipcBridge skill file platform dispatch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.httpRequest.mockReset().mockResolvedValue({ success: true, data: {} });
    mocks.webSkillMetadata.mockResolvedValue({ success: true, data: {} });
    setElectron(false);
  });

  afterEach(() => {
    // Do not leak the simulated renderer platform into other Node-environment tests.
    const win = globalThis as unknown as { window?: WindowWithElectron };
    delete win.window;
  });

  it('reads browser capabilities and searches the desktop-hosted market over HTTP', async () => {
    const result = { success: true, data: { supported: true, installSupported: true } };
    mocks.httpRequest.mockResolvedValue(result);
    await expect(skillMarket.capabilities.invoke()).resolves.toEqual(result);
    const query = { page: 1, pageSize: 24, keyword: 'PDF & Word', category: 'office', sort: 'stars' as const };
    await skillMarket.list.invoke(query);

    expect(mocks.httpRequest.mock.calls).toEqual([
      ['GET', '/api/remote/skill-market/capabilities'],
      ['GET', `/api/remote/skill-market/list?params=${encodeURIComponent(JSON.stringify(query))}`],
    ]);
    expect(mocks.nativeMarket).not.toHaveBeenCalled();
  });

  it('submits browser installations and recovery as POST while reading progress as GET', async () => {
    const install = { namespace: 'publisher', slug: 'pdf', expectedVersion: '1.0.0', requestId: 'install-123' };
    const operation = { operationId: 'ad05a158-4b75-494f-a35a-f27bd9f0db3d' };
    await skillMarket.install.invoke(install);
    await skillMarket.status.invoke(operation);
    await skillMarket.recover.invoke(operation);

    expect(mocks.httpRequest.mock.calls).toEqual([
      ['POST', '/api/remote/skill-market/install', install],
      ['GET', `/api/remote/skill-market/status?params=${encodeURIComponent(JSON.stringify(operation))}`],
      ['POST', '/api/remote/skill-market/recover', operation],
    ]);
  });

  it('retains native marketplace calls in Electron', async () => {
    setElectron(true);
    const query = { page: 1, pageSize: 24 };
    const result = { success: true, data: { items: [] } };
    mocks.nativeMarket.mockResolvedValue(result);
    await expect(skillMarket.list.invoke(query)).resolves.toEqual(result);
    expect(mocks.nativeMarket).toHaveBeenCalledWith(query);
    expect(mocks.httpRequest).not.toHaveBeenCalled();
  });

  it('joins desktop display metadata without changing internal skill identifiers or paths', async () => {
    setElectron(true);
    const skills = [
      { name: 'parenting-expert', location: '/skills/parenting-expert/SKILL.md', source: 'custom' },
      { name: 'unknown-skill', location: '/skills/unknown-skill/SKILL.md', source: 'custom' },
    ];
    mocks.webListSkills.mockResolvedValue(skills);
    mocks.nativeSkillMetadata.mockResolvedValue({
      success: true,
      data: { 'parenting-expert': { displayName: '育儿专家', iconUrl: 'https://example.com/icon.png' } },
    });

    const result = await fs.listAvailableSkills.invoke();

    expect(result).toEqual([
      { ...skills[0], displayName: '育儿专家', iconUrl: 'https://example.com/icon.png' },
      skills[1],
    ]);
    expect(skills[0]).not.toHaveProperty('displayName');
  });

  it.each(['unavailable', 'rejected'])('keeps the skill list usable when display metadata is %s', async (failure) => {
    setElectron(true);
    const skills = [{ name: 'parenting-expert', location: '/skills/parenting-expert/SKILL.md', source: 'custom' }];
    mocks.webListSkills.mockResolvedValue(skills);
    if (failure === 'rejected') mocks.nativeSkillMetadata.mockRejectedValueOnce(new Error('IPC unavailable'));
    else
      mocks.nativeSkillMetadata.mockResolvedValueOnce({
        success: false,
        error: { code: 'SKILL_MARKET_BACKEND_UNAVAILABLE', retryable: true },
      });

    await expect(fs.listAvailableSkills.invoke()).resolves.toEqual(skills);
  });

  it('joins cached icons and display names in WebUI through the authenticated HTTP metadata read', async () => {
    const skills = [
      { name: 'parenting-expert', location: '/skills/parenting-expert/SKILL.md', source: 'custom' },
      { name: 'custom-skill', location: '/skills/custom-skill/SKILL.md', source: 'custom' },
    ];
    const metadata = { displayName: 'Parenting expert', iconUrl: 'data:image/png;base64,aWNvbg==' };
    mocks.webListSkills.mockResolvedValue(skills);
    mocks.webSkillMetadata.mockResolvedValue({ success: true, data: { 'parenting-expert': metadata } });

    await expect(fs.listAvailableSkills.invoke()).resolves.toEqual([{ ...skills[0], ...metadata }, skills[1]]);
    expect(mocks.webSkillMetadata).toHaveBeenCalledOnce();
    expect(mocks.nativeSkillMetadata).not.toHaveBeenCalled();
  });

  it.each(['unavailable', 'rejected'])('keeps WebUI skills usable when display metadata is %s', async (failure) => {
    const skills = [{ name: 'custom-skill', location: '/skills/custom-skill/SKILL.md', source: 'custom' }];
    mocks.webListSkills.mockResolvedValue(skills);
    if (failure === 'rejected') mocks.webSkillMetadata.mockRejectedValueOnce(new Error('Metadata unavailable'));
    else
      mocks.webSkillMetadata.mockResolvedValueOnce({
        success: false,
        error: { code: 'SKILL_MARKET_BACKEND_UNAVAILABLE' },
      });

    await expect(fs.listAvailableSkills.invoke()).resolves.toEqual(skills);
    expect(mocks.nativeSkillMetadata).not.toHaveBeenCalled();
  });

  it('routes browser and desktop imports through the same host coordinator', async () => {
    const request = { skill_path: 'C:\\skills\\example.zip' };
    const imported = { skill_name: 'example' };
    mocks.httpRequest.mockResolvedValue({ success: true, data: imported });
    await expect(fs.importSkills.invoke(request)).resolves.toEqual(imported);
    expect(mocks.httpRequest).toHaveBeenCalledWith('POST', '/api/remote/skill-market/import-local', request);
    setElectron(true);
    mocks.nativeImportSkill.mockResolvedValue({ success: true, data: imported });
    await expect(fs.importSkill.invoke(request)).resolves.toEqual(imported);
    expect(mocks.nativeImportSkill).toHaveBeenCalledWith(request);
    expect(mocks.webImportSkill).not.toHaveBeenCalled();
  });

  it('retains existing standalone Web imports only when the host coordinator route is absent', async () => {
    const request = { skill_path: 'C:\\skills\\example.zip' };
    const imported = { skill_name: 'example' };
    mocks.httpRequest.mockRejectedValueOnce(
      new BackendHttpError({
        method: 'POST',
        path: '/api/remote/skill-market/import-local',
        status: 404,
        body: { code: 'REMOTE_OPERATION_NOT_FOUND' },
      })
    );
    mocks.webImportSkill.mockResolvedValue(imported);
    await expect(fs.importSkills.invoke(request)).resolves.toEqual(imported);
    expect(mocks.webImportSkill).toHaveBeenCalledWith(request);
  });

  it.each([401, 403, 503])('does not bypass the host coordinator after HTTP %s', async (status) => {
    const error = new BackendHttpError({
      method: 'POST',
      path: '/api/remote/skill-market/import-local',
      status,
      body: {},
    });
    mocks.httpRequest.mockRejectedValueOnce(error);
    await expect(fs.importSkills.invoke({ skill_path: 'C:\\skills\\example.zip' })).rejects.toBe(error);
    expect(mocks.webImportSkill).not.toHaveBeenCalled();
  });

  it('routes browser skill deletion through the coordinator', async () => {
    mocks.httpRequest.mockResolvedValue({ success: true, data: undefined });
    await fs.deleteSkill.invoke({ skill_name: 'example' });
    expect(mocks.httpRequest).toHaveBeenCalledWith('POST', '/api/remote/skill-market/delete-local', {
      skill_name: 'example',
    });
    expect(mocks.webDeleteSkill).not.toHaveBeenCalled();
  });

  it('detaches assistant bindings when standalone Web deletion has no host coordinator', async () => {
    const detail = skillAssistantDetail();
    mocks.httpRequest.mockImplementation(async (method: string, path: string) => {
      if (path === '/api/remote/skill-market/delete-local') {
        throw new BackendHttpError({ method, path, status: 404, body: { code: 'REMOTE_OPERATION_NOT_FOUND' } });
      }
      if (method === 'GET' && path === '/api/assistants') return [{ id: detail.id }];
      if (method === 'GET' && path === `/api/assistants/${detail.id}`) return detail;
      return undefined;
    });

    await fs.deleteSkill.invoke({ skill_name: 'deleted' });

    expect(mocks.httpRequest).toHaveBeenCalledWith('DELETE', '/api/skills/deleted');
    expect(mocks.httpRequest).toHaveBeenCalledWith('PUT', '/api/settings/client', {
      [detachedAssistantSkillSettingKey(detail.id, 'deleted')]: true,
    });
    expect(mocks.httpRequest).toHaveBeenCalledWith(
      'PUT',
      `/api/assistants/${detail.id}`,
      expect.objectContaining({ enabled_skills: ['installed'], custom_skill_names: [] })
    );
  });

  it('preserves structured Core import failures across the native coordinator', async () => {
    setElectron(true);
    mocks.nativeImportSkill.mockResolvedValue({
      success: false,
      error: { code: 'SKILL_IMPORT_FILE_TOO_LARGE', status: 422, details: { limit_bytes: 1024 } },
    });
    await expect(fs.importSkills.invoke({ skill_path: 'C:\\skills\\example.zip' })).rejects.toMatchObject({
      code: 'SKILL_IMPORT_FILE_TOO_LARGE',
      status: 422,
      details: { limit_bytes: 1024 },
    });
  });

  it('maps and sorts the recursive WebUI response with normalized paths', async () => {
    mocks.webListSkillFiles.mockResolvedValue([
      { name: 'z.txt', relative_path: 'z.txt', is_dir: false, is_file: true },
      {
        name: 'scripts',
        relative_path: 'scripts',
        is_dir: true,
        is_file: false,
        children: [
          { name: 'Zulu.ts', relative_path: 'scripts\\Zulu.ts', is_dir: false, is_file: true },
          { name: 'alpha.ts', relative_path: 'scripts\\alpha.ts', is_dir: false, is_file: true },
        ],
      },
      { name: 'SKILL.md', relative_path: 'SKILL.md', is_dir: false, is_file: true },
      { name: 'a.txt', relative_path: 'a.txt', is_dir: false, is_file: true },
    ]);
    await expect(fs.listSkillFiles.invoke({ skill_location: 'C:\\skills\\demo' })).resolves.toEqual([
      { name: 'SKILL.md', relativePath: 'SKILL.md', type: 'file' },
      {
        name: 'scripts',
        relativePath: 'scripts',
        type: 'directory',
        children: [
          { name: 'alpha.ts', relativePath: 'scripts/alpha.ts', type: 'file' },
          { name: 'Zulu.ts', relativePath: 'scripts/Zulu.ts', type: 'file' },
        ],
      },
      { name: 'a.txt', relativePath: 'a.txt', type: 'file' },
      { name: 'z.txt', relativePath: 'z.txt', type: 'file' },
    ]);
    expect(mocks.webListSkillFiles).toHaveBeenCalledWith({ dir: 'C:/skills/demo', root: 'C:/skills/demo' });
  });

  it('resolves directory and SKILL.md locations to the same WebUI root', async () => {
    mocks.webListSkillFiles.mockResolvedValue([]);
    await fs.listSkillFiles.invoke({ skill_location: '/opt/skills/demo' });
    await fs.listSkillFiles.invoke({ skill_location: '/opt/skills/demo/SKILL.md' });

    expect(mocks.webListSkillFiles.mock.calls).toEqual([
      [{ dir: '/opt/skills/demo', root: '/opt/skills/demo' }],
      [{ dir: '/opt/skills/demo', root: '/opt/skills/demo' }],
    ]);
  });

  it('keeps a root-level skill read inside the filesystem boundary', () => {
    expect(resolveWebSkillFile('/SKILL.md', '/SKILL.md')).toEqual({
      path: '/SKILL.md',
      workspace: '/',
    });
  });

  it('normalizes legacy node fields and infers missing paths and types', () => {
    expect(
      fromBackendSkillFileNodes([
        // Together these fixtures exercise every supported casing and metadata fallback.
        { name: 'legacyDir', relativePath: './legacyDir', isDir: true },
        { name: 'inferredDir', is_file: false },
        { name: 'camel.txt', relativePath: '/camel.txt', isFile: true },
        { name: 'default.txt' },
      ])
    ).toEqual([
      { name: 'inferredDir', relativePath: 'inferredDir', type: 'directory', children: [] },
      { name: 'legacyDir', relativePath: 'legacyDir', type: 'directory', children: [] },
      { name: 'camel.txt', relativePath: 'camel.txt', type: 'file' },
      { name: 'default.txt', relativePath: 'default.txt', type: 'file' },
    ]);
  });

  it('reads an absolute WebUI target within the skill root boundary', async () => {
    mocks.webReadSkillFile.mockResolvedValue('content');
    await expect(
      fs.readSkillFile.invoke({ skill_location: 'C:\\skills\\demo\\SKILL.md', relative_path: 'scripts\\run.ts' })
    ).resolves.toBe('content');
    expect(mocks.webReadSkillFile).toHaveBeenCalledWith({
      path: 'C:/skills/demo/scripts/run.ts',
      workspace: 'C:/skills/demo',
    });
  });

  it('propagates WebUI listing and read failures', async () => {
    const listingError = new Error('listing unavailable');
    const readError = new Error('read unavailable');
    mocks.webListSkillFiles.mockRejectedValue(listingError);
    mocks.webReadSkillFile.mockRejectedValue(readError);
    await expect(fs.listSkillFiles.invoke({ skill_location: '/skills/demo' })).rejects.toBe(listingError);
    await expect(fs.readSkillFile.invoke({ skill_location: '/skills/demo', relative_path: 'SKILL.md' })).rejects.toBe(
      readError
    );
  });

  it('rejects when the WebUI file endpoint returns no content', async () => {
    mocks.webReadSkillFile.mockResolvedValue(null);
    await expect(
      fs.readSkillFile.invoke({ skill_location: '/skills/demo', relative_path: 'SKILL.md' })
    ).rejects.toThrow('Skill file could not be read');
  });

  it('keeps listing and reading on native IPC inside Electron', async () => {
    setElectron(true);
    await expect(fs.listSkillFiles.invoke({ skill_location: '/skills/demo' })).resolves.toEqual([
      { name: 'native', relativePath: 'native', type: 'file' },
    ]);
    await expect(fs.readSkillFile.invoke({ skill_location: '/skills/demo', relative_path: 'SKILL.md' })).resolves.toBe(
      'native content'
    );
    expect(mocks.webListSkillFiles).not.toHaveBeenCalled();
    expect(mocks.webReadSkillFile).not.toHaveBeenCalled();
  });
});
