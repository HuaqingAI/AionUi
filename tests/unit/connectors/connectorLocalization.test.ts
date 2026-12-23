/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it } from 'vitest';
import type { ConnectorCatalogItem } from '@/common/types/agent/connector';
import {
  getConnectorSearchText,
  getLocalizedConnectorDescription,
  getLocalizedConnectorName,
} from '@/renderer/pages/ConnectorMarket/localization';

const connector: ConnectorCatalogItem = {
  id: 'tdx-connector',
  name: 'tdx-connector',
  description: 'Query global stock data via Tongdaxin MCP.',
  display: {
    name: '通达信',
    nameEn: 'Tongdaxin Finance',
    nameZh: '通达信',
    descriptionEn: 'Query global stock data via Tongdaxin MCP.',
    descriptionZh: '通过通达信 MCP 查询全球股票行情数据。',
  },
  hasMcp: true,
  hasCli: false,
  hasSkills: false,
  hasIcon: true,
  hasTokenSchema: false,
  skillCount: 0,
};

describe('connector marketplace localization', () => {
  it('uses Chinese display metadata for Chinese interfaces', () => {
    expect(getLocalizedConnectorName(connector, 'zh-CN')).toBe('通达信');
    expect(getLocalizedConnectorDescription(connector, 'zh-CN')).toBe('通过通达信 MCP 查询全球股票行情数据。');
  });

  it('uses English display metadata and searches both languages', () => {
    expect(getLocalizedConnectorName(connector, 'en-US')).toBe('Tongdaxin Finance');
    expect(getLocalizedConnectorDescription(connector, 'en-US')).toBe('Query global stock data via Tongdaxin MCP.');
    expect(getConnectorSearchText(connector)).toContain('通达信');
    expect(getConnectorSearchText(connector)).toContain('tongdaxin finance');
  });

  it('falls back to marketplace metadata when display metadata is absent', () => {
    const withoutDisplay = { ...connector, display: undefined };
    expect(getLocalizedConnectorName(withoutDisplay, 'zh-CN')).toBe('tdx-connector');
    expect(getLocalizedConnectorDescription(withoutDisplay, 'zh-CN')).toBe(
      'Query global stock data via Tongdaxin MCP.'
    );
  });

  it('uses the local product name in connector descriptions', () => {
    const branded = {
      ...connector,
      description: 'WorkBuddy connector',
      display: { descriptionZh: 'WorkBuddy 数据连接' },
    };
    expect(getLocalizedConnectorDescription(branded, 'zh-CN')).toBe('华青智能助手 数据连接');
  });
});
