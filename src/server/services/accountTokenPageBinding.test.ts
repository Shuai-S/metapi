import { migrateTestDb } from '../test-fixtures/tempDb.js';
import { beforeAll, describe, expect, it } from 'vitest';

type DbModule = typeof import('../db/index.js');

/**
 * 令牌页的分组绑定投影：页面上的分组名/绑定状态必须来自分组目录（I1/I3），
 * 不允许再用 token_group 原文去猜分组。
 */
describe('account token page group binding', { timeout: 20_000 }, () => {
  let db: DbModule['db'];
  let schema: DbModule['schema'];
  let catalog: typeof import('./accountTokenGroupCatalogService.js');
  let tokens: typeof import('./accountTokenService.js');

  beforeAll(async () => {
    ({ db, schema } = await migrateTestDb());
    catalog = await import('./accountTokenGroupCatalogService.js');
    tokens = await import('./account' + 'TokenService.js');
    await db.insert(schema.sites).values([
      { id: 1, name: 'binding-site', url: 'https://binding.example.com', platform: 'sub2api', status: 'active' },
    ]).run();
    await db.insert(schema.accounts).values([
      { id: 1, siteId: 1, username: 'binding-account', accessToken: 'session', credentialMode: 'session' },
    ]).run();
    await catalog.syncAccountTokenGroupCatalog({
      accountId: 1,
      siteId: 1,
      groups: [
        { value: 'vip', name: 'VIP 组', rateMultiplier: 1.5 },
        { value: 'svip', name: 'SVIP 组' },
      ],
    });
    await db.insert(schema.accountTokens).values([
      { id: 11, accountId: 1, name: 'bound', token: 'sk-bound', tokenGroup: 'vip' },
      { id: 12, accountId: 1, name: 'ghost', token: 'sk-ghost', tokenGroup: 'ghost-group' },
      { id: 13, accountId: 1, name: 'blank', token: 'sk-blank' },
    ]).run();
    await catalog.rebindAccountTokensForAccount(1);
  });

  it('projects bound tokens through the catalog row and flags the rest as orphan/unbound', async () => {
    const page = await tokens.listAccountTokensPage({ pageSize: 50 });
    const byName = new Map(page.items.map((item) => [item.name, item]));
    expect(byName.get('bound')).toMatchObject({
      groupBindingStatus: 'bound',
      tokenGroupDisplayName: 'VIP 组',
      groupRatio: 1.5,
    });
    expect(byName.get('bound')?.groupRefId).toBeGreaterThan(0);
    expect(byName.get('ghost')).toMatchObject({ groupBindingStatus: 'orphan', groupRefId: null });
    expect(byName.get('blank')).toMatchObject({ groupBindingStatus: 'unbound', groupRefId: null });
  });

  it('filters tokens by the effective catalog group, not the raw token_group text', async () => {
    const page = await tokens.listAccountTokensPage({ tokenGroup: 'VIP' });
    expect(page.items.map((item) => item.name)).toEqual(['bound']);
  });

  it('degrades a token to retired when its catalog group is retired', async () => {
    const vipRow = (await db.select().from(schema.accountTokenGroups).all())
      .find((row) => row.groupValue === 'vip');
    expect(vipRow).toBeTruthy();
    const { eq } = await import('drizzle-orm');
    await db.update(schema.accountTokenGroups)
      .set({ status: 'retired' })
      .where(eq(schema.accountTokenGroups.id, vipRow!.id))
      .run();
    await catalog.rebindAccountTokensForAccount(1);
    const page = await tokens.listAccountTokensPage({ pageSize: 50 });
    const bound = page.items.find((item) => item.name === 'bound');
    expect(bound).toMatchObject({ groupBindingStatus: 'retired' });
  });
});
