import { migrateTestDb } from '../test-fixtures/tempDb.js';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';

type DbModule = typeof import('../db/index.js');
type AccountHealthModule = typeof import('./accountHealthService.js');

describe('setAccountRuntimeHealth source-aware merge', () => {
  let db: DbModule['db'];
  let schema: DbModule['schema'];
  let setAccountRuntimeHealth: AccountHealthModule['setAccountRuntimeHealth'];

  beforeAll(async () => {
    ({ db, schema } = await migrateTestDb());
    ({ setAccountRuntimeHealth } = await import('./accountHealthService.js'));
  });

  beforeEach(async () => {
    await db.delete(schema.accounts).run();
    await db.delete(schema.sites).run();
  });

  async function createAccount(runtimeHealth: Record<string, unknown>) {
    const site = await db.insert(schema.sites).values({
      name: 'health-merge-site',
      url: 'https://health-merge.example.com',
      platform: 'sub2api',
      status: 'active',
    }).returning().get();
    return db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'health-merge-user',
      accessToken: 'session-token',
      status: 'active',
      extraConfig: JSON.stringify({ runtimeHealth }),
    }).returning().get();
  }

  it('does not overwrite a model failure when a balance refresh succeeds', async () => {
    const stored = {
      state: 'unhealthy',
      reason: '模型获取失败：上游账号余额不足',
      source: 'model-discovery',
      checkedAt: '2026-12-11T00:00:00.000Z',
    };
    const account = await createAccount(stored);

    const result = await setAccountRuntimeHealth(account.id, {
      state: 'healthy',
      reason: '余额刷新成功',
      source: 'balance',
    });

    expect(result).toEqual(stored);
    const latest = await db.select().from(schema.accounts).where(eq(schema.accounts.id, account.id)).get();
    expect(JSON.parse(latest?.extraConfig || '{}').runtimeHealth).toEqual(stored);
  });

  it('persists a model discovery success that clears the model failure', async () => {
    const account = await createAccount({
      state: 'unhealthy',
      reason: '模型获取失败：上游站点不可用',
      source: 'model-discovery',
      checkedAt: '2026-12-11T00:00:00.000Z',
    });

    const result = await setAccountRuntimeHealth(account.id, {
      state: 'healthy',
      reason: '模型探测成功',
      source: 'model-discovery',
      checkedAt: '2026-12-11T01:00:00.000Z',
    });

    expect(result).toMatchObject({ state: 'healthy', source: 'model-discovery' });
    const latest = await db.select().from(schema.accounts).where(eq(schema.accounts.id, account.id)).get();
    expect(JSON.parse(latest?.extraConfig || '{}').runtimeHealth).toMatchObject({
      state: 'healthy',
      reason: '模型探测成功',
      source: 'model-discovery',
      checkedAt: '2026-12-11T01:00:00.000Z',
    });
  });
});
