/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { ipcBridge } from '@/common';
import type { SkillMarketOperation } from '@/common/types/agent/skillMarket';
import { uuid } from '@/common/utils/utils';
import AionModal from '@/renderer/components/base/AionModal';
import MarkdownView from '@/renderer/components/Markdown';
import SettingsPageHeader from '@/renderer/pages/settings/components/SettingsPageHeader';
import { formatDate, formatNumber } from '@/renderer/services/i18n/format';
import { base64ToBlob } from '@/renderer/utils/file/base64';
import { triggerBlobDownload } from '@/renderer/utils/file/download';
import { Button, Empty, Progress, Spin, Tabs, Tag, Tooltip } from '@arco-design/web-react';
import { ArrowLeft, Download } from '@icon-park/react';
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import useSWR, { mutate as mutateSWR } from 'swr';
import { MarketError, MarketUnsupported } from './MarketFeedback';
import { SkillMarketIcon } from './SkillMarketCard';
import SkillMarketApiKeyTag from './SkillMarketApiKeyTag';
import SkillMarketFiles from './SkillMarketFiles';
import { SkillMarketEvaluationReport, SkillMarketVersions } from './SkillMarketReports';
import {
  getMarketError,
  isActiveInstallation,
  safeMarketReturnPath,
  skillInstructionsBody,
  SkillMarketRequestError,
  unwrapMarketResult,
} from './marketUi';
import styles from './SkillMarket.module.css';

