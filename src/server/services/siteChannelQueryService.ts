import { and, desc, eq, inArray, like, or, sql } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { insertAndGetById } from '../db/insertHelpers.js';
import { nowIso } from '../shared/dateTime.js';
import { parseJsonSafe, safeJsonStringify } from '../shared/values.js';
import { SiteChannelError } from './siteChannelAdminAdapter.js';
import {
  getOwnSiteOrThrow,
  getSiteCredentialView,
  type SiteChannelCredentialView,
} from './siteChannelCredentialService.js';

export type SiteChannelLinkView = {
  id: number;
  tokenGroupId: number;
  groupLabel: string;
  matchSource: string;
  status: string;
  confidence: number;
};

export type SiteChannelLinkDetailView = SiteChannelLinkView & {
  matchedBy: string | null;
  evidence: unknown;
  enabled: boolean;
  note: string | null;
  createdAt: string | null;
  updatedAt: string | null;
};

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
  links: SiteChannelLinkView[];
};

export type SiteChannelDetailView = SiteChannelRowView & {
  raw: unknown;
  pricing: unknown;
  upstreamUpdatedAt: string | null;
  firstSeenAt: string | null;
  links: SiteChannelLinkDetailView[];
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
  suggestedCount: number;
  missingCount: number;
  lastSyncedAt: string | null;
};

export type SiteChannelManualLinkInput = {
  siteChannelId: number;
  tokenGroupId: number;
  note?: string;
};

export type SiteChannelListQuery = {
  status?: string;
  q?: string;
  page: number;
  pageSize: number;
};

type ChannelRow = typeof schema.siteChannels.$inferSelect;
type LinkRow = typeof schema.siteChannelGroupLinks.$inferSelect;

const STATUS_FILTER_FIELDS = new Set(['present', 'missing']);
const MAX_PAGE_SIZE = 100;

function toStringArray(value: string | null): string[] {
  const parsed = parseJsonSafe<unknown>(value ?? '[]');
  if (!Array.isArray(parsed)) return [];
  return parsed.map((item) => String(item)).filter((item) => item.length > 0);
}

async function loadGroupLabels(tokenGroupIds: number[]): Promise<Map<number, string>> {
  const labels = new Map<number, string>();
  if (tokenGroupIds.length === 0) return labels;
  const rows = await db
    .select({ id: schema.accountTokenGroups.id, name: schema.accountTokenGroups.name, groupValue: schema.accountTokenGroups.groupValue })
    .from(schema.accountTokenGroups)
    .where(inArray(schema.accountTokenGroups.id, tokenGroupIds))
    .all();
  for (const row of rows) {
    labels.set(Number(row.id), String(row.name || row.groupValue || ''));
  }
  return labels;
}

function toLinkView(link: LinkRow, labels: Map<number, string>): SiteChannelLinkView {
  const tokenGroupId = Number(link.tokenGroupId);
  return {
    id: Number(link.id),
    tokenGroupId,
    groupLabel: labels.get(tokenGroupId) ?? '#' + tokenGroupId,
    matchSource: String(link.matchSource),
    status: String(link.status),
    confidence: Number(link.confidence ?? 0),
  };
}

function toLinkDetailView(link: LinkRow, labels: Map<number, string>): SiteChannelLinkDetailView {
  return {
    ...toLinkView(link, labels),
    matchedBy: link.matchedBy ?? null,
    evidence: parseJsonSafe<unknown>(link.evidence ?? 'null'),
    enabled: Boolean(link.enabled),
    note: link.note ?? null,
    createdAt: link.createdAt ?? null,
    updatedAt: link.updatedAt ?? null,
  };
}

function toChannelRowView(channel: ChannelRow, links: SiteChannelLinkView[]): SiteChannelRowView {
  return {
    id: Number(channel.id),
    siteId: Number(channel.siteId),
    externalId: String(channel.externalId),
    entityKind: String(channel.entityKind),
    name: String(channel.name),
    status: String(channel.status),
    groups: toStringArray(channel.groups),
    models: toStringArray(channel.models),
    modelCount: Number(channel.modelCount ?? 0),
    keyMasked: channel.keyMasked ?? null,
    billingMode: channel.billingMode ?? null,
    platform: channel.platform ?? null,
    accountType: channel.accountType ?? null,
    schedulable: channel.schedulable ?? null,
    concurrency: channel.concurrency ?? null,
    priority: channel.priority ?? null,
    rateMultiplier: channel.rateMultiplier ?? null,
    cooldownUntil: channel.cooldownUntil ?? null,
    lastUsedAt: channel.lastUsedAt ?? null,
    modelsError: channel.modelsError ?? null,
    modelsFetchedAt: channel.modelsFetchedAt ?? null,
    modelsFailedRounds: Number(channel.modelsFailedRounds ?? 0),
    syncState: String(channel.syncState),
    missingRounds: Number(channel.missingRounds ?? 0),
    lastSeenAt: channel.lastSeenAt ?? null,
    updatedAt: channel.updatedAt ?? null,
    links,
  };
}

