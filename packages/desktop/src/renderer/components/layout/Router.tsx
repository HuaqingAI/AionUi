import React, { Suspense } from 'react';
import { HashRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { ipcBridge } from '@/common';
import { getBaseUrl } from '@/common/adapter/httpBridge';
import { bootstrapRendererConfig } from '@renderer/services/bootstrapRenderer';
import type { HTHAuthStatus } from '@/common/types/hth';
import {
  getAgentModelCatalogSnapshot,
  observeAgentModelMessage,
  seedAgentModelCatalog,
  setAgentModelCatalogScope,
} from '@/renderer/services/runtime/agentModelCatalog';
import {
  createConversationTurnScope,
  observeConversationTurns,
} from '@/renderer/services/runtime/conversationTurnIndex';
import { startConversationOrderObserver } from '@/renderer/services/runtime/ConversationOrder';
import {
  setHTHAssistantSyncScope,
  startHTHAssistantBackgroundSync,
} from '@/renderer/services/runtime/hthAssistantSync';
import HTHLoginSyncProgress from '@renderer/components/assistant/HTHLoginSyncProgress';
import AppLoader from '@renderer/components/layout/AppLoader';
import { useAuth } from '@renderer/hooks/context/AuthContext';
import { checkOpenCodeAndCodexManagedAgentHealthAfterAuth } from '@renderer/hooks/agent/useManagedAgents';
import { useDeepLink } from '@renderer/hooks/system/useDeepLink';
import { TEAM_MODE_ENABLED } from '@/common/config/constants';
import { isElectronDesktop } from '@/renderer/utils/platform';
import { SWRConfig } from 'swr';
const Conversation = React.lazy(() => import('@renderer/pages/conversation'));
const Guid = React.lazy(() => import('@renderer/pages/guid'));
const AgentSettings = React.lazy(() => import('@renderer/pages/settings/AgentSettings'));
const AgentRepairPage = React.lazy(() => import('@renderer/pages/settings/AgentSettings/AgentRepairPage'));
const AssistantSettings = React.lazy(() => import('@renderer/pages/settings/AssistantSettings'));
const SkillsSettings = React.lazy(() => import('@renderer/pages/settings/SkillsSettings/SkillsHubSettings'));
const SkillDetailPage = React.lazy(() => import('@renderer/pages/settings/SkillsSettings/SkillDetailPage'));
const SkillMarketPage = React.lazy(() => import('@renderer/pages/SkillMarket'));
const SkillMarketDetailPage = React.lazy(() =>
  import('@renderer/pages/SkillMarket').then((module) => ({ default: module.SkillMarketDetailPage }))
);
const ConnectorMarketPage = React.lazy(() => import('@renderer/pages/ConnectorMarket'));
const ConnectorMarketDetailPage = React.lazy(() => import('@renderer/pages/ConnectorMarket/ConnectorDetailPage'));
const ToolsSettings = React.lazy(() => import('@renderer/pages/settings/ToolsSettings'));
const ConnectorSettings = React.lazy(() => import('@renderer/pages/settings/ConnectorSettings'));
const AppearanceSettings = React.lazy(() => import('@renderer/pages/settings/AppearanceSettings'));
const WebuiSettings = React.lazy(() => import('@renderer/pages/settings/WebuiSettings'));
const ArchivedSettings = React.lazy(() => import('@renderer/pages/settings/ArchivedSettings'));
const ModeSettings = React.lazy(() => import('@renderer/pages/settings/ModeSettings'));
const SystemSettings = React.lazy(() => import('@renderer/pages/settings/SystemSettings'));
const ExtensionSettingsPage = React.lazy(() => import('@renderer/pages/settings/ExtensionSettingsPage'));
const LoginPage = React.lazy(() => import('@renderer/pages/login'));
const RemotePairingPage = React.lazy(() => import('@renderer/pages/login/RemotePairingPage'));
const HTHLoginPage = React.lazy(() => import('@renderer/pages/HTHLogin'));
const ComponentsShowcase = React.lazy(() => import('@renderer/pages/TestShowcase'));
const ScheduledTasksPage = React.lazy(() => import('@renderer/pages/cron/ScheduledTasksPage'));
const TaskDetailPage = React.lazy(() => import('@renderer/pages/cron/ScheduledTasksPage/TaskDetailPage'));
const TeamIndex = React.lazy(() => import('@renderer/pages/team'));

const withRouteFallback = (Component: React.LazyExoticComponent<React.ComponentType>, isolateCache = false) => (
  <Suspense fallback={<AppLoader />}>
    {isolateCache ? (
      <SWRConfig value={{ provider: () => new Map() }}>
        <Component />
      </SWRConfig>
    ) : (
      <Component />
    )}
  </Suspense>
);

/**
 * Legacy `/settings/capabilities?tab=tools` deep links now map to the standalone
 * Tools page; everything else (skills tab or no tab) lands on the Skills page.
 */
const CapabilitiesRedirect: React.FC = () => {
  const { search } = useLocation();
  const tab = new URLSearchParams(search).get('tab');
  return <Navigate to={tab === 'tools' ? '/settings/tools' : '/settings/skills'} replace />;
};

const DeepLinkListener: React.FC = () => {
  useDeepLink();
  return null;
};

const LoginEntry: React.FC = () => {
  const [mode, setMode] = React.useState<'checking' | 'pairing' | 'password'>(
    isElectronDesktop() ? 'password' : 'checking'
  );
  React.useEffect(() => {
    if (isElectronDesktop()) return;
    const controller = new AbortController();
    void fetch('/api/auth/status', { signal: controller.signal })
      .then((response) => response.json())
      .then((body: { remote_pairing?: boolean }) => setMode(body.remote_pairing ? 'pairing' : 'password'))
      .catch(() => {
        if (!controller.signal.aborted) setMode('pairing');
      });
    return () => controller.abort();
  }, []);
  if (mode === 'checking') return <AppLoader />;
  return withRouteFallback(mode === 'pairing' ? RemotePairingPage : LoginPage);
};

const ProtectedLayout: React.FC<{ layout: React.ReactElement }> = ({ layout }) => {
  const { status, user } = useAuth();
  const location = useLocation();
  const [hthAuthStatus, setHTHAuthStatus] = React.useState<HTHAuthStatus | null>(null);
  const hthLoggedIn = hthAuthStatus?.loggedIn ?? null;
  const managedAgentHealthStartedRef = React.useRef(false);
  const isDesktop = isElectronDesktop();

  React.useEffect(() => {
    if (isDesktop && status === 'authenticated' && hthAuthStatus?.loggedIn) {
      startHTHAssistantBackgroundSync(hthAuthStatus);
    }
  }, [isDesktop, status, hthAuthStatus]);

  React.useEffect(() => {
    if (status !== 'authenticated') return;
    const scope = createConversationTurnScope({
      desktop: isDesktop,
      backendUrl: getBaseUrl() || window.location.origin,
      userId: user?.id,
      accountBaseUrl: hthAuthStatus?.baseUrl,
      accountEmail: hthAuthStatus?.email,
    });
    const stopTurns = observeConversationTurns(scope);
    const stopOrder = startConversationOrderObserver(scope);
    return () => {
      stopOrder();
      stopTurns();
    };
  }, [isDesktop, status, user?.id, hthAuthStatus?.baseUrl, hthAuthStatus?.email]);

  React.useEffect(() => {
    if (status !== 'authenticated') {
      setHTHAssistantSyncScope(null);
      setHTHAuthStatus(null);
      return;
    }

    let disposed = false;
    ipcBridge.hth.authStatus
      .invoke()
      .then(async (authStatus) => {
        // authStatus establishes the desktop Core identity. The earlier
        // renderer bootstrap may have failed before that identity was ready.
        if (authStatus.loggedIn) await bootstrapRendererConfig();
        if (!disposed) {
          setHTHAssistantSyncScope(authStatus);
          setHTHAuthStatus(authStatus);
        }
      })
      .catch((error) => {
        console.error('[Router] Failed to check hth auth status:', error);
        if (!disposed) {
          setHTHAssistantSyncScope(null);
          setHTHAuthStatus({ loggedIn: false });
        }
      });
    return () => {
      disposed = true;
    };
  }, [isDesktop, location.pathname, status]);

  React.useEffect(() => {
    if (status !== 'authenticated' || !hthLoggedIn || !hthAuthStatus?.baseUrl || !hthAuthStatus.email) {
      setAgentModelCatalogScope(null);
      return;
    }

    setAgentModelCatalogScope(JSON.stringify([hthAuthStatus.baseUrl, hthAuthStatus.email]));
    const unsubscribe = ipcBridge.conversation.responseStream.on(observeAgentModelMessage);
    return () => {
      unsubscribe();
      setAgentModelCatalogScope(null);
    };
  }, [status, hthLoggedIn, hthAuthStatus?.baseUrl, hthAuthStatus?.email]);

  React.useEffect(() => {
    if (status !== 'authenticated' || !hthLoggedIn || !hthAuthStatus?.baseUrl || !hthAuthStatus.email) return;
    if (getAgentModelCatalogSnapshot().initialModelIds.length > 0) return;
    let disposed = false;
    // A failed attempt remains retryable on navigation; a saved seed does not refetch the gateway.
    void (async () => {
      try {
        const catalog = await ipcBridge.hth.initialModelCatalog.invoke();
        if (!disposed && catalog) seedAgentModelCatalog(catalog);
      } catch (error) {
        console.warn('[Models] Failed to initialize model candidates:', error);
      }
    })();
    return () => {
      disposed = true;
    };
  }, [status, hthLoggedIn, hthAuthStatus?.baseUrl, hthAuthStatus?.email, location.pathname]);

  React.useEffect(() => {
    if (!isDesktop) return;
    if (status !== 'authenticated') {
      managedAgentHealthStartedRef.current = false;
      return;
    }
    if (hthLoggedIn !== true) {
      return;
    }
    if (managedAgentHealthStartedRef.current) {
      return;
    }

    managedAgentHealthStartedRef.current = true;
    void checkOpenCodeAndCodexManagedAgentHealthAfterAuth().catch((error) => {
      // The settings page can still be opened when a single health probe is
      // unavailable; keep this background check non-blocking for navigation.
      console.warn('[Router] Automatic managed-agent health check failed:', error);
    });
  }, [isDesktop, hthLoggedIn, status]);

  if (status === 'checking') {
    return <AppLoader />;
  }

  if (status !== 'authenticated') {
    return <Navigate to='/login' replace />;
  }

  if (isDesktop && hthLoggedIn === null) {
    return <AppLoader />;
  }

  if (isDesktop && !hthLoggedIn) {
    return <Navigate to='/hth-login' replace />;
  }

  return React.cloneElement(layout);
};

const PanelRoute: React.FC<{ layout: React.ReactElement }> = ({ layout }) => {
  const { status } = useAuth();

  return (
    <HashRouter>
      {isElectronDesktop() && <DeepLinkListener />}
      {isElectronDesktop() && <HTHLoginSyncProgress />}
      <Routes>
        <Route path='/login' element={status === 'authenticated' ? <Navigate to='/guid' replace /> : <LoginEntry />} />
        <Route path='/pair' element={withRouteFallback(RemotePairingPage)} />
        <Route
          path='/hth-login'
          element={status === 'authenticated' ? withRouteFallback(HTHLoginPage) : <Navigate to='/login' replace />}
        />
        <Route element={<ProtectedLayout layout={layout} />}>
          <Route index element={<Navigate to='/guid' replace />} />
          <Route path='/guid' element={withRouteFallback(Guid)} />
          <Route path='/conversation/:id' element={withRouteFallback(Conversation)} />
          <Route
            path='/team/:id'
            element={TEAM_MODE_ENABLED ? withRouteFallback(TeamIndex) : <Navigate to='/guid' replace />}
          />
          <Route path='/settings/model' element={withRouteFallback(ModeSettings)} />
          <Route path='/assistants' element={withRouteFallback(AssistantSettings)} />
          <Route path='/skills-market' element={withRouteFallback(SkillMarketPage, true)} />
          <Route path='/skills-market/:namespace/:slug' element={withRouteFallback(SkillMarketDetailPage, true)} />
          <Route path='/connectors-market' element={withRouteFallback(ConnectorMarketPage, true)} />
          <Route path='/connectors-market/:id' element={withRouteFallback(ConnectorMarketDetailPage, true)} />
          {/* Assistants moved out of Settings to a top-level entry; keep a redirect
              so old deep links / back-nav still land on the new page. */}
          <Route path='/settings/assistants' element={<Navigate to='/assistants' replace />} />
          <Route path='/settings/agent' element={withRouteFallback(AgentSettings)} />
          <Route path='/settings/agent/:id/repair' element={withRouteFallback(AgentRepairPage)} />
          {/* Skills and Tools are top-level settings entries. */}
          <Route path='/settings/skills' element={withRouteFallback(SkillsSettings)} />
          <Route path='/settings/skills/import-history' element={withRouteFallback(SkillsSettings)} />
          <Route path='/settings/skills/detail/:skillName' element={withRouteFallback(SkillDetailPage)} />
          <Route path='/settings/tools' element={withRouteFallback(ToolsSettings)} />
          <Route path='/settings/connectors' element={withRouteFallback(ConnectorSettings)} />
          {/* Legacy routes — the previous combined "Capabilities" page is now two pages. */}
          <Route path='/settings/capabilities' element={<CapabilitiesRedirect />} />
          <Route
            path='/settings/capabilities/skills/import-history'
            element={<Navigate to='/settings/skills/import-history' replace />}
          />
          <Route path='/settings/skills-hub' element={<Navigate to='/settings/skills' replace />} />
          <Route path='/settings/appearance' element={withRouteFallback(AppearanceSettings)} />
          <Route path='/settings/archived' element={withRouteFallback(ArchivedSettings)} />
          <Route path='/settings/display' element={<Navigate to='/settings/appearance' replace />} />
          <Route path='/settings/webui' element={withRouteFallback(WebuiSettings)} />
          <Route path='/settings/pet' element={<Navigate to='/settings/system' replace />} />
          <Route path='/settings/system' element={withRouteFallback(SystemSettings)} />
          <Route path='/settings/about' element={withRouteFallback(SystemSettings)} />
          <Route path='/settings/ext/:tabId' element={withRouteFallback(ExtensionSettingsPage)} />
          <Route path='/settings' element={<Navigate to='/settings/agent' replace />} />
          <Route path='/test/components' element={withRouteFallback(ComponentsShowcase)} />
          <Route path='/scheduled' element={withRouteFallback(ScheduledTasksPage)} />
          <Route path='/scheduled/:job_id' element={withRouteFallback(TaskDetailPage)} />
        </Route>
        <Route path='*' element={<Navigate to={status === 'authenticated' ? '/guid' : '/login'} replace />} />
      </Routes>
    </HashRouter>
  );
};

export default PanelRoute;
