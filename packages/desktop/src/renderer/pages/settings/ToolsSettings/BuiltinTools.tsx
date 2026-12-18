/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { Button, Message, Switch, Tag, Tooltip, Typography } from '@arco-design/web-react';
import { CodeComputer, Download, Refresh, Tool } from '@icon-park/react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { IRuntimeStatusEvent, RuntimeDiagnosticItem, RuntimeDiagnosticStatus } from '@/common/adapter/ipcBridge';
import { ipcBridge } from '@/common';
import ThemedLogo from '@/renderer/components/agent/ThemedLogo';
import DingTalkLogo from '@/renderer/assets/channel-logos/dingtalk.svg';
import BeisenLogo from '@/renderer/assets/logos/tools/beisen.svg';
import GoogleWorkspaceLogo from '@/renderer/assets/logos/tools/google-workspace.svg';
import NoxinfluencerLogo from '@/renderer/assets/logos/tools/noxinfluencer.svg';
import OfficeLogo from '@/renderer/assets/logos/tools/office.svg';
import PythonLogo from '@/renderer/assets/logos/tools/python.svg';
import ShopifyLogo from '@/renderer/assets/logos/tools/shopify.svg';
import UvLogo from '@/renderer/assets/logos/tools/uv.svg';
import ZiniaoLogo from '@/renderer/assets/logos/tools/ziniao.svg';
import { resolveAgentLogo, useAgentLogos } from '@/renderer/utils/model/agentLogo';
import styles from './BuiltinTools.module.css';

const UNAVAILABLE_STATUSES = new Set<RuntimeDiagnosticStatus>(['missing', 'broken', 'failed']);
const ACTION_BUTTON_CLASS =
  '!h-30px !rounded-8px !border-border-2 !bg-base !px-10px !text-12px !font-500 !text-t-primary hover:!border-border-1 hover:!bg-fill-1';
const TOOL_DISPLAY_NAMES: Record<string, string> = {
  uv: 'UV',
  python: 'Python',
  opencode: 'OpenCode CLI',
  codex: 'Codex CLI',
  'shopify-cli': 'Shopify CLI',
  'ziniao-open': 'Ziniao CLI',
  dws: 'DingTalk DWS CLI',
  'googleworkspace-cli': 'Google Workspace CLI',
  'noxinfluencer-cli': 'Noxinfluencer CLI',
  officecli: 'Office CLI',
  'beisen-cli': 'Beisen CLI',
};
const TOOL_DISPLAY_ORDER = new Map(Object.keys(TOOL_DISPLAY_NAMES).map((id, index) => [id, index]));
const TOOL_LOGOS: Record<string, { src: string; tintable: boolean }> = {
  uv: { src: UvLogo, tintable: true },
  python: { src: PythonLogo, tintable: true },
  'shopify-cli': { src: ShopifyLogo, tintable: true },
  'ziniao-open': { src: ZiniaoLogo, tintable: false },
  dws: { src: DingTalkLogo, tintable: false },
  'googleworkspace-cli': { src: GoogleWorkspaceLogo, tintable: false },
  'noxinfluencer-cli': { src: NoxinfluencerLogo, tintable: false },
  officecli: { src: OfficeLogo, tintable: true },
  'beisen-cli': { src: BeisenLogo, tintable: false },
};

type BuiltinToolItem = RuntimeDiagnosticItem & { availabilityStatus: RuntimeDiagnosticStatus };

function getAvailabilityStatus(
  status: RuntimeDiagnosticStatus,
  previousStatus: RuntimeDiagnosticStatus = 'unknown'
): RuntimeDiagnosticStatus {
  return status === 'checking' || status === 'installing' ? previousStatus : status;
}

function getStatusColor(status: RuntimeDiagnosticStatus): string {
  if (status === 'ready') return 'green';
  if (status === 'checking' || status === 'installing') return 'blue';
  if (status === 'missing' || status === 'broken' || status === 'failed') return 'red';
  if (status === 'unsupported') return 'orangered';
  return 'gray';
}

