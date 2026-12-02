import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { RemoteTunnelStatus } from '@/common/types/remoteTunnel';
import {
  TunnelError,
  tunnelDelay,
  validateTunnelAccess,
  validateTunnelConfig,
  validateTunnelLease,
  type PublicIngress,
  type TunnelAccess,
  type TunnelLease,
} from './validation';

export type TunnelRuntime = {
  updateCredential: (credential: string) => Promise<void>;
  isProxyRunning: () => Promise<boolean>;
  close: () => Promise<void>;
};

type TunnelOptions = {
  getAccess: () => Promise<TunnelAccess | null>;
  createRuntime: (
    lease: TunnelLease,
    ingress: PublicIngress,
    port: number,
    deviceId: string,
    signal: AbortSignal
  ) => Promise<TunnelRuntime>;
  onStatus: (status: RemoteTunnelStatus) => void;
  fetch?: typeof fetch;
};

type ActiveTunnel = {
  controller: AbortController;
  instanceId: string;
  port: number;
  setIngress: (context: PublicIngress | null) => void;
  access?: TunnelAccess;
  lease?: TunnelLease;
  runtime?: TunnelRuntime;
  expiryTimer?: ReturnType<typeof setTimeout>;
  expired: boolean;
  task?: Promise<void>;
};

/** Owns one WebUI's lease and frpc, independently of local WebUI availability. */
export class RemoteTunnelService {
  private active?: ActiveTunnel;
  private status: RemoteTunnelStatus = { tunnelState: 'disabled' };
  private readonly fetcher: typeof fetch;

  constructor(private readonly options: TunnelOptions) {
    this.fetcher = options.fetch ?? fetch;
  }

  getStatus(): RemoteTunnelStatus {
    return { ...this.status };
  }

  start(port: number, setIngress: ActiveTunnel['setIngress']): void {
    if (this.active) throw new Error('Stop the previous tunnel before starting');
    const active: ActiveTunnel = {
      controller: new AbortController(),
      instanceId: randomUUID(),
      port,
      setIngress,
      expired: false,
    };
    this.active = active;
    this.publish(active, { tunnelState: 'authorizing' });
    active.task = this.run(active);
  }

  /** Invalidates browser ingress before any asynchronous network cleanup. */
  async stop(): Promise<void> {
    const active = this.active;
    this.active = undefined;
    this.status = { tunnelState: 'disabled' };
    if (!active) return;
    this.options.onStatus({ ...this.status });
    active.controller.abort();
    active.setIngress(null);
    clearTimeout(active.expiryTimer);
    const lease = active.lease;
    const access = active.access;
    await Promise.allSettled([
      active.runtime?.close(),
      lease && access
        ? this.request(
            access,
            '/api/aionui/remote-tunnels/leases/' + encodeURIComponent(lease.leaseId) + '/revoke',
            AbortSignal.timeout(1500),
            {
              environment: 'remote',
              instanceId: active.instanceId,
              idempotencyKey: randomUUID(),
            }
          )
        : Promise.resolve(),
    ]);
  }

  private publish(active: ActiveTunnel, status: RemoteTunnelStatus): void {
    if (this.active !== active || active.controller.signal.aborted) return;
    this.status = status;
    this.options.onStatus({ ...status });
  }

  private async request(
    access: TunnelAccess,
    pathname: string,
    signal: AbortSignal,
    body?: Record<string, unknown>
  ): Promise<unknown> {
    const base = validateTunnelAccess(access);
    const response = await this.fetcher(new URL(pathname, base), {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + access.token,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    });
    if (response.status === 401) throw new TunnelError('signInRequired');
    if (response.status === 403) throw new TunnelError('accessDenied');
    if (response.status === 404 && !body) throw new TunnelError('unavailable');
    if (response.status === 409) throw new TunnelError('waitingPreviousInstance', true);
    if (response.status === 410) throw new TunnelError('expired', true);
    if (!response.ok) throw new TunnelError('connectionFailed', response.status >= 500 || response.status === 429);
    const envelope = (await response.json()) as { success?: boolean; data?: unknown };
    if (envelope.success !== true || !envelope.data) throw new TunnelError('invalidConfiguration');
    return envelope.data;
  }

  private setExpiry(active: ActiveTunnel, lease: TunnelLease): void {
    clearTimeout(active.expiryTimer);
    active.expired = false;
    active.expiryTimer = setTimeout(
      () => {
        if (this.active !== active) return;
        active.expired = true;
        active.setIngress(null);
        void active.runtime?.close().catch(() => {});
        this.publish(active, { tunnelState: 'expired', tunnelErrorCode: 'expired' });
      },
      Math.max(0, Date.parse(lease.expiresAt) - Date.now())
    );
    active.expiryTimer.unref?.();
  }

