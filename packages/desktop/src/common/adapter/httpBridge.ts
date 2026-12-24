/**
 * HTTP/WS bridge factory — drop-in replacement for bridge.buildProvider / bridge.buildEmitter
 * that routes calls to aioncore via REST API and WebSocket.
 *
 * Exported helpers produce objects with the same shape as the local IPC bridge,
 * so existing renderer code works without changes.
 */

// ---------------------------------------------------------------------------
// Base URL
// ---------------------------------------------------------------------------

declare global {
  interface Window {
    __backendPort?: number;
  }
}

/**
 * Resolve the backend port, honoring both renderer and main-process contexts.
 *
 * - Renderer (Electron): the preload bridge writes `window.__backendPort` before
 *   the first HTTP call, so reading from window is authoritative.
 * - Renderer (WebUI browser): no preload, so `window.__backendPort` is missing.
 *   Requests must go to the same origin that served the page; web-host's
 *   static-server reverse-proxies `/api/*` and upgrades `/ws` to the backend
 *   port. See getBaseUrl / getWsUrl below for the WebUI branch.
 * - Main process: `window` is undefined. `src/index.ts` writes the port to
 *   `globalThis.__backendPort` immediately after `backendManager.start()`
 *   resolves, so any main-process ipcBridge caller (e.g. the one-shot
 *   assistant migration hook) hits the correct port.
 * - Fallback `13400` only applies when neither is initialized — the request
 *   will still fail cleanly with ECONNREFUSED rather than masking the bug.
 */
function getBackendPort(): number {
  if (typeof window !== 'undefined' && (window as Window).__backendPort) {
    return (window as Window).__backendPort as number;
  }
  const g = globalThis as typeof globalThis & { __backendPort?: number };
  return g.__backendPort ?? 13400;
}

/**
 * WebUI (browser) mode: no Electron preload, so `window.__backendPort` is not
 * injected. Use same-origin URLs; web-host's static-server handles the reverse
 * proxy / WS upgrade to the backend.
 */
function isWebUiBrowserMode(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined' && !(window as Window).__backendPort;
}

export function getBaseUrl(): string {
  if (isWebUiBrowserMode()) {
    // Same-origin: calls like fetch(`${baseUrl}/api/foo`) resolve to `/api/foo`
    // on whatever host the page was served from.
    return '';
  }
  return `http://127.0.0.1:${getBackendPort()}`;
}

