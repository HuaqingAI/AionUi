/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

export type ConnectorCapability = 'mcp' | 'cli' | 'skills';

export type ConnectorBundleStatus = {
  phase: 'idle' | 'downloading' | 'initializing' | 'ready' | 'error';
  downloadedBytes: number;
  totalBytes?: number;
  error?: string;
};

export type ConnectorInstallStatus =
  | 'installed'
  | 'needs_credentials'
  | 'needs_auth'
  | 'unsupported'
  | 'broken'
  | 'update_available';

export type ConnectorInstallWarningCode =
  | 'credentials_required'
  | 'codex_sse_unsupported'
  | 'codex_configuration_unsupported'
  | 'managed_node_unavailable'
  | 'managed_npm_unavailable';

export type ConnectorDisplay = {
  name?: string;
  nameEn?: string;
  nameZh?: string;
  descriptionEn?: string;
  descriptionZh?: string;
  examplesEn?: string[];
  examplesZh?: string[];
};

export type ConnectorCatalogItem = {
  id: string;
  name: string;
  version?: string;
  description?: string;
  display?: ConnectorDisplay;
  iconPath?: string;
  hasMcp: boolean;
  hasCli: boolean;
  hasSkills: boolean;
  hasIcon: boolean;
  hasTokenSchema: boolean;
  skillCount: number;
  installed?: boolean;
  installedVersion?: string;
  status?: ConnectorInstallStatus;
  updateAvailable?: boolean;
};

export type ConnectorDetail = ConnectorCatalogItem & {
  plugin?: Record<string, unknown>;
  mcp?: Record<string, unknown>;
  cli?: Record<string, unknown>;
  tokenSchema?: Record<string, unknown>;
  skillNames: string[];
  bundleSha256: string;
  iconDataUrl?: string;
};

export type ConnectorCatalogResponse = {
  items: ConnectorCatalogItem[];
  total: number;
  bundleSha256: string;
  origin: 'builtin' | 'remote';
};

export type ConnectorInstallRequest = {
  connectorId: string;
  installMcp?: boolean;
  installCli?: boolean;
  installSkills?: boolean;
  credentials?: Record<string, string>;
};

export type ConnectorCredentialsUpdateRequest = {
  connectorId: string;
  credentials: Record<string, string>;
};

export type ConnectorInstallResult = {
  connectorId: string;
  status: ConnectorInstallStatus;
  installedVersion?: string;
  skillsInstalled: string[];
  mcpServers: string[];
  cliInstalled: boolean;
  warnings: string[];
  warningCodes: ConnectorInstallWarningCode[];
};

export type ConnectorCredentialsUpdateResult = {
  warnings: string[];
  warningCodes: ConnectorInstallWarningCode[];
};

export type ConnectorUninstallResult = { success: true } | { success: false; errorCode: 'directory_in_use' };

export type ConnectorIconResponse = {
  dataUrl?: string;
};

export type ConnectorInstalledItem = ConnectorCatalogItem & {
  installedAt: number;
  installedMcpServers: string[];
  openCodeToolSettings?: Record<string, boolean | null>;
  installedSkills: string[];
  cliInstalled: boolean;
  sourceBundleSha256: string;
};

export type ConnectorUpdateCheckResult = {
  checkedAt: number;
  changed: boolean;
  bundleSha256: string;
  updates: ConnectorCatalogItem[];
};
