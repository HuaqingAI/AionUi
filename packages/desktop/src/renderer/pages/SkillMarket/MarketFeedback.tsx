/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { Button, Empty, Skeleton } from '@arco-design/web-react';
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getMarketError } from './marketUi';
import styles from './SkillMarket.module.css';

export function MarketError({ error, onRetry }: { error: unknown; onRetry: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const detail = getMarketError(error);
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    const retryAfter = detail.details?.retryAfter ?? 0;
    setWaiting(retryAfter > 0);
    if (retryAfter <= 0) return;
    const timeout = window.setTimeout(() => setWaiting(false), Math.min(retryAfter, 3600) * 1000);
    return () => window.clearTimeout(timeout);
  }, [error, detail.details?.retryAfter]);
  return (
    <div role='alert' className='my-18px rounded-12px border border-border-2 bg-fill-1 p-18px'>
      <p className='m-0 text-13px text-t-primary'>{t(`settings.skillMarket.errors.${detail.code}`)}</p>
      {detail.retryable ? (
        <Button className='mt-12px' size='small' onClick={onRetry} disabled={waiting}>
          {t('common.retry')}
        </Button>
      ) : null}
    </div>
  );
}

export function MarketUnsupported(): React.ReactElement {
  const { t } = useTranslation();
  return (
    <div className='p-32px'>
      <Empty description={t('settings.skillMarket.unsupported')} />
    </div>
  );
}

export function MarketSkeleton(): React.ReactElement {
  return (
    <div className={styles.grid} aria-busy='true'>
      {Array.from({ length: 12 }, (_, index) => (
        <div key={index} className={styles.card}>
          <Skeleton animation text={{ rows: 4 }} />
        </div>
      ))}
    </div>
  );
}
