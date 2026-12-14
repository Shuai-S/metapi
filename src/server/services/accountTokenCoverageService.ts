import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import { config } from '../config.js';
import { db, schema } from '../db/index.js';
import { insertAndGetById } from '../db/insertHelpers.js';
import { mapWithConcurrency, withTimeout } from '../shared/async.js';
import { isSiteDisabled } from '../shared/siteStatus.js';
import {
  normalizeTokenGroupValue,
  resolveCatalogGroupDisplayName,
  resolveTokenGroupBinding,
  toTokenBindingColumns,
} from '../shared/tokenGroupBinding.js';
import {
  ACCOUNT_TOKEN_VALUE_STATUS_MASKED_PENDING,
  ACCOUNT_TOKEN_VALUE_STATUS_READY,
} from './accountTokenService.js';
import {
  getProxyUrlFromExtraConfig,
  isApiKeyConnection,
  resolvePlatformUserId,
} from './accountExtraConfig.js';
import {
  listAccountTokenGroupCatalog,
  listAccountTokenGroupCatalogs,
  pickActiveCatalogRows,
  type AccountTokenGroupCatalogRow,
} from './accountTokenGroupCatalogService.js';
import {
  createApiTokenFetchDiagnostics,
  isApiTokenCreateSuccess,
  isMaskedApiTokenKey,
  type ApiTokenInfo,
} from './platforms/base.js';
import { getAdapter } from './platforms/index.js';
import { withAccountProxyOverride } from './siteProxy.js';

/**
 * 分组覆盖补齐（设计见 docs/plans/token-group-catalog-design.md §3.5）。
 *
 * 规划是纯读的：候选账号 + 目录 active 分组 ⟕ 本地令牌（按 group_ref_id）得到缺口。
 * 执行只在缺口上补建令牌并回读落库，所有上游差异走平台适配器能力声明，服务内不含平台分支。
 */

/** 单轮全局并发上限（账号之间并发，账号内串行，避免同名竞态）。 */
export const ACCOUNT_TOKEN_PROVISION_CONCURRENCY = 2;
/** 首轮 24h 软上限窗口。 */
export const ACCOUNT_TOKEN_PROVISION_SOFT_CAP_WINDOW_MS = 24 * 60 * 60 * 1000;
/** 首轮 24h 内全局最多补建数量。 */
export const ACCOUNT_TOKEN_PROVISION_SOFT_CAP = 30;
/** 连续失败达到该次数后停在 failed 等人工。 */
export const ACCOUNT_TOKEN_PROVISION_MAX_ATTEMPTS = 5;
/** 指数退避的冷却上限（6h）。 */
export const ACCOUNT_TOKEN_PROVISION_COOLDOWN_CAP_MS = 6 * 60 * 60 * 1000;
/** 与令牌同步一致的单项上游调用超时。 */
const PROVISION_TIMEOUT_MS = 15_000;

export type TokenCoverageGapReason = 'missing_token' | 'created_token_missing';

export type TokenCoverageSkipReason =
  | 'covered'
  | 'idempotent'
  | 'cooldown'
  | 'failed'
  | 'account_cap'
  | 'round_cap'
  | 'first_round_soft_cap'
  | 'disabled_by_setting';

export type TokenCoverageSkipped = Partial<Record<TokenCoverageSkipReason, number>>;

export type TokenCoverageGap = {
  catalogId: number;
  accountId: number;
  accountName: string;
  siteId: number;
  siteName: string;
  groupValue: string;
  groupName: string;
  reason: TokenCoverageGapReason;
};

export type TokenCoveragePlan = {
  now: number;
  /** 覆盖补齐开关；关闭时只规划不执行（dry-run 仍返回将补建清单）。 */
  enabled: boolean;
  candidateAccounts: number;
  activeCatalogGroups: number;
  /** 全部缺口（不受护栏裁剪）。 */
  gaps: TokenCoverageGap[];
  /** 本轮按护栏实际会补建的缺口。 */
  planned: TokenCoverageGap[];
  /** 已有令牌、需要把目录状态翻成 covered 的目录行。 */
  coveredCatalogIds: number[];
  skipped: TokenCoverageSkipped;
  budget: {
    perAccount: number;
    perRound: number;
    softCap: number;
    softCapRemaining: number;
  };
};

