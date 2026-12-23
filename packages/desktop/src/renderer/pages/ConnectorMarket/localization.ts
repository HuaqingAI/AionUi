/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ConnectorCatalogItem, ConnectorInstallWarningCode } from '@/common/types/agent/connector';

const isChineseLanguage = (language: string): boolean => language.toLowerCase().startsWith('zh');

export const replaceConnectorBrand = (value: string): string => value.replace(/WorkBuddy/gi, '华青智能助手');

export const getLocalizedConnectorName = (item: ConnectorCatalogItem, language: string): string => {
  if (isChineseLanguage(language))
    return replaceConnectorBrand(item.display?.nameZh || item.display?.name || item.name);
  return replaceConnectorBrand(item.display?.nameEn || item.display?.name || item.name);
};

export const getLocalizedConnectorDescription = (item: ConnectorCatalogItem, language: string): string => {
  if (isChineseLanguage(language)) {
    return replaceConnectorBrand(item.display?.descriptionZh || item.display?.descriptionEn || item.description || '');
  }
  return replaceConnectorBrand(item.display?.descriptionEn || item.display?.descriptionZh || item.description || '');
};

const readExamples = (value: unknown, key: string): string[] => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  const entries = (value as Record<string, unknown>)[key];
  return Array.isArray(entries) ? entries.filter((entry): entry is string => typeof entry === 'string') : [];
};

export const getLocalizedConnectorExamples = (
  item: ConnectorCatalogItem,
  language: string,
  plugin?: Record<string, unknown>
): string[] => {
  const display = item.display;
  const pluginExtensions = plugin?.extensions;
  const workbuddy =
    pluginExtensions && typeof pluginExtensions === 'object' && !Array.isArray(pluginExtensions)
      ? (pluginExtensions as Record<string, unknown>)['ai.workbuddy']
      : undefined;
  const rawDisplay =
    workbuddy && typeof workbuddy === 'object' && !Array.isArray(workbuddy)
      ? (workbuddy as Record<string, unknown>).display
      : undefined;
  const examplesZh = display?.examplesZh ?? readExamples(rawDisplay, 'examples_zh');
  const examplesEn = display?.examplesEn ?? readExamples(rawDisplay, 'examples_en');
  const examples = isChineseLanguage(language)
    ? examplesZh.length > 0
      ? examplesZh
      : examplesEn
    : examplesEn.length > 0
      ? examplesEn
      : examplesZh;
  return examples.map(replaceConnectorBrand);
};

export const getConnectorSearchText = (item: ConnectorCatalogItem): string =>
  [
    item.name,
    item.description,
    item.display?.name,
    item.display?.nameEn,
    item.display?.nameZh,
    item.display?.descriptionEn,
    item.display?.descriptionZh,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

const connectorInstallWarningKeys: Record<ConnectorInstallWarningCode, string> = {
  credentials_required: 'settings.connectorMarket.installWarningCredentials',
  codex_sse_unsupported: 'settings.connectorMarket.installWarningCodexSse',
  codex_configuration_unsupported: 'settings.connectorMarket.installWarningCodexConfig',
  managed_node_unavailable: 'settings.connectorMarket.installWarningManagedNode',
  managed_npm_unavailable: 'settings.connectorMarket.installWarningManagedNpm',
};

export const getConnectorInstallWarningKeys = (codes: ConnectorInstallWarningCode[] | undefined): string[] =>
  [...new Set(codes ?? [])]
    .map((code) => connectorInstallWarningKeys[code])
    .filter((key): key is string => Boolean(key));
