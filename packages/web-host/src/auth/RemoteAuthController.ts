import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';

export type RemoteIdentity = { id: string; username: string; email?: string };

export type RemoteBackendSession = { identity: RemoteIdentity; headers: Record<string, string>; expiresAt?: number };

export type PersistedRemoteSession = {
  id: string;
  cookieHash: string;
  csrfHash: string;
  identity: RemoteIdentity;
  createdAt: number;
  expiresAt: number;
  publicOrigin?: string;
};

export type PublicIngressContext = { origin: string; secret: string; probeKey: string; leaseId: string };

export type RemoteDesktopOperation =
  | 'account'
  | 'browser-mcp'
  | 'model-catalog'
  | 'runtime-model-choices'
  | 'model-pricing'
  | 'environment-status'
  | 'quota-summary'
  | 'checkin-status'
  | 'assistant-updates'
  | 'skill-display-metadata'
  | 'filesystem-roots';

export type RemoteAssistantSyncRequest = { syncId: string; background?: boolean };

export type RemoteSkillMarketOperation =
  | 'capabilities'
  | 'categories'
  | 'list'
  | 'detail'
  | 'files'
  | 'file'
  | 'download'
  | 'versions'
  | 'evaluation'
  | 'status'
  | 'active'
  | 'install'
  | 'recover'
  | 'import-local'
  | 'delete-local';

export type RemoteConnectorOperation =
  | 'bundle-status'
  | 'list'
  | 'get'
  | 'icon'
  | 'credentials-schema'
  | 'installed'
  | 'install'
  | 'update-credentials'
  | 'uninstall'
  | 'check-updates';

type RemoteDesktopServiceHandler<Operation extends string> = (
  operation: Operation,
  params: Record<string, unknown> | undefined,
  context: { identity: RemoteIdentity; assertActive: () => Promise<void> }
) => Promise<unknown>;

export type RemoteAuthControllerOptions = {
  localOrigins?: readonly string[];
  getIdentity: () => Promise<RemoteIdentity | null>;
  createBackendSession: (identity: RemoteIdentity) => Promise<RemoteBackendSession>;
  getDesktopInfo?: (operation: RemoteDesktopOperation, query: URLSearchParams) => Promise<unknown>;
  skillMarket?: RemoteDesktopServiceHandler<RemoteSkillMarketOperation>;
  connectors?: RemoteDesktopServiceHandler<RemoteConnectorOperation>;
  checkin?: (identity: RemoteIdentity) => Promise<unknown>;
  syncAssistants?: (
    request: RemoteAssistantSyncRequest,
    reportProgress: (progress: unknown) => void
  ) => Promise<unknown>;
  sessionStore?: {
    load: () => Promise<PersistedRemoteSession[]>;
    save: (sessions: PersistedRemoteSession[]) => Promise<void>;
  };
};

export type AuthorizedRemoteRequest = { headers: Record<string, string>; sessionId: string };

type PairingCode = { hash: Buffer; identityId: string; identityVersion: number; expiresAt: number };
type RemoteSession = {
  id: string;
  cookieHash: string;
  csrfHash: Buffer;
  identity: RemoteIdentity;
  headers: Record<string, string>;
  backendExpiresAt?: number;
  backendRefresh?: Promise<boolean>;
  createdAt: number;
  expiresAt: number;
  publicOrigin?: string;
  sockets: Set<Socket>;
};

const SESSION_COOKIE = 'hqbuddy-webui-session';
const CSRF_COOKIE = 'hqbuddy-webui-csrf';
const TUNNEL_HEADER = 'x-aionui-tunnel-secret';
const PAIRING_LIFETIME_MS = 3 * 60 * 1000;
const PRE_SESSION_CSRF_LIFETIME_MS = 5 * 60 * 1000;
const BACKEND_RENEWAL_LEAD_MS = 60 * 1000;
const MAX_SESSIONS = 32;
const MAX_PENDING_CSRF = 256;
const MAX_PAIRING_FAILURES = 5;
const PAIRING_RATE_WINDOW_MS = 60 * 1000;
const MAX_REMOTE_BODY_BYTES = 1024;
const MAX_CONNECTOR_BODY_BYTES = 64 * 1024;
const MAX_DESKTOP_QUERY_BYTES = 8192;
const SKILL_MARKET_METHODS: Record<RemoteSkillMarketOperation, 'GET' | 'POST'> = {
  capabilities: 'GET',
  categories: 'GET',
  list: 'GET',
  detail: 'GET',
  files: 'GET',
  file: 'GET',
  download: 'GET',
  versions: 'GET',
  evaluation: 'GET',
  status: 'GET',
  active: 'GET',
  install: 'POST',
  recover: 'POST',
  'import-local': 'POST',
  'delete-local': 'POST',
};
const CONNECTOR_METHODS: Record<RemoteConnectorOperation, 'GET' | 'POST'> = {
  'bundle-status': 'GET',
  list: 'GET',
  get: 'GET',
  icon: 'GET',
  'credentials-schema': 'GET',
  installed: 'GET',
  install: 'POST',
  'update-credentials': 'POST',
  uninstall: 'POST',
  'check-updates': 'POST',
};
const DESKTOP_OPERATIONS = new Set<RemoteDesktopOperation>([
  'account',
  'browser-mcp',
  'model-catalog',
  'runtime-model-choices',
  'model-pricing',
  'environment-status',
  'quota-summary',
  'checkin-status',
  'assistant-updates',
  'skill-display-metadata',
  'filesystem-roots',
]);

