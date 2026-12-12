import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, create } from 'react-test-renderer';
import { collectText, flushMicrotasks } from '../test-utils/renderer.js';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../components/Toast.js';
import Accounts from './Accounts.js';
import { installAccountsSnapshotCompat } from '../test-utils/testApiCompat.js';

const { apiMock } = vi.hoisted(() => ({
  apiMock: {
    getAccounts: vi.fn(),
    getAccountsSnapshot: vi.fn(),
    getSites: vi.fn(),
    refreshBalance: vi.fn(),
  },
}));

vi.mock('../api.js', () => ({
  api: apiMock,
}));

describe('Accounts refresh action', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    installAccountsSnapshotCompat(apiMock);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('shows the persisted balance time even when model discovery owns health', async () => {
   const lastBalanceRefresh = '2026-07-21T08:09:37.000Z';
    apiMock.getAccounts.mockResolvedValue([
      {
        id: 1,
        username: 'tester',
        balance: 100,
        balanceUsed: 0,
        todayReward: 0,
        todaySpend: 0,
        accessToken: 'session-token',
        status: 'active',
        checkinEnabled: true,
        lastBalanceRefresh,
        site: { id: 10, name: 'Demo Site', status: 'active', url: 'https://example.com' },
        runtimeHealth: {
          state: 'healthy',
          reason: '模型探测成功',
          source: 'model-discovery',
          checkedAt: '2026-07-21T09:10:00.000Z',
        },
      },
    ]);
    apiMock.getSites.mockResolvedValue([
      { id: 10, name: 'Demo Site', platform: 'new-api', status: 'active' },
    ]);

    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = create(
          <MemoryRouter initialEntries={['/accounts']}>
            <ToastProvider>
              <Accounts />
            </ToastProvider>
          </MemoryRouter>,
        );
      });
      await flushMicrotasks();

      // 余额时间不再拼进连通性原因，而是拆成独立的余额状态徽标。
      const rendered = collectText(root.root);
      expect(rendered).toContain('模型探测成功');
      expect(rendered).not.toContain('· 余额');
      expect(rendered).toContain('未刷新');
      expect(rendered).toContain('$100.00');
    } finally {
      root?.unmount();
    }
  });

  it('reloads account list even when refresh balance fails', async () => {
    const activeRows = [
      {
        id: 1,
        username: 'tester',
        balance: 100,
        balanceUsed: 0,
        todayReward: 0,
        todaySpend: 0,
        accessToken: 'session-token',
        status: 'active',
        checkinEnabled: true,
        site: { id: 10, name: 'Demo Site', status: 'active', url: 'https://example.com' },
        runtimeHealth: { state: 'healthy', reason: 'ok' },
      },
    ];
    const expiredRows = [
      {
        id: 1,
        username: 'tester',
        balance: 100,
        balanceUsed: 0,
        todayReward: 0,
        todaySpend: 0,
        accessToken: 'session-token',
        status: 'expired',
        checkinEnabled: true,
        site: { id: 10, name: 'Demo Site', status: 'active', url: 'https://example.com' },
        runtimeHealth: { state: 'unhealthy', reason: '访问令牌失效' },
      },
    ];
    // 快照与分页端点都会读取 getAccounts：首屏首次为旧数据，之后返回已过期数据。
    let accountFetchCount = 0;
    apiMock.getAccounts.mockImplementation(async () => {
      accountFetchCount += 1;
      return accountFetchCount === 1 ? activeRows : expiredRows;
    });
    apiMock.getSites.mockResolvedValue([{ id: 10, name: 'Demo Site', platform: 'new-api', status: 'active' }]);
    apiMock.refreshBalance.mockRejectedValueOnce(new Error('无权进行此操作，access token 无效'));

    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = create(
          <MemoryRouter initialEntries={['/accounts']}>
            <ToastProvider>
              <Accounts />
            </ToastProvider>
          </MemoryRouter>,
        );
      });
      await flushMicrotasks();

      const refreshButtons = root.root.findAll((node) => (
        node.type === 'button'
        && typeof node.props.onClick === 'function'
        && typeof node.props.className === 'string'
        && node.props.className.includes('btn-link-primary')
        && collectText(node).trim() === '刷新'
      ));
      expect(refreshButtons.length).toBeGreaterThan(0);
      const refreshButton = refreshButtons[0]!;

      await act(async () => {
        await refreshButton.props.onClick();
      });
      await flushMicrotasks();

      // 首屏与刷新各拉一次快照 + 一次当前页（4 次），失败后仍应重载列表。
      expect(accountFetchCount).toBeGreaterThanOrEqual(4);
      const rendered = JSON.stringify(root.toJSON());
      expect(rendered).toContain('已过期');
    } finally {
      root?.unmount();
    }
  });
});
