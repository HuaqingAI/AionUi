/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * IPC Bridge → HTTP/WS adapter.
 *
 * This file replaces the original IPC bridge calls with HTTP REST and WebSocket
 * calls routed to aioncore. Electron-native operations (window controls,
 * native dialogs, auto-update, devtools, zoom, CDP, deep links) remain as IPC.
 */

import type { IConfirmation } from '@/common/chat/chatLib';
import type { RemoteTunnelStatus } from '@/common/types/remoteTunnel';
import type { AcpSlashCommandApiItem } from '@/common/chat/slash/types';
import type { BrowserOpenFailure, BrowserOpenRequest, BrowserWebContentsReport } from '../types/platform/browser';
import { bridge } from '@/common/platform/bridge';
import { detachedAssistantSkillSettingKey } from '@/common/config/clientSettings';
import type {
  LocalSkillInfo,
  SkillDisplayMetadata,
  SkillImportResult,
  SkillMarketCapabilities,
  SkillMarketCategory,
  SkillMarketDetail,
  SkillMarketDetailRequest,
  SkillMarketDownload,
  SkillMarketEvaluation,
  SkillMarketFile,
  SkillMarketFileContent,
  SkillMarketFileRequest,
  SkillMarketFilesRequest,
  SkillMarketInstallRequest,
  SkillMarketOperation,
  SkillMarketOperationRequest,
  SkillMarketPage,
  SkillMarketQuery,
  SkillMarketRef,
  SkillMarketResult,
  SkillMarketVersion,
  SkillMutationResult,
} from '../types/agent/skillMarket';
import type {
  ConnectorBundleStatus,
  ConnectorCatalogResponse,
  ConnectorCredentialsUpdateResult,
  ConnectorCredentialsUpdateRequest,
  ConnectorDetail,
  ConnectorIconResponse,
  ConnectorInstallRequest,
  ConnectorInstallResult,
  ConnectorInstalledItem,
  ConnectorUninstallResult,
  ConnectorUpdateCheckResult,
} from '../types/agent/connector';
import { uuid } from '@/common/utils/utils';
import { buildListTasksPath } from './teamTaskPath';
import type { OpenDialogOptions } from 'electron';
import type {
  ICssTheme,
  IMcpServer,
  IProvider,
  ISessionMcpServer,
  TChatConversation,
  TConversationRuntimeSummary,
  TProviderWithModel,
} from '../config/storage';
import type {
  Assistant,
  AssistantDetail,
  CreateAssistantRequest,
  ImportAssistantsRequest,
  ImportAssistantsResult,
  SetAssistantStateRequest,
  UpdateAssistantRequest,
} from '../types/agent/assistantTypes';
import type {
  EnsureConversationRuntimeResponse,
  GetConfigOptionsResponse,
  SetConfigOptionRequest,
  SetConfigOptionResponse,
} from '../types/platform/acpTypes';
import type {
  CreateProviderRequest,
  FetchModelsAnonymousRequest,
  FetchModelsResponse,
  ProviderHealthCheckRequest,
  ProviderHealthCheckResponse,
  UpdateProviderRequest,
} from '../types/provider/providerApi';
import type {
  HTHAuthStatus,
  HTHAssistantUpdate,
  HTHCheckinResult,
  HTHCheckinStatus,
  HTHExchangeLoginCodeRequest,
  HTHInitialModelCatalog,
  HTHRuntimeModelChoices,
  HTHRuntimeModelChoicesRequest,
  HTHInjectProjectConfigRequest,
  HTHInjectProjectConfigResult,
  HTHModelPricingDescriptionsRequest,
  HTHModelPricingDescriptionsResult,
  HTHNotificationChanged,
  HTHNotificationDetailView,
  HTHNotificationMarkAllRequest,
  HTHNotificationRequest,
  HTHNotificationResult,
  HTHNotificationSnapshot,
  HTHQuotaSummary,
  HTHStartLoginRequest,
  HTHStartLoginResult,
  HTHSyncAgentConfigsRequest,
  HTHSyncProgressEvent,
  HTHSyncResult,
  HTHUploadClientLogsRequest,
  HTHUploadClientLogsResult,
} from '../types/hth';
import type {
  ITeamAgentRemovedEvent,
  ITeamAgentRenamedEvent,
  ITeamAgentRuntimeStatusEvent,
  ITeamAgentSpawnedEvent,
  ITeamAgentStatusEvent,
  ITeamActivityPage,
  ITeamChildTurnEvent,
  ITeamCreatedEvent,
  ITeamListChangedEvent,
  ITeamMailboxChangedEvent,
  ITeamMailboxMessage,
  ITeamRemovedEvent,
  ITeamRenamedEvent,
  ITeamRunAck,
  ITeamRunEvent,
  ITeamRunStateResponse,
  ITeamSessionChangedEvent,
  ITeamSessionStatusChangedEvent,
  ITeamSlotWorkChangedEvent,
  ITeamTaskChangedEvent,
  ITeamTaskItem,
  ICancelTeamChildTurnParams,
  ICancelTeamRunParams,
  IInterruptTeamAgentParams,
  IPauseTeamSlotParams,
  ISendTeamAgentMessageParams,
  ISendTeamMessageParams,
  ITeamTeammateMessageEvent,
  ITeamInterruptAgentResponse,
  TTeam,
  TeamAssistant,
  TeamContextResetResponse,
} from '../types/team/teamTypes';
import type {
  AutoUpdateReadyResult,
  AutoUpdateStatus,
  InstallerLastFailureMarker,
  UpdateCheckRequest,
  UpdateCheckResult,
  UpdateDownloadCancelRequest,
  UpdateDownloadProgressEvent,
  UpdateDownloadRequest,
  UpdateDownloadResult,
} from '../update/updateTypes';
import type { AgentMetadata } from '@/renderer/utils/model/agentTypes';
import type { Theme } from '@/common/theme/types';
import type { AttachFolderRequest, ProjectDetailDto, ProjectEntryDto } from '@/common/types/project';
import { hasChatMessageContent, type ChatFileRef, type ContentEncoding } from '@/common/types/chatFile';
import type { ProtocolDetectionRequest, ProtocolDetectionResponse } from '../utils/protocolDetector';
import {
  buildCreateConversationBody,
  fromApiConversation,
  fromApiPaginatedConversations,
  toApiModelOptional,
} from './apiModelMapper';
import {
  BackendHttpError,
  getBaseUrl,
  getRemoteCsrfToken,
  httpDelete,
  httpGet,
  httpPatch,
  httpPost,
  httpPut,
  httpRequest,
  isBackendHttpError,
  stubProvider,
  withResponseMap,
  wsEmitter,
  wsMappedEmitter,
} from './httpBridge';
import { fromApiSearchResult, type ApiMessageSearchItem } from './searchMapper';
import { fromApiSidebar, fromApiSidebarItems } from './sidebarMapper';
import type { IAddTeamAssistantParams, ICreateTeamParams } from './teamMapper';
import {
  fromBackendAssistant,
  fromBackendTeam,
  fromBackendTeamList,
  fromBackendTeamOptional,
  toBackendAssistant,
} from './teamMapper';
import {
  absoluteToRelativePath,
  fromBackendSkillFileNodes,
  fromBackendWorkspaceFlatFiles,
  fromBackendWorkspaceList,
  resolveWebSkillFile,
  resolveWebSkillRoot,
  type RawSkillFileNode,
  type RawWorkspaceFlatFile,
} from './workspaceMapper';

const httpGetClientSetting = <T>(key: string) => ({
  provider: () => {},
  invoke: (async () => {
    const data = await httpRequest<Record<string, T | undefined>>(
      'GET',
      `/api/settings/client?keys=${encodeURIComponent(key)}`
    );
    return data?.[key];
  }) as () => Promise<T | undefined>,
});

/** Keep desktop provider registration while exposing only approved reads to paired browsers. */
function desktopReadableProvider<Data, Params = void>(key: string, path: string | ((params: Params) => string)) {
  const native = bridge.buildProvider<Data, Params>(key);
  const remote = httpGet<Data, Params>(path);
  return {
    ...native,
    invoke: ((params?: Params) => {
      const invoke = (getBaseUrl() === '' ? remote.invoke : native.invoke) as (params?: Params) => Promise<Data>;
      return invoke(params);
    }) as typeof native.invoke,
  };
}

// ---------------------------------------------------------------------------
// Shell — routed to POST /api/shell/*
// ---------------------------------------------------------------------------
export const shell = {
  openFile: httpPost<void, string>('/api/shell/open-file', (file_path) => ({ file_path })),
  showItemInFolder: httpPost<void, string>('/api/shell/show-item-in-folder', (file_path) => ({ file_path })),
  openExternal: httpPost<void, string>('/api/shell/open-external', (url) => ({ url })),
  checkToolInstalled: httpPost<boolean, { tool: string }>('/api/shell/check-tool-installed'),
  openFolderWith: httpPost<void, { folder_path: string; tool: 'vscode' | 'terminal' | 'explorer' }>(
    '/api/shell/open-folder-with'
  ),
};

// ---------------------------------------------------------------------------
// Assistants — routed to /api/assistants/*
// ---------------------------------------------------------------------------

const listAvailableSkillsHttp = httpGet<LocalSkillInfo[], void>('/api/skills');
const listAssistantsHttp = httpGet<Assistant[], void>('/api/assistants');
const getAssistantHttp = httpGet<AssistantDetail, { id: string; locale?: string }>(
  ({ id, locale }) =>
    `/api/assistants/${encodeURIComponent(id)}${locale ? `?locale=${encodeURIComponent(locale)}` : ''}`
);
const updateAssistantHttp = httpPut<Assistant, UpdateAssistantRequest>((p) => `/api/assistants/${p.id}`);

async function readDetachedAssistantSkillSettings(keys: readonly string[]): Promise<Record<string, unknown>> {
  if (keys.length === 0) return {};
  return (
    (await httpRequest<Record<string, unknown>>(
      'GET',
      `/api/settings/client?keys=${encodeURIComponent([...new Set(keys)].join(','))}`
    )) ?? {}
  );
}

async function clearDetachedAssistantSkillSettings(assistantId: string, skillIds: readonly string[]): Promise<void> {
  if (skillIds.length === 0) return;
  await httpRequest<void>(
    'PUT',
    '/api/settings/client',
    Object.fromEntries(
      skillIds.map((skillName): [string, null] => [detachedAssistantSkillSettingKey(assistantId, skillName), null])
    )
  );
}

const filterAvailableAssistantSkillIds = (
  assistantId: string | undefined,
  ids: readonly string[] | undefined,
  installedIds: ReadonlySet<string>,
  detachedSettings: Readonly<Record<string, unknown>>
): string[] =>
  (ids ?? []).filter(
    (id) =>
      installedIds.has(id) &&
      (!assistantId || detachedSettings[detachedAssistantSkillSettingKey(assistantId, id)] !== true)
  );

export const assistants = {
  list: {
    ...listAssistantsHttp,
    invoke: async (): Promise<Assistant[]> => {
      const [catalog, skills] = await Promise.all([listAssistantsHttp.invoke(), listAvailableSkillsHttp.invoke()]);
      const installedIds = new Set(skills.map((skill) => skill.name));
      const detachedSettings = await readDetachedAssistantSkillSettings(
        catalog.flatMap((assistant) =>
          [...(assistant.enabled_skills ?? []), ...(assistant.custom_skill_names ?? [])].map((skillName) =>
            detachedAssistantSkillSettingKey(assistant.id, skillName)
          )
        )
      );
      return catalog.map((assistant) => ({
        ...assistant,
        enabled_skills: filterAvailableAssistantSkillIds(
          assistant.id,
          assistant.enabled_skills,
          installedIds,
          detachedSettings
        ),
        custom_skill_names: filterAvailableAssistantSkillIds(
          assistant.id,
          assistant.custom_skill_names,
          installedIds,
          detachedSettings
        ),
      }));
    },
  },
  get: {
    ...getAssistantHttp,
    invoke: async (params: { id: string; locale?: string }): Promise<AssistantDetail> => {
      const [detail, skills] = await Promise.all([getAssistantHttp.invoke(params), listAvailableSkillsHttp.invoke()]);
      const installedIds = new Set(skills.map((skill) => skill.name));
      const detachedSettings = await readDetachedAssistantSkillSettings(
        [
          ...(detail.defaults.skills.value ?? []),
          ...(detail.capabilities.default_skill_ids ?? []),
          ...(detail.capabilities.custom_skill_names ?? []),
          ...(detail.preferences.last_skill_ids ?? []),
        ].map((skillName) => detachedAssistantSkillSettingKey(detail.id, skillName))
      );
      // Core can retain deleted IDs in both fixed defaults and remembered selections.
      return {
        ...detail,
        defaults: {
          ...detail.defaults,
          skills: {
            ...detail.defaults.skills,
            value: filterAvailableAssistantSkillIds(
              detail.id,
              detail.defaults.skills.value,
              installedIds,
              detachedSettings
            ),
          },
        },
        capabilities: {
          ...detail.capabilities,
          default_skill_ids: filterAvailableAssistantSkillIds(
            detail.id,
            detail.capabilities.default_skill_ids,
            installedIds,
            detachedSettings
          ),
          custom_skill_names: filterAvailableAssistantSkillIds(
            detail.id,
            detail.capabilities.custom_skill_names,
            installedIds,
            detachedSettings
          ),
        },
        preferences: {
          ...detail.preferences,
          last_skill_ids: filterAvailableAssistantSkillIds(
            detail.id,
            detail.preferences.last_skill_ids,
            installedIds,
            detachedSettings
          ),
        },
      };
    },
  },
  create: httpPost<Assistant, CreateAssistantRequest>('/api/assistants'),
  update: {
    ...updateAssistantHttp,
    invoke: async (params: UpdateAssistantRequest): Promise<Assistant> => {
      const assistant = await updateAssistantHttp.invoke(params);
      const selectedSkills = [
        ...(params.enabled_skills ?? []),
        ...(params.custom_skill_names ?? []),
        ...(params.defaults?.skills?.value ?? []),
      ];
      await clearDetachedAssistantSkillSettings(params.id, selectedSkills);
      return assistant;
    },
  },
  delete: httpDelete<void, { id: string }>((p) => `/api/assistants/${p.id}`),
  setState: httpPatch<Assistant, SetAssistantStateRequest>(
    (p) => `/api/assistants/${p.id}/state`,
    (p) => {
      const { id: _id, ...body } = p;
      return body;
    }
  ),
  import: httpPost<ImportAssistantsResult, ImportAssistantsRequest>('/api/assistants/import'),
};

// ---------------------------------------------------------------------------
// Cross-session mentions — the `@@` picker's data source.
// ---------------------------------------------------------------------------

/** A conversation the user referenced with `@@`. Id only, deliberately: the
 *  name is mutable (an agent can rename a conversation), so a client-supplied
 *  name may already be stale. The backend resolves it from the id. */
export type SessionRef = { id: string };

export type SessionMentionTarget = {
  id: string;
  name: string;
  /** Project name, for the picker's secondary line. Absent when unbound. */
  project?: string;
  modified_at: number;
};

export type SessionMentionableParams = {
  /** Excluded from the results — you cannot `@@` the conversation you are in. */
  current_conversation_id: string;
  q?: string;
  project_id?: string;
  limit?: number;
  cursor?: string;
  /** Narrow to one conversation, to ask "is this id still mentionable?" and to
   *  read back its CURRENT name. Used when mentioning a conversation off an
   *  earlier message, where the chip's name may be stale and the target may have
   *  become ineligible since. */
  id?: string;
};

export type SessionMessageRateLimitedPayload = {
  /** REQUIRED for filtering: the event bus fans out to every connection, so
   *  dropping this would show one user's conversation names to everyone. */
  user_id: string;
  from_conversation_id: string;
  from_name: string;
  to_conversation_id: string;
  to_name: string;
  window_count: number;
  gate: 'outbound' | 'pair';
};

export const sessionMessage = {
  rateLimited: wsEmitter<SessionMessageRateLimitedPayload>('sessionMessage.rateLimited'),
};

export const sessionMention = {
  list: httpGet<{ items: SessionMentionTarget[]; next_cursor?: string }, SessionMentionableParams>((p) => {
    const params = new URLSearchParams({ current_conversation_id: p.current_conversation_id });
    if (p.q) params.set('q', p.q);
    if (p.project_id) params.set('project_id', p.project_id);
    if (p.limit) params.set('limit', String(p.limit));
    if (p.cursor) params.set('cursor', p.cursor);
    if (p.id) params.set('id', p.id);
    return `/api/session-messages/mentionable?${params.toString()}`;
  }),
};

// ---------------------------------------------------------------------------
// Auth — identity of the current client
// ---------------------------------------------------------------------------

export const auth = {
  /**
   * Which user id the backend attributes THIS client's requests to.
   *
   * Deliberately not `GET /api/auth/user`: the auth router builds its own
   * `AuthState` whose identity mode is only ever `AionPro` or `UserSession`, so
   * in local identity mode that endpoint answers 401 while every ordinary route
   * is happily serving an injected default user. `/api/system/current-user`
   * sits behind the ORDINARY auth middleware, so it reports the same identity
   * the rest of the API scopes data by — in every identity mode.
   *
   * Desktop needs this at all because `AuthContext` keeps `user` null there.
   */
  currentUser: httpGet<{ id: string; username: string }>('/api/system/current-user'),
};

// ---------------------------------------------------------------------------
// Conversation — REST + WS
// ---------------------------------------------------------------------------

