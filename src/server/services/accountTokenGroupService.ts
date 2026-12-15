import {
  ACCOUNT_TOKEN_GROUP_ROW_STATUSES,
  type AccountTokenGroupCatalogStatusView,
  type AccountTokenGroupPagePayload,
  type AccountTokenGroupPageRow,
  type AccountTokenGroupPageStats,
  type AccountTokenGroupRowStatus,
} from '../shared/accountTokenGroups.js';
import { listAccountGroupModelRecords, requestAccountGroupModelRefresh } from './accountGroupModelService.js';
import {
  listAccountTokenGroupBindingCounts,
  listAccountTokenGroupCatalogs,
} from './accountTokenGroupCatalogService.js';
import { loadAccountTokenGroupSnapshotIndex, type AccountSiteRow } from './accountTokenGroupSnapshot.js';

export {
  AccountTokenGroupError,
  getAccountTokenGroupSnapshotView,
  refreshAccountTokenGroupSnapshotById,
  resetAccountTokenGroupRefreshStateForTests,
  startAccountTokenGroupRefresh,
  waitForAccountTokenGroupRefresh,
} from './accountTokenGroupSnapshot.js';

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

export type AccountTokenGroupPageOptions = {
  page?: number;
  pageSize?: number;
  q?: string;
  /** 模型关键词：命中该「账号 × 分组」已落库的模型名。 */
  model?: string;
  sort?: string;
  order?: string;
  siteId?: number;
  accountId?: number;
  groupId?: number;
  /** 行状态筛选：ready|stale|failed|missing；'all'/空/非法值不筛。 */
  status?: string;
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
  const view = await loadAccountTokenGroupSnapshotIndex({ siteId: options.siteId });
  const { rows, failureByAccountId, staleAccountIds } = view;
  const accountIds = rows.map((row) => row.accounts.id);
  const [recordsByAccount, catalogByAccount, countsByAccount] = await Promise.all([
    listAccountGroupModelRecords(accountIds),
    listAccountTokenGroupCatalogs(accountIds),
    listAccountTokenGroupBindingCounts(accountIds),
  ]);
  const formattedAt = (epochMs: number): string | null => {
    if (!Number.isFinite(epochMs) || epochMs <= 0) return null;
    return new Date(epochMs).toISOString();
  };

  const items: AccountTokenGroupPageRow[] = [];
  /** 关键词要能搜到分组下的模型名，但模型清单不放进响应体（一行可能几百个名字）。 */
  const modelsByRowKey = new Map<string, string[]>();
  // 分组页的行只来自分组目录（I1）：目录是唯一真值来源，没有目录行的账号不凭空造行。
  for (const row of rows) {
    const account = row.accounts;
    const site = row.sites;
    const accountName = resolveGroupRowAccountName(account);
    const failure = failureByAccountId.get(account.id);
    const stale = staleAccountIds.has(account.id);
    const records = recordsByAccount.get(account.id);
    const counts = countsByAccount.get(account.id);
    for (const catalogRow of catalogByAccount.get(account.id) ?? []) {
      const record = records?.get(catalogRow.groupValue) ?? null;
      modelsByRowKey.set(`${account.id}:${catalogRow.groupValue}`, record?.models ?? []);
      const counts_ = counts?.get(catalogRow.id) ?? { total: 0, usable: 0 };
      const status: AccountTokenGroupRowStatus = catalogRow.status === 'retired'
        ? 'retired'
        : catalogRow.status === 'missing'
          ? 'missing'
          : failure && stale ? 'failed' : stale ? 'stale' : 'ready';
      items.push({
        accountId: account.id,
        groupId: catalogRow.id,
        accountName,
        accountStatus: account.status,
        siteId: site.id,
        siteName: site.name,
        platform: site.platform,
        group: catalogRow.groupValue,
        groupName: (catalogRow.name || '').trim() || catalogRow.groupValue,
        description: catalogRow.description ?? null,
        rateMultiplier: catalogRow.rateMultiplier ?? null,
        status,
        statusMessage: status === 'failed' ? failure?.message ?? null : null,
        catalogStatus: catalogRow.status as AccountTokenGroupCatalogStatusView,
        tokenCount: counts_.total,
        usableTokenCount: counts_.usable,
        provisionState: catalogRow.provisionState,
        provisionError: catalogRow.provisionError ?? null,
        updatedAt: catalogRow.lastRefreshAt ?? null,
        // stale 行的 models 是上次成功的清单，照常计数；failed/unsupported 不再携带旧清单。
        modelCount: record?.models.length ?? 0,
        modelStatus: record
          ? (record.status === 'ready' ? 'ready' : record.status === 'stale' ? 'stale' : 'unavailable')
          : 'pending',
        modelFetchedAt: record?.fetchedAt ?? null,
      });
    }
  }

  const query = (options.q ?? '').trim().toLowerCase();
  const accountIdsWithRows = new Set(items.map((item) => item.accountId));
  const modelQuery = (options.model ?? '').trim().toLowerCase();
  const stats: AccountTokenGroupPageStats = {
    eligibleAccountCount: accountIdsWithRows.size,
    groupRowCount: items.filter((item) => item.group !== '').length,
    catalogGroupCount: items.length,
    orphanTokenCount: items.filter((item) => item.catalogStatus === 'active' && item.tokenCount === 0).length,
    // pending = 该分组还没有任何落库模型结果（页面会触发一次补刷）；failed = 最近一轮拉取失败。
    pendingAccountCount: new Set(
      items.filter((item) => item.modelStatus === 'pending').map((item) => item.accountId),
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
  const scopedItems = items.filter((item) => (options.groupId === undefined || item.groupId === options.groupId)
    && (options.accountId === undefined || item.accountId === options.accountId));
  const keywordMatched = query
    ? scopedItems.filter((item) => [
        item.accountName,
        item.siteName,
        item.group,
        item.groupName,
        item.description ?? '',
        item.platform,
        String(item.accountId),
      ].some((value) => value.toLowerCase().includes(query)))
    : scopedItems;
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
  // 只补刷当前有效页中有真实分组的账号；缺失快照和未命中的模型由周期任务处理。
  const pendingAccountIds = new Set<number>();
  for (const item of pageItems) {
    if (item.group && item.modelStatus === 'pending') pendingAccountIds.add(item.accountId);
  }
  if (pendingAccountIds.size) requestAccountGroupModelRefresh([...pendingAccountIds]);
  return {
    items: pageItems,
    total: filtered.length,
    page,
    pageSize,
    hasMore: start + pageSize < filtered.length,
    stats,
  };
}
