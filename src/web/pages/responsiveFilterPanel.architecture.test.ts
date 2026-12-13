// @vitest-environment jsdom
import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { buttonByText, renderPage } from '../test-utils/renderer.js';
import Accounts from './Accounts.js';
import DownstreamKeys from './DownstreamKeys.js';
import Models from './Models.js';
import ProgramLogs from './ProgramLogs.js';
import Sites from './Sites.js';
import TokenRoutes from './TokenRoutes.js';

vi.mock('../api.js', () => ({
  api: {
    getAccountsSnapshot: async () => ({ accounts: [], sites: [] }),
    getAccountTokens: async () => [],
    getAccountTokensPage: async () => ({ items: [], total: 0, page: 1, pageSize: 20, hasMore: false }),
    getDownstreamApiKeysSummary: async () => ({ items: [] }),
    getDownstreamApiKeys: async () => ({ items: [] }),
    getRoutesLite: async () => [],
    getModelsMarketplace: async () => ({ models: [] }),
    getEvents: async () => [],
    getSites: async () => [],
    getRoutesSummary: async () => [],
    getModelTokenCandidates: async () => ({ models: {} }),
    getOperationsSettings: async () => ({ notifyBalanceThresholdUsd: 1 }),
  },
}));

it.each([
  ['连接查询与操作', Accounts, '筛选'],
  ['筛选下游密钥', DownstreamKeys, '筛选'],
  ['筛选模型', Models, '筛选'],
  ['筛选程序日志', ProgramLogs, '筛选'],
  ['站点排序与操作', Sites, '排序与操作'],
  ['筛选路由', TokenRoutes, '筛选'],
  ['令牌查询', Accounts, '筛选', '/accounts?tab=tokens'],
] as const)('手机页面可打开「%s」面板', async (title, Page, trigger, initialEntry?: string) => {
  vi.stubGlobal('innerWidth', 390);
  const page = await renderPage(createElement(Page), initialEntry);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => buttonByText(page, trigger).click());
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(title);
});
