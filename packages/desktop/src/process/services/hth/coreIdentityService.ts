/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type { HTHAuthAccess } from './authService';

const BOOTSTRAP_SECRET_HEADER = 'x-aioncore-bootstrap-secret';
const CORE_SESSION_COOKIE = 'aionui-session';
const CORE_CSRF_COOKIE = 'aionui-csrf-token';
const REMOTE_IDENTITY_CACHE_MS = 10_000;
const CORE_SESSION_RENEWAL_MARGIN_MS = 60_000;

type RequestHeaders = Record<string, string | string[]>;

export type RegisterRequestHeadersInterceptor = (
  interceptor: (url: string, headers: RequestHeaders) => RequestHeaders
) => void;

type CoreIdentityServiceOptions = {
  getBackendPort: () => number | undefined;
  getBootstrapSecret: () => string | undefined;
  registerRequestHeadersInterceptor: RegisterRequestHeadersInterceptor;
  onIdentityChanged?: () => Promise<void>;
};

export type CoreRemoteIdentity = { id: string; username: string; email?: string };

export type CoreRemoteSession = { identity: CoreRemoteIdentity; headers: Record<string, string>; expiresAt?: number };

export type CoreRequestContext = {
  scope: string;
  generation: string;
  assertCurrent: () => void;
  fetch: (pathname: string, init?: RequestInit) => Promise<Response>;
};

type CoreIdentityContext = { email: string; source: string; port: number; bootstrapSecret: string };

type RemoteIdentityRead = {
  context: CoreIdentityContext;
  generation: number;
  promise: Promise<CoreRemoteIdentity | null>;
};

function normalizeEmail(email: string): string {
  const normalized = email.trim().toLowerCase();
  const containsControlCharacter = [...normalized].some((character) => {
    const code = character.charCodeAt(0);
    return code <= 31 || code === 127;
  });
  if (!normalized || containsControlCharacter) {
    throw new Error('HTH login did not provide a valid email identity');
  }
  return normalized;
}

function isBackendUrl(url: string, port: number): boolean {
  try {
    const parsed = new URL(url);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'ws:') &&
      parsed.hostname === '127.0.0.1' &&
      Number(parsed.port) === port
    );
  } catch {
    return false;
  }
}

function coreSessionTokens(headers: Headers): { accessToken?: string; csrfToken?: string; expiresAt?: number } {
  const result: { accessToken?: string; csrfToken?: string; expiresAt?: number } = {};
  const cookieHeaders = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
  for (const cookie of cookieHeaders) {
    const sessionMatch = new RegExp(`^${CORE_SESSION_COOKIE}=([^;]+)`).exec(cookie);
    if (sessionMatch?.[1]) {
      result.accessToken = sessionMatch[1];
      const maxAge = /;\s*Max-Age=(-?\d+)(?:;|$)/i.exec(cookie);
      const expiresAt = maxAge ? Date.now() + Number(maxAge[1]) * 1000 : NaN;
      if (Number.isSafeInteger(expiresAt)) result.expiresAt = expiresAt;
    }
    const csrfMatch = new RegExp(`^${CORE_CSRF_COOKIE}=([^;]+)`).exec(cookie);
    if (csrfMatch?.[1]) result.csrfToken = csrfMatch[1];
  }
  if (result.accessToken) {
    try {
      // Unverified claims schedule renewal only; Core still verifies the JWT
      // signature and expiry before accepting any authenticated request.
      const claims = JSON.parse(Buffer.from(result.accessToken.split('.')[1] ?? '', 'base64url').toString('utf8')) as {
        exp?: unknown;
      };
      if (typeof claims.exp === 'number' && Number.isSafeInteger(claims.exp * 1000)) {
        result.expiresAt = Math.min(result.expiresAt ?? Infinity, claims.exp * 1000);
      }
    } catch {
      // Older/opaque credentials can still use the server's cookie lifetime.
    }
  }
  return result;
}

