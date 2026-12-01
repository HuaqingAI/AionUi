/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

type TransportEmitter = {
  emit: (name: string, data: unknown) => unknown;
};

const loadLoopbackBridge = async () => {
  vi.resetModules();
  const { bridge } = await import('@/common/platform/bridge');
  let incoming: TransportEmitter | undefined;
  const outbound: Array<{ name: string; data: unknown }> = [];

  bridge.adapter({
    emit(name, data) {
      outbound.push({ name, data });
      return incoming?.emit(name, data);
    },
    on(emitter) {
      incoming = emitter;
    },
  });

  return { bridge, getIncoming: () => incoming, outbound };
};

/**
 * Loopback bridge that JSON round-trips every message, mirroring the real
 * Electron IPC / WebSocket transports (adapter/main.ts serializes with
 * JSON.stringify, which silently drops `undefined` values).
 */
const loadSerializingBridge = async () => {
  vi.resetModules();
  const { bridge } = await import('@/common/platform/bridge');
  let incoming: TransportEmitter | undefined;
  const outbound: Array<{ name: string; data: unknown }> = [];

  bridge.adapter({
    emit(name, data) {
      outbound.push({ name, data });
      const wire = JSON.stringify({ name, data });
      const parsed = JSON.parse(wire) as { name: string; data: unknown };
      return incoming?.emit(parsed.name, parsed.data);
    },
    on(emitter) {
      incoming = emitter;
    },
  });

  return { bridge, getIncoming: () => incoming, outbound };
};

describe('local bridge', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('routes provider requests and replies through the subscribe protocol', async () => {
    const { bridge, outbound } = await loadLoopbackBridge();
    const provider = bridge.buildProvider<string, { value: string }>('test.echo');
    provider.provider(({ value }) => value.toUpperCase());

    await expect(provider.invoke({ value: 'hello' })).resolves.toBe('HELLO');
    expect(outbound[0]?.name).toBe('subscribe-test.echo');
    expect(outbound[1]?.name).toMatch(/^subscribe\.callback-test\.echo/);
  });

  it('replaces the previous provider for the same key', async () => {
    const { bridge } = await loadLoopbackBridge();
    const endpoint = bridge.buildProvider<string, void>('test.replace');
    const first = vi.fn(() => 'first');
    endpoint.provider(first);
    endpoint.provider(() => 'second');

    await expect(endpoint.invoke()).resolves.toBe('second');
    expect(first).not.toHaveBeenCalled();
  });

  it('returns successful payloads with error fields unchanged', async () => {
    const { bridge } = await loadSerializingBridge();
    const result = { error: 'business result', message: 'unchanged', success: false };
    const endpoint = bridge.buildProvider<typeof result, void>('test.result');
    endpoint.provider(() => result);

    await expect(endpoint.invoke()).resolves.toEqual(result);
  });

  it('ignores malformed requests without invoking the provider', async () => {
    const { bridge, getIncoming } = await loadLoopbackBridge();
    const handler = vi.fn(() => 'unused');
    bridge.buildProvider<string, string>('test.invalid').provider(handler);

    getIncoming()?.emit('subscribe-test.invalid', { data: 'missing-id' });
    await Promise.resolve();

    expect(handler).not.toHaveBeenCalled();
  });

  // Regression: void-param invokes (e.g. window-controls:minimize) send
  // `data: undefined`, which JSON serialization strips from the wire payload.
  // The subscribe guard must not require the `data` key or those requests
  // are silently dropped after crossing a real IPC/WebSocket transport.
  it('handles void-param invokes across a JSON-serializing transport', async () => {
    const { bridge } = await loadSerializingBridge();
    const handler = vi.fn(() => undefined);
    const endpoint = bridge.buildProvider<void, void>('window-controls.test');
    endpoint.provider(handler);

    await expect(endpoint.invoke()).resolves.toBeUndefined();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it.each(['synchronous', 'asynchronous'] as const)(
    'rejects %s provider failures without sending private error details',
    async (failureMode) => {
      const { bridge, outbound } = await loadSerializingBridge();
      const error = Object.assign(new Error('private password and token'), { secret: 'private value' });
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const interceptor = vi.fn(async () => {});
      bridge.intercept(interceptor);
      const endpoint = bridge.buildProvider<string, void>('test.failure');
      endpoint.provider(() => {
        if (failureMode === 'synchronous') throw error;
        return Promise.reject(error);
      });

      await expect(endpoint.invoke()).rejects.toThrow('Bridge provider "test.failure" failed');
      expect(outbound.slice(1)).toEqual([
        { name: expect.stringMatching(/^subscribe\.error-test\.failure/), data: undefined },
      ]);
      expect(interceptor).not.toHaveBeenCalled();
    }
  );

  it.each(['success', 'failure'] as const)('removes both reply listeners after %s', async (outcome) => {
    const { bridge, getIncoming, outbound } = await loadLoopbackBridge();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const endpoint = bridge.buildProvider<string, void>('test.cleanup');
    endpoint.provider(() => {
      if (outcome === 'failure') throw new Error('failure');
      return 'result';
    });

    if (outcome === 'failure') {
      await expect(endpoint.invoke()).rejects.toThrow('Bridge provider "test.cleanup" failed');
    } else {
      await expect(endpoint.invoke()).resolves.toBe('result');
    }

    const { id } = outbound[0].data as { id: string };
    expect(getIncoming()?.emit(`subscribe.callback-test.cleanup${id}`, 'late reply')).toBe(false);
    expect(getIncoming()?.emit(`subscribe.error-test.cleanup${id}`, undefined)).toBe(false);
  });
});
