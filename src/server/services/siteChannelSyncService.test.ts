import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migrateTestDb } from '../test-fixtures/tempDb.js';

type DbModule = typeof import('../db/index.js');
type SyncModule = typeof import('./siteChannelSyncService.js');
type AccountCredentialModule = typeof import('./accountCredentialService.js');
type AdapterModule = typeof import('./siteChannelAdminAdapter.js');

let database: DbModule;
let syncService: SyncModule;
let accountCredentialService: AccountCredentialModule;
let adapterModule: AdapterModule;

beforeAll(async () => {
  database = await migrateTestDb();
  syncService = await import('./siteChannelSyncService.js');
  accountCredentialService = await import('./accountCredentialService.js');
  adapterModule = await import('./siteChannelAdminAdapter.js');
});

beforeEach(async () => {
  const { db, schema } = database;
  await db.delete(schema.siteChannelGroupLinks).run();
  await db.delete(schema.siteChannels).run();
  await db.delete(schema.siteAdminCredentials).run();
  await db.delete(schema.sites).run();
});

type Json = unknown;

async function seedOwnSite(platform = 'new-api') {
  const { db, schema } = database;
  const site = await db
    .insert(schema.sites)
    .values({ name: 'own-site', url: 'https://own.example.com', platform, role: 'own', status: 'active' })
    .returning()
    .get();
  await db
    .insert(schema.siteAdminCredentials)
    .values({
      siteId: Number(site.id),
      authKind: platform === 'new-api' ? 'new-api-pat' : 'sub2api-admin-key',
      secretCipher: accountCredentialService.encryptSecret('test-secret'),
      secretMasked: 'test****cret',
      status: 'verified',
    })
    .run();
  return site;
}

function newApiChannel(id: number, name: string, models: string[], group = 'default') {
  return { id, name, type: 1, status: 1, group, models: models.join(','), model_mapping: null, priority: 0, weight: 0 };
}

function jsonResponse(payload: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(payload) };
}

function pageBody(items: Json[], total: number, page = 1) {
  return { success: true, message: '', data: { items, total, page, page_size: 100 } };
}

