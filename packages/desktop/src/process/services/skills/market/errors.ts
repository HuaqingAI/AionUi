/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type { SkillMarketError as MarketError, SkillMarketErrorCode } from '@/common/types/agent/skillMarket';

export class SkillMarketError extends Error {
  constructor(
    readonly code: SkillMarketErrorCode,
    readonly details?: MarketError['details'],
    readonly retryable = false
  ) {
    super(code);
    this.name = 'SkillMarketError';
  }
}

/** Keep transport and filesystem messages out of renderer-facing errors. */
export function marketError(error: unknown): SkillMarketError {
  if (error instanceof SkillMarketError) return error;
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
    return new SkillMarketError('SKILL_MARKET_TIMEOUT', undefined, true);
  }
  return new SkillMarketError('SKILL_MARKET_NETWORK_ERROR', undefined, true);
}
