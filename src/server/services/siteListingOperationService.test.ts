import { migrateTestDb } from '../test-fixtures/tempDb.js';
import { eq } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListingCreate, ListingToggle } from '../../shared/siteListings.js';
import type { SiteChannelSnapshot } from './siteChannelAdminAdapter.js';

let database: Awaited<ReturnType<typeof migrateTestDb>>;
let adapter: typeof import('./siteChannelAdminAdapter.js');
let ops: typeof import('./siteListingOperationService.js');
let sync: typeof import('./siteChannelSyncService.js');
let credentials: typeof import('./accountCredentialService.js');
let input: ListingCreate;
let accountId: number;
let upstreamId: number;
let remote: SiteChannelSnapshot;
const baseUrl = 'https://upstream.example.test/v1';
const targetUrl = 'https://own.example.test';
const fakeToken = 'fake-static-value';
const fakeAdmin = 'fake-admin-value';

beforeAll(async () => {
  database = await migrateTestDb();
  adapter = await import('./siteChannelAdminAdapter.js');
  sync = await import('./siteChannelSyncService.js');
  credentials = await import('./accountCredentialService.js');
  ops = await import('./siteListingOperationService.js');
});

beforeEach(async () => {
  const { db, schema } = database;
  await db.delete(schema.siteListingOperations).run();
  await db.delete(schema.sites).run();
  const site = await db.insert(schema.sites).values({
    name: 'own', url: targetUrl, platform: 'new-api', role: 'own',
  }).returning().get();
  await db.insert(schema.siteAdminCredentials).values({
    siteId: site.id, authKind: 'new-api-pat', secretCipher: credentials.encryptSecret(fakeAdmin),
    secretMasked: '****', status: 'verified',
  }).run();
  const upstream = await db.insert(schema.sites).values({
    name: 'upstream', url: 'https://upstream.example.test', platform: 'new-api', role: 'upstream',
  }).returning().get();
  upstreamId = upstream.id;
  await db.insert(schema.siteApiEndpoints).values({ siteId: upstreamId, url: baseUrl }).run();
  const owner = await db.insert(schema.accounts).values({ siteId: upstreamId, accessToken: 'fake' }).returning().get();
  accountId = owner.id;
  const token = await db.insert(schema.accountTokens).values({
    name: 'A1', token: fakeToken, accountId, modelAllowlist: JSON.stringify(['alpha']),
  }).returning().get();
  input = { action: 'create', siteId: site.id, tokenId: token.id, tokenRevision: token.revision,
    name: 'primary', groups: ['vip'], models: ['chat'], mapping: { chat: 'alpha' }, channelType: 1 };
  remote = adapter.normalizeNewApiChannel({
    id: 22, name: input.name, type: 1, status: 2, group: 'vip', models: 'chat', priority: 0, weight: 0,
    model_mapping: JSON.stringify(input.mapping), base_url: baseUrl, channel_info: { is_multi_key: false },
  });
});

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

function mockSite(platform = 'new-api') {
  const site = adapter.resolveSiteChannelAdminAdapter(platform)!;
  vi.spyOn(site, 'verifyCredential').mockResolvedValue(undefined);
  const create = vi.spyOn(site, 'createResource').mockResolvedValue({ externalId: remote.externalId });
  const read = vi.spyOn(site, 'getResource').mockImplementation(async () => structuredClone(remote));
  const write = vi.spyOn(site, 'setResourceEnabled').mockImplementation(async (_ctx, _id, enabled) => {
    if (remote.entityKind === 'channel') remote.status = enabled ? 'enabled' : 'disabled';
    else remote.schedulable = enabled;
  });
  return { create, read, write };
}

async function toggle(action: ListingToggle['action']): Promise<ListingToggle> {
  const { db, schema } = database;
  const row = await db.select().from(schema.siteChannels).where(eq(schema.siteChannels.siteId, input.siteId)).get();
  return { action, siteId: input.siteId, siteChannelId: row!.id };
}

async function execute(action: ListingCreate | ListingToggle) {
  return ops.executeListing((await ops.previewListing(action)).planId);
}

