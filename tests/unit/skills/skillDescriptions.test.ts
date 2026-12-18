/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { createInstance } from 'i18next';
import { describe, expect, it } from 'vitest';
import { getSkillDisplayDescription, getSkillDisplayName } from '@/renderer/utils/internalResources';
import enSettings from '@/renderer/services/i18n/locales/en-US/settings.json';
import zhSettings from '@/renderer/services/i18n/locales/zh-CN/settings.json';
import zhTWSettings from '@/renderer/services/i18n/locales/zh-TW/settings.json';

const createSkillTranslator = async (language = 'zh-CN') => {
  const i18n = createInstance();
  await i18n.init({
    lng: language,
    fallbackLng: 'en-US',
    resources: {
      'en-US': { translation: { settings: enSettings } },
      'zh-CN': { translation: { settings: zhSettings } },
      'zh-TW': { translation: { settings: zhTWSettings } },
    },
  });
  return i18n;
};

describe('skill display names', () => {
  it.each([
    { displayName: '育儿专家', expected: '育儿专家' },
    { displayName: '  育儿专家  ', expected: '育儿专家' },
    { displayName: 'Parenting Expert', expected: 'parenting-expert' },
    { displayName: '  ', expected: 'parenting-expert' },
    { displayName: undefined, expected: 'parenting-expert' },
  ])('uses $expected for display name $displayName while preserving the internal identifier', async (testCase) => {
    const i18n = await createSkillTranslator();
    const skill = Object.freeze({ name: 'parenting-expert', source: 'custom', displayName: testCase.displayName });

    expect(getSkillDisplayName(skill, i18n.t)).toBe(testCase.expected);
    expect(skill.name).toBe('parenting-expert');
  });

  it('localizes built-in names without assigning them to unrelated custom skills', async () => {
    const i18n = await createSkillTranslator();

    expect(getSkillDisplayName({ name: 'cron', source: 'builtin' }, i18n.t)).toBe('定时任务');
    expect(getSkillDisplayName({ name: 'cron', source: 'custom' }, i18n.t)).toBe('cron');
    expect(getSkillDisplayName({ name: 'unknown-skill', source: 'builtin' }, i18n.t)).toBe('unknown-skill');
  });

  it('uses Chinese built-in names when available and the internal identifier otherwise', async () => {
    const i18n = await createSkillTranslator('zh-TW');
    const skill = { name: 'officecli-docx', source: 'builtin' };

    expect(getSkillDisplayName(skill, i18n.t)).toBe('Word 文件');
    await i18n.changeLanguage('en-US');
    expect(getSkillDisplayName(skill, i18n.t)).toBe('officecli-docx');
  });
});

describe('official skill display descriptions', () => {
  it.each(['officecli-docx', 'cron'] as const)(
    'shows the Chinese display description for %s without changing the skill metadata',
    async (name) => {
      const i18n = await createSkillTranslator();
      const skill = Object.freeze({ name, description: 'Original English skill metadata.', source: 'builtin' });

      const description = getSkillDisplayDescription(skill, i18n.t);

      expect(description).toBe(zhSettings.skillsHub.builtinDescriptions[name]);
      expect(description).toMatch(/\p{Script=Han}/u);
      expect(skill.description).toBe('Original English skill metadata.');
    }
  );

  it('falls back to the original description for a builtin skill without display copy', async () => {
    const i18n = await createSkillTranslator();
    const skill = { name: 'new-builtin-skill', description: 'Description from a newer release.', source: 'builtin' };

    expect(getSkillDisplayDescription(skill, i18n.t)).toBe('Description from a newer release.');
  });

  it.each(['custom', 'extension', 'cron', undefined])(
    'preserves the original description for a same-name skill from source %s',
    async (source) => {
      const i18n = await createSkillTranslator();
      const skill = { name: 'officecli-docx', description: 'User-provided description.', source };

      expect(getSkillDisplayDescription(skill, i18n.t)).toBe('User-provided description.');
    }
  );

  it('uses the current interface language when it changes', async () => {
    const i18n = await createSkillTranslator();
    const skill = { name: 'officecli-docx', description: 'Original metadata.', source: 'builtin' };
    expect(getSkillDisplayDescription(skill, i18n.t)).toBe(zhSettings.skillsHub.builtinDescriptions['officecli-docx']);

    await i18n.changeLanguage('en-US');
    expect(getSkillDisplayDescription(skill, i18n.t)).toBe(enSettings.skillsHub.builtinDescriptions['officecli-docx']);

    await i18n.changeLanguage('zh-TW');
    expect(getSkillDisplayDescription(skill, i18n.t)).toBe(
      zhTWSettings.skillsHub.builtinDescriptions['officecli-docx']
    );
  });
});
