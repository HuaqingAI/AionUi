/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

export type SkillMarketRef = { namespace: string; slug: string };
export type SkillDisplayMetadata = { displayName?: string; iconUrl?: string | null };
export type LocalSkillInfo = SkillDisplayMetadata & {
  name: string;
  description: string;
  location: string;
  relative_location?: string;
  is_auto_inject: boolean;
  is_custom: boolean;
  source: 'builtin' | 'custom' | 'cron' | 'extension';
};
export type SkillMarketSort = 'downloads' | 'stars' | 'updated_at' | 'trending';
export type SkillMarketQuery = {
  page: number;
  pageSize: number;
  keyword?: string;
  category?: string;
  sort?: SkillMarketSort;
};
export type SkillMarketLocalState = {
  state: 'not_installed' | 'installed' | 'conflict' | 'modified' | 'registration_pending';
  localSkillName?: string;
  installedVersion?: string;
};
export type SkillMarketItem = SkillMarketRef & {
  coordinate: string;
  name: string;
  description: string;
  descriptionZh?: string;
  author: string;
  requiresApiKey?: boolean;
  iconUrl: string | null;
  version: string;
  category: string;
  downloads: number | null;
  stars: number | null;
  updatedAt: number | null;
  installation: SkillMarketLocalState;
};
export type SkillMarketPage = {
  items: SkillMarketItem[];
  total: number;
  page: number;
  pageSize: number;
  fetchedAt: number;
  isStale: boolean;
};
export type SkillMarketCategory = { key: string; name: string; nameEn: string };
export type SkillMarketDetailRequest = SkillMarketRef & { language?: string };
export type SkillMarketFilesRequest = SkillMarketRef & { version: string };
export type SkillMarketDownload = { fileName: string; content: string };
export type SkillMarketFileRequest = SkillMarketFilesRequest & { path: string };
export type SkillMarketFile = { path: string; size: number; sha256?: string };
export type SkillMarketFileContent = { path: string; content: string | null };
export type SkillMarketVersion = {
  version: string;
  versionId: number | null;
  createdAt: number | null;
  changelog: string;
};
export type SkillMarketEvaluationItem = { key: string; score: number | null; reason: string; userReason: string };
export type SkillMarketEvaluationDimension = {
  key: 'trust' | 'reliability' | 'adaptability' | 'convention' | 'effectiveness';
  items: SkillMarketEvaluationItem[];
  reason: string;
  userReason: string;
};
export type SkillMarketEvaluation = {
  createdAt: number | null;
  updatedAt: number | null;
  versionId: number | null;
  summary: string;
  userSummary: string;
  dimensions: SkillMarketEvaluationDimension[];
};
export type SkillMarketDetail = SkillMarketItem & {
  readme: string;
  readmeZh: string | null;
  sourceUrl: string | null;
  dependencies: { bins: string[]; env: string[]; platforms: string[] };
  securityReports: Record<string, unknown> | null;
};
export type SkillMarketErrorCode =
  | 'SKILL_MARKET_UNSUPPORTED_ENVIRONMENT'
  | 'SKILL_MARKET_INVALID_REQUEST'
  | 'SKILL_MARKET_NETWORK_ERROR'
  | 'SKILL_MARKET_TIMEOUT'
  | 'SKILL_MARKET_RATE_LIMITED'
  | 'SKILL_MARKET_NOT_FOUND'
  | 'SKILL_MARKET_VERSION_UNAVAILABLE'
  | 'SKILL_MARKET_INVALID_PACKAGE'
  | 'SKILL_MARKET_INTEGRITY_MISMATCH'
  | 'SKILL_MARKET_SIZE_LIMIT_EXCEEDED'
  | 'SKILL_MARKET_NAME_CONFLICT'
  | 'SKILL_MARKET_IDENTITY_CHANGED'
  | 'SKILL_MARKET_BACKEND_UNAVAILABLE'
  | 'SKILL_MARKET_IMPORT_FAILED'
  | 'SKILL_MARKET_REGISTRATION_PENDING';
export type SkillMarketError = {
  code: SkillMarketErrorCode;
  retryable: boolean;
  details?: { retryAfter?: number; localSkillName?: string };
};
export type SkillMarketResult<T> = { success: true; data: T } | { success: false; error: SkillMarketError };
export type SkillMarketPhase =
  | 'queued'
  | 'downloading'
  | 'validating'
  | 'importing'
  | 'registering'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'interrupted'
  | 'registration_pending';
export type SkillMarketOperation = {
  operationId: string;
  coordinate: string;
  version: string;
  phase: SkillMarketPhase;
  progress?: number;
  error?: SkillMarketError;
  localSkillName?: string;
  createdAt: number;
  updatedAt: number;
};
export type SkillMarketInstallRequest = SkillMarketRef & { expectedVersion: string; requestId: string };
export type SkillMarketOperationRequest = { operationId: string };
export type SkillMarketCapabilities = { supported: boolean; installSupported: boolean };

export type SkillImportResult = {
  skill_name: string;
  skill_names?: string[];
  failed?: Array<{
    source_name: string;
    code: string;
    error_path?: string;
    actual_bytes?: number;
    limit_bytes?: number;
    line?: number;
    column?: number;
  }>;
};
export type SkillMutationResult<T> =
  | { success: true; data: T }
  | { success: false; error: { code: string; status: number; details?: unknown } };
