import { and, eq, inArray } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import {
  buildStoredAccountTokenGroups,
  getAccountTokenGroupsFromExtraConfig,
  getProxyUrlFromExtraConfig,
  isApiKeyConnection,
  mergeAccountExtraConfig,
  resolvePlatformUserId,
} from './accountExtraConfig.js';
import { syncAccountTokenGroupCatalog } from './accountTokenGroupCatalogService.js';
import { getAdapter } from './platforms/index.js';
import { type ApiTokenGroupInfo } from './platforms/base.js';
import { withAccountProxyOverride } from './siteProxy.js';
import { config } from '../config.js';

/** 分组快照的默认刷新周期：可在设置页调整，默认 1 小时。 */
export const ACCOUNT_TOKEN_GROUP_SNAPSHOT_TTL_MS = 6 * 60 * 60 * 1000;

/** 当前生效的分组刷新周期，来自设置项（分钟）。 */
export function resolveAccountTokenGroupSnapshotTtlMs(): number {
  return Math.max(5, Math.trunc(config.accountTokenGroupRefreshIntervalMinutes || 60)) * 60 * 1000;
}

/** 批量刷新分组时同时请求上游的账号数。 */
export const ACCOUNT_TOKEN_GROUP_REFRESH_CONCURRENCY = 4;

/** 某个账号刷新失败后的重试冷却时间：冷却期内读取接口不会再次触发它的上游请求。 */
export const ACCOUNT_TOKEN_GROUP_FAILURE_RETRY_MS = 5 * 60 * 1000;

const DEFAULT_GROUP_DETAILS: ApiTokenGroupInfo[] = [{ value: 'default', name: 'default' }];

export type AccountTokenGroupSnapshot = {
  accountId: number;
  groups: ApiTokenGroupInfo[];
  updatedAt: number;
};

export type AccountTokenGroupRefreshFailure = {
  accountId: number;
  message: string;
  at: number;
};

export type AccountTokenGroupRefreshResult = {
  refreshedAccountIds: number[];
  /** 缺访问凭据被降级（无法拉上游）而跳过的账号，不计入失败。 */
  skippedAccountIds: number[];
  failures: AccountTokenGroupRefreshFailure[];
  finishedAt: number;
};

export type AccountTokenGroupSnapshotView = {
  snapshots: AccountTokenGroupSnapshot[];
  eligibleAccountIds: number[];
  failures: AccountTokenGroupRefreshFailure[];
  refreshing: boolean;
  staleAccountIds: number[];
  /** 缺访问凭据、只能降级展示已落库快照的账号，始终 stale。 */
  degradedAccountIds: number[];
  lastRefreshAt: number | null;
  ttlMs: number;
};

/** 分组拉取的可预期失败，携带 HTTP 语义状态码供路由层直接透传。 */
export class AccountTokenGroupError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 502) {
    super(message);
    this.name = 'AccountTokenGroupError';
    this.statusCode = statusCode;
  }
}

export type AccountSiteRow = {
  accounts: typeof schema.accounts.$inferSelect;
  sites: typeof schema.sites.$inferSelect;
};

let activeRefresh: Promise<AccountTokenGroupRefreshResult> | null = null;
let lastRefreshAt: number | null = null;
const refreshFailures = new Map<number, AccountTokenGroupRefreshFailure>();

function isGroupFetchEligible(account: AccountSiteRow['accounts']): boolean {
  return !isApiKeyConnection(account);
}

/** 账号是否具备访问上游所需的凭据（session 模式但 accessToken 为空时不算）。 */
function hasGroupFetchCredential(account: AccountSiteRow['accounts']): boolean {
  return Boolean((account.accessToken || '').trim());
}

/** 缺凭据时的降级结果：优先给已落库快照，没有快照则给默认分组，保证分组仍可见。 */
function resolveStoredGroupDetails(account: AccountSiteRow['accounts']): ApiTokenGroupInfo[] {
  const stored = getAccountTokenGroupsFromExtraConfig(account.extraConfig);
  const groups = stored?.groups.length ? normalizeGroupDetails(stored.groups) : [];
  if (groups.length > 0) return groups;
  return DEFAULT_GROUP_DETAILS.map((group) => ({ ...group }));
}

