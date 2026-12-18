/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { ipcBridge } from '@/common';
import type { SkillMarketRef } from '@/common/types/agent/skillMarket';
import MarkdownView from '@/renderer/components/Markdown';
import { formatDateTime, formatNumber } from '@/renderer/services/i18n/format';
import { Button, Empty, Progress, Spin, Tag, Timeline } from '@arco-design/web-react';
import React from 'react';
import { useTranslation } from 'react-i18next';
import useSWR from 'swr';
import { MarketError } from './MarketFeedback';
import { unwrapMarketResult } from './marketUi';

const TRACE_DIMENSIONS = ['trust', 'reliability', 'adaptability', 'convention', 'effectiveness'] as const;

export function SkillMarketVersions({
  namespace,
  slug,
  currentVersion,
}: SkillMarketRef & { currentVersion: string }): React.ReactElement {
  const { t, i18n } = useTranslation();
  const {
    data: versions,
    error,
    isLoading,
    mutate,
  } = useSWR(
    ['skill-market.versions', namespace, slug],
    () => ipcBridge.skillMarket.versions.invoke({ namespace, slug }).then(unwrapMarketResult),
    { shouldRetryOnError: false, revalidateOnFocus: false }
  );

  if (isLoading)
    return (
      <div className='flex justify-center py-48px' role='status' aria-label={t('common.loading')}>
        <Spin />
      </div>
    );
  if (error) return <MarketError error={error} onRetry={() => void mutate()} />;
  if (!versions?.length) return <Empty description={t('settings.skillMarket.versionsEmpty')} />;

  return (
    <Timeline>
      {versions.map((version) => (
        <Timeline.Item key={version.versionId ?? version.version}>
          <div className='mb-8px flex flex-wrap items-center gap-8px'>
            <h3 className='m-0 text-15px font-600 text-t-primary'>{version.version}</h3>
            {version.version === currentVersion ? (
              <Tag size='small' color='green'>
                {t('settings.skillMarket.currentVersion')}
              </Tag>
            ) : null}
          </div>
          <p className='m-0 mb-12px text-12px text-t-tertiary'>
            {version.createdAt === null ? '—' : formatDateTime(version.createdAt, i18n.language)}
          </p>
          <div className='mb-16px'>
            <h4 className='m-0 mb-8px text-13px font-500 text-t-secondary'>{t('settings.skillMarket.changelog')}</h4>
            {version.changelog ? (
              <MarkdownView remoteOnly>{version.changelog}</MarkdownView>
            ) : (
              <p className='m-0 text-13px text-t-tertiary'>{t('settings.skillMarket.notProvided')}</p>
            )}
          </div>
        </Timeline.Item>
      ))}
    </Timeline>
  );
}

