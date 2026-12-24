import { assistantRuntimeKey, type Assistant, type AssistantDetail } from '@/common/types/agent/assistantTypes';
import type { AgentRuntimeDerivedOption } from '@/renderer/utils/model/agentRuntimeCatalog';
import type { AgentModeOption } from '@/renderer/utils/model/agentTypes';

/** Prefer the product default for a new conversation when the runtime supports it. */
export const resolveGuidModeDefault = (backend: string, modes: AgentModeOption[]): string | undefined => {
  const preferredMode = backend === 'opencode' ? 'build' : backend === 'codex' ? 'full-access' : undefined;
  return modes.some(({ value }) => value === preferredMode) ? preferredMode : undefined;
};

/** Resolve a new conversation's default independently of the last runtime session's current value. */
export const resolveGuidThoughtLevelDefault = (
  assistant: Pick<Assistant, 'agent_id' | 'agent' | 'models'> | undefined,
  option: AgentRuntimeDerivedOption | null | undefined
): string => {
  if (!option) return '';
  if (
    assistant?.agent_id &&
    assistant.agent?.source !== 'custom' &&
    (assistant.models?.length ?? 0) === 0 &&
    ['opencode', 'codex'].includes(assistantRuntimeKey(assistant)) &&
    option.options.some(({ value }) => value === 'high')
  ) {
    return 'high';
  }
  return option.currentValue || option.options[0]?.value || '';
};

export type ResolvedGuidAssistantDefaults = {
  modelId?: string;
  permissionMode?: string;
  thoughtLevel?: string;
  skillIds: string[];
  disabledBuiltinSkillIds: string[];
  mcpIds: string[];
};

export const resolveGuidAssistantDefaults = (
  detail: AssistantDetail | null | undefined
): ResolvedGuidAssistantDefaults => {
  if (!detail) {
    return {
      modelId: undefined,
      permissionMode: undefined,
      thoughtLevel: undefined,
      skillIds: [],
      disabledBuiltinSkillIds: [],
      mcpIds: [],
    };
  }

  const modelId =
    detail.defaults.model.mode === 'fixed'
      ? detail.defaults.model.value
      : detail.defaults.model.mode === 'auto'
        ? detail.preferences.last_model_id
        : undefined;

  const permissionMode =
    detail.defaults.permission.mode === 'fixed'
      ? detail.defaults.permission.value
      : detail.defaults.permission.mode === 'auto'
        ? detail.preferences.last_permission_value
        : undefined;

  const thoughtLevelDefault = detail.defaults.thought_level ?? { mode: 'auto' };
  const thoughtLevel =
    thoughtLevelDefault.mode === 'fixed'
      ? thoughtLevelDefault.value
      : thoughtLevelDefault.mode === 'auto'
        ? detail.preferences.last_thought_level_value
        : undefined;

  const skillIds =
    detail.defaults.skills.mode === 'fixed'
      ? (detail.defaults.skills.value ?? [])
      : detail.defaults.skills.mode === 'auto'
        ? (detail.preferences.last_skill_ids ?? [])
        : [];

  const disabledBuiltinSkillIds =
    detail.defaults.skills.mode === 'fixed'
      ? (detail.capabilities.default_disabled_builtin_skill_ids ?? [])
      : detail.defaults.skills.mode === 'auto'
        ? (detail.preferences.last_disabled_builtin_skill_ids ?? [])
        : [];

  const mcpIds =
    detail.defaults.mcps.mode === 'fixed'
      ? (detail.defaults.mcps.value ?? [])
      : detail.defaults.mcps.mode === 'auto'
        ? (detail.preferences.last_mcp_ids ?? [])
        : [];

  return {
    modelId: modelId || undefined,
    permissionMode: permissionMode || undefined,
    thoughtLevel: thoughtLevel || undefined,
    skillIds,
    disabledBuiltinSkillIds,
    mcpIds,
  };
};
