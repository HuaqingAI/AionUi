/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type { HTHQuotaSummary } from '@/common/types/hth';
import { ipcBridge } from '@/common';
import { Modal } from '@arco-design/web-react';
import { openExternalUrl } from '@renderer/utils/platform';
import type { TFunction } from 'i18next';

const QUOTA_PROMPT_DEDUPE_MS = 5000;
let lastQuotaPromptAt = 0;

export async function openQuotaApplicationPage(): Promise<void> {
  try {
    const { baseUrl } = await ipcBridge.hth.authStatus.invoke();
    if (!baseUrl) throw new Error('Missing HTH server address');
    const walletUrl = new URL(baseUrl);
    walletUrl.pathname = `${walletUrl.pathname.replace(/\/+$/, '')}/wallet`;
    walletUrl.search = '';
    walletUrl.hash = '';
    await openExternalUrl(walletUrl.toString());
  } catch (error) {
    console.error('[HTHQuota] Failed to open quota application page:', error);
  }
}

export async function showQuotaInsufficientPrompt(t: TFunction): Promise<void> {
  const now = Date.now();
  if (now - lastQuotaPromptAt < QUOTA_PROMPT_DEDUPE_MS) {
    return;
  }
  lastQuotaPromptAt = now;

  Modal.confirm({
    title: t('conversation.chat.quotaApplyTitle'),
    content: t('conversation.chat.quotaApplyBody'),
    cancelText: t('common.cancel'),
    okText: t('conversation.chat.quotaApplyOk'),
    okButtonProps: { className: '!ms-24px' },
    onOk: openQuotaApplicationPage,
  });
}

export async function showQuotaPromptIfSummaryExhausted(summary: HTHQuotaSummary, t: TFunction): Promise<boolean> {
  if (!isQuotaSummaryInsufficient(summary)) {
    return false;
  }

  await showQuotaInsufficientPrompt(t);
  return true;
}

export function isQuotaSummaryInsufficient(summary: HTHQuotaSummary): boolean {
  const displayValue = parseTotalAvailableDisplay(summary);
  return displayValue === 0;
}

function parseTotalAvailableDisplay(summary: HTHQuotaSummary): number | null {
  const display = getTotalAvailableDisplay(summary);
  if (!display) {
    return null;
  }

  const normalized = display.replace(/,/g, '');
  const matched = normalized.match(/-?\d+(?:\.\d+)?/);
  if (!matched) {
    return null;
  }

  const value = Number(matched[0]);
  return Number.isFinite(value) ? value : null;
}

function getTotalAvailableDisplay(summary: HTHQuotaSummary): string | null {
  const snakeCaseDisplay = summary.total_available_display?.trim();
  if (snakeCaseDisplay) {
    return snakeCaseDisplay;
  }

  return null;
}
