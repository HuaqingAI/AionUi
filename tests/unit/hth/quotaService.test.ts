/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { HTHQuotaService } from '@/process/services/hth/quotaService';
import type { HTHAuthService } from '@/process/services/hth/authService';

describe('HTHQuotaService', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns null until quota summary is refreshed', async () => {
    const service = new HTHQuotaService(mockAuthService());

    await expect(service.getSummary()).resolves.toBeNull();
  });

  it('fetches quota summary with hth access and caches it', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            wallet: { remain_quota: 10, used_quota: 2, display: '10' },
            subscriptions: [
              {
                group_key: 'enterprise',
                group_name: 'Enterprise',
                amount_total: 100,
                amount_used: 30,
                amount_available: 70,
                amount_available_display: '$0.000140',
                items: [],
              },
              {
                group_key: 'personal',
                group_name: 'Personal',
                amount_total: 20,
                amount_used: 5,
                amount_available: 15,
                amount_available_display: '$0.000030',
                items: [],
              },
            ],
            total_available: 95,
            total_available_display: '$0.000190',
            quota_apply_url: 'https://quota.example.com/apply',
            refreshed_at: 1,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const service = new HTHQuotaService(mockAuthService());

    await expect(service.refreshSummary()).resolves.toMatchObject({
      total_available: 95,
      total_available_display: '$0.000190',
      quota_apply_url: 'https://quota.example.com/apply',
    });
    await expect(service.getSummary()).resolves.toMatchObject({ total_available: 95 });
    expect(fetchMock).toHaveBeenCalledWith(new URL('http://127.0.0.1:3001/api/aionui/quota-summary'), {
      method: 'GET',
      headers: { Authorization: 'Bearer token-1' },
    });
  });

  it('throws the server error message when refresh fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        return new Response(JSON.stringify({ success: false, error: 'quota unavailable' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      })
    );
    const service = new HTHQuotaService(mockAuthService());

    await expect(service.refreshSummary()).rejects.toThrow('quota unavailable');
  });
  it.each([false, true])('reads the server check-in date and reward with checked_in_today=%s', async (checked) => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        success: true,
        data: {
          enabled: true,
          checkin_date: '2026-12-03',
          next_checkin_at: 1796313600,
          quota_awarded: checked ? 3800000 : 0,
          quota_awarded_display: checked ? '$7.60' : '',
          stats: { checked_in_today: checked },
        },
      })
    );
    vi.stubGlobal('fetch', fetchMock);
    const service = new HTHQuotaService(mockAuthService());

    await expect(service.getCheckinStatus()).resolves.toEqual({
      enabled: true,
      checked_in_today: checked,
      quota_awarded: checked ? 3800000 : 0,
      quota_awarded_display: checked ? '$7.60' : '',
      checkin_date: '2026-12-03',
      next_checkin_at: 1796313600,
    });
    expect(fetchMock).toHaveBeenCalledWith(new URL('http://127.0.0.1:3001/api/aionui/checkin'), {
      method: 'GET',
      headers: { Authorization: 'Bearer token-1' },
    });
  });

  it('hides disabled check-in without treating it as a network failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          success: false,
          message: 'Check-in feature is not enabled',
          message_key: 'Check-in feature is not enabled',
        })
      )
    );

    await expect(new HTHQuotaService(mockAuthService()).getCheckinStatus()).resolves.toEqual({
      enabled: false,
      checked_in_today: false,
      quota_awarded: 0,
    });
  });

  it('claims the check-in reward for the authenticated user without sending client-selected amounts', async () => {
    const reward = { quota_awarded: 3800000, quota_awarded_display: '$7.60', checkin_date: '2026-12-03' };
    const fetchMock = vi.fn(async () => Response.json({ success: true, data: reward }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(new HTHQuotaService(mockAuthService()).checkin()).resolves.toEqual(reward);
    expect(fetchMock).toHaveBeenCalledWith(new URL('http://127.0.0.1:3001/api/aionui/checkin'), {
      method: 'POST',
      headers: { Authorization: 'Bearer token-1' },
    });
  });

  it.each([
    { status: 200, message: 'Already checked in today' },
    { status: 401, message: 'Invalid or expired access token' },
  ])('rejects a failed check-in response with HTTP $status', async ({ status, message }) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ success: false, message }, { status }))
    );

    await expect(new HTHQuotaService(mockAuthService()).checkin()).rejects.toThrow(message);
  });

  it('rejects an invalid check-in response without returning a successful reward', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('not JSON', { status: 502 }))
    );

    await expect(new HTHQuotaService(mockAuthService()).getCheckinStatus()).rejects.toThrow(
      'hth check-in request failed: 502'
    );
  });

  it('does not sign in a different account if credentials change while resolving the paired identity', async () => {
    const auth = mockAuthService();
    vi.mocked(auth.getAccess).mockResolvedValueOnce({
      baseUrl: 'http://127.0.0.1:3001',
      token: 'token-other-account',
      email: 'other@example.com',
      personalApiKey: 'sk-other',
      personalApiKeyName: 'Other',
    });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(new HTHQuotaService(auth).checkin('user@example.com')).rejects.toThrow(
      'The paired check-in identity is no longer active'
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

function mockAuthService(): HTHAuthService {
  return {
    getAccess: vi.fn(async () => ({
      baseUrl: 'http://127.0.0.1:3001',
      token: 'token-1',
      email: 'user@example.com',
      personalApiKey: 'sk-personal-1',
    })),
  } as unknown as HTHAuthService;
}