function normalizeGroupDetails(groups: ApiTokenGroupInfo[]): ApiTokenGroupInfo[] {
  const byValue = new Map<string, ApiTokenGroupInfo>();
  for (const group of groups) {
    const value = String(group.value || '').trim();
    if (!value) continue;
    const name = String(group.name || value).trim() || value;
    const description = typeof group.description === 'string' ? group.description.trim() : '';
    const rateMultiplier = group.rateMultiplier;
    const normalized: ApiTokenGroupInfo = {
      value,
      name,
      ...(description ? { description } : {}),
      ...(group.id ? { id: String(group.id).trim() } : {}),
      ...(typeof rateMultiplier === 'number' && Number.isFinite(rateMultiplier)
        ? { rateMultiplier }
        : {}),
    };
    const existing = byValue.get(value);
    byValue.set(value, existing
      ? {
          ...existing,
          id: existing.id || normalized.id,
          name: existing.name === existing.value && normalized.name !== normalized.value
            ? normalized.name
            : existing.name,
          description: existing.description || normalized.description,
          rateMultiplier: existing.rateMultiplier ?? normalized.rateMultiplier,
        }
      : normalized);
  }
  return Array.from(byValue.values());
}

function groupDetailsFromGroupValues(groups: string[]): ApiTokenGroupInfo[] {
  return groups.map((group) => ({ value: group, name: group }));
}

type SnapshotScope = {
  accountIds?: readonly number[];
  siteId?: number;
};

async function listAccountSiteRows(scope: SnapshotScope = {}): Promise<AccountSiteRow[]> {
  const ids = scope.accountIds ? [...new Set(scope.accountIds)] : null;
  if (ids?.length === 0) return [];
  return db.select()
    .from(schema.accounts)
    .innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id))
    .where(and(
      ids ? inArray(schema.accounts.id, ids) : undefined,
      typeof scope.siteId === 'number' && Number.isFinite(scope.siteId) ? eq(schema.accounts.siteId, scope.siteId) : undefined,
    ))
    .all();
}

/** 本次分组清单的来路：上游真实返回，还是平台显式声明的兜底分组。 */
export type AccountTokenGroupSnapshotSource = 'upstream' | 'declared';

export type AccountTokenGroupDetails = {
  groups: ApiTokenGroupInfo[];
  source: AccountTokenGroupSnapshotSource;
};

/**
 * 直接从上游拉取某账号的分组明细，失败时抛 AccountTokenGroupError。
 * 账号缺访问凭据时降级为已落库快照（或声明的默认分组），不再当成 400 错误。
 *
 * 上游返回空清单时不再凭空造 default 分组覆盖快照：有历史快照就沿用（source 仍记 upstream），
 * 只有连历史快照都没有时才回退到平台声明的默认分组（source='declared'）。
 */
export async function fetchAccountTokenGroupDetails(
  account: AccountSiteRow['accounts'],
  site: AccountSiteRow['sites'],
): Promise<AccountTokenGroupDetails> {
  const accessToken = (account.accessToken || '').trim();
  if (!accessToken) {
    return { groups: resolveStoredGroupDetails(account), source: 'upstream' };
  }
  const adapter = getAdapter(site.platform);
  if (!adapter) {
    throw new AccountTokenGroupError(`不支持的平台: ${site.platform}`, 400);
  }

  const platformUserId = resolvePlatformUserId(account.extraConfig, account.username);
  const groupDetails = await withAccountProxyOverride(
    getProxyUrlFromExtraConfig(account.extraConfig),
    async () => {
      if (typeof adapter.getUserGroupDetails === 'function') {
        return adapter.getUserGroupDetails(site.url, accessToken, platformUserId);
      }
      const groups = await adapter.getUserGroups(site.url, accessToken, platformUserId);
      return groupDetailsFromGroupValues(
        Array.from(new Set((groups || []).map((item) => String(item || '').trim()).filter(Boolean))),
      );
    },
  );
  const normalized = normalizeGroupDetails(groupDetails || []);
  if (normalized.length > 0) {
    return { groups: normalized, source: 'upstream' };
  }
  const stored = getAccountTokenGroupsFromExtraConfig(account.extraConfig);
  const storedGroups = stored?.groups.length ? normalizeGroupDetails(stored.groups) : [];
  if (storedGroups.length > 0) {
    return { groups: storedGroups, source: 'upstream' };
  }
  return { groups: DEFAULT_GROUP_DETAILS.map((group) => ({ ...group })), source: 'declared' };
}

