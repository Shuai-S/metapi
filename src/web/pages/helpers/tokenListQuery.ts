import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from '../../components/usePagination.js';
import { toPositiveInteger } from '../../numberFormat.js';
import type { AccountTokenPageQuery } from '../../api.js';

export const TOKEN_SEARCH_PARAM = 'q';
/** 模型关键词单独一个参数：搜索框与「搜索模型」是两个独立输入框。 */
export const TOKEN_MODEL_PARAM = 'model';
export const TOKEN_ACCOUNT_ID_PARAM = 'accountId';
export const TOKEN_GROUP_PARAM = 'group';
export const TOKEN_ENABLED_PARAM = 'enabled';
export const TOKEN_SORT_PARAM = 'sort';
export const TOKEN_ORDER_PARAM = 'order';

/**
 * 排序字段白名单与 src/server/services/accountTokenService.ts 的
 * ACCOUNT_TOKEN_PAGE_SORT_FIELDS 保持一致。表头「更新时间」用 updatedAt。
 */
export const TOKEN_PAGE_SORT_FIELDS = ['name', 'tokenGroup', 'createdAt', 'updatedAt', 'enabled'] as const;
export type TokenPageSort = (typeof TOKEN_PAGE_SORT_FIELDS)[number];

export const TOKEN_PAGE_ORDERS = ['asc', 'desc'] as const;
export type TokenPageOrder = (typeof TOKEN_PAGE_ORDERS)[number];

export const DEFAULT_TOKEN_PAGE_SORT: TokenPageSort = 'updatedAt';
export const DEFAULT_TOKEN_PAGE_ORDER: TokenPageOrder = 'desc';

/** 启用状态筛选：enabled / disabled，缺省（含非法值）不筛。 */
export const TOKEN_ENABLED_FILTERS = ['enabled', 'disabled'] as const;
export type TokenEnabledFilter = (typeof TOKEN_ENABLED_FILTERS)[number];

export type TokenListQuery = {
  q: string;
  model: string;
  accountId: number | null;
  group: string | null;
  enabled: TokenEnabledFilter | null;
  sort: TokenPageSort;
  order: TokenPageOrder;
};

export const DEFAULT_TOKEN_LIST_QUERY: TokenListQuery = {
  q: '',
  model: '',
  accountId: null,
  group: null,
  enabled: null,
  sort: DEFAULT_TOKEN_PAGE_SORT,
  order: DEFAULT_TOKEN_PAGE_ORDER,
};

/** 'all' / 空 / 非法值一律按「不筛」处理（与后端口径一致）。 */
function readEnumParam<T extends string>(raw: string | null, allowed: readonly T[]): T | null {
  if (raw == null) return null;
  return (allowed as readonly string[]).includes(raw) ? (raw as T) : null;
}

function readPositiveIntParam(raw: string | null): number | null {
  if (raw == null || raw === '') return null;
  const parsed = toPositiveInteger(Number(raw));
  return parsed ?? null;
}

export function readTokenListQuery(search: string): TokenListQuery {
  const params = new URLSearchParams(search);
  return {
    q: params.get(TOKEN_SEARCH_PARAM) ?? '',
    model: params.get(TOKEN_MODEL_PARAM) ?? '',
    accountId: readPositiveIntParam(params.get(TOKEN_ACCOUNT_ID_PARAM)),
    group: (params.get(TOKEN_GROUP_PARAM) ?? '').trim() || null,
    enabled: readEnumParam(params.get(TOKEN_ENABLED_PARAM), TOKEN_ENABLED_FILTERS),
    sort: readEnumParam(params.get(TOKEN_SORT_PARAM), TOKEN_PAGE_SORT_FIELDS) ?? DEFAULT_TOKEN_PAGE_SORT,
    order: readEnumParam(params.get(TOKEN_ORDER_PARAM), TOKEN_PAGE_ORDERS) ?? DEFAULT_TOKEN_PAGE_ORDER,
  };
}

/** 查询条件指纹：父页 / 面板用它判断工具栏是否需要重置、以及条件是否变化。 */
export function tokenListQueryKey(query: TokenListQuery): string {
  return [
    query.q.trim(),
    query.model.trim(),
    query.accountId ?? '',
    query.group ?? '',
    query.enabled ?? '',
    query.sort,
    query.order,
  ].join('|');
}

