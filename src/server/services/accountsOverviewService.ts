import { isNonEmptyString } from "../shared/values.js";
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { config } from "../config.js";
import { asFiniteNumber } from "../shared/numbers.js";
import {
  resolveAccountCredentialMode,
  hasOauthProvider,
  type AccountCredentialMode,
} from "./accountExtraConfig.js";
import {
  buildRuntimeHealthForAccount,
  extractModelProbe,
  type ModelProbeInfo,
  type RuntimeHealthInfo,
  type RuntimeHealthState,
} from "./accountHealthService.js";
import {
  isBalanceObservedRecently,
  refreshBalanceGateHeartbeat,
  resolveBalanceInsufficientReason,
} from "./balanceGate.js";
import { readCheckinLogReward } from "./checkinRewardParser.js";
import { getLocalDayRangeUtc } from "./localTimeService.js";
import {
  readSnapshotCache,
  type SnapshotEnvelope,
} from "./snapshotCacheService.js";
import { estimateRewardWithTodayIncomeFallback } from "./todayIncomeRewardService.js";
import { createAdminSnapshotPersistence } from "./adminSnapshotStore.js";
import { getAdapter } from "./platforms/index.js";
import { readAuthRecovery } from './authRecoveryPolicy.js';

export type AccountCapabilities = {
  canCheckin: boolean;
  canRefreshBalance: boolean;
  proxyOnly: boolean;
  /**
   * Whether this connection can observe a real upstream balance at all.
   * False for proxy-only (API key) connections and for platforms whose adapter
   * only returns placeholder zeros. The UI renders a grey "不支持" instead of
   * a balance number and the low-balance filters skip these rows.
   */
  supportsBalance: boolean;
};

/**
 * 连接列表「余额」列的四态 + 不支持，与 RuntimeHealthState 一样属于外部契约。
 *
 * - unsupported：能力位说不观察余额（apikey 连接 / OAuth / 平台声明 supportsBalance=false）
 * - insufficient：余额门槛（balanceGate）判定确定不足，含订阅额度豁免
 * - unknown：没有心跳、或该账号不在最近一轮批量刷新的窗口内 → 不猜
 * - low：新鲜余额高于 0 但低于阈值
 * - ok：新鲜余额不低于阈值
 */
export type AccountBalanceStatus =
  | "ok"
  | "low"
  | "insufficient"
  | "unknown"
  | "unsupported";

export type AccountOverviewRow = typeof schema.accounts.$inferSelect & {
  site: typeof schema.sites.$inferSelect;
  credentialMode: AccountCredentialMode;
  capabilities: AccountCapabilities;
  modelCount: number;
  todaySpend: number;
  todayReward: number;
  runtimeHealth: RuntimeHealthInfo;
  authRecovery?: ReturnType<typeof readAuthRecovery>;
  /** 「余额」列的第二枚徽标，由 balanceGate 的判定推导，不写库。 */
  balanceStatus: AccountBalanceStatus;
  /** 模型探测结果只用于「模型」按钮上的失败红点，不占列。 */
  modelProbe: ModelProbeInfo;
};

export type AccountsSnapshotPayload = {
  accounts: AccountOverviewRow[];
  sites: Array<typeof schema.sites.$inferSelect>;
};

/** 列表仅需排序、选择、汇总与站点选项，明细由分页接口提供。 */
export function projectAccountListMetadata(snapshot: AccountsSnapshotPayload) {
  return {
    accounts: snapshot.accounts.map(({ id, isPinned, sortOrder, balance, status, credentialMode, capabilities }) => ({
      id, isPinned, sortOrder, balance, status, credentialMode, capabilities,
    })),
    sites: snapshot.sites.map(({ id, name, platform, url }) => ({ id, name, platform, url })),
  };
}

const ACCOUNTS_SNAPSHOT_TTL_MS = 15_000;
const accountsSnapshotPersistence =
  createAdminSnapshotPersistence<AccountsSnapshotPayload>({
    namespace: "accounts-snapshot",
    key: "all",
  });

