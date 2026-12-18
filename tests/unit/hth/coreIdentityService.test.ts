/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addCoreAuthorization,
  HTHCoreIdentityService,
  type RegisterRequestHeadersInterceptor,
} from '@/process/services/hth/coreIdentityService';

const HTH_ACCESS = {
  baseUrl: 'https://hth.example.test',
  token: 'hth-access-token',
  email: 'employee@example.test',
  personalApiKey: 'personal-api-key',
  personalApiKeyName: 'default',
};
const REMOTE_IDENTITY = { id: 'core-employee', username: 'Employee', email: 'employee@example.test' };

function sessionResponse(
  accessToken: string,
  csrfToken?: string,
  userId = REMOTE_IDENTITY.id,
  maxAge?: number
): Response {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  headers.append(
    'Set-Cookie',
    `aionui-session=${accessToken}; HttpOnly${maxAge !== undefined ? `; Max-Age=${maxAge}` : ''}`
  );
  if (csrfToken) headers.append('Set-Cookie', `aionui-csrf-token=${csrfToken}; SameSite=Strict`);
  return new Response(JSON.stringify({ success: true, data: { user: { id: userId } } }), { headers });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function identityServiceFixture(
  options: {
    onIdentityChanged?: () => Promise<void>;
    getBackendPort?: () => number;
    getBootstrapSecret?: () => string;
  } = {}
) {
  let interceptor: Parameters<RegisterRequestHeadersInterceptor>[0] | undefined;
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  const service = new HTHCoreIdentityService({
    getBackendPort: options.getBackendPort ?? (() => 64722),
    getBootstrapSecret: options.getBootstrapSecret ?? (() => 'bootstrap-secret'),
    registerRequestHeadersInterceptor: (callback) => {
      interceptor = callback;
    },
    onIdentityChanged: options.onIdentityChanged,
  });
  return { service, fetchMock, interceptor: interceptor! };
}

async function remoteIdentityFixture(onIdentityChanged?: () => Promise<void>, maxAge?: number) {
  const fixture = identityServiceFixture({ onIdentityChanged });
  fixture.fetchMock
    .mockResolvedValueOnce(new Response(null, { status: 200 }))
    .mockResolvedValueOnce(sessionResponse('desktop-core-access', 'desktop-core-csrf', REMOTE_IDENTITY.id, maxAge));
  await fixture.service.establish(HTH_ACCESS);
  return fixture;
}

describe('HTHCoreIdentityService', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('uses the normalized HTH email to establish and inject a Core session', async () => {
    let interceptor: Parameters<RegisterRequestHeadersInterceptor>[0] | undefined;
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200 })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: {
          getSetCookie: () => [
            'aionui-session=core-access-token; HttpOnly',
            'aionui-csrf-token=core-csrf-token; SameSite=Lax',
          ],
        },
      });
    vi.stubGlobal('fetch', fetchMock);
    const service = new HTHCoreIdentityService({
      getBackendPort: () => 64722,
      getBootstrapSecret: () => 'bootstrap-secret',
      registerRequestHeadersInterceptor: (callback) => {
        interceptor = callback;
      },
    });

    await service.establish({
      baseUrl: 'https://hth.example.test',
      token: 'hth-access-token',
      email: ' Employee@Example.Test ',
      personalApiKey: 'personal-api-key',
      personalApiKeyName: 'default',
    });

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'http://127.0.0.1:64722/api/auth/internal/external-users/employee%40example.test',
      expect.objectContaining({ method: 'PUT' })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'http://127.0.0.1:64722/api/auth/internal/external-sessions',
      expect.objectContaining({ method: 'POST' })
    );
    if (!interceptor) throw new Error('Expected the Core request interceptor to be registered');
    expect(interceptor('http://127.0.0.1:64722/api/conversations', {})).toMatchObject({
      Authorization: 'Bearer core-access-token',
      Cookie: 'aionui-csrf-token=core-csrf-token',
      'x-csrf-token': 'core-csrf-token',
    });
  });

  it('leaves requests anonymous when the Core session exchange returns incomplete session data', async () => {
    let interceptor: Parameters<RegisterRequestHeadersInterceptor>[0] | undefined;
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce({ ok: true, status: 200 })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          headers: { getSetCookie: () => ['aionui-session=core-access-token; HttpOnly'] },
        })
    );
    const service = new HTHCoreIdentityService({
      getBackendPort: () => 64722,
      getBootstrapSecret: () => 'bootstrap-secret',
      registerRequestHeadersInterceptor: (callback) => {
        interceptor = callback;
      },
    });

    await expect(
      service.establish({
        baseUrl: 'https://hth.example.test',
        token: 'hth-access-token',
        email: 'employee@example.test',
        personalApiKey: 'personal-api-key',
        personalApiKeyName: 'default',
      })
    ).rejects.toThrow('AionCore session exchange returned incomplete session data');

    if (!interceptor) throw new Error('Expected the Core request interceptor to be registered');
    expect(interceptor('http://127.0.0.1:64722/api/conversations', {})).toEqual({});
  });

  it('adds the Core session only to main-process requests targeting the active Core port', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200 })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: {
          getSetCookie: () => [
            'aionui-session=core-access-token; HttpOnly',
            'aionui-csrf-token=core-csrf-token; SameSite=Lax',
          ],
        },
      })
      .mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const service = new HTHCoreIdentityService({
      getBackendPort: () => 64722,
      getBootstrapSecret: () => 'bootstrap-secret',
      registerRequestHeadersInterceptor: () => undefined,
    });

    await service.establish({
      baseUrl: 'https://hth.example.test',
      token: 'hth-access-token',
      email: 'employee@example.test',
      personalApiKey: 'personal-api-key',
      personalApiKeyName: 'default',
    });
    await service.fetch('http://127.0.0.1:64722/api/assistants', { headers: { Accept: 'application/json' } });
    await service.fetch('https://hth.example.test/api/aionui/agent-configs', {
      headers: { Authorization: 'Bearer hth-access-token' },
    });

    const coreHeaders = new Headers((fetchMock.mock.calls[2][1] as RequestInit).headers);
    expect(coreHeaders.get('authorization')).toBe('Bearer core-access-token');
    expect(coreHeaders.get('x-csrf-token')).toBe('core-csrf-token');
    expect(coreHeaders.get('cookie')).toBe('aionui-csrf-token=core-csrf-token');

    const hthHeaders = new Headers((fetchMock.mock.calls[3][1] as RequestInit).headers);
    expect(hthHeaders.get('authorization')).toBe('Bearer hth-access-token');
    expect(hthHeaders.get('x-csrf-token')).toBeNull();
  });

  it('does not expose a remote identity or mint a session before desktop login', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const service = new HTHCoreIdentityService({
      getBackendPort: () => 64722,
      getBootstrapSecret: () => 'bootstrap-secret',
      registerRequestHeadersInterceptor: () => undefined,
    });

    expect(await service.getRemoteIdentity()).toBeNull();
    await expect(service.createRemoteSession(REMOTE_IDENTITY)).rejects.toThrow('desktop identity is unavailable');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns only the active user identity and excludes all backend credential fields', async () => {
    const { service, fetchMock } = await remoteIdentityFixture();
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          user: { id: REMOTE_IDENTITY.id, username: REMOTE_IDENTITY.username, password_hash: 'private-password-hash' },
          token: 'private-response-token',
          csrf_token: 'private-response-csrf',
        })
      )
    );

    expect(await service.getRemoteIdentity()).toEqual(REMOTE_IDENTITY);
    const coreHeaders = new Headers((fetchMock.mock.calls[2][1] as RequestInit).headers);
    expect(coreHeaders.get('authorization')).toBe('Bearer desktop-core-access');
    expect(coreHeaders.get('x-csrf-token')).toBe('desktop-core-csrf');
  });

  it('renews a rejected desktop credential once before re-reading the remote identity', async () => {
    const onIdentityChanged = vi.fn(async () => undefined);
    const { service, fetchMock } = await remoteIdentityFixture(onIdentityChanged);
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(sessionResponse('renewed-access', 'renewed-csrf'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ user: REMOTE_IDENTITY })));

    expect(await service.getRemoteIdentity()).toEqual(REMOTE_IDENTITY);
    expect(new Headers(fetchMock.mock.calls[4][1].headers).get('authorization')).toBe('Bearer renewed-access');
    expect(onIdentityChanged).not.toHaveBeenCalled();
  });

  it('mints a remote Core credential for the active external user without reusing desktop credentials', async () => {
    const { service, fetchMock, interceptor } = await remoteIdentityFixture();
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, user: REMOTE_IDENTITY })))
      .mockResolvedValueOnce(sessionResponse('remote-core-access', 'remote-core-csrf'));

    const remote = await service.createRemoteSession(REMOTE_IDENTITY);

    expect(remote).toEqual({
      identity: REMOTE_IDENTITY,
      headers: {
        Authorization: 'Bearer remote-core-access',
        'x-csrf-token': 'remote-core-csrf',
        Cookie: 'aionui-csrf-token=remote-core-csrf',
      },
    });
    expect(fetchMock).toHaveBeenLastCalledWith(
      'http://127.0.0.1:64722/api/auth/internal/external-sessions',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-aioncore-bootstrap-secret': 'bootstrap-secret' },
        body: JSON.stringify({ user_type: 'aionpro', external_user_id: HTH_ACCESS.email }),
      })
    );
    expect(interceptor('http://127.0.0.1:64722/api/conversations', {}).Authorization).toBe(
      'Bearer desktop-core-access'
    );
  });

  it('rejects pairing for an expected user other than the active desktop user', async () => {
    const { service, fetchMock } = await remoteIdentityFixture();
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ success: true, user: REMOTE_IDENTITY })));

    await expect(service.createRemoteSession({ id: 'another-user', username: 'Other' })).rejects.toThrow(
      'desktop identity is unavailable'
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each([
    { name: 'missing CSRF credential', access: 'remote-core-access', csrf: undefined, userId: REMOTE_IDENTITY.id },
    { name: 'missing access credential', access: '', csrf: 'remote-core-csrf', userId: REMOTE_IDENTITY.id },
    { name: 'different Core user', access: 'remote-core-access', csrf: 'remote-core-csrf', userId: 'different-user' },
  ])('rejects a remote session exchange with $name', async ({ access, csrf, userId }) => {
    const { service, fetchMock, interceptor } = await remoteIdentityFixture();
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, user: REMOTE_IDENTITY })))
      .mockResolvedValueOnce(sessionResponse(access, csrf, userId));

    await expect(service.createRemoteSession(REMOTE_IDENTITY)).rejects.toThrow('desktop identity changed');
    expect(interceptor('http://127.0.0.1:64722/api/conversations', {}).Authorization).toBe(
      'Bearer desktop-core-access'
    );
  });

  it('rejects an in-flight remote exchange after the desktop identity is cleared', async () => {
    const { service, fetchMock } = await remoteIdentityFixture();
    let finishExchange!: (response: Response) => void;
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, user: REMOTE_IDENTITY })))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishExchange = resolve;
          })
      )
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    const pending = service.createRemoteSession(REMOTE_IDENTITY);
    const rejected = expect(pending).rejects.toThrow('desktop identity changed');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
    await service.clear();
    finishExchange(sessionResponse('remote-core-access', 'remote-core-csrf'));

    await rejected;
    expect(await service.getRemoteIdentity()).toBeNull();
  });

  it('notifies the gateway on clear and removes the desktop credential from subsequent requests', async () => {
    const onIdentityChanged = vi.fn(async () => undefined);
    const { service, fetchMock, interceptor } = await remoteIdentityFixture(onIdentityChanged);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));
    await service.clear();

    expect(onIdentityChanged).toHaveBeenCalledOnce();
    expect(await service.getRemoteIdentity()).toBeNull();
    expect(interceptor('http://127.0.0.1:64722/api/conversations', {})).toEqual({});
  });

  it.each(['provisioning', 'session exchange'] as const)(
    'cannot restore an identity cleared during %s',
    async (stage) => {
      const { service, fetchMock, interceptor } = identityServiceFixture();
      const started = deferred<void>();
      const response = deferred<Response>();
      if (stage === 'session exchange') fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));
      fetchMock
        .mockImplementationOnce(() => {
          started.resolve();
          return response.promise;
        })
        .mockResolvedValue(new Response(null, { status: 200 }));
      const establishment = service.establish(HTH_ACCESS);
      const rejected = expect(establishment).rejects.toThrow('identity changed during establishment');
      await started.promise;
      await service.clear();
      response.resolve(
        stage === 'provisioning' ? new Response(null, { status: 200 }) : sessionResponse('stale-access', 'stale-csrf')
      );

      await rejected;
      expect(await service.getRemoteIdentity()).toBeNull();
      expect(interceptor('http://127.0.0.1:64722/api/conversations', {})).toEqual({});
    }
  );

  it('deduplicates concurrent establishment for the same identity and Core', async () => {
    const { service, fetchMock, interceptor } = identityServiceFixture();
    const started = deferred<void>();
    const response = deferred<Response>();
    fetchMock
      .mockImplementationOnce(() => {
        started.resolve();
        return response.promise;
      })
      .mockResolvedValueOnce(sessionResponse('deduplicated-access', 'deduplicated-csrf'));
    const first = service.establish(HTH_ACCESS);
    await started.promise;
    const second = service.establish({ ...HTH_ACCESS, email: ' Employee@Example.Test ' });
    response.resolve(new Response(null, { status: 200 }));
    await Promise.all([first, second]);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(interceptor('http://127.0.0.1:64722/api/conversations', {}).Authorization).toBe(
      'Bearer deduplicated-access'
    );
  });

  it('clears local authority before waiting for the remote gateway to close', async () => {
    const closing = deferred<void>();
    const { service, fetchMock, interceptor } = await remoteIdentityFixture(() => closing.promise);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));
    const cleared = service.clear();

    expect(interceptor('http://127.0.0.1:64722/api/conversations', {})).toEqual({});
    expect(await service.getRemoteIdentity()).toBeNull();
    closing.resolve();
    await cleared;
  });

  it('finishes old-user revocation before minting a same-user login session', async () => {
    const closing = deferred<void>();
    const { service, fetchMock, interceptor } = await remoteIdentityFixture(() => closing.promise);
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(sessionResponse('new-access', 'new-csrf'));
    const cleared = service.clear();
    const relogged = service.establish(HTH_ACCESS);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    closing.resolve();
    await Promise.all([cleared, relogged]);

    expect(fetchMock.mock.calls.slice(2).map(([url]) => new URL(url as string).pathname)).toEqual([
      '/api/auth/internal/external-sessions/revoke',
      '/api/auth/internal/external-users/employee%40example.test',
      '/api/auth/internal/external-sessions',
    ]);
    expect(interceptor('http://127.0.0.1:64722/api/conversations', {}).Authorization).toBe('Bearer new-access');
  });

  it.each(['account', 'source', 'port', 'bootstrap'] as const)(
    'replaces Core authority when %s changes and only revokes pairing for a different account or source',
    async (change) => {
      let port = 64722;
      let secret = 'bootstrap-secret';
      const onIdentityChanged = vi.fn(async () => undefined);
      const { service, fetchMock, interceptor } = identityServiceFixture({
        onIdentityChanged,
        getBackendPort: () => port,
        getBootstrapSecret: () => secret,
      });
      fetchMock
        .mockResolvedValueOnce(new Response(null, { status: 200 }))
        .mockResolvedValueOnce(sessionResponse('old-access', 'old-csrf'));
      await service.establish(HTH_ACCESS);
      if (change === 'port') port++;
      if (change === 'bootstrap') secret = 'replacement-bootstrap';
      const nextAccess = {
        ...HTH_ACCESS,
        ...(change === 'account' ? { email: 'other@example.test' } : {}),
        ...(change === 'source' ? { baseUrl: 'https://other.example.test' } : {}),
      };
      fetchMock
        .mockResolvedValueOnce(new Response(null, { status: 200 }))
        .mockResolvedValueOnce(sessionResponse('new-access', 'new-csrf'));
      const establishing = service.establish(nextAccess);
      expect(interceptor(`http://127.0.0.1:${port}/api/conversations`, {})).toEqual({});
      await establishing;

      expect(onIdentityChanged).toHaveBeenCalledTimes(change === 'account' || change === 'source' ? 1 : 0);
      expect(interceptor(`http://127.0.0.1:${port}/api/conversations`, {}).Authorization).toBe('Bearer new-access');
    }
  );

  it('does not authorize an old remote exchange after same-user relogin with identical token values', async () => {
    const { service, fetchMock } = await remoteIdentityFixture();
    const started = deferred<void>();
    const response = deferred<Response>();
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, user: REMOTE_IDENTITY })))
      .mockImplementationOnce(() => {
        started.resolve();
        return response.promise;
      })
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(sessionResponse('desktop-core-access', 'desktop-core-csrf'));
    const pending = service.createRemoteSession(REMOTE_IDENTITY);
    const rejected = expect(pending).rejects.toThrow('desktop identity changed');
    await started.promise;
    await service.clear();
    await service.establish(HTH_ACCESS);
    response.resolve(sessionResponse('stale-remote-access', 'stale-remote-csrf'));

    await rejected;
  });

  it('does not return an old identity response after same-user relogin', async () => {
    const { service, fetchMock } = await remoteIdentityFixture();
    const started = deferred<void>();
    const response = deferred<Response>();
    fetchMock
      .mockImplementationOnce(() => {
        started.resolve();
        return response.promise;
      })
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(sessionResponse('desktop-core-access', 'desktop-core-csrf'))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, user: { ...REMOTE_IDENTITY, username: 'Fresh login' } }))
      );
    const pending = service.getRemoteIdentity();
    await started.promise;
    await service.clear();
    await service.establish(HTH_ACCESS);
    expect((await service.getRemoteIdentity())?.username).toBe('Fresh login');
    response.resolve(new Response(JSON.stringify({ success: true, user: REMOTE_IDENTITY })));

    expect(await pending).toBeNull();
  });

  it('coalesces concurrent identity reads and reuses only public identity during its TTL', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { service, fetchMock } = await remoteIdentityFixture();
    const started = deferred<void>();
    const response = deferred<Response>();
    fetchMock.mockImplementationOnce(() => {
      started.resolve();
      return response.promise;
    });
    const first = service.getRemoteIdentity();
    await started.promise;
    const second = service.getRemoteIdentity();
    response.resolve(
      new Response(JSON.stringify({ success: true, user: { ...REMOTE_IDENTITY, token: 'private-fixture' } }))
    );

    expect(await Promise.all([first, second])).toEqual([REMOTE_IDENTITY, REMOTE_IDENTITY]);
    vi.setSystemTime(Date.now() + 9_999);
    expect(await service.getRemoteIdentity()).toEqual(REMOTE_IDENTITY);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('revalidates public identity after the ten-second TTL expires', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { service, fetchMock } = await remoteIdentityFixture();
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, user: REMOTE_IDENTITY })))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, user: { ...REMOTE_IDENTITY, username: 'Revalidated' } }))
      );
    await service.getRemoteIdentity();
    vi.setSystemTime(Date.now() + 10_000);

    expect((await service.getRemoteIdentity())?.username).toBe('Revalidated');
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it.each([429, 500, 503])('does not cache a transient %s identity failure as a logout', async (status) => {
    const { service, fetchMock } = await remoteIdentityFixture();
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, user: REMOTE_IDENTITY })));

    await expect(service.getRemoteIdentity()).rejects.toThrow(`identity read failed (${status})`);
    expect(await service.getRemoteIdentity()).toEqual(REMOTE_IDENTITY);
  });

  it('stops retrying an identity request after a renewed credential is still rejected', async () => {
    const { service, fetchMock } = await remoteIdentityFixture();
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(sessionResponse('renewed-access', 'renewed-csrf'))
      .mockResolvedValueOnce(new Response(null, { status: 401 }));

    await expect(service.getRemoteIdentity()).rejects.toThrow('identity read failed (401)');
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it.each(['identity', 'fetch', 'establish'])(
    'renews an expiring desktop credential before %s without revoking pairing',
    async (operation) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const onIdentityChanged = vi.fn(async () => undefined);
      const { service, fetchMock, interceptor } = await remoteIdentityFixture(onIdentityChanged, 120);
      vi.setSystemTime(Date.now() + 60_000);
      fetchMock
        .mockResolvedValueOnce(sessionResponse('renewed-access', 'renewed-csrf', REMOTE_IDENTITY.id, 3600))
        .mockResolvedValueOnce(new Response(JSON.stringify({ user: REMOTE_IDENTITY })));

      if (operation === 'identity') expect(await service.getRemoteIdentity()).toEqual(REMOTE_IDENTITY);
      else if (operation === 'fetch') await service.fetch('http://127.0.0.1:64722/api/conversations');
      else await service.establish(HTH_ACCESS);

      expect(interceptor('http://127.0.0.1:64722/api/conversations', {}).Authorization).toBe('Bearer renewed-access');
      expect(onIdentityChanged).not.toHaveBeenCalled();
      expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/external-sessions'))).toHaveLength(2);
    }
  );

  it('coalesces renewal across concurrent identity reads, host requests and same-account establishment', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const onIdentityChanged = vi.fn(async () => undefined);
    const { service, fetchMock } = await remoteIdentityFixture(onIdentityChanged, 120);
    vi.setSystemTime(Date.now() + 60_000);
    const started = deferred<void>();
    const response = deferred<Response>();
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/external-sessions')) {
        started.resolve();
        return response.promise;
      }
      return new Response(JSON.stringify({ user: REMOTE_IDENTITY }));
    });
    const first = service.getRemoteIdentity();
    await started.promise;
    const second = service.fetch('http://127.0.0.1:64722/api/conversations');
    const third = service.establish(HTH_ACCESS);
    response.resolve(sessionResponse('renewed-access', 'renewed-csrf', REMOTE_IDENTITY.id, 3600));

    await Promise.all([first, second, third]);

    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/external-sessions'))).toHaveLength(2);
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/external-users/'))).toHaveLength(1);
    expect(onIdentityChanged).not.toHaveBeenCalled();
  });

  it('leaves a failed renewal retryable without clearing the active desktop identity', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { service, fetchMock, interceptor } = await remoteIdentityFixture(undefined, 120);
    vi.setSystemTime(Date.now() + 60_000);
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(sessionResponse('renewed-access', 'renewed-csrf', REMOTE_IDENTITY.id, 3600))
      .mockResolvedValueOnce(new Response(JSON.stringify({ user: REMOTE_IDENTITY })));

    await expect(service.getRemoteIdentity()).rejects.toThrow('session renewal failed (503)');
    expect(await service.getRemoteIdentity()).toEqual(REMOTE_IDENTITY);
    expect(interceptor('http://127.0.0.1:64722/api/conversations', {}).Authorization).toBe('Bearer renewed-access');
  });

  it('never retries a business write merely because Core returned 401', async () => {
    const { service, fetchMock } = await remoteIdentityFixture();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));

    const response = await service.fetch('http://127.0.0.1:64722/api/conversations', { method: 'POST' });

    expect(response.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each(['identity', 'fetch'])('cannot restore a desktop credential cleared during %s renewal', async (operation) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { service, fetchMock, interceptor } = await remoteIdentityFixture(undefined, 120);
    vi.setSystemTime(Date.now() + 60_000);
    const started = deferred<void>();
    const response = deferred<Response>();
    fetchMock
      .mockImplementationOnce(() => {
        started.resolve();
        return response.promise;
      })
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    const pending =
      operation === 'identity'
        ? service.getRemoteIdentity()
        : service.fetch('http://127.0.0.1:64722/api/conversations');
    const rejected =
      operation === 'fetch' ? expect(pending).rejects.toThrow('identity changed during renewal') : undefined;
    await started.promise;
    await service.clear();
    response.resolve(sessionResponse('stale-access', 'stale-csrf', REMOTE_IDENTITY.id, 3600));

    if (rejected) await rejected;
    else expect(await pending).toBeNull();
    expect(await service.getRemoteIdentity()).toBeNull();
    expect(interceptor('http://127.0.0.1:64722/api/conversations', {})).toEqual({});
  });

  it.each([
    { cookieSeconds: 30, jwtSeconds: 90, expectedSeconds: 30 },
    { cookieSeconds: 90, jwtSeconds: 30, expectedSeconds: 30 },
    { cookieSeconds: undefined, jwtSeconds: 90, expectedSeconds: 90 },
    { cookieSeconds: 90, jwtSeconds: undefined, expectedSeconds: 90 },
  ])(
    'returns the earlier Core credential expiry from cookie $cookieSeconds and JWT $jwtSeconds',
    async ({ cookieSeconds, jwtSeconds, expectedSeconds }) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
      const { service, fetchMock } = await remoteIdentityFixture();
      const token =
        jwtSeconds === undefined
          ? 'opaque-access'
          : `header.${Buffer.from(JSON.stringify({ exp: Date.now() / 1000 + jwtSeconds })).toString('base64url')}.signature`;
      fetchMock
        .mockResolvedValueOnce(new Response(JSON.stringify({ user: REMOTE_IDENTITY })))
        .mockResolvedValueOnce(sessionResponse(token, 'remote-csrf', REMOTE_IDENTITY.id, cookieSeconds));

      const session = await service.createRemoteSession(REMOTE_IDENTITY);

      expect(session.expiresAt).toBe(Date.now() + expectedSeconds * 1000);
    }
  );

  it('invalidates a cached identity immediately on clear and same-user relogin', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { service, fetchMock } = await remoteIdentityFixture();
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ success: true, user: REMOTE_IDENTITY })));
    await service.getRemoteIdentity();
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(sessionResponse('new-access', 'new-csrf'))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, user: { ...REMOTE_IDENTITY, username: 'Fresh login' } }))
      );
    await service.clear();
    expect(await service.getRemoteIdentity()).toBeNull();
    await service.establish(HTH_ACCESS);

    expect((await service.getRemoteIdentity())?.username).toBe('Fresh login');
    expect(fetchMock).toHaveBeenCalledTimes(7);
  });

  it('revokes the captured account on its original Core when a replacement login starts during cleanup', async () => {
    let port = 64722;
    let secret = 'original-bootstrap';
    const closing = deferred<void>();
    const { service, fetchMock } = identityServiceFixture({
      onIdentityChanged: () => closing.promise,
      getBackendPort: () => port,
      getBootstrapSecret: () => secret,
    });
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(sessionResponse('old-access', 'old-csrf'));
    await service.establish(HTH_ACCESS);
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(sessionResponse('replacement-access', 'replacement-csrf'));
    const cleared = service.clear();
    port = 64723;
    secret = 'replacement-bootstrap';
    const replaced = service.establish({ ...HTH_ACCESS, email: 'replacement@example.test' });
    closing.resolve();
    await Promise.all([cleared, replaced]);

    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/revoke'))).toEqual([
      [
        'http://127.0.0.1:64722/api/auth/internal/external-sessions/revoke',
        expect.objectContaining({
          headers: { 'Content-Type': 'application/json', 'x-aioncore-bootstrap-secret': 'original-bootstrap' },
          body: JSON.stringify({ user_type: 'aionpro', external_user_id: HTH_ACCESS.email }),
        }),
      ],
    ]);
  });
});

