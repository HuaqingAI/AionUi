/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { IncomingMessage, type ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { FileRemoteSessionStore, type PersistedRemoteSession } from '@aionui/web-host';
import type { WebHostHandle, WebHostOptions } from '@aionui/web-host';

const { startWebHostMock, statusChangedMock, profile } = vi.hoisted(() => ({
  startWebHostMock: vi.fn<(options: WebHostOptions) => Promise<WebHostHandle>>(),
  statusChangedMock: vi.fn(),
  profile: { directory: '' },
}));

vi.mock('electron', () => ({
  app: {
    getPath: () => profile.directory,
    getVersion: () => '1.1.6',
    getAppPath: () => 'C:/desktop-app',
    isPackaged: false,
  },
}));

vi.mock('@/process/utils/initStorage', () => ({
  getSystemDir: () => ({ cacheDir: 'C:/cache', workDir: 'C:/work', logDir: 'C:/logs' }),
}));

vi.mock('@/process/utils/utils', () => ({ getDataPath: () => 'C:/desktop-data' }));
vi.mock('@/common/adapter/ipcBridge', () => ({ webui: { statusChanged: { emit: statusChangedMock } } }));

vi.mock('@aionui/web-host', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@aionui/web-host')>()),
  startWebHost: startWebHostMock,
}));

const backendPort = 38427;
const desktopIdentity = { id: 'core-employee', username: 'Employee', email: 'employee@example.test' };
const browserToken = 'a'.repeat(43);

function savedSession(): PersistedRemoteSession {
  const createdAt = Date.now();
  const expires = new Date(createdAt);
  const day = expires.getUTCDate();
  expires.setUTCDate(1);
  expires.setUTCMonth(expires.getUTCMonth() + 3);
  const lastDay = new Date(Date.UTC(expires.getUTCFullYear(), expires.getUTCMonth() + 1, 0)).getUTCDate();
  expires.setUTCDate(Math.min(day, lastDay));
  return {
    id: 'paired-phone',
    cookieHash: createHash('sha256').update(browserToken).digest('hex'),
    csrfHash: 'b'.repeat(64),
    identity: desktopIdentity,
    createdAt,
    expiresAt: expires.getTime(),
  };
}

function browserRequest(): IncomingMessage {
  const request = new IncomingMessage(new Socket());
  request.method = 'GET';
  request.url = '/api/settings/client';
  request.headers = { host: '127.0.0.1:25911', cookie: `hqbuddy-webui-session=${browserToken}` };
  return request;
}

