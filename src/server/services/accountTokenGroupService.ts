import { eq } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import {
  buildStoredAccountTokenGroups,
  getAccountTokenGroupsFromExtraConfig,
  getProxyUrlFromExtraConfig,
  isApiKeyConnection,
  mergeAccountExtraConfig,
  resolvePlatformUserId,
} from './accountExtraConfig.js';
import { getAdapter } from './platforms/index.js';
import { type ApiTokenGroupInfo } from './platforms/base.js';
import { withAccountProxyOverride } from './siteProxy.js';
import { config } from '../config.js';
import { listAccountGroupModelRecords, requestAccountGroupModelRefresh } from './accountGroupModelService.js';

/** 分组快照的默认刷新周期：可在设置页调整，默认 1 小时。 */
export const ACCOUNT_TOKEN_GROUP_SNAPSHOT_TTL_MS = 60 * 60 * 1000;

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
  failures: AccountTokenGroupRefreshFailure[];
  finishedAt: number;
};

export type AccountTokenGroupSnapshotView = {
  snapshots: AccountTokenGroupSnapshot[];
  eligibleAccountIds: number[];
  failures: AccountTokenGroupRefreshFailure[];
  refreshing: boolean;
  staleAccountIds: number[];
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

type AccountSiteRow = {
  accounts: typeof schema.accounts.$inferSelect;
  sites: typeof schema.sites.$inferSelect;
};

let activeRefresh: Promise<AccountTokenGroupRefreshResult> | null = null;
let lastRefreshAt: number | null = null;
const refreshFailures = new Map<number, AccountTokenGroupRefreshFailure>();

function isGroupFetchEligible(account: AccountSiteRow['accounts']): boolean {
  return !isApiKeyConnection(account);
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

async function listAccountSiteRows(): Promise<AccountSiteRow[]> {
  return db.select()
    .from(schema.accounts)
    .innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id))
    .all();
}

