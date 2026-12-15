import { migrateTestDb } from '../test-fixtures/tempDb.js';
import { beforeEach, beforeAll, describe, expect, it } from 'vitest';

type AnyRow = Record<string, any>;

describe('accountTokenSyncStateService', { timeout: 30_000 }, () => {
  let db: any;
  let schema: any;
  let service: typeof import('./accountTokenSyncStateService.js');

  beforeAll(async () => {
    ({ db, schema } = await migrateTestDb());
    service = await import('./accountTokenSyncStateService.js');
  });

  beforeEach(async () => {
    await db.delete(schema.accountTokenSyncStates).run();
    await db.delete(schema.accounts).run();
    await db.delete(schema.sites).run();
  });

  let siteSeq = 0;

  async function insertAccount(patch: AnyRow = {}): Promise<AnyRow> {
    siteSeq += 1;
    const site = await db.insert(schema.sites).values({
      name: `up-${siteSeq}`,
      url: `https://up-${siteSeq}.example`,
      platform: 'sub2api',
      status: 'active',
    }).returning().get();
    return db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'alice',
      accessToken: 'session-1',
      credentialMode: 'session',
      status: 'active',
      ...patch,
    }).returning().get();
  }

  it('keeps one row per account and overwrites the previous result', async () => {
    const account = await insertAccount();
    await service.recordAccountTokenSyncState({
      accountId: account.id,
      status: 'failed',
      reason: 'sync_error',
      message: 'token sync timeout (15s)',
      tokenTotal: 0,
      syncedAt: '2026-12-15T01:00:00.000Z',
    });
    await service.recordAccountTokenSyncState({
      accountId: account.id,
      status: 'synced',
      reason: 'upstream_masked_tokens',
      message: '上游返回 2 条脱敏令牌',
      tokenTotal: 7,
      maskedPending: 2,
      syncedAt: '2026-12-15T02:00:00.000Z',
    });

    const states = await service.listAccountTokenSyncStates([account.id]);
    expect(states.size).toBe(1);
    const state = states.get(account.id)!;
    expect(state).toMatchObject({
      accountId: account.id,
      status: 'synced',
      reason: 'upstream_masked_tokens',
      message: '上游返回 2 条脱敏令牌',
      tokenTotal: 7,
      maskedPending: 2,
      syncedAt: '2026-12-15T02:00:00.000Z',
    });
  });

  it('reads only the requested accounts and reports never-synced ones as absent', async () => {
    const first = await insertAccount({ username: 'first' });
    const second = await insertAccount({ username: 'second' });
    await service.recordAccountTokenSyncState({
      accountId: first.id,
      status: 'skipped',
      reason: 'missing_access_token',
      message: '账号缺少访问令牌',
    });

    const states = await service.listAccountTokenSyncStates([first.id, second.id]);
    expect([...states.keys()]).toEqual([first.id]);
    expect(states.get(first.id)?.status).toBe('skipped');
    expect(states.get(first.id)?.tokenTotal).toBe(0);
    expect(await service.listAccountTokenSyncStates([])).toEqual(new Map());
  });

  it('never throws from the safe wrapper when the write fails', async () => {
    await expect(service.recordAccountTokenSyncStateSafely({
      accountId: 999_999, // 外键不成立，写入必然失败
      status: 'failed',
      reason: 'sync_error',
      message: 'boom',
    })).resolves.toBeUndefined();
  });
});
