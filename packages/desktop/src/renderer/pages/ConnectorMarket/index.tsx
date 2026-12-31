/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { ipcBridge } from '@/common';
import type { ConnectorCatalogItem } from '@/common/types/agent/connector';
import AionSearchInput from '@/renderer/components/base/AionSearchInput';
import SettingsPageHeader from '@/renderer/pages/settings/components/SettingsPageHeader';
import { Button, Card, Empty } from '@arco-design/web-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import useSWR from 'swr';
import marketStyles from '../SkillMarket/SkillMarket.module.css';
import {
  getConnectorSearchText,
  getLocalizedConnectorDescription,
  getLocalizedConnectorName,
  replaceConnectorBrand,
} from './localization';
import styles from './ConnectorMarket.module.css';
import ConnectorIcon from './ConnectorIcon';
import ConnectorBundleProgress from './ConnectorBundleProgress';

const PAGE_SIZE = 24;

const ConnectorCard: React.FC<{ item: ConnectorCatalogItem; onOpen: () => void }> = ({ item, onOpen }) => {
  const { i18n } = useTranslation();
  const name = getLocalizedConnectorName(item, i18n.language);
  const description = getLocalizedConnectorDescription(item, i18n.language) || name;
  return (
    <Card hoverable className={`${styles.card} h-full cursor-pointer`} onClick={onOpen}>
      <div className='flex items-start gap-12px'>
        <ConnectorIcon item={item} />
        <div className='min-w-0 flex-1'>
          <div className='font-500 text-15px truncate'>{name}</div>
          <div className='text-12px text-t-secondary mt-4px line-clamp-2'>{description}</div>
        </div>
      </div>
    </Card>
  );
};

const ConnectorMarket: React.FC = () => {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [keyword, setKeyword] = useState('');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const resultsRef = useRef<HTMLDivElement>(null);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const loadingNext = useRef(false);
  const { data, error, isLoading, isValidating, mutate } = useSWR(
    'connectors.catalog',
    () => ipcBridge.connectors.list.invoke(),
    { shouldRetryOnError: false, revalidateOnFocus: false, revalidateOnReconnect: false }
  );
  const initializing = !data && (isLoading || isValidating);
  const filteredItems = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    if (!query) return data?.items ?? [];
    return (data?.items ?? []).filter((item) => getConnectorSearchText(item).includes(query));
  }, [data?.items, keyword]);
  const items = filteredItems.slice(0, visibleCount);
  const hasMore = visibleCount < filteredItems.length;

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
    if (resultsRef.current) resultsRef.current.scrollTop = 0;
  }, [keyword]);

  useEffect(() => {
    loadingNext.current = false;
  }, [visibleCount]);

  useEffect(() => {
    const root = resultsRef.current;
    const trigger = loadMoreRef.current;
    if (!root || !trigger || !hasMore || isLoading || error) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting) || loadingNext.current) return;
        loadingNext.current = true;
        setVisibleCount((current) => Math.min(current + PAGE_SIZE, filteredItems.length));
      },
      { root, rootMargin: '0px 0px 320px 0px' }
    );
    observer.observe(trigger);
    return () => observer.disconnect();
  }, [error, filteredItems.length, hasMore, isLoading, visibleCount]);

  return (
    <div
      className={`${marketStyles.page} ${marketStyles.marketPage} ${marketStyles.content} ${marketStyles.marketContent} h-full min-w-0`}
    >
      <div className={`${marketStyles.toolbar} ${marketStyles.header}`}>
        <SettingsPageHeader
          title={t('settings.connectorMarket.title')}
          description={replaceConnectorBrand(t('settings.connectorMarket.description'))}
          sticky={false}
          actions={
            <div className={marketStyles.headerActions}>
              <AionSearchInput
                className={marketStyles.search}
                value={keyword}
                placeholder={t('settings.connectorMarket.searchPlaceholder')}
                onChange={setKeyword}
                onClear={() => setKeyword('')}
                inputProps={{ 'aria-label': t('settings.connectorMarket.searchPlaceholder'), maxLength: 200 }}
              />
              <Button
                type='primary'
                size='small'
                className={styles.myConnectorsButton}
                onClick={() => void navigate('/settings/connectors')}
              >
                {t('settings.connectorMarket.myConnectors')}
              </Button>
            </div>
          }
        />
      </div>
      {initializing ? (
        <div className='flex-1 flex items-center justify-center'>
          <ConnectorBundleProgress initial />
        </div>
      ) : error ? (
        <div className='flex-1 flex flex-col items-center justify-center gap-16px'>
          <Empty description={t('settings.connectorMarket.loadFailed')} />
          <Button type='primary' onClick={() => void mutate().catch((): void => undefined)}>
            {t('common.retry')}
          </Button>
        </div>
      ) : items.length === 0 ? (
        <Empty description={t('settings.connectorMarket.empty')} />
      ) : (
        <div ref={resultsRef} className={marketStyles.results}>
          <div className='flex items-center justify-end mb-16px text-12px text-t-secondary' aria-live='polite'>
            {t('settings.connectorMarket.total', { count: filteredItems.length, language: i18n.language })}
          </div>
          <div className={styles.grid}>
            {items.map((item) => (
              <ConnectorCard
                key={item.id}
                item={item}
                onOpen={() => void navigate(`/connectors-market/${encodeURIComponent(item.id)}`)}
              />
            ))}
          </div>
          <div ref={loadMoreRef} className='min-h-1px mt-20px' data-testid='connector-market-load-more'>
            {hasMore ? <span className='sr-only'>{t('common.loading')}</span> : null}
          </div>
        </div>
      )}
    </div>
  );
};

export default ConnectorMarket;
