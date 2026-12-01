import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';

export type RemoteIdentity = { id: string; username: string; email?: string };

export type RemoteBackendSession = { identity: RemoteIdentity; headers: Record<string, string> };

export type RemoteDesktopOperation =
  | 'account'
  | 'browser-mcp'
  | 'model-catalog'
  | 'runtime-model-choices'
  | 'model-pricing'
  | 'environment-status'
  | 'quota-summary';

export type RemoteAuthControllerOptions = {
  getIdentity: () => Promise<RemoteIdentity | null>;
  createBackendSession: (identity: RemoteIdentity) => Promise<RemoteBackendSession>;
  getDesktopInfo?: (operation: RemoteDesktopOperation, query: URLSearchParams) => Promise<unknown>;
};

export type AuthorizedRemoteRequest = { headers: Record<string, string>; sessionId: string };

type PairingCode = { hash: Buffer; identityId: string; identityVersion: number; expiresAt: number };
type RemoteSession = {
  id: string;
  cookieHash: string;
  csrfHash: Buffer;
  identity: RemoteIdentity;
  headers: Record<string, string>;
  createdAt: number;
  lastSeenAt: number;
  sockets: Set<Socket>;
};

const SESSION_COOKIE = 'hqbuddy-webui-session';
const CSRF_COOKIE = 'hqbuddy-webui-csrf';
const PAIRING_LIFETIME_MS = 3 * 60 * 1000;
const PRE_SESSION_CSRF_LIFETIME_MS = 5 * 60 * 1000;
const IDLE_LIFETIME_MS = 30 * 60 * 1000;
const ABSOLUTE_LIFETIME_MS = 8 * 60 * 60 * 1000;
const MAX_SESSIONS = 32;
const MAX_PENDING_CSRF = 256;
const MAX_PAIRING_FAILURES = 5;
const PAIRING_RATE_WINDOW_MS = 60 * 1000;
const MAX_PAIRING_BODY_BYTES = 1024;
const MAX_DESKTOP_QUERY_BYTES = 8192;
const DESKTOP_OPERATIONS = new Set<RemoteDesktopOperation>([
  'account',
  'browser-mcp',
  'model-catalog',
  'runtime-model-choices',
  'model-pricing',
  'environment-status',
  'quota-summary',
]);

/**
 * Keeps remote browser credentials separate from desktop/Core credentials.
 * The host exposes this controller through its HTTP listener.
 */
export class RemoteAuthController {
  private readonly sessions = new Map<string, RemoteSession>();
  private readonly sessionsById = new Map<string, RemoteSession>();
  private readonly pendingCsrf = new Map<string, number>();
  private pairingCode: PairingCode | null = null;
  private identityId: string | null = null;
  private identityVersion = 0;
  private stopped = false;
  private sweeping = false;
  private failedPairings = 0;
  private pairingWindowStartedAt = Date.now();
  private readonly sweepTimer: ReturnType<typeof setInterval>;

  constructor(private readonly options: RemoteAuthControllerOptions) {
    this.sweepTimer = setInterval(() => void this.sweep(), 5000);
    this.sweepTimer.unref();
  }

  /** Rotate the desktop-visible, single-use six-digit pairing code. */
  async createPairingCode(): Promise<{ code: string; expires_at_ms: number }> {
    const identity = await this.refreshIdentity();
    if (!identity) throw new Error('A signed-in desktop identity is required for remote pairing');
    let code: string;
    do {
      code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    } while (this.pairingCode && timingSafeEqual(this.hash(code), this.pairingCode.hash));
    const expiresAt = Date.now() + PAIRING_LIFETIME_MS;
    this.pairingCode = {
      hash: this.hash(code),
      identityId: identity.id,
      identityVersion: this.identityVersion,
      expiresAt,
    };
    console.info('[RemoteWebUI] pairing code rotated');
    return { code, expires_at_ms: expiresAt };
  }

