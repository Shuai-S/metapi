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
  getOwnSiteOrThrow,
  markSiteCredentialInvalid,
  markSiteCredentialVerified,
  requireSiteChannelAdminSession,
} from './siteChannelCredentialService.js';
export type SiteChannelSyncResult = {
  siteId: number;
  created: number;
  updated: number;
  missing: number;
  /** 本轮成功刷新模型的账号数（new-api 渠道列表自带模型，恒为 0）。 */
  modelsFetched: number;
  /** 本轮模型刷新失败的账号数。 */
  modelsFailed: number;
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
  models: string[] | null;
  keyMasked: string | null;
  billingMode: string | null;
  pricing: unknown;
  platform: string | null;
  accountType: string | null;
  schedulable: boolean | null;
  concurrency: number | null;
  priority: number | null;
  rateMultiplier: number | null;
  cooldownUntil: string | null;
  lastUsedAt: string | null;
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
    platform: snapshot.platform ?? null,
    accountType: snapshot.accountType ?? null,
    schedulable: snapshot.schedulable ?? null,
    concurrency: snapshot.concurrency ?? null,
    priority: snapshot.priority ?? null,
    rateMultiplier: snapshot.rateMultiplier ?? null,
    cooldownUntil: snapshot.cooldownUntil ?? null,
    lastUsedAt: snapshot.lastUsedAt ?? null,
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
    && (values.models === null || sameJson(parseJsonValue(row.models), values.models))
    && (row.keyMasked ?? null) === values.keyMasked
    && (row.billingMode ?? null) === values.billingMode
    && sameJson(parseJsonValue(row.pricing), values.pricing)
    && (row.platform ?? null) === values.platform
    && (row.accountType ?? null) === values.accountType
    && (row.schedulable ?? null) === values.schedulable
    && (row.concurrency ?? null) === values.concurrency
    && (row.priority ?? null) === values.priority
    && (row.rateMultiplier ?? null) === values.rateMultiplier
    && (row.cooldownUntil ?? null) === values.cooldownUntil
    && (row.lastUsedAt ?? null) === values.lastUsedAt
    && sameJson(parseJsonValue(row.raw), values.raw)
    && (row.upstreamUpdatedAt ?? null) === values.upstreamUpdatedAt
  );
}

function snapshotKey(entityKind: string, externalId: string): string {
  return entityKind + '::' + externalId;
}

/** sub2api 账号的 group_ids 是数字；优先映射成本地分组名，映射不到保留原值。 */
async function enrichSub2ApiGroupLabels(
  siteId: number,
  snapshots: SiteChannelSnapshot[],
): Promise<SiteChannelSnapshot[]> {
  if (snapshots.length === 0) return snapshots;
  const groupRows = await db
    .select({
      upstreamGroupId: schema.accountTokenGroups.upstreamGroupId,
      name: schema.accountTokenGroups.name,
      groupValue: schema.accountTokenGroups.groupValue,
    })
    .from(schema.accountTokenGroups)
    .where(eq(schema.accountTokenGroups.siteId, siteId))
    .all();
  const labels = new Map<string, string>();
  for (const row of groupRows) {
    const upstreamId = String(row.upstreamGroupId ?? '').trim();
    if (!upstreamId) continue;
    const label = String(row.name ?? '').trim() || String(row.groupValue ?? '').trim();
    if (label && !labels.has(upstreamId)) labels.set(upstreamId, label);
  }
  if (labels.size === 0) return snapshots;
  return snapshots.map((snapshot) => ({
    ...snapshot,
    groups: snapshot.groups.map((group) => labels.get(group) ?? group),
  }));
}