function sessionExpiresAt(createdAt: number): number {
  const date = new Date(createdAt);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + 3);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return date.getTime();
}

function persistedSession(session: RemoteSession): PersistedRemoteSession {
  return {
    id: session.id,
    cookieHash: session.cookieHash,
    csrfHash: session.csrfHash.toString('hex'),
    identity: { ...session.identity },
    createdAt: session.createdAt,
    expiresAt: session.expiresAt,
    ...(session.publicOrigin ? { publicOrigin: session.publicOrigin } : {}),
  };
}

class RemoteSessionInactiveError extends Error {}
class RemoteRequestBodyError extends Error {
  constructor(readonly status: number) {
    super('Invalid remote request body');
  }
}

/**
 * Keeps remote browser credentials separate from desktop/Core credentials.
 * The host exposes this controller through its HTTP listener.
 */
export class RemoteAuthController {
  private readonly sessions = new Map<string, RemoteSession>();
  private readonly sessionsById = new Map<string, RemoteSession>();
  private readonly pendingCsrf = new Map<string, number>();
  private readonly localOrigins = new Set<string>();
  private readonly publicSockets = new Set<Socket>();
  private readonly requestIngress = new WeakMap<IncomingMessage, PublicIngressContext | 'local'>();
  private publicIngress: PublicIngressContext | null = null;
  private probeWindowStartedAt = Date.now();
  private probeRequests = 0;
  private committedSessions: RemoteSession[] = [];
  private initialization?: Promise<void>;
  private shutdown?: Promise<void>;
  private sessionOperation: Promise<void> = Promise.resolve();
  private storeFailed = false;
  private revoking = false;
  private pairingCode: PairingCode | null = null;
  private identityId: string | null = null;
  private identityVersion = 0;
  private stopped = false;
  private sweeping = false;
  private failedPairings = 0;
  private pairingWindowStartedAt = Date.now();
  private readonly sweepTimer: ReturnType<typeof setInterval>;

  constructor(private readonly options: RemoteAuthControllerOptions) {
    this.setLocalOrigins(options.localOrigins ?? []);
    this.sweepTimer = setInterval(() => void this.sweep(), 5000);
    this.sweepTimer.unref();
  }

  /** Configure exact HTTP origins only after the host has bound its actual listening port. */
  setLocalOrigins(origins: readonly string[]): void {
    const normalized = origins.map((origin) => {
      const url = new URL(origin);
      if (url.protocol !== 'http:' || url.pathname !== '/' || url.search || url.hash || url.username || url.password)
        throw new Error('Invalid local WebUI origin');
      return url.origin;
    });
    this.localOrigins.clear();
    for (const origin of normalized) this.localOrigins.add(origin);
  }

  /** Replace the trusted local tunnel ingress and close connections from its previous run. */
  setPublicIngress(context: PublicIngressContext | null): void {
    if (context && this.stopped) throw new RemoteSessionInactiveError('Remote WebUI is stopped');
    let next: PublicIngressContext | null = null;
    if (context) {
      const url = new URL(context.origin);
      if (
        url.protocol !== 'https:' ||
        url.origin !== context.origin ||
        url.port ||
        !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(url.hostname) ||
        !/^[A-Za-z0-9_-]{32,128}$/.test(context.secret) ||
        !/^[A-Za-z0-9_-]{32,128}$/.test(context.probeKey) ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(context.leaseId)
      )
        throw new Error('Invalid public WebUI ingress');
      next = { ...context };
    }
    if (
      next &&
      this.publicIngress &&
      Object.entries(next).every(([key, value]) => this.publicIngress?.[key as keyof PublicIngressContext] === value)
    )
      return;
    this.publicIngress = next;
    for (const socket of this.publicSockets) socket.destroy();
    this.publicSockets.clear();
  }

  private ingressOrigin(req: IncomingMessage): string | null {
    const host = req.headers.host;
    if (!host || /[^A-Za-z0-9.:[\]-]/.test(host)) return null;
    if (req.rawHeaders?.filter((value, index) => index % 2 === 0 && value.toLowerCase() === 'host').length > 1)
      return null;
    let target: URL;
    try {
      target = new URL(`http://${host}`);
    } catch {
      return null;
    }
    if (target.host !== host.toLowerCase()) return null;
    const previous = this.requestIngress.get(req);
    if (previous && previous !== 'local' && previous !== this.publicIngress) return null;
    const context = this.publicIngress;
    const marker = req.headers[TUNNEL_HEADER];
    if (context && target.host === new URL(context.origin).host) {
      if (typeof marker !== 'string' || !timingSafeEqual(this.hash(marker), this.hash(context.secret))) return null;
      this.requestIngress.set(req, context);
      if (!this.publicSockets.has(req.socket)) {
        this.publicSockets.add(req.socket);
        req.socket.once('close', () => this.publicSockets.delete(req.socket));
      }
      return context.origin;
    }
    if (marker !== undefined || !this.localOrigins.has(target.origin)) return null;
    this.requestIngress.set(req, 'local');
    return target.origin;
  }

  /** Restore only browser credential hashes; Core credentials are renewed on demand. */
  initialize(): Promise<void> {
    this.initialization ??= this.restoreSessions();
    return this.initialization;
  }

