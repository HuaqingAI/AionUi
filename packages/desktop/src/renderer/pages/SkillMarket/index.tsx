/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { ipcBridge } from '@/common';
import type {
  SkillMarketPage as MarketPageData,
  SkillMarketQuery,
  SkillMarketSort,
} from '@/common/types/agent/skillMarket';
import AionSearchInput from '@/renderer/components/base/AionSearchInput';
import AionSelect from '@/renderer/components/base/AionSelect';
import useDebounce from '@/renderer/hooks/ui/useDebounce';
import SettingsPageHeader from '@/renderer/pages/settings/components/SettingsPageHeader';
import { formatDateTime, formatNumber } from '@/renderer/services/i18n/format';
import { isElectronDesktop } from '@/renderer/utils/platform';
import { Button, Empty, Spin } from '@arco-design/web-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import useSWR from 'swr';
import useSWRInfinite from 'swr/infinite';
import { MarketError, MarketSkeleton, MarketUnsupported } from './MarketFeedback';
import SkillMarketCard from './SkillMarketCard';
import { unwrapMarketResult } from './marketUi';
import styles from './SkillMarket.module.css';

export { default as SkillMarketDetailPage } from './SkillMarketDetailPage';

const PAGE_SIZE = 24;
const SORTS = new Set<SkillMarketSort>(['downloads', 'stars', 'trending', 'updated_at']);

