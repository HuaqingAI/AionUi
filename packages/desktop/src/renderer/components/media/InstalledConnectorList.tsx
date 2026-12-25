/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { ipcBridge } from '@/common';
import type { ConnectorInstalledItem } from '@/common/types/agent/connector';
import ConnectorIcon from '@/renderer/pages/ConnectorMarket/ConnectorIcon';
import { getLocalizedConnectorName } from '@/renderer/pages/ConnectorMarket/localization';
import { Checkbox } from '@arco-design/web-react';
import React from 'react';
import { useTranslation } from 'react-i18next';
import useSWR from 'swr';

/** Share installed connector data with the connector settings page. */
export const useInstalledConnectors = (): ConnectorInstalledItem[] => {
  const { data } = useSWR('connectors.installed', async () => ipcBridge.connectors.installed.invoke(), {
    shouldRetryOnError: false,
  });
  return data ?? [];
};

/** Installed connectors apply globally and cannot be disabled per conversation. */
const InstalledConnectorList: React.FC<{ items: ConnectorInstalledItem[]; showSelection?: boolean }> = ({
  items,
  showSelection = true,
}) => {
  const { t, i18n } = useTranslation();
  return (
    <div
      className='box-border max-h-320px w-260px max-w-[calc(100vw-64px)] overflow-y-auto px-12px py-4px'
      role='group'
      aria-label={t('settings.connectors')}
    >
      {items.map((item) => {
        const name = getLocalizedConnectorName(item, i18n.language);
        const label = (
          <span className='flex min-w-0 items-center gap-8px text-13px leading-20px text-t-primary' title={name}>
            <ConnectorIcon item={item} size={20} />
            <span className='truncate'>{name}</span>
          </span>
        );
        return (
          <div key={item.id} className='box-border flex min-h-32px items-center py-4px'>
            {showSelection ? (
              <Checkbox
                checked
                disabled
                className='min-w-0 !flex !w-full !flex-row-reverse items-center !gap-8px [&_.arco-checkbox-mask-wrapper]:top-0 [&_.arco-checkbox-text]:min-w-0 [&_.arco-checkbox-text]:flex-1 [&_.arco-checkbox-text]:!p-0'
              >
                {label}
              </Checkbox>
            ) : (
              label
            )}
          </div>
        );
      })}
    </div>
  );
};

export default InstalledConnectorList;