export default function SkillMarketDetailPage(): React.ReactElement {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const { namespace = '', slug = '' } = useParams<{ namespace: string; slug: string }>();
  const pageRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [mobileActionStyle, setMobileActionStyle] = useState<React.CSSProperties | undefined>();
  const requestedOperation = useRef<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<unknown>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const [operation, setOperation] = useState<SkillMarketOperation | null>(null);
  const [pollGeneration, setPollGeneration] = useState(0);
  const [mode, setMode] = useState('readme');
  const [preferChinese, setPreferChinese] = useState(i18n.language.startsWith('zh'));
  const requestRef = useRef<string | null>(null);
  const coordinate = `@${namespace}/${slug}`;
  const currentCoordinate = useRef(coordinate);
  currentCoordinate.current = coordinate;
  const {
    data: capabilities,
    error: capabilityError,
    mutate: mutateCapabilities,
  } = useSWR('skill-market.capabilities', () => ipcBridge.skillMarket.capabilities.invoke().then(unwrapMarketResult), {
    shouldRetryOnError: false,
    revalidateOnFocus: false,
  });
  const supported = capabilities?.supported === true;
  const installSupported = supported && capabilities?.installSupported === true;
  const detailKey = supported && namespace && slug ? ['skill-market.detail', namespace, slug, i18n.language] : null;
  const {
    data: detail,
    error,
    isLoading,
    mutate,
  } = useSWR(
    detailKey,
    () => ipcBridge.skillMarket.detail.invoke({ namespace, slug, language: i18n.language }).then(unwrapMarketResult),
    { shouldRetryOnError: false, revalidateOnFocus: false }
  );
  const { data: active } = useSWR(
    supported ? ['skill-market.active', namespace, slug] : null,
    () => ipcBridge.skillMarket.active.invoke().then(unwrapMarketResult),
    { shouldRetryOnError: false, revalidateOnFocus: false }
  );

  useEffect(() => {
    setOperation(null);
    requestedOperation.current = null;
    requestRef.current = null;
    setActionError(null);
    setConfirming(false);
    setSubmitting(false);
    setDownloading(false);
    setDownloadError(null);
    setMode('readme');
    const heading = pageRef.current?.querySelector('h1');
    heading?.setAttribute('tabindex', '-1');
    heading?.focus({ preventScroll: true });
  }, [namespace, slug]);
  useEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 740) {
        setMobileActionStyle(undefined);
        return;
      }
      const bounds = content.getBoundingClientRect();
      const padding = window.getComputedStyle(content);
      setMobileActionStyle({
        left: bounds.left + (Number.parseFloat(padding.paddingLeft) || 16),
        right: window.innerWidth - bounds.right + (Number.parseFloat(padding.paddingRight) || 16),
      });
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const existing = active?.find((candidate) => candidate.coordinate === coordinate);
    if (existing && !requestedOperation.current) {
      requestedOperation.current = existing.operationId;
      setOperation(existing);
    }
  }, [active, coordinate]);
  const operationId = operation?.operationId;
  const operationPhase = operation?.phase;
  useEffect(() => {
    if (!supported || !operationId || !operationPhase || !isActiveInstallation(operationPhase)) return;
    let disposed = false;
    let timeout: number | undefined;
    const poll = async () => {
      try {
        const next = unwrapMarketResult(await ipcBridge.skillMarket.status.invoke({ operationId }));
        if (disposed) return;
        setOperation(next);
        setActionError(null);
        if (isActiveInstallation(next.phase))
          timeout = window.setTimeout(() => {
            void poll();
          }, 1000);
      } catch (statusError) {
        if (!disposed) setActionError(statusError);
      }
    };
    timeout = window.setTimeout(() => {
      void poll();
    }, 1000);
    return () => {
      disposed = true;
      if (timeout !== undefined) window.clearTimeout(timeout);
    };
  }, [supported, operationId, operationPhase, pollGeneration]);
  useEffect(() => {
    if (operation?.phase !== 'succeeded' && operation?.phase !== 'registration_pending') return;
    void mutate();
    void mutateSWR('skills.list');
  }, [operation?.phase, operation?.operationId, mutate]);

  const goBack = () => {
    void navigate(safeMarketReturnPath(location.state?.marketReturnTo), {
      state: {
        marketRestore: {
          scrollTop: location.state?.marketScrollTop,
          coordinate: location.state?.marketCoordinate,
          loadedPages: location.state?.marketLoadedPages,
          queryKey: location.state?.marketQueryKey,
        },
      },
    });
  };
  const install = async () => {
    if (!installSupported || !detail || submitting) return;
    const requestedCoordinate = coordinate;
    setSubmitting(true);
    setActionError(null);
    try {
      requestRef.current ??= uuid(36);
      const next = unwrapMarketResult(
        await ipcBridge.skillMarket.install.invoke({
          namespace: detail.namespace,
          slug: detail.slug,
          expectedVersion: detail.version,
          requestId: requestRef.current,
        })
      );
      if (currentCoordinate.current !== requestedCoordinate) return;
      requestedOperation.current = next.operationId;
      setOperation(next);
      setConfirming(false);
    } catch (installError) {
      if (currentCoordinate.current !== requestedCoordinate) return;
      setActionError(installError);
      setConfirming(false);
      requestRef.current = null;
    } finally {
      if (currentCoordinate.current === requestedCoordinate) setSubmitting(false);
    }
  };
  const recover = async () => {
    if (!installSupported || !operationId || submitting) return;
    const requestedCoordinate = coordinate;
    setSubmitting(true);
    setActionError(null);
    try {
      const next = unwrapMarketResult(await ipcBridge.skillMarket.recover.invoke({ operationId }));
      if (currentCoordinate.current !== requestedCoordinate) return;
      setOperation(next);
      void mutate();
    } catch (recoveryError) {
      if (currentCoordinate.current !== requestedCoordinate) return;
      setActionError(recoveryError);
    } finally {
      if (currentCoordinate.current === requestedCoordinate) setSubmitting(false);
    }
  };
  const download = async () => {
    if (!detail?.version || downloading) return;
    const requestedCoordinate = coordinate;
    setDownloading(true);
    setDownloadError(null);
    try {
      const archive = unwrapMarketResult(
        await ipcBridge.skillMarket.download.invoke({ namespace, slug, version: detail.version })
      );
      if (currentCoordinate.current !== requestedCoordinate) return;
      const blob = base64ToBlob(`data:application/zip;base64,${archive.content}`, 'application/zip');
      triggerBlobDownload(blob, archive.fileName);
    } catch (packageError) {
      if (currentCoordinate.current === requestedCoordinate) setDownloadError(packageError);
    } finally {
      if (currentCoordinate.current === requestedCoordinate) setDownloading(false);
    }
  };
  const refreshStatus = async () => {
    const requestedCoordinate = coordinate;
    if (!operationId) {
      void mutate();
      return;
    }
    try {
      const next = unwrapMarketResult(await ipcBridge.skillMarket.status.invoke({ operationId }));
      if (currentCoordinate.current !== requestedCoordinate) return;
      setOperation(next);
      setActionError(null);
      setPollGeneration((generation) => generation + 1);
    } catch (statusError) {
      if (currentCoordinate.current === requestedCoordinate) setActionError(statusError);
    }
  };

  if (capabilities?.supported === false) return <MarketUnsupported />;

  const busy = submitting || Boolean(operation && isActiveInstallation(operation.phase));
  const failure = actionError ? getMarketError(actionError) : operation?.error;
  const localName =
    operation?.localSkillName ?? detail?.installation.localSkillName ?? failure?.details?.localSkillName;
  const registrationPending =
    operation?.phase === 'registration_pending' || detail?.installation.state === 'registration_pending';
  const installed = operation?.phase === 'succeeded' || detail?.installation.state === 'installed';
  const conflict =
    detail?.installation.state === 'conflict' ||
    detail?.installation.state === 'modified' ||
    failure?.code === 'SKILL_MARKET_NAME_CONFLICT';
  const installedVersion = detail?.installation.installedVersion;
  const description = i18n.language.startsWith('zh')
    ? detail?.descriptionZh || detail?.description
    : detail?.description;
  const selectedContent = preferChinese && detail?.readmeZh ? detail.readmeZh : (detail?.readme ?? '');
  const dependencyValues = detail
    ? [...detail.dependencies.bins, ...detail.dependencies.env, ...detail.dependencies.platforms]
    : [];
  const showLocal = () => {
    if (localName) void navigate(`/settings/skills/detail/${encodeURIComponent(localName)}`);
    else void navigate('/settings/skills');
  };

  return (
    <div ref={pageRef} className={styles.page} data-testid='skill-market-detail'>
      <div ref={contentRef} className={`${styles.content}${mobileActionStyle ? ` ${styles.mobileContent}` : ''}`}>
        <Button
          type='text'
          icon={<ArrowLeft size={16} fill='currentColor' />}
          onClick={goBack}
          className={styles.backButton}
        >
          {t('settings.skillMarket.back')}
        </Button>
        <div className={styles.header}>
          <SettingsPageHeader
            title={detail?.name ?? t('settings.skillMarket.detailTitle')}
            sticky={false}
            actions={
              <Button
                type='primary'
                size='small'
                className={styles.mySkillsButton}
                onClick={() => void navigate('/settings/skills')}
              >
                {t('settings.skillMarket.mySkills')}
              </Button>
            }
          />
        </div>
        {capabilityError || error ? (
          <MarketError
            error={capabilityError ?? error}
            onRetry={() => {
              if (capabilityError) void mutateCapabilities();
              else void mutate();
            }}
          />
        ) : null}
        {isLoading || (!capabilities && !capabilityError) ? (
          <div className='flex justify-center p-48px'>
            <Spin />
          </div>
        ) : null}
        {detail ? (
          <>
            <div className='mt-20px flex items-center gap-14px'>
              <SkillMarketIcon url={detail.iconUrl} />
              <div className='min-w-0 flex-1'>
                <Tooltip content={description}>
                  <p className='m-0 truncate text-13px text-t-secondary'>{description}</p>
                </Tooltip>
                <div className='mt-6px flex flex-wrap items-center gap-8px text-13px text-t-secondary'>
                  <span className='break-all'>{detail.coordinate}</span>
                  <SkillMarketApiKeyTag required={detail.requiresApiKey} />
                </div>
              </div>
            </div>
            <div className={styles.detailGrid}>
              <section className={styles.readme}>
                <Tabs
                  activeTab={mode}
                  onChange={setMode}
                  destroyOnHide
                  headerPadding={false}
                  extra={
                    mode === 'readme' && detail.readmeZh ? (
                      <Button type='text' size='small' onClick={() => setPreferChinese((value) => !value)}>
                        {preferChinese ? t('settings.skillMarket.original') : t('settings.skillMarket.chinesePreview')}
                      </Button>
                    ) : null
                  }
                >
                  <Tabs.TabPane key='readme' title={t('settings.skillMarket.readme')}>
                    {selectedContent ? (
                      <>
                        {preferChinese && detail.readmeZh ? (
                          <Tag size='small' className='mb-12px'>
                            {t('settings.skillMarket.chinesePreview')}
                          </Tag>
                        ) : null}
                        <MarkdownView remoteOnly>{skillInstructionsBody(selectedContent)}</MarkdownView>
                      </>
                    ) : (
                      <div className='py-28px text-center'>
                        <Empty description={t('settings.skillMarket.readmeFailed')} />
                        <Button className='mt-14px' onClick={() => void mutate()}>
                          {t('common.retry')}
                        </Button>
                      </div>
                    )}
                  </Tabs.TabPane>
                  <Tabs.TabPane key='files' title={t('settings.skillMarket.files')}>
                    <SkillMarketFiles namespace={namespace} slug={slug} version={detail.version} />
                  </Tabs.TabPane>
                  <Tabs.TabPane key='versions' title={t('settings.skillMarket.versions')}>
                    <SkillMarketVersions namespace={namespace} slug={slug} currentVersion={detail.version} />
                  </Tabs.TabPane>
                  <Tabs.TabPane key='evaluation' title={t('settings.skillMarket.evaluation')}>
                    <SkillMarketEvaluationReport namespace={namespace} slug={slug} />
                  </Tabs.TabPane>
                </Tabs>
              </section>
              <aside className={styles.installPanel}>
                <dl className='mb-18px mt-0 grid grid-cols-[auto_1fr] gap-x-14px gap-y-12px text-13px'>
                  <dt className='text-t-secondary'>{t('settings.skillMarket.version')}</dt>
                  <dd className='m-0 text-t-primary'>{detail.version || t('settings.skillMarket.notProvided')}</dd>
                  <dt className='text-t-secondary'>{t('settings.skillMarket.updated')}</dt>
                  <dd className='m-0 text-t-primary'>
                    {detail.updatedAt ? formatDate(detail.updatedAt, i18n.language) : '—'}
                  </dd>
                  <dt className='text-t-secondary'>{t('settings.skillMarket.downloads')}</dt>
                  <dd className='m-0 text-t-primary'>
                    {detail.downloads === null ? '—' : formatNumber(detail.downloads, i18n.language)}
                  </dd>
                  <dt className='text-t-secondary'>{t('settings.skillMarket.stars')}</dt>
                  <dd className='m-0 text-t-primary'>
                    {detail.stars === null ? '—' : formatNumber(detail.stars, i18n.language)}
                  </dd>
                </dl>
                {installedVersion && installedVersion !== detail.version ? (
                  <p className='text-12px text-t-secondary'>
                    {t('settings.skillMarket.newerVersion', { installed: installedVersion, available: detail.version })}
                  </p>
                ) : null}
                {conflict ? <p className='text-12px text-t-secondary'>{t('settings.skillMarket.conflict')}</p> : null}
                {registrationPending ? (
                  <p className='text-12px text-t-secondary' role='status'>
                    {t('settings.skillMarket.registrationPending')}
                  </p>
                ) : null}
                {operation ? (
                  <div className='mb-16px text-12px text-t-secondary' role='status' aria-live='polite'>
                    {t(`settings.skillMarket.phase.${operation.phase}`)}
                    {operation.progress !== undefined && busy ? (
                      <Progress percent={Math.max(0, Math.min(100, operation.progress))} className='mt-8px' />
                    ) : null}
                  </div>
                ) : null}
                {operation?.error || actionError ? (
                  <MarketError
                    error={actionError ?? new SkillMarketRequestError(operation.error)}
                    onRetry={() => {
                      void refreshStatus();
                    }}
                  />
                ) : null}
                {downloadError ? <MarketError error={downloadError} onRetry={() => void download()} /> : null}
                <div
                  className={`${styles.installActions}${mobileActionStyle ? ` ${styles.mobileInstallActions}` : ''}`}
                  style={mobileActionStyle}
                >
                  {registrationPending && operationId ? (
                    <Button
                      long
                      loading={submitting}
                      disabled={!installSupported}
                      onClick={() => {
                        void recover();
                      }}
                    >
                      {t('settings.skillMarket.recover')}
                    </Button>
                  ) : null}
                  {installed ? (
                    <Button type='primary' long onClick={showLocal}>
                      {t('settings.skillMarket.attach')}
                    </Button>
                  ) : conflict ? (
                    <Button type='primary' long onClick={showLocal}>
                      {t('settings.skillMarket.viewConflict')}
                    </Button>
                  ) : !registrationPending ? (
                    <Button
                      type='primary'
                      long
                      loading={busy}
                      disabled={!installSupported || !detail.readme || !detail.version || busy}
                      onClick={() => {
                        requestRef.current = null;
                        setConfirming(true);
                      }}
                    >
                      {busy && operation
                        ? t(`settings.skillMarket.phase.${operation.phase}`)
                        : t('settings.skillMarket.install')}
                    </Button>
                  ) : null}
                  <Button
                    type='outline'
                    long
                    className={styles.downloadButton}
                    icon={<Download size={16} fill='currentColor' />}
                    loading={downloading}
                    disabled={!detail.version || downloading}
                    onClick={() => void download()}
                  >
                    {t('settings.skillMarket.downloadPackage')}
                  </Button>
                </div>
              </aside>
            </div>
            <AionModal
              visible={confirming}
              variant='standard'
              header={{ title: t('settings.skillMarket.confirmTitle'), showClose: !submitting }}
              onCancel={() => {
                if (!submitting) setConfirming(false);
              }}
              maskClosable={!submitting}
              footer={{
                divider: true,
                render: () => (
                  <div className='flex justify-end gap-10px'>
                    <Button disabled={submitting} onClick={() => setConfirming(false)}>
                      {t('common.cancel')}
                    </Button>
                    <Button
                      type='primary'
                      loading={submitting}
                      disabled={!installSupported}
                      onClick={() => {
                        void install();
                      }}
                    >
                      {t('settings.skillMarket.confirmInstall')}
                    </Button>
                  </div>
                ),
              }}
            >
              <p className='m-0 text-14px font-600 text-t-primary'>{detail.name}</p>
              <p className='mt-8px break-all text-12px text-t-secondary'>{detail.coordinate}</p>
              <p className='text-13px text-t-secondary'>
                {t('settings.skillMarket.version')}: {detail.version}
              </p>
              {dependencyValues.length ? (
                <p className='text-13px text-t-secondary'>
                  {t('settings.skillMarket.dependencies')}: {dependencyValues.join(', ')}
                </p>
              ) : null}
              <p className='mb-0 text-13px leading-relaxed text-t-secondary'>
                {t('settings.skillMarket.confirmDescription')}
              </p>
            </AionModal>
          </>
        ) : null}
      </div>
    </div>
  );
}
