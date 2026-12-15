import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import PageHeader from '../components/PageHeader.js';
import { MobileCard, MobileField } from '../components/MobileCard.js';
import ResponsiveFilterPanel from '../components/ResponsiveFilterPanel.js';
import { useAsyncResource } from '../components/useAsyncResource.js';
import { useIsMobile } from '../components/useIsMobile.js';
import { useToast } from '../components/Toast.js';
import ModernSelect from '../components/ModernSelect.js';

type CredentialStatus = 'verified' | 'invalid' | 'unverified' | 'missing';

type SiteCredential = {
  status?: string | null;
  lastError?: string | null;
  capabilities?: {
    accountsRead?: boolean | null;
    usersRead?: boolean | null;
    channelsRead?: boolean | null;
  } | null;
};

type SnapshotSummary = {
  id: number;
  siteAccountId?: number | null;
  siteId: number;
  platform: string;
  totalUsers: number;
  activeUsers: number;
  totalBalance: number;
  lowBalanceUsers: number;
  negativeBalanceUsers: number;
  zeroBalanceUsers: number;
  createdAt?: string | null;
};

type BalanceSite = {
  siteId: number;
  siteName: string;
  siteUrl: string;
  platform: string;
  siteStatus?: string | null;
  credential?: SiteCredential | null;
  lastSyncedAt?: string | null;
  lastError?: string | null;
  consecutiveFailures?: number;
  latestSnapshot?: SnapshotSummary | null;
};

type CustomerUser = {
  id: number;
  upstreamUserId: string;
  username?: string | null;
  email?: string | null;
  displayName?: string | null;
  role?: string | null;
  status?: string | null;
  balance: number;
  used: number;
  quota: number;
  groupName?: string | null;
  createdAt?: string | null;
  lastActiveAt?: string | null;
};

const EMPTY_FILTERS = { search: '', status: '', balance: '' };

type SortField =
  | 'user'
  | 'upstreamUserId'
  | 'status'
  | 'group'
  | 'balance'
  | 'used'
  | 'quota'
  | 'lastActive';
type SortDirection = 'asc' | 'desc';
type SortState = { field: SortField; direction: SortDirection };

// 首次点击某列时使用的方向：金额与时间默认从大到小（先看用得最多/最近活跃），
// 余额默认从小到大（与接口返回的「负余额优先」一致），文本列默认升序。
const SORT_COLUMNS: Array<{ field: SortField; label: string; initialDirection: SortDirection }> = [
  { field: 'user', label: '客户', initialDirection: 'asc' },
  { field: 'upstreamUserId', label: 'ID', initialDirection: 'asc' },
  { field: 'status', label: '状态', initialDirection: 'asc' },
  { field: 'group', label: '分组', initialDirection: 'asc' },
  { field: 'balance', label: '余额', initialDirection: 'asc' },
  { field: 'used', label: '已用', initialDirection: 'desc' },
  { field: 'quota', label: '总额', initialDirection: 'desc' },
  { field: 'lastActive', label: '最近活跃', initialDirection: 'desc' },
];

const DEFAULT_SORT: SortState = { field: 'balance', direction: 'asc' };

function formatMoney(value: unknown): string {
  const numeric = Number(value || 0);
  return `$${numeric.toFixed(2)}`;
}

function formatTime(value?: string | null): string {
  if (!value) return '-';
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  return new Date(parsed).toLocaleString();
}

function userLabel(user: CustomerUser): string {
  return user.displayName || user.username || user.email || `#${user.upstreamUserId}`;
}

function credentialStatus(credential?: SiteCredential | null): CredentialStatus {
  const status = String(credential?.status || '').trim();
  if (status === 'verified') return 'verified';
  if (status === 'invalid') return 'invalid';
  if (credential) return 'unverified';
  return 'missing';
}

