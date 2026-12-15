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
    getAccountTokenGroupPage: vi.fn(),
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

      // 余额金额与余额状态徽标同处一行，金额自身是 span。
      const lowBalance = root.root.findAll(
        (node) => node.type === 'span'
          && node.props.style?.fontWeight === 600
          && collectText(node) === '$0.42',
      );
      const healthyBalance = root.root.findAll(
        (node) => node.type === 'span'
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

  it('shows session and apikey connections together with API Key badge and unsupported balance', async () => {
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
          <MemoryRouter initialEntries={['/accounts']}>
            <ToastProvider>
              <Accounts />
            </ToastProvider>
          </MemoryRouter>,
        );
      });
      await flushMicrotasks();

      const rendered = JSON.stringify(root.toJSON());
      expect(rendered).toContain('账号连接管理');
      // 页内切换条是纯链接；旧的行内页签按钮不再渲染。
      expect(root.root.findAll((node) => node.props['data-testid'] === 'accounts-tabs')).toHaveLength(0);
      expect(rendered).not.toContain('账号令牌管理');
      expect(rendered).not.toContain('服务端定时刷新');
      // 纯链接切换条：三条路径都指向真实路由，当前段高亮由 pathname 决定。
      const tabLinks = root.root.findAll(
        (node) => node.type === 'a' && typeof node.props.className === 'string'
          && node.props.className.split(' ').includes('tab'),
      );
      expect(tabLinks.map((node) => node.props.href)).toEqual(['/accounts', '/accounts/tokens', '/accounts/groups']);
      expect(tabLinks[0]?.props.className).toBe('tab active');
      // 连接段不再按 credentialMode 互斥：会话连接与仅 API Key 连接同屏。
      expect(rendered).toContain('session-user');
      expect(rendered).toContain('Key Site');
      expect(rendered).toContain('API Key');
      expect(rendered).toContain('不支持');
      expect(rendered).not.toContain('账号管理');

      const siteLinks = root.root.findAll(
        (node) => node.type === 'a' && String(node.props.href || '') === 'https://key.example.com',
      );
      expect(siteLinks).toHaveLength(1);
      expect(siteLinks[0]?.props.target).toBe('_blank');

      // apikey 行的签到开关置灰（disabled）。
      const apikeyRow = root.root.findByProps({ 'data-testid': 'account-row-2' });
      const disabledCheckin = apikeyRow.findAll((node) => (
        node.type === 'button'
        && node.props.disabled === true
        && collectText(node) === '不支持'
      ));
      expect(disabledCheckin).toHaveLength(1);
    } finally {
      root?.unmount();
    }
  });

  it('renders each section from its own path and offers plain-link switches', async () => {
    apiMock.getAccounts.mockResolvedValue([
      {
        id: 1,
        username: 'tab-switch-user',
        accessToken: 'token-1',
        status: 'active',
        credentialMode: 'session',
        capabilities: { canCheckin: true, canRefreshBalance: true, proxyOnly: false },
        site: { id: 10, name: 'Tab Site', platform: 'new-api', status: 'active', url: 'https://tab.example.com' },
      },
    ]);
    apiMock.getSites.mockResolvedValue([
      { id: 10, name: 'Tab Site', platform: 'new-api', status: 'active' },
    ]);
    apiMock.getAccountTokens.mockResolvedValue([]);
    apiMock.getAccountTokenGroupPage.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
      hasMore: false,
      stats: {
        eligibleAccountCount: 1,
        groupRowCount: 0,
        pendingAccountCount: 0,
        failedAccountCount: 0,
        lastRefreshAt: '2026-12-10T12:00:00.000Z',
      },
    });

    const renderAt = async (entry: string) => {
      let root!: WebTestRenderer;
      await act(async () => {
        root = create(
          <MemoryRouter initialEntries={[entry]}>
            <ToastProvider>
              <Accounts />
            </ToastProvider>
          </MemoryRouter>,
        );
      });
      await flushMicrotasks();
      await flushMicrotasks();
      return root;
    };

    let connectionView: WebTestRenderer | undefined;
    let groups: WebTestRenderer | undefined;
    let tokens: WebTestRenderer | undefined;
    try {
      connectionView = await renderAt('/accounts');
      expect(JSON.stringify(connectionView.toJSON())).toContain('连接管理');
      expect(apiMock.getAccountTokenGroupPage).not.toHaveBeenCalled();
      connectionView.unmount();
      connectionView = undefined;

      groups = await renderAt('/accounts/groups');
      expect(apiMock.getAccountTokenGroupPage).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(groups.toJSON())).toContain('服务端定时刷新');
      groups.unmount();
      groups = undefined;

      // 令牌分区由 /accounts/tokens 直接进入，切换条只做链接。
      tokens = await renderAt('/accounts/tokens');
      expect(apiMock.getAccountTokens).toHaveBeenCalled();
      expect(JSON.stringify(tokens.toJSON())).not.toContain('服务端定时刷新');
    } finally {
      connectionView?.unmount();
      groups?.unmount();
      tokens?.unmount();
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
      expect(rendered).toContain('暂无连接');
      expect(rendered).toContain('请为现有站点添加连接（会话登录或仅 API Key）');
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
    // 分组页已改成服务端分页：一行 = 账号 × 分组，倍率来自该账号所在站点。
    apiMock.getAccountTokenGroupPage.mockResolvedValue({
      items: [
        {
          accountId: 1,
          accountName: 'session-user',
          siteId: 10,
          siteName: 'Session Site',
          platform: 'new-api',
          group: 'default',
          groupName: 'Default',
          description: null,
          rateMultiplier: null,
          status: 'ready',
          statusMessage: null,
          updatedAt: '2026-12-10T12:00:00.000Z',
        },
        {
          accountId: 1,
          accountName: 'session-user',
          siteId: 10,
          siteName: 'Session Site',
          platform: 'new-api',
          group: 'pro',
          groupName: 'Pro',
          description: 'Pro 专用通道',
          rateMultiplier: 1.25,
          status: 'ready',
          statusMessage: null,
          updatedAt: '2026-12-10T12:00:00.000Z',
        },
      ],
      total: 2,
      page: 1,
      pageSize: 20,
      hasMore: false,
      stats: {
        eligibleAccountCount: 1,
        groupRowCount: 2,
        pendingAccountCount: 0,
        failedAccountCount: 0,
        lastRefreshAt: '2026-12-10T12:00:00.000Z',
      },
    });

    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = create(
          <MemoryRouter initialEntries={['/accounts/groups']}>
            <ToastProvider>
              <Accounts />
            </ToastProvider>
          </MemoryRouter>,
        );
      });
      await flushMicrotasks();
      await flushMicrotasks();

      expect(apiMock.getAccountTokenGroupPage).toHaveBeenCalledTimes(1);
      expect(apiMock.getAccountTokenGroupPage).toHaveBeenCalledWith(
        expect.objectContaining({ page: 1, pageSize: 20 }),
      );
      expect(apiMock.getAccountTokenGroups).not.toHaveBeenCalled();
      expect(apiMock.getAccountTokens).not.toHaveBeenCalled();

      const rendered = JSON.stringify(root.toJSON());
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
    apiMock.getAccountTokenGroupPage.mockResolvedValue({
      items: [
        {
          accountId: 1,
          accountName: 'session-user',
          siteId: 10,
          siteName: 'Session Site',
          platform: 'new-api',
          group: '',
          groupName: '',
          description: null,
          rateMultiplier: null,
          status: 'missing',
          statusMessage: null,
          updatedAt: null,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
      hasMore: false,
      stats: {
        eligibleAccountCount: 1,
        groupRowCount: 0,
        pendingAccountCount: 1,
        failedAccountCount: 0,
        lastRefreshAt: null,
      },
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
          <MemoryRouter initialEntries={['/accounts/groups']}>
            <ToastProvider>
              <Accounts />
            </ToastProvider>
          </MemoryRouter>,
        );
      });
      await flushMicrotasks();
      await flushMicrotasks();
      expect(apiMock.getAccountTokenGroupPage).toHaveBeenCalledTimes(1);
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
      expect(apiMock.getAccountTokenGroupPage).toHaveBeenCalledTimes(2);
    } finally {
      root?.unmount();
    }
  });
});