function assertChatMessageContent(input: string, files?: readonly unknown[]): void {
  if (hasChatMessageContent(input, files)) return;
  const error = new Error('Message content is empty');
  error.name = 'EmptyMessageError';
  throw error;
}

/** Include the host's built-in tools in desktop and WebUI sessions alongside the user's MCP selection. */
async function createConversationWithBuiltinTools(params: ICreateConversationParams): Promise<TChatConversation> {
  let body = params;
  const explicitSkillIds = body.assistant?.explicit_skill_ids ?? [];
  if (body.assistant && Object.hasOwn(body.assistant, 'explicit_skill_ids')) {
    const { explicit_skill_ids: _explicitSkillIds, ...assistant } = body.assistant;
    body = { ...body, assistant };
  }
  if (typeof window !== 'undefined') {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const response = await Promise.race([
        application.getBrowserMcpServer.invoke(),
        new Promise<undefined>((resolve) => {
          timeout = setTimeout(() => resolve(undefined), 40_000);
        }),
      ]);
      if (!response || !response.success) {
        throw new Error(response?.msg || 'The desktop browser tool is unavailable.');
      }
      const servers = [response.data, response.computerUseMcp].filter(
        (server): server is ISessionMcpServer => server != null
      );
      // Use the desktop host's capability, including for paired browsers on a different OS.
      const computerUseUnavailable = response.computerUseMcp === null;
      if (servers.length || computerUseUnavailable) {
        body = {
          ...body,
          extra: {
            ...body.extra,
            selected_session_mcp_servers: [
              ...(body.extra.selected_session_mcp_servers ?? []).filter(
                (server) =>
                  !(computerUseUnavailable && (server.name === 'computer-use' || server.id === 'computer-use')) &&
                  !servers.some((builtin) => server.name === builtin.name || server.id === builtin.id)
              ),
              ...servers,
            ],
          },
        };
      }
    } catch (error) {
      console.warn('[browser] Could not load the desktop browser MCP:', error);
      const unavailable = new Error('The desktop browser tool is unavailable.', { cause: error });
      unavailable.name = 'BrowserToolUnavailableError';
      throw unavailable;
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
    }
  }

  let selectedSkillIds = body.assistant?.conversation_overrides?.skill_ids;
  if (body.assistant && selectedSkillIds === undefined) {
    const detail = await getAssistantHttp.invoke({ id: body.assistant.id, locale: body.assistant.locale });
    selectedSkillIds =
      detail.defaults.skills.mode === 'fixed'
        ? detail.defaults.skills.value
        : detail.defaults.skills.mode === 'auto'
          ? detail.preferences.last_skill_ids
          : [];
  }
  const presetSkillIds = body.extra.preset_enabled_skills;
  if (selectedSkillIds?.length || presetSkillIds?.length) {
    // Recheck at creation so cached overrides cannot restore a deleted skill in a new snapshot.
    const assistantId = body.assistant?.id;
    const [skills, detachedSettings] = await Promise.all([
      listAvailableSkillsHttp.invoke(),
      readDetachedAssistantSkillSettings(
        assistantId
          ? [...(selectedSkillIds ?? []), ...(presetSkillIds ?? [])].map((skillName) =>
              detachedAssistantSkillSettingKey(assistantId, skillName)
            )
          : []
      ),
    ]);
    const installedIds = new Set(skills.map((skill) => skill.name));
    const explicitlySelectedSkills = explicitSkillIds.filter(
      (skillName) => installedIds.has(skillName) && selectedSkillIds?.includes(skillName)
    );
    if (assistantId && explicitlySelectedSkills.length > 0) {
      await clearDetachedAssistantSkillSettings(assistantId, explicitlySelectedSkills);
      for (const skillName of explicitlySelectedSkills) {
        delete detachedSettings[detachedAssistantSkillSettingKey(assistantId, skillName)];
      }
    }
    const availableSkillIds = filterAvailableAssistantSkillIds(
      assistantId,
      selectedSkillIds,
      installedIds,
      detachedSettings
    );
    if (body.assistant && availableSkillIds.length !== selectedSkillIds?.length) {
      body = {
        ...body,
        assistant: {
          ...body.assistant,
          conversation_overrides: { ...body.assistant.conversation_overrides, skill_ids: availableSkillIds },
        },
      };
    }
    if (presetSkillIds) {
      body = {
        ...body,
        extra: {
          ...body.extra,
          preset_enabled_skills: filterAvailableAssistantSkillIds(
            assistantId,
            presetSkillIds,
            installedIds,
            detachedSettings
          ),
        },
      };
    }
  }

  return fromApiConversation(
    await httpRequest<TChatConversation>('POST', '/api/conversations', buildCreateConversationBody(body))
  );
}

export const conversation = {
  create: {
    provider: (_handler: (params: ICreateConversationParams) => Promise<TChatConversation>): void => {},
    invoke: createConversationWithBuiltinTools,
  },
  createWithConversation: withResponseMap(
    httpPost<TChatConversation, { conversation: TChatConversation }>('/api/conversations/clone', (p) => {
      const isAionrs = p.conversation.type === 'aionrs';
      const { model: _rawModel, ...rest } = p.conversation as TChatConversation & {
        model?: TProviderWithModel;
      };
      const clonedConversation: Record<string, unknown> = { ...rest };
      if (isAionrs) {
        const model = toApiModelOptional(_rawModel);
        if (model) clonedConversation.model = model;
      }
      return {
        conversation: clonedConversation,
      };
    }),
    fromApiConversation
  ),
  get: withResponseMap(
    httpGet<TChatConversation, { id: string }>((p) => `/api/conversations/${p.id}`, { silentStatuses: [404] }),
    fromApiConversation
  ),
  getAssociateConversation: withResponseMap(
    httpGet<TChatConversation[], { conversation_id: string }>(
      (p) => `/api/conversations/${p.conversation_id}/associated`
    ),
    (list) => list.map(fromApiConversation)
  ),
  listByCronJob: withResponseMap(
    httpGet<TChatConversation[], { cron_job_id: string }>((p) => `/api/cron/jobs/${p.cron_job_id}/conversations`),
    (list) => list.map(fromApiConversation)
  ),
  remove: httpDelete<boolean, { id: string }>((p) => `/api/conversations/${p.id}`),
  // `name_source` qualifies a `name` change: 'user' = explicit rename (backend
  // locks the name against agent-generated titles; also the default when absent),
  // 'auto' = frontend-derived default title (stays agent-overwritable).
  update: httpPatch<
    boolean,
    { id: string; updates: Partial<TChatConversation> & { name_source?: 'user' | 'auto' }; merge_extra?: boolean }
  >(
    (p) => `/api/conversations/${p.id}`,
    (p) => {
      const updates = p.updates as Record<string, unknown>;
      const { model: rawModel, ...rest } = updates;
      const model = toApiModelOptional(rawModel as TProviderWithModel | undefined);
      return {
        ...rest,
        ...(model ? { model } : {}),
        merge_extra: p.merge_extra,
      };
    }
  ),
  reset: httpPost<void, IResetConversationParams>((p) => `/api/conversations/${p.id}/reset`),
  /**
   * Fork the conversation at a message (inclusive) into a new conversation.
   * The backend session materializes on the fork's first open — callers should
   * follow up with `ensureRuntime` on the returned id to surface failures
   * eagerly. Error reasons carry stable `FORK_*` prefixes for i18n mapping.
   */
  fork: withResponseMap(
    httpPost<TChatConversation, { conversation_id: string; message_id: string }>(
      (p) => `/api/conversations/${p.conversation_id}/fork`,
      (p) => ({ message_id: p.message_id })
    ),
    fromApiConversation
  ),
  ensureRuntime: httpPost<EnsureConversationRuntimeResponse, { conversation_id: string }>(
    (p) => `/api/conversations/${p.conversation_id}/runtime/ensure`,
    () => undefined
  ),
  /**
   * Restart the conversation's agent runtime: tears down the cached CLI agent
   * process (cancelling any active turn) and respawns it, resuming the session
   * when possible. Chat history is preserved. Used after external CLI config
   * changes (e.g. a ccswitch channel switch) that a running process cannot
   * pick up on its own.
   */
  restartRuntime: httpPost<EnsureConversationRuntimeResponse, { conversation_id: string }>(
    (p) => `/api/conversations/${p.conversation_id}/runtime/restart`,
    () => undefined
  ),
  activeLease: httpPost<void, { conversation_id: string }>(
    (p) => `/api/conversations/${p.conversation_id}/active-lease`,
    () => undefined
  ),
  stop: httpPost<{ runtime: TConversationRuntimeSummary }, { conversation_id: string; turn_id: string }>(
    (p) => `/api/conversations/${p.conversation_id}/cancel`,
    (p) => ({ turn_id: p.turn_id })
  ),
  killTerminal: httpPost<void, { conversation_id: string; terminal_id: string }>(
    (p) => `/api/conversations/${p.conversation_id}/terminals/${encodeURIComponent(p.terminal_id)}/kill`,
    () => undefined
  ),
  activeCount: httpGet<{ count: number }>('/api/conversations/active-count'),
  sendMessage: httpPost<ISendMessageResult, ISendMessageParams>(
    (p) => `/api/conversations/${p.conversation_id}/messages`,
    (p) => {
      assertChatMessageContent(p.input, p.files);
      return {
        content: p.input,
        files: p.files,
        // `@@` session references. Omitting this silently breaks the feature end
        // to end: the backend's send-boundary resolver would always see an empty
        // list and neither side would report an error.
        sessions: p.sessions,
        loading_id: p.loading_id,
        inject_skills: p.inject_skills,
      };
    }
  ),
  getSlashCommands: httpGet<AcpSlashCommandApiItem[], { conversation_id: string }>(
    (p) => `/api/conversations/${p.conversation_id}/slash-commands`
  ),
  // Latest context-usage snapshot (ACP UsageUpdate shape: tokens in context /
  // window size / cumulative cost, with per-turn counters under _meta).
  // Null until the agent reports usage.
  getUsage: httpGet<
    {
      used: number;
      size: number;
      cost?: { amount: number; currency: string };
      _meta?: Record<string, unknown>;
    } | null,
    { conversation_id: string }
  >((p) => `/api/conversations/${p.conversation_id}/usage`),
  askSideQuestion: httpPost<ConversationSideQuestionResult, { conversation_id: string; question: string }>(
    (p) => `/api/conversations/${p.conversation_id}/side-question`,
    (p) => {
      assertChatMessageContent(p.question);
      return { question: p.question };
    }
  ),
  confirmMessage: httpPost<void, IConfirmMessageParams>(
    (p) => `/api/conversations/${p.conversation_id}/confirmations/${encodeURIComponent(p.call_id)}/confirm`,
    (p) => ({ msg_id: p.msg_id, data: p.confirm_key })
  ),
  // Dedicated answer channel for the structured question card (AskUserQuestion)
  // — question answers must not ride the permission confirm endpoint
  // (2026-08-05 ruling). Send either answers[] or decline:true, never both.
  answerAsk: httpPost<void, IAnswerAskParams>(
    (p) => `/api/conversations/${p.conversation_id}/asks/${encodeURIComponent(p.request_id)}/answer`,
    (p) => (p.decline ? { decline: true } : { answers: p.answers ?? [] })
  ),
  listArtifacts: httpGet<IConversationArtifact[], { conversation_id: string }>(
    (p) => `/api/conversations/${p.conversation_id}/artifacts`
  ),
  updateArtifact: httpPatch<
    IConversationArtifact,
    { conversation_id: string; artifact_id: string; status: IConversationArtifactStatus }
  >(
    (p) => `/api/conversations/${p.conversation_id}/artifacts/${p.artifact_id}`,
    (p) => ({ status: p.status })
  ),
  responseStream: wsEmitter<IResponseMessage>('message.stream'),
  userCreated: wsEmitter<{
    conversation_id: string;
    msg_id: string;
    /** Present when the send request carried a client-generated id, letting
     * callers correlate this row with the outgoing send without matching on
     * text/time. Not the canonical id — `msg_id` (the server-assigned id) is
     * what the message list keys on. */
    client_msg_id?: string;
    content: string;
    position: 'right';
    /** 'pending' for a message delivered mid-turn that the agent hasn't
     * consumed yet (see `message.statusChanged`); 'finish' otherwise. */
    status: 'finish' | 'pending';
    hidden: boolean;
    created_at: number;
  }>('message.userCreated'),
  /** Fired when the agent actually consumes a mid-turn-delivered message
   * (claude command_lifecycle Started; codex synthetic receipt). Flips the
   * message row from 'pending' to 'finish'; correlate by `msg_id`, never by
   * text/time. */
  statusChanged: wsEmitter<{
    user_id: string;
    conversation_id: string;
    msg_id: string;
    status: 'finish' | 'pending' | 'error';
  }>('message.statusChanged'),
  artifactStream: wsEmitter<IConversationArtifact>('conversation.artifact'),
  turnCompleted: wsMappedEmitter<IConversationTurnCompletedEvent>('turn.completed', (raw) => {
    const r = raw as Record<string, unknown>;
    const rawLast = (r.last_message ?? r.lastMessage) as Record<string, unknown> | undefined;
    const last_message: IConversationTurnCompletedEvent['last_message'] = rawLast
      ? {
          id: rawLast.id as string | undefined,
          type: rawLast.type as string | undefined,
          content: rawLast.content ?? null,
          status: rawLast.status as string | null | undefined,
          created_at: (rawLast.created_at ?? rawLast.createdAt ?? Date.now()) as number,
        }
      : {
          content: null,
          created_at: Date.now(),
        };
    const rawRuntime = (r.runtime ?? {}) as Record<string, unknown>;
    const runtime: IConversationTurnCompletedEvent['runtime'] = {
      state: (rawRuntime.state ?? 'idle') as IConversationTurnCompletedEvent['runtime']['state'],
      can_send_message: (rawRuntime.can_send_message ?? rawRuntime.canSendMessage ?? true) as boolean,
      has_task: (rawRuntime.has_task ?? rawRuntime.hasTask ?? false) as boolean,
      task_status: (rawRuntime.task_status ??
        rawRuntime.taskStatus) as IConversationTurnCompletedEvent['runtime']['task_status'],
      is_processing: (rawRuntime.is_processing ?? rawRuntime.isProcessing ?? false) as boolean,
      pending_confirmations: (rawRuntime.pending_confirmations ?? rawRuntime.pendingConfirmations ?? 0) as number,
      turn_id: (rawRuntime.turn_id ?? rawRuntime.turnId ?? null) as string | null,
      supports_midturn_delivery: (rawRuntime.supports_midturn_delivery ??
        rawRuntime.supportsMidturnDelivery ??
        false) as boolean,
    };
    const rawModel = (r.model ?? {}) as Record<string, unknown>;
    const model: IConversationTurnCompletedEvent['model'] = {
      platform: (rawModel.platform ?? '') as string,
      name: (rawModel.name ?? '') as string,
      use_model: (rawModel.use_model ?? rawModel.useModel ?? '') as string,
    };
    return {
      session_id: (r.session_id ?? r.sessionId ?? r.conversation_id ?? '') as string,
      turn_id: (r.turn_id ?? r.turnId ?? runtime.turn_id ?? '') as string,
      status: (r.status ?? 'finished') as IConversationTurnCompletedEvent['status'],
      state: (r.state ??
        (r.status === 'finished' ? 'ai_waiting_input' : 'unknown')) as IConversationTurnCompletedEvent['state'],
      detail: (r.detail ?? '') as string,
      can_send_message: (r.can_send_message ?? r.canSendMessage ?? r.status === 'finished') as boolean,
      runtime,
      workspace: (r.workspace ?? '') as string,
      model,
      last_message,
    };
  }),
  listChanged: wsEmitter<IConversationListChangedEvent>('conversation.listChanged'),
  // Uses httpRequest directly (instead of httpGet + withResponseMap) because the
  // response mapper needs `workspace` from params to build fullPath/relativePath,
  // and withResponseMap's map function does not receive the original params.
  getWorkspace: {
    provider: () => {},
    invoke: (async (p: { conversation_id: string; workspace: string; path: string; search?: string }) => {
      const rel = absoluteToRelativePath(p.path, p.workspace);
      const url = `/api/conversations/${p.conversation_id}/workspace?path=${encodeURIComponent(rel)}${p.search ? `&search=${encodeURIComponent(p.search)}` : ''}`;
      const raw = await httpRequest<Array<{ name: string; type: string }>>('GET', url);
      return fromBackendWorkspaceList(raw, p.workspace, rel);
    }) as (p: { conversation_id: string; workspace: string; path: string; search?: string }) => Promise<IDirOrFile[]>,
  },
  confirmation: {
    confirm: httpPost<
      void,
      { conversation_id: string; msg_id: string; data: unknown; call_id: string; always_allow?: boolean }
    >(
      (p) => `/api/conversations/${p.conversation_id}/confirmations/${encodeURIComponent(p.call_id)}/confirm`,
      (p) => ({ msg_id: p.msg_id, data: p.data, always_allow: p.always_allow ?? false })
    ),
    list: httpGet<IConfirmation<unknown>[], { conversation_id: string }>(
      (p) => `/api/conversations/${p.conversation_id}/confirmations`
    ),
    remove: wsEmitter<{ conversation_id: string; id: string }>('confirmation.remove'),
  },
  approval: {
    check: httpGet<{ approved: boolean }, { conversation_id: string; action: string; command_type?: string }>(
      (p) =>
        `/api/conversations/${p.conversation_id}/approvals/check?action=${encodeURIComponent(p.action)}${p.command_type ? `&command_type=${encodeURIComponent(p.command_type)}` : ''}`
    ),
  },
};

