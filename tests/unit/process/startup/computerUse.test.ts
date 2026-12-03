/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { access, cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as initStorage from '@process/utils/initStorage';
import {
  ensureComputerUseReadyOnStartup,
  getComputerUseSessionMcpServer,
} from '@process/resources/builtinMcp/computerUse';

const fixture = vi.hoisted(() => ({ dataPath: '' }));
vi.mock('@process/utils/initStorage', () => ({ getSystemDir: () => ({ workDir: fixture.dataPath }) }));
vi.mock('@process/startup/opencodeStartup', () => ({ findManagedNodeExecutableSync: () => process.execPath }));

const temporaryDirectories: string[] = [];
const bundledDirectory = path.resolve('resources/windows/support/codex-computer-use');

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function createFixture(): Promise<string> {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
  vi.stubEnv('AIONUI_E2E_TEST', '0');
  const directory = await mkdtemp(path.join(tmpdir(), 'hqbuddy-computer-use-'));
  temporaryDirectories.push(directory);
  fixture.dataPath = path.join(directory, 'HQBuddy Dev 中文');
  return directory;
}

describe('source-built computer-use runtime', () => {
  it('installs the offline payload once for concurrent requests and returns the managed session descriptor', async () => {
    await createFixture();
    const options = { dataPath: fixture.dataPath, bundledDirectory };
    const roots = await Promise.all([
      ensureComputerUseReadyOnStartup(options),
      ensureComputerUseReadyOnStartup(options),
    ]);
    const root = path.join(fixture.dataPath, 'runtime', 'npm-global', 'codex-computer-use');
    expect(roots).toEqual([root, root]);
    expect((await stat(path.join(root, 'bin/codex-computer-use.exe'))).size).toBeGreaterThan(0);
    expect(await getComputerUseSessionMcpServer()).toEqual({
      id: 'computer-use',
      name: 'computer-use',
      transport: {
        type: 'stdio',
        command: process.execPath,
        args: [path.join(root, 'bin/codex-cua-mcp.js')],
        env: { CUA_AGENT_NAME: '华青智能助手' },
      },
    });
  }, 30000);

  it('keeps a valid installation and repairs a damaged entry point from the bundled source build', async () => {
    await createFixture();
    const options = { dataPath: fixture.dataPath, bundledDirectory };
    const root = (await ensureComputerUseReadyOnStartup(options))!;
    const wrapper = path.join(root, 'bin/codex-cua-mcp.js');
    const original = await readFile(wrapper, 'utf8');
    const before = await stat(wrapper);
    await ensureComputerUseReadyOnStartup(options);
    expect((await stat(wrapper)).mtimeMs).toBe(before.mtimeMs);
    await writeFile(wrapper, 'broken entry point');
    await ensureComputerUseReadyOnStartup(options);
    expect(await readFile(wrapper, 'utf8')).toBe(original);
  }, 30000);

  it('rejects a damaged bundle without replacing an existing installation and allows retry', async () => {
    const directory = await createFixture();
    const damagedBundle = path.join(directory, 'bundle');
    await mkdir(damagedBundle);
    const manifest = JSON.parse(await readFile(path.join(bundledDirectory, 'manifest.json'), 'utf8'));
    await cp(path.join(bundledDirectory, manifest.archive), path.join(damagedBundle, manifest.archive));
    await writeFile(path.join(damagedBundle, 'manifest.json'), JSON.stringify({ ...manifest, sha256: '0'.repeat(64) }));
    const root = path.join(fixture.dataPath, 'runtime', 'npm-global', 'codex-computer-use');
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, 'previous-installation'), 'keep');
    await expect(
      ensureComputerUseReadyOnStartup({ dataPath: fixture.dataPath, bundledDirectory: damagedBundle })
    ).rejects.toThrow('checksum mismatch');
    expect(await readFile(path.join(root, 'previous-installation'), 'utf8')).toBe('keep');
    await expect(ensureComputerUseReadyOnStartup({ dataPath: fixture.dataPath, bundledDirectory })).resolves.toBe(root);
  }, 30000);

  it('rejects manifest paths that escape the installation directory', async () => {
    const directory = await createFixture();
    const manifest = JSON.parse(await readFile(path.join(bundledDirectory, 'manifest.json'), 'utf8'));
    manifest.files['../escape.js'] = '0'.repeat(64);
    await writeFile(path.join(directory, 'manifest.json'), JSON.stringify(manifest));
    await expect(
      ensureComputerUseReadyOnStartup({ dataPath: fixture.dataPath, bundledDirectory: directory })
    ).rejects.toThrow('Invalid bundled codex-computer-use manifest');
    await expect(access(path.join(directory, 'escape.js'))).rejects.toBeDefined();
  });

  it.each(['darwin', 'linux'] as const)(
    'skips installation and session injection on %s before reading storage',
    async (platform) => {
      vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
      const getSystemDir = vi.spyOn(initStorage, 'getSystemDir').mockImplementation(() => {
        throw new Error('Unsupported hosts must not read the computer-use runtime directory');
      });
      await expect(ensureComputerUseReadyOnStartup({ bundledDirectory: 'missing' })).resolves.toBeNull();
      await expect(getComputerUseSessionMcpServer()).resolves.toBeNull();
      expect(getSystemDir).not.toHaveBeenCalled();
    }
  );
});
