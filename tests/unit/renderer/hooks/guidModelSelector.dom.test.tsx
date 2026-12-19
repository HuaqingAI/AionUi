/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IProvider } from '@/common/config/storage';
import GuidModelSelector from '@/renderer/pages/guid/components/GuidModelSelector';
import { buildAgentRuntimeThoughtLevelOption } from '@/renderer/utils/model/agentRuntimeCatalog';

const environment = vi.hoisted(() => ({ realMenu: false }));

vi.mock('@/renderer/hooks/agent/useModelProviderList', () => ({
  useProvidersQuery: () => ({ data: [] }),
}));

vi.mock('@/renderer/utils/model/agentLogo', () => ({
  getModelDisplayLabel: ({
    selectedLabel,
    selected_value,
    fallbackLabel,
  }: {
    selectedLabel?: string;
    selected_value?: string | null;
    fallbackLabel: string;
  }) => selectedLabel || selected_value || fallbackLabel,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => {
      if (key === 'common.defaultModel') return 'Default';
      if (key === 'common.model') return 'Model';
      if (key === 'conversation.welcome.modelSwitchNotSupported') return 'Model switch is not supported';
      if (key === 'agent.thoughtLevel.label') return 'Thinking Level';
      return key;
    },
  }),
}));

vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
}));

vi.mock('@icon-park/react', () => ({
  Brain: () => <span aria-hidden='true'>brain</span>,
  Down: () => <span aria-hidden='true'>v</span>,
  Plus: () => <span aria-hidden='true'>+</span>,
  Right: () => <span aria-hidden='true'>right</span>,
  Search: () => <span aria-hidden='true'>search</span>,
}));

vi.mock('@/renderer/pages/guid/components/GuidSearchableSubMenu', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/renderer/pages/guid/components/GuidSearchableSubMenu')>();
  return {
    default: (props: React.ComponentProps<typeof actual.default>) =>
      environment.realMenu ? (
        <actual.default {...props} />
      ) : (
        <div role='group'>
          <div data-testid='submenu-title'>{props.title}</div>
          <div data-testid='submenu-body'>{props.children}</div>
        </div>
      ),
  };
});

vi.mock('@arco-design/web-react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@arco-design/web-react')>();
  const Menu = Object.assign(
    (props: React.ComponentProps<typeof actual.Menu>) =>
      environment.realMenu ? (
        <actual.Menu {...props} />
      ) : (
        <div data-testid='guid-model-menu' className={props.className}>
          {props.children}
        </div>
      ),
    {
      __ARCO_MENU__: true,
      Item: Object.assign(
        (props: React.ComponentProps<typeof actual.Menu.Item>) =>
          environment.realMenu ? (
            <actual.Menu.Item {...props} />
          ) : (
            <div role='menuitem' className={props.className} onClick={props.onClick}>
              {props.children}
            </div>
          ),
        { menuType: 'MenuItem' }
      ),
      ItemGroup: Object.assign(
        (props: React.ComponentProps<typeof actual.Menu.ItemGroup>) =>
          environment.realMenu ? (
            <actual.Menu.ItemGroup {...props} />
          ) : (
            <div role='group' aria-label={String(props.title)}>
              <div>{props.title}</div>
              {props.children}
            </div>
          ),
        { menuType: 'MenuGroup' }
      ),
      // SubMenu renders both its title row and its children so tests can inspect both levels.
      SubMenu: Object.assign(
        (props: React.ComponentProps<typeof actual.Menu.SubMenu>) =>
          environment.realMenu ? (
            <actual.Menu.SubMenu {...props} />
          ) : (
            <div role='group'>
              <div data-testid='submenu-title'>{props.title}</div>
              <div data-testid='submenu-body'>{props.children}</div>
            </div>
          ),
        { menuType: 'SubMenu' }
      ),
    }
  );

  return {
    Button: actual.Button,
    Dropdown: (props: React.ComponentProps<typeof actual.Dropdown>) =>
      environment.realMenu ? (
        <actual.Dropdown {...props} />
      ) : (
        <div>
          {props.children}
          {props.droplist}
        </div>
      ),
    Menu,
    Tooltip: ({ children, content }: { children?: React.ReactNode; content?: React.ReactNode }) => (
      <span data-tooltip-content={typeof content === 'string' ? content : undefined}>{children}</span>
    ),
  };
});

