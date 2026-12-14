import { and, eq, inArray } from 'drizzle-orm';
import { db, runtimeDbDialect, schema } from '../db/index.js';
import {
  resolveTokenGroupBinding,
  toCatalogBindingRows,
  type TokenGroupBindingStatus,
} from '../shared/tokenGroupBinding.js';
import { getAccountTokenGroupsFromExtraConfig } from './accountExtraConfig.js';
import type { ApiTokenGroupInfo } from './platforms/base.js';

/**
 * 分组目录（`account_token_groups`）的写入层。
 *
 * 不变量（见 docs/plans/token-group-catalog-design.md）
 * - I1：目录只来自账号上游快照，令牌分组绝不反写目录。
 * - I5：目录行只增不删：消失 → missing → retired，令牌记录随之保留。
 *
 * 写入口径：按 `(account_id, group_value)` upsert，本轮未返回的组累计 missing，
 * 累计达到 ACCOUNT_TOKEN_GROUP_RETIRE_MISSING_ROUNDS 轮才 retired；重新出现即复活。
 * 降级（缺凭据/上游失败/空清单）由调用方负责不落库，本模块不猜。
 */

export const ACCOUNT_TOKEN_GROUP_CATALOG_STATUSES = ['active', 'missing', 'retired'] as const;
export type AccountTokenGroupCatalogStatus = (typeof ACCOUNT_TOKEN_GROUP_CATALOG_STATUSES)[number];

/** 连续多少轮上游未返回该分组才判定下线。 */
export const ACCOUNT_TOKEN_GROUP_RETIRE_MISSING_ROUNDS = 3;

export type AccountTokenGroupCatalogRow = typeof schema.accountTokenGroups.$inferSelect;

export type AccountTokenGroupCatalogOrigin = 'upstream' | 'declared';

export type SyncAccountTokenGroupCatalogInput = {
  accountId: number;
  siteId: number;
  /** 本轮上游返回的分组清单；空清单表示「本轮不可用」，调用方应提前拦截。 */
  groups: readonly ApiTokenGroupInfo[];
  origin?: AccountTokenGroupCatalogOrigin;
  now?: number;
};

type UpsertCapableStatement = {
  onDuplicateKeyUpdate: (input: { set: Record<string, unknown> }) => { run: () => Promise<unknown> };
  onConflictDoUpdate: (input: { target: unknown[]; set: Record<string, unknown> }) => { run: () => Promise<unknown> };
};

/** 绑定键归一：去空白、忽略大小写；落库保留上游原文。 */
export function normalizeAccountTokenGroupValue(raw: string | null | undefined): string {
  return String(raw ?? '').trim().toLowerCase();
}

function toIsoString(now: number): string {
  return new Date(now).toISOString();
}

function normalizeIncomingGroups(groups: readonly ApiTokenGroupInfo[]): ApiTokenGroupInfo[] {
  const seen = new Set<string>();
  const normalized: ApiTokenGroupInfo[] = [];
  for (const group of groups) {
    const value = String(group?.value ?? '').trim();
    if (!value) continue;
    const key = normalizeAccountTokenGroupValue(value);
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push({ ...group, value, name: String(group?.name ?? '').trim() || value });
  }
  return normalized;
}

async function insertCatalogRow(values: typeof schema.accountTokenGroups.$inferInsert): Promise<void> {
  const insert = db.insert(schema.accountTokenGroups).values(values) as unknown as UpsertCapableStatement;
  if (runtimeDbDialect === 'mysql') {
    await insert.onDuplicateKeyUpdate({
      set: {
        siteId: values.siteId,
        upstreamGroupId: values.upstreamGroupId ?? null,
        name: values.name,
        description: values.description ?? null,
        rateMultiplier: values.rateMultiplier ?? null,
        status: values.status,
        origin: values.origin,
        missingRounds: values.missingRounds,
        lastSeenAt: values.lastSeenAt,
        lastRefreshAt: values.lastRefreshAt ?? null,
        updatedAt: values.updatedAt,
      },
    }).run();
    return;
  }
  await insert.onConflictDoUpdate({
    target: [schema.accountTokenGroups.accountId, schema.accountTokenGroups.groupValue],
    set: {
      siteId: values.siteId,
      upstreamGroupId: values.upstreamGroupId ?? null,
      name: values.name,
      description: values.description ?? null,
      rateMultiplier: values.rateMultiplier ?? null,
      status: values.status,
      origin: values.origin,
      missingRounds: values.missingRounds,
      lastSeenAt: values.lastSeenAt,
      lastRefreshAt: values.lastRefreshAt ?? null,
      updatedAt: values.updatedAt,
    },
  }).run();
}

