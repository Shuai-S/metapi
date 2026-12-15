import type { SortMode } from './listSorting.js';

export const CONNECTION_SEARCH_PARAM = 'q';
export const CONNECTION_SORT_PARAM = 'sort';
export const CONNECTION_ORDER_PARAM = 'order';
export const CONNECTION_SITE_PARAM = 'siteId';
export const CONNECTION_HIDE_DISABLED_PARAM = 'hideDisabled';
/** 连接列表派生徽标的筛选参数（服务端投影，见 accountsOverviewService）。 */
export const CONNECTION_HEALTH_PARAM = 'health';
export const CONNECTION_AUTH_STATE_PARAM = 'authState';
export const CONNECTION_BALANCE_STATUS_PARAM = 'balanceStatus';
/** 连接方式与签到开关筛选（P5 合并后两类连接同屏，靠这两项收窄）。 */
export const CONNECTION_CREDENTIAL_MODE_PARAM = 'credentialMode';
export const CONNECTION_CHECKIN_PARAM = 'checkin';

/** 账号页三段：路径即视图（/accounts、/accounts/tokens、/accounts/groups）。 */
export const CONNECTION_SEGMENTS = ['connection', 'tokens', 'groups'] as const;
export type ConnectionSegment = (typeof CONNECTION_SEGMENTS)[number];
export const DEFAULT_CONNECTION_SEGMENT: ConnectionSegment = 'connection';

/** 段的中文标题与路径唯一来源：页内切换条、页面标题与侧栏共用，避免两处硬编码漂移。 */
export const CONNECTION_SEGMENT_LABELS: Record<
  ConnectionSegment,
  { label: string; path: string }
> = {
  connection: { label: '账号连接管理', path: '/accounts' },
  tokens: { label: '上游令牌管理', path: '/accounts/tokens' },
  groups: { label: '上游分组查询', path: '/accounts/groups' },
};

const SEGMENT_BY_PATH: Record<string, ConnectionSegment> = {
  '/accounts': 'connection',
  '/accounts/tokens': 'tokens',
  '/accounts/groups': 'groups',
};

/** 路径即视图：只认这三条路径，旧 ?tab= 与未知路径一律回落账号连接段。 */
export function readConnectionSegment(pathname: string): ConnectionSegment {
  const normalized = pathname.replace(/\/+$/, '') || '/accounts';
  return SEGMENT_BY_PATH[normalized] ?? DEFAULT_CONNECTION_SEGMENT;
}

export type ConnectionPageSort =
  | 'custom'
  | 'balance'
  | 'balanceUsed'
  | 'lastBalanceRefresh'
  | 'connectivity'
  | 'balanceStatus';
export type ConnectionPageOrder = 'asc' | 'desc';

/** 连通性筛选值 = RuntimeHealthState（外部契约，不新增枚举）。 */
export const CONNECTION_HEALTH_STATES = ['healthy', 'unhealthy', 'degraded', 'unknown', 'disabled'] as const;
export type ConnectionHealthFilter = (typeof CONNECTION_HEALTH_STATES)[number];

/** 认证续期与代理连通性独立，旧账号无续期记录时不推断为正常。 */
export const CONNECTION_AUTH_STATES = ['action_required', 'cooldown', 'healthy'] as const;
export type ConnectionAuthState = (typeof CONNECTION_AUTH_STATES)[number];

/** 余额状态筛选值 = AccountBalanceStatus。 */
export const CONNECTION_BALANCE_STATUSES = ['ok', 'low', 'insufficient', 'unknown', 'unsupported'] as const;
export type ConnectionBalanceStatusFilter = (typeof CONNECTION_BALANCE_STATUSES)[number];

/** 连接方式筛选：session=账号密码连接，apikey=仅 API Key 连接。 */
export const CONNECTION_CREDENTIAL_MODES = ['session', 'apikey'] as const;
export type ConnectionCredentialModeFilter = (typeof CONNECTION_CREDENTIAL_MODES)[number];