export function resolveStoredCredentialMode(
  account: typeof schema.accounts.$inferSelect,
): AccountCredentialMode {
  const mode = resolveAccountCredentialMode(account);
  if (mode !== "auto") return mode;
  return isNonEmptyString(account.accessToken) ? "session" : "apikey";
}

export function buildCapabilitiesFromCredentialMode(
  credentialMode: AccountCredentialMode,
  hasSessionToken: boolean,
  oauthIdentity?:
    | string
    | null
    | Pick<
        typeof schema.accounts.$inferSelect,
        "extraConfig" | "oauthProvider"
      >,
  options?: { platformSupportsBalance?: boolean },
): AccountCapabilities {
  const platformSupportsBalance = options?.platformSupportsBalance !== false;
  if (hasOauthProvider(oauthIdentity)) {
    return {
      canCheckin: false,
      canRefreshBalance: false,
      proxyOnly: true,
      supportsBalance: false,
    };
  }
  const sessionCapable =
    credentialMode === "session"
      ? hasSessionToken
      : credentialMode === "apikey"
        ? false
        : hasSessionToken;
  return {
    canCheckin: sessionCapable,
    canRefreshBalance: sessionCapable,
    proxyOnly: !sessionCapable,
    supportsBalance: sessionCapable && platformSupportsBalance,
  };
}

/**
 * 低余额阈值：与通知阈值同源，读 notifyBalanceThresholdUsd。
 *
 * runtimeSettingRegistry 的 read() 就是 () => config[field]（持久化值在 hydration /
 * apply 时写回 config），所以这里直接读 config 得到的值与 getRuntimeSettingsView()
 * 完全一致；视图函数的返回类型只有 currentAdminIp/serverTimeZone 两个明面字段，
 * 为了读一个字段去断言 unknown 反而更脆。
 */
function resolveLowBalanceThresholdUsd(): number {
  const value = config.notifyBalanceThresholdUsd;
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;
}

export type AccountBalanceStatusContext = {
  /** settings[BALANCE_REFRESH_HEARTBEAT_KEY]；null 表示还没有成功跑过一轮批量刷新。 */
  heartbeatAt: string | null;
  /** 运行时设置里的低余额阈值（notifyBalanceThresholdUsd）。 */
  threshold: number;
  nowMs: number;
};

export function resolveAccountBalanceStatus(
  account: typeof schema.accounts.$inferSelect,
  sitePlatform: string | null | undefined,
  capabilities: AccountCapabilities,
  context: AccountBalanceStatusContext,
): AccountBalanceStatus {
  if (!capabilities.supportsBalance) return "unsupported";
  const insufficientReason = resolveBalanceInsufficientReason(account, {
    heartbeatAt: context.heartbeatAt,
    platform: sitePlatform ?? null,
  });
  if (insufficientReason !== null) return "insufficient";
  // 新鲜度与选路门槛共用 balanceGate 的同一份规则（账号刷新有效期只此一处）。
  if (!isBalanceObservedRecently(account, context.heartbeatAt, context.nowMs)) return "unknown";
  const balance = asFiniteNumber(account.balance);
  if (balance === undefined) return "unknown";
  return balance < context.threshold ? "low" : "ok";
}

export function buildCapabilitiesForAccount(
  account: typeof schema.accounts.$inferSelect,
  platform?: string | null,
): AccountCapabilities {
  const credentialMode = resolveStoredCredentialMode(account);
  return buildCapabilitiesFromCredentialMode(
    credentialMode,
    isNonEmptyString(account.accessToken),
    account,
    { platformSupportsBalance: platform ? getAdapter(platform)?.supportsBalance !== false : true },
  );
}