function serverHandle(port: number) {
  return {
    port,
    backendPort,
    url: `http://localhost:${port}`,
    localUrl: `http://localhost:${port}`,
    networkUrl: `http://192.168.1.10:${port}`,
    lanIP: '192.168.1.10',
    stop: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

describe('desktop WebUI lifecycle', () => {
  let webui: typeof import('@/process/utils/webuiConfig');
  let host: ReturnType<typeof serverHandle>;
  let service: Parameters<typeof webui.configureDesktopWebUIIdentity>[0];
  const releasePendingOperations: Array<() => void> = [];

  beforeEach(async () => {
    profile.directory = await fs.mkdtemp(path.join(os.tmpdir(), 'hqbuddy-webui-lifecycle-'));
    vi.resetModules();
    vi.clearAllMocks();
    vi.stubGlobal('__backendPort', backendPort);
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    host = serverHandle(25911);
    startWebHostMock.mockReset().mockImplementation(async (options) => {
      options.remoteAuth?.setLocalOrigins([host.localUrl, 'http://127.0.0.1:' + host.port]);
      return host;
    });
    service = {
      getRemoteIdentity: vi.fn().mockResolvedValue(desktopIdentity),
      createRemoteSession: vi
        .fn()
        .mockResolvedValue({ identity: desktopIdentity, headers: { Authorization: 'Bearer fixture' } }),
      fetch: vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ success: true, data: {} })),
    };
    webui = await import('@/process/utils/webuiConfig');
    webui.configureDesktopWebUIIdentity(service, async () => ({}));
  });

  afterEach(async () => {
    for (const release of releasePendingOperations.splice(0)) release();
    try {
      await webui.stopDesktopWebUI();
    } finally {
      for (const [options] of startWebHostMock.mock.calls) options.remoteAuth?.stop();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
      await fs.rm(profile.directory, { recursive: true, force: true });
    }
  });

  it('requires desktop sign-in before opening a listener', async () => {
    vi.mocked(service.getRemoteIdentity).mockResolvedValue(null);

    await expect(webui.startDesktopWebUI({ allowRemote: true })).rejects.toThrow('Sign in on the desktop');

    expect(startWebHostMock).not.toHaveBeenCalled();
    expect(webui.getDesktopWebUIStatus().running).toBe(false);
  });

  it('uses the existing desktop backend with HTTP and reports the actual listening port', async () => {
    const status = await webui.startDesktopWebUI({ port: 25809, allowRemote: true });

    expect(startWebHostMock).toHaveBeenCalledWith(
      expect.objectContaining({
        backend: { kind: 'useExistingBackend', port: backendPort },
        port: 25809,
        allowRemote: true,
      })
    );
    expect(status).toEqual({
      running: true,
      port: host.port,
      allowRemote: true,
      localUrl: host.localUrl,
      networkUrl: host.networkUrl,
      lanIP: host.lanIP,
      authMode: 'pairing',
      tunnelState: 'unavailable',
    });
    expect(statusChangedMock).toHaveBeenCalledWith(status);
  });

  it('routes paired browser connector requests to the configured desktop service', async () => {
    const connectors = vi.fn(async () => [{ id: 'crm' }]);
    webui.configureDesktopWebUIIdentity(
      service,
      async () => ({}),
      undefined,
      undefined,
      undefined,
      undefined,
      connectors
    );
    const store = new FileRemoteSessionStore(path.join(profile.directory, 'webui', 'sessions.json'));
    await store.save([savedSession()]);
    await webui.startDesktopWebUI({ allowRemote: true });
    const req = browserRequest();
    req.url = '/api/remote/connectors/installed';
    const res = { statusCode: 0, setHeader: vi.fn(), end: vi.fn() };

    await startWebHostMock.mock.calls[0][0].remoteAuth!.handleRequest(req, res as unknown as ServerResponse);

    expect(res.statusCode).toBe(200);
    expect(res.end).toHaveBeenCalledWith(JSON.stringify({ success: true, data: [{ id: 'crm' }] }));
    expect(connectors).toHaveBeenCalledWith(
      'installed',
      undefined,
      expect.objectContaining({ identity: desktopIdentity, assertActive: expect.any(Function) })
    );
  });

  it('rejects a listener failure, cleans up and permits a later start', async () => {
    const failure = new Error('Listener unavailable');
    startWebHostMock.mockRejectedValueOnce(failure);

    await expect(webui.startDesktopWebUI({ allowRemote: true })).rejects.toBe(failure);

    expect(webui.getDesktopWebUIStatus().running).toBe(false);
    await expect(startWebHostMock.mock.calls[0][0].remoteAuth!.createPairingCode()).rejects.toThrow(
      'signed-in desktop identity'
    );
    await expect(webui.startDesktopWebUI({ allowRemote: true })).resolves.toMatchObject({
      running: true,
      port: host.port,
    });
  });

  it('revokes remote pairing and closes the server when stopped', async () => {
    await webui.startDesktopWebUI({ allowRemote: true });
    const remoteAuth = startWebHostMock.mock.calls[0][0].remoteAuth!;
    await webui.createDesktopWebUIPairingCode();

    await webui.stopDesktopWebUI();

    await expect(remoteAuth.createPairingCode()).rejects.toThrow('signed-in desktop identity');
    expect({ closed: host.stop.mock.calls.length, running: webui.getDesktopWebUIStatus().running }).toEqual({
      closed: 1,
      running: false,
    });
    expect(statusChangedMock).toHaveBeenLastCalledWith({ running: false });
  });

  it('retries a temporary preference read failure and restores only once after success', async () => {
    vi.mocked(service.fetch)
      .mockResolvedValueOnce(Response.json({ error: 'temporarily unavailable' }, { status: 503 }))
      .mockResolvedValueOnce(
        Response.json({
          success: true,
          data: { 'webui.desktop.enabled': true, 'webui.desktop.allowRemote': true, 'webui.desktop.port': 25818 },
        })
      );

    await webui.restoreDesktopWebUIFromPreferences();
    expect(startWebHostMock).not.toHaveBeenCalled();

    await webui.restoreDesktopWebUIFromPreferences();
    await webui.restoreDesktopWebUIFromPreferences();

    expect(startWebHostMock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ port: 25818, allowRemote: true })
    );
    expect(service.fetch).toHaveBeenCalledTimes(2);
  });

  it('revokes the previous gateway before replacing it during restart', async () => {
    const replacement = serverHandle(25912);
    startWebHostMock.mockResolvedValueOnce(host).mockResolvedValueOnce(replacement);
    await webui.startDesktopWebUI({ port: host.port, allowRemote: true });
    const previousAuth = startWebHostMock.mock.calls[0][0].remoteAuth!;
    await previousAuth.createPairingCode();

    await webui.startDesktopWebUI({ port: replacement.port, allowRemote: true });

    await expect(previousAuth.createPairingCode()).rejects.toThrow('signed-in desktop identity');
    expect(host.stop).toHaveBeenCalledOnce();
    expect(webui.getDesktopWebUIStatus()).toMatchObject({ running: true, port: replacement.port });
  });

  it('restores existing device pairings through listener restarts and app suspension', async () => {
    const store = new FileRemoteSessionStore(path.join(profile.directory, 'webui', 'sessions.json'));
    await store.save([savedSession()]);
    await webui.startDesktopWebUI({ allowRemote: true });
    await expect(
      startWebHostMock.mock.calls[0][0].remoteAuth!.authorizeRequest(browserRequest())
    ).resolves.not.toBeNull();

    await webui.suspendDesktopWebUI();
    await webui.startDesktopWebUI({ allowRemote: true });

    await expect(
      startWebHostMock.mock.calls[1][0].remoteAuth!.authorizeRequest(browserRequest())
    ).resolves.not.toBeNull();
    expect(await store.load()).toHaveLength(1);
  });

  it('preserves device pairings when only LAN listening is disabled', async () => {
    const store = new FileRemoteSessionStore(path.join(profile.directory, 'webui', 'sessions.json'));
    await store.save([savedSession()]);
    await webui.startDesktopWebUI({ allowRemote: true });

    await webui.startDesktopWebUI({ allowRemote: false });

    expect(await store.load()).toHaveLength(1);
    await expect(
      startWebHostMock.mock.calls[1][0].remoteAuth!.authorizeRequest(browserRequest())
    ).resolves.not.toBeNull();
  });

  it('clears saved pairings on desktop logout even when no WebUI listener is active', async () => {
    const store = new FileRemoteSessionStore(path.join(profile.directory, 'webui', 'sessions.json'));
    await store.save([savedSession()]);

    await webui.stopDesktopWebUI();

    expect(await store.load()).toEqual([]);
  });

  it('serializes overlapping start, stop and start requests through listener shutdown', async () => {
    const listening = deferred<WebHostHandle>();
    const listenEntered = deferred<void>();
    const closing = deferred<void>();
    const closeEntered = deferred<void>();
    const replacement = serverHandle(25912);
    const events: string[] = [];
    releasePendingOperations.push(
      () => listening.resolve(host),
      () => closing.resolve()
    );
    host.stop.mockImplementation(async () => {
      events.push('closing first');
      closeEntered.resolve();
      await closing.promise;
      events.push('closed first');
    });
    startWebHostMock
      .mockImplementationOnce(async () => {
        events.push('starting first');
        listenEntered.resolve();
        return listening.promise;
      })
      .mockImplementationOnce(async () => {
        events.push('starting replacement');
        return replacement;
      });

    const firstStart = webui.startDesktopWebUI({ port: host.port });
    const stop = webui.stopDesktopWebUI();
    const secondStart = webui.startDesktopWebUI({ port: replacement.port });
    await listenEntered.promise;
    expect(events).toEqual(['starting first']);

    listening.resolve(host);
    await firstStart;
    await closeEntered.promise;
    expect(events).toEqual(['starting first', 'closing first']);

    closing.resolve();
    await Promise.all([stop, secondStart]);
    expect({ events, status: webui.getDesktopWebUIStatus() }).toMatchObject({
      events: ['starting first', 'closing first', 'closed first', 'starting replacement'],
      status: { running: true, port: replacement.port },
    });
  });
});