export const runtime = {
  statusChanged: wsEmitter<IRuntimeStatusEvent>('runtime.statusChanged'),
  localStatusChanged: bridge.buildEmitter<IRuntimeStatusEvent>('runtime.local-status-changed'),
};

// ---------------------------------------------------------------------------
// Project Explorer control plane — routed to /api/projects/* (HTTP; the data
// plane is the WS fs/* monitor). See explorer-stage3 HTTP contract.
// ---------------------------------------------------------------------------

export const project = {
  /** GET /api/projects/{id} → full project detail incl. all pe roots (entries). */
  get: httpGet<ProjectDetailDto, { project_id: string }>((p) => `/api/projects/${encodeURIComponent(p.project_id)}`),
  /**
   * POST /api/projects/{id}/folders → attach a folder, returns the single new (or,
   * for a subdir, the existing focused) entry. 409 `project_explorer_duplicate` /
   * `project_explorer_overlap` surface via BackendHttpError.code.
   */
  /**
   * POST /api/projects/{id}/resolve-ref → the strongest identity for a file.
   *
   * The explorer and a chat link describe the same file differently (`project` vs
   * `local`), so anything keyed on the ref — tab identity, change subscriptions —
   * would otherwise treat one file as two. This resolves a local path that lives
   * under one of the project's roots into its project form.
   *
   * Always answers with a usable ref: `project` and `upload` come back untouched,
   * and a path outside every root — or one that does not exist — is echoed back
   * rather than raising, so a caller mid-way through opening a missing file still
   * has something to render with. `upgraded` says whether it changed.
   *
   * The comparison stays server-side because case folding is a compile-time
   * platform decision; comparing path strings here would miss matches on macOS and
   * merge distinct files on Linux.
   */
  resolveRef: httpPost<{ file: ChatFileRef; upgraded: boolean }, { project_id: string; file: ChatFileRef }>(
    (p) => `/api/projects/${encodeURIComponent(p.project_id)}/resolve-ref`,
    (p) => ({ file: p.file })
  ),
  attachFolder: httpPost<ProjectEntryDto, { project_id: string } & AttachFolderRequest>(
    (p) => `/api/projects/${encodeURIComponent(p.project_id)}/folders`,
    (p) => (p.display_name ? { uri: p.uri, display_name: p.display_name } : { uri: p.uri })
  ),
  /** DELETE /api/projects/{id}/folders/{pe_id} → 204. Workspace entry is immutable (backend rejects). */
  removeFolder: httpDelete<void, { project_id: string; pe_id: string }>(
    (p) => `/api/projects/${encodeURIComponent(p.project_id)}/folders/${encodeURIComponent(p.pe_id)}`
  ),
};

// ---------------------------------------------------------------------------
// CDP status / config types (used by application, stays IPC)
// ---------------------------------------------------------------------------

export interface ICdpStatus {
  enabled: boolean;
  port: number | null;
  startupEnabled: boolean;
  configEnabled: boolean;
  isDevMode: boolean;
}

export interface ICdpConfig {
  enabled?: boolean;
  port?: number;
}

export type RuntimeStatusScopeKind = 'conversation' | 'mcp' | 'custom_agent';
export type RuntimeResourceKind = 'node' | 'acp_tool' | 'python';
export type RuntimeStatusPhase = 'waiting_for_lock' | 'downloading' | 'extracting' | 'validating' | 'ready' | 'failed';
export type RuntimeFailureKind =
  | 'timeout'
  | 'download_failed'
  | 'http_status'
  | 'checksum_mismatch'
  | 'validation_failed'
  | 'unsupported_platform'
  | 'bundled_resource_missing'
  | 'bundled_resource_invalid'
  | 'activation_io_failed'
  | 'unknown';

export interface IRuntimeStatusScope {
  kind: RuntimeStatusScopeKind;
  id: string;
}

export interface IRuntimeStatusEvent {
  resource: RuntimeResourceKind;
  resource_id?: string;
  scope: IRuntimeStatusScope;
  phase: RuntimeStatusPhase;
  failure_kind?: RuntimeFailureKind;
  message?: string;
  status_code?: number;
}

export type IManagedPythonBootstrapResult = {
  status: 'ready' | 'skipped' | 'failed';
  error?: string;
};

export type RuntimeDiagnosticKind = 'uv' | 'python' | 'managed-node-tool';
export type RuntimeDiagnosticStatus =
  | 'unknown'
  | 'checking'
  | 'installing'
  | 'ready'
  | 'missing'
  | 'broken'
  | 'unsupported'
  | 'skipped'
  | 'failed';

export type RuntimeDiagnosticItem = {
  args: string[];
  bootstrapEnabled?: boolean;
  command: string;
  durationMs?: number;
  error?: string;
  expectedPath?: string;
  guidance?: string;
  id: string;
  installable: boolean;
  installedVersion?: string;
  kind: RuntimeDiagnosticKind;
  label: string;
  lastCheckedAt?: number;
  lastInstalledAt?: number;
  latestVersion?: string;
  latestVersionError?: string;
  packageName?: string;
  packageSpec?: string;
  requiredVersion?: string;
  resolvedPath?: string;
  status: RuntimeDiagnosticStatus;
  updateAvailable?: boolean;
  versionOutput?: string;
};

export type RuntimeDiagnosticProbeRequest = {
  ids?: string[];
};

export type RuntimeDiagnosticInstallRequest = {
  ids: string[];
};

export type RuntimeDiagnosticBatchInstallResult = {
  failedIds: string[];
  items: RuntimeDiagnosticItem[];
};

export interface IStartOnBootStatus {
  supported: boolean;
  enabled: boolean;
  isPackaged: boolean;
  platform: string;
}

/** Hardware acceleration / GPU recovery status — see process/utils/gpuRecovery */
export type IGpuOverride = 'force-on' | 'force-off';

export interface IGpuStatus {
  /** User-set override; null means follow auto-recovery */
  userOverride: IGpuOverride | null;
  /** Whether auto-recovery has disabled hardware acceleration after repeated crashes */
  autoDisabled: boolean;
  crashCount: number;
  lastCrashAt: number | null;
}

export interface IAppRestartResult {
  restarted: boolean;
  manualRestartRequired: boolean;
  reason?: 'dev-mode';
}

export type IRendererLogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface IRendererLogEntry {
  level: IRendererLogLevel;
  tag: string;
  message: string;
  data?: unknown;
}

// ---------------------------------------------------------------------------
// Application — stays IPC (Electron-native)
// ---------------------------------------------------------------------------

export const application = {
  restart: bridge.buildProvider<IAppRestartResult, void>('restart-app'),
  openDevTools: bridge.buildProvider<boolean, void>('open-dev-tools'),
  isDevToolsOpened: bridge.buildProvider<boolean, void>('is-dev-tools-opened'),
  systemInfo: withResponseMap(
    httpGet<{ cache_dir: string; work_dir: string; log_dir: string; platform: string; arch: string }, void>(
      '/api/system/info'
    ),
    (raw) => ({
      cacheDir: raw.cache_dir,
      workDir: raw.work_dir,
      logDir: raw.log_dir,
      platform: raw.platform,
      arch: raw.arch,
    })
  ),
  getPath: bridge.buildProvider<string, { name: 'desktop' | 'home' | 'downloads' }>('app.get-path'),
  // Electron-local: copies cache dir + persists to ProcessEnv, paired with restart.
  // The backend reads AIONUI_*_DIR env vars on boot, so it does not own this config.
  updateSystemInfo: bridge.buildProvider<void, { cacheDir: string; workDir: string; logDir?: string }>(
    'update-system-info'
  ),
  getZoomFactor: bridge.buildProvider<number, void>('app.get-zoom-factor'),
  setZoomFactor: bridge.buildProvider<number, { factor: number }>('app.set-zoom-factor'),
  getCdpStatus: bridge.buildProvider<IBridgeResponse<ICdpStatus>, void>('app.get-cdp-status'),
  updateCdpConfig: bridge.buildProvider<IBridgeResponse<ICdpConfig>, Partial<ICdpConfig>>('app.update-cdp-config'),
  getBrowserMcpServer: desktopReadableProvider<
    IBridgeResponse<ISessionMcpServer | null> & { computerUseMcp?: ISessionMcpServer | null }
  >('app.get-browser-mcp-server', '/api/remote/browser-mcp'),
  browserOpenRequested: bridge.buildEmitter<BrowserOpenRequest>('app.browser-open-requested'),
  browserOpenResult: bridge.buildProvider<IBridgeResponse<void>, BrowserOpenFailure>('app.browser-open-result'),
  /**
   * 清空应用内浏览器的登录态与缓存（cookie / localStorage / 缓存）。
   * 登录态是全局共享的，所以这是唯一的"退出所有网站登录"入口。
   *
   * Clear the in-app browser's sign-in state and cache (cookies / localStorage /
   * caches). Sign-in state is globally shared, so this is the only way to sign out
   * of every site the agent or user logged into.
   */
  clearBrowserData: bridge.buildProvider<IBridgeResponse<void>, void>('app.clear-browser-data'),
  /**
   * 渲染进程把侧边浏览器 webview 的 webContents id 报给主进程，用于把单目标 CDP 通道
   * 附加到它。
   *
   * 为什么必须由渲染进程报：webview 的句柄只存在于渲染进程（webviewRef），主进程无法
   * 凭空知道哪个 webContents 是「侧边浏览器」。主进程会校验 getType() === 'webview'，
   * 所以即使这个通道被误用也无法拿主窗口去附加。
   *
   * The renderer reports the in-app browser webview's webContents id so the single-target
   * CDP bridge can attach to it. It must come from the renderer because the webview handle
   * only exists there (webviewRef); main cannot otherwise tell which WebContents is the
   * in-app browser. Main validates getType() === 'webview', so even a misused call cannot
   * attach to the main window.
   */
  reportBrowserWebContentsId: bridge.buildProvider<IBridgeResponse<void>, BrowserWebContentsReport>(
    'app.report-browser-webcontents-id'
  ),
  getStartOnBootStatus: bridge.buildProvider<IBridgeResponse<IStartOnBootStatus>, void>('app.get-start-on-boot-status'),
  setStartOnBoot: bridge.buildProvider<IBridgeResponse<IStartOnBootStatus>, { enabled: boolean }>(
    'app.set-start-on-boot'
  ),
  getGpuStatus: bridge.buildProvider<IBridgeResponse<IGpuStatus>, void>('app.get-gpu-status'),
  setGpuOverride: bridge.buildProvider<IBridgeResponse<IGpuStatus>, { override: IGpuOverride | null }>(
    'app.set-gpu-override'
  ),
  writeRendererLog: bridge.buildProvider<void, IRendererLogEntry>('app.write-renderer-log'),
  logStream: bridge.buildEmitter<{ level: 'log' | 'warn' | 'error'; tag: string; message: string; data?: unknown }>(
    'app.log-stream'
  ),
  devToolsStateChanged: bridge.buildEmitter<{ isOpen: boolean }>('app.devtools-state-changed'),
};

// ---------------------------------------------------------------------------
// hth desktop integration and approved paired-browser operations
// ---------------------------------------------------------------------------

const nativeAssistantSync = bridge.buildProvider<HTHSyncResult, HTHSyncAgentConfigsRequest>('hth.sync-agent-configs');
const nativeAssistantSyncProgress = bridge.buildEmitter<HTHSyncProgressEvent>('hth.sync-agent-configs.progress');
const remoteAssistantSyncListeners = new Set<(event: HTHSyncProgressEvent) => void>();

const nativeCheckin = bridge.buildProvider<HTHCheckinResult, void>('hth.checkin');
const nativeCodexContextWindow = bridge.buildProvider<number | null, { modelId: string }>('hth.codex-context-window');

export const hth = {
  notifications: {
    snapshot: bridge.buildProvider<HTHNotificationResult<HTHNotificationSnapshot>, void>('hth.notifications.snapshot'),
    refresh: bridge.buildProvider<HTHNotificationResult<HTHNotificationSnapshot>, void>('hth.notifications.refresh'),
    detail: bridge.buildProvider<HTHNotificationResult<HTHNotificationDetailView>, HTHNotificationRequest>(
      'hth.notifications.detail'
    ),
    markRead: bridge.buildProvider<HTHNotificationResult<HTHNotificationSnapshot>, HTHNotificationRequest>(
      'hth.notifications.mark-read'
    ),
    markAllRead: bridge.buildProvider<HTHNotificationResult<HTHNotificationSnapshot>, HTHNotificationMarkAllRequest>(
      'hth.notifications.mark-all-read'
    ),
    changed: bridge.buildEmitter<HTHNotificationChanged>('hth.notifications.changed'),
  },
  authStatus: desktopReadableProvider<HTHAuthStatus>('hth.auth-status', '/api/remote/account'),
  startLogin: bridge.buildProvider<HTHStartLoginResult, HTHStartLoginRequest>('hth.start-login'),
  openDefaultBrowserSettings: bridge.buildProvider<boolean, void>('hth.open-default-browser-settings'),
  exchangeLoginCode: bridge.buildProvider<HTHAuthStatus, HTHExchangeLoginCodeRequest>('hth.exchange-login-code'),
  logout: bridge.buildProvider<HTHAuthStatus, void>('hth.logout'),
  syncAgentConfigs: {
    ...nativeAssistantSync,
    async invoke(request: HTHSyncAgentConfigsRequest): Promise<HTHSyncResult> {
      if (getBaseUrl() !== '') return nativeAssistantSync.invoke(request);

      const syncId = request.syncId ?? uuid(36);
      const csrf = getRemoteCsrfToken();
      const response = await fetch('/api/remote/assistant-sync', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', ...(csrf ? { 'x-csrf-token': csrf } : {}) },
        body: JSON.stringify({ syncId, background: request.background === true }),
      });
      if (!response.ok || !response.body) {
        throw new Error(`Remote assistant synchronization failed (${response.status})`);
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        while (true) {
          // Stream chunks must be decoded in arrival order.
          // eslint-disable-next-line no-await-in-loop
          const { done, value } = await reader.read();
          buffer += decoder.decode(value, { stream: !done });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          if (done && buffer.trim()) lines.push(buffer);
          for (const line of lines) {
            if (!line.trim()) continue;
            const event = JSON.parse(line) as { type: string; data?: unknown };
            if (event?.type === 'result' && event.data) return event.data as HTHSyncResult;
            if (event?.type === 'error') throw new Error('Remote assistant synchronization failed');
            if (event?.type === 'progress' && event.data) {
              const progress = event.data as HTHSyncProgressEvent;
              if (progress.syncId === syncId) {
                for (const listener of remoteAssistantSyncListeners) listener(progress);
              }
            }
          }
          if (done) throw new Error('Remote assistant synchronization ended without a result');
        }
      } finally {
        await reader.cancel().catch((): void => undefined);
        reader.releaseLock();
      }
    },
  },
  checkAgentUpdates: desktopReadableProvider<HTHAssistantUpdate[]>(
    'hth.check-agent-updates',
    '/api/remote/assistant-updates'
  ),
  initialModelCatalog: desktopReadableProvider<HTHInitialModelCatalog | null>(
    'hth.initial-model-catalog',
    '/api/remote/model-catalog'
  ),
  runtimeModelChoices: desktopReadableProvider<HTHRuntimeModelChoices, HTHRuntimeModelChoicesRequest>(
    'hth.runtime-model-choices',
    (params) => `/api/remote/runtime-model-choices?assistant_id=${encodeURIComponent(params.assistant_id)}`
  ),
  codexContextWindow: {
    ...nativeCodexContextWindow,
    invoke: (request: { modelId: string }): Promise<number | null> =>
      isElectronRenderer() ? nativeCodexContextWindow.invoke(request) : Promise.resolve(null),
  },
  syncAgentConfigsProgress: {
    ...nativeAssistantSyncProgress,
    on(listener: (event: HTHSyncProgressEvent) => void): () => void {
      if (getBaseUrl() !== '') return nativeAssistantSyncProgress.on(listener);
      remoteAssistantSyncListeners.add(listener);
      return () => remoteAssistantSyncListeners.delete(listener);
    },
  },
  injectProjectConfig: bridge.buildProvider<HTHInjectProjectConfigResult, HTHInjectProjectConfigRequest>(
    'hth.inject-project-config'
  ),
  modelPricingDescriptions: desktopReadableProvider<
    HTHModelPricingDescriptionsResult,
    HTHModelPricingDescriptionsRequest
  >(
    'hth.model-pricing-descriptions',
    (params) => `/api/remote/model-pricing?model_ids=${encodeURIComponent(JSON.stringify(params.modelIds))}`
  ),
  quotaSummary: desktopReadableProvider<HTHQuotaSummary | null>('hth.quota-summary', '/api/remote/quota-summary'),
  refreshQuotaSummary: desktopReadableProvider<HTHQuotaSummary>(
    'hth.refresh-quota-summary',
    '/api/remote/quota-summary?refresh=true'
  ),
  checkinStatus: desktopReadableProvider<HTHCheckinStatus>('hth.checkin-status', '/api/remote/checkin-status'),
  checkin: {
    ...nativeCheckin,
    invoke: () =>
      getBaseUrl() === '' ? httpRequest<HTHCheckinResult>('POST', '/api/remote/checkin', {}) : nativeCheckin.invoke(),
  },
  uploadClientLogs: bridge.buildProvider<HTHUploadClientLogsResult, HTHUploadClientLogsRequest>(
    'hth.upload-client-logs'
  ),
};

