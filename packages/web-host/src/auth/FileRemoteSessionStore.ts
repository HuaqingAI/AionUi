import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { PersistedRemoteSession } from './RemoteAuthController.js';

const runFile = promisify(execFile);
const MAX_STORE_BYTES = 1024 * 1024;

/** Persist only hashed browser credentials and public identity metadata. */
export class FileRemoteSessionStore {
  private writes: Promise<void> = Promise.resolve();
  private directoryReady?: Promise<void>;
  private accountSid?: string;

  constructor(private readonly filePath: string) {}

  async load(): Promise<PersistedRemoteSession[]> {
    await this.writes;
    await this.prepareDirectory();
    let raw: string;
    try {
      const metadata = await fs.stat(this.filePath);
      if (metadata.size > MAX_STORE_BYTES) throw new Error('Remote session store exceeds its size limit');
      await this.restrictAccess(this.filePath, false);
      raw = await fs.readFile(this.filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const data: unknown = JSON.parse(raw);
    if (!data || typeof data !== 'object' || !('version' in data) || data.version !== 1 || !('sessions' in data)) {
      throw new Error('Invalid remote session store');
    }
    if (!Array.isArray(data.sessions) || data.sessions.length > 32) throw new Error('Invalid remote session store');
    return data.sessions as PersistedRemoteSession[];
  }

  save(sessions: PersistedRemoteSession[]): Promise<void> {
    // Snapshot now so later caller mutations cannot change an already queued write.
    const payload = JSON.stringify({
      version: 1,
      sessions: sessions.map((session) => ({
        id: session.id,
        cookieHash: session.cookieHash,
        csrfHash: session.csrfHash,
        identity: { id: session.identity.id, username: session.identity.username, email: session.identity.email },
        createdAt: session.createdAt,
        expiresAt: session.expiresAt,
        ...(session.publicOrigin ? { publicOrigin: session.publicOrigin } : {}),
      })),
    });
    if (sessions.length > 32 || Buffer.byteLength(payload) > MAX_STORE_BYTES) {
      return Promise.reject(new Error('Remote session store exceeds its size limit'));
    }
    const operation = this.writes.then(async () => {
      await this.prepareDirectory();
      const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
      try {
        await fs.writeFile(temporaryPath, payload, { encoding: 'utf8', mode: 0o600, flag: 'wx', flush: true });
        await this.restrictAccess(temporaryPath, false);
        await fs.rename(temporaryPath, this.filePath);
      } finally {
        await fs.rm(temporaryPath, { force: true });
      }
    });
    this.writes = operation.catch((): void => {});
    return operation;
  }

  private prepareDirectory(): Promise<void> {
    this.directoryReady ??= (async () => {
      const directory = path.dirname(this.filePath);
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      await this.restrictAccess(directory, true);
    })().catch((error: unknown) => {
      this.directoryReady = undefined;
      throw error;
    });
    return this.directoryReady;
  }

  private async restrictAccess(target: string, directory: boolean): Promise<void> {
    if (process.platform !== 'win32') {
      await fs.chmod(target, directory ? 0o700 : 0o600);
      return;
    }
    if (!this.accountSid) {
      const { stdout } = await runFile('whoami.exe', ['/user', '/fo', 'csv', '/nh'], { windowsHide: true });
      const sid = stdout.match(/\bS-1-[0-9-]+\b/)?.[0];
      if (!sid) throw new Error('The current Windows account could not be identified');
      this.accountSid = sid;
    }
    await runFile(
      'icacls.exe',
      [target, '/inheritance:r', '/grant:r', `*${this.accountSid}:${directory ? '(OI)(CI)F' : 'F'}`],
      {
        windowsHide: true,
      }
    );
  }
}