export type TokenCoverageProvisionItem = {
  accountId: number;
  accountName: string;
  siteId: number;
  siteName: string;
  catalogId: number;
  groupValue: string;
  groupName: string;
  status: 'planned' | 'created' | 'failed';
  tokenName?: string;
  tokenId?: number;
  valueStatus?: string;
  message?: string;
};

export type TokenCoverageProvisionResult = {
  dryRun: boolean;
  enabled: boolean;
  planned: TokenCoverageGap[];
  skipped: TokenCoverageSkipped;
  coveredMarked: number;
  created: number;
  failed: number;
  items: TokenCoverageProvisionItem[];
};

export type AccountTokenCoverageInput = {
  /** 只处理这些账号；省略表示全部候选账号。 */
  accountIds?: number[];
  /** dry-run 只读，不写目录状态、不调上游创建。 */
  dryRun?: boolean;
  /** 测试注入的当前时间（毫秒）。 */
  now?: number;
};

type AccountWithSiteRow = {
  accounts: typeof schema.accounts.$inferSelect;
  sites: typeof schema.sites.$inferSelect;
};

type ProvisionContext = {
  row: AccountWithSiteRow;
  catalogRows: AccountTokenGroupCatalogRow[];
  now: number;
};

type CoverageCandidate = {
  account: typeof schema.accounts.$inferSelect;
  site: typeof schema.sites.$inferSelect;
};

function bump(bucket: TokenCoverageSkipped, reason: TokenCoverageSkipReason): void {
  bucket[reason] = (bucket[reason] ?? 0) + 1;
}

function clampSetting(value: unknown, min: number, max: number, fallback: number): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(numeric)));
}

function parseTimestampMs(value: string | null | undefined): number | null {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return null;
  const normalized = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

/** 失败冷却：cooldownMinutes × 2^(attempts-1)，上限 6h。 */
export function resolveAccountTokenProvisionCooldownMs(attempts: number, baseMinutes: number): number {
  const base = Math.max(1, Math.trunc(baseMinutes)) * 60_000;
  const exponent = Math.max(0, Math.min(6, Math.trunc(attempts) - 1));
  return Math.min(base * 2 ** exponent, ACCOUNT_TOKEN_PROVISION_COOLDOWN_CAP_MS);
}

function readProvisionBudget() {
  return {
    perAccount: clampSetting(config.accountTokenProvisionMaxPerAccount, 1, 10, 2),
    perRound: clampSetting(config.accountTokenProvisionMaxPerRound, 1, 100, 20),
    cooldownMinutes: clampSetting(config.accountTokenProvisionCooldownMinutes, 5, 1440, 30),
  };
}

function isProvisionEnabled(): boolean {
  return config.accountTokenProvisionEnabled !== false;
}

async function listCoverageCandidates(accountIds?: number[]): Promise<CoverageCandidate[]> {
  const filterIds = Array.isArray(accountIds)
    ? new Set(accountIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))
    : null;
  if (filterIds && filterIds.size === 0) return [];

  const rows = await db
    .select()
    .from(schema.accounts)
    .innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id))
    .all();

  return rows
    .filter((row) => {
      if (isSiteDisabled(row.sites.status)) return false;
      if (row.accounts.status !== 'active') return false;
      if (isApiKeyConnection(row.accounts)) return false;
      if (typeof row.accounts.accessToken !== 'string' || !row.accounts.accessToken.trim()) return false;
      if (filterIds && !filterIds.has(row.accounts.id)) return false;
      return true;
    })
    .sort((left, right) => left.accounts.id - right.accounts.id)
    .map((row) => ({ account: row.accounts, site: row.sites }));
}