// ---------------------------------------------------------------------------
// Update — stays IPC (Electron-native auto-updater)
// ---------------------------------------------------------------------------

export const update = {
  open: bridge.buildEmitter<{ source?: 'menu' | 'about' | 'tray' }>('update.open'),
  check: bridge.buildProvider<IBridgeResponse<UpdateCheckResult>, UpdateCheckRequest>('update.check'),
  consumeInstallerLastFailure: bridge.buildProvider<IBridgeResponse<InstallerLastFailureMarker | null>, void>(
    'update.installer-last-failure.consume'
  ),
  download: bridge.buildProvider<IBridgeResponse<UpdateDownloadResult>, UpdateDownloadRequest>('update.download'),
  cancelDownload: bridge.buildProvider<IBridgeResponse, UpdateDownloadCancelRequest>('update.download.cancel'),
  downloadProgress: bridge.buildEmitter<UpdateDownloadProgressEvent>('update.download.progress'),
};

export const autoUpdate = {
  check: bridge.buildProvider<
    IBridgeResponse<{ updateInfo?: { version: string; releaseDate?: string; releaseNotes?: string } }>,
    { includePrerelease?: boolean }
  >('auto-update.check'),
  restoreDownloaded: bridge.buildProvider<IBridgeResponse<AutoUpdateReadyResult>, void>(
    'auto-update.restore-downloaded'
  ),
  download: bridge.buildProvider<IBridgeResponse, void>('auto-update.download'),
  cancelDownload: bridge.buildProvider<IBridgeResponse, void>('auto-update.download.cancel'),
  quitAndInstall: bridge.buildProvider<void, void>('auto-update.quit-and-install'),
  status: bridge.buildEmitter<AutoUpdateStatus>('auto-update.status'),
};

// ---------------------------------------------------------------------------
// Dialog — native IPC picker on Electron, server-side picker on WebUI
// ---------------------------------------------------------------------------

export type ShowOpenOptions =
  | { defaultPath?: string; properties?: OpenDialogOptions['properties']; filters?: OpenDialogOptions['filters'] }
  | undefined;

export type ShowOpenHandler = (options: ShowOpenOptions) => Promise<string[] | undefined>;

/**
 * `show-open` is an Electron-only IPC channel: on WebUI the bridge speaks over a
 * WebSocket whose server side has no provider for it, so an invoke would hang
 * forever with no rejection — every directory/file picker silently does nothing.
 *
 * The renderer registers a server-side picker here during startup. Electron is
 * unaffected: `window.electronAPI` is present there, so the native dialog wins.
 */
let webShowOpenHandler: ShowOpenHandler | null = null;

export const registerWebShowOpenHandler = (handler: ShowOpenHandler | null): void => {
  webShowOpenHandler = handler;
};

const nativeShowOpen = bridge.buildProvider<string[] | undefined, ShowOpenOptions>('show-open');

/** Detect Electron at call time because this adapter is shared by Electron and WebUI renderers. */
const isElectronRenderer = (): boolean =>
  typeof window !== 'undefined' && Boolean((window as { electronAPI?: unknown }).electronAPI);

export const dialog = {
  showOpen: {
    provider: nativeShowOpen.provider,
    invoke: ((options?: ShowOpenOptions) => {
      if (!isElectronRenderer() && webShowOpenHandler) {
        return webShowOpenHandler(options);
      }
      return nativeShowOpen.invoke(options);
    }) as typeof nativeShowOpen.invoke,
  },
};

function desktopRemoteProvider<Data, Params = void>(key: string, path: string, method: 'GET' | 'POST' = 'GET') {
  const native = bridge.buildProvider<Data, Params>(key);
  return {
    ...native,
    invoke: ((params?: Params) => {
      if (typeof window === 'undefined' || isElectronRenderer()) {
        return (native.invoke as (params?: Params) => Promise<Data>)(params);
      }
      if (
        (path === '/api/remote/connectors/install' || path === '/api/remote/connectors/update-credentials') &&
        params &&
        typeof params === 'object' &&
        'credentials' in params &&
        params.credentials &&
        typeof params.credentials === 'object' &&
        Object.keys(params.credentials).length > 0
      ) {
        const protocol = window.location?.protocol;
        const hostname = window.location?.hostname;
        if (
          protocol !== 'https:' &&
          !(protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(hostname ?? ''))
        ) {
          return Promise.reject(new Error('Connector credentials require HTTPS or a loopback connection'));
        }
      }
      if (method === 'POST') return httpRequest<Data>('POST', path, params ?? {});
      const query = params === undefined ? '' : `?params=${encodeURIComponent(JSON.stringify(params))}`;
      return httpRequest<Data>('GET', `${path}${query}`);
    }) as typeof native.invoke,
  };
}

/** Electron and paired browsers share the desktop's marketplace service and installation queue. */
export const skillMarket = {
  capabilities: desktopRemoteProvider<SkillMarketResult<SkillMarketCapabilities>>(
    'skill-market.capabilities',
    '/api/remote/skill-market/capabilities'
  ),
  categories: desktopRemoteProvider<SkillMarketResult<SkillMarketCategory[]>>(
    'skill-market.categories',
    '/api/remote/skill-market/categories'
  ),
  list: desktopRemoteProvider<SkillMarketResult<SkillMarketPage>, SkillMarketQuery>(
    'skill-market.list',
    '/api/remote/skill-market/list'
  ),
  detail: desktopRemoteProvider<SkillMarketResult<SkillMarketDetail>, SkillMarketDetailRequest>(
    'skill-market.detail',
    '/api/remote/skill-market/detail'
  ),
  files: desktopRemoteProvider<SkillMarketResult<SkillMarketFile[]>, SkillMarketFilesRequest>(
    'skill-market.files',
    '/api/remote/skill-market/files'
  ),
  file: desktopRemoteProvider<SkillMarketResult<SkillMarketFileContent>, SkillMarketFileRequest>(
    'skill-market.file',
    '/api/remote/skill-market/file'
  ),
  download: desktopRemoteProvider<SkillMarketResult<SkillMarketDownload>, SkillMarketFilesRequest>(
    'skill-market.download',
    '/api/remote/skill-market/download'
  ),
  versions: desktopRemoteProvider<SkillMarketResult<SkillMarketVersion[]>, SkillMarketRef>(
    'skill-market.versions',
    '/api/remote/skill-market/versions'
  ),
  evaluation: desktopRemoteProvider<SkillMarketResult<SkillMarketEvaluation | null>, SkillMarketRef>(
    'skill-market.evaluation',
    '/api/remote/skill-market/evaluation'
  ),
  install: desktopRemoteProvider<SkillMarketResult<SkillMarketOperation>, SkillMarketInstallRequest>(
    'skill-market.install',
    '/api/remote/skill-market/install',
    'POST'
  ),
  status: desktopRemoteProvider<SkillMarketResult<SkillMarketOperation>, SkillMarketOperationRequest>(
    'skill-market.install-status',
    '/api/remote/skill-market/status'
  ),
  active: desktopRemoteProvider<SkillMarketResult<SkillMarketOperation[]>>(
    'skill-market.active-installations',
    '/api/remote/skill-market/active'
  ),
  recover: desktopRemoteProvider<SkillMarketResult<SkillMarketOperation>, SkillMarketOperationRequest>(
    'skill-market.recover-registration',
    '/api/remote/skill-market/recover',
    'POST'
  ),
  localMetadata: desktopReadableProvider<SkillMarketResult<Record<string, SkillDisplayMetadata>>>(
    'skill-market.local-metadata',
    '/api/remote/skill-display-metadata'
  ),
};

/** Coordinate desktop imports/deletes with market installs while retaining the WebUI HTTP API. */
export const skillMutations = {
  import: desktopRemoteProvider<SkillMutationResult<SkillImportResult>, { skill_path: string }>(
    'skills.mutate.import',
    '/api/remote/skill-market/import-local',
    'POST'
  ),
  delete: desktopRemoteProvider<SkillMutationResult<void>, { skill_name: string }>(
    'skills.mutate.delete',
    '/api/remote/skill-market/delete-local',
    'POST'
  ),
};

export const connectors = {
  bundleStatus: desktopRemoteProvider<ConnectorBundleStatus>(
    'connectors.bundle-status',
    '/api/remote/connectors/bundle-status'
  ),
  list: desktopRemoteProvider<ConnectorCatalogResponse>('connectors.list', '/api/remote/connectors/list'),
  get: desktopRemoteProvider<ConnectorDetail, { id: string }>('connectors.get', '/api/remote/connectors/get'),
  icon: desktopRemoteProvider<ConnectorIconResponse, { id: string }>('connectors.icon', '/api/remote/connectors/icon'),
  install: desktopRemoteProvider<ConnectorInstallResult, ConnectorInstallRequest>(
    'connectors.install',
    '/api/remote/connectors/install',
    'POST'
  ),
  credentialsSchema: desktopRemoteProvider<Record<string, unknown>, { id: string }>(
    'connectors.credentials-schema',
    '/api/remote/connectors/credentials-schema'
  ),
  updateCredentials: desktopRemoteProvider<ConnectorCredentialsUpdateResult, ConnectorCredentialsUpdateRequest>(
    'connectors.update-credentials',
    '/api/remote/connectors/update-credentials',
    'POST'
  ),
  uninstall: desktopRemoteProvider<ConnectorUninstallResult, { id: string }>(
    'connectors.uninstall',
    '/api/remote/connectors/uninstall',
    'POST'
  ),
  installed: desktopRemoteProvider<ConnectorInstalledItem[]>(
    'connectors.installed',
    '/api/remote/connectors/installed'
  ),
  checkUpdates: desktopRemoteProvider<ConnectorUpdateCheckResult>(
    'connectors.check-updates',
    '/api/remote/connectors/check-updates',
    'POST'
  ),
};

async function unwrapSkillMutation<T>(result: SkillMutationResult<T>, method: string, path: string): Promise<T> {
  if (result.success === true) return result.data;
  throw new BackendHttpError({
    method,
    path,
    status: result.error.status,
    body: { success: false, code: result.error.code, error: result.error.code, details: result.error.details },
  });
}

const importSkillHttp = httpPost<SkillImportResult, { skill_path: string }>('/api/skills/import');
const importSkillProvider = {
  ...importSkillHttp,
  invoke: async (params: { skill_path: string }): Promise<SkillImportResult> => {
    try {
      return await unwrapSkillMutation(await skillMutations.import.invoke(params), 'POST', '/api/skills/import');
    } catch (error) {
      if (
        isElectronRenderer() ||
        !isBackendHttpError(error) ||
        error.status !== 404 ||
        (error.code && error.code !== 'REMOTE_OPERATION_NOT_FOUND')
      )
        throw error;
      // Older or standalone Web hosts retain their existing Core import endpoint.
      return importSkillHttp.invoke(params);
    }
  },
};
/** Delete an installed skill and persist removal of its bindings without changing existing conversations. */
export async function deleteSkillAndDetachAssistants(
  skillName: string,
  request: <T>(method: 'GET' | 'PUT' | 'DELETE', path: string, body?: unknown) => Promise<T>
): Promise<void> {
  const catalog = await request<Assistant[]>('GET', '/api/assistants');
  const details = await Promise.all(
    catalog.map((assistant) => request<AssistantDetail>('GET', `/api/assistants/${encodeURIComponent(assistant.id)}`))
  );
  const affected = details.filter((detail) =>
    [
      ...(detail.capabilities.default_skill_ids ?? []),
      ...(detail.capabilities.custom_skill_names ?? []),
      ...(detail.defaults.skills.value ?? []),
      ...(detail.preferences.last_skill_ids ?? []),
    ].includes(skillName)
  );

  await request('DELETE', `/api/skills/${encodeURIComponent(skillName)}`);
  if (affected.length === 0) return;

  // Remembered selections have no update API, and built-in definitions are read-only.
  // Keep their removal durable across reinstalls and allow explicit attachment to clear it.
  await request(
    'PUT',
    '/api/settings/client',
    Object.fromEntries(affected.map((detail) => [detachedAssistantSkillSettingKey(detail.id, skillName), true]))
  );
  for (const detail of affected) {
    if (detail.source === 'builtin') continue;
    const configuredSkillIds = [
      ...(detail.capabilities.default_skill_ids ?? []),
      ...(detail.capabilities.custom_skill_names ?? []),
      ...(detail.defaults.skills.value ?? []),
    ];
    if (!configuredSkillIds.includes(skillName)) continue;

    await request('PUT', `/api/assistants/${encodeURIComponent(detail.id)}`, {
      enabled_skills: (detail.capabilities.default_skill_ids ?? []).filter((id) => id !== skillName),
      custom_skill_names: (detail.capabilities.custom_skill_names ?? []).filter((id) => id !== skillName),
      disabled_builtin_skills: detail.capabilities.default_disabled_builtin_skill_ids ?? [],
      recommended_prompts: detail.prompts.recommended ?? [],
      recommended_prompts_i18n: detail.prompts.recommended_i18n ?? {},
      defaults: {
        ...detail.defaults,
        skills: {
          ...detail.defaults.skills,
          value: (detail.defaults.skills.value ?? []).filter((id) => id !== skillName),
        },
      },
    });
  }
}

const deleteSkillHttp = httpDelete<void, { skill_name: string }>((p) => `/api/skills/${p.skill_name}`);
const deleteSkillProvider = {
  ...deleteSkillHttp,
  invoke: async (params: { skill_name: string }): Promise<void> => {
    try {
      return await unwrapSkillMutation(await skillMutations.delete.invoke(params), 'DELETE', '/api/skills');
    } catch (error) {
      if (
        isElectronRenderer() ||
        !isBackendHttpError(error) ||
        error.status !== 404 ||
        (error.code && error.code !== 'REMOTE_OPERATION_NOT_FOUND')
      )
        throw error;
      return deleteSkillAndDetachAssistants(params.skill_name, httpRequest);
    }
  },
};

const listAvailableSkillsProvider = {
  ...listAvailableSkillsHttp,
  invoke: async (): Promise<LocalSkillInfo[]> => {
    const skills = await listAvailableSkillsHttp.invoke();
    try {
      const result = await skillMarket.localMetadata.invoke();
      if (!result.success) return skills;
      return skills.map((skill) => {
        if (!Object.hasOwn(result.data, skill.name)) return skill;
        const metadata = result.data[skill.name];
        return { ...skill, displayName: metadata.displayName, iconUrl: metadata.iconUrl };
      });
    } catch {
      return skills;
    }
  },
};

// ---------------------------------------------------------------------------
// File System — routed to /api/fs/* and /api/skills/*
// ---------------------------------------------------------------------------

export type SkillFileNode = {
  name: string;
  relativePath: string;
  type: 'directory' | 'file';
  children?: SkillFileNode[];
};

// Keep both transports available: Electron owns dedicated skill-file IPC channels,
// while WebUI must use the backend's workspace-scoped filesystem endpoints.
const webListSkillFiles = httpPost<RawSkillFileNode[], { dir: string; root: string }>('/api/fs/dir');
const webReadSkillFile = httpPost<string | null, { path: string; workspace: string }>('/api/fs/read');
const nativeListSkillFiles = bridge.buildProvider<SkillFileNode[], { skill_location: string }>('skills.files.list');
const nativeReadSkillFile = bridge.buildProvider<string, { skill_location: string; relative_path: string }>(
  'skills.files.read'
);

/** Raw metadata as the backend serializes it (snake_case). */
type RawFileMetadata = {
  name: string;
  path: string;
  size: number;
  type: string;
  last_modified: number;
  is_directory?: boolean;
};

/** Map backend snake_case metadata to the camelCase {@link IFileMetadata}. */
function fromBackendFileMetadata(raw: RawFileMetadata): IFileMetadata {
  return {
    name: raw.name,
    path: raw.path,
    size: raw.size,
    type: raw.type,
    lastModified: raw.last_modified,
    isDirectory: raw.is_directory,
  };
}

