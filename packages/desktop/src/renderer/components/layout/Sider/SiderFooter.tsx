/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Message, Tooltip } from '@arco-design/web-react';
import { ArrowCircleLeft, CloseOne, Moon, Refresh, SettingTwo, SunOne, Wallet } from '@icon-park/react';
import classNames from 'classnames';
import { iconColors } from '@renderer/styles/colors';
import type { SiderTooltipProps } from '@renderer/utils/ui/siderTooltip';
import type { HTHCheckinStatus, HTHQuotaSummary } from '@/common/types/hth';
import { ipcBridge } from '@/common';
import {
  openQuotaApplicationPage,
  showQuotaPromptIfSummaryExhausted,
} from '@renderer/pages/conversation/platforms/quotaErrorPrompt';
import { formatNumber } from '@renderer/services/i18n/format';
import { isElectronDesktop } from '@renderer/utils/platform';

interface SiderFooterProps {
  isMobile: boolean;
  isSettings: boolean;
  collapsed?: boolean;
  theme: string;
  siderTooltipProps: SiderTooltipProps;
  onSettingsClick: () => void;
  onThemeToggle: () => void;
  showLogout?: boolean;
  onLogoutClick?: () => void;
}

const SiderFooter: React.FC<SiderFooterProps> = ({
  isMobile,
  isSettings,
  collapsed = false,
  theme,
  siderTooltipProps,
  onSettingsClick,
  onThemeToggle,
  showLogout = false,
  onLogoutClick,
}) => {
  const { t } = useTranslation();
  const [quotaSummary, setQuotaSummary] = useState<HTHQuotaSummary | null>(null);
  const [quotaLoading, setQuotaLoading] = useState(false);
  const [checkinStatus, setCheckinStatus] = useState<HTHCheckinStatus | null>(null);
  const [checkinLoading, setCheckinLoading] = useState(false);
  const checkinRequest = useRef(0);
  const checkinPending = useRef(false);
  const quotaRefreshRequest = useRef(0);
  const hasFreshQuota = useRef(false);

  const refreshQuota = useCallback(async (): Promise<HTHQuotaSummary | null> => {
    const requestId = ++quotaRefreshRequest.current;
    setQuotaLoading(true);
    try {
      const summary = await ipcBridge.hth.refreshQuotaSummary.invoke();
      if (requestId !== quotaRefreshRequest.current) return null;
      hasFreshQuota.current = true;
      setQuotaSummary(summary);
      return summary;
    } catch (error) {
      if (requestId !== quotaRefreshRequest.current) return null;
      console.warn('[HTHQuota] Failed to refresh quota summary:', error);
      return null;
    } finally {
      if (requestId === quotaRefreshRequest.current) setQuotaLoading(false);
    }
  }, []);

  const refreshCheckin = useCallback(async (): Promise<HTHCheckinStatus | null> => {
    const requestId = ++checkinRequest.current;
    try {
      const status = await ipcBridge.hth.checkinStatus.invoke();
      if (requestId !== checkinRequest.current) return null;
      setCheckinStatus(status);
      return status;
    } catch (error) {
      console.warn('[HTHQuota] Failed to read check-in status:', error);
      return null;
    }
  }, []);

  const refreshFooter = useCallback(() => {
    void refreshQuota();
    void refreshCheckin();
  }, [refreshQuota, refreshCheckin]);

  const handleCheckin = async () => {
    if (checkinPending.current || checkinStatus?.checked_in_today) return;
    checkinPending.current = true;
    setCheckinLoading(true);
    ++checkinRequest.current;
    try {
      const result = await ipcBridge.hth.checkin.invoke();
      ++checkinRequest.current;
      setCheckinStatus((current) => ({ ...current, enabled: true, checked_in_today: true, ...result }));
      await refreshQuota();
    } catch {
      // Another client may have checked in, or the response may have been lost.
      const status = await refreshCheckin();
      if (!status?.checked_in_today) Message.error(t('common.checkinFailed'));
      await refreshQuota();
    } finally {
      checkinPending.current = false;
      setCheckinLoading(false);
    }
  };

  useEffect(() => {
    let mounted = true;
    void ipcBridge.hth.quotaSummary
      .invoke()
      .then((summary) => {
        if (mounted && summary && !hasFreshQuota.current) {
          setQuotaSummary(summary);
        }
      })
      .catch((error) => {
        console.warn('[HTHQuota] Failed to read cached quota summary:', error);
      });
    refreshFooter();
    window.addEventListener('focus', refreshFooter);
    return () => {
      mounted = false;
      quotaRefreshRequest.current += 1;
      checkinRequest.current += 1;
      window.removeEventListener('focus', refreshFooter);
    };
  }, [refreshFooter]);

  const nextCheckinAt = checkinStatus?.next_checkin_at;
  useEffect(() => {
    if (!nextCheckinAt) return;
    const timer = window.setTimeout(refreshFooter, Math.max(1000, nextCheckinAt * 1000 - Date.now()));
    return () => window.clearTimeout(timer);
  }, [nextCheckinAt, refreshFooter]);

  useEffect(() => {
    return ipcBridge.conversation.turnCompleted.on(() => {
      void refreshQuota().then((summary) => {
        if (summary) {
          void showQuotaPromptIfSummaryExhausted(summary, t);
        }
      });
    });
  }, [refreshQuota, t]);

  const settingsIcon = isSettings ? (
    <ArrowCircleLeft
      theme='outline'
      size='16'
      fill='currentColor'
      className='block leading-none'
      style={{ lineHeight: 0 }}
    />
  ) : (
    <SettingTwo
      theme='outline'
      size='16'
      fill='currentColor'
      className='block leading-none'
      style={{ lineHeight: 0 }}
    />
  );
  const showThemeToggle = isSettings && !collapsed;
  const themeTooltip = theme === 'dark' ? t('settings.lightMode') : t('settings.darkMode');

  return (
    <div className='shrink-0 sider-footer mt-auto pt-8px pb-8px border-t border-solid border-[var(--color-border-2)] border-l-0 border-r-0 border-b-0'>
      <QuotaSummaryView
        collapsed={collapsed}
        loading={quotaLoading}
        summary={quotaSummary}
        siderTooltipProps={siderTooltipProps}
        onRefresh={refreshFooter}
        checkinStatus={checkinStatus}
        checkinLoading={checkinLoading}
        onCheckin={handleCheckin}
      />
      <div className={classNames('flex', collapsed ? 'flex-col gap-2px' : 'items-center gap-2px')}>
        <Tooltip {...siderTooltipProps} content={isSettings ? t('common.back') : t('common.settings')} position='right'>
          <div
            onClick={onSettingsClick}
            className={classNames(
              'group h-34px flex items-center rd-0.5rem cursor-pointer transition-colors',
              collapsed ? 'w-full justify-center' : 'flex-1 min-w-0 justify-start gap-8px pl-10px pr-8px',
              isMobile && 'sider-footer-btn-mobile',
              {
                'bg-fill-3': isSettings,
                'hover:bg-fill-3 active:bg-fill-4': !isSettings,
              }
            )}
          >
            <span className='size-22px flex items-center justify-center shrink-0 text-t-secondary'>{settingsIcon}</span>
            <span className='collapsed-hidden text-t-primary text-14px font-[500] leading-24px truncate'>
              {isSettings ? t('common.back') : t('common.settings')}
            </span>
          </div>
        </Tooltip>
        {showLogout && onLogoutClick && (
          <Tooltip {...siderTooltipProps} content={t('settings.googleLogout')} position='right'>
            <div
              onClick={onLogoutClick}
              className={classNames(
                'h-32px flex items-center rd-0.5rem cursor-pointer transition-colors hover:bg-[rgba(var(--primary-6),0.14)] active:bg-fill-2',
                collapsed ? 'w-full justify-center' : 'flex-1 min-w-0 justify-start gap-10px px-14px',
                isMobile && 'sider-footer-btn-mobile'
              )}
            >
              <span className='size-20px flex items-center justify-center shrink-0'>
                <CloseOne
                  theme='outline'
                  size='16'
                  fill={iconColors.primary}
                  className='block leading-none'
                  style={{ lineHeight: 0 }}
                />
              </span>
              <span className='collapsed-hidden text-t-primary text-14px font-[500] leading-24px truncate'>
                {t('settings.googleLogout')}
              </span>
            </div>
          </Tooltip>
        )}
        {/* Theme toggle — lightweight icon button, only while inside Settings page (not in collapsed mode) */}
        {showThemeToggle && (
          <Tooltip {...siderTooltipProps} content={themeTooltip} position='right'>
            <div
              onClick={onThemeToggle}
              className={classNames(
                'h-32px w-40px shrink-0 flex items-center justify-center cursor-pointer rd-0.5rem transition-colors text-t-secondary hover:bg-fill-2 hover:text-t-primary active:bg-fill-3',
                isMobile && 'sider-footer-btn-mobile'
              )}
              aria-label={themeTooltip}
            >
              <span className='w-28px h-28px flex items-center justify-center shrink-0'>
                {theme === 'dark' ? (
                  <SunOne theme='outline' size='18' fill='currentColor' className='block leading-none' />
                ) : (
                  <Moon theme='outline' size='18' fill='currentColor' className='block leading-none' />
                )}
              </span>
            </div>
          </Tooltip>
        )}
        {!isSettings && isElectronDesktop() && (
          <Tooltip {...siderTooltipProps} content={t('conversation.chat.quotaApplyOk')} position='right'>
            <Button
              type='text'
              className={classNames(
                'shrink-0 !h-34px !text-t-primary',
                collapsed ? 'w-full !px-0' : 'ml-auto !pl-10px !pr-8px'
              )}
              aria-label={t('conversation.chat.quotaApplyOk')}
              onClick={() => void openQuotaApplicationPage()}
            >
              <span className='inline-flex items-center gap-8px'>
                <span className='size-22px flex items-center justify-center shrink-0 text-t-secondary'>
                  <Wallet theme='outline' size='16' fill='currentColor' className='block leading-none' />
                </span>
                {!collapsed && (
                  <span className='text-t-primary text-14px font-[500] leading-24px truncate'>
                    {t('conversation.chat.quotaApplyOk')}
                  </span>
                )}
              </span>
            </Button>
          </Tooltip>
        )}
      </div>
    </div>
  );
};