describe('GuidModelSelector', () => {
  beforeEach(() => {
    environment.realMenu = false;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const initialCodexModelInfo = {
    current_model_id: null,
    current_model_label: null,
    available_models: [
      { id: 'gpt-5.6-terra', label: 'HTH/GPT-5.6-TERRA x18.7' },
      { id: 'deepseek-v4-pro', label: 'HTH/DEEPSEEK-V4-PRO x8.6' },
    ],
  };
  const initialCodexThoughtLevelOption = buildAgentRuntimeThoughtLevelOption(
    {
      config_options: [
        {
          id: 'reasoning_effort',
          category: 'thought_level',
          type: 'select',
          current_value: 'high',
          options: [
            { value: 'low', name: 'low' },
            { value: 'medium', name: 'medium' },
            { value: 'high', name: 'high' },
          ],
        },
      ],
    },
    'codex'
  );
  const thoughtLevelOption = {
    id: 'reasoning_effort',
    category: 'thought_level',
    currentValue: 'medium',
    options: [
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' },
    ],
  };

  it.each(['provider', 'acp'] as const)(
    'keeps the real %s model search open with click outside and hover inside',
    async (kind) => {
      environment.realMenu = true;
      const modelNames = ['target 中文模型', ...Array.from({ length: 6 }, (_, index) => `model-${index}`)];
      const provider: IProvider = {
        id: 'search-provider',
        platform: 'openai',
        name: 'Search Provider',
        base_url: 'https://example.com/v1',
        api_key: '',
        models: modelNames,
      };
      const setCurrentModel = vi.fn().mockResolvedValue(undefined);
      const setSelectedAcpModel = vi.fn();
      render(
        <GuidModelSelector
          isGeminiMode={kind === 'provider'}
          modelList={[provider]}
          current_model={{ ...provider, use_model: 'model-0' }}
          setCurrentModel={setCurrentModel}
          currentAcpCachedModelInfo={{
            current_model_id: 'model-0',
            current_model_label: 'model-0',
            available_models: modelNames.map((name) => ({ id: name, label: name })),
          }}
          selectedAcpModel='model-0'
          setSelectedAcpModel={setSelectedAcpModel}
          thoughtLevelOption={kind === 'acp' ? thoughtLevelOption : undefined}
        />
      );

      const button = screen.getByRole('button');
      fireEvent.click(button);
      if (kind === 'acp') {
        const title = await screen.findByText('Model');
        const submenu = title.closest('[aria-haspopup]')!;
        fireEvent.mouseEnter(submenu);
      }
      const input = await screen.findByTestId('runtime-selector-model-search');
      await waitFor(() => expect(input.closest('.arco-trigger')).toHaveStyle({ pointerEvents: 'auto' }));
      act(() => input.focus());
      fireEvent.change(input, { target: { value: 'target' } });
      fireEvent.change(input, { target: { value: '中文' } });

      vi.useFakeTimers();
      fireEvent.mouseLeave(input.closest('.arco-trigger')!, { relatedTarget: document.body });
      fireEvent.mouseLeave(button, { relatedTarget: document.body });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(input).toBeVisible();
      expect(input).toHaveFocus();
      expect(input).toHaveValue('中文');
      expect(screen.queryByRole('menuitem', { name: 'model-1' })).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('menuitem', { name: 'target 中文模型' }));
      if (kind === 'provider') {
        expect(setCurrentModel).toHaveBeenCalledExactlyOnceWith({ ...provider, use_model: 'target 中文模型' });
      } else {
        expect(setSelectedAcpModel).toHaveBeenCalledExactlyOnceWith('target 中文模型');
      }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      vi.useRealTimers();

      fireEvent.click(button);
      if (kind === 'acp') {
        const submenu = (await screen.findByText('Model')).closest('[aria-haspopup]')!;
        fireEvent.mouseEnter(submenu);
      }
      const reopenedInput = await screen.findByTestId('runtime-selector-model-search');
      vi.useFakeTimers();
      fireEvent.mouseDown(document.body);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(reopenedInput).not.toBeVisible();
    }
  );

  it.each([
    { allowDefaultModel: false, label: 'HTH/GPT-5.6-TERRA x18.7' },
    { allowDefaultModel: true, label: 'Default' },
  ])(
    'displays $label for an unset ACP model when allowDefaultModel=$allowDefaultModel',
    ({ allowDefaultModel, label }) => {
      const setSelectedAcpModel = vi.fn();
      render(
        <GuidModelSelector
          isGeminiMode={false}
          modelList={[]}
          current_model={undefined}
          setCurrentModel={vi.fn()}
          currentAcpCachedModelInfo={{
            ...initialCodexModelInfo,
            current_model_id: 'gpt-5.6-terra',
            current_model_label: 'HTH/GPT-5.6-TERRA x18.7',
          }}
          selectedAcpModel={null}
          setSelectedAcpModel={setSelectedAcpModel}
          allowDefaultModel={allowDefaultModel}
        />
      );

      expect(screen.getByRole('button')).toHaveTextContent(label);
      expect(setSelectedAcpModel).not.toHaveBeenCalled();
    }
  );

  it('clears an explicit ACP model through the default option while keeping the thought level', () => {
    const Selector = () => {
      const [selectedModel, setSelectedModel] = React.useState<string | null>('gpt-5.6-terra');
      return (
        <GuidModelSelector
          isGeminiMode={false}
          modelList={[]}
          current_model={undefined}
          setCurrentModel={vi.fn()}
          currentAcpCachedModelInfo={initialCodexModelInfo}
          selectedAcpModel={selectedModel}
          setSelectedAcpModel={setSelectedModel}
          allowDefaultModel
          thoughtLevelOption={thoughtLevelOption}
        />
      );
    };
    render(<Selector />);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Default' }));

    expect(screen.getByRole('button')).toHaveTextContent('Default · Medium');
    expect(screen.getAllByTestId('submenu-title')[0]).toHaveTextContent('ModelDefault');
  });

  it('displays a saved task model even when it is absent from the latest runtime choices', () => {
    render(
      <GuidModelSelector
        isGeminiMode={false}
        modelList={[]}
        current_model={undefined}
        setCurrentModel={vi.fn()}
        currentAcpCachedModelInfo={{
          ...initialCodexModelInfo,
          current_model_id: 'gpt-5.6-terra',
          current_model_label: 'HTH/GPT-5.6-TERRA x18.7',
        }}
        selectedAcpModel='previous-task-model'
        setSelectedAcpModel={vi.fn()}
        allowDefaultModel
      />
    );

    expect(screen.getByRole('button')).toHaveTextContent('previous-task-model');
  });

  it('shows model and thought menus before the first Codex model selection', () => {
    render(
      <GuidModelSelector
        isGeminiMode={false}
        modelList={[]}
        current_model={undefined}
        setCurrentModel={vi.fn()}
        currentAcpCachedModelInfo={initialCodexModelInfo}
        selectedAcpModel={null}
        setSelectedAcpModel={vi.fn()}
        thoughtLevelOption={initialCodexThoughtLevelOption}
        onThoughtLevelSelect={vi.fn()}
      />
    );

    expect(screen.getAllByTestId('submenu-title').map((title) => title.textContent)).toEqual([
      'ModelDefault',
      'Thinking LevelHigh',
    ]);
    const [modelBody, thoughtBody] = screen.getAllByTestId('submenu-body');
    expect(
      within(modelBody)
        .getAllByRole('menuitem')
        .map((item) => item.textContent)
    ).toEqual(['HTH/GPT-5.6-TERRA x18.7', 'HTH/DEEPSEEK-V4-PRO x8.6']);
    expect(
      within(thoughtBody)
        .getAllByRole('menuitem')
        .map((item) => item.textContent)
    ).toEqual(['Low', 'Medium', '\u2713High']);
  });

  it('passes the first Codex model and thought choices through unchanged', () => {
    const setSelectedAcpModel = vi.fn();
    const onThoughtLevelSelect = vi.fn();
    render(
      <GuidModelSelector
        isGeminiMode={false}
        modelList={[]}
        current_model={undefined}
        setCurrentModel={vi.fn()}
        currentAcpCachedModelInfo={initialCodexModelInfo}
        selectedAcpModel={null}
        setSelectedAcpModel={setSelectedAcpModel}
        thoughtLevelOption={initialCodexThoughtLevelOption}
        onThoughtLevelSelect={onThoughtLevelSelect}
      />
    );

    expect(setSelectedAcpModel).not.toHaveBeenCalled();
    const [modelBody, thoughtBody] = screen.getAllByTestId('submenu-body');
    fireEvent.click(within(modelBody).getByText('HTH/DEEPSEEK-V4-PRO x8.6'));
    fireEvent.click(within(thoughtBody).getByText('Low'));

    expect(setSelectedAcpModel).toHaveBeenCalledExactlyOnceWith('deepseek-v4-pro');
    expect(onThoughtLevelSelect).toHaveBeenCalledExactlyOnceWith('low');
  });

  it('shows ACP model descriptions in option tooltips', () => {
    render(
      <GuidModelSelector
        isGeminiMode={false}
        modelList={[]}
        current_model={undefined}
        setCurrentModel={vi.fn()}
        currentAcpCachedModelInfo={{
          current_model_id: 'default',
          current_model_label: 'Default',
          available_models: [
            {
              id: 'default',
              label: 'Default',
              description: 'Use the default model currently configured by the CLI',
            },
          ],
        }}
        selectedAcpModel='default'
        setSelectedAcpModel={vi.fn()}
      />
    );

    expect(screen.queryByText('Use the default model currently configured by the CLI')).not.toBeInTheDocument();
    expect(
      within(screen.getByTestId('guid-model-menu')).getByText('Default').closest('[data-tooltip-content]')
    ).toHaveAttribute('data-tooltip-content', 'Use the default model currently configured by the CLI');
  });

  it('splits ACP model and thought level into two submenus', () => {
    const setSelectedAcpModel = vi.fn();
    const onThoughtLevelSelect = vi.fn();

    render(
      <GuidModelSelector
        isGeminiMode={false}
        modelList={[]}
        current_model={undefined}
        setCurrentModel={vi.fn()}
        currentAcpCachedModelInfo={{
          current_model_id: 'gpt-5.3-codex',
          current_model_label: 'gpt-5.3-codex',
          available_models: [
            { id: 'gpt-5.3-codex', label: 'gpt-5.3-codex' },
            { id: 'gpt-5.4-codex', label: 'gpt-5.4-codex' },
          ],
        }}
        selectedAcpModel='gpt-5.3-codex'
        setSelectedAcpModel={setSelectedAcpModel}
        thoughtLevelOption={thoughtLevelOption}
        onThoughtLevelSelect={onThoughtLevelSelect}
      />
    );

    expect(screen.getByText('gpt-5.3-codex · Medium')).toBeInTheDocument();

    // First level: model submenu on top (shows current model), thought submenu below.
    const titles = screen.getAllByTestId('submenu-title');
    expect(titles[0]).toHaveTextContent('Model');
    expect(titles[0]).toHaveTextContent('gpt-5.3-codex');
    expect(titles[1]).toHaveTextContent('Thinking Level');
    expect(titles[1]).toHaveTextContent('Medium');

    // Second level: each submenu body holds the full option list.
    const bodies = screen.getAllByTestId('submenu-body');
    fireEvent.click(within(bodies[0]).getByText('gpt-5.4-codex'));
    fireEvent.click(within(bodies[1]).getByText('High'));

    expect(setSelectedAcpModel).toHaveBeenCalledWith('gpt-5.4-codex');
    expect(onThoughtLevelSelect).toHaveBeenCalledWith('high');
  });

  it('keeps all runtime thought levels for a deepseek-v4 model', () => {
    const deepSeekThoughtLevelOption = {
      id: 'reasoning_effort',
      category: 'thought_level',
      currentValue: 'low',
      options: [
        { value: 'low', label: 'Low' },
        { value: 'medium', label: 'Medium' },
        { value: 'high', label: 'High' },
        { value: 'xhigh', label: 'Xhigh' },
      ],
    };

    render(
      <GuidModelSelector
        isGeminiMode={false}
        modelList={[]}
        current_model={undefined}
        setCurrentModel={vi.fn()}
        currentAcpCachedModelInfo={{
          current_model_id: 'deepseek-v4-pro',
          current_model_label: 'deepseek-v4-pro',
          available_models: [{ id: 'deepseek-v4-pro', label: 'deepseek-v4-pro' }],
        }}
        selectedAcpModel='deepseek-v4-pro'
        setSelectedAcpModel={vi.fn()}
        thoughtLevelOption={deepSeekThoughtLevelOption}
        onThoughtLevelSelect={vi.fn()}
      />
    );

    const thoughtBody = screen.getAllByTestId('submenu-body')[1];
    expect(within(thoughtBody).getByText('Low')).toBeInTheDocument();
    expect(within(thoughtBody).getByText('Medium')).toBeInTheDocument();
    expect(within(thoughtBody).getByText('High')).toBeInTheDocument();
    expect(within(thoughtBody).getByText('Xhigh')).toBeInTheDocument();
  });

  it('does not add thought level options to the Aion CLI provider model menu', () => {
    render(
      <GuidModelSelector
        isGeminiMode
        modelList={[{ id: 'openai', name: 'OpenAI', enabled: true, models: ['gpt-5.3-codex'] } as any]}
        current_model={{ id: 'openai', name: 'OpenAI', models: ['gpt-5.3-codex'], use_model: 'gpt-5.3-codex' } as any}
        setCurrentModel={vi.fn()}
        currentAcpCachedModelInfo={null}
        selectedAcpModel={null}
        setSelectedAcpModel={vi.fn()}
        allowDefaultModel
        thoughtLevelOption={thoughtLevelOption}
        onThoughtLevelSelect={vi.fn()}
      />
    );

    expect(screen.getAllByText('gpt-5.3-codex').length).toBeGreaterThan(0);
    expect(screen.queryByText('Thinking Level')).not.toBeInTheDocument();
    expect(screen.queryByText('Medium')).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Default' })).not.toBeInTheDocument();
  });
});