/** 签到筛选：enabled=已开启签到，disabled=未开启（含不支持签到的连接）。 */
export const CONNECTION_CHECKIN_STATES = ['enabled', 'disabled'] as const;
export type ConnectionCheckinFilter = (typeof CONNECTION_CHECKIN_STATES)[number];

export type ConnectionListQuery = {
  q: string;
  sort: ConnectionPageSort;
  order: ConnectionPageOrder;
  siteId: number | null;
  hideDisabled: boolean;
  health: ConnectionHealthFilter | null;
  authState: ConnectionAuthState | null;
  balanceStatus: ConnectionBalanceStatusFilter | null;
  credentialMode: ConnectionCredentialModeFilter | null;
  checkin: ConnectionCheckinFilter | null;
};

export const DEFAULT_CONNECTION_LIST_QUERY: ConnectionListQuery = {
  q: '',
  sort: 'custom',
  order: 'asc',
  siteId: null,
  hideDisabled: false,
  health: null,
  authState: null,
  balanceStatus: null,
  credentialMode: null,
  checkin: null,
};

function isConnectionPageSort(value: string | null): value is ConnectionPageSort {
  return (
    value === 'custom' ||
    value === 'balance' ||
    value === 'balanceUsed' ||
    value === 'lastBalanceRefresh' ||
    value === 'connectivity' ||
    value === 'balanceStatus'
  );
}

/** 'all' / 空 / 非法值一律按「不筛」处理（与后端口径一致）。 */
function readEnumParam<T extends string>(raw: string | null, allowed: readonly T[]): T | null {
  if (raw == null) return null;
  return (allowed as readonly string[]).includes(raw) ? (raw as T) : null;
}

export function readConnectionListQuery(search: string): ConnectionListQuery {
  const params = new URLSearchParams(search);
  const rawSort = params.get(CONNECTION_SORT_PARAM);
  const rawOrder = params.get(CONNECTION_ORDER_PARAM);
  return {
    q: params.get(CONNECTION_SEARCH_PARAM) ?? '',
    sort: isConnectionPageSort(rawSort) ? rawSort : 'custom',
    order: rawOrder === 'asc' ? 'asc' : 'desc',
    siteId: parsePositiveIntFromParam(params.get(CONNECTION_SITE_PARAM)),
    hideDisabled: isHideDisabledParam(params.get(CONNECTION_HIDE_DISABLED_PARAM)),
    health: readEnumParam(params.get(CONNECTION_HEALTH_PARAM), CONNECTION_HEALTH_STATES),
    authState: readEnumParam(params.get(CONNECTION_AUTH_STATE_PARAM), CONNECTION_AUTH_STATES),
    balanceStatus: readEnumParam(params.get(CONNECTION_BALANCE_STATUS_PARAM), CONNECTION_BALANCE_STATUSES),
    credentialMode: readEnumParam(params.get(CONNECTION_CREDENTIAL_MODE_PARAM), CONNECTION_CREDENTIAL_MODES),
    checkin: readEnumParam(params.get(CONNECTION_CHECKIN_PARAM), CONNECTION_CHECKIN_STATES),
  };
}