/** 24h 窗口内已补建过的目录行数量（provisioned_at 计数）。 */
async function countRecentProvisioned(now: number): Promise<number> {
  const cutoff = now - ACCOUNT_TOKEN_PROVISION_SOFT_CAP_WINDOW_MS;
  const rows = await db
    .select({ provisionedAt: schema.accountTokenGroups.provisionedAt })
    .from(schema.accountTokenGroups)
    .where(isNotNull(schema.accountTokenGroups.provisionedAt))
    .all();
  let count = 0;
  for (const row of rows) {
    const ms = parseTimestampMs(row.provisionedAt);
    if (ms != null && ms >= cutoff) count += 1;
  }
  return count;
}

/**
 * 规划覆盖缺口（纯读）。缺口 = 目录 active 分组中，没有任何本地令牌按 group_ref_id 挂上去的分组。
 * 掩码令牌（value_status='masked_pending'）也算已覆盖，不再补建。
 */
export async function planAccountTokenCoverage(input: { accountIds?: number[]; now?: number } = {}): Promise<TokenCoveragePlan> {
  const now = input.now ?? Date.now();
  const candidates = await listCoverageCandidates(input.accountIds);
  const accountIds = candidates.map((candidate) => candidate.account.id);
  const catalogs = accountIds.length > 0
    ? await listAccountTokenGroupCatalogs(accountIds)
    : new Map<number, AccountTokenGroupCatalogRow[]>();
  const tokenRows = accountIds.length > 0
    ? await db
        .select({
          id: schema.accountTokens.id,
          accountId: schema.accountTokens.accountId,
          groupRefId: schema.accountTokens.groupRefId,
        })
        .from(schema.accountTokens)
        .where(inArray(schema.accountTokens.accountId, accountIds))
        .all()
    : [];

  const tokenRowIds = new Set(tokenRows.map((row) => row.id));
  const coveredCatalogIds = new Set<number>();
  for (const row of tokenRows) {
    if (row.groupRefId != null) coveredCatalogIds.add(Number(row.groupRefId));
  }

  const budget = readProvisionBudget();
  const gaps: TokenCoverageGap[] = [];
  const coveredForRewrite: number[] = [];
  const skipped: TokenCoverageSkipped = {};
  let activeCatalogGroups = 0;

  for (const candidate of candidates) {
    const rows = pickActiveCatalogRows(catalogs.get(candidate.account.id) ?? []);
    activeCatalogGroups += rows.length;
    for (const row of rows) {
      if (coveredCatalogIds.has(row.id)) {
        bump(skipped, 'covered');
        if (row.provisionState !== 'covered') coveredForRewrite.push(row.id);
        continue;
      }
      const attempts = Number(row.provisionAttempts ?? 0);
      if (row.provisionState === 'failed' && attempts >= ACCOUNT_TOKEN_PROVISION_MAX_ATTEMPTS) {
        bump(skipped, 'failed');
        continue;
      }
      const nextRetryAt = parseTimestampMs(row.provisionNextRetryAt);
      if (nextRetryAt != null && nextRetryAt > now) {
        bump(skipped, 'cooldown');
        continue;
      }
      const provisionTokenId = row.provisionTokenId == null ? null : Number(row.provisionTokenId);
      if (row.provisionState === 'created' && provisionTokenId != null && tokenRowIds.has(provisionTokenId)) {
        bump(skipped, 'idempotent');
        continue;
      }
      gaps.push({
        catalogId: row.id,
        accountId: candidate.account.id,
        accountName: candidate.account.username || `account-${candidate.account.id}`,
        siteId: candidate.site.id,
        siteName: candidate.site.name,
        groupValue: row.groupValue,
        groupName: resolveCatalogGroupDisplayName({ name: row.name, groupValue: row.groupValue }),
        reason: row.provisionState === 'created' ? 'created_token_missing' : 'missing_token',
      });
    }
  }


  const softCapRemaining = Math.max(0, ACCOUNT_TOKEN_PROVISION_SOFT_CAP - (await countRecentProvisioned(now)));
  const planned: TokenCoverageGap[] = [];
  const perAccountCount = new Map<number, number>();
  for (const gap of gaps) {
    const usedByAccount = perAccountCount.get(gap.accountId) ?? 0;
    if (usedByAccount >= budget.perAccount) {
      bump(skipped, 'account_cap');
      continue;
    }
    if (planned.length >= budget.perRound) {
      bump(skipped, 'round_cap');
      continue;
    }
    if (planned.length >= softCapRemaining) {
      bump(skipped, 'first_round_soft_cap');
      continue;
    }
    perAccountCount.set(gap.accountId, usedByAccount + 1);
    planned.push(gap);
  }

  return {
    now,
    enabled: isProvisionEnabled(),
    candidateAccounts: candidates.length,
    activeCatalogGroups,
    gaps,
    planned,
    coveredCatalogIds: coveredForRewrite,
    skipped,
    budget: {
      perAccount: budget.perAccount,
      perRound: budget.perRound,
      softCap: ACCOUNT_TOKEN_PROVISION_SOFT_CAP,
      softCapRemaining,
    },
  };
}