/** 读取某账号的完整目录（含 missing/retired），按 group_value 排序。 */
export async function listAccountTokenGroupCatalog(accountId: number): Promise<AccountTokenGroupCatalogRow[]> {
  const rows = await db.select()
    .from(schema.accountTokenGroups)
    .where(eq(schema.accountTokenGroups.accountId, accountId))
    .all();
  return rows.slice().sort((left, right) => left.groupValue.localeCompare(right.groupValue));
}

/** 批量读取多个账号的目录，避免页面 N+1。 */
export async function listAccountTokenGroupCatalogs(accountIds: readonly number[]): Promise<Map<number, AccountTokenGroupCatalogRow[]>> {
  const result = new Map<number, AccountTokenGroupCatalogRow[]>();
  const ids = Array.from(new Set(accountIds.filter((id) => Number.isFinite(id) && id > 0)));
  if (ids.length === 0) return result;
  const rows = await db.select()
    .from(schema.accountTokenGroups)
    .where(inArray(schema.accountTokenGroups.accountId, ids))
    .all();
  for (const row of rows) {
    const bucket = result.get(row.accountId);
    if (bucket) {
      bucket.push(row);
    } else {
      result.set(row.accountId, [row]);
    }
  }
  for (const bucket of result.values()) {
    bucket.sort((left, right) => left.groupValue.localeCompare(right.groupValue));
  }
  return result;
}

/**
 * 用一轮成功快照同步目录：新组 upsert 为 active，重新出现的 retired 组复活，
 * 本轮缺席的组累加 missing_rounds，达到阈值后 retired。永不删除。
 */
export async function syncAccountTokenGroupCatalog(
  input: SyncAccountTokenGroupCatalogInput,
): Promise<AccountTokenGroupCatalogRow[]> {
  const now = input.now ?? Date.now();
  const nowIso = toIsoString(now);
  const incoming = normalizeIncomingGroups(input.groups);
  if (incoming.length === 0) {
    return listAccountTokenGroupCatalog(input.accountId);
  }
  const origin: AccountTokenGroupCatalogOrigin = input.origin ?? 'upstream';
  const existingRows = await listAccountTokenGroupCatalog(input.accountId);
  const existingByKey = new Map(existingRows.map((row) => [normalizeAccountTokenGroupValue(row.groupValue), row]));
  const seenKeys = new Set<string>();

  for (const group of incoming) {
    const key = normalizeAccountTokenGroupValue(group.value);
    seenKeys.add(key);
    const existing = existingByKey.get(key);
    await insertCatalogRow({
      accountId: input.accountId,
      siteId: input.siteId,
      groupValue: existing?.groupValue ?? group.value,
      upstreamGroupId: group.id ? String(group.id) : (existing?.upstreamGroupId ?? null),
      name: String(group.name ?? '').trim() || group.value,
      description: group.description ?? existing?.description ?? null,
      rateMultiplier: typeof group.rateMultiplier === 'number' ? group.rateMultiplier : (existing?.rateMultiplier ?? null),
      status: 'active',
      origin,
      missingRounds: 0,
      firstSeenAt: existing?.firstSeenAt ?? nowIso,
      lastSeenAt: nowIso,
      lastRefreshAt: nowIso,
      updatedAt: nowIso,
    });
  }

  for (const row of existingRows) {
    if (seenKeys.has(normalizeAccountTokenGroupValue(row.groupValue))) continue;
    const missingRounds = row.missingRounds + 1;
    const status: AccountTokenGroupCatalogStatus = missingRounds >= ACCOUNT_TOKEN_GROUP_RETIRE_MISSING_ROUNDS
      ? 'retired'
      : 'missing';
    await db.update(schema.accountTokenGroups)
      .set({ missingRounds, status, updatedAt: nowIso })
      .where(eq(schema.accountTokenGroups.id, row.id))
      .run();
  }

  // 目录一变，令牌绑定派生列立刻重算（新增组可能让孤儿立刻绑上）。
  await rebindAccountTokensForAccount(input.accountId);

  return listAccountTokenGroupCatalog(input.accountId);
}

