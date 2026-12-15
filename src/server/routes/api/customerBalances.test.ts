import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const upstreamFetchMock = vi.fn();

vi.mock('undici', async () => {
  const actual = await vi.importActual<typeof import('undici')>('undici');
  return {
    ...actual,
    fetch: (...args: unknown[]) => upstreamFetchMock(...args),
  };
});

type DbModule = typeof import('../../db/index.js');
type CredentialModule = typeof import('../../services/accountCredentialService.js');

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('customer balance routes', () => {
  let app: FastifyInstance;
  let db: DbModule['db'];
  let schema: DbModule['schema'];
  let closeDbConnections: DbModule['closeDbConnections'] | undefined;
  let encryptSecret: CredentialModule['encryptSecret'];
  let dataDir = '';

  async function seedCredential(siteId: number, input: { authKind: string; secret: string }) {
    await db.insert(schema.siteAdminCredentials).values({
      siteId,
      authKind: input.authKind,
      secretCipher: encryptSecret(input.secret),
      secretMasked: input.secret.slice(0, 4) + '****' + input.secret.slice(-4),
      scopes: null,
      capabilities: JSON.stringify({ accountsRead: null, usersRead: true, channelsRead: null }),
      capabilityCheckedAt: '2026-12-15 18:00:00',
      status: 'verified',
      lastVerifiedAt: '2026-12-15 18:00:00',
    }).run();
  }

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'metapi-customer-balances-routes-'));
    process.env.DATA_DIR = dataDir;

    await import('../../db/migrate.js');
    const dbModule = await import('../../db/index.js');
    const credentialModule = await import('../../services/accountCredentialService.js');
    const routesModule = await import('./customerBalances.js');
    db = dbModule.db;
    schema = dbModule.schema;
    closeDbConnections = dbModule.closeDbConnections;
    encryptSecret = credentialModule.encryptSecret;

    app = Fastify();
    await app.register(routesModule.customerBalanceRoutes);
  });

  beforeEach(async () => {
    upstreamFetchMock.mockReset();
    await db.delete(schema.customerBalanceSnapshotUsers).run();
    await db.delete(schema.customerBalanceSnapshots).run();
    await db.delete(schema.customerBalanceSiteStates).run();
    await db.delete(schema.siteAdminCredentials).run();
    await db.delete(schema.customerBalanceSiteAccounts).run();
    await db.delete(schema.events).run();
    await db.delete(schema.sites).run();
  });

  afterAll(async () => {
    await app.close();
    if (typeof closeDbConnections === 'function') {
      await closeDbConnections();
    }
    try {
      rmSync(dataDir, { recursive: true, force: true });
    } catch {}
    delete process.env.DATA_DIR;
  });

  it('lists only own supported sites and exposes the stored credential view', async () => {
    const own = await db.insert(schema.sites).values([
      { name: 'NewAPI Alias', url: 'https://alias.example.com', platform: 'newapi', role: 'own' },
      { name: 'Sub2API', url: 'https://sub2api.example.com', platform: 'sub2api', role: 'own' },
    ]).returning().all();
    await db.insert(schema.sites).values([
      { name: 'Upstream One API', url: 'https://oneapi.example.com', platform: 'one-api', role: 'upstream' },
    ]).run();
    await seedCredential(own[0].id, { authKind: 'new-api-pat', secret: 'admin-pat-1234' });

    const response = await app.inject({ method: 'GET', url: '/api/customer-balances/sites' });

    expect(response.statusCode).toBe(200);
    expect(response.json().sites).toEqual([
      expect.objectContaining({
        siteId: own[0].id,
        siteName: 'NewAPI Alias',
        platform: 'new-api',
        credential: expect.objectContaining({ status: 'verified', capabilities: expect.objectContaining({ usersRead: true }) }),
      }),
      expect.objectContaining({
        siteId: own[1].id,
        siteName: 'Sub2API',
        platform: 'sub2api',
        credential: null,
      }),
    ]);
  });

  it('syncs New API balances through the own-site credential and required admin header', async () => {
    const site = await db.insert(schema.sites).values({
      name: 'New API', url: 'https://newapi.example.com', platform: 'new-api', role: 'own',
    }).returning().get();
    const pat = 'integration' + '-pat-1234';
    await seedCredential(site.id, { authKind: 'new-api-pat', secret: pat });
    const userRequests: Array<{ url: string; newApiUser: string | null; authorization: string | null }> = [];

    upstreamFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      if (url.endsWith('/api/user/self')) {
        return jsonResponse({ success: true, data: { id: 10, username: 'admin', role: 10 } });
      }
      if (url.includes('/api/user/?')) {
        userRequests.push({
          url,
          newApiUser: headers.get('New-Api-User'),
          authorization: headers.get('Authorization'),
        });
        return jsonResponse({
          success: true,
          data: {
            total: 2,
            items: [
              { id: 1, username: 'alice', quota: 1_000_000, used_quota: 500_000, status: 1, group: 'default' },
              { id: 2, username: 'bob', quota: 0, used_quota: 250_000, status: 2, group: 'trial' },
            ],
          },
        });
      }
      return jsonResponse({ success: false, message: 'unexpected ' + url }, 404);
    });

    const syncResponse = await app.inject({ method: 'POST', url: '/api/customer-balances/sites/' + site.id + '/sync' });

    expect(syncResponse.statusCode, syncResponse.body).toBe(200);
    expect(syncResponse.json().snapshot).toMatchObject({
      siteAccountId: null,
      siteId: site.id,
      totalUsers: 2,
      activeUsers: 1,
      totalBalance: 2,
      lowBalanceUsers: 1,
      zeroBalanceUsers: 1,
    });
    expect(syncResponse.json().users.map((user: { username: string; balance: number; used: number }) => user))
      .toEqual([
        expect.objectContaining({ username: 'bob', balance: 0, used: 0.5 }),
        expect.objectContaining({ username: 'alice', balance: 2, used: 1 }),
      ]);
    expect(userRequests).toEqual([
      expect.objectContaining({ newApiUser: '10', authorization: 'Bearer ' + pat }),
    ]);
  });

  it('syncs Sub2API balances through the stored admin key', async () => {
    const site = await db.insert(schema.sites).values({
      name: 'Sub2API', url: 'https://sub2api.example.com', platform: 'sub2api', role: 'own',
    }).returning().get();
    await seedCredential(site.id, { authKind: 'sub2api-admin-key', secret: 'adm_key_1234' });
    const requests: Array<{ url: string; apiKey: string | null }> = [];

    upstreamFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      if (url.includes('/api/v1/admin/users?')) {
        requests.push({ url, apiKey: headers.get('x-api-key') });
        return jsonResponse({
          code: 0,
          data: {
            total: 1,
            items: [
              { id: 7, email: 'carol@example.com', username: 'carol', role: 'user', status: 'active', balance: 12.5 },
            ],
          },
        });
      }
      return jsonResponse({ code: 1, message: 'unexpected ' + url }, 404);
    });

    const syncResponse = await app.inject({ method: 'POST', url: '/api/customer-balances/sites/' + site.id + '/sync' });

    expect(syncResponse.statusCode, syncResponse.body).toBe(200);
    expect(syncResponse.json().snapshot).toMatchObject({
      totalUsers: 1,
      activeUsers: 1,
      totalBalance: 12.5,
      lowBalanceUsers: 0,
    });
    expect(syncResponse.json().users).toEqual([
      expect.objectContaining({ email: 'carol@example.com', balance: 12.5 }),
    ]);
    expect(requests).toEqual([
      expect.objectContaining({ apiKey: 'adm_key_1234' }),
    ]);
  });

  it('rejects sync when the own site has no credential', async () => {
    const site = await db.insert(schema.sites).values({
      name: 'No credential', url: 'https://nocred.example.com', platform: 'new-api', role: 'own',
    }).returning().get();

    const response = await app.inject({ method: 'POST', url: '/api/customer-balances/sites/' + site.id + '/sync' });

    expect(response.statusCode).toBe(409);
    expect(response.json().message).toContain('管理凭据');
  });

  it('rejects upstream sites and clears snapshots by site', async () => {
    const upstream = await db.insert(schema.sites).values({
      name: 'Upstream', url: 'https://upstream.example.com', platform: 'new-api', role: 'upstream',
    }).returning().get();
    const own = await db.insert(schema.sites).values({
      name: 'Own', url: 'https://own.example.com', platform: 'new-api', role: 'own',
    }).returning().get();
    await seedCredential(own.id, { authKind: 'new-api-pat', secret: 'admin-pat-1234' });

    expect((await app.inject({ method: 'POST', url: '/api/customer-balances/sites/' + upstream.id + '/sync' })).statusCode)
      .toBe(400);
    await db.insert(schema.customerBalanceSnapshots).values({
      siteAccountId: null,
      siteId: own.id,
      platform: 'new-api',
      totalUsers: 1,
      activeUsers: 1,
      totalBalance: 1,
      lowBalanceUsers: 0,
      negativeBalanceUsers: 0,
      zeroBalanceUsers: 0,
    }).run();

    const clearResponse = await app.inject({
      method: 'DELETE',
      url: '/api/customer-balances/sites/' + own.id + '/snapshots',
    });

    expect(clearResponse.statusCode).toBe(200);
    expect((await db.select().from(schema.customerBalanceSnapshots).all()).length).toBe(0);
  });
});
