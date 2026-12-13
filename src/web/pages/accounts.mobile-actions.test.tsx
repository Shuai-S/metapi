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
    batchUpdateAccounts: vi.fn(),
    refreshAccountHealth: vi.fn(),
  },
}));

vi.mock('../api.js', () => ({
  api: apiMock,
}));

vi.mock('../components/useIsMobile.js', () => ({
  useIsMobile: () => true,
}));

function findButtonByText(root: any, text: string) {
  return root.find((node: any) => (
    node.type === 'button'
    && typeof node.props.onClick === 'function'
    && collectText(node).includes(text)
  ));
}

describe('Accounts mobile actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    installAccountsSnapshotCompat(apiMock);
    apiMock.getSites.mockResolvedValue([
      { id: 1, name: 'Site A', platform: 'new-api', status: 'active' },
    ]);
    apiMock.getAccounts.mockResolvedValue([
      {
        id: 1,
        siteId: 1,
        username: 'alpha',
        runtimeHealth: { state: 'healthy', reason: '凭证已验证' },
        accessToken: 'session-alpha',
        status: 'active',
        site: { id: 1, name: 'Site A', status: 'active', platform: 'new-api' },
      },
      {
        id: 2,
        siteId: 1,
        username: 'beta',
        accessToken: 'session-beta',
        status: 'active',
        site: { id: 1, name: 'Site A', status: 'active', platform: 'new-api' },
      },
    ]);
    apiMock.batchUpdateAccounts.mockResolvedValue({
      success: true,
      successIds: [1, 2],
      failedItems: [],
    });
    apiMock.refreshAccountHealth.mockResolvedValue({ success: true });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('supports select-all-visible from the mobile toolbar', async () => {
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

      const selectAllButton = root.root.find((node) => node.props['data-testid'] === 'accounts-mobile-select-all');
      await act(async () => {
        selectAllButton.props.onClick();
      });
      await flushMicrotasks();

      const batchButton = root.root.find((node) => node.props['data-testid'] === 'accounts-batch-refresh-balance');
      await act(async () => {
        batchButton.props.onClick();
      });
      await flushMicrotasks();

      expect(apiMock.batchUpdateAccounts).toHaveBeenCalledWith({
        ids: [1, 2],
        action: 'refreshBalance',
      });
    } finally {
      root?.unmount();
    }
  });

  it('shows the account health hint in the expanded mobile card', async () => {
    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = create(<MemoryRouter><ToastProvider><Accounts /></ToastProvider></MemoryRouter>);
      });
      await flushMicrotasks();
      const card = root.root.findAllByProps({ className: 'mobile-card' })
        .find((item) => collectText(item).includes('alpha'))!;
      const hint = { label: '提示' };
      expect(card.findAllByProps(hint)).toHaveLength(0);
      // 移动端仍然是「连通性 + 余额」两项，余额状态独立成徽标。
      const mobileText = collectText(card);
      expect(mobileText).toContain('连通性');
      expect(card.findAllByProps({ 'data-testid': 'mobile-balance-badge-1' })).toHaveLength(1);
      await act(async () => { findButtonByText(card, '详情').props.onClick(); });
      expect(collectText(card.findByProps(hint))).toBe('提示凭证已验证');
    } finally {
      root?.unmount();
    }
  });

  it('keeps manual authorization and a single repair action visible on a collapsed card', async () => {
    apiMock.getAccounts.mockResolvedValue([{
      id: 1, siteId: 1, username: 'alpha', status: 'expired', capabilities: { proxyOnly: false },
      site: { id: 1, name: 'Site A', platform: 'new-api', url: 'https://example.test/api' },
      extraConfig: JSON.stringify({ authRecovery: { state: 'action_required', reason: 'refresh_rejected' } }),
    }]);
    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = create(<MemoryRouter><ToastProvider><Accounts /></ToastProvider></MemoryRouter>);
      });
      await flushMicrotasks();
      const card = root.root.findByProps({ className: 'mobile-card' });
      expect(collectText(card)).toContain('站点拒绝续期');
      expect(card.findByType('a').props.href).toBe('https://example.test');
      // 修复连接是唯一主操作：收起和展开都只出现一次，其余动作收进「更多」。
      const repairButtons = () => card.findAllByType('button').filter((node) => collectText(node).trim() === '修复连接');
      expect(repairButtons()).toHaveLength(1);
      await act(async () => { findButtonByText(card, '详情').props.onClick(); });
      expect(repairButtons()).toHaveLength(1);
      // 展开后其余动作在卡片展开区，不再是重复的修复按钮。
      expect(findButtonByText(card, '模型')).toBeTruthy();
      expect(findButtonByText(card, '删除')).toBeTruthy();
    } finally {
      act(() => root?.unmount());
    }
  });

  it('keeps selections across pages and only toggles the visible page', async () => {
    const site = { id: 1, name: 'Site A', status: 'active', platform: 'new-api' };
    apiMock.getAccounts.mockResolvedValue(
      Array.from({ length: 21 }, (_, index) => ({
        id: index + 1,
        siteId: 1,
        username: index === 20 ? 'omega' : `user${index + 1}`,
        accessToken: 'session-token',
        status: 'active',
        site,
      })),
    );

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

      const firstCheckbox = root.root.find((node) => (
        node.type === 'input'
        && node.props.type === 'checkbox'
        && node.props['aria-label'] === '选择账号 user1'
      ));
      await act(async () => {
        firstCheckbox.props.onChange({ target: { checked: true } });
      });
      await flushMicrotasks();
      expect(collectText(root.root)).toContain('已选 1 项');

      const nextPageButton = root.root.find((node) => (
        node.type === 'button' && node.props['aria-label'] === '下一页'
      ));
      await act(async () => {
        nextPageButton.props.onClick();
      });
      await flushMicrotasks();
      expect(collectText(root.root)).toContain('omega');
      expect(collectText(root.root)).not.toContain('user2');
      // 切页不清空选择集。
      expect(collectText(root.root)).toContain('已选 1 项');

      const secondPageSelectAll = root.root.find((node) => node.props['data-testid'] === 'accounts-mobile-select-all');
      await act(async () => {
        secondPageSelectAll.props.onClick();
      });
      await flushMicrotasks();
      expect(collectText(root.root)).toContain('已选 2 项');

      const prevPageButton = root.root.find((node) => (
        node.type === 'button' && node.props['aria-label'] === '上一页'
      ));
      await act(async () => {
        prevPageButton.props.onClick();
      });
      await flushMicrotasks();
      expect(collectText(root.root)).toContain('user1');

      const firstPageSelectAll = root.root.find((node) => node.props['data-testid'] === 'accounts-mobile-select-all');
      await act(async () => {
        firstPageSelectAll.props.onClick();
      });
      await flushMicrotasks();
      // 全选只作用当前页：20 条 + 上一页保留的 1 条。
      expect(collectText(root.root)).toContain('已选 21 项');

      const clearVisible = root.root.find((node) => node.props['data-testid'] === 'accounts-mobile-select-all');
      await act(async () => {
        clearVisible.props.onClick();
      });
      await flushMicrotasks();
      expect(collectText(root.root)).toContain('已选 1 项');

      const batchButton = root.root.find((node) => node.props['data-testid'] === 'accounts-batch-refresh-balance');
      await act(async () => {
        batchButton.props.onClick();
      });
      await flushMicrotasks();

      expect(apiMock.batchUpdateAccounts).toHaveBeenLastCalledWith({
        ids: [21],
        action: 'refreshBalance',
      });
    } finally {
      root?.unmount();
    }
  });
});