function pickProvisionTokenName(baseName: string, usedNames: ReadonlySet<string>): string {
  const trimmed = baseName.trim() || 'metapi';
  if (!usedNames.has(trimmed)) return trimmed;
  for (let suffix = 2; suffix <= 99; suffix += 1) {
    const candidate = `${trimmed}-${suffix}`;
    if (!usedNames.has(candidate)) return candidate;
  }
  return `${trimmed}-${Date.now()}`;
}

function collectUsedNamesByGroup(tokens: ApiTokenInfo[]): Map<string, Set<string>> {
  const buckets = new Map<string, Set<string>>();
  for (const token of tokens) {
    const name = String(token.name ?? '').trim();
    if (!name) continue;
    const key = normalizeTokenGroupValue(token.tokenGroup);
    const bucket = buckets.get(key) ?? new Set<string>();
    bucket.add(name);
    buckets.set(key, bucket);
  }
  return buckets;
}

function findProvisionedToken(tokens: ApiTokenInfo[], name: string, groupValue: string): ApiTokenInfo | null {
  const target = name.trim();
  const groupKey = normalizeTokenGroupValue(groupValue);
  const sameName = tokens.filter((token) => String(token.name ?? '').trim() === target);
  if (sameName.length === 0) return null;
  const exact = sameName.filter((token) => normalizeTokenGroupValue(token.tokenGroup) === groupKey);
  if (exact.length > 0) return exact[0];
  if (sameName.length === 1 && !normalizeTokenGroupValue(sameName[0].tokenGroup)) return sameName[0];
  return null;
}

async function fetchUpstreamTokens(context: {
  adapter: NonNullable<ReturnType<typeof getAdapter>>;
  siteUrl: string;
  accessToken: string;
  platformUserId: number | undefined;
  proxyUrl: string | null | undefined;
}): Promise<ApiTokenInfo[]> {
  return withTimeout(
    () => withAccountProxyOverride(context.proxyUrl,
      () => context.adapter.getApiTokens(
        context.siteUrl,
        context.accessToken,
        context.platformUserId,
        { diagnostics: createApiTokenFetchDiagnostics() },
      )),
    PROVISION_TIMEOUT_MS,
    `token provision timeout (${Math.round(PROVISION_TIMEOUT_MS / 1000)}s)`,
  );
}

async function markCatalogCovered(catalogIds: readonly number[], now: number): Promise<number> {
  if (catalogIds.length === 0) return 0;
  const updatedAt = new Date(now).toISOString();
  await db.update(schema.accountTokenGroups)
    .set({ provisionState: 'covered', updatedAt })
    .where(inArray(schema.accountTokenGroups.id, [...catalogIds]))
    .run();
  return catalogIds.length;
}