export default function SkillMarketPage(): React.ReactElement {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const desktop = isElectronDesktop();
  const pageRef = useRef<HTMLDivElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const loadingNext = useRef(false);
  const composing = useRef(false);
  const restored = useRef(false);
  const keyword = params.get('q') ?? '';
  const [input, setInput] = useState(keyword);
  const inputRef = useRef(keyword);
  const query = useMemo<SkillMarketQuery>(() => {
    const sort = params.get('sort') as SkillMarketSort;
    return {
      page: 1,
      pageSize: PAGE_SIZE,
      keyword: keyword.trim(),
      category: params.get('category') || undefined,
      sort: SORTS.has(sort) ? sort : 'stars',
    };
  }, [params, keyword]);

  const {
    data: capabilities,
    error: capabilityError,
    mutate: mutateCapabilities,
  } = useSWR(
    desktop ? 'skill-market.capabilities' : null,
    () => ipcBridge.skillMarket.capabilities.invoke().then(unwrapMarketResult),
    { shouldRetryOnError: false, revalidateOnFocus: false }
  );
  const supported = desktop && capabilities?.supported;
  const { data: categories = [] } = useSWR(
    supported ? 'skill-market.categories' : null,
    () => ipcBridge.skillMarket.categories.invoke().then(unwrapMarketResult),
    { shouldRetryOnError: false, revalidateOnFocus: false }
  );
  const queryKey = JSON.stringify(query);
  const restoration = location.state?.marketRestore as
    | { scrollTop?: number; coordinate?: string; loadedPages?: number; queryKey?: string }
    | undefined;
  const restoreSize =
    restoration?.queryKey === queryKey && Number.isSafeInteger(restoration.loadedPages) && restoration.loadedPages > 0
      ? restoration.loadedPages
      : 1;
  const {
    data: pages,
    error,
    isLoading,
    isValidating,
    size,
    setSize,
    mutate,
  } = useSWRInfinite<MarketPageData>(
    (pageIndex, previous: MarketPageData | null) => {
      if (!supported || (previous && (previous.items.length === 0 || pageIndex * PAGE_SIZE >= previous.total)))
        return null;
      return ['skill-market.list', { ...query, page: pageIndex + 1 }] as [string, SkillMarketQuery];
    },
    ([, pageQuery]: [string, SkillMarketQuery]) =>
      ipcBridge.skillMarket.list.invoke(pageQuery).then(unwrapMarketResult),
    {
      initialSize: restoreSize,
      persistSize: false,
      revalidateFirstPage: false,
      shouldRetryOnError: false,
      revalidateOnFocus: false,
    }
  );
  const data = useMemo(() => {
    if (!pages?.length) return undefined;
    const items = new Map(pages.flatMap((page) => page.items).map((skill) => [skill.coordinate, skill]));
    return { ...pages[0], items: [...items.values()], isStale: pages.some((page) => page.isStale) };
  }, [pages]);
  const lastPage = pages?.at(-1);
  const hasMore = Boolean(lastPage?.items.length && lastPage.page * PAGE_SIZE < lastPage.total);
  const loadingMore = Boolean(pages?.length && !error && size > pages.length);
  const refreshing = isValidating && !loadingMore;

  useEffect(() => {
    inputRef.current = keyword;
    setInput(keyword);
  }, [keyword]);
  useEffect(() => {
    const heading = pageRef.current?.querySelector('h1');
    heading?.setAttribute('tabindex', '-1');
    heading?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!data || restored.current || isValidating || ((pages?.length ?? 0) < restoreSize && hasMore)) return;
    restored.current = true;
    if (!restoration || !resultsRef.current) return;
    if (Number.isFinite(restoration.scrollTop)) resultsRef.current.scrollTop = Math.max(0, restoration.scrollTop ?? 0);
    const card = Array.from(resultsRef.current.querySelectorAll<HTMLButtonElement>('[data-skill-coordinate]')).find(
      (element) => element.dataset.skillCoordinate === restoration.coordinate
    );
    card?.focus({ preventScroll: true });
  }, [data, restoration, pages?.length, restoreSize, hasMore, isValidating]);
  useEffect(() => {
    if (error || (!isValidating && size <= (pages?.length ?? 0))) loadingNext.current = false;
  }, [error, isValidating, size, pages?.length]);
  useEffect(() => {
    const root = resultsRef.current;
    const trigger = loadMoreRef.current;
    if (!root || !trigger || !hasMore || error || isValidating || loadingMore) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting) || loadingNext.current) return;
        loadingNext.current = true;
        void setSize(size + 1).catch(() => {
          loadingNext.current = false;
        });
      },
      { root, rootMargin: '0px 0px 320px 0px' }
    );
    observer.observe(trigger);
    return () => observer.disconnect();
  }, [hasMore, error, isValidating, loadingMore, size, setSize, pages?.length]);

  const setFilter = useCallback(
    (key: 'q' | 'category' | 'sort', value: string) => {
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          if (value) next.set(key, value);
          else next.delete(key);
          next.delete('page');
          return next;
        },
        { replace: key === 'q' }
      );
      if (resultsRef.current) resultsRef.current.scrollTop = 0;
    },
    [setParams]
  );
  const submitSearch = useCallback(
    (value: string) => {
      if (!composing.current && value === inputRef.current)
        setFilter('q', Array.from(value.trim()).slice(0, 200).join(''));
    },
    [setFilter]
  );
  const debouncedSearch = useDebounce(submitSearch, 300, [submitSearch]);
  const categoryNames = new Map(
    categories.map((category) => [
      category.key,
      i18n.language.startsWith('zh') ? category.name || category.nameEn : category.nameEn || category.name,
    ])
  );

  if (!desktop || capabilities?.supported === false) return <MarketUnsupported />;

  return (
    <div ref={pageRef} className={`${styles.page} ${styles.marketPage}`} data-testid='skill-market-page'>
      <div className={`${styles.content} ${styles.marketContent}`}>
        <div className={styles.toolbar}>
          <div className={styles.header}>
            <SettingsPageHeader
              title={t('settings.skillMarket.title')}
              description={t('settings.skillMarket.description')}
              sticky={false}
              actions={
                <div className={styles.headerActions}>
                  <AionSearchInput
                    className={styles.search}
                    value={input}
                    placeholder={t('settings.skillMarket.searchPlaceholder')}
                    onChange={(value) => {
                      inputRef.current = value;
                      setInput(value);
                      if (!composing.current) debouncedSearch(value);
                    }}
                    onClear={() => {
                      inputRef.current = '';
                      setInput('');
                      submitSearch('');
                    }}
                    inputProps={{
                      'aria-label': t('settings.skillMarket.searchPlaceholder'),
                      maxLength: 400,
                      onCompositionStart: () => {
                        composing.current = true;
                      },
                      onCompositionEnd: (event) => {
                        composing.current = false;
                        debouncedSearch(event.currentTarget.value);
                      },
                      onKeyDown: (event) => {
                        if (event.key === 'Enter' && !event.nativeEvent.isComposing)
                          submitSearch(event.currentTarget.value);
                      },
                    }}
                  />
                  <Button
                    type='primary'
                    size='small'
                    className={styles.mySkillsButton}
                    onClick={() => void navigate('/settings/skills')}
                  >
                    {t('settings.skillMarket.mySkills')}
                  </Button>
                </div>
              }
            />
          </div>
          <div className={styles.filters}>
            <AionSelect
              className={styles.filter}
              bordered
              aria-label={t('settings.skillMarket.category')}
              value={query.category ?? ''}
              onChange={(value: string) => setFilter('category', value)}
              options={[
                { value: '', label: t('settings.skillMarket.allCategories') },
                ...categories.map((category) => ({
                  value: category.key,
                  label: categoryNames.get(category.key) ?? category.key,
                })),
              ]}
            />
            <AionSelect
              className={styles.filter}
              bordered
              aria-label={t('settings.skillMarket.sort')}
              value={query.sort}
              onChange={(value: SkillMarketSort) => setFilter('sort', value)}
              options={[
                { value: 'stars', label: t('settings.skillMarket.sortStars') },
                { value: 'downloads', label: t('settings.skillMarket.sortDownloads') },
                { value: 'trending', label: t('settings.skillMarket.sortTrending') },
                { value: 'updated_at', label: t('settings.skillMarket.sortUpdated') },
              ]}
            />
            <span className='ms-auto text-12px text-t-secondary' aria-live='polite'>
              {data
                ? t('settings.skillMarket.total', {
                    count: data.total,
                    formattedCount: formatNumber(data.total, i18n.language),
                  })
                : t('common.loading')}
            </span>
          </div>
        </div>
        <div ref={resultsRef} className={styles.results} data-testid='skill-market-results'>
          {capabilityError || (!data && error) ? (
            <MarketError
              error={capabilityError ?? error}
              onRetry={() => {
                if (capabilityError) void mutateCapabilities();
                else void mutate();
              }}
            />
          ) : null}
          {data?.isStale ? (
            <p className='mb-16px text-12px text-t-secondary'>
              {t('settings.skillMarket.cached')} · {formatDateTime(data.fetchedAt, i18n.language)}
            </p>
          ) : null}
          {!data && !capabilityError && (isLoading || !capabilities) ? <MarketSkeleton /> : null}
          {data?.items.length === 0 ? (
            <div className='py-48px text-center'>
              <Empty
                description={t(
                  query.keyword || query.category ? 'settings.skillMarket.noResults' : 'settings.skillMarket.empty'
                )}
              />
              {query.keyword || query.category ? (
                <Button
                  className='mt-16px'
                  onClick={() => {
                    inputRef.current = '';
                    setInput('');
                    setParams({});
                  }}
                >
                  {t('settings.skillMarket.clearFilters')}
                </Button>
              ) : null}
            </div>
          ) : null}
          {data && data.items.length > 0 ? (
            <Spin loading={refreshing} className='w-full'>
              <div className={styles.grid} aria-busy={isValidating}>
                {data.items.map((skill) => (
                  <SkillMarketCard
                    key={skill.coordinate}
                    skill={skill}
                    category={categoryNames.get(skill.category) ?? skill.category}
                    disabled={refreshing}
                    onOpen={() => {
                      void navigate(
                        `/skills-market/${encodeURIComponent(skill.namespace)}/${encodeURIComponent(skill.slug)}`,
                        {
                          state: {
                            marketReturnTo: `/skills-market${location.search}`,
                            marketScrollTop: resultsRef.current?.scrollTop ?? 0,
                            marketCoordinate: skill.coordinate,
                            marketLoadedPages: pages?.length ?? 1,
                            marketQueryKey: queryKey,
                          },
                        }
                      );
                    }}
                  />
                ))}
              </div>
            </Spin>
          ) : null}
          {data && error ? <MarketError error={error} onRetry={() => void mutate()} /> : null}
          {data && data.items.length > 0 ? (
            <div ref={loadMoreRef} className={styles.loadMore} data-testid='skill-market-load-more'>
              {loadingMore ? (
                <div className='flex items-center justify-center gap-8px text-12px text-t-secondary' role='status'>
                  <Spin size={16} />
                  <span>{t('common.loading')}</span>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
