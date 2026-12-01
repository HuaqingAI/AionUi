import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RemoteAuthController,
  type RemoteBackendSession,
  type RemoteDesktopOperation,
  type RemoteIdentity,
} from './index.js';

const { randomIntMock } = vi.hoisted(() => ({ randomIntMock: vi.fn<(min: number, max: number) => number>() }));

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  randomIntMock.mockImplementation((min, max) => actual.randomInt(min, max));
  return { ...actual, randomInt: randomIntMock };
});

const ORIGIN = 'http://127.0.0.1:25809';
const CSRF_COOKIE = 'hqbuddy-webui-csrf';
const CORE_HEADERS = {
  Authorization: 'Bearer test-core-access-credential',
  Cookie: 'aionui-csrf-token=test-core-csrf-credential',
  'x-csrf-token': 'test-core-csrf-credential',
};

class ResponseFixture extends EventEmitter {
  statusCode = 200;
  headers: Record<string, string | string[]> = {};
  body = '';

  setHeader(name: string, value: string | string[]): this {
    this.headers[name.toLowerCase()] = value;
    return this;
  }

  end(body: string): void {
    this.body = body;
    this.emit('finish');
  }
}

function request(
  path: string,
  options: {
    method?: string;
    cookies?: string;
    csrf?: string;
    origin?: string | null;
    body?: unknown;
    upgrade?: string;
  } = {}
): IncomingMessage {
  const body = options.body === undefined ? [] : [JSON.stringify(options.body)];
  return Object.assign(Readable.from(body), {
    url: path,
    method: options.method ?? 'GET',
    headers: {
      host: '127.0.0.1:25809',
      ...(options.origin === null ? {} : { origin: options.origin ?? ORIGIN }),
      ...(options.cookies ? { cookie: options.cookies } : {}),
      ...(options.csrf ? { 'x-csrf-token': options.csrf } : {}),
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(options.upgrade ? { upgrade: options.upgrade } : {}),
    },
    socket: new Socket(),
  }) as unknown as IncomingMessage;
}

async function handle(controller: RemoteAuthController, req: IncomingMessage): Promise<ResponseFixture> {
  const res = new ResponseFixture();
  await controller.handleRequest(req, res as unknown as ServerResponse);
  return res;
}

function responseCookies(res: ResponseFixture): Record<string, string> {
  const values = res.headers['set-cookie'];
  const cookies = Array.isArray(values) ? values : values ? [values] : [];
  return Object.fromEntries(
    cookies.map((cookie) => {
      const cookieValue = cookie.split(';')[0];
      const separator = cookieValue.indexOf('=');
      return [cookieValue.slice(0, separator), cookieValue.slice(separator + 1)];
    })
  );
}

function cookieHeader(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
}

async function pair(
  controller: RemoteAuthController
): Promise<{ cookies: string; csrf: string; response: ResponseFixture }> {
  const pairingCode = await controller.createPairingCode();
  const status = await handle(controller, request('/api/auth/status'));
  const preSession = responseCookies(status);
  const response = await handle(
    controller,
    request('/api/webui/pair', {
      method: 'POST',
      cookies: cookieHeader(preSession),
      csrf: preSession[CSRF_COOKIE],
      body: { code: pairingCode.code },
    })
  );
  const cookies = responseCookies(response);
  return { cookies: cookieHeader(cookies), csrf: cookies[CSRF_COOKIE], response };
}