function appendCookie(headers: RequestHeaders, name: string, value: string): void {
  const cookieName = name.toLowerCase();
  const existingName = Object.keys(headers).find((header) => header.toLowerCase() === 'cookie');
  const existing = existingName ? headers[existingName] : undefined;
  if (existingName) delete headers[existingName];
  const source = typeof existing === 'string' ? existing : Array.isArray(existing) ? existing.join('; ') : '';
  const cookies = source
    .split(';')
    .map((cookie) => cookie.trim())
    .filter((cookie) => cookie && !cookie.toLowerCase().startsWith(`${cookieName}=`));
  cookies.push(`${name}=${value}`);
  headers.Cookie = cookies.join('; ');
}

export function addCoreAuthorization(
  url: string,
  requestHeaders: RequestHeaders,
  port: number | undefined,
  token: string | undefined,
  csrfToken?: string
): RequestHeaders {
  if (!port || !token || !isBackendUrl(url, port)) return requestHeaders;

  const headers = { ...requestHeaders };
  for (const name of Object.keys(headers)) {
    if (name.toLowerCase() === 'authorization') {
      delete headers[name];
    }
  }
  headers.Authorization = `Bearer ${token}`;
  if (csrfToken) {
    for (const name of Object.keys(headers)) {
      if (name.toLowerCase() === 'x-csrf-token') {
        delete headers[name];
      }
    }
    headers['x-csrf-token'] = csrfToken;
    appendCookie(headers, CORE_CSRF_COOKIE, csrfToken);
  }
  return headers;
}

export class HTHCoreIdentityService {
  private coreAccessToken: string | undefined;
  private coreCsrfToken: string | undefined;
  private coreSessionExpiresAt: number | undefined;
  private identityContext: CoreIdentityContext | undefined;
  private identityGeneration = 0;
  private pendingEstablishment: { generation: number; promise: Promise<void> } | undefined;
  private pendingSessionRenewal:
    | { context: CoreIdentityContext; generation: number; promise: Promise<void> }
    | undefined;
  private cleanupOperation: Promise<void> = Promise.resolve();
  private remoteIdentityCache:
    | { context: CoreIdentityContext; generation: number; identity: CoreRemoteIdentity; expiresAt: number }
    | undefined;
  private pendingRemoteIdentity: RemoteIdentityRead | undefined;

  constructor(private readonly options: CoreIdentityServiceOptions) {
    options.registerRequestHeadersInterceptor((url, headers) =>
      addCoreAuthorization(url, headers, this.getAuthenticatedBackendPort(), this.coreAccessToken, this.coreCsrfToken)
    );
  }

  async establish(access: HTHAuthAccess): Promise<void> {
    const email = normalizeEmail(access.email);
    const port = this.options.getBackendPort();
    const bootstrapSecret = this.options.getBootstrapSecret();
    const source = access.baseUrl.trim().replace(/\/+$/, '');
    if (!port || !bootstrapSecret) {
      throw new Error('AionCore identity bridge is unavailable');
    }
    const previous = this.identityContext;
    if (
      previous?.email === email &&
      previous.source === source &&
      previous.port === port &&
      previous.bootstrapSecret === bootstrapSecret
    ) {
      if (this.coreAccessToken && this.coreCsrfToken) return this.ensureCoreSession(previous, this.identityGeneration);
      if (this.pendingEstablishment?.generation === this.identityGeneration) return this.pendingEstablishment.promise;
    }

    this.invalidateIdentity();
    const context = { email, source, port, bootstrapSecret };
    const generation = this.identityGeneration;
    this.identityContext = context;
    const operation = this.establishIdentity(
      context,
      generation,
      access.displayName || access.username || email,
      previous !== undefined && (previous.email !== email || previous.source !== source)
    );
    this.pendingEstablishment = { generation, promise: operation };
    try {
      await operation;
    } finally {
      if (this.pendingEstablishment?.generation === generation) this.pendingEstablishment = undefined;
    }
  }

  private invalidateIdentity(): void {
    this.identityGeneration++;
    this.identityContext = undefined;
    this.pendingEstablishment = undefined;
    this.pendingSessionRenewal = undefined;
    this.coreAccessToken = undefined;
    this.coreCsrfToken = undefined;
    this.coreSessionExpiresAt = undefined;
    this.remoteIdentityCache = undefined;
    this.pendingRemoteIdentity = undefined;
  }