  private async restoreSessions(): Promise<void> {
    if (!this.options.sessionStore) return;
    try {
      const saved: unknown = await this.options.sessionStore.load();
      if (!Array.isArray(saved) || saved.length > MAX_SESSIONS) throw new Error('Invalid remote session store');
      const restored: RemoteSession[] = [];
      const ids = new Set<string>();
      const hashes = new Set<string>();
      for (const value of saved) {
        if (!value || typeof value !== 'object') throw new Error('Invalid remote session store');
        const item = value as Partial<PersistedRemoteSession>;
        if (
          typeof item.id !== 'string' ||
          !item.id ||
          ids.has(item.id) ||
          typeof item.cookieHash !== 'string' ||
          !/^[a-f0-9]{64}$/.test(item.cookieHash) ||
          hashes.has(item.cookieHash) ||
          typeof item.csrfHash !== 'string' ||
          !/^[a-f0-9]{64}$/.test(item.csrfHash) ||
          !item.identity ||
          typeof item.identity.id !== 'string' ||
          !item.identity.id ||
          typeof item.identity.username !== 'string' ||
          (item.identity.email !== undefined && typeof item.identity.email !== 'string') ||
          typeof item.createdAt !== 'number' ||
          !Number.isSafeInteger(item.createdAt) ||
          item.createdAt > Date.now() ||
          typeof item.expiresAt !== 'number' ||
          item.expiresAt !== sessionExpiresAt(item.createdAt) ||
          (item.publicOrigin !== undefined &&
            (typeof item.publicOrigin !== 'string' ||
              !/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(item.publicOrigin))) ||
          (restored[0] && restored[0].identity.id !== item.identity.id)
        )
          throw new Error('Invalid remote session store');
        ids.add(item.id);
        hashes.add(item.cookieHash);
        if (item.expiresAt <= Date.now()) continue;
        restored.push({
          id: item.id,
          cookieHash: item.cookieHash,
          csrfHash: Buffer.from(item.csrfHash, 'hex'),
          identity: {
            id: item.identity.id,
            username: item.identity.username,
            ...(item.identity.email !== undefined ? { email: item.identity.email } : {}),
          },
          createdAt: item.createdAt,
          expiresAt: item.expiresAt,
          ...(item.publicOrigin ? { publicOrigin: item.publicOrigin } : {}),
          headers: {},
          sockets: new Set(),
        });
      }
      this.committedSessions = restored;
      this.identityId = restored[0]?.identity.id ?? null;
      if (!this.stopped)
        for (const session of restored) {
          this.sessions.set(session.cookieHash, session);
          this.sessionsById.set(session.id, session);
        }
    } catch (error) {
      this.failClosed();
      throw error;
    }
  }

  /** Durably revoke all browser sessions, including after the listener has stopped. */
  async revokeSessions(): Promise<void> {
    this.revoking = true;
    this.identityVersion++;
    this.pairingCode = null;
    this.pendingCsrf.clear();
    this.revokeAll('revoked');
    try {
      await this.initialize().catch(() => {});
      this.revokeAll('revoked');
      await this.commitSessions(() => []);
      this.storeFailed = false;
      this.initialization = Promise.resolve();
    } finally {
      this.revoking = false;
    }
  }

  private commitSessions(
    change: (current: RemoteSession[]) => RemoteSession[],
    expectedVersion?: number,
    exceptSocket?: Socket
  ): Promise<void> {
    const operation = this.sessionOperation
      .catch(() => {})
      .then(async () => {
        if (
          expectedVersion !== undefined &&
          (this.stopped || this.storeFailed || this.identityVersion !== expectedVersion)
        ) {
          throw new RemoteSessionInactiveError('Remote session operation is no longer active');
        }
        const next = change(this.committedSessions);
        try {
          await this.options.sessionStore?.save(next.map(persistedSession));
        } catch (error) {
          this.failClosed();
          throw error;
        }
        if (expectedVersion !== undefined && (this.stopped || this.identityVersion !== expectedVersion)) {
          try {
            await this.options.sessionStore?.save(this.committedSessions.map(persistedSession));
          } catch (error) {
            this.failClosed();
            throw error;
          }
          throw new RemoteSessionInactiveError('Remote session operation is no longer active');
        }
        for (const session of this.sessions.values()) {
          if (!next.includes(session)) this.revokeSession(session, 'revoked', exceptSocket);
        }
        this.committedSessions = next;
        if (this.stopped) return;
        for (const session of next) {
          this.sessions.set(session.cookieHash, session);
          this.sessionsById.set(session.id, session);
        }
      });
    this.sessionOperation = operation;
    return operation;
  }

