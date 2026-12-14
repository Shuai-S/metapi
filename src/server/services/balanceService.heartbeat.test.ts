import { migrateTestDb } from '../test-fixtures/tempDb.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';

type DbModule = typeof import('../db/index.js');
type BalanceServiceModule = typeof import('./balanceService.js');
type BalanceGateModule = typeof import('./balanceGate.js');

/**
 * 余额刷新心跳（settings['balance_refresh_last_pass_at']）的写入语义：
 * 只有批量刷新 refreshAllBalances() 成功跑完一轮才写；手动单账号刷新不写。
 */
describe('balance refresh heartbeat', () => {
  let db: DbModule['db'];
  let schema: DbModule['schema'];
  let balanceService: BalanceServiceModule;
  let gate: BalanceGateModule;

  beforeAll(async () => {
    ({ db, schema } = await migrateTestDb());
    balanceService = await import('./balanceService.js');
    gate = await import('./balanceGate.js');
  });

  beforeEach(async () => {
    await db.delete(schema.accounts).run();
    await db.delete(schema.sites).run();
    await db.delete(schema.settings).run();
    gate.__resetBalanceGateForTests();
  });

  afterAll(() => {
    gate.__resetBalanceGateForTests();
  });

  async function readHeartbeatRow() {
    return await db.select()
      .from(schema.settings)
      .where(eq(schema.settings.key, gate.BALANCE_REFRESH_HEARTBEAT_KEY))
      .get();
  }

  it('批量刷新成功跑完一轮后写心跳，选路侧立即可读', async () => {
    const startedAt = Date.now();
    await balanceService.refreshAllBalances();

    const row = await readHeartbeatRow();
    expect(row).toBeTruthy();

    const heartbeatAt = gate.getBalanceRefreshHeartbeatAt();
    expect(heartbeatAt).toBeTruthy();
    const heartbeatMs = Date.parse(heartbeatAt as string);
    expect(Number.isFinite(heartbeatMs)).toBe(true);
    expect(heartbeatMs).toBeGreaterThanOrEqual(startedAt - 1_000);
    expect(heartbeatMs).toBeLessThanOrEqual(Date.now() + 1_000);
  });

  it('手动单账号刷新 apikey 账号：skipped(proxy_only) 且不写心跳', async () => {
    const site = await db.insert(schema.sites).values({
      name: 'apikey-heartbeat-site',
      url: 'https://apikey-heartbeat.example.com',
      platform: 'new-api',
      status: 'active',
    }).returning().get();
    const account = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'apikey-heartbeat-user',
      accessToken: '',
      apiToken: 'sk-apikey-heartbeat',
      credentialMode: 'apikey',
      status: 'active',
    }).returning().get();

    const result = await balanceService.refreshBalance(account.id);
    expect(result?.skipped).toBe(true);
    expect(result?.reason).toBe('proxy_only');

    expect(await readHeartbeatRow()).toBeUndefined();
    expect(gate.getBalanceRefreshHeartbeatAt()).toBeNull();
  });

  it('新一轮批量刷新会推进旧心跳', async () => {
    const staleHeartbeat = '2020-01-01T00:00:00.000Z';
    await gate.recordBalanceRefreshHeartbeat(staleHeartbeat);

    await balanceService.refreshAllBalances();

    const heartbeatAt = await gate.refreshBalanceGateHeartbeat();
    expect(heartbeatAt).toBeTruthy();
    expect(Date.parse(heartbeatAt as string)).toBeGreaterThan(Date.parse(staleHeartbeat));
  });

  it('批量刷新只挑 active 账号，disabled 账号保持未知', async () => {
    const site = await db.insert(schema.sites).values({
      name: 'inactive-heartbeat-site',
      url: 'https://inactive-heartbeat.example.com',
      platform: 'new-api',
      status: 'active',
    }).returning().get();
    const disabled = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'disabled-heartbeat-user',
      accessToken: 'disabled-session',
      apiToken: 'sk-disabled-heartbeat',
      credentialMode: 'session',
      status: 'disabled',
    }).returning().get();

    await balanceService.refreshAllBalances();

    // 心跳更新了，但这一轮并没有覆盖 disabled 账号：它的 lastBalanceRefresh 仍为空 → 门控按未知放行。
    expect(await readHeartbeatRow()).toBeTruthy();
    expect((await db.select().from(schema.accounts).where(eq(schema.accounts.id, disabled.id)).get())?.lastBalanceRefresh).toBeNull();
  });

  it('把 expired 账号留给续期调度器，不再搭余额轮询的便车', async () => {
    const site = await db.insert(schema.sites).values({
      name: 'expired-heartbeat-site',
      url: 'https://expired-heartbeat.example.com',
      platform: 'new-api',
      status: 'active',
    }).returning().get();
    const expired = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'expired-heartbeat-user',
      accessToken: 'expired-session',
      credentialMode: 'session',
      status: 'expired',
      extraConfig: JSON.stringify({
        autoRelogin: { username: 'expired-heartbeat-user', passwordCipher: 'cipher' },
      }),
    }).returning().get();

    await balanceService.refreshAllBalances();

    expect(await readHeartbeatRow()).toBeTruthy();
    expect((await db.select().from(schema.accounts).where(eq(schema.accounts.id, expired.id)).get())?.lastBalanceRefresh).toBeNull();
  });

  it('尊重账号级失败退避，未到 nextRetryAt 的 active 账号本轮跳过', async () => {
    const site = await db.insert(schema.sites).values({
      name: 'backoff-heartbeat-site',
      url: 'https://backoff-heartbeat.example.com',
      platform: 'new-api',
      status: 'active',
    }).returning().get();
    const backoff = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'backoff-heartbeat-user',
      accessToken: 'backoff-session',
      credentialMode: 'session',
      status: 'active',
      extraConfig: JSON.stringify({
        note: 'keep',
        balanceRefreshRetry: {
          failures: 2,
          nextRetryAt: new Date(Date.now() + 60 * 60_000).toISOString(),
          lastError: 'HTTP 502',
          updatedAt: new Date().toISOString(),
        },
      }),
    }).returning().get();

    await balanceService.refreshAllBalances();

    expect(await readHeartbeatRow()).toBeTruthy();
    const current = await db.select().from(schema.accounts).where(eq(schema.accounts.id, backoff.id)).get();
    expect(current?.lastBalanceRefresh).toBeNull();
    expect(JSON.parse(current!.extraConfig!)).toMatchObject({ note: 'keep' });
  });

  it('跳过刚刷新过的账号，避免 cron 比最小间隔更密时重复打上游', async () => {
    const site = await db.insert(schema.sites).values({
      name: 'fresh-heartbeat-site',
      url: 'https://fresh-heartbeat.example.com',
      platform: 'new-api',
      status: 'active',
    }).returning().get();
    const refreshedAt = new Date().toISOString();
    const fresh = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'fresh-heartbeat-user',
      accessToken: 'fresh-session',
      credentialMode: 'session',
      status: 'active',
      lastBalanceRefresh: refreshedAt,
      extraConfig: JSON.stringify({ note: 'fresh' }),
    }).returning().get();

    await balanceService.refreshAllBalances();

    expect(await readHeartbeatRow()).toBeTruthy();
    const current = await db.select().from(schema.accounts).where(eq(schema.accounts.id, fresh.id)).get();
    expect(current?.lastBalanceRefresh).toBe(refreshedAt);
    // 没有发起刷新，失败退避也不会被写入。
    expect(JSON.parse(current!.extraConfig!)).toEqual({ note: 'fresh' });
  });
});