function credentialBadgeClass(status: CredentialStatus): string {
  if (status === 'verified') return 'badge badge-success';
  if (status === 'invalid') return 'badge badge-error';
  if (status === 'unverified') return 'badge badge-warning';
  return 'badge badge-muted';
}

function credentialLabel(status: CredentialStatus): string {
  if (status === 'verified') return '凭据已验证';
  if (status === 'invalid') return '凭据无效';
  if (status === 'unverified') return '凭据未验证';
  return '未配置凭据';
}

function compareNumbers(left: number, right: number, direction: SortDirection): number {
  const diff = left - right;
  return direction === 'asc' ? diff : -diff;
}

function compareText(
  left: string | null | undefined,
  right: string | null | undefined,
  direction: SortDirection,
): number {
  const leftText = (left || '').trim();
  const rightText = (right || '').trim();
  // 空值恒排在最后，不随排序方向翻转。
  if (!leftText && !rightText) return 0;
  if (!leftText) return 1;
  if (!rightText) return -1;
  const collator = { numeric: true, sensitivity: 'base' as const };
  return direction === 'asc'
    ? leftText.localeCompare(rightText, 'zh-Hans-CN', collator)
    : rightText.localeCompare(leftText, 'zh-Hans-CN', collator);
}

function compareTimestamps(
  left: string | null | undefined,
  right: string | null | undefined,
  direction: SortDirection,
): number {
  const leftTime = left ? Date.parse(left) : Number.NaN;
  const rightTime = right ? Date.parse(right) : Number.NaN;
  const leftMissing = !Number.isFinite(leftTime);
  const rightMissing = !Number.isFinite(rightTime);
  // 没有活跃时间恒排在最后，不随排序方向翻转。
  if (leftMissing && rightMissing) return 0;
  if (leftMissing) return 1;
  if (rightMissing) return -1;
  return compareNumbers(leftTime, rightTime, direction);
}

function compareUsers(left: CustomerUser, right: CustomerUser, sort: SortState): number {
  const { field, direction } = sort;
  switch (field) {
    case 'user':
      return compareText(userLabel(left), userLabel(right), direction);
    case 'upstreamUserId':
      return compareText(left.upstreamUserId, right.upstreamUserId, direction);
    case 'status':
      return compareText(left.status, right.status, direction);
    case 'group':
      return compareText(left.groupName, right.groupName, direction);
    case 'used':
      return compareNumbers(left.used, right.used, direction);
    case 'quota':
      return compareNumbers(left.quota, right.quota, direction);
    case 'lastActive':
      return compareTimestamps(left.lastActiveAt, right.lastActiveAt, direction);
    case 'balance':
    default:
      return compareNumbers(left.balance, right.balance, direction);
  }
}

function BalanceAmount({ value }: { value: number }) {
  return (
    <strong style={{ color: value < 1 ? 'var(--color-danger)' : 'var(--color-success)' }}>
      {formatMoney(value)}
    </strong>
  );
}

