/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { Button, Collapse, Spin } from '@arco-design/web-react';
import { Right } from '@icon-park/react';
import classNames from 'classnames';
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TurnActivity } from './turnActivity';
import styles from './TurnProcess.module.css';

type TurnProcessProps = React.PropsWithChildren<{
  id: string;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  isRunning?: boolean;
  outcome?: 'completed' | 'stopped';
  startedAtMs?: number;
  activity?: TurnActivity;
  collapsible?: boolean;
  showHeader?: boolean;
  durationMs?: number;
  estimatedDuration?: boolean;
  loading?: boolean;
  loadError?: boolean;
  onRetry?: () => void;
  className?: string;
}>;

/** Controlled disclosure for a turn's intermediate messages. */
const TurnProcess: React.FC<TurnProcessProps> = ({
  id,
  expanded,
  onExpandedChange,
  isRunning = false,
  outcome,
  startedAtMs,
  activity,
  collapsible = true,
  showHeader = true,
  durationMs,
  estimatedDuration = false,
  loading = false,
  loadError = false,
  onRetry,
  className,
  children,
}) => {
  const { t } = useTranslation();
  const [now, setNow] = useState(Date.now);
  const [toolIndex, setToolIndex] = useState(0);
  const hasStartedAt = typeof startedAtMs === 'number' && Number.isFinite(startedAtMs) && startedAtMs > 0;
  const toolNames = activity?.kind === 'tool' ? activity.tools : undefined;
  const toolCount = toolNames?.length ?? 0;
  const toolNamesKey = JSON.stringify(toolNames ?? []);

  useEffect(() => {
    if (!isRunning || !hasStartedAt) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [isRunning, hasStartedAt, startedAtMs]);

  useEffect(() => {
    setToolIndex(0);
    if (!isRunning || toolCount < 2) return;
    const timer = setInterval(() => setToolIndex((index) => index + 1), 2000);
    return () => clearInterval(timer);
  }, [isRunning, toolNamesKey, toolCount]);

  const displayedDurationMs = isRunning && hasStartedAt ? Math.max(0, now - startedAtMs) : durationMs;
  let duration: string | undefined;
  if (displayedDurationMs !== undefined && Number.isFinite(displayedDurationMs) && displayedDurationMs >= 0) {
    const totalSeconds = Math.floor(displayedDurationMs / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    duration = [
      hours > 0 ? `${hours}${t('messages.turnProcess.hourUnit')}` : '',
      minutes > 0 ? `${minutes}${t('messages.turnProcess.minuteUnit')}` : '',
      `${totalSeconds % 60}${t('messages.turnProcess.secondUnit')}`,
    ]
      .filter(Boolean)
      .join(' ');
  }

  let activityText: string | undefined;
  if (isRunning && activity) {
    activityText =
      activity.kind === 'tool' && toolNames?.length
        ? t('messages.turnProcess.activity.tool', { tool: toolNames[toolIndex % toolNames.length] })
        : activity.kind === 'tool'
          ? t('messages.turnProcess.running')
          : t(`messages.turnProcess.activity.${activity.kind}`);
  }

  const header = (
    <span className={styles.title}>
      {isRunning && <Spin size={12} />}
      <span>
        {t(
          isRunning
            ? 'messages.turnProcess.running'
            : outcome === 'stopped'
              ? 'messages.turnProcess.cancelled'
              : outcome === 'completed'
                ? 'messages.turnProcess.completed'
                : 'messages.turnProcess.title'
        )}
      </span>
      {duration !== undefined && (
        <span
          className={styles.duration}
          title={estimatedDuration ? t('messages.turnProcess.estimatedDuration') : undefined}
        >
          · {estimatedDuration ? '≈ ' : ''}
          {duration}
        </span>
      )}
    </span>
  );

  return (
    <div
      className={classNames(styles.container, className)}
      data-testid={`turn-process-${id}`}
      onKeyDownCapture={(event) => {
        // Arco handles Enter; complete the disclosure's keyboard behavior with Space.
        if (
          collapsible &&
          event.key === ' ' &&
          event.target === event.currentTarget.querySelector('.arco-collapse-item-header')
        ) {
          event.preventDefault();
          onExpandedChange(!expanded);
        }
      }}
    >
      {!showHeader ? null : !collapsible ? (
        <div className={styles.summary}>{header}</div>
      ) : (
        <Collapse
          className={styles.disclosure}
          bordered={false}
          activeKey={expanded ? [id] : []}
          destroyOnHide
          expandIcon={<Right theme='outline' size='12' />}
          onChange={(_key, keys) => onExpandedChange(keys.includes(id))}
        >
          <Collapse.Item name={id} header={header}>
            {expanded && (
              <>
                {loading && (
                  <div className={styles.notice} role='status' aria-label={t('common.loading')}>
                    <Spin size={12} />
                    <span>{t('common.loading')}</span>
                  </div>
                )}
                {loadError && (
                  <div className={styles.notice} role='status'>
                    <span>{t('messages.turnProcess.loadFailed')}</span>
                    {onRetry && (
                      <Button size='mini' type='text' onClick={onRetry}>
                        {t('common.retry')}
                      </Button>
                    )}
                  </div>
                )}
                {children}
              </>
            )}
          </Collapse.Item>
        </Collapse>
      )}
      {activityText !== undefined && (
        <div className={styles.activity} role='status' aria-live='polite' aria-atomic='true'>
          <span key={activityText} className={styles.activityText} title={activityText}>
            {activityText}
          </span>
        </div>
      )}
    </div>
  );
};

export default TurnProcess;
