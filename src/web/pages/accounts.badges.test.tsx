import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, create } from 'react-test-renderer';
import { collectText, flushMicrotasks } from '../test-utils/renderer.js';
import { MemoryRouter } from 'react-router-dom';
import Accounts from './Accounts.js';
import ModernSelect from '../components/ModernSelect.js';
import { formatDateTimeMinuteLocal } from '../domain/checkinLogTime.js';
import { installAccountsSnapshotCompat } from '../test-utils/testApiCompat.js';

const { apiMock, toastMock } = vi.hoisted(() => ({
  apiMock: {
    getAccounts: vi.fn(),
    getAccountsSnapshot: vi.fn(),
    getAccountsPage: vi.fn(),
    loginAccount: vi.fn(),
    verifyToken: vi.fn(),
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
  authState?: string;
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

/** 打开某一行的「更多」菜单：动作收敛后，模型/刷新/签到等都在菜单里。 */
async function openRowMenu(root: WebTestRenderer, accountId: number) {
  const row = root.root.findByProps({ "data-testid": `account-row-${accountId}` });
  const trigger = row.findAllByType("button").find((node) => node.props["aria-haspopup"] === "menu");
  await act(async () => { trigger!.props.onClick(); });
}

function rowMenuAction(root: WebTestRenderer, accountId: number, action: string) {
  const row = root.root.findByProps({ "data-testid": `account-row-${accountId}` });
  return row.findAllByType("button").find((node) => node.props["data-action"] === action);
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

  it('shows manual renewal independently of connectivity and opens rebind only on request', async () => {
    const lastSuccessAt = '2026-11-23T12:30:00.000Z';
    installPageServer([
      connectionAccount(1, {
        site: { ...site, url: 'https://example.test:8443/api/sensitive-path?data=private-query#private-fragment' },
        authRecovery: {
          state: 'action_required', reason: 'verification_required', failures: 2, lastSuccessAt,
          message: 'private-message', nextRetryAt: null,
        },
        extraConfig: JSON.stringify({ authRecovery: { state: 'healthy' }, privateField: 'private-config' }),
      }),
      connectionAccount(2, { extraConfig: '{bad-json' }),
    ]);
    const root = await renderPage();
    try {
      const row = root.root.findByProps({ 'data-testid': 'account-row-1' });
      const text = collectText(row);
      expect(text).toContain('健康');
      expect(text).toContain('需人工授权');
      expect(text).toContain('站点要求人工验证');
      expect(text).toContain('连续失败：2 次');
      expect(text).toContain(`上次续期：${formatDateTimeMinuteLocal(lastSuccessAt)}`);
      expect(text).toContain('下次重试：等待人工授权');
      expect(text).not.toContain('认证正常');
      const link = row.findAllByType('a').find((node) => collectText(node).includes('前往原站授权'));
      expect(link?.props).toMatchObject({ href: 'https://example.test:8443', target: '_blank', rel: 'noopener noreferrer' });
      expect(JSON.stringify(root.toJSON())).not.toMatch(/private-|sensitive-path|session-1|sk-1/);
      expect(root.root.findByProps({ 'data-testid': 'account-row-2' }).findAllByType('details')).toHaveLength(0);
      // 过期/需人工授权的行，主操作是「修复连接」；点击后打开重绑面板。
      const repair = row.findAllByType('button').find((node) => collectText(node) === '修复连接');
      await act(async () => { repair!.props.onClick(); });
      expect(collectText(root.root)).toContain('更换凭据');
      expect(apiMock.loginAccount).not.toHaveBeenCalled();
      expect(apiMock.verifyToken).not.toHaveBeenCalled();
      apiMock.verifyToken.mockResolvedValueOnce({ success: true, tokenType: 'session', apiToken: 'private-api-value' });
      const input = root.root.findByProps({ placeholder: '粘贴新的 Session Token' });
      await act(async () => { input.props.onChange({ target: { value: 'fixture' } }); });
      const verify = root.root.findAllByType('button').find((node) => collectText(node) === '验证 Token');
      await act(async () => { await verify!.props.onClick(); });
      expect(collectText(root.root)).toContain('已识别 API Token');
      expect(JSON.stringify(root.toJSON())).not.toContain('private-');
    } finally {
      act(() => root.unmount());
    }
  });

  it('falls back to extraConfig and rejects unsafe URLs, malformed times and raw reasons', async () => {
    const nextRetryAt = '2026-11-23T12:35:00Z';
    installPageServer([
      connectionAccount(1, {
        extraConfig: JSON.stringify({ authRecovery: { state: 'cooldown', reason: 'network', nextRetryAt } }),
      }),
      connectionAccount(2, { extraConfig: { authRecovery: { state: 'healthy' } } }),
      ...['javascript:alert(1)', 'https://private-user@example.test', '/relative-url'].map((url, i) => (
        connectionAccount(i + 3, {
          site: { ...site, url },
          authRecovery: { state: 'action_required', reason: 'private-reason', lastSuccessAt: 'private-date' },
        })
      )),
    ]);
    const root = await renderPage();
    try {
      const text = collectText(root.root);
      expect(text).toContain('续期冷却中');
      expect(text).toContain('网络连接失败');
      expect(text).toContain(`下次重试：${formatDateTimeMinuteLocal(nextRetryAt)}`);
      expect(text).toContain('认证正常');
      expect(text).toContain('上次续期：暂无记录');
      expect(text).not.toContain('前往原站授权');
      expect(JSON.stringify(root.toJSON())).not.toMatch(/javascript:|private-|relative-url/);
    } finally {
      act(() => root.unmount());
    }
  });

  it('reads authState deep links, restarts pagination on changes and resets the server filter', async () => {
    const calls = installPageServer(Array.from({ length: 21 }, (_, i) => connectionAccount(i + 1)));
    const root = await renderPage('/accounts?page=2&authState=cooldown&health=healthy');
    try {
      expect(calls.at(-1)).toMatchObject({ page: 2, authState: 'cooldown', health: 'healthy' });
      const select = findSelectByOption(root, 'action_required');
      expect(select?.props.value).toBe('cooldown');
      await act(async () => { select!.props.onChange('action_required'); });
      await flushMicrotasks();
      expect(calls.at(-1)).toMatchObject({ page: 1, authState: 'action_required', health: 'healthy' });
      await act(async () => { root.root.findByProps({ 'data-testid': 'accounts-reset' }).props.onClick(); });
      await flushMicrotasks();
      expect(calls.at(-1)?.authState).toBeUndefined();
      expect(calls.at(-1)?.health).toBeUndefined();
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
      await openRowMenu(root, 1);
      const failedDots = root.root.findAllByProps({ 'data-testid': 'model-probe-dot-1' });
      expect(failedDots).toHaveLength(1);
      expect(failedDots[0].props.title).toBe('上游模型列表返回 502');
      // 打开第二行的菜单会关掉第一行，并且正常行不带红点。
      await openRowMenu(root, 2);
      expect(root.root.findAllByProps({ 'data-testid': 'model-probe-dot-1' })).toHaveLength(0);
      expect(root.root.findAllByProps({ 'data-testid': 'model-probe-dot-2' })).toHaveLength(0);
      expect(rowMenuAction(root, 2, 'models')).toBeTruthy();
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