async function loadAccountsSnapshotPayload(): Promise<AccountsSnapshotPayload> {
  const [rows, sites] = await Promise.all([
    db
      .select()
      .from(schema.accounts)
      .innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id))
      .all(),
    db.select().from(schema.sites).all(),
  ]);

  const { localDay, startUtc, endUtc } = getLocalDayRangeUtc();

  const [todaySpendRows, modelCountRows, todayCheckins] = await Promise.all([
    db
      .select({
        accountId: schema.proxyLogs.accountId,
        totalSpend: sql<number>`coalesce(sum(${schema.proxyLogs.estimatedCost}), 0)`,
      })
      .from(schema.proxyLogs)
      .where(
        and(
          gte(schema.proxyLogs.createdAt, startUtc),
          lt(schema.proxyLogs.createdAt, endUtc),
        ),
      )
      .groupBy(schema.proxyLogs.accountId)
      .all(),
    db
      .select({
        accountId: schema.modelAvailability.accountId,
        modelCount: sql<number>`count(*)`,
      })
      .from(schema.modelAvailability)
      .where(eq(schema.modelAvailability.available, true))
      .groupBy(schema.modelAvailability.accountId)
      .all(),
    db
      .select({
        accountId: schema.checkinLogs.accountId,
        reward: schema.checkinLogs.reward,
        message: schema.checkinLogs.message,
        presetId: schema.checkinLogs.presetId,
        rewardKind: schema.checkinLogs.rewardKind,
        verificationState: schema.checkinLogs.verificationState,
      })
      .from(schema.checkinLogs)
      .where(
        and(
          gte(schema.checkinLogs.createdAt, startUtc),
          lt(schema.checkinLogs.createdAt, endUtc),
          eq(schema.checkinLogs.status, "success"),
        ),
      )
      .all(),
  ]);

  const spendByAccount: Record<number, number> = {};
  for (const row of todaySpendRows) {
    if (row.accountId == null) continue;
    spendByAccount[row.accountId] = Number(row.totalSpend || 0);
  }

  const modelCountByAccount: Record<number, number> = {};
  for (const row of modelCountRows) {
    if (row.accountId == null) continue;
    modelCountByAccount[row.accountId] = Number(row.modelCount || 0);
  }

  const rewardByAccount: Record<number, number> = {};
  const presetRewardByAccount: Record<number, number> = {};
  const successCountByAccount: Record<number, number> = {};
  const parsedRewardCountByAccount: Record<number, number> = {};
  for (const log of todayCheckins) {
    const { amount: rewardNum, legacy, kind } = readCheckinLogReward(log);
    if (kind !== "balance") continue;
    if (legacy) successCountByAccount[log.accountId] = (successCountByAccount[log.accountId] || 0) + 1;
    if (rewardNum <= 0) continue;
    if (!legacy) { presetRewardByAccount[log.accountId] = (presetRewardByAccount[log.accountId] || 0) + rewardNum; continue; }
    rewardByAccount[log.accountId] =
      (rewardByAccount[log.accountId] || 0) + rewardNum;
    if (legacy) parsedRewardCountByAccount[log.accountId] = (parsedRewardCountByAccount[log.accountId] || 0) + 1;
  }

  // 余额新鲜度以最近一轮批量刷新的心跳为准：没有心跳时余额一律按未知处理。
  const heartbeatAt = await refreshBalanceGateHeartbeat().catch(() => null);
  const balanceStatusContext: AccountBalanceStatusContext = {
    heartbeatAt,
    threshold: resolveLowBalanceThresholdUsd(),
    nowMs: Date.now(),
  };

  return {
    accounts: rows.map((row) => {
      const credentialMode = resolveStoredCredentialMode(row.accounts);
      const capabilities = buildCapabilitiesForAccount(row.accounts, row.sites.platform);
      return {
        ...row.accounts,
        authRecovery: readAuthRecovery(row.accounts.extraConfig),
        site: row.sites,
        credentialMode,
        capabilities,
        modelCount: modelCountByAccount[row.accounts.id] || 0,
        todaySpend:
          Math.round((spendByAccount[row.accounts.id] || 0) * 1_000_000) /
          1_000_000,
        todayReward:
          Math.round(
            (estimateRewardWithTodayIncomeFallback({
              day: localDay,
              successCount: successCountByAccount[row.accounts.id] || 0,
              parsedRewardCount:
                parsedRewardCountByAccount[row.accounts.id] || 0,
              rewardSum: rewardByAccount[row.accounts.id] || 0,
              extraConfig: row.accounts.extraConfig,
            }) + (presetRewardByAccount[row.accounts.id] || 0)) * 1_000_000,
          ) / 1_000_000,
        runtimeHealth: buildRuntimeHealthForAccount({
          accountStatus: row.accounts.status,
          siteStatus: row.sites.status,
          credentialMode: row.accounts.credentialMode,
          extraConfig: row.accounts.extraConfig,
          sessionCapable: capabilities.canRefreshBalance,
          hasDiscoveredModels: (modelCountByAccount[row.accounts.id] || 0) > 0,
        }),
        balanceStatus: resolveAccountBalanceStatus(
          row.accounts,
          row.sites.platform,
          capabilities,
          balanceStatusContext,
        ),
        modelProbe: extractModelProbe(row.accounts.extraConfig) ?? {
          state: "unknown",
          reason: "",
          source: "unknown",
          checkedAt: null,
        },
      };
    }),
    sites,
  };
}

