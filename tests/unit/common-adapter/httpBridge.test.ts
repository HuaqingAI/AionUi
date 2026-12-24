/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 *
 * Unit tests for common/adapter/httpBridge.ts (T3 in N3 test checklist).
 * Tests HTTP/WS bridge factories, error handling, and port resolution.
 *
 * @vitest-environment node
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  getBaseUrl,
  httpGet,
  httpPost,
  httpPut,
  httpPatch,
  httpDelete,
  stubProvider,
  withResponseMap,
  BackendHttpError,
  isBackendHttpError,
  wsEmitter,
  wsMappedEmitter,
  stubEmitter,
  httpRequest,
  setMainProcessHttpFetch,
} from '@/common/adapter/httpBridge';
import { HTHCoreIdentityService } from '@/process/services/hth/coreIdentityService';

type FakeSocketEventMap = {
  open: () => void;
  message: (event: MessageEvent<string>) => void;
  close: (event: CloseEvent) => void;
  error: () => void;
};

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.CONNECTING;
  closeCalls = 0;
  readonly sent: string[] = [];
  private readonly listeners: { [K in keyof FakeSocketEventMap]: FakeSocketEventMap[K][] } = {
    open: [],
    message: [],
    close: [],
    error: [],
  };

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  addEventListener<K extends keyof FakeSocketEventMap>(type: K, listener: FakeSocketEventMap[K]) {
    this.listeners[type].push(listener);
  }

  close() {
    this.closeCalls++;
    this.readyState = FakeWebSocket.CLOSING;
  }

  send(data: string) {
    this.sent.push(data);
  }

  dispatchOpen() {
    this.readyState = FakeWebSocket.OPEN;
    for (const listener of this.listeners.open) listener();
  }

  dispatchClose() {
    this.readyState = FakeWebSocket.CLOSED;
    for (const listener of this.listeners.close) listener({ code: 1006, reason: '' } as CloseEvent);
  }

  dispatchMessage(payload: unknown) {
    for (const listener of this.listeners.message) {
      listener({ data: JSON.stringify(payload) } as MessageEvent<string>);
    }
  }

  dispatchError() {
    for (const listener of this.listeners.error) listener();
  }
}