function getWsUrl(): string {
  if (isWebUiBrowserMode()) {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/ws`;
  }
  return `ws://127.0.0.1:${getBackendPort()}/ws`;
}

// ---------------------------------------------------------------------------
// Structured backend error
// ---------------------------------------------------------------------------

/**
 * Error thrown by `httpRequest` when the backend returns a non-2xx response.
 * Carries the structured error envelope (`success: false, error, code`) so
 * callers can branch on `code` without parsing the stringified message.
 *
 * @example
 *   try { await ipcBridge.conversation.sendMessage.invoke(...); }
 *   catch (e) {
 *     if (isBackendHttpError(e) && e.code === 'CONVERSATION_ARCHIVED') { ... }
 *   }
 */
export class BackendHttpError extends Error {
  readonly status: number;
  /** Machine-readable error code from the backend `ErrorResponse.code`, or `''` when parse failed. */
  readonly code: string;
  /** Backend-provided human message from `ErrorResponse.error`, or the raw body when parse failed. */
  readonly backendMessage: string;
  /** Structured backend metadata from `ErrorResponse.details`, when present. */
  readonly details: unknown;
  /** Raw parsed body (object on JSON response, string on text/non-JSON). */
  readonly body: unknown;

  constructor(params: { method: string; path: string; status: number; body: unknown }) {
    const { method, path, status, body } = params;
    let code = '';
    let backendMessage = '';
    let details: unknown;
    if (body && typeof body === 'object') {
      const b = body as { code?: unknown; error?: unknown; details?: unknown };
      if (typeof b.code === 'string') code = b.code;
      if (typeof b.error === 'string') backendMessage = b.error;
      details = b.details;
    } else if (typeof body === 'string') {
      backendMessage = body;
    }
    super(`Backend ${method} ${path} failed (${status}): ${JSON.stringify(body)}`);
    this.name = 'BackendHttpError';
    this.status = status;
    this.code = code;
    this.backendMessage = backendMessage;
    this.details = details;
    this.body = body;
  }
}

export function isBackendHttpError(error: unknown): error is BackendHttpError {
  // Prefer instanceof — fast path in production/bundled contexts.
  if (error instanceof BackendHttpError) return true;
  // Fallback: vite-dev HMR can split the module across chunks, breaking
  // instanceof. Detect by duck-typing on the shape produced by our
  // constructor.
  if (
    error &&
    typeof error === 'object' &&
    'name' in error &&
    (error as { name: unknown }).name === 'BackendHttpError' &&
    'status' in error &&
    typeof (error as { status: unknown }).status === 'number' &&
    'code' in error &&
    typeof (error as { code: unknown }).code === 'string'
  ) {
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// HTTP request helper
// ---------------------------------------------------------------------------

/**
 * Per-request overrides for `httpRequest`.
 *
 * `silentStatuses` lets known-soft failures (e.g. a runtime-scoped lookup
 * returning 404 before the agent has attached) skip the noisy `console.error`
 * and the Sentry breadcrumb that comes with it. The error is still thrown so
 * the caller's existing try/catch keeps working.
 */
export type HttpRequestOptions = {
  silentStatuses?: number[];
  /** Extra request headers merged on top of the default `Content-Type`. */
  headers?: Record<string, string>;
};

let mainProcessHttpFetch: ((url: string, init?: RequestInit) => Promise<Response>) | undefined;

/** Use the desktop identity transport for main-process requests without exposing its credentials. */
export function setMainProcessHttpFetch(fetchBackend?: (url: string, init?: RequestInit) => Promise<Response>): void {
  mainProcessHttpFetch = fetchBackend;
}

/** Read the gateway's session-bound CSRF token in a remote browser. */
export function getRemoteCsrfToken(): string | undefined {
  if (typeof document === 'undefined' || typeof document.cookie !== 'string') return undefined;
  const name =
    typeof window !== 'undefined' && window.location?.protocol === 'https:'
      ? '__Host-hqbuddy-webui-csrf='
      : 'hqbuddy-webui-csrf=';
  const matches = document.cookie
    .split(';')
    .map((cookie) => cookie.trim())
    .filter((cookie) => cookie.startsWith(name));
  return matches.length === 1 ? matches[0].slice(name.length) : undefined;
}

const SENSITIVE_LOG_KEY_PATTERN =
  /credentials|api[_-]?key|authorization|auth[_-]?token|access[_-]?token|refresh[_-]?token|secret/i;

function redactForLog(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactForLog(item, depth + 1));
  }

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
      key,
      SENSITIVE_LOG_KEY_PATTERN.test(key) ? '[REDACTED]' : redactForLog(entry, depth + 1),
    ])
  );
}

export async function httpRequest<T>(
  method: string,
  path: string,
  body?: unknown,
  options?: HttpRequestOptions
): Promise<T> {
  const url = `${getBaseUrl()}${path}`;
  const headers: Record<string, string> = {};

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (options?.headers) {
    Object.assign(headers, options.headers);
  }

  if (
    isWebUiBrowserMode() &&
    typeof window.location?.origin === 'string' &&
    new URL(url, window.location.origin).origin === window.location.origin &&
    !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase())
  ) {
    const csrfToken = getRemoteCsrfToken();
    if (csrfToken) headers['x-csrf-token'] = csrfToken;
  }

  console.debug(
    `[httpBridge] ${method} ${path}`,
    body !== undefined ? JSON.stringify(redactForLog(body)).slice(0, 500) : '(no body)'
  );

  // Renderer requests use Electron's session interceptor; Node fetch does not.
  const fetchBackend = (typeof window === 'undefined' && mainProcessHttpFetch) || fetch;
  const response = await fetchBackend(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (!response.ok) {
    // Response body can only be consumed once — read as text, then try JSON
    const rawText = await response.text().catch(() => '');
    let errorBody: unknown;
    try {
      errorBody = JSON.parse(rawText);
    } catch {
      errorBody = rawText;
    }
    if (options?.silentStatuses?.includes(response.status)) {
      console.debug(`[httpBridge] ${method} ${path} → ${response.status} (silenced)`, errorBody);
    } else {
      console.error(`[httpBridge] ${method} ${path} → ${response.status}`, errorBody);
    }
    throw new BackendHttpError({ method, path, status: response.status, body: errorBody });
  }

  console.debug(`[httpBridge] ${method} ${path} → ${response.status} OK`);

  const contentType = response.headers.get('Content-Type');
  if (!contentType?.includes('application/json')) {
    return undefined as T;
  }

  const json = await response.json();
  // Backend wraps in { success, data, ... } — unwrap when present
  if (json && typeof json === 'object' && 'data' in json) {
    return json.data as T;
  }
  return json as T;
}

