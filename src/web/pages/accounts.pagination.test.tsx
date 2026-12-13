import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, create } from 'react-test-renderer';
import { collectText, flushMicrotasks } from '../test-utils/renderer.js';
import { MemoryRouter } from 'react-router-dom';
import Accounts from './Accounts.js';
import { installAccountsSnapshotCompat } from '../test-utils/testApiCompat.js';

const { apiMock, toastMock } = vi.hoisted(() => ({
  apiMock: {
    getAccounts: vi.fn(),
    getAccountTokenGroupPage: vi.fn(),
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
  q?: string;
  sort?: string;
  order?: string;
  siteId?: number;
  hideDisabled?: boolean;
};

const site = { id: 10, name: 'Demo', platform: 'new-api', status: 'active' };

function sessionAccount(id: number, overrides: Record<string, any> = {}) {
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
    site,
    ...overrides,
  };
}

function apikeyAccount(id: number) {
  return sessionAccount(id, {
    username: '',
    accessToken: '',
    apiToken: `sk-only-${id}`,
    credentialMode: 'apikey',
    capabilities: { canCheckin: false, canRefreshBalance: false, proxyOnly: true },
  });
}

/** 模拟服务端分页契约：筛选、排序、页码收敛到末页。记录每次请求。 */
function installPageServer(rows: any[]) {
  const calls: PageQuery[] = [];
  apiMock.getAccountsPage.mockImplementation(async (query: PageQuery = {}) => {
    calls.push(query);
    if (calls.length > 50) throw new Error(`runaway page requests: ${JSON.stringify(calls.slice(-3))}`);
    const keyword = (query.q || '').trim().toLowerCase();
    const filtered = rows.filter((row) => {
      if (query.siteId && row.siteId !== query.siteId) return false;
      if (query.hideDisabled && (row.status === 'disabled' || row.site?.status === 'disabled')) return false;
      if (!keyword) return true;
      return [row.id, `#${row.id}`, row.username, row.site?.name, row.site?.url]
        .filter((field) => field !== undefined && field !== null)
        .some((field) => String(field).toLowerCase().includes(keyword));
    });
    const sorted = [...filtered].sort((left, right) => (
      query.sort === 'balance'
        ? (query.order === 'asc' ? left.balance - right.balance : right.balance - left.balance)
        : left.id - right.id
    ));
    const pageSize = query.pageSize ?? 20;
    const pageCount = Math.max(1, Math.ceil(sorted.length / pageSize));
    const page = Math.min(query.page ?? 1, pageCount);
    return {
      items: sorted.slice((page - 1) * pageSize, page * pageSize),
      total: sorted.length,
      page,
      pageSize,
      hasMore: page * pageSize < sorted.length,
    };
  });
  apiMock.getAccounts.mockImplementation(async () => rows);
  return calls;
}

async function renderPage(entry: string) {
  let root!: WebTestRenderer;
  await act(async () => {
    root = create(<MemoryRouter initialEntries={[entry]}><Accounts /></MemoryRouter>);
  });
  await flushMicrotasks();
  await flushMicrotasks();
  return root;
}

async function clickNextPage(root: WebTestRenderer) {
  const next = root.root.find((node) => node.type === 'button' && node.props['aria-label'] === '下一页');
  await act(async () => { next.props.onClick(); });
  await flushMicrotasks();
  await flushMicrotasks();
}

describe('Accounts connection list pagination', () => {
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

  it('组列表深链直接请求第 3 页，无需等待账号快照', async () => {
    apiMock.getAccountTokenGroupPage.mockResolvedValue({ items: [], total: 90, page: 3, pageSize: 20 });
    const root = await renderPage('/accounts?tab=groups&page=3');
    try {
      expect(apiMock.getAccountsSnapshot).not.toHaveBeenCalled();
      expect(apiMock.getAccountTokenGroupPage).toHaveBeenCalledTimes(1);
      expect(apiMock.getAccountTokenGroupPage).toHaveBeenCalledWith(expect.objectContaining({ page: 3, pageSize: 20 }));
    } finally { act(() => root.unmount()); }
  });

  it('摘要未返回时当前页仍可先显示', async () => {
    const calls = installPageServer([sessionAccount(1)]);
    apiMock.getAccountsSnapshot.mockImplementationOnce(() => new Promise(() => {}));
    const root = await renderPage('/accounts');
    try {
      expect(calls).toHaveLength(1);
      expect(collectText(root.root)).toContain('user1');
    } finally { act(() => root.unmount()); }
  });

  it('pushes page, pageSize, q, sort, order, siteId and hideDisabled into the page request', async () => {
    const calls = installPageServer(Array.from({ length: 30 }, (_, index) => sessionAccount(index + 1)));
    const root = await renderPage('/accounts?tab=connections&page=2&pageSize=10&q=user&sort=balance&order=desc&siteId=10&hideDisabled=1');
    try {
      expect(calls[0]).toEqual({
        page: 2,
        pageSize: 10,
        q: 'user',
        sort: 'balance',
        order: 'desc',
        siteId: 10,
        hideDisabled: true,
      });
      // 余额降序第 2 页 = id 20..11。
      expect(collectText(root.root)).toContain('user20');
      expect(collectText(root.root)).not.toContain('user30');
      expect(collectText(root.root)).not.toContain('user10');

      const pageSizeSelect = root.root.findByProps({ 'aria-label': '每页条数' });
      await act(async () => { pageSizeSelect.props.onChange('20'); });
      await flushMicrotasks();
      await flushMicrotasks();
      expect(calls[calls.length - 1]).toEqual({
        page: 1,
        pageSize: 20,
        q: 'user',
        sort: 'balance',
        order: 'desc',
        siteId: 10,
        hideDisabled: true,
      });
    } finally {
      act(() => root.unmount());
    }
  });

  it('maps header clicks to server sort/order while resetting the page', async () => {
    const calls = installPageServer(Array.from({ length: 30 }, (_, index) => sessionAccount(index + 1)));
    const root = await renderPage('/accounts?page=2&pageSize=10');
    const balanceHeader = () => root.root.findAll((node) => node.props['data-testid'] === 'accounts-sort-balance')[0];
    try {
      expect(balanceHeader()).toBeTruthy();

      await act(async () => { balanceHeader().props.onClick(); });
      await flushMicrotasks();
      await flushMicrotasks();
      // 余额列首次点击是降序（金额大的在前）。
      expect(calls[calls.length - 1]).toMatchObject({ page: 1, pageSize: 10, sort: 'balance', order: 'desc' });

      await act(async () => { balanceHeader().props.onClick(); });
      await flushMicrotasks();
      await flushMicrotasks();
      // 再点一次翻成升序。
      expect(calls[calls.length - 1]).toMatchObject({ page: 1, sort: 'balance', order: 'asc' });

      // 自定义排序只能从「⋯」菜单恢复。
      await act(async () => {
        root.root.findAll((node) => node.props['data-testid'] === 'accounts-more')[0].props.onClick();
      });
      await flushMicrotasks();
      await act(async () => {
        root.root.findAll((node) => node.props['data-testid'] === 'accounts-more-restore-custom-sort')[0].props.onClick();
      });
      await flushMicrotasks();
      await flushMicrotasks();
      expect(calls[calls.length - 1]).toMatchObject({ page: 1, sort: 'custom' });
      expect(calls[calls.length - 1].order).toBeUndefined();
    } finally {
      act(() => root.unmount());
    }
  });

  it('keeps selections across pages and clears them on demand', async () => {
    installPageServer(Array.from({ length: 21 }, (_, index) => sessionAccount(index + 1)));
    const root = await renderPage('/accounts');
    try {
      const firstCheckbox = root.root.findByProps({ 'data-testid': 'account-select-1' });
      await act(async () => { firstCheckbox.props.onChange({ target: { checked: true } }); });
      await flushMicrotasks();
      expect(collectText(root.root)).toContain('已选 1 项');

      await clickNextPage(root);
      expect(collectText(root.root)).toContain('user21');
      expect(collectText(root.root)).not.toContain('user20');
      expect(collectText(root.root)).toContain('已选 1 项');

      const secondPageCheckbox = root.root.findByProps({ 'data-testid': 'account-select-21' });
      await act(async () => { secondPageCheckbox.props.onChange({ target: { checked: true } }); });
      await flushMicrotasks();
      expect(collectText(root.root)).toContain('已选 2 项');

      const clearButton = root.root.findAll((node) => (
        node.type === 'button' && collectText(node).trim() === '清空选择'
      ))[0];
      await act(async () => { clearButton.props.onClick(); });
      await flushMicrotasks();
      expect(root.root.findAllByProps({ 'data-testid': 'accounts-batch-refresh-balance' })).toHaveLength(0);
    } finally {
      act(() => root.unmount());
    }
  });

  it('skips apikey rows in batch actions and reports how many were skipped', async () => {
    installPageServer([sessionAccount(1), apikeyAccount(2)]);
    const root = await renderPage('/accounts');
    try {
      const selectAll = root.root.findByProps({ 'aria-label': '选择全部可见账号' });
      await act(async () => { selectAll.props.onChange({ target: { checked: true } }); });
      await flushMicrotasks();
      expect(collectText(root.root)).toContain('已选 2 项');

      const batchRefresh = root.root.findByProps({ 'data-testid': 'accounts-batch-refresh-balance' });
      await act(async () => { batchRefresh.props.onClick(); });
      await flushMicrotasks();
      await flushMicrotasks();

      expect(toastMock.info).toHaveBeenCalledWith('已跳过 1 个仅代理账号');
      expect(apiMock.batchUpdateAccounts).toHaveBeenLastCalledWith({ ids: [1], action: 'refreshBalance' });
    } finally {
      act(() => root.unmount());
    }
  });

  it('falls back to the last available page when the server clamps an out-of-range page', async () => {
    const calls = installPageServer(Array.from({ length: 10 }, (_, index) => sessionAccount(index + 1)));
    const root = await renderPage('/accounts?page=2&pageSize=10');
    try {
      expect(calls[0].page).toBe(2);
      expect(calls.length).toBeGreaterThan(1);
      expect(calls[calls.length - 1].page).toBe(1);
      expect(collectText(root.root)).toContain('user1');
      expect(collectText(root.root)).toContain('共 10 条');
    } finally {
      act(() => root.unmount());
    }
  });
});
