import { randomUUID } from 'node:crypto';
import { and, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import type {
  ListingComparison, ListingInventory, ListingInventoryQuery, ListingInventoryRow, ListingLink, ListingPosition,
  ListingRegistration, ListingScope, ListingState, ListingSummary, ListingToken,
} from '../../shared/siteListings.js';
import { db, schema } from '../db/index.js';
import { nowIso } from '../shared/dateTime.js';
import { parsePositiveInteger } from '../shared/numbers.js';
import { normalizeTokenGroupValue } from '../shared/tokenGroupBinding.js';
import { asRecordOrEmpty, parseRecordOrEmpty } from '../shared/values.js';
import { isAccountTokenCurrentIdentity } from './accountTokenModelPolicy.js';
import { resolveSiteApiBaseUrl } from './siteApiEndpointService.js';
import { safeSiteResourceUrl, SiteChannelError } from './siteChannelAdminAdapter.js';
import { resourceLabel } from './siteChannelRemote/resourceConfig.js';
import { compareListingDirectory, loadListingModels, type ListingModelInput } from './siteListingModelService.js';

const { accountTokens: tokens, accounts, accountTokenGroups: groups, sites, siteChannels: channels, siteTokenListings: listings } = schema;
type Listing = typeof listings.$inferSelect;
type Channel = typeof channels.$inferSelect;
type Target = Pick<typeof sites.$inferSelect, 'id' | 'name' | 'url'>;
type TokenContext = ListingModelInput & { view: ListingToken; identityRevision: number };
type TokenRow = Pick<ListingModelInput, 'modelAllowlist'> & Omit<ListingToken, 'upstreamUrl' | 'usable'> & {
  url: string; identityRevision: number; accountIdentityRevision: number; identityStatus: string;
  siteStatus: string; accountStatus: string | null; oauthProvider: string | null; enabled: boolean | null; ready: number;
};

async function upstreamUrls(rows: TokenRow[]) {
  const urls = new Map<number, string | null>();
  const sources = new Map(rows.map((row) => [row.upstreamSiteId, row.url]));
  await Promise.all([...sources].map(async ([id, url]) => {
    // 选择器只用 id 和 url，避免为了解析地址读取站点凭据。
    const site = { id, url } as typeof sites.$inferSelect;
    urls.set(id, safeSiteResourceUrl(await resolveSiteApiBaseUrl(site)));
  }));
  return urls;
}

/** 仅投影令牌元数据，值和账号凭据都不离开数据库。分组必须归属同一账号和上游站点。 */
async function loadTokens(filter?: SQL): Promise<Map<number, TokenContext>> {
  const rows: TokenRow[] = await db.select({
    tokenId: tokens.id, tokenRevision: tokens.revision, tokenName: tokens.name, enabled: tokens.enabled,
    modelAllowlist: tokens.modelAllowlist, accountIdentityRevision: tokens.accountIdentityRevision, identityStatus: tokens.identityStatus,
    ready: sql<number>`case when ${tokens.valueStatus} = 'ready' and trim(${tokens.token}) <> ''
      and ${tokens.token} not like '%*%' and ${tokens.token} not like '%•%' then 1 else 0 end`,
    accountId: accounts.id, accountName: accounts.username, accountStatus: accounts.status,
    identityRevision: accounts.identityRevision, oauthProvider: accounts.oauthProvider,
    groupId: groups.id, groupName: groups.name,
    groupValue: sql<string | null>`case when ${tokens.groupRefId} is null then nullif(trim(${tokens.tokenGroup}), '') else ${groups.groupValue} end`,
    upstreamSiteId: sites.id, upstreamSiteName: sites.name, url: sites.url, siteStatus: sites.status,
  }).from(tokens).innerJoin(accounts, eq(tokens.accountId, accounts.id))
    .innerJoin(sites, eq(accounts.siteId, sites.id))
    .leftJoin(groups, and(eq(tokens.groupRefId, groups.id), eq(groups.accountId, accounts.id), eq(groups.siteId, sites.id)))
    .where(and(eq(sites.role, 'upstream'), filter)).orderBy(tokens.id).all();
  const urls = await upstreamUrls(rows);
  const result = new Map<number, TokenContext>();
  for (const row of rows) {
    const current = row.identityStatus === 'active' && isAccountTokenCurrentIdentity(row, { id: row.accountId, identityRevision: row.identityRevision });
    const upstreamUrl = urls.get(row.upstreamSiteId) ?? null;
    const usable = current && !!row.enabled && Number(row.ready) === 1 && !row.oauthProvider
      && row.siteStatus === 'active' && row.accountStatus === 'active' && !!upstreamUrl;
    const view: ListingToken = {
      tokenId: row.tokenId, tokenName: resourceLabel(row.tokenName) ?? `令牌 #${row.tokenId}`, tokenRevision: row.tokenRevision,
      accountId: row.accountId, accountName: resourceLabel(row.accountName) ?? `账号 #${row.accountId}`,
      upstreamSiteId: row.upstreamSiteId, upstreamSiteName: resourceLabel(row.upstreamSiteName) ?? `站点 #${row.upstreamSiteId}`, upstreamUrl,
      groupId: row.groupId, groupName: resourceLabel(row.groupName), groupValue: resourceLabel(row.groupValue), usable,
    };
    result.set(row.tokenId, { view, current, identityRevision: row.identityRevision, tokenId: row.tokenId,
      accountId: row.accountId, groupValue: row.groupValue, modelAllowlist: row.modelAllowlist });
  }
  return result;
}

function isCurrent(listing: Listing, token: TokenContext | undefined): boolean {
  return !!token?.current && listing.tokenRevision === token.view.tokenRevision
    && listing.accountIdentityRevision === token.identityRevision;
}

function scoped(token: ListingToken, scope: Partial<ListingInventoryQuery>): boolean {
  return (scope.tokenId === undefined || token.tokenId === scope.tokenId)
    && (scope.accountId === undefined || token.accountId === scope.accountId)
    && (scope.upstreamSiteId === undefined || token.upstreamSiteId === scope.upstreamSiteId)
    && (scope.groupId === undefined || token.groupId === scope.groupId)
    && (scope.groupValue === undefined || normalizeTokenGroupValue(token.groupValue) === normalizeTokenGroupValue(scope.groupValue));
}

const targetFields = { id: sites.id, name: sites.name, url: sites.url };
const channelJoin = and(eq(channels.siteId, listings.siteId), eq(channels.entityKind, listings.entityKind),
  eq(channels.externalId, listings.externalId));
type Observation = Pick<Channel, 'id' | 'name' | 'status' | 'schedulable' | 'syncState' | 'entityKind' | 'cooldownUntil'>;
type Location = { listing: Listing; targetUrl: string; channel: Observation | null };

function resourceState(channel: Observation | null): ListingState {
  if (!channel) return 'unknown';
  if (channel.syncState === 'missing') return 'missing';
  if (channel.syncState !== 'present') return 'unknown';
  if (channel.status === 'disabled' || channel.status === 'auto-disabled') return 'disabled';
  if (channel.status !== 'enabled') return 'unknown';
  if (channel.entityKind === 'account') {
    if (channel.schedulable == null) return 'unknown';
    if (!channel.schedulable) return 'disabled';
    if (channel.cooldownUntil && Date.parse(channel.cooldownUntil) > Date.now()) return 'unknown';
  }
  return 'enabled';
}

/** 以目标实例、对象类型及远端 ID 定位；左联保证没有回执 ID 的未决操作也可见。 */
async function loadLocations(filter?: SQL): Promise<Location[]> {
  const rows: Location[] = await db.select({ listing: listings, targetUrl: sites.url, channel: {
    id: channels.id, name: channels.name, status: channels.status, schedulable: channels.schedulable,
    syncState: channels.syncState, entityKind: channels.entityKind, cooldownUntil: channels.cooldownUntil,
  } }).from(listings).innerJoin(sites, eq(sites.id, listings.siteId)).leftJoin(channels, channelJoin)
    .where(and(eq(sites.role, 'own'), inArray(listings.state, ['pending', 'bound']), filter))
    .orderBy(listings.id).all();
  return rows.filter(({ listing, targetUrl }) => listing.siteUrl === targetUrl);
}

type SitePositions = Map<number, ListingPosition[]>;
function indexPositions(rows: Location[], subjects: Map<number, TokenContext>) {
  const result = new Map<number, SitePositions>();
  for (const { listing, channel } of rows) {
    if (!isCurrent(listing, subjects.get(listing.tokenId))) continue;
    const sitesByToken = result.get(listing.tokenId) ?? new Map<number, ListingPosition[]>();
    const positions = sitesByToken.get(listing.siteId) ?? [];
    const pending = listing.state === 'pending';
    positions.push({
      siteChannelId: channel?.id ?? null, externalId: listing.externalId, name: resourceLabel(channel?.name) ?? '等待核对',
      kind: listing.entityKind === 'account' ? 'account' : 'channel', source: pending ? 'pending' : listing.source,
      state: pending ? 'unknown' : resourceState(channel), stale: !pending && channel?.syncState !== 'present',
    });
    sitesByToken.set(listing.siteId, positions);
    result.set(listing.tokenId, sitesByToken);
  }
  return result;
}

function classify(positions: ListingPosition[]) {
  const bound = positions.filter((position) => position.source !== 'pending');
  const evidence: ListingInventoryRow['evidence'] = positions.some((p) => p.source === 'pending' || p.stale) ? 'pending'
    : positions.some((p) => p.source === 'receipt') ? 'receipt' : bound.length ? 'manual' : 'none';
  const state: 'none' | 'enabled' | 'disabled' | 'pending' = !positions.length ? 'none' : evidence === 'pending' ? 'pending'
    : bound.some((p) => p.state === 'enabled') ? 'enabled'
      : bound.every((p) => p.state === 'disabled') ? 'disabled' : 'pending';
  return { evidence, state, duplicate: bound.length > 1, recorded: bound.length > 0 } as const;
}

export async function getListingInventory(query: ListingInventoryQuery): Promise<ListingInventory> {
  const target: Target | undefined = await db.select(targetFields).from(sites)
    .where(and(eq(sites.id, query.siteId), eq(sites.role, 'own'))).get();
  if (!target) throw new SiteChannelError('SITE_NOT_OWN', '请选择自营站点');
  const subjects = await loadTokens(and(
    query.tokenId !== undefined ? eq(tokens.id, query.tokenId) : undefined,
    query.accountId !== undefined ? eq(accounts.id, query.accountId) : undefined,
    query.upstreamSiteId !== undefined ? eq(sites.id, query.upstreamSiteId) : undefined,
    query.groupId !== undefined ? eq(groups.id, query.groupId) : undefined,
  ));
  const page = parsePositiveInteger(query.page) ?? 1;
  const pageSize = Math.min(100, parsePositiveInteger(query.pageSize) ?? 20);
  const q = query.q?.trim().toLowerCase();
  const model = query.model?.trim().toLowerCase();
  const source = [...subjects.values()].filter(({ view }) => scoped(view, query) && (!q || [
    view.tokenName, view.upstreamSiteName, view.accountName, view.groupName, view.groupValue, `#${view.tokenId}`,
  ].some((text) => text?.toLowerCase().includes(q))));
  const positions = indexPositions(await loadLocations(and(eq(listings.siteId, target.id),
    query.tokenId !== undefined ? eq(listings.tokenId, query.tokenId) : undefined)), subjects);
  const models = model ? await loadListingModels(source) : null;
  const counts = { total: 0, enabled: 0, disabled: 0, none: 0, pending: 0, duplicate: 0 };
  const matches: ListingInventoryRow[] = [];
  for (const { view } of source) {
    if (model && !models?.get(view.tokenId)?.upstreamModels.some((id) => id.toLowerCase().includes(model))) continue;
    const locations = positions.get(view.tokenId)?.get(target.id) ?? [];
    const { state, evidence, duplicate } = classify(locations);
    counts.total++;
    counts[state]++;
    if (duplicate) counts.duplicate++;
    if (query.state && query.state !== state && query.state !== evidence && !(query.state === 'duplicate' && duplicate)) continue;
    matches.push({ ...view, positions: locations, evidence, models: [], modelSource: 'unknown' });
  }
  const items = matches.slice((page - 1) * pageSize, page * pageSize);
  const directories = models ?? await loadListingModels(items.map((item) => subjects.get(item.tokenId)!));
  for (const item of items) {
    const directory = directories.get(item.tokenId);
    item.models = directory?.upstreamModels ?? [];
    item.modelSource = directory?.modelSource ?? 'unknown';
  }
  return { items, total: matches.length, page, pageSize, counts };
}

export async function getListingSummaries(scopes: ListingScope[]): Promise<ListingSummary[]> {
  if (!scopes.length) return [];
  const targets: Target[] = await db.select(targetFields).from(sites).where(eq(sites.role, 'own')).orderBy(sites.id).all();
  if (!targets.length) return scopes.map((scope) => ({ scope, ownSites: [] }));
  const subjects = await loadTokens(or(...scopes.map((scope) => {
    if ('tokenId' in scope) return eq(tokens.id, scope.tokenId);
    if ('groupId' in scope) return eq(groups.id, scope.groupId);
    if ('accountId' in scope) return eq(accounts.id, scope.accountId);
    return eq(sites.id, scope.upstreamSiteId);
  })));
  const positions = indexPositions(await loadLocations(subjects.size <= 500 ? inArray(listings.tokenId, [...subjects.keys()]) : undefined), subjects);
  // 停用或失效的上游来源仍有排障价值，单列实际去向，不污染可用库存的分母。
  const inventory = [...subjects.values()];
  return scopes.map((scope) => {
    const selection = inventory.filter(({ view }) => scoped(view, scope));
    const total = selection.filter(({ view }) => view.usable).length;
    const ownSites = targets.map(({ id, name }) => {
      const summary = { siteId: id, siteName: resourceLabel(name) ?? `站点 #${id}`, recorded: 0, enabled: 0, disabled: 0, pending: 0, total, unavailableRecorded: 0 };
      for (const { tokenId, view } of selection) {
        const locations = positions.get(tokenId)?.get(id);
        if (!locations) continue;
        const { recorded, state } = classify(locations);
        if (!view.usable) {
          if (recorded) summary.unavailableRecorded++;
          if (state === 'pending') summary.pending++;
          continue;
        }
        if (recorded) summary.recorded++;
        if (state !== 'none') summary[state]++;
      }
      return summary;
    });
    return { scope, ownSites };
  });
}

async function listingSources(ids: number[]) {
  const links = new Map<number, ListingLink[]>();
  const contexts = new Map<number, TokenContext>();
  if (!ids.length) return { links, contexts };
  const rows = await loadLocations(and(eq(listings.state, 'bound'), inArray(channels.id, ids)));
  if (!rows.length) return { links, contexts };
  const sourceIds = [...new Set(rows.map(({ listing }) => listing.tokenId))];
  const subjects = await loadTokens(inArray(tokens.id, sourceIds));
  for (const { listing, channel } of rows) {
    if (!channel) continue;
    const token = subjects.get(listing.tokenId);
    const current = isCurrent(listing, token);
    if (current && token) contexts.set(listing.tokenId, token);
    // 令牌/账号已替换或已删除时，不能把新身份、分组和地址套给旧收据。
    const view: ListingToken = current && token ? token.view : {
      tokenId: listing.tokenId, tokenRevision: listing.tokenRevision, tokenName: `历史令牌 #${listing.tokenId}`,
      accountId: 0, accountName: '原账号待核对', upstreamSiteId: 0, upstreamSiteName: '原来源待核对',
      groupId: null, groupName: null, groupValue: null, usable: false, upstreamUrl: null,
    };
    const bucket = links.get(channel.id) ?? [];
    bucket.push({ ...view, id: listing.id, source: listing.source, createdAt: listing.createdAt,
      stale: !current || channel.syncState !== 'present' });
    links.set(channel.id, bucket);
  }
  return { links, contexts };
}

export async function loadListingSources(ids: number[]): Promise<Map<number, ListingLink[]>> {
  return (await listingSources(ids)).links;
}

export async function loadChannelListingDetails(siteChannelIds: number[]) {
  const result = new Map<number, ListingComparison[]>();
  const { links, contexts } = await listingSources(siteChannelIds);
  if (!links.size) return { sources: links, comparisons: result };
  const snapshots: Pick<Channel, 'id' | 'models' | 'raw' | 'entityKind' | 'modelsError'>[] = await db.select({
    id: channels.id, models: channels.models, raw: channels.raw, entityKind: channels.entityKind, modelsError: channels.modelsError,
  }).from(channels).where(inArray(channels.id, [...links.keys()])).all();
  const directories = await loadListingModels([...contexts.values()]);
  for (const snapshot of snapshots) {
    result.set(snapshot.id, (links.get(snapshot.id) ?? []).map((source) =>
      compareListingDirectory(snapshot, source, directories.get(source.tokenId))));
  }
  return { sources: links, comparisons: result };
}

export async function compareListingModelsBatch(siteChannelIds: number[]): Promise<Map<number, ListingComparison[]>> {
  return (await loadChannelListingDetails(siteChannelIds)).comparisons;
}

export async function compareListingModels(siteChannelId: number): Promise<ListingComparison[]> {
  return (await compareListingModelsBatch([siteChannelId])).get(siteChannelId) ?? [];
}

export async function listListingGroupChannelIds(groupId: number): Promise<number[]> {
  const group = await db.select({ id: groups.id }).from(groups).where(eq(groups.id, groupId)).get();
  if (!group) throw new SiteChannelError('TOKEN_GROUP_NOT_FOUND', '上游分组不存在', 404);
  const subjects = await loadTokens(eq(groups.id, groupId));
  if (!subjects.size) return [];
  const locations = await loadLocations(and(eq(listings.state, 'bound'), inArray(listings.tokenId, [...subjects.keys()])));
  const ids = new Set<number>();
  for (const { listing, channel } of locations) {
    if (channel && isCurrent(listing, subjects.get(listing.tokenId))) ids.add(channel.id);
  }
  return [...ids].sort((a, b) => a - b);
}

/** 同站的人工登记与解除串行化，先锁再读；唯一预留还会拦住并发远端创建。 */
async function lockTarget(database: typeof db, siteId: number): Promise<Target> {
  const own = and(eq(sites.id, siteId), eq(sites.role, 'own'));
  await database.update(sites).set({ sortOrder: sql`${sites.sortOrder}` }).where(own).run();
  const site: Target | undefined = await database.select(targetFields).from(sites).where(own).get();
  if (!site) throw new SiteChannelError('SITE_NOT_OWN', '请选择自营站点');
  return site;
}

async function audit(database: typeof db, row: Pick<Listing, 'siteId' | 'entityKind' | 'externalId' | 'tokenId'>,
  action: 'register' | 'release', operationId: string) {
  await database.insert(schema.siteListingOperations).values({
    operationId, siteId: row.siteId, entityKind: row.entityKind, externalId: row.externalId,
    tokenId: row.tokenId, action, status: 'succeeded',
  }).run();
}

export async function registerListing(input: ListingRegistration): Promise<void> {
  const target = await db.select({ siteId: channels.siteId }).from(channels).where(eq(channels.id, input.siteChannelId)).get();
  if (!target) throw new SiteChannelError('SITE_CHANNEL_NOT_FOUND', '资源快照不存在', 404);
  await db.transaction(async (database: typeof db) => {
    const site = await lockTarget(database, target.siteId);
    const channel = await database.select({ entityKind: channels.entityKind, externalId: channels.externalId,
      accountType: channels.accountType, raw: channels.raw }).from(channels).where(and(eq(channels.id, input.siteChannelId),
      eq(channels.siteId, site.id), eq(channels.syncState, 'present'))).get();
    const raw = parseRecordOrEmpty(channel?.raw);
    if (!channel?.externalId || !['account', 'channel'].includes(channel.entityKind)
      || (channel.entityKind === 'account' && channel.accountType !== 'apikey')
      || raw.is_multi_key === true || asRecordOrEmpty(raw.channel_info).is_multi_key === true) {
      throw new SiteChannelError('LISTING_TARGET_INVALID', '请选择仍在本站的单 Key 渠道或静态 Key 账号', 409);
    }
    const token = await database.select({ accountIdentityRevision: tokens.accountIdentityRevision, oauthProvider: accounts.oauthProvider })
      .from(tokens).innerJoin(accounts, eq(accounts.id, tokens.accountId)).innerJoin(sites, eq(sites.id, accounts.siteId))
      .where(and(eq(tokens.id, input.tokenId), eq(tokens.revision, input.tokenRevision), eq(tokens.identityStatus, 'active'),
        eq(tokens.accountIdentityRevision, accounts.identityRevision), eq(sites.role, 'upstream'))).get();
    if (!token || token.oauthProvider) throw new SiteChannelError('LISTING_TOKEN_CHANGED', '上游令牌或账号身份已变化，请刷新', 409);
    const conflicts: Listing[] = await database.select().from(listings).where(and(eq(listings.siteId, site.id),
      inArray(listings.state, ['pending', 'bound']), or(
        and(eq(listings.entityKind, channel.entityKind), eq(listings.externalId, channel.externalId)),
        and(eq(listings.tokenId, input.tokenId), eq(listings.tokenRevision, input.tokenRevision)),
      ))).all();
    if (conflicts.some((row) => row.siteUrl !== site.url || row.state === 'pending'
      || (row.entityKind === channel.entityKind && row.externalId === channel.externalId))) {
      throw new SiteChannelError('LISTING_CONFLICT', '该资源已有来源记录，或存在待核对操作', 409);
    }
    const row = { siteId: site.id, siteUrl: site.url, entityKind: channel.entityKind, externalId: channel.externalId,
      tokenId: input.tokenId, tokenRevision: input.tokenRevision, accountIdentityRevision: token.accountIdentityRevision,
      operationId: randomUUID(), reservationKey: conflicts.some((item) => item.reservationKey) ? null
        : `${site.id}:${input.tokenId}:${input.tokenRevision}` };
    await database.insert(listings).values({ ...row, source: 'manual', state: 'bound' }).run();
    await audit(database, row, 'register', row.operationId);
  });
}

export async function releaseListing(id: number): Promise<void> {
  const target = await db.select({ siteId: listings.siteId }).from(listings).where(eq(listings.id, id)).get();
  if (!target) throw new SiteChannelError('LISTING_NOT_FOUND', '登记记录不存在', 404);
  await db.transaction(async (database: typeof db) => {
    const site = await lockTarget(database, target.siteId);
    const row: Listing | undefined = await database.select().from(listings).where(eq(listings.id, id)).get();
    if (!row || row.siteUrl !== site.url || row.source !== 'manual' || row.state !== 'bound') {
      throw new SiteChannelError('LISTING_NOT_MANUAL', '仅可解除当前站点已生效的人工登记', 409);
    }
    await database.update(listings).set({ state: 'released', reservationKey: null, updatedAt: nowIso() })
      .where(eq(listings.id, id)).run();
    if (row.reservationKey) {
      const next = await database.select({ id: listings.id }).from(listings).where(and(eq(listings.siteId, row.siteId),
        eq(listings.tokenId, row.tokenId), eq(listings.tokenRevision, row.tokenRevision), eq(listings.state, 'bound')))
        .orderBy(listings.id).limit(1).get();
      if (next) await database.update(listings).set({ reservationKey: row.reservationKey }).where(eq(listings.id, next.id)).run();
    }
    await audit(database, row, 'release', randomUUID());
  });
}
