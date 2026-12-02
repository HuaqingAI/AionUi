/**
 * WebUI static server.
 *
 * Serves out/renderer/ as the SPA and reverse-proxies /api/*, /ws, /api/stt/stream,
 * /login and /logout to aioncore. All auth goes to backend's aionui-auth crate;
 * /login and /logout are aionui-auth's top-level paths, the rest live under
 * /api/auth/*. /ws and /api/stt/stream are WebSocket/stream upgrades spliced at
 * TCP level; /api/stt/stream is the STT streaming endpoint.
 *
 * Design: Node native http + serve-handler. No Express. No business routes.
 */

import http, { type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { networkInterfaces } from 'node:os';
import net, { type Socket } from 'node:net';
import serveHandler from 'serve-handler';
import type { RemoteAuthController } from './auth/index.js';

export type StaticServerOptions = {
  staticDir: string;
  backendPort: number;
  port?: number;
  allowRemote?: boolean;
  remoteAuth?: RemoteAuthController;
};

export type StaticServerHandle = {
  port: number;
  url: string;
  localUrl: string;
  networkUrl?: string;
  lanIP?: string;
  stop: () => Promise<void>;
};

const DEFAULT_PORT = 25808;

// Ranges that are non-internal IPv4 yet never a reachable LAN address, so we
// must never advertise them as the WebUI access URL even when they are the only
// non-loopback interface present:
//   169.254.0.0/16  link-local / APIPA (host got no DHCP lease)
//   198.18.0.0/15   RFC 2544 benchmarking range — handed out by utility tunnels
//                   such as Cloudflare WARP; this is the address that showed up
//                   on a multi-NIC machine instead of the real LAN IP.
const isUnreachableLanRange = (addr: string): boolean => addr.startsWith('169.254.') || /^198\.(18|19)\./.test(addr);

// Rank candidate LAN addresses by how likely they are the network the user
// actually reaches the desktop on. Lower is better. Private (RFC 1918) home /
// office ranges win over anything else; 192.168/16 is the most common LAN, then
// the 172.16/12 block, then 10/8 (frequently carved up by VPNs / corp routing).
const rankLanCandidate = (addr: string): number => {
  if (addr.startsWith('192.168.')) return 0;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(addr)) return 1;
  if (addr.startsWith('10.')) return 2;
  return 3;
};

// Pick the best LAN IPv4 to advertise. Pure over the interface map so it can be
// unit-tested against real multi-NIC layouts. Iterating and returning the first
// non-internal hit (the old behavior) picks whatever the OS lists first, which
// on a multi-NIC box can be a VPN / benchmark adapter rather than the LAN.
export function pickLanIP(nets: ReturnType<typeof networkInterfaces>): string | null {
  const candidates: { address: string; rank: number }[] = [];
  for (const name of Object.keys(nets)) {
    for (const iface of nets[name] || []) {
      if (iface.family !== 'IPv4' || iface.internal) continue;
      if (isUnreachableLanRange(iface.address)) continue;
      // Host-only adapters cannot be reached by a phone on the physical LAN.
      const virtualAdapter = /vmware|virtualbox|vbox|docker|hyper-v|vethernet|\bwsl\b/i.test(name);
      candidates.push({ address: iface.address, rank: rankLanCandidate(iface.address) + (virtualAdapter ? 10 : 0) });
    }
  }
  // Stable sort keeps OS interface order among equally-ranked addresses (e.g. a
  // physical NIC listed before a VPN when both are 10/8).
  candidates.sort((a, b) => a.rank - b.rank);
  return candidates[0]?.address ?? null;
}

function getLanIP(): string | null {
  return pickLanIP(networkInterfaces());
}

function coreProxyHeaders(
  headers: IncomingMessage['headers'],
  backendPort: number,
  authorization?: Record<string, string>
): IncomingMessage['headers'] {
  const result = { ...headers };
  if (authorization) {
    for (const name of Object.keys(result)) {
      if (
        ['authorization', 'cookie', 'x-csrf-token', 'proxy-authorization', 'forwarded', 'x-api-key'].includes(name) ||
        name.startsWith('x-aioncore-') ||
        name.startsWith('x-aionui-') ||
        name.startsWith('x-forwarded-')
      ) {
        delete result[name];
      }
    }
    for (const [name, value] of Object.entries(authorization)) result[name.toLowerCase()] = value;
  }
  result.host = `127.0.0.1:${backendPort}`;
  return result;
}

function trackConnection(connections: Set<Socket>, socket: Socket): void {
  connections.add(socket);
  socket.once('close', () => connections.delete(socket));
}

