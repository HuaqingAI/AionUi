/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type { SkillMarketError, SkillMarketPhase, SkillMarketResult } from '@/common/types/agent/skillMarket';

export class SkillMarketRequestError extends Error {
  constructor(readonly detail: SkillMarketError) {
    super(detail.code);
    this.name = 'SkillMarketRequestError';
  }
}

export function unwrapMarketResult<T>(result: SkillMarketResult<T>): T {
  if (result.success === false) throw new SkillMarketRequestError(result.error);
  return result.data;
}

export function getMarketError(error: unknown): SkillMarketError {
  return error instanceof SkillMarketRequestError
    ? error.detail
    : { code: 'SKILL_MARKET_NETWORK_ERROR', retryable: true };
}

export function isActiveInstallation(phase: SkillMarketPhase): boolean {
  return ['queued', 'downloading', 'validating', 'importing', 'registering'].includes(phase);
}

export function safeMarketReturnPath(value: unknown): string {
  if (typeof value !== 'string') return '/skills-market';
  return /^\/skills-market(?:\?[^#]*)?$/.test(value) ? value : '/skills-market';
}

export function skillInstructionsBody(content: string): string {
  return content.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '').trim();
}
