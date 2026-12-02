#!/usr/bin/env node

// Official, unmodified release archives. SHA256 values are pinned from v0.72.0.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const VERSION = '0.72.0';
const ARCHIVES = {
  'win32-x64': ['windows_amd64.zip', '5197c1b69564089cdc229fc1260a0e25db1e722b1b7db45fe1542c3c43edf9ae'],
  'win32-arm64': ['windows_arm64.zip', 'e4b83b66c4045971dd9a47cdef16dd02af471aaa6667dd303e63b1a669162927'],
  'darwin-x64': ['darwin_amd64.tar.gz', '60439dc6bf794c4182a1a4cac147d642f839d55201607208979eb23aecd09be9'],
  'darwin-arm64': ['darwin_arm64.tar.gz', '6e8576c5b6b9914a86850f6ff4fb81c5a09e706f91f70f64d5f398558bdc9db8'],
  'linux-x64': ['linux_amd64.tar.gz', 'daf719b32ca2778770bb92955e231a07414d754378b9af328aa2642862479804'],
  'linux-arm64': ['linux_arm64.tar.gz', '02180b857480302fd934e9ddbd50fe2f73229f99062f88756abc6de9df5e95cf'],
};

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function verifyFrpcBundle(root, platform, arch) {
  const key = platform + '-' + arch;
  const pinned = ARCHIVES[key];
  if (!pinned) throw new Error('Unsupported frpc target: ' + key);
  const directory = path.join(root, key);
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
  const binary = path.join(directory, platform === 'win32' ? 'frpc.exe' : 'frpc');
  if (
    manifest.version !== VERSION ||
    manifest.platform !== platform ||
    manifest.arch !== arch ||
    manifest.archiveSha256 !== pinned[1] ||
    manifest.sha256 !== sha256(binary) ||
    !fs.existsSync(path.join(directory, 'LICENSE'))
  ) {
    throw new Error('Invalid bundled frpc: ' + key);
  }
  return directory;
}

function prepareFrpc({ projectRoot, platform, arch }) {
  const key = platform + '-' + arch;
  const pinned = ARCHIVES[key];
  if (!pinned) throw new Error('Unsupported frpc target: ' + key);
  const root = path.join(projectRoot, 'resources', 'bundled-frp');
  try {
    return verifyFrpcBundle(root, platform, arch);
  } catch {
    // Missing or corrupt artifacts are replaced from the pinned official archive.
  }
  const cache = path.join(projectRoot, '.tmp', 'frp');
  fs.mkdirSync(cache, { recursive: true });
  const archiveName = 'frp_' + VERSION + '_' + pinned[0];
  const archive = path.join(cache, archiveName);
  const source = 'https://github.com/fatedier/frp/releases/download/v' + VERSION + '/' + archiveName;
  if (!fs.existsSync(archive) || sha256(archive) !== pinned[1]) {
    const temporary = archive + '.download';
    execFileSync(
      process.platform === 'win32' ? 'curl.exe' : 'curl',
      [
        '--fail',
        '--location',
        '--silent',
        '--show-error',
        '--proto',
        '=https',
        '--tlsv1.2',
        '--retry',
        '2',
        '--connect-timeout',
        '15',
        '--max-time',
        '180',
        '--output',
        temporary,
        source,
      ],
      { stdio: 'inherit', windowsHide: true }
    );
    if (sha256(temporary) !== pinned[1]) {
      fs.rmSync(temporary, { force: true });
      throw new Error('Official frp archive SHA256 mismatch: ' + archiveName);
    }
    fs.renameSync(temporary, archive);
  }
  const staging = fs.mkdtempSync(path.join(cache, 'extract-'));
  try {
    execFileSync('tar', ['-xf', archive, '-C', staging], { stdio: 'inherit', windowsHide: true });
    const extracted = path.join(staging, archiveName.replace(/\.(?:zip|tar\.gz)$/, ''));
    const directory = path.join(root, key);
    fs.mkdirSync(directory, { recursive: true });
    const name = platform === 'win32' ? 'frpc.exe' : 'frpc';
    const binary = path.join(directory, name);
    fs.copyFileSync(path.join(extracted, name), binary);
    fs.copyFileSync(path.join(extracted, 'LICENSE'), path.join(directory, 'LICENSE'));
    if (platform !== 'win32') fs.chmodSync(binary, 0o755);
    const binarySha256 = sha256(binary);
    fs.writeFileSync(
      path.join(directory, 'manifest.json'),
      JSON.stringify(
        {
          version: VERSION,
          platform,
          arch,
          source,
          archiveSha256: pinned[1],
          officialBinarySha256: binarySha256,
          sha256: binarySha256,
        },
        null,
        2
      ) + '\n'
    );
    verifyFrpcBundle(root, platform, arch);
    console.log('Prepared official frpc v' + VERSION + ' for ' + key);
    return directory;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

// Deep macOS signing changes Mach-O signatures. Refresh runtime hashes after
// nested binaries are signed and before the outer application seal is created.
function recordSignedFrpcHashes(resourcesDir) {
  const root = path.join(resourcesDir, 'bundled-frp');
  for (const key of fs.readdirSync(root)) {
    if (!key.startsWith('darwin-')) continue;
    const directory = path.join(root, key);
    const file = path.join(directory, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    manifest.sha256 = sha256(path.join(directory, 'frpc'));
    fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n');
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  prepareFrpc({
    projectRoot: path.resolve(__dirname, '..'),
    platform: args.includes('--platform') ? args[args.indexOf('--platform') + 1] : process.platform,
    arch: args.includes('--arch') ? args[args.indexOf('--arch') + 1] : process.arch,
  });
}

module.exports = { prepareFrpc, verifyFrpcBundle, recordSignedFrpcHashes };
