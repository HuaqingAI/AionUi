/**
 * Agent Settings Detection — diagnostics-only E2E tests.
 *
 * Phase 2 turns Agent Settings into a management/diagnostics surface rather
 * than a business-facing picker. These tests lock the page to that contract:
 * - sections come from `/api/agents/management`
 * - only non-custom Codex and OpenCode agents are shown
 * - edit and test-connection actions remain available per agent
 * - availability tabs, search, and custom-agent controls are not exposed
 * - legacy market/chat/preset affordances do not reappear
 */
import { test, expect } from '../fixtures';
import { goToSettings, expectUrlContains, settingsSiderItemById, httpGet } from '../helpers';

type ManagedAgent = {
  id: string;
  name: string;
  agent_type?: string;
  backend?: string;
  agent_source: 'internal' | 'builtin' | 'extension' | 'custom';
  status?: 'online' | 'offline' | 'missing';
};

const TEXT = {
  installFromMarket: ['Install from Market', '从市场安装'],
  discoverMoreAgents: ['Discover More Agents', '发现更多 Agent'],
  startChat: ['Start Chat', '开始对话'],
} as const;

async function expectNoText(page: Parameters<typeof test>[0]['page'], candidates: readonly string[]) {
  const body = (await page.locator('body').textContent()) ?? '';
  for (const candidate of candidates) {
    expect(body).not.toContain(candidate);
  }
}

test.describe('Agent Settings Detection', () => {
  test('renders only non-custom Codex and OpenCode diagnostics rows', async ({ page }) => {
    const managedAgents = await httpGet<ManagedAgent[]>(page, '/api/agents/management');

    await goToSettings(page, 'agent');
    await expectUrlContains(page, 'agent');
    await expect(page.locator(settingsSiderItemById('agent')).first()).toBeVisible({ timeout: 8_000 });
    await expect(page.locator('[data-testid="agent-management-page"]')).toBeVisible({ timeout: 8_000 });
    await expect(page.getByTestId('agent-management-official-section')).toBeVisible({ timeout: 8_000 });

    for (const agent of managedAgents) {
      const isVisible =
        agent.agent_source !== 'custom' &&
        [agent.backend, agent.agent_type].some((type) => type === 'codex' || type === 'opencode');
      if (!isVisible) {
        await expect(page.getByTestId(`agent-row-${agent.id}`)).toHaveCount(0);
        continue;
      }
      await expect(page.getByTestId(`agent-row-${agent.id}`)).toBeVisible({ timeout: 8_000 });
      await expect(page.getByTestId(`agent-row-status-${agent.id}`)).toBeVisible({ timeout: 8_000 });
      await expect(page.getByTestId(`agent-row-test-${agent.id}`)).toBeVisible({ timeout: 8_000 });
      await expect(page.getByTestId(`agent-row-edit-${agent.id}`)).toBeVisible({ timeout: 8_000 });
    }
  });

  test('keeps the page diagnostics-only and removes legacy market/chat affordances', async ({ page }) => {
    await goToSettings(page, 'agent');

    await expect(page.getByTestId('agent-management-official-section')).toBeVisible({ timeout: 8_000 });
    await expectNoText(page, TEXT.installFromMarket);
    await expectNoText(page, TEXT.discoverMoreAgents);
    await expectNoText(page, TEXT.startChat);
  });

  test('removes availability tabs, search, and custom-agent controls', async ({ page }) => {
    await goToSettings(page, 'agent');
    await expect(page.getByTestId('agent-management-official-section')).toBeVisible({ timeout: 8_000 });
    await expect(page.getByTestId('agent-management-page').getByRole('tablist')).toHaveCount(0);

    for (const testId of [
      'input-search-agents',
      'btn-add-custom-agent',
      'agent-management-custom-header',
      'agent-management-custom-section',
    ]) {
      await expect(page.getByTestId(testId)).toHaveCount(0);
    }
  });

  test('re-entering the page keeps the diagnostics surface instead of legacy picker content', async ({ page }) => {
    await goToSettings(page, 'agent');
    await goToSettings(page, 'about');
    await goToSettings(page, 'agent');

    await expect(page.getByTestId('agent-management-official-section')).toBeVisible({ timeout: 8_000 });
    await expect(page.getByTestId('agent-management-custom-section')).toHaveCount(0);
    await expectNoText(page, TEXT.installFromMarket);
    await expectNoText(page, TEXT.discoverMoreAgents);
  });
});