export const fs = {
  getRoots: httpGet<{ platform: string; paths: string[] }, void>('/api/remote/filesystem-roots'),
  getFilesByDir: httpPost<Array<IDirOrFile>, { dir: string; root: string }>('/api/fs/dir'),
  // Reveal a project-scoped entry in the OS file manager (Finder/Explorer).
  // The backend resolves the pe-ref to an absolute path (resolve_reference) and
  // calls shell.showItemInFolder — the front end never builds the absolute path
  // (avoids the Windows verbatim `\\?\` pitfall). Electron-only at the call site.
  reveal: httpPost<void, { pe_id: string; relative_path: string }>('/api/fs/reveal'),
  // Copy a project-scoped entry's absolute device path to the OS clipboard, for
  // the Explorer "copy absolute path" action. Mirrors reveal: the backend resolves
  // the path AND writes the clipboard itself, returning void — the front end never
  // receives the absolute path. Electron desktop-only (a remote WebUI must not use
  // it). Errors come back as codes only, never a message containing a path.
  copyAbsolutePath: httpPost<void, { pe_id: string; relative_path: string }>('/api/fs/copy-absolute-path'),
  // Open a file in the OS default application, addressed by ChatFileRef so it
  // works for all three ref kinds (project / local / upload). The backend
  // resolves the ref and shells out; the front end never receives an absolute
  // path — errors come back as codes only (FILE_NOT_FOUND / REVEAL_FAILED /
  // INTERNAL_ERROR), never a message containing a path. This is the escape hatch
  // for tabs that cannot be previewed (oversized, unsupported), including
  // explorer-opened files that deliberately carry no file_path.
  openSystem: httpPost<void, { file: ChatFileRef }>('/api/fs/open-system'),
  listWorkspaceFiles: withResponseMap(
    httpPost<Array<RawWorkspaceFlatFile>, { root: string }>('/api/fs/list'),
    fromBackendWorkspaceFlatFiles
  ),
  getImageBase64: httpPost<string | null, { path: string; workspace?: string }>('/api/fs/image-base64'),
  fetchRemoteImage: httpPost<string, { url: string }>('/api/fs/fetch-remote-image'),
  readFile: httpPost<string | null, { path: string; workspace?: string }>('/api/fs/read'),
  writeFile: httpPost<boolean, { path: string; data: string; workspace?: string }>('/api/fs/write'),
  getFileMetadata: httpPost<IFileMetadata, { path: string; workspace?: string }>('/api/fs/metadata'),
  // ── ChatFileRef content endpoints (PR-2: preview I/O by ref identity) ──────
  // Read a file addressed by ChatFileRef; `encoding` selects text (utf8) vs image
  // data URL (dataurl) vs raw base64. Backend: POST /api/fs/content → String.
  readContent: httpPost<string, { file: ChatFileRef; encoding: ContentEncoding }>('/api/fs/content'),
  // Write a file addressed by ChatFileRef. Optimistic concurrency: when `ifMatch`
  // (last-known mtime ms) is set it travels as the `If-Match` header, and a stale
  // value yields 409 Conflict (surfaced as BackendHttpError.status). PUT /api/fs/content.
  writeContent: httpPut<boolean, { file: ChatFileRef; data: string; ifMatch?: number }>(
    '/api/fs/content',
    ({ file, data }) => ({ file, data }),
    ({ ifMatch }) => (ifMatch != null ? { 'If-Match': String(ifMatch) } : undefined)
  ),
  // Metadata for a ChatFileRef-addressed file; backend snake_case is mapped to the
  // camelCase IFileMetadata the preview layer reads. POST /api/fs/content/metadata.
  getContentMetadata: withResponseMap(
    httpPost<RawFileMetadata, { file: ChatFileRef }>('/api/fs/content/metadata'),
    fromBackendFileMetadata
  ),
  // Import OS files into a project entry's directory (A-paste). `target` is the
  // drop-target pe + relative dir ('' = its root). Name conflicts are reported in
  // `failed_files` (not overwritten); directories are rejected there this round.
  copyFilesToProject: httpPost<
    { copied_files: string[]; failed_files: Array<{ path: string; reason: string }> },
    { file_paths: string[]; target: { pe_id: string; relative_path: string }; source_root?: string }
  >('/api/fs/copy'),
  readBuiltinRule: httpPost<string, { file_name: string }>('/api/skills/builtin-rule'),
  readBuiltinSkill: httpPost<string, { file_name: string }>('/api/skills/builtin-skill'),
  readAssistantRule: httpPost<string, { assistant_id: string; locale?: string }>('/api/skills/assistant-rule/read'),
  writeAssistantRule: httpPost<boolean, { assistant_id: string; content: string; locale?: string }>(
    '/api/skills/assistant-rule/write'
  ),
  deleteAssistantRule: httpDelete<boolean, { assistant_id: string }>(
    (p) => `/api/skills/assistant-rule/${p.assistant_id}`
  ),
  listAvailableSkills: listAvailableSkillsProvider,
  materializeSkillsForAgent: httpPost<
    { skills: Array<{ name: string; source_path: string }> },
    { conversation_id: string; skills: string[] }
  >('/api/skills/materialize-for-agent'),
  readSkillInfo: httpPost<{ name: string; description: string }, { skill_path: string }>('/api/skills/info'),
  importSkill: importSkillProvider,
  scanForSkills: httpPost<Array<{ name: string; description: string; path: string }>, { folder_path: string }>(
    '/api/skills/scan'
  ),
  detectCommonSkillPaths: httpGet<Array<{ name: string; path: string }>, void>('/api/skills/detect-paths'),
  detectAndCountExternalSkills: httpGet<
    Array<{
      name: string;
      path: string;
      source: string;
      skills: Array<{ name: string; description: string; path: string }>;
    }>,
    void
  >('/api/skills/detect-external'),
  importSkills: importSkillProvider,
  listSkillImportHistory: httpGet<
    Array<{
      id: string;
      operation_id: string;
      source_label: string;
      source_path?: string;
      source_name: string;
      skill_id?: string;
      skill_name?: string;
      status: string;
      error_code?: string;
      error_path?: string;
      actual_bytes?: number;
      limit_bytes?: number;
      line?: number;
      column?: number;
      created_at: number;
    }>,
    void
  >('/api/skills/import-history'),
  getSkillImportLimits: httpGet<{ max_file_bytes: number; max_total_bytes: number }, void>('/api/skills/import-limits'),
  deleteSkill: deleteSkillProvider,
  getSkillPaths: httpGet<{ user_skills_dir: string; builtin_skills_dir: string }, void>('/api/skills/paths'),
  getCustomExternalPaths: httpGet<Array<{ name: string; path: string }>, void>('/api/skills/external-paths'),
  addCustomExternalPath: httpPost<void, { name: string; path: string }>('/api/skills/external-paths'),
  removeCustomExternalPath: httpDelete<void, { path: string }>(
    (p) => `/api/skills/external-paths?path=${encodeURIComponent(p.path)}`
  ),
  enableSkillsMarket: httpPost<void, void>('/api/skills/market/enable'),
  disableSkillsMarket: httpPost<void, void>('/api/skills/market/disable'),
  listSkillFiles: {
    provider: nativeListSkillFiles.provider,
    invoke: async ({ skill_location }: { skill_location: string }) => {
      if (isElectronRenderer()) return nativeListSkillFiles.invoke({ skill_location });

      // The generic WebUI directory endpoint returns backend-shaped nodes, so
      // normalize them to the same contract consumed from native IPC.
      const root = resolveWebSkillRoot(skill_location);
      const nodes = await webListSkillFiles.invoke({ dir: root, root });
      return fromBackendSkillFileNodes(nodes);
    },
  },
  readSkillFile: {
    provider: nativeReadSkillFile.provider,
    invoke: async ({ skill_location, relative_path }: { skill_location: string; relative_path: string }) => {
      if (isElectronRenderer()) return nativeReadSkillFile.invoke({ skill_location, relative_path });
      const content = await webReadSkillFile.invoke(resolveWebSkillFile(skill_location, relative_path));
      if (content === null) throw new Error('Skill file could not be read');
      return content;
    },
  },
};

// ---------------------------------------------------------------------------
// File Watch — routed to /api/fs/watch/*
// ---------------------------------------------------------------------------

// Note for whoever next compares a watch event's path against a local one: the
// workspace Office watch removed here carried the repo's only macOS
// `/private/var` → `/var` (and `/private/tmp` → `/tmp`) normalizer. macOS reports
// watch events under the `/private` symlink while a workspace path usually is not,
// so a naive string comparison silently never matches on that platform. The fold
// survives as `normalizeWatchPath` in `renderer/utils/workspace/workspace.ts` —
// use it on both sides of the comparison.

// File streaming updates (real-time content push when agent writes)
export const fileStream = {
  contentUpdate: wsEmitter<{
    file_path: string;
    content: string;
    workspace: string;
    relative_path: string;
    operation: 'write' | 'delete';
  }>('fileStream.contentUpdate'),
};

// ---------------------------------------------------------------------------
// Google Auth — stubbed (Electron-native OAuth flow)
// ---------------------------------------------------------------------------

export const googleAuth = {
  status: stubProvider<IBridgeResponse<{ account: string }>, { proxy?: string }>('googleAuth.status', {
    success: false,
    msg: 'Google Auth not available in backend mode',
  }),
};

// ---------------------------------------------------------------------------
// Google subscription status (Google OAuth provider path, used by aionrs)
// ---------------------------------------------------------------------------

export const google = {
  subscriptionStatus: httpGet<
    { isSubscriber: boolean; tier?: string; lastChecked: number; message?: string },
    { proxy?: string }
  >('/api/google/subscription-status'),
};

// ---------------------------------------------------------------------------
// Bedrock connection test
// ---------------------------------------------------------------------------

export const bedrock = {
  testConnection: httpPost<
    { msg?: string },
    {
      bedrock_config: {
        auth_method: 'accessKey' | 'profile';
        region: string;
        access_key_id?: string;
        secret_access_key?: string;
        profile?: string;
      };
    }
  >('/api/bedrock/test-connection'),
};

// ---------------------------------------------------------------------------
// Mode (Provider management) — routed to /api/providers/*
// ---------------------------------------------------------------------------

export const mode = {
  listProviders: httpGet<IProvider[], void>('/api/providers'),
  createProvider: httpPost<IProvider, CreateProviderRequest>('/api/providers'),
  updateProvider: httpPut<IProvider, { id: string } & UpdateProviderRequest>(
    (p) => `/api/providers/${p.id}`,
    (p) => {
      const { id: _id, ...body } = p;
      return body;
    }
  ),
  deleteProvider: httpDelete<void, { id: string }>((p) => `/api/providers/${p.id}`),
  fetchProviderModels: httpPost<FetchModelsResponse, { id: string; try_fix?: boolean }>(
    (p) => `/api/providers/${p.id}/models`,
    (p) => ({ try_fix: p.try_fix })
  ),
  /**
   * Pre-create form preview — anonymous fetch-models (T1b).
   * Takes credentials in the body, no provider row required. Used by
   * AddPlatformModal / EditModeModal / ApiKeyEditorModal while the
   * dropdown is still being populated.
   */
  fetchModelList: httpPost<FetchModelsResponse, FetchModelsAnonymousRequest>('/api/providers/fetch-models'),
  detectProtocol: httpPost<ProtocolDetectionResponse, ProtocolDetectionRequest>('/api/providers/detect-protocol'),
};

// ---------------------------------------------------------------------------
// ACP Conversation — routed to /api/agents/* + conversation routes
// ---------------------------------------------------------------------------

export const acpConversation = {
  sendMessage: conversation.sendMessage,
  responseStream: conversation.responseStream,
  /** Management view used by Agent settings. */
  getManagedAgents: httpGet<import('@/renderer/utils/model/agentTypes').ManagedAgent[], void>('/api/agents/management'),
  getAgentOverrides: httpGet<
    { command_override?: string; env_override: { name: string; value: string }[] },
    { id: string }
  >((p) => `/api/agents/${encodeURIComponent(p.id)}/overrides`),
  setAgentOverrides: httpPut<
    import('@/renderer/utils/model/agentTypes').ManagedAgent,
    { id: string; command_override?: string | null; env_override?: { name: string; value: string }[] }
  >(
    (p) => `/api/agents/${encodeURIComponent(p.id)}/overrides`,
    (p) => ({ command_override: p.command_override, env_override: p.env_override })
  ),
  refreshCustomAgents: httpPost<void, void>('/api/agents/refresh'),
  testCustomAgent: httpPost<
    { step: 'success' } | { step: 'fail_cli'; error: string } | { step: 'fail_acp'; error: string },
    { command: string; acp_args?: string[]; env?: Record<string, string>; runtime_scope_id?: string }
  >('/api/agents/custom/try-connect'),
  createCustomAgent: httpPost<
    AgentMetadata,
    {
      name: string;
      command: string;
      icon?: string;
      args?: string[];
      env?: Array<{ name: string; value: string; description?: string }>;
      advanced?: {
        yolo_id?: string;
        native_skills_dirs?: string[];
        behavior_policy?: { supports_side_question?: boolean };
        description?: string;
      };
    }
  >('/api/agents/custom'),
  updateCustomAgent: httpPut<
    AgentMetadata,
    {
      id: string;
      name: string;
      command: string;
      icon?: string;
      args?: string[];
      env?: Array<{ name: string; value: string; description?: string }>;
      advanced?: {
        yolo_id?: string;
        native_skills_dirs?: string[];
        behavior_policy?: { supports_side_question?: boolean };
        description?: string;
      };
    }
  >(
    (p) => `/api/agents/custom/${p.id}`,
    (p) => {
      const { id: _id, ...rest } = p;
      return rest;
    }
  ),
  deleteCustomAgent: httpDelete<{ deleted: boolean }, { id: string }>((p) => `/api/agents/custom/${p.id}`),
  setAgentEnabled: httpPatch<AgentMetadata, { id: string; enabled: boolean }>(
    (p) => `/api/agents/${p.id}/enabled`,
    (p) => ({ enabled: p.enabled })
  ),
  checkManagedAgentHealthById: httpPost<import('@/renderer/utils/model/agentTypes').ManagedAgent, { id: string }>(
    (p) => `/api/agents/${p.id}/health-check`,
    () => undefined
  ),
  managedAgentHealthChanged: bridge.buildEmitter<{ id?: string; status?: string }>('agents.managed-health-changed'),
  checkProviderHealth: httpPost<ProviderHealthCheckResponse, ProviderHealthCheckRequest>(
    '/api/agents/provider-health-check'
  ),
  setConfigOption: httpPut<SetConfigOptionResponse, { conversation_id: string; option_id: string; value: string }>(
    (p) => `/api/conversations/${p.conversation_id}/config-options/${encodeURIComponent(p.option_id)}`,
    (p): SetConfigOptionRequest => ({ value: p.value })
  ),
};

// ---------------------------------------------------------------------------
// MCP Service — routed to /api/mcp/*
// ---------------------------------------------------------------------------

export const mcpService = {
  listServers: httpGet<IMcpServer[], void>('/api/mcp/servers'),
  createServer: httpPost<
    IMcpServer,
    Pick<IMcpServer, 'name' | 'description' | 'transport' | 'original_json' | 'builtin'>
  >('/api/mcp/servers'),
  importServers: httpPost<
    IMcpServer[],
    { servers: Array<Pick<IMcpServer, 'name' | 'description' | 'transport' | 'original_json' | 'builtin'>> }
  >('/api/mcp/servers/import'),
  updateServer: httpPut<
    IMcpServer,
    {
      id: string;
      data: Partial<Pick<IMcpServer, 'name' | 'description' | 'transport' | 'original_json' | 'builtin'>>;
    }
  >(
    (p) => `/api/mcp/servers/${p.id}`,
    (p) => p.data
  ),
  deleteServer: httpDelete<void, { id: string }>((p) => `/api/mcp/servers/${p.id}`),
  toggleServer: httpPost<IMcpServer, { id: string }>(
    (p) => `/api/mcp/servers/${p.id}/toggle`,
    () => undefined
  ),
  batchImportServers: httpPost<
    IMcpServer[],
    { servers: Array<Partial<IMcpServer> & Pick<IMcpServer, 'name' | 'transport'>> }
  >('/api/mcp/servers/import'),
  getAgentMcpConfigs: httpGet<
    Array<{
      source: string;
      servers: Array<
        IMcpServer & {
          importable: boolean;
          import_skip_reason?: string;
        }
      >;
    }>,
    void
  >('/api/mcp/agent-configs'),
  testMcpConnection: httpPost<
    {
      success: boolean;
      tools?: Array<{
        name: string;
        description?: string;
        input_schema?: unknown;
        _meta?: Record<string, unknown>;
      }>;
      error?: string;
      code?: string;
      details?: unknown;
      needsAuth?: boolean;
      needs_auth?: boolean;
      authMethod?: 'oauth' | 'basic';
      auth_method?: 'oauth' | 'basic';
      wwwAuthenticate?: string;
      www_authenticate?: string;
    },
    IMcpServer & { runtime_scope_id?: string }
  >('/api/mcp/test-connection'),
  checkOAuthStatus: httpPost<{ authenticated: boolean }, { server_url: string }>('/api/mcp/oauth/check-status'),
  loginMcpOAuth: httpPost<{ success: boolean; error?: string }, { server_url: string }>('/api/mcp/oauth/login'),
  logoutMcpOAuth: httpPost<void, { server_url: string }>('/api/mcp/oauth/logout'),
  getAuthenticatedServers: httpGet<string[], void>('/api/mcp/oauth/authenticated'),
};

export const openclawConversation = {
  sendMessage: conversation.sendMessage,
  responseStream: conversation.responseStream,
  getRuntime: httpGet<
    {
      conversation_id: string;
      runtime: {
        workspace?: string;
        backend?: string;
        agent_name?: string;
        cli_path?: string;
        model?: string;
        session_key?: string | null;
        is_connected?: boolean;
        has_active_session?: boolean;
        identity_hash?: string | null;
      };
      expected?: {
        expected_workspace?: string;
        expected_backend?: string;
        expected_agent_name?: string;
        expected_cli_path?: string;
        expected_model?: string;
        expected_identity_hash?: string | null;
        switched_at?: number;
      };
    },
    { conversation_id: string }
  >((p) => `/api/conversations/${p.conversation_id}/openclaw/runtime`),
};

// ---------------------------------------------------------------------------
// Remote Agent — routed to /api/remote-agents/*
// ---------------------------------------------------------------------------

export const remoteAgent = {
  list: httpGet<import('@/common/types/agent/remoteAgentTypes').RemoteAgentConfig[], void>('/api/remote-agents'),
  get: httpGet<import('@/common/types/agent/remoteAgentTypes').RemoteAgentConfig | null, { id: string }>(
    (p) => `/api/remote-agents/${p.id}`
  ),
  create: httpPost<
    import('@/common/types/agent/remoteAgentTypes').RemoteAgentConfig,
    import('@/common/types/agent/remoteAgentTypes').RemoteAgentInput
  >('/api/remote-agents'),
  update: httpPut<
    boolean,
    { id: string; updates: Partial<import('@/common/types/agent/remoteAgentTypes').RemoteAgentInput> }
  >(
    (p) => `/api/remote-agents/${p.id}`,
    (p) => p.updates
  ),
  delete: httpDelete<boolean, { id: string }>((p) => `/api/remote-agents/${p.id}`),
  testConnection: httpPost<
    { success: boolean; error?: string },
    { url: string; auth_type: string; auth_token?: string; allow_insecure?: boolean }
  >('/api/remote-agents/test-connection'),
  handshake: httpPost<{ status: 'ok' | 'pending_approval' | 'error'; error?: string }, { id: string }>(
    (p) => `/api/remote-agents/${p.id}/handshake`
  ),
};

