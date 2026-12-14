import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migrateTestDb } from '../test-fixtures/tempDb.js';

type DbModule = typeof import('../db/index.js');
type SchedulerModule = typeof import('./accountRecoveryScheduler.js');

let database: DbModule;
let scheduler: SchedulerModule;

beforeAll(async () => {
  database = await migrateTestDb();
  scheduler = await import('./accountRecoveryScheduler.js');
});

beforeEach(async () => {
  const { db, schema } = database;
  await db.delete(schema.accounts).run();
  await db.delete(schema.sites).run();
});

async function site(platform: string, status = 'active') {
  const { db, schema } = database;
  return db.insert(schema.sites).values({
    name: platform + '-' + status,
    url: 'https://' + platform + '-' + status + '.example.com',
    platform,
    status,
  }).returning().get();
}

async function account(siteId: number, overrides: Record<string, unknown> = {}) {
  const { db, schema } = database;
  return db.insert(schema.accounts).values({
    siteId,
    username: 'recovery-user',
    accessToken: 'session-token',
    status: 'expired',
    ...overrides,
  }).returning().get();
}

const autoRelogin = JSON.stringify({
  autoRelogin: { username: 'user@example.com', passwordCipher: 'invalid-cipher' },
});

describe('account recovery scheduler candidate selection', () => {
  it('accepts only expired new-api accounts with a stored password and no recovery block', async () => {
    const newApi = await site('new-api');
    const eligible = await account(newApi.id, { extraConfig: autoRelogin });
    const active = await account(newApi.id, { status: 'active', extraConfig: autoRelogin });
    const noPassword = await account(newApi.id);
    const blocked = await account(newApi.id, {
      extraConfig: JSON.stringify({
        autoRelogin: { username: 'user@example.com', passwordCipher: 'invalid-cipher' },
        authRecovery: {
          state: 'action_required',
          reason: 'verification_required',
          message: '账号认证异常。',
          failures: 1,
          lastFailureAt: '2026-12-14T00:00:00.000Z',
          lastSuccessAt: null,
          nextRetryAt: null,
        },
      }),
    });
    const legacyRefreshBlock = await account(newApi.id, {
      extraConfig: JSON.stringify({
        autoRelogin: { username: 'user@example.com', passwordCipher: 'invalid-cipher' },
        authRecovery: {
          state: 'action_required',
          reason: 'refresh_rejected',
          message: '账号认证异常。',
          failures: 1,
          lastFailureAt: '2026-12-14T00:00:00.000Z',
          lastSuccessAt: null,
          nextRetryAt: null,
        },
      }),
    });

    expect(scheduler.shouldRecoverExpiredAccount({ account: eligible, site: newApi })).toBe(true);
    expect(scheduler.shouldRecoverExpiredAccount({ account: active, site: newApi })).toBe(false);
    expect(scheduler.shouldRecoverExpiredAccount({ account: noPassword, site: newApi })).toBe(false);
    expect(scheduler.shouldRecoverExpiredAccount({ account: blocked, site: newApi })).toBe(false);
    expect(scheduler.shouldRecoverExpiredAccount({ account: legacyRefreshBlock, site: newApi })).toBe(true);
  });

  it('never claims sub2api accounts or accounts with a managed session', async () => {
    const sub2apiSite = await site('sub2api');
    const sub2apiAccount = await account(sub2apiSite.id, { extraConfig: autoRelogin });
    expect(scheduler.shouldRecoverExpiredAccount({ account: sub2apiAccount, site: sub2apiSite })).toBe(false);

    const newApiSite = await site('new-api');
    const managed = await account(newApiSite.id, {
      extraConfig: JSON.stringify({
        autoRelogin: { username: 'user@example.com', passwordCipher: 'invalid-cipher' },
        managedSession: { kind: 'new-api-refresh', refreshToken: 'rt' },
      }),
    });
    expect(scheduler.shouldRecoverExpiredAccount({ account: managed, site: newApiSite })).toBe(false);
  });

  it('skips accounts whose site is disabled', async () => {
    const disabledSite = await site('new-api', 'disabled');
    const expired = await account(disabledSite.id, { extraConfig: autoRelogin });
    expect(scheduler.shouldRecoverExpiredAccount({ account: expired, site: disabledSite })).toBe(false);

    const mixedCaseSite = await site('new-api', 'Disabled');
    const mixedCaseAccount = await account(mixedCaseSite.id, { status: 'Expired', extraConfig: autoRelogin });
    expect(scheduler.shouldRecoverExpiredAccount({ account: mixedCaseAccount, site: mixedCaseSite })).toBe(false);
  });

  it('counts only eligible rows in a pass and isolates failures', async () => {
    const newApi = await site('new-api');
    await account(newApi.id, { extraConfig: autoRelogin });
    await account(newApi.id, { status: 'active', extraConfig: autoRelogin });
    const sub2apiSite = await site('sub2api');
    await account(sub2apiSite.id, { extraConfig: autoRelogin });

    const pass = await scheduler.executeAccountRecoveryPass();
    // 扫描口径只含 expired + 站点 active 的行；active 账号由余额轮询覆盖。
    expect(pass.scanned).toBe(2);
    expect(pass.candidates).toBe(1);
    expect(pass.recovered).toBe(0);
    expect(pass.failed).toBe(1);
  });
});
