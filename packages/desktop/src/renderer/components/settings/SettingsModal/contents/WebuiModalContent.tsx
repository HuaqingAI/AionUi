/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { WEBUI_DEFAULT_PORT } from '@/common/config/constants';
import { shell, webui, type IWebUIStatus } from '@/common/adapter/ipcBridge';
import { configService } from '@/common/config/configService';
import AionScrollArea from '@/renderer/components/base/AionScrollArea';
import { isElectronDesktop } from '@/renderer/utils/platform';
import { copyText } from '@/renderer/utils/ui/clipboard';
import { Alert, Button, Message, Switch, Tooltip } from '@arco-design/web-react';
import { CheckOne, Copy, Earth, Refresh } from '@icon-park/react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSettingsViewMode } from '../settingsViewContext';
import PreferenceRow from './SystemModalContent/PreferenceRow';

const ALLOW_REMOTE_KEY = 'webui.desktop.allowRemote';

const WebuiModalContent: React.FC = () => {
  const { t } = useTranslation();
  const isPageMode = useSettingsViewMode() === 'page';
  const isDesktop = isElectronDesktop();
  const [status, setStatus] = useState<IWebUIStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [allowRemote, setAllowRemote] = useState(configService.get(ALLOW_REMOTE_KEY) === true);
  const [pairing, setPairing] = useState<{ code: string; expires_at_ms: number } | null>(null);
  const [pairingLoading, setPairingLoading] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [serverRevision, setServerRevision] = useState(0);
  const pairingRequest = useRef(0);
  const pairingInFlight = useRef(false);
  const statusRevision = useRef(0);

  const clearPairing = useCallback(() => {
    pairingRequest.current += 1;
    pairingInFlight.current = false;
    setPairing(null);
    setPairingLoading(false);
  }, []);

  const loadStatus = useCallback(async () => {
    const revision = statusRevision.current;
    const snapshot = await webui.getStatus.invoke();
    if (revision !== statusRevision.current) return;
    setStatus(snapshot);
    if (snapshot.running) setAllowRemote(snapshot.allowRemote);
  }, []);

  useEffect(() => {
    if (!isDesktop) return;
    void loadStatus()
      .catch(() => Message.error(t('settings.webui.operationFailed')))
      .finally(() => setLoading(false));
    return webui.statusChanged.on((data) => {
      statusRevision.current += 1;
      if (!data.running) {
        clearPairing();
        setServerRevision((revision) => revision + 1);
        setStatus((previous) =>
          previous ? { ...previous, running: false, publicUrl: undefined, tunnelState: 'disabled' } : null
        );
        return;
      }
      setStatus((previous) => ({
        adminUsername: previous?.adminUsername ?? '',
        ...previous,
        ...data,
        running: true,
        port: data.port ?? WEBUI_DEFAULT_PORT,
        localUrl: data.localUrl ?? `http://localhost:${WEBUI_DEFAULT_PORT}`,
        allowRemote: data.allowRemote ?? previous?.allowRemote ?? false,
        publicUrl: data.publicUrl,
      }));
    });
  }, [clearPairing, isDesktop, loadStatus, t]);

  const handleToggle = async (enabled: boolean) => {
    if (busy || loading) return;
    clearPairing();
    setBusy(true);
    try {
      if (enabled) {
        const revision = statusRevision.current;
        const result = await webui.start.invoke({ port: WEBUI_DEFAULT_PORT, allowRemote });
        if (revision === statusRevision.current) {
          setAllowRemote(result.allowRemote);
          setStatus((previous) => ({
            ...previous,
            ...result,
            running: true,
            adminUsername: previous?.adminUsername ?? '',
          }));
        }
        Message.success(t('settings.webui.startSuccess'));
      } else {
        await webui.stop.invoke();
        setStatus((previous) =>
          previous ? { ...previous, running: false, publicUrl: undefined, tunnelState: 'disabled' } : null
        );
        Message.success(t('settings.webui.stopSuccess'));
      }
    } catch {
      await loadStatus().catch((): void => {});
      Message.error(t('settings.webui.operationFailed'));
    } finally {
      setBusy(false);
    }
  };

  const handleAllowRemoteChange = async (checked: boolean) => {
    if (busy || loading) return;
    clearPairing();
    const previous = allowRemote;
    setBusy(true);
    setAllowRemote(checked);
    try {
      await configService.set(ALLOW_REMOTE_KEY, checked);
      if (status?.running) {
        const revision = statusRevision.current;
        const result = await webui.start.invoke({ port: status.port, allowRemote: checked });
        if (revision === statusRevision.current) setStatus({ ...status, ...result, running: true });
        Message.success(t('settings.webui.restartSuccess'));
      }
    } catch {
      setAllowRemote(previous);
      await configService.set(ALLOW_REMOTE_KEY, previous).catch((): void => {});
      await loadStatus().catch((): void => {});
      Message.error(t('settings.webui.operationFailed'));
    } finally {
      setBusy(false);
    }
  };

  const copy = async (value: string) => {
    try {
      await copyText(value);
      Message.success(t('common.copySuccess'));
    } catch {
      Message.error(t('settings.webui.operationFailed'));
    }
  };

  const accessUrl = status?.allowRemote && status.networkUrl ? status.networkUrl : status?.localUrl;
  const publicUrl = status?.running && status.tunnelState === 'ready' ? status.publicUrl : undefined;
  let publicStatus: string | null = null;
  if (status?.running) {
    switch (status.tunnelState) {
      case 'disabled':
      case 'ready':
        break;
      case 'unavailable':
      case undefined:
        publicStatus = t('settings.webui.publicUnavailable');
        break;
      case 'waitingPreviousInstance':
        publicStatus = t('settings.webui.publicWaiting');
        break;
      case 'expired':
        publicStatus = t('settings.webui.publicExpired');
        break;
      case 'error':
        if (status.tunnelErrorCode === 'signInRequired') publicStatus = t('settings.webui.publicSignIn');
        else if (status.tunnelErrorCode === 'binaryUnavailable') publicStatus = t('settings.webui.publicBinaryMissing');
        else publicStatus = t('settings.webui.publicFailed');
        break;
      default:
        publicStatus = t('settings.webui.publicConnecting');
    }
  }
  const pairingReady = isDesktop && status?.running === true && !busy && !loading;
  const generatePairingCode = useCallback(async () => {
    if (!pairingReady || pairingInFlight.current) return;
    const request = ++pairingRequest.current;
    pairingInFlight.current = true;
    setPairing(null);
    setPairingLoading(true);
    try {
      const result = await webui.generatePairingCode.invoke();
      if (request !== pairingRequest.current) return;
      if (!/^[0-9]{6}$/.test(result.code) || result.expires_at_ms <= Date.now()) {
        throw new Error('Invalid remote pairing code');
      }
      setNow(Date.now());
      setPairing(result);
    } catch {
      if (request !== pairingRequest.current) return;
      setPairing(null);
      Message.error(t('settings.webui.pairingGenerateFailed'));
    } finally {
      if (request === pairingRequest.current) {
        pairingInFlight.current = false;
        setPairingLoading(false);
      }
    }
  }, [pairingReady, t]);

  useEffect(() => {
    clearPairing();
    if (pairingReady) void generatePairingCode();
    return () => {
      pairingRequest.current += 1;
      pairingInFlight.current = false;
    };
  }, [clearPairing, generatePairingCode, pairingReady, serverRevision]);

  useEffect(() => {
    if (!pairingReady || !pairing) return;
    const timer = setInterval(() => {
      const currentTime = Date.now();
      setNow(currentTime);
      if (currentTime >= pairing.expires_at_ms) void generatePairingCode();
    }, 1000);
    return () => clearInterval(timer);
  }, [generatePairingCode, pairing, pairingReady]);

  const pairingSeconds = pairing ? Math.max(0, Math.ceil((pairing.expires_at_ms - now) / 1000)) : 0;

  if (!isDesktop) {
    return (
      <Alert
        type='info'
        title={t('settings.webui.browserNotSupported')}
        content={t('settings.webui.browserNotSupportedDesc')}
      />
    );
  }

  return (
    <AionScrollArea className='flex-1 min-h-0 pb-16px' disableOverflow={isPageMode}>
      <div className='space-y-12px px-[12px] md:px-[28px]'>
        <h2 className='text-20px font-bold text-t-primary m-0'>{t('settings.webui')}</h2>
        <div className='space-y-6px'>
          <p className='m-0 text-13px text-t-secondary leading-relaxed'>{t('settings.webui.description')}</p>
          <div className='flex flex-wrap gap-x-12px gap-y-6px'>
            {[t('settings.webui.enable'), t('settings.webui.accessUrl'), t('settings.webui.allowRemote')].map(
              (label, index) => (
                <div key={label} className='inline-flex items-center gap-6px'>
                  <span className='inline-flex items-center justify-center w-16px h-16px rd-50% text-10px font-600 bg-[rgba(var(--primary-6),0.12)] text-[rgb(var(--primary-6))]'>
                    {index + 1}
                  </span>
                  <CheckOne theme='outline' size='12' className='text-[rgb(var(--primary-6))]' />
                  <span className='text-12px text-t-secondary'>{label}</span>
                </div>
              )
            )}
          </div>
        </div>
        <div className='px-[12px] md:px-[28px] py-14px bg-2 rd-16px'>
          <div className='mb-8px rd-10px border border-line bg-fill-1 px-10px py-8px flex items-start gap-6px'>
            <Earth theme='outline' size='16' className='mt-1px text-[rgb(var(--primary-6))]' />
            <div className='text-12px text-t-secondary leading-relaxed'>{t('settings.webui.featureRemoteDesc')}</div>
          </div>
          <PreferenceRow label={t('settings.webui.enable')}>
            <div className='flex items-center gap-8px'>
              {busy ? (
                <span className='text-12px text-warning'>{t('settings.webui.starting')}</span>
              ) : status?.running ? (
                <span className='text-12px text-success'>{t('settings.webui.running')}</span>
              ) : null}
              <Switch checked={status?.running === true} loading={busy || loading} onChange={handleToggle} />
            </div>
          </PreferenceRow>
          {status?.running && accessUrl && (
            <PreferenceRow label={t('settings.webui.accessUrl')}>
              <div className='flex items-center gap-8px min-w-0'>
                <Button
                  type='text'
                  className='font-mono'
                  onClick={() =>
                    void shell.openExternal
                      .invoke(accessUrl)
                      .catch(() => Message.error(t('settings.webui.operationFailed')))
                  }
                >
                  {accessUrl}
                </Button>
                <Tooltip content={t('common.copy')}>
                  <Button type='text' size='mini' aria-label={t('common.copy')} onClick={() => void copy(accessUrl)}>
                    <Copy size={16} />
                  </Button>
                </Tooltip>
              </div>
            </PreferenceRow>
          )}
          {publicUrl && (
            <PreferenceRow label={t('settings.webui.publicUrl')}>
              <div className='flex items-center gap-8px min-w-0'>
                <Button
                  type='text'
                  className='font-mono'
                  onClick={() =>
                    void shell.openExternal
                      .invoke(publicUrl)
                      .catch(() => Message.error(t('settings.webui.operationFailed')))
                  }
                >
                  {publicUrl}
                </Button>
                <Tooltip content={t('common.copy')}>
                  <Button
                    type='text'
                    size='mini'
                    aria-label={t('settings.webui.publicUrl')}
                    onClick={() => void copy(publicUrl)}
                  >
                    <Copy size={16} />
                  </Button>
                </Tooltip>
              </div>
            </PreferenceRow>
          )}
          {publicStatus && (
            <p role='status' className='m-0 text-12px text-t-secondary'>
              {publicStatus}
            </p>
          )}
          <PreferenceRow label={t('settings.webui.lanAccess')}>
            <Switch checked={allowRemote} disabled={busy || loading} onChange={handleAllowRemoteChange} />
          </PreferenceRow>
        </div>
        <div className='px-[12px] md:px-[28px] py-14px bg-2 rd-16px space-y-12px'>
          <h3 className='m-0 text-14px font-600 text-t-primary'>{t('settings.webui.pairingTitle')}</h3>
          <p className='m-0 text-12px text-t-secondary leading-relaxed'>
            {status?.running ? t('settings.webui.pairingDescription') : t('settings.webui.pairingIdle')}
          </p>
          {status?.running && (
            <div>
              <PreferenceRow label={`${t('settings.webui.pairingCode')}:`}>
                <div className='inline-flex items-center gap-6px rd-100px bg-fill-1 px-10px py-4px'>
                  {pairingLoading || busy ? (
                    <span className='text-13px text-t-secondary'>{t('common.loading')}</span>
                  ) : pairing ? (
                    <code
                      className='text-14px font-mono font-500 text-t-primary select-text'
                      aria-label={t('settings.webui.pairingCode')}
                    >
                      {pairing.code}
                    </code>
                  ) : (
                    <span className='text-13px text-t-secondary'>{t('settings.webui.pairingGenerateFailed')}</span>
                  )}
                  {pairing && (
                    <Tooltip content={t('common.copy')}>
                      <Button
                        type='text'
                        size='mini'
                        className='rd-100px !px-4px inline-flex items-center !h-24px'
                        disabled={busy || pairingLoading}
                        aria-label={t('common.copy')}
                        onClick={() => void copy(pairing.code)}
                      >
                        <Copy size={14} />
                      </Button>
                    </Tooltip>
                  )}
                  <Tooltip content={t('settings.webui.pairingRefresh')}>
                    <Button
                      type='text'
                      size='mini'
                      className='rd-100px !px-4px inline-flex items-center !h-24px'
                      disabled={!pairingReady || pairingLoading}
                      aria-label={t('settings.webui.pairingRefresh')}
                      onClick={() => void generatePairingCode()}
                    >
                      <Refresh size={14} />
                    </Button>
                  </Tooltip>
                </div>
              </PreferenceRow>
              {pairing && (
                <p className='m-0 text-12px text-t-tertiary'>
                  {t('settings.webui.pairingExpires', { seconds: pairingSeconds })}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </AionScrollArea>
  );
};

export default WebuiModalContent;