// ---------------------------------------------------------------------------
// Provider factories (same shape as bridge.buildProvider)
// ---------------------------------------------------------------------------

type ProviderLike<Data, Params> = {
  provider: (handler: (params: Params) => Promise<Data>) => void;
  invoke: Params extends undefined ? () => Promise<Data> : (params: Params) => Promise<Data>;
};

export function withResponseMap<Raw, Mapped, Params>(
  inner: ProviderLike<Raw, Params>,
  map: (data: Raw) => Mapped
): ProviderLike<Mapped, Params> {
  return {
    provider: () => {},
    invoke: (async (params?: Params) => {
      const raw = await (inner.invoke as (p?: Params) => Promise<Raw>)(params);
      return map(raw);
    }) as ProviderLike<Mapped, Params>['invoke'],
  };
}

export function httpGet<Data, Params = undefined>(
  path: string | ((params: Params) => string),
  options?: HttpRequestOptions
): ProviderLike<Data, Params> {
  return {
    provider: () => {},
    invoke: (async (params?: Params) => {
      const resolvedPath = typeof path === 'function' ? path(params!) : path;
      return httpRequest<Data>('GET', resolvedPath, undefined, options);
    }) as ProviderLike<Data, Params>['invoke'],
  };
}

export function httpPost<Data, Params = undefined>(
  path: string | ((params: Params) => string),
  mapBody?: (params: Params) => unknown
): ProviderLike<Data, Params> {
  return {
    provider: () => {},
    invoke: (async (params?: Params) => {
      const resolvedPath = typeof path === 'function' ? path(params!) : path;
      const body = mapBody ? mapBody(params!) : params;
      return httpRequest<Data>('POST', resolvedPath, body);
    }) as ProviderLike<Data, Params>['invoke'],
  };
}

export function httpPut<Data, Params = undefined>(
  path: string | ((params: Params) => string),
  mapBody?: (params: Params) => unknown,
  mapHeaders?: (params: Params) => Record<string, string> | undefined
): ProviderLike<Data, Params> {
  return {
    provider: () => {},
    invoke: (async (params?: Params) => {
      const resolvedPath = typeof path === 'function' ? path(params!) : path;
      const body = mapBody ? mapBody(params!) : params;
      const headers = mapHeaders ? mapHeaders(params!) : undefined;
      return httpRequest<Data>('PUT', resolvedPath, body, headers ? { headers } : undefined);
    }) as ProviderLike<Data, Params>['invoke'],
  };
}

export function httpPatch<Data, Params = undefined>(
  path: string | ((params: Params) => string),
  mapBody?: (params: Params) => unknown
): ProviderLike<Data, Params> {
  return {
    provider: () => {},
    invoke: (async (params?: Params) => {
      const resolvedPath = typeof path === 'function' ? path(params!) : path;
      const body = mapBody ? mapBody(params!) : params;
      return httpRequest<Data>('PATCH', resolvedPath, body);
    }) as ProviderLike<Data, Params>['invoke'],
  };
}

export function httpDelete<Data, Params = undefined>(
  path: string | ((params: Params) => string)
): ProviderLike<Data, Params> {
  return {
    provider: () => {},
    invoke: (async (params?: Params) => {
      const resolvedPath = typeof path === 'function' ? path(params!) : path;
      return httpRequest<Data>('DELETE', resolvedPath);
    }) as ProviderLike<Data, Params>['invoke'],
  };
}

/**
 * Stub provider for features not yet implemented in the backend.
 * Returns a sensible default value and logs a warning.
 */
export function stubProvider<Data, Params = undefined>(name: string, defaultValue: Data): ProviderLike<Data, Params> {
  return {
    provider: () => {},
    invoke: (async (_params?: Params) => {
      console.warn(`[httpBridge] stub: ${name} not yet implemented in backend`);
      return defaultValue;
    }) as ProviderLike<Data, Params>['invoke'],
  };
}

// ---------------------------------------------------------------------------
// WebSocket singleton
// ---------------------------------------------------------------------------

type WsCallback = (data: unknown) => void;
const REALTIME_RECONNECTED_EVENT = 'realtime.reconnected';
const REALTIME_RECOVERY_EVENT = 'realtime.recovery';
const FOREGROUND_RECOVERY_WINDOW_MS = 1000;
const wsListeners = new Map<string, Set<WsCallback>>();
let ws: WebSocket | null = null;
let wsReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let wsReconnectAttempt = 0;
let wsHasOpened = false;
let wsRecoverOnOpen = false;
let wsLastForegroundRecoveryAt: number | undefined;
let disposeWsForegroundListeners: (() => void) | null = null;