// ---------------------------------------------------------------------------
// Database — routed to conversation/message endpoints
// ---------------------------------------------------------------------------

export type PaginatedResult<T> = {
  items: T[];
  total: number;
  has_more: boolean;
};

export type MessageCursorPage<T> = {
  items: T[];
  oldest_cursor: string | null;
  newest_cursor: string | null;
  has_more_before: boolean;
  has_more_after: boolean;
};

export type GetConversationMessagesParams = {
  conversation_id: string;
  limit?: number;
  before?: string;
  after?: string;
  anchor_message_id?: string;
  content_mode?: 'compact' | 'full';
};

export const database = {
  getConversationMessages: httpGet<
    MessageCursorPage<import('@/common/chat/chatLib').TMessage>,
    GetConversationMessagesParams
  >((p) => {
    const params = new URLSearchParams();
    if (p.limit !== undefined) params.set('limit', String(p.limit));
    if (p.before) params.set('before', p.before);
    if (p.after) params.set('after', p.after);
    if (p.anchor_message_id) params.set('anchor_message_id', p.anchor_message_id);
    if (p.content_mode) params.set('content_mode', p.content_mode);
    const qs = params.toString();
    return `/api/conversations/${p.conversation_id}/messages${qs ? `?${qs}` : ''}`;
  }),
  getConversationMessage: httpGet<
    import('@/common/chat/chatLib').TMessage,
    { conversation_id: string; message_id: string }
  >((p) => `/api/conversations/${p.conversation_id}/messages/${encodeURIComponent(p.message_id)}`),
  /**
   * Newest message of one type, or null. Serves the plan bar: `upsert_message`
   * does not refresh `created_at`, so a plan row stays anchored at the start of
   * its turn and a busy turn buries it outside the paginated load.
   */
  getLatestConversationMessageOfType: httpGet<
    import('@/common/chat/chatLib').TMessage | null,
    { conversation_id: string; type: string }
  >((p) => `/api/conversations/${p.conversation_id}/messages/latest?type=${encodeURIComponent(p.type)}`),
  getUserConversations: withResponseMap(
    httpGet<PaginatedResult<import('@/common/config/storage').TChatConversation>, { cursor?: string; limit?: number }>(
      (p) => {
        const params = new URLSearchParams();
        if (p.cursor) params.set('cursor', p.cursor);
        if (p.limit) params.set('limit', String(p.limit));
        const qs = params.toString();
        return `/api/conversations${qs ? `?${qs}` : ''}`;
      }
    ),
    fromApiPaginatedConversations
  ),
  searchConversationMessages: withResponseMap(
    httpGet<PaginatedResult<ApiMessageSearchItem>, { keyword: string; page?: number; page_size?: number }>(
      (p) =>
        `/api/messages/search?keyword=${encodeURIComponent(p.keyword)}&page=${p.page ?? 1}&page_size=${p.page_size ?? 50}`
    ),
    fromApiSearchResult
  ),
};

// Preview panel
export const preview = {
  open: wsEmitter<{
    content: string;
    content_type: import('../types/office/preview').PreviewContentType;
    metadata?: {
      title?: string;
      file_name?: string;
    };
  }>('preview.open'),
};

// ---------------------------------------------------------------------------
// Document conversion
// ---------------------------------------------------------------------------

export const document = {
  convert: httpPost<
    import('../types/office/conversion').DocumentConversionResponse,
    import('../types/office/conversion').DocumentConversionRequest
  >('/api/document/convert'),
};

// ---------------------------------------------------------------------------
// Office Previews — routed to /api/*-preview/*
// ---------------------------------------------------------------------------

// Office watch bridges. start/stop additively carry a `file` (ChatFileRef) the
// backend prefers over `file_path` (resolves pe→path server-side, keeps the same
// watch session key for stop). `file_path` is still sent (required by the DTO;
// '' when only a ref is available) and used as the legacy fallback.
type OfficeStartParams = { file_path?: string; workspace?: string; file?: ChatFileRef };
type OfficeStopParams = { file_path?: string; file?: ChatFileRef };
const officeStartBody = (p: OfficeStartParams) => ({
  file_path: p.file_path ?? '',
  workspace: p.workspace,
  file: p.file,
});
const officeStopBody = (p: OfficeStopParams) => ({ file_path: p.file_path ?? '', file: p.file });

export const pptPreview = {
  start: httpPost<{ url: string; error?: string }, OfficeStartParams>('/api/ppt-preview/start', officeStartBody),
  stop: httpPost<void, OfficeStopParams>('/api/ppt-preview/stop', officeStopBody),
  status: wsEmitter<{ state: 'starting' | 'installing' | 'ready' | 'error'; message?: string }>('ppt-preview.status'),
};

export const wordPreview = {
  start: httpPost<{ url: string; error?: string }, OfficeStartParams>('/api/word-preview/start', officeStartBody),
  stop: httpPost<void, OfficeStopParams>('/api/word-preview/stop', officeStopBody),
  status: wsEmitter<{ state: 'starting' | 'installing' | 'ready' | 'error'; message?: string }>('word-preview.status'),
};

export const excelPreview = {
  start: httpPost<{ url: string; error?: string }, OfficeStartParams>('/api/excel-preview/start', officeStartBody),
  stop: httpPost<void, OfficeStopParams>('/api/excel-preview/stop', officeStopBody),
  status: wsEmitter<{ state: 'starting' | 'installing' | 'ready' | 'error'; message?: string }>('excel-preview.status'),
};

// ---------------------------------------------------------------------------
// Deep Link — stays IPC (Electron protocol handler)
// ---------------------------------------------------------------------------

export const deepLink = {
  received: bridge.buildEmitter<{
    action: string;
    params: Record<string, string>;
  }>('deep-link.received'),
};

// ---------------------------------------------------------------------------
// Window Controls — stays IPC (Electron-native)
// ---------------------------------------------------------------------------

export const windowControls = {
  minimize: bridge.buildProvider<void, void>('window-controls:minimize'),
  maximize: bridge.buildProvider<void, void>('window-controls:maximize'),
  unmaximize: bridge.buildProvider<void, void>('window-controls:unmaximize'),
  close: bridge.buildProvider<void, void>('window-controls:close'),
  isMaximized: bridge.buildProvider<boolean, void>('window-controls:is-maximized'),
  maximizedChanged: bridge.buildEmitter<{ is_maximized: boolean }>('window-controls:maximized-changed'),
};

// ---------------------------------------------------------------------------
// Theme — stays IPC (main process owns the resolved-theme cache)
// ---------------------------------------------------------------------------

export const theme = {
  // main → all renderers: the resolved active theme changed
  changed: bridge.buildEmitter<Theme>('theme:changed'),
  // renderer → main: publish a newly resolved theme (main caches + re-emits `changed`)
  setActive: bridge.buildProvider<void, Theme>('theme:set-active'),
  // any window → main: pull the currently cached resolved theme on load (null if none yet)
  requestCurrent: bridge.buildProvider<Theme | null, void>('theme:request-current'),
};

// ---------------------------------------------------------------------------
// System Settings — routed to /api/settings/* unless they need Electron-native side effects.
// ---------------------------------------------------------------------------

export const systemSettings = {
  getCloseToTray: bridge.buildProvider<boolean, void>('system-settings:get-close-to-tray'),
  setCloseToTray: bridge.buildProvider<void, { enabled: boolean }>('system-settings:set-close-to-tray'),
  getNotificationEnabled: httpGetClientSetting<boolean>('notificationEnabled'),
  setNotificationEnabled: httpPut<void, { enabled: boolean }>('/api/settings/client', (p) => ({
    notificationEnabled: p.enabled,
  })),
  getCronNotificationEnabled: httpGetClientSetting<boolean>('cronNotificationEnabled'),
  setCronNotificationEnabled: httpPut<void, { enabled: boolean }>('/api/settings/client', (p) => ({
    cronNotificationEnabled: p.enabled,
  })),
  getKeepAwake: httpGetClientSetting<boolean>('keepAwake'),
  setKeepAwake: httpPut<void, { enabled: boolean }>('/api/settings/client', (p) => ({ keepAwake: p.enabled })),
  changeLanguage: httpPatch<void, { language: string }>('/api/settings', (p) => ({ language: p.language })),
  // Cross-session messaging master switch. NOTE the channel differs from the
  // sibling switches above: this one is a TYPED COLUMN on `system_settings`
  // (migration 040), so it goes through `/api/settings`, not the
  // `/api/settings/client` KV. `changeLanguage` right above is the precedent.
  getCrossSessionMessageEnabled: httpGet<{ cross_session_message_enabled: boolean }, void>('/api/settings'),
  setCrossSessionMessageEnabled: httpPatch<void, { enabled: boolean }>('/api/settings', (p) => ({
    cross_session_message_enabled: p.enabled,
  })),
  languageChanged: wsEmitter<{ language: string }>('system-settings:language-changed'),
  getSaveUploadToWorkspace: httpGetClientSetting<boolean>('saveUploadToWorkspace'),
  setSaveUploadToWorkspace: httpPut<void, { enabled: boolean }>('/api/settings/client', (p) => ({
    saveUploadToWorkspace: p.enabled,
  })),
  getPetEnabled: bridge.buildProvider<boolean, void>('system-settings:get-pet-enabled'),
  setPetEnabled: bridge.buildProvider<void, { enabled: boolean }>('system-settings:set-pet-enabled'),
  getPetSize: bridge.buildProvider<number, void>('system-settings:get-pet-size'),
  setPetSize: bridge.buildProvider<void, { size: number }>('system-settings:set-pet-size'),
  getPetDnd: bridge.buildProvider<boolean, void>('system-settings:get-pet-dnd'),
  setPetDnd: bridge.buildProvider<void, { dnd: boolean }>('system-settings:set-pet-dnd'),
  getPetConfirmEnabled: bridge.buildProvider<boolean, void>('system-settings:get-pet-confirm-enabled'),
  setPetConfirmEnabled: bridge.buildProvider<void, { enabled: boolean }>('system-settings:set-pet-confirm-enabled'),
  isManagedEnvironmentReady: desktopReadableProvider<boolean>(
    'system-settings:is-managed-environment-ready',
    '/api/remote/environment-status'
  ),
  retryManagedPythonRuntime: bridge.buildProvider<IManagedPythonBootstrapResult, void>(
    'system-settings:retry-managed-python-runtime'
  ),
  getManagedPythonRuntimeStatus: bridge.buildProvider<IRuntimeStatusEvent | null, void>(
    'system-settings:get-managed-python-runtime-status'
  ),
  runtimeDiagnosticsList: bridge.buildProvider<RuntimeDiagnosticItem[], void>(
    'system-settings:runtime-diagnostics-list'
  ),
  runtimeDiagnosticsProbe: bridge.buildProvider<RuntimeDiagnosticItem[], RuntimeDiagnosticProbeRequest>(
    'system-settings:runtime-diagnostics-probe'
  ),
  runtimeDiagnosticsInstall: bridge.buildProvider<RuntimeDiagnosticBatchInstallResult, RuntimeDiagnosticInstallRequest>(
    'system-settings:runtime-diagnostics-install'
  ),
  runtimeDiagnosticsSetBootstrap: bridge.buildProvider<RuntimeDiagnosticItem | null, { id: string; enabled: boolean }>(
    'system-settings:runtime-diagnostics-set-bootstrap'
  ),
  runtimeDiagnosticsStatusChanged: bridge.buildEmitter<RuntimeDiagnosticItem>(
    'system-settings:runtime-diagnostics-status-changed'
  ),
  ensureNodeRuntime: httpPost<{ ready: boolean }, { scope: IRuntimeStatusScope }>('/api/system/ensure-node-runtime'),
};

// ---------------------------------------------------------------------------
// Notification — stays IPC (Electron-native Notification API)
// ---------------------------------------------------------------------------

export type INotificationOptions = {
  title: string;
  body: string;
  icon?: string;
  conversation_id?: string;
};

export const notification = {
  show: bridge.buildProvider<void, INotificationOptions>('notification.show'),
  clicked: bridge.buildEmitter<{ conversation_id?: string }>('notification.clicked'),
};

// ---------------------------------------------------------------------------
// Task management — authoritative conversation state and turn cancellation
// ---------------------------------------------------------------------------

async function getProcessingConversations(): Promise<TChatConversation[]> {
  let page = await database.getUserConversations.invoke({ limit: 10000 });
  if (page.has_more) {
    if (!Number.isSafeInteger(page.total) || page.total <= 0) {
      throw new Error('The conversation list is incomplete.');
    }
    page = await database.getUserConversations.invoke({ limit: page.total });
    if (page.has_more) throw new Error('The conversation list is incomplete.');
  }

  const ids = [...new Set(page.items.map((item) => item.id))];
  const processing: TChatConversation[] = [];
  for (let offset = 0; offset < ids.length; offset += 8) {
    const conversations = await Promise.all(
      ids.slice(offset, offset + 8).map(async (id) => {
        try {
          const detail = await conversation.get.invoke({ id });
          if (typeof detail?.runtime?.is_processing !== 'boolean') {
            throw new Error('The conversation runtime state is unavailable.');
          }
          return detail.runtime.is_processing ? detail : null;
        } catch (error) {
          if (isBackendHttpError(error) && error.status === 404) return null;
          throw error;
        }
      })
    );
    for (const detail of conversations) {
      if (detail) processing.push(detail);
    }
  }
  return processing;
}

export const task = {
  stopAll: {
    provider: () => {},
    invoke: async (): Promise<{ success: boolean; count: number }> => {
      const processing = await getProcessingConversations();
      let count = 0;
      let success = true;
      for (let offset = 0; offset < processing.length; offset += 8) {
        const results = await Promise.allSettled(
          processing.slice(offset, offset + 8).map(async (detail) => {
            const turnId = detail.runtime?.turn_id;
            if (!turnId) throw new Error('The processing conversation has no active turn.');
            await conversation.stop.invoke({ conversation_id: detail.id, turn_id: turnId });
          })
        );
        for (const result of results) {
          if (result.status === 'fulfilled') count += 1;
          else success = false;
        }
      }
      if (!success) console.warn('[task] Some running conversations could not be stopped.', { count });
      return { success, count };
    },
  },
  getRunningCount: {
    provider: () => {},
    invoke: async (): Promise<{ success: boolean; count: number }> => ({
      success: true,
      count: (await getProcessingConversations()).length,
    }),
  },
};

// ---------------------------------------------------------------------------
// WebUI — mix: start/stop/getStatus/statusChanged stay IPC (Electron-only
// lifecycle owned by the main process, can't run in backend). Pairing codes
// are created only through desktop IPC; browsers exchange them over HTTP.
// ---------------------------------------------------------------------------

export interface IWebUIStatus extends Partial<RemoteTunnelStatus> {
  running: boolean;
  port: number;
  allowRemote: boolean;
  localUrl: string;
  networkUrl?: string;
  lanIP?: string;
  adminUsername: string;
  initialPassword?: string;
  authMode?: 'pairing';
}

export interface IWebUIStartResult extends Partial<RemoteTunnelStatus> {
  port: number;
  allowRemote: boolean;
  localUrl: string;
  networkUrl?: string;
  lanIP?: string;
  initialPassword?: string;
  authMode?: 'pairing';
}

export const webui = {
  getStatus: bridge.buildProvider<IWebUIStatus, void>('webui.get-status'),
  start: bridge.buildProvider<IWebUIStartResult, { port?: number; allowRemote?: boolean }>('webui.start'),
  stop: bridge.buildProvider<void, void>('webui.stop'),
  statusChanged: bridge.buildEmitter<
    {
      running: boolean;
      allowRemote?: boolean;
      port?: number;
      localUrl?: string;
      networkUrl?: string;
      lanIP?: string;
      initialPassword?: string;
      authMode?: 'pairing';
    } & Partial<RemoteTunnelStatus>
  >('webui.status-changed'),
  changePassword: httpPost<void, { newPassword: string }>('/api/webui/change-password', (p) => ({
    new_password: p.newPassword,
  })),
  changeUsername: httpPost<{ username: string }, { newUsername: string }>('/api/webui/change-username', (p) => ({
    new_username: p.newUsername,
  })),
  resetPassword: httpPost<{ new_password: string }, void>('/api/webui/reset-password'),
  generatePairingCode: bridge.buildProvider<{ code: string; expires_at_ms: number }, void>(
    'webui.generate-pairing-code'
  ),
};

// ---------------------------------------------------------------------------
// Cron — routed to /api/cron/*
// ---------------------------------------------------------------------------

