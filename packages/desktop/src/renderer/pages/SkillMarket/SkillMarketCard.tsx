/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type { SkillMarketItem } from '@/common/types/agent/skillMarket';
import { Button, Tag } from '@arco-design/web-react';
import { Application, Download, Star } from '@icon-park/react';
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatNumber } from '@/renderer/services/i18n/format';
import SkillMarketApiKeyTag from './SkillMarketApiKeyTag';
import styles from './SkillMarket.module.css';

export function SkillMarketIcon({ url }: { url: string | null }): React.ReactElement {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [url]);
  return (
    <span className={styles.cardIcon} aria-hidden='true'>
      {!failed && url?.startsWith('https://') ? (
        <img
          src={url}
          alt=''
          loading='lazy'
          referrerPolicy='no-referrer'
          className={styles.iconImage}
          onError={() => setFailed(true)}
        />
      ) : (
        <Application theme='outline' size={24} fill='currentColor' />
      )}
    </span>
  );
}

export default function SkillMarketCard({
  skill,
  category,
  disabled,
  onOpen,
}: {
  skill: SkillMarketItem;
  category: string;
  disabled: boolean;
  onOpen: () => void;
}): React.ReactElement {
  const { t, i18n } = useTranslation();
  const description = i18n.language.startsWith('zh') ? skill.descriptionZh || skill.description : skill.description;
  return (
    <Button className={styles.card} onClick={onOpen} disabled={disabled} data-skill-coordinate={skill.coordinate}>
      <span className='flex min-w-0 items-center gap-12px'>
        <SkillMarketIcon url={skill.iconUrl} />
        <span className='min-w-0 flex-1'>
          <span className='block truncate text-14px font-600 text-t-primary'>{skill.name}</span>
          <span className='mt-4px flex min-w-0 flex-wrap items-center gap-x-6px gap-y-4px text-12px text-t-secondary'>
            <span className='truncate' title={skill.author}>
              {skill.author}
            </span>
            <SkillMarketApiKeyTag required={skill.requiresApiKey} />
          </span>
        </span>
        {skill.installation.state === 'installed' ? (
          <Tag size='small' color='green'>
            {t('settings.skillMarket.installed')}
          </Tag>
        ) : null}
      </span>
      <span className={styles.description}>{description || t('settings.skillMarket.notProvided')}</span>
      <span className='mt-auto flex min-w-0 items-center gap-12px text-11px text-t-tertiary'>
        <span className='min-w-0 flex-1 truncate'>{category}</span>
        <span className='inline-flex items-center gap-4px' title={t('settings.skillMarket.downloads')}>
          <Download size={12} fill='currentColor' />
          {skill.downloads === null
            ? '—'
            : formatNumber(skill.downloads, i18n.language, { notation: 'compact', maximumFractionDigits: 1 })}
        </span>
        <span className='inline-flex items-center gap-4px' title={t('settings.skillMarket.stars')}>
          <Star size={12} fill='currentColor' />
          {skill.stars === null
            ? '—'
            : formatNumber(skill.stars, i18n.language, { notation: 'compact', maximumFractionDigits: 1 })}
        </span>
      </span>
    </Button>
  );
}