/** 只返回可绑定/可刷新的目录行（active）。 */
export function pickActiveCatalogRows(rows: readonly AccountTokenGroupCatalogRow[]): AccountTokenGroupCatalogRow[] {
  return rows.filter((row) => row.status === 'active');
}

let backfillPromise: Promise<AccountTokenGroupCatalogBackfillResult> | null = null;

export type AccountTokenGroupCatalogBackfillResult = {
  accountsScanned: number;
  rowsInserted: number;
};

/**
 * 一次性回填：把历史 `extraConfig.accountTokenGroups` 里仍存在的分组补成目录行，
 * 让升级后的目录表立刻可用（历史已收缩掉的组无法复原，等下一次成功快照出现）。
 * 幂等：只补不存在的行，不改已有行。
 */
export async function backfillAccountTokenGroupCatalog(options: { force?: boolean } = {}): Promise<AccountTokenGroupCatalogBackfillResult> {
  if (backfillPromise && !options.force) {
    return backfillPromise;
  }
  const run = async (): Promise<AccountTokenGroupCatalogBackfillResult> => {
    const rows = await db.select({
      id: schema.accounts.id,
      siteId: schema.accounts.siteId,
      extraConfig: schema.accounts.extraConfig,
    }).from(schema.accounts).all();
    let rowsInserted = 0;
    for (const row of rows) {
      const stored = getAccountTokenGroupsFromExtraConfig(row.extraConfig);
      if (!stored || stored.groups.length === 0) continue;
      const existing = await listAccountTokenGroupCatalog(row.id);
      const existingKeys = new Set(existing.map((item) => normalizeAccountTokenGroupValue(item.groupValue)));
      const nowIso = toIsoString(Date.now());
      for (const group of normalizeIncomingGroups(stored.groups)) {
        if (existingKeys.has(normalizeAccountTokenGroupValue(group.value))) continue;
        await db.insert(schema.accountTokenGroups).values({
          accountId: row.id,
          siteId: row.siteId,
          groupValue: group.value,
          upstreamGroupId: group.id ? String(group.id) : null,
          name: String(group.name ?? '').trim() || group.value,
          description: group.description ?? null,
          rateMultiplier: typeof group.rateMultiplier === 'number' ? group.rateMultiplier : null,
          status: 'active',
          origin: 'upstream',
          missingRounds: 0,
          firstSeenAt: nowIso,
          lastSeenAt: nowIso,
          lastRefreshAt: nowIso,
          updatedAt: nowIso,
        }).run();
        rowsInserted += 1;
      }
    }
    return { accountsScanned: rows.length, rowsInserted };
  };
  backfillPromise = run().catch((error: unknown) => {
    backfillPromise = null;
    throw error;
  });
  return backfillPromise;
}

/** 测试用：清掉回填单飞状态。 */
export function resetAccountTokenGroupCatalogBackfillState(): void {
  backfillPromise = null;
}




export type AccountTokenRebindResult = {
  tokenId: number;
  accountId: number;
  groupRefId: number | null;
  bindingStatus: TokenGroupBindingStatus;
  /** 本次重算覆盖的账号下令牌总数与变更数（便于前端提示）。 */
  scanned: number;
  updated: number;
  counts: { bound: number; retired: number; orphan: number; unbound: number };
};

/**
 * 单条令牌的绑定重算（POST /api/account-tokens/:id/rebind）。
 *
 * 绑定是按账号整体重算的：一批令牌共享同一个目录，逐条重算会让同一账号的不同令牌
 * 在不同时刻落在不同快照上，因此这里先整账号重算，再回读目标令牌的结果。
 */
export async function rebindAccountTokenBinding(tokenId: number): Promise<AccountTokenRebindResult | null> {
  const token = await db.select({
    id: schema.accountTokens.id,
    accountId: schema.accountTokens.accountId,
  }).from(schema.accountTokens).where(eq(schema.accountTokens.id, tokenId)).get();
  if (!token) return null;
  const summary = await rebindAccountTokensForAccount(token.accountId);
  const refreshed = await db.select({
    groupRefId: schema.accountTokens.groupRefId,
    bindingStatus: schema.accountTokens.bindingStatus,
  }).from(schema.accountTokens).where(eq(schema.accountTokens.id, tokenId)).get();
  return {
    tokenId,
    accountId: token.accountId,
    groupRefId: refreshed?.groupRefId ?? null,
    bindingStatus: (refreshed?.bindingStatus ?? 'unbound') as TokenGroupBindingStatus,
    scanned: summary.scanned,
    updated: summary.updated,
    counts: {
      bound: summary.bound,
      retired: summary.retired,
      orphan: summary.orphan,
      unbound: summary.unbound,
    },
  };
}

