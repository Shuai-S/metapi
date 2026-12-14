import { migrateTestDb } from '../test-fixtures/tempDb.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type DbModule = typeof import('../db/index.js');

describe('account group model page refresh', { timeout: 20_000 }, () => {
  let db: DbModule['db'];
  let schema: DbModule['schema'];
  let service: typeof import('./accountGroupModelService.js');
  let scheduler: typeof import('./accountGroupModelRefreshScheduler.js');

  beforeAll(async () => {
    ({ db, schema } = await migrateTestDb());
    service = await import('./accountGroupModelService.js');
    scheduler = await import('./accountGroupModelRefreshScheduler.js');
    // 无令牌的 sub2api 分组会落库为 failed，不需要真实上游。
    await db.insert(schema.sites).values({ id: 1, name: 'groups', url: 'https://groups.example.com', platform: 'sub2api', status: 'active' }).run();
    await db.insert(schema.accounts).values([1, 2, 3, 4].map((id) => ({
      id, siteId: 1, username: `account-${id}`, accessToken: 'session', credentialMode: 'session',
      extraConfig: JSON.stringify({
        accountTokenGroups: { groups: [{ value: 'vip', name: 'VIP' }], updatedAt: Date.now() },
      }),
    }))).run();
  });

  beforeEach(async () => {
    await db.delete(schema.accountGroupModels).run();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  });

  afterEach(async () => {
    await service.waitForAccountGroupModelRefresh();
    service.resetAccountGroupModelRefreshStateForTests();
    vi.useRealTimers();
  });

  async function refreshedAccounts() {
    await service.waitForAccountGroupModelRefresh();
    const records = await db.select().from(schema.accountGroupModels).all();
    return records.map((record) => record.accountId).sort();
  }

  it('retains accounts requested during a running pass and its throttle window', async () => {
    service.requestAccountGroupModelRefresh([1]);
    service.requestAccountGroupModelRefresh([2]);
    expect(await refreshedAccounts()).toEqual([1]);
    service.requestAccountGroupModelRefresh([3, 3]);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(await refreshedAccounts()).toEqual([1]);
    await vi.advanceTimersByTimeAsync(1);
    expect(await refreshedAccounts()).toEqual([1, 2, 3]);
  });

  it('does not postpone the scheduled full scan when one page is refreshed', async () => {
    service.requestAccountGroupModelRefresh([1]);
    expect(await refreshedAccounts()).toEqual([1]);
    await scheduler.executeAccountGroupModelScheduledRefresh();
    expect(await refreshedAccounts()).toEqual([1, 2, 3, 4]);
  });

  it('keeps the last known models and marks the group stale when a refresh fails', async () => {
    const fetchedAt = new Date().toISOString();
    await db.insert(schema.accountGroupModels).values({
      accountId: 1,
      siteId: 1,
      groupValue: 'vip',
      models: JSON.stringify(['gpt-4o', 'gpt-4o-mini']),
      modelCount: 2,
      source: 'probe',
      status: 'ready',
      fetchedAt,
      updatedAt: fetchedAt,
    }).run();
    const summary = await service.startAccountGroupModelRefresh({ accountIds: [1], force: true });
    expect(summary.staleGroups).toBe(1);
    expect(summary.failedGroups).toBe(0);
    const [record] = await db.select().from(schema.accountGroupModels).all();
    expect(record.status).toBe('stale');
    expect(record.source).toBe('probe');
    expect(JSON.parse(record.models)).toEqual(['gpt-4o', 'gpt-4o-mini']);
    expect(record.modelCount).toBe(2);
    expect(record.errorMessage).toBeTruthy();
  });

  it('cancels the trailing page refresh when the scheduler stops', async () => {
    service.requestAccountGroupModelRefresh([1]);
    await service.waitForAccountGroupModelRefresh();
    service.requestAccountGroupModelRefresh([2]);
    await scheduler.stopAccountGroupModelRefreshScheduler();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await refreshedAccounts()).toEqual([1]);
  });
});