type QuotaSummaryViewProps = {
  collapsed: boolean;
  loading: boolean;
  summary: HTHQuotaSummary | null;
  siderTooltipProps: SiderTooltipProps;
  onRefresh: () => void;
  checkinStatus: HTHCheckinStatus | null;
  checkinLoading: boolean;
  onCheckin: () => void;
};

const QuotaSummaryView: React.FC<QuotaSummaryViewProps> = ({
  collapsed,
  loading,
  summary,
  siderTooltipProps,
  onRefresh,
  checkinStatus,
  checkinLoading,
  onCheckin,
}) => {
  const { t, i18n } = useTranslation();
  if (!summary) {
    return null;
  }

  const totalDisplay = summary.total_available_display || formatQuota(summary.total_available);
  const checkinQuotaDisplay = checkinStatus?.quota_awarded_display
    ?.replace(/^＄/, '$')
    .replace(/\d+\.\d+$/, (amount) =>
      formatNumber(Number(amount), i18n.language, { maximumFractionDigits: 2, useGrouping: false })
    );
  const tooltip = `${t('common.modelQuota')}: ${totalDisplay}
${t('common.totalAvailableQuota')}: ${totalDisplay}`;

  if (collapsed) {
    return (
      <Tooltip {...siderTooltipProps} content={tooltip} position='right'>
        <div className='mb-6px h-32px flex items-center justify-center text-t-secondary'>
          <Wallet theme='outline' size='16' fill='currentColor' />
        </div>
      </Tooltip>
    );
  }

  return (
    <div className='mx-8px mb-8px rounded-6px bg-fill-1 px-8px py-7px text-12px text-t-secondary'>
      <div className='mb-4px flex items-center justify-between gap-6px'>
        <span className='min-w-0 truncate font-500 text-t-primary'>{t('common.modelQuota')}</span>
        <Button
          size='mini'
          type='text'
          loading={loading}
          icon={<Refresh theme='outline' size='13' fill='currentColor' />}
          onClick={onRefresh}
          aria-label={t('common.refresh')}
        />
      </div>
      <QuotaLine label={t('common.totalAvailableQuota')} value={totalDisplay} />
      {checkinStatus?.enabled && (
        <div className='mt-6px flex items-center justify-between gap-6px'>
          <span className='min-w-0 truncate'>{t('common.dailyCheckin')}</span>
          <div className='flex min-w-0 items-center justify-end gap-4px'>
            {checkinStatus.checked_in_today && checkinQuotaDisplay && (
              <span className='truncate font-500 text-t-primary' title={`+${checkinQuotaDisplay}`}>
                +{checkinQuotaDisplay}
              </span>
            )}
            <Button
              size='mini'
              type={checkinStatus.checked_in_today ? 'text' : 'primary'}
              shape='round'
              className={classNames(
                'shrink-0',
                checkinStatus.checked_in_today
                  ? '![font-size:inherit] !bg-success-light-1 !text-success-6 !rounded-full !px-6px !-mr-6px'
                  : '!text-11px'
              )}
              loading={checkinLoading}
              disabled={checkinStatus.checked_in_today}
              onClick={onCheckin}
            >
              {checkinStatus.checked_in_today ? t('common.checkedIn') : t('common.checkinNow')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};

const QuotaLine: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className='flex items-center justify-between gap-8px leading-18px'>
    <span className='min-w-0 truncate'>{label}</span>
    <span className='shrink-0 font-500 text-t-primary'>{value}</span>
  </div>
);

function formatQuota(value: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value);
}

export default SiderFooter;
