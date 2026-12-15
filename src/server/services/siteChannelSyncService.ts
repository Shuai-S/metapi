import { and, eq } from 'drizzle-orm';
import { config } from '../config.js';
import { db, schema } from '../db/index.js';
import { nowIso } from '../shared/dateTime.js';
import { errorMessage } from '../shared/errors.js';
import { safeJsonStringify } from '../shared/values.js';
import {
  SiteChannelError,
  SiteChannelUpstreamError,
  type SiteChannelSnapshot,
  type SiteChannelFetchLike,
} from './siteChannelAdminAdapter.js';
import {
  markSiteCredentialInvalid,
  markSiteCredentialVerified,
  requireSiteChannelAdminSession,
} from './siteChannelCredentialService.js';
import {
  reconcileChannelLinks,
  type SiteChannelLinkReconcileResult,
} from './siteChannelLinkService.js';

export type SiteChannelSyncResult = {
  siteId: number;
  created: number;
  updated: number;
  missing: number;
  links: SiteChannelLinkReconcileResult;
  syncedAt: string;
};

export type SiteChannelSyncAllSummary = {
  sites: number;
  synced: number;
  failed: number;
  skipped: number;
};

export type SyncSiteChannelsOptions = {
  /** 测试注入：默认走 undici fetch。 */
  fetchImpl?: SiteChannelFetchLike;
};

type ChannelRow = typeof schema.siteChannels.$inferSelect;

function jsonText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return safeJsonStringify(value) || null;
}

function sameJson(a: unknown, b: unknown): boolean {
  return (safeJsonStringify(a) ?? '') === (safeJsonStringify(b) ?? '');
}

function parseJsonValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

type SnapshotValues = {
  entityKind: string;
  name: string;
  status: string;
  groups: string[];
  models: string[];
  keyMasked: string | null;
  billingMode: string | null;
  pricing: unknown;
  raw: unknown;
  upstreamUpdatedAt: string | null;
};

function toSnapshotValues(snapshot: SiteChannelSnapshot): SnapshotValues {
  return {
    entityKind: snapshot.entityKind,
    name: snapshot.name,
    status: snapshot.status,
    groups: snapshot.groups,
    models: snapshot.models,
    keyMasked: snapshot.keyMasked,
    billingMode: snapshot.billingMode,
    pricing: snapshot.pricing ?? null,
    raw: snapshot.raw ?? null,
    upstreamUpdatedAt: snapshot.upstreamUpdatedAt,
  };
}

function rowMatchesSnapshot(row: ChannelRow, values: SnapshotValues): boolean {
  return (
    String(row.entityKind) === values.entityKind
    && String(row.name ?? '') === values.name
    && String(row.status ?? '') === values.status
    && sameJson(parseJsonValue(row.groups), values.groups)
    && sameJson(parseJsonValue(row.models), values.models)
    && (row.keyMasked ?? null) === values.keyMasked
    && (row.billingMode ?? null) === values.billingMode
    && sameJson(parseJsonValue(row.pricing), values.pricing)
    && sameJson(parseJsonValue(row.raw), values.raw)
    && (row.upstreamUpdatedAt ?? null) === values.upstreamUpdatedAt
  );
}

/** 落库口径：upsert by (siteId, externalId)，本轮未出现的置 missing、missingRounds++，绝不物理删除。 */
async function persistSnapshot(
  siteId: number,
  snapshots: SiteChannelSnapshot[],
): Promise<{ created: number; updated: number; missing: number }> {
  const existing = await db
    .select()
    .from(schema.siteChannels)
    .where(eq(schema.siteChannels.siteId, siteId))
    .all();
  const existingByExternalId = new Map<string, ChannelRow>();
  for (const row of existing) existingByExternalId.set(String(row.externalId), row);

  const stamp = nowIso();
  const seen = new Set<string>();
  let created = 0;
  let updated = 0;

  for (const snapshot of snapshots) {
    const externalId = String(snapshot.externalId ?? '').trim();
    if (!externalId || seen.has(externalId)) continue;
    seen.add(externalId);
    const values = toSnapshotValues(snapshot);
    const row = existingByExternalId.get(externalId);
    if (!row) {
      await db
        .insert(schema.siteChannels)
        .values({
          siteId,
          externalId,
          entityKind: values.entityKind,
          name: values.name,
          status: values.status,
          groups: jsonText(values.groups),
          models: jsonText(values.models),
          modelCount: values.models.length,
          keyMasked: values.keyMasked,
          billingMode: values.billingMode,
          pricing: jsonText(values.pricing),
          raw: jsonText(values.raw),
          upstreamUpdatedAt: values.upstreamUpdatedAt,
          syncState: 'present',
          missingRounds: 0,
          firstSeenAt: stamp,
          lastSeenAt: stamp,
          updatedAt: stamp,
        })
        .run();
      created += 1;
      continue;
    }
    const changed = !rowMatchesSnapshot(row, values);
    await db
      .update(schema.siteChannels)
      .set({
        ...(changed
          ? {
              entityKind: values.entityKind,
              name: values.name,
              status: values.status,
              groups: jsonText(values.groups),
              models: jsonText(values.models),
              modelCount: values.models.length,
              keyMasked: values.keyMasked,
              billingMode: values.billingMode,
              pricing: jsonText(values.pricing),
              raw: jsonText(values.raw),
              upstreamUpdatedAt: values.upstreamUpdatedAt,
            }
          : {}),
        syncState: 'present',
        missingRounds: 0,
        lastSeenAt: stamp,
        ...(changed ? { updatedAt: stamp } : {}),
      })
      .where(eq(schema.siteChannels.id, row.id))
      .run();
    if (changed) updated += 1;
  }

  let missing = 0;
  for (const row of existing) {
    if (seen.has(String(row.externalId))) continue;
    missing += 1;
    await db
      .update(schema.siteChannels)
      .set({
        syncState: 'missing',
        missingRounds: Number(row.missingRounds ?? 0) + 1,
        updatedAt: stamp,
      })
      .where(eq(schema.siteChannels.id, row.id))
      .run();
  }
  return { created, updated, missing };
}

