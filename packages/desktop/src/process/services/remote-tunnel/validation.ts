const DOMAIN = 'remote.huaqing.run';
const SERVER = 'tunnel.remote.huaqing.run';

export type TunnelAccess = { baseUrl: string; token: string; deviceId: string };
export type TunnelConfig = {
  enabled: true;
  environment: 'remote';
  domain: string;
  serverAddr: string;
  serverPort: 443;
  transport: 'tcp';
  renewAfterSeconds: 30;
  leaseTTLSeconds: 120;
};
export type TunnelLease = {
  leaseId: string;
  publicUrl: string;
  subdomain: string;
  proxyName: string;
  serverAddr: string;
  serverPort: 443;
  transport: 'tcp';
  credential: string;
  expiresAt: string;
  renewAfterSeconds: 30;
};
export type PublicIngress = { origin: string; secret: string; probeKey: string; leaseId: string };

export class TunnelError extends Error {
  constructor(
    public readonly code: string,
    public readonly retryable = false
  ) {
    super(code);
    this.name = 'TunnelError';
  }
}

export function validateTunnelAccess(access: TunnelAccess): URL {
  const base = new URL(access.baseUrl);
  const localDevelopment =
    base.protocol === 'http:' && (base.hostname === '127.0.0.1' || base.hostname === 'localhost');
  if (
    (!localDevelopment && base.protocol !== 'https:') ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    !access.token ||
    !access.deviceId
  ) {
    throw new TunnelError('invalidConfiguration');
  }
  return base;
}

export function validateTunnelConfig(value: unknown): TunnelConfig | null {
  if (!value || typeof value !== 'object') throw new TunnelError('invalidConfiguration');
  const config = value as Record<string, unknown>;
  if (config.enabled === false) return null;
  if (
    config.enabled !== true ||
    config.environment !== 'remote' ||
    config.domain !== DOMAIN ||
    config.serverAddr !== SERVER ||
    config.serverPort !== 443 ||
    config.transport !== 'tcp' ||
    config.renewAfterSeconds !== 30 ||
    config.leaseTTLSeconds !== 120
  ) {
    throw new TunnelError('invalidConfiguration');
  }
  return config as TunnelConfig;
}

export function validateTunnelLease(value: unknown, now: number, previous?: TunnelLease): TunnelLease {
  if (!value || typeof value !== 'object') throw new TunnelError('invalidConfiguration');
  const lease = value as Record<string, unknown>;
  const expires = typeof lease.expiresAt === 'string' ? Date.parse(lease.expiresAt) : NaN;
  if (
    typeof lease.leaseId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(lease.leaseId) ||
    typeof lease.subdomain !== 'string' ||
    !/^d-[a-z0-9]{16,52}$/.test(lease.subdomain) ||
    lease.proxyName !== 'webui-' + lease.leaseId ||
    lease.publicUrl !== 'https://' + lease.subdomain + '.' + DOMAIN ||
    lease.serverAddr !== SERVER ||
    lease.serverPort !== 443 ||
    lease.transport !== 'tcp' ||
    lease.renewAfterSeconds !== 30 ||
    typeof lease.credential !== 'string' ||
    lease.credential.length > 16384 ||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(lease.credential) ||
    !Number.isFinite(expires) ||
    expires <= now + 1000 ||
    expires > now + 125000
  ) {
    throw new TunnelError('invalidConfiguration');
  }
  if (
    previous &&
    (lease.leaseId !== previous.leaseId ||
      lease.subdomain !== previous.subdomain ||
      lease.publicUrl !== previous.publicUrl ||
      lease.proxyName !== previous.proxyName)
  ) {
    throw new TunnelError('invalidConfiguration');
  }
  return lease as TunnelLease;
}

/** Delay that releases timers immediately when the owning WebUI is stopped. */
export function tunnelDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
  });
}