/** 直接从上游拉取某账号的分组明细，失败时抛 AccountTokenGroupError。 */
export async function fetchAccountTokenGroupDetails(
  account: AccountSiteRow['accounts'],
  site: AccountSiteRow['sites'],
): Promise<ApiTokenGroupInfo[]> {
  const adapter = getAdapter(site.platform);
  if (!adapter) {
    throw new AccountTokenGroupError(`不支持的平台: ${site.platform}`, 400);
  }
  const accessToken = (account.accessToken || '').trim();
  if (!accessToken) {
    throw new AccountTokenGroupError('账号缺少访问令牌，无法拉取分组', 400);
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
  const normalized = normalizeGroupDetails(
    (groupDetails || []).length > 0 ? groupDetails : DEFAULT_GROUP_DETAILS,
  );
  return normalized.length > 0 ? normalized : DEFAULT_GROUP_DETAILS.map((group) => ({ ...group }));
}

/** 把分组明细写回账号 extraConfig（持久化快照），返回落库后的明细。 */
async function persistAccountTokenGroupSnapshot(
  account: AccountSiteRow['accounts'],
  groups: ApiTokenGroupInfo[],
): Promise<ApiTokenGroupInfo[]> {
  const stored = buildStoredAccountTokenGroups(groups);
  if (!stored) return groups;
  await db.update(schema.accounts)
    .set({
      extraConfig: mergeAccountExtraConfig(account.extraConfig, {
        accountTokenGroups: stored,
      }),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(schema.accounts.id, account.id))
    .run();
  return stored.groups;
}

/** 刷新单个账号的分组快照（拉上游 + 落库），供批量刷新与单账号接口共用。 */
export async function refreshAccountTokenGroupSnapshot(
  row: AccountSiteRow,
): Promise<ApiTokenGroupInfo[]> {
  const groups = await fetchAccountTokenGroupDetails(row.accounts, row.sites);
  const storedGroups = await persistAccountTokenGroupSnapshot(row.accounts, groups);
  refreshFailures.delete(row.accounts.id);
  return storedGroups;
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
  const failures: AccountTokenGroupRefreshFailure[] = [];
  const workers = Array.from({ length: workerCount }, async () => {
    while (queue.length > 0) {
      const row = queue.shift();
      if (!row) continue;
      const accountId = row.accounts.id;
      try {
        await refreshAccountTokenGroupSnapshot(row);
        refreshedAccountIds.push(accountId);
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
  return { refreshedAccountIds, failures, finishedAt: lastRefreshAt };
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

/**
 * 读取分组快照视图：纯本地读取，不会触达上游。
 * 过期快照由 accountTokenGroupRefreshScheduler 在后台定时刷新。
 */
export async function getAccountTokenGroupSnapshotView(options: {
  ttlMs?: number;
  now?: number;
} = {}): Promise<AccountTokenGroupSnapshotView> {
  const ttlMs = options.ttlMs ?? resolveAccountTokenGroupSnapshotTtlMs();
  const now = options.now ?? Date.now();
  const rows = await listAccountSiteRows();
  const eligibleAccountIds: number[] = [];
  const snapshots: AccountTokenGroupSnapshot[] = [];
  for (const row of rows) {
    const account = row.accounts;
    if (!isGroupFetchEligible(account)) continue;
    eligibleAccountIds.push(account.id);
    const stored = getAccountTokenGroupsFromExtraConfig(account.extraConfig);
    if (!stored || stored.groups.length === 0) continue;
    snapshots.push({
      accountId: account.id,
      groups: stored.groups,
      updatedAt: stored.updatedAt,
    });
  }

  const snapshotByAccountId = new Map(snapshots.map((snapshot) => [snapshot.accountId, snapshot]));
  const staleAccountIds = eligibleAccountIds.filter((accountId) => {
    const failure = refreshFailures.get(accountId);
    if (failure && now - failure.at < ACCOUNT_TOKEN_GROUP_FAILURE_RETRY_MS) return false;
    const snapshot = snapshotByAccountId.get(accountId);
    return !snapshot || now - snapshot.updatedAt >= ttlMs;
  });

  const refreshing = isAccountTokenGroupRefreshRunning();
  const eligibleSet = new Set(eligibleAccountIds);
  return {
    snapshots,
    eligibleAccountIds,
    failures: Array.from(refreshFailures.values()).filter((failure) => eligibleSet.has(failure.accountId)),
    refreshing,
    staleAccountIds,
    lastRefreshAt,
    ttlMs,
  };
}


export const ACCOUNT_TOKEN_GROUP_PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;
export const DEFAULT_ACCOUNT_TOKEN_GROUP_PAGE_SIZE = 20;
export const ACCOUNT_TOKEN_GROUP_PAGE_SORT_FIELDS = [
  'account',
  'site',
  'group',
  'rateMultiplier',
  'status',
  'modelCount',
] as const;

export type AccountTokenGroupPageSortField = typeof ACCOUNT_TOKEN_GROUP_PAGE_SORT_FIELDS[number];

export const ACCOUNT_TOKEN_GROUP_ROW_STATUSES = ['ready', 'stale', 'failed', 'missing'] as const;
export type AccountTokenGroupRowStatus = (typeof ACCOUNT_TOKEN_GROUP_ROW_STATUSES)[number];

/**
 * One row per account × group. A group belongs to the account that was granted
 * it (its rate multiplier comes from that account's site), so rows are never
 * aggregated by group name across accounts.
 */
export type AccountTokenGroupPageRow = {
  accountId: number;
  accountName: string;
  /** 账号自身状态（active/expired/disabled），列表里显示在账号名下方。 */
  accountStatus: string | null;
  siteId: number;
  siteName: string;
  platform: string;
  group: string;
  groupName: string;
  description: string | null;
  rateMultiplier: number | null;
  status: AccountTokenGroupRowStatus;
  statusMessage: string | null;
  updatedAt: string | null;
  /** 该分组已落库的可用模型数（后台任务写 account_group_models）。 */
  modelCount: number;
  modelStatus: 'ready' | 'pending' | 'unavailable';
  modelFetchedAt: string | null;
};

export type AccountTokenGroupPageOptions = {
  page?: number;
  pageSize?: number;
  q?: string;
  /** 模型关键词：命中该「账号 × 分组」已落库的模型名。 */
  model?: string;
  sort?: string;
  order?: string;
  siteId?: number;
  /** 行状态筛选：ready|stale|failed|missing；'all'/空/非法值不筛。 */
  status?: string;
};

/**
 * 分组页统计摘要必须来自全量快照，不能只统计当前页：
 * 账号数/分组条数/待查询/失败/上次刷新都是页面头部与空态文案的依据。
 */
export type AccountTokenGroupPageStats = {
  eligibleAccountCount: number;
  groupRowCount: number;
  pendingAccountCount: number;
  failedAccountCount: number;
  lastRefreshAt: string | null;
};

export type AccountTokenGroupPagePayload = {
  items: AccountTokenGroupPageRow[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
  stats: AccountTokenGroupPageStats;
};

function resolveGroupRowAccountName(account: AccountSiteRow['accounts']): string {
  const username = typeof account.username === 'string' ? account.username.trim() : '';
  if (username) return username;
  const remark = typeof account.remark === 'string' ? account.remark.trim() : '';
  if (remark) return remark;
  return '未命名';
}

function normalizeGroupPageSize(value: unknown): number {
  const parsed = Math.trunc(Number(value));
  return (ACCOUNT_TOKEN_GROUP_PAGE_SIZE_OPTIONS as readonly number[]).includes(parsed)
    ? parsed
    : DEFAULT_ACCOUNT_TOKEN_GROUP_PAGE_SIZE;
}

function compareGroupRows(
  left: AccountTokenGroupPageRow,
  right: AccountTokenGroupPageRow,
  sort: AccountTokenGroupPageSortField,
  descending: boolean,
): number {
  let result = 0;
  switch (sort) {
    case 'site':
      result = left.siteName.localeCompare(right.siteName, 'zh-CN');
      break;
    case 'group':
      result = left.group.localeCompare(right.group, 'zh-CN');
      break;
    case 'rateMultiplier':
      result = (left.rateMultiplier ?? Number.NEGATIVE_INFINITY) - (right.rateMultiplier ?? Number.NEGATIVE_INFINITY);
      break;
    case 'status':
      result = left.status.localeCompare(right.status);
      break;
    case 'modelCount':
      result = left.modelCount - right.modelCount;
      break;
    case 'account':
    default:
      result = left.accountName.localeCompare(right.accountName, 'zh-CN');
      break;
  }
  if (result !== 0) return descending ? -result : result;
  if (left.accountId !== right.accountId) return left.accountId - right.accountId;
  return left.group.localeCompare(right.group);
}

export async function getAccountTokenGroupPage(
  options: AccountTokenGroupPageOptions = {},
): Promise<AccountTokenGroupPagePayload> {
  const view = await getAccountTokenGroupSnapshotView();
  const rows = await listAccountSiteRows();
  const recordsByAccount = await listAccountGroupModelRecords(rows.map((row) => row.accounts.id));
  const siteIdFilter = typeof options.siteId === 'number' && Number.isFinite(options.siteId)
    ? options.siteId
    : null;
  const staleSet = new Set(view.staleAccountIds);
  const failureByAccountId = new Map(view.failures.map((failure) => [failure.accountId, failure]));
  const formattedAt = (epochMs: number): string | null => {
    if (!Number.isFinite(epochMs) || epochMs <= 0) return null;
    return new Date(epochMs).toISOString();
  };

  const items: AccountTokenGroupPageRow[] = [];
  /** 关键词要能搜到分组下的模型名，但模型清单不放进响应体（一行可能几百个名字）。 */
  const modelsByRowKey = new Map<string, string[]>();
  for (const row of rows) {
    const account = row.accounts;
    const site = row.sites;
    if (isApiKeyConnection(account)) continue;
    if (siteIdFilter !== null && site.id !== siteIdFilter) continue;
    const accountName = resolveGroupRowAccountName(account);
    const snapshot = view.snapshots.find((item) => item.accountId === account.id);
    const failure = failureByAccountId.get(account.id);
    if (!snapshot || snapshot.groups.length === 0) {
      items.push({
        accountId: account.id,
        accountName,
        accountStatus: account.status,
        siteId: site.id,
        siteName: site.name,
        platform: site.platform,
        group: '',
        groupName: '',
        description: null,
        rateMultiplier: null,
        status: failure ? 'failed' : 'missing',
        statusMessage: failure?.message ?? null,
        updatedAt: null,
        modelCount: 0,
        modelStatus: 'pending',
        modelFetchedAt: null,
      });
      continue;
    }
    const stale = staleSet.has(account.id);
    const records = recordsByAccount.get(account.id);
    for (const group of snapshot.groups) {
      const record = records?.get(group.value) ?? records?.get(group.name || '') ?? null;
      modelsByRowKey.set(`${account.id}:${group.value}`, record?.models ?? []);
      items.push({
        accountId: account.id,
        accountName,
        accountStatus: account.status,
        siteId: site.id,
        siteName: site.name,
        platform: site.platform,
        group: group.value,
        groupName: group.name || group.value,
        description: group.description ?? null,
        rateMultiplier: typeof group.rateMultiplier === 'number' ? group.rateMultiplier : null,
        status: failure && stale ? 'failed' : stale ? 'stale' : 'ready',
        statusMessage: failure && stale ? failure.message : null,
        updatedAt: formattedAt(snapshot.updatedAt),
        modelCount: record?.status === 'ready' ? record.models.length : 0,
        modelStatus: record ? (record.status === 'ready' ? 'ready' : 'unavailable') : 'pending',
        modelFetchedAt: record?.fetchedAt ?? null,
      });
    }
  }

  const query = (options.q ?? '').trim().toLowerCase();
  const modelQuery = (options.model ?? '').trim().toLowerCase();
  // 还没有落库模型的行立刻补一轮后台刷新（内部节流），本次响应先按 pending 返回。
  if (items.some((item) => item.modelStatus === 'pending' && item.group !== '')) {
    requestAccountGroupModelRefresh([...new Set(items.filter((item) => item.modelStatus === 'pending').map((item) => item.accountId))]);
  }
  const stats: AccountTokenGroupPageStats = {
    eligibleAccountCount: new Set(items.map((item) => item.accountId)).size,
    groupRowCount: items.filter((item) => item.group !== '').length,
    pendingAccountCount: new Set(
      items.filter((item) => item.status === 'missing').map((item) => item.accountId),
    ).size,
    failedAccountCount: new Set(
      items.filter((item) => item.status === 'failed').map((item) => item.accountId),
    ).size,
    lastRefreshAt: formattedAt(Number(view.lastRefreshAt ?? 0)),
  };
  const statusFilter = (ACCOUNT_TOKEN_GROUP_ROW_STATUSES as readonly string[]).includes(options.status ?? '')
    ? (options.status as AccountTokenGroupRowStatus)
    : null;
  // 通用关键词只搜账号/站点/分组元信息；模型名走独立的 model 参数，
  // 这样页面上「搜索」与「搜索模型」是两个输入框，互不干扰。
  const keywordMatched = query
    ? items.filter((item) => [
        item.accountName,
        item.siteName,
        item.group,
        item.groupName,
        item.description ?? '',
        item.platform,
        String(item.accountId),
      ].some((value) => value.toLowerCase().includes(query)))
    : items;
  const matched = modelQuery
    ? keywordMatched.filter((item) => (modelsByRowKey.get(`${item.accountId}:${item.group}`) ?? [])
        .some((model) => model.toLowerCase().includes(modelQuery)))
    : keywordMatched;
  const filtered = statusFilter
    ? matched.filter((item) => item.status === statusFilter)
    : matched;

  const sort = (ACCOUNT_TOKEN_GROUP_PAGE_SORT_FIELDS as readonly string[]).includes(options.sort ?? '')
    ? options.sort as AccountTokenGroupPageSortField
    : 'account';
  const descending = (options.order ?? '').toLowerCase() === 'desc';
  filtered.sort((left, right) => compareGroupRows(left, right, sort, descending));

  const pageSize = normalizeGroupPageSize(options.pageSize);
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const requestedPage = Math.max(1, Math.trunc(Number(options.page)) || 1);
  const page = Math.min(requestedPage, pageCount);
  const start = (page - 1) * pageSize;
  const pageItems = filtered.slice(start, start + pageSize);
  return {
    items: pageItems,
    total: filtered.length,
    page,
    pageSize,
    hasMore: start + pageSize < filtered.length,
    stats,
  };
}

export function resetAccountTokenGroupRefreshStateForTests(): void {
  activeRefresh = null;
  lastRefreshAt = null;
  refreshFailures.clear();
}
