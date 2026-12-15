#!/usr/bin/env node

// Refreshes the models.dev snapshot shipped with the app (resources/models-dev/api.json.br).
// Usage: node scripts/updateModelsDevSnapshot.js
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const SOURCE_URL = 'https://models.dev/api.json';
const OUTPUT_FILE = path.join(__dirname, '..', 'resources', 'models-dev', 'api.json.br');

async function main() {
  const response = await fetch(SOURCE_URL, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error('models.dev responded with ' + response.status);
  const body = await response.text();
  const payload = JSON.parse(body);
  if (!payload.openai?.models || !payload.deepseek?.models) throw new Error('models.dev payload looks incomplete');

  const compressed = zlib.brotliCompressSync(Buffer.from(body), {
    params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: zlib.constants.BROTLI_MAX_QUALITY,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length,
    },
  });
  fs.mkdirSync(path.dirname(OUTPUT_FILE), { recursive: true });
  fs.writeFileSync(OUTPUT_FILE, compressed);
  console.log('Wrote ' + OUTPUT_FILE + ' (' + body.length + ' -> ' + compressed.length + ' bytes)');
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
