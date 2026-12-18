/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * SkillDetailPage — detail view for a single skill, styled after the
 * assistant editor page (sticky top bar + centered section cards).
 *
 * A single "used by" list is the source of truth for the skill↔assistant
 * relation (GitHub-collaborators pattern): rows link to the assistant and
 * expose an inline remove; an "Add assistant" dropdown lists only the
 * assistants not yet attached. Builtin assistants are read-only because
 * their update path only accepts agent/defaults fields.
 */

import { ipcBridge } from '@/common';
import type { Assistant, UpdateAssistantRequest } from '@/common/types/agent/assistantTypes';
import { resolveLocaleKey } from '@/common/utils';
import AssistantAvatar from '@/renderer/pages/settings/AssistantSettings/AssistantAvatar';
import { Button, Dropdown, Menu, Message, Spin, Typography } from '@arco-design/web-react';
import { ArrowLeft, Close, Plus, Right } from '@icon-park/react';
import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router-dom';
import useSWR, { mutate as swrMutate } from 'swr';
import SettingsPageWrapper from '../components/SettingsPageWrapper';
import {
  filterVisibleSkillUsageAssistants,
  getAssistantsUsingSkill,
  SKILL_VISIBLE_ASSISTANTS_SWR_KEY,
} from './SkillUsedByStack';
import {
  filterVisibleSkills,
  getSkillDisplayDescription,
  getSkillDisplayName,
} from '@/renderer/utils/internalResources';
import SkillAvatar from './SkillAvatar';

interface SkillInfo {
  name: string;
  displayName?: string;
  iconUrl?: string | null;
  description: string;
  location: string;
  is_auto_inject: boolean;
  is_custom: boolean;
  source?: 'builtin' | 'custom' | 'cron' | 'extension';
}

const SectionCard: React.FC<{
  title: React.ReactNode;
  extra?: React.ReactNode;
  children: React.ReactNode;
  'data-testid'?: string;
}> = ({ title, extra, children, 'data-testid': dataTestId }) => (
  <section data-testid={dataTestId} className='rounded-16px border border-border-2 bg-base px-20px py-18px'>
    <div className='mb-14px flex items-center justify-between gap-12px'>
      <h2 className='m-0 text-14px font-600 text-t-primary'>{title}</h2>
      {extra}
    </div>
    {children}
  </section>
);