export default function CustomerBalances() {
  const toast = useToast();
  const isMobile = useIsMobile();
  const [showFilters, setShowFilters] = useState(false);
  const [sites, setSites] = useState<BalanceSite[]>([]);
  const [selectedSiteId, setSelectedSiteId] = useState<number | null>(null);
  const [selectedSnapshotId, setSelectedSnapshotId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncingId, setSyncingId] = useState<number | null>(null);
  const [clearingId, setClearingId] = useState<number | null>(null);
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [sort, setSort] = useState<SortState>(DEFAULT_SORT);

  const selectedSite = useMemo(
    () => sites.find((site) => site.siteId === selectedSiteId) || null,
    [sites, selectedSiteId],
  );
  const { data: snapshotList, reload: reloadSnapshots, reset: resetSnapshots } = useAsyncResource(
    async (signal) => {
      const siteId = selectedSiteId;
      if (!siteId) return null;
      const payload = await api.getCustomerBalanceSnapshots(siteId, { signal });
      const snapshots: SnapshotSummary[] = Array.isArray(payload?.snapshots) ? payload.snapshots : [];
      return { siteId, snapshots };
    },
    { autoLoad: false, onError: (error) => toast.error(error.message || '加载快照失败') },
  );
  const snapshots = snapshotList?.siteId === selectedSiteId ? snapshotList.snapshots : [];
  const selectedSnapshot = snapshots.find((snapshot) => snapshot.id === selectedSnapshotId)
    || snapshots[0] || selectedSite?.latestSnapshot || null;
  const snapshotId = selectedSnapshot?.id;
  const { data: users, loading: loadingUsers, error: usersError, reload: reloadUsers, reset: resetUsers } = useAsyncResource<CustomerUser[]>(
    async (signal) => {
      if (!snapshotId) return [];
      const payload = await api.getCustomerBalanceSnapshot(snapshotId, filters, { signal });
      return Array.isArray(payload?.users) ? payload.users : [];
    },
    { autoLoad: false },
  );

  const aggregate = useMemo(() => {
    const latest = sites
      .map((site) => site.latestSnapshot)
      .filter((snapshot): snapshot is SnapshotSummary => !!snapshot);
    return latest.reduce(
      (acc, snapshot) => ({
        sites: acc.sites + 1,
        totalUsers: acc.totalUsers + snapshot.totalUsers,
        totalBalance: acc.totalBalance + snapshot.totalBalance,
        lowBalanceUsers: acc.lowBalanceUsers + snapshot.lowBalanceUsers,
      }),
      { sites: 0, totalUsers: 0, totalBalance: 0, lowBalanceUsers: 0 },
    );
  }, [sites]);

  // 快照客户是一次性全量返回的（没有分页），排序在前端本地完成，
  // 避免每次点击表头都重新发请求；默认顺序与接口一致（余额升序）。
  const sortedUsers = useMemo(() => {
    const rows = [...(users || [])];
    rows.sort((left, right) => {
      const result = compareUsers(left, right, sort);
      if (result !== 0) return result;
      return compareNumbers(left.id, right.id, 'asc');
    });
    return rows;
  }, [users, sort]);

  const handleSort = (field: SortField) => {
    const column = SORT_COLUMNS.find((item) => item.field === field);
    const initialDirection = column?.initialDirection || 'asc';
    setSort((current) => (
      current.field === field
        ? { field, direction: current.direction === 'asc' ? 'desc' : 'asc' }
        : { field, direction: initialDirection }
    ));
  };

  const load = async () => {
    setLoading(true);
    try {
      const sitePayload = await api.getCustomerBalanceSites();
      const nextSites: BalanceSite[] = Array.isArray(sitePayload?.sites) ? sitePayload.sites : [];
      setSites(nextSites);
      setSelectedSiteId((current) => (
        current && nextSites.some((site) => site.siteId === current) ? current : (nextSites[0]?.siteId ?? null)
      ));
    } catch (error: any) {
      toast.error(error?.message || '加载客户余额失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    setSelectedSnapshotId(null);
    setFilters(EMPTY_FILTERS);
    if (selectedSiteId) void reloadSnapshots();
    else resetSnapshots();
  }, [selectedSiteId, reloadSnapshots, resetSnapshots]);

  useEffect(() => {
    if (snapshotId) void reloadUsers();
    else resetUsers();
  }, [snapshotId, filters, reloadUsers, resetUsers]);

  const syncSite = async (site: BalanceSite) => {
    setSyncingId(site.siteId);
    try {
      const payload = await api.syncCustomerBalanceSite(site.siteId);
      toast.success(`已同步 ${payload?.snapshot?.totalUsers || 0} 个客户`);
      await load();
      if (payload?.snapshot?.id) setSelectedSnapshotId(payload.snapshot.id);
    } catch (error: any) {
      toast.error(error?.message || '同步失败');
      await load();
    } finally {
      setSyncingId(null);
    }
  };

  const clearSnapshots = async (site: BalanceSite) => {
    if (!window.confirm(`清空 ${site.siteName} 的客户余额快照？`)) return;
    setClearingId(site.siteId);
    try {
      await api.clearCustomerBalanceSnapshots(site.siteId);
      toast.success('快照已清空');
      setSelectedSnapshotId(null);
      await load();
      await reloadSnapshots();
    } catch (error: any) {
      toast.error(error?.message || '清空失败');
    } finally {
      setClearingId(null);
    }
  };

  const filterControls = (
    <div
      className="customer-balance-filters"
      style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(180px, 100%), 1fr))' }}
    >
      <input
        type="search"
        aria-label="搜索客户 / 邮箱 / 分组"
        style={{ minWidth: 0 }}
        value={filters.search}
        onChange={(event) => setFilters((current) => ({ ...current, search: event.target.value }))}
        placeholder="搜索客户 / 邮箱 / 分组"
      />
      <ModernSelect
        aria-label="客户状态"
        value={filters.status}
        onChange={(status) => setFilters((current) => ({ ...current, status }))}
        options={[
          { value: '', label: '全部状态' },
          { value: 'active', label: 'active' },
          { value: 'disabled', label: 'disabled' },
        ]}
      />
      <ModernSelect
        aria-label="余额范围"
        value={filters.balance}
        onChange={(balance) => setFilters((current) => ({ ...current, balance }))}
        options={[
          { value: '', label: '全部余额' },
          { value: 'low', label: '低于 $1' },
          { value: 'zero', label: '等于 $0' },
          { value: 'negative', label: '负余额' },
        ]}
      />
      {(filters.search || filters.status || filters.balance) && (
        <button type="button" className="btn btn-ghost" onClick={() => setFilters(EMPTY_FILTERS)}>
          清空筛选
        </button>
      )}
    </div>
  );

  const siteStatus = selectedSite ? credentialStatus(selectedSite.credential) : 'missing';

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="客户余额"
        description="使用自营站点的管理凭据同步 New API 与 Sub2API 的客户余额，无需再单独保存站点账号。"
        actions={(
          <button className="btn btn-ghost" onClick={load} disabled={loading}>
            {loading ? <><span className="spinner spinner-sm" /> 刷新中...</> : '刷新'}
          </button>
        )}
      />

      <div className="customer-balance-stats">
        <div className="card customer-balance-stat">
          <span>自营站点</span>
          <strong>{aggregate.sites}</strong>
        </div>
        <div className="card customer-balance-stat">
          <span>客户总数</span>
          <strong>{aggregate.totalUsers}</strong>
        </div>
        <div className="card customer-balance-stat">
          <span>余额合计</span>
          <strong>{formatMoney(aggregate.totalBalance)}</strong>
        </div>
        <div className="card customer-balance-stat">
          <span>低余额客户</span>
          <strong>{aggregate.lowBalanceUsers}</strong>
        </div>
      </div>

      {sites.length === 0 && !loading ? (
        <div className="card empty-state" style={{ padding: 24 }}>
          <p>还没有可同步的自营站点。请先到自营站点把 New API 或 Sub2API 站点标记为自营，并配置管理凭据。</p>
          <Link className="btn btn-primary" to="/own-sites">前往自营站点</Link>
        </div>
      ) : (
        <div className="customer-balance-sites" role="list" aria-label="自营站点">
          {sites.map((site) => {
            const status = credentialStatus(site.credential);
            const active = site.siteId === selectedSiteId;
            return (
              <button
                key={site.siteId}
                type="button"
                role="listitem"
                className={`card customer-balance-site${active ? ' active' : ''}`}
                aria-pressed={active}
                data-testid={`customer-balance-site-${site.siteId}`}
                onClick={() => setSelectedSiteId(site.siteId)}
              >
                <div className="customer-balance-site-head">
                  <strong>{site.siteName}</strong>
                  <span className="badge badge-muted">{site.platform}</span>
                </div>
                <span className="customer-balance-site-url">{site.siteUrl}</span>
                <div className="customer-balance-site-foot">
                  <span className={credentialBadgeClass(status)}>{credentialLabel(status)}</span>
                  <span className="customer-balance-site-meta">
                    {site.latestSnapshot
                      ? `${site.latestSnapshot.totalUsers} 人 · ${formatMoney(site.latestSnapshot.totalBalance)}`
                      : '暂无快照'}
                  </span>
                </div>
                <span className="customer-balance-site-meta">
                  {site.lastError ? `同步异常：${site.lastError}` : `最近同步：${formatTime(site.lastSyncedAt)}`}
                </span>
              </button>
            );
          })}
        </div>
      )}

      <section className="card customer-balance-main" style={{ minWidth: 0 }}>
        {selectedSite ? (
          <>
            <div className="customer-balance-panel-header">
              <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                <h3>{selectedSite.siteName}</h3>
                <p>{selectedSite.siteUrl}</p>
              </div>
              <div className="page-actions">
                <button
                  className="btn btn-primary"
                  onClick={() => syncSite(selectedSite)}
                  disabled={syncingId === selectedSite.siteId || !selectedSite.credential}
                  title={!selectedSite.credential ? '请先在自营站点配置管理凭据' : undefined}
                >
                  {syncingId === selectedSite.siteId
                    ? <><span className="spinner spinner-sm" /> 同步中...</>
                    : '同步余额'}
                </button>
                <button
                  className="btn btn-ghost"
                  onClick={() => clearSnapshots(selectedSite)}
                  disabled={clearingId === selectedSite.siteId || !selectedSite.latestSnapshot}
                >
                  {clearingId === selectedSite.siteId ? '清空中...' : '清空快照'}
                </button>
              </div>
            </div>

            {siteStatus === 'missing' ? (
              <div className="alert alert-error">
                该站点尚未配置管理凭据，无法同步客户余额。请到 <Link to="/own-sites">自营站点</Link> 配置凭据。
              </div>
            ) : siteStatus === 'invalid' ? (
              <div className="alert alert-error">
                管理凭据无效：{selectedSite.credential?.lastError || '请到自营站点更新凭据'}
              </div>
            ) : siteStatus === 'unverified' ? (
              <div className="alert alert-warning">
                管理凭据尚未验证：{selectedSite.credential?.lastError || '请到自营站点验证凭据'}
              </div>
            ) : null}

            {selectedSite.lastError && (
              <div className="alert alert-error">{selectedSite.lastError}</div>
            )}

            <div className="customer-balance-snapshot-bar">
              <ModernSelect
                aria-label="余额快照"
                value={selectedSnapshot ? String(selectedSnapshot.id) : ''}
                onChange={(value) => setSelectedSnapshotId(Number(value) || null)}
                placeholder="暂无快照"
                options={snapshots.map((snapshot) => ({
                  value: String(snapshot.id),
                  label: `${formatTime(snapshot.createdAt)} · ${snapshot.totalUsers} 人 · ${formatMoney(snapshot.totalBalance)}`,
                }))}
              />
              {selectedSnapshot && (
                <div className="customer-balance-summary">
                  <span>客户 {selectedSnapshot.totalUsers}</span>
                  <span>活跃 {selectedSnapshot.activeUsers}</span>
                  <span>低余额 {selectedSnapshot.lowBalanceUsers}</span>
                  <span>{formatMoney(selectedSnapshot.totalBalance)}</span>
                </div>
              )}
            </div>

            <ResponsiveFilterPanel
              isMobile={isMobile}
              mobileOpen={showFilters}
              onMobileOpen={() => setShowFilters(true)}
              onMobileClose={() => setShowFilters(false)}
              mobileTitle="筛选客户余额"
              mobileContent={filterControls}
              desktopContent={filterControls}
            />

            {isMobile && (
              <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
                <ModernSelect
                  aria-label="客户排序字段"
                  value={sort.field}
                  options={SORT_COLUMNS.map(({ field, label }) => ({ value: field, label: `按${label}排序` }))}
                  onChange={(field) => {
                    const column = SORT_COLUMNS.find((item) => item.field === field);
                    if (column && column.field !== sort.field) handleSort(column.field);
                  }}
                />
                <button type="button" className="btn btn-ghost" onClick={() => handleSort(sort.field)}>
                  {sort.direction === 'asc' ? '升序 ↑' : '降序 ↓'}
                </button>
              </div>
            )}

            {loadingUsers ? (
              <div className="empty-state" role="status">加载客户列表中...</div>
            ) : usersError ? (
              <div className="alert alert-error" role="alert">
                {usersError.message || '加载客户列表失败'}
                <button type="button" className="btn btn-ghost" onClick={() => reloadUsers()}>重试</button>
              </div>
            ) : isMobile ? (
              <div className="mobile-card-list">
                {sortedUsers.map((user) => (
                  <MobileCard
                    key={user.id}
                    title={userLabel(user)}
                    subtitle={<span style={{ overflowWrap: 'anywhere' }}>{user.email || user.username || '-'}</span>}
                    headerActions={<span className="badge badge-muted">{user.status || '-'}</span>}
                  >
                    <MobileField label="ID" value={user.upstreamUserId} />
                    <MobileField label="分组" value={user.groupName || '-'} />
                    <MobileField label="余额" value={<BalanceAmount value={user.balance} />} />
                    <MobileField label="已用" value={formatMoney(user.used)} />
                    <MobileField label="总额" value={formatMoney(user.quota)} />
                    <MobileField label="最近活跃" value={formatTime(user.lastActiveAt)} />
                  </MobileCard>
                ))}
                {selectedSnapshot && sortedUsers.length === 0 && (
                  <div className="empty-state">没有匹配的客户</div>
                )}
              </div>
            ) : (
              <div className="table-container customer-balance-table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      {SORT_COLUMNS.map((column) => {
                        const active = sort.field === column.field;
                        return (
                          <th
                            key={column.field}
                            aria-sort={!active ? 'none' : (sort.direction === 'asc' ? 'ascending' : 'descending')}
                          >
                            <button
                              type="button"
                              className={`customer-balance-sort${active ? ' is-active' : ''}`}
                              data-testid={`customer-balance-sort-${column.field}`}
                              onClick={() => handleSort(column.field)}
                              title={`按${column.label}排序`}
                            >
                              <span>{column.label}</span>
                              <span className="customer-balance-sort-arrow" aria-hidden="true">
                                {!active ? '↕' : (sort.direction === 'asc' ? '↑' : '↓')}
                              </span>
                            </button>
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {sortedUsers.map((user) => (
                      <tr key={user.id}>
                        <td>
                          <div className="customer-balance-user">
                            <strong>{userLabel(user)}</strong>
                            <span>{user.email || user.username || '-'}</span>
                          </div>
                        </td>
                        <td>{user.upstreamUserId}</td>
                        <td><span className="badge badge-muted">{user.status || '-'}</span></td>
                        <td>{user.groupName || '-'}</td>
                        <td><BalanceAmount value={user.balance} /></td>
                        <td>{formatMoney(user.used)}</td>
                        <td>{formatMoney(user.quota)}</td>
                        <td>{formatTime(user.lastActiveAt)}</td>
                      </tr>
                    ))}
                    {selectedSnapshot && sortedUsers.length === 0 && (
                      <tr>
                        <td colSpan={8} style={{ textAlign: 'center', color: 'var(--color-text-muted)' }}>
                          没有匹配的客户
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </>
        ) : (
          <div className="empty-state">选择一个自营站点查看客户余额</div>
        )}
      </section>
    </div>
  );
}
