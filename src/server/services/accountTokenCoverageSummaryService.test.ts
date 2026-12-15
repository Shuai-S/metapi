import { createRouteApp, migrateTestDb } from '../test-fixtures/tempDb.js';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

type AnyRow = Record<string, any>;

describe('accountTokenCoverageSummaryService', { timeout: 30_000 }, () => {
  let db: any;
  let schema: any;
  let service: typeof import('./accountTokenCoverageSummaryService.js');

  beforeAll(async () => {
    ({ db, schema } = await migrateTestDb());
    service = await import('./accountTokenCoverageSummaryService.js');
  });

  beforeEach(async () => {
    await db.delete(schema.accountTokens).run();
    await db.delete(schema.accountTokenGroups).run();
    await db.delete(schema.accounts).run();
    await db.delete(schema.sites).run();
  });

  async function insertSite(patch: AnyRow = {}): Promise<AnyRow> {
    return db.insert(schema.sites).values({
      name: 'up',
      url: 'https://up.example',
      platform: 'sub2api',
      status: 'active',
      ...patch,
    }).returning().get();
  }

  async function insertAccount(siteId: number, patch: AnyRow = {}): Promise<AnyRow> {
    return db.insert(schema.accounts).values({
      siteId,
      username: 'alice',
      accessToken: 'access-token-alice',
      credentialMode: 'session',
      status: 'active',
      ...patch,
    }).returning().get();
  }

  async function insertCatalogRow(accountId: number, siteId: number, groupValue: string, patch: AnyRow = {}): Promise<AnyRow> {
    return db.insert(schema.accountTokenGroups).values({
      accountId,
      siteId,
      groupValue,
      name: patch.name ?? groupValue.toUpperCase(),
      status: 'active',
      ...patch,
    }).returning().get();
  }

  async function bindToken(accountId: number, catalogRowId: number, patch: AnyRow = {}): Promise<void> {
    await db.insert(schema.accountTokens).values({
      accountId,
      name: 'bound',
      token: 'sk-bound',
      tokenGroup: 'bound',
      groupRefId: catalogRowId,
      bindingStatus: 'bound',
      valueStatus: 'ready',
      source: 'sync',
      ...patch,
    }).run();
  }

  it('splits active catalog rows into covered / eligible / account / site buckets', async () => {
    const upSite = await insertSite();
    const downSite = await insertSite({
      name: 'down',
      url: 'https://down.example',
      platform: 'new-api',
      status: 'disabled',
    });

    const activeAccount = await insertAccount(upSite.id);
    const expiredAccount = await insertAccount(upSite.id, { username: 'bob', status: 'expired' });
    const disabledAccount = await insertAccount(upSite.id, { username: 'carol', status: 'disabled' });
    const orphanSiteAccount = await insertAccount(downSite.id, { username: 'dave' });

    // 5 条 active 目录行：已覆盖 / 可补 / 账号过期 / 账号禁用 / 站点禁用。
    const coveredRow = await insertCatalogRow(activeAccount.id, upSite.id, 'free');
    await insertCatalogRow(activeAccount.id, upSite.id, 'vip');
    await insertCatalogRow(expiredAccount.id, upSite.id, 'svip');
    await insertCatalogRow(disabledAccount.id, upSite.id, 'pro');
    await insertCatalogRow(orphanSiteAccount.id, downSite.id, 'team');
    // 掩码令牌也算覆盖：valueStatus='masked_pending' 且 enabled=false 仍计入 covered。
    await bindToken(activeAccount.id, coveredRow.id, {
      token: 'sk-****free',
      tokenGroup: 'free',
      valueStatus: 'masked_pending',
      enabled: false,
    });

    const summary = await service.summarizeAccountTokenCoverage();

    expect(summary.activeGroups).toBe(5);
    expect(summary.covered).toBe(1);
    expect(summary.gaps).toBe(4);
    expect(summary.eligibleGaps).toBe(1);
    expect(summary.accountExpired).toBe(1);
    expect(summary.accountDisabled).toBe(1);
    expect(summary.siteDisabled).toBe(1);
    expect(summary.missingCredential).toBe(0);
    expect(
      summary.eligibleGaps
      + summary.accountExpired
      + summary.accountDisabled
      + summary.siteDisabled
      + summary.missingCredential,
    ).toBe(summary.gaps);

    // 按 eligibleGaps 降序：sub2api 有 1 条可补，排在 new-api 前。
    expect(summary.byPlatform).toEqual([
      { platform: 'sub2api', activeGroups: 4, covered: 1, eligibleGaps: 1 },
      { platform: 'new-api', activeGroups: 1, covered: 0, eligibleGaps: 0 },
    ]);
  });

  it('keeps covered ahead of account status and buckets credential edges as missingCredential', async () => {
    const site = await insertSite({ platform: 'one-api' });
    const downSite = await insertSite({
      name: 'down',
      url: 'https://down-2.example',
      platform: 'new-api',
      status: 'disabled',
    });

    const apikeyAccount = await insertAccount(site.id, { username: 'apikey', credentialMode: 'apikey', accessToken: '' });
    const emptyTokenAccount = await insertAccount(site.id, { username: 'empty', credentialMode: 'session', accessToken: '' });
    const bannedAccount = await insertAccount(site.id, { username: 'banned', status: 'banned' });
    const healthyAccount = await insertAccount(site.id, { username: 'healthy' });
    const expiredAccount = await insertAccount(site.id, { username: 'expired', status: 'expired' });
    const downSiteAccount = await insertAccount(downSite.id, { username: 'down' });

    await insertCatalogRow(apikeyAccount.id, site.id, 'apikey-group');
    await insertCatalogRow(emptyTokenAccount.id, site.id, 'empty-group');
    await insertCatalogRow(bannedAccount.id, site.id, 'banned-group');
    await insertCatalogRow(healthyAccount.id, site.id, 'healthy-group');
    const expiredCoveredRow = await insertCatalogRow(expiredAccount.id, site.id, 'expired-covered');
    const downSiteRow = await insertCatalogRow(downSiteAccount.id, downSite.id, 'down-covered');
    await bindToken(expiredAccount.id, expiredCoveredRow.id);
    await bindToken(downSiteAccount.id, downSiteRow.id);

    const summary = await service.summarizeAccountTokenCoverage();

    expect(summary.activeGroups).toBe(6);
    // 过期账号的已绑定行算 covered（covered 先于账号状态），禁用站点上的已绑定行算 siteDisabled（站点最先）。
    expect(summary.covered).toBe(1);
    expect(summary.gaps).toBe(5);
    expect(summary.eligibleGaps).toBe(1);
    expect(summary.accountExpired).toBe(0);
    expect(summary.accountDisabled).toBe(1);
    expect(summary.siteDisabled).toBe(1);
    expect(summary.missingCredential).toBe(2);
    expect(
      summary.eligibleGaps
      + summary.accountExpired
      + summary.accountDisabled
      + summary.siteDisabled
      + summary.missingCredential,
    ).toBe(summary.gaps);

    expect(summary.byPlatform).toEqual([
      { platform: 'one-api', activeGroups: 5, covered: 1, eligibleGaps: 1 },
      { platform: 'new-api', activeGroups: 1, covered: 0, eligibleGaps: 0 },
    ]);
  });

  it('serves the same summary through the GET route with no-store', async () => {
    const site = await insertSite();
    const account = await insertAccount(site.id);
    await insertCatalogRow(account.id, site.id, 'vip');
    const { accountTokenGroupsRoutes } = await import('../routes/api/accountTokenGroups.js');
    const app = await createRouteApp(accountTokenGroupsRoutes);

    const response = await app.inject({ method: 'GET', url: '/api/account-token-groups/coverage' });

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const payload = response.json();
    expect(payload.success).toBe(true);
    expect(payload.activeGroups).toBe(1);
    expect(payload.covered).toBe(0);
    expect(payload.gaps).toBe(1);
    expect(payload.eligibleGaps).toBe(1);
    expect(payload.byPlatform).toEqual([
      { platform: 'sub2api', activeGroups: 1, covered: 0, eligibleGaps: 1 },
    ]);
  });
});
