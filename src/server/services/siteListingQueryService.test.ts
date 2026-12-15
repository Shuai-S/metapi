import { migrateTestDb } from '../test-fixtures/tempDb.js';
import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

let database: typeof import('../db/index.js');
let service: typeof import('./siteListingQueryService.js');

beforeAll(async () => {
  database = await migrateTestDb();
  service = await import('./siteListingQueryService.js');
});

const target = { id: 1, name: '本站', role: 'own', platform: 'new-api', url: 'https://target.example' };
const first = { siteChannelId: 11, tokenId: 31, tokenRevision: 1 };
const receipt = { siteId: 1, siteUrl: target.url, externalId: '102', entityKind: 'channel', tokenId: 32,
  tokenRevision: 1, accountIdentityRevision: 1, source: 'receipt', state: 'bound', operationId: 'create-32', reservationKey: '1:32:1' } as const;

beforeEach(async () => {
  const { db, schema } = database;
  await db.delete(schema.siteListingOperations).run();
  await db.delete(schema.sites).run();
  await db.insert(schema.sites).values([target, { ...target, id: 2, url: 'https://second.example' },
    { id: 3, name: '上游', role: 'upstream', platform: 'new-api', url: 'https://up.example' }]).run();
  await db.insert(schema.accounts).values([21, 22].map((id) => ({ id, siteId: 3, username: `A${id}`, accessToken: 'private-login' }))).run();
  await db.insert(schema.accountTokenGroups).values([21, 22].map((accountId) => ({
    id: accountId + 20, siteId: 3, accountId, groupValue: 'g', name: '同名组',
  }))).run();
  await db.insert(schema.accountTokens).values([31, 32, 33, 34].map((id) => ({
    id, accountId: id === 33 ? 22 : 21, name: `K${id}`, token: 'private-token-' + id,
    groupRefId: id === 34 ? null : id === 33 ? 42 : 41, tokenGroup: id === 34 ? null : 'g',
  }))).run();
  await db.insert(schema.siteChannels).values([11, 12, 13].map((id) => ({
    id, siteId: id === 13 ? 2 : 1, entityKind: 'channel', externalId: id === 12 ? '102' : '101', name: `Resource ${id}`,
    status: id === 12 ? 'disabled' : 'enabled', models: JSON.stringify(['chat', 'alt', 'beta', 'legacy']),
    raw: JSON.stringify({ model_mapping: { chat: 'alpha', alt: 'alpha' }, key: 'private-raw' }),
  }))).run();
});