export const cron = {
  listJobs: httpGet<ICronJob[], void>('/api/cron/jobs'),
  listJobsByConversation: httpGet<ICronJob[], { conversation_id: string }>(
    (p) => `/api/cron/jobs?conversation_id=${encodeURIComponent(p.conversation_id)}`
  ),
  getJob: httpGet<ICronJob | null, { job_id: string }>((p) => `/api/cron/jobs/${p.job_id}`),
  addJob: httpPost<ICronJob, ICreateCronJobParams>('/api/cron/jobs'),
  updateJob: httpPut<ICronJob, { job_id: string; updates: ICronJobUpdateParams }>(
    (p) => `/api/cron/jobs/${p.job_id}`,
    (p) => ({
      name: p.updates.name,
      description: p.updates.description,
      enabled: p.updates.enabled,
      schedule: p.updates.schedule,
      message: p.updates.target?.payload.text,
      execution_mode: p.updates.target?.execution_mode,
      agent_config: p.updates.metadata?.agent_config,
      conversation_title: p.updates.metadata?.conversation_title,
      max_retries: p.updates.state?.max_retries,
      queue_enabled: p.updates.state?.queue_enabled,
    })
  ),
  removeJob: httpDelete<void, { job_id: string }>((p) => `/api/cron/jobs/${p.job_id}`),
  runNow: httpPost<{ conversation_id: string }, { job_id: string }>((p) => `/api/cron/jobs/${p.job_id}/run`),
  saveSkill: httpPost<void, { job_id: string; content: string }>(
    (p) => `/api/cron/jobs/${p.job_id}/skill`,
    (p) => ({ content: p.content })
  ),
  hasSkill: withResponseMap(
    httpGet<{ has_skill: boolean }, { job_id: string }>((p) => `/api/cron/jobs/${p.job_id}/skill`),
    (data) => Boolean(data?.has_skill)
  ),
  deleteSkill: httpDelete<void, { job_id: string }>((p) => `/api/cron/jobs/${p.job_id}/skill`),
  onJobCreated: wsEmitter<ICronJob>('cron.job-created'),
  onJobUpdated: wsEmitter<ICronJob>('cron.job-updated'),
  onJobRemoved: wsEmitter<{ job_id: string }>('cron.job-removed'),
  onJobExecuted: wsEmitter<{ job_id: string; status: 'ok' | 'error' | 'skipped' | 'missed'; error?: string }>(
    'cron.job-executed'
  ),
};

// ---------------------------------------------------------------------------
// Cron types (re-exported for consumers)
// ---------------------------------------------------------------------------

export type ICronSchedule =
  | { kind: 'at'; atMs: number; description: string }
  | { kind: 'every'; everyMs: number; description: string }
  | { kind: 'cron'; expr: string; tz?: string; description: string };

export interface ICronJob {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  schedule: ICronSchedule;
  target: {
    payload: { kind: 'message'; text: string };
    execution_mode?: 'existing' | 'new_conversation';
  };
  metadata: {
    conversation_id: string;
    conversation_title?: string;
    agent_type: string;
    created_by: 'user' | 'agent';
    created_at: number;
    updated_at: number;
    agent_config?: ICronAgentConfigRead;
  };
  state: {
    next_run_at_ms?: number;
    last_run_at_ms?: number;
    last_status?: 'ok' | 'error' | 'skipped' | 'missed';
    last_error?: string;
    run_count: number;
    retry_count: number;
    max_retries: number;
    queue_enabled: boolean;
  };
}

export interface ICronAgentConfigRead {
  name: string;
  cli_path?: string;
  is_preset?: boolean;
  assistant_id?: string;
  /** @deprecated Legacy assistant identity kept for read compatibility only. */
  custom_agent_id?: string;
  mode?: string;
  model_id?: string;
  model?: ICronProviderModel;
  config_options?: Record<string, string>;
  workspace?: string;
}

export interface ICronProviderModel {
  provider_id: string;
  model: string;
  use_model?: string;
}

export interface ICronAgentConfigWrite {
  name: string;
  assistant_id?: string;
  mode?: string;
  model_id?: string;
  model?: ICronProviderModel;
  config_options?: Record<string, string>;
  workspace?: string;
}

export interface ICreateCronJobParams {
  name: string;
  description?: string;
  schedule: ICronSchedule;
  prompt?: string;
  message?: string;
  conversation_id: string;
  conversation_title?: string;
  created_by: 'user' | 'agent';
  execution_mode?: 'existing' | 'new_conversation';
  queue_enabled?: boolean;
  agent_config?: ICronAgentConfigWrite;
}

export interface ICronJobUpdateParams {
  name?: string;
  description?: string;
  enabled?: boolean;
  schedule?: ICronSchedule;
  target?: {
    payload?: { kind: 'message'; text: string };
    execution_mode?: 'existing' | 'new_conversation';
  };
  metadata?: {
    conversation_title?: string;
    agent_config?: ICronAgentConfigWrite;
  };
  state?: {
    max_retries?: number;
    queue_enabled?: boolean;
  };
}

// ---------------------------------------------------------------------------
// Shared types (re-exported for consumers)
// ---------------------------------------------------------------------------

interface ISendMessageParams {
  input: string;
  conversation_id: string;
  /** Source-tagged file refs; the backend resolves each to an absolute path and
   *  injects it into the message. See {@link ChatFileRef}. */
  files?: ChatFileRef[];
  loading_id?: string;
  inject_skills?: string[];
  /** Conversations the user referenced with `@@`. Ids only — the backend
   *  resolves the (mutable) name from the id. */
  sessions?: SessionRef[];
}

// Server-assigned identifier for the newly created user message. Clients must
// use this as the canonical msg_id when rendering an optimistic bubble so the
// local state aligns with DB rows and WebSocket stream events.
export interface ISendMessageResult {
  msg_id: string;
  turn_id: string;
  runtime: TConversationRuntimeSummary;
}

export interface IAnswerAskParams {
  conversation_id: string;
  request_id: string;
  answers?: Array<{ question: string; labels: string[] }>;
  decline?: boolean;
}

export interface IConfirmMessageParams {
  confirm_key: string;
  msg_id: string;
  conversation_id: string;
  call_id: string;
}

export interface ICreateConversationParams {
  type?: 'acp' | 'aionrs';
  id?: string;
  name?: string;
  model?: TProviderWithModel;
  assistant?: {
    id: string;
    locale?: string;
    /** Local-only user selections that can restore a previously detached skill binding. */
    explicit_skill_ids?: string[];
    conversation_overrides?: {
      model?: string;
      permission?: string;
      skill_ids?: string[];
      disabled_builtin_skill_ids?: string[];
      mcp_ids?: string[];
    };
  };
  extra: {
    workspace?: string;
    custom_workspace?: boolean;
    default_files?: string[];
    cli_path?: string;
    gateway?: {
      host?: string;
      port?: number;
      token?: string;
      password?: string;
      use_external_gateway?: boolean;
      cli_path?: string;
    };
    web_search_engine?: 'google' | 'default';
    context?: string;
    context_file_name?: string;
    /** Transient: preset opt-in skills. Consumed by backend create handler
     *  and stripped before persistence. */
    preset_enabled_skills?: string[];
    /** Transient: auto-inject skills the user opted out of on the Guid page.
     *  Consumed by backend create handler and stripped before persistence. */
    exclude_auto_inject_skills?: string[];
    selected_mcp_server_ids?: string[];
    selected_session_mcp_servers?: ISessionMcpServer[];
    codex_model?: string;
    thought_level?: string;
    cached_config_options?: import('../types/platform/acpTypes').AcpSessionConfigOption[];
    pending_config_options?: Record<string, string>;
    runtime_validation?: {
      expected_workspace?: string;
      expected_backend?: string;
      expected_agent_name?: string;
      expected_cli_path?: string;
      expected_model?: string;
      expected_identity_hash?: string | null;
      switched_at?: number;
    };
    /** Legacy marker for pre-provider-probe health-check conversations. */
    is_health_check?: boolean;
    remote_agent_id?: string;
    extra_skill_paths?: string[];
    team_id?: string;
  };
}

interface IResetConversationParams {
  id?: string;
}

export interface IDirOrFile {
  name: string;
  fullPath: string;
  relativePath: string;
  isDir: boolean;
  isFile: boolean;
  children?: Array<IDirOrFile>;
}

export interface IFileMetadata {
  name: string;
  path: string;
  size: number;
  type: string;
  lastModified: number;
  isDirectory?: boolean;
}

export type IWorkspaceFlatFile = {
  name: string;
  fullPath: string;
  relativePath: string;
};

export interface IResponseMessage {
  type: string;
  data: unknown;
  msg_id: string;
  turn_id?: string;
  conversation_id: string;
  created_at?: number;
  /** Backend turn anchor (codex Turn.id) for fork gating; mirrors the
   *  persisted messages.backend_turn_id so live frames gate like history. */
  backend_turn_id?: string;
  hidden?: boolean;
  position?: 'left' | 'right' | 'center' | 'pop';
  status?: 'finish' | 'pending' | 'error' | 'work';
  /** Replace accumulated text for the same msg_id instead of appending. */
  replace?: boolean;
}

export type IConversationArtifactKind = 'cron_trigger' | 'skill_suggest';
export type IConversationArtifactStatus = 'active' | 'pending' | 'dismissed' | 'saved';

export interface IConversationArtifactBase<
  Kind extends IConversationArtifactKind,
  Payload extends Record<string, unknown>,
> {
  id: string;
  conversation_id: string;
  cron_job_id?: string;
  kind: Kind;
  status: IConversationArtifactStatus;
  payload: Payload;
  created_at: number;
  updated_at: number;
}

export type ICronTriggerArtifact = IConversationArtifactBase<
  'cron_trigger',
  {
    cron_job_id: string;
    cron_job_name: string;
    triggered_at: number;
  }
>;

export type ISkillSuggestArtifact = IConversationArtifactBase<
  'skill_suggest',
  {
    cron_job_id: string;
    name: string;
    description: string;
    skillContent?: string;
    skill_content?: string;
  }
>;

export type IConversationArtifact = ICronTriggerArtifact | ISkillSuggestArtifact;

export interface IConversationTurnCompletedEvent {
  session_id: string;
  turn_id: string;
  status: 'pending' | 'running' | 'finished';
  state:
    | 'ai_generating'
    | 'ai_waiting_input'
    | 'ai_waiting_confirmation'
    | 'initializing'
    | 'stopped'
    | 'error'
    | 'unknown';
  detail: string;
  can_send_message: boolean;
  runtime: {
    state: 'idle' | 'starting' | 'running' | 'cancelling' | 'waiting_confirmation';
    can_send_message: boolean;
    has_task: boolean;
    task_status?: 'pending' | 'running' | 'finished';
    is_processing: boolean;
    pending_confirmations: number;
    turn_id: string | null;
    /** Whether a message sent right now reaches the agent without waiting for
     * the current turn to end. The ONLY capability bit the frontend may gate
     * mid-turn UI on. */
    supports_midturn_delivery: boolean;
  };
  workspace: string;
  model: {
    platform: string;
    name: string;
    use_model: string;
  };
  last_message: {
    id?: string;
    type?: string;
    content: unknown;
    status?: string | null;
    created_at: number;
  };
}

export interface IConversationListChangedEvent {
  conversation_id: string;
  action: 'created' | 'updated' | 'deleted';
  source?: string;
}

export type ConversationSideQuestionResult =
  | { status: 'ok'; answer: string }
  | { status: 'noAnswer' }
  | { status: 'unsupported' }
  | { status: 'invalid'; reason: 'emptyQuestion' }
  | { status: 'toolsRequired' };

interface IBridgeResponse<D = {}> {
  success: boolean;
  data?: D;
  msg?: string;
}

// ---------------------------------------------------------------------------
// Extensions API
// ---------------------------------------------------------------------------

export interface IExtensionInfo {
  name: string;
  display_name: string;
  version: string;
  description?: string;
  source: string;
  enabled: boolean;
}

export interface IExtensionPermissionSummary {
  name: string;
  description: string;
  level: 'safe' | 'moderate' | 'dangerous';
  granted: boolean;
}

export interface IExtensionSettingsTab {
  id: string;
  label: string;
  icon?: string;
  url: string;
  position?: { relativeTo: string; placement: 'before' | 'after' };
  order: number;
  extensionName: string;
}

export interface IExtensionWebuiContribution {
  extensionName: string;
  apiRoutes: Array<{ path: string; auth: boolean }>;
  staticAssets: Array<{ urlPrefix: string; directory: string }>;
}

export type AgentActivityState = 'idle' | 'writing' | 'researching' | 'executing' | 'syncing' | 'error';

export interface IExtensionAgentActivityEvent {
  conversationId: string;
  at: number;
  kind: 'status' | 'tool' | 'message';
  text: string;
}

export interface IExtensionAgentActivityItem {
  id: string;
  backend: string;
  agentName: string;
  state: AgentActivityState;
  runtimeStatus: 'pending' | 'running' | 'finished' | 'unknown';
  conversations: number;
  activeConversations: number;
  lastActiveAt: number;
  lastStatus?: string;
  currentTask?: string;
  recentEvents: IExtensionAgentActivityEvent[];
}

export interface IExtensionAgentActivitySnapshot {
  generatedAt: number;
  totalConversations: number;
  runningConversations: number;
  agents: IExtensionAgentActivityItem[];
}

export const extensions = {
  getThemes: httpGet<ICssTheme[], void>('/api/extensions/themes'),
  getLoadedExtensions: httpGet<IExtensionInfo[], void>('/api/extensions'),
  getAssistants: httpGet<Record<string, unknown>[], void>('/api/extensions/assistants'),
  getAgents: httpGet<Record<string, unknown>[], void>('/api/extensions/agents'),
  getAcpAdapters: httpGet<Record<string, unknown>[], void>('/api/extensions/acp-adapters'),
  getMcpServers: httpGet<Record<string, unknown>[], void>('/api/extensions/mcp-servers'),
  getSkills: httpGet<Array<{ name: string; description: string; location: string }>, void>('/api/extensions/skills'),
  getSettingsTabs: httpGet<IExtensionSettingsTab[], void>('/api/extensions/settings-tabs'),
  getWebuiContributions: httpGet<IExtensionWebuiContribution[], void>('/api/extensions/webui'),
  getAgentActivitySnapshot: httpGet<IExtensionAgentActivitySnapshot, void>('/api/extensions/agent-activity'),
  getExtI18nForLocale: httpPost<Record<string, unknown>, { locale: string }>('/api/extensions/i18n'),
  enableExtension: httpPost<void, { name: string }>('/api/extensions/enable'),
  disableExtension: httpPost<void, { name: string; reason?: string }>('/api/extensions/disable'),
  getPermissions: httpPost<IExtensionPermissionSummary[], { name: string }>('/api/extensions/permissions'),
  getRiskLevel: httpPost<string, { name: string }>('/api/extensions/risk-level'),
  stateChanged: wsEmitter<{ name: string; enabled: boolean; reason?: string }>('extensions.state-changed'),
};

// ---------------------------------------------------------------------------
// Channel API — routed to /api/channel/*
// ---------------------------------------------------------------------------

import type {
  IChannelAssistantBindingWrite,
  IChannelDefaultModelSetting,
  IChannelPairingRequest,
  IChannelPlatformSettings,
  IChannelPluginStatus,
  IChannelSession,
  IChannelUser,
} from '@/common/types/channel/channel';

type RawPluginStatus = Record<string, unknown>;
type RawPairing = Record<string, unknown>;
type RawUser = Record<string, unknown>;
type RawSession = Record<string, unknown>;

function toPluginStatus(raw: RawPluginStatus): IChannelPluginStatus {
  return {
    id: (raw.plugin_id ?? raw.id) as string,
    type: (raw.type ?? raw.plugin_type) as string,
    name: raw.name as string,
    enabled: raw.enabled as boolean,
    connected: (raw.connected ?? false) as boolean,
    status: raw.status as string | undefined,
    last_connected: raw.last_connected as number | undefined,
    activeUsers: (raw.active_users ?? 0) as number,
    botUsername: raw.bot_username as string | undefined,
    hasToken: (raw.has_token ?? false) as boolean,
    isExtension: raw.is_extension as boolean | undefined,
    extensionMeta: raw.extension_meta as IChannelPluginStatus['extensionMeta'],
  };
}

function toPairing(raw: RawPairing): IChannelPairingRequest {
  return {
    code: raw.code as string,
    platformUserId: raw.platform_user_id as string,
    platformType: raw.platform_type as string,
    display_name: raw.display_name as string | undefined,
    requestedAt: raw.requested_at as number,
    expiresAt: raw.expires_at as number,
  };
}

function toChannelUser(raw: RawUser): IChannelUser {
  return {
    id: raw.id as string,
    platformUserId: raw.platform_user_id as string,
    platformType: raw.platform_type as string,
    display_name: raw.display_name as string | undefined,
    authorizedAt: raw.authorized_at as number,
    lastActive: raw.last_active as number | undefined,
    session_id: raw.session_id as string | undefined,
  };
}

function toChannelSession(raw: RawSession): IChannelSession {
  return {
    id: raw.id as string,
    user_id: raw.user_id as string,
    agent_type: raw.agent_type as string,
    conversation_id: raw.conversation_id as string | undefined,
    workspace: raw.workspace as string | undefined,
    chatId: raw.chat_id as string | undefined,
    created_at: raw.created_at as number,
    lastActivity: raw.last_activity as number,
  };
}