  /** Handle remote authentication routes before the Core proxy runs. */
  async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const path = this.requestPath(req);
    if (!path) {
      this.respond(res, 400, { success: false, code: 'INVALID_REQUEST' });
      return true;
    }
    if (path === '/api/remote' || path.startsWith('/api/remote/')) {
      await this.readDesktopInfo(req, res, path);
      return true;
    }
    const isStatus = path === '/api/auth/status';
    const isUser = path === '/api/auth/user';
    const isPair = path === '/api/webui/pair';
    const isLogout = path === '/logout';
    if (!isStatus && !isUser && !isPair && !isLogout) {
      if (!this.isBlockedPath(path)) return false;
      this.respond(res, 403, { success: false, code: 'REMOTE_OPERATION_FORBIDDEN' });
      return true;
    }
    if (this.stopped) {
      this.respond(res, 503, { success: false, code: 'REMOTE_WEBUI_STOPPED' });
      return true;
    }
    const expectedMethod = isStatus || isUser ? 'GET' : 'POST';
    if (req.method !== expectedMethod) {
      res.setHeader('Allow', expectedMethod);
      this.respond(res, 405, { success: false, code: 'METHOD_NOT_ALLOWED' });
      return true;
    }

    const identity = await this.refreshIdentity();
    const session = this.findSession(req, identity);
    if (isStatus) {
      if (!session) this.ensurePreSessionCsrf(req, res);
      this.respond(res, 200, {
        success: true,
        remote_pairing: true,
        needs_setup: false,
        is_authenticated: session !== null,
      });
      return true;
    }
    if (isUser) {
      if (!session) {
        this.respond(res, 401, { success: false, code: 'REMOTE_AUTH_REQUIRED' });
      } else {
        session.lastSeenAt = Date.now();
        this.respond(res, 200, { success: true, user: { ...session.identity } });
      }
      return true;
    }
    if (!this.hasSameOrigin(req) || !(session ? this.hasSessionCsrf(req, session) : this.hasPreSessionCsrf(req))) {
      console.warn('[RemoteWebUI] authentication request rejected', { reason: 'csrf_invalid' });
      this.respond(res, 403, { success: false, code: 'CSRF_INVALID' });
      return true;
    }
    if (isLogout) {
      if (!session) {
        this.respond(res, 401, { success: false, code: 'REMOTE_AUTH_REQUIRED' });
        return true;
      }
      this.revokeSession(session, 'logout', req.socket);
      res.setHeader('Set-Cookie', [this.cookie(SESSION_COOKIE, '', true, 0), this.cookie(CSRF_COOKIE, '', false, 0)]);
      res.once('finish', () => req.socket.destroy());
      this.respond(res, 200, { success: true });
      return true;
    }