export function SkillMarketEvaluationReport({ namespace, slug }: SkillMarketRef): React.ReactElement {
  const { t, i18n } = useTranslation();
  const {
    data: evaluation,
    error,
    isLoading,
    mutate,
  } = useSWR(
    ['skill-market.evaluation', namespace, slug],
    () => ipcBridge.skillMarket.evaluation.invoke({ namespace, slug }).then(unwrapMarketResult),
    { shouldRetryOnError: false, revalidateOnFocus: false }
  );

  if (isLoading)
    return (
      <div className='flex justify-center py-48px' role='status' aria-label={t('common.loading')}>
        <Spin />
      </div>
    );
  if (error) return <MarketError error={error} onRetry={() => void mutate()} />;
  if (!evaluation)
    return (
      <div className='py-28px text-center'>
        <Empty description={t('settings.skillMarket.noEvaluation')} />
        <Button size='small' className='mt-14px' onClick={() => void mutate()}>
          {t('common.retry')}
        </Button>
      </div>
    );

  const dimensions = TRACE_DIMENSIONS.map((key, index) => {
    const dimension = evaluation.dimensions.find((item) => item.key === key);
    const scores = (dimension?.items ?? [])
      .map((item) => item.score)
      .filter((score): score is number => score !== null && Number.isFinite(score));
    const score = scores.length ? scores.reduce((sum, value) => sum + value, 0) / scores.length : null;
    const angle = ((index * 72 - 90) * Math.PI) / 180;
    return { key, dimension, score, cosine: Math.cos(angle), sine: Math.sin(angle) };
  });
  const scoredDimensions = dimensions.flatMap(({ score }) => (score === null ? [] : [score]));
  // SkillHub averages the five dimension means, then rounds the overall result to one decimal.
  // An unavailable dimension stays unavailable here instead of being presented as a zero score.
  const totalScore =
    scoredDimensions.length === TRACE_DIMENSIONS.length
      ? Number((scoredDimensions.reduce((sum, score) => sum + score, 0) / TRACE_DIMENSIONS.length).toFixed(1))
      : null;
  const polygon = dimensions.map(({ score, cosine, sine }) => {
    const radius = ((score ?? 0) / 5) * 90;
    return `${200 + cosine * radius},${145 + sine * radius}`;
  });
  const summary = evaluation.userSummary.trim() || evaluation.summary.trim();

  return (
    <div className='flex flex-col gap-24px'>
      <section className='rounded-12px border border-border-2 bg-fill-1 p-20px'>
        <div className='flex flex-wrap items-start justify-between gap-16px'>
          <div>
            <h3 className='m-0 text-14px font-600 text-t-secondary'>{t('settings.skillMarket.overallScore')}</h3>
            <p className='m-0 mt-8px text-36px font-600 leading-none text-primary-6'>
              {totalScore === null
                ? '—'
                : t('settings.skillMarket.scoreOutOfFive', {
                    score: formatNumber(totalScore, i18n.language, {
                      minimumFractionDigits: 1,
                      maximumFractionDigits: 1,
                    }),
                  })}
            </p>
          </div>
          <p className='m-0 text-12px text-t-tertiary'>
            {t('settings.skillMarket.evaluatedAt')}:{' '}
            {evaluation.createdAt === null ? '—' : formatDateTime(evaluation.createdAt, i18n.language)}
          </p>
        </div>
        {summary ? (
          <div className='mt-20px'>
            <h4 className='m-0 mb-8px text-13px font-600 text-t-primary'>
              {t('settings.skillMarket.evaluationSummary')}
            </h4>
            <p className='m-0 whitespace-pre-wrap break-words text-13px leading-relaxed text-t-secondary'>{summary}</p>
          </div>
        ) : null}
      </section>

      <section>
        <h3 className='m-0 text-14px font-600 text-t-primary'>{t('settings.skillMarket.dimensionScores')}</h3>
        <div className='flex flex-wrap items-center gap-20px'>
          <svg
            viewBox='0 0 400 285'
            className='h-auto w-full max-w-440px flex-1 basis-260px'
            role='img'
            aria-label={t('settings.skillMarket.evaluationRadar')}
          >
            <title>{t('settings.skillMarket.evaluationRadar')}</title>
            {[1, 2, 3, 4, 5].map((level) => (
              <polygon
                key={level}
                points={dimensions
                  .map(({ cosine, sine }) => `${200 + cosine * level * 18},${145 + sine * level * 18}`)
                  .join(' ')}
                fill='none'
                stroke='var(--color-border-2)'
              />
            ))}
            {dimensions.map(({ key, cosine, sine }) => (
              <g key={key}>
                <line x1={200} y1={145} x2={200 + cosine * 90} y2={145 + sine * 90} stroke='var(--color-border-2)' />
                <text
                  x={200 + cosine * 125}
                  y={145 + sine * 125}
                  textAnchor='middle'
                  dominantBaseline='middle'
                  fontSize={12}
                  fill='var(--color-text-2)'
                >
                  {t(`settings.skillMarket.dimensions.${key}`)}
                </text>
              </g>
            ))}
            {scoredDimensions.length === TRACE_DIMENSIONS.length ? (
              <polygon
                points={polygon.join(' ')}
                fill='rgb(var(--primary-6))'
                fillOpacity={0.15}
                stroke='rgb(var(--primary-6))'
                strokeWidth={2}
              />
            ) : null}
            {dimensions.map(({ key, score, cosine, sine }) =>
              score === null ? null : (
                <circle
                  key={key}
                  cx={200 + cosine * (score / 5) * 90}
                  cy={145 + sine * (score / 5) * 90}
                  r={3}
                  fill='rgb(var(--primary-6))'
                />
              )
            )}
          </svg>
          <dl className='m-0 flex min-w-180px flex-1 basis-180px flex-col gap-14px'>
            {dimensions.map(({ key, score }) => (
              <div key={key}>
                <div className='mb-6px flex items-center justify-between gap-12px text-13px'>
                  <dt className='text-t-secondary'>{t(`settings.skillMarket.dimensions.${key}`)}</dt>
                  <dd className='m-0 font-500 text-t-primary'>
                    {score === null ? '—' : formatNumber(score, i18n.language, { maximumFractionDigits: 1 })}
                  </dd>
                </div>
                {score === null ? null : <Progress percent={score * 20} showText={false} size='small' />}
              </div>
            ))}
          </dl>
        </div>
      </section>

      <section>
        <h3 className='m-0 mb-16px text-14px font-600 text-t-primary'>{t('settings.skillMarket.evaluationDetails')}</h3>
        <div className='flex flex-col gap-16px'>
          {dimensions.map(({ key, dimension }) => (
            <section key={key} className='rounded-12px border border-border-2 p-16px'>
              <h4 className='m-0 mb-10px text-14px font-600 text-t-primary'>
                {t(`settings.skillMarket.dimensions.${key}`)}
              </h4>
              {dimension?.userReason || dimension?.reason ? (
                <p className='m-0 mb-14px whitespace-pre-wrap break-words text-13px leading-relaxed text-t-secondary'>
                  {dimension.userReason || dimension.reason}
                </p>
              ) : null}
              <dl className='m-0 flex flex-col gap-12px'>
                {dimension?.items.map((item) => (
                  <div key={item.key} className='rounded-8px bg-fill-1 px-12px py-10px'>
                    <div className='flex items-center justify-between gap-12px text-13px'>
                      <dt className='font-500 text-t-primary'>
                        {t(`settings.skillMarket.evaluationItems.${item.key}`, { defaultValue: item.key })}
                      </dt>
                      <dd className='m-0 text-primary-6'>
                        {item.score === null
                          ? '—'
                          : t('settings.skillMarket.scoreOutOfFive', {
                              score: formatNumber(item.score, i18n.language, { maximumFractionDigits: 1 }),
                            })}
                      </dd>
                    </div>
                    {item.userReason || item.reason ? (
                      <p className='m-0 mt-6px whitespace-pre-wrap break-words text-12px leading-relaxed text-t-secondary'>
                        {item.userReason || item.reason}
                      </p>
                    ) : null}
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </section>
    </div>
  );
}
