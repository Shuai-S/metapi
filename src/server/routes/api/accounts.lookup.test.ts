import { createRouteApp, migrateTestDb } from '../../test-fixtures/tempDb.js';
import type { FastifyInstance } from 'fastify';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

type DbModule = typeof import('../../db/index.js');

const healthyRecovery = {
  state: 'healthy',
  reason: null,
  message: 'upstream auth ok',
  failures: 0,
  lastFailureAt: null,
  lastSuccessAt: '2026-12-01T00:00:00.000Z',
  nextRetryAt: null,
};

describe('accounts lookup api', { timeout: 15_000 }, () => {
  let app: FastifyInstance;
  let db: DbModule['db'];
  let schema: DbModule['schema'];

  beforeAll(async () => {
    ({ db, schema } = await migrateTestDb());
    const routesModule = await import('./accounts.js');
    app = await createRouteApp(routesModule.accountsRoutes);
  });

  beforeEach(async () => {
    (await import('../../services/snapshotCacheService.js')).clearSnapshotCache();
    await db.delete(schema.adminSnapshots).run();
    await db.delete(schema.proxyLogs).run();
    await db.delete(schema.checkinLogs).run();
    await db.delete(schema.routeChannels).run();
    await db.delete(schema.tokenRoutes).run();
    await db.delete(schema.tokenModelAvailability).run();
    await db.delete(schema.modelAvailability).run();
    await db.delete(schema.accountTokens).run();
    await db.delete(schema.accounts).run();
    await db.delete(schema.sites).run();
  });

  async function seedSite(name: string) {
    return db.insert(schema.sites).values({
      name,
      url: `https://${name}.example.test`,
      platform: 'new-api',
    }).returning().get();
  }

  it('finds the connection by site and platform identity and exposes no credential material', async () => {
    const site = await seedSite('lookup-primary');
    const otherSite = await seedSite('lookup-other');
    const match = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'upstream-a',
      accessToken: 'lookup-session-value',
      apiToken: 'lookup-api-value',
      credentialMode: 'session',
      status: 'active',
      identityRevision: 4,
      extraConfig: JSON.stringify({ platformUserId: 88, authRecovery: healthyRecovery }),
    }).returning().get();
    // 同站点不同平台身份、以及不同站点的同平台身份都不算命中。
    await db.insert(schema.accounts).values({
      siteId: site.id, accessToken: 'other-identity-value', extraConfig: JSON.stringify({ platformUserId: 99 }),
    }).run();
    await db.insert(schema.accounts).values({
      siteId: otherSite.id, accessToken: 'other-site-value', extraConfig: JSON.stringify({ platformUserId: 88 }),
    }).run();

    const response = await app.inject({
      url: `/api/accounts/lookup?siteId=${site.id}&platformUserId=88`,
    });
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json();
    expect(body.success).toBe(true);
    expect(body.matches).toHaveLength(1);
    const found = body.matches[0];
    expect(found).toMatchObject({
      id: match.id,
      username: 'upstream-a',
      status: 'active',
      credentialMode: 'session',
      identityRevision: 4,
      siteId: site.id,
      platformUserId: 88,
      authRecoveryState: 'healthy',
    });
    // 字段白名单：序列化的连接只回填身份与派生状态，不含任何 token / 密码原文。
    expect(Object.keys(found).sort()).toEqual([
      'authRecoveryState', 'balance', 'credentialMode', 'id',
      'identityRevision', 'platformUserId', 'siteId', 'status', 'username',
    ]);
    expect(response.body).not.toContain('lookup-session-value');
    expect(response.body).not.toContain('lookup-api-value');
    expect(response.body).not.toContain('other-identity-value');
    expect(response.body).not.toContain('other-site-value');
    expect(response.body).not.toContain('accessToken');
    expect(response.body).not.toContain('apiToken');
  });

  it('matches a platform identity stored as a numeric string and reports disabled connections', async () => {
    const site = await seedSite('lookup-legacy');
    const account = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'legacy-user',
      accessToken: 'legacy-value',
      credentialMode: 'apikey',
      status: 'disabled',
      extraConfig: JSON.stringify({ platformUserId: '73' }),
    }).returning().get();

    const response = await app.inject({
      url: `/api/accounts/lookup?siteId=${site.id}&platformUserId=73`,
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({
      success: true,
      matches: [{ id: account.id, credentialMode: 'apikey', status: 'disabled', authRecoveryState: null }],
    });
  });

  it('returns an empty match list when nothing shares the identity', async () => {
    const site = await seedSite('lookup-miss');
    await db.insert(schema.accounts).values({
      siteId: site.id, accessToken: 'miss-value', extraConfig: JSON.stringify({ platformUserId: 11 }),
    }).run();

    const response = await app.inject({
      url: `/api/accounts/lookup?siteId=${site.id}&platformUserId=12`,
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({ success: true, matches: [] });
  });

  it.each([
    ['/api/accounts/lookup?platformUserId=88', 'siteId 无效'],
    ['/api/accounts/lookup?siteId=1', 'platformUserId 无效'],
    ['/api/accounts/lookup?siteId=abc&platformUserId=88', 'siteId 无效'],
    ['/api/accounts/lookup?siteId=1&platformUserId=abc', 'platformUserId 无效'],
    ['/api/accounts/lookup?siteId=0&platformUserId=88', 'siteId 无效'],
    ['/api/accounts/lookup?siteId=1&platformUserId=-3', 'platformUserId 无效'],
  ])('rejects invalid lookup parameters: %s', async (url, message) => {
    const response = await app.inject({ url });
    expect(response.statusCode, response.body).toBe(400);
    expect(response.json()).toEqual({ success: false, message });
  });
});
