/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ISessionMcpServer } from '@/common/config/storage';
import { findManagedNodeExecutableSync } from '@process/startup/opencodeStartup';
import { getSystemDir } from '@process/utils/initStorage';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';

type ComputerUseManifest = {
  schemaVersion: 1;
  name: 'codex-cua-mcp';
  version: string;
  platform: 'win32';
  archive: 'codex-computer-use.zip';
  sha256: string;
  files: Record<string, string>;
};

type ComputerUseOptions = {
  dataPath?: string;
  bundledDirectory?: string;
};

const REQUIRED_FILES = [
  'package.json',
  'bin/codex-cua-mcp.js',
  'bin/codex-computer-use.exe',
  'dist/index.js',
  'config/computer-use/config.json',
  'node_modules/@modelcontextprotocol/sdk/package.json',
  'node_modules/zod/package.json',
] as const;
const installations = new Map<string, Promise<string>>();
const verifiedBundles = new Map<string, string>();

async function fileHash(file: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}

function isSafeBundlePath(file: string): boolean {
  return (
    file.length > 0 &&
    !file.includes('\\') &&
    !file.includes(':') &&
    !file.includes('\0') &&
    file.split('/').every((segment) => segment.length > 0 && segment !== '.' && segment !== '..')
  );
}

async function readBundleManifest(directory: string): Promise<ComputerUseManifest> {
  const manifest = JSON.parse(await fs.readFile(path.join(directory, 'manifest.json'), 'utf8')) as ComputerUseManifest;
  if (
    !manifest ||
    manifest.schemaVersion !== 1 ||
    manifest.name !== 'codex-cua-mcp' ||
    manifest.platform !== 'win32' ||
    typeof manifest.version !== 'string' ||
    manifest.archive !== 'codex-computer-use.zip' ||
    !/^[a-f0-9]{64}$/.test(manifest.sha256) ||
    !manifest.files ||
    typeof manifest.files !== 'object' ||
    Array.isArray(manifest.files) ||
    !Object.entries(manifest.files).every(
      ([file, hash]) => isSafeBundlePath(file) && typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash)
    ) ||
    !REQUIRED_FILES.every((file) => Object.hasOwn(manifest.files, file))
  ) {
    throw new Error('Invalid bundled codex-computer-use manifest');
  }
  return manifest;
}

async function findBundledDirectory(): Promise<string> {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates = [
    resourcesPath && path.join(resourcesPath, 'codex-computer-use'),
    path.resolve(process.cwd(), 'resources', 'windows', 'support', 'codex-computer-use'),
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      // eslint-disable-next-line no-await-in-loop -- prefer packaged resources over development resources.
      await fs.access(path.join(candidate, 'manifest.json'));
      return candidate;
    } catch {
      continue;
    }
  }
  throw new Error('Bundled codex-computer-use is missing');
}

