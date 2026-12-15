import { migrateTestDb } from '../test-fixtures/tempDb.js';
import { eq } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

type AnyRow = Record<string, any>;

describe('accountTokenCoverageService', { timeout: 30_000 }, () => {
  let db: any;
  let schema: any;
  let config: AnyRow;
  let service: typeof import('./accountTokenCoverageService.js');
  let adapters: typeof import('./platforms/index.js');
  let upstreamTokens: AnyRow[];
  let createCalls: AnyRow[];
  let createBehavior: { mode: 'ok' | 'masked' | 'throw' | 'no-readback'; message?: string };
  const originalConfig: AnyRow = {};

  beforeAll(async () => {
    ({ db, schema } = await migrateTestDb());
    service = await import('./accountTokenCoverageService.js');
    adapters = await import('./platforms/index.js');
    config = (await import('../config.js')).config;
    for (const key of [
      'accountTokenProvisionEnabled',
      'accountTokenProvisionMaxPerAccount',
      'accountTokenProvisionMaxPerRound',
      'accountTokenProvisionCooldownMinutes',
    ]) {
      originalConfig[key] = config[key];
    }
  });

  beforeEach(async () => {
    config.accountTokenProvisionEnabled = true;
    config.accountTokenProvisionMaxPerAccount = 5;
    config.accountTokenProvisionMaxPerRound = 30;
    config.accountTokenProvisionCooldownMinutes = 30;
    service.resetAccountTokenCoverageStateForTests();
    upstreamTokens = [];
    createCalls = [];
    createBehavior = { mode: 'ok' };

    const adapter: any = adapters.getAdapter('sub2api');
    adapter.getApiTokens = async () => upstreamTokens.map((token) => ({ ...token }));
    adapter.createApiToken = async (_baseUrl: string, _accessToken: string, _userId: number | undefined, options: any) => {
      createCalls.push(options);
      if (createBehavior.mode === 'throw') throw new Error(createBehavior.message || 'upstream create failed');
      if (createBehavior.mode === 'no-readback') return { ok: true, upstreamId: '404' };
      const key = createBehavior.mode === 'masked' ? 'sk-****abcd' : `sk-provisioned-${createCalls.length}`;
      upstreamTokens.push({
        name: options.name,
        key,
        enabled: true,
        tokenGroup: options.group,
      });
      return { ok: true, upstreamId: `upstream-${createCalls.length}` };
    };

    await db.delete(schema.accountTokens).run();
    await db.delete(schema.accountTokenGroups).run();
    await db.delete(schema.accounts).run();
    await db.delete(schema.sites).run();
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(originalConfig)) config[key] = value;
    service.resetAccountTokenCoverageStateForTests();
  });

  async function insertSite(): Promise<number> {
    const site = await db.insert(schema.sites).values({
      name: 'up',
      url: 'https://up.example',
      platform: 'sub2api',
      status: 'active',
    }).returning().get();
    return site.id;
  }

  async function insertAccount(siteId: number, patch: AnyRow = {}): Promise<AnyRow> {
    return db.insert(schema.accounts).values({
      siteId,
      username: 'alice',
      accessToken: 'session-1',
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
      ...patch,
    }).returning().get();
  }

  it('plans gaps from active catalog groups and treats masked tokens as covered', async () => {
    const siteId = await insertSite();
    const active = await insertAccount(siteId);
    const expired = await insertAccount(siteId, { username: 'bob', status: 'expired' });
    const apiKeyAccount = await insertAccount(siteId, { username: 'carol', credentialMode: 'apikey', accessToken: '' });

    const freeRow = await insertCatalogRow(active.id, siteId, 'free');
    await insertCatalogRow(active.id, siteId, 'svip');
    await insertCatalogRow(active.id, siteId, 'vip');
    await insertCatalogRow(expired.id, siteId, 'vip');
    await insertCatalogRow(apiKeyAccount.id, siteId, 'vip');

    // 掩码令牌（masked_pending、disabled）已经覆盖该分组，不再补建。
    await db.insert(schema.accountTokens).values({
      accountId: active.id,
      name: 'free',
      token: 'sk-****free',
      tokenGroup: 'free',
      groupRefId: freeRow.id,
      bindingStatus: 'bound',
      valueStatus: 'masked_pending',
      source: 'sync',
      enabled: false,
    }).run();

    const plan = await service.planAccountTokenCoverage({ now: 1_700_000_000_000 });
    expect(plan.candidateAccounts).toBe(1);
    expect(plan.activeCatalogGroups).toBe(3);
    expect(plan.gaps.map((gap) => gap.groupValue)).toEqual(['svip', 'vip']);
    expect(plan.gaps.every((gap) => gap.reason === 'missing_token')).toBe(true);
    expect(plan.skipped.covered).toBe(1);
    expect(plan.planned).toHaveLength(2);
  });

  it('does not write anything on dry-run', async () => {
    const siteId = await insertSite();
    const account = await insertAccount(siteId);
    const row = await insertCatalogRow(account.id, siteId, 'vip');

    const outcome = await service.reconcileAccountTokenCoverage({ dryRun: true, now: 1_700_000_000_000 });
    expect(outcome.dryRun).toBe(true);
    expect(outcome.planned).toHaveLength(1);
    expect(outcome.planned[0].groupValue).toBe('vip');
    expect(outcome.created).toBe(0);
    expect(createCalls).toHaveLength(0);

    const catalogAfter = await db.select().from(schema.accountTokenGroups).where(eq(schema.accountTokenGroups.id, row.id)).get();
    expect(catalogAfter.provisionState).toBe('none');
    const tokenRows = await db.select().from(schema.accountTokens).all();
    expect(tokenRows).toHaveLength(0);
  });

  it('caps provisioning per account and per round', async () => {
    const siteId = await insertSite();
    const first = await insertAccount(siteId);
    const second = await insertAccount(siteId, { username: 'bob' });
    await insertCatalogRow(first.id, siteId, 'a');
    await insertCatalogRow(first.id, siteId, 'b');
    await insertCatalogRow(first.id, siteId, 'c');
    await insertCatalogRow(second.id, siteId, 'a');
    await insertCatalogRow(second.id, siteId, 'b');

    config.accountTokenProvisionMaxPerAccount = 1;
    const perAccountPlan = await service.planAccountTokenCoverage({ now: 1_700_000_000_000 });
    expect(perAccountPlan.planned).toHaveLength(2);
    expect(perAccountPlan.skipped.account_cap).toBe(3);

    config.accountTokenProvisionMaxPerAccount = 10;
    config.accountTokenProvisionMaxPerRound = 2;
    const perRoundPlan = await service.planAccountTokenCoverage({ now: 1_700_000_000_000 });
    expect(perRoundPlan.planned).toHaveLength(2);
    expect(perRoundPlan.skipped.round_cap).toBe(3);
  });

  it('plans with the enlarged budget: per-account cap then per-round cap', async () => {
    const siteId = await insertSite();
    // 单账号 6 个缺口：只补 5 个，多出的 1 个计入 account_cap。
    const busiest = await insertAccount(siteId, { username: 'busiest' });
    for (let index = 0; index < 6; index += 1) {
      await insertCatalogRow(busiest.id, siteId, `busy-${index}`);
    }
    // 其余 6 个账号各 5 个缺口：填满本轮 30 个预算后，最后一个账号整体被 round_cap 裁掉。
    for (let index = 0; index < 6; index += 1) {
      const account = await insertAccount(siteId, { username: `acct-${index}` });
      for (let group = 0; group < 5; group += 1) {
        await insertCatalogRow(account.id, siteId, `g${index}-${group}`);
      }
    }

    const plan = await service.planAccountTokenCoverage({ now: 1_700_000_000_000 });

    // 预算放大后的新口径：perAccount=5、perRound=30；budget 只剩这两个维度。
    expect(plan.budget).toEqual({ perAccount: 5, perRound: 30 });
    expect(plan.gaps).toHaveLength(6 + 6 * 5);
    expect(plan.planned).toHaveLength(30);
    expect(plan.skipped.round_cap).toBe(5);
    expect(plan.skipped.account_cap).toBe(1);
  });

  it('records a cooldown and bumps attempts after a failure', async () => {
    const siteId = await insertSite();
    const account = await insertAccount(siteId);
    const row = await insertCatalogRow(account.id, siteId, 'vip');
    createBehavior = { mode: 'throw', message: 'upstream says no' };

    const now = 1_700_000_000_000;
    const outcome = await service.reconcileAccountTokenCoverage({ now });
    expect(outcome.failed).toBe(1);
    expect(createCalls).toHaveLength(1);

    const afterFailure = await db.select().from(schema.accountTokenGroups).where(eq(schema.accountTokenGroups.id, row.id)).get();
    expect(afterFailure.provisionAttempts).toBe(1);
    expect(afterFailure.provisionError).toContain('upstream says no');
    expect(afterFailure.provisionState).toBe('none');
    const nextRetryAt = Date.parse(afterFailure.provisionNextRetryAt);
    expect(nextRetryAt - now).toBe(30 * 60_000);

    // 冷却期内不重试：只规划不执行。
    const retryPlan = await service.planAccountTokenCoverage({ now: now + 60_000 });
    expect(retryPlan.planned).toHaveLength(0);
    expect(retryPlan.skipped.cooldown).toBe(1);
    expect(createCalls).toHaveLength(1);

    // 连续失败到上限后停在 failed 等人工。
    await db.update(schema.accountTokenGroups)
      .set({ provisionAttempts: 5, provisionState: 'failed', provisionNextRetryAt: null })
      .where(eq(schema.accountTokenGroups.id, row.id))
      .run();
    const exhaustedPlan = await service.planAccountTokenCoverage({ now: now + 24 * 60 * 60_000 });
    expect(exhaustedPlan.planned).toHaveLength(0);
    expect(exhaustedPlan.skipped.failed).toBe(1);
  });

  it('skips a group whose created token is still present', async () => {
    const siteId = await insertSite();
    const account = await insertAccount(siteId);
    const row = await insertCatalogRow(account.id, siteId, 'vip');
    const token = await db.insert(schema.accountTokens).values({
      accountId: account.id,
      name: 'VIP',
      token: 'sk-existing',
      tokenGroup: 'vip',
      groupRefId: row.id,
      bindingStatus: 'bound',
    }).returning().get();

    // 有绑定令牌就算 covered，连 created 的幂等分支都不需要走；先把绑定拆掉验证幂等分支。
    await db.update(schema.accountTokenGroups)
      .set({ provisionState: 'created', provisionTokenId: token.id, provisionedAt: new Date(1_700_000_000_000).toISOString() })
      .where(eq(schema.accountTokenGroups.id, row.id))
      .run();
    await db.update(schema.accountTokens).set({ groupRefId: null, bindingStatus: 'orphan' }).where(eq(schema.accountTokens.id, token.id)).run();

    const plan = await service.planAccountTokenCoverage({ now: 1_700_000_000_000 });
    expect(plan.planned).toHaveLength(0);
    expect(plan.skipped.idempotent).toBe(1);
  });

  it('creates the token, reads it back and stores a provisioned row', async () => {
    const siteId = await insertSite();
    const account = await insertAccount(siteId);
    const row = await insertCatalogRow(account.id, siteId, 'vip', { name: 'VIP 分组' });

    const now = 1_700_000_000_000;
    const outcome = await service.reconcileAccountTokenCoverage({ now });
    expect(outcome.created).toBe(1);
    expect(outcome.failed).toBe(0);
    expect(createCalls).toHaveLength(1);
    expect(createCalls[0]).toMatchObject({
      name: 'VIP 分组',
      group: 'vip',
      unlimitedQuota: true,
      expiredTime: -1,
      modelLimitsEnabled: false,
    });

    const tokens = await db.select().from(schema.accountTokens).all();
    expect(tokens).toHaveLength(1);
    expect(tokens[0]).toMatchObject({
      accountId: account.id,
      name: 'VIP 分组',
      tokenGroup: 'vip',
      groupRefId: row.id,
      bindingStatus: 'bound',
      valueStatus: 'ready',
      source: 'provisioned',
      enabled: true,
      isDefault: false,
    });

    const catalogAfter = await db.select().from(schema.accountTokenGroups).where(eq(schema.accountTokenGroups.id, row.id)).get();
    expect(catalogAfter.provisionState).toBe('created');
    expect(catalogAfter.provisionTokenId).toBe(tokens[0].id);
    expect(catalogAfter.provisionAttempts).toBe(0);
    expect(catalogAfter.provisionedAt).toBe(new Date(now).toISOString());

    // 幂等：同一分组第二轮不再创建。
    const second = await service.reconcileAccountTokenCoverage({ now: now + 1_000 });
    expect(second.created).toBe(0);
    expect(createCalls).toHaveLength(1);
  });

  it('stores a masked readback as masked_pending and disabled', async () => {
    const siteId = await insertSite();
    const account = await insertAccount(siteId);
    const row = await insertCatalogRow(account.id, siteId, 'vip');
    createBehavior = { mode: 'masked' };

    const outcome = await service.reconcileAccountTokenCoverage({ now: 1_700_000_000_000 });
    expect(outcome.created).toBe(1);
    const tokens = await db.select().from(schema.accountTokens).all();
    expect(tokens[0]).toMatchObject({ valueStatus: 'masked_pending', enabled: false, source: 'provisioned' });

    // 掩码令牌算已覆盖：下一轮不再补建，并且目录状态被回写成 covered。
    const second = await service.reconcileAccountTokenCoverage({ now: 1_700_000_060_000 });
    expect(second.created).toBe(0);
    expect(second.coveredMarked).toBe(1);
    const catalogAfter = await db.select().from(schema.accountTokenGroups).where(eq(schema.accountTokenGroups.id, row.id)).get();
    expect(catalogAfter.provisionState).toBe('covered');
  });

  it('does not create tokens while the setting is disabled', async () => {
    const siteId = await insertSite();
    const account = await insertAccount(siteId);
    await insertCatalogRow(account.id, siteId, 'vip');
    config.accountTokenProvisionEnabled = false;

    const outcome = await service.reconcileAccountTokenCoverage({ now: 1_700_000_000_000 });
    expect(outcome.enabled).toBe(false);
    expect(outcome.planned).toHaveLength(1);
    expect(outcome.created).toBe(0);
    expect(createCalls).toHaveLength(0);
    expect(outcome.skipped.disabled_by_setting).toBe(1);
  });
});
