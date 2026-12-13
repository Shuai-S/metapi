import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, create } from 'react-test-renderer';
import { collectText, flushMicrotasks } from '../test-utils/renderer.js';
import { MemoryRouter } from 'react-router-dom';
import Accounts from './Accounts.js';
import ModernSelect from '../components/ModernSelect.js';
import { installAccountsSnapshotCompat } from '../test-utils/testApiCompat.js';

const { apiMock, toastMock } = vi.hoisted(() => ({
  apiMock: {
    getAccounts: vi.fn(),
    getAccountsSnapshot: vi.fn(),
    getAccountsPage: vi.fn(),
    getSites: vi.fn(),
    batchUpdateAccounts: vi.fn(),
  },
  toastMock: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock('../api.js', () => ({ api: apiMock }));
vi.mock('../components/Toast.js', () => ({
  useToast: () => toastMock,
  ToastProvider: ({ children }: any) => children,
}));

type PageQuery = {
  page?: number;
  pageSize?: number;
  sort?: string;
  order?: string;
  health?: string;
  balanceStatus?: string;
};

const site = { id: 10, name: 'Demo', platform: 'new-api', status: 'active' };

function connectionAccount(id: number, overrides: Record<string, any> = {}) {
  return {
    id,
    siteId: 10,
    username: `user${id}`,
    accessToken: `session-${id}`,
    apiToken: `sk-${id}`,
    balance: id,
    balanceUsed: 0,
    todaySpend: 0,
    todayReward: 0,
    status: 'active',
    credentialMode: 'session',
    capabilities: { canCheckin: true, canRefreshBalance: true, proxyOnly: false },
    runtimeHealth: { state: 'healthy', reason: '运行状态正常', source: 'health-check', checkedAt: '2026-01-01T00:00:00.000Z' },
    balanceStatus: 'ok',
    modelProbe: { state: 'success', reason: '', source: 'model-discovery', checkedAt: '2026-01-01T00:00:00.000Z' },
    site,
    ...overrides,
  };
}

/** 模拟服务端分页契约：记录每次请求，按 id 稳定排序后分页。 */
function installPageServer(rows: any[]) {
  const calls: PageQuery[] = [];
  apiMock.getAccountsPage.mockImplementation(async (query: PageQuery = {}) => {
    calls.push(query);
    if (calls.length > 50) throw new Error(`runaway page requests: ${JSON.stringify(calls.slice(-3))}`);
    const pageSize = query.pageSize ?? 20;
    const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
    const page = Math.min(query.page ?? 1, pageCount);
    return {
      items: rows.slice((page - 1) * pageSize, page * pageSize),
      total: rows.length,
      page,
      pageSize,
      hasMore: page * pageSize < rows.length,
    };
  });
  apiMock.getAccounts.mockImplementation(async () => rows);
  return calls;
}

async function renderPage(entry = '/accounts') {
  let root!: WebTestRenderer;
  await act(async () => {
    root = create(<MemoryRouter initialEntries={[entry]}><Accounts /></MemoryRouter>);
  });
  await flushMicrotasks();
  await flushMicrotasks();
  return root;
}

function findSelectByOption(root: WebTestRenderer, value: string) {
  return root.root.findAllByType(ModernSelect).find((node) => (
    (node.props.options || []).some((option: any) => option.value === value)
  ));
}

describe('Accounts connection list badges', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    installAccountsSnapshotCompat(apiMock);
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });
    apiMock.getSites.mockResolvedValue([site]);
    apiMock.batchUpdateAccounts.mockResolvedValue({ success: true, successIds: [], failedItems: [] });
  });

  afterEach(() => { vi.unstubAllGlobals(); });

  it('renders the connectivity badge and a second balance badge, including 不支持 for apikey rows', async () => {
    installPageServer([
      connectionAccount(1, { balanceStatus: 'low' }),
      connectionAccount(2, {
        username: '',
        accessToken: '',
        apiToken: 'sk-only-2',
        credentialMode: 'apikey',
        capabilities: { canCheckin: false, canRefreshBalance: false, proxyOnly: true },
        balanceStatus: 'unsupported',
      }),
    ]);
    const root = await renderPage();
    try {
      const header = collectText(root.root);
      expect(header).toContain('连通性');
      expect(header).not.toContain('运行健康状态');

      const lowBadge = root.root.findByProps({ 'data-testid': 'desktop-balance-badge-1' });
      expect(collectText(lowBadge)).toBe('余额偏低');
      const unsupportedBadge = root.root.findByProps({ 'data-testid': 'desktop-balance-badge-2' });
      expect(collectText(unsupportedBadge)).toBe('不支持');
      // 连通性与余额是两个独立徽标：健康徽标仍然渲染在连通性列里。
      expect(collectText(root.root.findByProps({ 'data-testid': 'account-row-1' }))).toContain('健康');
    } finally {
      act(() => root.unmount());
    }
  });

  it('marks only failed model probes with a red dot on the 模型 button', async () => {
    installPageServer([
      connectionAccount(1, { modelProbe: { state: 'failed', reason: '上游模型列表返回 502', source: 'model-discovery', checkedAt: '2026-01-01T00:00:00.000Z' } }),
      connectionAccount(2),
    ]);
    const root = await renderPage();
    try {
      const failedDots = root.root.findAllByProps({ 'data-testid': 'model-probe-dot-1' });
      expect(failedDots).toHaveLength(1);
      expect(failedDots[0].props.title).toBe('上游模型列表返回 502');
      expect(root.root.findAllByProps({ 'data-testid': 'model-probe-dot-2' })).toHaveLength(0);
    } finally {
      act(() => root.unmount());
    }
  });

  it('shows the last balance refresh time under 余额 and today reward under 签到', async () => {
    const refreshedAt = '2026-07-21T08:09:37.000Z';
    installPageServer([
      connectionAccount(1, { todayReward: 1.5, lastBalanceRefresh: refreshedAt }),
      connectionAccount(2, { lastBalanceRefresh: null }),
    ]);
    const root = await renderPage();
    try {
      const refreshed = new Date(refreshedAt);
      const pad = (value: number) => String(value).padStart(2, '0');
      const expected = `刷新 ${pad(refreshed.getMonth() + 1)}-${pad(refreshed.getDate())} ${pad(refreshed.getHours())}:${pad(refreshed.getMinutes())}`;
      expect(collectText(root.root.findByProps({ 'data-testid': 'balance-refreshed-at-1' }))).toBe(expected);
      expect(collectText(root.root.findByProps({ 'data-testid': 'balance-refreshed-at-2' }))).toBe('未刷新');
      expect(collectText(root.root.findByProps({ 'data-testid': 'checkin-reward-1' }))).toBe('+1.50');
      // 今日收益只在签到列出现一次，不再挂在余额列。
      const rowText = collectText(root.root.findByProps({ 'data-testid': 'account-row-1' }));
      expect(rowText.split('+1.50').length - 1).toBe(1);
    } finally {
      act(() => root.unmount());
    }
  });

  it('sorts by connectivity through the header click contract', async () => {
    const calls = installPageServer([connectionAccount(1), connectionAccount(2)]);
    const root = await renderPage('/accounts');
    try {
      // 排序改成点表头：连通性列首次点击是升序。
      const connectivityHeader = root.root.findAll((node) => node.props?.['data-testid'] === 'accounts-sort-connectivity')[0];
      expect(connectivityHeader).toBeTruthy();
      await act(async () => { connectivityHeader.props.onClick(); });
      await flushMicrotasks();
      await flushMicrotasks();
      expect(calls[calls.length - 1]).toMatchObject({ page: 1, sort: 'connectivity', order: 'asc' });

      // 再点一次翻成降序。
      await act(async () => { connectivityHeader.props.onClick(); });
      await flushMicrotasks();
      await flushMicrotasks();
      expect(calls[calls.length - 1]).toMatchObject({ page: 1, sort: 'connectivity', order: 'desc' });
    } finally {
      act(() => root.unmount());
    }
  });

  it('filters by balance status through the server filter contract', async () => {
    const calls = installPageServer([connectionAccount(1), connectionAccount(2)]);
    const root = await renderPage('/accounts');
    try {
      const statusSelect = findSelectByOption(root, 'insufficient');
      expect(statusSelect).toBeTruthy();
      await act(async () => { statusSelect!.props.onChange('insufficient'); });
      await flushMicrotasks();
      await flushMicrotasks();
      expect(calls[calls.length - 1]).toMatchObject({ page: 1, balanceStatus: 'insufficient' });

      const cleared = findSelectByOption(root, 'insufficient');
      await act(async () => { cleared!.props.onChange('all'); });
      await flushMicrotasks();
      await flushMicrotasks();
      expect(calls[calls.length - 1].balanceStatus).toBeUndefined();
    } finally {
      act(() => root.unmount());
    }
  });
});
