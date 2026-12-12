import { createRouteApp, migrateTestDb } from '../../test-fixtures/tempDb.js';
import { resetSnapshots } from '../../test-fixtures/resetSnapshots.js';
import type { FastifyInstance } from 'fastify';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

type DbModule = typeof import('../../db/index.js');

type PageBody = {
  items: Array<{
    id: number;
    username: string | null;
    credentialMode: string;
    balance: number | null;
    isPinned: boolean | null;
    balanceStatus: string;
    modelProbe: { state: string; reason: string };
  }>;
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
};

describe('accounts page endpoint', { timeout: 20_000 }, () => {
  let app: FastifyInstance;
  let db: DbModule['db'];
  let schema: DbModule['schema'];

  beforeAll(async () => {
    ({ db, schema } = await migrateTestDb());
    const routesModule = await import('./accounts.js');
    app = await createRouteApp(routesModule.accountsRoutes);
  });

  beforeEach(async () => {
    await resetSnapshots();
    await db.delete(schema.proxyLogs).run();
    await db.delete(schema.checkinLogs).run();
    await db.delete(schema.routeChannels).run();
    await db.delete(schema.tokenRoutes).run();
    await db.delete(schema.tokenModelAvailability).run();
    await db.delete(schema.modelAvailability).run();
    await db.delete(schema.accountTokens).run();
    await db.delete(schema.accounts).run();
    await db.delete(schema.sites).run();
  });

  async function seedAccounts(count: number) {
    const site = await db.insert(schema.sites).values({
      name: 'Page Site',
      url: 'https://page.example.com',
      platform: 'new-api',
    }).returning().get();
    const rows = [];
    for (let index = 0; index < count; index += 1) {
      rows.push(await db.insert(schema.accounts).values({
        siteId: site.id,
        username: `user-${String(index).padStart(2, '0')}`,
        accessToken: `session-${index}`,
        credentialMode: 'session',
        balance: index,
        status: 'active',
      }).returning().get());
    }
    return { site, rows };
  }

  it('paginates with the fixed page sizes and reports hasMore', async () => {
    const { site } = await seedAccounts(12);
    await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'key-only',
      accessToken: '',
      apiToken: 'sk-key-only',
      credentialMode: 'apikey',
      status: 'active',
    }).returning().get();

    const first = await app.inject({ method: 'GET', url: '/api/accounts/page?pageSize=10&sort=name' });
    expect(first.statusCode).toBe(200);
    const firstBody = first.json() as PageBody;
    expect(firstBody.total).toBe(13);
    expect(firstBody.items).toHaveLength(10);
    expect(firstBody.pageSize).toBe(10);
    expect(firstBody.page).toBe(1);
    expect(firstBody.hasMore).toBe(true);

    const second = await app.inject({ method: 'GET', url: '/api/accounts/page?pageSize=10&page=2&sort=name' });
    const secondBody = second.json() as PageBody;
    expect(secondBody.items).toHaveLength(3);
    expect(secondBody.hasMore).toBe(false);
    const firstIds = firstBody.items.map((row) => row.id);
    expect(secondBody.items.every((row) => !firstIds.includes(row.id))).toBe(true);
  });

  it('clamps out-of-range pages to the last page and falls back to the default page size', async () => {
    await seedAccounts(3);
    const response = await app.inject({ method: 'GET', url: '/api/accounts/page?page=99&pageSize=7' });
    const body = response.json() as PageBody;
    expect(body.pageSize).toBe(20);
    expect(body.page).toBe(1);
    expect(body.items).toHaveLength(3);
  });

  it('filters by credential mode and keeps apikey rows in the merged list', async () => {
    const { site } = await seedAccounts(2);
    await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'only-key',
      accessToken: '',
      apiToken: 'sk-only-key',
      credentialMode: 'apikey',
      status: 'active',
    }).returning().get();

    const all = await app.inject({ method: 'GET', url: '/api/accounts/page' });
    expect((all.json() as PageBody).total).toBe(3);

    const apikey = await app.inject({ method: 'GET', url: '/api/accounts/page?credentialMode=apikey' });
    const apikeyBody = apikey.json() as PageBody;
    expect(apikeyBody.total).toBe(1);
    expect(apikeyBody.items[0]?.username).toBe('only-key');

    const session = await app.inject({ method: 'GET', url: '/api/accounts/page?credentialMode=session' });
    expect((session.json() as PageBody).total).toBe(2);
  });

  it('keeps pinned rows first even when sorting by balance', async () => {
    const { rows } = await seedAccounts(3);
    const pinned = rows[0]!;
    await db.update(schema.accounts)
      .set({ isPinned: true, balance: -5 })
      .where((await import('drizzle-orm')).eq(schema.accounts.id, pinned.id))
      .run();

    const response = await app.inject({ method: 'GET', url: '/api/accounts/page?sort=balance&order=desc' });
    const body = response.json() as PageBody;
    expect(body.items[0]?.id).toBe(pinned.id);
    expect(body.items[1]?.balance).toBe(2);
  });

  it('forwards connectivity and balanceStatus filters and sorts on the derived projection', async () => {
    await seedAccounts(3);

    // 没有余额刷新心跳 → 全部 unknown，连通性同理（无探测记录）。
    const unknownHealth = await app.inject({ method: 'GET', url: '/api/accounts/page?health=unknown' });
    expect((unknownHealth.json() as PageBody).total).toBe(3);
    const healthyHealth = await app.inject({ method: 'GET', url: '/api/accounts/page?health=healthy' });
    expect((healthyHealth.json() as PageBody).total).toBe(0);

    const unknownBalance = await app.inject({ method: 'GET', url: '/api/accounts/page?balanceStatus=unknown' });
    const unknownBalanceBody = unknownBalance.json() as PageBody;
    expect(unknownBalanceBody.total).toBe(3);
    expect(unknownBalanceBody.items[0]?.balanceStatus).toBe('unknown');
    expect(unknownBalanceBody.items[0]?.modelProbe.state).toBe('unknown');

    const insufficient = await app.inject({ method: 'GET', url: '/api/accounts/page?balanceStatus=insufficient' });
    expect((insufficient.json() as PageBody).total).toBe(0);

    const sorted = await app.inject({ method: 'GET', url: '/api/accounts/page?sort=connectivity&order=asc' });
    expect(sorted.statusCode).toBe(200);
    expect((sorted.json() as PageBody).total).toBe(3);
    const sortedBalance = await app.inject({ method: 'GET', url: '/api/accounts/page?sort=balanceStatus' });
    expect(sortedBalance.statusCode).toBe(200);

    // 'all' 与非法值都按不筛处理。
    const bogus = await app.inject({ method: 'GET', url: '/api/accounts/page?health=bogus&balanceStatus=all' });
    expect((bogus.json() as PageBody).total).toBe(3);
  });

  it('searches across account and site fields and hides disabled rows on request', async () => {
    const { site, rows } = await seedAccounts(2);
    await db.update(schema.accounts)
      .set({ status: 'disabled' })
      .where((await import('drizzle-orm')).eq(schema.accounts.id, rows[1]!.id))
      .run();

    const bySite = await app.inject({ method: 'GET', url: '/api/accounts/page?q=page%20site' });
    expect((bySite.json() as PageBody).total).toBe(2);

    const byName = await app.inject({ method: 'GET', url: '/api/accounts/page?q=user-01' });
    expect((byName.json() as PageBody).total).toBe(1);

    const visible = await app.inject({ method: 'GET', url: '/api/accounts/page?hideDisabled=1' });
    expect((visible.json() as PageBody).total).toBe(1);
    expect(site.name).toBe('Page Site');
  });
});
