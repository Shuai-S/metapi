import { createRouteApp, migrateTestDb } from '../../test-fixtures/tempDb.js';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type DbModule = typeof import('../../db/index.js');

const fetchMock = vi.fn();

type PageItem = { id: number; modelCount: number; modelsPreview: string[] };
type PageBody = { items: PageItem[]; total: number };

describe('account token page on platforms without a pricing endpoint', () => {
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
    const { clearTokenModelProbeCache } = await import('../../services/accountTokenModelProbeService.js');
    clearTokenModelProbeCache();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);

    await db.delete(schema.accountTokens).run();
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

  it('falls back to probing the token key when pricing is unavailable', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).endsWith('/api/pricing')) return { ok: false, status: 404, json: async () => ({}) } as Response;
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [{ id: 'codex-auto-review' }, { id: 'gpt-5' }] }),
      } as Response;
    });

    const body = await getPage();
    expect(body.items[0]?.modelCount).toBe(2);
    expect(body.items[0]?.modelsPreview).toEqual(['codex-auto-review', 'gpt-5']);
    expect(fetchMock.mock.calls.some(([url]) => String(url) === 'https://sub.example.com/v1/models')).toBe(true);
  });

  it('keeps the count at zero when the probe is refused', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).endsWith('/api/pricing')) return { ok: false, status: 404, json: async () => ({}) } as Response;
      return { ok: false, status: 403, json: async () => ({ code: 'GROUP_NOT_ALLOWED' }) } as Response;
    });

    const body = await getPage();
    expect(body.items[0]?.modelCount).toBe(0);
    expect(body.items[0]?.modelsPreview).toEqual([]);
  });
});