describe('httpBridge', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    setMainProcessHttpFetch();
  });

  afterEach(() => {
    setMainProcessHttpFetch();
    vi.unstubAllGlobals();
  });

  describe('getBaseUrl', () => {
    it('returns fallback URL in node environment with no globalThis.__backendPort', () => {
      const result = getBaseUrl();
      expect(result).toBe('http://127.0.0.1:13400');
    });

    it('reads port from globalThis.__backendPort when set', () => {
      (globalThis as { __backendPort?: number }).__backendPort = 23456;

      const result = getBaseUrl();

      expect(result).toBe('http://127.0.0.1:23456');

      delete (globalThis as { __backendPort?: number }).__backendPort;
    });

    it('reads port from window.__backendPort with priority', () => {
      (globalThis as { __backendPort?: number }).__backendPort = 11111;
      vi.stubGlobal('window', { __backendPort: 34567 });

      const result = getBaseUrl();

      expect(result).toBe('http://127.0.0.1:34567');

      delete (globalThis as { __backendPort?: number }).__backendPort;
    });

    it('returns empty string in WebUI mode (window + document, no __backendPort)', () => {
      vi.stubGlobal('window', {});
      vi.stubGlobal('document', {});

      const result = getBaseUrl();

      expect(result).toBe('');
    });
  });

  describe('httpGet', () => {
    it('constructs provider and invoke, provider is no-op', () => {
      const h = httpGet('/api/x');
      expect(h.provider).toBeTypeOf('function');
      expect(h.invoke).toBeTypeOf('function');

      // Provider should be no-op (no error)
      h.provider(() => Promise.resolve({ ok: true }));
    });

    it('invoke triggers fetch with GET, no body, unwraps data envelope', async () => {
      const fetchSpy = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ data: { x: 1 } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
      vi.stubGlobal('fetch', fetchSpy);
      vi.spyOn(console, 'debug').mockImplementation(() => {});

      const result = await httpGet<{ x: number }>('/api/foo').invoke();

      expect(result).toEqual({ x: 1 });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy.mock.calls[0][0]).toContain('/api/foo');
      expect(fetchSpy.mock.calls[0][1]?.method).toBe('GET');
      expect(fetchSpy.mock.calls[0][1]?.body).toBeUndefined();
    });
  });

  describe('main-process authenticated transport', () => {
    it('reads active task counts through the established Core identity instead of an anonymous Node request', async () => {
      vi.spyOn(console, 'debug').mockImplementation(() => {});
      const sessionHeaders = new Headers({ 'Content-Type': 'application/json' });
      sessionHeaders.append('Set-Cookie', 'aionui-session=desktop-core-access; HttpOnly');
      sessionHeaders.append('Set-Cookie', 'aionui-csrf-token=desktop-core-csrf; SameSite=Strict');
      const fetchSpy = vi
        .fn(async (_url: string, init?: RequestInit) => {
          if (new Headers(init?.headers).get('authorization') !== 'Bearer desktop-core-access') {
            return Response.json({ success: false, error: 'Not authenticated', code: 'AUTH_MISSING' }, { status: 401 });
          }
          return Response.json({ success: true, data: { count: 2 } });
        })
        .mockResolvedValueOnce(Response.json({ success: true }))
        .mockResolvedValueOnce(Response.json({ success: true }, { headers: sessionHeaders }));
      vi.stubGlobal('fetch', fetchSpy);
      const service = new HTHCoreIdentityService({
        getBackendPort: () => 13400,
        getBootstrapSecret: () => 'fixture-bootstrap-secret',
        registerRequestHeadersInterceptor: () => {},
      });
      await service.establish({
        baseUrl: 'https://hth.example.test',
        token: 'fixture-hth-token',
        email: 'employee@example.test',
        personalApiKey: 'fixture-personal-key',
        personalApiKeyName: 'default',
      });
      setMainProcessHttpFetch((url, init) => service.fetch(url, init));

      await expect(httpGet<{ count: number }>('/api/conversations/active-count').invoke()).resolves.toEqual({
        count: 2,
      });
    });

    it('propagates a failed authenticated transport without retrying anonymously', async () => {
      vi.spyOn(console, 'debug').mockImplementation(() => {});
      const anonymousFetch = vi.fn().mockResolvedValue(Response.json({ data: { count: 0 } }));
      vi.stubGlobal('fetch', anonymousFetch);
      const failure = new Error('Core identity changed during request');
      setMainProcessHttpFetch(() => Promise.reject(failure));

      await expect(httpGet('/api/conversations/active-count').invoke()).rejects.toBe(failure);
      expect(anonymousFetch).not.toHaveBeenCalled();
    });

    it.each([
      { mode: 'Electron renderer', window: { __backendPort: 13400 } },
      { mode: 'WebUI renderer', window: { location: new URL('https://remote.example.test') } },
    ])('keeps $mode requests on the browser transport', async ({ window }) => {
      vi.spyOn(console, 'debug').mockImplementation(() => {});
      vi.stubGlobal('window', window);
      vi.stubGlobal('document', {});
      const browserFetch = vi.fn().mockResolvedValue(Response.json({ data: { count: 1 } }));
      const mainProcessFetch = vi.fn().mockRejectedValue(new Error('Main identity must not enter a renderer'));
      vi.stubGlobal('fetch', browserFetch);
      setMainProcessHttpFetch(mainProcessFetch);

      await expect(httpGet('/api/conversations/active-count').invoke()).resolves.toEqual({ count: 1 });
      expect(mainProcessFetch).not.toHaveBeenCalled();
    });
  });

  describe('httpPost', () => {
    it.each(['install', 'update-credentials'])(
      'keeps connector %s credentials out of debug logs without changing the submitted body',
      async (operation) => {
        vi.stubGlobal('window', { location: new URL('https://remote.example.test') });
        vi.stubGlobal('document', {});
        const fetchSpy = vi.fn().mockResolvedValue(Response.json({ success: true, data: {} }));
        vi.stubGlobal('fetch', fetchSpy);
        const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
        const body = {
          connectorId: 'crm',
          credentials: { TOKEN: 'connector-token', PASSWORD: 'connector-password', license: 'connector-license' },
        };
        const serializedBody = JSON.stringify(body);
        const path = `/api/remote/connectors/${operation}`;

        await httpRequest('POST', path, body);

        expect(debugSpy).toHaveBeenCalledWith(
          `[httpBridge] POST ${path}`,
          JSON.stringify({ connectorId: 'crm', credentials: '[REDACTED]' })
        );
        expect(JSON.stringify(debugSpy.mock.calls)).not.toMatch(/connector-token|connector-password|connector-license/);
        expect(fetchSpy.mock.calls[0][1]?.body).toBe(serializedBody);
      }
    );

    it('invoke serializes body and sends content-type header', async () => {
      const fetchSpy = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ data: { created: true } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
      vi.stubGlobal('fetch', fetchSpy);
      vi.spyOn(console, 'debug').mockImplementation(() => {});

      const result = await httpPost<{ created: boolean }, { k: string }>('/api/x').invoke({ k: 'v' });

      expect(result).toEqual({ created: true });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy.mock.calls[0][1]?.method).toBe('POST');
      expect(fetchSpy.mock.calls[0][1]?.body).toBe('{"k":"v"}');
      expect(fetchSpy.mock.calls[0][1]?.headers).toEqual({ 'Content-Type': 'application/json' });
    });

    it('applies mapBody custom mapper', async () => {
      const fetchSpy = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ data: { ok: true } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
      vi.stubGlobal('fetch', fetchSpy);
      vi.spyOn(console, 'debug').mockImplementation(() => {});

      await httpPost('/api/x', (p: string) => ({ wrapped: p })).invoke('raw');

      expect(fetchSpy.mock.calls[0][1]?.body).toBe('{"wrapped":"raw"}');
    });
  });

  describe('path as function', () => {
    it('resolves path with params', async () => {
      const fetchSpy = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ data: { ok: true } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
      vi.stubGlobal('fetch', fetchSpy);
      vi.spyOn(console, 'debug').mockImplementation(() => {});

      await httpGet<{ ok: boolean }, { id: string }>((p) => `/api/${p.id}`).invoke({ id: 'abc' });

      expect(fetchSpy.mock.calls[0][0]).toContain('/api/abc');
    });
  });

  describe('error handling', () => {
    it('non-2xx response throws BackendHttpError with code/status/backendMessage', async () => {
      const fetchSpy = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            success: false,
            error: 'bad',
            code: 'X_BAD',
            details: { workspace_path: '/tmp/Archive ' },
          }),
          {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          }
        )
      );
      vi.stubGlobal('fetch', fetchSpy);
      vi.spyOn(console, 'debug').mockImplementation(() => {});
      vi.spyOn(console, 'error').mockImplementation(() => {});

      try {
        await httpGet('/api/x').invoke();
        expect.fail('Should have thrown');
      } catch (e) {
        expect(e).toBeInstanceOf(BackendHttpError);
        const err = e as BackendHttpError;
        expect(err.status).toBe(400);
        expect(err.code).toBe('X_BAD');
        expect(err.backendMessage).toBe('bad');
        expect(err.details).toEqual({ workspace_path: '/tmp/Archive ' });
        expect(err.body).toEqual({
          success: false,
          error: 'bad',
          code: 'X_BAD',
          details: { workspace_path: '/tmp/Archive ' },
        });
      }
    });

    it('non-JSON error response captures raw text without double body consumption (#3249)', async () => {
      const fetchSpy = vi.fn().mockResolvedValue(
        new Response('Unauthorized', {
          status: 401,
          statusText: 'Unauthorized',
          headers: { 'Content-Type': 'text/plain' },
        })
      );
      vi.stubGlobal('fetch', fetchSpy);
      vi.spyOn(console, 'debug').mockImplementation(() => {});
      vi.spyOn(console, 'error').mockImplementation(() => {});

      try {
        await httpGet('/api/x').invoke();
        expect.fail('Should have thrown');
      } catch (e) {
        // Before the fix this threw TypeError "body stream already read" instead
        expect(e).toBeInstanceOf(BackendHttpError);
        const err = e as BackendHttpError;
        expect(err.status).toBe(401);
        expect(err.body).toBe('Unauthorized');
      }
    });

    it('empty error body falls back to empty string', async () => {
      const fetchSpy = vi.fn().mockResolvedValue(new Response('', { status: 502 }));
      vi.stubGlobal('fetch', fetchSpy);
      vi.spyOn(console, 'debug').mockImplementation(() => {});
      vi.spyOn(console, 'error').mockImplementation(() => {});

      try {
        await httpGet('/api/x').invoke();
        expect.fail('Should have thrown');
      } catch (e) {
        expect(e).toBeInstanceOf(BackendHttpError);
        const err = e as BackendHttpError;
        expect(err.status).toBe(502);
        expect(err.body).toBe('');
      }
    });
  });

  describe('non-JSON response', () => {
    it('returns undefined when content-type is not JSON', async () => {
      const fetchSpy = vi.fn().mockResolvedValue(
        new Response('', {
          status: 200,
        })
      );
      vi.stubGlobal('fetch', fetchSpy);
      vi.spyOn(console, 'debug').mockImplementation(() => {});

      const result = await httpGet('/api/x').invoke();

      expect(result).toBeUndefined();
    });
  });

  describe('stubProvider', () => {
    it('returns default value and logs warning', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const provider = stubProvider('test', 42);
      const result = await provider.invoke();

      expect(result).toBe(42);
      expect(warnSpy).toHaveBeenCalledWith('[httpBridge] stub: test not yet implemented in backend');
    });
  });

  describe('withResponseMap', () => {
    it('wraps invoke and applies mapper', async () => {
      const fetchSpy = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ data: { raw: 'abc' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
      vi.stubGlobal('fetch', fetchSpy);
      vi.spyOn(console, 'debug').mockImplementation(() => {});

      const inner = httpGet<{ raw: string }>('/api/data');
      const mapped = withResponseMap(inner, (data) => data.raw.toUpperCase());

      const result = await mapped.invoke();
      expect(result).toBe('ABC');
    });
  });

  describe('BackendHttpError', () => {
    it('instanceof check works', () => {
      const err = new BackendHttpError({ method: 'GET', path: '/api/x', status: 500, body: {} });
      expect(err).toBeInstanceOf(BackendHttpError);
      expect(isBackendHttpError(err)).toBe(true);
    });

    it('duck-typing check works for compatible object', () => {
      const obj = {
        name: 'BackendHttpError',
        status: 500,
        code: 'X',
        backendMessage: 'msg',
      };
      expect(isBackendHttpError(obj)).toBe(true);
    });

    it('duck-typing returns false when status is missing', () => {
      const obj = {
        name: 'BackendHttpError',
        code: 'X',
      };
      expect(isBackendHttpError(obj)).toBe(false);
    });

    it('returns false for non-BackendHttpError', () => {
      expect(isBackendHttpError(new Error('other'))).toBe(false);
      expect(isBackendHttpError(null)).toBe(false);
      expect(isBackendHttpError('string')).toBe(false);
    });
  });

  describe('wsEmitter', () => {
    const subscriptions: Array<() => void> = [];
    const subscribe = (name: string, callback: (payload: unknown) => void) => {
      const unsubscribe = wsEmitter(name).on(callback);
      subscriptions.push(unsubscribe);
      return unsubscribe;
    };
    const browserWindow = Object.assign(new EventTarget(), { location: new URL('http://remote.example:25809') });
    const browserDocument = Object.assign(new EventTarget(), { visibilityState: 'visible' });

    beforeEach(() => {
      vi.useFakeTimers();
      vi.stubGlobal('window', { __backendPort: 13400 });
      vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);
      vi.spyOn(console, 'debug').mockImplementation(() => {});
      vi.spyOn(console, 'error').mockImplementation(() => {});
      FakeWebSocket.instances = [];
      browserDocument.visibilityState = 'visible';
    });

    afterEach(() => {
      for (const unsubscribe of subscriptions.splice(0)) unsubscribe();
      vi.useRealTimers();
    });

    it('emits reconnect and recovery signals only after a prior websocket open', () => {
      const reconnected = vi.fn();
      const recovery = vi.fn();
      subscribe('realtime.reconnected', reconnected);
      subscribe('realtime.recovery', recovery);

      FakeWebSocket.instances[0].dispatchOpen();
      expect([reconnected.mock.calls, recovery.mock.calls]).toEqual([[], []]);

      FakeWebSocket.instances[0].dispatchClose();
      vi.advanceTimersByTime(1000);
      FakeWebSocket.instances[1].dispatchOpen();

      expect([reconnected.mock.calls, recovery.mock.calls]).toEqual([
        [[{ timestamp: expect.any(Number) }]],
        [[{ timestamp: expect.any(Number) }]],
      ]);
      expect(reconnected.mock.calls[0][0]).toBe(recovery.mock.calls[0][0]);
    });

    it.each(['OPEN', 'CONNECTING'])('keeps the initial $0 WebUI socket when the page first appears', (state) => {
      vi.stubGlobal('window', browserWindow);
      vi.stubGlobal('document', browserDocument);
      const recovery = vi.fn();
      subscribe('realtime.recovery', recovery);
      const current = FakeWebSocket.instances[0];
      if (state === 'OPEN') current.dispatchOpen();

      browserWindow.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }));

      expect([current.closeCalls, FakeWebSocket.instances.length]).toEqual([0, 1]);
      expect(recovery).not.toHaveBeenCalled();
    });

    it.each([
      { state: 'OPEN', event: 'visibilitychange' },
      { state: 'CONNECTING', event: 'visibilitychange' },
      { state: 'OPEN', event: 'pageshow' },
      { state: 'CONNECTING', event: 'pageshow' },
      { state: 'OPEN', event: 'online' },
      { state: 'CONNECTING', event: 'online' },
    ])('recovers a suspended $state WebUI socket on $event before the new connection opens', ({ state, event }) => {
      vi.stubGlobal('window', browserWindow);
      vi.stubGlobal('document', browserDocument);
      const recovery = vi.fn();
      const secondConsumer = vi.fn();
      const reconnected = vi.fn();
      subscribe('realtime.recovery', recovery);
      subscribe('realtime.recovery', secondConsumer);
      subscribe('realtime.reconnected', reconnected);
      const previous = FakeWebSocket.instances[0];
      if (state === 'OPEN') previous.dispatchOpen();
      browserDocument.visibilityState = 'hidden';
      browserDocument.dispatchEvent(new Event('visibilitychange'));
      expect(recovery).not.toHaveBeenCalled();
      browserDocument.visibilityState = 'visible';

      if (event === 'visibilitychange') browserDocument.dispatchEvent(new Event(event));
      else browserWindow.dispatchEvent(Object.assign(new Event(event), { persisted: event === 'pageshow' }));

      expect([previous.closeCalls, FakeWebSocket.instances.length, FakeWebSocket.instances[1].readyState]).toEqual([
        1,
        2,
        FakeWebSocket.CONNECTING,
      ]);
      expect(recovery).toHaveBeenCalledExactlyOnceWith({ timestamp: expect.any(Number) });
      expect(recovery.mock.calls[0][0]).toBe(secondConsumer.mock.calls[0][0]);
      FakeWebSocket.instances[1].dispatchOpen();
      expect(recovery).toHaveBeenCalledTimes(2);
      expect(reconnected).toHaveBeenCalledTimes(state === 'OPEN' ? 1 : 0);
    });

    it('coalesces foreground events but takes a fresh snapshot again when the replacement opens', () => {
      vi.stubGlobal('window', browserWindow);
      vi.stubGlobal('document', browserDocument);
      const recovery = vi.fn();
      const reconnected = vi.fn();
      subscribe('realtime.recovery', recovery);
      subscribe('realtime.reconnected', reconnected);
      FakeWebSocket.instances[0].dispatchOpen();

      browserDocument.dispatchEvent(new Event('visibilitychange'));
      browserWindow.dispatchEvent(new Event('pageshow'));
      browserWindow.dispatchEvent(new Event('online'));
      expect([FakeWebSocket.instances.length, recovery.mock.calls.length]).toEqual([2, 1]);
      FakeWebSocket.instances[1].dispatchOpen();

      expect([recovery.mock.calls.length, reconnected.mock.calls.length]).toEqual([2, 1]);
      expect(recovery.mock.calls[1][0]).not.toBe(recovery.mock.calls[0][0]);
      vi.advanceTimersByTime(1000);
      browserDocument.dispatchEvent(new Event('visibilitychange'));
      expect([FakeWebSocket.instances.length, recovery.mock.calls.length]).toEqual([3, 3]);
    });

    it('ignores all late events from a replaced socket without duplicating incoming messages', () => {
      vi.stubGlobal('window', browserWindow);
      vi.stubGlobal('document', browserDocument);
      const message = vi.fn();
      const recovery = vi.fn();
      subscribe('message.stream', message);
      subscribe('realtime.recovery', recovery);
      const previous = FakeWebSocket.instances[0];
      previous.dispatchOpen();
      browserWindow.dispatchEvent(new Event('online'));
      const current = FakeWebSocket.instances[1];
      current.dispatchOpen();

      previous.dispatchOpen();
      previous.dispatchMessage({ name: 'message.stream', data: { text: 'missed old frame' } });
      previous.dispatchError();
      previous.dispatchClose();
      current.dispatchMessage({ name: 'message.stream', data: { text: 'current frame' } });
      vi.advanceTimersByTime(30_000);

      expect(message).toHaveBeenCalledExactlyOnceWith({ text: 'current frame' });
      expect([FakeWebSocket.instances.length, current.closeCalls, previous.closeCalls]).toEqual([2, 0, 1]);
      expect(recovery).toHaveBeenCalledTimes(2);
    });

    it('cancels reconnect backoff and reconnects immediately when the browser comes online', () => {
      vi.stubGlobal('window', browserWindow);
      vi.stubGlobal('document', browserDocument);
      const recovery = vi.fn();
      subscribe('realtime.recovery', recovery);
      FakeWebSocket.instances[0].dispatchOpen();
      FakeWebSocket.instances[0].dispatchClose();
      expect(FakeWebSocket.instances).toHaveLength(1);

      browserWindow.dispatchEvent(new Event('online'));
      expect(FakeWebSocket.instances).toHaveLength(2);
      vi.advanceTimersByTime(30_000);

      expect(FakeWebSocket.instances).toHaveLength(2);
      expect(recovery).toHaveBeenCalledOnce();
    });

    it('retries an online connection immediately even inside the foreground coalescing window', () => {
      vi.stubGlobal('window', browserWindow);
      vi.stubGlobal('document', browserDocument);
      const recovery = vi.fn();
      subscribe('realtime.recovery', recovery);
      FakeWebSocket.instances[0].dispatchOpen();
      browserDocument.dispatchEvent(new Event('visibilitychange'));
      FakeWebSocket.instances[1].dispatchClose();

      browserWindow.dispatchEvent(new Event('online'));
      vi.advanceTimersByTime(1000);

      expect(FakeWebSocket.instances).toHaveLength(3);
      expect(recovery).toHaveBeenCalledOnce();
      FakeWebSocket.instances[2].dispatchOpen();
      expect(recovery).toHaveBeenCalledTimes(2);
    });

    it('removes foreground listeners and pending reconnects when the last subscriber leaves', () => {
      vi.stubGlobal('window', browserWindow);
      vi.stubGlobal('document', browserDocument);
      const recovery = vi.fn();
      const unsubscribe = subscribe('realtime.recovery', recovery);
      FakeWebSocket.instances[0].dispatchOpen();
      FakeWebSocket.instances[0].dispatchClose();
      unsubscribe();

      browserDocument.dispatchEvent(new Event('visibilitychange'));
      browserWindow.dispatchEvent(new Event('pageshow'));
      browserWindow.dispatchEvent(new Event('online'));
      vi.advanceTimersByTime(30_000);

      expect([FakeWebSocket.instances.length, recovery.mock.calls.length]).toEqual([1, 0]);
      const nextRecovery = vi.fn();
      subscribe('realtime.recovery', nextRecovery);
      FakeWebSocket.instances[1].dispatchOpen();
      expect(nextRecovery).not.toHaveBeenCalled();
      browserWindow.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
      expect(nextRecovery).toHaveBeenCalledOnce();
    });

    it('leaves desktop sockets alone on browser lifecycle events', () => {
      vi.stubGlobal('window', Object.assign(new EventTarget(), { __backendPort: 13400 }));
      vi.stubGlobal('document', browserDocument);
      const recovery = vi.fn();
      subscribe('realtime.recovery', recovery);
      FakeWebSocket.instances[0].dispatchOpen();

      browserDocument.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pageshow'));
      window.dispatchEvent(new Event('online'));

      expect([FakeWebSocket.instances.length, FakeWebSocket.instances[0].closeCalls]).toEqual([1, 0]);
      expect(recovery).not.toHaveBeenCalled();
    });

    it.each([
      { name: 'ping', data: { timestamp: 10 } },
      { event: 'ping', payload: { timestamp: 10 } },
    ])('answers a JSON heartbeat %j with pong', (ping) => {
      const heartbeat = vi.fn();
      subscribe('ping', heartbeat);
      const current = FakeWebSocket.instances[0];
      current.dispatchOpen();

      current.dispatchMessage(ping);

      expect(current.sent.map((frame) => JSON.parse(frame))).toEqual([
        { name: 'pong', data: { timestamp: expect.any(Number) } },
      ]);
      expect(heartbeat).not.toHaveBeenCalled();
    });

    it.each(['REALTIME_HEARTBEAT_TIMEOUT', 'REALTIME_INTERNAL_ERROR', 'REALTIME_SEND_FAILED'])(
      'reconnects after the non-auth terminal error %s',
      (code) => {
        const failure = vi.fn();
        const recovery = vi.fn();
        subscribe('realtime.error', failure);
        subscribe('realtime.recovery', recovery);
        const current = FakeWebSocket.instances[0];
        current.dispatchOpen();

        current.dispatchMessage({ name: 'realtime.error', data: { code, recoverable: false } });
        expect([current.closeCalls, failure.mock.calls]).toEqual([1, [[{ code, recoverable: false }]]]);
        current.dispatchClose();
        vi.advanceTimersByTime(1000);
        FakeWebSocket.instances[1].dispatchOpen();

        expect(recovery).toHaveBeenCalledOnce();
      }
    );

    it.each(['REALTIME_INVALID_MESSAGE', 'REALTIME_UNSUPPORTED_MESSAGE'])(
      'keeps the connection for recoverable protocol error %s',
      (code) => {
        subscribe('realtime.error', vi.fn());
        const current = FakeWebSocket.instances[0];
        current.dispatchOpen();

        current.dispatchMessage({ name: 'realtime.error', data: { code, recoverable: true } });
        vi.advanceTimersByTime(30_000);

        expect([current.closeCalls, FakeWebSocket.instances.length]).toEqual([0, 1]);
      }
    );

    it.each(['REALTIME_AUTH_MISSING', 'REALTIME_AUTH_EXPIRED'])(
      'preserves the existing authentication handling for %s',
      (code) => {
        const failure = vi.fn();
        subscribe('realtime.error', failure);
        const current = FakeWebSocket.instances[0];
        current.dispatchOpen();

        current.dispatchMessage({ name: 'realtime.error', data: { code, recoverable: false } });

        expect(failure).toHaveBeenCalledExactlyOnceWith({ code, recoverable: false });
        expect(current.closeCalls).toBe(0);
      }
    );

    it('stops delivering messages to an unsubscribed listener while other listeners stay active', () => {
      const first = vi.fn();
      const second = vi.fn();
      const unsubscribe = subscribe('test-event', first);
      subscribe('test-event', second);
      const current = FakeWebSocket.instances[0];
      current.dispatchOpen();
      unsubscribe();

      current.dispatchMessage({ name: 'test-event', data: { value: 7 } });

      expect(first).not.toHaveBeenCalled();
      expect(second).toHaveBeenCalledExactlyOnceWith({ value: 7 });
    });

    it('emit is a no-op function', () => {
      const emitter = wsEmitter('test');
      // Should not throw
      emitter.emit();
    });
  });

  describe('wsMappedEmitter', () => {
    it('applies transform function to subscribed callback', () => {
      vi.stubGlobal('window', { __backendPort: 13400 });
      vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);
      FakeWebSocket.instances = [];
      const events: number[] = [];

      const emitter = wsMappedEmitter<number>('raw-event', (raw: unknown) => (raw as { v: number }).v * 2);

      const unsubscribe = emitter.on((value: number) => {
        events.push(value);
      });
      FakeWebSocket.instances[0].dispatchOpen();
      FakeWebSocket.instances[0].dispatchMessage({ name: 'raw-event', data: { v: 3 } });
      unsubscribe();

      expect(events).toEqual([6]);
    });
  });

  describe('stubEmitter', () => {
    it('on returns harmless unsubscribe', () => {
      const e = stubEmitter('x');
      const off = e.on(() => {});
      expect(typeof off).toBe('function');
      off(); // Should not throw
    });

    it('emit is a no-op', () => {
      const e = stubEmitter('x');
      // Should not throw
      e.emit();
    });
  });

  describe('httpRequest', () => {
    it('performs fetch and unwraps data envelope', async () => {
      const fetchSpy = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ data: { result: 'ok' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
      vi.stubGlobal('fetch', fetchSpy);
      vi.spyOn(console, 'debug').mockImplementation(() => {});

      const result = await httpRequest<{ result: string }>('GET', '/api/test');

      expect(result).toEqual({ result: 'ok' });
      expect(fetchSpy).toHaveBeenCalledWith(expect.stringContaining('/api/test'), {
        method: 'GET',
        headers: {},
        body: undefined,
      });
    });

    it('sends JSON body for POST with content-type', async () => {
      const fetchSpy = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ data: {} }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
      vi.stubGlobal('fetch', fetchSpy);
      vi.spyOn(console, 'debug').mockImplementation(() => {});

      await httpRequest('POST', '/api/create', { key: 'value' });

      expect(fetchSpy.mock.calls[0][1]?.body).toBe('{"key":"value"}');
      expect(fetchSpy.mock.calls[0][1]?.headers).toEqual({ 'Content-Type': 'application/json' });
    });

    describe('remote browser CSRF protection', () => {
      const origin = 'https://remote.example:25809';
      const csrfToken = 'a'.repeat(43);
      const fetchSpy = vi.fn<typeof fetch>();

      beforeEach(() => {
        vi.stubGlobal('window', { location: new URL(origin) });
        vi.stubGlobal('document', { cookie: `other=value; __Host-hqbuddy-webui-csrf=${csrfToken}; trailing=value` });
        fetchSpy.mockReset().mockImplementation(async () => Response.json({ success: true, data: {} }));
        vi.stubGlobal('fetch', fetchSpy);
        vi.spyOn(console, 'debug').mockImplementation(() => {});
        vi.spyOn(console, 'error').mockImplementation(() => {});
      });

      it.each(['POST', 'PUT', 'PATCH', 'DELETE'])(
        'attaches the session CSRF cookie to same-origin %s requests',
        async (method) => {
          await httpRequest(method, '/api/settings/client', { 'theme.activeId': 'dark' });

          expect(fetchSpy).toHaveBeenCalledWith('/api/settings/client', {
            method,
            headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
            body: JSON.stringify({ 'theme.activeId': 'dark' }),
          });
        }
      );

      it.each(['GET', 'HEAD', 'OPTIONS'])('omits the CSRF token from safe %s requests', async (method) => {
        await httpRequest(method, '/api/settings/client');

        expect(fetchSpy.mock.calls[0][1]?.headers).toEqual({});
      });

      it.each(['https://external.example/api/settings', '//external.example/api/settings'])(
        'does not disclose the CSRF token to %s',
        async (url) => {
          await httpRequest('POST', url, { setting: true });

          expect(fetchSpy.mock.calls[0][1]?.headers).toEqual({ 'Content-Type': 'application/json' });
        }
      );

      it('sends an absolute same-origin request with the current CSRF token', async () => {
        await httpRequest('POST', `${origin}/api/settings/client`);
        vi.stubGlobal('document', { cookie: '__Host-hqbuddy-webui-csrf=rotated-session-token' });
        await httpRequest('POST', '/api/settings/client');

        expect(fetchSpy.mock.calls.map(([, init]) => init?.headers)).toEqual([
          { 'x-csrf-token': csrfToken },
          { 'x-csrf-token': 'rotated-session-token' },
        ]);
      });

      it('does not treat a similarly named cookie as a session CSRF token', async () => {
        vi.stubGlobal('document', { cookie: `other-hqbuddy-webui-csrf=${csrfToken}` });

        await httpRequest('POST', '/api/settings/client');

        expect(fetchSpy.mock.calls[0][1]?.headers).toEqual({});
      });

      it.each([
        { protocol: 'https:', cookie: `hqbuddy-webui-csrf=${csrfToken}` },
        { protocol: 'http:', cookie: `__Host-hqbuddy-webui-csrf=${csrfToken}` },
        { protocol: 'https:', cookie: `__Host-hqbuddy-webui-csrf=${csrfToken}; __Host-hqbuddy-webui-csrf=forged` },
      ])('does not use a cookie from another transport or an ambiguous cookie %#', async ({ protocol, cookie }) => {
        vi.stubGlobal('window', { location: new URL(`${protocol}//remote.example:25809`) });
        vi.stubGlobal('document', { cookie });
        await httpRequest('POST', '/api/settings/client');
        expect(fetchSpy.mock.calls[0][1]?.headers).toEqual({});
      });

      it('keeps the HTTP cookie for direct local WebUI requests', async () => {
        vi.stubGlobal('window', { location: new URL('http://127.0.0.1:25809') });
        vi.stubGlobal('document', { cookie: `hqbuddy-webui-csrf=${csrfToken}` });
        await httpRequest('POST', '/api/settings/client');
        expect(fetchSpy.mock.calls[0][1]?.headers).toEqual({ 'x-csrf-token': csrfToken });
      });

      it('omits browser CSRF headers in the main process', async () => {
        vi.stubGlobal('window', undefined);
        vi.stubGlobal('document', undefined);

        await httpRequest('POST', '/api/settings/client');

        expect(fetchSpy).toHaveBeenCalledWith('http://127.0.0.1:13400/api/settings/client', {
          method: 'POST',
          headers: {},
          body: undefined,
        });
      });

      it('omits browser CSRF headers for Electron backend requests', async () => {
        vi.stubGlobal('window', { location: new URL(origin), __backendPort: 23456, electronAPI: {} });

        await httpRequest('POST', '/api/settings/client');

        expect(fetchSpy).toHaveBeenCalledWith('http://127.0.0.1:23456/api/settings/client', {
          method: 'POST',
          headers: {},
          body: undefined,
        });
      });

      it('preserves a rejected remote CSRF response for the caller', async () => {
        fetchSpy.mockResolvedValueOnce(
          Response.json(
            { success: false, error: 'CSRF token validation failed', code: 'CSRF_INVALID' },
            { status: 403 }
          )
        );

        await expect(httpRequest('PUT', '/api/settings/client', { 'theme.activeId': 'dark' })).rejects.toMatchObject({
          name: 'BackendHttpError',
          status: 403,
          code: 'CSRF_INVALID',
          backendMessage: 'CSRF token validation failed',
        });
      });
    });
  });

  describe('httpPut', () => {
    it('sends PUT request with body', async () => {
      const fetchSpy = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ data: { updated: true } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
      vi.stubGlobal('fetch', fetchSpy);
      vi.spyOn(console, 'debug').mockImplementation(() => {});

      await httpPut<{ updated: boolean }, { id: string }>('/api/items/:id').invoke({ id: '123' });

      expect(fetchSpy.mock.calls[0][1]?.method).toBe('PUT');
    });
  });

  describe('httpPatch', () => {
    it('sends PATCH request with body', async () => {
      const fetchSpy = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ data: { patched: true } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
      vi.stubGlobal('fetch', fetchSpy);
      vi.spyOn(console, 'debug').mockImplementation(() => {});

      await httpPatch('/api/items').invoke({ id: '123' });

      expect(fetchSpy.mock.calls[0][1]?.method).toBe('PATCH');
    });
  });

  describe('httpDelete', () => {
    it('sends DELETE request with no body', async () => {
      const fetchSpy = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ data: { deleted: true } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
      vi.stubGlobal('fetch', fetchSpy);
      vi.spyOn(console, 'debug').mockImplementation(() => {});

      await httpDelete('/api/items/123').invoke();

      expect(fetchSpy.mock.calls[0][1]?.method).toBe('DELETE');
      expect(fetchSpy.mock.calls[0][1]?.body).toBeUndefined();
    });
  });
});
