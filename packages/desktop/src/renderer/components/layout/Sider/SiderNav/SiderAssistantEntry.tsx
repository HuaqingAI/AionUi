/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Tooltip } from '@arco-design/web-react';
import { Ghost } from '@icon-park/react';
import classNames from 'classnames';
import type { SiderTooltipProps } from '@renderer/utils/ui/siderTooltip';

type SiderAssistantEntryProps = {
  isMobile: boolean;
  isActive: boolean;
  collapsed: boolean;
  siderTooltipProps: SiderTooltipProps;
  onClick: () => void;
  label?: string;
  icon?: React.ReactNode;
};

const SiderAssistantEntry: React.FC<SiderAssistantEntryProps> = ({
  isMobile,
  isActive,
  collapsed,
  siderTooltipProps,
  onClick,
  label,
  icon,
}) => {
  const { t } = useTranslation();
  const title = label ?? t('settings.assistants');

  return (
    <Tooltip {...siderTooltipProps} content={title} position='right'>
      <Button
        type='text'
        aria-label={title}
        aria-current={isActive ? 'page' : undefined}
        className={classNames(
          '!box-border !h-34px !w-full !flex !items-center !gap-8px !rd-8px !border-0 !text-t-primary shrink-0 transition-colors',
          collapsed ? '!justify-center !p-0' : '!justify-start !ps-10px !pe-8px',
          isMobile && 'sider-action-btn-mobile',
          isActive ? '!bg-fill-3' : '!bg-transparent hover:!bg-fill-3 active:!bg-fill-4'
        )}
        onClick={onClick}
      >
        <span className='size-22px flex items-center justify-center shrink-0 text-t-primary'>
          {icon ?? (
            <Ghost theme='outline' size={collapsed ? 20 : 16} fill='currentColor' className='block leading-none' />
          )}
        </span>
        {!collapsed && <span className='text-t-primary text-14px font-[500] leading-24px'>{title}</span>}
      </Button>
    </Tooltip>
  );
};

export default SiderAssistantEntry;