/** 批量取渠道的关联摘要：按 siteChannelId 分组，避免 N+1。 */
async function loadLinkViews(siteChannelIds: number[]): Promise<Map<number, SiteChannelLinkView[]>> {
  const grouped = new Map<number, SiteChannelLinkView[]>();
  if (siteChannelIds.length === 0) return grouped;
  const rows = await db
    .select()
    .from(schema.siteChannelGroupLinks)
    .where(inArray(schema.siteChannelGroupLinks.siteChannelId, siteChannelIds))
    .all();
  const labels = await loadGroupLabels(rows.map((row) => Number(row.tokenGroupId)));
  for (const row of rows) {
    const key = Number(row.siteChannelId);
    const bucket = grouped.get(key) ?? [];
    bucket.push(toLinkView(row, labels));
    grouped.set(key, bucket);
  }
  for (const bucket of grouped.values()) {
    bucket.sort((left, right) => right.confidence - left.confidence || left.id - right.id);
  }
  return grouped;
}

function normalizeListQuery(query: SiteChannelListQuery): SiteChannelListQuery {
  const page = Math.max(1, Math.trunc(query.page ?? 1));
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.trunc(query.pageSize ?? 20)));
  const status = String(query.status ?? '').trim();
  const q = String(query.q ?? '').trim();
  return { status, q, page, pageSize };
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
  const channelIdsBySite = new Map<number, number[]>();
  const channelCountBySite = new Map<number, number>();
  const missingCountBySite = new Map<number, number>();
  const lastSyncedBySite = new Map<number, string>();
  for (const channel of channels) {
    const siteId = Number(channel.siteId);
    channelCountBySite.set(siteId, (channelCountBySite.get(siteId) ?? 0) + 1);
    if (String(channel.syncState) === 'missing') {
      missingCountBySite.set(siteId, (missingCountBySite.get(siteId) ?? 0) + 1);
    }
    const bucket = channelIdsBySite.get(siteId) ?? [];
    bucket.push(Number(channel.id));
    channelIdsBySite.set(siteId, bucket);
    const seen = channel.lastSeenAt ?? channel.updatedAt;
    if (seen) {
      const current = lastSyncedBySite.get(siteId);
      if (!current || String(seen) > current) lastSyncedBySite.set(siteId, String(seen));
    }
  }

  const allChannelIds = [...channelIdsBySite.values()].flat();
  const links = allChannelIds.length === 0
    ? []
    : await db
        .select()
        .from(schema.siteChannelGroupLinks)
        .where(inArray(schema.siteChannelGroupLinks.siteChannelId, allChannelIds))
        .all();
  const siteIdByChannelId = new Map<number, number>();
  for (const [siteId, ids] of channelIdsBySite) {
    for (const id of ids) siteIdByChannelId.set(id, siteId);
  }
  const activeBySite = new Map<number, number>();
  const suggestedBySite = new Map<number, number>();
  for (const link of links) {
    const siteId = siteIdByChannelId.get(Number(link.siteChannelId));
    if (siteId === undefined) continue;
    const status = String(link.status);
    if (status === 'active') activeBySite.set(siteId, (activeBySite.get(siteId) ?? 0) + 1);
    else if (status === 'suggested') suggestedBySite.set(siteId, (suggestedBySite.get(siteId) ?? 0) + 1);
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
      suggestedCount: suggestedBySite.get(siteId) ?? 0,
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
    );
    if (q) filters.push(q);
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
  const linksByChannel = await loadLinkViews(rows.map((row) => Number(row.id)));
  return {
    items: rows.map((row) => toChannelRowView(row, linksByChannel.get(Number(row.id)) ?? [])),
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
  const linkRows = await db
    .select()
    .from(schema.siteChannelGroupLinks)
    .where(eq(schema.siteChannelGroupLinks.siteChannelId, siteChannelId))
    .all();
  const labels = await loadGroupLabels(linkRows.map((row) => Number(row.tokenGroupId)));
  const links = linkRows
    .map((row) => toLinkDetailView(row, labels))
    .sort((left, right) => right.confidence - left.confidence || left.id - right.id);
  const summaryLinks: SiteChannelLinkView[] = links.map((link) => ({
    id: link.id,
    tokenGroupId: link.tokenGroupId,
    groupLabel: link.groupLabel,
    matchSource: link.matchSource,
    status: link.status,
    confidence: link.confidence,
  }));
  return {
    ...toChannelRowView(channel, summaryLinks),
    raw: parseJsonSafe<unknown>(channel.raw ?? 'null'),
    pricing: parseJsonSafe<unknown>(channel.pricing ?? 'null'),
    upstreamUpdatedAt: channel.upstreamUpdatedAt ?? null,
    firstSeenAt: channel.firstSeenAt ?? null,
    links,
  };
}