export const channel = {
  getPluginStatus: withResponseMap(httpGet<RawPluginStatus[], void>('/api/channel/plugins'), (raw) =>
    raw.map(toPluginStatus)
  ),
  enablePlugin: httpPost<void, { plugin_id: string; config: Record<string, unknown> }>('/api/channel/plugins/enable'),
  disablePlugin: httpPost<void, { plugin_id: string }>('/api/channel/plugins/disable'),
  testPlugin: httpPost<
    { success: boolean; bot_username?: string; error?: string },
    { plugin_id: string; token: string; extra_config?: { app_id?: string; app_secret?: string } }
  >('/api/channel/plugins/test'),
  getPendingPairings: withResponseMap(httpGet<RawPairing[], void>('/api/channel/pairings'), (raw) =>
    raw.map(toPairing)
  ),
  approvePairing: httpPost<void, { code: string }>('/api/channel/pairings/approve'),
  rejectPairing: httpPost<void, { code: string }>('/api/channel/pairings/reject'),
  getAuthorizedUsers: withResponseMap(httpGet<RawUser[], void>('/api/channel/users'), (raw) => raw.map(toChannelUser)),
  revokeUser: httpPost<void, { user_id: string }>('/api/channel/users/revoke'),
  getActiveSessions: withResponseMap(httpGet<RawSession[], void>('/api/channel/sessions'), (raw) =>
    raw.map(toChannelSession)
  ),
  getPlatformSettings: httpGet<IChannelPlatformSettings, { platform: string }>(
    (p) => `/api/channel/settings/${encodeURIComponent(p.platform)}`
  ),
  setAssistantSetting: httpPut<void, { platform: string; assistant: IChannelAssistantBindingWrite }>(
    (p) => `/api/channel/settings/${encodeURIComponent(p.platform)}/assistant`,
    (p) => p.assistant
  ),
  setDefaultModelSetting: httpPut<void, { platform: string; default_model: IChannelDefaultModelSetting }>(
    (p) => `/api/channel/settings/${encodeURIComponent(p.platform)}/default-model`,
    (p) => p.default_model
  ),
  syncChannelSettings: httpPost<void, { platform: string }>('/api/channel/settings/sync'),
  pairingRequested: wsMappedEmitter<IChannelPairingRequest>('channel.pairing-requested', (raw) =>
    toPairing(raw as RawPairing)
  ),
  pluginStatusChanged: wsMappedEmitter<{ plugin_id: string; status: IChannelPluginStatus }>(
    'channel.plugin-status-changed',
    (raw) => {
      const r = raw as Record<string, unknown>;
      return {
        plugin_id: r.plugin_id as string,
        status: toPluginStatus(r.status as RawPluginStatus),
      };
    }
  ),
  userAuthorized: wsMappedEmitter<IChannelUser>('channel.user-authorized', (raw) => toChannelUser(raw as RawUser)),
};

// ---------------------------------------------------------------------------
// Agent Hub API — routed to /api/hub/*
// ---------------------------------------------------------------------------

import type { HubExtensionStatus, IHubAgentItem } from '@/common/types/agent/hub';
export const hub = {
  getExtensionList: httpGet<IHubAgentItem[], void>('/api/hub/extensions'),
  install: httpPost<void, { name: string }>('/api/hub/install'),
  uninstall: httpPost<void, { name: string }>('/api/hub/uninstall'),
  retryInstall: httpPost<void, { name: string }>('/api/hub/retry-install'),
  checkUpdates: httpPost<{ name: string }[], void>('/api/hub/check-updates'),
  update: httpPost<void, { name: string }>('/api/hub/update'),
  onStateChanged: wsEmitter<{ name: string; status: HubExtensionStatus; error?: string }>('hub.state-changed'),
};

// ---------------------------------------------------------------------------
// Team Mode API — routed to /api/teams/*
// ---------------------------------------------------------------------------

export type { IAddTeamAssistantParams, ICreateTeamParams } from './teamMapper';

export type IRealtimeReconnectedEvent = {
  timestamp: number;
};

export const realtime = {
  reconnected: wsEmitter<IRealtimeReconnectedEvent>('realtime.reconnected'),
  recovery: wsEmitter<IRealtimeReconnectedEvent>('realtime.recovery'),
};

export const team = {
  create: withResponseMap(
    httpPost<TTeam, ICreateTeamParams>('/api/teams', (p) => ({
      name: p.name,
      agents: p.agents.map(toBackendAssistant),
      ...(p.workspace ? { workspace: p.workspace } : {}),
    })),
    fromBackendTeam
  ),
  list: withResponseMap(
    httpGet<TTeam[], { user_id: string }>((p) => `/api/teams?user_id=${encodeURIComponent(p.user_id)}`),
    fromBackendTeamList
  ),
  get: withResponseMap(
    httpGet<TTeam | null, { id: string }>((p) => `/api/teams/${p.id}`),
    fromBackendTeamOptional
  ),
  remove: httpDelete<void, { id: string }>((p) => `/api/teams/${p.id}`),
  addAgent: withResponseMap(
    httpPost<TeamAssistant, IAddTeamAssistantParams>(
      (p) => `/api/teams/${p.team_id}/agents`,
      (p) => ({ assistant: toBackendAssistant(p.assistant) })
    ),
    fromBackendAssistant
  ),
  removeAgent: httpDelete<void, { team_id: string; slot_id: string }>(
    (p) => `/api/teams/${p.team_id}/agents/${p.slot_id}`
  ),
  stop: httpDelete<void, { team_id: string }>((p) => `/api/teams/${p.team_id}/session`),
  ensureSession: httpPost<void, { team_id: string }>((p) => `/api/teams/${p.team_id}/session`),
  getConfigOptions: httpGet<GetConfigOptionsResponse, { team_id: string; conversation_id: string }>(
    (p) => `/api/teams/${p.team_id}/conversations/${encodeURIComponent(p.conversation_id)}/config-options`
  ),
  setConfigOption: httpPut<
    SetConfigOptionResponse,
    { team_id: string; conversation_id: string; option_id: string; value: string }
  >(
    (p) =>
      `/api/teams/${p.team_id}/conversations/${encodeURIComponent(p.conversation_id)}/config-options/${encodeURIComponent(p.option_id)}`,
    (p): SetConfigOptionRequest => ({ value: p.value })
  ),
  activeLease: httpPost<void, { team_id: string }>(
    (p) => `/api/teams/${p.team_id}/active-lease`,
    () => undefined
  ),
  renameAgent: httpPatch<void, { team_id: string; slot_id: string; new_name: string }>(
    (p) => `/api/teams/${p.team_id}/agents/${p.slot_id}/name`,
    (p) => ({ name: p.new_name })
  ),
  updateAgentModel: httpPatch<void, { team_id: string; slot_id: string; model_id: string }>(
    (p) => `/api/teams/${p.team_id}/agents/${p.slot_id}/model`,
    (p) => ({ model_id: p.model_id })
  ),
  renameTeam: httpPatch<void, { id: string; name: string }>(
    (p) => `/api/teams/${p.id}/name`,
    (p) => ({ name: p.name })
  ),
  setSessionMode: httpPost<void, { team_id: string; session_mode: string }>(
    (p) => `/api/teams/${p.team_id}/session-mode`,
    (p) => ({ mode: p.session_mode })
  ),
  getRunState: httpGet<ITeamRunStateResponse, { team_id: string }>((p) => `/api/teams/${p.team_id}/run-state`),
  listMailbox: httpGet<ITeamMailboxMessage[], { team_id: string; limit?: number }>(
    (p) => `/api/teams/${p.team_id}/mailbox?limit=${p.limit ?? 500}`
  ),
  listTasks: httpGet<ITeamTaskItem[], { team_id: string; limit?: number; ids?: string[] }>((p) =>
    buildListTasksPath(p)
  ),
  listActivity: httpGet<
    ITeamActivityPage,
    {
      team_id: string;
      limit?: number;
      cursor_ts?: number;
      cursor_id?: string;
      direction?: 'desc' | 'asc';
      kind?: 'all' | 'message' | 'task';
    }
  >((p) => {
    const q = new URLSearchParams();
    if (p.limit != null) q.set('limit', String(p.limit));
    if (p.cursor_ts != null) q.set('cursor_ts', String(p.cursor_ts));
    if (p.cursor_id != null) q.set('cursor_id', p.cursor_id);
    if (p.direction) q.set('direction', p.direction);
    if (p.kind) q.set('kind', p.kind);
    return `/api/teams/${p.team_id}/activity?${q.toString()}`;
  }),
  sendMessage: httpPost<ITeamRunAck, ISendTeamMessageParams>(
    (p) => `/api/teams/${p.team_id}/messages`,
    (p) => {
      assertChatMessageContent(p.input, p.files);
      return { content: p.input, files: p.files };
    }
  ),
  sendMessageToAgent: httpPost<ITeamRunAck, ISendTeamAgentMessageParams>(
    (p) => `/api/teams/${p.team_id}/agents/${p.slot_id}/messages`,
    (p) => {
      assertChatMessageContent(p.input, p.files);
      return { content: p.input, files: p.files };
    }
  ),
  interruptAgent: httpPost<ITeamInterruptAgentResponse, IInterruptTeamAgentParams>(
    (p) => `/api/teams/${p.team_id}/agents/${p.slot_id}/interrupt`,
    (p) => ({
      message: p.input,
      files: p.files,
      reason: p.reason,
      queued_policy: p.queued_policy ?? 'retain',
    })
  ),
  attachAgent: httpPost<void, { team_id: string; slot_id: string }>(
    (p) => `/api/teams/${p.team_id}/agents/${p.slot_id}/attach`
  ),
  /**
   * Force-restart a team member's agent runtime (kill the cached CLI process
   * and rebuild it via the team attach chain, preserving the resume anchor).
   * Synchronous: resolves once the member is Ready again. Returns HTTP 409
   * with code TEAM_MEMBER_BUSY while the member is mid-reply.
   */
  restartAgentRuntime: httpPost<void, { team_id: string; slot_id: string }>(
    (p) => `/api/teams/${p.team_id}/agents/${p.slot_id}/runtime/restart`
  ),
  resetAgentContext: httpPost<TeamContextResetResponse, { team_id: string; slot_id: string }>(
    (p) => `/api/teams/${p.team_id}/agents/${p.slot_id}/context/reset`
  ),
  cancelRun: httpPost<void, ICancelTeamRunParams>(
    (p) => `/api/teams/${p.team_id}/runs/${p.team_run_id}/cancel`,
    (p) => ({
      target_slot_id: p.target_slot_id,
      reason: p.reason,
    })
  ),
  cancelChildTurn: httpPost<void, ICancelTeamChildTurnParams>(
    (p) => `/api/teams/${p.team_id}/runs/${p.team_run_id}/agents/${p.slot_id}/cancel`,
    (p) => ({
      reason: p.reason,
    })
  ),
  pauseSlotWork: httpPost<void, IPauseTeamSlotParams>(
    (p) => `/api/teams/${p.team_id}/runs/${p.team_run_id}/agents/${p.slot_id}/pause`,
    (p) => ({
      reason: p.reason,
    })
  ),
  agentStatusChanged: wsEmitter<ITeamAgentStatusEvent>('team.agentStatusChanged'),
  agentSpawned: wsEmitter<ITeamAgentSpawnedEvent>('team.agentSpawned'),
  agentRemoved: wsEmitter<ITeamAgentRemovedEvent>('team.agentRemoved'),
  agentRenamed: wsEmitter<ITeamAgentRenamedEvent>('team.agentRenamed'),
  agentRuntimeStatusChanged: wsEmitter<ITeamAgentRuntimeStatusEvent>('team.agentRuntimeStatusChanged'),
  listChanged: wsEmitter<ITeamListChangedEvent>('team.listChanged'),
  created: wsEmitter<ITeamCreatedEvent>('team.created'),
  removed: wsEmitter<ITeamRemovedEvent>('team.removed'),
  renamed: wsEmitter<ITeamRenamedEvent>('team.renamed'),
  teammateMessage: wsEmitter<ITeamTeammateMessageEvent>('team.teammateMessage'),
  sessionStatusChanged: wsEmitter<ITeamSessionStatusChangedEvent>('team.sessionStatusChanged'),
  taskChanged: wsEmitter<ITeamTaskChangedEvent>('team.taskChanged'),
  mailboxChanged: wsEmitter<ITeamMailboxChangedEvent>('team.mailboxChanged'),
  sessionChanged: wsEmitter<ITeamSessionChangedEvent>('team.sessionChanged'),
  runAccepted: wsEmitter<ITeamRunEvent>('team.runAccepted'),
  runStarted: wsEmitter<ITeamRunEvent>('team.runStarted'),
  runUpdated: wsEmitter<ITeamRunEvent>('team.runUpdated'),
  runCompleted: wsEmitter<ITeamRunEvent>('team.runCompleted'),
  runCancelled: wsEmitter<ITeamRunEvent>('team.runCancelled'),
  runFailed: wsEmitter<ITeamRunEvent>('team.runFailed'),
  childTurnStarted: wsEmitter<ITeamChildTurnEvent>('team.childTurnStarted'),
  childTurnCompleted: wsEmitter<ITeamChildTurnEvent>('team.childTurnCompleted'),
  childTurnCancelled: wsEmitter<ITeamChildTurnEvent>('team.childTurnCancelled'),
  slotWorkChanged: wsEmitter<ITeamSlotWorkChangedEvent>('team.slotWorkChanged'),
};

export const sidebar = {
  // First screen: pinned → project area (real projects + dir pseudo-groups) → chats.
  // `win` is a repeated query param (one per group to widen); `limit` caps items per group.
  get: withResponseMap(
    httpGet<import('@/common/types/sidebar').SidebarResponse, { limit?: number; win?: string[]; archived?: boolean }>(
      (p) => {
        const params = new URLSearchParams();
        if (p.limit) params.set('limit', String(p.limit));
        for (const w of p.win ?? []) params.append('win', w);
        // Flip the read to the archive slice. The archived page reuses this same
        // grouped read model — only the backend `archived_at` predicate changes.
        if (p.archived) params.set('archived', 'true');
        const qs = params.toString();
        return `/api/sidebar${qs ? `?${qs}` : ''}`;
      }
    ),
    fromApiSidebar
  ),
  // One more window of a single group (the "+10" paging). `scope` is the group token,
  // `cursor` the keyset cursor from the previous page. `archived` pages the archive
  // slice (mirrors `get`) — the archived management page pages its groups this way.
  items: withResponseMap(
    httpGet<
      import('@/common/types/sidebar').SidebarItemsResponse,
      { scope: string; cursor?: string; limit?: number; archived?: boolean }
    >((p) => {
      const params = new URLSearchParams();
      params.set('scope', p.scope);
      if (p.cursor) params.set('cursor', p.cursor);
      if (p.limit) params.set('limit', String(p.limit));
      if (p.archived) params.set('archived', 'true');
      return `/api/sidebar/items?${params.toString()}`;
    }),
    fromApiSidebarItems
  ),
  // Remove a project and everything classified into its group (teams + standalone
  // conversations), BR-19 "所见即所删". With `dry_run` nothing is deleted and the
  // response reports the counts that *would* be removed (used for the confirm
  // dialog). A missing / non-standard project maps to 404.
  removeProject: httpDelete<
    import('@/common/types/sidebar').RemoveProjectResult,
    { project_id: string; dry_run?: boolean }
  >((p) => `/api/sidebar/project/${encodeURIComponent(p.project_id)}${p.dry_run ? '?dry_run=true' : ''}`),
  // Archive a conversation/team (moves its slice out of the active sidebar and
  // unpins it). Team members cascade with the team. Both take no body; a missing
  // or foreign id maps to 404.
  archive: httpPost<void, { item_type: import('@/common/types/sidebar').OrderItemType; item_id: string }>(
    (p) => `/api/sidebar/${p.item_type}/${encodeURIComponent(p.item_id)}/archive`,
    () => undefined
  ),
  // Restore an archived conversation/team to the active sidebar.
  unarchive: httpPost<void, { item_type: import('@/common/types/sidebar').OrderItemType; item_id: string }>(
    (p) => `/api/sidebar/${p.item_type}/${encodeURIComponent(p.item_id)}/unarchive`,
    () => undefined
  ),
  // Empty the archive: hard-delete every archived team (members cascade) and every
  // independent archived conversation. Returns the removed counts.
  deleteArchived: httpDelete<import('@/common/types/sidebar').ArchiveDeleteResult>('/api/sidebar/archived'),
  // Permanently delete a single archived unit (a conversation row or a team, whose
  // members cascade). The id is validated against the archived slice — an active,
  // foreign, or team-member id maps to 404.
  deleteArchivedItem: httpDelete<void, { item_type: import('@/common/types/sidebar').OrderItemType; item_id: string }>(
    (p) => `/api/sidebar/archived/${p.item_type}/${encodeURIComponent(p.item_id)}`
  ),
  // Archive an entire standard project in one request: every unit classified into
  // its group (teams cascade to members, path-merged unbound conversations
  // included) moves to the archive slice and is unpinned. Dir pseudo-groups have
  // no project_id and instead loop `archive` over their items. Missing /
  // non-standard project maps to 404.
  archiveProject: httpPost<void, { project_id: string }>(
    (p) => `/api/sidebar/project/${encodeURIComponent(p.project_id)}/archive`,
    () => undefined
  ),
  // Restore an entire archived standard project in one request.
  unarchiveProject: httpPost<void, { project_id: string }>(
    (p) => `/api/sidebar/project/${encodeURIComponent(p.project_id)}/unarchive`,
    () => undefined
  ),
  // Hard-delete every archived unit of a standard project (teams cascade). The
  // project record is kept. Returns the removed counts. Missing / non-standard
  // project maps to 404.
  deleteArchivedProject: httpDelete<import('@/common/types/sidebar').ArchiveDeleteResult, { project_id: string }>(
    (p) => `/api/sidebar/archived/project/${encodeURIComponent(p.project_id)}`
  ),
};
