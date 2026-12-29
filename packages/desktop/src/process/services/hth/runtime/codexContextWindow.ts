/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';

function effectiveCodexContextWindow(
  config: Record<string, unknown>,
  catalog: unknown,
  modelId: string
): number | null {
  if (typeof catalog !== 'object' || catalog === null || !('models' in catalog) || !Array.isArray(catalog.models)) {
    return null;
  }
  const model = catalog.models.find(
    (candidate): candidate is Record<string, unknown> =>
      typeof candidate === 'object' && candidate !== null && candidate.slug === modelId
  );
  if (!model) return null;

  // Codex 0.151.0 resolves context_window before max_context_window and defaults usable capacity to 95%.
  const configuredWindow = config.model_context_window;
  const maxWindow = model.max_context_window;
  let contextWindow = configuredWindow ?? model.context_window ?? maxWindow;
  if (configuredWindow != null && maxWindow != null) {
    if (
      typeof configuredWindow !== 'number' ||
      !Number.isSafeInteger(configuredWindow) ||
      typeof maxWindow !== 'number' ||
      !Number.isSafeInteger(maxWindow) ||
      maxWindow <= 0
    ) {
      return null;
    }
    // Codex models-manager caps an explicit override at the catalog's supported maximum.
    contextWindow = Math.min(configuredWindow, maxWindow);
  }
  const percent = model.effective_context_window_percent ?? 95;
  if (
    typeof contextWindow !== 'number' ||
    !Number.isSafeInteger(contextWindow) ||
    contextWindow <= 0 ||
    typeof percent !== 'number' ||
    !Number.isInteger(percent) ||
    percent <= 0 ||
    percent > 100 ||
    !Number.isSafeInteger(contextWindow * percent)
  ) {
    return null;
  }
  const effectiveWindow = Math.floor((contextWindow * percent) / 100);
  return effectiveWindow > 0 ? effectiveWindow : null;
}

/** Read only the selected Codex model's effective capacity for desktop display. */
export async function readCodexContextWindow(codexHomeDir: string, modelId: string): Promise<number | null> {
  if (typeof modelId !== 'string' || modelId.trim() === '') return null;
  try {
    const config = parseToml(await fs.readFile(path.join(codexHomeDir, 'config.toml'), 'utf8'));
    if (typeof config.model_catalog_json !== 'string' || config.model_catalog_json.trim() === '') return null;
    const catalogPath = path.resolve(codexHomeDir, config.model_catalog_json);
    const catalog: unknown = JSON.parse(await fs.readFile(catalogPath, 'utf8'));
    return effectiveCodexContextWindow(config, catalog, modelId);
  } catch {
    return null;
  }
}