function mapRuntimePhase(event: IRuntimeStatusEvent): RuntimeDiagnosticStatus | null {
  if (event.phase === 'ready') return 'ready';
  if (event.phase === 'failed') return 'failed';
  if (event.phase === 'validating') return 'checking';
  if (event.phase === 'waiting_for_lock' || event.phase === 'downloading' || event.phase === 'extracting') {
    return 'installing';
  }
  return null;
}

function runtimeStatusItemId(event: IRuntimeStatusEvent): string | null {
  if (event.resource === 'python') {
    return 'python';
  }
  if (event.resource === 'acp_tool' && event.resource_id) {
    return event.resource_id;
  }
  return null;
}

const BuiltinTools: React.FC = () => {
  const { t } = useTranslation();
  const agentLogos = useAgentLogos();
  const tRef = useRef(t);
  const [items, setItems] = useState<BuiltinToolItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [listLoaded, setListLoaded] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [savingIds, setSavingIds] = useState<Set<string>>(() => new Set());
  const [pendingActions, setPendingActions] = useState<Map<string, string[]>>(() => new Map());
  const [batchUpgradeIds, setBatchUpgradeIds] = useState<string[]>([]);

  const orderedItems = useMemo(
    () =>
      items.toSorted(
        (left, right) =>
          (TOOL_DISPLAY_ORDER.get(left.id) ?? TOOL_DISPLAY_ORDER.size) -
          (TOOL_DISPLAY_ORDER.get(right.id) ?? TOOL_DISPLAY_ORDER.size)
      ),
    [items]
  );

  useEffect(() => {
    tRef.current = t;
  }, [t]);

  const mergeItems = useCallback((nextItems: RuntimeDiagnosticItem[]) => {
    setItems((prev) => {
      const map = new Map(prev.map((item) => [item.id, item]));
      for (const item of nextItems) {
        map.set(item.id, {
          ...item,
          availabilityStatus: getAvailabilityStatus(item.status, map.get(item.id)?.availabilityStatus),
        });
      }
      return [...map.values()];
    });
  }, []);

  useEffect(() => {
    return ipcBridge.systemSettings.runtimeDiagnosticsStatusChanged.on((item) => {
      mergeItems([item]);
    });
  }, [mergeItems]);

  useEffect(() => {
    return ipcBridge.runtime.localStatusChanged.on((event) => {
      const id = runtimeStatusItemId(event);
      const status = mapRuntimePhase(event);
      if (!id || !status) {
        return;
      }
      setItems((prev) =>
        prev.map((item) =>
          item.id === id
            ? {
                ...item,
                availabilityStatus: getAvailabilityStatus(status, item.availabilityStatus),
                error: event.message ?? item.error,
                status,
              }
            : item
        )
      );
    });
  }, []);

  const runProbe = useCallback(
    async (
      ids?: string[],
      testedItem?: Pick<RuntimeDiagnosticItem, 'id' | 'label'>,
      batchAction: 'checkAll' | 'initialCheck' = 'checkAll'
    ) => {
      const targetIds = ids ?? [];
      const actionKey = testedItem ? `check:${testedItem.id}` : batchAction;
      setPendingActions((prev) => new Map(prev).set(actionKey, targetIds));
      try {
        const result = await ipcBridge.systemSettings.runtimeDiagnosticsProbe.invoke(ids ? { ids } : {});
        mergeItems(result);
        if (testedItem) {
          const connected = result.some((item) => item.id === testedItem.id && item.status === 'ready');
          if (connected) {
            Message.success(tRef.current('settings.agentManagement.testConnectionOnline', { name: testedItem.label }));
          } else {
            Message.error(tRef.current('settings.runtimeDiagnostics.testConnectionFailed', { name: testedItem.label }));
          }
        }
      } catch {
        Message.error(
          tRef.current(
            testedItem ? 'settings.runtimeDiagnostics.testConnectionFailed' : 'settings.runtimeDiagnostics.checkFailed',
            { name: testedItem?.label }
          )
        );
      } finally {
        setPendingActions((prev) => {
          const next = new Map(prev);
          next.delete(actionKey);
          return next;
        });
      }
    },
    [mergeItems]
  );

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      try {
        const list = await ipcBridge.systemSettings.runtimeDiagnosticsList.invoke();
        if (cancelled) return;
        setItems((prev) => {
          const previousStatuses = new Map(prev.map((item) => [item.id, item.availabilityStatus]));
          return list.map((item) => ({
            ...item,
            availabilityStatus: getAvailabilityStatus(item.status, previousStatuses.get(item.id)),
          }));
        });
        setListLoaded(true);
        await runProbe(
          list.map((item) => item.id),
          undefined,
          loadAttempt > 0 ? 'checkAll' : 'initialCheck'
        );
      } catch {
        if (!cancelled) {
          Message.error(tRef.current('settings.runtimeDiagnostics.loadFailed'));
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [loadAttempt, runProbe]);

  const repairIds = useMemo(
    () => items.filter((item) => item.installable && UNAVAILABLE_STATUSES.has(item.status)).map((item) => item.id),
    [items]
  );

  const upgradeIds = useMemo(
    () =>
      items
        .filter(
          (item) =>
            item.kind === 'managed-node-tool' &&
            item.installable &&
            item.updateAvailable &&
            !item.requiredVersion &&
            item.status !== 'unsupported' &&
            item.status !== 'checking' &&
            item.status !== 'installing'
        )
        .map((item) => item.id),
    [items]
  );

  const checkingIds = new Set<string>();
  const installingIds = new Set<string>();
  for (const [action, ids] of pendingActions) {
    const targets =
      action === 'checkAll' || action === 'initialCheck' || action.startsWith('check:') ? checkingIds : installingIds;
    for (const id of ids) {
      targets.add(id);
    }
  }

  const rowActionPending = [...pendingActions.keys()].some(
    (action) => action.startsWith('check:') || action.startsWith('install:')
  );

  useEffect(() => {
    // Keep bulk upgrade targets stable until individual operations finish.
    if (!rowActionPending) {
      setBatchUpgradeIds(upgradeIds);
    }
  }, [rowActionPending, upgradeIds]);

  const batchBusy =
    loading ||
    pendingActions.has('checkAll') ||
    pendingActions.has('upgradeAll') ||
    pendingActions.has('repairUnavailable') ||
    savingIds.size > 0;
  const busy = loading || pendingActions.size > 0 || savingIds.size > 0;

  const setBootstrapEnabled = useCallback(
    async (id: string, enabled: boolean) => {
      setSavingIds((prev) => new Set([...prev, id]));
      try {
        const item = await ipcBridge.systemSettings.runtimeDiagnosticsSetBootstrap.invoke({ id, enabled });
        if (!item) {
          Message.error(tRef.current('settings.runtimeDiagnostics.saveFailed'));
          return;
        }
        mergeItems([item]);
      } catch {
        Message.error(tRef.current('settings.runtimeDiagnostics.saveFailed'));
      } finally {
        setSavingIds((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    },
    [mergeItems]
  );

  const runInstall = useCallback(
    async (
      ids: string[],
      trigger: 'upgradeAll' | 'repairUnavailable' | Pick<RuntimeDiagnosticItem, 'id' | 'label' | 'kind'>
    ) => {
      if (!ids.length) return;
      const installedItem = typeof trigger === 'string' ? undefined : trigger;
      const actionKey = typeof trigger === 'string' ? trigger : `install:${trigger.id}`;
      const action = installedItem?.kind === 'managed-node-tool' ? 'upgrade' : 'repair';
      setPendingActions((prev) => new Map(prev).set(actionKey, ids));
      try {
        const result = await ipcBridge.systemSettings.runtimeDiagnosticsInstall.invoke({ ids });
        mergeItems(result.items);
        if (installedItem) {
          const successful =
            !result.failedIds.includes(installedItem.id) &&
            result.items.some((item) => item.id === installedItem.id && item.status === 'ready');
          const message = tRef.current(
            successful
              ? `settings.runtimeDiagnostics.installResult.${action}Success`
              : `settings.runtimeDiagnostics.installResult.${action}Failed`,
            { name: installedItem.label }
          );
          if (successful) {
            Message.success(message);
          } else {
            Message.error(message);
          }
        } else if (result.failedIds.length > 0) {
          Message.error(tRef.current('settings.runtimeDiagnostics.repairFailed'));
        }
      } catch {
        Message.error(
          tRef.current(
            installedItem
              ? `settings.runtimeDiagnostics.installResult.${action}Failed`
              : 'settings.runtimeDiagnostics.repairFailed',
            { name: installedItem?.label }
          )
        );
      } finally {
        setPendingActions((prev) => {
          const next = new Map(prev);
          next.delete(actionKey);
          return next;
        });
      }
    },
    [mergeItems]
  );

  return (
    <section
      aria-labelledby='builtin-tools-title'
      className={`${styles.section} px-[12px] md:px-[32px] py-[24px] bg-2 rd-12px md:rd-16px flex flex-col gap-16px min-h-0 border border-border-2`}
    >
      <div className='flex flex-wrap items-center justify-between gap-12px'>
        <Typography.Text id='builtin-tools-title' className='text-14px text-t-primary'>
          {t('settings.runtimeDiagnostics.title')}
        </Typography.Text>
        <div className='flex flex-wrap gap-8px'>
          <Button
            size='small'
            type='outline'
            className={ACTION_BUTTON_CLASS}
            icon={<Refresh size={14} />}
            loading={pendingActions.has('checkAll') || (loading && loadAttempt > 0)}
            disabled={busy}
            onClick={() => {
              if (!listLoaded || items.length === 0) {
                setLoadAttempt((attempt) => attempt + 1);
                return;
              }
              void runProbe(items.map((item) => item.id));
            }}
          >
            {t('settings.runtimeDiagnostics.checkAll')}
          </Button>
          <Button
            size='small'
            type='outline'
            className={ACTION_BUTTON_CLASS}
            aria-description={t('settings.runtimeDiagnostics.upgradeAllTooltip')}
            icon={<Download size={14} />}
            loading={pendingActions.has('upgradeAll')}
            disabled={batchBusy || batchUpgradeIds.length === 0}
            onClick={() => void runInstall(batchUpgradeIds, 'upgradeAll')}
          >
            {t('settings.runtimeDiagnostics.upgradeAll')}
          </Button>
          <Button
            size='small'
            type='outline'
            className={ACTION_BUTTON_CLASS}
            icon={<Download size={14} />}
            loading={pendingActions.has('repairUnavailable')}
            disabled={busy || repairIds.length === 0}
            onClick={() => void runInstall(repairIds, 'repairUnavailable')}
          >
            {t('settings.runtimeDiagnostics.repairUnavailable')}
          </Button>
        </div>
      </div>

      <div className={`${styles.list} grid grid-cols-1 gap-8px`}>
        {orderedItems.map((item) => {
          const itemBusy =
            item.status === 'checking' ||
            item.status === 'installing' ||
            checkingIds.has(item.id) ||
            installingIds.has(item.id) ||
            savingIds.has(item.id);
          const isCli = item.kind === 'managed-node-tool';
          const label = TOOL_DISPLAY_NAMES[item.id] ?? item.label;
          const bundledLogo = TOOL_LOGOS[item.id];
          const logo = bundledLogo?.src ?? resolveAgentLogo(agentLogos, { backend: item.id });
          // Package metadata is authoritative for CLIs; runtime commands include
          // names, build details and sometimes extra output around the version.
          const version = (item.installedVersion || item.versionOutput)?.match(
            /(?:^|\s)v?(\d+\.\d+\.\d+(?:(?:a|b|rc)\d+)?(?:-[\da-z.-]+)?(?:\+[\da-z.-]+)?)(?=\s|$)/im
          )?.[1];
          const latestVersion = item.latestVersion?.replace(/^v/, '');
          const hasUpdate = isCli && Boolean(item.updateAvailable) && !item.requiredVersion;
          const installLabel = t(
            isCli ? 'settings.runtimeDiagnostics.actions.installUpgrade' : 'settings.runtimeDiagnostics.actions.repair'
          );
          const updateDescription = hasUpdate
            ? t('settings.runtimeDiagnostics.updateAvailable', { version: latestVersion ?? '' })
            : undefined;
          return (
            <div
              key={item.id}
              role='group'
              aria-label={label}
              className={`${styles.row} grid grid-cols-1 items-center gap-x-16px gap-y-10px rounded-12px border border-solid border-transparent bg-base px-14px py-10px transition-all duration-180 hover:border-border-1`}
            >
              <div className={`flex min-w-0 items-center gap-12px ${isCli ? '' : styles.runtimeIdentity}`}>
                <span className='flex h-32px w-32px shrink-0 items-center justify-center rounded-8px bg-fill-2 text-t-primary grayscale'>
                  <ThemedLogo
                    src={logo}
                    tintable={bundledLogo?.tintable}
                    alt=''
                    className='block h-22px w-22px object-contain'
                    fallback={isCli ? <CodeComputer size={22} /> : <Tool size={22} />}
                  />
                </span>
                <div className='flex min-w-0 flex-wrap items-center gap-8px'>
                  <Typography.Text className='text-14px font-medium text-t-primary'>{label}</Typography.Text>
                  <Tooltip content={item.error}>
                    <Tag size='small' color={getStatusColor(item.availabilityStatus)} className='shrink-0'>
                      {t(`settings.runtimeDiagnostics.status.${item.availabilityStatus}`)}
                    </Tag>
                  </Tooltip>
                  {hasUpdate && (
                    <Tag size='small' color='orange' className='shrink-0'>
                      {t('settings.runtimeDiagnostics.updateAvailableLabel')}
                    </Tag>
                  )}
                </div>
              </div>

              {isCli && (
                <div className='grid grid-cols-2 gap-12px text-12px'>
                  <div className='flex min-w-0 flex-col gap-2px'>
                    <span className='text-t-secondary'>{t('settings.runtimeDiagnostics.columns.version')}</span>
                    <span className='break-all font-mono text-t-primary'>{version ?? '—'}</span>
                  </div>
                  <div className='flex min-w-0 flex-col gap-2px'>
                    <span className='text-t-secondary'>{t('settings.runtimeDiagnostics.columns.latestVersion')}</span>
                    <Tooltip
                      content={
                        item.latestVersionError ? t('settings.runtimeDiagnostics.latestVersionFailed') : undefined
                      }
                    >
                      <span className='break-all font-mono text-t-primary'>
                        {item.latestVersionError ? '—' : (latestVersion ?? '—')}
                      </span>
                    </Tooltip>
                  </div>
                </div>
              )}

              <div className={`${styles.actions} flex flex-wrap items-center gap-8px`}>
                {isCli && typeof item.bootstrapEnabled === 'boolean' && (
                  <Tooltip content={t('settings.runtimeDiagnostics.autoCheckTooltip')}>
                    <span className='me-4px flex items-center gap-6px'>
                      <span className='text-12px text-t-secondary'>{t('settings.runtimeDiagnostics.autoCheck')}</span>
                      <Switch
                        size='small'
                        aria-label={`${label} ${t('settings.runtimeDiagnostics.autoCheck')}`}
                        checked={item.bootstrapEnabled}
                        loading={savingIds.has(item.id)}
                        disabled={itemBusy}
                        onChange={(enabled) => void setBootstrapEnabled(item.id, enabled)}
                      />
                    </span>
                  </Tooltip>
                )}
                <Button
                  size='small'
                  type='outline'
                  className={ACTION_BUTTON_CLASS}
                  aria-label={`${label} ${t('settings.runtimeDiagnostics.actions.check')}`}
                  loading={pendingActions.has(`check:${item.id}`)}
                  disabled={itemBusy}
                  onClick={() => void runProbe([item.id], { id: item.id, label })}
                >
                  {t('settings.runtimeDiagnostics.actions.check')}
                </Button>
                <Button
                  size='small'
                  type='outline'
                  className={ACTION_BUTTON_CLASS}
                  aria-label={`${label} ${installLabel}`}
                  aria-description={updateDescription}
                  loading={pendingActions.has(`install:${item.id}`)}
                  disabled={itemBusy || !item.installable || item.status === 'unsupported'}
                  onClick={() => void runInstall([item.id], { id: item.id, label, kind: item.kind })}
                >
                  {installLabel}
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};

export default BuiltinTools;
