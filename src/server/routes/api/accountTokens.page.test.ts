import { createRouteApp, migrateTestDb } from '../../test-fixtures/tempDb.js';
import type { FastifyInstance } from 'fastify';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { catalogByAccount, fetchCatalogByAccount, fetchCatalogCalls, fetchCatalogAccounts, fetchCatalogOptions } = vi.hoisted(() => ({
  catalogByAccount: new Map<number, unknown>(),
  fetchCatalogByAccount: new Map<number, unknown>(),
  fetchCatalogCalls: [] as number[],
  fetchCatalogAccounts: [] as Array<Record<string, unknown>>,
  fetchCatalogOptions: [] as Array<{ timeoutMs?: number } | undefined>,
}));

vi.mock('../../services/modelPricingService.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../services/modelPricingService.js')>();
  return {
    ...original,
    getCachedModelPricingCatalog: vi.fn((input: { account: { id: number } }) => catalogByAccount.get(input.account.id) ?? null),
    fetchModelPricingCatalog: vi.fn(async (input: { account: { id: number } }, options?: { timeoutMs?: number }) => {
      fetchCatalogCalls.push(input.account.id);
      fetchCatalogAccounts.push({ ...input.account });
      fetchCatalogOptions.push(options);
      return fetchCatalogByAccount.get(input.account.id) ?? null;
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
  token: string;
};

type PageBody = {
  items: PageItem[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
};

function buildCatalog(models: Array<{ modelName: string; enableGroups: string[] }>) {
  return {
    models: models.map((model) => ({
      modelName: model.modelName,
      quotaType: 0,
      modelDescription: null,
      tags: [] as string[],
      supportedEndpointTypes: [] as string[],
      ownerBy: null,
      enableGroups: model.enableGroups,
      groupPricing: {},
    })),
    groupRatio: {},
  };
}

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

    catalogByAccount.clear();
    fetchCatalogByAccount.clear();
    fetchCatalogCalls.length = 0;
    fetchCatalogAccounts.length = 0;
    fetchCatalogOptions.length = 0;
    catalogByAccount.set(1, buildCatalog([
      { modelName: 'claude-3', enableGroups: ['default'] },
      { modelName: 'gpt-4o', enableGroups: ['default', 'vip'] },
      { modelName: 'gemini-pro', enableGroups: ['vip'] },
    ]));
    catalogByAccount.set(4, buildCatalog([{ modelName: 'gpt-4o', enableGroups: ['default'] }]));
    catalogByAccount.set(5, buildCatalog([{ modelName: 'gpt-4o', enableGroups: ['default'] }]));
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

  it('reports group ratio from the snapshot and model counts from the pricing catalog', async () => {
    const accountOne = await getPage('accountId=1&sort=name&order=asc');
    const vipItem = accountOne.items.find((item) => item.id === 2);
    expect(vipItem?.groupRatio).toBe(0.8);
    expect(vipItem?.stale).toBe(false);
    expect(vipItem?.modelCount).toBe(1);
    expect(vipItem?.modelsPreview).toEqual(['gpt-4o']);
    expect(vipItem?.allowlistInvalid).toBe(false);
    expect(vipItem?.tokenGroupDisplayName).toBe('VIP 分组');

    const defaultItem = accountOne.items.find((item) => item.id === 1);
    expect(defaultItem?.groupRatio).toBe(1);
    expect(defaultItem?.modelCount).toBe(2);
    expect(defaultItem?.modelsPreview).toEqual(['claude-3', 'gpt-4o']);
    expect(defaultItem?.tokenGroupDisplayName).toBe('默认分组');

    const accountFour = await getPage('accountId=4');
    expect(accountFour.items[0]?.groupRatio).toBeNull();
    expect(accountFour.items[0]?.stale).toBe(true);
    expect(accountFour.items[0]?.allowlistInvalid).toBe(true);
    expect(accountFour.items[0]?.modelAllowlist).toEqual([]);
    expect(accountFour.items[0]?.modelCount).toBe(0);

    catalogByAccount.delete(5);
    const accountFive = await getPage('accountId=5');
    expect(accountFive.items).toHaveLength(3);
    expect(accountFive.items.every((item) => item.modelCount === 0)).toBe(true);
    expect(accountFive.items.every((item) => item.modelsPreview.length === 0)).toBe(true);
    expect(accountFive.items.every((item) => item.allowlistInvalid === false)).toBe(true);
  });

  it('pulls the pricing catalog when the cache is cold so model counts are not zero', async () => {
    catalogByAccount.clear();
    // 冷缓存下由列表自己拉一份目录：默认分组 2 个模型，vip 分组只有 gpt-4o，
    // 而 vip 令牌的 allowlist 正好只放行 gpt-4o。
    fetchCatalogByAccount.set(1, buildCatalog([
      { modelName: 'claude-3', enableGroups: ['default'] },
      { modelName: 'gpt-4o', enableGroups: ['default', 'vip'] },
    ]));

    const body = await getPage('accountId=1&sort=name&order=asc');
    const defaultItem = body.items.find((item) => item.id === 1);
    const vipItem = body.items.find((item) => item.id === 2);
    expect(defaultItem?.modelCount).toBe(2);
    expect(defaultItem?.modelsPreview).toEqual(['claude-3', 'gpt-4o']);
    expect(vipItem?.modelCount).toBe(1);
    expect(vipItem?.modelsPreview).toEqual(['gpt-4o']);
    // 目录已经落地，前端不必再静默补一次。
    expect(defaultItem?.modelStatus).toBe('ready');
    expect(vipItem?.modelStatus).toBe('ready');
    expect(fetchCatalogCalls).toContain(1);
    // apikey 连接的凭证在 apiToken 上，accessToken 为空；两者都必须透传给目录拉取。
    const fetchedAccount = fetchCatalogAccounts.find((account) => account.id === 1);
    expect(fetchedAccount).toBeDefined();
    expect(Object.keys(fetchedAccount ?? {})).toEqual(expect.arrayContaining(['accessToken', 'apiToken']));
    // 慢代理站点 8 秒不够：列表侧要求放宽到 20 秒，后台拉完写缓存。
    expect(fetchCatalogOptions.every((options) => options?.timeoutMs === 20000)).toBe(true);
  });

  it('serves the page from the warm cache without touching the upstream', async () => {
    const body = await getPage('accountId=1');
    expect(body.items).toHaveLength(2);
    expect(fetchCatalogCalls).not.toContain(1);
  });

  it('keeps the page renderable when the catalog fetch yields nothing', async () => {
    catalogByAccount.clear();
    const body = await getPage('accountId=1');
    expect(body.items).toHaveLength(2);
    expect(body.items.every((item) => item.modelCount === 0)).toBe(true);
    // 拿不到目录时 0 只是「暂时没有」：标记 pending，前端据此静默重试。
    expect(body.items.every((item) => item.modelStatus === 'pending')).toBe(true);
    expect(fetchCatalogCalls).toContain(1);
  });
});
