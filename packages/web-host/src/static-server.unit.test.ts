import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import { connect, type Socket } from 'node:net';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { startStaticServer, type StaticServerHandle } from './static-server.js';
import { RemoteAuthController } from './auth/index.js';

const PUBLIC_INGRESS = {
  origin: 'https://d-device.remote.huaqing.run',
  secret: 'a'.repeat(64),
  probeKey: 'b'.repeat(64),
  leaseId: 'lease-a',
};
const PUBLIC_HEADERS = { Host: new URL(PUBLIC_INGRESS.origin).host, 'x-aionui-tunnel-secret': PUBLIC_INGRESS.secret };

async function requestHttp(
  url: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const request = http.request(url, { ...options, agent: false }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => (body += chunk));
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }));
      response.on('error', reject);
    });
    request.on('error', reject);
    request.end(options.body);
  });
}

async function pairRemoteBrowser(
  server: StaticServerHandle,
  controller: RemoteAuthController,
  headers: Record<string, string> = {}
): Promise<string> {
  const status = await requestHttp(`${server.localUrl}/api/auth/status`, { headers });
  const cookie = status.headers['set-cookie']?.map((entry) => entry.split(';')[0]).join('; ') ?? '';
  const csrf = /hqbuddy-webui-csrf=([^;]+)/.exec(cookie)?.[1];
  if (!csrf) throw new Error('Pairing status returned no CSRF cookie');
  const pairingCode = await controller.createPairingCode();
  const paired = await requestHttp(`${server.localUrl}/api/webui/pair`, {
    method: 'POST',
    headers: {
      Origin: server.localUrl,
      Cookie: cookie,
      'x-csrf-token': csrf,
      'content-type': 'application/json',
      ...headers,
    },
    body: JSON.stringify({ code: pairingCode.code }),
  });
  if (paired.status !== 200) throw new Error(`Remote pairing failed (${paired.status})`);
  return paired.headers['set-cookie']?.map((entry) => entry.split(';')[0]).join('; ') ?? '';
}

async function mkRendererFixture(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ws-static-'));
  await fs.writeFile(path.join(dir, 'index.html'), '<!doctype html><title>root</title>');
  await fs.mkdir(path.join(dir, 'assets'));
  await fs.writeFile(path.join(dir, 'assets', 'main.js'), 'console.log("hi")');
  return dir;
}

