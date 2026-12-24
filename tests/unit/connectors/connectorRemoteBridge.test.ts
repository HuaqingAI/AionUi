/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemoteAuthControllerOptions } from '@aionui/web-host';
import type { CoreRequestContext } from '@process/services/hth/coreIdentityService';
import { initConnectorBridge } from '@process/bridge/applicationBridgeCore';

const mocks = vi.hoisted(() => ({
  providers: new Map<string, (params?: unknown) => unknown>(),
  service: {
    bundleStatus: vi.fn(),
    list: vi.fn(),
    get: vi.fn(),
    icon: vi.fn(),
    install: vi.fn(),
    credentialsSchema: vi.fn(),
    updateCredentials: vi.fn(),
    uninstall: vi.fn(),
    installed: vi.fn(),
    checkUpdates: vi.fn(),
  },
}));

vi.mock('@/common', () => ({
  ipcBridge: {
    connectors: Object.fromEntries(
      Object.keys(mocks.service).map((name) => [
        name,
        { provider: (handler: (params?: unknown) => unknown) => mocks.providers.set(name, handler) },
      ])
    ),
  },
}));
vi.mock('@process/services/connectors', () => ({ connectorService: mocks.service }));
vi.mock('@process/services/skills', () => ({ createSkillFileService: vi.fn() }));
vi.mock('@process/services/skills/skillImportGuard', () => ({ assertSkillImportAllowed: vi.fn() }));
vi.mock('@process/utils/initStorage', () => ({ getSystemDir: vi.fn(), ProcessEnv: {} }));
vi.mock('@process/utils', () => ({
  copyDirectoryRecursively: vi.fn(),
  getConfigPath: vi.fn(),
  getDataPath: vi.fn(),
  resolveCliSafePath: vi.fn(),
}));
vi.mock('@process/services/skills/market', () => ({
  createSkillMarketService: vi.fn(),
  SkillMarketError: Error,
  toSkillMarketError: vi.fn(),
}));

type RemoteHandler = NonNullable<RemoteAuthControllerOptions['connectors']>;