function dispatchWsEvent(eventName: string, payload: unknown): void {
  const handlers = wsListeners.get(eventName);
  if (!handlers) return;
  for (const handler of handlers) {
    try {
      handler(payload);
    } catch {
      /* never crash listener */
    }
  }
}

function recoverWsFromForeground(event: Event): void {
  // The initial pageshow is not a resume and must not abort a fresh handshake.
  if (event.type === 'pageshow' && !(event as PageTransitionEvent).persisted) return;
  if (document.visibilityState === 'hidden' || wsListeners.size === 0) return;
  const timestamp = Date.now();
  const coalesced =
    wsLastForegroundRecoveryAt !== undefined && timestamp - wsLastForegroundRecoveryAt < FOREGROUND_RECOVERY_WINDOW_MS;
  if (coalesced && ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }
  if (wsReconnectTimer !== null) {
    clearTimeout(wsReconnectTimer);
    wsReconnectTimer = null;
  }
  wsReconnectAttempt = 0;
  wsRecoverOnOpen = true;
  // A suspended browser can retain OPEN/CONNECTING after the peer is gone.
  // Detach first so late events from that socket cannot affect its replacement.
  const previous = ws;
  ws = null;
  if (previous && (previous.readyState === WebSocket.OPEN || previous.readyState === WebSocket.CONNECTING)) {
    previous.close();
  }
  ensureWs();
  if (!coalesced) {
    wsLastForegroundRecoveryAt = timestamp;
    dispatchWsEvent(REALTIME_RECOVERY_EVENT, { timestamp });
  }
}

function listenForWsForegroundRecovery(): void {
  if (
    disposeWsForegroundListeners ||
    getBaseUrl() !== '' ||
    typeof document.addEventListener !== 'function' ||
    typeof window.addEventListener !== 'function'
  ) {
    return;
  }
  const foregroundDocument = document;
  const foregroundWindow = window;
  foregroundDocument.addEventListener('visibilitychange', recoverWsFromForeground);
  foregroundWindow.addEventListener('pageshow', recoverWsFromForeground);
  foregroundWindow.addEventListener('online', recoverWsFromForeground);
  disposeWsForegroundListeners = () => {
    foregroundDocument.removeEventListener('visibilitychange', recoverWsFromForeground);
    foregroundWindow.removeEventListener('pageshow', recoverWsFromForeground);
    foregroundWindow.removeEventListener('online', recoverWsFromForeground);
  };
}

function disposeWs(): void {
  if (wsReconnectTimer !== null) {
    clearTimeout(wsReconnectTimer);
    wsReconnectTimer = null;
  }
  disposeWsForegroundListeners?.();
  disposeWsForegroundListeners = null;
  const previous = ws;
  ws = null;
  previous?.close();
  wsReconnectAttempt = 0;
  wsHasOpened = false;
  wsRecoverOnOpen = false;
  wsLastForegroundRecoveryAt = undefined;
}