export type TokenGroupBindingCounts = { total: number; usable: number };

/**
 * 每个「账号 × 目录分组」的令牌数/可用令牌数（分组页展示与补齐缺口判定共用）。
 * 可用口径与路由层一致：明文就绪 + 启用 + 未被隔离。
 */
export async function listAccountTokenGroupBindingCounts(
  accountIds: readonly number[],
): Promise<Map<number, Map<number, TokenGroupBindingCounts>>> {
  const result = new Map<number, Map<number, TokenGroupBindingCounts>>();
  const ids = Array.from(new Set(accountIds.filter((id) => Number.isFinite(id) && id > 0)));
  if (ids.length === 0) return result;
  const tokens = await db.select({
    accountId: schema.accountTokens.accountId,
    groupRefId: schema.accountTokens.groupRefId,
    valueStatus: schema.accountTokens.valueStatus,
    enabled: schema.accountTokens.enabled,
    identityStatus: schema.accountTokens.identityStatus,
  })
    .from(schema.accountTokens)
    .where(inArray(schema.accountTokens.accountId, ids))
    .all();
  for (const token of tokens) {
    if (token.groupRefId == null) continue;
    const byGroup = result.get(token.accountId) ?? new Map<number, TokenGroupBindingCounts>();
    const bucket = byGroup.get(token.groupRefId) ?? { total: 0, usable: 0 };
    bucket.total += 1;
    if (token.valueStatus === 'ready' && token.enabled === true && token.identityStatus !== 'quarantined') {
      bucket.usable += 1;
    }
    byGroup.set(token.groupRefId, bucket);
    result.set(token.accountId, byGroup);
  }
  return result;
}

export type TokenBindingRebindResult = {
  scanned: number;
  updated: number;
  bound: number;
  retired: number;
  orphan: number;
  unbound: number;
};

/**
 * 按目录重算某账号所有令牌的绑定列（group_ref_id / binding_status）。
 * 派生列不是第二真值：目录或令牌分组一变就整体重算，只写有变化的行。
 */
export async function rebindAccountTokensForAccount(accountId: number): Promise<TokenBindingRebindResult> {
  const catalogRows = await listAccountTokenGroupCatalog(accountId);
  const bindingRows = toCatalogBindingRows(catalogRows);
  const tokens = await db.select({
    id: schema.accountTokens.id,
    tokenGroup: schema.accountTokens.tokenGroup,
    groupRefId: schema.accountTokens.groupRefId,
    bindingStatus: schema.accountTokens.bindingStatus,
  })
    .from(schema.accountTokens)
    .where(eq(schema.accountTokens.accountId, accountId))
    .all();

  const result: TokenBindingRebindResult = {
    scanned: tokens.length,
    updated: 0,
    bound: 0,
    retired: 0,
    orphan: 0,
    unbound: 0,
  };
  const nowIso = toIsoString(Date.now());
  for (const token of tokens) {
    const resolution = resolveTokenGroupBinding(token.tokenGroup, bindingRows);
    result[resolution.bindingStatus] += 1;
    if (token.groupRefId === resolution.groupRefId && token.bindingStatus === resolution.bindingStatus) continue;
    await db.update(schema.accountTokens)
      .set({
        groupRefId: resolution.groupRefId,
        bindingStatus: resolution.bindingStatus,
        updatedAt: nowIso,
      })
      .where(eq(schema.accountTokens.id, token.id))
      .run();
    result.updated += 1;
  }
  return result;
}

/** 全量重算绑定：仅启动回填与手工修复使用，幂等。 */
export async function rebindAllAccountTokens(): Promise<{ accounts: number; updated: number }> {
  const accounts = await db.select({ id: schema.accounts.id }).from(schema.accounts).all();
  let updated = 0;
  for (const account of accounts) {
    const result = await rebindAccountTokensForAccount(account.id);
    updated += result.updated;
  }
  return { accounts: accounts.length, updated };
}

/** 删除某账号的目录行：仅供账号删除时的级联兜底与测试清理。 */
export async function deleteAccountTokenGroupCatalog(accountId: number): Promise<void> {
  await db.delete(schema.accountTokenGroups)
    .where(and(eq(schema.accountTokenGroups.accountId, accountId)))
    .run();
}
