/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { ipcBridge } from '@/common';
import type { ConnectorInstalledItem } from '@/common/types/agent/connector';
import { Button, Empty, Message, Spin, Tag } from '@arco-design/web-react';
import { Delete } from '@icon-park/react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import useSWR, { useSWRConfig } from 'swr';
import ConnectorIcon from '../../ConnectorMarket/ConnectorIcon';
import ConnectorBundleProgress from '../../ConnectorMarket/ConnectorBundleProgress';
import ConnectorCredentialsModal, {
  getConnectorCredentialFields,
} from '../../ConnectorMarket/ConnectorCredentialsModal';
import {
  getConnectorInstallWarningKeys,
  getLocalizedConnectorDescription,
  getLocalizedConnectorName,
} from '../../ConnectorMarket/localization';
import SettingsPageWrapper from '../components/SettingsPageWrapper';
import SettingsPageHeader from '../components/SettingsPageHeader';
import styles from './ConnectorSettings.module.css';

const ConnectorRow: React.FC<{
  item: ConnectorInstalledItem;
  onUninstall: () => void;
  onUpgrade: () => void;
  onConfigure: () => void;
  configureLoading: boolean;
  configureDisabled: boolean;
}> = ({ item, onUninstall, onUpgrade, onConfigure, configureLoading, configureDisabled }) => {
  const { t, i18n } = useTranslation();
  const name = getLocalizedConnectorName(item, i18n.language);
  const description =
    getLocalizedConnectorDescription(item, i18n.language) || t('settings.connectorMarket.noDescription');
  const version = (item.installedVersion ?? item.version)?.split('+')[0] || '-';
  return (
    <div
      role='listitem'
      className={`${styles.row} grid items-start gap-12px sm:gap-16px p-14px bg-base rd-12px border border-transparent hover:border-border-2 transition-colors`}
    >
      <div className='shrink-0 mt-2px'>
        <ConnectorIcon item={item} size={40} />
      </div>
      <div className='min-w-0 flex-1 flex flex-col justify-center gap-4px'>
        <div className={`${styles.identityHeader} flex min-w-0 items-center gap-8px`}>
          <h3 className='min-w-0 text-14px font-semibold text-t-primary/90 truncate m-0' title={name}>
            {name}
          </h3>
          <div
            className={`${styles.metadata} flex shrink-0 items-center gap-6px whitespace-nowrap text-12px text-t-secondary`}
          >
            <span>
              {version}
              {item.installedSkills.length > 0 &&
                ` · ${t('settings.connectorMarket.skillsCount', { count: item.installedSkills.length })}`}
            </span>
            {item.hasCli && (
              <Tag size='small' className='!font-normal'>
                {t('settings.connectorMarket.cli')}
              </Tag>
            )}
            {item.hasMcp && (
              <Tag size='small' className='!font-normal'>
                {t('settings.connectorMarket.mcp')}
              </Tag>
            )}
          </div>
        </div>
        <p className='text-13px text-t-secondary leading-relaxed truncate m-0' title={description}>
          {description}
        </p>
      </div>
      <div className={`${styles.rowActions} flex shrink-0 self-center items-center gap-8px`}>
        {item.hasTokenSchema && (
          <Button loading={configureLoading} disabled={configureDisabled} onClick={onConfigure}>
            {t('settings.connectorSettings.configure')}
          </Button>
        )}
        {item.updateAvailable && (
          <Button type='primary' onClick={onUpgrade}>
            {t('settings.connectorSettings.upgrade')}
          </Button>
        )}
        <Button
          type='text'
          shape='square'
          className={`${styles.uninstallButton} !text-t-tertiary hover:!text-danger-6 hover:!bg-danger-1 !rd-6px`}
          icon={<Delete size={16} aria-hidden='true' />}
          aria-label={t('settings.connectorSettings.uninstall')}
          title={t('settings.connectorSettings.uninstall')}
          onClick={onUninstall}
        />
      </div>
    </div>
  );
};