describe('account-bound Core requests', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps the original account authorization and CSRF protection for a captured write', async () => {
    const { service, fetchMock } = await remoteIdentityFixture();
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ user: REMOTE_IDENTITY })));
    const context = await service.captureRequestContext();
    fetchMock.mockResolvedValueOnce(new Response('{}', { headers: { 'Content-Type': 'application/json' } }));

    await context.fetch('/api/skills/import', { method: 'POST', body: '{}' });

    expect(context.scope).toBe(REMOTE_IDENTITY.id);
    const [url, request] = fetchMock.mock.calls.at(-1)!;
    expect(url).toBe('http://127.0.0.1:64722/api/skills/import');
    const headers = new Headers(request.headers);
    expect(headers.get('authorization')).toBe('Bearer desktop-core-access');
    expect(headers.get('x-csrf-token')).toBe('desktop-core-csrf');
  });

  it('rejects a captured operation after logout and even after the same account logs back in', async () => {
    const { service, fetchMock } = await remoteIdentityFixture();
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ user: REMOTE_IDENTITY })));
    const context = await service.captureRequestContext();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));
    await service.clear();
    const callsAfterLogout = fetchMock.mock.calls.length;
    await expect(context.fetch('/api/skills/import', { method: 'POST' })).rejects.toThrow('identity changed');
    expect(fetchMock).toHaveBeenCalledTimes(callsAfterLogout);
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(sessionResponse('new-access', 'new-csrf'));
    await service.establish(HTH_ACCESS);
    const callsAfterLogin = fetchMock.mock.calls.length;
    await expect(context.fetch('/api/skills/import', { method: 'POST' })).rejects.toThrow('identity changed');
    expect(fetchMock).toHaveBeenCalledTimes(callsAfterLogin);
  });

  it('cannot capture an unauthenticated context or forward its credentials to another origin', async () => {
    const { service, fetchMock } = identityServiceFixture();
    await expect(service.captureRequestContext()).rejects.toThrow('unavailable');
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(sessionResponse('desktop-access', 'desktop-csrf'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ user: REMOTE_IDENTITY })));
    await service.establish(HTH_ACCESS);
    const context = await service.captureRequestContext();
    const callsBefore = fetchMock.mock.calls.length;
    await expect(context.fetch('https://api.skillhub.cn/api/skills')).rejects.toThrow('Core API path');
    expect(fetchMock).toHaveBeenCalledTimes(callsBefore);
  });
});

describe('addCoreAuthorization', () => {
  it('does not replace authorization for another server', () => {
    const headers = { Authorization: 'Bearer another-service' };

    expect(addCoreAuthorization('http://127.0.0.1:64723/api/conversations', headers, 64722, 'core-token')).toBe(
      headers
    );
  });
});