function forwardToBackend(
  req: IncomingMessage,
  res: ServerResponse,
  backendPort: number,
  connections: Set<Socket>,
  authorization?: Record<string, string>
): void {
  const options: http.RequestOptions = {
    hostname: '127.0.0.1',
    port: backendPort,
    path: req.url,
    method: req.method,
    headers: coreProxyHeaders(req.headers, backendPort, authorization),
  };
  const proxy = http.request(options, (proxyRes) => {
    const responseHeaders = { ...proxyRes.headers };
    // Core session cookies belong only to the desktop gateway, never the browser.
    if (authorization) delete responseHeaders['set-cookie'];
    res.writeHead(proxyRes.statusCode ?? 502, responseHeaders);
    proxyRes.pipe(res);
  });
  proxy.on('socket', (socket) => trackConnection(connections, socket));
  proxy.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'BACKEND_UNREACHABLE' }));
    } else {
      res.destroy();
    }
  });
  req.pipe(proxy);
}

// Max bytes we peek before forcing a routing decision. An HTTP request-line
// on its own is typically < 100 bytes; a full header block is < 2 KB. If we
// haven't seen a newline after 4 KB the client is sending something weird —
// hand it to the internal HTTP server and let it return 400.
const PEEK_LIMIT_BYTES = 4096;
const UPGRADE_HEADER_LIMIT_BYTES = 16 * 1024;

/**
 * Splice `client` to a TCP endpoint on `targetPort`. Any bytes already read
 * from `client` during peek are replayed to the upstream as the first write,
 * so the endpoint sees the full HTTP request as-sent.
 */
function spliceToTcpEndpoint(client: Socket, targetPort: number, initialBytes: Buffer, connections: Set<Socket>): void {
  client.setNoDelay(true);
  client.setKeepAlive(true);
  client.setTimeout(0);
  // The peek phase left `client` in flowing mode (it had a 'data' listener),
  // but that listener is now removed and the real consumer — `client.pipe(upstream)`
  // — is only wired inside the async 'connect' handler below. Pause here so any
  // body bytes arriving in the gap are buffered by the socket instead of being
  // dropped for lack of a consumer; `pipe()` resumes the socket once connected.
  // Without this, large/buffered uploads (e.g. reverse-proxied POST bodies that
  // span multiple TCP segments) lose their tail bytes and the backend hangs
  // forever waiting for the missing Content-Length (issue #4058).
  client.pause();
  const upstream = net.connect({ host: '127.0.0.1', port: targetPort });
  trackConnection(connections, upstream);
  upstream.setNoDelay(true);
  upstream.setKeepAlive(true);
  upstream.once('connect', () => {
    if (initialBytes.length > 0) upstream.write(initialBytes);
    upstream.pipe(client);
    client.pipe(upstream);
  });
  const tearDown = (): void => {
    client.destroy();
    upstream.destroy();
  };
  upstream.on('error', tearDown);
  client.on('error', tearDown);
  upstream.on('close', tearDown);
  client.on('close', tearDown);
}

/**
 * Decide routing from the first chunk of an incoming HTTP connection:
 *  - `true`  → `GET /ws[...] HTTP/1.x` or `GET /api/stt/stream[...] HTTP/1.x` (WebSocket/stream upgrades), splice to backend
 *  - `false` → any other HTTP method / path, hand to internal HTTP server
 *  - `null`  → need more bytes (no CRLF yet)
 *
 * We only check the request-line; `Upgrade: websocket` is not strictly
 * required — the backend will reject a non-upgrade GET on these paths on its own.
 * Keeping the rule simple means we can decide after the first ~50 bytes
 * instead of waiting for the full header block.
 */
function peekWsRoute(buf: Buffer): boolean | null {
  const newlineIdx = buf.indexOf(0x0a); // \n
  if (newlineIdx < 0) return null;
  const firstLine = buf.slice(0, newlineIdx).toString('ascii');
  return /^GET\s+\/(?:ws|api\/stt\/stream)(?:\?[^\s]*)?\s+HTTP\/1\.[01]\r?$/.test(firstLine);
}

