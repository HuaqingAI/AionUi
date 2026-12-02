/**
 * Build the local Codex CUA source into an offline Windows runtime bundle.
 * Usage: node packages/shared-scripts/src/prepare-codex-computer-use.js --source <repo>
 * AIONUI_CODEX_COMPUTER_USE_SOURCE can supply the source directory during packaging.
 */

const { execFileSync } = require('child_process');
const { createHash } = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ARCHIVE_NAME = 'codex-computer-use.zip';

/** Validate a prepared bundle before distributing it. */
function verifyCodexComputerUseBundle(projectRoot) {
  const bundleDir = path.join(projectRoot, 'resources', 'windows', 'support', 'codex-computer-use');
  const manifest = JSON.parse(fs.readFileSync(path.join(bundleDir, 'manifest.json'), 'utf8'));
  if (
    manifest.schemaVersion !== 1 ||
    manifest.name !== 'codex-cua-mcp' ||
    manifest.platform !== 'win32' ||
    manifest.archive !== ARCHIVE_NAME ||
    !manifest.files ||
    typeof manifest.files !== 'object'
  ) {
    throw new Error('Invalid Codex computer-use bundle manifest');
  }
  for (const required of [
    'bin/codex-cua-mcp.js',
    'bin/codex-computer-use.exe',
    'dist/index.js',
    'dist/server.js',
    'dist/runtime-config.js',
    'dist/transport/sky.js',
    'config/computer-use/config.json',
    'node_modules/@modelcontextprotocol/sdk/package.json',
    'node_modules/zod/package.json',
    'package.json',
    'LICENSE',
  ]) {
    if (!/^[a-f0-9]{64}$/.test(manifest.files[required] || '')) {
      throw new Error(`Codex computer-use bundle is missing ${required}`);
    }
  }
  const digest = createHash('sha256')
    .update(fs.readFileSync(path.join(bundleDir, ARCHIVE_NAME)))
    .digest('hex');
  if (digest !== manifest.sha256) {
    throw new Error('Codex computer-use archive checksum does not match its manifest');
  }
  return manifest;
}

/** Prepare a source-built bundle, or verify the checked-in bundle when no source is supplied. */
function prepareCodexComputerUse({
  projectRoot = path.resolve(__dirname, '../../..'),
  sourceDir = process.env.AIONUI_CODEX_COMPUTER_USE_SOURCE,
} = {}) {
  if (!sourceDir) return verifyCodexComputerUseBundle(projectRoot);
  if (process.platform !== 'win32') {
    throw new Error('Building Codex computer-use requires Windows 10 or 11');
  }
  if (Number(process.versions.node.split('.')[0]) < 18) {
    throw new Error('Building Codex computer-use requires Node.js 18 or newer');
  }
  const sourceRoot = path.resolve(sourceDir);
  for (const required of [
    'src/index.ts',
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'bin/codex-cua-mcp.js',
    'bin/codex-computer-use.exe',
    'config/computer-use/config.json',
    'LICENSE',
  ]) {
    if (!fs.statSync(path.join(sourceRoot, required), { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`Codex computer-use source is missing ${required}`);
    }
  }
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hqbuddy-codex-cua-'));
  const stage = path.join(temporaryRoot, 'source');
  const payload = path.join(temporaryRoot, 'payload');
  try {
    fs.mkdirSync(stage);
    for (const entry of ['src', 'bin', 'config', 'package.json', 'package-lock.json', 'tsconfig.json', 'LICENSE']) {
      fs.cpSync(path.join(sourceRoot, entry), path.join(stage, entry), { recursive: true });
    }
    // Run only fixed commands through cmd; source paths are passed as cwd, never shell text.
    const commandOptions = { cwd: stage, stdio: 'inherit', windowsHide: true };
    execFileSync('cmd.exe', ['/d', '/s', '/c', 'npm install --include=dev --no-audit --no-fund'], commandOptions);
    execFileSync('cmd.exe', ['/d', '/s', '/c', 'npm run build'], commandOptions);
    execFileSync(
      'cmd.exe',
      ['/d', '/s', '/c', 'npm prune --omit=dev --ignore-scripts --no-audit --no-fund'],
      commandOptions
    );
    fs.mkdirSync(payload);
    for (const entry of ['bin', 'config', 'dist', 'node_modules', 'package.json', 'package-lock.json', 'LICENSE']) {
      fs.cpSync(path.join(stage, entry), path.join(payload, entry), { recursive: true });
    }
    // npm's executable shims are unnecessary: the host launches the JS entry using managed Node.
    fs.rmSync(path.join(payload, 'node_modules', '.bin'), { recursive: true, force: true });
    const files = {};
    const pending = [''];
    while (pending.length) {
      const relativeDir = pending.pop();
      for (const entry of fs.readdirSync(path.join(payload, relativeDir), { withFileTypes: true })) {
        const relativePath = path.posix.join(relativeDir, entry.name);
        if (entry.isDirectory()) pending.push(relativePath);
        else if (entry.isFile()) {
          files[relativePath] = createHash('sha256')
            .update(fs.readFileSync(path.join(payload, relativePath)))
            .digest('hex');
        } else {
          throw new Error(`Unsupported file in Codex computer-use payload: ${relativePath}`);
        }
      }
    }
    const archivePath = path.join(temporaryRoot, ARCHIVE_NAME);
    // Windows 10/11 ships bsdtar, whose -a flag chooses ZIP from the output extension.
    execFileSync('tar.exe', ['-a', '-c', '-f', archivePath, '-C', payload, '.'], {
      stdio: 'inherit',
      windowsHide: true,
    });
    const packageJson = JSON.parse(fs.readFileSync(path.join(payload, 'package.json'), 'utf8'));
    const manifest = {
      schemaVersion: 1,
      name: packageJson.name,
      version: packageJson.version,
      platform: 'win32',
      archive: ARCHIVE_NAME,
      sha256: createHash('sha256').update(fs.readFileSync(archivePath)).digest('hex'),
      files,
    };
    const bundleDir = path.join(projectRoot, 'resources', 'windows', 'support', 'codex-computer-use');
    fs.mkdirSync(bundleDir, { recursive: true });
    fs.copyFileSync(archivePath, path.join(bundleDir, ARCHIVE_NAME));
    fs.writeFileSync(path.join(bundleDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    return verifyCodexComputerUseBundle(projectRoot);
  } finally {
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

module.exports = { prepareCodexComputerUse, verifyCodexComputerUseBundle };

if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    if (args.length && (args.length !== 2 || args[0] !== '--source')) {
      throw new Error('Usage: prepare-codex-computer-use.js [--source <repo>]');
    }
    const manifest = prepareCodexComputerUse({ sourceDir: args[1] || process.env.AIONUI_CODEX_COMPUTER_USE_SOURCE });
    console.log(`Codex computer-use ${manifest.version}: verified ${Object.keys(manifest.files).length} runtime files`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