async function recordProvisionFailure(
  catalogRow: AccountTokenGroupCatalogRow,
  now: number,
  message: string,
  cooldownMinutes: number,
): Promise<void> {
  const attempts = Number(catalogRow.provisionAttempts ?? 0) + 1;
  const exhausted = attempts >= ACCOUNT_TOKEN_PROVISION_MAX_ATTEMPTS;
  const updatedAt = new Date(now).toISOString();
  await db.update(schema.accountTokenGroups)
    .set({
      provisionState: exhausted ? 'failed' : catalogRow.provisionState,
      provisionAttempts: attempts,
      provisionError: message.slice(0, 500),
      provisionNextRetryAt: exhausted ? null : new Date(now + resolveAccountTokenProvisionCooldownMs(attempts, cooldownMinutes)).toISOString(),
      updatedAt,
    })
    .where(eq(schema.accountTokenGroups.id, catalogRow.id))
    .run();
}

async function recordProvisionSuccess(
  catalogRow: AccountTokenGroupCatalogRow,
  tokenId: number,
  now: number,
): Promise<void> {
  const iso = new Date(now).toISOString();
  await db.update(schema.accountTokenGroups)
    .set({
      provisionState: 'created',
      provisionTokenId: tokenId,
      provisionedAt: iso,
      provisionAttempts: 0,
      provisionNextRetryAt: null,
      provisionError: null,
      updatedAt: iso,
    })
    .where(eq(schema.accountTokenGroups.id, catalogRow.id))
    .run();
}

/**
 * 写入补建得到的本地令牌行：同一 token 字符串已存在时更新它（同步可能抢跑），否则插入。
 * 明文 → value_status='ready' 且启用；掩码 → 'masked_pending' 且禁用，等下一轮同步收敛。
 */
async function upsertProvisionedToken(input: {
  accountId: number;
  accountIdentityRevision: number;
  name: string;
  tokenValue: string;
  groupValue: string;
  catalogRows: AccountTokenGroupCatalogRow[];
  valueStatus: string;
  now: number;
}): Promise<number> {
  const iso = new Date(input.now).toISOString();
  const bindingColumns = toTokenBindingColumns(resolveTokenGroupBinding(input.groupValue, input.catalogRows));
  const ready = input.valueStatus === ACCOUNT_TOKEN_VALUE_STATUS_READY;
  const existing = await db
    .select()
    .from(schema.accountTokens)
    .where(and(
      eq(schema.accountTokens.accountId, input.accountId),
      eq(schema.accountTokens.token, input.tokenValue),
    ))
    .get();
  if (existing) {
    await db.update(schema.accountTokens)
      .set({
        name: input.name,
        tokenGroup: input.groupValue,
        ...bindingColumns,
        valueStatus: input.valueStatus,
        enabled: ready,
        updatedAt: iso,
      })
      .where(eq(schema.accountTokens.id, existing.id))
      .run();
    return existing.id;
  }
  const inserted = await insertAndGetById<{ id: number }>({
    table: schema.accountTokens,
    idColumn: schema.accountTokens.id,
    values: {
      accountId: input.accountId,
      name: input.name,
      token: input.tokenValue,
      tokenGroup: input.groupValue,
      ...bindingColumns,
      accountIdentityRevision: input.accountIdentityRevision,
      identityStatus: 'active',
      valueStatus: input.valueStatus,
      source: 'provisioned',
      enabled: ready,
      isDefault: false,
      createdAt: iso,
      updatedAt: iso,
    },
    insertErrorMessage: '补建令牌写入失败',
  });
  return inserted.id;
}

