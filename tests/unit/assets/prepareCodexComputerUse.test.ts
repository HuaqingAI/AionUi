import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import yauzl from 'yauzl';

const {
  prepareCodexComputerUse,
  verifyCodexComputerUseBundle,
} = require('../../../packages/shared-scripts/src/prepare-codex-computer-use');
const projectRoot = path.resolve(__dirname, '../../..');
const fixtures: string[] = [];

afterEach(() => {
  for (const fixture of fixtures) rmSync(fixture, { recursive: true, force: true });
  fixtures.length = 0;
});

function createBundleFixture(): string {
  const fixture = mkdtempSync(path.join(tmpdir(), 'hqbuddy-cua-bundle-test-'));
  fixtures.push(fixture);
  const bundleDir = path.join(fixture, 'resources', 'windows', 'support', 'codex-computer-use');
  mkdirSync(bundleDir, { recursive: true });
  copyFileSync(
    path.join(projectRoot, 'resources', 'windows', 'support', 'codex-computer-use', 'manifest.json'),
    path.join(bundleDir, 'manifest.json')
  );
  return fixture;
}

function readArchiveHashes(archivePath: string): Promise<Record<string, string>> {
  return new Promise((resolve, reject) => {
    yauzl.open(archivePath, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) return reject(error || new Error('ZIP could not be opened'));
      const hashes: Record<string, string> = {};
      zip.on('error', reject);
      zip.on('end', () => resolve(hashes));
      zip.on('entry', (entry: yauzl.Entry) => {
        if (entry.fileName.endsWith('/')) return zip.readEntry();
        const name = entry.fileName.replace(/^\.\//, '');
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) return reject(streamError || new Error(`Cannot read ${name}`));
          const hash = createHash('sha256');
          stream.on('error', reject);
          stream.on('data', (chunk: Buffer) => hash.update(chunk));
          stream.on('end', () => {
            hashes[name] = hash.digest('hex');
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}

describe('source-built Codex computer-use bundle', () => {
  it('ships exactly the offline runtime files declared by the manifest', async () => {
    const manifest = verifyCodexComputerUseBundle(projectRoot);
    const hashes = await readArchiveHashes(
      path.join(projectRoot, 'resources', 'windows', 'support', 'codex-computer-use', manifest.archive)
    );
    expect(hashes).toEqual(manifest.files);
    expect(Object.keys(hashes).some((name) => /node_modules\/(typescript|ts-node)\//.test(name))).toBe(false);
    expect(hashes).toHaveProperty('node_modules/@modelcontextprotocol/sdk/LICENSE');
  });

  it('rejects a damaged archive before it can be distributed', () => {
    const fixture = createBundleFixture();
    writeFileSync(
      path.join(fixture, 'resources', 'windows', 'support', 'codex-computer-use', 'codex-computer-use.zip'),
      'truncated'
    );
    expect(() => verifyCodexComputerUseBundle(fixture)).toThrow(/checksum/);
  });

  it('rejects a manifest missing the native executable', () => {
    const fixture = createBundleFixture();
    const manifest = verifyCodexComputerUseBundle(projectRoot);
    delete manifest.files['bin/codex-computer-use.exe'];
    writeFileSync(
      path.join(fixture, 'resources', 'windows', 'support', 'codex-computer-use', 'manifest.json'),
      JSON.stringify(manifest)
    );
    expect(() => verifyCodexComputerUseBundle(fixture)).toThrow(/missing bin\/codex-computer-use.exe/);
  });

  it.skipIf(process.platform !== 'win32')(
    'rejects incomplete local source without replacing the prepared bundle',
    () => {
      const fixture = createBundleFixture();
      const sourceDir = path.join(fixture, 'source');
      mkdirSync(sourceDir);
      expect(() => prepareCodexComputerUse({ projectRoot: fixture, sourceDir })).toThrow(/missing src\/index.ts/);
    }
  );
});
