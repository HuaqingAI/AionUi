/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { ipcBridge } from '@/common';
import { Button, Card, Empty, Message, Spin, Tag } from '@arco-design/web-react';
import { ArrowLeft, Puzzle } from '@icon-park/react';
import React, { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router-dom';
import useSWR from 'swr';
import skillMarketStyles from '../SkillMarket/SkillMarket.module.css';
import ConnectorCredentialsModal from './ConnectorCredentialsModal';
import styles from './ConnectorMarket.module.css';
import {
  getConnectorInstallWarningKeys,
  getLocalizedConnectorDescription,
  getLocalizedConnectorExamples,
  getLocalizedConnectorName,
} from './localization';

const ConnectorDetailPage: React.FC = () => {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  const { data, error, isLoading, mutate } = useSWR(id ? ['connector.detail', id] : null, () =>
    ipcBridge.connectors.get.invoke({ id: id as string })
  );
  const [credentialModalVisible, setCredentialModalVisible] = useState(false);
  const [installing, setInstalling] = useState(false);
  const installingRef = useRef(false);
  const examples = data ? getLocalizedConnectorExamples(data, i18n.language, data.plugin) : [];
  const displayVersion = data?.version?.split('+')[0] || '-';
  const install = useCallback(
    async (credentials?: Record<string, string>): Promise<void> => {
      if (!id || installingRef.current) return;
      installingRef.current = true;
      setInstalling(true);
      try {
        const result = await ipcBridge.connectors.install.invoke({
          connectorId: id,
          installMcp: data?.hasMcp,
          installCli: data?.hasCli,
          installSkills: data?.hasSkills,
          credentials,
        });
        if (result.warnings.length > 0) {
          const warningMessages = getConnectorInstallWarningKeys(result.warningCodes).map((key) => t(key));
          Message.warning(
            warningMessages.length > 0 ? warningMessages.join(' ') : t('settings.connectorMarket.installNeedsAction')
          );
        } else Message.success(t('settings.connectorMarket.installSuccess'));
        void mutate().catch((): void => undefined);
      } finally {
        installingRef.current = false;
        setInstalling(false);
      }
    },
    [data?.hasCli, data?.hasMcp, data?.hasSkills, id, mutate, t]
  );

  if (isLoading)
    return (
      <div className={`${skillMarketStyles.page} flex items-center justify-center`}>
        <Spin />
      </div>
    );
  if (error || !data)
    return (
      <div className={skillMarketStyles.page}>
        <Empty description={t('settings.connectorMarket.loadFailed')} />
      </div>
    );

  return (
    <div className={`${skillMarketStyles.page} ${styles.detailPage}`}>
      <div className='mx-auto w-full max-w-900px'>
        <Button
          type='text'
          icon={<ArrowLeft size={16} fill='currentColor' />}
          className={skillMarketStyles.backButton}
          onClick={() => void navigate('/connectors-market')}
        >
          {t('settings.connectorMarket.back')}
        </Button>
        <Card className='mt-16px'>
          <div className={styles.detailHeader}>
            <div className='size-52px rd-12px bg-fill-2 flex items-center justify-center shrink-0'>
              {data.iconDataUrl ? (
                <img
                  src={data.iconDataUrl}
                  alt=''
                  loading='lazy'
                  decoding='async'
                  className='size-40px object-contain'
                />
              ) : (
                <Puzzle theme='outline' size='28' className='text-t-secondary' />
              )}
            </div>
            <div className={`${styles.detailText} min-w-0`}>
              <h1 className='text-22px font-600 m-0'>{getLocalizedConnectorName(data, i18n.language)}</h1>
              <p className='text-13px text-t-secondary mt-8px'>
                {getLocalizedConnectorDescription(data, i18n.language) || t('settings.connectorMarket.noDescription')}
              </p>
              <div className='flex flex-wrap gap-6px mt-12px'>
                {data.hasMcp && <Tag>{t('settings.connectorMarket.mcp')}</Tag>}
                {data.hasCli && <Tag>{t('settings.connectorMarket.cli')}</Tag>}
                {data.hasSkills && <Tag>{t('settings.connectorMarket.skillsCount', { count: data.skillCount })}</Tag>}
                <Tag>
                  {t('settings.connectorMarket.version')} {displayVersion}
                </Tag>
                {data.installed && <Tag color='green'>{t('settings.connectorMarket.installed')}</Tag>}
              </div>
            </div>
            <Button
              type='primary'
              size='small'
              className={`${styles.detailInstallButton} !h-32px !rounded-8px !px-14px !m-0`}
              loading={installing}
              disabled={installing}
              onClick={() => {
                if (data.hasTokenSchema) {
                  setCredentialModalVisible(true);
                } else {
                  void install().catch((): void => {
                    Message.error(t('settings.connectorMarket.installFailed'));
                  });
                }
              }}
            >
              {data.installed ? t('settings.connectorMarket.reinstall') : t('settings.connectorMarket.install')}
            </Button>
          </div>
          {examples.length > 0 && (
            <div className='mt-24px'>
              <div className='font-500 mb-8px'>{t('settings.connectorMarket.recommendedPrompts')}</div>
              <div className='flex flex-col gap-6px text-13px text-t-secondary'>
                {examples.map((example) => (
                  <div key={example} className={`${styles.detailText} px-10px py-8px bg-fill-1 rd-8px`}>
                    {example}
                  </div>
                ))}
              </div>
            </div>
          )}
        </Card>
      </div>
      {credentialModalVisible && (
        <ConnectorCredentialsModal
          key={data.id}
          schema={data.tokenSchema ?? {}}
          onCancel={() => setCredentialModalVisible(false)}
          onSubmit={install}
          submitText={t('settings.connectorMarket.install')}
          submitError={t('settings.connectorMarket.installFailed')}
        />
      )}
    </div>
  );
};

export default ConnectorDetailPage;
