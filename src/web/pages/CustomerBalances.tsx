import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import { useToast } from '../components/Toast.js';
import ModernSelect from '../components/ModernSelect.js';

type SiteOption = {
  id: number;
  name: string;
  url: string;
  platform: string;
  status?: string | null;
  configured?: boolean;
};

type SnapshotSummary = {
  id: number;
  siteAccountId: number;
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

type SiteAccount = {
  id: number;
  siteId: number;
  siteName: string;
  siteUrl: string;
  platform: string;
  username: string;
  lastSyncedAt?: string | null;
  lastError?: string | null;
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

const FILTER_ALL = '';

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

export default function CustomerBalances() {
  const toast = useToast();
  const [sites, setSites] = useState<SiteOption[]>([]);
  const [accounts, setAccounts] = useState<SiteAccount[]>([]);
  const [snapshots, setSnapshots] = useState<SnapshotSummary[]>([]);
  const [selectedAccountId, setSelectedAccountId] = useState<number | null>(null);
  const [selectedSnapshotId, setSelectedSnapshotId] = useState<number | null>(null);
  const [users, setUsers] = useState<CustomerUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [syncingId, setSyncingId] = useState<number | null>(null);
  const [form, setForm] = useState({ siteId: '', username: '', password: '' });
  const [filters, setFilters] = useState({
    search: '',
    status: FILTER_ALL,
    balance: FILTER_ALL,
  });
  const [sort, setSort] = useState<SortState>(DEFAULT_SORT);

  const selectedAccount = useMemo(
    () => accounts.find((account) => account.id === selectedAccountId) || null,
    [accounts, selectedAccountId],
  );
  const selectedSnapshot = useMemo(
    () => snapshots.find((snapshot) => snapshot.id === selectedSnapshotId)
      || selectedAccount?.latestSnapshot
      || snapshots[0]
      || null,
    [selectedAccount, selectedSnapshotId, snapshots],
  );

  const aggregate = useMemo(() => {
    const latest = accounts
      .map((account) => account.latestSnapshot)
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
  }, [accounts]);

  // 快照客户是一次性全量返回的（没有分页），排序在前端本地完成，
  // 避免每次点击表头都重新发请求；默认顺序与接口一致（余额升序）。
  const sortedUsers = useMemo(() => {
    const rows = [...users];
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
      const [sitePayload, accountPayload] = await Promise.all([
        api.getCustomerBalanceSites(),
        api.getCustomerBalanceAccounts(),
      ]);
      const nextSites = Array.isArray(sitePayload?.sites) ? sitePayload.sites : [];
      const nextAccounts = Array.isArray(accountPayload?.accounts) ? accountPayload.accounts : [];
      setSites(nextSites);
      setAccounts(nextAccounts);
      const nextSelected = selectedAccountId && nextAccounts.some((account: SiteAccount) => account.id === selectedAccountId)
        ? selectedAccountId
        : (nextAccounts[0]?.id || null);
      setSelectedAccountId(nextSelected);
    } catch (error: any) {
      toast.error(error?.message || '加载客户余额失败');
    } finally {
      setLoading(false);
    }
  };

  const loadSnapshots = async (accountId: number | null) => {
    if (!accountId) {
      setSnapshots([]);
      setSelectedSnapshotId(null);
      setUsers([]);
      return;
    }
    try {
      const payload = await api.getCustomerBalanceSnapshots(accountId);
      const nextSnapshots = Array.isArray(payload?.snapshots) ? payload.snapshots : [];
      setSnapshots(nextSnapshots);
      setSelectedSnapshotId((current) => (
        current && nextSnapshots.some((snapshot: SnapshotSummary) => snapshot.id === current)
          ? current
          : (nextSnapshots[0]?.id || null)
      ));
    } catch (error: any) {
      toast.error(error?.message || '加载快照失败');
    }
  };

  const loadSnapshotDetail = async (snapshotId: number | null) => {
    if (!snapshotId) {
      setUsers([]);
      return;
    }
    try {
      const payload = await api.getCustomerBalanceSnapshot(snapshotId, filters);
      setUsers(Array.isArray(payload?.users) ? payload.users : []);
    } catch (error: any) {
      toast.error(error?.message || '加载客户列表失败');
    }
  };

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    void loadSnapshots(selectedAccountId);
  }, [selectedAccountId]);

  useEffect(() => {
    void loadSnapshotDetail(selectedSnapshot?.id || null);
  }, [selectedSnapshot?.id, filters.search, filters.status, filters.balance]);

  const saveAccount = async () => {
    const siteId = Number(form.siteId);
    if (!siteId || !form.username.trim() || !form.password.trim()) {
      toast.error('请选择站点并填写管理员账号和密码');
      return;
    }
    setSaving(true);
    try {
      const payload = await api.saveCustomerBalanceAccount({
        siteId,
        username: form.username.trim(),
        password: form.password.trim(),
      });
      setForm({ siteId: '', username: '', password: '' });
      toast.success('站点账号已保存');
      await load();
      if (payload?.account?.id) setSelectedAccountId(payload.account.id);
    } catch (error: any) {
      toast.error(error?.message || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const syncAccount = async (account: SiteAccount) => {
    setSyncingId(account.id);
    try {
      const payload = await api.syncCustomerBalanceAccount(account.id);
      toast.success(`已同步 ${payload?.snapshot?.totalUsers || 0} 个客户`);
      await load();
      await loadSnapshots(account.id);
      if (payload?.snapshot?.id) setSelectedSnapshotId(payload.snapshot.id);
    } catch (error: any) {
      toast.error(error?.message || '同步失败');
      await load();
    } finally {
      setSyncingId(null);
    }
  };

  const deleteAccount = async (account: SiteAccount) => {
    if (!window.confirm(`删除 ${account.siteName} 的客户余额配置？`)) return;
    try {
      await api.deleteCustomerBalanceAccount(account.id);
      toast.success('配置已删除');
      await load();
    } catch (error: any) {
      toast.error(error?.message || '删除失败');
    }
  };

  const clearSnapshots = async (account: SiteAccount) => {
    if (!window.confirm(`清空 ${account.siteName} 的客户余额快照？`)) return;
    try {
      await api.clearCustomerBalanceSnapshots(account.id);
      toast.success('快照已清空');
      await loadSnapshots(account.id);
      await load();
    } catch (error: any) {
      toast.error(error?.message || '清空失败');
    }
  };

  return (
    <div className="animate-fade-in">
      <div className="page-header">
        <div>
          <h2 className="page-title">客户余额</h2>
          <p className="page-subtitle">通过站点管理员账号同步 New API 和 Sub2API 用户余额。</p>
        </div>
        <div className="page-actions">
          <button className="btn btn-ghost" onClick={load} disabled={loading}>
            {loading ? <><span className="spinner spinner-sm" /> 刷新中...</> : '刷新'}
          </button>
        </div>
      </div>

      <div className="customer-balance-stats">
        <div className="card customer-balance-stat">
          <span>已配置站点</span>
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

      <div className="customer-balance-layout">
        <section className="card customer-balance-panel">
          <div className="customer-balance-panel-header">
            <div>
              <h3>站点账号</h3>
              <p>保存站点管理员登录账号后即可同步客户列表。</p>
            </div>
          </div>
          <div className="customer-balance-form">
            <ModernSelect
              value={form.siteId}
              onChange={(siteId) => setForm((current) => ({ ...current, siteId }))}
              placeholder="选择站点"
              options={sites.map((site) => ({
                value: String(site.id),
                label: `${site.name} · ${site.platform}${site.configured ? ' · 已配置' : ''}`,
              }))}
            />
            <input
              value={form.username}
              onChange={(event) => setForm((current) => ({ ...current, username: event.target.value }))}
              placeholder="管理员账号"
              autoComplete="username"
            />
            <input
              value={form.password}
              onChange={(event) => setForm((current) => ({ ...current, password: event.target.value }))}
              placeholder="管理员密码"
              type="password"
              autoComplete="current-password"
            />
            <button className="btn btn-primary" onClick={saveAccount} disabled={saving}>
              {saving ? <><span className="spinner spinner-sm" /> 保存中...</> : '保存账号'}
            </button>
          </div>

          <div className="customer-balance-account-list">
            {accounts.length === 0 && (
              <div className="empty-state">暂无站点账号</div>
            )}
            {accounts.map((account) => {
              const active = account.id === selectedAccountId;
              return (
                <button
                  key={account.id}
                  type="button"
                  className={`customer-balance-account ${active ? 'active' : ''}`}
                  onClick={() => setSelectedAccountId(account.id)}
                >
                  <div>
                    <strong>{account.siteName}</strong>
                    <span>{account.platform} · {account.username}</span>
                  </div>
                  <span className={account.lastError ? 'badge badge-error' : 'badge badge-muted'}>
                    {account.lastError ? '异常' : (account.lastSyncedAt ? '已同步' : '未同步')}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        <section className="card customer-balance-panel customer-balance-main">
          {selectedAccount ? (
            <>
              <div className="customer-balance-panel-header">
                <div>
                  <h3>{selectedAccount.siteName}</h3>
                  <p>{selectedAccount.siteUrl}</p>
                </div>
                <div className="page-actions">
                  <button
                    className="btn btn-primary"
                    onClick={() => syncAccount(selectedAccount)}
                    disabled={syncingId === selectedAccount.id}
                  >
                    {syncingId === selectedAccount.id ? <><span className="spinner spinner-sm" /> 同步中...</> : '同步余额'}
                  </button>
                  <button className="btn btn-ghost" onClick={() => clearSnapshots(selectedAccount)}>清空快照</button>
                  <button className="btn btn-danger" onClick={() => deleteAccount(selectedAccount)}>删除配置</button>
                </div>
              </div>

              {selectedAccount.lastError && (
                <div className="alert alert-error">{selectedAccount.lastError}</div>
              )}

              <div className="customer-balance-snapshot-bar">
                <ModernSelect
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

              <div className="customer-balance-filters">
                <input
                  value={filters.search}
                  onChange={(event) => setFilters((current) => ({ ...current, search: event.target.value }))}
                  placeholder="搜索客户 / 邮箱 / 分组"
                />
                <ModernSelect
                  value={filters.status}
                  onChange={(status) => setFilters((current) => ({ ...current, status }))}
                  options={[
                    { value: '', label: '全部状态' },
                    { value: 'active', label: 'active' },
                    { value: 'disabled', label: 'disabled' },
                  ]}
                />
                <ModernSelect
                  value={filters.balance}
                  onChange={(balance) => setFilters((current) => ({ ...current, balance }))}
                  options={[
                    { value: '', label: '全部余额' },
                    { value: 'low', label: '低于 $1' },
                    { value: 'zero', label: '等于 $0' },
                    { value: 'negative', label: '负余额' },
                  ]}
                />
              </div>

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
                        <td style={{ color: user.balance < 1 ? 'var(--color-danger)' : 'var(--color-success)', fontWeight: 700 }}>
                          {formatMoney(user.balance)}
                        </td>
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
            </>
          ) : (
            <div className="empty-state">先添加一个 New API 或 Sub2API 管理员站点账号</div>
          )}
        </section>
      </div>
    </div>
  );
}
