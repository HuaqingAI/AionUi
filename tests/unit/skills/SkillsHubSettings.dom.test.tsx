import React from 'react';
/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 *
 * Unit tests for SkillsHubSettings component (SK3 in N4a).
 * Shallow verification: module import + basic structure.
 */

import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createInstance } from 'i18next';
import useSWR, { mutate as swrMutate, useSWRConfig } from 'swr';
import zhSettings from '@/renderer/services/i18n/locales/zh-CN/settings.json';

const mocks = vi.hoisted(() => ({
  listAvailableSkills: vi.fn(),
  getSkillPaths: vi.fn(),
  getSkillImportLimits: vi.fn(),
  listSkillImportHistory: vi.fn(),
  importSkills: vi.fn(),
  deleteSkill: vi.fn(),
  showOpen: vi.fn(),
  messageError: vi.fn(),
  messageSuccess: vi.fn(),
  messageWarning: vi.fn(),
  modalConfirm: vi.fn(),
}));

const searchParamsMock = vi.hoisted(() => ({
  current: new URLSearchParams(),
  setSearchParams: vi.fn(),
  pathname: '/settings/capabilities',
  state: undefined as unknown,
  navigate: vi.fn(),
}));

const descriptionLocale = vi.hoisted(() => ({
  translate: undefined as ((key: string, options?: Record<string, unknown>) => string) | undefined,
}));

vi.mock('@/common', () => ({
  ipcBridge: {
    fs: {
      listAvailableSkills: { invoke: mocks.listAvailableSkills },
      getSkillPaths: { invoke: mocks.getSkillPaths },
      getSkillImportLimits: { invoke: mocks.getSkillImportLimits },
      listSkillImportHistory: { invoke: mocks.listSkillImportHistory },
      importSkills: { invoke: mocks.importSkills },
      deleteSkill: { invoke: mocks.deleteSkill },
    },
    dialog: {
      showOpen: { invoke: mocks.showOpen },
    },
  },
}));

vi.mock('@arco-design/web-react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@arco-design/web-react')>();
  return {
    ...actual,
    Message: {
      ...actual.Message,
      error: mocks.messageError,
      success: mocks.messageSuccess,
      warning: mocks.messageWarning,
    },
    Modal: {
      ...actual.Modal,
      confirm: mocks.modalConfirm,
    },
  };
});

vi.mock('react-router-dom', () => ({
  useLocation: () => ({ pathname: searchParamsMock.pathname, state: searchParamsMock.state }),
  useNavigate: () => searchParamsMock.navigate,
  useSearchParams: () => [searchParamsMock.current, searchParamsMock.setSearchParams],
}));

vi.mock('react-i18next', () => {
  const t = (k: string, options?: Record<string, unknown>) => {
    if (k.startsWith('settings.skillsHub.builtinDescriptions.') && descriptionLocale.translate) {
      return descriptionLocale.translate(k, options);
    }
    const translations: Record<string, string> = {
      'settings.skillsHub.importError': 'Error importing skill',
      'settings.skillsHub.importPartialSuccess':
        'Imported {{successCount}} skill(s), {{failureCount}} failed: {{failures}}',
      'settings.skillsHub.importErrors.SKILL_IMPORT_FILE_TOO_LARGE':
        'A file in this skill is over the size limit. Remove the large file and try again.',
      'settings.skillsHub.importErrors.SKILL_IMPORT_BUILTIN_NAME_CONFLICT':
        'Built-in skills cannot be imported: {{names}}. Remove them from the import source and try again.',
    };
    const template = translations[k] ?? (typeof options?.defaultValue === 'string' ? options.defaultValue : k);
    return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(options?.[key] ?? ''));
  };
  return {
    useTranslation: () => ({ t, i18n: { language: 'en' } }),
  };
});

import SkillsHubSettings from '@/renderer/pages/settings/SkillsSettings/SkillsHubSettings';

const marketplaceSkill = {
  name: 'parenting-expert',
  displayName: '育儿专家',
  iconUrl: 'https://example.com/parenting.png',
  description: 'Family support.',
  location: '/tmp/user-skills/parenting-expert',
  is_auto_inject: false,
  is_custom: true,
  source: 'custom',
};

const skillSelectionCacheKeys = [
  'assistants.list',
  'skills.visible-assistants',
  'agents.boundAssistants.list',
  'guid.assistant.detail.assistant-1.zh-CN',
  'guid.assistant.detail.assistant-1.en-US',
  'skills.list',
  'skills-index',
];