async function provisionAccountGaps(
  gaps: TokenCoverageGap[],
  context: ProvisionContext,
  cooldownMinutes: number,
): Promise<TokenCoverageProvisionItem[]> {
  const { row, now } = context;
  const account = row.accounts;
  const site = row.sites;
  const accountName = account.username || `account-${account.id}`;
  const baseItems = gaps.map((gap) => ({
    accountId: account.id,
    accountName,
    siteId: site.id,
    siteName: site.name,
    catalogId: gap.catalogId,
    groupValue: gap.groupValue,
    groupName: gap.groupName,
    status: 'failed' as const,
  }));

  const adapter = getAdapter(site.platform);
  if (!adapter) {
    return baseItems.map((item) => ({ ...item, message: `不支持的平台: ${site.platform}` }));
  }

  const platformUserId = resolvePlatformUserId(account.extraConfig, account.username);
  const proxyUrl = getProxyUrlFromExtraConfig(account.extraConfig);
  const catalogById = new Map(context.catalogRows.map((catalogRow) => [catalogRow.id, catalogRow]));

  let tokens: ApiTokenInfo[];
  try {
    tokens = await fetchUpstreamTokens({ adapter, siteUrl: site.url, accessToken: account.accessToken, platformUserId, proxyUrl });
  } catch (error: any) {
    const message = `读取上游令牌列表失败：${error?.message || 'unknown error'}`;
    for (const gap of gaps) {
      const catalogRow = catalogById.get(gap.catalogId);
      if (catalogRow) await recordProvisionFailure(catalogRow, now, message, cooldownMinutes);
    }
    return baseItems.map((item) => ({ ...item, message }));
  }

  const usedNames = collectUsedNamesByGroup(tokens);
  const items: TokenCoverageProvisionItem[] = [];
  for (const gap of gaps) {
    const catalogRow = catalogById.get(gap.catalogId);
    if (!catalogRow) {
      items.push({ ...baseItems.find((item) => item.catalogId === gap.catalogId)!, message: '分组目录行已消失' });
      continue;
    }
    const baseName = resolveCatalogGroupDisplayName({ name: catalogRow.name, groupValue: catalogRow.groupValue });
    const groupKey = normalizeTokenGroupValue(catalogRow.groupValue);
    const groupNames = usedNames.get(groupKey) ?? new Set<string>();
    const tokenName = pickProvisionTokenName(baseName, groupNames);
    try {
      const createResult = await withTimeout(
        () => withAccountProxyOverride(proxyUrl,
          () => adapter.createApiToken(site.url, account.accessToken, platformUserId, {
            name: tokenName,
            group: catalogRow.groupValue,
            unlimitedQuota: true,
            expiredTime: -1,
            modelLimitsEnabled: false,
          })),
        PROVISION_TIMEOUT_MS,
        `token provision timeout (${Math.round(PROVISION_TIMEOUT_MS / 1000)}s)`,
      );
      if (!isApiTokenCreateSuccess(createResult)) {
        throw new Error('上游拒绝创建令牌');
      }
      groupNames.add(tokenName);
      usedNames.set(groupKey, groupNames);

      const refreshed = await fetchUpstreamTokens({ adapter, siteUrl: site.url, accessToken: account.accessToken, platformUserId, proxyUrl });
      const created = findProvisionedToken(refreshed, tokenName, catalogRow.groupValue);
      const tokenValue = created ? String(created.key ?? '').trim() : '';
      if (!created || !tokenValue) {
        const message = '创建成功但回读未确认';
        await recordProvisionFailure(catalogRow, now, message, cooldownMinutes);
        items.push({ ...baseItems.find((item) => item.catalogId === gap.catalogId)!, tokenName, message });
        continue;
      }
      const valueStatus = isMaskedApiTokenKey(tokenValue)
        ? ACCOUNT_TOKEN_VALUE_STATUS_MASKED_PENDING
        : ACCOUNT_TOKEN_VALUE_STATUS_READY;
      const tokenId = await upsertProvisionedToken({
        accountId: account.id,
        accountIdentityRevision: Number(account.identityRevision ?? 1),
        name: tokenName,
        tokenValue,
        groupValue: catalogRow.groupValue,
        catalogRows: context.catalogRows,
        valueStatus,
        now,
      });
      await recordProvisionSuccess(catalogRow, tokenId, now);
      items.push({
        ...baseItems.find((item) => item.catalogId === gap.catalogId)!,
        status: 'created',
        tokenName,
        tokenId,
        valueStatus,
      });
    } catch (error: any) {
      const message = String(error?.message || 'provision failed').slice(0, 500);
      await recordProvisionFailure(catalogRow, now, message, cooldownMinutes);
      items.push({ ...baseItems.find((item) => item.catalogId === gap.catalogId)!, tokenName, message });
    }
  }
  return items;
}

