/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import yauzl from 'yauzl';
import { SkillMarketError } from './errors';

export type PackageFile = { path: string; size: number; sha256?: string };
export type PackageLimits = { maxFileBytes: number; maxTotalBytes: number };

function isGeneratedSkillMetadata(content: string, slug: string, version: string): boolean {
  if (Buffer.byteLength(content) > 2048) return false;
  let metadata: unknown;
  try {
    metadata = JSON.parse(content);
  } catch {
    return false;
  }
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return false;
  const record = metadata as Record<string, unknown>;
  return (
    Object.keys(record).length === 4 &&
    Object.hasOwn(record, 'ownerId') &&
    Object.hasOwn(record, 'slug') &&
    Object.hasOwn(record, 'version') &&
    Object.hasOwn(record, 'publishedAt') &&
    typeof record.ownerId === 'string' &&
    /^[0-9]{1,20}$/.test(record.ownerId) &&
    record.slug === slug &&
    record.version === version &&
    typeof record.publishedAt === 'number' &&
    Number.isSafeInteger(record.publishedAt) &&
    record.publishedAt > 0
  );
}

/** Normalize both archive and manifest paths before any Windows filesystem access. */
export function packagePath(value: string): string {
  const normalized = value.replace(/\\/g, '/');
  const parts = normalized.split('/');
  if (
    !normalized ||
    normalized.length > 1000 ||
    normalized.startsWith('/') ||
    parts.some(
      (part) =>
        !part ||
        part === '.' ||
        part === '..' ||
        [...part].some((character) => character.charCodeAt(0) < 32) ||
        /[<>:"|?*]/.test(part) ||
        /[. ]$/.test(part) ||
        /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
    )
  ) {
    throw new SkillMarketError('SKILL_MARKET_INVALID_PACKAGE');
  }
  return normalized;
}

/** Extract a bounded package, or only its manifests for Core's import preflight scanner. */
export async function extractSkillPackage(
  archive: string,
  destination: string,
  limits: PackageLimits,
  options: { manifestsOnly?: boolean } = {}
): Promise<PackageFile[]> {
  await fs.mkdir(destination, { recursive: true });
  const seen = new Set<string>();
  const files: PackageFile[] = [];
  let totalBytes = 0;

  await new Promise<void>((resolve, reject) => {
    yauzl.open(
      archive,
      { lazyEntries: true, validateEntrySizes: true, strictFileNames: !options.manifestsOnly },
      (error, zip) => {
        if (error || !zip) {
          reject(new SkillMarketError('SKILL_MARKET_INVALID_PACKAGE'));
          return;
        }
        if (!options.manifestsOnly && zip.entryCount > 15_000) {
          zip.close();
          reject(new SkillMarketError('SKILL_MARKET_SIZE_LIMIT_EXCEEDED'));
          return;
        }
        let settled = false;
        const fail = (reason: unknown): void => {
          if (settled) return;
          settled = true;
          zip.close();
          reject(reason instanceof SkillMarketError ? reason : new SkillMarketError('SKILL_MARKET_INVALID_PACKAGE'));
        };
        zip.on('error', fail);
        zip.on('end', () => {
          if (settled) return;
          settled = true;
          resolve();
        });
        zip.on('entry', (entry: yauzl.Entry) => {
          if (settled) return;
          let relativePath: string;
          try {
            let entryPath = entry.fileName.replace(/\/$/, '');
            if (options.manifestsOnly && !entryPath.startsWith('/') && !/^[a-zA-Z]:/.test(entryPath)) {
              // Core accepts explicit current-directory components in ordinary ZIP imports.
              entryPath = entryPath
                .split('/')
                .filter((part) => part && part !== '.')
                .join('/');
            }
            relativePath = packagePath(entryPath);
            if (options.manifestsOnly && path.posix.basename(relativePath).toLowerCase() !== 'skill.md') {
              zip.readEntry();
              return;
            }
            const unixType = (entry.externalFileAttributes >>> 16) & 0xf000;
            if ((entry.generalPurposeBitFlag & 1) !== 0 || (unixType && unixType !== 0x8000 && unixType !== 0x4000)) {
              throw new SkillMarketError('SKILL_MARKET_INVALID_PACKAGE');
            }
            if (entry.fileName.endsWith('/')) {
              zip.readEntry();
              return;
            }
            const key = relativePath.toLowerCase();
            if (seen.has(key)) throw new SkillMarketError('SKILL_MARKET_INVALID_PACKAGE');
            seen.add(key);
            totalBytes += entry.uncompressedSize;
            // In manifests-only mode these budgets count metadata, never skipped resource files.
            if (
              seen.size > 15_000 ||
              entry.uncompressedSize > limits.maxFileBytes ||
              totalBytes > limits.maxTotalBytes
            ) {
              throw new SkillMarketError('SKILL_MARKET_SIZE_LIMIT_EXCEEDED');
            }
          } catch (reason) {
            fail(reason);
            return;
          }
          zip.openReadStream(entry, (streamError, stream) => {
            if (streamError || !stream) {
              fail(streamError);
              return;
            }
            const chunks: Buffer[] = [];
            let bytes = 0;
            stream.on('error', fail);
            stream.on('data', (chunk: Buffer) => {
              bytes += chunk.length;
              if (bytes > entry.uncompressedSize || bytes > limits.maxFileBytes) {
                stream.destroy();
                fail(new SkillMarketError('SKILL_MARKET_SIZE_LIMIT_EXCEEDED'));
                return;
              }
              chunks.push(chunk);
            });
            stream.on('end', () => {
              if (settled) return;
              const content = Buffer.concat(chunks);
              const target = path.join(destination, ...relativePath.split('/'));
              fs.mkdir(path.dirname(target), { recursive: true })
                .then(() => fs.writeFile(target, content, { flag: 'wx' }))
                .then(() => {
                  files.push({
                    path: relativePath,
                    size: bytes,
                    sha256: createHash('sha256').update(content).digest('hex'),
                  });
                  zip.readEntry();
                })
                .catch(fail);
            });
          });
        });
        zip.readEntry();
      }
    );
  });
  return files;
}

/** Locate exactly one skill root and verify all content against the fixed-version manifest. */
export function verifySkillPackage(
  actual: PackageFile[],
  manifest: PackageFile[],
  metadata?: { content: string; slug: string; version: string }
): { prefix: string; files: PackageFile[] } {
  const roots = actual.filter((file) => file.path.split('/').at(-1)?.toLowerCase() === 'skill.md');
  if (roots.length !== 1) throw new SkillMarketError('SKILL_MARKET_INVALID_PACKAGE');
  const root = roots[0].path;
  const prefix = root.slice(0, root.length - 'SKILL.md'.length);
  const files = actual.map((file) => {
    if (!file.path.startsWith(prefix)) throw new SkillMarketError('SKILL_MARKET_INVALID_PACKAGE');
    return { ...file, path: file.path.slice(prefix.length) };
  });
  const expected = new Map(manifest.map((file) => [packagePath(file.path), file]));
  // SkillHub may append root metadata without listing it in the version manifest.
  const manifestFiles = files.filter((file) => file.path !== '_meta.json' || expected.has('_meta.json'));
  if (!expected.size || expected.size !== manifestFiles.length) {
    throw new SkillMarketError('SKILL_MARKET_INTEGRITY_MISMATCH');
  }
  for (const file of manifestFiles) {
    const source = expected.get(file.path);
    if (!source || source.size !== file.size || (source.sha256 && source.sha256.toLowerCase() !== file.sha256)) {
      // The official ZIP replaces source metadata with marketplace ownership and version metadata.
      // Only that exact, non-executable root record may differ; receipts retain its actual bytes' hash.
      if (
        source &&
        file.path === '_meta.json' &&
        metadata &&
        Buffer.byteLength(metadata.content) === file.size &&
        createHash('sha256').update(metadata.content).digest('hex') === file.sha256 &&
        isGeneratedSkillMetadata(metadata.content, metadata.slug, metadata.version)
      )
        continue;
      throw new SkillMarketError('SKILL_MARKET_INTEGRITY_MISMATCH');
    }
  }
  return { prefix, files };
}

/** Verify the registered skill's real files without following symlinks outside its root. */
export async function verifyInstalledSkill(location: string, files: PackageFile[]): Promise<boolean> {
  try {
    if (!path.isAbsolute(location)) return false;
    const root = path.basename(location).toLowerCase() === 'skill.md' ? path.dirname(location) : location;
    const realRoot = await fs.realpath(root);
    const expectedPaths = new Set(files.map((file) => packagePath(file.path)));
    const pending = [''];
    let count = 0;
    while (pending.length) {
      const relativeDir = pending.pop() ?? '';
      for (const entry of await fs.readdir(path.join(realRoot, relativeDir), { withFileTypes: true })) {
        if (entry.isSymbolicLink()) return false;
        const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
        if (entry.isDirectory()) pending.push(relative);
        else if (entry.isFile()) {
          if (!expectedPaths.has(relative)) return false;
          count += 1;
        } else return false;
      }
    }
    if (count !== files.length) return false;
    for (const file of files) {
      const target = path.join(realRoot, ...packagePath(file.path).split('/'));
      const stat = await fs.lstat(target);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== file.size) return false;
      const realFile = await fs.realpath(target);
      const relative = path.relative(realRoot, realFile);
      if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return false;
      const hash = createHash('sha256')
        .update(await fs.readFile(realFile))
        .digest('hex');
      if (!file.sha256 || hash !== file.sha256) return false;
    }
    return true;
  } catch {
    return false;
  }
}