const SkillDetailPage: React.FC = () => {
  const { t, i18n } = useTranslation();
  const localeKey = resolveLocaleKey(i18n.language);
  const navigate = useNavigate();
  const { skillName = '' } = useParams<{ skillName: string }>();
  const decodedName = decodeURIComponent(skillName);
  const [saving, setSaving] = useState(false);

  const { data: skills, isLoading: skillsLoading } = useSWR<SkillInfo[]>('skills.list', () =>
    ipcBridge.fs.listAvailableSkills.invoke().then(filterVisibleSkills)
  );
  const {
    data: assistants,
    isLoading: assistantsLoading,
    mutate: mutateAssistants,
  } = useSWR<Assistant[]>(SKILL_VISIBLE_ASSISTANTS_SWR_KEY, () =>
    ipcBridge.assistants.list.invoke().then(filterVisibleSkillUsageAssistants)
  );

  const skill = useMemo(() => (skills ?? []).find((s) => s.name === decodedName), [skills, decodedName]);
  const usingAssistants = useMemo(
    () => getAssistantsUsingSkill(decodedName, assistants ?? []),
    [assistants, decodedName]
  );
  const editableAssistants = assistants ?? [];

  const assistantLabel = useCallback(
    (assistant: Assistant): string => assistant.name_i18n?.[localeKey] || assistant.name,
    [localeKey]
  );

  const goBack = useCallback(() => {
    void navigate('/settings/skills');
  }, [navigate]);

  const openAssistant = useCallback(
    (assistantId: string) => {
      void navigate('/assistants', { state: { openAssistantEditor: true, openAssistantId: assistantId } });
    },
    [navigate]
  );

  const sourceLabel = (s: SkillInfo): string => {
    if (s.source === 'custom') return t('settings.skillsHub.tabCustom', { defaultValue: 'Custom' });
    if (s.source === 'extension') return t('settings.extensionSkills', { defaultValue: 'Extension Skills' });
    if (s.is_auto_inject) return t('settings.autoInjectedSkills', { defaultValue: 'Auto-injected Skills' });
    return t('settings.skillsHub.tabOfficial', { defaultValue: 'Official' });
  };

  /** Attach or detach this skill on a single assistant. */
  const setAttachment = useCallback(
    async (assistant: Assistant, attach: boolean) => {
      setSaving(true);
      try {
        const detail = await ipcBridge.assistants.get.invoke({ id: assistant.id });
        const currentSkills = detail.capabilities.default_skill_ids ?? [];
        const enabledSkills = attach
          ? Array.from(new Set([...currentSkills, decodedName]))
          : currentSkills.filter((name) => name !== decodedName);
        const update: UpdateAssistantRequest = {
          id: assistant.id,
          enabled_skills: enabledSkills,
          // AionCore rebuilds user definitions on update, so resend their prompts and defaults.
          recommended_prompts: detail.prompts.recommended ?? [],
          defaults: {
            ...detail.defaults,
            skills: { mode: 'fixed', value: enabledSkills },
          },
        };
        await ipcBridge.assistants.update.invoke(update);
        Message.success(t('settings.skillsHub.detailAttachSuccess', { defaultValue: 'Assistants updated' }));
        await Promise.all([mutateAssistants(), swrMutate('assistants'), swrMutate('agents.boundAssistants.list')]);
      } catch (error) {
        console.error('Failed to update assistant skills:', error);
        Message.error(t('settings.skillsHub.detailAttachError', { defaultValue: 'Failed to update assistants' }));
      } finally {
        setSaving(false);
      }
    },
    [decodedName, mutateAssistants, t]
  );

  // Assistants that can still be added: editable and not yet using the skill.
  const addableAssistants = useMemo(() => {
    const usingIds = new Set(usingAssistants.map((a) => a.id));
    return editableAssistants.filter((a) => !usingIds.has(a.id));
  }, [editableAssistants, usingAssistants]);

  const loading = skillsLoading || assistantsLoading;

  return (
    <SettingsPageWrapper>
      <div data-testid='skill-detail-page' className='flex flex-col gap-16px'>
        <div className='flex items-center gap-10px'>
          <Button
            type='text'
            icon={<ArrowLeft size={16} />}
            onClick={goBack}
            data-testid='btn-back-skill-detail'
            className='!flex !items-center !gap-4px !rounded-8px !px-6px !text-t-primary'
          >
            {t('settings.skillsHub.detailBackToList', { defaultValue: 'All skills' })}
          </Button>
          <div className='truncate text-14px font-600 text-t-primary'>
            {skill
              ? getSkillDisplayName(skill, t)
              : decodedName || t('settings.skillsHub.detailTitle', { defaultValue: 'Skill Details' })}
          </div>
        </div>

        {loading ? (
          <div className='flex items-center justify-center py-64px'>
            <Spin />
          </div>
        ) : !skill ? (
          <div
            data-testid='skill-detail-not-found'
            className='rounded-12px border border-dashed border-border-1 bg-fill-1 px-16px py-40px text-center text-13px text-t-tertiary'
          >
            {t('settings.skillsHub.detailNotFound', { defaultValue: 'Skill not found. It may have been deleted.' })}
          </div>
        ) : (
          <div className='mx-auto flex w-full max-w-760px flex-col gap-16px'>
            {/* Basic info */}
            <SectionCard
              title={t('settings.skillsHub.detailInfoTitle', { defaultValue: 'Skill info' })}
              data-testid='skill-detail-info'
            >
              <div className='flex gap-16px'>
                <SkillAvatar name={skill.name} iconUrl={skill.iconUrl} builtin={skill.source === 'builtin'} size={48} />
                <div className='min-w-0 flex flex-col gap-6px'>
                  <div className='flex items-center gap-8px'>
                    <span className='text-16px font-600 text-t-primary'>{getSkillDisplayName(skill, t)}</span>
                    <span className='rounded-4px border border-border-2 bg-fill-1 px-6px py-1px text-11px text-t-secondary'>
                      {sourceLabel(skill)}
                    </span>
                  </div>
                  <p className='m-0 text-13px leading-relaxed text-t-secondary'>
                    {getSkillDisplayDescription(skill, t) ||
                      t('settings.skillsHub.detailNoDescription', { defaultValue: 'No description.' })}
                  </p>
                </div>
              </div>
            </SectionCard>

            {/* Single source of truth: assistants using this skill, with inline add/remove */}
            <SectionCard
              title={
                t('settings.skillsHub.detailUsedByTitle', { defaultValue: 'Used by' }) + ` (${usingAssistants.length})`
              }
              data-testid='skill-detail-used-by'
              extra={
                <Dropdown
                  trigger='click'
                  position='br'
                  disabled={saving || addableAssistants.length === 0}
                  droplist={
                    <Menu style={{ maxHeight: 320, overflow: 'auto' }}>
                      {addableAssistants.map((assistant) => (
                        <Menu.Item
                          key={assistant.id}
                          data-testid={`menu-add-assistant-${assistant.id}`}
                          onClick={() => void setAttachment(assistant, true)}
                        >
                          <span className='flex items-center gap-8px'>
                            <AssistantAvatar assistant={assistant} size={20} />
                            <span className='truncate'>{assistantLabel(assistant)}</span>
                          </span>
                        </Menu.Item>
                      ))}
                    </Menu>
                  }
                >
                  <Button
                    size='mini'
                    type='text'
                    loading={saving}
                    icon={<Plus size={14} />}
                    data-testid='btn-add-assistant'
                    className='!h-24px !px-8px !text-12px !text-t-secondary hover:!text-t-primary'
                  >
                    {t('settings.skillsHub.detailAddAssistant', { defaultValue: 'Attach to assistant' })}
                  </Button>
                </Dropdown>
              }
            >
              {usingAssistants.length === 0 ? (
                <div
                  data-testid='skill-detail-used-by-empty'
                  className='rounded-8px bg-fill-1 px-12px py-16px text-center text-12px text-t-tertiary'
                >
                  {t('settings.skillsHub.detailUsedByEmpty', {
                    defaultValue: 'No assistants are using this skill yet.',
                  })}
                </div>
              ) : (
                <div className='flex flex-col gap-4px'>
                  {usingAssistants.map((assistant) => (
                    <div
                      key={assistant.id}
                      className='group flex cursor-pointer items-center gap-10px rounded-8px px-12px py-10px transition-colors hover:bg-fill-1'
                      data-testid={`skill-used-by-row-${assistant.id}`}
                      onClick={() => openAssistant(assistant.id)}
                    >
                      <AssistantAvatar assistant={assistant} size={26} />
                      <Typography.Text className='flex-1 truncate text-13px font-500 text-t-primary'>
                        {assistantLabel(assistant)}
                      </Typography.Text>
                      <Button
                        size='mini'
                        type='text'
                        icon={<Close size={13} />}
                        data-testid={`btn-detach-${assistant.id}`}
                        className='!h-22px !px-6px !text-12px !text-t-tertiary hover:!text-danger-6 opacity-0 group-hover:opacity-100 transition-opacity'
                        onClick={(e) => {
                          e.stopPropagation();
                          void setAttachment(assistant, false);
                        }}
                      >
                        {t('settings.skillsHub.detailDetach', { defaultValue: 'Remove' })}
                      </Button>
                      <span className='flex items-center gap-2px text-12px text-t-tertiary group-hover:text-t-secondary'>
                        {t('settings.agentManagement.viewAssistant', { defaultValue: 'View' })}
                        <Right size={13} fill='currentColor' />
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <div className='mt-12px flex flex-wrap items-center justify-between gap-8px text-12px text-t-tertiary'>
                <span>{t('settings.skillMarket.startsNewConversation')}</span>
                {addableAssistants.length === 0 && (
                  <Button
                    size='mini'
                    type='text'
                    data-testid='btn-open-assistants'
                    onClick={() => void navigate('/assistants')}
                  >
                    {t('settings.skillMarket.openAssistants')}
                  </Button>
                )}
              </div>
            </SectionCard>
          </div>
        )}
      </div>
    </SettingsPageWrapper>
  );
};

export default SkillDetailPage;
