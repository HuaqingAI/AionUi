/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMcpServer } from '@/common/config/storage';
import type { AcpConfigOptionDto } from '@/common/types/platform/acpTypes';
import {
  getConversationPreparation,
  resetConversationPreparationForTests,
} from '@/renderer/pages/conversation/runtime/conversationPreparation';
import { resetHTHProjectConfigInjectionStateForTests } from '@/renderer/pages/conversation/hooks/useHTHProjectConfigInjection';
import { resetEnsureConversationRuntimeStateForTests } from '@/renderer/pages/conversation/utils/ensureConversationRuntime';
import { useGuidSend, type GuidSendDeps } from '@/renderer/pages/guid/hooks/useGuidSend';

const createConversationInvokeMock = vi.fn();
const ensureRuntimeInvokeMock = vi.fn();
const setConfigOptionInvokeMock = vi.fn();
const injectProjectConfigInvokeMock = vi.fn();
const getConversationOrNullMock = vi.fn();
const swrMutateMock = vi.fn();
const isElectronDesktopMock = vi.fn();

vi.mock('@/renderer/utils/platform', () => ({
  isElectronDesktop: () => isElectronDesktopMock(),
}));

vi.mock('@/common', () => ({
  ipcBridge: {
    conversation: {
      create: {
        invoke: (...args: unknown[]) => createConversationInvokeMock(...args),
      },
      ensureRuntime: {
        invoke: (...args: unknown[]) => ensureRuntimeInvokeMock(...args),
      },
    },
    acpConversation: {
      setConfigOption: {
        invoke: (...args: unknown[]) => setConfigOptionInvokeMock(...args),
      },
    },
    hth: {
      injectProjectConfig: {
        invoke: (...args: unknown[]) => injectProjectConfigInvokeMock(...args),
      },
    },
  },
}));

vi.mock('@/renderer/utils/emitter', () => ({
  emitter: {
    emit: vi.fn(),
  },
}));

vi.mock('swr', () => ({
  mutate: (...args: unknown[]) => swrMutateMock(...args),
}));

vi.mock('@/renderer/utils/workspace/workspaceHistory', () => ({
  updateWorkspaceTime: vi.fn(),
}));

vi.mock('@/renderer/pages/conversation/utils/conversationCache', () => ({
  getConversationOrNull: (...args: unknown[]) => getConversationOrNullMock(...args),
}));

vi.mock('@arco-design/web-react', () => ({
  Message: {
    warning: vi.fn(),
    error: vi.fn(),
  },
}));

const createDeps = (): GuidSendDeps => ({
  input: 'hello',
  setInput: vi.fn(),
  files: [],
  setFiles: vi.fn(),
  dir: '',
  setDir: vi.fn(),
  setLoading: vi.fn(),
  loading: false,
  selectedAssistantId: 'assistant-1',
  selectedAssistantBackend: 'claude',
  selectedMode: 'bypassPermissions',
  selectedAcpModel: 'claude-opus',
  current_model: undefined,
  guidDisabledBuiltinSkills: undefined,
  guidEnabledSkills: undefined,
  assistantDefaultSkillIds: undefined,
  assistantDefaultDisabledBuiltinSkillIds: undefined,
  availableMcpServers: [{ id: 'mcp-user', name: 'User MCP', enabled: true, builtin: false } as IMcpServer],
  selectedMcpServerIds: ['mcp-user'],
  assistantDefaultMcpIds: undefined,
  isGoogleAuth: false,
  setMentionOpen: vi.fn(),
  setMentionQuery: vi.fn(),
  setMentionSelectorOpen: vi.fn(),
  setMentionActiveIndex: vi.fn(),
  navigate: vi.fn(() => Promise.resolve()) as never,
  t: vi.fn((key: string, options?: { defaultValue?: string }) => options?.defaultValue || key) as never,
  localeKey: 'zh-CN',
});

const openCodeConfigOptions = (effort: string): AcpConfigOptionDto[] => [
  {
    id: 'model',
    category: 'model',
    type: 'select',
    current_value: 'hth/gpt-6.1-sol',
    options: [{ value: 'hth/gpt-6.1-sol', name: 'GPT' }],
  },
  {
    id: 'effort',
    category: 'thought_level',
    type: 'select',
    current_value: effort,
    options: ['low', 'medium', 'high', 'max'].map((value) => ({ value, name: value })),
  },
];