function toSyncError(siteId: number, error: unknown): SiteChannelError {
  if (error instanceof SiteChannelError) return error;
  if (error instanceof SiteChannelUpstreamError) {
    if (error.kind === 'unauthorized') {
      return new SiteChannelError('CREDENTIAL_INVALID', error.message, 409);
    }
    if (error.kind === 'unreachable') {
      return new SiteChannelError('UPSTREAM_UNREACHABLE', error.message, 502);
    }
    return new SiteChannelError('UPSTREAM_ERROR', error.message, 502);
  }
  return new SiteChannelError('SITE_CHANNEL_SYNC_FAILED', errorMessage(error, '渠道同步失败') + '（站点 ' + siteId + '）', 502);
}

async function syncSiteChannelsInternal(
  siteId: number,
  options: SyncSiteChannelsOptions,
): Promise<SiteChannelSyncResult> {
  const session = await requireSiteChannelAdminSession(siteId);
  let list;
  try {
    list = await session.adapter.listChannels({
      site: session.site,
      authKind: session.authKind,
      secret: session.secret,
      fetchImpl: options.fetchImpl,
    });
  } catch (error) {
    if (error instanceof SiteChannelUpstreamError && error.kind === 'unauthorized') {
      await markSiteCredentialInvalid(siteId, error.message);
    }
    throw toSyncError(siteId, error);
  }
  await markSiteCredentialVerified(siteId);
  const counts = await persistSnapshot(siteId, list.channels);
  const links = await reconcileChannelLinks(siteId);
  return { siteId, ...counts, links, syncedAt: nowIso() };
}

const siteSyncChains = new Map<number, Promise<unknown>>();

/** 单站点串行：手动同步与定时同步共用，避免同一站点并发写同一批行。 */
export async function syncSiteChannels(
  siteId: number,
  options: SyncSiteChannelsOptions = {},
): Promise<SiteChannelSyncResult> {
  const previous = siteSyncChains.get(siteId) ?? Promise.resolve();
  const run = previous
    .catch(() => undefined)
    .then(() => syncSiteChannelsInternal(siteId, options));
  const guarded = run.catch(() => undefined);
  siteSyncChains.set(siteId, guarded);
  try {
    return await run;
  } finally {
    if (siteSyncChains.get(siteId) === guarded) siteSyncChains.delete(siteId);
  }
}

let syncAllInFlight: Promise<SiteChannelSyncAllSummary> | null = null;
let syncAllLastFinishedAt: number | null = null;

export function isSiteChannelSyncRunning(): boolean {
  return syncAllInFlight !== null;
}

export function getSiteChannelSyncLastFinishedAt(): number | null {
  return syncAllLastFinishedAt;
}

export function resolveSiteChannelSyncIntervalMs(): number {
  const minutes = Number(config.siteChannelSyncIntervalMinutes);
  const safeMinutes = Number.isFinite(minutes) ? Math.max(5, minutes) : 30;
  return safeMinutes * 60_000;
}

async function executeSyncAllOwnSites(options: SyncSiteChannelsOptions): Promise<SiteChannelSyncAllSummary> {
  const ownSites = await db
    .select({ id: schema.sites.id, platform: schema.sites.platform })
    .from(schema.sites)
    .where(eq(schema.sites.role, 'own'))
    .all();
  const summary: SiteChannelSyncAllSummary = { sites: ownSites.length, synced: 0, failed: 0, skipped: 0 };
  for (const site of ownSites) {
    const credential = await db
      .select({ id: schema.siteAdminCredentials.id })
      .from(schema.siteAdminCredentials)
      .where(and(eq(schema.siteAdminCredentials.siteId, Number(site.id))))
      .get();
    if (!credential) {
      summary.skipped += 1;
      continue;
    }
    try {
      await syncSiteChannels(Number(site.id), options);
      summary.synced += 1;
    } catch (error) {
      summary.failed += 1;
      console.warn(
        '[site-channel-sync] site ' + String(site.id) + ' failed: ' + errorMessage(error, 'unknown error'),
      );
    }
  }
  return summary;
}

/** 定时一轮：全局单飞，成功后记录完成时间供 interval 到期判定。 */
export async function executeSiteChannelSyncAll(
  options: SyncSiteChannelsOptions = {},
): Promise<SiteChannelSyncAllSummary> {
  if (syncAllInFlight) return syncAllInFlight;
  const run = executeSyncAllOwnSites(options)
    .then((summary) => {
      syncAllLastFinishedAt = Date.now();
      return summary;
    })
    .finally(() => {
      syncAllInFlight = null;
    });
  syncAllInFlight = run;
  return run;
}

export async function __resetSiteChannelSyncForTests(): Promise<void> {
  if (syncAllInFlight) {
    try {
      await syncAllInFlight;
    } catch {
      // ignore
    }
  }
  syncAllInFlight = null;
  syncAllLastFinishedAt = null;
  siteSyncChains.clear();
}
