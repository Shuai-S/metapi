import { createRouteApp, migrateTestDb } from '../../test-fixtures/tempDb.js';
import type { FastifyInstance } from 'fastify';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

type DbModule = typeof import('../../db/index.js');
type CredentialModule = typeof import('../../services/accountCredentialService.js');

describe('site channel routes', () => {
  let app: FastifyInstance;
  let database: DbModule;
  let credentials: CredentialModule;
  let ownSiteId: number;
  let upstreamGroupId: number;
  let channelId: number;
  let tokenId: number;

  beforeAll(async () => {
    database = await migrateTestDb();
    credentials = await import('../../services/accountCredentialService.js');
    const routesModule = await import('./siteChannels.js');
    app = await createRouteApp(routesModule.siteChannelRoutes);
  });

  beforeEach(async () => {
    const { db, schema } = database;
    await db.delete(schema.siteTokenListings).run();
    await db.delete(schema.accountTokens).run();
    await db.delete(schema.siteChannelGroupLinks).run();
    await db.delete(schema.siteChannels).run();
    await db.delete(schema.siteAdminCredentials).run();
    await db.delete(schema.accountGroupModels).run();
    await db.delete(schema.accountTokenGroups).run();
    await db.delete(schema.accounts).run();
    await db.delete(schema.sites).run();

    const ownSite = await db
      .insert(schema.sites)
      .values({ name: 'own-route', url: 'https://own-route.example.com', platform: 'new-api', role: 'own', status: 'active' })
      .returning()
      .get();
    ownSiteId = Number(ownSite.id);
    await db
      .insert(schema.siteAdminCredentials)
      .values({
        siteId: ownSiteId,
        authKind: 'new-api-pat',
        secretCipher: credentials.encryptSecret('route-secret'),
        secretMasked: 'rout****cret',
        status: 'verified',
      })
      .run();

    const upstream = await db
      .insert(schema.sites)
      .values({ name: 'up-route', url: 'https://up-route.example.com', platform: 'new-api', role: 'upstream', status: 'active' })
      .returning()
      .get();
    const account = await db
      .insert(schema.accounts)
      .values({ siteId: Number(upstream.id), username: 'route-user', accessToken: 'session-token' })
      .returning()
      .get();
    const group = await db
      .insert(schema.accountTokenGroups)
      .values({ accountId: Number(account.id), siteId: Number(upstream.id), groupValue: 'vip', name: 'vip-group', status: 'active', rateMultiplier: 1 })
      .returning()
      .get();
    upstreamGroupId = Number(group.id);
    const token = await db.insert(schema.accountTokens).values({
      accountId: Number(account.id), name: 'inventory-token', token: 'fake-route-inventory-value',
      groupRefId: upstreamGroupId, bindingStatus: 'bound', tokenGroup: 'vip',
    }).returning().get();
    tokenId = Number(token.id);

    const channel = await db
      .insert(schema.siteChannels)
      .values({
        siteId: ownSiteId,
        externalId: '11',
        entityKind: 'channel',
        name: 'vip-group',
        status: 'enabled',
        groups: JSON.stringify(['vip']),
        models: JSON.stringify(['gpt-4o']),
        modelCount: 1,
        raw: JSON.stringify({
          base_url: 'https://up-route.example.com/v1?secret=hidden', key: 'private-old-data',
          credentials: { api_base_urls: { responses: 'https://responses.example/v1?secret=hidden', other: 'private-old-data' } },
        }),
        syncState: 'present',
      })
      .returning()
      .get();
    channelId = Number(channel.id);
    await db
      .insert(schema.siteChannels)
      .values({
        siteId: ownSiteId,
        externalId: '12',
        entityKind: 'channel',
        name: 'ghost',
        status: 'disabled',
        groups: JSON.stringify(['default']),
        models: JSON.stringify([]),
        modelCount: 0,
        syncState: 'missing',
        missingRounds: 2,
      })
      .run();
    await db
      .insert(schema.siteChannelGroupLinks)
      .values({
        siteChannelId: channelId,
        tokenGroupId: upstreamGroupId,
        matchSource: 'auto',
        status: 'active',
        confidence: 90,
        matchedBy: 'name',
        enabled: true,
      })
      .run();
  });

  it('lists own sites with credential summary and counts', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/site-channels/sites' });
    expect(response.statusCode).toBe(200);
    const body = response.json() as Array<Record<string, any>>;
    expect(body).toHaveLength(1);
    expect(body[0]!.siteId).toBe(ownSiteId);
    expect(body[0]!.platform).toBe('new-api');
    expect(body[0]!.credential).toMatchObject({ authKind: 'new-api-pat', secretMasked: 'rout****cret', status: 'verified' });
    expect(body[0]!.channelCount).toBe(2);
    expect(body[0]!.linkCount).toBe(0);
    expect(body[0]!.missingCount).toBe(1);
  });

  it('paginates and filters the channel list', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/site-channels/sites/' + String(ownSiteId) + '/channels?page=1&pageSize=1' });
    expect(response.statusCode).toBe(200);
    const body = response.json() as Record<string, any>;
    expect(body.page).toBe(1);
    expect(body.pageSize).toBe(1);
    expect(body.total).toBe(2);
    expect(body.items).toHaveLength(1);

    const missing = await app.inject({ method: 'GET', url: '/api/site-channels/sites/' + String(ownSiteId) + '/channels?status=missing' });
    const missingBody = missing.json() as Record<string, any>;
    expect(missingBody.total).toBe(1);
    expect(missingBody.items[0]!.externalId).toBe('12');

    const search = await app.inject({ method: 'GET', url: '/api/site-channels/sites/' + String(ownSiteId) + '/channels?q=VIP' });
    expect((search.json() as Record<string, any>).total).toBe(1);
  });

  it('rejects invalid site and query parameters with INVALID_PARAMS', async () => {
    const badSite = await app.inject({ method: 'GET', url: '/api/site-channels/sites/abc/channels' });
    expect(badSite.statusCode).toBe(400);
    expect(badSite.json()).toMatchObject({ success: false, code: 'INVALID_PARAMS' });

    const badPage = await app.inject({ method: 'GET', url: '/api/site-channels/sites/' + String(ownSiteId) + '/channels?page=0' });
    expect(badPage.statusCode).toBe(400);
    expect(badPage.json()).toMatchObject({ code: 'INVALID_PARAMS' });

    const badStatus = await app.inject({ method: 'GET', url: '/api/site-channels/sites/' + String(ownSiteId) + '/channels?status=nope' });
    expect(badStatus.statusCode).toBe(400);

    const badCredential = await app.inject({
      method: 'PUT',
      url: '/api/site-channels/sites/' + String(ownSiteId) + '/credential',
      payload: { authKind: 'sub2api-admin-key', secret: '' },
    });
    expect(badCredential.statusCode).toBe(400);
    expect(badCredential.json()).toMatchObject({ code: 'INVALID_PARAMS' });
  });

  it('omits legacy raw secrets and disregards score-based links', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/site-channels/channels/' + String(channelId) });
    expect(response.statusCode).toBe(200);
    const body = response.json() as Record<string, any>;
    expect(body.id).toBe(channelId);
    expect(body.externalId).toBe('11');
    expect(body.sources).toEqual([]);
    expect(body.comparisons).toEqual([]);
    expect(body).not.toHaveProperty('raw');
    expect(body).not.toHaveProperty('links');
    expect(response.body).not.toContain('private-old-data');
    expect(response.body).not.toContain('secret=hidden');
    expect(body.protocolUrls).toEqual({ responses: 'https://responses.example/v1' });

    const notFound = await app.inject({ method: 'GET', url: '/api/site-channels/channels/999999' });
    expect(notFound.statusCode).toBe(404);
    expect(notFound.json()).toMatchObject({ code: 'SITE_CHANNEL_NOT_FOUND' });
  });

  it('tracks a registered source both ways without exposing or promoting the token', async () => {
    const url = `/api/site-channels/groups/${upstreamGroupId}/channels`;
    expect((await app.inject({ method: 'GET', url })).json()).toEqual([]);
    const registered = await app.inject({
      method: 'POST', url: '/api/site-listings/registrations',
      payload: { siteChannelId: channelId, tokenId, tokenRevision: 1 },
    });
    expect(registered.statusCode).toBe(200);
    const result = await app.inject({ method: 'GET', url });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject([{ id: channelId, sources: [{ tokenId, source: 'manual' }] }]);
    expect(result.body).not.toContain('fake-route-inventory-value');
    const inventory = await app.inject({
      method: 'GET', url: `/api/site-listings/inventory?siteId=${ownSiteId}&tokenId=${tokenId}`,
    });
    expect(inventory.json()).toMatchObject({ total: 1, items: [{ tokenId, evidence: 'manual' }] });
    expect(inventory.body).not.toContain('fake-route-inventory-value');
    const summary = await app.inject({
      method: 'POST', url: '/api/site-listings/summaries', payload: { scopes: [{ tokenId }] },
    });
    expect(summary.json()).toMatchObject([{ ownSites: [{ siteId: ownSiteId, recorded: 1 }] }]);
    const listUrl = `/api/site-channels/sites/${ownSiteId}/channels?source=manual&q=gpt`;
    expect((await app.inject({ method: 'GET', url: listUrl })).json().total).toBe(1);
    const registrationId = result.json()[0].sources[0].id;
    const released = await app.inject({
      method: 'DELETE', url: `/api/site-listings/registrations/${registrationId}`,
    });
    expect(released.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url })).json()).toEqual([]);
    expect((await app.inject({ method: 'GET', url: listUrl })).json().total).toBe(0);
  });

  it('rejects legacy score writes, ambiguous scopes and unpreviewed operations', async () => {
    const removed = await app.inject({ method: 'POST', url: '/api/site-channels/links/reconcile' });
    expect(removed.statusCode).toBe(404);
    for (const [path, payload] of [
      ['summaries', { scopes: [{ tokenId, groupId: upstreamGroupId }] }],
      ['registrations', { siteChannelId: channelId, tokenId }],
      ['preview', { action: 'disable', siteId: ownSiteId, siteChannelId: channelId, url: 'https://foreign.example.com' }],
      ['execute', { action: 'disable', siteId: ownSiteId, siteChannelId: channelId }],
    ] as const) {
      const res = await app.inject({ method: 'POST', url: `/api/site-listings/${path}`, payload });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'INVALID_PARAMS' });
    }
  });

  it('surfaces SITE_NOT_OWN when the target site is not own', async () => {
    const { db, schema } = database;
    const foreign = await db
      .insert(schema.sites)
      .values({ name: 'foreign', url: 'https://foreign.example.com', platform: 'new-api', role: 'upstream', status: 'active' })
      .returning()
      .get();
    const response = await app.inject({ method: 'GET', url: '/api/site-channels/sites/' + String(foreign.id) + '/channels' });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'SITE_NOT_OWN' });

    const credential = await app.inject({
      method: 'PUT',
      url: '/api/site-channels/sites/' + String(foreign.id) + '/credential',
      payload: { authKind: 'new-api-pat', secret: 'abc' },
    });
    expect(credential.statusCode).toBe(400);
    expect(credential.json()).toMatchObject({ code: 'SITE_NOT_OWN' });

    const verify = await app.inject({
      method: 'POST',
      url: '/api/site-channels/sites/' + String(foreign.id) + '/credential/verify',
    });
    expect(verify.statusCode).toBe(400);
    expect(verify.json()).toMatchObject({ code: 'SITE_NOT_OWN' });
  });

  it('requires a credential before probing permissions', async () => {
    await database.db.delete(database.schema.siteAdminCredentials).run();
    const response = await app.inject({
      method: 'POST',
      url: '/api/site-channels/sites/' + String(ownSiteId) + '/credential/verify',
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'CREDENTIAL_MISSING' });
  });

  it('deletes a credential without touching the channel snapshot', async () => {
    const response = await app.inject({ method: 'DELETE', url: '/api/site-channels/sites/' + String(ownSiteId) + '/credential' });
    expect(response.statusCode).toBe(200);
    const rows = await database.db.select().from(database.schema.siteAdminCredentials).all();
    expect(rows).toHaveLength(0);
    const channels = await database.db.select().from(database.schema.siteChannels).all();
    expect(channels).toHaveLength(2);
  });
});
