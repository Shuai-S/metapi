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
  /** stale = 本次刷新没问出结果，展示的是上次成功的清单。 */
  modelStatus: 'ready' | 'stale' | 'pending' | 'unavailable';
  modelFetchedAt: string | null;
};

/**
 * 统计当前站点范围内筛选、分页前的全部快照：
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