describe('single-resource listing authorization', () => {
  it('binds one disabled resource after readback, enabling only the confirmed ID', async () => {
    const { db, schema } = database;
    const { create, write } = mockSite();
    const plan = await ops.previewListing(input);
    expect(plan.baseUrl).toBe(baseUrl);
    expect(plan.warnings.join(' ')).toContain('重复');
    expect(create).not.toHaveBeenCalled();
    expect(await db.select().from(schema.siteTokenListings).all()).toHaveLength(0);
    const result = await ops.executeListing(plan.planId);
    expect(result).toMatchObject({ status: 'succeeded', externalId: '22' });
    expect(create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ token: fakeToken, baseUrl }));
    await expect(ops.executeListing(plan.planId)).rejects.toThrow('预览');
    await expect(ops.previewListing(input)).rejects.toThrow('已有');
    expect(create).toHaveBeenCalledTimes(1);
    expect(await execute(await toggle('enable'))).toMatchObject({ status: 'succeeded' });
    expect(write).toHaveBeenCalledWith(expect.anything(), '22', true);
    const records = await db.select().from(schema.siteTokenListings).all();
    expect(records).toMatchObject([{ source: 'receipt', state: 'bound', externalId: '22', tokenId: input.tokenId }]);
    const log = JSON.stringify([plan, result, records, await db.select().from(schema.siteListingOperations).all()]);
    expect(log).not.toContain(fakeToken);
    expect(log).not.toContain(fakeAdmin);
  });

  it('rejects arbitrary endpoints, credentials, invalid mappings and omitted group or version', async () => {
    const { create } = mockSite();
    for (const extra of [{ baseUrl: 'https://example.test' }, { token: 'input' }, { groups: [] },
      { tokenRevision: undefined }, { mapping: { chat: 'forbidden' } }, { mapping: { extra: 'alpha' } }]) {
      await expect(ops.previewListing({ ...input, ...extra } as ListingCreate)).rejects.toThrow();
    }
    expect(create).not.toHaveBeenCalled();
  });

  it('invalidates plans after an owner, token, target, credential or endpoint change', async () => {
    const { db, schema } = database;
    const { create } = mockSite();
    async function rejectsAfter(change: () => Promise<unknown>) {
      const plan = await ops.previewListing(input);
      await change();
      await expect(ops.executeListing(plan.planId)).rejects.toThrow();
    }
    await rejectsAfter(() => db.update(schema.sites).set({ url: 'https://other.example.test' }).where(eq(schema.sites.id, input.siteId)).run());
    await rejectsAfter(() => db.update(schema.siteApiEndpoints).set({ url: 'https://other.example.test/api' }).run());
    await rejectsAfter(() => db.update(schema.siteAdminCredentials).set({ status: 'invalid' }).run());
    await db.update(schema.siteAdminCredentials).set({ status: 'verified' }).run();
    await rejectsAfter(() => db.update(schema.accounts).set({ identityRevision: 2 }).run());
    await db.update(schema.accounts).set({ identityRevision: 1 }).run();
    await rejectsAfter(() => db.update(schema.accountTokens).set({ revision: 2 }).run());
    expect(create).not.toHaveBeenCalled();
  });

  it('refuses a second reservation for a manual registration even without a reservation key', async () => {
    const { db, schema } = database;
    const { create } = mockSite();
    const first = await ops.previewListing(input);
    await db.insert(schema.siteTokenListings).values({
      siteId: input.siteId, siteUrl: targetUrl, entityKind: 'channel', source: 'manual', externalId: '42',
      tokenId: input.tokenId, tokenRevision: 1, accountIdentityRevision: 1, state: 'bound', operationId: 'registration',
    }).run();
    await expect(ops.executeListing(first.planId)).rejects.toThrow('已有');
    expect(create).not.toHaveBeenCalled();
  });

  it('serializes concurrent plans for the same token revision through one durable reservation', async () => {
    const { create } = mockSite();
    const first = await ops.previewListing(input);
    const second = await ops.previewListing(input);
    const results = await Promise.allSettled([ops.executeListing(first.planId), ops.executeListing(second.planId)]);
    expect(results.filter((entry) => entry.status === 'fulfilled')).toHaveLength(1);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it.each(['timeout', 'missing-id', 'read-failed', 'config-drift', 'repointed'])('keeps %s pending without exposing credentials or retrying', async (scenario) => {
    const { db, schema } = database;
    const { create, read } = mockSite();
    if (scenario === 'timeout') create.mockRejectedValue(new Error(fakeToken));
    if (scenario === 'missing-id') create.mockResolvedValue({ externalId: '' });
    if (scenario === 'read-failed') read.mockRejectedValue(new adapter.SiteChannelUpstreamError('unauthorized', fakeAdmin, 401));
    if (scenario === 'config-drift') remote.groups = ['other'];
    if (scenario === 'repointed') create.mockImplementation(async () => {
      await db.update(schema.sites).set({ url: 'https://other.example.test' }).where(eq(schema.sites.id, input.siteId)).run();
      return { externalId: '22' };
    });
    const result = await execute(input);
    expect(result.status).toBe('pending');
    const rows = await db.select().from(schema.siteTokenListings).all();
    expect(rows).toMatchObject([{ state: 'pending', reservationKey: `${input.siteId}:${input.tokenId}:1`,
      externalId: ['timeout', 'missing-id'].includes(scenario) ? null : '22' }]);
    const log = JSON.stringify([result, rows, await db.select().from(schema.siteListingOperations).all()]);
    expect(log).not.toContain(fakeToken);
    expect(log).not.toContain(fakeAdmin);
    await expect(ops.previewListing(input)).rejects.toThrow('已有');
    expect(create).toHaveBeenCalledTimes(1);
    expect(await db.select().from(schema.siteChannels).all()).toHaveLength(0);
  });

  it('releases only a definitive write denial and requires a fresh plan for a retry', async () => {
    const { create } = mockSite();
    create.mockRejectedValueOnce(new adapter.SiteChannelUpstreamError('insufficient_permission', fakeToken, 403));
    expect(await execute(input)).toMatchObject({ status: 'failed' });
    expect(await execute(input)).toMatchObject({ status: 'succeeded' });
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('handles a sub2api static account as immediately schedulable and preserves its account state', async () => {
    const { db, schema } = database;
    await db.update(schema.sites).set({ platform: 'sub2api' }).where(eq(schema.sites.id, input.siteId)).run();
    await db.update(schema.siteAdminCredentials).set({ authKind: 'sub2api-admin-key' }).run();
    delete input.channelType;
    input.platform = 'openai';
    input.groups = ['7'];
    remote = adapter.normalizeSub2ApiAccount({ id: 128, name: input.name, type: 'apikey', platform: 'openai',
      status: 'active', group_ids: [7], schedulable: true, priority: 0, concurrency: 1,
      credentials: { base_url: baseUrl, model_mapping: input.mapping } });
    const { write } = mockSite('sub2api');
    const plan = await ops.previewListing(input);
    expect(plan.warnings.join(' ')).toContain('立即');
    expect(await ops.executeListing(plan.planId)).toMatchObject({ status: 'succeeded' });
    expect(await execute(await toggle('disable'))).toMatchObject({ status: 'succeeded' });
    expect(write).toHaveBeenCalledWith(expect.anything(), '128', false);
    expect(remote.status).toBe('enabled');
    remote.cooldownUntil = new Date(Date.now() + 60_000).toISOString();
    await expect(ops.previewListing(await toggle('enable'))).rejects.toThrow('保护');
  });

  it('can disable an existing independent object, but never blindly enables an externally disabled one', async () => {
    const { write } = mockSite();
    await sync.persistSiteChannelResource(input.siteId, remote);
    await expect(ops.previewListing(await toggle('enable'))).rejects.toThrow('仅能恢复');
    remote.status = 'enabled';
    await sync.persistSiteChannelResource(input.siteId, remote);
    expect(await execute(await toggle('disable'))).toMatchObject({ status: 'succeeded' });
    expect(await execute(await toggle('enable'))).toMatchObject({ status: 'succeeded' });
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('allows stopping a managed object after its upstream token was disabled, but blocks recovery', async () => {
    const { db, schema } = database;
    const { write } = mockSite();
    await execute(input);
    await execute(await toggle('enable'));
    await db.update(schema.accountTokens).set({ enabled: false }).where(eq(schema.accountTokens.id, input.tokenId)).run();
    expect(await execute(await toggle('disable'))).toMatchObject({ status: 'succeeded' });
    await expect(ops.previewListing(await toggle('enable'))).rejects.toThrow('不可用');
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('reserves a version before dispatch and never adopts a pre-existing ID from a duplicate receipt', async () => {
    const { db, schema } = database;
    const { create, read } = mockSite();
    await sync.persistSiteChannelResource(input.siteId, remote);
    let reserved = false;
    create.mockImplementation(async () => {
      const row = await db.select().from(schema.siteTokenListings).get();
      const audit = await db.select().from(schema.siteListingOperations).get();
      reserved = row?.state === 'pending' && !!row.reservationKey && audit?.status === 'pending'
        && row.operationId === audit.operationId;
      return { externalId: remote.externalId };
    });
    expect(await execute(input)).toMatchObject({ status: 'pending', externalId: null });
    expect(reserved).toBe(true);
    expect(read).not.toHaveBeenCalled();
    expect(await db.select().from(schema.siteTokenListings).get()).toMatchObject({ state: 'pending', externalId: null });
  });

  it('stops unknown toggle results from being replayed after a failed readback', async () => {
    const { write } = mockSite();
    remote.status = 'enabled';
    await sync.persistSiteChannelResource(input.siteId, remote);
    write.mockResolvedValue(undefined);
    const action = await toggle('disable');
    expect(await execute(action)).toMatchObject({ status: 'pending', externalId: '22' });
    await expect(ops.previewListing(action)).rejects.toThrow('未决');
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('does not redirect a creation to a sanitized host when a registered endpoint is unsafe', async () => {
    const { db, schema } = database;
    const { create } = mockSite();
    await db.update(schema.siteApiEndpoints).set({ url: baseUrl + '?token=private' }).run();
    await expect(ops.previewListing(input)).rejects.toThrow('地址');
    await db.update(schema.siteApiEndpoints).set({ url: baseUrl + '/private-path' }).run();
    await expect(ops.previewListing(input)).rejects.toThrow('地址');
    expect(create).not.toHaveBeenCalled();
  });

  it('checks the source again after reading the remote object and before reopening traffic', async () => {
    const { db, schema } = database;
    const { read, write } = mockSite();
    await execute(input);
    const preview = await ops.previewListing(await toggle('enable'));
    read.mockImplementationOnce(async () => {
      await db.update(schema.accountTokens).set({ enabled: false }).where(eq(schema.accountTokens.id, input.tokenId)).run();
      return structuredClone(remote);
    });
    await expect(ops.executeListing(preview.planId)).rejects.toThrow('不可用');
    expect(write).not.toHaveBeenCalled();
  });

  it('blocks cross-site, multi-key, auto-protected, drifted and expired previews before a write', async () => {
    const { write } = mockSite();
    remote.status = 'enabled';
    await sync.persistSiteChannelResource(input.siteId, remote);
    const action = await toggle('disable');
    await expect(ops.previewListing({ ...action, siteId: upstreamId })).rejects.toThrow();
    const plan = await ops.previewListing(action);
    remote.name = 'changed';
    await expect(ops.executeListing(plan.planId)).rejects.toThrow('快照');
    remote.name = input.name;
    remote.raw.is_multi_key = true;
    await expect(ops.previewListing(action)).rejects.toThrow('多 Key');
    remote.raw.is_multi_key = false;
    remote.status = 'auto-disabled';
    await expect(ops.previewListing(action)).rejects.toThrow('保护');
    remote.status = 'enabled';
    const expires = await ops.previewListing(action);
    vi.setSystemTime(new Date(expires.expiresAt));
    await expect(ops.executeListing(expires.planId)).rejects.toThrow('预览');
    expect(write).not.toHaveBeenCalled();
  });
});
