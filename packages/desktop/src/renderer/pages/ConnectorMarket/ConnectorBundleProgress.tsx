/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { ipcBridge } from '@/common';
import { formatByteSize } from '@/renderer/services/i18n/format';
import { Progress, Spin } from '@arco-design/web-react';
import React from 'react';
import { useTranslation } from 'react-i18next';
import useSWR from 'swr';

const ConnectorBundleProgress: React.FC<{ initial?: boolean }> = ({ initial = false }) => {
  const { t, i18n } = useTranslation();
  const { data } = useSWR('connectors.bundle-status', () => ipcBridge.connectors.bundleStatus.invoke(), {
    refreshInterval: 500,
    dedupingInterval: 0,
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    shouldRetryOnError: false,
  });
  const downloading = data?.phase === 'downloading';
  const total = data?.totalBytes;
  const percent = total ? Math.min(100, Math.floor(((data?.downloadedBytes ?? 0) / total) * 100)) : 0;

  return (
    <div
      className='w-full max-w-480px mx-auto flex flex-col items-center gap-16px px-16px py-32px'
      role='status'
      aria-live='polite'
    >
      <Spin />
      <div className='text-14px font-500 text-t-primary'>
        {downloading
          ? t('settings.connectorMarket.downloading')
          : initial || data?.phase === 'initializing'
            ? t('settings.connectorMarket.initializing')
            : t('settings.connectorSettings.checkingUpdates')}
      </div>
      {(downloading || (initial && data?.phase === 'idle')) && (
        <p className='m-0 text-13px leading-relaxed text-center text-t-secondary'>
          {t('settings.connectorMarket.firstDownloadHint')}
        </p>
      )}
      {downloading && (
        <div className='w-full flex flex-col gap-8px'>
          {total ? (
            <Progress percent={percent} showText={false} aria-label={t('settings.connectorMarket.downloading')} />
          ) : null}
          <div className='text-12px text-center text-t-secondary'>
            {total
              ? t('settings.connectorMarket.downloadProgress', {
                  downloaded: formatByteSize(data.downloadedBytes, i18n.language),
                  total: formatByteSize(total, i18n.language),
                })
              : t('settings.connectorMarket.downloadedSize', {
                  downloaded: formatByteSize(data.downloadedBytes, i18n.language),
                })}
          </div>
        </div>
      )}
    </div>
  );
};

export default ConnectorBundleProgress;