const CachedSkillSelection: React.FC<{ cacheKey: string }> = ({ cacheKey }) => {
  useSWR(cacheKey, null);
  return null;
};

const seedSkillSelectionCaches = async () => {
  const { result } = renderHook(() => useSWRConfig());
  const keys = [...skillSelectionCacheKeys, 'conversation/existing'];
  const entries = render(
    <>
      {keys.map((key) => (
        <CachedSkillSelection key={key} cacheKey={key} />
      ))}
    </>
  );
  await act(async () => {
    await Promise.all(keys.map((key) => swrMutate(key, [], { revalidate: false })));
  });
  entries.unmount();
  return result.current.cache;
};

describe('SkillsHubSettings', () => {
  const triggerImport = async (sourceType: 'folder' | 'zip' = 'folder') => {
    fireEvent.click(screen.getByTestId('btn-add-skill'));
    const marker = await screen.findByTestId(`btn-add-skill-import-${sourceType}`);
    fireEvent.click((marker.closest('[role="menuitem"]') ?? marker) as HTMLElement);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    descriptionLocale.translate = undefined;
    searchParamsMock.current = new URLSearchParams();
    searchParamsMock.pathname = '/settings/capabilities';
    searchParamsMock.state = undefined;
    mocks.listAvailableSkills.mockResolvedValue([]);
    mocks.getSkillPaths.mockResolvedValue({
      user_skills_dir: '/tmp/user-skills',
      builtin_skills_dir: '/tmp/builtin-skills',
    });
    mocks.getSkillImportLimits.mockResolvedValue({
      max_file_bytes: 12 * 1024 * 1024,
      max_total_bytes: 64 * 1024 * 1024,
    });
    mocks.listSkillImportHistory.mockResolvedValue([]);
  });

  it('exports a component (smoke)', () => {
    expect(SkillsHubSettings).toBeDefined();
    expect(typeof SkillsHubSettings).toBe('function');
  });

  it('has display name or name property (structure check)', () => {
    expect(SkillsHubSettings.displayName || SkillsHubSettings.name).toBeTruthy();
  });

  it('can be instantiated as JSX element (shallow)', () => {
    const element = <SkillsHubSettings />;
    expect(element.type).toBe(SkillsHubSettings);
  });

  it('shows marketplace Chinese names and icons while opening the original skill identifier', async () => {
    mocks.listAvailableSkills.mockResolvedValue([marketplaceSkill]);
    render(<SkillsHubSettings withWrapper={false} />);

    const card = await screen.findByTestId('my-skill-card-parenting-expert');
    expect(within(card).getByRole('heading', { name: '育儿专家' })).toBeInTheDocument();
    expect(card.querySelector('img')).toHaveAttribute('src', marketplaceSkill.iconUrl);

    fireEvent.click(card);
    expect(searchParamsMock.navigate).toHaveBeenCalledWith('/settings/skills/detail/parenting-expert', {
      state: { skillsTab: 'custom' },
    });
  });

  it('falls back to the internal identifier and initial when Chinese metadata or an icon is unavailable', async () => {
    mocks.listAvailableSkills.mockResolvedValue([{ ...marketplaceSkill, displayName: 'Parenting Expert' }]);
    render(<SkillsHubSettings withWrapper={false} />);

    const card = await screen.findByTestId('my-skill-card-parenting-expert');
    expect(within(card).getByRole('heading', { name: 'parenting-expert' })).toBeInTheDocument();
    fireEvent.error(card.querySelector('img') as HTMLImageElement);

    expect(card.querySelector('img')).not.toBeInTheDocument();
    expect(within(card).getByText('P')).toBeInTheDocument();
  });

  it('finds skills by Chinese display name and deletes them using the internal identifier', async () => {
    mocks.listAvailableSkills.mockResolvedValue([marketplaceSkill]);
    mocks.deleteSkill.mockResolvedValue(undefined);
    render(<SkillsHubSettings withWrapper={false} />);
    await screen.findByTestId('my-skill-card-parenting-expert');

    fireEvent.change(screen.getByTestId('input-search-my-skills'), { target: { value: '育儿' } });
    expect(screen.getByRole('heading', { name: '育儿专家' })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('btn-delete-parenting-expert'));
    const confirmation = mocks.modalConfirm.mock.calls.at(-1)?.[0] as { onOk: () => void };
    confirmation.onOk();

    await waitFor(() => expect(mocks.deleteSkill).toHaveBeenCalledWith({ skill_name: 'parenting-expert' }));
  });

  it.each([true, false])('invalidates cached selections only when skill deletion succeeds (%s)', async (succeeds) => {
    const cache = await seedSkillSelectionCaches();
    mocks.listAvailableSkills.mockResolvedValue([marketplaceSkill]);
    if (succeeds) {
      mocks.deleteSkill.mockResolvedValue(undefined);
    } else {
      mocks.deleteSkill.mockRejectedValue(new Error('Skill deletion failed'));
    }
    render(<SkillsHubSettings withWrapper={false} />);
    await screen.findByTestId('my-skill-card-parenting-expert');

    fireEvent.click(screen.getByTestId('btn-delete-parenting-expert'));
    const confirmation = mocks.modalConfirm.mock.calls.at(-1)?.[0] as { onOk: () => Promise<void> };
    await act(async () => {
      await confirmation.onOk();
    });

    await waitFor(() =>
      expect(skillSelectionCacheKeys.map((key) => cache.get(key)?.data)).toEqual(
        skillSelectionCacheKeys.map(() => (succeeds ? undefined : []))
      )
    );
    expect(cache.get('conversation/existing')?.data).toEqual([]);
  });

  it.each([
    { sourceType: 'folder' as const, selectedPath: 'C:\\skills\\parent-directory' },
    { sourceType: 'zip' as const, selectedPath: 'C:\\skills\\bundle.zip' },
  ])(
    'opens the $sourceType picker and imports the first selected source unchanged',
    async ({ sourceType, selectedPath }) => {
      mocks.showOpen.mockResolvedValue([selectedPath, 'C:\\skills\\ignored-selection']);
      mocks.importSkills.mockResolvedValue({ skill_name: 'sample', skill_names: ['sample'] });
      render(<SkillsHubSettings withWrapper={false} />);
      await waitFor(() => expect(mocks.listAvailableSkills).toHaveBeenCalled());

      await triggerImport(sourceType);

      await waitFor(() => expect(mocks.importSkills).toHaveBeenCalledWith({ skill_path: selectedPath }));
      if (sourceType === 'folder') {
        expect(mocks.showOpen).toHaveBeenCalledWith(expect.objectContaining({ properties: ['openDirectory'] }));
        expect(mocks.showOpen.mock.calls[0][0]).not.toHaveProperty('filters');
      } else {
        expect(mocks.showOpen).toHaveBeenCalledWith(
          expect.objectContaining({
            properties: ['openFile'],
            filters: [{ name: 'ZIP archives', extensions: ['zip'] }],
          })
        );
      }
      expect(mocks.importSkills).toHaveBeenCalledOnce();
    }
  );

  it.each([
    { sourceType: 'folder' as const, selection: [] },
    { sourceType: 'folder' as const, selection: undefined },
    { sourceType: 'zip' as const, selection: [] },
    { sourceType: 'zip' as const, selection: undefined },
  ])('does not import when the $sourceType picker returns $selection', async ({ sourceType, selection }) => {
    mocks.showOpen.mockResolvedValue(selection);
    render(<SkillsHubSettings withWrapper={false} />);
    await waitFor(() => expect(mocks.listAvailableSkills).toHaveBeenCalled());

    await triggerImport(sourceType);

    await waitFor(() => expect(mocks.showOpen).toHaveBeenCalledOnce());
    expect(mocks.importSkills).not.toHaveBeenCalled();
    expect(mocks.messageError).not.toHaveBeenCalled();
  });

  it.each(['folder', 'zip'] as const)('shows backend import failure detail for %s imports', async (sourceType) => {
    mocks.showOpen.mockResolvedValue([sourceType === 'zip' ? 'C:\\skills\\huge-skill.zip' : '/tmp/huge-skill']);
    mocks.importSkills.mockRejectedValue(
      Object.assign(new Error('wrapped import failure'), {
        name: 'BackendHttpError',
        status: 400,
        code: 'SKILL_IMPORT_FILE_TOO_LARGE',
      })
    );

    render(<SkillsHubSettings withWrapper={false} />);

    await waitFor(() => expect(mocks.listAvailableSkills).toHaveBeenCalled());
    await triggerImport(sourceType);

    await waitFor(() =>
      expect(mocks.messageError).toHaveBeenCalledWith(
        'A file in this skill is over the size limit. Remove the large file and try again.'
      )
    );
  });

  it('names conflicting built-in skills and keeps the list unchanged when import is rejected', async () => {
    mocks.showOpen.mockResolvedValue(['/tmp/parent-pack']);
    mocks.importSkills.mockRejectedValue(
      Object.assign(new Error('wrapped import failure'), {
        name: 'BackendHttpError',
        status: 400,
        code: 'SKILL_IMPORT_BUILTIN_NAME_CONFLICT',
        details: { skill_names: ['skill-creator', 'cron'] },
      })
    );
    render(<SkillsHubSettings withWrapper={false} />);
    await waitFor(() => expect(mocks.listAvailableSkills).toHaveBeenCalled());
    const initialFetchCount = mocks.listAvailableSkills.mock.calls.length;

    await triggerImport();

    await waitFor(() =>
      expect(mocks.messageError).toHaveBeenCalledWith(
        'Built-in skills cannot be imported: skill-creator, cron. Remove them from the import source and try again.'
      )
    );
    expect(mocks.listAvailableSkills).toHaveBeenCalledTimes(initialFetchCount);
    expect(mocks.messageSuccess).not.toHaveBeenCalled();
  });

  it('shows partial import warning and refreshes after batch import partial success', async () => {
    mocks.showOpen.mockResolvedValue(['/tmp/parent-pack']);
    mocks.importSkills.mockResolvedValue({
      skill_name: 'sample-alpha',
      skill_names: ['sample-alpha'],
      failed: [{ source_name: 'beta-skill', code: 'SKILL_IMPORT_FILE_TOO_LARGE' }],
    });

    render(<SkillsHubSettings withWrapper={false} />);

    await waitFor(() => expect(mocks.listAvailableSkills).toHaveBeenCalled());
    const initialFetchCount = mocks.listAvailableSkills.mock.calls.length;
    await triggerImport();

    await waitFor(() =>
      expect(mocks.messageWarning).toHaveBeenCalledWith(
        'Imported 1 skill(s), 1 failed: beta-skill: A file in this skill is over the size limit. Remove the large file and try again.'
      )
    );
    await waitFor(() => expect(mocks.listAvailableSkills.mock.calls.length).toBeGreaterThan(initialFetchCount));
  });

  it('renders import history failure detail in the secondary view', async () => {
    searchParamsMock.pathname = '/settings/skills/import-history';
    mocks.listSkillImportHistory.mockResolvedValue([
      {
        id: 'record-1',
        operation_id: 'operation-1',
        source_label: 'parent-pack',
        source_name: 'beta-skill',
        status: 'failed',
        error_code: 'SKILL_IMPORT_FILE_TOO_LARGE',
        error_path: 'movie.bin',
        actual_bytes: 11 * 1024 * 1024,
        limit_bytes: 10 * 1024 * 1024,
        created_at: 1_700_000_000_000,
      },
    ]);

    render(<SkillsHubSettings withWrapper={false} />);

    await waitFor(() => expect(screen.getByTestId('skill-import-history-page')).toBeInTheDocument());
    expect(screen.getByText('parent-pack')).toBeInTheDocument();
    expect(screen.getByText(/beta-skill/)).toBeInTheDocument();
    expect(screen.getAllByText(/movie\.bin/).length).toBeGreaterThan(0);
  });

  it('renders import history entry point when history is empty', async () => {
    render(<SkillsHubSettings withWrapper={false} />);

    await waitFor(() => expect(screen.getByTestId('btn-open-import-history')).toBeInTheDocument());
    expect(screen.queryByText('No import records yet.')).not.toBeInTheDocument();
  });

  it('renders import history as a secondary view without search or category filters', async () => {
    searchParamsMock.pathname = '/settings/skills/import-history';
    mocks.listSkillImportHistory.mockResolvedValue([
      {
        id: 'record-1',
        operation_id: 'operation-1',
        source_label: 'parent-pack',
        source_name: 'beta-skill',
        status: 'failed',
        error_code: 'SKILL_IMPORT_FILE_TOO_LARGE',
        error_path: 'movie.bin',
        actual_bytes: 11 * 1024 * 1024,
        limit_bytes: 10 * 1024 * 1024,
        created_at: 1_700_000_000_000,
      },
    ]);

    render(<SkillsHubSettings withWrapper={false} />);

    await waitFor(() => expect(screen.getByTestId('skill-import-history-page')).toBeInTheDocument());
    expect(screen.queryByTestId('my-skills-section')).not.toBeInTheDocument();
    expect(screen.queryByTestId('input-search-my-skills')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'All' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Failed' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Success' })).not.toBeInTheDocument();
  });

  it('shows concise repair instructions for failed import history records', async () => {
    searchParamsMock.pathname = '/settings/skills/import-history';
    mocks.listSkillImportHistory.mockResolvedValue([
      {
        id: 'record-1',
        operation_id: 'operation-1',
        source_label: 'parent-pack',
        source_name: 'beta-skill',
        status: 'failed',
        error_code: 'SKILL_IMPORT_FILE_TOO_LARGE',
        error_path: 'movie.bin',
        actual_bytes: 11 * 1024 * 1024,
        limit_bytes: 10 * 1024 * 1024,
        created_at: 1_700_000_000_000,
      },
    ]);

    render(<SkillsHubSettings withWrapper={false} />);

    await waitFor(() => expect(screen.getByTestId('skill-import-history-page')).toBeInTheDocument());
    expect(screen.getByText('Repair: remove the oversized file and import again')).toBeInTheDocument();
    expect(screen.getAllByText(/movie\.bin/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/11 MB/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/10 MB/).length).toBeGreaterThan(0);
    expect(screen.queryByText('Latest 5')).not.toBeInTheDocument();
  });

  it('does not expose technical error details in import history', async () => {
    searchParamsMock.pathname = '/settings/skills/import-history';
    mocks.listSkillImportHistory.mockResolvedValue([
      {
        id: 'record-1',
        operation_id: 'operation-1',
        source_label: 'parent-pack',
        source_name: 'beta-skill',
        status: 'failed',
        error_code: 'SKILL_IMPORT_FILE_TOO_LARGE',
        error_path: 'movie.bin',
        actual_bytes: 11 * 1024 * 1024,
        limit_bytes: 10 * 1024 * 1024,
        created_at: 1_700_000_000_000,
      },
    ]);

    render(<SkillsHubSettings withWrapper={false} />);

    await waitFor(() => expect(screen.getByTestId('skill-import-history-page')).toBeInTheDocument());
    expect(screen.queryByText('Technical info')).not.toBeInTheDocument();
    expect(screen.queryByText('SKILL_IMPORT_FILE_TOO_LARGE')).not.toBeInTheDocument();
  });

  it('shows specific repair instructions for known non-size import errors', async () => {
    searchParamsMock.pathname = '/settings/skills/import-history';
    mocks.listSkillImportHistory.mockResolvedValue([
      {
        id: 'record-zip',
        operation_id: 'operation-zip',
        source_label: 'broken.zip',
        source_name: 'broken.zip',
        status: 'failed',
        error_code: 'SKILL_IMPORT_INVALID_ZIP',
        created_at: 1_700_000_000_000,
      },
    ]);

    render(<SkillsHubSettings withWrapper={false} />);

    await waitFor(() => expect(screen.getByTestId('skill-import-history-page')).toBeInTheDocument());
    expect(screen.getByText('Repair: create the zip again and import it')).toBeInTheDocument();
    expect(screen.queryByText('Repair: update the skill files and import again')).not.toBeInTheDocument();
  });

  it('does not render an available status tag for imported skills', async () => {
    mocks.listAvailableSkills.mockResolvedValue([
      {
        name: 'sample-single',
        description: 'Single folder import fixture.',
        location: '/tmp/user-skills/sample-single',
        is_custom: true,
        source: 'custom',
      },
    ]);

    render(<SkillsHubSettings withWrapper={false} />);

    const card = await screen.findByTestId('my-skill-card-sample-single');
    // Per-card source badges were removed (the tab/section already conveys origin);
    // the card shows only the name + description, no "Custom" / "Available" tag.
    expect(card.textContent).not.toContain('Custom');
    expect(screen.queryByText('Available')).not.toBeInTheDocument();
  });

  it('splits custom and official skills into two tabs, with auto-injected under Official', async () => {
    mocks.listAvailableSkills.mockResolvedValue([
      {
        name: 'cron',
        description: 'Auto injected cron skill.',
        location: '/tmp/builtin-skills/auto-inject/cron/SKILL.md',
        is_auto_inject: true,
        is_custom: false,
        source: 'builtin',
      },
      {
        name: 'officecli',
        description: 'Official builtin skill.',
        location: '/tmp/builtin-skills/officecli/SKILL.md',
        is_auto_inject: false,
        is_custom: false,
        source: 'builtin',
      },
      {
        name: 'sample-single',
        description: 'Single folder import fixture.',
        location: '/tmp/user-skills/sample-single',
        is_custom: true,
        source: 'custom',
      },
      {
        name: 'job-generated',
        description: 'Generated for a scheduled task.',
        location: '/tmp/cron/skills/job-generated',
        is_custom: false,
        source: 'cron',
      },
    ]);

    render(<SkillsHubSettings withWrapper={false} />);

    // Custom tab is active by default: shows the imported skill, not the builtin/auto ones.
    await waitFor(() => expect(screen.getByTestId('my-skill-card-sample-single')).toBeInTheDocument());
    expect(screen.queryByTestId('auto-skills-section')).not.toBeInTheDocument();
    expect(screen.queryByTestId('official-skill-card-officecli')).not.toBeInTheDocument();

    // Switch to the Official tab: official builtin list + auto-injected section appear.
    fireEvent.click(screen.getByTestId('settings-tab-official'));
    expect(screen.getByTestId('official-skill-card-officecli')).toBeInTheDocument();
    expect(screen.getByTestId('auto-skills-section')).toBeInTheDocument();
    expect(screen.getByText('cron')).toBeInTheDocument();
    // cron-source skills are never listed.
    expect(screen.queryByText('job-generated')).not.toBeInTheDocument();
    // The custom skill is not in the Official tab.
    expect(screen.queryByTestId('my-skill-card-sample-single')).not.toBeInTheDocument();
  });

  it('restores the originating tab and preserves it when opening another skill', async () => {
    searchParamsMock.state = { skillsTab: 'official' };
    mocks.listAvailableSkills.mockResolvedValue([
      {
        name: 'officecli',
        description: 'Official builtin skill.',
        location: '/tmp/builtin-skills/officecli/SKILL.md',
        is_auto_inject: false,
        is_custom: false,
        source: 'builtin',
      },
    ]);

    render(<SkillsHubSettings withWrapper={false} />);

    const card = await screen.findByTestId('official-skill-card-officecli');
    fireEvent.click(card);
    expect(searchParamsMock.navigate).toHaveBeenCalledWith('/settings/skills/detail/officecli', {
      state: { skillsTab: 'official' },
    });
  });

  it('excludes retired official skills from the list and count while preserving same-name custom skills', async () => {
    const retiredNames = [
      'xiaohongshu-recruiter',
      'weixin-file-send',
      'x-recruiter',
      'story-roleplay',
      'openclaw-setup',
      'moltbook',
    ];
    mocks.listAvailableSkills.mockResolvedValue([
      ...[...retiredNames, 'pdf', 'cron'].map((name) => ({
        name,
        description: `${name} description.`,
        location: `/tmp/builtin-skills/${name}/SKILL.md`,
        is_auto_inject: name === 'cron',
        is_custom: false,
        source: 'builtin',
      })),
      {
        name: 'moltbook',
        description: 'A user-imported skill with the same name.',
        location: '/tmp/user-skills/moltbook/SKILL.md',
        is_auto_inject: false,
        is_custom: true,
        source: 'custom',
      },
    ]);
    render(<SkillsHubSettings withWrapper={false} />);

    expect(await screen.findByTestId('my-skill-card-moltbook')).toBeVisible();
    const officialTab = screen.getByTestId('settings-tab-official');
    expect(within(officialTab).getByText('2')).toBeVisible();

    fireEvent.click(officialTab);
    expect(screen.getAllByTestId(/^official-skill-card-/).map((card) => card.getAttribute('data-testid'))).toEqual([
      'official-skill-card-pdf',
    ]);
    expect(screen.getByText('cron')).toBeVisible();
    for (const name of retiredNames) {
      expect(screen.queryByText(name)).not.toBeInTheDocument();
    }
  });

  it('shows Chinese official descriptions in cards and tooltips and searches their displayed text', async () => {
    const i18n = createInstance();
    await i18n.init({
      lng: 'zh-CN',
      resources: { 'zh-CN': { translation: { settings: zhSettings } } },
    });
    descriptionLocale.translate = (key, options) => i18n.t(key, options);
    searchParamsMock.state = { skillsTab: 'official' };
    mocks.listAvailableSkills.mockResolvedValue([
      {
        name: 'officecli-docx',
        description: 'Create and edit Word documents.',
        location: '/tmp/builtin-skills/officecli-docx/SKILL.md',
        is_auto_inject: false,
        is_custom: false,
        source: 'builtin',
      },
      {
        name: 'cron',
        description: 'Manage scheduled tasks.',
        location: '/tmp/builtin-skills/auto-inject/cron/SKILL.md',
        is_auto_inject: true,
        is_custom: false,
        source: 'builtin',
      },
    ]);
    render(<SkillsHubSettings withWrapper={false} />);

    const chineseDescription = zhSettings.skillsHub.builtinDescriptions['officecli-docx'];
    expect(await screen.findByTitle(chineseDescription)).toHaveTextContent(chineseDescription);
    expect(screen.getByTitle(zhSettings.skillsHub.builtinDescriptions.cron)).toBeVisible();

    fireEvent.change(screen.getByPlaceholderText('Search skills...'), {
      target: { value: chineseDescription },
    });
    expect(screen.getByTestId('official-skill-card-officecli-docx')).toBeVisible();
    expect(screen.queryByText('cron')).not.toBeInTheDocument();
  });

  it('renders the auto-injected skills hint without an Arco popup trigger', async () => {
    mocks.listAvailableSkills.mockResolvedValue([
      {
        name: 'officecli',
        description: 'Create, analyze, proofread, and modify Office documents.',
        location: '/tmp/builtin-skills/auto-inject/officecli/SKILL.md',
        is_auto_inject: true,
        is_custom: false,
        source: 'builtin',
      },
    ]);

    render(<SkillsHubSettings withWrapper={false} />);

    fireEvent.click(await screen.findByTestId('settings-tab-official'));

    const autoSection = screen.getByTestId('auto-skills-section');
    const nativeHint = Array.from(autoSection.querySelectorAll('[title]')).some(
      (el) =>
        el.getAttribute('title') ===
        'Loaded automatically into every conversation - no need to enable them; the agent decides when to use them.'
    );

    expect(nativeHint).toBe(true);
    expect(autoSection.querySelector('.arco-trigger')).not.toBeInTheDocument();
  });

  it('does not expose the local skills directory path on the skills page', async () => {
    render(<SkillsHubSettings withWrapper={false} />);

    await waitFor(() => expect(mocks.listAvailableSkills).toHaveBeenCalled());
    expect(screen.queryByText('/tmp/user-skills')).not.toBeInTheDocument();
  });

  it('surfaces server-provided size limits in the page description', async () => {
    render(<SkillsHubSettings withWrapper={false} />);

    await waitFor(() => expect(mocks.getSkillImportLimits).toHaveBeenCalled());
    expect(screen.getByText(/12 MB per file and 64 MB per skill/)).toBeInTheDocument();
  });

  describe('batch delete (Custom tab)', () => {
    const customSkills = [
      {
        name: 'skill-alpha',
        description: 'First custom skill.',
        location: '/tmp/user-skills/skill-alpha',
        is_auto_inject: false,
        is_custom: true,
        source: 'custom',
      },
      {
        name: 'skill-beta',
        description: 'Second custom skill.',
        location: '/tmp/user-skills/skill-beta',
        is_auto_inject: false,
        is_custom: true,
        source: 'custom',
      },
      {
        name: 'skill-gamma',
        description: 'Third custom skill.',
        location: '/tmp/user-skills/skill-gamma',
        is_auto_inject: false,
        is_custom: true,
        source: 'custom',
      },
    ];

    const confirmBatchDelete = async () => {
      // Modal.confirm is mocked; invoke the onOk callback the component passed in.
      await waitFor(() => expect(mocks.modalConfirm).toHaveBeenCalled());
      const config = mocks.modalConfirm.mock.calls.at(-1)?.[0] as { onOk?: () => Promise<void> };
      await act(async () => {
        await config.onOk?.();
      });
    };

    beforeEach(() => {
      mocks.listAvailableSkills.mockResolvedValue(customSkills);
      mocks.deleteSkill.mockResolvedValue(undefined);
    });

    it('hides batch manage entry when there are no custom skills', async () => {
      mocks.listAvailableSkills.mockResolvedValue([]);
      render(<SkillsHubSettings withWrapper={false} />);

      await waitFor(() => expect(mocks.listAvailableSkills).toHaveBeenCalled());
      expect(screen.queryByTestId('btn-batch-manage')).not.toBeInTheDocument();
    });

    it('enters batch mode: shows checkboxes, hides per-card delete buttons', async () => {
      render(<SkillsHubSettings withWrapper={false} />);

      await screen.findByTestId('my-skill-card-skill-alpha');
      expect(screen.getByTestId('btn-delete-skill-alpha')).toBeInTheDocument();

      fireEvent.click(screen.getByTestId('btn-batch-manage'));

      expect(screen.getByTestId('checkbox-skill-skill-alpha')).toBeInTheDocument();
      expect(screen.getByTestId('checkbox-skill-skill-beta')).toBeInTheDocument();
      expect(screen.queryByTestId('btn-delete-skill-alpha')).not.toBeInTheDocument();
      expect(screen.getByTestId('btn-batch-delete')).toBeDisabled();
    });

    it('selects skills and deletes them after confirmation', async () => {
      const cache = await seedSkillSelectionCaches();
      render(<SkillsHubSettings withWrapper={false} />);

      await screen.findByTestId('my-skill-card-skill-alpha');
      fireEvent.click(screen.getByTestId('btn-batch-manage'));

      fireEvent.click(screen.getByTestId('my-skill-card-skill-alpha'));
      fireEvent.click(screen.getByTestId('my-skill-card-skill-beta'));
      expect(screen.getByText('2 selected')).toBeInTheDocument();

      fireEvent.click(screen.getByTestId('btn-batch-delete'));
      await confirmBatchDelete();

      await waitFor(() => expect(mocks.deleteSkill).toHaveBeenCalledTimes(2));
      expect(mocks.deleteSkill).toHaveBeenCalledWith({ skill_name: 'skill-alpha' });
      expect(mocks.deleteSkill).toHaveBeenCalledWith({ skill_name: 'skill-beta' });
      await waitFor(() => expect(mocks.messageSuccess).toHaveBeenCalledWith('Deleted 2 skill(s)'));
      // Batch mode exits after deletion.
      await waitFor(() => expect(screen.queryByTestId('btn-batch-delete')).not.toBeInTheDocument());
      expect(cache.get('guid.assistant.detail.assistant-1.zh-CN')?.data).toBeUndefined();
    });

    it('select all toggles every visible skill', async () => {
      render(<SkillsHubSettings withWrapper={false} />);

      await screen.findByTestId('my-skill-card-skill-alpha');
      fireEvent.click(screen.getByTestId('btn-batch-manage'));

      const selectAll = screen.getByTestId('checkbox-select-all-skills');
      fireEvent.click(selectAll.querySelector('input') ?? selectAll);
      expect(screen.getByText('3 selected')).toBeInTheDocument();

      fireEvent.click(selectAll.querySelector('input') ?? selectAll);
      expect(screen.getByText('0 selected')).toBeInTheDocument();
    });

    it('shows partial warning when some deletions fail', async () => {
      const cache = await seedSkillSelectionCaches();
      mocks.deleteSkill.mockImplementation(({ skill_name }: { skill_name: string }) =>
        skill_name === 'skill-beta' ? Promise.reject(new Error('boom')) : Promise.resolve(undefined)
      );

      render(<SkillsHubSettings withWrapper={false} />);

      await screen.findByTestId('my-skill-card-skill-alpha');
      fireEvent.click(screen.getByTestId('btn-batch-manage'));
      fireEvent.click(screen.getByTestId('my-skill-card-skill-alpha'));
      fireEvent.click(screen.getByTestId('my-skill-card-skill-beta'));
      fireEvent.click(screen.getByTestId('btn-batch-delete'));
      await confirmBatchDelete();

      await waitFor(() => expect(mocks.messageWarning).toHaveBeenCalledWith('Deleted 1 skill(s), 1 failed'));
      expect(cache.get('guid.assistant.detail.assistant-1.zh-CN')?.data).toBeUndefined();
    });

    it('keeps cached selections when every selected skill fails to delete', async () => {
      const cache = await seedSkillSelectionCaches();
      mocks.deleteSkill.mockRejectedValue(new Error('Skill deletion failed'));
      render(<SkillsHubSettings withWrapper={false} />);

      await screen.findByTestId('my-skill-card-skill-alpha');
      fireEvent.click(screen.getByTestId('btn-batch-manage'));
      fireEvent.click(screen.getByTestId('my-skill-card-skill-alpha'));
      fireEvent.click(screen.getByTestId('btn-batch-delete'));
      await confirmBatchDelete();

      expect(mocks.messageError).toHaveBeenCalledWith('Error deleting skill');
      expect(cache.get('guid.assistant.detail.assistant-1.zh-CN')?.data).toEqual([]);
    });

    it('cancel exits batch mode and clears selection', async () => {
      render(<SkillsHubSettings withWrapper={false} />);

      await screen.findByTestId('my-skill-card-skill-alpha');
      fireEvent.click(screen.getByTestId('btn-batch-manage'));
      fireEvent.click(screen.getByTestId('my-skill-card-skill-alpha'));
      fireEvent.click(screen.getByTestId('btn-batch-cancel'));

      expect(screen.queryByTestId('checkbox-skill-skill-alpha')).not.toBeInTheDocument();
      expect(screen.getByTestId('btn-delete-skill-alpha')).toBeInTheDocument();
      expect(mocks.deleteSkill).not.toHaveBeenCalled();

      // Re-entering batch mode starts with a clean selection.
      fireEvent.click(screen.getByTestId('btn-batch-manage'));
      expect(screen.getByText('0 selected')).toBeInTheDocument();
    });
  });
});