export function isTokenListQueryDirty(query: TokenListQuery): boolean {
  return tokenListQueryKey(query) !== tokenListQueryKey(DEFAULT_TOKEN_LIST_QUERY);
}

export type TokenListQueryPatch = Partial<TokenListQuery>;

function setOrDelete(params: URLSearchParams, key: string, value: string | null) {
  if (value === null || value === '') params.delete(key);
  else params.set(key, value);
}

/**
 * 写回 URL。筛选条件变化默认删除 page 参数（页码回到第 1 页由调用方的 setPage(1) 接管，
 * 两者同一次批处理里生效，避免 resetKey 触发两次请求）。
 */
export function writeTokenListQuery(
  search: string,
  patch: TokenListQueryPatch,
  options: { resetPage?: boolean } = {},
): string {
  const params = new URLSearchParams(search);
  const next: TokenListQuery = { ...readTokenListQuery(search), ...patch };
  setOrDelete(params, TOKEN_SEARCH_PARAM, next.q.trim());
  setOrDelete(params, TOKEN_MODEL_PARAM, next.model.trim());
  setOrDelete(params, TOKEN_ACCOUNT_ID_PARAM, next.accountId ? String(next.accountId) : null);
  setOrDelete(params, TOKEN_GROUP_PARAM, next.group);
  setOrDelete(params, TOKEN_ENABLED_PARAM, next.enabled);
  if (next.sort === DEFAULT_TOKEN_PAGE_SORT && next.order === DEFAULT_TOKEN_PAGE_ORDER) {
    setOrDelete(params, TOKEN_SORT_PARAM, null);
    setOrDelete(params, TOKEN_ORDER_PARAM, null);
  } else {
    setOrDelete(params, TOKEN_SORT_PARAM, next.sort);
    setOrDelete(params, TOKEN_ORDER_PARAM, next.order);
  }
  if (options.resetPage !== false) params.delete('page');
  return params.toString();
}

/** 重置：清掉令牌列表的全部查询条件（含页码），保留 tab 等父页参数。 */
export function resetTokenListQuery(search: string): string {
  const params = new URLSearchParams(search);
  params.delete(TOKEN_SEARCH_PARAM);
  params.delete(TOKEN_MODEL_PARAM);
  params.delete(TOKEN_ACCOUNT_ID_PARAM);
  params.delete(TOKEN_GROUP_PARAM);
  params.delete(TOKEN_ENABLED_PARAM);
  params.delete(TOKEN_SORT_PARAM);
  params.delete(TOKEN_ORDER_PARAM);
  params.delete('page');
  return params.toString();
}

/** 首屏从 URL 读页码/页宽，避免 usePagination 在 total 未知时把深链页码收敛掉。 */
export function readTokenPagination(search: string): { page: number; pageSize: number } {
  const params = new URLSearchParams(search);
  const page = toPositiveInteger(Number(params.get('page') ?? '')) ?? 1;
  const rawPageSize = toPositiveInteger(Number(params.get('pageSize') ?? ''));
  const pageSize = rawPageSize && (PAGE_SIZE_OPTIONS as readonly number[]).includes(rawPageSize)
    ? rawPageSize
    : DEFAULT_PAGE_SIZE;
  return { page, pageSize };
}

/** 默认值不落参：保持既有测试与最小请求参数（只有非默认排序才带 sort/order）。 */
export function buildTokenPageQuery(
  query: TokenListQuery,
  pagination: { page: number; pageSize: number },
): AccountTokenPageQuery {
  const params: AccountTokenPageQuery = { page: pagination.page, pageSize: pagination.pageSize };
  const keyword = query.q.trim();
  if (keyword) params.q = keyword;
  const modelKeyword = query.model.trim();
  if (modelKeyword) params.model = modelKeyword;
  if (query.accountId) params.accountId = query.accountId;
  if (query.group) params.tokenGroup = query.group;
  if (query.enabled === 'enabled') params.enabled = true;
  else if (query.enabled === 'disabled') params.enabled = false;
  if (query.sort !== DEFAULT_TOKEN_PAGE_SORT || query.order !== DEFAULT_TOKEN_PAGE_ORDER) {
    params.sort = query.sort;
    params.order = query.order;
  }
  return params;
}