  private async run(active: ActiveTunnel): Promise<void> {
    const signal = active.controller.signal;
    let failures = 0;
    let createKey = randomUUID();
    while (!signal.aborted) {
      if (active.lease && Date.parse(active.lease.expiresAt) <= Date.now()) createKey = randomUUID();
      try {
        const access = await this.options.getAccess();
        if (signal.aborted) break;
        if (!access) throw new TunnelError('signInRequired');
        active.access = access;
        const config = validateTunnelConfig(await this.request(access, '/api/aionui/remote-tunnels/config', signal));
        if (!config) {
          this.publish(active, { tunnelState: 'unavailable', tunnelErrorCode: 'unavailable' });
          return;
        }
        const lease = validateTunnelLease(
          await this.request(access, '/api/aionui/remote-tunnels/leases', signal, {
            environment: config.environment,
            instanceId: active.instanceId,
            idempotencyKey: createKey,
          }),
          Date.now()
        );
        if (signal.aborted) break;
        active.lease = lease;
        this.setExpiry(active, lease);
        const ingress: PublicIngress = {
          origin: lease.publicUrl,
          leaseId: lease.leaseId,
          secret: randomBytes(32).toString('hex'),
          probeKey: randomBytes(32).toString('hex'),
        };
        active.setIngress(ingress);
        this.publish(active, { tunnelState: 'connecting', leaseExpiresAt: lease.expiresAt });
        const runtime = await this.options.createRuntime(lease, ingress, active.port, access.deviceId, signal);
        active.runtime = runtime;
        if (signal.aborted || active.expired) {
          await runtime.close();
          if (active.expired) throw new TunnelError('expired', true);
          break;
        }
        const renewalInterval = config.renewAfterSeconds * 1000;
        let nextRenewal = Date.now() + renewalInterval;
        let renewalKey = randomUUID();
        let everReady = false;
        while (!signal.aborted) {
          if (active.expired || Date.parse(active.lease!.expiresAt) <= Date.now()) {
            throw new TunnelError('expired', true);
          }
          if (Date.now() >= nextRenewal) {
            try {
              const freshAccess = await this.options.getAccess();
              if (!freshAccess || freshAccess.baseUrl !== access.baseUrl || freshAccess.deviceId !== access.deviceId) {
                throw new TunnelError('signInRequired');
              }
              const renewed = validateTunnelLease(
                await this.request(
                  freshAccess,
                  '/api/aionui/remote-tunnels/leases/' + lease.leaseId + '/renew',
                  signal,
                  {
                    environment: config.environment,
                    instanceId: active.instanceId,
                    idempotencyKey: renewalKey,
                  }
                ),
                Date.now(),
                active.lease
              );
              if (signal.aborted || active.expired) break;
              await runtime.updateCredential(renewed.credential);
              if (signal.aborted || active.expired) throw new TunnelError('expired', true);
              active.lease = renewed;
              this.setExpiry(active, renewed);
              active.access = freshAccess;
              renewalKey = randomUUID();
              nextRenewal = Date.now() + renewalInterval - 1000 + Math.floor(Math.random() * 2000);
            } catch (error) {
              if (error instanceof TunnelError && (error.code === 'expired' || !error.retryable)) throw error;
              nextRenewal = Date.now() + 5000;
            }
          }
          let ready = false;
          try {
            if (await runtime.isProxyRunning()) {
              const challenge = randomBytes(24).toString('base64url');
              const response = await this.fetcher(lease.publicUrl + '/_aionui/tunnel-check', {
                headers: { 'X-AionUi-Probe-Challenge': challenge },
                redirect: 'error',
                signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
              });
              if (response.ok) {
                const body = (await response.json()) as { proof?: unknown };
                const expected = createHmac('sha256', ingress.probeKey)
                  .update(challenge + '|' + lease.leaseId)
                  .digest('hex');
                ready =
                  typeof body.proof === 'string' &&
                  /^[a-f0-9]{64}$/.test(body.proof) &&
                  timingSafeEqual(Buffer.from(body.proof), Buffer.from(expected));
              }
            }
          } catch (error) {
            if (error instanceof TunnelError) throw error;
            // Connectivity errors never bypass the authenticated public probe.
          }
          if (ready) {
            failures = 0;
            everReady = true;
          }
          this.publish(active, {
            tunnelState: ready ? 'ready' : everReady ? 'reconnecting' : 'checking',
            publicUrl: ready ? lease.publicUrl : undefined,
            leaseExpiresAt: active.lease!.expiresAt,
          });
          await tunnelDelay(ready ? 5000 : 1000, signal);
        }
      } catch (error) {
        if (signal.aborted) break;
        const known = error instanceof TunnelError ? error : new TunnelError('connectionFailed', true);
        if (known.code === 'expired') {
          active.expired = true;
          createKey = randomUUID();
        }
        this.publish(active, {
          tunnelState:
            known.code === 'unavailable'
              ? 'unavailable'
              : known.code === 'waitingPreviousInstance'
                ? 'waitingPreviousInstance'
                : known.code === 'expired'
                  ? 'expired'
                  : 'error',
          tunnelErrorCode: known.code,
        });
        if (!known.retryable) {
          await this.clearRuntime(active);
          return;
        }
      }
      await this.clearRuntime(active);
      if (signal.aborted) break;
      if (active.expired) createKey = randomUUID();
      try {
        await tunnelDelay(
          Math.min(30000, 1000 * 2 ** Math.min(failures++, 5)) + Math.floor(Math.random() * 250),
          signal
        );
      } catch {
        break;
      }
    }
  }

  private async clearRuntime(active: ActiveTunnel): Promise<void> {
    clearTimeout(active.expiryTimer);
    if (this.active === active) active.setIngress(null);
    await active.runtime?.close().catch(() => {});
    active.runtime = undefined;
  }
}
