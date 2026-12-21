/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { BackendHttpError } from '@/common/adapter/httpBridge';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { MarketAccountContext } from './market/SkillMarketService';
import { SkillMarketError } from './market/errors';
import { extractSkillPackage } from './market/packageSecurity';

type ScannedSkill = { name: string; path: string };

/** Reject a complete import before Core can persist an override of a built-in skill. */
export async function assertSkillImportAllowed(
  skillPath: string,
  context: Pick<MarketAccountContext, 'request' | 'assertCurrent'>
): Promise<void> {
  const paths = await context.request<{ builtin_skills_dir: string }>('GET', '/api/skills/paths');
  if (!path.isAbsolute(paths.builtin_skills_dir)) throw new Error('Invalid built-in skills directory');

  let source = path.basename(skillPath).toLowerCase() === 'skill.md' ? path.dirname(skillPath) : skillPath;
  let staging: string | undefined;
  try {
    if (path.extname(skillPath).toLowerCase() === '.zip') {
      const limits = await context.request<{ max_file_bytes: number; max_total_bytes: number }>(
        'GET',
        '/api/skills/import-limits'
      );
      if (
        !Number.isSafeInteger(limits.max_file_bytes) ||
        limits.max_file_bytes <= 0 ||
        !Number.isSafeInteger(limits.max_total_bytes) ||
        limits.max_total_bytes <= 0
      ) {
        throw new Error('Invalid skill import size limits');
      }
      const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'aionui-skill-import-'));
      if (
        path.dirname(path.resolve(temporary)) !== path.resolve(os.tmpdir()) ||
        !path.basename(temporary).startsWith('aionui-skill-import-')
      ) {
        throw new Error('Invalid skill import staging directory');
      }
      staging = temporary;
      try {
        // Inspect metadata only; resource sizes and per-skill partial failures remain Core's responsibility.
        await extractSkillPackage(
          skillPath,
          staging,
          { maxFileBytes: limits.max_file_bytes, maxTotalBytes: limits.max_total_bytes },
          { manifestsOnly: true }
        );
      } catch (error) {
        const code =
          error instanceof SkillMarketError && error.code === 'SKILL_MARKET_SIZE_LIMIT_EXCEEDED'
            ? 'SKILL_IMPORT_FILE_TOO_LARGE'
            : 'SKILL_IMPORT_INVALID_ZIP';
        throw new BackendHttpError({
          method: 'POST',
          path: '/api/skills/import',
          status: 400,
          body: { success: false, code, error: code },
        });
      }
      source = staging;
    }

    const [builtins, candidates] = await Promise.all([
      context.request<{ skills: ScannedSkill[] }>('POST', '/api/skills/scan', {
        folder_path: paths.builtin_skills_dir,
      }),
      context.request<{ skills: ScannedSkill[] }>('POST', '/api/skills/scan', { folder_path: source }),
    ]);
    const reservedNames = new Set<string>();
    for (const skill of builtins.skills) {
      reservedNames.add(skill.name.toLowerCase());
      // Core's deletion guard also protects the on-disk directory name.
      reservedNames.add(path.basename(skill.path).toLowerCase());
    }
    const rootEntries = await fs.readdir(paths.builtin_skills_dir, { withFileTypes: true });
    for (const entry of rootEntries) {
      if (entry.isDirectory() || entry.isSymbolicLink()) reservedNames.add(entry.name.toLowerCase());
    }
    if (rootEntries.some((entry) => entry.name === 'auto-inject' && (entry.isDirectory() || entry.isSymbolicLink()))) {
      const autoEntries = await fs.readdir(path.join(paths.builtin_skills_dir, 'auto-inject'), { withFileTypes: true });
      for (const entry of autoEntries) {
        if (entry.isDirectory() || entry.isSymbolicLink()) reservedNames.add(entry.name.toLowerCase());
      }
    }
    const conflicts = [
      ...new Set(candidates.skills.map((skill) => skill.name).filter((name) => reservedNames.has(name.toLowerCase()))),
    ];
    if (conflicts.length) {
      throw new BackendHttpError({
        method: 'POST',
        path: '/api/skills/import',
        status: 400,
        body: {
          success: false,
          code: 'SKILL_IMPORT_BUILTIN_NAME_CONFLICT',
          error: 'SKILL_IMPORT_BUILTIN_NAME_CONFLICT',
          details: { skill_names: conflicts.toSorted() },
        },
      });
    }
    await context.assertCurrent();
  } finally {
    if (staging) await fs.rm(staging, { recursive: true, force: true });
  }
}