/** 落库口径：upsert by (siteId, entityKind, externalId)，本轮未出现的置 missing、missingRounds++，绝不物理删除。 */
async function persistSnapshot(
  siteId: number,
  snapshots: SiteChannelSnapshot[],
  complete = true,
): Promise<{ created: number; updated: number; missing: number }> {
  const existing = await db
    .select()
    .from(schema.siteChannels)
    .where(eq(schema.siteChannels.siteId, siteId))
    .all();
  const existingByKey = new Map<string, ChannelRow>();
  for (const row of existing) {
    existingByKey.set(snapshotKey(String(row.entityKind), String(row.externalId)), row);
  }

  const stamp = nowIso();
  const seen = new Set<string>();
  let created = 0;
  let updated = 0;

  for (const snapshot of snapshots) {
    const externalId = String(snapshot.externalId ?? '').trim();
    const key = snapshotKey(String(snapshot.entityKind), externalId);
    if (!externalId || seen.has(key)) continue;
    seen.add(key);
    const values = toSnapshotValues(snapshot);
    const row = existingByKey.get(key);
    if (!row) {
      const insertedModels = values.models ?? [];
      await db
        .insert(schema.siteChannels)
        .values({
          siteId,
          externalId,
          entityKind: values.entityKind,
          name: values.name,
          status: values.status,
          groups: jsonText(values.groups),
          models: jsonText(insertedModels),
          modelCount: insertedModels.length,
          keyMasked: values.keyMasked,
          billingMode: values.billingMode,
          pricing: jsonText(values.pricing),
          platform: values.platform,
          accountType: values.accountType,
          schedulable: values.schedulable,
          concurrency: values.concurrency,
          priority: values.priority,
          rateMultiplier: values.rateMultiplier,
          cooldownUntil: values.cooldownUntil,
          lastUsedAt: values.lastUsedAt,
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
              ...(values.models !== null
                ? {
                    models: jsonText(values.models),
                    modelCount: values.models.length,
                  }
                : {}),
              keyMasked: values.keyMasked,
              billingMode: values.billingMode,
              pricing: jsonText(values.pricing),
              platform: values.platform,
              accountType: values.accountType,
              schedulable: values.schedulable,
              concurrency: values.concurrency,
              priority: values.priority,
              rateMultiplier: values.rateMultiplier,
              cooldownUntil: values.cooldownUntil,
              lastUsedAt: values.lastUsedAt,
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
  if (!complete) return { created, updated, missing };
  for (const row of existing) {
    if (seen.has(snapshotKey(String(row.entityKind), String(row.externalId)))) continue;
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

/** 单对象回读不构成全站盘点，不能据此把兄弟资源标为缺失。 */
export async function persistSiteChannelResource(siteId: number, snapshot: SiteChannelSnapshot): Promise<void> {
  await serializeSiteSync(siteId, async () => {
    await getOwnSiteOrThrow(siteId);
    const rows = snapshot.entityKind === 'account'
      ? await enrichSub2ApiGroupLabels(siteId, [snapshot])
      : [snapshot];
    await persistSnapshot(siteId, rows, false);
  });
}

type SiteChannelAdminSession = Awaited<ReturnType<typeof requireSiteChannelAdminSession>>;

const ACCOUNT_MODEL_CONCURRENCY = 3;
const ACCOUNT_MODEL_TIMEOUT_MS = 10_000;
const ACCOUNT_MODEL_BUDGET_MS = 120_000;
/** 每轮最多刷新这么多账号，按 models_attempted_at 最旧优先轮转，避免大站点一次打满上游。 */
const ACCOUNT_MODEL_MAX_PER_ROUND = 200;

function attemptedAtMs(value: string | null | undefined): number {
  const parsed = Date.parse(String(value ?? ''));
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * 逐账号拉模型清单：并发 3、单请求 10s、整轮预算 120s、每轮最多 200 个账号按最久未尝试轮转。
 * 失败不清空已有 models，只写 models_error 与 models_failed_rounds；连续 3 轮失败由 UI 标 stale。
 */
async function refreshAccountModels(
  siteId: number,
  session: SiteChannelAdminSession,
  fetchImpl?: SiteChannelFetchLike,
): Promise<{ fetched: number; failed: number }> {
  const adapter = session.adapter;
  if (adapter.entityKind !== 'account' || !adapter.fetchEntityModels) {
    return { fetched: 0, failed: 0 };
  }
  const rows = await db
    .select()
    .from(schema.siteChannels)
    .where(and(
      eq(schema.siteChannels.siteId, siteId),
      eq(schema.siteChannels.entityKind, 'account'),
      eq(schema.siteChannels.syncState, 'present'),
    ))
    .all();
  const pending = rows
    .sort((left, right) => (
      attemptedAtMs(left.modelsAttemptedAt) - attemptedAtMs(right.modelsAttemptedAt) || Number(left.id) - Number(right.id)
    ))
    .slice(0, ACCOUNT_MODEL_MAX_PER_ROUND);
  if (pending.length === 0) return { fetched: 0, failed: 0 };

  const deadline = Date.now() + ACCOUNT_MODEL_BUDGET_MS;
  let cursor = 0;
  let fetched = 0;
  let failed = 0;

  const worker = async (): Promise<void> => {
    while (true) {
      if (Date.now() >= deadline) return;
      const index = cursor;
      cursor += 1;
      if (index >= pending.length) return;
      const row = pending[index];
      const attemptStamp = nowIso();
      await db
        .update(schema.siteChannels)
        .set({ modelsAttemptedAt: attemptStamp })
        .where(eq(schema.siteChannels.id, row.id))
        .run();
      try {
        const models = await adapter.fetchEntityModels!(
          {
            site: session.site,
            authKind: session.authKind,
            secret: session.secret,
            fetchImpl,
            timeoutMs: ACCOUNT_MODEL_TIMEOUT_MS,
          },
          String(row.externalId),
        );
        await db
          .update(schema.siteChannels)
          .set({
            models: jsonText(models),
            modelCount: models.length,
            modelsFetchedAt: attemptStamp,
            modelsError: null,
            modelsFailedRounds: 0,
            updatedAt: attemptStamp,
          })
          .where(eq(schema.siteChannels.id, row.id))
          .run();
        fetched += 1;
      } catch (error) {
        const rounds = Number(row.modelsFailedRounds ?? 0) + 1;
        await db
          .update(schema.siteChannels)
          .set({
            modelsError: errorMessage(error, '拉取账号模型失败').slice(0, 300),
            modelsFailedRounds: rounds,
            updatedAt: attemptStamp,
          })
          .where(eq(schema.siteChannels.id, row.id))
          .run();
        failed += 1;
      }
    }
  };

  await Promise.all(Array.from({ length: ACCOUNT_MODEL_CONCURRENCY }, () => worker()));
  return { fetched, failed };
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
  const channels = list.entityKind === 'account'
    ? await enrichSub2ApiGroupLabels(siteId, list.channels)
    : list.channels;
  const counts = await persistSnapshot(siteId, channels);
  const models = await refreshAccountModels(siteId, session, options.fetchImpl);
  return {
    siteId,
    ...counts,
    modelsFetched: models.fetched,
    modelsFailed: models.failed,
    syncedAt: nowIso(),
  };
}

const siteSyncChains = new Map<number, Promise<unknown>>();

/** 共享写入队列，避免在途的旧全量快照覆盖单个资源的新回执。 */
async function serializeSiteSync<T>(siteId: number, work: () => Promise<T>): Promise<T> {
  const previous = siteSyncChains.get(siteId) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(work);
  const guarded = run.catch(() => undefined);
  siteSyncChains.set(siteId, guarded);
  try {
    return await run;
  } finally {
    if (siteSyncChains.get(siteId) === guarded) siteSyncChains.delete(siteId);
  }
}

export function syncSiteChannels(
  siteId: number,
  options: SyncSiteChannelsOptions = {},
): Promise<SiteChannelSyncResult> {
  return serializeSiteSync(siteId, () => syncSiteChannelsInternal(siteId, options));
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
