import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileRemoteSessionStore } from './FileRemoteSessionStore.js';
import type { PersistedRemoteSession } from './RemoteAuthController.js';

describe('saved remote browser sessions', () => {
  let directory: string;
  let filePath: string;

  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'hqbuddy-remote-sessions-'));
    filePath = path.join(directory, 'pairings', 'sessions.json');
  });

  afterEach(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });

  it('restores only hashed credentials and public session metadata in a new process store', async () => {
    const session: PersistedRemoteSession = {
      id: 'remote-session-1',
      cookieHash: 'a'.repeat(64),
      csrfHash: 'b'.repeat(64),
      identity: { id: 'account-1', username: 'Alice' },
      createdAt: Date.UTC(2026, 11, 1),
      expiresAt: Date.UTC(2027, 2, 1),
      publicOrigin: 'https://d-device.remote.huaqing.run',
    };
    const store = new FileRemoteSessionStore(filePath);
    await expect(store.load()).resolves.toEqual([]);
    await store.save([
      { ...session, headers: { Authorization: 'Bearer must-never-be-saved' } } as PersistedRemoteSession,
    ]);

    expect(await new FileRemoteSessionStore(filePath).load()).toEqual([session]);
    expect(await fs.readFile(filePath, 'utf8')).not.toContain('must-never-be-saved');
    if (process.platform !== 'win32') expect((await fs.stat(filePath)).mode & 0o777).toBe(0o600);
  });

  it('orders queued saves so explicit revocation remains empty after restart', async () => {
    const store = new FileRemoteSessionStore(filePath);
    const session: PersistedRemoteSession = {
      id: 'remote-session-1',
      cookieHash: 'a'.repeat(64),
      csrfHash: 'b'.repeat(64),
      identity: { id: 'account-1', username: 'Alice' },
      createdAt: Date.UTC(2026, 11, 1),
      expiresAt: Date.UTC(2027, 2, 1),
    };
    await Promise.all([store.save([session]), store.save([])]);

    expect(await new FileRemoteSessionStore(filePath).load()).toEqual([]);
    expect(await fs.readdir(path.dirname(filePath))).toEqual(['sessions.json']);
  });

  it('rejects malformed saved data and failed writes instead of pretending pairings were saved', async () => {
    const store = new FileRemoteSessionStore(filePath);
    await store.save([]);
    await fs.writeFile(filePath, '{ invalid json');
    await expect(store.load()).rejects.toThrow();
    await fs.rm(filePath);
    await fs.mkdir(filePath);

    await expect(store.save([])).rejects.toThrow();
    expect(await fs.readdir(path.dirname(filePath))).toEqual(['sessions.json']);
  });
});
