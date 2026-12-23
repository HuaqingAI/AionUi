#!/usr/bin/env node

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const directory = path.join(root, 'resources', 'connector-plugins');
const archivePath = path.join(directory, 'connector-plugins.zip');
const manifestPath = path.join(directory, 'manifest.json');

if (!fs.existsSync(archivePath) || !fs.existsSync(manifestPath)) {
  throw new Error('Missing WorkBuddy connector bundle or manifest under resources/connector-plugins');
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const stat = fs.statSync(archivePath);
if (Number(manifest.contentLength) !== stat.size) {
  throw new Error(`WorkBuddy connector bundle size mismatch: expected ${manifest.contentLength}, got ${stat.size}`);
}

const hash = crypto.createHash('sha256').update(fs.readFileSync(archivePath)).digest('hex');
if (hash !== String(manifest.bundleSha256).toLowerCase()) {
  throw new Error(`WorkBuddy connector bundle SHA-256 mismatch: expected ${manifest.bundleSha256}, got ${hash}`);
}

console.log(`[connectors] verified bundled WorkBuddy archive ${stat.size} bytes (${hash})`);