  private isCurrentContext(context: CoreIdentityContext, generation: number): boolean {
    return (
      this.identityContext === context &&
      this.identityGeneration === generation &&
      this.options.getBackendPort() === context.port &&
      this.options.getBootstrapSecret() === context.bootstrapSecret
    );
  }

  private getAuthenticatedBackendPort(): number | undefined {
    const context = this.identityContext;
    return context && this.isCurrentContext(context, this.identityGeneration) ? context.port : undefined;
  }

  private async establishIdentity(
    context: CoreIdentityContext,
    generation: number,
    username: string,
    closeGateway: boolean
  ): Promise<void> {
    // A prior logout must finish revoking its old Core sessions before a new
    // login can mint a session for the same user. Identity reads remain unlocked.
    await this.cleanupOperation;
    if (!this.isCurrentContext(context, generation)) throw new Error('AionCore identity changed during establishment');
    if (closeGateway) {
      await this.options.onIdentityChanged?.();
      if (!this.isCurrentContext(context, generation))
        throw new Error('AionCore identity changed during establishment');
    }
    const { email, port, bootstrapSecret } = context;
    const headers = {
      'Content-Type': 'application/json',
      [BOOTSTRAP_SECRET_HEADER]: bootstrapSecret,
    };
    const externalUserPath = encodeURIComponent(email);
    const userResponse = await fetch(`http://127.0.0.1:${port}/api/auth/internal/external-users/${externalUserPath}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        user_type: 'aionpro',
        username,
        email,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!this.isCurrentContext(context, generation)) throw new Error('AionCore identity changed during establishment');
    if (!userResponse.ok) {
      throw new Error(`AionCore user provisioning failed (${userResponse.status})`);
    }

    const sessionResponse = await fetch(`http://127.0.0.1:${port}/api/auth/internal/external-sessions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ user_type: 'aionpro', external_user_id: email }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!this.isCurrentContext(context, generation)) throw new Error('AionCore identity changed during establishment');
    if (!sessionResponse.ok) {
      throw new Error(`AionCore session exchange failed (${sessionResponse.status})`);
    }

    const { accessToken, csrfToken, expiresAt } = coreSessionTokens(sessionResponse.headers);
    if (!accessToken || !csrfToken) {
      throw new Error('AionCore session exchange returned incomplete session data');
    }

    this.coreAccessToken = accessToken;
    this.coreCsrfToken = csrfToken;
    this.coreSessionExpiresAt = expiresAt;
  }

  private async ensureCoreSession(context: CoreIdentityContext, generation: number, force = false): Promise<void> {
    if (!this.isCurrentContext(context, generation)) throw new Error('AionCore identity changed during renewal');
    if (
      !force &&
      (this.coreSessionExpiresAt === undefined ||
        this.coreSessionExpiresAt > Date.now() + CORE_SESSION_RENEWAL_MARGIN_MS)
    )
      return;
    let pending = this.pendingSessionRenewal;
    if (pending?.context !== context || pending.generation !== generation) {
      pending = { context, generation, promise: this.renewCoreSession(context, generation) };
      this.pendingSessionRenewal = pending;
    }
    try {
      await pending.promise;
    } finally {
      if (this.pendingSessionRenewal === pending) this.pendingSessionRenewal = undefined;
    }
  }

  private async renewCoreSession(context: CoreIdentityContext, generation: number): Promise<void> {
    await this.cleanupOperation;
    if (!this.isCurrentContext(context, generation)) throw new Error('AionCore identity changed during renewal');
    const response = await fetch(`http://127.0.0.1:${context.port}/api/auth/internal/external-sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [BOOTSTRAP_SECRET_HEADER]: context.bootstrapSecret },
      body: JSON.stringify({ user_type: 'aionpro', external_user_id: context.email }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!this.isCurrentContext(context, generation)) throw new Error('AionCore identity changed during renewal');
    if (!response.ok) throw new Error(`AionCore session renewal failed (${response.status})`);
    const { accessToken, csrfToken, expiresAt } = coreSessionTokens(response.headers);
    if (!accessToken || !csrfToken) throw new Error('AionCore session renewal returned incomplete session data');
    this.coreAccessToken = accessToken;
    this.coreCsrfToken = csrfToken;
    this.coreSessionExpiresAt = expiresAt;
    this.remoteIdentityCache = undefined;
  }

  private async fetchWithIdentity(
    url: string,
    init: RequestInit | undefined,
    context: CoreIdentityContext | undefined,
    generation: number
  ): Promise<Response> {
    if (context && isBackendUrl(url, context.port) && this.isCurrentContext(context, generation)) {
      await this.ensureCoreSession(context, generation);
      if (!this.isCurrentContext(context, generation)) throw new Error('AionCore identity changed during request');
    }
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const authorizedHeaders = addCoreAuthorization(
      url,
      headers,
      this.getAuthenticatedBackendPort(),
      this.coreAccessToken,
      this.coreCsrfToken
    );
    const fetchHeaders = new Headers();
    for (const [name, value] of Object.entries(authorizedHeaders)) {
      fetchHeaders.set(name, Array.isArray(value) ? value.join(', ') : value);
    }
    return fetch(url, {
      ...init,
      headers: fetchHeaders,
    });
  }

  async fetch(url: string, init?: RequestInit): Promise<Response> {
    return this.fetchWithIdentity(url, init, this.identityContext, this.identityGeneration);
  }

  /** Bind a long-running desktop operation to its original account and Core instance. */
  async captureRequestContext(): Promise<CoreRequestContext> {
    const context = this.identityContext;
    const generation = this.identityGeneration;
    if (!context || !this.isCurrentContext(context, generation)) {
      throw new Error('The desktop identity is unavailable');
    }
    const identity = await this.getRemoteIdentity();
    if (!identity || !this.isCurrentContext(context, generation)) {
      throw new Error('The desktop identity changed during context capture');
    }
    const assertCurrent = () => {
      if (!this.isCurrentContext(context, generation)) throw new Error('The desktop identity changed');
    };
    return {
      scope: identity.id,
      generation: `${generation}:${context.port}`,
      assertCurrent,
      fetch: async (pathname, init) => {
        assertCurrent();
        if (!pathname.startsWith('/api/') || pathname.startsWith('//') || /[\\?#]/.test(pathname)) {
          throw new Error('An absolute Core API path is required');
        }
        const response = await this.fetchWithIdentity(
          `http://127.0.0.1:${context.port}${pathname}`,
          init,
          context,
          generation
        );
        assertCurrent();
        return response;
      },
    };
  }

  /** Read the active desktop identity without exposing its credentials. */
  async getRemoteIdentity(): Promise<CoreRemoteIdentity | null> {
    const context = this.identityContext;
    const generation = this.identityGeneration;
    if (!context || !this.coreAccessToken || !this.isCurrentContext(context, generation)) return null;
    try {
      await this.ensureCoreSession(context, generation);
    } catch (error) {
      if (!this.isCurrentContext(context, generation)) return null;
      throw error;
    }
    if (!this.isCurrentContext(context, generation)) return null;
    const cached = this.remoteIdentityCache;
    if (cached?.context === context && cached.generation === generation && cached.expiresAt > Date.now()) {
      return { ...cached.identity };
    }
    let pending = this.pendingRemoteIdentity;
    if (pending?.context !== context || pending.generation !== generation) {
      pending = { context, generation, promise: this.readRemoteIdentity(context, generation) };
      this.pendingRemoteIdentity = pending;
    }
    try {
      const identity = await pending.promise;
      if (!this.isCurrentContext(context, generation)) return null;
      return identity ? { ...identity } : null;
    } catch (error) {
      if (!this.isCurrentContext(context, generation)) return null;
      throw error;
    } finally {
      if (this.pendingRemoteIdentity === pending) this.pendingRemoteIdentity = undefined;
    }
  }

  private async readRemoteIdentity(
    context: CoreIdentityContext,
    generation: number
  ): Promise<CoreRemoteIdentity | null> {
    let response = await this.fetch(`http://127.0.0.1:${context.port}/api/auth/user`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!this.isCurrentContext(context, generation)) return null;
    if (response.status === 401) {
      await this.ensureCoreSession(context, generation, true);
      if (!this.isCurrentContext(context, generation)) return null;
      response = await this.fetch(`http://127.0.0.1:${context.port}/api/auth/user`, {
        signal: AbortSignal.timeout(10_000),
      });
      if (!this.isCurrentContext(context, generation)) return null;
    }
    if (!response.ok) throw new Error(`AionCore identity read failed (${response.status})`);
    const body = (await response.json()) as { user?: { id?: string; username?: string } };
    if (!this.isCurrentContext(context, generation)) return null;
    if (!body.user?.id) throw new Error('AionCore identity read returned incomplete identity data');
    const identity = { id: body.user.id, username: body.user.username || context.email, email: context.email };
    // This caches only public identity, never a browser/Core credential. Core
    // still validates its JWT on every proxied request. Failed reads remain
    // retryable instead of being mistaken for a desktop logout.
    this.remoteIdentityCache = { context, generation, identity, expiresAt: Date.now() + REMOTE_IDENTITY_CACHE_MS };
    return identity;
  }

  /** Mint a backend credential kept exclusively inside the remote gateway. */
  async createRemoteSession(expectedIdentity: CoreRemoteIdentity): Promise<CoreRemoteSession> {
    const context = this.identityContext;
    const generation = this.identityGeneration;
    if (!context || !this.coreAccessToken) throw new Error('The desktop identity is unavailable for remote pairing');
    const identity = await this.getRemoteIdentity();
    if (!this.isCurrentContext(context, generation))
      throw new Error('The desktop identity changed during remote pairing');
    if (!identity || identity.id !== expectedIdentity.id) {
      throw new Error('The desktop identity is unavailable for remote pairing');
    }
    const url = `http://127.0.0.1:${context.port}/api/auth/internal/external-sessions`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [BOOTSTRAP_SECRET_HEADER]: context.bootstrapSecret },
      body: JSON.stringify({ user_type: 'aionpro', external_user_id: context.email }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!this.isCurrentContext(context, generation))
      throw new Error('The desktop identity changed during remote pairing');
    if (!response.ok) throw new Error(`Remote Core session exchange failed (${response.status})`);
    const body = (await response.json()) as { data?: { user?: { id?: string } } };
    const { accessToken, csrfToken, expiresAt } = coreSessionTokens(response.headers);
    if (
      !accessToken ||
      !csrfToken ||
      body.data?.user?.id !== identity.id ||
      !this.isCurrentContext(context, generation)
    ) {
      throw new Error('The desktop identity changed during remote pairing');
    }
    return {
      identity,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'x-csrf-token': csrfToken,
        Cookie: `${CORE_CSRF_COOKIE}=${csrfToken}`,
      },
    };
  }

  async clear(): Promise<void> {
    const context = this.identityContext;
    const previousCleanup = this.cleanupOperation;
    // Revoke local authority synchronously, before waiting for gateway teardown
    // or Core. In-flight establishment and pairing results now belong to an old epoch.
    this.invalidateIdentity();
    const operation = this.clearIdentitySessions(context, previousCleanup);
    this.cleanupOperation = operation.catch((): void => {});
    await operation;
  }

  private async clearIdentitySessions(
    context: CoreIdentityContext | undefined,
    previousCleanup: Promise<void>
  ): Promise<void> {
    try {
      await previousCleanup;
      await this.options.onIdentityChanged?.();
    } finally {
      if (context) {
        try {
          await fetch(`http://127.0.0.1:${context.port}/api/auth/internal/external-sessions/revoke`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', [BOOTSTRAP_SECRET_HEADER]: context.bootstrapSecret },
            body: JSON.stringify({ user_type: 'aionpro', external_user_id: context.email }),
            signal: AbortSignal.timeout(10_000),
          });
        } catch {
          // Local credentials and gateway sessions are already revoked. The
          // old Core may have stopped; never revoke against a replacement Core.
        }
      }
    }
  }
}
