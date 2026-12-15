import { createRouteApp, migrateTestDb } from '../../test-fixtures/tempDb.js';
import type { FastifyInstance } from 'fastify';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountTokenGroupPagePayload as GroupPageBody } from '../../shared/accountTokenGroups.js';

type DbModule = typeof import('../../db/index.js');

vi.mock('../../services/accountGroupModelService.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../services/accountGroupModelService.js')>();
  return {
    ...original,
    listAccountGroupModelRecords: vi.fn(original.listAccountGroupModelRecords),
    requestAccountGroupModelRefresh: vi.fn(),
  };
});

function storedGroups(groups: Array<{ value: string; name?: string; rateMultiplier?: number }>): string {
  return JSON.stringify({
    accountTokenGroups: {
      updatedAt: Date.now(),
      groups,
    },
  });
}

describe('account token group page endpoint', { timeout: 20_000 }, () => {
  let app: FastifyInstance;
  let db: DbModule['db'];
  let schema: DbModule['schema'];
  let catalog: typeof import('../../services/accountTokenGroupCatalogService.js');

  beforeAll(async () => {
    ({ db, schema } = await migrateTestDb());
    catalog = await import('../../services/accountTokenGroupCatalogService.js');
    const routesModule = await import('./accountTokenGroups.js');
    app = await createRouteApp(routesModule.accountTokenGroupsRoutes);
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    await db.delete(schema.accountTokens).run();
    await db.delete(schema.accountTokenGroups).run();
    await db.delete(schema.accountGroupModels).run();
    await db.delete(schema.accounts).run();
    await db.delete(schema.sites).run();
  });

  /**
   * 分组页的行只来自分组目录（I1）。这里模拟一次上游快照落库，
   * extraConfig 快照仍由账号写入路径维护，但页面不再从它凭空造行。
   */
  async function seedCatalog(
    accountId: number,
    siteId: number,
    groups: Array<{ value: string; name?: string; rateMultiplier?: number }>,
  ) {
    await catalog.syncAccountTokenGroupCatalog({ accountId, siteId, groups });
  }

  async function seedSite(name = 'Group Site') {
    return db.insert(schema.sites).values({
      name,
      url: `https://${name.replace(/\s+/g, '-').toLowerCase()}.example.com`,
      platform: 'sub2api',
    }).returning().get();
  }

  it('resolves a group by id within its account before paginating same-name groups', async () => {
    const site = await seedSite();
    const groups = [{ value: 'shared', name: 'Shared' }];
    const owners = await Promise.all(['owner-a', 'owner-b'].map((username) => db.insert(schema.accounts).values({
      siteId: site.id, username, accessToken: 'test-only', extraConfig: storedGroups(groups),
    }).returning().get()));
    for (const owner of owners) await seedCatalog(owner.id, site.id, groups);
    const url = '/api/account-token-groups/page';
    const page = (await app.inject({ method: 'GET', url })).json() as GroupPageBody;
    const selected = page.items.find((row) => row.accountId === owners[1].id)!;
    expect(selected.groupId).toBeGreaterThan(0);
    const target = `${url}?page=99&groupId=${selected.groupId}`;
    const match = (await app.inject({ method: 'GET', url: target })).json() as GroupPageBody;
    expect(match.total).toBe(1);
    expect(match.items.map((row) => row.accountId)).toEqual([owners[1].id]);
    const mismatch = await app.inject({ method: 'GET', url: `${target}&accountId=${owners[0].id}` });
    expect(mismatch.json().total).toBe(0);
  });

  it('flattens one row per account and group without aggregating equal group names', async () => {
    const site = await seedSite();
    const first = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'alpha',
      accessToken: 'alpha-token',
      credentialMode: 'session',
      status: 'active',
      extraConfig: storedGroups([
        { value: 'vip', name: 'VIP', rateMultiplier: 1.5 },
        { value: 'default', name: '默认', rateMultiplier: 1 },
      ]),
    }).returning().get();
    const second = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'beta',
      accessToken: 'beta-token',
      credentialMode: 'session',
      status: 'active',
      extraConfig: storedGroups([{ value: 'vip', name: 'VIP', rateMultiplier: 2 }]),
    }).returning().get();

    await seedCatalog(first.id, site.id, [
      { value: 'vip', name: 'VIP', rateMultiplier: 1.5 },
      { value: 'default', name: '默认', rateMultiplier: 1 },
    ]);
    await seedCatalog(second.id, site.id, [{ value: 'vip', name: 'VIP', rateMultiplier: 2 }]);

    const response = await app.inject({ method: 'GET', url: '/api/account-token-groups/page?pageSize=50' });
    expect(response.statusCode).toBe(200);
    const body = response.json() as GroupPageBody;
    expect(body.total).toBe(3);
    const vipRows = body.items.filter((row) => row.group === 'vip');
    expect(vipRows).toHaveLength(2);
    expect(vipRows.map((row) => row.accountId).sort()).toEqual([first.id, second.id].sort());
    expect(vipRows.map((row) => row.rateMultiplier).sort()).toEqual([1.5, 2]);
    expect(vipRows.every((row) => row.status === 'ready')).toBe(true);
  });

  it('excludes API key connections and lists no rows for accounts without a catalog', async () => {
    const site = await seedSite();
    await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'proxy-only',
      accessToken: '',
      apiToken: 'sk-proxy',
      credentialMode: 'apikey',
      status: 'active',
      extraConfig: storedGroups([{ value: 'vip' }]),
    }).returning().get();
    const pending = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'pending',
      accessToken: 'pending-token',
      credentialMode: 'session',
      status: 'active',
    }).returning().get();

    const response = await app.inject({ method: 'GET', url: '/api/account-token-groups/page' });
    const body = response.json() as GroupPageBody;
    // 没有目录行的账号不再凭空造一行（I1）：分组页只反映账号上游真实返回的分组。
    expect(body.total).toBe(0);
    expect(body.stats.catalogGroupCount).toBe(0);
    expect(pending.id).toBeGreaterThan(0);
  });

  it('sorts by multiplier, searches by account or group, and clamps pages', async () => {
    const site = await seedSite();
    for (const [username, multiplier] of [['cheap', 0.8], ['pricey', 3]] as const) {
      const account = await db.insert(schema.accounts).values({
        siteId: site.id,
        username,
        accessToken: `${username}-token`,
        credentialMode: 'session',
        status: 'active',
        extraConfig: storedGroups([{ value: `${username}-group`, name: username.toUpperCase(), rateMultiplier: multiplier }]),
      }).returning().get();
      await seedCatalog(account.id, site.id, [
        { value: `${username}-group`, name: username.toUpperCase(), rateMultiplier: multiplier },
      ]);
    }

    const sorted = await app.inject({ method: 'GET', url: '/api/account-token-groups/page?sort=rateMultiplier&order=desc' });
    const sortedBody = sorted.json() as GroupPageBody;
    expect(sortedBody.items.map((row) => row.rateMultiplier)).toEqual([3, 0.8]);

    const searched = await app.inject({ method: 'GET', url: '/api/account-token-groups/page?q=pricey' });
    expect((searched.json() as GroupPageBody).total).toBe(1);

    const clamped = await app.inject({ method: 'GET', url: '/api/account-token-groups/page?page=99&pageSize=7' });
    const clampedBody = clamped.json() as GroupPageBody;
    expect(clampedBody.pageSize).toBe(20);
    expect(clampedBody.page).toBe(1);
  });

  it('queues only distinct pending accounts from the filtered, sorted and clamped page', async () => {
    const { listAccountGroupModelRecords, requestAccountGroupModelRefresh } = await import('../../services/accountGroupModelService.js');
    const site = await seedSite();
    const outside = await seedSite('Other Site');
    const account = (username: string, groups: string[], siteId = site.id) => ({
      siteId, username,
      accessToken: 'session', credentialMode: 'session',
      extraConfig: groups.length ? storedGroups(groups.map((value) => ({ value }))) : null,
    });
    const [first, second, missing, hidden, other] = await db.insert(schema.accounts).values([
      account('visible-z', Array.from({ length: 10 }, (_, index) => `group-${index}`)),
      account('visible-b', ['one', 'two']),
      account('visible-a', []),
      account('hidden', ['hidden-group']),
      account('visible-other', ['outside'], outside.id),
      { ...account('visible-api', ['proxy']), credentialMode: 'apikey' },
    ]).returning().all();

    await seedCatalog(first.id, site.id, Array.from({ length: 10 }, (_, index) => ({ value: `group-${index}` })));
    await seedCatalog(second.id, site.id, [{ value: 'one' }, { value: 'two' }]);
    await seedCatalog(hidden.id, site.id, [{ value: 'hidden-group' }]);
    await seedCatalog(other.id, outside.id, [{ value: 'outside' }]);

    const response = await app.inject({
      method: 'GET',
      url: `/api/account-token-groups/page?siteId=${site.id}&q=visible&sort=account&order=desc&pageSize=10&page=99`,
    });
    const body = response.json<GroupPageBody>();
    // 13 → 12：没有目录行的账号不再补一行占位，页面上只剩真实存在的分组。
    expect(body).toMatchObject({
      total: 12, page: 2, hasMore: false,
      // stats 统计全量目录行（未过滤前）：first 10 + second 2 + hidden 1。
      stats: { eligibleAccountCount: 3, groupRowCount: 13, catalogGroupCount: 13, pendingAccountCount: 3, failedAccountCount: 0 },
    });
    expect(body.items.map((row) => row.accountId)).toEqual([second.id, second.id]);
    expect(requestAccountGroupModelRefresh).toHaveBeenCalledExactlyOnceWith([second.id]);
    expect(listAccountGroupModelRecords).toHaveBeenCalledExactlyOnceWith(
      expect.arrayContaining([first.id, second.id, hidden.id]),
    );
    // 该站点的 4 个可拉取账号全部参与记录查询（含没有目录行的两个）。
    expect(vi.mocked(listAccountGroupModelRecords).mock.calls[0][0]).toHaveLength(4);
    expect(other.id).toBeGreaterThan(0);
    expect(missing.id).toBeGreaterThan(0);
  });

  it('does not queue off-screen pending groups for status, model or empty results', async () => {
    const { requestAccountGroupModelRefresh } = await import('../../services/accountGroupModelService.js');
    const site = await seedSite();
    const [ready, pendingRow] = await db.insert(schema.accounts).values([
      { siteId: site.id, username: 'cached', accessToken: 'session', extraConfig: storedGroups([{ value: 'vip' }]) },
      { siteId: site.id, username: 'pending', accessToken: 'session', extraConfig: storedGroups([{ value: 'basic' }]) },
      { siteId: site.id, username: 'empty', accessToken: 'session' },
    ]).returning().all();
    await seedCatalog(ready.id, site.id, [{ value: 'vip' }]);
    await seedCatalog(pendingRow.id, site.id, [{ value: 'basic' }]);
    await db.insert(schema.accountGroupModels).values({
      accountId: ready.id, siteId: site.id, groupValue: 'vip', models: JSON.stringify(['gpt-4o']),
      modelCount: 1, source: 'pricing', status: 'ready',
    }).run();
    // 目录里没有 missing/retired 行，status=missing 天然为 0；模型名仍按落库清单命中。
    for (const [query, total] of [['status=missing', 0], ['model=gpt', 1], ['q=absent', 0]] as const) {
      const response = await app.inject({ method: 'GET', url: `/api/account-token-groups/page?${query}` });
      expect(response.json<GroupPageBody>().total).toBe(total);
    }
    expect(requestAccountGroupModelRefresh).not.toHaveBeenCalled();
  });

  it('filters by model names through the dedicated model param', async () => {
    const site = await seedSite();
    const account = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'model-user',
      accessToken: '{{SECRET_7nlbkzvk}}',
      credentialMode: 'session',
      status: 'active',
      extraConfig: storedGroups([
        { value: 'vip', name: 'VIP', rateMultiplier: 1.5 },
        { value: 'default', name: '默认', rateMultiplier: 1 },
      ]),
    }).returning().get();
    await seedCatalog(account.id, site.id, [
      { value: 'vip', name: 'VIP', rateMultiplier: 1.5 },
      { value: 'default', name: '默认', rateMultiplier: 1 },
    ]);
    await db.insert(schema.accountGroupModels).values([
      { accountId: account.id, siteId: site.id, groupValue: 'vip', models: JSON.stringify(['claude-3', 'gpt-4o']), modelCount: 2, source: 'pricing', status: 'ready' },
      { accountId: account.id, siteId: site.id, groupValue: 'default', models: JSON.stringify(['gemini-pro']), modelCount: 1, source: 'pricing', status: 'ready' },
    ]).run();

    const byModel = await app.inject({ method: 'GET', url: '/api/account-token-groups/page?model=gpt' });
    const byModelBody = byModel.json() as GroupPageBody;
    expect(byModelBody.total).toBe(1);
    expect(byModelBody.items[0].group).toBe('vip');

    // 模型名不再混进 q：关键词只看账号/站点/分组/描述。
    const keywordOnly = await app.inject({ method: 'GET', url: '/api/account-token-groups/page?q=gpt' });
    expect((keywordOnly.json() as GroupPageBody).total).toBe(0);

    const combined = await app.inject({ method: 'GET', url: '/api/account-token-groups/page?q=model-user&model=gemini' });
    const combinedBody = combined.json() as GroupPageBody;
    expect(combinedBody.items.map((row) => row.group)).toEqual(['default']);
  });
});
