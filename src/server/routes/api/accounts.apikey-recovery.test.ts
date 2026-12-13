import { createRouteApp, migrateTestDb } from '../../test-fixtures/tempDb.js';
import type { FastifyInstance } from 'fastify';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';

const getModelsMock = vi.fn();

vi.mock('../../services/platforms/index.js', () => ({
  getAdapter: () => ({
    getModels: (...args: unknown[]) => getModelsMock(...args),
  }),
}));

type DbModule = typeof import('../../db/index.js');

describe('accounts api key recovery', { timeout: 15_000 }, () => {
  let app: FastifyInstance;
  let db: DbModule['db'];
  let schema: DbModule['schema'];

  beforeAll(async () => {
    ({ db, schema } = await migrateTestDb());
    const routesModule = await import('./accounts.js');

    app = await createRouteApp(routesModule.accountsRoutes);
  });

  beforeEach(async () => {
    getModelsMock.mockReset();

    await db.delete(schema.proxyLogs).run();
    await db.delete(schema.checkinLogs).run();
    await db.delete(schema.routeChannels).run();
    await db.delete(schema.tokenRoutes).run();
    await db.delete(schema.tokenModelAvailability).run();
    await db.delete(schema.modelAvailability).run();
    await db.delete(schema.accountTokens).run();
    await db.delete(schema.siteApiEndpoints).run();
    await db.delete(schema.accounts).run();
    await db.delete(schema.sites).run();
  });

  it('reactivates an expired API key connection after editing in a working replacement key', async () => {
    getModelsMock.mockResolvedValueOnce(['gpt-4.1']);

    const site = await db.insert(schema.sites).values({
      name: 'Recovery Site',
      url: 'https://recovery.example.com',
      platform: 'new-api',
      status: 'active',
    }).returning().get();

    const account = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'expired-apikey-user',
      accessToken: '',
      apiToken: 'sk-old-expired-key',
      status: 'expired',
      checkinEnabled: false,
      extraConfig: JSON.stringify({ credentialMode: 'apikey' }),
    }).returning().get();

    const response = await app.inject({
      method: 'PUT',
      url: `/api/accounts/${account.id}`,
      payload: {
        username: 'expired-apikey-user',
        checkinEnabled: false,
        accessToken: '',
        apiToken: 'sk-new-valid-key',
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      id: account.id,
      status: 'active',
      apiToken: 'sk-new-valid-key',
    });

    const latest = await db.select().from(schema.accounts).where(eq(schema.accounts.id, account.id)).get();
    expect(latest).toMatchObject({
      id: account.id,
      status: 'active',
      apiToken: 'sk-new-valid-key',
    });

    const availabilityRows = await db.select().from(schema.modelAvailability)
      .where(eq(schema.modelAvailability.accountId, account.id))
      .all();
    expect(availabilityRows.map((row) => row.modelName)).toContain('gpt-4.1');

    const routeChannels = await db.select().from(schema.routeChannels).all();
    expect(routeChannels.some((channel) => channel.accountId === account.id)).toBe(true);
  });

  it('rejects an explicit activation of an expired connection and keeps it pinned', async () => {
    const site = await db.insert(schema.sites).values({
      name: 'Pinned Site',
      url: 'https://pinned.example.com',
      platform: 'new-api',
      status: 'active',
    }).returning().get();

    const account = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'status-only-user',
      accessToken: '',
      apiToken: 'still-expired-key',
      status: 'expired',
      checkinEnabled: false,
      extraConfig: JSON.stringify({ credentialMode: 'apikey' }),
    }).returning().get();

    const response = await app.inject({
      method: 'PUT',
      url: `/api/accounts/${account.id}`,
      payload: {
        username: 'status-only-user-edited',
        status: 'active',
        checkinEnabled: false,
      },
    });

    expect(response.statusCode).toBe(409);
    expect((response.json() as { message?: string }).message).toBe('该连接已过期，请重新授权后再启用');

    const latest = await db.select().from(schema.accounts).where(eq(schema.accounts.id, account.id)).get();
    expect(latest).toMatchObject({
      id: account.id,
      username: 'status-only-user',
      status: 'expired',
    });
    expect(getModelsMock).not.toHaveBeenCalled();
  });

  it('keeps the new api key but preserves expired status and previous availability when recovery fails', async () => {
    getModelsMock.mockRejectedValueOnce(new Error('upstream unavailable'));

    const site = await db.insert(schema.sites).values({
      name: 'Recovery Failure Site',
      url: 'https://recovery-failure.example.com',
      platform: 'new-api',
      status: 'active',
    }).returning().get();

    const account = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'expired-apikey-user',
      accessToken: '',
      apiToken: 'sk-old-expired-key',
      status: 'expired',
      checkinEnabled: false,
      extraConfig: JSON.stringify({ credentialMode: 'apikey' }),
    }).returning().get();

    await db.insert(schema.modelAvailability).values({
      accountId: account.id,
      modelName: 'gpt-4.1',
      available: true,
      latencyMs: 100,
      checkedAt: '2026-04-01T10:00:00.000Z',
    }).run();

    const route = await db.insert(schema.tokenRoutes).values({
      modelPattern: 'gpt-4.1',
      enabled: true,
    }).returning().get();

    const seededChannel = await db.insert(schema.routeChannels).values({
      routeId: route.id,
      accountId: account.id,
      tokenId: null,
      priority: 0,
      weight: 10,
      enabled: true,
      manualOverride: false,
    }).returning().get();

    const response = await app.inject({
      method: 'PUT',
      url: `/api/accounts/${account.id}`,
      payload: {
        username: 'expired-apikey-user',
        checkinEnabled: false,
        accessToken: '',
        apiToken: 'sk-new-invalid-key',
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      id: account.id,
      status: 'expired',
      apiToken: 'sk-new-invalid-key',
    });

    const latest = await db.select().from(schema.accounts).where(eq(schema.accounts.id, account.id)).get();
    expect(latest).toMatchObject({
      id: account.id,
      status: 'expired',
      apiToken: 'sk-new-invalid-key',
    });

    const availabilityRows = await db.select().from(schema.modelAvailability)
      .where(eq(schema.modelAvailability.accountId, account.id))
      .all();
    expect(availabilityRows).toHaveLength(1);
    expect(availabilityRows[0]).toMatchObject({
      accountId: account.id,
      modelName: 'gpt-4.1',
    });

    const routeChannels = await db.select().from(schema.routeChannels).all();
    expect(routeChannels).toContainEqual(expect.objectContaining({
      id: seededChannel.id,
      routeId: route.id,
      accountId: account.id,
      tokenId: null,
    }));
  });

  it('rejects status values outside active and disabled on account update', async () => {
    const site = await db.insert(schema.sites).values({
      name: 'Validation Site',
      url: 'https://validation.example.com',
      platform: 'new-api',
      status: 'active',
    }).returning().get();

    const account = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'validation-user',
      accessToken: 'session-token',
      status: 'active',
    }).returning().get();

    const response = await app.inject({
      method: 'PUT',
      url: `/api/accounts/${account.id}`,
      payload: { status: 'expired' },
    });

    expect(response.statusCode).toBe(400);
    expect((response.json() as { message?: string }).message).toBe(
      'Invalid status. Expected active or disabled.',
    );
    const latest = await db.select().from(schema.accounts).where(eq(schema.accounts.id, account.id)).get();
    expect(latest?.status).toBe('active');
  });

  it('refuses to enable a disabled connection that has no usable credential', async () => {
    const site = await db.insert(schema.sites).values({
      name: 'Credential Gate Site',
      url: 'https://credential-gate.example.com',
      platform: 'new-api',
      status: 'active',
    }).returning().get();

    const account = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'credential-gate-user',
      accessToken: '',
      apiToken: null,
      status: 'disabled',
      checkinEnabled: false,
      extraConfig: JSON.stringify({ credentialMode: 'apikey' }),
    }).returning().get();

    const response = await app.inject({
      method: 'PUT',
      url: `/api/accounts/${account.id}`,
      payload: { status: 'active' },
    });

    expect(response.statusCode).toBe(400);
    expect((response.json() as { message?: string }).message).toBe('缺少有效凭证，请先更换凭据');
    const latest = await db.select().from(schema.accounts).where(eq(schema.accounts.id, account.id)).get();
    expect(latest?.status).toBe('disabled');
  });

  it('enables a disabled connection that still holds a usable credential', async () => {
    const site = await db.insert(schema.sites).values({
      name: 'Credential Ready Site',
      url: 'https://credential-ready.example.com',
      platform: 'new-api',
      status: 'active',
    }).returning().get();

    const account = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'credential-ready-user',
      accessToken: '',
      apiToken: 'alive-key-value',
      status: 'disabled',
      checkinEnabled: false,
      extraConfig: JSON.stringify({ credentialMode: 'apikey' }),
    }).returning().get();

    const response = await app.inject({
      method: 'PUT',
      url: `/api/accounts/${account.id}`,
      payload: { status: 'active' },
    });

    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ id: account.id, status: 'active' });
    const latest = await db.select().from(schema.accounts).where(eq(schema.accounts.id, account.id)).get();
    expect(latest?.status).toBe('active');
  });

  it('still accepts non-activation edits on an expired connection', async () => {
    const site = await db.insert(schema.sites).values({
      name: 'Expired Rename Site',
      url: 'https://expired-rename.example.com',
      platform: 'new-api',
      status: 'active',
    }).returning().get();

    const account = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'expired-rename-user',
      accessToken: '',
      apiToken: 'expired-rename-key',
      status: 'expired',
      checkinEnabled: false,
      extraConfig: JSON.stringify({ credentialMode: 'apikey' }),
    }).returning().get();

    const response = await app.inject({
      method: 'PUT',
      url: `/api/accounts/${account.id}`,
      payload: { username: 'renamed-expired-user', remark: 'renamed' },
    });

    expect(response.statusCode, response.body).toBe(200);
    const latest = await db.select().from(schema.accounts).where(eq(schema.accounts.id, account.id)).get();
    expect(latest).toMatchObject({
      id: account.id,
      username: 'renamed-expired-user',
      remark: 'renamed',
      status: 'expired',
    });
    expect(getModelsMock).not.toHaveBeenCalled();
  });
});
