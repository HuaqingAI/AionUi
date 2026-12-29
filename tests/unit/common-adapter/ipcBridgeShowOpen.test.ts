/**
 * @vitest-environment node
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HTHSyncProgressEvent } from '@/common/types/hth';

const nativeInvoke = vi.hoisted(() => vi.fn(async (): Promise<unknown> => ['/native/path']));
const remoteRequest = vi.hoisted(() => vi.fn());
const nativeProviders = vi.hoisted(
  () => new Map<string, { provider: ReturnType<typeof vi.fn>; invoke: typeof nativeInvoke }>()
);
const remoteReads = vi.hoisted(() => ({
  baseUrl: '',
  paths: [] as string[],
  result: { source: 'paired-desktop' } as unknown,
  error: null as Error | null,
}));

vi.mock('@/common/platform/bridge', () => ({
  bridge: {
    buildProvider: vi.fn((key: string) => {
      const provider = { provider: vi.fn(), invoke: nativeInvoke };
      nativeProviders.set(key, provider);
      return provider;
    }),
    buildEmitter: vi.fn(() => ({
      on: vi.fn(() => vi.fn()),
      emit: vi.fn(),
    })),
  },
}));

vi.mock('@/common/adapter/httpBridge', () => {
  const provider = () => () => ({ provider: vi.fn(), invoke: vi.fn() });
  const emitter = () => ({ on: vi.fn(() => vi.fn()), emit: vi.fn() });
  return {
    httpGet: (path: string | ((params: unknown) => string)) => ({
      provider: vi.fn(),
      invoke: vi.fn(async (params?: unknown) => {
        remoteReads.paths.push(typeof path === 'function' ? path(params) : path);
        if (remoteReads.error) throw remoteReads.error;
        return remoteReads.result;
      }),
    }),
    httpPost: provider(),
    httpPut: provider(),
    httpPatch: provider(),
    httpDelete: provider(),
    httpRequest: remoteRequest,
    getBaseUrl: vi.fn(() => remoteReads.baseUrl),
    getRemoteCsrfToken: vi.fn(() => 'paired-csrf'),
    stubProvider: vi.fn(() => ({ provider: vi.fn(), invoke: vi.fn() })),
    withResponseMap: vi.fn((inner: unknown) => inner),
    wsEmitter: vi.fn(emitter),
    wsMappedEmitter: vi.fn(emitter),
    stubEmitter: vi.fn(emitter),
  };
});

type AdapterModule = typeof import('@/common/adapter/ipcBridge');

describe('paired-browser desktop read dispatch', () => {
  beforeEach(() => {
    nativeInvoke.mockClear();
    remoteRequest.mockReset();
    remoteReads.paths.length = 0;
    remoteReads.baseUrl = '';
    remoteReads.result = { source: 'paired-desktop' };
    remoteReads.error = null;
    setElectron(false);
  });

  afterEach(() => {
    const runtime = globalThis as unknown as { window?: WindowWithElectron };
    delete runtime.window;
  });

  it.each([
    {
      operation: 'account',
      path: '/api/remote/account',
      invoke: (adapter: AdapterModule) => adapter.hth.authStatus.invoke(),
    },
    {
      operation: 'assistant updates',
      path: '/api/remote/assistant-updates',
      invoke: (adapter: AdapterModule) => adapter.hth.checkAgentUpdates.invoke(),
    },
    {
      operation: 'host filesystem roots',
      path: '/api/remote/filesystem-roots',
      invoke: (adapter: AdapterModule) => adapter.fs.getRoots.invoke(),
    },
    {
      operation: 'model catalog',
      path: '/api/remote/model-catalog',
      invoke: (adapter: AdapterModule) => adapter.hth.initialModelCatalog.invoke(),
    },
    {
      operation: 'runtime model choices',
      path: '/api/remote/runtime-model-choices?assistant_id=assistant%2F%3Fx%3D1%26y%3Dtwo',
      invoke: (adapter: AdapterModule) =>
        adapter.hth.runtimeModelChoices.invoke({ assistant_id: 'assistant/?x=1&y=two' }),
    },
    {
      operation: 'model pricing',
      path: '/api/remote/model-pricing?model_ids=%5B%22model%2Fa%22%2C%22model%20b%22%5D',
      invoke: (adapter: AdapterModule) =>
        adapter.hth.modelPricingDescriptions.invoke({ modelIds: ['model/a', 'model b'] }),
    },
    {
      operation: 'environment status',
      path: '/api/remote/environment-status',
      invoke: (adapter: AdapterModule) => adapter.systemSettings.isManagedEnvironmentReady.invoke(),
    },
    {
      operation: 'quota summary',
      path: '/api/remote/quota-summary',
      invoke: (adapter: AdapterModule) => adapter.hth.quotaSummary.invoke(),
    },
    {
      operation: 'fresh quota summary',
      path: '/api/remote/quota-summary?refresh=true',
      invoke: (adapter: AdapterModule) => adapter.hth.refreshQuotaSummary.invoke(),
    },
    {
      operation: 'check-in status',
      path: '/api/remote/checkin-status',
      invoke: (adapter: AdapterModule) => adapter.hth.checkinStatus.invoke(),
    },
    {
      operation: 'browser MCP',
      path: '/api/remote/browser-mcp',
      invoke: (adapter: AdapterModule) => adapter.application.getBrowserMcpServer.invoke(),
    },
  ])('reads $operation through the restricted HTTP gateway', async ({ path, invoke }) => {
    const adapter = await import('@/common/adapter/ipcBridge');

    await expect(invoke(adapter)).resolves.toBe(remoteReads.result);
    expect(remoteReads.paths).toEqual([path]);
    expect(nativeInvoke).not.toHaveBeenCalled();
  });

  it.each(['desktop', 'main'] as const)('keeps %s reads on their original native provider', async (runtime) => {
    const adapter = await import('@/common/adapter/ipcBridge');
    if (runtime === 'desktop') {
      setElectron(true);
    } else {
      const globalRuntime = globalThis as unknown as { window?: WindowWithElectron };
      delete globalRuntime.window;
    }
    remoteReads.baseUrl = 'http://127.0.0.1:64722';

    await expect(adapter.hth.refreshQuotaSummary.invoke()).resolves.toEqual(['/native/path']);
    expect(nativeInvoke).toHaveBeenCalledOnce();
    expect(remoteReads.paths).toEqual([]);
  });

  it('retains native provider registration for desktop and main callers', async () => {
    const { hth } = await import('@/common/adapter/ipcBridge');
    const handler = vi.fn();

    hth.refreshQuotaSummary.provider(handler);

    expect(nativeProviders.get('hth.refresh-quota-summary')?.provider).toHaveBeenCalledWith(handler);
  });

  it('reads the configured Codex context window through desktop IPC', async () => {
    const { hth } = await import('@/common/adapter/ipcBridge');
    setElectron(true);
    nativeInvoke.mockResolvedValueOnce(258400);

    await expect(hth.codexContextWindow.invoke({ modelId: 'gpt-6.1-sol' })).resolves.toBe(258400);
    expect(nativeInvoke).toHaveBeenCalledWith({ modelId: 'gpt-6.1-sol' });
  });

  it('leaves the Codex context window unknown when browser IPC is unavailable', async () => {
    const { hth } = await import('@/common/adapter/ipcBridge');

    await expect(hth.codexContextWindow.invoke({ modelId: 'gpt-6.1-sol' })).resolves.toBeNull();
    expect(nativeInvoke).not.toHaveBeenCalled();
    expect(remoteReads.paths).toEqual([]);
  });

  it('submits browser check-in through POST with an empty body and no desktop credentials', async () => {
    const { hth } = await import('@/common/adapter/ipcBridge');
    const reward = { quota_awarded: 500000, quota_awarded_display: '$1.00', checkin_date: '2026-12-03' };
    remoteRequest.mockResolvedValue(reward);

    await expect(hth.checkin.invoke()).resolves.toEqual(reward);
    expect(remoteRequest).toHaveBeenCalledExactlyOnceWith('POST', '/api/remote/checkin', {});
    expect(nativeInvoke).not.toHaveBeenCalled();
  });

  it('keeps desktop check-in on the native IPC provider', async () => {
    const { hth } = await import('@/common/adapter/ipcBridge');
    remoteReads.baseUrl = 'http://127.0.0.1:64722';
    setElectron(true);

    await expect(hth.checkin.invoke()).resolves.toEqual(['/native/path']);
    expect(nativeInvoke).toHaveBeenCalledOnce();
    expect(remoteRequest).not.toHaveBeenCalled();
  });

  it('propagates a rejected gateway read to its browser caller', async () => {
    const { hth } = await import('@/common/adapter/ipcBridge');
    remoteReads.error = new Error('Remote session expired');

    await expect(hth.authStatus.invoke()).rejects.toThrow('Remote session expired');
    expect(nativeInvoke).not.toHaveBeenCalled();
  });

  it('does not expose other native desktop operations through remote HTTP', async () => {
    const { hth } = await import('@/common/adapter/ipcBridge');

    await hth.startLogin.invoke({ baseUrl: 'https://hth.example.test' });

    expect(nativeInvoke).toHaveBeenCalledWith({ baseUrl: 'https://hth.example.test' });
    expect(remoteReads.paths).toEqual([]);
  });
});

describe('paired-browser assistant synchronization', () => {
  const fetchMock = vi.fn<typeof fetch>();
  const result = { success: true, imported: 0, skipped: 0, updated: 1, failed: 0, packages: [] };

  beforeEach(() => {
    nativeInvoke.mockClear();
    remoteReads.baseUrl = '';
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('streams matching progress before completion and sends only approved fields with session CSRF', async () => {
    const { hth } = await import('@/common/adapter/ipcBridge');
    const stream = new TransformStream<Uint8Array, Uint8Array>();
    const writer = stream.writable.getWriter();
    const encoder = new TextEncoder();
    fetchMock.mockResolvedValue(new Response(stream.readable));
    const listener = vi.fn();
    const unsubscribe = hth.syncAgentConfigsProgress.on(listener);
    const sync = hth.syncAgentConfigs.invoke({ syncId: 'web-sync-1', force: true, incremental: false });
    const progress: HTHSyncProgressEvent = {
      syncId: 'web-sync-1',
      stage: 'syncing_assistants',
      total: 2,
      completed: 1,
      synced: 1,
      failed: 0,
      currentAssistant: { id: 'hth-helper', name: '华青助手' },
    };
    try {
      await writer.write(
        encoder.encode(`${JSON.stringify({ type: 'progress', data: { ...progress, syncId: 'other' } })}\n`)
      );
      const line = JSON.stringify({ type: 'progress', data: progress }) + '\n';
      const bytes = encoder.encode(line);
      const split = encoder.encode(line.slice(0, line.indexOf('华'))).length + 1;
      await writer.write(bytes.subarray(0, split));
      await writer.write(bytes.subarray(split));
      await vi.waitFor(() => expect(listener).toHaveBeenCalledExactlyOnceWith(progress));
      unsubscribe();
      await writer.write(encoder.encode(`${JSON.stringify({ type: 'progress', data: progress })}\n`));
      await writer.write(encoder.encode(JSON.stringify({ type: 'result', data: result })));
      await writer.close();

      await expect(sync).resolves.toEqual(result);
      expect(listener).toHaveBeenCalledOnce();
      expect(fetchMock).toHaveBeenCalledWith('/api/remote/assistant-sync', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': 'paired-csrf' },
        body: JSON.stringify({ syncId: 'web-sync-1', background: false }),
      });
      expect(nativeInvoke).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
      writer.releaseLock();
    }
  });

  it.each([
    { body: '', status: 403, error: 'Remote assistant synchronization failed (403)' },
    {
      body: '{"type":"error","code":"REMOTE_ASSISTANT_SYNC_FAILED"}\n',
      status: 200,
      error: 'Remote assistant synchronization failed',
    },
    { body: '{"type":"progress","data":{"syncId":"web-sync-1"}}\n', status: 200, error: 'ended without a result' },
    { body: '{"type":"result",', status: 200, error: /JSON/ },
  ])('rejects failed or interrupted synchronization ($status, $body)', async ({ body, status, error }) => {
    const { hth } = await import('@/common/adapter/ipcBridge');
    fetchMock.mockResolvedValue(new Response(body, { status }));

    await expect(hth.syncAgentConfigs.invoke({ syncId: 'web-sync-1' })).rejects.toThrow(error);
  });

  it('generates a correlation ID for background synchronization without randomUUID', async () => {
    const { hth } = await import('@/common/adapter/ipcBridge');
    vi.stubGlobal('crypto', { getRandomValues: (bytes: Uint8Array) => bytes.fill(7) });
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ type: 'result', data: result }) + '\n'));

    await expect(hth.syncAgentConfigs.invoke({ incremental: true, background: true })).resolves.toEqual(result);
    const sent = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
    expect(sent).toEqual({ syncId: expect.stringMatching(/^[a-f0-9]{36}$/), background: true });
  });

  it('keeps desktop synchronization and provider registration on native IPC', async () => {
    const { hth } = await import('@/common/adapter/ipcBridge');
    remoteReads.baseUrl = 'http://127.0.0.1:13400';
    const handler = vi.fn();
    hth.syncAgentConfigs.provider(handler);
    const request = { syncId: 'desktop-sync-1', force: false, incremental: true };

    await expect(hth.syncAgentConfigs.invoke(request)).resolves.toEqual(['/native/path']);
    expect(nativeProviders.get('hth.sync-agent-configs')?.provider).toHaveBeenCalledWith(handler);
    expect(nativeInvoke).toHaveBeenCalledWith(request);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

type WindowWithElectron = { electronAPI?: unknown };

const setElectron = (present: boolean): void => {
  const win = globalThis as unknown as { window?: WindowWithElectron };
  if (!win.window) win.window = {};
  if (present) win.window.electronAPI = { emit: vi.fn(), on: vi.fn() };
  else delete win.window.electronAPI;
};

describe('ipcBridge dialog.showOpen platform dispatch', () => {
  beforeEach(() => {
    nativeInvoke.mockClear();
    setElectron(false);
  });

  afterEach(async () => {
    const { registerWebShowOpenHandler } = await import('@/common/adapter/ipcBridge');
    registerWebShowOpenHandler(null);
    const win = globalThis as unknown as { window?: WindowWithElectron };
    delete win.window;
  });

  it('falls back to the native IPC channel when no web handler is registered', async () => {
    const { dialog } = await import('@/common/adapter/ipcBridge');

    await expect(dialog.showOpen.invoke({ properties: ['openDirectory'] })).resolves.toEqual(['/native/path']);
    expect(nativeInvoke).toHaveBeenCalledTimes(1);
  });

  it('routes to the registered web handler outside Electron', async () => {
    const { dialog, registerWebShowOpenHandler } = await import('@/common/adapter/ipcBridge');
    const webHandler = vi.fn(async () => ['/data/project']);
    registerWebShowOpenHandler(webHandler);

    const options = { properties: ['openDirectory' as const], defaultPath: '/data' };
    await expect(dialog.showOpen.invoke(options)).resolves.toEqual(['/data/project']);

    expect(webHandler).toHaveBeenCalledWith(options);
    expect(nativeInvoke).not.toHaveBeenCalled();
  });

  it('keeps using the native dialog inside Electron even when a handler is registered', async () => {
    const { dialog, registerWebShowOpenHandler } = await import('@/common/adapter/ipcBridge');
    const webHandler = vi.fn(async () => ['/data/project']);
    registerWebShowOpenHandler(webHandler);
    setElectron(true);

    await expect(dialog.showOpen.invoke({ properties: ['openFile'] })).resolves.toEqual(['/native/path']);

    expect(webHandler).not.toHaveBeenCalled();
    expect(nativeInvoke).toHaveBeenCalledTimes(1);
  });

  it('restores native dispatch when the handler is unregistered', async () => {
    const { dialog, registerWebShowOpenHandler } = await import('@/common/adapter/ipcBridge');
    const webHandler = vi.fn(async () => ['/data/project']);

    registerWebShowOpenHandler(webHandler);
    await dialog.showOpen.invoke({ properties: ['openDirectory'] });
    expect(webHandler).toHaveBeenCalledTimes(1);

    registerWebShowOpenHandler(null);
    await expect(dialog.showOpen.invoke({ properties: ['openDirectory'] })).resolves.toEqual(['/native/path']);
    expect(webHandler).toHaveBeenCalledTimes(1);
    expect(nativeInvoke).toHaveBeenCalledTimes(1);
  });

  it('propagates a cancelled picker as undefined', async () => {
    const { dialog, registerWebShowOpenHandler } = await import('@/common/adapter/ipcBridge');
    registerWebShowOpenHandler(vi.fn(async () => undefined));

    await expect(dialog.showOpen.invoke({ properties: ['openDirectory'] })).resolves.toBeUndefined();
  });
});
