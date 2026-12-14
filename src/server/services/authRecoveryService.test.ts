import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { migrateTestDb } from '../test-fixtures/tempDb.js';
import { readAuthRecovery } from './authRecoveryPolicy.js';

const notify = vi.hoisted(() => vi.fn());
vi.mock('./notifyService.js', () => ({ sendNotification: notify }));
const login = vi.hoisted(() => vi.fn());
vi.mock('./platforms/index.js', () => ({ getAdapter: () => ({ login, getApiToken: async () => null, getApiTokens: async () => [] }) }));
vi.mock('./accountMutationWorkflow.js', () => ({ convergeAccountMutation: async () => {} }));
const renew = vi.hoisted(() => vi.fn());
vi.mock('./sub2apiRefreshSingleflight.js', () => ({ refreshSub2ApiManagedSessionSingleflight: renew }));

let database: typeof import('../db/index.js');
let service: typeof import('./authRecoveryService.js');
let scheduler: typeof import('./sub2apiRefreshScheduler.js');
beforeAll(async () => {
  database = await migrateTestDb();
  service = await import('./authRecoveryService.js');
  scheduler = await import('./sub2apiRefreshScheduler.js');
});
beforeEach(async () => {
  vi.clearAllMocks();
  const { db, schema } = database;
  await db.delete(schema.events).run();
  await db.delete(schema.accounts).run();
  await db.delete(schema.sites).run();
});

async function fixture(expiresAt = Date.now() - 1_000) {
  const { db, schema } = database;
  const site = await db.insert(schema.sites).values({ name: 'local fixture', url: 'https://local.invalid', platform: 'sub2api' }).returning().get();
  const account = await db.insert(schema.accounts).values({
    siteId: site.id, username: 'test', accessToken: 'fixture', status: 'active',
    extraConfig: JSON.stringify({ note: 'keep', sub2apiAuth: { refreshToken: 'test-only', tokenExpiresAt: expiresAt } }),
  }).returning().get();
  const reload = async () => (await db.select().from(schema.accounts).where(eq(schema.accounts.id, account.id)).get())!;
  return { account, reload };
}
describe('persistent authentication recovery', () => {
  it('blocks every later pass and emits one safe notification even when failures race', async () => {
    const { account, reload } = await fixture();
    const fail = () => service.recordAuthFailure(account, new Error('TURNSTILE_VERIFICATION_FAILED private_marker'));
    await Promise.all([fail(), fail()]);
    const current = await reload();
    expect(current.status).toBe('expired');
    expect(readAuthRecovery(current.extraConfig)).toMatchObject({ state: 'action_required', reason: 'verification_required', failures: 1 });
    expect(JSON.parse(current.extraConfig!)).toMatchObject({ note: 'keep' });
    const { db, schema } = database;
    const events = await db.select().from(schema.events).all();
    expect(events).toHaveLength(1);
    expect(notify).toHaveBeenCalledOnce();
    expect(JSON.stringify([current.extraConfig, events, notify.mock.calls])).not.toContain('private_marker');
    const pass = await scheduler.executeSub2ApiManagedRefreshPass({ nowMs: Date.now() + 86_400_000 });
    expect(pass).toMatchObject({ skipped: 1, refreshed: 0, failed: 0 });
    expect(renew).not.toHaveBeenCalled();
    expect(login).not.toHaveBeenCalled();
  });

  it('delays the next attempt without marking a still-valid account expired', async () => {
    const { account, reload } = await fixture(Date.now() + 60_000);
    const state = await service.recordAuthFailure(account, new Error('fetch failed'));
    expect((await reload()).status).toBe('active');
    expect(state?.state).toBe('cooldown');
    const retry = Date.parse(state!.nextRetryAt!);
    await scheduler.executeSub2ApiManagedRefreshPass({ nowMs: retry - 1 });
    expect(renew).not.toHaveBeenCalled();
    await scheduler.executeSub2ApiManagedRefreshPass({ nowMs: retry });
    expect(renew).toHaveBeenCalledOnce();
  });

  it('clears a paused account on verified reauthorization and rejects an earlier failure', async () => {
    const { account, reload } = await fixture();
    await service.recordAuthFailure(account, 'REFRESH_TOKEN_INVALID');
    login.mockResolvedValueOnce({ success: true, accessToken: 'replacement' });
    const { loginAndPersistAccount } = await import('./accountLoginWorkflow.js');
    await loginAndPersistAccount({ accountId: account.id, siteId: account.siteId, username: 'test', password: 'fixture' });
    expect(await service.recordAuthFailure(account, 'TURNSTILE_VERIFICATION_FAILED')).toBeNull();
    const current = await reload();
    expect(current.status).toBe('active');
    expect(readAuthRecovery(current.extraConfig)).toMatchObject({ state: 'healthy', failures: 0, lastSuccessAt: expect.any(String), nextRetryAt: null });
    expect(notify).toHaveBeenCalledOnce();
  });

  it('ignores a delayed failure after successful reauthorization even when the credential values match', async () => {
    const { account, reload } = await fixture();
    const { db, schema } = database;
    await db.update(schema.accounts).set({
      extraConfig: JSON.stringify({ ...JSON.parse(account.extraConfig!), ...service.authSuccessPatch(account.extraConfig) }),
    }).where(eq(schema.accounts.id, account.id)).run();
    expect(await service.recordAuthFailure(account, 'REFRESH_TOKEN_INVALID')).toBeNull();
    expect((await reload()).status).toBe('active');
    expect(notify).not.toHaveBeenCalled();
  });
});