describe('site channel sync', () => {
  it('keeps a newer resource readback when an older full sync is still in flight', async () => {
    const site = await seedOwnSite();
    const channel = newApiChannel(4, 'previous', ['alpha']);
    let unblock!: () => void;
    let ready!: () => void;
    const pending = new Promise<void>((resolve) => { unblock = resolve; });
    const started = new Promise<void>((resolve) => { ready = resolve; });
    const sync = syncService.syncSiteChannels(site.id, { fetchImpl: async () => {
      ready();
      await pending;
      return jsonResponse(pageBody([channel], 1));
    } });
    await started;
    const newer = syncService.persistSiteChannelResource(site.id, adapterModule.normalizeNewApiChannel({ ...channel, status: 2 }));
    unblock();
    await Promise.all([sync, newer]);
    const rows = await database.db.select().from(database.schema.siteChannels).all();
    expect(rows).toMatchObject([{ externalId: '4', syncState: 'present', status: 'disabled' }]);
  });

  it('keeps other channels present on an individual readback', async () => {
    const { db, schema } = database;
    const site = await seedOwnSite();
    const channels = [newApiChannel(1, 'alpha', ['a']), newApiChannel(2, 'beta', ['b'])];
    await syncService.syncSiteChannels(site.id, { fetchImpl: async () => jsonResponse(pageBody(channels, 2)) });
    const update = adapterModule.normalizeNewApiChannel({ ...channels[0], status: 2 });
    await syncService.persistSiteChannelResource(site.id, update);
    const rows = await db.select().from(schema.siteChannels).orderBy(schema.siteChannels.externalId).all();
    expect(rows.map(({ externalId, status, syncState }) => [externalId, status, syncState])).toEqual([
      ['1', 'disabled', 'present'],
      ['2', 'enabled', 'present'],
    ]);
  });

  it('creates rows without generating score-based links', async () => {
    const site = await seedOwnSite();
    const fetchImpl = async () => jsonResponse(pageBody([newApiChannel(1, 'alpha', ['gpt-4o']), newApiChannel(2, 'beta', ['claude-3-5-sonnet'])], 2));

    const result = await syncService.syncSiteChannels(Number(site.id), { fetchImpl });
    expect(result.created).toBe(2);
    expect(result.updated).toBe(0);
    expect(result.missing).toBe(0);
    expect(result).not.toHaveProperty('links');

    const rows = await database.db.select().from(database.schema.siteChannels).all();
    expect(rows).toHaveLength(2);
    const alpha = rows.find((row) => row.externalId === '1')!;
    expect(alpha.entityKind).toBe('channel');
    expect(alpha.name).toBe('alpha');
    expect(alpha.status).toBe('enabled');
    expect(JSON.parse(String(alpha.models))).toEqual(['gpt-4o']);
    expect(alpha.modelCount).toBe(1);
    expect(alpha.syncState).toBe('present');
    expect(alpha.keyMasked).toBeNull();
    expect(JSON.parse(String(alpha.raw))).toMatchObject({ base_url: null, model_mapping: {}, is_multi_key: false });
  });

  it('is idempotent when the upstream payload does not change', async () => {
    const site = await seedOwnSite();
    const fetchImpl = async () => jsonResponse(pageBody([newApiChannel(1, 'alpha', ['gpt-4o'])], 1));

    await syncService.syncSiteChannels(Number(site.id), { fetchImpl });
    const second = await syncService.syncSiteChannels(Number(site.id), { fetchImpl });
    expect(second.created).toBe(0);
    expect(second.updated).toBe(0);
    expect(second.missing).toBe(0);

    const rows = await database.db.select().from(database.schema.siteChannels).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.missingRounds).toBe(0);
  });

  it('updates changed rows and marks vanished rows missing without deleting them', async () => {
    const site = await seedOwnSite();
    let payload = pageBody([newApiChannel(1, 'alpha', ['gpt-4o']), newApiChannel(2, 'beta', ['claude-3-haiku'])], 2);
    const fetchImpl = async () => jsonResponse(payload);
    await syncService.syncSiteChannels(Number(site.id), { fetchImpl });

    payload = pageBody([newApiChannel(1, 'alpha-renamed', ['gpt-4o', 'gpt-4o-mini'])], 1);
    const second = await syncService.syncSiteChannels(Number(site.id), { fetchImpl });
    expect(second.updated).toBe(1);
    expect(second.missing).toBe(1);

    const rows = await database.db.select().from(database.schema.siteChannels).all();
    expect(rows).toHaveLength(2);
    const alpha = rows.find((row) => row.externalId === '1')!;
    expect(alpha.name).toBe('alpha-renamed');
    expect(alpha.modelCount).toBe(2);
    const beta = rows.find((row) => row.externalId === '2')!;
    expect(beta.syncState).toBe('missing');
    expect(beta.missingRounds).toBe(1);

    const third = await syncService.syncSiteChannels(Number(site.id), { fetchImpl });
    expect(third.missing).toBe(1);
    const betaAgain = (await database.db.select().from(database.schema.siteChannels).all()).find((row) => row.externalId === '2')!;
    expect(betaAgain.missingRounds).toBe(2);
  });

  it('restores a missing row to present when it shows up again', async () => {
    const site = await seedOwnSite();
    let payload = pageBody([newApiChannel(1, 'alpha', ['gpt-4o']), newApiChannel(2, 'beta', ['claude-3-haiku'])], 2);
    const fetchImpl = async () => jsonResponse(payload);
    await syncService.syncSiteChannels(Number(site.id), { fetchImpl });
    payload = pageBody([newApiChannel(1, 'alpha', ['gpt-4o'])], 1);
    await syncService.syncSiteChannels(Number(site.id), { fetchImpl });

    payload = pageBody([newApiChannel(1, 'alpha', ['gpt-4o']), newApiChannel(2, 'beta', ['claude-3-haiku'])], 2);
    const result = await syncService.syncSiteChannels(Number(site.id), { fetchImpl });
    expect(result.missing).toBe(0);
    const beta = (await database.db.select().from(database.schema.siteChannels).all()).find((row) => row.externalId === '2')!;
    expect(beta.syncState).toBe('present');
    expect(beta.missingRounds).toBe(0);
  });

  it('follows pagination until a short page arrives', async () => {
    const site = await seedOwnSite();
    const firstPage = Array.from({ length: 100 }, (_, index) => newApiChannel(index + 1, 'ch-' + String(index + 1), ['gpt-4o']));
    const requested: string[] = [];
    const fetchImpl = async (url: string) => {
      requested.push(String(url));
      if (requested.length === 1) return jsonResponse(pageBody(firstPage, 101));
      return jsonResponse(pageBody([newApiChannel(101, 'ch-101', ['gpt-4o'])], 101, 2));
    };

    const result = await syncService.syncSiteChannels(Number(site.id), { fetchImpl });
    expect(result.created).toBe(101);
    expect(requested).toHaveLength(2);
    expect(requested[0]).toContain('/api/channel/?p=1');
    expect(requested[1]).toContain('/api/channel/?p=2');
  });

  it('flags the credential invalid on 401 and surfaces a readable error', async () => {
    const site = await seedOwnSite();
    const fetchImpl = async () => jsonResponse({ success: false, message: 'bad token' }, 401);

    await expect(syncService.syncSiteChannels(Number(site.id), { fetchImpl })).rejects.toMatchObject({
      code: 'CREDENTIAL_INVALID',
      httpStatus: 409,
    });
    const credential = await database.db
      .select()
      .from(database.schema.siteAdminCredentials)
      .where(eq(database.schema.siteAdminCredentials.siteId, Number(site.id)))
      .get();
    expect(credential?.status).toBe('invalid');
    expect(String(credential?.lastError ?? '')).toContain('凭据');
  });

  it('rejects a site without a credential', async () => {
    const { db, schema } = database;
    const site = await db
      .insert(schema.sites)
      .values({ name: 'no-cred', url: 'https://no-cred.example.com', platform: 'new-api', role: 'own', status: 'active' })
      .returning()
      .get();
    await expect(syncService.syncSiteChannels(Number(site.id), { fetchImpl: async () => jsonResponse(pageBody([], 0)) })).rejects.toMatchObject({
      code: 'CREDENTIAL_MISSING',
    });
  });

  it('serializes concurrent syncs for the same site', async () => {
    const site = await seedOwnSite();
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return jsonResponse(pageBody([newApiChannel(1, 'alpha', ['gpt-4o'])], 1));
    };
    await Promise.all([
      syncService.syncSiteChannels(Number(site.id), { fetchImpl }),
      syncService.syncSiteChannels(Number(site.id), { fetchImpl }),
    ]);
    const rows = await database.db.select().from(database.schema.siteChannels).all();
    expect(rows).toHaveLength(1);
    expect(calls).toBe(2);
  });

  it('resolves the sync interval with a five minute floor', () => {
    expect(syncService.resolveSiteChannelSyncIntervalMs()).toBeGreaterThanOrEqual(5 * 60_000);
  });

  it('syncs sub2api accounts and hydrates per-account models', async () => {
    const site = await seedOwnSite('sub2api');
    const fetchImpl = async (url: string) => {
      if (String(url).includes('/models')) {
        return jsonResponse({ success: true, data: [{ id: 'claude-3-haiku' }, { id: 'claude-3-5-sonnet' }] });
      }
      return jsonResponse({
        success: true,
        data: {
          items: [
            {
              id: 7,
              name: 'acct',
              status: 'active',
              group_ids: [3],
              platform: 'anthropic',
              type: 'oauth',
              concurrency: 2,
            },
          ],
          total: 1,
        },
      });
    };
    const result = await syncService.syncSiteChannels(Number(site.id), { fetchImpl });
    expect(result.created).toBe(1);
    expect(result.modelsFetched).toBe(1);
    expect(result.modelsFailed).toBe(0);
    const row = (await database.db.select().from(database.schema.siteChannels).all())[0]!;
    expect(row.entityKind).toBe('account');
    expect(JSON.parse(String(row.groups))).toEqual(['3']);
    expect(JSON.parse(String(row.models))).toEqual(['claude-3-5-sonnet', 'claude-3-haiku']);
    expect(row.modelCount).toBe(2);
    expect(row.platform).toBe('anthropic');
    expect(row.accountType).toBe('oauth');
    expect(row.concurrency).toBe(2);
    expect(row.modelsError).toBeNull();
    expect(adapterModule.resolveSiteChannelAdminAdapter('sub2api')).not.toBeNull();
  });

  it('keeps the last known account models when the model endpoint fails', async () => {
    const site = await seedOwnSite('sub2api');
    let failModels = false;
    const fetchImpl = async (url: string) => {
      if (String(url).includes('/models')) {
        if (failModels) return jsonResponse({ success: false, message: '暂无权限' }, 403);
        return jsonResponse({ success: true, data: [{ id: 'claude-3-haiku' }] });
      }
      return jsonResponse({
        success: true,
        data: { items: [{ id: 7, name: 'acct', status: 'active', group_ids: [] }], total: 1 },
      });
    };
    await syncService.syncSiteChannels(Number(site.id), { fetchImpl });
    const before = (await database.db.select().from(database.schema.siteChannels).all())[0]!;
    expect(JSON.parse(String(before.models))).toEqual(['claude-3-haiku']);

    failModels = true;
    const second = await syncService.syncSiteChannels(Number(site.id), { fetchImpl });
    expect(second.modelsFailed).toBe(1);
    const after = (await database.db.select().from(database.schema.siteChannels).all())[0]!;
    expect(JSON.parse(String(after.models))).toEqual(['claude-3-haiku']);
    expect(String(after.modelsError ?? '')).toContain('凭据');
    expect(after.modelsFailedRounds).toBe(1);
  });
});