function ensureWs(): void {
  if (typeof window === 'undefined') {
    console.debug('[ensureWs] skipped: no window');
    return;
  }
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    console.debug('[ensureWs] skipped: already open/connecting, readyState=', ws.readyState);
    return;
  }

  const url = getWsUrl();
  console.debug('[ensureWs] connecting to', url);
  try {
    ws = new WebSocket(url);
  } catch (e) {
    console.error('[ensureWs] WebSocket constructor threw:', e);
    scheduleWsReconnect();
    return;
  }

  const current = ws;

  current.addEventListener('open', () => {
    if (ws !== current) return;
    console.debug('[ensureWs] CONNECTED');
    const isReconnect = wsHasOpened;
    const needsRecovery = isReconnect || wsRecoverOnOpen;
    wsHasOpened = true;
    wsRecoverOnOpen = false;
    wsReconnectAttempt = 0;
    if (wsReconnectTimer !== null) {
      clearTimeout(wsReconnectTimer);
      wsReconnectTimer = null;
    }
    if (needsRecovery) {
      const recovery = { timestamp: Date.now() };
      if (isReconnect) dispatchWsEvent(REALTIME_RECONNECTED_EVENT, recovery);
      dispatchWsEvent(REALTIME_RECOVERY_EVENT, recovery);
    }
  });

  current.addEventListener('close', (e) => {
    if (ws !== current) return;
    console.debug('[ensureWs] CLOSED code=' + e.code + ' reason=' + e.reason);
    ws = null;
    scheduleWsReconnect();
  });

  current.addEventListener('error', (e) => {
    if (ws !== current) return;
    console.error('[ensureWs] ERROR', e);
    current.close();
  });

  current.addEventListener('message', (event: MessageEvent) => {
    if (ws !== current) return;
    try {
      const msg = JSON.parse(event.data as string) as {
        name?: string;
        event?: string;
        data?: unknown;
        payload?: unknown;
      };
      const eventName = msg.name ?? msg.event;
      const payload = msg.data ?? msg.payload;
      if (eventName === 'ping') {
        if (current.readyState === WebSocket.OPEN) {
          current.send(JSON.stringify({ name: 'pong', data: { timestamp: Date.now() } }));
        }
        return;
      }
      console.debug('[WS:msg]', eventName, JSON.stringify(payload)?.slice(0, 200));
      if (eventName) {
        dispatchWsEvent(eventName, payload);
      }
      if (eventName === 'realtime.error' && payload && typeof payload === 'object') {
        const error = payload as { code?: unknown; recoverable?: unknown };
        // Auth errors retain the existing browser login handling. A heartbeat
        // timeout also says recoverable:false, but only needs a new transport.
        if (
          error.recoverable === false &&
          error.code !== 'REALTIME_AUTH_MISSING' &&
          error.code !== 'REALTIME_AUTH_EXPIRED'
        ) {
          current.close();
        }
      }
    } catch {
      // ignore non-JSON
    }
  });
}

function scheduleWsReconnect(): void {
  if (wsReconnectTimer !== null || wsListeners.size === 0) return;
  const delay = Math.min(1000 * Math.pow(2, wsReconnectAttempt), 30000);
  wsReconnectAttempt++;
  wsReconnectTimer = setTimeout(() => {
    wsReconnectTimer = null;
    ensureWs();
  }, delay);
}

/**
 * Send an outbound frame over the shared WS singleton, wrapped in the realtime
 * envelope `{ name, data }` (backend routes by `name`; the fs monitor uses
 * `name === "fs"`, see stage-1 protocol.md v3).
 *
 * Ordered-stream semantics: if the socket is not OPEN the frame is dropped.
 * The caller re-declares full state on reconnect, so a dropped outbound never
 * leaves an undetectable gap. Returns `true` when the frame was handed to the
 * socket.
 */
export function wsSend(name: string, data: unknown): boolean {
  ensureWs();
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    return false;
  }
  try {
    ws.send(JSON.stringify({ name, data }));
    return true;
  } catch (e) {
    console.error('[wsSend] send failed:', e);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Emitter factory (same shape as bridge.buildEmitter)
// ---------------------------------------------------------------------------

type EmitterLike<Params> = {
  on: (callback: Params extends undefined ? () => void : (params: Params) => void) => () => void;
  emit: Params extends undefined ? () => void : (params: Params) => void;
};

export function wsEmitter<Params = undefined>(eventName: string): EmitterLike<Params> {
  return {
    on: (callback: (params: Params) => void) => {
      if (!wsListeners.has(eventName)) {
        wsListeners.set(eventName, new Set());
      }
      const cb = callback as WsCallback;
      wsListeners.get(eventName)!.add(cb);
      listenForWsForegroundRecovery();
      ensureWs();
      let subscribed = true;
      return () => {
        if (!subscribed) return;
        subscribed = false;
        const handlers = wsListeners.get(eventName);
        handlers?.delete(cb);
        if (handlers?.size === 0) wsListeners.delete(eventName);
        if (wsListeners.size === 0) disposeWs();
      };
    },
    emit: (() => {}) as EmitterLike<Params>['emit'],
  };
}

export function wsMappedEmitter<Params = undefined>(
  eventName: string,
  transform: (raw: unknown) => Params
): EmitterLike<Params> {
  const inner = wsEmitter<unknown>(eventName);
  return {
    on: (callback: (params: Params) => void) => {
      return inner.on((raw) => {
        callback(transform(raw));
      });
    },
    emit: (() => {}) as EmitterLike<Params>['emit'],
  };
}

/**
 * Stub emitter for events not yet implemented in the backend.
 */
export function stubEmitter<Params = undefined>(_name: string): EmitterLike<Params> {
  return {
    on: () => () => {},
    emit: (() => {}) as EmitterLike<Params>['emit'],
  };
}