describe('isRecoverableRefreshRejection', () => {
  it('recognizes a refresh rejection that still has a stored password', () => {
    const extraConfig = (state: string, reason: string) => JSON.stringify({
      authRecovery: {
        state,
        reason,
        message: '账号认证异常。',
        failures: 1,
        lastFailureAt: '2026-12-14T04:00:00.000Z',
        lastSuccessAt: '2026-12-14T03:00:00.000Z',
        nextRetryAt: state === 'cooldown' ? '2026-12-14T04:15:00.000Z' : null,
      },
      autoRelogin: { username: 'test@example.com', passwordCipher: 'cipher' },
    });
    expect(service.isRecoverableRefreshRejection(extraConfig('action_required', 'refresh_rejected'))).toBe(true);
    expect(service.isRecoverableRefreshRejection(extraConfig('action_required', 'verification_required'))).toBe(false);
    expect(service.isRecoverableRefreshRejection(extraConfig('cooldown', 'refresh_rejected'))).toBe(true);
    expect(service.isRecoverableRefreshRejection(extraConfig('action_required', 'credentials_invalid'))).toBe(false);
    expect(service.isRecoverableRefreshRejection(JSON.stringify({
      authRecovery: JSON.parse(extraConfig('action_required', 'refresh_rejected')).authRecovery,
    }))).toBe(false);
    expect(service.isRecoverableRefreshRejection(null)).toBe(false);
    expect(service.isRecoverableRefreshRejection('not-json')).toBe(false);
  });

  it('lets only the legacy refresh block through before its cooldown exists', () => {
    const at = Date.parse('2026-12-14T04:00:00.000Z');
    const extraConfig = (state: string, reason: string, nextRetryAt: string | null) => JSON.stringify({
      authRecovery: {
        state,
        reason,
        message: '账号认证异常。',
        failures: 1,
        lastFailureAt: '2026-12-14T04:00:00.000Z',
        lastSuccessAt: null,
        nextRetryAt,
      },
      autoRelogin: { username: 'test@example.com', passwordCipher: 'cipher' },
    });

    expect(service.canRetryBlockedAuthRecovery(extraConfig('action_required', 'refresh_rejected', null), at)).toBe(true);
    expect(service.canRetryBlockedAuthRecovery(extraConfig('cooldown', 'refresh_rejected', '2026-12-14T04:05:00.000Z'), at)).toBe(false);
    expect(service.canRetryBlockedAuthRecovery(extraConfig('cooldown', 'refresh_rejected', '2026-12-14T04:05:00.000Z'), Date.parse('2026-12-14T04:05:00.000Z'))).toBe(true);
    expect(service.canRetryBlockedAuthRecovery(extraConfig('action_required', 'verification_required', null), at)).toBe(false);
    expect(service.canRetryBlockedAuthRecovery(JSON.stringify({
      authRecovery: JSON.parse(extraConfig('action_required', 'refresh_rejected', null)).authRecovery,
    }), at)).toBe(false);
  });
});