export async function getAccountsSnapshot(options?: {
  forceRefresh?: boolean;
}): Promise<SnapshotEnvelope<AccountsSnapshotPayload>> {
  return readSnapshotCache({
    namespace: "accounts-snapshot",
    key: "all",
    ttlMs: ACCOUNTS_SNAPSHOT_TTL_MS,
    forceRefresh: options?.forceRefresh,
    persistence: accountsSnapshotPersistence,
    loader: loadAccountsSnapshotPayload,
  });
}

export const ACCOUNT_PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;
export const DEFAULT_ACCOUNT_PAGE_SIZE = 20;

// 连接列表本来就是「15s 全量快照 → 过滤 → 排序 → 内存切片」，不落到 SQL，
// 所以派生值（connectivity / balanceStatus）可以进白名单：
// 两列在 UI 上各自可排序、可筛选（P1 决策），派生值不写库但必须能排。
export const ACCOUNT_PAGE_SORT_FIELDS = [
  'custom',
  'name',
  'balance',
  'balanceUsed',
  'lastBalanceRefresh',
  'status',
  'connectivity',
  'balanceStatus',
] as const;

export type AccountPageSortField = (typeof ACCOUNT_PAGE_SORT_FIELDS)[number];

export type AccountsPageOptions = {
  page?: number | string;
  pageSize?: number | string;
  q?: string;
  sort?: string;
  order?: string;
  siteId?: number | string;
  credentialMode?: string;
  hideDisabled?: boolean | string;
  /** 连通性筛选：RuntimeHealthState 的某个值；'all' / 空 / 非法值忽略。 */
  health?: string;
  authState?: string;
  /** 余额状态筛选：AccountBalanceStatus 的某个值；'all' / 空 / 非法值忽略。 */
  balanceStatus?: string;
  /** 签到筛选：'enabled' 只看已开启签到，'disabled' 只看已关闭；'all' / 空 / 非法值忽略。 */
  checkin?: string;
  forceRefresh?: boolean;
};

