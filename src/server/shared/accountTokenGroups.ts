export const ACCOUNT_TOKEN_GROUP_CATALOG_STATUSES = ['active', 'missing', 'retired'] as const;
export type AccountTokenGroupCatalogStatusView = (typeof ACCOUNT_TOKEN_GROUP_CATALOG_STATUSES)[number];

export const ACCOUNT_TOKEN_GROUP_ROW_STATUSES = ['ready', 'stale', 'failed', 'missing', 'retired'] as const;
export type AccountTokenGroupRowStatus = (typeof ACCOUNT_TOKEN_GROUP_ROW_STATUSES)[number];

/**
 * One row per account × group. A group belongs to the account that was granted
 * it (its rate multiplier comes from that account's site), so rows are never
 * aggregated by group name across accounts.
 */
export type AccountTokenGroupPageRow = {
  groupId?: number;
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
  /** 目录状态：active 参与刷新与补齐；missing 本轮未返回；retired 已下线（只保留历史）。 */
  catalogStatus: AccountTokenGroupCatalogStatusView;
  /** 该目录分组下的令牌数（含掩码/停用；只统计绑定到本行的）。 */
  tokenCount: number;
  /** 其中可用于探测/选路的令牌数（明文就绪 + 启用 + 未隔离）。 */
  usableTokenCount: number;
  /** 覆盖补齐状态：none 未处理 / planned / created / covered / failed。 */
  provisionState: string;
  /** 补齐失败原因（provision_error）。 */
  provisionError: string | null;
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
  /** 目录分组数（active + missing + retired），分组页头部的「共 N 个分组」。 */
  catalogGroupCount: number;
  /** 没有绑定到任何目录行的孤儿令牌数（页面提示「N 个令牌的分组未绑定」）。 */
  orphanTokenCount: number;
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
