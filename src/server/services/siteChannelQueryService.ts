import { and, desc, eq, inArray, like, or, sql } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import type { ListingComparison, ListingLink } from '../../shared/siteListings.js';
import { isRecord, parseJsonSafe } from '../shared/values.js';
import { resourceLabel, resourceProtocolUrls } from './siteChannelRemote/resourceConfig.js';
import { safeSiteResourceUrl, SiteChannelError } from './siteChannelAdminAdapter.js';
import { loadChannelListingDetails, listListingGroupChannelIds, loadListingSources } from './siteListingQueryService.js';
import {
  getOwnSiteOrThrow,
  getSiteCredentialView,
  type SiteChannelCredentialView,
} from './siteChannelCredentialService.js';

export type SiteChannelRowView = {
  id: number;
  siteId: number;
  externalId: string;
  entityKind: string;
  name: string;
  status: string;
  groups: string[];
  models: string[];
  modelCount: number;
  keyMasked: string | null;
  billingMode: string | null;
  platform: string | null;
  accountType: string | null;
  schedulable: boolean | null;
  concurrency: number | null;
  priority: number | null;
  rateMultiplier: number | null;
  cooldownUntil: string | null;
  lastUsedAt: string | null;
  modelsError: string | null;
  modelsFetchedAt: string | null;
  modelsFailedRounds: number;
  syncState: string;
  missingRounds: number;
  lastSeenAt: string | null;
  updatedAt: string | null;
  upstreamUrl: string | null;
  protocolUrls: Record<string, string>;
  isMultiKey: boolean;
  sources: ListingLink[];
  comparisons: ListingComparison[];
};

export type SiteChannelDetailView = SiteChannelRowView & {
  upstreamUpdatedAt: string | null;
  firstSeenAt: string | null;
};

export type SiteChannelPageView = {
  items: SiteChannelRowView[];
  total: number;
  page: number;
  pageSize: number;
};

export type SiteChannelSiteView = {
  siteId: number;
  name: string;
  url: string;
  platform: string | null;
  credential: SiteChannelCredentialView | null;
  channelCount: number;
  linkCount: number;
  missingCount: number;
  lastSyncedAt: string | null;
};

export type SiteChannelListQuery = {
  source?: 'manual' | 'receipt' | 'none';
  status?: string;
  q?: string;
  page: number;
  pageSize: number;
};

type ChannelRow = typeof schema.siteChannels.$inferSelect;

const STATUS_FILTER_FIELDS = new Set(['present', 'missing']);
const MAX_PAGE_SIZE = 100;

function toStringArray(value: string | null): string[] {
  const parsed = parseJsonSafe<unknown>(value ?? '[]');
  if (!Array.isArray(parsed)) return [];
  return parsed.map((item) => resourceLabel(String(item))).filter((item): item is string => !!item);
}

function toChannelRowView(channel: ChannelRow, sources: ListingLink[], comparisons: ListingComparison[]): SiteChannelRowView {
  const raw = parseJsonSafe<unknown>(channel.raw ?? 'null');
  const config = isRecord(raw) ? raw : {};
  const legacyInfo = isRecord(config.channel_info) ? config.channel_info : {};
  const credentials = isRecord(config.credentials) ? config.credentials : {};
  return {
    id: Number(channel.id),
    siteId: Number(channel.siteId),
    externalId: String(channel.externalId),
    entityKind: String(channel.entityKind),
    name: resourceLabel(channel.name) ?? `资源 #${channel.externalId}`,
    status: String(channel.status),
    groups: toStringArray(channel.groups),
    models: toStringArray(channel.models),
    modelCount: Number(channel.modelCount ?? 0),
    keyMasked: null,
    billingMode: channel.billingMode ?? null,
    platform: channel.platform ?? null,
    accountType: channel.accountType ?? null,
    schedulable: channel.schedulable ?? null,
    concurrency: channel.concurrency ?? null,
    priority: channel.priority ?? null,
    rateMultiplier: channel.rateMultiplier ?? null,
    cooldownUntil: channel.cooldownUntil ?? null,
    lastUsedAt: channel.lastUsedAt ?? null,
    modelsError: channel.modelsError ? '模型目录刷新失败' : null,
    modelsFetchedAt: channel.modelsFetchedAt ?? null,
    modelsFailedRounds: Number(channel.modelsFailedRounds ?? 0),
    syncState: String(channel.syncState),
    missingRounds: Number(channel.missingRounds ?? 0),
    lastSeenAt: channel.lastSeenAt ?? null,
    updatedAt: channel.updatedAt ?? null,
    upstreamUrl: safeSiteResourceUrl(config.base_url ?? credentials.base_url),
    protocolUrls: resourceProtocolUrls(config.api_base_urls ?? credentials.api_base_urls),
    isMultiKey: config.is_multi_key === true || legacyInfo.is_multi_key === true,
    sources,
    comparisons,
  };
}

async function projectChannels(rows: ChannelRow[]): Promise<SiteChannelRowView[]> {
  if (!rows.length) return [];
  const ids = rows.map((row) => Number(row.id));
  const { sources, comparisons } = await loadChannelListingDetails(ids);
  return rows.map((row) => toChannelRowView(row, sources.get(Number(row.id)) ?? [], comparisons.get(Number(row.id)) ?? []));
}

function normalizeListQuery(query: SiteChannelListQuery): SiteChannelListQuery {
  const page = Math.max(1, Math.trunc(query.page ?? 1));
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.trunc(query.pageSize ?? 20)));
  const status = String(query.status ?? '').trim();
  const q = String(query.q ?? '').trim();
  return { status, source: query.source, q, page, pageSize };
}