async function validateInstalledFiles(
  directory: string,
  manifest: ComputerUseManifest,
  quick = false
): Promise<boolean> {
  const files = quick ? REQUIRED_FILES : Object.keys(manifest.files);
  try {
    // Hash file contents so interrupted installs and damaged dependencies are repaired.
    for (let index = 0; index < files.length; index += 64) {
      // eslint-disable-next-line no-await-in-loop -- bound filesystem concurrency for dependency trees.
      const results = await Promise.all(
        files.slice(index, index + 64).map(async (file) => {
          const installed = path.join(directory, ...file.split('/'));
          const stats = await fs.lstat(installed);
          return stats.isFile() && (await fileHash(installed)) === manifest.files[file];
        })
      );
      if (!results.every(Boolean)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function extractBundle(archivePath: string, directory: string, manifest: ComputerUseManifest): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    yauzl.open(archivePath, { lazyEntries: true }, (error, archive) => {
      if (error || !archive) {
        reject(error ?? new Error('Cannot open codex-computer-use bundle'));
        return;
      }
      const extracted = new Set<string>();
      const fail = (failure: unknown): void => {
        archive.close();
        reject(failure);
      };
      archive.on('error', fail);
      archive.on('end', resolve);
      archive.on('entry', (entry: yauzl.Entry) => {
        const file = entry.fileName.replace(/^\.\//, '');
        if (entry.fileName.endsWith('/')) {
          archive.readEntry();
          return;
        }
        const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
        if (
          !isSafeBundlePath(file) ||
          mode === 0o120000 ||
          !Object.hasOwn(manifest.files, file) ||
          extracted.has(file)
        ) {
          fail(new Error('Invalid file in codex-computer-use bundle'));
          return;
        }
        extracted.add(file);
        const destination = path.join(directory, ...file.split('/'));
        void fs.mkdir(path.dirname(destination), { recursive: true }).then(() => {
          archive.openReadStream(entry, (streamError, stream) => {
            if (streamError || !stream) {
              fail(streamError ?? new Error(`Cannot extract ${entry.fileName}`));
              return;
            }
            void pipeline(stream, createWriteStream(destination, { flags: 'wx' })).then(
              () => archive.readEntry(),
              fail
            );
          });
        }, fail);
      });
      archive.readEntry();
    });
  });
}

async function installBundle(dataPath: string, bundledDirectory?: string): Promise<string> {
  const bundle = bundledDirectory ?? (await findBundledDirectory());
  const manifest = await readBundleManifest(bundle);
  const target = path.join(dataPath, 'runtime', 'npm-global', 'codex-computer-use');
  const quick = verifiedBundles.get(target) === manifest.sha256;
  if (await validateInstalledFiles(target, manifest, quick)) {
    verifiedBundles.set(target, manifest.sha256);
    return target;
  }
  verifiedBundles.delete(target);
  const archivePath = path.join(bundle, manifest.archive);
  if ((await fileHash(archivePath)) !== manifest.sha256) {
    throw new Error('Bundled codex-computer-use checksum mismatch');
  }
  await fs.mkdir(path.dirname(target), { recursive: true });
  const staging = await fs.mkdtemp(path.join(path.dirname(target), '.codex-computer-use-'));
  const backup = `${target}.previous-${randomUUID()}`;
  let backedUp = false;
  try {
    await extractBundle(archivePath, staging, manifest);
    if (!(await validateInstalledFiles(staging, manifest))) {
      throw new Error('Bundled codex-computer-use files failed validation');
    }
    try {
      await fs.rename(target, backup);
      backedUp = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    try {
      await fs.rename(staging, target);
    } catch (error) {
      if (backedUp) await fs.rename(backup, target);
      throw error;
    }
    verifiedBundles.set(target, manifest.sha256);
    if (backedUp) await fs.rm(backup, { recursive: true, force: true });
    console.log('[ComputerUse] Source-built runtime installed:', target);
    return target;
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
  }
}

/** Install the source-built runtime offline, sharing concurrent startup/session requests. */
export async function ensureComputerUseReadyOnStartup(options: ComputerUseOptions = {}): Promise<string | null> {
  if (process.platform !== 'win32' || process.env.AIONUI_E2E_TEST === '1') return null;
  const dataPath = options.dataPath ?? getSystemDir().workDir;
  const active = installations.get(dataPath);
  if (active) return active;
  const installation = installBundle(dataPath, options.bundledDirectory);
  installations.set(dataPath, installation);
  try {
    return await installation;
  } finally {
    installations.delete(dataPath);
  }
}

/** Return the same built-in MCP descriptor for desktop, scheduled and web sessions. */
export async function getComputerUseSessionMcpServer(): Promise<ISessionMcpServer | null> {
  if (process.platform !== 'win32') return null;
  const dataPath = getSystemDir().workDir;
  const root = await ensureComputerUseReadyOnStartup({ dataPath });
  if (!root) return null;
  return {
    id: 'computer-use',
    name: 'computer-use',
    transport: {
      type: 'stdio',
      command: findManagedNodeExecutableSync(dataPath) ?? 'node',
      args: [path.join(root, 'bin', 'codex-cua-mcp.js')],
      env: { CUA_AGENT_NAME: '华青智能助手' },
    },
  };
}
