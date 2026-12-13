import { createRouteApp, migrateTestDb } from '../../test-fixtures/tempDb.js';
import type { FastifyInstance } from 'fastify';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { requestRefreshAccounts } = vi.hoisted(() => ({
  requestRefreshAccounts: [] as number[][],
}));

// 详情页同样只读库；后台刷新在这里只记录调用，避免测试真的去请求上游。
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

type ModelPageBody = {
  tokenId: number;
  tokenName: string;
  tokenGroup: string;
  groupRatio: number | null;
  stale: boolean;
  allowlistInvalid: boolean;
  modelStatus: 'ready' | 'pending' | 'unavailable';
  items: string[];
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

describe('account token model detail route', () => {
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

  beforeEach(async () => {
    await db.delete(schema.accountTokens).run();
    await db.delete(schema.accountGroupModels).run();
    await db.delete(schema.accounts).run();
    await db.delete(schema.sites).run();

    await db.insert(schema.sites).values({
      id: 1, name: 'Alpha Site', url: 'https://alpha.example.com', platform: 'new-api', status: 'active',
    }).run();
    await db.insert(schema.accounts).values({
      id: 1, siteId: 1, username: 'alpha-user', accessToken: 'session-alpha',
      credentialMode: 'session', status: 'active', extraConfig: buildStoredGroups(),
    }).run();
    await db.insert(schema.accountTokens).values([
      { id: 1, accountId: 1, name: 'default-token', token: 'sk-default', tokenGroup: 'default', enabled: true },
      { id: 2, accountId: 1, name: 'vip-token', token: 'sk-vip', tokenGroup: 'vip', modelAllowlist: JSON.stringify(['gpt-4o']), enabled: true },
      { id: 3, accountId: 1, name: 'broken-allowlist', token: 'sk-broken', tokenGroup: 'default', modelAllowlist: 'not-json', enabled: true },
    ]).run();

    await db.insert(schema.accountGroupModels).values([
      { accountId: 1, siteId: 1, groupValue: 'default', models: JSON.stringify(['claude-3', 'gpt-4o']), modelCount: 2, source: 'pricing', status: 'ready', fetchedAt: '2026-01-02T00:00:00.000Z' },
      { accountId: 1, siteId: 1, groupValue: 'vip', models: JSON.stringify(['gemini-pro', 'gpt-4o']), modelCount: 2, source: 'pricing', status: 'ready', fetchedAt: '2026-01-02T00:00:00.000Z' },
    ]).run();
    requestRefreshAccounts.length = 0;
  });

  async function getModels(tokenId: number, query = ''): Promise<ModelPageBody> {
    const response = await app.inject({
      method: 'GET',
      url: '/api/account-tokens/' + tokenId + '/models' + (query ? '?' + query : ''),
    });
    expect(response.statusCode).toBe(200);
    return response.json() as ModelPageBody;
  }

  it('lists the models of the token group in a stable order', async () => {
    const body = await getModels(1);
    expect(body.tokenId).toBe(1);
    expect(body.tokenName).toBe('default-token');
    expect(body.tokenGroup).toBe('default');
    expect(body.groupRatio).toBe(1);
    expect(body.stale).toBe(false);
    expect(body.allowlistInvalid).toBe(false);
    expect(body.items).toEqual(['claude-3', 'gpt-4o']);
    expect(body.total).toBe(2);
    expect(body.page).toBe(1);
    expect(body.pageSize).toBe(20);
    expect(body.hasMore).toBe(false);
  });

  it('applies the model allowlist and reports vip ratio', async () => {
    const body = await getModels(2);
    expect(body.tokenGroup).toBe('vip');
    expect(body.groupRatio).toBe(0.8);
    expect(body.items).toEqual(['gpt-4o']);
    expect(body.total).toBe(1);
  });

  it('reports an invalid allowlist as no available models', async () => {
    const body = await getModels(3);
    expect(body.allowlistInvalid).toBe(true);
    expect(body.items).toEqual([]);
    expect(body.total).toBe(0);
  });

  it('filters by q and clamps paging', async () => {
    const filtered = await getModels(1, 'q=' + encodeURIComponent('GPT'));
    expect(filtered.items).toEqual(['gpt-4o']);
    expect(filtered.total).toBe(1);

    const paged = await getModels(1, 'pageSize=10&page=2');
    expect(paged.page).toBe(1);
    expect(paged.items).toEqual(['claude-3', 'gpt-4o']);
    expect((await getModels(1, 'pageSize=37')).pageSize).toBe(20);
  });

  it('returns 404 for unknown or invalid token ids', async () => {
    const missing = await app.inject({ method: 'GET', url: '/api/account-tokens/999/models' });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ success: false, message: 'Token not found' });
    const invalid = await app.inject({ method: 'GET', url: '/api/account-tokens/abc/models' });
    expect(invalid.statusCode).toBe(404);
  });

  it('reports pending and schedules a refresh when the group has no persisted snapshot', async () => {
    await db.delete(schema.accountGroupModels).run();

    const body = await getModels(1);
    expect(body.items).toEqual([]);
    expect(body.modelStatus).toBe('pending');
    expect(requestRefreshAccounts.some((accountIds) => accountIds.includes(1))).toBe(true);
  });

  it('reports unavailable when the persisted refresh failed', async () => {
    await db.delete(schema.accountGroupModels).run();
    await db.insert(schema.accountGroupModels).values({
      accountId: 1, siteId: 1, groupValue: 'default', models: '[]', modelCount: 0,
      source: 'pricing', status: 'failed', errorMessage: 'HTTP 401', fetchedAt: '2026-01-02T00:00:00.000Z',
    }).run();

    const body = await getModels(1);
    expect(body.items).toEqual([]);
    expect(body.modelStatus).toBe('unavailable');
    expect(requestRefreshAccounts.some((accountIds) => accountIds.includes(1))).toBe(false);
  });
});