function parseUpgradeRequest(client: Socket, head: Buffer): IncomingMessage | null {
  const lines = head.toString('latin1').split('\r\n');
  const requestLine = /^GET (\/\S*) HTTP\/(1\.[01])$/.exec(lines.shift() ?? '');
  if (!requestLine || lines.length > 100) return null;
  const request = new http.IncomingMessage(client);
  request.method = 'GET';
  request.url = requestLine[1];
  request.httpVersion = requestLine[2];
  for (const line of lines) {
    if (!line) continue;
    const header = /^([!#$%&'*+.^_`|~0-9A-Za-z-]+):[ \t]*([^\r\n]*)$/.exec(line);
    if (
      !header ||
      [...header[2]].some(
        (character) => character !== '\t' && (character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
      )
    )
      return null;
    const name = header[1].toLowerCase();
    if (name in request.headers) return null;
    request.headers[name] = header[2].trim();
    request.rawHeaders.push(header[1], header[2].trim());
  }
  if (
    request.headers.upgrade?.toLowerCase() !== 'websocket' ||
    !request.headers.connection
      ?.toLowerCase()
      .split(/\s*,\s*/)
      .includes('upgrade') ||
    request.headers['transfer-encoding'] ||
    (request.headers['content-length'] && request.headers['content-length'] !== '0')
  ) {
    return null;
  }
  return request;
}

async function authorizeUpgrade(
  client: Socket,
  initialBytes: Buffer,
  opts: StaticServerOptions,
  connections: Set<Socket>
): Promise<void> {
  const headerEnd = initialBytes.indexOf('\r\n\r\n');
  const request = parseUpgradeRequest(client, initialBytes.subarray(0, headerEnd));
  if (!request) {
    client.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n', () => client.destroy());
    return;
  }
  const authorization = await opts.remoteAuth!.authorizeRequest(request);
  if (!authorization || client.destroyed) {
    client.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n', () => client.destroy());
    return;
  }
  opts.remoteAuth!.trackSocket(authorization.sessionId, client);
  const headers = coreProxyHeaders(request.headers, opts.backendPort, authorization.headers);
  const rewritten = Buffer.from(
    `GET ${request.url} HTTP/${request.httpVersion}\r\n` +
      Object.entries(headers)
        .map(([name, value]) => `${name}: ${Array.isArray(value) ? value.join(', ') : value}\r\n`)
        .join('') +
      '\r\n',
    'latin1'
  );
  spliceToTcpEndpoint(
    client,
    opts.backendPort,
    Buffer.concat([rewritten, initialBytes.subarray(headerEnd + 4)]),
    connections
  );
}

export async function startStaticServer(opts: StaticServerOptions): Promise<StaticServerHandle> {
  const port = opts.port ?? DEFAULT_PORT;
  const allowRemote = opts.allowRemote === true;
  const host = allowRemote ? '0.0.0.0' : '127.0.0.1';
  const connections = new Set<Socket>();

  // The HTTP server listens only on loopback — user traffic hits the outer
  // net.Server first. We route to this server for everything except WS
  // upgrades and STT stream upgrades, which go straight to the backend via a raw TCP splice.
  //
  // Why two listeners instead of using `http.Server`'s native `upgrade` event:
  // bun 1.3's http-compat layer does not faithfully forward writes on the
  // socket delivered to the `upgrade` handler, so the backend's 101 response
  // never reaches the browser (see #2824). Making the outer listener pure
  // TCP avoids touching that code path on both bun and node.
  const http_server: Server = http.createServer(async (req, res) => {
    try {
      if (!req.url || !req.method) {
        res.writeHead(400).end();
        return;
      }

      if (opts.remoteAuth) {
        if (await opts.remoteAuth.handleRequest(req, res)) return;
        const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).toLowerCase();
        if (
          /(?:^|\/)internal(?:\/|$)/.test(pathname) ||
          /^\/api\/(?:auth|webui)(?:\/|$)/.test(pathname) ||
          pathname === '/login' ||
          pathname === '/logout'
        ) {
          res.writeHead(403, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ success: false, code: 'REMOTE_ROUTE_FORBIDDEN' }));
          return;
        }
      }

      // /api/* — reverse proxy to backend (includes /api/auth/*).
      // /login and /logout are aionui-auth's top-level auth endpoints: proxy them too
      // so WebUI browser clients reach the backend without a path-rewrite.
      if (req.url.startsWith('/api/') || req.url.startsWith('/api?') || req.url === '/login' || req.url === '/logout') {
        const authorization = opts.remoteAuth ? await opts.remoteAuth.authorizeRequest(req) : undefined;
        if (opts.remoteAuth && !authorization) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ success: false, code: 'REMOTE_AUTH_REQUIRED' }));
          return;
        }
        if (authorization) opts.remoteAuth!.trackSocket(authorization.sessionId, req.socket);
        forwardToBackend(req, res, opts.backendPort, connections, authorization?.headers);
        return;
      }

      // static files + SPA fallback
      await serveHandler(req, res, {
        public: opts.staticDir,
        rewrites: [{ source: '**', destination: '/index.html' }],
      });
    } catch {
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'INTERNAL_ERROR' }));
      } else {
        res.destroy();
      }
    }
  });
  http_server.on('connection', (socket) => trackConnection(connections, socket));

  // Internal HTTP server — 127.0.0.1 ephemeral port, never visible to the user.
  await new Promise<void>((resolve, reject) => {
    http_server.once('error', reject);
    http_server.listen(0, '127.0.0.1', () => {
      http_server.off('error', reject);
      resolve();
    });
  });
  const internalPort = (http_server.address() as { port: number } | null)?.port;
  if (!internalPort) {
    throw new Error('internal HTTP server failed to bind to a port');
  }

  // User-facing listener: inspect the first line of every TCP connection and
  // route to either the backend (for /ws and /api/stt/stream upgrades) or the internal HTTP
  // server (everything else). Both routes use raw TCP splice — no reliance
  // on http.Server's upgrade event.
  const acceptConnection = (client: Socket): void => {
    trackConnection(connections, client);
    client.setTimeout(10_000, () => client.destroy());
    let peeked = Buffer.alloc(0);
    let settled = false;
    const cleanup = (): void => {
      if (settled) return;
      settled = true;
      client.removeListener('data', onData);
      client.removeListener('error', onEarlyError);
      client.removeListener('end', onEarlyEnd);
    };
    const onData = (chunk: Buffer): void => {
      peeked = Buffer.concat([peeked, chunk]);
      const decision = peekWsRoute(peeked);
      if (decision === null && peeked.length < PEEK_LIMIT_BYTES) return;
      if (decision && opts.remoteAuth) {
        const headerEnd = peeked.indexOf('\r\n\r\n');
        if (headerEnd < 0 && peeked.length <= UPGRADE_HEADER_LIMIT_BYTES) return;
        if (headerEnd < 0 || headerEnd > UPGRADE_HEADER_LIMIT_BYTES) {
          cleanup();
          client.end(
            'HTTP/1.1 431 Request Header Fields Too Large\r\nConnection: close\r\nContent-Length: 0\r\n\r\n',
            () => client.destroy()
          );
          return;
        }
        cleanup();
        client.pause();
        void authorizeUpgrade(client, peeked, opts, connections).catch(() => client.destroy());
        return;
      }
      cleanup();
      const target = decision === true ? opts.backendPort : internalPort;
      spliceToTcpEndpoint(client, target, peeked, connections);
    };
    const onEarlyError = (): void => {
      cleanup();
      client.destroy();
    };
    const onEarlyEnd = (): void => {
      // Client closed before we saw a request line — nothing to route.
      cleanup();
      client.destroy();
    };
    client.on('data', onData);
    client.on('error', onEarlyError);
    client.on('end', onEarlyEnd);
  };
  const tcp_server = net.createServer(acceptConnection);

  try {
    await new Promise<void>((resolve, reject) => {
      tcp_server.once('error', reject);
      tcp_server.listen(port, host, () => {
        tcp_server.off('error', reject);
        resolve();
      });
    });
  } catch (error) {
    for (const socket of connections) socket.destroy();
    http_server.close();
    throw error;
  }

  const actualPort = (tcp_server.address() as { port: number } | null)?.port ?? port;
  const lanIP = allowRemote ? (getLanIP() ?? undefined) : undefined;
  const localUrl = `http://127.0.0.1:${actualPort}`;
  const networkUrl = lanIP ? `http://${lanIP}:${actualPort}` : undefined;
  const localOrigins = [`http://127.0.0.1:${actualPort}`, `http://localhost:${actualPort}`];
  if (allowRemote) {
    for (const addresses of Object.values(networkInterfaces())) {
      for (const address of addresses ?? []) {
        if (address.family === 'IPv4' && !address.internal && !isUnreachableLanRange(address.address))
          localOrigins.push(`http://${address.address}:${actualPort}`);
      }
    }
  }
  opts.remoteAuth?.setLocalOrigins(localOrigins);

  return {
    port: actualPort,
    url: networkUrl ?? localUrl,
    localUrl,
    networkUrl,
    lanIP,
    stop: async () => {
      try {
        await opts.remoteAuth?.stop();
      } finally {
        await new Promise<void>((resolve) => {
          for (const socket of connections) socket.destroy();
          tcp_server.close(() => {
            http_server.close(() => resolve());
          });
        });
      }
    },
  };
}

export async function stopStaticServer(handle: StaticServerHandle): Promise<void> {
  await handle.stop();
}