export type AccountsPagePayload = {
  items: AccountOverviewRow[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
};

function parsePositiveInt(value: unknown, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function resolvePageSize(value: unknown): number {
  const parsed = parsePositiveInt(value, DEFAULT_ACCOUNT_PAGE_SIZE);
  return (ACCOUNT_PAGE_SIZE_OPTIONS as readonly number[]).includes(parsed)
    ? parsed
    : DEFAULT_ACCOUNT_PAGE_SIZE;
}

function resolveSortField(value: unknown): AccountPageSortField {
  const raw = typeof value === 'string' ? value : '';
  return (ACCOUNT_PAGE_SORT_FIELDS as readonly string[]).includes(raw)
    ? (raw as AccountPageSortField)
    : 'custom';
}

function resolveOrder(value: unknown): 'asc' | 'desc' {
  return value === 'desc' ? 'desc' : 'asc';
}

export function resolveAccountPageDisplayName(account: AccountOverviewRow): string {
  const username = typeof account.username === 'string' ? account.username.trim() : '';
  if (username) return username;
  const remark = typeof account.remark === 'string' ? account.remark.trim() : '';
  if (remark) return remark;
  return account.credentialMode === 'apikey' ? 'API Token 连接' : '未命名';
}

/**
 * 两列派生值的排序序（asc = 最差在前）：
 * 连通性 disabled 0 < unhealthy 1 < degraded 2 < unknown 3 < healthy 4；
 * 余额 insufficient 0 < low 1 < unknown 2 < ok 3 < unsupported 4。
 * 排序只影响展示顺序，不参与任何选路决策。
 */
const CONNECTIVITY_SORT_RANK: Record<RuntimeHealthState, number> = {
  disabled: 0,
  unhealthy: 1,
  degraded: 2,
  unknown: 3,
  healthy: 4,
};

const BALANCE_STATUS_SORT_RANK: Record<AccountBalanceStatus, number> = {
  insufficient: 0,
  low: 1,
  unknown: 2,
  ok: 3,
  unsupported: 4,
};

function readRank<T extends string>(ranks: Record<T, number>, value: string | null | undefined): number {
  if (value === null || value === undefined) return Number.MAX_SAFE_INTEGER;
  return ranks[value as T] ?? Number.MAX_SAFE_INTEGER;
}

function compareAccountsForPage(
  a: AccountOverviewRow,
  b: AccountOverviewRow,
  sortField: AccountPageSortField,
  order: 'asc' | 'desc',
): number {
  const aPinned = a.isPinned ? 1 : 0;
  const bPinned = b.isPinned ? 1 : 0;
  if (aPinned !== bPinned) return bPinned - aPinned;

  const direction = order === 'desc' ? -1 : 1;
  if (sortField === 'custom') {
    const aOrder = Number.isFinite(a.sortOrder as number) ? Number(a.sortOrder) : Number.MAX_SAFE_INTEGER;
    const bOrder = Number.isFinite(b.sortOrder as number) ? Number(b.sortOrder) : Number.MAX_SAFE_INTEGER;
    if (aOrder !== bOrder) return aOrder - bOrder;
    return a.id - b.id;
  }

  if (sortField === 'name') {
    const compared = resolveAccountPageDisplayName(a).localeCompare(resolveAccountPageDisplayName(b), 'zh-CN');
    if (compared !== 0) return compared * direction;
    return a.id - b.id;
  }

  if (sortField === 'status') {
    const compared = String(a.status ?? '').localeCompare(String(b.status ?? ''));
    if (compared !== 0) return compared * direction;
    return a.id - b.id;
  }

  if (sortField === 'lastBalanceRefresh') {
    const aValue = a.lastBalanceRefresh ? String(a.lastBalanceRefresh) : '';
    const bValue = b.lastBalanceRefresh ? String(b.lastBalanceRefresh) : '';
    if (aValue !== bValue) return (aValue < bValue ? -1 : 1) * direction;
    return a.id - b.id;
  }

  if (sortField === 'connectivity') {
    const compared =
      readRank(CONNECTIVITY_SORT_RANK, a.runtimeHealth?.state) -
      readRank(CONNECTIVITY_SORT_RANK, b.runtimeHealth?.state);
    if (compared !== 0) return compared * direction;
    return a.id - b.id;
  }

  if (sortField === 'balanceStatus') {
    const compared =
      readRank(BALANCE_STATUS_SORT_RANK, a.balanceStatus) -
      readRank(BALANCE_STATUS_SORT_RANK, b.balanceStatus);
    if (compared !== 0) return compared * direction;
    return a.id - b.id;
  }

  const aValue = Number.isFinite(a[sortField] as number) ? Number(a[sortField]) : 0;
  const bValue = Number.isFinite(b[sortField] as number) ? Number(b[sortField]) : 0;
  if (aValue !== bValue) return (aValue - bValue) * direction;
  return a.id - b.id;
}

const RUNTIME_HEALTH_STATES: readonly RuntimeHealthState[] = [
  'healthy',
  'unhealthy',
  'degraded',
  'unknown',
  'disabled',
];

const ACCOUNT_BALANCE_STATUSES: readonly AccountBalanceStatus[] = [
  'ok',
  'low',
  'insufficient',
  'unknown',
  'unsupported',
];

/** 两列筛选共用的白名单读取：'all' / 空 / 非法值一律按「不筛」处理。 */
function readEnumFilterOption<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  if (typeof value !== 'string') return null;
  return (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

export function filterAccountsForPage(
  accounts: AccountOverviewRow[],
  options: Pick<
    AccountsPageOptions,
    'q' |
      'siteId' |
      'credentialMode' |
      'hideDisabled' |
      'health' |
      'authState' |
      'balanceStatus' |
      'checkin'
  >,
): AccountOverviewRow[] {
  const query = typeof options.q === 'string' ? options.q.trim().toLowerCase() : '';
  // 资源反查使用 #ID 定位；普通数字仍按关键词匹配。
  const exactId = /^#[1-9]\d*$/.test(query) ? Number(query.slice(1)) : null;
  const siteId = options.siteId === undefined ? null : Number(options.siteId);
  const credentialMode = options.credentialMode === 'apikey' || options.credentialMode === 'session'
    ? options.credentialMode
    : 'all';
  const hideDisabled = options.hideDisabled === true || options.hideDisabled === '1' || options.hideDisabled === 'true';
  const health = readEnumFilterOption(options.health, RUNTIME_HEALTH_STATES);
  const authState = readEnumFilterOption(options.authState, ['healthy', 'action_required', 'cooldown'] as const);
  const balanceStatus = readEnumFilterOption(options.balanceStatus, ACCOUNT_BALANCE_STATUSES);
  const checkin = readEnumFilterOption(options.checkin, ['enabled', 'disabled'] as const);
  return accounts.filter((account) => {
    if (credentialMode !== 'all' && account.credentialMode !== credentialMode) return false;
    if (siteId !== null && Number.isFinite(siteId) && account.siteId !== siteId) return false;
    if (hideDisabled && (account.status === 'disabled' || account.site?.status === 'disabled')) return false;
    if (health !== null && account.runtimeHealth?.state !== health) return false;
    if (authState !== null && account.authRecovery?.state !== authState) return false;
    if (balanceStatus !== null && account.balanceStatus !== balanceStatus) return false;
    // checkinEnabled 是 accounts 表原始列，缺省即未开启；不支持签到的连接也会落进 disabled 桶。
    if (checkin !== null && (account.checkinEnabled === true) !== (checkin === 'enabled')) return false;
    if (!query) return true;
    if (exactId !== null) return account.id === exactId;
    const fields = [
      account.id,
      `#${account.id}`,
      resolveAccountPageDisplayName(account),
      account.username,
      account.remark,
      account.status,
      account.credentialMode,
      account.site?.name,
      account.site?.url,
      account.site?.platform,
      account.site?.status,
    ];
    return fields
      .filter((field) => field !== undefined && field !== null && field !== '')
      .some((field) => String(field).toLowerCase().includes(query));
  });
}

export async function getAccountsPage(options: AccountsPageOptions = {}): Promise<AccountsPagePayload> {
  const snapshot = await getAccountsSnapshot({ forceRefresh: options.forceRefresh === true });
  const pageSize = resolvePageSize(options.pageSize);
  const sortField = resolveSortField(options.sort);
  const order = resolveOrder(options.order);
  const filtered = filterAccountsForPage(snapshot.payload.accounts, options);
  const sorted = [...filtered].sort((a, b) => compareAccountsForPage(a, b, sortField, order));
  const total = sorted.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const requestedPage = parsePositiveInt(options.page, 1);
  const page = Math.min(requestedPage, pageCount);
  const start = (page - 1) * pageSize;
  const items = sorted.slice(start, start + pageSize);
  return { items, total, page, pageSize, hasMore: page * pageSize < total };
}