describe('上架库存和来源', () => {
  it('从完整库存出发，对同名站点、同名组、未绑定、未决记录和禁用项分别计数', async () => {
    const { db, schema } = database;
    await db.update(schema.accountTokens).set({ enabled: false }).where(eq(schema.accountTokens.id, 34)).run();
    await db.insert(schema.siteTokenListings).values([receipt, { ...receipt, tokenId: 33, externalId: null,
      operationId: 'pending-33', reservationKey: '1:33:1', state: 'pending' }]).run();
    await service.registerListing(first);
    const inventory = await service.getListingInventory({ siteId: 1, state: 'pending', pageSize: 1 });
    expect(inventory.counts).toEqual({ total: 4, enabled: 1, disabled: 1, none: 1, pending: 1, duplicate: 0 });
    expect(inventory.total).toBe(1);
    expect(inventory.items[0]).toMatchObject({ tokenId: 33, evidence: 'pending', positions: [{ siteChannelId: null }] });
    const summaries = await service.getListingSummaries([{ upstreamSiteId: 3 }, { accountId: 21 }, { groupId: 41 },
      { accountId: 22, groupValue: 'g' }, { tokenId: 31 }]);
    expect(summaries.map(({ ownSites }) => ownSites[0].total)).toEqual([3, 2, 2, 1, 1]);
    expect(summaries[0].ownSites).toMatchObject([{ siteId: 1, enabled: 1, disabled: 1, recorded: 2, pending: 1 },
      { siteId: 2, recorded: 0, pending: 0 }]);
    expect(summaries[3].ownSites[0]).toMatchObject({ recorded: 0, pending: 1 });
    expect((await service.getListingInventory({ siteId: 1, accountId: 21, groupValue: '' })).items)
      .toMatchObject([{ tokenId: 34, usable: false, evidence: 'none' }]);
    expect((await service.getListingInventory({ siteId: 1, tokenId: 32 })).items)
      .toMatchObject([{ tokenId: 32, evidence: 'receipt', positions: [{ state: 'disabled' }] }]);
    expect(await service.listListingGroupChannelIds(41)).toEqual([11, 12]);
    expect(await service.listListingGroupChannelIds(42)).toEqual([]);
    expect((await service.loadListingSources([11, 12, 13])).has(13)).toBe(false);
    await expect(service.getListingInventory({ siteId: 3 })).rejects.toMatchObject({ code: 'SITE_NOT_OWN' });
  });

  it('上游令牌停用后仍可反查已投放的资源，但不计入可用覆盖率', async () => {
    const { db, schema } = database;
    await db.insert(schema.siteTokenListings).values(receipt).run();
    await db.update(schema.accountTokens).set({ enabled: false }).where(eq(schema.accountTokens.id, 32)).run();
    const [token, group] = await service.getListingSummaries([{ tokenId: 32 }, { groupId: 41 }]);
    expect(token.ownSites[0]).toMatchObject({ total: 0, recorded: 0, unavailableRecorded: 1 });
    expect(group.ownSites[0]).toMatchObject({ total: 1, recorded: 0, unavailableRecorded: 1 });
    expect(token.ownSites[1]).toMatchObject({ unavailableRecorded: 0 });
  });

  it('同版可登多处，一开一关按一把开启统计，解除首处后保留去重预留与审计', async () => {
    const { db, schema } = database;
    await service.registerListing(first);
    await service.registerListing({ ...first, siteChannelId: 12 });
    const inventory = await service.getListingInventory({ siteId: 1, state: 'duplicate' });
    expect(inventory.items).toHaveLength(1);
    expect(inventory.items[0].positions.map((item) => item.state)).toEqual(['enabled', 'disabled']);
    expect((await service.getListingSummaries([{ tokenId: 31 }]))[0].ownSites[0])
      .toMatchObject({ total: 1, recorded: 1, enabled: 1, disabled: 0 });
    const links = await service.loadListingSources([11, 12]);
    const id = links.get(11)![0].id;
    await service.releaseListing(id);
    await expect(service.releaseListing(id)).rejects.toMatchObject({ code: 'LISTING_NOT_MANUAL' });
    const rows = await db.select().from(schema.siteTokenListings).orderBy(schema.siteTokenListings.id).all();
    expect(rows).toMatchObject([{ state: 'released', reservationKey: null }, { state: 'bound', reservationKey: '1:31:1' }]);
    expect(await service.listListingGroupChannelIds(41)).toEqual([12]);
    await service.releaseListing(links.get(12)![0].id);
    expect(await service.listListingGroupChannelIds(41)).toEqual([]);
    expect(await db.select().from(schema.siteListingOperations).all()).toHaveLength(4);
  });

  it('并发登记同一资源只有一条成功，回执、未决及失效版本不能被人工覆盖或解除', async () => {
    const { db, schema } = database;
    const attempts = await Promise.allSettled([service.registerListing(first), service.registerListing({ ...first, tokenId: 33 })]);
    expect(attempts.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    await db.insert(schema.siteTokenListings).values([receipt, { ...receipt, tokenId: 34, externalId: null,
      operationId: 'pending-34', reservationKey: '1:34:1', state: 'pending' }]).run();
    for (const row of await db.select().from(schema.siteTokenListings).where(eq(schema.siteTokenListings.source, 'receipt')).all()) {
      await expect(service.releaseListing(row.id)).rejects.toMatchObject({ code: 'LISTING_NOT_MANUAL' });
    }
    await expect(service.registerListing({ ...first, siteChannelId: 12 })).rejects.toMatchObject({ code: 'LISTING_CONFLICT' });
    await expect(service.registerListing({ ...first, tokenRevision: 2 })).rejects.toMatchObject({ code: 'LISTING_TOKEN_CHANGED' });
    expect(await db.select().from(schema.siteListingOperations).all()).toHaveLength(1);
  });

  it('令牌换版、换号或删除后保留历史，不把新身份反查给旧位置；目标改址隔离旧记录', async () => {
    const { db, schema } = database;
    await service.registerListing(first);
    await db.insert(schema.siteTokenListings).values(receipt).run();
    await db.update(schema.accountTokens).set({ revision: 2, name: '替换后' }).where(eq(schema.accountTokens.id, 31)).run();
    expect((await service.getListingInventory({ siteId: 1, tokenId: 31 })).items[0].evidence).toBe('none');
    expect((await service.loadListingSources([11])).get(11)).toMatchObject([{ stale: true, tokenRevision: 1, groupId: null }]);
    expect((await service.compareListingModels(11))[0]).toMatchObject({ stale: true, modelSource: 'unknown', extra: [] });
    await db.update(schema.accounts).set({ identityRevision: 2 }).where(eq(schema.accounts.id, 21)).run();
    expect(await service.listListingGroupChannelIds(41)).toEqual([]);
    await db.delete(schema.accountTokens).where(eq(schema.accountTokens.id, 32)).run();
    expect((await service.loadListingSources([12])).get(12)).toMatchObject([{ stale: true, source: 'receipt' }]);
    await db.update(schema.sites).set({ url: 'https://other.example' }).where(eq(schema.sites.id, 1)).run();
    expect((await service.loadListingSources([11, 12])).size).toBe(0);
  });

  it('使用端点池并净化展示 URL，查询与模型结果不携带凭据和原始响应', async () => {
    const { db, schema } = database;
    await db.insert(schema.siteApiEndpoints).values({ siteId: 3, url: 'https://user:dummy@api.example:8443/v1?q=private-query#private-hash' }).run();
    await service.registerListing(first);
    const inventory = await service.getListingInventory({ siteId: 1 });
    expect(inventory.items[0].upstreamUrl).toBe('https://api.example:8443/v1');
    const links = await service.loadListingSources([11]);
    expect(JSON.stringify([inventory, ...links.values(), await service.compareListingModels(11)])).not.toContain('private-');
    expect((await service.getListingInventory({ siteId: 1, q: 'private-token' })).total).toBe(0);
    await db.update(schema.siteApiEndpoints).set({ enabled: false }).run();
    expect((await service.getListingInventory({ siteId: 1 })).items[0]).toMatchObject({ usable: false, upstreamUrl: null });
  });
});

describe('上架模型只读对比', () => {
  it('历史多 Key 快照禁止登记，账号的调度关闭、冷却和缺失均不冒充开启', async () => {
    const { db, schema } = database;
    const id = eq(schema.siteChannels.id, 11);
    await db.update(schema.siteChannels).set({ raw: JSON.stringify({ channel_info: { is_multi_key: true } }) }).where(id).run();
    await expect(service.registerListing(first)).rejects.toMatchObject({ code: 'LISTING_TARGET_INVALID' });
    await db.update(schema.siteChannels).set({ entityKind: 'account', accountType: 'apikey', raw: null, schedulable: false }).where(id).run();
    await service.registerListing(first);
    const inventory = async () => (await service.getListingInventory({ siteId: 1, tokenId: 31 })).items[0];
    expect((await inventory()).positions[0].state).toBe('disabled');
    await db.update(schema.siteChannels).set({ schedulable: true, cooldownUntil: '2999-01-01T00:00:00Z' }).where(id).run();
    expect((await inventory()).positions[0].state).toBe('unknown');
    await db.update(schema.siteChannels).set({ cooldownUntil: null }).where(id).run();
    expect((await inventory()).positions[0].state).toBe('enabled');
    await db.update(schema.siteChannels).set({ syncState: 'missing' }).where(id).run();
    expect(await inventory()).toMatchObject({ evidence: 'pending', positions: [{ stale: true, state: 'missing' }] });
  });

  it('只用旧快照中安全的映射和模型名，不能通过对比返回疑似凭据', async () => {
    const { db, schema } = database;
    const id = eq(schema.siteChannels.id, 11);
    await service.registerListing(first);
    await db.insert(schema.tokenModelAvailability).values({ tokenId: 31, modelName: 'alpha', available: true }).run();
    await db.update(schema.siteChannels).set({ raw: JSON.stringify({ model_mapping: JSON.stringify({ chat: 'alpha' }) }) }).where(id).run();
    expect((await service.compareListingModels(11))[0].rows[0]).toMatchObject({ status: 'matched', target: 'alpha' });
    await db.update(schema.siteChannels).set({ raw: JSON.stringify({ model_mapping: { chat: 'Bearer fake-sensitive' } }),
      models: JSON.stringify(['chat', 'sk-fake-sensitive']) }).where(id).run();
    const result = await service.compareListingModels(11);
    expect(result[0]).toMatchObject({ rows: [{ local: 'chat', status: 'unknown' }], extra: [] });
    expect(JSON.stringify(result)).not.toContain('fake-sensitive');
  });

  it('逐令牌发现优先于分组，按允许清单去重；多别名分别展示而同一上游 ID 只消耗一次', async () => {
    const { db, schema } = database;
    await service.registerListing(first);
    await db.insert(schema.siteTokenListings).values(receipt).run();
    await db.insert(schema.accountGroupModels).values([
      { siteId: 3, accountId: 21, groupValue: 'g', models: '["group-model","excluded"]' },
      { siteId: 3, accountId: 22, groupValue: 'g', models: '["other-user"]' },
    ]).run();
    await db.update(schema.accountTokens).set({ modelAllowlist: '["group-model"]' }).where(eq(schema.accountTokens.id, 32)).run();
    await db.update(schema.accountTokens).set({ modelAllowlist: '["alpha","beta","gamma","delta"]' }).where(eq(schema.accountTokens.id, 31)).run();
    await db.insert(schema.tokenModelAvailability).values(['alpha', 'beta', 'gamma', 'delta', 'excluded'].map((modelName) => ({
      tokenId: 31, modelName, available: true, checkedAt: '2026-10-12T12:30:00.000Z',
    }))).run();
    const comparisons = await service.compareListingModelsBatch([11, 12, 13]);
    expect(comparisons.get(11)).toMatchObject([{ tokenId: 31, modelSource: 'token',
      checkedAt: '2026-10-12T12:30:00.000Z', upstreamModels: ['alpha', 'beta', 'delta', 'gamma'],
      rows: [{ local: 'chat', target: 'alpha', status: 'matched' }, { local: 'alt', target: 'alpha', status: 'matched' },
        { local: 'beta', status: 'matched' }, { local: 'legacy', status: 'review' }], extra: ['delta', 'gamma'], excluded: ['excluded'] }]);
    expect(comparisons.get(12)).toMatchObject([{ tokenId: 32, modelSource: 'group', upstreamModels: ['group-model'], excluded: ['excluded'] }]);
    expect(comparisons.has(13)).toBe(false);
    expect((await service.getListingInventory({ siteId: 1, model: 'GaMmA' })).items).toMatchObject([{ tokenId: 31 }]);
    expect((await service.getListingInventory({ siteId: 1, accountId: 22 })).items[0].models).toEqual(['other-user']);
    expect((await service.getListingInventory({ siteId: 1, model: 'excluded' })).total).toBe(0);
  });

  it('未知、非法策略、空白名单和循环映射分别处理，不能把无法判定的覆盖当可补', async () => {
    const { db, schema } = database;
    await service.registerListing(first);
    expect((await service.compareListingModels(11))[0]).toMatchObject({ modelSource: 'unknown', extra: [] });
    await db.insert(schema.tokenModelAvailability).values({ tokenId: 31, modelName: 'alpha', available: true }).run();
    await db.update(schema.accountTokens).set({ modelAllowlist: '[]' }).where(eq(schema.accountTokens.id, 31)).run();
    expect((await service.compareListingModels(11))[0]).toMatchObject({ modelSource: 'token', upstreamModels: [], excluded: ['alpha'] });
    await db.update(schema.accountTokens).set({ modelAllowlist: '{' }).where(eq(schema.accountTokens.id, 31)).run();
    expect((await service.compareListingModels(11))[0]).toMatchObject({ modelSource: 'unknown', note: expect.stringContaining('异常') });
    await db.update(schema.accountTokens).set({ modelAllowlist: null }).where(eq(schema.accountTokens.id, 31)).run();
    await db.update(schema.siteChannels).set({ raw: JSON.stringify({ model_mapping: { chat: 'alt', alt: 'chat' } }) })
      .where(eq(schema.siteChannels.id, 11)).run();
    const result = (await service.compareListingModels(11))[0];
    expect(result.rows[0]).toMatchObject({ target: null, status: 'unknown' });
    expect(result.extra).toEqual([]);
  });
});
