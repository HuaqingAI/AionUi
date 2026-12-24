import { EventEmitter } from 'node:events';
import { createHash, createHmac } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RemoteAuthController,
  type RemoteBackendSession,
  type RemoteDesktopOperation,
  type RemoteIdentity,
  type PersistedRemoteSession,
  type RemoteAuthControllerOptions,
} from './index.js';

const { randomIntMock } = vi.hoisted(() => ({ randomIntMock: vi.fn<(min: number, max: number) => number>() }));

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  randomIntMock.mockImplementation((min, max) => actual.randomInt(min, max));
  return { ...actual, randomInt: randomIntMock };
});

const ORIGIN = 'http://127.0.0.1:25809';
const CSRF_COOKIE = 'hqbuddy-webui-csrf';
const PUBLIC_INGRESS = {
  origin: 'https://d-device.remote.huaqing.run',
  secret: 'a'.repeat(64),
  probeKey: 'b'.repeat(64),
  leaseId: 'lease-a',
};
const PUBLIC_REQUEST = {
  origin: PUBLIC_INGRESS.origin,
  host: new URL(PUBLIC_INGRESS.origin).host,
  headers: { 'x-aionui-tunnel-secret': PUBLIC_INGRESS.secret },
};
const CORE_HEADERS = {
  Authorization: 'Bearer test-core-access-credential',
  Cookie: 'aionui-csrf-token=test-core-csrf-credential',
  'x-csrf-token': 'test-core-csrf-credential',
};

class ResponseFixture extends EventEmitter {
  statusCode = 200;
  headers: Record<string, string | string[]> = {};
  body = '';
  writableEnded = false;

  setHeader(name: string, value: string | string[]): this {
    this.headers[name.toLowerCase()] = value;
    return this;
  }

  flushHeaders(): void {}

  write(body: string): boolean {
    this.body += body;
    return true;
  }

