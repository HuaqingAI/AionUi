/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type { HTHCheckinResult, HTHCheckinStatus, HTHQuotaSummary } from '@/common/types/hth';
import type { HTHAuthService } from './authService';

type ApiEnvelope<T> = {
  success?: boolean;
  data?: T;
  error?: string;
  msg?: string;
  message?: string;
  message_key?: string;
};

type CheckinStatusResponse = {
  enabled: boolean;
  checkin_date: string;
  next_checkin_at: number;
  quota_awarded: number;
  quota_awarded_display: string;
  stats: {
    checked_in_today: boolean;
  };
};

export class HTHQuotaService {
  private cachedSummary: HTHQuotaSummary | null = null;

  constructor(private readonly authService: HTHAuthService) {}

  async getSummary(): Promise<HTHQuotaSummary | null> {
    return this.cachedSummary;
  }

  async refreshSummary(): Promise<HTHQuotaSummary> {
    const access = await this.authService.getAccess();
    const url = new URL('/api/aionui/quota-summary', access.baseUrl);
    const response = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${access.token}` },
    });
    const rawText = await response.text();
    let parsed: ApiEnvelope<HTHQuotaSummary> | HTHQuotaSummary;
    try {
      parsed = JSON.parse(rawText) as ApiEnvelope<HTHQuotaSummary> | HTHQuotaSummary;
    } catch {
      throw new Error(`hth quota request failed: ${response.status}`);
    }
    if (!response.ok) {
      const envelope = parsed as ApiEnvelope<HTHQuotaSummary>;
      throw new Error(envelope.error || envelope.msg || `hth quota request failed: ${response.status}`);
    }
    const summary = 'data' in parsed && parsed.data ? parsed.data : (parsed as HTHQuotaSummary);
    this.cachedSummary = summary;
    return summary;
  }

  /** Read the shared server check-in state without relying on the client's timezone. */
  async getCheckinStatus(): Promise<HTHCheckinStatus> {
    const result = await this.requestCheckin<CheckinStatusResponse>('GET');
    if (result.success === false && result.message_key === 'Check-in feature is not enabled') {
      return { enabled: false, checked_in_today: false, quota_awarded: 0 };
    }
    if (!result.success || !result.data) {
      throw new Error(result.message || result.error || result.msg || 'hth check-in request failed');
    }
    const status = result.data;
    return {
      enabled: status.enabled,
      checked_in_today: status.stats.checked_in_today,
      quota_awarded: status.quota_awarded,
      quota_awarded_display: status.quota_awarded_display,
      checkin_date: status.checkin_date,
      next_checkin_at: status.next_checkin_at,
    };
  }

  /** Claim today's reward, optionally binding a paired browser to its verified account. */
  async checkin(expectedEmail?: string): Promise<HTHCheckinResult> {
    const result = await this.requestCheckin<HTHCheckinResult>('POST', expectedEmail);
    if (!result.success || !result.data) {
      throw new Error(result.message || result.error || result.msg || 'hth check-in request failed');
    }
    return result.data;
  }

  private async requestCheckin<T>(method: 'GET' | 'POST', expectedEmail?: string): Promise<ApiEnvelope<T>> {
    const access = await this.authService.getAccess();
    if (expectedEmail !== undefined && access.email.trim().toLowerCase() !== expectedEmail.trim().toLowerCase()) {
      throw new Error('The paired check-in identity is no longer active');
    }
    const response = await fetch(new URL('/api/aionui/checkin', access.baseUrl), {
      method,
      headers: { Authorization: `Bearer ${access.token}` },
    });
    let result: ApiEnvelope<T>;
    try {
      result = (await response.json()) as ApiEnvelope<T>;
    } catch {
      throw new Error(`hth check-in request failed: ${response.status}`);
    }
    if (!response.ok) {
      throw new Error(
        result.message || result.error || result.msg || `hth check-in request failed: ${response.status}`
      );
    }
    return result;
  }
}
