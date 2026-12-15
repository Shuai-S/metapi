import { createRouteApp, migrateTestDb } from '../../test-fixtures/tempDb.js';
import type { FastifyInstance } from 'fastify';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { requestRefreshAccounts } = vi.hoisted(() => ({
  requestRefreshAccounts: [] as number[][],
}));

// 列表只读库：定价目录与令牌探测都由后台任务落库，这里只拦下「补一轮后台刷新」的副作用。
vi.mock('../../services/accountGroupModelService.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../services/accountGroupModelService.js')>();
  return {
    ...original,
    requestAccountGroupModelRefresh: vi.fn((accountIds: readonly number[]) => {
      requestRefreshAccounts.push([...accountIds]);
    }),
  };
});

type DbModule = typeof import('../../db/index.js');

type PageItem = {
  id: number;
  name: string;
  tokenGroup: string | null;
  tokenGroupDisplayName: string;
  groupRatio: number | null;
  stale: boolean;
  enabled: boolean;
  modelAllowlist: string[] | null;
  allowlistInvalid: boolean;
  modelCount: number;
  modelsPreview: string[];
  modelStatus: 'ready' | 'pending' | 'unavailable';
  modelFetchedAt: string | null;
  token: string;
};

type PageBody = {
  items: PageItem[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
};

function buildStoredGroups() {
  return JSON.stringify({
    accountTokenGroups: {
      groups: [
        { value: 'default', name: '默认分组', rateMultiplier: 1 },
        { value: 'vip', name: 'VIP 分组', rateMultiplier: 0.8 },
      ],
      updatedAt: Date.now(),
    },
  });
}

describe('account token paged route', () => {
  let app: FastifyInstance;
  let db: DbModule['db'];
  let schema: DbModule['schema'];

  beforeAll(async () => {
    const dbModule = await migrateTestDb();
    const routesModule = await import('./accountTokens.js');
    db = dbModule.db;
    schema = dbModule.schema;
    app = await createRouteApp(routesModule.accountTokensRoutes);
  });

  async function seedBase() {
    await db.delete(schema.accountTokens).run();
    await db.delete(schema.accountGroupModels).run();
    await db.delete(schema.accounts).run();
    await db.delete(schema.sites).run();

    await db.insert(schema.sites).values([
      { id: 1, name: 'Alpha Site', url: 'https://alpha.example.com', platform: 'new-api', status: 'active' },
      { id: 2, name: 'Beta Site', url: 'https://beta.example.com', platform: 'new-api', status: 'active' },
    ]).run();

    await db.insert(schema.accounts).values([
      { id: 1, siteId: 1, username: 'alpha-user', accessToken: 'session-alpha', credentialMode: 'session', status: 'active', extraConfig: buildStoredGroups() },
      { id: 2, siteId: 2, username: 'beta-user', accessToken: 'apikey-beta', credentialMode: 'apikey', status: 'active' },
      { id: 3, siteId: 1, username: 'gamma-user', accessToken: '', credentialMode: 'auto', status: 'active' },
      { id: 4, siteId: 2, username: 'delta-user', accessToken: 'session-delta', credentialMode: 'auto', status: 'active' },
      { id: 5, siteId: 1, username: 'percent-user', accessToken: 'session-percent', credentialMode: 'auto', status: 'active' },
    ]).run();

    await db.insert(schema.accountTokens).values([
      { id: 1, accountId: 1, name: 'alpha-token', token: 'sk-test-fixture-1', tokenGroup: 'default', enabled: true, createdAt: '2026-01-01T00:00:01.000Z', updatedAt: '2026-01-01T00:00:01.000Z' },
      { id: 2, accountId: 1, name: 'vip-token', token: 'sk-test-fixture-2', tokenGroup: 'vip', modelAllowlist: JSON.stringify(['gpt-4o']), enabled: false, createdAt: '2026-01-01T00:00:02.000Z', updatedAt: '2026-01-01T00:00:02.000Z' },
      { id: 3, accountId: 2, name: 'apikey-hidden', token: 'sk-test-fixture-3', tokenGroup: 'default', enabled: true, createdAt: '2026-01-01T00:00:03.000Z', updatedAt: '2026-01-01T00:00:03.000Z' },
      { id: 4, accountId: 3, name: 'legacy-apikey-hidden', token: 'sk-test-fixture-4', tokenGroup: 'default', enabled: true, createdAt: '2026-01-01T00:00:04.000Z', updatedAt: '2026-01-01T00:00:04.000Z' },
      { id: 5, accountId: 4, name: 'delta-token', token: 'sk-test-fixture-5', tokenGroup: null, modelAllowlist: 'not-json', enabled: true, createdAt: '2026-01-01T00:00:05.000Z', updatedAt: '2026-01-01T00:00:05.000Z' },
      { id: 6, accountId: 5, name: 'percent-100%-token', token: 'sk-test-fixture-6', tokenGroup: 'default', enabled: true, createdAt: '2026-01-01T00:00:06.000Z', updatedAt: '2026-01-01T00:00:06.000Z' },
      { id: 7, accountId: 5, name: 'plain-token', token: 'sk-test-fixture-7', tokenGroup: 'default', enabled: true, createdAt: '2026-01-01T00:00:07.000Z', updatedAt: '2026-01-01T00:00:07.000Z' },
      { id: 8, accountId: 5, name: 'zeta-token', token: 'sk-test-fixture-8', tokenGroup: 'default', enabled: true, createdAt: '2026-01-01T00:00:07.000Z', updatedAt: '2026-01-01T00:00:07.000Z' },
    ]).run();

    // 后台刷新任务落库的「账号 × 分组」模型清单；账号 5 故意不落行，用来验证 pending。
    await db.insert(schema.accountGroupModels).values([
      { accountId: 1, siteId: 1, groupValue: 'default', models: JSON.stringify(['claude-3', 'gpt-4o']), modelCount: 2, source: 'pricing', status: 'ready', fetchedAt: '2026-01-02T00:00:00.000Z' },
      { accountId: 1, siteId: 1, groupValue: 'vip', models: JSON.stringify(['gemini-pro', 'gpt-4o']), modelCount: 2, source: 'pricing', status: 'ready', fetchedAt: '2026-01-02T00:00:00.000Z' },
      { accountId: 4, siteId: 2, groupValue: 'default', models: JSON.stringify(['gpt-4o']), modelCount: 1, source: 'pricing', status: 'ready', fetchedAt: '2026-01-02T00:00:00.000Z' },
    ]).run();
    requestRefreshAccounts.length = 0;
  }

  beforeEach(async () => {
    await seedBase();
  });

  async function getPage(query: string): Promise<PageBody> {
    const response = await app.inject({ method: 'GET', url: '/api/account-tokens/page' + (query ? '?' + query : '') });
    expect(response.statusCode).toBe(200);
    return response.json() as PageBody;
  }

  it('excludes api key connection tokens from both items and total', async () => {
    const body = await getPage('');
    expect(body.total).toBe(6);
    expect(body.page).toBe(1);
    expect(body.pageSize).toBe(20);
    expect(body.hasMore).toBe(false);
    expect(body.items.map((item) => item.id)).toEqual([8, 7, 6, 5, 2, 1]);
    expect(body.items.every((item) => item.token === undefined)).toBe(true);
  });

  it('supports accountId, tokenGroup, enabled and q filters', async () => {
    expect((await getPage('accountId=1')).items.map((item) => item.id)).toEqual([2, 1]);
    expect((await getPage('tokenId=2&page=99')).items.map((item) => item.id)).toEqual([2]);
    expect((await getPage('accountId=1&tokenId=5')).total).toBe(0);
    expect((await getPage('accountId=1')).total).toBe(2);
    expect((await getPage('tokenGroup=vip')).items.map((item) => item.id)).toEqual([2]);
    // 未设置分组值的令牌按默认分组处理，因此 default 过滤也会命中它。
    expect((await getPage('tokenGroup=default')).items.map((item) => item.id)).toEqual([8, 7, 6, 5, 1]);
    expect((await getPage('enabled=false')).items.map((item) => item.id)).toEqual([2]);
    expect((await getPage('enabled=true')).total).toBe(5);
    expect((await getPage('q=' + encodeURIComponent('beta'))).items.map((item) => item.id)).toEqual([5]);
    expect((await getPage('q=' + encodeURIComponent('delta'))).items.map((item) => item.id)).toEqual([5]);
    expect((await getPage('q=' + encodeURIComponent('vip-token'))).items.map((item) => item.id)).toEqual([2]);
    expect((await getPage('q=' + encodeURIComponent('%'))).items.map((item) => item.id)).toEqual([6]);
    expect((await getPage('q=' + encodeURIComponent('%') + '&accountId=1')).total).toBe(0);
  });

  it('matches model names only through the dedicated model param', async () => {
    // 模型名不再混进 q：关键词搜索只看令牌名/分组/账号/站点。
    expect((await getPage('q=' + encodeURIComponent('gpt-4o'))).total).toBe(0);
    // model 命中「账号 × 分组」落库清单，分组下的令牌全部列出。
    expect((await getPage('model=' + encodeURIComponent('gpt-4o'))).items.map((item) => item.id)).toEqual([5, 2, 1]);
    expect((await getPage('model=' + encodeURIComponent('claude'))).items.map((item) => item.id)).toEqual([1]);
    expect((await getPage('model=' + encodeURIComponent('claude') + '&q=alpha')).items.map((item) => item.id)).toEqual([1]);
    expect((await getPage('model=' + encodeURIComponent('no-such-model'))).total).toBe(0);
  });

  it('clamps out-of-range pages and keeps the pageSize whitelist', async () => {
    await db.delete(schema.accountTokens).run();
    const rows = Array.from({ length: 25 }, (_value, index) => ({
      id: 100 + index,
      accountId: 1,
      name: 'bulk-token-' + String(index).padStart(2, '0'),
      token: 'sk-bulk-' + index,
      tokenGroup: 'default',
      enabled: true,
      createdAt: new Date(Date.UTC(2026, 0, 2, 0, index)).toISOString(),
      updatedAt: new Date(Date.UTC(2026, 0, 2, 0, index)).toISOString(),
    }));
    await db.insert(schema.accountTokens).values(rows).run();

    const lastPage = await getPage('page=99&pageSize=10');
    expect(lastPage.total).toBe(25);
    expect(lastPage.page).toBe(3);
    expect(lastPage.items).toHaveLength(5);
    expect(lastPage.hasMore).toBe(false);

    const middlePage = await getPage('page=2&pageSize=10');
    expect(middlePage.page).toBe(2);
    expect(middlePage.items).toHaveLength(10);
    expect(middlePage.hasMore).toBe(true);

    const invalidSize = await getPage('pageSize=37');
    expect(invalidSize.pageSize).toBe(20);
    expect((await getPage('pageSize=100')).pageSize).toBe(100);
    expect((await getPage('page=0')).page).toBe(1);
    expect((await getPage('page=abc')).page).toBe(1);
  });

  it('falls back to the default sort for unknown columns and invalid order', async () => {
    const unknownSort = await getPage('sort=modelCount&order=asc');
    expect(unknownSort.items.map((item) => item.id)).toEqual([1, 2, 5, 6, 7, 8]);

    const unknownSortAndOrder = await getPage('sort=modelCount&order=sideways');
    expect(unknownSortAndOrder.items.map((item) => item.id)).toEqual([8, 7, 6, 5, 2, 1]);

    const nameAsc = await getPage('sort=name&order=asc');
    expect(nameAsc.items.map((item) => item.id)).toEqual([1, 5, 6, 7, 2, 8]);

    const invalidOrder = await getPage('sort=name&order=sideways');
    expect(invalidOrder.items.map((item) => item.id)).toEqual([8, 2, 7, 6, 5, 1]);

    const enabledAsc = await getPage('sort=enabled&order=asc');
    expect(enabledAsc.items.map((item) => item.id)).toEqual([2, 1, 5, 6, 7, 8]);
  });

  it('reports group ratio from the snapshot and model counts from the persisted group snapshot', async () => {
    const accountOne = await getPage('accountId=1&sort=name&order=asc');
    const vipItem = accountOne.items.find((item) => item.id === 2);
    expect(vipItem?.groupRatio).toBe(0.8);
    expect(vipItem?.stale).toBe(false);
    expect(vipItem?.modelCount).toBe(1);
    expect(vipItem?.modelsPreview).toEqual(['gpt-4o']);
    expect(vipItem?.allowlistInvalid).toBe(false);
    expect(vipItem?.modelStatus).toBe('ready');
    expect(vipItem?.tokenGroupDisplayName).toBe('VIP 分组');

    const defaultItem = accountOne.items.find((item) => item.id === 1);
    expect(defaultItem?.groupRatio).toBe(1);
    expect(defaultItem?.modelCount).toBe(2);
    expect(defaultItem?.modelsPreview).toEqual(['claude-3', 'gpt-4o']);
    expect(defaultItem?.modelStatus).toBe('ready');
    expect(defaultItem?.modelFetchedAt).toContain('2026-01-02');
    expect(defaultItem?.tokenGroupDisplayName).toBe('默认分组');

    const accountFour = await getPage('accountId=4');
    expect(accountFour.items[0]?.groupRatio).toBeNull();
    expect(accountFour.items[0]?.stale).toBe(true);
    expect(accountFour.items[0]?.allowlistInvalid).toBe(true);
    expect(accountFour.items[0]?.modelAllowlist).toEqual([]);
    expect(accountFour.items[0]?.modelCount).toBe(0);

    const accountFive = await getPage('accountId=5');
    expect(accountFive.items).toHaveLength(3);
    expect(accountFive.items.every((item) => item.modelCount === 0)).toBe(true);
    expect(accountFive.items.every((item) => item.modelsPreview.length === 0)).toBe(true);
    expect(accountFive.items.every((item) => item.allowlistInvalid === false)).toBe(true);
    // 还没有落库结果时只标 pending，并触发一次后台刷新，请求链路不等待上游。
    expect(accountFive.items.every((item) => item.modelStatus === 'pending')).toBe(true);
    expect(requestRefreshAccounts.some((accountIds) => accountIds.includes(5))).toBe(true);
  });

  it('does not schedule a background refresh when the account already has snapshots', async () => {
    const body = await getPage('accountId=1');
    expect(body.items).toHaveLength(2);
    expect(body.items.every((item) => item.modelStatus === 'ready')).toBe(true);
    expect(requestRefreshAccounts.some((accountIds) => accountIds.includes(1))).toBe(false);
  });

  it('reports unavailable when the persisted refresh failed instead of pretending it is pending', async () => {
    await db.delete(schema.accountGroupModels).run();
    await db.insert(schema.accountGroupModels).values({
      accountId: 4, siteId: 2, groupValue: 'default', models: '[]', modelCount: 0,
      source: 'pricing', status: 'failed', errorMessage: 'HTTP 401', fetchedAt: '2026-01-02T00:00:00.000Z',
    }).run();

    const body = await getPage('accountId=4');
    expect(body.items[0]?.modelStatus).toBe('unavailable');
    expect(body.items[0]?.modelCount).toBe(0);
    expect(requestRefreshAccounts.some((accountIds) => accountIds.includes(4))).toBe(false);
  });
});