describe('desktop connector access from paired browsers', () => {
  const context = { identity: { id: 'account-a', username: 'account-a' }, assertActive: vi.fn() };
  let bound: CoreRequestContext;
  let captureContext: ReturnType<typeof vi.fn<() => Promise<CoreRequestContext>>>;
  let remoteRequest: RemoteHandler;

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.providers.clear();
    context.assertActive.mockResolvedValue(undefined);
    bound = { scope: 'account-a', generation: '1', assertCurrent: vi.fn(), fetch: vi.fn() };
    captureContext = vi.fn(async () => bound);
    remoteRequest = initConnectorBridge({ captureContext }).remoteRequest;
  });

  it.each([
    ['bundle-status', undefined, 'bundleStatus', []],
    ['list', undefined, 'list', []],
    ['get', { id: 'crm' }, 'get', ['crm']],
    ['icon', { id: 'crm' }, 'icon', ['crm']],
    ['credentials-schema', { id: 'crm' }, 'credentialsSchema', ['crm']],
    ['installed', undefined, 'installed', []],
  ] as const)('returns desktop connector data for %s', async (operation, params, method, args) => {
    const response = { operation };
    mocks.service[method].mockReturnValueOnce(response);

    await expect(remoteRequest(operation, params, context)).resolves.toEqual(response);
    expect(mocks.service[method]).toHaveBeenCalledWith(...args);
  });

  it.each([
    ['install', { connectorId: 'crm', installMcp: false, credentials: { API_KEY: 'secret' } }, 'install'],
    ['update-credentials', { connectorId: 'crm', credentials: { API_KEY: 'secret' } }, 'updateCredentials'],
  ] as const)('shares the guarded desktop mutation queue for %s', async (operation, request, method) => {
    await remoteRequest(operation, request, context);

    expect(mocks.service[method]).toHaveBeenCalledWith(request, expect.any(Function));
    context.assertActive.mockRejectedValueOnce(new Error('Session revoked'));
    await expect(mocks.service[method].mock.calls[0][1]()).rejects.toThrow('Session revoked');
  });

  it('passes the active-session guard to uninstall and update checking', async () => {
    await remoteRequest('uninstall', { id: 'crm' }, context);
    await remoteRequest('check-updates', undefined, context);

    expect(mocks.service.uninstall).toHaveBeenCalledWith('crm', expect.any(Function));
    expect(mocks.service.checkUpdates).toHaveBeenCalledWith(expect.any(Function));
  });

  it('retains native desktop connector providers without a remote-session requirement', async () => {
    const request = { connectorId: 'crm', installSkills: true };
    await mocks.providers.get('install')!(request);
    await mocks.providers.get('checkUpdates')!();

    expect(mocks.service.install).toHaveBeenCalledWith(request);
    expect(mocks.service.checkUpdates).toHaveBeenCalledWith();
    expect(captureContext).not.toHaveBeenCalled();
  });

  it.each([
    ['get', undefined],
    ['get', { id: '' }],
    ['get', { id: '../crm' }],
    ['get', { id: 'a'.repeat(257) }],
    ['list', { credentials: { API_KEY: 'secret' } }],
    ['install', { connectorId: 'crm', installMcp: 'false' }],
    ['install', { connectorId: 'crm', engine: 'custom' }],
    ['install', { connectorId: 'crm', credentials: [] }],
    ['install', { connectorId: 'crm', credentials: { '': 'secret' } }],
    ['install', { connectorId: 'crm', credentials: { API_KEY: 12 } }],
    ['install', { connectorId: 'crm', credentials: { API_KEY: 'line\nbreak' } }],
    ['install', { connectorId: 'crm', credentials: { API_KEY: 's'.repeat(32769) } }],
    ['install', { connectorId: 'crm', credentials: JSON.parse('{"__proto__":"secret"}') }],
    ['install', { connectorId: 'crm', credentials: Object.create({ API_KEY: 'secret' }) }],
    ['update-credentials', { connectorId: 'crm' }],
    ['uninstall', Object.create({ id: 'crm' })],
  ] as const)('rejects malformed %s requests before accessing the desktop runtime', async (operation, params) => {
    await expect(remoteRequest(operation, params, context)).rejects.toThrow('Invalid remote connector request');

    expect(captureContext).not.toHaveBeenCalled();
    expect(Object.values(mocks.service).every((method) => method.mock.calls.length === 0)).toBe(true);
  });

  it('rejects another desktop account before dispatching an operation', async () => {
    bound.scope = 'account-b';

    await expect(remoteRequest('list', undefined, context)).rejects.toThrow('Remote connector identity changed');
    expect(mocks.service.list).not.toHaveBeenCalled();
  });

  it('rejects a session revoked while the desktop identity is being captured', async () => {
    captureContext.mockImplementationOnce(async () => {
      context.assertActive.mockRejectedValue(new Error('Session revoked'));
      return bound;
    });

    await expect(remoteRequest('install', { connectorId: 'crm' }, context)).rejects.toThrow('Session revoked');
    expect(mocks.service.install).not.toHaveBeenCalled();
  });

  it('does not return desktop data after the paired session is revoked', async () => {
    mocks.service.list.mockImplementationOnce(async () => {
      context.assertActive.mockRejectedValue(new Error('Session revoked'));
      return { items: ['private connector'] };
    });

    await expect(remoteRequest('list', undefined, context)).rejects.toThrow('Session revoked');
  });

  it('checks the captured desktop generation when a queued mutation is ready', async () => {
    await remoteRequest('install', { connectorId: 'crm' }, context);
    vi.mocked(bound.assertCurrent).mockImplementation(() => {
      throw new Error('Desktop identity changed');
    });

    await expect(mocks.service.install.mock.calls[0][1]()).rejects.toThrow('Desktop identity changed');
  });

  it('does not expose connector dependency errors containing credentials', async () => {
    mocks.service.install.mockRejectedValueOnce(new Error('Bearer secret-api-key'));

    await expect(remoteRequest('install', { connectorId: 'crm' }, context)).rejects.toThrow(
      'Connector operation failed'
    );
  });
});