export async function listSiteChannelSites(): Promise<SiteChannelSiteView[]> {
  const sites = await db
    .select()
    .from(schema.sites)
    .where(eq(schema.sites.role, 'own'))
    .all();
  if (sites.length === 0) return [];
  const siteIds = sites.map((site) => Number(site.id));

  const channels = await db
    .select()
    .from(schema.siteChannels)
    .where(inArray(schema.siteChannels.siteId, siteIds))
    .all();
  const channelCountBySite = new Map<number, number>();
  const missingCountBySite = new Map<number, number>();
  const lastSyncedBySite = new Map<number, string>();
  for (const channel of channels) {
    const siteId = Number(channel.siteId);
    channelCountBySite.set(siteId, (channelCountBySite.get(siteId) ?? 0) + 1);
    if (String(channel.syncState) === 'missing') {
      missingCountBySite.set(siteId, (missingCountBySite.get(siteId) ?? 0) + 1);
    }
    const seen = channel.lastSeenAt ?? channel.updatedAt;
    if (seen) {
      const current = lastSyncedBySite.get(siteId);
      if (!current || String(seen) > current) lastSyncedBySite.set(siteId, String(seen));
    }
  }

  const present = channels.filter((row) => row.syncState === 'present');
  const sources = await loadListingSources(present.map((row) => Number(row.id)));
  const activeBySite = new Map<number, number>();
  for (const row of present) {
    if (!sources.get(Number(row.id))?.some((item) => !item.stale)) continue;
    const id = Number(row.siteId);
    activeBySite.set(id, (activeBySite.get(id) ?? 0) + 1);
  }

  const result: SiteChannelSiteView[] = [];
  for (const site of sites) {
    const siteId = Number(site.id);
    result.push({
      siteId,
      name: String(site.name ?? ''),
      url: String(site.url ?? ''),
      platform: site.platform ? String(site.platform) : null,
      credential: await getSiteCredentialView(siteId),
      channelCount: channelCountBySite.get(siteId) ?? 0,
      linkCount: activeBySite.get(siteId) ?? 0,
      missingCount: missingCountBySite.get(siteId) ?? 0,
      lastSyncedAt: lastSyncedBySite.get(siteId) ?? null,
    });
  }
  result.sort((left, right) => left.siteId - right.siteId);
  return result;
}

export async function listSiteChannels(siteId: number, query: SiteChannelListQuery): Promise<SiteChannelPageView> {
  await getOwnSiteOrThrow(siteId);
  const normalized = normalizeListQuery(query);
  const filters = [eq(schema.siteChannels.siteId, siteId)];
  if (normalized.status) {
    filters.push(
      STATUS_FILTER_FIELDS.has(normalized.status)
        ? eq(schema.siteChannels.syncState, normalized.status)
        : eq(schema.siteChannels.status, normalized.status),
    );
  }
  if (normalized.q) {
    const pattern = '%' + normalized.q.toLowerCase() + '%';
    const q = or(
      like(sql`lower(${schema.siteChannels.name})`, pattern),
      like(sql`lower(${schema.siteChannels.externalId})`, pattern),
      like(sql`lower(${schema.siteChannels.groups})`, pattern),
      like(sql`lower(${schema.siteChannels.models})`, pattern),
    );
    if (q) filters.push(q);
  }
  if (normalized.source) {
    const candidates = await db.select({ id: schema.siteChannels.id }).from(schema.siteChannels).where(and(...filters)).all();
    const ids = candidates.map((item) => Number(item.id));
    const sources = await loadListingSources(ids);
    const matched = ids.filter((id) => {
      const current = (sources.get(id) ?? []).filter((link) => !link.stale);
      return normalized.source === 'none' ? current.length === 0 : current.some((link) => link.source === normalized.source);
    });
    if (!matched.length) return { items: [], total: 0, page: normalized.page, pageSize: normalized.pageSize };
    filters.push(inArray(schema.siteChannels.id, matched));
  }
  const where = and(...filters);
  const totalRow = await db
    .select({ total: sql<number>`count(*)` })
    .from(schema.siteChannels)
    .where(where)
    .get();
  const total = Number(totalRow?.total ?? 0);
  const rows = await db
    .select()
    .from(schema.siteChannels)
    .where(where)
    .orderBy(desc(schema.siteChannels.syncState), schema.siteChannels.name, schema.siteChannels.id)
    .limit(normalized.pageSize)
    .offset((normalized.page - 1) * normalized.pageSize)
    .all();
  return {
    items: await projectChannels(rows),
    total,
    page: normalized.page,
    pageSize: normalized.pageSize,
  };
}

async function requireChannelRow(siteChannelId: number): Promise<ChannelRow> {
  const row = await db
    .select()
    .from(schema.siteChannels)
    .where(eq(schema.siteChannels.id, siteChannelId))
    .get();
  if (!row) {
    throw new SiteChannelError('SITE_CHANNEL_NOT_FOUND', '渠道快照不存在', 404);
  }
  return row;
}

export async function getSiteChannelDetail(siteChannelId: number): Promise<SiteChannelDetailView> {
  const channel = await requireChannelRow(siteChannelId);
  await getOwnSiteOrThrow(Number(channel.siteId));
  const [view] = await projectChannels([channel]);
  return {
    ...view,
    upstreamUpdatedAt: channel.upstreamUpdatedAt ?? null,
    firstSeenAt: channel.firstSeenAt ?? null,
  };
}

export async function listChannelsForTokenGroup(tokenGroupId: number): Promise<SiteChannelRowView[]> {
  const channelIds = await listListingGroupChannelIds(tokenGroupId);
  if (!channelIds.length) return [];
  const channels = await db.select().from(schema.siteChannels)
    .where(inArray(schema.siteChannels.id, channelIds)).orderBy(schema.siteChannels.id).all();
  return projectChannels(channels);
}
