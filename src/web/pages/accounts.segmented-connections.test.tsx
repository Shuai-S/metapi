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
    getAccountTokens: vi.fn(),
    getAccountTokenGroups: vi.fn(),
    getAccountTokenGroupSnapshots: vi.fn(),
    refreshAccountTokenGroupSnapshots: vi.fn(),
  },
}));

vi.mock('../api.js', () => ({
  api: apiMock,
}));

describe('Accounts segmented connections view', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    installAccountsSnapshotCompat(apiMock);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('highlights balances below one in the danger color', async () => {
    apiMock.getAccounts.mockResolvedValue([
      {
        id: 1,
        username: 'low-balance-user',
        balance: 0.42,
        balanceUsed: 0,
        todayReward: 0,
        todaySpend: 0,
        accessToken: 'low-balance-token',
        status: 'active',
        credentialMode: 'session',
        capabilities: { canCheckin: true, canRefreshBalance: true, proxyOnly: false },
        site: { id: 10, name: 'Balance Site', platform: 'new-api', status: 'active', url: 'https://balance.example.com' },
      },
      {
        id: 2,
        username: 'healthy-balance-user',
        balance: 1.42,
        balanceUsed: 0,
        todayReward: 0,
        todaySpend: 0,
        accessToken: 'healthy-balance-token',
        status: 'active',
        credentialMode: 'session',
        capabilities: { canCheckin: true, canRefreshBalance: true, proxyOnly: false },
        site: { id: 10, name: 'Balance Site', platform: 'new-api', status: 'active', url: 'https://balance.example.com' },
      },
    ]);
    apiMock.getSites.mockResolvedValue([
      { id: 10, name: 'Balance Site', platform: 'new-api', status: 'active' },
    ]);
    apiMock.getAccountTokens.mockResolvedValue([]);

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

      const lowBalance = root.root.findAll(
        (node) => node.type === 'div'
          && node.props.style?.fontWeight === 600
          && collectText(node) === '$0.42',
      );
      const healthyBalance = root.root.findAll(
        (node) => node.type === 'div'
          && node.props.style?.fontWeight === 600
          && collectText(node) === '$1.42',
      );

      expect(lowBalance).toHaveLength(1);
      expect(lowBalance[0]?.props.style.color).toBe('var(--color-danger)');
      expect(healthyBalance).toHaveLength(1);
      expect(healthyBalance[0]?.props.style.color).toBe('var(--color-text-primary)');
    } finally {
      root?.unmount();
    }
  });

  it('shows only apikey connections in the apikey segment and labels unnamed ones as API Token 连接', async () => {
    apiMock.getAccounts.mockResolvedValue([
      {
        id: 1,
        username: 'session-user',
        accessToken: 'session-token',
        apiToken: 'sk-session',
        status: 'active',
        credentialMode: 'session',
        capabilities: { canCheckin: true, canRefreshBalance: true, proxyOnly: false },
        site: { id: 10, name: 'Session Site', platform: 'new-api', status: 'active', url: 'https://session.example.com' },
      },
      {
        id: 2,
        username: '',
        accessToken: '',
        apiToken: 'sk-apikey',
        status: 'active',
        credentialMode: 'apikey',
        capabilities: { canCheckin: false, canRefreshBalance: false, proxyOnly: true },
        site: { id: 11, name: 'Key Site', platform: 'new-api', status: 'active', url: 'https://key.example.com' },
      },
    ]);
    apiMock.getSites.mockResolvedValue([
      { id: 10, name: 'Session Site', platform: 'new-api', status: 'active' },
      { id: 11, name: 'Key Site', platform: 'new-api', status: 'active' },
    ]);
    apiMock.getAccountTokens.mockResolvedValue([]);

    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = create(
          <MemoryRouter initialEntries={['/accounts?segment=apikey']}>
            <ToastProvider>
              <Accounts />
            </ToastProvider>
          </MemoryRouter>,
        );
      });
      await flushMicrotasks();

      const rendered = JSON.stringify(root.toJSON());
      expect(rendered).toContain('连接管理');
      expect(rendered).toContain('账号管理');
      expect(rendered).toContain('API Token管理');
      expect(rendered).toContain('账号令牌管理');
      expect(rendered).toContain('用于签到、余额、状态维护');
      expect(rendered).toContain('只有 Base URL + Key 时使用，只负责代理调用');
      expect(rendered).toContain('从账号同步或手动维护，供路由实际调用');
      expect(rendered).toContain('Key Site');
      expect(rendered).not.toContain('仅代理');
      expect(rendered).not.toContain('session-user');

      const segmentButtons = root.root.findAll((node) => {
        if (node.type !== 'button') return false;
        const text = collectText(node);
        return text === '账号管理' || text === 'API Token管理' || text === '账号令牌管理';
      });
      expect(segmentButtons).toHaveLength(3);
      expect(segmentButtons[0]?.props['data-tooltip-side']).toBe('bottom');
      expect(segmentButtons[0]?.props['data-tooltip-align']).toBe('start');
      expect(segmentButtons[1]?.props['data-tooltip-side']).toBe('bottom');
      expect(segmentButtons[1]?.props['data-tooltip-align']).toBe('center');
      expect(segmentButtons[2]?.props['data-tooltip-side']).toBe('bottom');
      expect(segmentButtons[2]?.props['data-tooltip-align']).toBe('end');

      const siteLinks = root.root.findAll(
        (node) => node.type === 'a' && String(node.props.href || '') === 'https://key.example.com',
      );
      expect(siteLinks).toHaveLength(1);
      expect(siteLinks[0]?.props.target).toBe('_blank');
    } finally {
      root?.unmount();
    }
  });

  it('uses existing-site guidance instead of asking to add a site when the segment is empty but sites exist', async () => {
    apiMock.getAccounts.mockResolvedValue([]);
    apiMock.getSites.mockResolvedValue([
      { id: 10, name: 'Session Site', platform: 'new-api', status: 'active' },
    ]);
    apiMock.getAccountTokens.mockResolvedValue([]);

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

      const rendered = JSON.stringify(root.toJSON());
      expect(rendered).toContain('暂无 Session 连接');
      expect(rendered).toContain('请为现有站点添加 Session 连接');
      expect(rendered).not.toContain('请先添加站点');
    } finally {
      root?.unmount();
    }
  });

  it('labels password-created session connections by their add type', async () => {
    apiMock.getAccounts.mockResolvedValue([
      {
        id: 1,
        username: 'token-user',
        accessToken: 'session-token',
        apiToken: 'sk-session',
        status: 'active',
        credentialMode: 'session',
        capabilities: { canCheckin: true, canRefreshBalance: true, proxyOnly: false },
        site: { id: 10, name: 'Session Site', platform: 'new-api', status: 'active', url: 'https://session.example.com' },
      },
      {
        id: 2,
        username: 'password-user',
        accessToken: 'password-session-token',
        apiToken: 'sk-password',
        status: 'active',
        credentialMode: 'session',
        capabilities: { canCheckin: true, canRefreshBalance: true, proxyOnly: false },
        extraConfig: JSON.stringify({
          credentialMode: 'session',
          autoRelogin: { username: 'password-user', passwordCipher: 'cipher' },
        }),
        site: { id: 10, name: 'Session Site', platform: 'new-api', status: 'active', url: 'https://session.example.com' },
      },
    ]);
    apiMock.getSites.mockResolvedValue([
      { id: 10, name: 'Session Site', platform: 'new-api', status: 'active' },
    ]);
    apiMock.getAccountTokens.mockResolvedValue([]);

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

      const rendered = JSON.stringify(root.toJSON());
      expect(rendered).toContain('token-user');
      expect(rendered).toContain('password-user');
      expect(rendered).toContain('Session');
      expect(rendered).toContain('Password');
    } finally {
      root?.unmount();
    }
  });

  it('renders group rows from the persisted snapshot cache in the groups segment', async () => {
    apiMock.getAccounts.mockResolvedValue([
      {
        id: 1,
        username: 'session-user',
        accessToken: 'session-token',
        status: 'active',
        credentialMode: 'session',
        capabilities: { canCheckin: true, canRefreshBalance: true, proxyOnly: false },
        site: { id: 10, name: 'Session Site', platform: 'new-api', status: 'active', url: 'https://session.example.com' },
      },
      {
        id: 2,
        username: 'apikey-user',
        accessToken: '',
        apiToken: 'sk-apikey',
        status: 'active',
        credentialMode: 'apikey',
        capabilities: { canCheckin: false, canRefreshBalance: false, proxyOnly: true },
        site: { id: 11, name: 'Key Site', platform: 'new-api', status: 'active', url: 'https://key.example.com' },
      },
    ]);
    apiMock.getSites.mockResolvedValue([
      { id: 10, name: 'Session Site', platform: 'new-api', status: 'active' },
      { id: 11, name: 'Key Site', platform: 'new-api', status: 'active' },
    ]);
    apiMock.getAccountTokens.mockResolvedValue([
      {
        id: 100,
        accountId: 1,
        tokenGroup: 'local-only',
        tokenGroupDisplayName: 'Local Only',
      },
    ]);
    apiMock.getAccountTokenGroupSnapshots.mockResolvedValue({
      success: true,
      generatedAt: '2026-12-10T12:00:00.000Z',
      ttlMs: 900_000,
      refreshing: false,
      lastRefreshAt: Date.parse('2026-12-10T12:00:00.000Z'),
      snapshots: [
        {
          accountId: 1,
          updatedAt: Date.parse('2026-12-10T12:00:00.000Z'),
          groups: [
            { value: 'default', name: 'Default' },
            { value: 'pro', name: 'Pro', description: 'Pro 专用通道', rateMultiplier: 1.25 },
          ],
        },
      ],
      failures: [],
      staleAccountIds: [],
      eligibleAccountIds: [1],
    });

    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = create(
          <MemoryRouter initialEntries={['/accounts?segment=groups']}>
            <ToastProvider>
              <Accounts />
            </ToastProvider>
          </MemoryRouter>,
        );
      });
      await flushMicrotasks();
      await flushMicrotasks();

      expect(apiMock.getAccountTokenGroupSnapshots).toHaveBeenCalledTimes(1);
      expect(apiMock.getAccountTokenGroupSnapshots).toHaveBeenCalledWith();
      expect(apiMock.getAccountTokenGroups).not.toHaveBeenCalled();
      expect(apiMock.getAccountTokens).not.toHaveBeenCalled();

      const rendered = JSON.stringify(root.toJSON());
      expect(rendered).toContain('分组查询');
      expect(rendered).toContain('session-user');
      expect(rendered).toContain('Session Site');
      expect(rendered).toContain('Default');
      expect(rendered).toContain('Pro');
      expect(rendered).toContain('1.25x');
      expect(rendered).toContain('分组描述');
      expect(rendered).toContain('Pro 专用通道');
      expect(rendered).toContain('服务端定时刷新');
      expect(rendered).toContain('上次刷新');
      expect(rendered).not.toContain('Local Only');
      expect(rendered).not.toContain('apikey-user');
    } finally {
      root?.unmount();
    }
  });

  it('triggers a queued upstream refresh when the refresh button is pressed', async () => {
    apiMock.getAccounts.mockResolvedValue([
      {
        id: 1,
        username: 'session-user',
        accessToken: 'session-token',
        status: 'active',
        credentialMode: 'session',
        capabilities: { canCheckin: true, canRefreshBalance: true, proxyOnly: false },
        site: { id: 10, name: 'Session Site', platform: 'new-api', status: 'active', url: 'https://session.example.com' },
      },
    ]);
    apiMock.getSites.mockResolvedValue([
      { id: 10, name: 'Session Site', platform: 'new-api', status: 'active' },
    ]);
    apiMock.getAccountTokenGroupSnapshots.mockResolvedValue({
      success: true,
      generatedAt: '2026-12-10T12:00:00.000Z',
      ttlMs: 900_000,
      refreshing: false,
      lastRefreshAt: Date.parse('2026-12-10T12:00:00.000Z'),
      snapshots: [],
      failures: [],
      staleAccountIds: [1],
      eligibleAccountIds: [1],
    });
    apiMock.refreshAccountTokenGroupSnapshots.mockResolvedValue({
      success: true,
      queued: true,
      refreshing: true,
    });

    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = create(
          <MemoryRouter initialEntries={['/accounts?segment=groups']}>
            <ToastProvider>
              <Accounts />
            </ToastProvider>
          </MemoryRouter>,
        );
      });
      await flushMicrotasks();
      await flushMicrotasks();
      expect(apiMock.getAccountTokenGroupSnapshots).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(root.toJSON())).toContain('待查询');

      const refreshButton = root.root
        .findAllByType('button')
        .find((node) => collectText(node).includes('刷新上游分组'));
      expect(refreshButton).toBeTruthy();

      await act(async () => {
        refreshButton?.props.onClick();
      });
      await flushMicrotasks();
      await flushMicrotasks();

      expect(apiMock.refreshAccountTokenGroupSnapshots).toHaveBeenCalledTimes(1);
      expect(apiMock.refreshAccountTokenGroupSnapshots).toHaveBeenCalledWith({ wait: true });
      expect(apiMock.getAccountTokenGroupSnapshots).toHaveBeenCalledTimes(2);
    } finally {
      root?.unmount();
    }
  });
});