function parsePositiveIntFromParam(raw: string | null): number | null {
  if (raw == null || raw === '') return null;
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function isHideDisabledParam(raw: string | null): boolean {
  return raw === '1' || raw === 'true';
}

/** 筛选条件指纹：变化时页码回到第 1 页。 */
export function connectionListQueryKey(query: ConnectionListQuery): string {
  return [
    query.q.trim(),
    query.sort,
    query.sort === 'custom' ? '' : query.order,
    query.siteId ?? '',
    query.hideDisabled ? '1' : '',
    query.health ?? '',
    query.authState ?? '',
    query.balanceStatus ?? '',
    query.credentialMode ?? '',
    query.checkin ?? '',
  ].join('|');
}

/** 下拉「自定义排序 / 余额高到低 / 余额低到高」→ 服务端 sort+order。 */
export function sortModeToConnectionQuery(
  mode: SortMode,
): { sort: ConnectionPageSort; order: ConnectionPageOrder } {
  if (mode === 'balance-desc') return { sort: 'balance', order: 'desc' };
  if (mode === 'balance-asc') return { sort: 'balance', order: 'asc' };
  // 两列派生徽标固定 asc = 最差在前，下拉不提供反向。
  if (mode === 'connectivity-asc') return { sort: 'connectivity', order: 'asc' };
  if (mode === 'balanceStatus-asc') return { sort: 'balanceStatus', order: 'asc' };
  return { sort: 'custom', order: 'desc' };
}

export function connectionQueryToSortMode(
  query: Pick<ConnectionListQuery, 'sort' | 'order'>,
): SortMode {
  if (query.sort === 'connectivity') return 'connectivity-asc';
  if (query.sort === 'balanceStatus') return 'balanceStatus-asc';
  if (query.sort !== 'balance') return 'custom';
  return query.order === 'asc' ? 'balance-asc' : 'balance-desc';
}

export type ConnectionListQueryPatch = Partial<ConnectionListQuery>;

/** 写回 URL；筛选变化默认重置 page=1（分页控件自身负责 page/pageSize）。 */
export function writeConnectionListQuery(
  search: string,
  patch: ConnectionListQueryPatch,
  options: { resetPage?: boolean } = {},
): string {
  const params = new URLSearchParams(search);
  const next: ConnectionListQuery = { ...readConnectionListQuery(search), ...patch };
  const setOrDelete = (key: string, value: string | null) => {
    if (value === null || value === '') params.delete(key);
    else params.set(key, value);
  };
  setOrDelete(CONNECTION_SEARCH_PARAM, next.q.trim());
  if (next.sort === 'custom') {
    setOrDelete(CONNECTION_SORT_PARAM, null);
    setOrDelete(CONNECTION_ORDER_PARAM, null);
  } else {
    setOrDelete(CONNECTION_SORT_PARAM, next.sort);
    setOrDelete(CONNECTION_ORDER_PARAM, next.order === 'asc' ? 'asc' : 'desc');
  }
  setOrDelete(CONNECTION_SITE_PARAM, next.siteId ? String(next.siteId) : null);
  setOrDelete(CONNECTION_HIDE_DISABLED_PARAM, next.hideDisabled ? '1' : null);
  setOrDelete(CONNECTION_HEALTH_PARAM, next.health);
  setOrDelete(CONNECTION_AUTH_STATE_PARAM, next.authState);
  setOrDelete(CONNECTION_BALANCE_STATUS_PARAM, next.balanceStatus);
  setOrDelete(CONNECTION_CREDENTIAL_MODE_PARAM, next.credentialMode);
  setOrDelete(CONNECTION_CHECKIN_PARAM, next.checkin);
  if (options.resetPage !== false) params.delete('page');
  return params.toString();
}

export type AccountsPageRequest = {
  page: number;
  pageSize: number;
  q?: string;
  sort: ConnectionPageSort;
  order?: ConnectionPageOrder;
  siteId?: number;
  hideDisabled: boolean;
  health?: ConnectionHealthFilter;
  authState?: ConnectionAuthState;
  balanceStatus?: ConnectionBalanceStatusFilter;
  credentialMode?: ConnectionCredentialModeFilter;
  checkin?: ConnectionCheckinFilter;
};

export function buildAccountsPageRequest(
  query: ConnectionListQuery,
  pagination: { page: number; pageSize: number },
): AccountsPageRequest {
  const normalizedQuery = query.q.trim();
  return {
    page: pagination.page,
    pageSize: pagination.pageSize,
    q: normalizedQuery || undefined,
    sort: query.sort,
    order: query.sort === 'custom' ? undefined : query.order,
    siteId: query.siteId ?? undefined,
    hideDisabled: query.hideDisabled,
    health: query.health ?? undefined,
    authState: query.authState ?? undefined,
    balanceStatus: query.balanceStatus ?? undefined,
    credentialMode: query.credentialMode ?? undefined,
    checkin: query.checkin ?? undefined,
  };
}
