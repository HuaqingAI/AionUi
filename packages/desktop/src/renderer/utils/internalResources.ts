/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type { TFunction } from 'i18next';

/** Prefer a Chinese display name while keeping the internal skill name as the fallback. */
export const getSkillDisplayName = (
  skill: { name: string; displayName?: string; source?: string },
  t: TFunction
): string => {
  const displayName = skill.displayName?.trim();
  if (displayName && /\p{Script=Han}/u.test(displayName)) return displayName;
  if (skill.source !== 'builtin') return skill.name;

  const builtinName = t(`settings.skillsHub.builtinNames.${skill.name}`, { defaultValue: skill.name });
  return /\p{Script=Han}/u.test(builtinName) ? builtinName : skill.name;
};

/** Localize built-in skill descriptions for display without changing the skill metadata. */
export const getSkillDisplayDescription = (
  skill: { name: string; description?: string; source?: string },
  t: TFunction
): string => {
  const description = skill.description ?? '';
  if (skill.source !== 'builtin') return description;
  return t(`settings.skillsHub.builtinDescriptions.${skill.name}`, { defaultValue: description });
};

/** Resources reserved for AionUi internals and hidden from user-facing pickers. */
export const isAionUiInternalResource = (name?: string): boolean => (name ?? '').trim().startsWith('aionui-');

const REMOVED_OFFICIAL_SKILLS = new Set([
  'xiaohongshu-recruiter',
  'weixin-file-send',
  'x-recruiter',
  'story-roleplay',
  'openclaw-setup',
  'moltbook',
]);

export const filterVisibleSkills = <T extends { name?: string; source?: string }>(items: T[]): T[] =>
  items.filter(
    (item) =>
      !isAionUiInternalResource(item.name) &&
      !(item.source === 'builtin' && REMOVED_OFFICIAL_SKILLS.has(item.name ?? ''))
  );

export const filterVisibleMcpServers = <T extends { name?: string }>(items: T[]): T[] =>
  items.filter((item) => !isAionUiInternalResource(item.name));