const ConnectorSettings: React.FC = () => {
  const { t } = useTranslation();
  const { mutate: mutateCache } = useSWRConfig();
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const checkingRef = useRef(false);
  const [configuringId, setConfiguringId] = useState<string | null>(null);
  const configuringRef = useRef(false);
  const mountedRef = useRef(true);
  const [credentialConnector, setCredentialConnector] = useState<{
    id: string;
    schema: Record<string, unknown>;
  } | null>(null);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const { data, error, isLoading, mutate } = useSWR<ConnectorInstalledItem[]>(
    'connectors.installed',
    () => ipcBridge.connectors.installed.invoke(),
    // A refreshed catalog can restore icons even when the installed metadata is unchanged.
    { compare: Object.is }
  );
  const uninstall = useCallback(
    async (item: ConnectorInstalledItem) => {
      try {
        const result = await ipcBridge.connectors.uninstall.invoke({ id: item.id });
        if (!result.success) {
          Message.error(t('settings.connectorSettings.directoryInUse'));
          return;
        }
        Message.success(t('settings.connectorSettings.uninstallSuccess'));
        await mutate();
      } catch {
        Message.error(t('settings.connectorSettings.uninstallFailed'));
      }
    },
    [mutate, t]
  );
  const upgrade = useCallback(
    async (item: ConnectorInstalledItem) => {
      try {
        await ipcBridge.connectors.install.invoke({
          connectorId: item.id,
          installMcp: item.hasMcp,
          installCli: item.hasCli,
        });
        Message.success(t('settings.connectorSettings.upgradeSuccess'));
        await mutate();
      } catch {
        Message.error(t('settings.connectorSettings.upgradeFailed'));
      }
    },
    [mutate, t]
  );
  const checkUpdates = async (): Promise<void> => {
    if (checkingRef.current) return;
    checkingRef.current = true;
    setCheckingUpdates(true);
    try {
      const result = await ipcBridge.connectors.checkUpdates.invoke();
      await Promise.all([mutate(), mutateCache('connectors.catalog', undefined, { revalidate: true })]);
      Message.success(
        result.updates.length > 0
          ? t('settings.connectorSettings.updatesAvailable', { count: result.updates.length })
          : result.changed
            ? t('settings.connectorSettings.catalogUpdated')
            : t('settings.connectorSettings.upToDate')
      );
    } catch {
      Message.error(t('settings.connectorSettings.checkUpdatesFailed'));
    } finally {
      checkingRef.current = false;
      setCheckingUpdates(false);
    }
  };
  const configure = async (item: ConnectorInstalledItem): Promise<void> => {
    if (configuringRef.current) return;
    configuringRef.current = true;
    setConfiguringId(item.id);
    try {
      const schema = await ipcBridge.connectors.credentialsSchema.invoke({ id: item.id });
      if (!mountedRef.current) return;
      if (getConnectorCredentialFields(schema).length === 0) {
        Message.error(t('settings.connectorMarket.credentialsUnavailable'));
        return;
      }
      setCredentialConnector({ id: item.id, schema });
    } catch {
      if (mountedRef.current) Message.error(t('settings.connectorSettings.credentialsLoadFailed'));
    } finally {
      configuringRef.current = false;
      if (mountedRef.current) setConfiguringId(null);
    }
  };
  const saveCredentials = async (credentials: Record<string, string>): Promise<void> => {
    if (!credentialConnector) return;
    const result = await ipcBridge.connectors.updateCredentials.invoke({
      connectorId: credentialConnector.id,
      credentials,
    });
    if (!mountedRef.current) return;
    if (result.warnings.length > 0) {
      const warningMessages = getConnectorInstallWarningKeys(result.warningCodes).map((key) => t(key));
      Message.warning(
        warningMessages.length > 0
          ? warningMessages.join(' ')
          : t('settings.connectorSettings.credentialsSavedWithWarnings')
      );
    } else Message.success(t('common.saveSuccess'));
    void mutate().catch((): void => undefined);
  };

  return (
    <SettingsPageWrapper contentClassName='max-w-1200px'>
      <div className={`${styles.page} flex flex-col gap-16px`}>
        <SettingsPageHeader
          data-testid='connectors-header'
          title={t('settings.connectorSettings.title')}
          description={t('settings.connectorSettings.description')}
          actions={
            <Button
              type='primary'
              size='small'
              className='!h-32px !rounded-8px !px-14px !m-0'
              loading={checkingUpdates}
              disabled={checkingUpdates}
              onClick={() => void checkUpdates()}
            >
              {checkingUpdates
                ? t('settings.connectorSettings.checkingUpdates')
                : t('settings.connectorSettings.checkUpdates')}
            </Button>
          }
        />
        {checkingUpdates && <ConnectorBundleProgress />}
        {isLoading ? (
          <div className='py-48px flex justify-center'>
            <Spin />
          </div>
        ) : error ? (
          <Empty description={t('settings.connectorSettings.loadFailed')} />
        ) : !data || data.length === 0 ? (
          <Empty description={t('settings.connectorSettings.empty')} />
        ) : (
          <div
            role='list'
            aria-label={t('settings.connectorSettings.title')}
            className='flex flex-col gap-8px rounded-12px border border-border-2 bg-2 p-8px md:rounded-16px md:p-10px'
          >
            {data.map((item) => (
              <ConnectorRow
                key={item.id}
                item={item}
                onUninstall={() => void uninstall(item)}
                onUpgrade={() => void upgrade(item)}
                onConfigure={() => void configure(item)}
                configureLoading={configuringId === item.id}
                configureDisabled={configuringId !== null}
              />
            ))}
          </div>
        )}
        {credentialConnector && (
          <ConnectorCredentialsModal
            key={credentialConnector.id}
            schema={credentialConnector.schema}
            onCancel={() => setCredentialConnector(null)}
            onSubmit={saveCredentials}
          />
        )}
      </div>
    </SettingsPageWrapper>
  );
};

export default ConnectorSettings;