describe('useGuidSend', () => {
  beforeEach(() => {
    isElectronDesktopMock.mockReturnValue(true);
    sessionStorage.clear();
    resetHTHProjectConfigInjectionStateForTests();
    resetEnsureConversationRuntimeStateForTests();
    resetConversationPreparationForTests();
    createConversationInvokeMock.mockReset();
    createConversationInvokeMock.mockResolvedValue({ id: 'conv-1' });
    ensureRuntimeInvokeMock.mockReset();
    ensureRuntimeInvokeMock.mockResolvedValue({ config_options: openCodeConfigOptions('high') });
    setConfigOptionInvokeMock.mockReset();
    setConfigOptionInvokeMock.mockResolvedValue({
      confirmation: 'observed',
      config_options: openCodeConfigOptions('max'),
    });
    injectProjectConfigInvokeMock.mockReset();
    injectProjectConfigInvokeMock.mockResolvedValue({ injected: false, files: [], reason: 'workspaceMissing' });
    getConversationOrNullMock.mockReset();
    getConversationOrNullMock.mockResolvedValue(null);
    swrMutateMock.mockReset();
    swrMutateMock.mockResolvedValue(undefined);
  });

  it.each(['codex', 'opencode'])(
    'sends the first %s model and reasoning selection to the real conversation',
    async (backend) => {
      const deps = createDeps();
      deps.selectedAssistantBackend = backend;
      deps.selectedAcpModel = backend === 'opencode' ? 'hth/gpt-6.1-sol' : 'gpt-6.1-sol';
      deps.selectedThoughtLevelValue = 'high';
      getConversationOrNullMock.mockResolvedValue({ id: 'conv-1', extra: { workspace: 'C:/aioncore-temp-workspace' } });
      const { result } = renderHook(() => useGuidSend(deps));
      await act(async () => {
        await result.current.handleSend();
      });
      expect(createConversationInvokeMock.mock.calls[0][0].assistant.conversation_overrides).toMatchObject({
        model: deps.selectedAcpModel,
        thought_level: 'high',
      });
    }
  );

  it.each(['codex', 'opencode'] as const)(
    'opens the %s conversation before project injection, CLI readiness, or assistant refresh can finish',
    async (backend) => {
      const deps = createDeps();
      deps.selectedAssistantBackend = backend;
      deps.selectedAcpModel = backend === 'opencode' ? 'hth/gpt-6.1-sol' : 'gpt-6.1-sol';
      deps.selectedThoughtLevelValue = 'high';
      injectProjectConfigInvokeMock.mockImplementation(() => new Promise(() => {}));
      ensureRuntimeInvokeMock.mockImplementation(() => new Promise(() => {}));
      swrMutateMock.mockImplementation(() => new Promise(() => {}));
      let preparationAtNavigation: ReturnType<typeof getConversationPreparation>;
      deps.navigate = vi.fn(() => {
        preparationAtNavigation = getConversationPreparation('conv-1');
        return Promise.resolve();
      }) as never;
      const { result } = renderHook(() => useGuidSend(deps));

      await act(async () => {
        await result.current.handleSend();
      });

      expect(preparationAtNavigation).toMatchObject({ backend, initialMessage: { input: 'hello' } });
      expect(injectProjectConfigInvokeMock).not.toHaveBeenCalled();
      expect(ensureRuntimeInvokeMock).not.toHaveBeenCalled();
    }
  );

  it('retains the selected OpenCode model, effort and source-tagged attachments for preparation after navigation', async () => {
    const deps = createDeps();
    deps.selectedAssistantBackend = 'opencode';
    deps.selectedAcpModel = 'hth/gpt-6.1-sol';
    deps.selectedThoughtLevelValue = 'max';
    deps.files = [
      { kind: 'local', path: 'C:/report.pdf' },
      { kind: 'project', pe_id: 'project-1', relative_path: 'notes.md' },
    ];
    createConversationInvokeMock.mockResolvedValue({ id: 'conv-1', extra: { workspace: 'C:/workspace' } });
    const { result } = renderHook(() => useGuidSend(deps));

    await act(async () => {
      await result.current.handleSend();
    });

    expect(getConversationPreparation('conv-1')).toMatchObject({
      backend: 'opencode',
      assistantId: 'assistant-1',
      model: 'hth/gpt-6.1-sol',
      thoughtLevel: 'max',
      workspace: 'C:/workspace',
      initialMessage: { input: 'hello', files: deps.files },
    });
    expect(sessionStorage.getItem('acp_initial_message_conv-1')).toBeNull();
    expect(deps.navigate).toHaveBeenCalledWith('/conversation/conv-1');
  });

  it.each(['codex', 'opencode'])('prepares an attachment-only first turn for %s', async (backend) => {
    const deps = createDeps();
    deps.selectedAssistantBackend = backend;
    deps.input = '';
    deps.files = [{ kind: 'project', pe_id: 'project-1', relative_path: '' }];
    const { result } = renderHook(() => useGuidSend(deps));

    await act(async () => {
      await result.current.handleSend();
    });

    expect(getConversationPreparation('conv-1')?.initialMessage).toEqual({ input: '', files: deps.files });
    expect(sessionStorage.getItem('acp_initial_message_conv-1')).toBeNull();
    expect(deps.navigate).toHaveBeenCalledWith('/conversation/conv-1');
  });

  it('does not navigate or leave preparation state when creating a conversation fails', async () => {
    const deps = createDeps();
    deps.selectedAssistantBackend = 'codex';
    createConversationInvokeMock.mockRejectedValue(new Error('create failed'));
    const { result } = renderHook(() => useGuidSend(deps));

    await expect(result.current.handleSend()).rejects.toThrow('create failed');

    expect(deps.navigate).not.toHaveBeenCalled();
    expect(getConversationPreparation('conv-1')).toBeNull();
  });
  it.each(['claude', 'aionrs'])(
    'opens a remote %s conversation without calling desktop-only configuration IPC',
    async (backend) => {
      isElectronDesktopMock.mockReturnValue(false);
      injectProjectConfigInvokeMock.mockImplementation(() => new Promise(() => {}));
      createConversationInvokeMock.mockResolvedValue({ id: 'conv-1', extra: { workspace: 'C:/workspace' } });
      const deps = createDeps();
      deps.selectedAssistantBackend = backend;
      if (backend === 'aionrs') {
        deps.current_model = { provider_id: 'openai', model: 'gpt-6.1-sol', use_model: 'gpt-6.1-sol' } as never;
      }
      const { result } = renderHook(() => useGuidSend(deps));
      await act(async () => {
        await result.current.handleSend();
      });

      expect(deps.navigate).toHaveBeenCalledWith('/conversation/conv-1');
      expect(injectProjectConfigInvokeMock).not.toHaveBeenCalled();
      expect(sessionStorage.getItem(`${backend === 'aionrs' ? 'aionrs' : 'acp'}_initial_message_conv-1`)).toBe(
        JSON.stringify({ input: 'hello' })
      );
    }
  );

  it('passes selected mode into assistant conversation overrides when creating a preset ACP conversation', async () => {
    const deps = createDeps();
    deps.selectedThoughtLevelValue = 'high';

    const { result } = renderHook(() => useGuidSend(deps));

    await act(async () => {
      await result.current.handleSend();
    });

    expect(createConversationInvokeMock).toHaveBeenCalledTimes(1);
    const payload = createConversationInvokeMock.mock.calls[0][0];
    expect(payload.type).toBeUndefined();
    expect('model' in payload).toBe(false);
    expect(payload.assistant?.conversation_overrides?.permission).toBe('bypassPermissions');
    expect(payload.assistant?.conversation_overrides?.model).toBe('claude-opus');
    expect(payload.assistant?.conversation_overrides?.thought_level).toBe('high');
    expect(payload.extra.backend).toBeUndefined();
    expect(payload.extra.agent_name).toBeUndefined();
    expect(payload.extra.agent_id).toBeUndefined();
    expect(payload.extra.custom_agent_id).toBeUndefined();
    expect(payload.extra.preset_rules).toBeUndefined();
    expect(payload.extra.preset_context).toBeUndefined();
    expect(payload.extra.session_mode).toBeUndefined();
    expect(payload.extra.current_model_id).toBeUndefined();
    expect(payload.extra.preset_assistant_id).toBeUndefined();
    expect(injectProjectConfigInvokeMock).toHaveBeenCalledWith({
      conversationId: 'conv-1',
      workspace: undefined,
      assistantId: 'assistant-1',
    });
    expect(swrMutateMock).toHaveBeenCalledWith('guid.assistant.detail.assistant-1.zh-CN');
    expect(swrMutateMock).toHaveBeenCalledWith('assistants.list');
  });

  it('defers resolving a missing Codex workspace until after navigation', async () => {
    const deps = createDeps();
    deps.selectedAssistantBackend = 'codex';
    getConversationOrNullMock.mockImplementation(() => new Promise(() => {}));
    const { result } = renderHook(() => useGuidSend(deps));

    await act(async () => {
      await result.current.handleSend();
    });

    expect(deps.navigate).toHaveBeenCalledWith('/conversation/conv-1');
    expect(getConversationOrNullMock).not.toHaveBeenCalled();
    expect(injectProjectConfigInvokeMock).not.toHaveBeenCalled();
  });
  it('falls back to assistant default skill and MCP ids for preset conversations before local Guid overrides exist', async () => {
    const deps = createDeps();
    deps.guidEnabledSkills = undefined;
    deps.guidDisabledBuiltinSkills = undefined;
    deps.assistantDefaultSkillIds = ['assistant-skill'];
    deps.assistantDefaultDisabledBuiltinSkillIds = ['builtin-skill'];
    deps.selectedMcpServerIds = undefined;
    deps.assistantDefaultMcpIds = ['mcp-user'];

    const { result } = renderHook(() => useGuidSend(deps));

    await act(async () => {
      await result.current.handleSend();
    });

    const payload = createConversationInvokeMock.mock.calls[0][0];
    expect(payload.assistant?.conversation_overrides?.skill_ids).toEqual(['assistant-skill']);
    expect(payload.assistant?.conversation_overrides?.disabled_builtin_skill_ids).toEqual([
      'builtin-skill',
      'aionui-config',
    ]);
    expect(payload.assistant?.conversation_overrides?.mcp_ids).toEqual(['mcp-user']);
    expect(payload.extra.exclude_auto_inject_skills).toEqual(['builtin-skill', 'aionui-config']);
    expect(payload.extra.selected_mcp_server_ids).toEqual(['mcp-user']);
    expect(payload.assistant).not.toHaveProperty('explicit_skill_ids');
  });

  it.each(['claude', 'aionrs'])('forwards only manually chosen skills still selected for %s', async (backend) => {
    const deps = createDeps();
    deps.selectedAssistantBackend = backend;
    deps.current_model = { provider_id: 'openai', model: 'gemini-2.5-pro', use_model: 'gemini-2.5-pro' } as never;
    deps.guidEnabledSkills = ['default-skill', 'reinstalled-skill', 'aionui-config'];
    deps.explicitSkillIds = ['reinstalled-skill', 'deselected-skill', 'aionui-config'];
    const { result } = renderHook(() => useGuidSend(deps));

    await act(async () => {
      await result.current.handleSend();
    });

    const payload = createConversationInvokeMock.mock.calls[0][0];
    expect(payload.assistant.explicit_skill_ids).toEqual(['reinstalled-skill']);
    expect(payload.assistant.conversation_overrides.skill_ids).toEqual(['default-skill', 'reinstalled-skill']);
  });

  it('preserves builtin MCP ids in assistant overrides while only sending user MCP ids to runtime selection', async () => {
    const deps = createDeps();
    deps.availableMcpServers = [
      { id: 'mcp-user', name: 'User MCP', enabled: true, builtin: false } as IMcpServer,
      { id: 'builtin-mcp', name: 'Builtin MCP', enabled: true, builtin: true } as IMcpServer,
    ];
    deps.selectedMcpServerIds = ['mcp-user', 'builtin-mcp'];

    const { result } = renderHook(() => useGuidSend(deps));

    await act(async () => {
      await result.current.handleSend();
    });

    const payload = createConversationInvokeMock.mock.calls[0][0];
    expect(payload.assistant?.conversation_overrides?.mcp_ids).toEqual(['mcp-user', 'builtin-mcp']);
    expect(payload.extra.selected_mcp_server_ids).toEqual(['mcp-user']);
    expect(payload.extra.selected_session_mcp_servers).toEqual([expect.objectContaining({ id: 'builtin-mcp' })]);
  });

  it('prunes deleted MCP ids from assistant overrides once the MCP catalog has loaded', async () => {
    const deps = createDeps();
    deps.availableMcpServers = [{ id: 'mcp-user', name: 'User MCP', enabled: true, builtin: false } as IMcpServer];
    deps.selectedMcpServerIds = ['deleted-1', 'deleted-2', 'mcp-user'];

    const { result } = renderHook(() => useGuidSend(deps));

    await act(async () => {
      await result.current.handleSend();
    });

    const payload = createConversationInvokeMock.mock.calls[0][0];
    expect(payload.assistant?.conversation_overrides?.mcp_ids).toEqual(['mcp-user']);
    expect(payload.extra.selected_mcp_server_ids).toEqual(['mcp-user']);
  });

  it('keeps selected MCP ids in assistant overrides while the MCP catalog has not loaded yet', async () => {
    const deps = createDeps();
    deps.availableMcpServers = [];
    deps.mcpCatalogLoaded = false;
    deps.selectedMcpServerIds = ['mcp-user'];

    const { result } = renderHook(() => useGuidSend(deps));

    await act(async () => {
      await result.current.handleSend();
    });

    const payload = createConversationInvokeMock.mock.calls[0][0];
    expect(payload.assistant?.conversation_overrides?.mcp_ids).toEqual(['mcp-user']);
  });

  it('does not write legacy preset_assistant_id for preset assistant sends', async () => {
    const deps = createDeps();

    const { result } = renderHook(() => useGuidSend(deps));

    await act(async () => {
      await result.current.handleSend();
    });

    const payload = createConversationInvokeMock.mock.calls[0][0];
    expect(payload.assistant?.id).toBe('assistant-1');
    expect(payload.extra.preset_assistant_id).toBeUndefined();
  });

  it('forwards local skill overrides through assistant conversation overrides for ACP assistants', async () => {
    const deps = createDeps();
    deps.guidEnabledSkills = ['pdf-reader'];
    deps.guidDisabledBuiltinSkills = ['todo-tracker'];

    const { result } = renderHook(() => useGuidSend(deps));

    await act(async () => {
      await result.current.handleSend();
    });

    const payload = createConversationInvokeMock.mock.calls[0][0];
    expect(payload.assistant?.id).toBe('assistant-1');
    expect(payload.assistant?.conversation_overrides?.skill_ids).toEqual(['pdf-reader']);
    expect(payload.assistant?.conversation_overrides?.disabled_builtin_skill_ids).toEqual([
      'todo-tracker',
      'aionui-config',
    ]);
    expect(payload.extra.exclude_auto_inject_skills).toEqual(['todo-tracker', 'aionui-config']);
  });

  it('excludes the Guid-only aionui-config skill from new preset conversation payloads', async () => {
    const deps = createDeps();
    deps.guidEnabledSkills = ['aionui-config', 'pdf-reader'];
    deps.guidDisabledBuiltinSkills = ['todo-tracker'];

    const { result } = renderHook(() => useGuidSend(deps));

    await act(async () => {
      await result.current.handleSend();
    });

    const payload = createConversationInvokeMock.mock.calls[0][0];
    expect(payload.assistant?.conversation_overrides?.skill_ids).toEqual(['pdf-reader']);
    expect(payload.extra.exclude_auto_inject_skills).toEqual(['todo-tracker', 'aionui-config']);
  });

  it('forwards local skill overrides for generated Aion CLI assistants through assistant conversation overrides', async () => {
    const deps = createDeps();
    deps.selectedAssistantId = 'bare:aionrs';
    deps.selectedAssistantBackend = 'aionrs';
    deps.current_model = { provider_id: 'openai', model: 'gemini-2.5-pro', use_model: 'gemini-2.5-pro' } as never;
    deps.guidEnabledSkills = ['pdf-reader'];
    deps.guidDisabledBuiltinSkills = ['todo-tracker'];

    const { result } = renderHook(() => useGuidSend(deps));

    await act(async () => {
      await result.current.handleSend();
    });

    const payload = createConversationInvokeMock.mock.calls[0][0];
    expect(payload.type).toBeUndefined();
    expect(payload.model).toBe(deps.current_model);
    expect(payload.assistant?.id).toBe('bare:aionrs');
    expect(payload.assistant?.conversation_overrides?.skill_ids).toEqual(['pdf-reader']);
    expect(payload.assistant?.conversation_overrides?.disabled_builtin_skill_ids).toEqual([
      'todo-tracker',
      'aionui-config',
    ]);
    expect(payload.extra.exclude_auto_inject_skills).toEqual(['todo-tracker', 'aionui-config']);
    expect(payload.extra.session_mode).toBeUndefined();
  });

  it('does not write legacy preset_assistant_id for generated Aion CLI assistant conversations', async () => {
    const deps = createDeps();
    deps.selectedAssistantId = 'bare:aionrs';
    deps.selectedAssistantBackend = 'aionrs';
    deps.current_model = { provider_id: 'openai', model: 'gemini-2.5-pro', use_model: 'gemini-2.5-pro' } as never;

    const { result } = renderHook(() => useGuidSend(deps));

    await act(async () => {
      await result.current.handleSend();
    });

    const payload = createConversationInvokeMock.mock.calls[0][0];
    expect(payload.assistant?.id).toBe('bare:aionrs');
    expect(payload.extra.preset_assistant_id).toBeUndefined();
  });

  it('does not write legacy preset_assistant_id for generated ACP assistant conversations', async () => {
    const deps = createDeps();
    deps.selectedAssistantId = 'bare:claude';
    deps.selectedAssistantBackend = 'claude';
    deps.current_model = { provider_id: 'anthropic', model: 'claude-sonnet', use_model: 'claude-sonnet' } as never;

    const { result } = renderHook(() => useGuidSend(deps));

    await act(async () => {
      await result.current.handleSend();
    });

    const payload = createConversationInvokeMock.mock.calls[0][0];
    expect(payload.assistant?.id).toBe('bare:claude');
    expect(payload.type).toBeUndefined();
    expect('model' in payload).toBe(false);
    expect(payload.extra.preset_assistant_id).toBeUndefined();
    expect(payload.extra.backend).toBeUndefined();
  });

  it('does not hand a CLI agent the aionrs provider model on its first turn', async () => {
    // Reproduces the first-use failure: before the agent's catalog has been
    // probed there is no ACP model to offer, and the provider selection used to
    // fill the gap. A brand new Antigravity conversation therefore started on
    // `gemini-3.1-pro-preview` — a model agy has never heard of — and the turn
    // died with USER_LLM_PROVIDER_MODEL_NOT_FOUND. Once the catalog landed the
    // earlier option won again, which is why it only ever showed up on a fresh
    // machine.
    const deps = createDeps();
    deps.selectedAssistantBackend = 'antigravity';
    deps.selectedAcpModel = null;
    deps.current_model = { id: 'p1', name: 'Gemini', use_model: 'gemini-3.1-pro-preview' } as never;

    const { result } = renderHook(() => useGuidSend(deps));
    await act(async () => {
      await result.current.handleSend();
    });

    const payload = createConversationInvokeMock.mock.calls[0][0];
    // No model at all: the agent then starts on its own default, which is what
    // "the user has not picked one" actually means.
    expect(payload.assistant.conversation_overrides.model).toBeUndefined();
  });

  it('still gives aionrs its provider model', async () => {
    // The fallback exists for aionrs, whose model IS the provider selection.
    const deps = createDeps();
    deps.selectedAssistantBackend = 'aionrs';
    deps.selectedAcpModel = null;
    deps.current_model = { id: 'p1', name: 'Gemini', use_model: 'gemini-3.1-pro-preview' } as never;

    const { result } = renderHook(() => useGuidSend(deps));
    await act(async () => {
      await result.current.handleSend();
    });

    const payload = createConversationInvokeMock.mock.calls[0][0];
    expect(payload.assistant.conversation_overrides.model).toBe('gemini-3.1-pro-preview');
  });

  it('sends no model override for a CLI agent when the user has not picked one', async () => {
    // The agent's own catalog is NOT a stand-in for the user's intent. It used to be
    // substituted here, so an unpicked conversation inherited whatever the agent's LAST
    // session had written back — for claude usually its `default` row, which pins the
    // account default and overrides the user's own ANTHROPIC_MODEL. Omitting the override
    // is what lets the agent resolve the model from the user's config, exactly as its CLI
    // does; the aionrs provider model stays gated to aionrs.
    const deps = createDeps();
    deps.selectedAssistantBackend = 'antigravity';
    deps.selectedAcpModel = null;
    deps.current_model = { id: 'p1', name: 'Gemini', use_model: 'gemini-3.1-pro-preview' } as never;

    const { result } = renderHook(() => useGuidSend(deps));
    await act(async () => {
      await result.current.handleSend();
    });

    const payload = createConversationInvokeMock.mock.calls[0][0];
    expect(payload.assistant.conversation_overrides.model).toBeUndefined();
  });

  it('sends the model the user actually picked for a CLI agent', async () => {
    const deps = createDeps();
    deps.selectedAssistantBackend = 'claude';
    deps.selectedAcpModel = 'default';
    deps.current_model = { id: 'p1', name: 'Gemini', use_model: 'gemini-3.1-pro-preview' } as never;

    const { result } = renderHook(() => useGuidSend(deps));
    await act(async () => {
      await result.current.handleSend();
    });

    const payload = createConversationInvokeMock.mock.calls[0][0];
    // `default` is a real row of claude's catalog, not a synonym for "unpicked": it must
    // travel so the agent runs the account default the row advertises.
    expect(payload.assistant.conversation_overrides.model).toBe('default');
  });

  it('does not create a conversation without assistant identity', async () => {
    const deps = createDeps();
    deps.selectedAssistantId = null;
    deps.selectedAssistantBackend = 'claude';

    const { result } = renderHook(() => useGuidSend(deps));

    expect(result.current.isButtonDisabled).toBe(true);

    await act(async () => {
      await result.current.handleSend();
    });

    expect(createConversationInvokeMock).not.toHaveBeenCalled();
  });

  it.each([
    ['claude', ''],
    ['aionrs', '   '],
    ['codex', '\n\t '],
    ['opencode', '\u3000'],
  ])('blocks empty %s input despite selected assistant, model, workspace, skills and MCP', async (backend, input) => {
    const deps = createDeps();
    deps.input = input;
    deps.selectedAssistantBackend = backend;
    deps.dir = 'C:/workspace';
    deps.guidEnabledSkills = ['selected-skill'];
    deps.current_model = { provider_id: 'openai', model: 'gpt-6.1-sol', use_model: 'gpt-6.1-sol' } as never;

    const { result } = renderHook(() => useGuidSend(deps));

    expect(result.current.isButtonDisabled).toBe(true);

    await act(async () => {
      await result.current.handleSend();
      result.current.sendMessageHandler();
    });

    expect(createConversationInvokeMock).not.toHaveBeenCalled();
    expect(deps.navigate).not.toHaveBeenCalled();
    expect(deps.setLoading).not.toHaveBeenCalled();
  });

  it.each(['claude', 'aionrs'])(
    'blocks an empty %s input in the browser without clearing configuration',
    async (backend) => {
      isElectronDesktopMock.mockReturnValue(false);
      const deps = createDeps();
      deps.input = '\n\t ';
      deps.selectedAssistantBackend = backend;
      deps.dir = 'C:/workspace';
      const { result } = renderHook(() => useGuidSend(deps));

      await act(async () => result.current.sendMessageHandler());

      expect(createConversationInvokeMock).not.toHaveBeenCalled();
      expect(deps.setDir).not.toHaveBeenCalled();
      expect(deps.setInput).not.toHaveBeenCalled();
    }
  );

  it.each(['claude', 'aionrs'])(
    'preserves an attachment-only %s message when opening a remote conversation',
    async (backend) => {
      isElectronDesktopMock.mockReturnValue(false);
      const deps = createDeps();
      deps.input = '';
      deps.files = [{ kind: 'upload', path: '/uploads/report.pdf' }];
      deps.selectedAssistantBackend = backend;
      deps.current_model = { provider_id: 'openai', model: 'gpt-6.1-sol', use_model: 'gpt-6.1-sol' } as never;

      const { result } = renderHook(() => useGuidSend(deps));
      expect(result.current.isButtonDisabled).toBe(false);

      await act(async () => {
        await result.current.handleSend();
      });

      expect(createConversationInvokeMock).toHaveBeenCalledTimes(1);
      expect(sessionStorage.getItem(`${backend === 'aionrs' ? 'aionrs' : 'acp'}_initial_message_conv-1`)).toBe(
        JSON.stringify({ input: '', files: deps.files })
      );
    }
  );
});