async function loadAccountWithSite(accountId: number): Promise<AccountWithSiteRow | null> {
  const row = await db
    .select()
    .from(schema.accounts)
    .innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id))
    .where(eq(schema.accounts.id, accountId))
    .get();
  return row ?? null;
}

async function executePlan(plan: TokenCoveragePlan, now: number): Promise<TokenCoverageProvisionItem[]> {
  const budget = readProvisionBudget();
  const byAccount = new Map<number, TokenCoverageGap[]>();
  for (const gap of plan.planned) {
    const bucket = byAccount.get(gap.accountId) ?? [];
    bucket.push(gap);
    byAccount.set(gap.accountId, bucket);
  }
  const tasks = [...byAccount.entries()].map(([accountId, gaps]) => ({ accountId, gaps }));
  const results = await mapWithConcurrency(tasks, ACCOUNT_TOKEN_PROVISION_CONCURRENCY, async (task) => {
    const row = await loadAccountWithSite(task.accountId);
    if (!row) {
      return task.gaps.map((gap) => ({
        accountId: gap.accountId,
        accountName: gap.accountName,
        siteId: gap.siteId,
        siteName: gap.siteName,
        catalogId: gap.catalogId,
        groupValue: gap.groupValue,
        groupName: gap.groupName,
        status: 'failed' as const,
        message: '账号已不存在或不满足候选条件',
      }));
    }
    const catalogRows = await listAccountTokenGroupCatalog(task.accountId);
    return provisionAccountGaps(task.gaps, { row, catalogRows, now }, budget.cooldownMinutes);
  });
  return results.flat();
}

async function runCoverageProvision(input: AccountTokenCoverageInput): Promise<TokenCoverageProvisionResult> {
  const now = input.now ?? Date.now();
  const plan = await planAccountTokenCoverage({ accountIds: input.accountIds, now });
  const skipped: TokenCoverageSkipped = { ...plan.skipped };

  if (input.dryRun) {
    return {
      dryRun: true,
      enabled: plan.enabled,
      planned: plan.planned,
      skipped,
      coveredMarked: 0,
      created: 0,
      failed: 0,
      items: plan.planned.map((gap) => ({
        accountId: gap.accountId,
        accountName: gap.accountName,
        siteId: gap.siteId,
        siteName: gap.siteName,
        catalogId: gap.catalogId,
        groupValue: gap.groupValue,
        groupName: gap.groupName,
        status: 'planned' as const,
      })),
    };
  }

  // 开关关闭时严格只规划：不写目录、不建令牌。
  if (!plan.enabled) {
    bump(skipped, 'disabled_by_setting');
    return { dryRun: false, enabled: false, planned: plan.planned, skipped, coveredMarked: 0, created: 0, failed: 0, items: [] };
  }
  const coveredMarked = await markCatalogCovered(plan.coveredCatalogIds, now);
  if (plan.planned.length === 0) {
    return { dryRun: false, enabled: true, planned: plan.planned, skipped, coveredMarked, created: 0, failed: 0, items: [] };
  }

  const items = await executePlan(plan, now);
  const created = items.filter((item) => item.status === 'created').length;
  const failed = items.filter((item) => item.status === 'failed').length;
  return { dryRun: false, enabled: true, planned: plan.planned, skipped, coveredMarked, created, failed, items };
}

let activeProvision: Promise<TokenCoverageProvisionResult> | null = null;

/**
 * 单飞锁：同一时刻只跑一轮覆盖补齐（scheduler 与手动触发共用）。
 * 开关关闭时只做只读规划（不回写目录、不创建上游令牌）。
 */
export function reconcileAccountTokenCoverage(input: AccountTokenCoverageInput = {}): Promise<TokenCoverageProvisionResult> {
  if (activeProvision) return activeProvision;
  const run = runCoverageProvision(input).finally(() => {
    activeProvision = null;
  });
  activeProvision = run;
  return run;
}

export function isAccountTokenCoverageRunning(): boolean {
  return activeProvision != null;
}

export function resetAccountTokenCoverageStateForTests(): void {
  activeProvision = null;
}
