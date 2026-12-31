/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import PreviewTabs from '@/renderer/pages/conversation/Preview/components/PreviewPanel/PreviewTabs';

type PreviewLayoutState = {
  isOpen: boolean;
  isMaximized: boolean;
  closePreview: () => void;
  toggleMaximized: () => void;
};

const previewDefaults = { isOpen: false, isMaximized: false };
const PreviewLayoutContext = React.createContext<PreviewLayoutState>({
  ...previewDefaults,
  closePreview: () => {},
  toggleMaximized: () => {},
});

const PreviewLayoutProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [state, setState] = React.useState({ ...previewDefaults });
  const closePreview = React.useCallback(() => setState({ isOpen: false, isMaximized: false }), []);
  const toggleMaximized = React.useCallback(
    () => setState((previous) => ({ ...previous, isMaximized: !previous.isMaximized })),
    []
  );
  return (
    <PreviewLayoutContext.Provider value={{ ...state, closePreview, toggleMaximized }}>
      {children}
    </PreviewLayoutContext.Provider>
  );
};

const BrowserPreviewFixture: React.FC = () => {
  const { isMaximized, toggleMaximized, closePreview } = React.useContext(PreviewLayoutContext);
  const tabsContainerRef = React.useRef<HTMLDivElement>(null);
  return (
    <div data-testid='browser-preview'>
      <PreviewTabs
        tabs={[{ id: 'browser-tab', title: 'Browser page' }]}
        activeTabId='browser-tab'
        tabFadeState={{ left: false, right: false }}
        tabsContainerRef={tabsContainerRef}
        onSwitchTab={() => {}}
        onCloseTab={() => {}}
        onContextMenu={() => {}}
        onClosePanel={closePreview}
        isMaximized={isMaximized}
        onToggleMaximize={toggleMaximized}
      />
    </div>
  );
};

// Mirror the project convention: t() echoes the key so labels/tooltips are assertable.
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k: string) => (k === 'login.brand' ? '华青智能助手' : k),
    i18n: { language: 'en' },
  }),
}));

// react-router-dom: control location, capture navigate.
const navigate = vi.fn();
let currentPathname = '/guid';
const platformMocks = vi.hoisted(() => ({
  isElectronDesktopMock: vi.fn(() => false),
}));
const shortcutMocks = vi.hoisted(() => ({
  params: undefined as undefined | { toggleSider: () => void },
}));
const featureMocks = vi.hoisted(() => ({
  teamModeEnabled: false,
}));
vi.mock('react-router-dom', () => ({
  useNavigate: () => navigate,
  useLocation: () => ({ pathname: currentPathname, search: '', hash: '' }),
  useNavigationType: () => 'POP',
  Outlet: () => <div data-testid='conversation-content'>Conversation content</div>,
}));

// Hidden devtools easter-egg target (icon) — assert it is independent of navigation.
const openDevTools = vi.fn(() => Promise.resolve());
vi.mock('@/common', () => ({
  ipcBridge: {
    application: {
      openDevTools: { invoke: () => openDevTools() },
      logStream: { on: () => () => {} },
    },
    task: { stopAll: { invoke: () => Promise.resolve({ success: false }) } },
  },
}));

// Trim Layout's collaborators to keep this a focused brand-behaviour test.
vi.mock('@/common/config/constants', () => ({
  get TEAM_MODE_ENABLED() {
    return featureMocks.teamModeEnabled;
  },
}));
vi.mock('@/renderer/components/layout/PwaPullToRefresh', () => ({ default: () => null }));
vi.mock('@/renderer/components/layout/Titlebar', () => ({ default: () => null }));
vi.mock('@/renderer/components/settings/UpdateModal', () => ({ default: () => null }));
vi.mock('@renderer/hooks/system/useDeepLink', () => ({ useDeepLink: () => {} }));
vi.mock('@renderer/hooks/system/notification/useNotificationClick', () => ({ useNotificationClick: () => {} }));
vi.mock('@renderer/hooks/system/notification/useBrowserNotification', () => ({ useBrowserNotification: () => {} }));
vi.mock('@renderer/hooks/file/useDirectorySelection', () => ({
  useDirectorySelection: () => ({ contextHolder: null }),
}));
vi.mock('@renderer/utils/ui/siderTooltip', () => ({ cleanupSiderTooltips: () => {} }));
vi.mock('@renderer/hooks/ui/useConversationShortcuts', () => ({
  useConversationShortcuts: (params: { toggleSider: () => void }) => {
    shortcutMocks.params = params;
  },
}));
vi.mock('@renderer/utils/platform', () => ({ isElectronDesktop: platformMocks.isElectronDesktopMock }));
vi.mock('@renderer/pages/conversation/Preview/context/PreviewContext', () => ({
  usePreviewContext: () => React.useContext(PreviewLayoutContext),
}));
vi.mock('@renderer/pages/conversation/Preview', () => ({
  usePreviewContext: () => React.useContext(PreviewLayoutContext),
  PreviewPanel: () => <BrowserPreviewFixture />,
}));
vi.mock('@/renderer/pages/conversation/explorer/ExplorerContainer', () => ({
  ExplorerContainer: ({ projectId }: { projectId: string }) => <div data-testid='explorer'>{projectId}</div>,
}));