  private failClosed(): void {
    this.storeFailed = true;
    this.identityVersion++;
    this.pairingCode = null;
    this.pendingCsrf.clear();
    this.revokeAll('storage_unavailable');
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
    const origin = this.ingressOrigin(req);
    if (!origin) {
      this.respond(res, 403, { success: false, code: 'REMOTE_INGRESS_FORBIDDEN' });
      return true;
    }
    if (origin.startsWith('https:')) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (req.headers.origin && !this.hasSameOrigin(req)) {
      this.respond(res, 403, { success: false, code: 'CSRF_INVALID' });
      return true;
    }
    const path = this.requestPath(req);
    if (!path) {
      this.respond(res, 400, { success: false, code: 'INVALID_REQUEST' });
      return true;
    }
    if (path === '/_aionui/tunnel-check') {
      const context = this.publicIngress;
      const challenge = req.headers['x-aionui-probe-challenge'];
      if (this.stopped || !context || origin !== context.origin) {
        this.respond(res, 403, { success: false, code: 'REMOTE_INGRESS_FORBIDDEN' });
        return true;
      }
      if (req.method !== 'GET' || typeof challenge !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(challenge)) {
        this.respond(res, 400, { success: false, code: 'INVALID_REQUEST' });
        return true;
      }
      if (Date.now() - this.probeWindowStartedAt >= 60_000) {
        this.probeWindowStartedAt = Date.now();
        this.probeRequests = 0;
      }
      if (++this.probeRequests > 60) {
        this.respond(res, 429, { success: false, code: 'REMOTE_PROBE_RATE_LIMITED' });
        return true;
      }
      const proof = createHmac('sha256', context.probeKey).update(`${challenge}|${context.leaseId}`).digest('hex');
      this.respond(res, 200, { proof });
      return true;
    }
    if (path === '/api/remote/assistant-sync') {
      await this.syncAssistants(req, res);
      return true;
    }
    if (path === '/api/remote/checkin') {
      await this.checkin(req, res);
      return true;
    }
    if (path.startsWith('/api/remote/skill-market/')) {
      await this.dispatchDesktopService(req, res, path, {
        prefix: '/api/remote/skill-market/',
        methods: SKILL_MARKET_METHODS,
        handler: this.options.skillMarket,
        unavailableCode: 'REMOTE_SKILL_MARKET_UNAVAILABLE',
        maxBodyBytes: MAX_REMOTE_BODY_BYTES,
      });
      return true;
    }
    if (path.startsWith('/api/remote/connectors/')) {
      await this.dispatchDesktopService(req, res, path, {
        prefix: '/api/remote/connectors/',
        methods: CONNECTOR_METHODS,
        handler: this.options.connectors,
        unavailableCode: 'REMOTE_CONNECTORS_UNAVAILABLE',
        maxBodyBytes: MAX_CONNECTOR_BODY_BYTES,
        auditMutations: true,
        requireSecureCredentials: true,
      });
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
    if (this.ingressOrigin(req) !== origin) {
      this.respond(res, 503, { success: false, code: 'REMOTE_WEBUI_STOPPED' });
      return true;
    }
    const session = this.findSession(req, identity);
    if (isStatus) {
      const storedSession = this.findStoredSession(req);
      const csrfCookie = this.readCookie(req, CSRF_COOKIE);
      const preserveSessionCsrf =
        storedSession && csrfCookie && timingSafeEqual(this.hash(csrfCookie), storedSession.csrfHash);
      if (!session && !preserveSessionCsrf) this.ensurePreSessionCsrf(req, res);
      this.respond(res, 200, {
        success: true,
        remote_pairing: true,
        needs_setup: false,
        is_authenticated: session !== null,
      });
      return true;
    }
    if (!identity && this.findStoredSession(req)) {
      this.respond(res, 503, { success: false, code: 'REMOTE_IDENTITY_UNAVAILABLE' });
      return true;
    }
    if (isUser) {
      if (!session) {
        this.respond(res, 401, { success: false, code: 'REMOTE_AUTH_REQUIRED' });
      } else {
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
      try {
        await this.commitSessions(
          (current) => current.filter((item) => item !== session),
          this.identityVersion,
          req.socket
        );
      } catch {
        this.respond(res, 503, { success: false, code: 'REMOTE_SESSION_STORE_UNAVAILABLE' });
        return true;
      }
      if (this.ingressOrigin(req) !== origin) {
        this.respond(res, 503, { success: false, code: 'REMOTE_WEBUI_STOPPED' });
        return true;
      }
      res.setHeader('Set-Cookie', [
        this.cookie(req, SESSION_COOKIE, '', true, 0),
        this.cookie(req, CSRF_COOKIE, '', false, 0),
      ]);
      res.once('finish', () => req.socket.destroy());
      this.respond(res, 200, { success: true });
      return true;
    }

    await this.pair(req, res, identity, session);
    return true;
  }

  /** Authorize a proxied HTTP/WS request and return server-owned Core headers. */
  async authorizeRequest(req: IncomingMessage): Promise<AuthorizedRemoteRequest | null> {
    if (this.stopped || !this.ingressOrigin(req)) return null;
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
    if (!(await this.ensureBackendSession(session))) return null;
    if (this.stopped || this.storeFailed || this.findSession(req, identity) !== session || this.isExpired(session))
      return null;
    return { headers: { ...session.headers }, sessionId: session.id };
  }

  private async ensureBackendSession(session: RemoteSession): Promise<boolean> {
    if (
      Object.keys(session.headers).length > 0 &&
      (session.backendExpiresAt === undefined || session.backendExpiresAt - Date.now() > BACKEND_RENEWAL_LEAD_MS)
    )
      return true;
    if (session.backendRefresh) return session.backendRefresh;
    const version = this.identityVersion;
    const refresh = this.renewBackendSession(session, version);
    session.backendRefresh = refresh;
    try {
      return await refresh;
    } finally {
      if (session.backendRefresh === refresh) session.backendRefresh = undefined;
    }
  }

  private async renewBackendSession(session: RemoteSession, version: number): Promise<boolean> {
    try {
      const backend = await this.options.createBackendSession({ ...session.identity });
      const identity = await this.refreshIdentity();
      if (
        !identity ||
        identity.id !== session.identity.id ||
        backend.identity.id !== session.identity.id ||
        this.identityVersion !== version ||
        this.sessionsById.get(session.id) !== session ||
        this.isExpired(session) ||
        !Object.keys(backend.headers).length ||
        (backend.expiresAt !== undefined && (!Number.isFinite(backend.expiresAt) || backend.expiresAt <= Date.now()))
      )
        return false;
      session.headers = { ...backend.headers };
      session.backendExpiresAt = backend.expiresAt;
      return true;
    } catch {
      return false;
    }
  }

  /** Associate a live HTTP/WS socket with its revocable browser session. */
  trackSocket(sessionId: string, socket: Socket): void {
    const session = this.sessionsById.get(sessionId);
    if (
      !session ||
      this.isExpired(session) ||
      (session.publicOrigin && session.publicOrigin !== this.publicIngress?.origin)
    ) {
      if (session && this.isExpired(session)) this.revokeSession(session, 'expired');
      socket.destroy();
      return;
    }
    if (session.sockets.has(socket)) return;
    session.sockets.add(socket);
    socket.once('close', () => session.sockets.delete(socket));
  }

  /** Close live connections while preserving committed sessions for restart. */
  stop(): Promise<void> {
    if (this.stopped) return this.shutdown ?? Promise.resolve();
    this.stopped = true;
    this.setPublicIngress(null);
    this.identityVersion++;
    clearInterval(this.sweepTimer);
    this.pairingCode = null;
    this.pendingCsrf.clear();
    this.revokeAll('stopped');
    for (const session of this.committedSessions) {
      session.headers = {};
      session.backendExpiresAt = undefined;
      session.backendRefresh = undefined;
    }
    this.shutdown = this.waitForSessionOperations().finally(() => {
      this.committedSessions = [];
    });
    return this.shutdown;
  }

  private async waitForSessionOperations(): Promise<void> {
    await this.initialization?.catch(() => {});
    try {
      await this.sessionOperation;
    } catch (error) {
      if (this.storeFailed && !(error instanceof RemoteSessionInactiveError)) throw error;
    }
  }

  private async dispatchDesktopService<Operation extends string>(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    service: {
      prefix: string;
      methods: Record<Operation, 'GET' | 'POST'>;
      handler?: RemoteDesktopServiceHandler<Operation>;
      unavailableCode: string;
      maxBodyBytes: number;
      auditMutations?: boolean;
      requireSecureCredentials?: boolean;
    }
  ): Promise<void> {
    if (this.stopped) {
      this.respond(res, 503, { success: false, code: 'REMOTE_WEBUI_STOPPED' });
      return;
    }
    const operation = path.slice(service.prefix.length) as Operation;
    if (!Object.hasOwn(service.methods, operation)) {
      this.respond(res, 404, { success: false, code: 'REMOTE_OPERATION_NOT_FOUND' });
      return;
    }
    const method = service.methods[operation];
    if (req.method !== method) {
      res.setHeader('Allow', method);
      this.respond(res, 405, { success: false, code: 'METHOD_NOT_ALLOWED' });
      return;
    }
    const identity = await this.refreshIdentity();
    const session = this.findSession(req, identity);
    if (!session) {
      this.respond(res, 401, { success: false, code: 'REMOTE_AUTH_REQUIRED' });
      return;
    }
    if (method === 'POST' && (!this.hasSameOrigin(req) || !this.hasSessionCsrf(req, session))) {
      this.respond(res, 403, { success: false, code: 'CSRF_INVALID' });
      return;
    }
    if (method === 'POST' && req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      this.respond(res, 415, { success: false, code: 'JSON_REQUIRED' });
      return;
    }
    const version = this.identityVersion;
    const assertActive = async (): Promise<void> => {
      const currentIdentity = await this.refreshIdentity();
      if (
        this.stopped ||
        this.storeFailed ||
        this.revoking ||
        this.identityVersion !== version ||
        this.sessionsById.get(session.id) !== session ||
        this.findSession(req, currentIdentity) !== session
      ) {
        throw new RemoteSessionInactiveError('Remote desktop service session is no longer active');
      }
    };
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (Buffer.byteLength(url.search.slice(1), 'utf8') > MAX_DESKTOP_QUERY_BYTES) {
      this.respond(res, 414, { success: false, code: 'REMOTE_QUERY_TOO_LARGE' });
      return;
    }
    if (
      [...url.searchParams.keys()].some((key) => method === 'POST' || key !== 'params') ||
      url.searchParams.getAll('params').length > 1
    ) {
      this.respond(res, 400, { success: false, code: 'INVALID_REQUEST' });
      return;
    }
    let params: Record<string, unknown> | undefined;
    try {
      const encoded = url.searchParams.get('params');
      let input: unknown;
      if (method === 'POST') input = await this.readJsonBody(req, service.maxBodyBytes);
      else if (encoded !== null) input = JSON.parse(encoded) as unknown;
      if (input === undefined && method === 'GET') params = undefined;
      else if (input && typeof input === 'object' && !Array.isArray(input)) params = input as Record<string, unknown>;
      else throw new RemoteRequestBodyError(400);
    } catch (error) {
      this.respond(res, error instanceof RemoteRequestBodyError ? error.status : 400, {
        success: false,
        code: 'INVALID_REQUEST',
      });
      return;
    }
    if (
      service.requireSecureCredentials &&
      (operation === 'install' || operation === 'update-credentials') &&
      params?.credentials &&
      typeof params.credentials === 'object' &&
      Object.keys(params.credentials).length > 0
    ) {
      const origin = this.ingressOrigin(req);
      const target = origin ? new URL(origin) : null;
      if (!target || (target.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname))) {
        this.respond(res, 403, { success: false, code: 'REMOTE_SECURE_TRANSPORT_REQUIRED' });
        return;
      }
    }
    if (!service.handler) {
      this.respond(res, 503, { success: false, code: service.unavailableCode });
      return;
    }
    try {
      await assertActive();
      const data = await service.handler(operation, params, {
        identity: { ...session.identity },
        assertActive,
      });
      await assertActive();
      if (method === 'POST' && service.auditMutations) {
        console.info('[RemoteWebUI] desktop service mutation completed', {
          service: service.prefix,
          operation,
          identityId: session.identity.id,
          sessionId: session.id,
        });
      }
      this.respond(res, 200, { success: true, data });
    } catch {
      if (method === 'POST' && service.auditMutations) {
        console.warn('[RemoteWebUI] desktop service mutation failed', {
          service: service.prefix,
          operation,
          identityId: session.identity.id,
          sessionId: session.id,
        });
      }
      try {
        await assertActive();
      } catch {
        this.respond(res, 401, { success: false, code: 'REMOTE_AUTH_REQUIRED' });
        return;
      }
      console.warn('[RemoteWebUI] desktop service request failed', { service: service.prefix, operation });
      this.respond(res, 502, { success: false, code: service.unavailableCode });
    }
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
    this.respond(res, 200, { success: true, data });
  }

  private async checkin(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (this.stopped) {
      this.respond(res, 503, { success: false, code: 'REMOTE_WEBUI_STOPPED' });
      return;
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      this.respond(res, 405, { success: false, code: 'METHOD_NOT_ALLOWED' });
      return;
    }
    const identity = await this.refreshIdentity();
    const session = this.findSession(req, identity);
    if (!session) {
      this.respond(res, 401, { success: false, code: 'REMOTE_AUTH_REQUIRED' });
      return;
    }
    if (!this.hasSameOrigin(req) || !this.hasSessionCsrf(req, session)) {
      this.respond(res, 403, { success: false, code: 'CSRF_INVALID' });
      return;
    }
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      this.respond(res, 415, { success: false, code: 'JSON_REQUIRED' });
      return;
    }
    if (!this.options.checkin) {
      this.respond(res, 503, { success: false, code: 'REMOTE_CHECKIN_UNAVAILABLE' });
      return;
    }
    const version = this.identityVersion;
    let input: unknown;
    try {
      input = await this.readJsonBody(req);
    } catch (error) {
      this.respond(res, error instanceof RemoteRequestBodyError ? error.status : 400, {
        success: false,
        code: 'INVALID_REQUEST',
      });
      return;
    }
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length > 0) {
      this.respond(res, 400, { success: false, code: 'INVALID_REQUEST' });
      return;
    }
    const currentIdentity = await this.refreshIdentity();
    if (
      this.identityVersion !== version ||
      this.sessionsById.get(session.id) !== session ||
      this.findSession(req, currentIdentity) !== session
    ) {
      this.respond(res, 401, { success: false, code: 'REMOTE_AUTH_REQUIRED' });
      return;
    }
    let data: unknown;
    try {
      data = await this.options.checkin(session.identity);
    } catch {
      this.respond(res, 502, { success: false, code: 'REMOTE_CHECKIN_FAILED' });
      return;
    }
    const finalIdentity = await this.refreshIdentity();
    if (
      this.identityVersion !== version ||
      this.sessionsById.get(session.id) !== session ||
      this.findSession(req, finalIdentity) !== session
    ) {
      this.respond(res, 401, { success: false, code: 'REMOTE_AUTH_REQUIRED' });
      return;
    }
    this.respond(res, 200, { success: true, data });
  }

  private async syncAssistants(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (this.stopped) {
      this.respond(res, 503, { success: false, code: 'REMOTE_WEBUI_STOPPED' });
      return;
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      this.respond(res, 405, { success: false, code: 'METHOD_NOT_ALLOWED' });
      return;
    }
    const identity = await this.refreshIdentity();
    const session = this.findSession(req, identity);
    if (!session) {
      this.respond(res, 401, { success: false, code: 'REMOTE_AUTH_REQUIRED' });
      return;
    }
    if (!this.hasSameOrigin(req) || !this.hasSessionCsrf(req, session)) {
      this.respond(res, 403, { success: false, code: 'CSRF_INVALID' });
      return;
    }
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      this.respond(res, 415, { success: false, code: 'JSON_REQUIRED' });
      return;
    }
    if (!this.options.syncAssistants) {
      this.respond(res, 503, { success: false, code: 'REMOTE_ASSISTANT_SYNC_UNAVAILABLE' });
      return;
    }
    const version = this.identityVersion;
    let input: unknown;
    try {
      input = await this.readJsonBody(req);
    } catch (error) {
      this.respond(res, error instanceof RemoteRequestBodyError ? error.status : 400, {
        success: false,
        code: 'INVALID_REQUEST',
      });
      return;
    }
    if (
      !input ||
      typeof input !== 'object' ||
      Array.isArray(input) ||
      !('syncId' in input) ||
      typeof input.syncId !== 'string' ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(input.syncId) ||
      ('background' in input && typeof input.background !== 'boolean') ||
      Object.keys(input).some((key) => key !== 'syncId' && key !== 'background')
    ) {
      this.respond(res, 400, { success: false, code: 'INVALID_REQUEST' });
      return;
    }
    const request: RemoteAssistantSyncRequest = { syncId: input.syncId };
    if ('background' in input) request.background = input.background as boolean;
    const currentIdentity = await this.refreshIdentity();
    if (
      this.identityVersion !== version ||
      this.sessionsById.get(session.id) !== session ||
      this.findSession(req, currentIdentity) !== session
    ) {
      this.respond(res, 401, { success: false, code: 'REMOTE_AUTH_REQUIRED' });
      return;
    }

    this.trackSocket(session.id, req.socket);
    if (req.socket.destroyed) return;
    let closed = false;
    const onClose = (): void => {
      closed = true;
    };
    res.once('close', onClose);
    const isCurrentSession = (): boolean =>
      !closed &&
      !req.socket.destroyed &&
      !res.destroyed &&
      !res.writableEnded &&
      !this.stopped &&
      !this.storeFailed &&
      !this.revoking &&
      this.identityVersion === version &&
      this.sessionsById.get(session.id) === session &&
      !this.isExpired(session);
    const isActive = async (): Promise<boolean> => {
      if (!isCurrentSession()) {
        req.socket.destroy();
        return false;
      }
      const activeIdentity = await this.refreshIdentity();
      if (!isCurrentSession() || this.findSession(req, activeIdentity) !== session) {
        req.socket.destroy();
        return false;
      }
      return true;
    };
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/x-ndjson');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.flushHeaders();
    let progressWrites = Promise.resolve();
    try {
      const result = await this.options.syncAssistants(request, (progress) => {
        progressWrites = progressWrites
          .then(async () => {
            if ((await isActive()) && isCurrentSession())
              res.write(`${JSON.stringify({ type: 'progress', data: progress })}\n`);
          })
          .catch(() => {
            req.socket.destroy();
          });
      });
      await progressWrites;
      if ((await isActive()) && isCurrentSession()) {
        res.write(`${JSON.stringify({ type: 'result', data: result })}\n`);
        res.end();
      }
    } catch {
      await progressWrites;
      console.warn('[RemoteWebUI] assistant synchronization failed');
      if ((await isActive()) && isCurrentSession()) {
        res.write(`${JSON.stringify({ type: 'error', code: 'REMOTE_ASSISTANT_SYNC_FAILED' })}\n`);
        res.end();
      }
    } finally {
      closed = true;
      res.off('close', onClose);
    }
  }

  private async pair(
    req: IncomingMessage,
    res: ServerResponse,
    identity: RemoteIdentity | null,
    previousSession: RemoteSession | null
  ): Promise<void> {
    const origin = this.ingressOrigin(req);
    if (!origin) {
      this.respond(res, 403, { success: false, code: 'REMOTE_INGRESS_FORBIDDEN' });
      return;
    }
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
    if (preSessionCsrf) this.pendingCsrf.delete(this.csrfKey(req, preSessionCsrf));
    let backend: RemoteBackendSession;
    try {
      backend = await this.options.createBackendSession({ ...identity });
      const currentIdentity = await this.refreshIdentity();
      if (
        !currentIdentity ||
        currentIdentity.id !== identity.id ||
        backend.identity.id !== identity.id ||
        pairingCode.identityVersion !== this.identityVersion ||
        this.ingressOrigin(req) !== origin
      ) {
        throw new Error('Remote identity changed during pairing');
      }
    } catch {
      console.warn('[RemoteWebUI] pairing rejected', { reason: 'identity_unavailable' });
      this.respond(res, 503, { success: false, code: 'REMOTE_IDENTITY_UNAVAILABLE' });
      return;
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
      backendExpiresAt: backend.expiresAt,
      createdAt: now,
      expiresAt: sessionExpiresAt(now),
      ...(origin.startsWith('https:') ? { publicOrigin: origin } : {}),
      sockets: new Set(),
    };
    try {
      await this.commitSessions(
        (current) => {
          const retained = current.filter((item) => item !== previousSession && !this.isExpired(item));
          if (retained.length >= MAX_SESSIONS) throw new Error('REMOTE_SESSION_LIMIT');
          return [...retained, session];
        },
        pairingCode.identityVersion,
        req.socket
      );
    } catch (error) {
      const limitReached = error instanceof Error && error.message === 'REMOTE_SESSION_LIMIT';
      this.respond(res, limitReached ? 409 : 503, {
        success: false,
        code: limitReached ? 'REMOTE_SESSION_LIMIT' : 'REMOTE_SESSION_STORE_UNAVAILABLE',
      });
      return;
    }
    if (
      this.stopped ||
      this.storeFailed ||
      this.sessionsById.get(session.id) !== session ||
      this.ingressOrigin(req) !== origin
    ) {
      this.respond(res, 503, { success: false, code: 'REMOTE_WEBUI_STOPPED' });
      return;
    }
    const maxAge = Math.max(0, Math.floor((session.expiresAt - Date.now()) / 1000));
    res.setHeader('Set-Cookie', [
      this.cookie(req, SESSION_COOKIE, sessionToken, true, maxAge),
      this.cookie(req, CSRF_COOKIE, csrf, false, maxAge),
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

  private async readPairingCode(req: IncomingMessage): Promise<string | null> {
    const value = await this.readJsonBody(req);
    const code = value && typeof value === 'object' && 'code' in value ? value.code : null;
    return typeof code === 'string' && /^[0-9]{6}$/.test(code.trim()) ? code.trim() : null;
  }

  private readJsonBody(req: IncomingMessage, maxBytes = MAX_REMOTE_BODY_BYTES): Promise<unknown> {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks: Buffer[] = [];
      const timeout = setTimeout(() => fail(new RemoteRequestBodyError(408)), 10_000);
      timeout.unref();
      const cleanup = (): void => {
        clearTimeout(timeout);
        req.off('data', onData);
        req.off('end', onEnd);
        req.off('error', fail);
        req.off('aborted', fail);
      };
      const fail = (error?: unknown): void => {
        cleanup();
        req.resume();
        reject(error instanceof RemoteRequestBodyError ? error : new RemoteRequestBodyError(400));
      };
      const onData = (chunk: Buffer | string): void => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buffer.length;
        if (size > maxBytes) {
          fail(new RemoteRequestBodyError(413));
          return;
        }
        chunks.push(buffer);
      };
      const onEnd = (): void => {
        cleanup();
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown);
        } catch {
          reject(new RemoteRequestBodyError(400));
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
    try {
      await this.initialize();
      await this.sessionOperation.catch(() => {});
    } catch {
      return null;
    }
    if (this.stopped || this.storeFailed || this.revoking) return null;
    let identity: RemoteIdentity | null;
    try {
      identity = await this.options.getIdentity();
    } catch {
      identity = null;
    }
    if (this.stopped || this.storeFailed || this.revoking || !identity) return null;
    if (identity.id !== this.identityId) {
      if (this.identityId !== null) {
        try {
          await this.revokeSessions();
        } catch {
          return null;
        }
      }
      this.identityId = identity.id;
      this.identityVersion++;
    }
    return identity;
  }

  private async sweep(): Promise<void> {
    if (this.stopped || this.sweeping) return;
    this.sweeping = true;
    try {
      await this.refreshIdentity();
      if (!this.stopped && !this.storeFailed && this.committedSessions.some((session) => this.isExpired(session))) {
        await this.commitSessions(
          (current) => current.filter((session) => !this.isExpired(session)),
          this.identityVersion
        );
      }
      for (const [hash, expiresAt] of this.pendingCsrf) {
        if (expiresAt <= Date.now()) this.pendingCsrf.delete(hash);
      }
      if (this.pairingCode && this.pairingCode.expiresAt <= Date.now()) this.pairingCode = null;
    } catch {
      console.warn('[RemoteWebUI] session maintenance unavailable');
    } finally {
      this.sweeping = false;
    }
  }

  private findSession(req: IncomingMessage, identity: RemoteIdentity | null): RemoteSession | null {
    if (!identity) return null;
    const session = this.findStoredSession(req);
    if (!session || session.identity.id !== identity.id) return null;
    return session;
  }

  private findStoredSession(req: IncomingMessage): RemoteSession | null {
    const origin = this.ingressOrigin(req);
    if (!origin) return null;
    const token = this.readCookie(req, SESSION_COOKIE);
    if (!token) return null;
    const session = this.sessions.get(this.hash(token).toString('hex'));
    if (!session) return null;
    if (session.publicOrigin !== (origin.startsWith('https:') ? origin : undefined)) return null;
    if (this.isExpired(session)) {
      this.revokeSession(session, 'expired');
      return null;
    }
    return session;
  }

  private isExpired(session: RemoteSession): boolean {
    return Date.now() >= session.expiresAt;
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
      (this.pendingCsrf.get(this.csrfKey(req, header)) ?? 0) > Date.now()
    );
  }

  private ensurePreSessionCsrf(req: IncomingMessage, res: ServerResponse): void {
    const current = this.readCookie(req, CSRF_COOKIE);
    if (current && (this.pendingCsrf.get(this.csrfKey(req, current)) ?? 0) > Date.now()) return;
    if (this.pendingCsrf.size >= MAX_PENDING_CSRF) {
      const oldest = this.pendingCsrf.keys().next().value;
      if (oldest) this.pendingCsrf.delete(oldest);
    }
    const token = randomBytes(32).toString('base64url');
    this.pendingCsrf.set(this.csrfKey(req, token), Date.now() + PRE_SESSION_CSRF_LIFETIME_MS);
    res.setHeader('Set-Cookie', this.cookie(req, CSRF_COOKIE, token, false, PRE_SESSION_CSRF_LIFETIME_MS / 1000));
  }

  private csrfKey(req: IncomingMessage, token: string): string {
    return `${this.ingressOrigin(req)}|${this.hash(token).toString('hex')}`;
  }

  private hasSameOrigin(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    const target = this.ingressOrigin(req);
    if (!origin || !target) return false;
    try {
      const source = new URL(origin);
      return (
        source.origin === target &&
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
      if (!req.url?.startsWith('/') || req.url.startsWith('//')) return null;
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
    const origin = this.ingressOrigin(req);
    if (!origin) return null;
    if (origin.startsWith('https:')) name = `__Host-${name}`;
    const matches = (req.headers.cookie ?? '')
      .split(';')
      .map((cookie) => cookie.trim())
      .filter((cookie) => cookie.startsWith(`${name}=`));
    if (matches.length !== 1) return null;
    const value = matches[0].slice(name.length + 1);
    return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
  }

  private cookie(req: IncomingMessage, name: string, value: string, httpOnly: boolean, maxAge: number): string {
    const origin = this.ingressOrigin(req);
    if (!origin) throw new RemoteSessionInactiveError('Remote ingress is no longer active');
    const secure = origin.startsWith('https:');
    return `${secure ? '__Host-' : ''}${name}=${value}; Path=/; SameSite=Strict; Max-Age=${maxAge}${httpOnly ? '; HttpOnly' : ''}${secure ? '; Secure' : ''}`;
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