  end(body = ''): void {
    this.body += body;
    this.writableEnded = true;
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
    rawBody?: string;
    upgrade?: string;
    host?: string;
    headers?: Record<string, string>;
  } = {}
): IncomingMessage {
  const body =
    options.rawBody !== undefined
      ? [options.rawBody]
      : options.body === undefined
        ? []
        : [JSON.stringify(options.body)];
  return Object.assign(Readable.from(body), {
    url: path,
    method: options.method ?? 'GET',
    headers: {
      host: options.host ?? '127.0.0.1:25809',
      ...(options.origin === null ? {} : { origin: options.origin ?? ORIGIN }),
      ...(options.cookies ? { cookie: options.cookies } : {}),
      ...(options.csrf ? { 'x-csrf-token': options.csrf } : {}),
      ...(options.body === undefined && options.rawBody === undefined ? {} : { 'content-type': 'application/json' }),
      ...(options.upgrade ? { upgrade: options.upgrade } : {}),
      ...options.headers,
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

function sessionStoreFixture(initial: PersistedRemoteSession[] = []) {
  let saved = structuredClone(initial);
  return {
    load: vi.fn(async () => structuredClone(saved)),
    save: vi.fn(async (sessions: PersistedRemoteSession[]) => {
      saved = structuredClone(sessions);
    }),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

async function pair(
  controller: RemoteAuthController,
  options: { origin?: string; host?: string; headers?: Record<string, string> } = {}
): Promise<{ cookies: string; csrf: string; response: ResponseFixture }> {
  const pairingCode = await controller.createPairingCode();
  const status = await handle(controller, request('/api/auth/status', options));
  const preSession = responseCookies(status);
  const csrfName = options.origin?.startsWith('https:') ? `__Host-${CSRF_COOKIE}` : CSRF_COOKIE;
  const response = await handle(
    controller,
    request('/api/webui/pair', {
      ...options,
      method: 'POST',
      cookies: cookieHeader(preSession),
      csrf: preSession[csrfName],
      body: { code: pairingCode.code },
    })
  );
  const cookies = responseCookies(response);
  return { cookies: cookieHeader(cookies), csrf: cookies[csrfName], response };
}

describe('remote browser authorization', () => {
  let controller: RemoteAuthController;
  let identity: RemoteIdentity | null;
  let getIdentity: ReturnType<typeof vi.fn<() => Promise<RemoteIdentity | null>>>;
  let createBackendSession: ReturnType<typeof vi.fn<(user: RemoteIdentity) => Promise<RemoteBackendSession>>>;
  let getDesktopInfo: ReturnType<
    typeof vi.fn<(operation: RemoteDesktopOperation, query: URLSearchParams) => Promise<unknown>>
  >;
  let syncAssistants: ReturnType<typeof vi.fn<NonNullable<RemoteAuthControllerOptions['syncAssistants']>>>;
  let checkin: ReturnType<typeof vi.fn<NonNullable<RemoteAuthControllerOptions['checkin']>>>;
  let skillMarket: ReturnType<typeof vi.fn<NonNullable<RemoteAuthControllerOptions['skillMarket']>>>;
  let connectors: ReturnType<typeof vi.fn<NonNullable<RemoteAuthControllerOptions['connectors']>>>;

  beforeEach(() => {
    randomIntMock.mockClear();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    identity = { id: 'account-a', username: 'Alice', email: 'alice@example.test' };
    getIdentity = vi.fn(async () => identity);
    createBackendSession = vi.fn(async (user) => ({ identity: { ...user }, headers: { ...CORE_HEADERS } }));
    getDesktopInfo = vi.fn(async (operation) => ({ operation, available: true }));
    skillMarket = vi.fn(async (operation) => ({ success: true, data: { operation } }));
    connectors = vi.fn(async (operation) => ({ operation }));
    syncAssistants = vi.fn(async () => ({ success: true, imported: 0, packages: [] }));
    checkin = vi.fn(async () => ({
      quota_awarded: 500000,
      quota_awarded_display: '$1.00',
      checkin_date: '2026-12-03',
    }));
    controller = new RemoteAuthController({
      localOrigins: [ORIGIN],
      getIdentity,
      createBackendSession,
      getDesktopInfo,
      syncAssistants,
      checkin,
      skillMarket,
      connectors,
    });
  });

  afterEach(async () => {
    await controller.stop().catch(() => {});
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
        /^hqbuddy-webui-session=[A-Za-z0-9_-]{43}; Path=\/; SameSite=Strict; Max-Age=7776000; HttpOnly$/
      ),
      expect.stringMatching(/^hqbuddy-webui-csrf=[A-Za-z0-9_-]{43}; Path=\/; SameSite=Strict; Max-Age=7776000$/),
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
    await controller.revokeSessions();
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

  it('keeps idle browser sessions active after the former thirty-minute timeout', async () => {
    const paired = await pair(controller);
    const authorized = await controller.authorizeRequest(
      request('/ws', { cookies: paired.cookies, upgrade: 'websocket' })
    );
    const socket = new Socket();
    controller.trackSocket(authorized!.sessionId, socket);
    vi.setSystemTime(Date.now() + 30 * 60 * 1000);

    expect(
      await controller.authorizeRequest(request('/api/conversations', { cookies: paired.cookies }))
    ).not.toBeNull();
    expect(socket.destroyed).toBe(false);
  });

  it('expires sessions at three calendar months without extending the lifetime on activity', async () => {
    const paired = await pair(controller);
    vi.setSystemTime(new Date('2027-02-28T23:59:59.999Z'));
    expect(
      await controller.authorizeRequest(request('/api/conversations', { cookies: paired.cookies }))
    ).not.toBeNull();
    vi.setSystemTime(new Date('2027-03-01T00:00:00Z'));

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

  it.each([
    'account',
    'browser-mcp',
    'quota-summary?refresh=true',
    'checkin-status',
    'filesystem-roots',
    'skill-display-metadata',
  ])('rejects the %s desktop read before pairing without invoking the desktop callback', async (operation) => {
    const res = await handle(controller, request(`/api/remote/${operation}`));

    expect(res.statusCode).toBe(401);
    expect(JSON.parse(res.body).code).toBe('REMOTE_AUTH_REQUIRED');
    expect(getDesktopInfo).not.toHaveBeenCalled();
  });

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
  ])('returns the $name browser and managed computer MCP descriptors to a paired browser', async ({ data }) => {
    const paired = await pair(controller);
    const computerUseMcp = {
      id: 'computer-use',
      name: 'computer-use',
      transport: {
        type: 'stdio',
        command: 'C:/managed/node.exe',
        args: ['C:/managed/npm-global/codex-computer-use/bin/codex-cua-mcp.js'],
        env: { CUA_AGENT_NAME: '华青智能助手' },
      },
    };
    const snapshot = { success: true, data, computerUseMcp };
    getDesktopInfo.mockResolvedValueOnce(snapshot);

    const res = await handle(controller, request('/api/remote/browser-mcp', { cookies: paired.cookies }));

    expect([res.statusCode, JSON.parse(res.body)]).toEqual([200, { success: true, data: snapshot }]);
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
    'checkin-status',
    'assistant-updates',
    'filesystem-roots',
    'skill-display-metadata',
  ] as const)('serves the approved %s desktop read to a paired browser', async (operation) => {
    const paired = await pair(controller);
    const data =
      operation === 'skill-display-metadata'
        ? {
            success: true,
            data: { 'parenting-expert': { displayName: '育儿专家', iconUrl: 'data:image/png;base64,iVBORw0KGgo=' } },
          }
        : { operation, available: true };
    getDesktopInfo.mockResolvedValueOnce(data);
    const res = await handle(
      controller,
      request(`/api/remote/${operation}?assistant_id=agent%2Fone`, { cookies: paired.cookies, origin: null })
    );

    expect(JSON.parse(res.body)).toEqual({ success: true, data });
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

  it.each(['GET', 'HEAD', 'DELETE'])('does not claim check-in rewards through %s', async (method) => {
    const paired = await pair(controller);
    const res = await handle(controller, request('/api/remote/checkin', { method, cookies: paired.cookies }));

    expect([res.statusCode, res.headers.allow]).toEqual([405, 'POST']);
    expect(checkin).not.toHaveBeenCalled();
  });

  it.each(['unpaired', 'missing CSRF', 'incorrect CSRF', 'cross-origin', 'missing Origin', 'expired'] as const)(
    'rejects check-in with %s before running the service',
    async (condition) => {
      const paired = await pair(controller);
      if (condition === 'expired') vi.setSystemTime(new Date('2027-04-01T00:00:00Z'));
      const res = await handle(
        controller,
        request('/api/remote/checkin', {
          method: 'POST',
          cookies: condition === 'unpaired' ? undefined : paired.cookies,
          csrf:
            condition === 'missing CSRF' ? undefined : condition === 'incorrect CSRF' ? 'x'.repeat(43) : paired.csrf,
          origin:
            condition === 'cross-origin' ? 'https://evil.example' : condition === 'missing Origin' ? null : ORIGIN,
          body: {},
        })
      );

      expect(res.statusCode).toBe(condition === 'unpaired' || condition === 'expired' ? 401 : 403);
      expect(checkin).not.toHaveBeenCalled();
    }
  );

  it('claims a reward only for the paired desktop identity and returns its server-formatted value', async () => {
    const paired = await pair(controller);
    const res = await handle(
      controller,
      request('/api/remote/checkin', { method: 'POST', cookies: paired.cookies, csrf: paired.csrf, body: {} })
    );

    expect([res.statusCode, JSON.parse(res.body)]).toEqual([
      200,
      { success: true, data: { quota_awarded: 500000, quota_awarded_display: '$1.00', checkin_date: '2026-12-03' } },
    ]);
    expect(checkin).toHaveBeenCalledExactlyOnceWith(identity);
    expect(res.body).not.toContain(CORE_HEADERS.Authorization);
  });

  it.each([null, [], { user_id: 99 }, { quota_awarded: 999999 }])(
    'rejects client-selected check-in arguments %j',
    async (body) => {
      const paired = await pair(controller);
      const res = await handle(
        controller,
        request('/api/remote/checkin', { method: 'POST', cookies: paired.cookies, csrf: paired.csrf, body })
      );

      expect(res.statusCode).toBe(400);
      expect(checkin).not.toHaveBeenCalled();
    }
  );

  it('hides upstream check-in errors and allows the caller to reload authoritative status', async () => {
    const paired = await pair(controller);
    checkin.mockRejectedValueOnce(new Error('Already checked in today'));
    const res = await handle(
      controller,
      request('/api/remote/checkin', { method: 'POST', cookies: paired.cookies, csrf: paired.csrf, body: {} })
    );

    expect([res.statusCode, JSON.parse(res.body)]).toEqual([502, { success: false, code: 'REMOTE_CHECKIN_FAILED' }]);
    expect(checkin).toHaveBeenCalledOnce();
  });

  it('rejects a reward response after the desktop account changes', async () => {
    const paired = await pair(controller);
    checkin.mockImplementationOnce(async () => {
      identity = { id: 'account-b', username: 'Bob' };
      return { quota_awarded: 500000, quota_awarded_display: '$1.00', checkin_date: '2026-12-03' };
    });
    const res = await handle(
      controller,
      request('/api/remote/checkin', { method: 'POST', cookies: paired.cookies, csrf: paired.csrf, body: {} })
    );

    expect(res.statusCode).toBe(401);
    expect(res.body).not.toContain('quota_awarded');
  });

  it.each(['GET', 'HEAD', 'DELETE'])('does not synchronize assistants through %s', async (method) => {
    const paired = await pair(controller);
    const res = await handle(controller, request('/api/remote/assistant-sync', { method, cookies: paired.cookies }));

    expect([res.statusCode, res.headers.allow]).toEqual([405, 'POST']);
    expect(syncAssistants).not.toHaveBeenCalled();
  });

  it.each(['unpaired', 'missing CSRF', 'incorrect CSRF', 'cross-origin', 'missing Origin'] as const)(
    'rejects assistant synchronization with %s before running the service',
    async (condition) => {
      const paired = await pair(controller);
      const res = await handle(
        controller,
        request('/api/remote/assistant-sync', {
          method: 'POST',
          cookies: condition === 'unpaired' ? undefined : paired.cookies,
          csrf:
            condition === 'missing CSRF' ? undefined : condition === 'incorrect CSRF' ? 'x'.repeat(43) : paired.csrf,
          origin:
            condition === 'cross-origin' ? 'http://attacker.example' : condition === 'missing Origin' ? null : ORIGIN,
          body: { syncId: 'sync-1' },
        })
      );

      expect(res.statusCode).toBe(condition === 'unpaired' ? 401 : 403);
      expect(syncAssistants).not.toHaveBeenCalled();
    }
  );

  it.each([
    null,
    [],
    {},
    { syncId: '' },
    { syncId: 'x'.repeat(65) },
    { syncId: 'sync/other' },
    { syncId: 'sync-1', background: 'true' },
    { syncId: 'sync-1', force: true },
    { syncId: 'sync-1', incremental: true },
    { syncId: 'sync-1', token: 'credential' },
  ])('rejects an invalid assistant synchronization body %j', async (body) => {
    const paired = await pair(controller);
    const res = await handle(
      controller,
      request('/api/remote/assistant-sync', { method: 'POST', cookies: paired.cookies, csrf: paired.csrf, body })
    );

    expect([res.statusCode, JSON.parse(res.body).code]).toEqual([400, 'INVALID_REQUEST']);
    expect(syncAssistants).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'invalid JSON', rawBody: '{', contentType: 'application/json', status: 400 },
    {
      name: 'oversized input',
      rawBody: JSON.stringify({ syncId: 'x'.repeat(1024) }),
      contentType: 'application/json',
      status: 413,
    },
    { name: 'incorrect content type', rawBody: '{}', contentType: 'text/plain', status: 415 },
  ])('rejects assistant synchronization with $name', async ({ rawBody, contentType, status }) => {
    const paired = await pair(controller);
    const req = request('/api/remote/assistant-sync', {
      method: 'POST',
      cookies: paired.cookies,
      csrf: paired.csrf,
      rawBody,
    });
    req.headers['content-type'] = contentType;
    const res = await handle(controller, req);

    expect(res.statusCode).toBe(status);
    expect(syncAssistants).not.toHaveBeenCalled();
  });

  it('times out an incomplete assistant synchronization body before running the service', async () => {
    const paired = await pair(controller);
    const template = request('/api/remote/assistant-sync', {
      method: 'POST',
      cookies: paired.cookies,
      csrf: paired.csrf,
      body: {},
    });
    const req = Object.assign(new Readable({ read() {} }), {
      url: template.url,
      method: template.method,
      headers: template.headers,
      socket: template.socket,
    }) as unknown as IncomingMessage;
    const pending = handle(controller, req);
    await vi.waitFor(() => expect(req.listenerCount('data')).toBe(1));

    await vi.advanceTimersByTimeAsync(10_000);

    expect((await pending).statusCode).toBe(408);
    expect(syncAssistants).not.toHaveBeenCalled();
  });

  it('rechecks the active account after reading the synchronization body', async () => {
    const paired = await pair(controller);
    const template = request('/api/remote/assistant-sync', {
      method: 'POST',
      cookies: paired.cookies,
      csrf: paired.csrf,
      body: {},
    });
    const req = Object.assign(new Readable({ read() {} }), {
      url: template.url,
      method: template.method,
      headers: template.headers,
      socket: template.socket,
    }) as unknown as IncomingMessage;
    const pending = handle(controller, req);
    await vi.waitFor(() => expect(req.listenerCount('data')).toBe(1));
    identity = { id: 'account-b', username: 'Bob' };
    req.push(JSON.stringify({ syncId: 'sync-1' }));
    req.push(null);

    expect((await pending).statusCode).toBe(401);
    expect(syncAssistants).not.toHaveBeenCalled();
  });

  it('streams assistant progress before the final synchronization result', async () => {
    const paired = await pair(controller);
    const completion = deferred<unknown>();
    syncAssistants.mockReturnValueOnce(completion.promise);
    const req = request('/api/remote/assistant-sync', {
      method: 'POST',
      cookies: paired.cookies,
      csrf: paired.csrf,
      body: { syncId: 'sync-1', background: false },
    });
    const res = new ResponseFixture();
    const pending = controller.handleRequest(req, res as unknown as ServerResponse);
    await vi.waitFor(() => expect(syncAssistants).toHaveBeenCalledOnce());
    const progress = {
      syncId: 'sync-1',
      stage: 'syncing_assistants',
      completed: 1,
      currentAssistant: { name: '测试助手' },
    };
    syncAssistants.mock.calls[0][1](progress);
    await vi.waitFor(() => expect(res.body).toContain('测试助手'));
    expect(res.writableEnded).toBe(false);
    const result = { success: true, imported: 1, packages: [] };
    completion.resolve(result);
    await pending;

    expect(
      res.body
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
    ).toEqual([
      { type: 'progress', data: progress },
      { type: 'result', data: result },
    ]);
    expect(res.headers).toMatchObject({ 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
    expect(syncAssistants.mock.calls[0][0]).toEqual({ syncId: 'sync-1', background: false });
  });

  it('returns a safe stream error when synchronization fails without leaking its exception', async () => {
    const paired = await pair(controller);
    syncAssistants.mockRejectedValueOnce(new Error('Bearer secret-sync-service-credential'));
    const res = await handle(
      controller,
      request('/api/remote/assistant-sync', {
        method: 'POST',
        cookies: paired.cookies,
        csrf: paired.csrf,
        body: { syncId: 'sync-1' },
      })
    );

    expect(res.body).toBe(`${JSON.stringify({ type: 'error', code: 'REMOTE_ASSISTANT_SYNC_FAILED' })}\n`);
    expect(JSON.stringify([res.headers, res.body, vi.mocked(console.warn).mock.calls])).not.toContain(
      'secret-sync-service-credential'
    );
  });

  it.each(['account change', 'browser logout', 'gateway stop', 'session expiry'] as const)(
    'stops streaming progress and results after %s',
    async (change) => {
      const paired = await pair(controller);
      const completion = deferred<unknown>();
      syncAssistants.mockReturnValueOnce(completion.promise);
      const req = request('/api/remote/assistant-sync', {
        method: 'POST',
        cookies: paired.cookies,
        csrf: paired.csrf,
        body: { syncId: 'sync-1' },
      });
      const res = new ResponseFixture();
      const pending = controller.handleRequest(req, res as unknown as ServerResponse);
      await vi.waitFor(() => expect(syncAssistants).toHaveBeenCalledOnce());
      if (change === 'account change') identity = { id: 'account-b', username: 'Bob' };
      else if (change === 'browser logout')
        await handle(controller, request('/logout', { method: 'POST', cookies: paired.cookies, csrf: paired.csrf }));
      else if (change === 'gateway stop') await controller.stop();
      else vi.setSystemTime(new Date('2027-03-01T00:00:00Z'));
      syncAssistants.mock.calls[0][1]({ syncId: 'sync-1', privateData: 'revoked-account-progress' });
      completion.resolve({ privateData: 'revoked-account-result' });
      await pending;

      expect(req.socket.destroyed).toBe(true);
      expect(res.body).toBe('');
    }
  );

  it.each([
    { path: '/api/remote/unknown-provider', method: 'GET', status: 404, code: 'REMOTE_OPERATION_NOT_FOUND' },
    { path: '/api/remote/account', method: 'POST', status: 405, code: 'METHOD_NOT_ALLOWED' },
    { path: '/api/remote/account', method: 'DELETE', status: 405, code: 'METHOD_NOT_ALLOWED' },
    { path: '/api/remote/browser-mcp', method: 'POST', status: 405, code: 'METHOD_NOT_ALLOWED' },
    { path: '/api/remote/browser-mcp', method: 'DELETE', status: 405, code: 'METHOD_NOT_ALLOWED' },
    { path: '/api/remote/filesystem-roots', method: 'POST', status: 405, code: 'METHOD_NOT_ALLOWED' },
    { path: '/api/remote/filesystem-roots', method: 'DELETE', status: 405, code: 'METHOD_NOT_ALLOWED' },
    { path: '/api/remote/skill-display-metadata', method: 'POST', status: 405, code: 'METHOD_NOT_ALLOWED' },
    { path: '/api/remote/skill-display-metadata', method: 'DELETE', status: 405, code: 'METHOD_NOT_ALLOWED' },
  ])('rejects $method $path without dispatching a desktop operation', async ({ path, method, status, code }) => {
    const paired = await pair(controller);
    const res = await handle(controller, request(path, { method, cookies: paired.cookies, csrf: paired.csrf }));

    expect(res.statusCode).toBe(status);
    expect(JSON.parse(res.body).code).toBe(code);
    expect(getDesktopInfo).not.toHaveBeenCalled();
  });

  it.each(['account', 'browser-mcp', 'filesystem-roots', 'skill-display-metadata'])(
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

  it.each(['account', 'browser-mcp', 'filesystem-roots', 'skill-display-metadata'])(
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

  it.each([
    { operation: 'model-catalog', invalidation: 'logout' },
    { operation: 'skill-display-metadata', invalidation: 'logout' },
    { operation: 'skill-display-metadata', invalidation: 'expiry' },
  ])(
    'does not release $operation data after browser session $invalidation during the read',
    async ({ operation, invalidation }) => {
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
      if (invalidation === 'logout') {
        await handle(controller, request('/logout', { method: 'POST', cookies: paired.cookies, csrf: paired.csrf }));
      } else {
        vi.setSystemTime(new Date('2027-03-01T00:00:00Z'));
      }
      completeRead({ privateData: 'account-a-data' });
      const res = await pending;

      expect(res.statusCode).toBe(401);
      expect(JSON.parse(res.body).code).toBe('REMOTE_AUTH_REQUIRED');
      expect(res.body).not.toContain('account-a-data');
    }
  );

  it.each(['account', 'quota-summary?refresh=true', 'skill-display-metadata'])(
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

  describe('desktop-hosted skill market', () => {
    it.each([
      'capabilities',
      'categories',
      'list',
      'detail',
      'files',
      'file',
      'download',
      'versions',
      'evaluation',
      'status',
      'active',
    ] as const)('returns the %s read result without flattening its business envelope', async (operation) => {
      const paired = await pair(controller);
      const params = ['capabilities', 'categories', 'active'].includes(operation)
        ? undefined
        : { namespace: 'publisher', slug: 'pdf', keyword: '中文 / PDF' };
      const query = params ? `?params=${encodeURIComponent(JSON.stringify(params))}` : '';
      const res = await handle(
        controller,
        request(`/api/remote/skill-market/${operation}${query}`, { cookies: paired.cookies, origin: null })
      );

      expect([res.statusCode, JSON.parse(res.body), res.headers['cache-control']]).toEqual([
        200,
        { success: true, data: { success: true, data: { operation } } },
        'no-store',
      ]);
      expect(skillMarket).toHaveBeenCalledWith(operation, params, {
        identity,
        assertActive: expect.any(Function),
      });
      expect(
        await controller.authorizeRequest(request(`/api/remote/skill-market/${operation}`, { cookies: paired.cookies }))
      ).toBeNull();
    });

    it.each(['install', 'recover', 'import-local', 'delete-local'] as const)(
      'forwards an authenticated %s mutation and its business result',
      async (operation) => {
        const paired = await pair(controller);
        const body = { operationId: 'op-1', requestId: 'request-1' };
        const result = { success: false, error: { code: 'SKILL_MARKET_NAME_CONFLICT', retryable: false } };
        skillMarket.mockResolvedValueOnce(result);
        const res = await handle(
          controller,
          request(`/api/remote/skill-market/${operation}`, {
            method: 'POST',
            cookies: paired.cookies,
            csrf: paired.csrf,
            body,
          })
        );

        expect([res.statusCode, JSON.parse(res.body)]).toEqual([200, { success: true, data: result }]);
        expect(skillMarket).toHaveBeenCalledWith(operation, body, {
          identity,
          assertActive: expect.any(Function),
        });
      }
    );

    it.each([
      { operation: 'list', method: 'GET' },
      { operation: 'install', method: 'POST' },
    ])('rejects unpaired $operation calls without invoking the service', async ({ operation, method }) => {
      const res = await handle(controller, request(`/api/remote/skill-market/${operation}`, { method, body: {} }));

      expect([res.statusCode, JSON.parse(res.body).code]).toEqual([401, 'REMOTE_AUTH_REQUIRED']);
      expect(skillMarket).not.toHaveBeenCalled();
    });

    it.each([
      { operation: 'unknown', method: 'GET', status: 404 },
      { operation: 'constructor', method: 'GET', status: 404 },
      { operation: '__proto__', method: 'GET', status: 404 },
      { operation: 'install/extra', method: 'POST', status: 404 },
      { operation: 'list', method: 'POST', status: 405 },
      { operation: 'install', method: 'GET', status: 405 },
      { operation: 'recover', method: 'DELETE', status: 405 },
    ])('rejects $method $operation outside the operation/method allowlist', async ({ operation, method, status }) => {
      const paired = await pair(controller);
      const res = await handle(
        controller,
        request(`/api/remote/skill-market/${operation}`, {
          method,
          cookies: paired.cookies,
          csrf: paired.csrf,
          body: {},
        })
      );

      expect(res.statusCode).toBe(status);
      expect(skillMarket).not.toHaveBeenCalled();
    });

    it.each([
      { operation: 'list', method: 'GET', origin: 'https://attacker.example', csrf: true, status: 403 },
      { operation: 'install', method: 'POST', origin: 'https://attacker.example', csrf: true, status: 403 },
      { operation: 'install', method: 'POST', origin: null, csrf: true, status: 403 },
      { operation: 'install', method: 'POST', origin: ORIGIN, csrf: false, status: 403 },
      { operation: 'recover', method: 'POST', origin: ORIGIN, csrf: false, status: 403 },
    ])('rejects an unsafe $method $operation request from $origin with CSRF=$csrf', async (input) => {
      const paired = await pair(controller);
      const res = await handle(
        controller,
        request(`/api/remote/skill-market/${input.operation}`, {
          method: input.method,
          cookies: paired.cookies,
          csrf: input.csrf ? paired.csrf : undefined,
          origin: input.origin,
          body: {},
        })
      );

      expect([res.statusCode, JSON.parse(res.body).code]).toEqual([input.status, 'CSRF_INVALID']);
      expect(skillMarket).not.toHaveBeenCalled();
    });

    it.each([
      { operation: 'list', method: 'GET', query: '?unknown=value', rawBody: undefined, status: 400 },
      { operation: 'list', method: 'GET', query: '?params=%7B%7D&params=%7B%7D', rawBody: undefined, status: 400 },
      { operation: 'list', method: 'GET', query: '?params=', rawBody: undefined, status: 400 },
      { operation: 'list', method: 'GET', query: '?params=invalid', rawBody: undefined, status: 400 },
      { operation: 'list', method: 'GET', query: '?params=null', rawBody: undefined, status: 400 },
      { operation: 'list', method: 'GET', query: '?params=%5B%5D', rawBody: undefined, status: 400 },
      { operation: 'list', method: 'GET', query: '?params=1', rawBody: undefined, status: 400 },
      { operation: 'install', method: 'POST', query: '?params=%7B%7D', rawBody: '{}', status: 400 },
      { operation: 'install', method: 'POST', query: '', rawBody: 'null', status: 400 },
      { operation: 'install', method: 'POST', query: '', rawBody: '[]', status: 400 },
      { operation: 'install', method: 'POST', query: '', rawBody: '"text"', status: 400 },
      { operation: 'install', method: 'POST', query: '', rawBody: '{', status: 400 },
      { operation: 'install', method: 'POST', query: '', rawBody: '', status: 400 },
    ])('rejects malformed $method $operation params $query / $rawBody', async (input) => {
      const paired = await pair(controller);
      const res = await handle(
        controller,
        request(`/api/remote/skill-market/${input.operation}${input.query}`, {
          method: input.method,
          cookies: paired.cookies,
          csrf: paired.csrf,
          rawBody: input.rawBody,
        })
      );

      expect([res.statusCode, JSON.parse(res.body).code]).toEqual([input.status, 'INVALID_REQUEST']);
      expect(skillMarket).not.toHaveBeenCalled();
    });

    it('requires JSON for mutation requests even when the browser is paired', async () => {
      const paired = await pair(controller);
      const res = await handle(
        controller,
        request('/api/remote/skill-market/install', {
          method: 'POST',
          cookies: paired.cookies,
          csrf: paired.csrf,
          rawBody: '{}',
          headers: { 'content-type': 'text/plain' },
        })
      );

      expect([res.statusCode, JSON.parse(res.body).code]).toEqual([415, 'JSON_REQUIRED']);
      expect(skillMarket).not.toHaveBeenCalled();
    });

    it.each([
      { size: 8192, status: 200 },
      { size: 8193, status: 414 },
    ])('bounds read query input at $size bytes with status $status', async ({ size, status }) => {
      const paired = await pair(controller);
      const prefix = `params=${encodeURIComponent('{"padding":"')}`;
      const suffix = encodeURIComponent('"}');
      const query = prefix + 'x'.repeat(size - prefix.length - suffix.length) + suffix;
      const res = await handle(
        controller,
        request(`/api/remote/skill-market/list?${query}`, { cookies: paired.cookies })
      );

      expect(res.statusCode).toBe(status);
      expect(skillMarket).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
    });

    it.each([
      { size: 1024, status: 200 },
      { size: 1025, status: 413 },
    ])('bounds mutation body input at $size bytes with status $status', async ({ size, status }) => {
      const paired = await pair(controller);
      const rawBody = JSON.stringify({ padding: 'x'.repeat(size - JSON.stringify({ padding: '' }).length) });
      const res = await handle(
        controller,
        request('/api/remote/skill-market/install', {
          method: 'POST',
          cookies: paired.cookies,
          csrf: paired.csrf,
          rawBody,
        })
      );

      expect(res.statusCode).toBe(status);
      expect(skillMarket).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
    });

    it.each(['account change', 'logout', 'expiry', 'revocation'])(
      'does not start an install after %s while reading the request body',
      async (invalidation) => {
        const paired = await pair(controller);
        const template = request('/api/remote/skill-market/install', {
          method: 'POST',
          cookies: paired.cookies,
          csrf: paired.csrf,
          body: {},
        });
        const req = Object.assign(new Readable({ read() {} }), {
          url: template.url,
          method: template.method,
          headers: template.headers,
          socket: template.socket,
        }) as unknown as IncomingMessage;
        const pending = handle(controller, req);
        await vi.waitFor(() => expect(req.listenerCount('data')).toBe(1));
        if (invalidation === 'account change') identity = { id: 'account-b', username: 'Bob' };
        else if (invalidation === 'logout')
          await handle(controller, request('/logout', { method: 'POST', cookies: paired.cookies, csrf: paired.csrf }));
        else if (invalidation === 'expiry') vi.setSystemTime(new Date('2027-03-01T00:00:00Z'));
        else await controller.revokeSessions();
        req.push('{}');
        req.push(null);

        expect((await pending).statusCode).toBe(401);
        expect(skillMarket).not.toHaveBeenCalled();
      }
    );

    it.each(['account change', 'logout', 'expiry', 'revocation', 'stop'])(
      'prevents a deferred mutation after %s through its active-session guard',
      async (invalidation) => {
        const paired = await pair(controller);
        const ready = deferred<void>();
        const mutation = vi.fn();
        skillMarket.mockImplementationOnce(async (_operation, _params, context) => {
          await ready.promise;
          await context.assertActive();
          mutation();
          return { success: true, data: { operationId: 'private-operation' } };
        });
        const pending = handle(
          controller,
          request('/api/remote/skill-market/install', {
            method: 'POST',
            cookies: paired.cookies,
            csrf: paired.csrf,
            body: {},
          })
        );
        await vi.waitFor(() => expect(skillMarket).toHaveBeenCalledOnce());
        if (invalidation === 'account change') identity = { id: 'account-b', username: 'Bob' };
        else if (invalidation === 'logout')
          await handle(controller, request('/logout', { method: 'POST', cookies: paired.cookies, csrf: paired.csrf }));
        else if (invalidation === 'expiry') vi.setSystemTime(new Date('2027-03-01T00:00:00Z'));
        else if (invalidation === 'stop') await controller.stop();
        else await controller.revokeSessions();
        ready.resolve();
        const res = await pending;

        expect([res.statusCode, JSON.parse(res.body).code]).toEqual([401, 'REMOTE_AUTH_REQUIRED']);
        expect(mutation).not.toHaveBeenCalled();
        expect(res.body).not.toContain('private-operation');
      }
    );

    it.each(['account change', 'logout', 'expiry'])(
      'does not release a completed read after browser %s',
      async (invalidation) => {
        const paired = await pair(controller);
        const completed = deferred<unknown>();
        skillMarket.mockReturnValueOnce(completed.promise);
        const pending = handle(controller, request('/api/remote/skill-market/list', { cookies: paired.cookies }));
        await vi.waitFor(() => expect(skillMarket).toHaveBeenCalledOnce());
        if (invalidation === 'account change') identity = { id: 'account-b', username: 'Bob' };
        else if (invalidation === 'logout')
          await handle(controller, request('/logout', { method: 'POST', cookies: paired.cookies, csrf: paired.csrf }));
        else vi.setSystemTime(new Date('2027-03-01T00:00:00Z'));
        completed.resolve({ success: true, data: { privateData: 'account-a-skills' } });
        const res = await pending;

        expect([res.statusCode, JSON.parse(res.body).code]).toEqual([401, 'REMOTE_AUTH_REQUIRED']);
        expect(res.body).not.toContain('account-a-skills');
      }
    );

    it('keeps a completed install session guard usable and rejects it after later logout', async () => {
      const paired = await pair(controller);
      const res = await handle(
        controller,
        request('/api/remote/skill-market/install', {
          method: 'POST',
          cookies: paired.cookies,
          csrf: paired.csrf,
          body: {},
        })
      );
      const context = skillMarket.mock.calls[0][2];

      expect(res.statusCode).toBe(200);
      await expect(context.assertActive()).resolves.toBeUndefined();
      await handle(controller, request('/logout', { method: 'POST', cookies: paired.cookies, csrf: paired.csrf }));
      await expect(context.assertActive()).rejects.toThrow('no longer active');
    });

    it('returns safe transport errors without exposing callback secrets', async () => {
      const paired = await pair(controller);
      skillMarket.mockRejectedValueOnce(new Error('Bearer secret-skill-market-credential'));
      const res = await handle(controller, request('/api/remote/skill-market/list', { cookies: paired.cookies }));

      expect([res.statusCode, JSON.parse(res.body).code]).toEqual([502, 'REMOTE_SKILL_MARKET_UNAVAILABLE']);
      expect(JSON.stringify([res.body, vi.mocked(console.warn).mock.calls])).not.toContain(
        'secret-skill-market-credential'
      );
    });

    it('reports unavailable desktop hosting without exposing marketplace capabilities', async () => {
      await controller.stop();
      controller = new RemoteAuthController({ localOrigins: [ORIGIN], getIdentity, createBackendSession });
      const paired = await pair(controller);
      const res = await handle(
        controller,
        request('/api/remote/skill-market/capabilities', { cookies: paired.cookies })
      );

      expect([res.statusCode, JSON.parse(res.body).code]).toEqual([503, 'REMOTE_SKILL_MARKET_UNAVAILABLE']);
      expect(skillMarket).not.toHaveBeenCalled();
    });
  });

  describe('desktop-hosted connectors', () => {
    it.each(['bundle-status', 'list', 'get', 'icon', 'credentials-schema', 'installed'] as const)(
      'returns the authenticated %s result through the desktop service',
      async (operation) => {
        const paired = await pair(controller);
        const params = ['get', 'icon', 'credentials-schema'].includes(operation) ? { id: 'crm' } : undefined;
        const query = params ? `?params=${encodeURIComponent(JSON.stringify(params))}` : '';
        const res = await handle(
          controller,
          request(`/api/remote/connectors/${operation}${query}`, { cookies: paired.cookies, origin: null })
        );

        expect([res.statusCode, JSON.parse(res.body), res.headers['cache-control']]).toEqual([
          200,
          { success: true, data: { operation } },
          'no-store',
        ]);
        expect(connectors).toHaveBeenCalledWith(operation, params, { identity, assertActive: expect.any(Function) });
        expect(
          await controller.authorizeRequest(request(`/api/remote/connectors/${operation}`, { cookies: paired.cookies }))
        ).toBeNull();
      }
    );

    it.each(['install', 'update-credentials', 'uninstall', 'check-updates'] as const)(
      'forwards authenticated %s JSON without returning the submitted credentials',
      async (operation) => {
        const paired = await pair(controller);
        const body =
          operation === 'check-updates'
            ? {}
            : operation === 'uninstall'
              ? { id: 'crm' }
              : { connectorId: 'crm', credentials: { API_KEY: 'private-connector-credential' } };
        const res = await handle(
          controller,
          request(`/api/remote/connectors/${operation}`, {
            method: 'POST',
            cookies: paired.cookies,
            csrf: paired.csrf,
            body,
          })
        );

        expect([res.statusCode, JSON.parse(res.body)]).toEqual([200, { success: true, data: { operation } }]);
        expect(connectors).toHaveBeenCalledWith(operation, body, { identity, assertActive: expect.any(Function) });
        expect(
          JSON.stringify([res.body, vi.mocked(console.info).mock.calls, vi.mocked(console.warn).mock.calls])
        ).not.toContain('private-connector-credential');
      }
    );

    it.each([
      { operation: 'list', method: 'GET', paired: false, origin: ORIGIN, csrf: 'valid', status: 401 },
      { operation: 'install', method: 'POST', paired: false, origin: ORIGIN, csrf: 'valid', status: 401 },
      {
        operation: 'list',
        method: 'GET',
        paired: true,
        origin: 'https://attacker.example',
        csrf: 'valid',
        status: 403,
      },
      { operation: 'install', method: 'POST', paired: true, origin: null, csrf: 'valid', status: 403 },
      { operation: 'update-credentials', method: 'POST', paired: true, origin: ORIGIN, csrf: '', status: 403 },
      { operation: 'uninstall', method: 'POST', paired: true, origin: ORIGIN, csrf: 'wrong', status: 403 },
      {
        operation: 'check-updates',
        method: 'POST',
        paired: true,
        origin: 'https://attacker.example',
        csrf: 'valid',
        status: 403,
      },
    ])('rejects unsafe $method $operation with paired=$paired and CSRF=$csrf', async (input) => {
      const paired = input.paired ? await pair(controller) : undefined;
      const res = await handle(
        controller,
        request(`/api/remote/connectors/${input.operation}`, {
          method: input.method,
          cookies: paired?.cookies,
          csrf: input.csrf === 'valid' ? paired?.csrf : input.csrf || undefined,
          origin: input.origin,
          body: {},
        })
      );

      expect(res.statusCode).toBe(input.status);
      expect(connectors).not.toHaveBeenCalled();
    });

    it.each([
      { operation: 'constructor', method: 'GET', status: 404 },
      { operation: '__proto__', method: 'GET', status: 404 },
      { operation: 'install/extra', method: 'POST', status: 404 },
      { operation: 'install', method: 'GET', status: 405 },
      { operation: 'list', method: 'POST', status: 405 },
      { operation: 'check-updates', method: 'GET', status: 405 },
    ])('rejects $method $operation outside its allowlist', async ({ operation, method, status }) => {
      const paired = await pair(controller);
      const res = await handle(
        controller,
        request(`/api/remote/connectors/${operation}`, { method, cookies: paired.cookies, csrf: paired.csrf, body: {} })
      );

      expect(res.statusCode).toBe(status);
      expect(connectors).not.toHaveBeenCalled();
    });

    it.each([
      { method: 'GET', operation: 'get', query: '?params=[]', rawBody: undefined, status: 400 },
      { method: 'GET', operation: 'get', query: '?params={}&params={}', rawBody: undefined, status: 400 },
      { method: 'POST', operation: 'install', query: '?credentials=secret', rawBody: '{}', status: 400 },
      { method: 'POST', operation: 'install', query: '', rawBody: 'null', status: 400 },
      { method: 'POST', operation: 'install', query: '', rawBody: '{', status: 400 },
    ])('rejects invalid $method $operation input before desktop dispatch', async (input) => {
      const paired = await pair(controller);
      const res = await handle(
        controller,
        request(`/api/remote/connectors/${input.operation}${input.query}`, {
          method: input.method,
          cookies: paired.cookies,
          csrf: paired.csrf,
          rawBody: input.rawBody,
        })
      );

      expect(res.statusCode).toBe(input.status);
      expect(connectors).not.toHaveBeenCalled();
    });

    it.each(['install', 'update-credentials'] as const)(
      'rejects %s credentials over plain LAN HTTP without trusting forwarding headers',
      async (operation) => {
        const origin = 'http://192.168.1.20:25809';
        const host = new URL(origin).host;
        controller.setLocalOrigins([ORIGIN, origin]);
        const paired = await pair(controller, { origin, host });
        const res = await handle(
          controller,
          request(`/api/remote/connectors/${operation}`, {
            origin,
            host,
            method: 'POST',
            cookies: paired.cookies,
            csrf: paired.csrf,
            headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'localhost' },
            body: { connectorId: 'crm', credentials: { API_KEY: 'private-connector-credential' } },
          })
        );

        expect([res.statusCode, JSON.parse(res.body).code]).toEqual([403, 'REMOTE_SECURE_TRANSPORT_REQUIRED']);
        expect(connectors).not.toHaveBeenCalled();
        expect(JSON.stringify([res.body, vi.mocked(console.warn).mock.calls])).not.toContain(
          'private-connector-credential'
        );
      }
    );

    it.each(['localhost', '127.0.0.1', '[::1]'])(
      'accepts connector credentials on the exact loopback host %s',
      async (hostname) => {
        const origin = `http://${hostname}:25809`;
        const host = new URL(origin).host;
        controller.setLocalOrigins([ORIGIN, origin]);
        const paired = await pair(controller, { origin, host });
        const res = await handle(
          controller,
          request('/api/remote/connectors/update-credentials', {
            origin,
            host,
            method: 'POST',
            cookies: paired.cookies,
            csrf: paired.csrf,
            body: { connectorId: 'crm', credentials: { API_KEY: 'private-connector-credential' } },
          })
        );

        expect(res.statusCode).toBe(200);
        expect(connectors).toHaveBeenCalledOnce();
      }
    );

    it('rejects a loopback hostname suffix when submitting connector credentials', async () => {
      const origin = 'http://localhost.attacker.example:25809';
      const host = new URL(origin).host;
      controller.setLocalOrigins([ORIGIN, origin]);
      const paired = await pair(controller, { origin, host });
      const res = await handle(
        controller,
        request('/api/remote/connectors/install', {
          origin,
          host,
          method: 'POST',
          cookies: paired.cookies,
          csrf: paired.csrf,
          body: { connectorId: 'crm', credentials: { API_KEY: 'private-connector-credential' } },
        })
      );

      expect([res.statusCode, JSON.parse(res.body).code]).toEqual([403, 'REMOTE_SECURE_TRANSPORT_REQUIRED']);
      expect(connectors).not.toHaveBeenCalled();
    });

    it.each(['install', 'update-credentials'] as const)(
      'accepts %s credentials through the authenticated HTTPS tunnel ingress',
      async (operation) => {
        controller.setPublicIngress(PUBLIC_INGRESS);
        const paired = await pair(controller, PUBLIC_REQUEST);
        const res = await handle(
          controller,
          request(`/api/remote/connectors/${operation}`, {
            ...PUBLIC_REQUEST,
            method: 'POST',
            cookies: paired.cookies,
            csrf: paired.csrf,
            body: { connectorId: 'crm', credentials: { API_KEY: 'private-connector-credential' } },
          })
        );

        expect(res.statusCode).toBe(200);
        expect(connectors).toHaveBeenCalledOnce();
      }
    );

    it.each(['install', 'uninstall', 'check-updates'] as const)(
      'preserves credential-free %s over the existing LAN HTTP transport',
      async (operation) => {
        const origin = 'http://192.168.1.20:25809';
        const host = new URL(origin).host;
        controller.setLocalOrigins([ORIGIN, origin]);
        const paired = await pair(controller, { origin, host });
        const body =
          operation === 'install'
            ? { connectorId: 'crm', credentials: {} }
            : operation === 'uninstall'
              ? { id: 'crm' }
              : {};
        const res = await handle(
          controller,
          request(`/api/remote/connectors/${operation}`, {
            origin,
            host,
            method: 'POST',
            cookies: paired.cookies,
            csrf: paired.csrf,
            body,
          })
        );

        expect(res.statusCode).toBe(200);
        expect(connectors).toHaveBeenCalledOnce();
      }
    );

    it('requires JSON for connector mutations', async () => {
      const paired = await pair(controller);
      const res = await handle(
        controller,
        request('/api/remote/connectors/update-credentials', {
          method: 'POST',
          cookies: paired.cookies,
          csrf: paired.csrf,
          rawBody: '{}',
          headers: { 'content-type': 'text/plain' },
        })
      );

      expect([res.statusCode, JSON.parse(res.body).code]).toEqual([415, 'JSON_REQUIRED']);
      expect(connectors).not.toHaveBeenCalled();
    });

    it.each([
      { size: 65536, status: 200 },
      { size: 65537, status: 413 },
    ])('bounds connector credential bodies at $size bytes with status $status', async ({ size, status }) => {
      const paired = await pair(controller);
      const empty = JSON.stringify({ connectorId: 'crm', credentials: { API_KEY: '' } });
      const rawBody = JSON.stringify({ connectorId: 'crm', credentials: { API_KEY: 'x'.repeat(size - empty.length) } });
      const res = await handle(
        controller,
        request('/api/remote/connectors/update-credentials', {
          method: 'POST',
          cookies: paired.cookies,
          csrf: paired.csrf,
          rawBody,
        })
      );

      expect(res.statusCode).toBe(status);
      expect(connectors).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
    });

    it('bounds connector read queries before dispatching to the desktop', async () => {
      const paired = await pair(controller);
      const res = await handle(
        controller,
        request(`/api/remote/connectors/get?params=${'x'.repeat(8193)}`, { cookies: paired.cookies })
      );

      expect([res.statusCode, JSON.parse(res.body).code]).toEqual([414, 'REMOTE_QUERY_TOO_LARGE']);
      expect(connectors).not.toHaveBeenCalled();
    });

    it.each(['account change', 'logout', 'expiry', 'revocation', 'stop'])(
      'prevents a deferred connector mutation after %s',
      async (invalidation) => {
        const paired = await pair(controller);
        const ready = deferred<void>();
        const mutation = vi.fn();
        connectors.mockImplementationOnce(async (_operation, _params, context) => {
          await ready.promise;
          await context.assertActive();
          mutation();
          return { privateData: 'private-connector-data' };
        });
        const pending = handle(
          controller,
          request('/api/remote/connectors/install', {
            method: 'POST',
            cookies: paired.cookies,
            csrf: paired.csrf,
            body: {},
          })
        );
        await vi.waitFor(() => expect(connectors).toHaveBeenCalledOnce());
        if (invalidation === 'account change') identity = { id: 'account-b', username: 'Bob' };
        else if (invalidation === 'logout')
          await handle(controller, request('/logout', { method: 'POST', cookies: paired.cookies, csrf: paired.csrf }));
        else if (invalidation === 'expiry') vi.setSystemTime(new Date('2027-03-01T00:00:00Z'));
        else if (invalidation === 'stop') await controller.stop();
        else await controller.revokeSessions();
        ready.resolve();
        const res = await pending;

        expect([res.statusCode, JSON.parse(res.body).code]).toEqual([401, 'REMOTE_AUTH_REQUIRED']);
        expect(mutation).not.toHaveBeenCalled();
        expect(res.body).not.toContain('private-connector-data');
      }
    );

    it('does not release a completed connector response after session revocation', async () => {
      const paired = await pair(controller);
      const completed = deferred<unknown>();
      connectors.mockReturnValueOnce(completed.promise);
      const pending = handle(controller, request('/api/remote/connectors/installed', { cookies: paired.cookies }));
      await vi.waitFor(() => expect(connectors).toHaveBeenCalledOnce());
      await controller.revokeSessions();
      completed.resolve({ privateData: 'private-connector-data' });
      const res = await pending;

      expect([res.statusCode, JSON.parse(res.body).code]).toEqual([401, 'REMOTE_AUTH_REQUIRED']);
      expect(res.body).not.toContain('private-connector-data');
    });

    it('audits the connector operation and server-owned identity without submitted credentials', async () => {
      const paired = await pair(controller);
      await handle(
        controller,
        request('/api/remote/connectors/update-credentials', {
          method: 'POST',
          cookies: paired.cookies,
          csrf: paired.csrf,
          body: { connectorId: 'crm', credentials: { API_KEY: 'private-connector-credential' } },
        })
      );

      expect(console.info).toHaveBeenCalledWith('[RemoteWebUI] desktop service mutation completed', {
        service: '/api/remote/connectors/',
        operation: 'update-credentials',
        identityId: 'account-a',
        sessionId: expect.any(String),
      });
      expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain('private-connector-credential');
    });

    it('hides connector dependency errors and credentials from transport errors and logs', async () => {
      const paired = await pair(controller);
      connectors.mockRejectedValueOnce(new Error('Bearer private-connector-credential'));
      const res = await handle(controller, request('/api/remote/connectors/list', { cookies: paired.cookies }));

      expect([res.statusCode, JSON.parse(res.body).code]).toEqual([502, 'REMOTE_CONNECTORS_UNAVAILABLE']);
      expect(JSON.stringify([res.body, vi.mocked(console.warn).mock.calls])).not.toContain(
        'private-connector-credential'
      );
    });

    it('reports unavailable connector hosting when the desktop handler is missing', async () => {
      await controller.stop();
      controller = new RemoteAuthController({ localOrigins: [ORIGIN], getIdentity, createBackendSession });
      const paired = await pair(controller);
      const res = await handle(controller, request('/api/remote/connectors/list', { cookies: paired.cookies }));

      expect([res.statusCode, JSON.parse(res.body).code]).toEqual([503, 'REMOTE_CONNECTORS_UNAVAILABLE']);
      expect(connectors).not.toHaveBeenCalled();
    });
  });

  describe('trusted HTTPS tunnel ingress', () => {
    beforeEach(() => controller.setPublicIngress(PUBLIC_INGRESS));

    it.each([
      'http://d-device.remote.huaqing.run',
      'https://d-device.remote.huaqing.run/path',
      'https://user@d-device.remote.huaqing.run',
      'https://d-device.remote.huaqing.run:8443',
      'https://*.remote.huaqing.run',
    ])('rejects invalid trusted origin %s', (origin) => {
      expect(() => controller.setPublicIngress({ ...PUBLIC_INGRESS, origin })).toThrow();
    });

    it.each([
      { host: PUBLIC_REQUEST.host, headers: {} },
      { host: PUBLIC_REQUEST.host, headers: { 'x-aionui-tunnel-secret': 'forged' } },
      { host: 'attacker.example', headers: PUBLIC_REQUEST.headers },
      { host: 'attacker.example', headers: { 'x-forwarded-host': PUBLIC_REQUEST.host, 'x-forwarded-proto': 'https' } },
      { host: '127.0.0.1:25808', headers: {} },
      { host: '127.0.0.1:25809', headers: PUBLIC_REQUEST.headers },
    ])('rejects untrusted Host or tunnel marker %# before authentication', async (options) => {
      const result = await handle(controller, request('/api/auth/status', options));
      expect([result.statusCode, result.headers['set-cookie'], getIdentity.mock.calls.length]).toEqual([
        403,
        undefined,
        0,
      ]);
    });

    it('pairs over the exact HTTPS origin with Secure host cookies while preserving local pairing', async () => {
      const paired = await pair(controller, PUBLIC_REQUEST);
      expect(paired.response.headers['set-cookie']).toEqual([
        expect.stringMatching(
          /^__Host-hqbuddy-webui-session=.+; Path=\/; SameSite=Strict; Max-Age=\d+; HttpOnly; Secure$/
        ),
        expect.stringMatching(/^__Host-hqbuddy-webui-csrf=.+; Path=\/; SameSite=Strict; Max-Age=\d+; Secure$/),
      ]);
      const write = await controller.authorizeRequest(
        request('/api/conversations', {
          ...PUBLIC_REQUEST,
          method: 'POST',
          cookies: paired.cookies,
          csrf: paired.csrf,
        })
      );
      const local = await pair(controller);
      expect([write?.headers, local.response.statusCode]).toEqual([CORE_HEADERS, 200]);
    });

    it.each([null, 'https://d-sibling.remote.huaqing.run', 'http://d-device.remote.huaqing.run'])(
      'rejects public writes and WS with Origin %s',
      async (origin) => {
        const paired = await pair(controller, PUBLIC_REQUEST);
        const options = { ...PUBLIC_REQUEST, origin, cookies: paired.cookies, csrf: paired.csrf };
        expect(
          await controller.authorizeRequest(request('/api/conversations', { ...options, method: 'POST' }))
        ).toBeNull();
        expect(await controller.authorizeRequest(request('/ws', { ...options, upgrade: 'websocket' }))).toBeNull();
      }
    );

    it('rejects missing CSRF and cookie renaming between public and local transports', async () => {
      const paired = await pair(controller, PUBLIC_REQUEST);
      const local = await pair(controller);
      const results = await Promise.all([
        controller.authorizeRequest(
          request('/api/conversations', { ...PUBLIC_REQUEST, method: 'POST', cookies: paired.cookies })
        ),
        controller.authorizeRequest(
          request('/api/conversations', { cookies: paired.cookies.replaceAll('__Host-', '') })
        ),
        controller.authorizeRequest(
          request('/api/conversations', {
            ...PUBLIC_REQUEST,
            cookies: local.cookies.replaceAll('hqbuddy-', '__Host-hqbuddy-'),
          })
        ),
      ]);
      expect(results).toEqual([null, null, null]);
    });

    it('does not accept local pre-session CSRF renamed as a public cookie', async () => {
      const code = await controller.createPairingCode();
      const pre = responseCookies(await handle(controller, request('/api/auth/status')));
      const response = await handle(
        controller,
        request('/api/webui/pair', {
          ...PUBLIC_REQUEST,
          method: 'POST',
          csrf: pre[CSRF_COOKIE],
          cookies: `__Host-${CSRF_COOKIE}=${pre[CSRF_COOKIE]}`,
          body: { code: code.code },
        })
      );
      expect([response.statusCode, createBackendSession.mock.calls.length]).toEqual([403, 0]);
    });

    it('consumes a public pairing code once and rejects a replay', async () => {
      const code = await controller.createPairingCode();
      const pre = responseCookies(await handle(controller, request('/api/auth/status', PUBLIC_REQUEST)));
      const options = {
        ...PUBLIC_REQUEST,
        method: 'POST',
        csrf: pre[`__Host-${CSRF_COOKIE}`],
        cookies: cookieHeader(pre),
        body: { code: code.code },
      };
      const accepted = await handle(controller, request('/api/webui/pair', options));
      const next = responseCookies(await handle(controller, request('/api/auth/status', PUBLIC_REQUEST)));
      const replay = await handle(
        controller,
        request('/api/webui/pair', {
          ...options,
          csrf: next[`__Host-${CSRF_COOKIE}`],
          cookies: cookieHeader(next),
        })
      );
      expect([accepted.statusCode, replay.statusCode, createBackendSession.mock.calls.length]).toEqual([200, 401, 1]);
    });

    it('rejects an expired public pairing code without creating a Core credential', async () => {
      const code = await controller.createPairingCode();
      const pre = responseCookies(await handle(controller, request('/api/auth/status', PUBLIC_REQUEST)));
      vi.setSystemTime(Date.now() + 3 * 60 * 1000);
      const result = await handle(
        controller,
        request('/api/webui/pair', {
          ...PUBLIC_REQUEST,
          method: 'POST',
          csrf: pre[`__Host-${CSRF_COOKIE}`],
          cookies: cookieHeader(pre),
          body: { code: code.code },
        })
      );
      expect([result.statusCode, createBackendSession.mock.calls.length]).toEqual([401, 0]);
    });

    it('rejects duplicate Host authority and sibling origins before revealing authentication status', async () => {
      const duplicate = request('/api/auth/status', PUBLIC_REQUEST);
      duplicate.rawHeaders = ['Host', PUBLIC_REQUEST.host, 'Host', 'attacker.example'];
      const sibling = request('/api/auth/status', {
        ...PUBLIC_REQUEST,
        origin: 'https://d-sibling.remote.huaqing.run',
      });
      const results = await Promise.all([handle(controller, duplicate), handle(controller, sibling)]);
      expect(results.map((result) => [result.statusCode, result.headers['set-cookie']])).toEqual([
        [403, undefined],
        [403, undefined],
      ]);
    });

    it('does not downgrade an in-flight public status response after its ingress is cleared', async () => {
      const lookup = deferred<RemoteIdentity | null>();
      const entered = deferred<void>();
      getIdentity.mockImplementationOnce(() => {
        entered.resolve();
        return lookup.promise;
      });
      const response = handle(controller, request('/api/auth/status', PUBLIC_REQUEST));
      await entered.promise;
      controller.setPublicIngress(null);
      lookup.resolve(identity);
      const result = await response;
      expect([result.statusCode, result.headers['set-cookie']]).toEqual([503, undefined]);
    });

    it('clears only the public connection run and restores its persisted pairing after reconfiguration', async () => {
      const store = sessionStoreFixture();
      await controller.stop();
      controller = new RemoteAuthController({
        localOrigins: [ORIGIN],
        getIdentity,
        createBackendSession,
        sessionStore: store,
      });
      controller.setPublicIngress(PUBLIC_INGRESS);
      const paired = await pair(controller, PUBLIC_REQUEST);
      const local = await pair(controller);
      const publicRequest = request('/ws', { ...PUBLIC_REQUEST, cookies: paired.cookies, upgrade: 'websocket' });
      const publicAuth = await controller.authorizeRequest(publicRequest);
      controller.trackSocket(publicAuth!.sessionId, publicRequest.socket);
      const localRequest = request('/ws', { cookies: local.cookies, upgrade: 'websocket' });
      const localAuth = await controller.authorizeRequest(localRequest);
      controller.trackSocket(localAuth!.sessionId, localRequest.socket);
      controller.setPublicIngress(null);
      expect([publicRequest.socket.destroyed, localRequest.socket.destroyed]).toEqual([true, false]);
      expect(
        await controller.authorizeRequest(request('/api/private', { ...PUBLIC_REQUEST, cookies: paired.cookies }))
      ).toBeNull();
      await controller.stop();
      controller = new RemoteAuthController({
        localOrigins: [ORIGIN],
        getIdentity,
        createBackendSession,
        sessionStore: store,
      });
      controller.setPublicIngress({ ...PUBLIC_INGRESS, secret: 'c'.repeat(64) });
      const restored = await controller.authorizeRequest(
        request('/api/private', {
          ...PUBLIC_REQUEST,
          headers: { 'x-aionui-tunnel-secret': 'c'.repeat(64) },
          cookies: paired.cookies,
        })
      );
      expect(restored?.headers).toEqual(CORE_HEADERS);
    });

    it('does not issue public credentials after ingress is cleared during the Core exchange', async () => {
      const exchange = deferred<RemoteBackendSession>();
      const entered = deferred<void>();
      createBackendSession.mockImplementationOnce(() => {
        entered.resolve();
        return exchange.promise;
      });
      const pairing = pair(controller, PUBLIC_REQUEST);
      await entered.promise;
      controller.setPublicIngress(null);
      exchange.resolve({ identity: identity!, headers: CORE_HEADERS });
      const result = await pairing;
      expect([result.response.statusCode, result.response.headers['set-cookie']]).toEqual([503, undefined]);
    });

    it('deletes public cookies with identical Secure attributes on logout', async () => {
      const paired = await pair(controller, PUBLIC_REQUEST);
      const response = await handle(
        controller,
        request('/logout', {
          ...PUBLIC_REQUEST,
          method: 'POST',
          cookies: paired.cookies,
          csrf: paired.csrf,
        })
      );
      expect(response.headers['set-cookie']).toEqual([
        '__Host-hqbuddy-webui-session=; Path=/; SameSite=Strict; Max-Age=0; HttpOnly; Secure',
        '__Host-hqbuddy-webui-csrf=; Path=/; SameSite=Strict; Max-Age=0; Secure',
      ]);
    });

    it('proves this local WebHost run without granting browser access or exposing secrets', async () => {
      const challenge = 'challenge'.repeat(8);
      const response = await handle(
        controller,
        request('/_aionui/tunnel-check', {
          ...PUBLIC_REQUEST,
          headers: { ...PUBLIC_REQUEST.headers, 'x-aionui-probe-challenge': challenge },
        })
      );
      expect([response.statusCode, JSON.parse(response.body), createBackendSession.mock.calls.length]).toEqual([
        200,
        {
          proof: createHmac('sha256', PUBLIC_INGRESS.probeKey)
            .update(`${challenge}|${PUBLIC_INGRESS.leaseId}`)
            .digest('hex'),
        },
        0,
      ]);
      expect((await handle(controller, request('/_aionui/tunnel-check'))).statusCode).toBe(403);
      expect(await controller.authorizeRequest(request('/api/private', PUBLIC_REQUEST))).toBeNull();
    });
  });

  describe('persistent browser sessions', () => {
    let store: ReturnType<typeof sessionStoreFixture>;

    async function restartController(): Promise<void> {
      await controller.stop();
      controller = new RemoteAuthController({
        localOrigins: [ORIGIN],
        getIdentity,
        createBackendSession,
        getDesktopInfo,
        sessionStore: store,
      });
      await controller.initialize();
    }

    beforeEach(async () => {
      store = sessionStoreFixture();
      await restartController();
    });

    it.each([
      { start: '2026-01-31T12:34:56.789Z', end: '2026-04-30T12:34:56.789Z' },
      { start: '2026-11-30T12:34:56.789Z', end: '2027-02-28T12:34:56.789Z' },
      { start: '2023-11-30T12:34:56.789Z', end: '2024-02-29T12:34:56.789Z' },
    ])('clamps a three-month session from $start to $end in UTC', async ({ start, end }) => {
      vi.setSystemTime(new Date(start));
      const paired = await pair(controller);
      const [saved] = await store.load();
      const maxAge = Math.floor((Date.parse(end) - Date.parse(start)) / 1000);

      expect([saved.createdAt, saved.expiresAt]).toEqual([Date.parse(start), Date.parse(end)]);
      expect(paired.response.headers['set-cookie']).toEqual([
        expect.stringContaining(`Max-Age=${maxAge}; HttpOnly`),
        expect.stringContaining(`Max-Age=${maxAge}`),
      ]);
    });

    it('restores after a long idle restart with only hashes on disk and freshly minted Core credentials', async () => {
      const paired = await pair(controller);
      const snapshot = await store.load();
      const cookies = responseCookies(paired.response);
      expect(Object.keys(snapshot[0]).toSorted()).toEqual([
        'cookieHash',
        'createdAt',
        'csrfHash',
        'expiresAt',
        'id',
        'identity',
      ]);
      expect(JSON.stringify(snapshot)).not.toMatch(
        new RegExp(`${cookies['hqbuddy-webui-session']}|${cookies[CSRF_COOKIE]}|test-core-`)
      );
      vi.setSystemTime(new Date('2027-01-10T00:00:00Z'));
      createBackendSession.mockResolvedValueOnce({
        identity: identity!,
        headers: { Authorization: 'Bearer renewed-core' },
        expiresAt: Date.now() + 60 * 60 * 1000,
      });

      await restartController();
      const authorized = await controller.authorizeRequest(request('/api/conversations', { cookies: paired.cookies }));

      expect(authorized?.headers).toEqual({ Authorization: 'Bearer renewed-core' });
      expect(createBackendSession).toHaveBeenCalledTimes(2);
      expect(await store.load()).toEqual(snapshot);
    });

    it.each(['null', 'error'] as const)(
      'retains a browser session through temporary identity %s results',
      async (failure) => {
        const paired = await pair(controller);
        const snapshot = await store.load();
        if (failure === 'null') getIdentity.mockResolvedValueOnce(null);
        else getIdentity.mockRejectedValueOnce(new Error('temporarily unavailable'));

        expect(
          await controller.authorizeRequest(request('/api/conversations', { cookies: paired.cookies }))
        ).toBeNull();
        expect(
          await controller.authorizeRequest(request('/api/conversations', { cookies: paired.cookies }))
        ).not.toBeNull();
        expect(await store.load()).toEqual(snapshot);
      }
    );

    it.each(['null', 'error'] as const)(
      'preserves a saved session CSRF cookie while status sees temporary identity %s',
      async (failure) => {
        const paired = await pair(controller);
        const originalIdentity = identity;
        identity = null;
        if (failure === 'error') getIdentity.mockRejectedValueOnce(new Error('Core restarting'));

        const unavailableStatus = await handle(controller, request('/api/auth/status', { cookies: paired.cookies }));
        const unavailablePair = await handle(
          controller,
          request('/api/webui/pair', {
            method: 'POST',
            cookies: paired.cookies,
            csrf: paired.csrf,
            body: { code: '123456' },
          })
        );
        identity = originalIdentity;
        const write = await controller.authorizeRequest(
          request('/api/conversations', { method: 'POST', cookies: paired.cookies, csrf: paired.csrf })
        );
        const logout = await handle(
          controller,
          request('/logout', { method: 'POST', cookies: paired.cookies, csrf: paired.csrf })
        );

        expect([
          JSON.parse(unavailableStatus.body).is_authenticated,
          unavailableStatus.headers['set-cookie'],
          unavailablePair.statusCode,
        ]).toEqual([false, undefined, 503]);
        expect(write).not.toBeNull();
        expect(logout.statusCode).toBe(200);
      }
    );

    it('durably revokes a browser logout before reporting success and keeps the other device', async () => {
      const first = await pair(controller);
      const second = await pair(controller);
      const saveEntered = deferred<void>();
      const finishSave = deferred<void>();
      const originalSave = store.save.getMockImplementation()!;
      store.save.mockImplementationOnce(async (sessions) => {
        saveEntered.resolve();
        await finishSave.promise;
        await originalSave(sessions);
      });
      let completed = false;
      const pending = handle(
        controller,
        request('/logout', { method: 'POST', cookies: first.cookies, csrf: first.csrf })
      ).then((result) => {
        completed = true;
        return result;
      });
      await saveEntered.promise;
      expect(completed).toBe(false);
      finishSave.resolve();
      const result = await pending;
      await restartController();

      expect(result.statusCode).toBe(200);
      expect(await controller.authorizeRequest(request('/api/conversations', { cookies: first.cookies }))).toBeNull();
      expect(
        await controller.authorizeRequest(request('/api/conversations', { cookies: second.cookies }))
      ).not.toBeNull();
    });

    it('can explicitly revoke persisted sessions after stop so a subsequent restart requires pairing', async () => {
      const paired = await pair(controller);
      await controller.stop();
      await controller.revokeSessions();

      await restartController();

      expect(await store.load()).toEqual([]);
      expect(await controller.authorizeRequest(request('/api/conversations', { cookies: paired.cookies }))).toBeNull();
    });

    it('persists a real account change and never restores the previous account session', async () => {
      const paired = await pair(controller);
      identity = { id: 'account-b', username: 'Bob' };

      expect(await controller.authorizeRequest(request('/api/conversations', { cookies: paired.cookies }))).toBeNull();
      await restartController();

      expect(await store.load()).toEqual([]);
      expect(await controller.authorizeRequest(request('/api/conversations', { cookies: paired.cookies }))).toBeNull();
    });

    it('does not issue browser cookies when saving a new pairing fails', async () => {
      store.save.mockRejectedValueOnce(new Error('disk unavailable'));

      const paired = await pair(controller);

      expect([paired.response.statusCode, paired.response.headers['set-cookie']]).toEqual([503, undefined]);
      expect(await store.load()).toEqual([]);
      await controller.revokeSessions();
      expect((await pair(controller)).response.statusCode).toBe(200);
    });

    it('rejects an unsuccessful logout and blocks local authentication until revocation can be saved', async () => {
      const paired = await pair(controller);
      store.save.mockRejectedValueOnce(new Error('disk unavailable'));

      const result = await handle(
        controller,
        request('/logout', { method: 'POST', cookies: paired.cookies, csrf: paired.csrf })
      );

      expect([result.statusCode, result.headers['set-cookie']]).toEqual([503, undefined]);
      expect(await controller.authorizeRequest(request('/api/conversations', { cookies: paired.cookies }))).toBeNull();
      await controller.revokeSessions();
      await restartController();
      expect(await controller.authorizeRequest(request('/api/conversations', { cookies: paired.cookies }))).toBeNull();
    });

    it('rejects failed explicit revocation while preserving the ability to retry it after stop', async () => {
      const paired = await pair(controller);
      store.save.mockRejectedValueOnce(new Error('disk unavailable'));

      await expect(controller.revokeSessions()).rejects.toThrow('disk unavailable');
      expect(await controller.authorizeRequest(request('/api/conversations', { cookies: paired.cookies }))).toBeNull();
      await controller.stop().catch(() => {});
      await controller.revokeSessions();

      expect(await store.load()).toEqual([]);
    });

    it('waits for an in-flight pairing save during stop and rolls it back without issuing cookies', async () => {
      const existing = await pair(controller);
      const snapshot = await store.load();
      const saveEntered = deferred<void>();
      const finishSave = deferred<void>();
      const originalSave = store.save.getMockImplementation()!;
      store.save.mockImplementationOnce(async (sessions) => {
        saveEntered.resolve();
        await finishSave.promise;
        await originalSave(sessions);
      });
      const pendingPair = pair(controller);
      await saveEntered.promise;
      const stopping = controller.stop();
      finishSave.resolve();

      const paired = await pendingPair;
      await stopping;

      expect([paired.response.statusCode, paired.response.headers['set-cookie']]).toEqual([503, undefined]);
      expect(await store.load()).toEqual(snapshot);
      await restartController();
      expect(
        await controller.authorizeRequest(request('/api/conversations', { cookies: existing.cookies }))
      ).not.toBeNull();
    });

    it('fails closed when persisted credential hashes are malformed', async () => {
      await pair(controller);
      const saved = await store.load();
      saved[0].csrfHash = 'not-a-valid-hash';
      store = sessionStoreFixture(saved);
      await controller.stop();
      controller = new RemoteAuthController({
        localOrigins: [ORIGIN],
        getIdentity,
        createBackendSession,
        sessionStore: store,
      });

      await expect(controller.initialize()).rejects.toThrow('Invalid remote session store');
      await expect(controller.createPairingCode()).rejects.toThrow('signed-in desktop identity');
    });

    it('rejects a new device at capacity while preserving every existing session', async () => {
      const rawToken = 'a'.repeat(43);
      const hash = (value: string) => createHash('sha256').update(value).digest('hex');
      const records = Array.from(
        { length: 32 },
        (_, index): PersistedRemoteSession => ({
          id: `browser-${index}`,
          cookieHash: hash(index === 0 ? rawToken : `device-${index}`),
          csrfHash: hash('b'.repeat(43)),
          identity: identity!,
          createdAt: Date.now(),
          expiresAt: Date.parse('2027-03-01T00:00:00Z'),
        })
      );
      store = sessionStoreFixture(records);
      await restartController();

      const paired = await pair(controller);

      expect([paired.response.statusCode, JSON.parse(paired.response.body).code]).toEqual([
        409,
        'REMOTE_SESSION_LIMIT',
      ]);
      expect(await store.load()).toEqual(records);
      expect(
        await controller.authorizeRequest(
          request('/api/conversations', { cookies: `hqbuddy-webui-session=${rawToken}` })
        )
      ).not.toBeNull();
    });

    it('renews expiring Core credentials once for concurrent requests without changing browser expiry', async () => {
      createBackendSession.mockResolvedValueOnce({
        identity: identity!,
        headers: CORE_HEADERS,
        expiresAt: Date.now() + 120000,
      });
      const paired = await pair(controller);
      const snapshot = await store.load();
      vi.setSystemTime(Date.now() + 60000);
      const renewal = deferred<RemoteBackendSession>();
      createBackendSession.mockReturnValueOnce(renewal.promise);
      const first = controller.authorizeRequest(request('/api/conversations', { cookies: paired.cookies }));
      const second = controller.authorizeRequest(request('/ws', { cookies: paired.cookies, upgrade: 'websocket' }));
      await vi.waitFor(() => expect(createBackendSession).toHaveBeenCalledTimes(2));
      renewal.resolve({
        identity: identity!,
        headers: { Authorization: 'Bearer refreshed' },
        expiresAt: Date.now() + 3600000,
      });

      expect((await Promise.all([first, second])).map((result) => result?.headers)).toEqual([
        { Authorization: 'Bearer refreshed' },
        { Authorization: 'Bearer refreshed' },
      ]);
      expect(await store.load()).toEqual(snapshot);
    });

    it('retains the browser session after Core renewal fails and succeeds on the next request', async () => {
      const paired = await pair(controller);
      await restartController();
      createBackendSession.mockRejectedValueOnce(new Error('Core restarting'));

      expect(await controller.authorizeRequest(request('/api/conversations', { cookies: paired.cookies }))).toBeNull();
      expect(
        await controller.authorizeRequest(request('/api/conversations', { cookies: paired.cookies }))
      ).not.toBeNull();
      expect(await store.load()).toHaveLength(1);
    });

    it.each(['logout', 'identity change', 'stop'] as const)(
      'discards a pending Core renewal after %s',
      async (action) => {
        const paired = await pair(controller);
        await restartController();
        const renewal = deferred<RemoteBackendSession>();
        createBackendSession.mockReturnValueOnce(renewal.promise);
        const pending = controller.authorizeRequest(request('/api/conversations', { cookies: paired.cookies }));
        await vi.waitFor(() => expect(createBackendSession).toHaveBeenCalledTimes(2));
        const oldIdentity = identity!;
        if (action === 'logout') {
          const loggedOut = await handle(
            controller,
            request('/logout', { method: 'POST', cookies: paired.cookies, csrf: paired.csrf })
          );
          expect(loggedOut.statusCode).toBe(200);
        } else if (action === 'identity change') {
          identity = { id: 'account-b', username: 'Bob' };
          await handle(controller, request('/api/auth/status'));
        } else {
          await controller.stop();
        }
        renewal.resolve({ identity: oldIdentity, headers: CORE_HEADERS });

        expect(await pending).toBeNull();
        expect(await store.load()).toHaveLength(action === 'stop' ? 1 : 0);
      }
    );
  });
});