import Layout from '@renderer/components/layout/Layout';
import {
  resetCurrentProjectForTest,
  setCurrentProject,
} from '@/renderer/pages/conversation/explorer/currentProjectStore';

const renderLayout = () =>
  render(
    <PreviewLayoutProvider>
      <Layout sider={<div>sider</div>} />
    </PreviewLayoutProvider>
  );

const BACK_KEY = 'common.back';

describe('Layout sider brand Home button', () => {
  beforeEach(() => {
    previewDefaults.isOpen = false;
    previewDefaults.isMaximized = false;
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    });
    navigate.mockClear();
    openDevTools.mockClear();
    platformMocks.isElectronDesktopMock.mockReturnValue(false);
    shortcutMocks.params = undefined;
    featureMocks.teamModeEnabled = false;
    sessionStorage.clear();
    resetCurrentProjectForTest();
    currentPathname = '/guid';
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('navigates to the recorded last non-settings path when clicked in a settings route', () => {
    currentPathname = '/settings/about';
    sessionStorage.setItem('aion:last-non-settings-path', '/conversation/abc');
    renderLayout();

    fireEvent.click(screen.getByLabelText(BACK_KEY));
    expect(navigate).toHaveBeenCalledWith('/conversation/abc');
  });

  it('falls back to /guid in a settings route when no path is recorded', () => {
    currentPathname = '/settings/system';
    renderLayout();

    fireEvent.click(screen.getByLabelText(BACK_KEY));
    expect(navigate).toHaveBeenCalledWith('/guid');
  });

  it('falls back to /guid when the recorded path is itself a settings path', () => {
    currentPathname = '/settings/about';
    sessionStorage.setItem('aion:last-non-settings-path', '/settings/system');
    renderLayout();

    fireEvent.click(screen.getByLabelText(BACK_KEY));
    expect(navigate).toHaveBeenCalledWith('/guid');
  });

  it('activates via keyboard (Enter and Space) in a settings route', () => {
    currentPathname = '/settings/about';
    sessionStorage.setItem('aion:last-non-settings-path', '/conversation/abc');
    renderLayout();

    const brand = screen.getByLabelText(BACK_KEY);
    fireEvent.keyDown(brand, { key: 'Enter' });
    fireEvent.keyDown(brand, { key: ' ' });
    expect(navigate).toHaveBeenCalledTimes(2);
    expect(navigate).toHaveBeenCalledWith('/conversation/abc');
  });

  it('ignores non-activation keys in a settings route', () => {
    currentPathname = '/settings/about';
    sessionStorage.setItem('aion:last-non-settings-path', '/conversation/abc');
    renderLayout();

    const brand = screen.getByLabelText(BACK_KEY);
    fireEvent.keyDown(brand, { key: 'Tab' });
    fireEvent.keyDown(brand, { key: 'a' });
    expect(navigate).not.toHaveBeenCalled();
  });

  it('renders the wordmark as a non-actionable element in a non-settings route', () => {
    currentPathname = '/guid';
    renderLayout();

    // No actionable role/label in chat routes.
    expect(screen.queryByLabelText(BACK_KEY)).toBeNull();
    const wordmark = screen.getByText('华青智能助手');
    fireEvent.click(wordmark);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('does not navigate when the wordmark is clicked in a non-settings route', () => {
    currentPathname = '/conversation/xyz';
    renderLayout();

    fireEvent.click(screen.getByText('华青智能助手'));
    expect(navigate).not.toHaveBeenCalled();
  });

  it('provides common shortcuts with a functional sider toggle', () => {
    currentPathname = '/conversation/xyz';
    const { container } = renderLayout();
    const sider = container.querySelector('.layout-sider');

    expect(shortcutMocks.params?.toggleSider).toEqual(expect.any(Function));
    expect(sider).not.toHaveClass('collapsed');

    act(() => shortcutMocks.params?.toggleSider());
    expect(sider).toHaveClass('collapsed');

    act(() => shortcutMocks.params?.toggleSider());
    expect(sider).not.toHaveClass('collapsed');
  });

  it('keeps the common shortcut owner mounted on team routes', () => {
    currentPathname = '/team/team-1';
    featureMocks.teamModeEnabled = true;

    renderLayout();

    expect(shortcutMocks.params?.toggleSider).toEqual(expect.any(Function));
  });

  it('renders the project Explorer beside a project conversation', () => {
    currentPathname = '/conversation/project-chat';
    setCurrentProject('project-123');

    const { container } = renderLayout();

    expect(container.querySelector('[data-project-panel-host]')).toBeInTheDocument();
    expect(screen.getByTestId('explorer')).toHaveTextContent('project-123');
  });

  it('clicking the logo icon counts toward the devtools easter-egg and never navigates', () => {
    currentPathname = '/settings/about';
    sessionStorage.setItem('aion:last-non-settings-path', '/conversation/abc');
    const { container } = renderLayout();

    // The icon is the logo wrapping div, separate from the wordmark.
    const icon = container.querySelector('.layout-sider-brand-icon') as HTMLElement;
    expect(icon).toBeTruthy();
    for (let i = 0; i < 4; i++) fireEvent.click(icon);
    expect(openDevTools).toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('opens the update notification directly for tray update checks', () => {
    platformMocks.isElectronDesktopMock.mockReturnValue(true);
    const openListener = vi.fn();
    window.addEventListener('aionui-open-update-modal', openListener);

    try {
      renderLayout();

      window.dispatchEvent(new Event('tray:check-update'));

      expect(navigate).not.toHaveBeenCalled();
      expect(openListener).toHaveBeenCalledTimes(1);
      const event = openListener.mock.calls[0][0] as CustomEvent;
      expect(event.detail).toEqual({ source: 'tray' });
    } finally {
      window.removeEventListener('aionui-open-update-modal', openListener);
    }
  });
});

describe('Layout project preview maximization', () => {
  const initialViewportWidth = window.innerWidth;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    resetCurrentProjectForTest();
    currentPathname = '/conversation/project-chat';
    setCurrentProject('project-preview');
    previewDefaults.isOpen = true;
    previewDefaults.isMaximized = false;
    platformMocks.isElectronDesktopMock.mockReturnValue(true);
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    });
  });

  afterEach(() => {
    cleanup();
    resetCurrentProjectForTest();
    previewDefaults.isOpen = false;
    previewDefaults.isMaximized = false;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: initialViewportWidth });
  });

  it('expands the browser preview and restores the split without remounting the browser, chat or explorer', () => {
    const { container } = renderLayout();
    const chat = container.querySelector<HTMLElement>('.layout-content')!;
    const preview = container.querySelector<HTMLElement>('[data-project-preview-region]')!;
    const initialWidth = preview.style.width;
    const sider = container.querySelector<HTMLElement>('.layout-sider')!;
    const explorerColumn = container.querySelector<HTMLElement>('[data-explorer-column]')!;
    const initialSiderWidth = sider.style.width;
    const initialExplorerWidth = explorerColumn.style.width;
    const browser = screen.getByTestId('browser-preview');
    const conversation = screen.getByTestId('conversation-content');
    const explorer = screen.getByTestId('explorer');

    fireEvent.click(screen.getByTitle('preview.maximizePanel'));

    expect({
      display: chat.style.display,
      width: preview.style.width,
      flexGrow: preview.style.flexGrow,
      canResizePreview: Boolean(preview.querySelector('.cursor-col-resize')),
      siderWidth: sider.style.width,
      explorerWidth: explorerColumn.style.width,
    }).toEqual({
      display: 'none',
      width: 'auto',
      flexGrow: '1',
      canResizePreview: false,
      siderWidth: initialSiderWidth,
      explorerWidth: initialExplorerWidth,
    });
    expect(screen.getByTestId('browser-preview')).toBe(browser);
    expect(screen.getByTestId('conversation-content')).toBe(conversation);
    expect(screen.getByTestId('explorer')).toBe(explorer);

    fireEvent.click(screen.getByTitle('preview.restorePanel'));

    expect({
      display: chat.style.display,
      width: preview.style.width,
      flexGrow: preview.style.flexGrow,
      canResizePreview: Boolean(preview.querySelector('.cursor-col-resize')),
      siderWidth: sider.style.width,
      explorerWidth: explorerColumn.style.width,
    }).toEqual({
      display: '',
      width: initialWidth,
      flexGrow: '0',
      canResizePreview: true,
      siderWidth: initialSiderWidth,
      explorerWidth: initialExplorerWidth,
    });
    expect(screen.getByTestId('browser-preview')).toBe(browser);
  });

  it.each([
    { name: 'the preview is closed', isOpen: false, projectId: 'project-preview', viewportWidth: 1440 },
    { name: 'there is no project preview host', isOpen: true, projectId: null, viewportWidth: 1440 },
    { name: 'the viewport uses the mobile overlay', isOpen: true, projectId: 'project-preview', viewportWidth: 600 },
  ])('keeps the chat visible when $name even if the maximized flag is set', ({ isOpen, projectId, viewportWidth }) => {
    previewDefaults.isOpen = isOpen;
    previewDefaults.isMaximized = true;
    setCurrentProject(projectId);
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: viewportWidth });

    const { container } = renderLayout();

    expect(container.querySelector<HTMLElement>('.layout-content')?.style.display).not.toBe('none');
    expect(screen.getByTestId('conversation-content')).toBeVisible();
    expect(container.querySelector('[data-project-preview-region]')).not.toBeInTheDocument();
  });
});