describe('remote browser authorization', () => {
  let controller: RemoteAuthController;
  let identity: RemoteIdentity | null;
  let createBackendSession: ReturnType<typeof vi.fn<(user: RemoteIdentity) => Promise<RemoteBackendSession>>>;
  let getDesktopInfo: ReturnType<
    typeof vi.fn<(operation: RemoteDesktopOperation, query: URLSearchParams) => Promise<unknown>>
  >;

  beforeEach(() => {
    randomIntMock.mockClear();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    identity = { id: 'account-a', username: 'Alice', email: 'alice@example.test' };
    createBackendSession = vi.fn(async (user) => ({ identity: { ...user }, headers: { ...CORE_HEADERS } }));
    getDesktopInfo = vi.fn(async (operation) => ({ operation, available: true }));
    controller = new RemoteAuthController({
      getIdentity: async () => identity,
      createBackendSession,
      getDesktopInfo,
    });
  });

  afterEach(() => {
    controller.stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('rejects unpaired API access and reports remote pairing without creating a Core session', async () => {
    const user = await handle(controller, request('/api/auth/user'));
    const status = await handle(controller, request('/api/auth/status'));

    expect(user.statusCode).toBe(401);
    expect(JSON.parse(status.body)).toEqual({
      success: true,
      remote_pairing: true,
      needs_setup: false,
      is_authenticated: false,
    });
    expect(createBackendSession).not.toHaveBeenCalled();
  });

  it.each([
    { randomValue: 0, code: '000000' },
    { randomValue: 999999, code: '999999' },
  ])('issues the six-digit code $code for three minutes without logging it', async ({ randomValue, code }) => {
    randomIntMock.mockReturnValueOnce(randomValue);

    const pairingCode = await controller.createPairingCode();

    expect(pairingCode).toEqual({ code, expires_at_ms: Date.now() + 3 * 60 * 1000 });
    expect(randomIntMock).toHaveBeenCalledWith(0, 1_000_000);
    expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain(code);
  });

  it('accepts a six-digit code with leading zeroes and surrounding whitespace', async () => {
    randomIntMock.mockReturnValueOnce(7);
    const pairingCode = await controller.createPairingCode();
    const pre = responseCookies(await handle(controller, request('/api/auth/status')));
    const res = await handle(
      controller,
      request('/api/webui/pair', {
        method: 'POST',
        cookies: cookieHeader(pre),
        csrf: pre[CSRF_COOKIE],
        body: { code: `  ${pairingCode.code}  ` },
      })
    );

    expect(res.statusCode).toBe(200);
    expect(createBackendSession).toHaveBeenCalledOnce();
  });

  it('keeps an unused code valid until the end of its three-minute lifetime', async () => {
    const pairingCode = await controller.createPairingCode();
    vi.setSystemTime(Date.now() + 3 * 60 * 1000 - 1);
    const pre = responseCookies(await handle(controller, request('/api/auth/status')));
    const res = await handle(
      controller,
      request('/api/webui/pair', {
        method: 'POST',
        cookies: cookieHeader(pre),
        csrf: pre[CSRF_COOKIE],
        body: { code: pairingCode.code },
      })
    );

    expect(res.statusCode).toBe(200);
  });

  it.each([
    { age: 5 * 60 * 1000 - 1, status: 200 },
    { age: 5 * 60 * 1000, status: 403 },
  ])('keeps pre-session CSRF on its five-minute lifetime at age $age', async ({ age, status }) => {
    const initialStatus = await handle(controller, request('/api/auth/status'));
    const pre = responseCookies(initialStatus);
    vi.setSystemTime(Date.now() + age);
    const pairingCode = await controller.createPairingCode();

    const res = await handle(
      controller,
      request('/api/webui/pair', {
        method: 'POST',
        cookies: cookieHeader(pre),
        csrf: pre[CSRF_COOKIE],
        body: { code: pairingCode.code },
      })
    );

    expect(initialStatus.headers['set-cookie']).toContain('Max-Age=300');
    expect(res.statusCode).toBe(status);
  });

  it('issues a different code when a refresh initially draws the previous value', async () => {
    randomIntMock.mockReturnValueOnce(123456).mockReturnValueOnce(123456).mockReturnValueOnce(654321);
    const previous = await controller.createPairingCode();

    const refreshed = await controller.createPairingCode();

    expect([previous.code, refreshed.code]).toEqual(['123456', '654321']);
  });

  it.each([
    { code: '12345' },
    { code: '1234567' },
    { code: '12-3456' },
    { code: '1234 56' },
    { code: '１２３４５６' },
    { code: 'MUP4B4' },
    { code: 123456 },
    { token: '123456' },
    { token: 'x'.repeat(43) },
  ])('rejects invalid numeric pairing input %j', async (body) => {
    randomIntMock.mockReturnValueOnce(123456);
    await controller.createPairingCode();
    const pre = responseCookies(await handle(controller, request('/api/auth/status')));
    const res = await handle(
      controller,
      request('/api/webui/pair', {
        method: 'POST',
        cookies: cookieHeader(pre),
        csrf: pre[CSRF_COOKIE],
        body,
      })
    );

    expect([res.statusCode, JSON.parse(res.body).code]).toEqual([401, 'PAIRING_INVALID']);
    expect(createBackendSession).not.toHaveBeenCalled();
  });

  it('pairs with independent opaque browser credentials and keeps Core credentials out of responses and logs', async () => {
    const paired = await pair(controller);
    const authorized = await controller.authorizeRequest(request('/api/conversations', { cookies: paired.cookies }));
    const cookieValues = paired.response.headers['set-cookie'] as string[];

    expect(authorized?.headers).toEqual(CORE_HEADERS);
    expect(cookieValues).toEqual([
      expect.stringMatching(
        /^hqbuddy-webui-session=[A-Za-z0-9_-]{43}; Path=\/; SameSite=Strict; Max-Age=28800; HttpOnly$/
      ),
      expect.stringMatching(/^hqbuddy-webui-csrf=[A-Za-z0-9_-]{43}; Path=\/; SameSite=Strict; Max-Age=28800$/),
    ]);
    expect(JSON.stringify([paired.response.body, cookieValues, vi.mocked(console.info).mock.calls])).not.toContain(
      'test-core-'
    );
  });

  it.each([
    { origin: 'https://attacker.example', csrf: 'valid' },
    { origin: null, csrf: 'valid' },
    { origin: ORIGIN, csrf: 'missing' },
    { origin: ORIGIN, csrf: 'incorrect' },
  ])('rejects a pairing request with origin=$origin and csrf=$csrf', async ({ origin, csrf }) => {
    const pairingCode = await controller.createPairingCode();
    const pre = responseCookies(await handle(controller, request('/api/auth/status')));
    const res = await handle(
      controller,
      request('/api/webui/pair', {
        method: 'POST',
        origin,
        cookies: cookieHeader(pre),
        csrf: csrf === 'valid' ? pre[CSRF_COOKIE] : csrf === 'missing' ? undefined : 'incorrect',
        body: { code: pairingCode.code },
      })
    );

    expect(res.statusCode).toBe(403);
    expect(JSON.parse(res.body).code).toBe('CSRF_INVALID');
    expect(createBackendSession).not.toHaveBeenCalled();
  });

  it('rejects arbitrary matching cookie/header values that were never issued as a pre-session', async () => {
    const pairingCode = await controller.createPairingCode();
    const forged = 'x'.repeat(43);
    const res = await handle(
      controller,
      request('/api/webui/pair', {
        method: 'POST',
        cookies: `${CSRF_COOKIE}=${forged}`,
        csrf: forged,
        body: { code: pairingCode.code },
      })
    );

    expect(res.statusCode).toBe(403);
    expect(createBackendSession).not.toHaveBeenCalled();
  });

  it.each(['rotated', 'expired', 'invalid'] as const)('rejects a %s pairing code', async (condition) => {
    const pairingCode = await controller.createPairingCode();
    if (condition === 'rotated') await controller.createPairingCode();
    if (condition === 'expired') vi.setSystemTime(Date.now() + 3 * 60 * 1000);
    const pre = responseCookies(await handle(controller, request('/api/auth/status')));
    const res = await handle(
      controller,
      request('/api/webui/pair', {
        method: 'POST',
        cookies: cookieHeader(pre),
        csrf: pre[CSRF_COOKIE],
        body: { code: condition === 'invalid' ? 'x'.repeat(43) : pairingCode.code },
      })
    );

    expect(res.statusCode).toBe(401);
    expect(JSON.parse(res.body).code).toBe('PAIRING_INVALID');
    expect(createBackendSession).not.toHaveBeenCalled();
  });

  it('consumes a code before Core exchange so concurrent replay cannot mint another session', async () => {
    let completeExchange!: (value: RemoteBackendSession) => void;
    createBackendSession.mockImplementation(
      () =>
        new Promise((resolve) => {
          completeExchange = resolve;
        })
    );
    const pairingCode = await controller.createPairingCode();
    const pre = responseCookies(await handle(controller, request('/api/auth/status')));
    const options = {
      method: 'POST',
      cookies: cookieHeader(pre),
      csrf: pre[CSRF_COOKIE],
      body: { code: pairingCode.code },
    };
    const first = handle(controller, request('/api/webui/pair', options));
    await vi.waitFor(() => expect(createBackendSession).toHaveBeenCalledOnce());
    const secondPre = responseCookies(await handle(controller, request('/api/auth/status')));
    const second = await handle(
      controller,
      request('/api/webui/pair', { ...options, cookies: cookieHeader(secondPre), csrf: secondPre[CSRF_COOKIE] })
    );
    completeExchange({ identity: identity!, headers: CORE_HEADERS });

    expect(second.statusCode).toBe(401);
    expect((await first).statusCode).toBe(200);
    expect(createBackendSession).toHaveBeenCalledOnce();
  });

  it('does not create a browser session when Core exchange fails or returns a different user', async () => {
    createBackendSession.mockResolvedValue({ identity: { id: 'account-b', username: 'Bob' }, headers: CORE_HEADERS });
    const result = await pair(controller);

    expect(result.response.statusCode).toBe(503);
    expect(JSON.parse(result.response.body).code).toBe('REMOTE_IDENTITY_UNAVAILABLE');
    expect(result.response.headers['set-cookie']).toBeUndefined();
  });

  it('reports Core exchange failures without revealing their credential-bearing error messages', async () => {
    createBackendSession.mockRejectedValue(new Error('Bearer secret-core-failure'));
    const result = await pair(controller);

    expect(result.response.statusCode).toBe(503);
    expect(JSON.stringify([result.response.body, vi.mocked(console.warn).mock.calls])).not.toContain(
      'secret-core-failure'
    );
  });

  it('rejects a pairing exchange that crosses a desktop logout and login even for the same account', async () => {
    let completeExchange!: (value: RemoteBackendSession) => void;
    createBackendSession.mockImplementation(
      () =>
        new Promise((resolve) => {
          completeExchange = resolve;
        })
    );
    const originalIdentity = identity!;
    const pending = pair(controller);
    await vi.waitFor(() => expect(createBackendSession).toHaveBeenCalledOnce());
    identity = null;
    await handle(controller, request('/api/auth/status'));
    identity = originalIdentity;
    await handle(controller, request('/api/auth/status'));
    completeExchange({ identity: originalIdentity, headers: CORE_HEADERS });

    expect((await pending).response.statusCode).toBe(503);
  });

  it('shares five failed attempts across concurrent requests and code refreshes until the next minute', async () => {
    await controller.createPairingCode();
    const pre = responseCookies(await handle(controller, request('/api/auth/status')));
    const options = {
      method: 'POST',
      cookies: cookieHeader(pre),
      csrf: pre[CSRF_COOKIE],
      body: { code: 'x'.repeat(43) },
    };
    const attempts = await Promise.all(
      Array.from({ length: 8 }, () => handle(controller, request('/api/webui/pair', options)))
    );
    const pairingCode = await controller.createPairingCode();
    const freshPre = responseCookies(await handle(controller, request('/api/auth/status')));
    const validOptions = {
      ...options,
      cookies: cookieHeader(freshPre),
      csrf: freshPre[CSRF_COOKIE],
      body: { code: pairingCode.code },
    };
    const blocked = await handle(controller, request('/api/webui/pair', validOptions));
    vi.setSystemTime(Date.now() + 60 * 1000);
    const valid = await handle(controller, request('/api/webui/pair', validOptions));

    expect(attempts.map((res) => res.statusCode).toSorted()).toEqual([401, 401, 401, 401, 401, 429, 429, 429]);
    expect([blocked.statusCode, JSON.parse(blocked.body).code, blocked.headers['retry-after']]).toEqual([
      429,
      'PAIRING_RATE_LIMITED',
      '60',
    ]);
    expect(valid.statusCode).toBe(200);
  });

  it('preserves failures from the current minute after a successful pairing', async () => {
    const pairingCode = await controller.createPairingCode();
    const pre = responseCookies(await handle(controller, request('/api/auth/status')));
    const options = { method: 'POST', cookies: cookieHeader(pre), csrf: pre[CSRF_COOKIE] };
    await Promise.all(
      Array.from({ length: 4 }, () =>
        handle(controller, request('/api/webui/pair', { ...options, body: { code: 'invalid' } }))
      )
    );
    const paired = await handle(
      controller,
      request('/api/webui/pair', { ...options, body: { code: pairingCode.code } })
    );
    const nextCode = await controller.createPairingCode();
    const nextPre = responseCookies(await handle(controller, request('/api/auth/status')));
    const nextOptions = { ...options, cookies: cookieHeader(nextPre), csrf: nextPre[CSRF_COOKIE] };
    const failed = await handle(controller, request('/api/webui/pair', { ...nextOptions, body: { code: 'invalid' } }));
    const blocked = await handle(
      controller,
      request('/api/webui/pair', { ...nextOptions, body: { code: nextCode.code } })
    );

    expect([paired.statusCode, failed.statusCode, blocked.statusCode]).toEqual([200, 401, 429]);
    expect(createBackendSession).toHaveBeenCalledOnce();
  });

  it('rejects duplicate session cookies and does not accept client-supplied Core authorization as a browser session', async () => {
    const paired = await pair(controller);
    const cookies = responseCookies(paired.response);
    const duplicate = request('/api/conversations', {
      cookies: `${paired.cookies}; hqbuddy-webui-session=${cookies['hqbuddy-webui-session']}`,
    });
    const forged = request('/api/conversations');
    forged.headers.authorization = CORE_HEADERS.Authorization;

    expect(await controller.authorizeRequest(duplicate)).toBeNull();
    expect(await controller.authorizeRequest(forged)).toBeNull();
  });

  it('requires same-origin session CSRF on writes while websocket upgrades use Origin plus the opaque cookie', async () => {
    const paired = await pair(controller);
    const rejectedWrite = await controller.authorizeRequest(
      request('/api/conversations', { method: 'POST', cookies: paired.cookies })
    );
    const acceptedWrite = await controller.authorizeRequest(
      request('/api/conversations', { method: 'POST', cookies: paired.cookies, csrf: paired.csrf })
    );
    const upgrade = await controller.authorizeRequest(
      request('/ws', { cookies: paired.cookies, upgrade: 'websocket' })
    );

    expect(rejectedWrite).toBeNull();
    expect(acceptedWrite?.sessionId).toBe(upgrade?.sessionId);
    expect(upgrade?.headers).toEqual(CORE_HEADERS);
  });

  it.each([null, 'http://attacker.example', 'https://127.0.0.1:25809'])(
    'rejects websocket Origin %s',
    async (origin) => {
      const paired = await pair(controller);
      const authorized = await controller.authorizeRequest(
        request('/ws', { cookies: paired.cookies, origin, upgrade: 'websocket' })
      );

      expect(authorized).toBeNull();
    }
  );

  it.each([
    '/api/auth/internal/external-sessions',
    '/api/auth/%69nternal/users/system',
    '/api/auth/refresh',
    '/api/auth/qr-login',
    '/api/webui/reset-password',
    '/api/ws-token',
    '/login',
  ])('blocks remote access to credential-management route %s', async (path) => {
    const paired = await pair(controller);
    const res = await handle(controller, request(path, { cookies: paired.cookies }));

    expect(res.statusCode).toBe(403);
    expect(JSON.parse(res.body).code).toBe('REMOTE_OPERATION_FORBIDDEN');
    expect(await controller.authorizeRequest(request(path, { cookies: paired.cookies }))).toBeNull();
  });

  it('expires idle browser sessions and closes their live sockets at the thirty-minute boundary', async () => {
    const paired = await pair(controller);
    const authorized = await controller.authorizeRequest(
      request('/ws', { cookies: paired.cookies, upgrade: 'websocket' })
    );
    const socket = new Socket();
    controller.trackSocket(authorized!.sessionId, socket);
    vi.setSystemTime(Date.now() + 30 * 60 * 1000);

    expect(await controller.authorizeRequest(request('/api/conversations', { cookies: paired.cookies }))).toBeNull();
    expect(socket.destroyed).toBe(true);
  });

  it('enforces absolute expiry even when recent activity has kept a browser session alive', async () => {
    const paired = await pair(controller);
    const beginning = Date.now();
    for (const minutes of [29, 58, 87, 116, 145, 174, 203, 232, 261, 290, 319, 348, 377, 406, 435, 464, 479]) {
      vi.setSystemTime(beginning + minutes * 60 * 1000);
      // eslint-disable-next-line no-await-in-loop -- Each request must observe its own simulated activity time.
      await controller.authorizeRequest(request('/api/conversations', { cookies: paired.cookies }));
    }
    vi.setSystemTime(beginning + 8 * 60 * 60 * 1000);

    expect(await controller.authorizeRequest(request('/api/conversations', { cookies: paired.cookies }))).toBeNull();
  });

  it('revokes sessions and codes when the desktop identity changes and closes established sockets', async () => {
    const paired = await pair(controller);
    const authorized = await controller.authorizeRequest(
      request('/ws', { cookies: paired.cookies, upgrade: 'websocket' })
    );
    const socket = new Socket();
    controller.trackSocket(authorized!.sessionId, socket);
    const pairingCode = await controller.createPairingCode();
    identity = { id: 'account-b', username: 'Bob' };
    await vi.advanceTimersByTimeAsync(5000);
    const pre = responseCookies(await handle(controller, request('/api/auth/status')));
    const rejectedCode = await handle(
      controller,
      request('/api/webui/pair', {
        method: 'POST',
        cookies: cookieHeader(pre),
        csrf: pre[CSRF_COOKIE],
        body: { code: pairingCode.code },
      })
    );

    expect(socket.destroyed).toBe(true);
    expect(await controller.authorizeRequest(request('/api/conversations', { cookies: paired.cookies }))).toBeNull();
    expect(rejectedCode.statusCode).toBe(401);
  });

  it('revokes only the logged-out browser session while leaving another device authorized', async () => {
    const first = await pair(controller);
    const second = await pair(controller);
    const firstAuthorized = await controller.authorizeRequest(
      request('/ws', { cookies: first.cookies, upgrade: 'websocket' })
    );
    const socket = new Socket();
    controller.trackSocket(firstAuthorized!.sessionId, socket);
    const res = await handle(
      controller,
      request('/logout', { method: 'POST', cookies: first.cookies, csrf: first.csrf })
    );

    expect(res.statusCode).toBe(200);
    expect(socket.destroyed).toBe(true);
    expect(
      await controller.authorizeRequest(request('/api/conversations', { cookies: second.cookies }))
    ).not.toBeNull();
  });

  it('stops live sessions and rejects sockets registered after revocation', async () => {
    const paired = await pair(controller);
    const authorized = await controller.authorizeRequest(
      request('/ws', { cookies: paired.cookies, upgrade: 'websocket' })
    );
    const socket = new Socket();
    controller.trackSocket(authorized!.sessionId, socket);
    controller.stop();
    const lateSocket = new Socket();
    controller.trackSocket(authorized!.sessionId, lateSocket);

    expect(socket.destroyed).toBe(true);
    expect(lateSocket.destroyed).toBe(true);
    expect(await controller.authorizeRequest(request('/api/conversations', { cookies: paired.cookies }))).toBeNull();
    await expect(controller.createPairingCode()).rejects.toThrow('signed-in desktop identity');
  });

  it.each(['account', 'browser-mcp', 'quota-summary?refresh=true'])(
    'rejects the %s desktop read before pairing without invoking the desktop callback',
    async (operation) => {
      const res = await handle(controller, request(`/api/remote/${operation}`));

      expect(res.statusCode).toBe(401);
      expect(JSON.parse(res.body).code).toBe('REMOTE_AUTH_REQUIRED');
      expect(getDesktopInfo).not.toHaveBeenCalled();
    }
  );

  it.each([
    {
      name: 'available',
      data: {
        id: 'hq-browser',
        name: 'hq-browser',
        transport: { type: 'stdio', command: 'node', args: ['C:/desktop/builtin-mcp-browser.js'] },
      },
    },
    { name: 'unavailable', data: null },
  ])('returns the $name desktop browser MCP descriptor to a paired browser', async ({ data }) => {
    const paired = await pair(controller);
    getDesktopInfo.mockResolvedValueOnce({ success: true, data });

    const res = await handle(controller, request('/api/remote/browser-mcp', { cookies: paired.cookies }));

    expect([res.statusCode, JSON.parse(res.body)]).toEqual([200, { success: true, data: { success: true, data } }]);
    expect(getDesktopInfo).toHaveBeenCalledExactlyOnceWith('browser-mcp', new URLSearchParams());
    expect(
      await controller.authorizeRequest(request('/api/remote/browser-mcp', { cookies: paired.cookies }))
    ).toBeNull();
  });

  it.each([
    'account',
    'model-catalog',
    'runtime-model-choices',
    'model-pricing',
    'environment-status',
    'quota-summary',
  ] as const)('serves the approved %s desktop read to a paired browser', async (operation) => {
    const paired = await pair(controller);
    const res = await handle(
      controller,
      request(`/api/remote/${operation}?assistant_id=agent%2Fone`, { cookies: paired.cookies, origin: null })
    );

    expect(JSON.parse(res.body)).toEqual({ success: true, data: { operation, available: true } });
    expect(getDesktopInfo).toHaveBeenCalledWith(operation, new URLSearchParams({ assistant_id: 'agent/one' }));
    expect(
      await controller.authorizeRequest(request(`/api/remote/${operation}`, { cookies: paired.cookies }))
    ).toBeNull();
  });

  it('passes refresh queries to the desktop and returns the updated quota on each request', async () => {
    const paired = await pair(controller);
    getDesktopInfo.mockResolvedValueOnce({ remaining: 120 }).mockResolvedValueOnce({ remaining: 95 });

    const first = await handle(
      controller,
      request('/api/remote/quota-summary?refresh=true', { cookies: paired.cookies })
    );
    const second = await handle(
      controller,
      request('/api/remote/quota-summary?refresh=true', { cookies: paired.cookies })
    );

    expect(getDesktopInfo.mock.calls).toEqual([
      ['quota-summary', new URLSearchParams({ refresh: 'true' })],
      ['quota-summary', new URLSearchParams({ refresh: 'true' })],
    ]);
    expect([first, second].map((res) => [res.statusCode, JSON.parse(res.body)])).toEqual([
      [200, { success: true, data: { remaining: 120 } }],
      [200, { success: true, data: { remaining: 95 } }],
    ]);
  });

  it.each([
    { path: '/api/remote/unknown-provider', method: 'GET', status: 404, code: 'REMOTE_OPERATION_NOT_FOUND' },
    { path: '/api/remote/account', method: 'POST', status: 405, code: 'METHOD_NOT_ALLOWED' },
    { path: '/api/remote/account', method: 'DELETE', status: 405, code: 'METHOD_NOT_ALLOWED' },
    { path: '/api/remote/browser-mcp', method: 'POST', status: 405, code: 'METHOD_NOT_ALLOWED' },
    { path: '/api/remote/browser-mcp', method: 'DELETE', status: 405, code: 'METHOD_NOT_ALLOWED' },
  ])('rejects $method $path without dispatching a desktop operation', async ({ path, method, status, code }) => {
    const paired = await pair(controller);
    const res = await handle(controller, request(path, { method, cookies: paired.cookies, csrf: paired.csrf }));

    expect(res.statusCode).toBe(status);
    expect(JSON.parse(res.body).code).toBe(code);
    expect(getDesktopInfo).not.toHaveBeenCalled();
  });

  it.each(['account', 'browser-mcp'])(
    'rejects cross-origin %s reads even with a valid browser session',
    async (operation) => {
      const paired = await pair(controller);
      const res = await handle(
        controller,
        request(`/api/remote/${operation}`, { cookies: paired.cookies, origin: 'https://attacker.example' })
      );

      expect(res.statusCode).toBe(403);
      expect(JSON.parse(res.body).code).toBe('CSRF_INVALID');
      expect(getDesktopInfo).not.toHaveBeenCalled();
    }
  );

  it('bounds desktop query input at 8192 bytes before invoking the callback', async () => {
    const paired = await pair(controller);
    const accepted = await handle(
      controller,
      request(`/api/remote/model-catalog?q=${'x'.repeat(8190)}`, { cookies: paired.cookies })
    );
    const rejected = await handle(
      controller,
      request(`/api/remote/model-catalog?q=${'x'.repeat(8191)}`, { cookies: paired.cookies })
    );

    expect(accepted.statusCode).toBe(200);
    expect([rejected.statusCode, JSON.parse(rejected.body).code]).toEqual([414, 'REMOTE_QUERY_TOO_LARGE']);
    expect(getDesktopInfo).toHaveBeenCalledOnce();
  });

  it.each(['account', 'browser-mcp'])(
    'does not release %s data if the account changes during the read',
    async (operation) => {
      const paired = await pair(controller);
      let completeRead!: (data: unknown) => void;
      getDesktopInfo.mockImplementation(
        () =>
          new Promise((resolve) => {
            completeRead = resolve;
          })
      );
      const pending = handle(controller, request(`/api/remote/${operation}`, { cookies: paired.cookies }));
      await vi.waitFor(() => expect(getDesktopInfo).toHaveBeenCalledOnce());
      identity = { id: 'account-b', username: 'Bob' };
      completeRead({ privateData: 'account-a-data' });
      const res = await pending;

      expect(res.statusCode).toBe(401);
      expect(JSON.parse(res.body).code).toBe('REMOTE_AUTH_REQUIRED');
      expect(res.body).not.toContain('account-a-data');
    }
  );

  it('does not release desktop data after the requesting browser logs out during the read', async () => {
    const paired = await pair(controller);
    let completeRead!: (data: unknown) => void;
    getDesktopInfo.mockImplementation(
      () =>
        new Promise((resolve) => {
          completeRead = resolve;
        })
    );
    const pending = handle(controller, request('/api/remote/model-catalog', { cookies: paired.cookies }));
    await vi.waitFor(() => expect(getDesktopInfo).toHaveBeenCalledOnce());
    await handle(controller, request('/logout', { method: 'POST', cookies: paired.cookies, csrf: paired.csrf }));
    completeRead({ privateData: 'account-a-data' });
    const res = await pending;

    expect(res.statusCode).toBe(401);
    expect(JSON.parse(res.body).code).toBe('REMOTE_AUTH_REQUIRED');
    expect(res.body).not.toContain('account-a-data');
  });

  it.each(['account', 'quota-summary?refresh=true'])(
    'reports %s callback failures without returning or logging credential-bearing error data',
    async (operation) => {
      const paired = await pair(controller);
      getDesktopInfo.mockRejectedValue(new Error('Bearer secret-desktop-callback-credential'));
      const res = await handle(controller, request(`/api/remote/${operation}`, { cookies: paired.cookies }));

      expect(res.statusCode).toBe(502);
      expect(JSON.parse(res.body).code).toBe('REMOTE_DESKTOP_INFO_UNAVAILABLE');
      expect(JSON.stringify([res.body, vi.mocked(console.warn).mock.calls])).not.toContain(
        'secret-desktop-callback-credential'
      );
    }
  );
});