/**
 * 落库一轮分组快照：account 表的 extraConfig 快照（兼容旧读路径）与
 * account_token_groups 目录（唯一真值）双写，返回落库后的明细。
 */
async function persistAccountTokenGroupSnapshot(
  account: AccountSiteRow['accounts'],
  details: AccountTokenGroupDetails,
): Promise<ApiTokenGroupInfo[]> {
  const stored = buildStoredAccountTokenGroups(details.groups);
  if (!stored) return details.groups;
  await db.update(schema.accounts)
    .set({
      extraConfig: mergeAccountExtraConfig(account.extraConfig, {
        accountTokenGroups: stored,
      }),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(schema.accounts.id, account.id))
    .run();
  await syncAccountTokenGroupCatalog({
    accountId: account.id,
    siteId: account.siteId,
    groups: details.groups,
    origin: details.source,
  });
  return stored.groups;
}

type AccountTokenGroupRefreshOutcome = {
  groups: ApiTokenGroupInfo[];
  /** true 表示缺访问凭据，本次没有触达上游也没有落库。 */
  degraded: boolean;
};

async function refreshAccountTokenGroupSnapshotOutcome(
  row: AccountSiteRow,
): Promise<AccountTokenGroupRefreshOutcome> {
  if (!hasGroupFetchCredential(row.accounts)) {
    return { groups: resolveStoredGroupDetails(row.accounts), degraded: true };
  }
  const details = await fetchAccountTokenGroupDetails(row.accounts, row.sites);
  const storedGroups = await persistAccountTokenGroupSnapshot(row.accounts, details);
  refreshFailures.delete(row.accounts.id);
  return { groups: storedGroups, degraded: false };
}

/** 刷新单个账号的分组快照（拉上游 + 落库），供批量刷新与单账号接口共用。 */
export async function refreshAccountTokenGroupSnapshot(
  row: AccountSiteRow,
): Promise<ApiTokenGroupInfo[]> {
  return (await refreshAccountTokenGroupSnapshotOutcome(row)).groups;
}

/** 按账号 ID 拉取并落库分组快照；账号不存在/不支持时抛 AccountTokenGroupError。 */
export async function refreshAccountTokenGroupSnapshotById(accountId: number): Promise<ApiTokenGroupInfo[]> {
  const row = await db.select()
    .from(schema.accounts)
    .innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id))
    .where(eq(schema.accounts.id, accountId))
    .get();
  if (!row) {
    throw new AccountTokenGroupError('账号不存在', 404);
  }
  if (isApiKeyConnection(row.accounts)) {
    throw new AccountTokenGroupError('API Key 连接不支持拉取账号令牌分组', 400);
  }
  return refreshAccountTokenGroupSnapshot(row);
}

async function runAccountTokenGroupRefresh(options: {
  accountIds?: number[];
  concurrency?: number;
}): Promise<AccountTokenGroupRefreshResult> {
  const requestedIds = Array.isArray(options.accountIds) && options.accountIds.length > 0
    ? new Set(options.accountIds.map((id) => Number(id)).filter((id) => Number.isFinite(id) && id > 0))
    : null;
  const rows = (await listAccountSiteRows()).filter((row) => (
    isGroupFetchEligible(row.accounts)
    && (!requestedIds || requestedIds.has(row.accounts.id))
  ));
  const queue = [...rows];
  const concurrency = Math.max(1, Math.min(
    Math.trunc(options.concurrency ?? ACCOUNT_TOKEN_GROUP_REFRESH_CONCURRENCY),
    16,
  ));
  const workerCount = Math.min(concurrency, Math.max(queue.length, 1));
  const refreshedAccountIds: number[] = [];
  const skippedAccountIds: number[] = [];
  const failures: AccountTokenGroupRefreshFailure[] = [];
  const workers = Array.from({ length: workerCount }, async () => {
    while (queue.length > 0) {
      const row = queue.shift();
      if (!row) continue;
      const accountId = row.accounts.id;
      try {
        const outcome = await refreshAccountTokenGroupSnapshotOutcome(row);
        if (outcome.degraded) skippedAccountIds.push(accountId);
        else refreshedAccountIds.push(accountId);
      } catch (error: any) {
        const failure: AccountTokenGroupRefreshFailure = {
          accountId,
          message: error?.message || '拉取上游分组失败',
          at: Date.now(),
        };
        failures.push(failure);
        refreshFailures.set(accountId, failure);
      }
    }
  });
  await Promise.all(workers);
  lastRefreshAt = Date.now();
  return { refreshedAccountIds, skippedAccountIds, failures, finishedAt: lastRefreshAt };
}