async function startMockBackend(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<{ port: number; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

describe('static-server', () => {
  let handle: StaticServerHandle | null = null;
  let stopBackend: (() => Promise<void>) | null = null;
  let staticDir = '';

  beforeEach(async () => {
    staticDir = await mkRendererFixture();
  });

  afterEach(async () => {
    if (handle) {
      await handle.stop();
      handle = null;
    }
    if (stopBackend) {
      await stopBackend();
      stopBackend = null;
    }
    await fs.rm(staticDir, { recursive: true, force: true });
  });

  it('serves static index.html at /', async () => {
    const backend = await startMockBackend((_req, res) => res.end('nope'));
    stopBackend = backend.close;
    handle = await startStaticServer({ staticDir, backendPort: backend.port, port: 0 });
    const r = await fetch(`${handle.localUrl}/`);
    expect(r.status).toBe(200);
    const text = await r.text();
    expect(text).toContain('<title>root</title>');
  });

  it('SPA fallback: /chat/123 returns index.html', async () => {
    const backend = await startMockBackend((_req, res) => res.end('nope'));
    stopBackend = backend.close;
    handle = await startStaticServer({ staticDir, backendPort: backend.port, port: 0 });
    const r = await fetch(`${handle.localUrl}/chat/123`);
    expect(r.status).toBe(200);
    expect(await r.text()).toContain('<title>root</title>');
  });

  it('static asset /assets/main.js served', async () => {
    const backend = await startMockBackend((_req, res) => res.end('nope'));
    stopBackend = backend.close;
    handle = await startStaticServer({ staticDir, backendPort: backend.port, port: 0 });
    const r = await fetch(`${handle.localUrl}/assets/main.js`);
    expect(r.status).toBe(200);
    expect(await r.text()).toContain('hi');
  });

  it('/api/* reverse-proxies to backend', async () => {
    const backend = await startMockBackend((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ path: req.url, method: req.method }));
    });
    stopBackend = backend.close;
    handle = await startStaticServer({ staticDir, backendPort: backend.port, port: 0 });
    const r = await fetch(`${handle.localUrl}/api/anything`);
    expect(r.status).toBe(200);
    const json = (await r.json()) as { path: string };
    expect(json.path).toBe('/api/anything');
  });

  it('/login reverse-proxies to backend (no local handler)', async () => {
    const backend = await startMockBackend((req, res) => {
      if (req.url === '/login' && req.method === 'POST') {
        res.writeHead(200, {
          'content-type': 'application/json',
          'set-cookie': 'aionui-session=backend-token; Path=/; HttpOnly',
        });
        res.end(JSON.stringify({ success: true, proxied: true }));
        return;
      }
      res.writeHead(404).end();
    });
    stopBackend = backend.close;
    handle = await startStaticServer({ staticDir, backendPort: backend.port, port: 0 });

    const r = await fetch(`${handle.localUrl}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'anything' }),
    });
    expect(r.status).toBe(200);
    expect(r.headers.get('set-cookie')).toMatch(/aionui-session=backend-token/);
    const json = (await r.json()) as { proxied: boolean };
    expect(json.proxied).toBe(true);
  });

  it('/api/auth/user reverse-proxies to backend (no local handler)', async () => {
    const backend = await startMockBackend((req, res) => {
      if (req.url === '/api/auth/user' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: true, user: { username: 'from-backend', id: 'from-backend' } }));
        return;
      }
      res.writeHead(404).end();
    });
    stopBackend = backend.close;
    handle = await startStaticServer({ staticDir, backendPort: backend.port, port: 0 });

    const r = await fetch(`${handle.localUrl}/api/auth/user`);
    expect(r.status).toBe(200);
    const json = (await r.json()) as { user: { username: string } };
    expect(json.user.username).toBe('from-backend');
  });

  it('/logout reverse-proxies to backend (no local handler)', async () => {
    const backend = await startMockBackend((req, res) => {
      if (req.url === '/logout' && req.method === 'POST') {
        res.writeHead(200, {
          'content-type': 'application/json',
          'set-cookie': 'aionui-session=; Path=/; Max-Age=0',
        });
        res.end(JSON.stringify({ success: true, proxied: true }));
        return;
      }
      res.writeHead(404).end();
    });
    stopBackend = backend.close;
    handle = await startStaticServer({ staticDir, backendPort: backend.port, port: 0 });

    const r = await fetch(`${handle.localUrl}/logout`, { method: 'POST' });
    expect(r.status).toBe(200);
    expect(r.headers.get('set-cookie')).toMatch(/Max-Age=0/);
  });

  it('/api proxy returns 502 when backend unreachable', async () => {
    // allocate a port then free it
    const placeholder = await startMockBackend((_req, res) => res.end());
    const freePort = placeholder.port;
    await placeholder.close();

    handle = await startStaticServer({ staticDir, backendPort: freePort, port: 0 });
    const r = await fetch(`${handle.localUrl}/api/anything`);
    expect(r.status).toBe(502);
  });

  it('/ws WebSocket upgrade is spliced to backend and 101 is relayed', async () => {
    // Mock backend that accepts any WebSocket upgrade and replies with 101.
    // We don't run a real ws protocol — just verify the upgrade response makes
    // it back through the TCP-splice proxy. This is the exact regression path
    // that bun 1.3's http-compat upgrade handler broke.
    const { createHash } = await import('node:crypto');
    const net = await import('node:net');
    const httpMod = await import('node:http');
    const backendServer = httpMod.createServer();
    backendServer.on('upgrade', (req, socket) => {
      const wsKey = (req.headers['sec-websocket-key'] as string) || '';
      const accept = createHash('sha1')
        .update(wsKey + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
        .digest('base64');
      socket.write('HTTP/1.1 101 Switching Protocols\r\n');
      socket.write('Upgrade: websocket\r\n');
      socket.write('Connection: Upgrade\r\n');
      socket.write(`Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
      // Send a single 0-length WS text frame as a liveness marker then close.
      socket.write(Buffer.from([0x81, 0x00]));
      socket.end();
    });
    await new Promise<void>((r) => backendServer.listen(0, '127.0.0.1', () => r()));
    stopBackend = () => new Promise<void>((r) => backendServer.close(() => r()));
    const backendPort = (backendServer.address() as { port: number }).port;

    handle = await startStaticServer({ staticDir, backendPort, port: 0 });

    // Speak raw HTTP/1.1 upgrade over a TCP socket against the public listener.
    const { port: publicPort } = handle;
    const status: string = await new Promise((resolve, reject) => {
      const sock = net.connect({ host: '127.0.0.1', port: publicPort }, () => {
        sock.write(
          'GET /ws HTTP/1.1\r\n' +
            `Host: 127.0.0.1:${publicPort}\r\n` +
            'Upgrade: websocket\r\n' +
            'Connection: Upgrade\r\n' +
            'Sec-WebSocket-Version: 13\r\n' +
            'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
            '\r\n'
        );
      });
      let buf = Buffer.alloc(0);
      sock.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        const headEnd = buf.indexOf('\r\n\r\n');
        if (headEnd >= 0) {
          const firstLine = buf.slice(0, buf.indexOf(0x0a)).toString('ascii');
          sock.destroy();
          resolve(firstLine.trim());
        }
      });
      sock.on('error', reject);
      setTimeout(() => {
        sock.destroy();
        reject(new Error('timeout waiting for 101'));
      }, 3000).unref();
    });
    expect(status).toMatch(/HTTP\/1\.1 101/i);
  });

  it('/api/stt/stream WebSocket upgrade is spliced to backend and 101 is relayed', async () => {
    // Same as /ws test but for STT streaming endpoint.
    const { createHash } = await import('node:crypto');
    const net = await import('node:net');
    const httpMod = await import('node:http');
    const backendServer = httpMod.createServer();
    backendServer.on('upgrade', (req, socket) => {
      const wsKey = (req.headers['sec-websocket-key'] as string) || '';
      const accept = createHash('sha1')
        .update(wsKey + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
        .digest('base64');
      socket.write('HTTP/1.1 101 Switching Protocols\r\n');
      socket.write('Upgrade: websocket\r\n');
      socket.write('Connection: Upgrade\r\n');
      socket.write(`Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
      socket.write(Buffer.from([0x81, 0x00]));
      socket.end();
    });
    await new Promise<void>((r) => backendServer.listen(0, '127.0.0.1', () => r()));
    stopBackend = () => new Promise<void>((r) => backendServer.close(() => r()));
    const backendPort = (backendServer.address() as { port: number }).port;

    handle = await startStaticServer({ staticDir, backendPort, port: 0 });

    const { port: publicPort } = handle;
    const status: string = await new Promise((resolve, reject) => {
      const sock = net.connect({ host: '127.0.0.1', port: publicPort }, () => {
        sock.write(
          'GET /api/stt/stream HTTP/1.1\r\n' +
            `Host: 127.0.0.1:${publicPort}\r\n` +
            'Upgrade: websocket\r\n' +
            'Connection: Upgrade\r\n' +
            'Sec-WebSocket-Version: 13\r\n' +
            'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
            '\r\n'
        );
      });
      let buf = Buffer.alloc(0);
      sock.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        const headEnd = buf.indexOf('\r\n\r\n');
        if (headEnd >= 0) {
          const firstLine = buf.slice(0, buf.indexOf(0x0a)).toString('ascii');
          sock.destroy();
          resolve(firstLine.trim());
        }
      });
      sock.on('error', reject);
      setTimeout(() => {
        sock.destroy();
        reject(new Error('timeout waiting for 101'));
      }, 3000).unref();
    });
    expect(status).toMatch(/HTTP\/1\.1 101/i);
  });

  it('/api/stt/stream with query params is spliced to backend', async () => {
    const { createHash } = await import('node:crypto');
    const net = await import('node:net');
    const httpMod = await import('node:http');
    const backendServer = httpMod.createServer();
    backendServer.on('upgrade', (req, socket) => {
      const wsKey = (req.headers['sec-websocket-key'] as string) || '';
      const accept = createHash('sha1')
        .update(wsKey + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
        .digest('base64');
      socket.write('HTTP/1.1 101 Switching Protocols\r\n');
      socket.write('Upgrade: websocket\r\n');
      socket.write('Connection: Upgrade\r\n');
      socket.write(`Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
      socket.write(Buffer.from([0x81, 0x00]));
      socket.end();
    });
    await new Promise<void>((r) => backendServer.listen(0, '127.0.0.1', () => r()));
    stopBackend = () => new Promise<void>((r) => backendServer.close(() => r()));
    const backendPort = (backendServer.address() as { port: number }).port;

    handle = await startStaticServer({ staticDir, backendPort, port: 0 });

    const { port: publicPort } = handle;
    const status: string = await new Promise((resolve, reject) => {
      const sock = net.connect({ host: '127.0.0.1', port: publicPort }, () => {
        sock.write(
          'GET /api/stt/stream?lang=en&model=default HTTP/1.1\r\n' +
            `Host: 127.0.0.1:${publicPort}\r\n` +
            'Upgrade: websocket\r\n' +
            'Connection: Upgrade\r\n' +
            'Sec-WebSocket-Version: 13\r\n' +
            'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
            '\r\n'
        );
      });
      let buf = Buffer.alloc(0);
      sock.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        const headEnd = buf.indexOf('\r\n\r\n');
        if (headEnd >= 0) {
          const firstLine = buf.slice(0, buf.indexOf(0x0a)).toString('ascii');
          sock.destroy();
          resolve(firstLine.trim());
        }
      });
      sock.on('error', reject);
      setTimeout(() => {
        sock.destroy();
        reject(new Error('timeout waiting for 101'));
      }, 3000).unref();
    });
    expect(status).toMatch(/HTTP\/1\.1 101/i);
  });

  it('POST body with a large payload is fully forwarded to backend (no byte drop during splice)', async () => {
    // Regression for #4058: WebUI uploads hang forever at 100%. When the routing
    // decision fired on the first chunk, the pre-router removed its 'data'
    // listener but left the socket in flowing mode; body bytes arriving before
    // the async `client.pipe(upstream)` was wired had no consumer and were
    // silently dropped. The backend then waited forever for the missing bytes,
    // so the browser upload sat at 100% and never returned. A body large enough
    // to span multiple TCP segments reproduces the race deterministically.
    const BODY_LEN = 512 * 1024; // 512 KB — spans several TCP segments

    const backend = await startMockBackend((req, res) => {
      let received = 0;
      req.on('data', (chunk: Buffer) => {
        received += chunk.length;
      });
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ received }));
      });
    });
    stopBackend = backend.close;
    handle = await startStaticServer({ staticDir, backendPort: backend.port, port: 0 });

    const { port: publicPort } = handle;
    const body = Buffer.alloc(BODY_LEN, 0x61); // 512 KB of 'a'

    const received: number = await new Promise((resolve, reject) => {
      const request = http.request(
        {
          host: '127.0.0.1',
          port: publicPort,
          method: 'POST',
          path: '/api/fs/upload',
          headers: {
            'content-type': 'application/octet-stream',
            'content-length': BODY_LEN,
          },
        },
        (res) => {
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (c) => {
            raw += c;
          });
          res.on('end', () => {
            try {
              resolve((JSON.parse(raw) as { received: number }).received);
            } catch (e) {
              reject(e as Error);
            }
          });
        }
      );
      request.on('error', reject);
      request.setTimeout(5000, () => {
        request.destroy(new Error('timeout: backend never received the full body (bytes dropped in splice)'));
      });
      request.end(body);
    });

    expect(received).toBe(BODY_LEN);
  });

  it('network URL populated only when allowRemote=true', async () => {
    const backend = await startMockBackend((_req, res) => res.end('nope'));
    stopBackend = backend.close;
    const h1 = await startStaticServer({
      staticDir,
      backendPort: backend.port,
      port: 0,
      allowRemote: false,
    });
    expect(h1.networkUrl).toBeUndefined();
    await h1.stop();

    const h2 = await startStaticServer({
      staticDir,
      backendPort: backend.port,
      port: 0,
      allowRemote: true,
    });
    // may still be undefined on CI machines without a LAN interface
    expect(typeof h2.networkUrl === 'string' || h2.networkUrl === undefined).toBe(true);
    await h2.stop();
  });

  it.each(['local', 'public'])(
    'requires %s pairing and proxies only server-owned credentials without leaking Core cookies',
    async (transport) => {
      let backendRequests = 0;
      const identity = { id: 'owner', username: 'Owner' };
      const backend = await startMockBackend((req, res) => {
        backendRequests++;
        res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'aionui-session=private-core-cookie' });
        res.end(JSON.stringify(req.headers));
      });
      stopBackend = backend.close;
      const controller = new RemoteAuthController({
        getIdentity: async () => identity,
        createBackendSession: async () => ({
          identity,
          headers: {
            Authorization: 'Bearer trusted-core-token',
            Cookie: 'aionui-csrf-token=trusted-csrf',
            'x-csrf-token': 'trusted-csrf',
          },
        }),
      });
      handle = await startStaticServer({
        staticDir,
        backendPort: backend.port,
        port: 0,
        remoteAuth: controller,
      });
      const ingressHeaders = transport === 'public' ? { ...PUBLIC_HEADERS, Origin: PUBLIC_INGRESS.origin } : {};
      if (transport === 'public') controller.setPublicIngress(PUBLIC_INGRESS);
      const denied = await requestHttp(`${handle.localUrl}/api/private`, {
        headers: { ...ingressHeaders, Authorization: 'Bearer attacker' },
      });
      expect({ status: denied.status, backendRequests }).toEqual({ status: 401, backendRequests: 0 });
      const cookie = await pairRemoteBrowser(handle, controller, ingressHeaders);
      const accepted = await requestHttp(`${handle.localUrl}/api/private`, {
        headers: {
          Cookie: `${cookie}; aionui-session=attacker`,
          Authorization: 'Bearer attacker',
          'x-csrf-token': 'attacker',
          'x-aioncore-bootstrap-secret': 'attacker',
          'x-aionui-runtime-token': 'attacker',
          ...ingressHeaders,
        },
      });
      expect(JSON.parse(accepted.body)).toMatchObject({
        authorization: 'Bearer trusted-core-token',
        cookie: 'aionui-csrf-token=trusted-csrf',
        'x-csrf-token': 'trusted-csrf',
      });
      expect({
        bootstrap: JSON.parse(accepted.body)['x-aioncore-bootstrap-secret'],
        runtime: JSON.parse(accepted.body)['x-aionui-runtime-token'],
        cookie: accepted.headers['set-cookie'],
        tunnel: JSON.parse(accepted.body)['x-aionui-tunnel-secret'],
      }).toEqual({ bootstrap: undefined, runtime: undefined, cookie: undefined, tunnel: undefined });
    }
  );

  it.each(['/api/auth/internal/external-sessions', '/api/webui/reset-password', '/api/%69nternal/admin', '/login'])(
    'does not expose privileged route %s through the remote gateway',
    async (route) => {
      let backendRequests = 0;
      const backend = await startMockBackend((_req, res) => {
        backendRequests++;
        res.end();
      });
      stopBackend = backend.close;
      const controller = new RemoteAuthController({
        getIdentity: async () => ({ id: 'owner', username: 'Owner' }),
        createBackendSession: async () => {
          throw new Error('unreachable');
        },
      });
      handle = await startStaticServer({
        staticDir,
        backendPort: backend.port,
        port: 0,
        remoteAuth: controller,
      });
      const response = await requestHttp(`${handle.localUrl}${route}`);
      expect(response.status).toBe(403);
      expect(backendRequests).toBe(0);
    }
  );

  it.each(['local', 'public'])(
    'authenticates %s WebSocket upgrades and closes them when their ingress stops',
    async (transport) => {
      const backendServer = http.createServer();
      let upgradedHeaders: http.IncomingHttpHeaders | undefined;
      let upgradedSocket: Socket | undefined;
      backendServer.on('upgrade', (req, socket) => {
        upgradedSocket = socket;
        upgradedHeaders = req.headers;
        socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
        socket.resume();
      });
      await new Promise<void>((resolve) => backendServer.listen(0, '127.0.0.1', resolve));
      stopBackend = () => {
        upgradedSocket?.destroy();
        return new Promise<void>((resolve) => backendServer.close(() => resolve()));
      };
      const identity = { id: 'owner', username: 'Owner' };
      const controller = new RemoteAuthController({
        getIdentity: async () => identity,
        createBackendSession: async () => ({
          identity,
          headers: {
            Authorization: 'Bearer trusted-core-token',
            Cookie: 'aionui-csrf-token=trusted-csrf',
            'x-csrf-token': 'trusted-csrf',
          },
        }),
      });
      handle = await startStaticServer({
        staticDir,
        backendPort: (backendServer.address() as AddressInfo).port,
        port: 0,
        remoteAuth: controller,
      });
      const ingressHeaders = transport === 'public' ? { ...PUBLIC_HEADERS, Origin: PUBLIC_INGRESS.origin } : {};
      if (transport === 'public') controller.setPublicIngress(PUBLIC_INGRESS);
      const cookie = await pairRemoteBrowser(handle, controller, ingressHeaders);
      const socket = connect({ host: '127.0.0.1', port: handle.port });
      await once(socket, 'connect');
      socket.write(
        `GET /ws HTTP/1.1\r\nHost: ${transport === 'public' ? PUBLIC_HEADERS.Host : `127.0.0.1:${handle.port}`}\r\nOrigin: ${transport === 'public' ? PUBLIC_INGRESS.origin : handle.localUrl}\r\n${transport === 'public' ? `X-AionUi-Tunnel-Secret: ${PUBLIC_INGRESS.secret}\r\n` : ''}Cookie: ${cookie}\r\nAuthorization: Bearer attacker\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`
      );
      const [data] = await once(socket, 'data');
      expect(data.toString()).toContain('101 Switching Protocols');
      expect(upgradedHeaders).toMatchObject({
        authorization: 'Bearer trusted-core-token',
        cookie: 'aionui-csrf-token=trusted-csrf',
        'x-csrf-token': 'trusted-csrf',
      });
      expect(upgradedHeaders?.['x-aionui-tunnel-secret']).toBeUndefined();
      const closed = once(socket, 'close');
      if (transport === 'public') controller.setPublicIngress(null);
      else await controller.stop();
      await closed;
    }
  );

  it('rejects unpaired WebSocket upgrades before reaching Core', async () => {
    const controller = new RemoteAuthController({
      getIdentity: async () => ({ id: 'owner', username: 'Owner' }),
      createBackendSession: async () => {
        throw new Error('unreachable');
      },
    });
    handle = await startStaticServer({ staticDir, backendPort: 1, port: 0, remoteAuth: controller });
    const socket = connect({ host: '127.0.0.1', port: handle.port });
    await once(socket, 'connect');
    const response = once(socket, 'data');
    socket.write(
      `GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${handle.port}\r\nOrigin: ${handle.localUrl}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`
    );
    const [data] = await response;
    expect(data.toString()).toContain('401 Unauthorized');
    socket.destroy();
  });

  it('stops without waiting for idle TCP clients', async () => {
    handle = await startStaticServer({ staticDir, backendPort: 1, port: 0 });
    const socket = connect({ host: '127.0.0.1', port: handle.port });
    await once(socket, 'connect');
    const closed = once(socket, 'close');
    await handle.stop();
    handle = null;
    await closed;
  });
});
