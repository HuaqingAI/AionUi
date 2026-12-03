/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type { AcpConfigOptionDto } from '../platform/acpTypes';

export type HTHCliType = 'opencode' | 'codex';
export type HTHAgentUrlType = 'https';

/** First-use candidates; live agent catalogs take precedence after discovery. */
export type HTHInitialModelCatalog = {
  scope: string;
  modelIds: string[];
  codexModelIds?: string[];
  modelLabels?: Record<string, string>;
  codexConfigOptions?: AcpConfigOptionDto[];
  opencodeConfigOptions?: AcpConfigOptionDto[];
};

export type HTHAgentConfigItem = {
  id?: string;
  cli_type: HTHCliType;
  artifact_key?: string;
  url: string;
  url_type: HTHAgentUrlType;
  url_expires_at?: number;
  version: string;
  name: string;
  description?: string;
  categories?: string[];
  recommended_prompts?: string[];
  avatar?: string;
  sha256?: string;
  size?: number;
};

export type HTHAgentConfigs = {
  user_email?: string;
  revision?: string;
  agents: HTHAgentConfigItem[];
};

export type HTHSyncPackageStatus = 'synced' | 'updated' | 'skipped' | 'failed';

export type HTHSyncPackageResult = {
  id: string;
  name: string;
  version: string;
  status: HTHSyncPackageStatus;
  error?: string;
};

export type HTHSyncProgressStage = 'preparing' | 'syncing_assistants' | 'saving_assistants' | 'removing_revoked';

export type HTHSyncProgressEvent = {
  syncId?: string;
  stage: HTHSyncProgressStage;
  total: number;
  completed: number;
  synced: number;
  failed: number;
  currentAssistant?: {
    id: string;
    name: string;
  };
};

export const HTH_UNAUTHORIZED_ERROR_CODE = 'hth-unauthorized';

export type HTHSyncErrorCode = typeof HTH_UNAUTHORIZED_ERROR_CODE;

export type HTHSyncResult = {
  success: boolean;
  email?: string;
  revision?: string;
  imported: number;
  skipped: number;
  failed: number;
  packages: HTHSyncPackageResult[];
  lastSyncedAt?: number;
  updated?: number;
  deleted?: number;
  errorCode?: HTHSyncErrorCode;
  error?: string;
};

export type HTHUnauthorizedSyncResult = HTHSyncResult & {
  errorCode: typeof HTH_UNAUTHORIZED_ERROR_CODE;
};

export function isHTHUnauthorizedSyncResult(result: unknown): result is HTHUnauthorizedSyncResult {
  return (
    typeof result === 'object' &&
    result !== null &&
    'errorCode' in result &&
    result.errorCode === HTH_UNAUTHORIZED_ERROR_CODE
  );
}

export type HTHSyncAgentConfigsRequest = {
  force?: boolean;
  incremental?: boolean;
  background?: boolean;
  syncId?: string;
};

export type HTHAssistantUpdate = {
  assistantId: string;
  localVersion?: string;
  remoteVersion: string;
  updateAvailable: boolean;
};

export type HTHInjectProjectConfigRequest = {
  conversationId: string;
  workspace?: string;
  assistantId?: string | null;
};

export type HTHInjectProjectConfigResult = {
  injected: boolean;
  files: string[];
  reason?:
    | 'assistantNotManaged'
    | 'workspaceMissing'
    | 'packageMissing'
    | 'projectConfigMissing'
    | 'authRequired'
    | 'personalApiKeyInvalid'
    | 'modelListUnavailable'
    | 'modelListInvalid'
    | 'modelListEmpty'
    | 'defaultModelUnavailable'
    | 'openCodeConfigInvalid'
    | 'codexConfigInvalid'
    | 'codexModelListEmpty'
    | 'reasoningPolicyUnavailable'
    | 'reasoningPolicyInvalid'
    | 'reasoningPolicyForbidden'
    | 'cronModelUnavailable'
    | 'cronReasoningEffortUnavailable'
    | 'assistantRuntimeUnsupported';
};

export type HTHModelPricingDescriptionsRequest = {
  modelIds: string[];
};

export type HTHModelPricingDescriptionsResult = {
  descriptions: Record<string, string>;
};

export type HTHQuotaWalletSummary = {
  remain_quota: number;
  used_quota: number;
  display?: string;
};

export type HTHQuotaSubscriptionItem = {
  id: number;
  plan_id: number;
  amount_total: number;
  amount_used: number;
  amount_available: number;
  amount_available_display?: string;
  end_time: number;
};

export type HTHQuotaSubscriptionGroup = {
  group_key: 'enterprise' | 'personal';
  group_name: string;
  amount_total: number;
  amount_used: number;
  amount_available: number;
  amount_available_display?: string;
  items: HTHQuotaSubscriptionItem[];
};

export type HTHQuotaSummary = {
  wallet: HTHQuotaWalletSummary;
  subscriptions: HTHQuotaSubscriptionGroup[];
  total_available: number;
  total_available_display?: string;
  quota_apply_url?: string;
  refreshed_at: number;
};

export type HTHCheckinResult = {
  quota_awarded: number;
  quota_awarded_display?: string;
  checkin_date: string;
};

export type HTHCheckinStatus = {
  enabled: boolean;
  checked_in_today: boolean;
  quota_awarded: number;
  quota_awarded_display?: string;
  checkin_date?: string;
  next_checkin_at?: number;
};