    await this.pair(req, res, identity, session);
    return true;
  }

  /** Authorize a proxied HTTP/WS request and return server-owned Core headers. */
  async authorizeRequest(req: IncomingMessage): Promise<AuthorizedRemoteRequest | null> {
    if (this.stopped) return null;
    const path = this.requestPath(req);
    if (!path || this.isBlockedPath(path)) return null;
    const identity = await this.refreshIdentity();
    const session = this.findSession(req, identity);
    if (!session) return null;
    const isUpgrade = req.headers.upgrade?.toLowerCase() === 'websocket';
    const isUnsafeMethod = !['GET', 'HEAD', 'OPTIONS'].includes(req.method ?? '');
    if ((isUpgrade || isUnsafeMethod) && !this.hasSameOrigin(req)) return null;
    if (req.headers.origin && !this.hasSameOrigin(req)) return null;
    if (isUnsafeMethod && !this.hasSessionCsrf(req, session)) return null;
    session.lastSeenAt = Date.now();
    return { headers: { ...session.headers }, sessionId: session.id };
  }

  /** Associate a live HTTP/WS socket with its revocable browser session. */
  trackSocket(sessionId: string, socket: Socket): void {
    const session = this.sessionsById.get(sessionId);
    if (!session || this.isExpired(session)) {
      if (session) this.revokeSession(session, 'expired');
      socket.destroy();
      return;
    }
    if (session.sockets.has(socket)) return;
    session.sockets.add(socket);
    socket.once('close', () => session.sockets.delete(socket));
  }

  /** Revoke every remote session and close live connections. */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    clearInterval(this.sweepTimer);
    this.pairingCode = null;
    this.pendingCsrf.clear();
    this.revokeAll('stopped');
  }

  private async readDesktopInfo(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    if (this.stopped) {
      this.respond(res, 503, { success: false, code: 'REMOTE_WEBUI_STOPPED' });
      return;
    }
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      this.respond(res, 405, { success: false, code: 'METHOD_NOT_ALLOWED' });
      return;
    }
    const operation = path.slice('/api/remote/'.length) as RemoteDesktopOperation;
    if (!DESKTOP_OPERATIONS.has(operation)) {
      this.respond(res, 404, { success: false, code: 'REMOTE_OPERATION_NOT_FOUND' });
      return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (Buffer.byteLength(url.search.slice(1), 'utf8') > MAX_DESKTOP_QUERY_BYTES) {
      this.respond(res, 414, { success: false, code: 'REMOTE_QUERY_TOO_LARGE' });
      return;
    }
    if (req.headers.origin && !this.hasSameOrigin(req)) {
      this.respond(res, 403, { success: false, code: 'CSRF_INVALID' });
      return;
    }
    const identity = await this.refreshIdentity();
    const session = this.findSession(req, identity);
    if (!session) {
      this.respond(res, 401, { success: false, code: 'REMOTE_AUTH_REQUIRED' });
      return;
    }
    if (!this.options.getDesktopInfo) {
      this.respond(res, 503, { success: false, code: 'REMOTE_DESKTOP_INFO_UNAVAILABLE' });
      return;
    }
    const identityVersion = this.identityVersion;
    let data: unknown;
    try {
      data = await this.options.getDesktopInfo(operation, url.searchParams);
    } catch {
      console.warn('[RemoteWebUI] desktop read failed', { operation });
      this.respond(res, 502, { success: false, code: 'REMOTE_DESKTOP_INFO_UNAVAILABLE' });
      return;
    }
    const currentIdentity = await this.refreshIdentity();
    if (
      this.identityVersion !== identityVersion ||
      this.sessionsById.get(session.id) !== session ||
      this.findSession(req, currentIdentity) !== session
    ) {
      this.respond(res, 401, { success: false, code: 'REMOTE_AUTH_REQUIRED' });
      return;
    }
    session.lastSeenAt = Date.now();
    this.respond(res, 200, { success: true, data });
  }

  private async pair(
    req: IncomingMessage,
    res: ServerResponse,
    identity: RemoteIdentity | null,
    previousSession: RemoteSession | null
  ): Promise<void> {
    if (this.rejectRateLimitedPairing(res)) return;
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      this.respond(res, 415, { success: false, code: 'JSON_REQUIRED' });
      return;
    }
    let code: string | null;
    try {
      code = await this.readPairingCode(req);
    } catch {
      this.respond(res, 400, { success: false, code: 'INVALID_REQUEST' });
      return;
    }
    // Recheck after reading the body so concurrent guesses share the same limit.
    if (this.rejectRateLimitedPairing(res)) return;
    const pairingCode = this.pairingCode;
    if (
      !identity ||
      !pairingCode ||
      pairingCode.identityId !== identity.id ||
      pairingCode.expiresAt <= Date.now() ||
      !code ||
      !timingSafeEqual(this.hash(code), pairingCode.hash)
    ) {
      this.failedPairings++;
      console.warn('[RemoteWebUI] pairing rejected', { reason: 'invalid_or_expired_code' });
      this.respond(res, 401, { success: false, code: 'PAIRING_INVALID' });
      return;
    }
    // Consume before awaiting Core so concurrent requests cannot replay a code.
    this.pairingCode = null;
    const preSessionCsrf = this.readCookie(req, CSRF_COOKIE);
    if (preSessionCsrf) this.pendingCsrf.delete(this.hash(preSessionCsrf).toString('hex'));
    let backend: RemoteBackendSession;
    try {
      backend = await this.options.createBackendSession({ ...identity });
      const currentIdentity = await this.refreshIdentity();
      if (
        !currentIdentity ||
        currentIdentity.id !== identity.id ||
        backend.identity.id !== identity.id ||
        pairingCode.identityVersion !== this.identityVersion
      ) {
        throw new Error('Remote identity changed during pairing');
      }
    } catch {
      console.warn('[RemoteWebUI] pairing rejected', { reason: 'identity_unavailable' });
      this.respond(res, 503, { success: false, code: 'REMOTE_IDENTITY_UNAVAILABLE' });
      return;
    }
    if (previousSession) this.revokeSession(previousSession, 'repaired', req.socket);
    if (this.sessions.size >= MAX_SESSIONS) {
      const oldest = this.sessions.values().next().value;
      if (oldest) this.revokeSession(oldest, 'session_limit');
    }
    const sessionToken = randomBytes(32).toString('base64url');
    const csrf = randomBytes(32).toString('base64url');
    const now = Date.now();
    const session: RemoteSession = {
      id: randomUUID(),
      cookieHash: this.hash(sessionToken).toString('hex'),
      csrfHash: this.hash(csrf),
      identity: { ...backend.identity },
      headers: { ...backend.headers },
      createdAt: now,
      lastSeenAt: now,
      sockets: new Set(),
    };
    this.sessions.set(session.cookieHash, session);
    this.sessionsById.set(session.id, session);
    res.setHeader('Set-Cookie', [
      this.cookie(SESSION_COOKIE, sessionToken, true, ABSOLUTE_LIFETIME_MS / 1000),
      this.cookie(CSRF_COOKIE, csrf, false, ABSOLUTE_LIFETIME_MS / 1000),
    ]);
    console.info('[RemoteWebUI] session created', { sessionId: session.id });
    this.respond(res, 200, { success: true, user: { ...session.identity } });
  }

  private rejectRateLimitedPairing(res: ServerResponse): boolean {
    if (Date.now() - this.pairingWindowStartedAt >= PAIRING_RATE_WINDOW_MS) {
      this.pairingWindowStartedAt = Date.now();
      this.failedPairings = 0;
    }
    if (this.failedPairings < MAX_PAIRING_FAILURES) return false;
    const retryAfter = Math.max(
      1,
      Math.ceil((this.pairingWindowStartedAt + PAIRING_RATE_WINDOW_MS - Date.now()) / 1000)
    );
    res.setHeader('Retry-After', String(retryAfter));
    this.respond(res, 429, { success: false, code: 'PAIRING_RATE_LIMITED' });
    return true;
  }

  private readPairingCode(req: IncomingMessage): Promise<string | null> {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks: Buffer[] = [];
      const timeout = setTimeout(() => fail(), 10_000);
      timeout.unref();
      const cleanup = (): void => {
        clearTimeout(timeout);
        req.off('data', onData);
        req.off('end', onEnd);
        req.off('error', fail);
        req.off('aborted', fail);
      };
      const fail = (): void => {
        cleanup();
        req.resume();
        reject(new Error('Invalid pairing request'));
      };
      const onData = (chunk: Buffer | string): void => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buffer.length;
        if (size > MAX_PAIRING_BODY_BYTES) {
          fail();
          return;
        }
        chunks.push(buffer);
      };
      const onEnd = (): void => {
        cleanup();
        try {
          const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const code = value && typeof value === 'object' && 'code' in value ? value.code : null;
          resolve(typeof code === 'string' && /^[0-9]{6}$/.test(code.trim()) ? code.trim() : null);
        } catch {
          reject(new Error('Invalid pairing request'));
        }
      };
      req.on('data', onData);
      req.once('end', onEnd);
      req.once('error', fail);
      req.once('aborted', fail);
    });
  }

  private async refreshIdentity(): Promise<RemoteIdentity | null> {
    if (this.stopped) return null;
    let identity: RemoteIdentity | null;
    try {
      identity = await this.options.getIdentity();
    } catch {
      identity = null;
    }
    if (this.stopped) return null;
    if (identity?.id !== this.identityId) {
      this.revokeAll('identity_changed');
      this.pairingCode = null;
      this.pendingCsrf.clear();
      this.identityId = identity?.id ?? null;
      this.identityVersion++;
    }
    return identity;
  }

  private async sweep(): Promise<void> {
    if (this.stopped || this.sweeping) return;
    this.sweeping = true;
    try {
      await this.refreshIdentity();
      for (const session of this.sessions.values()) {
        if (this.isExpired(session)) this.revokeSession(session, 'expired');
      }
      for (const [hash, expiresAt] of this.pendingCsrf) {
        if (expiresAt <= Date.now()) this.pendingCsrf.delete(hash);
      }
      if (this.pairingCode && this.pairingCode.expiresAt <= Date.now()) this.pairingCode = null;
    } finally {
      this.sweeping = false;
    }
  }

  private findSession(req: IncomingMessage, identity: RemoteIdentity | null): RemoteSession | null {
    if (!identity) return null;
    const token = this.readCookie(req, SESSION_COOKIE);
    if (!token) return null;
    const session = this.sessions.get(this.hash(token).toString('hex'));
    if (!session) return null;
    if (session.identity.id !== identity.id || this.isExpired(session)) {
      this.revokeSession(session, 'expired');
      return null;
    }
    return session;
  }

  private isExpired(session: RemoteSession): boolean {
    const now = Date.now();
    return now - session.lastSeenAt >= IDLE_LIFETIME_MS || now - session.createdAt >= ABSOLUTE_LIFETIME_MS;
  }

  private revokeSession(session: RemoteSession, reason: string, exceptSocket?: Socket): void {
    this.sessions.delete(session.cookieHash);
    this.sessionsById.delete(session.id);
    for (const socket of session.sockets) {
      if (socket !== exceptSocket) socket.destroy();
    }
    session.sockets.clear();
    console.info('[RemoteWebUI] session revoked', { sessionId: session.id, reason });
  }

  private revokeAll(reason: string): void {
    for (const session of this.sessions.values()) this.revokeSession(session, reason);
  }

  private hasSessionCsrf(req: IncomingMessage, session: RemoteSession): boolean {
    const cookie = this.readCookie(req, CSRF_COOKIE);
    const header = req.headers['x-csrf-token'];
    return typeof header === 'string' && cookie === header && timingSafeEqual(this.hash(header), session.csrfHash);
  }

  private hasPreSessionCsrf(req: IncomingMessage): boolean {
    const cookie = this.readCookie(req, CSRF_COOKIE);
    const header = req.headers['x-csrf-token'];
    return (
      typeof header === 'string' &&
      cookie === header &&
      (this.pendingCsrf.get(this.hash(header).toString('hex')) ?? 0) > Date.now()
    );
  }

  private ensurePreSessionCsrf(req: IncomingMessage, res: ServerResponse): void {
    const current = this.readCookie(req, CSRF_COOKIE);
    if (current && (this.pendingCsrf.get(this.hash(current).toString('hex')) ?? 0) > Date.now()) return;
    if (this.pendingCsrf.size >= MAX_PENDING_CSRF) {
      const oldest = this.pendingCsrf.keys().next().value;
      if (oldest) this.pendingCsrf.delete(oldest);
    }
    const token = randomBytes(32).toString('base64url');
    this.pendingCsrf.set(this.hash(token).toString('hex'), Date.now() + PRE_SESSION_CSRF_LIFETIME_MS);
    res.setHeader('Set-Cookie', this.cookie(CSRF_COOKIE, token, false, PRE_SESSION_CSRF_LIFETIME_MS / 1000));
  }

  private hasSameOrigin(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    const host = req.headers.host;
    if (!origin || !host || /[/\\@?#]/.test(host)) return false;
    try {
      const source = new URL(origin);
      const target = new URL(`http://${host}`);
      return (
        source.protocol === 'http:' &&
        source.origin === target.origin &&
        source.pathname === '/' &&
        !source.username &&
        !source.password &&
        !source.search &&
        !source.hash
      );
    } catch {
      return false;
    }
  }

  private requestPath(req: IncomingMessage): string | null {
    try {
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname).replace(/\/{2,}/g, '/');
      return path.includes('\0') ? null : path;
    } catch {
      return null;
    }
  }

  private isBlockedPath(path: string): boolean {
    return (
      /^\/api\/(?:auth|webui|ws-token|remote)(?:\/|$)/.test(path) ||
      path === '/login' ||
      path === '/logout' ||
      path === '/qr-login'
    );
  }

  private readCookie(req: IncomingMessage, name: string): string | null {
    const matches = (req.headers.cookie ?? '')
      .split(';')
      .map((cookie) => cookie.trim())
      .filter((cookie) => cookie.startsWith(`${name}=`));
    if (matches.length !== 1) return null;
    const value = matches[0].slice(name.length + 1);
    return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
  }

  private cookie(name: string, value: string, httpOnly: boolean, maxAge: number): string {
    return `${name}=${value}; Path=/; SameSite=Strict; Max-Age=${maxAge}${httpOnly ? '; HttpOnly' : ''}`;
  }

  private hash(value: string): Buffer {
    return createHash('sha256').update(value).digest();
  }

  private respond(res: ServerResponse, status: number, body: unknown): void {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(JSON.stringify(body));
  }
}
