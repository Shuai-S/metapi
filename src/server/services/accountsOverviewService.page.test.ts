import { nextAuthFailure, nextAuthSuccess } from './authRecoveryPolicy.js';
import { migrateTestDb } from '../test-fixtures/tempDb.js';
import { resetSnapshots } from '../test-fixtures/resetSnapshots.js';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';

type DbModule = typeof import('../db/index.js');
type AccountsOverviewModule = typeof import('./accountsOverviewService.js');

/**
 * 连接分页把「运行健康状态」拆成两列派生值后，投影 / 排序 / 筛选都必须有服务端契约：
 * 路由只转发 querystring，判定全部落在 accountsOverviewService。
 * 这里用真实 DB 快照驱动，避免只测比较函数而漏掉投影。
 */
describe('accounts page derived columns', () => {
  let db: DbModule['db'];
  let schema: DbModule['schema'];
  let getAccountsPage: AccountsOverviewModule['getAccountsPage'];

  // 心跳写在 30s 前，落在 BALANCE_HEARTBEAT_SLACK_MS（60s）容差内。
  const HEARTBEAT_AT = new Date(Date.now() - 30_000).toISOString();

  beforeAll(async () => {
    ({ db, schema } = await migrateTestDb());
    ({ getAccountsPage } = await import('./accountsOverviewService.js'));
  });

  beforeEach(async () => {
    const { __resetBalanceGateForTests, recordBalanceRefreshHeartbeat } = await import('./balanceGate.js');
    __resetBalanceGateForTests();
    await db.delete(schema.settings).run();
    await db.delete(schema.accounts).run();
    await db.delete(schema.sites).run();
    await resetSnapshots();
    await recordBalanceRefreshHeartbeat(HEARTBEAT_AT);
  });

  type HealthSeed = { state: string; reason?: string };
  type ProbeSeed = { state: string; reason?: string };
  type ConnectionSeed = {
    label: string;
    balance?: number;
    lastBalanceRefresh?: string | null;
    health?: HealthSeed | null;
    authRecovery?: ReturnType<typeof nextAuthFailure>;
    modelProbe?: ProbeSeed | null;
    credentialMode?: 'session' | 'apikey';
    accessToken?: string;
    status?: 'active' | 'disabled' | 'expired';
    isPinned?: boolean;
  };

  async function seedConnections(seeds: ConnectionSeed[]): Promise<void> {
    const site = await db.insert(schema.sites)
      .values({ name: 'Page Site', url: 'https://page.test', platform: 'new-api' })
      .returning().get();
    for (const seed of seeds) {
      const extraConfig: Record<string, unknown> = {};
      if (seed.authRecovery) extraConfig.authRecovery = seed.authRecovery;
      if (seed.health) {
        extraConfig.runtimeHealth = {
          state: seed.health.state,
          reason: seed.health.reason ?? '',
          source: 'health-check',
          checkedAt: '2026-12-01T00:00:00.000Z',
        };
      }
      if (seed.modelProbe) {
        extraConfig.modelProbe = {
          state: seed.modelProbe.state,
          reason: seed.modelProbe.reason ?? '',
          source: 'model-discovery',
          checkedAt: '2026-12-01T00:00:00.000Z',
        };
      }
      await db.insert(schema.accounts).values({
        siteId: site.id,
        username: seed.label,
        accessToken: seed.accessToken ?? `session-${seed.label}`,
        credentialMode: seed.credentialMode ?? 'session',
        balance: seed.balance ?? 5,
        lastBalanceRefresh: seed.lastBalanceRefresh === undefined ? HEARTBEAT_AT : seed.lastBalanceRefresh,
        status: seed.status ?? 'active',
        isPinned: seed.isPinned ?? false,
        extraConfig: Object.keys(extraConfig).length > 0 ? JSON.stringify(extraConfig) : null,
      }).run();
    }
  }

  async function pageOf(options: Parameters<AccountsOverviewModule['getAccountsPage']>[0]) {
    return getAccountsPage({ ...options, forceRefresh: true, pageSize: options?.pageSize ?? 50 });
  }

  it('resolves #ID before paginating even when many other names contain that ID', async () => {
    await seedConnections([{ label: 'target' }]);
    const [target] = (await pageOf({})).items;
    const others = Array.from({ length: 22 }, (_, i) => ({
      siteId: target.siteId, username: `duplicate #${target.id} ${i}`, accessToken: `test-${i}`,
    }));
    await db.insert(schema.accounts).values(others).run();
    const exact = await pageOf({ q: `#${target.id}`, pageSize: 10 });
    expect(exact.total).toBe(1);
    expect(exact.items[0].id).toBe(target.id);
    expect((await pageOf({ q: String(target.id) })).total).toBe(23);
  });

  it('filters on recovery state before pagination, independently of account and model health', async () => {
    const now = Date.now();
    await seedConnections([
      { label: 'legacy' },
      { label: 'active-challenge', authRecovery: nextAuthFailure(null, 'TURNSTILE_VERIFICATION_FAILED', now) },
      { label: 'transient', authRecovery: nextAuthFailure(null, 'fetch failed', now) },
      { label: 'renewed', authRecovery: nextAuthSuccess(null, now) },
    ]);
    const page = await pageOf({ authState: 'action_required' });
    expect(page.total).toBe(1);
    expect(page.items[0]).toMatchObject({ username: 'active-challenge', authRecovery: { reason: 'verification_required' } });
    expect((await pageOf({ authState: 'cooldown' })).items.map((row) => row.username)).toEqual(['transient']);
    expect((await pageOf({ authState: 'healthy' })).total).toBe(1);
    expect((await pageOf({ authState: 'invalid' })).total).toBe(4);
  });

  it('projects balanceStatus for every state and modelProbe for the model button', async () => {
    await seedConnections([
      { label: 'ok', balance: 5, health: { state: 'healthy' } },
      { label: 'low', balance: 0.5 },
      { label: 'insufficient', balance: 0 },
      { label: 'stale', balance: 5, lastBalanceRefresh: null },
      { label: 'apikey', credentialMode: 'apikey', accessToken: '', balance: 0 },
      { label: 'probe-fail', balance: 5, modelProbe: { state: 'failed', reason: '模型获取失败: 401' } },
      { label: 'probe-ok', balance: 5, modelProbe: { state: 'success', reason: '拉取 12 个模型' } },
    ]);

    const payload = await pageOf({});
    const byLabel = new Map(payload.items.map((item) => [item.username, item]));

    expect(byLabel.get('ok')?.balanceStatus).toBe('ok');
    expect(byLabel.get('low')?.balanceStatus).toBe('low');
    expect(byLabel.get('insufficient')?.balanceStatus).toBe('insufficient');
    expect(byLabel.get('stale')?.balanceStatus).toBe('unknown');
    expect(byLabel.get('apikey')?.balanceStatus).toBe('unsupported');

    expect(byLabel.get('ok')?.runtimeHealth?.state).toBe('healthy');
    expect(byLabel.get('probe-fail')?.modelProbe).toMatchObject({ state: 'failed', reason: '模型获取失败: 401' });
    expect(byLabel.get('probe-ok')?.modelProbe.state).toBe('success');
    expect(byLabel.get('ok')?.modelProbe).toEqual({ state: 'unknown', reason: '', source: 'unknown', checkedAt: null });
  });

  it('without a batch heartbeat, an account refreshed just now still reports a definite balance status', async () => {
    // 回归：手动刷新余额不写批量刷新心跳，列表不能因此一直显示「余额未刷新」。
    const justRefreshed = new Date(Date.now() - 60_000).toISOString();
    await seedConnections([
      { label: 'manual-refresh', balance: 5, lastBalanceRefresh: justRefreshed },
      { label: 'never-refreshed', balance: 5, lastBalanceRefresh: null },
    ]);
    const { __resetBalanceGateForTests } = await import('./balanceGate.js');
    await db.delete(schema.settings).run();
    __resetBalanceGateForTests();

    const payload = await pageOf({});
    const byLabel = new Map(payload.items.map((item) => [item.username, item]));
    expect(byLabel.get('manual-refresh')?.balanceStatus).toBe('ok');
    expect(byLabel.get('never-refreshed')?.balanceStatus).toBe('unknown');
  });

  it('sorts by connectivity from worst to best and keeps pinned rows first', async () => {
    await seedConnections([
      { label: 'healthy', health: { state: 'healthy' } },
      { label: 'degraded', health: { state: 'degraded' } },
      { label: 'disabled', status: 'disabled' },
      { label: 'unknown', health: { state: 'unknown' } },
      { label: 'unhealthy', health: { state: 'unhealthy' } },
    ]);

    const asc = await pageOf({ sort: 'connectivity', order: 'asc' });
    expect(asc.items.map((item) => item.username)).toEqual([
      'disabled', 'unhealthy', 'degraded', 'unknown', 'healthy',
    ]);

    const desc = await pageOf({ sort: 'connectivity', order: 'desc' });
    expect(desc.items.map((item) => item.username)).toEqual([
      'healthy', 'unknown', 'degraded', 'unhealthy', 'disabled',
    ]);

    await db.update(schema.accounts).set({ isPinned: true }).where(eq(schema.accounts.username, 'healthy')).run();
    await resetSnapshots();
    const pinned = await pageOf({ sort: 'connectivity', order: 'asc' });
    expect(pinned.items.map((item) => item.username)).toEqual([
      'healthy', 'disabled', 'unhealthy', 'degraded', 'unknown',
    ]);
  });

  it('sorts by balanceStatus from worst to best', async () => {
    await seedConnections([
      { label: 'ok', balance: 5 },
      { label: 'unsupported', credentialMode: 'apikey', accessToken: '', balance: 5 },
      { label: 'unknown', balance: 5, lastBalanceRefresh: null },
      { label: 'low', balance: 0.5 },
      { label: 'insufficient', balance: 0 },
    ]);

    const asc = await pageOf({ sort: 'balanceStatus', order: 'asc' });
    expect(asc.items.map((item) => item.username)).toEqual([
      'insufficient', 'low', 'unknown', 'ok', 'unsupported',
    ]);

    const desc = await pageOf({ sort: 'balanceStatus', order: 'desc' });
    expect(desc.items.map((item) => item.username)).toEqual([
      'unsupported', 'ok', 'unknown', 'low', 'insufficient',
    ]);
  });

  it('filters by health and balanceStatus, ignoring all and illegal values', async () => {
    await seedConnections([
      { label: 'healthy-ok', health: { state: 'healthy' }, balance: 5 },
      { label: 'unhealthy-ok', health: { state: 'unhealthy' }, balance: 5 },
      { label: 'healthy-insufficient', health: { state: 'healthy' }, balance: 0 },
      { label: 'disabled-insufficient', status: 'disabled', balance: 0 },
    ]);

    const unhealthy = await pageOf({ health: 'unhealthy' });
    expect(unhealthy.items.map((item) => item.username)).toEqual(['unhealthy-ok']);

    const insufficient = await pageOf({ balanceStatus: 'insufficient' });
    expect(insufficient.items.map((item) => item.username)).toEqual([
      'healthy-insufficient', 'disabled-insufficient',
    ]);

    const combined = await pageOf({ health: 'healthy', balanceStatus: 'insufficient' });
    expect(combined.items.map((item) => item.username)).toEqual(['healthy-insufficient']);

    const hiddenDisabled = await pageOf({ balanceStatus: 'insufficient', hideDisabled: true });
    expect(hiddenDisabled.items.map((item) => item.username)).toEqual(['healthy-insufficient']);

    expect((await pageOf({ health: 'all', balanceStatus: 'all' })).total).toBe(4);
    expect((await pageOf({ health: 'bogus', balanceStatus: 'nope' })).total).toBe(4);
  });

  it('reports the same total regardless of sort', async () => {
    // pageSize 会按 ACCOUNT_PAGE_SIZE_OPTIONS 归一（最小 10），这里用 15 行验证切片。
    await seedConnections(Array.from({ length: 15 }, (_, index) => ({
      label: `row-${String(index).padStart(2, '0')}`,
      health: { state: index % 2 === 0 ? 'healthy' : 'degraded' },
      balance: index % 3 === 0 ? 0 : 5,
    })));

    const first = await pageOf({ sort: 'connectivity', order: 'asc', page: 1, pageSize: 10 });
    const second = await pageOf({ sort: 'balanceStatus', order: 'desc', page: 2, pageSize: 10 });

    expect(first.total).toBe(15);
    expect(first.items).toHaveLength(10);
    expect(first.hasMore).toBe(true);
    expect(second.total).toBe(15);
    expect(second.items).toHaveLength(5);
    expect(second.hasMore).toBe(false);
  });
});
