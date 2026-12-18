/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { Tag } from '@arco-design/web-react';
import { Key } from '@icon-park/react';
import React from 'react';
import { useTranslation } from 'react-i18next';

/** Display the marketplace's explicit API key requirement. */
export default function SkillMarketApiKeyTag({ required }: { required?: boolean }): React.ReactElement | null {
  const { t } = useTranslation();
  if (!required) return null;

  return (
    <Tag
      size='small'
      color='orange'
      bordered
      className='shrink-0 !h-18px !rounded-full !px-6px !text-10px !leading-16px'
    >
      <span className='inline-flex items-center gap-3px'>
        <Key size={10} fill='currentColor' aria-hidden='true' />
        {t('settings.skillMarket.requiresApiKey')}
      </span>
    </Tag>
  );
}
