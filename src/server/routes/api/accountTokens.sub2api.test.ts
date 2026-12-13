import { createRouteApp, migrateTestDb } from '../../test-fixtures/tempDb.js';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type DbModule = typeof import('../../db/index.js');

type PageItem = { id: number; modelCount: number; modelsPreview: string[]; modelStatus: 'ready' | 'pending' | 'unavailable' };
type PageBody = { items: PageItem[]; total: number };

describe('account token page on platforms without a pricing endpoint', () => {
  let app: FastifyInstance;
  let db: DbModule['db'];
  let schema: DbModule['schema'];
  const fetchMock = vi.fn();

  beforeAll(async () => {
    const dbModule = await migrateTestDb();
    const routesModule = await import('./accountTokens.js');
    db = dbModule.db;
    schema = dbModule.schema;
    app = await createRouteApp(routesModule.accountTokensRoutes);
  });

  beforeEach(async () => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);

    await db.delete(schema.accountTokens).run();
    await db.delete(schema.accountGroupModels).run();
    await db.delete(schema.accounts).run();
    await db.delete(schema.sites).run();
    await db.insert(schema.sites).values([
      { id: 1, name: 'Sub Site', url: 'https://sub.example.com', platform: 'sub2api', status: 'active' },
    ]).run();
    await db.insert(schema.accounts).values([
      { id: 1, siteId: 1, username: 'sub-user', accessToken: 'sub-session', credentialMode: 'session', status: 'active' },
    ]).run();
    await db.insert(schema.accountTokens).values([
      { id: 1, accountId: 1, name: 'sub-token', token: 'sk-sub', tokenGroup: '51', enabled: true },
    ]).run();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function getPage(): Promise<PageBody> {
    const response = await app.inject({ method: 'GET', url: '/api/account-tokens/page' });
    expect(response.statusCode).toBe(200);
    return response.json() as PageBody;
  }

  it('serves probed models persisted by the background refresh for sub2api groups', async () => {
    await db.insert(schema.accountGroupModels).values({
      accountId: 1, siteId: 1, groupValue: '51',
      models: JSON.stringify(['codex-auto-review', 'gpt-5']), modelCount: 2,
      source: 'probe', status: 'ready', fetchedAt: '2026-01-02T00:00:00.000Z',
    }).run();

    const body = await getPage();
    expect(body.items[0]?.modelCount).toBe(2);
    expect(body.items[0]?.modelsPreview).toEqual(['codex-auto-review', 'gpt-5']);
    expect(body.items[0]?.modelStatus).toBe('ready');
    // 请求链路只读库，绝不在页面请求里探测上游。
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps the count at zero when the persisted probe was refused', async () => {
    await db.insert(schema.accountGroupModels).values({
      accountId: 1, siteId: 1, groupValue: '51', models: '[]', modelCount: 0,
      source: 'probe', status: 'failed', errorMessage: 'GROUP_NOT_ALLOWED', fetchedAt: '2026-01-02T00:00:00.000Z',
    }).run();

    const body = await getPage();
    expect(body.items[0]?.modelCount).toBe(0);
    expect(body.items[0]?.modelsPreview).toEqual([]);
    expect(body.items[0]?.modelStatus).toBe('unavailable');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