export function isAccountTokenGroupRefreshRunning(): boolean {
  return activeRefresh !== null;
}

/** 启动（或加入）一次批量刷新；同一时刻只允许一个批量刷新在飞。 */
export function startAccountTokenGroupRefresh(options: {
  accountIds?: number[];
  concurrency?: number;
} = {}): Promise<AccountTokenGroupRefreshResult> {
  if (activeRefresh) return activeRefresh;
  const run = runAccountTokenGroupRefresh(options).finally(() => {
    activeRefresh = null;
  });
  activeRefresh = run;
  return run;
}

export async function waitForAccountTokenGroupRefresh(): Promise<void> {
  while (activeRefresh) {
    await activeRefresh.catch(() => undefined);
  }
}

type SnapshotTiming = {
  ttlMs?: number;
  now?: number;
};

/** 同一批账号只查一次；索引及原始账号、站点行仅供服务端组合查询。 */
export async function loadAccountTokenGroupSnapshotIndex(options: SnapshotScope & SnapshotTiming = {}) {
  const ttlMs = options.ttlMs ?? resolveAccountTokenGroupSnapshotTtlMs();
  const now = options.now ?? Date.now();
  const rows = (await listAccountSiteRows(options)).filter((row) => isGroupFetchEligible(row.accounts));
  const snapshotByAccountId = new Map<number, AccountTokenGroupSnapshot>();
  const failureByAccountId = new Map<number, AccountTokenGroupRefreshFailure>();
  const staleAccountIds = new Set<number>();
  const degradedAccountIds = new Set<number>();
  for (const { accounts: account } of rows) {
    const stored = getAccountTokenGroupsFromExtraConfig(account.extraConfig);
    if (stored?.groups.length) {
      snapshotByAccountId.set(account.id, { accountId: account.id, groups: stored.groups, updatedAt: stored.updatedAt });
    }
    if (!hasGroupFetchCredential(account)) {
      // 缺访问凭据无法刷新上游：分组仍然可见，但只能按降级快照呈现并始终 stale。
      degradedAccountIds.add(account.id);
      if (!snapshotByAccountId.has(account.id)) {
        snapshotByAccountId.set(account.id, {
          accountId: account.id,
          groups: DEFAULT_GROUP_DETAILS.map((group) => ({ ...group })),
          updatedAt: 0,
        });
      }
      staleAccountIds.add(account.id);
      continue;
    }
    const failure = refreshFailures.get(account.id);
    if (failure) {
      failureByAccountId.set(account.id, failure);
      if (now - failure.at < ACCOUNT_TOKEN_GROUP_FAILURE_RETRY_MS) continue;
    }
    if (!stored?.groups.length || now - stored.updatedAt >= ttlMs) staleAccountIds.add(account.id);
  }
  return {
    rows,
    snapshotByAccountId,
    failureByAccountId,
    staleAccountIds,
    degradedAccountIds,
    lastRefreshAt,
    ttlMs,
  };
}

/**
 * 读取分组快照视图：纯本地读取，不会触达上游。
 * 过期快照由 accountTokenGroupRefreshScheduler 在后台定时刷新。
 */
export async function getAccountTokenGroupSnapshotView(options: SnapshotTiming = {}): Promise<AccountTokenGroupSnapshotView> {
  const index = await loadAccountTokenGroupSnapshotIndex(options);
  return {
    snapshots: [...index.snapshotByAccountId.values()],
    eligibleAccountIds: index.rows.map((row) => row.accounts.id),
    failures: [...index.failureByAccountId.values()],
    refreshing: isAccountTokenGroupRefreshRunning(),
    staleAccountIds: [...index.staleAccountIds],
    degradedAccountIds: [...index.degradedAccountIds],
    lastRefreshAt: index.lastRefreshAt,
    ttlMs: index.ttlMs,
  };
}

export function resetAccountTokenGroupRefreshStateForTests(): void {
  activeRefresh = null;
  lastRefreshAt = null;
  refreshFailures.clear();
}