export async function listChannelsForTokenGroup(tokenGroupId: number): Promise<SiteChannelRowView[]> {
  const group = await db
    .select({ id: schema.accountTokenGroups.id })
    .from(schema.accountTokenGroups)
    .where(eq(schema.accountTokenGroups.id, tokenGroupId))
    .get();
  if (!group) {
    throw new SiteChannelError('TOKEN_GROUP_NOT_FOUND', '上游分组不存在', 404);
  }
  const linkRows = await db
    .select()
    .from(schema.siteChannelGroupLinks)
    .where(eq(schema.siteChannelGroupLinks.tokenGroupId, tokenGroupId))
    .all();
  const channelIds: number[] = [...new Set<number>(linkRows.map((row) => Number(row.siteChannelId)))];
  if (channelIds.length === 0) return [];
  const channels = await db
    .select()
    .from(schema.siteChannels)
    .where(inArray(schema.siteChannels.id, channelIds))
    .all();
  const linksByChannel = await loadLinkViews(channelIds);
  return channels
    .map((row) => toChannelRowView(row, linksByChannel.get(Number(row.id)) ?? []))
    .sort((left, right) => left.id - right.id);
}

export async function createManualSiteChannelLink(input: SiteChannelManualLinkInput): Promise<SiteChannelLinkDetailView> {
  const channel = await requireChannelRow(Number(input.siteChannelId));
  await getOwnSiteOrThrow(Number(channel.siteId));
  const tokenGroupId = Number(input.tokenGroupId);
  const group = await db
    .select({ id: schema.accountTokenGroups.id })
    .from(schema.accountTokenGroups)
    .where(eq(schema.accountTokenGroups.id, tokenGroupId))
    .get();
  if (!group) {
    throw new SiteChannelError('TOKEN_GROUP_NOT_FOUND', '上游分组不存在', 404);
  }
  const existing = await db
    .select()
    .from(schema.siteChannelGroupLinks)
    .where(
      and(
        eq(schema.siteChannelGroupLinks.siteChannelId, Number(channel.id)),
        eq(schema.siteChannelGroupLinks.tokenGroupId, tokenGroupId),
      ),
    )
    .get();
  const note = input.note?.trim() ? input.note.trim() : null;
  const timestamp = nowIso();
  let saved: LinkRow;
  if (existing) {
    await db
      .update(schema.siteChannelGroupLinks)
      .set({
        matchSource: 'manual',
        status: 'active',
        confidence: 100,
        matchedBy: 'manual',
        evidence: safeJsonStringify({ manual: true, source: 'ui' }),
        enabled: true,
        note: note ?? existing.note ?? null,
        updatedAt: timestamp,
      })
      .where(eq(schema.siteChannelGroupLinks.id, Number(existing.id)))
      .run();
    saved = { ...existing, matchSource: 'manual', status: 'active', confidence: 100, matchedBy: 'manual', enabled: true, note: note ?? existing.note ?? null, updatedAt: timestamp };
  } else {
    saved = await insertAndGetById<LinkRow>({
      table: schema.siteChannelGroupLinks,
      idColumn: schema.siteChannelGroupLinks.id,
      values: {
        siteChannelId: Number(channel.id),
        tokenGroupId,
        matchSource: 'manual',
        status: 'active',
        confidence: 100,
        matchedBy: 'manual',
        evidence: safeJsonStringify({ manual: true, source: 'ui' }),
        enabled: true,
        note,
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      insertErrorMessage: '创建渠道关联失败',
    });
  }
  const labels = await loadGroupLabels([tokenGroupId]);
  return toLinkDetailView(saved, labels);
}

export async function updateSiteChannelLinkStatus(
  linkId: number,
  status: 'active' | 'rejected',
): Promise<SiteChannelLinkDetailView> {
  const existing = await db
    .select()
    .from(schema.siteChannelGroupLinks)
    .where(eq(schema.siteChannelGroupLinks.id, linkId))
    .get();
  if (!existing) {
    throw new SiteChannelError('LINK_NOT_FOUND', '关联记录不存在', 404);
  }
  const timestamp = nowIso();
  // 人工确认建议 → 升级为 manual（自动关联从此不覆盖）；撤销则保留 rejected 作为永久拒绝记录。
  const nextMatchSource = status === 'active' ? 'manual' : String(existing.matchSource);
  const nextEnabled = status === 'active';
  await db
    .update(schema.siteChannelGroupLinks)
    .set({
      status,
      enabled: nextEnabled,
      matchSource: nextMatchSource,
      ...(status === 'active' ? { confidence: existing.matchSource === 'manual' ? Number(existing.confidence ?? 100) : 100, matchedBy: existing.matchedBy ?? 'manual' } : {}),
      updatedAt: timestamp,
    })
    .where(eq(schema.siteChannelGroupLinks.id, linkId))
    .run();
  const saved = await db
    .select()
    .from(schema.siteChannelGroupLinks)
    .where(eq(schema.siteChannelGroupLinks.id, linkId))
    .get();
  const labels = await loadGroupLabels([Number(saved?.tokenGroupId ?? existing.tokenGroupId)]);
  return toLinkDetailView((saved ?? existing) as LinkRow, labels);
}
