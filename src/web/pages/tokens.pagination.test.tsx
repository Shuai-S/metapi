import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, create } from 'react-test-renderer';
import { flushMicrotasks } from '../test-utils/renderer.js';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { ToastProvider } from '../components/Toast.js';
import { TokensPanel } from './accounts/TokensPanel.js';

const { apiMock, locationState } = vi.hoisted(() => ({
  apiMock: {
    getAccountTokensPage: vi.fn(),
    getAccountTokens: vi.fn(),
    getAccounts: vi.fn(),
    getAccountsSnapshot: vi.fn(),
    getSites: vi.fn(),
    getAccountTokenGroups: vi.fn(),
    batchUpdateAccountTokens: vi.fn(),
  },
  locationState: { search: '' },
}));

vi.mock('../api.js', () => ({
  api: apiMock,
}));

vi.mock('../components/useIsMobile.js', () => ({
  useIsMobile: () => false,
}));

function LocationProbe() {
  locationState.search = useLocation().search;
  const navigate = useNavigate();
  return <button data-testid="go-back" onClick={() => navigate(-1)}>后退</button>;
}

type PageRow = Record<string, unknown>;

function buildRow(id: number, overrides: PageRow = {}): PageRow {
  return {
    id,
    accountId: 1,
    name: 'token-' + id,
    tokenMasked: 'sk-***' + id,
    valueStatus: 'ready',
    revision: 1,
    tokenGroup: 'default',
    enabled: true,
    isDefault: false,
    updatedAt: '2026-03-21T10:00:00.000Z',
    groupRatio: 1,
    stale: false,
    modelCount: 2,
    modelsPreview: ['gpt-4o', 'claude-3'],
    allowlistInvalid: false,
    account: { id: 1, username: 'alpha', status: 'active' },
    site: { id: 1, name: 'Site A', url: 'https://site-a.example.com', platform: 'new-api' },
    ...overrides,
  };
}

function buildPageResult(ids: number[], total: number, page: number, pageSize: number) {
  return {
    items: ids.map((id) => buildRow(id)),
    total,
    page,
    pageSize,
    hasMore: page * pageSize < total,
  };
}

function buildRoot(initialEntry: string) {
  return create(
    <ToastProvider>
      <MemoryRouter initialEntries={[initialEntry]}>
        <LocationProbe />
        <TokensPanel />
      </MemoryRouter>
    </ToastProvider>,
  );
}

function findPageButton(root: WebTestRenderer, label: string) {
  return root.root.findAll((node) => node.type === 'button' && node.props['aria-label'] === label)[0];
}

describe('Tokens panel pagination', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    locationState.search = '';
    apiMock.getAccountTokensPage.mockReset();
    apiMock.getAccountsSnapshot.mockResolvedValue({ accounts: [], sites: [], generatedAt: '2026-04-09T00:00:00.000Z' });
    apiMock.getAccounts.mockResolvedValue([]);
    apiMock.getSites.mockResolvedValue([]);
    apiMock.getAccountTokenGroups.mockResolvedValue({ success: true, groups: [] });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('requests the first page and renders only the rows returned for that page', async () => {
    apiMock.getAccountTokensPage.mockResolvedValue(buildPageResult([11, 12], 25, 1, 20));
    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = buildRoot('/accounts?tab=tokens');
      });
      await flushMicrotasks();

      expect(apiMock.getAccountTokensPage).toHaveBeenCalledWith({ page: 1, pageSize: 20 });
      expect(apiMock.getAccountTokens).not.toHaveBeenCalled();
      expect(root.root.findAll((node) => node.props['data-testid'] === 'token-row-11')).toHaveLength(1);
      expect(root.root.findAll((node) => node.props['data-testid'] === 'token-row-12')).toHaveLength(1);
      expect(root.root.findAll((node) => node.props['data-testid'] === 'token-row-13')).toHaveLength(0);
      const paginationInfo = root.root.findAll((node) => node.props?.className === 'pagination-info')[0];
      expect(Array.isArray(paginationInfo.children) ? paginationInfo.children.join('') : paginationInfo.children).toBe('共 25 条');
    } finally {
      root?.unmount();
    }
  });

  it('forwards the token list query from the URL to the server', async () => {
    apiMock.getAccountTokensPage.mockResolvedValue(buildPageResult([51], 11, 2, 10));
    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = buildRoot(
          '/accounts?tab=tokens&q=alpha&accountId=2&group=vip&enabled=disabled&sort=name&order=asc&page=2&pageSize=10',
        );
      });
      await flushMicrotasks();

      expect(apiMock.getAccountTokensPage).toHaveBeenCalledWith({
        page: 2,
        pageSize: 10,
        q: 'alpha',
        accountId: 2,
        tokenGroup: 'vip',
        enabled: false,
        sort: 'name',
        order: 'asc',
      });
    } finally {
      root?.unmount();
    }
  });

  it('reads page and pageSize from the URL and writes page changes back', async () => {
    apiMock.getAccountTokensPage.mockImplementation(async (query: { page?: number; pageSize?: number }) => (
      buildPageResult([21, 22], 25, query.page ?? 1, query.pageSize ?? 20)
    ));
    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = buildRoot('/accounts?tab=tokens&page=2&pageSize=10');
      });
      await flushMicrotasks();

      expect(apiMock.getAccountTokensPage).toHaveBeenCalledWith({ page: 2, pageSize: 10 });

      await act(async () => {
        findPageButton(root, '下一页').props.onClick();
      });
      await flushMicrotasks();

      expect(apiMock.getAccountTokensPage).toHaveBeenLastCalledWith({ page: 3, pageSize: 10 });
      expect(locationState.search).toContain('page=3');
      expect(locationState.search).toContain('pageSize=10');
    } finally {
      root?.unmount();
    }
  });

  it('renders the server-confirmed page without waiting for account options or reloading the same page', async () => {
    apiMock.getAccountsSnapshot.mockReturnValueOnce(new Promise(() => {}));
    apiMock.getAccountTokensPage.mockResolvedValue(buildPageResult([21], 25, 2, 20));
    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = buildRoot('/accounts?tab=tokens&page=99');
      });
      await flushMicrotasks();

      expect(apiMock.getAccountTokensPage).toHaveBeenCalledExactlyOnceWith({ page: 99, pageSize: 20 });
      expect(locationState.search).toContain('page=2');
      expect(root.root.findAllByProps({ 'data-testid': 'token-row-21' })).toHaveLength(1);
    } finally {
      root?.unmount();
    }
  });

  it('preserves the deep link until an empty response confirms page one', async () => {
    let resolvePage!: (page: ReturnType<typeof buildPageResult>) => void;
    apiMock.getAccountTokensPage.mockReturnValueOnce(new Promise((resolve) => { resolvePage = resolve; }));
    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = buildRoot('/accounts?tab=tokens&page=7&pageSize=50&q=none');
      });
      expect(locationState.search).toContain('page=7');
      expect(root.root.findAllByProps({ className: 'empty-state' })).toHaveLength(0);

      await act(async () => { resolvePage(buildPageResult([], 0, 1, 50)); });
      await flushMicrotasks();
      expect(apiMock.getAccountTokensPage).toHaveBeenCalledExactlyOnceWith({ page: 7, pageSize: 50, q: 'none' });
      expect(Object.fromEntries(new URLSearchParams(locationState.search))).toEqual({ tab: 'tokens', pageSize: '50', q: 'none' });
      expect(root.root.findAllByProps({ className: 'empty-state' })).toHaveLength(1);
      expect(root.root.findAllByProps({ className: 'pagination-info' })).toHaveLength(0);
    } finally {
      root?.unmount();
    }
  });

  it('retries a failed deep link without treating it as an empty response', async () => {
    apiMock.getAccountTokensPage
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(buildPageResult([21], 25, 3, 10));
    let root!: WebTestRenderer;
    try {
      await act(async () => { root = buildRoot('/accounts?tab=tokens&page=3&pageSize=10'); });
      expect(locationState.search).toContain('page=3');
      expect(JSON.stringify(root.toJSON())).not.toContain('暂无令牌');
      await act(async () => {
        root.root.findByProps({ 'data-testid': 'tokens-retry' }).props.onClick();
      });
      expect(apiMock.getAccountTokensPage).toHaveBeenCalledTimes(2);
      expect(apiMock.getAccountTokensPage).toHaveBeenLastCalledWith({ page: 3, pageSize: 10 });
      expect(root.root.findAllByProps({ 'data-testid': 'token-row-21' })).toHaveLength(1);
    } finally {
      root?.unmount();
    }
  });

  it('restores the previous URL page even when the current filter is empty', async () => {
    apiMock.getAccountTokensPage
      .mockResolvedValueOnce(buildPageResult([], 0, 1, 10))
      .mockResolvedValueOnce(buildPageResult([21], 25, 3, 10));
    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = create(
          <ToastProvider>
            <MemoryRouter initialEntries={['/accounts?tab=tokens&q=before&page=3&pageSize=10', '/accounts?tab=tokens&q=empty&pageSize=10']}>
              <LocationProbe />
              <TokensPanel />
            </MemoryRouter>
          </ToastProvider>,
        );
      });
      await act(async () => { root.root.findByProps({ 'data-testid': 'go-back' }).props.onClick(); });
      expect(apiMock.getAccountTokensPage).toHaveBeenLastCalledWith({ page: 3, pageSize: 10, q: 'before' });
      expect(locationState.search).toContain('page=3');
      expect(apiMock.getAccountsSnapshot).toHaveBeenCalledTimes(1);
    } finally {
      root?.unmount();
    }
  });

  it('shows the stale snapshot hint and the invalid allowlist marker from the server row', async () => {
    apiMock.getAccountTokensPage.mockResolvedValue({
      items: [buildRow(41, { stale: true, groupRatio: null, allowlistInvalid: true, modelCount: 0, modelsPreview: [] })],
      total: 1,
      page: 1,
      pageSize: 20,
      hasMore: false,
    });
    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = buildRoot('/accounts?tab=tokens');
      });
      await flushMicrotasks();

      const rendered = JSON.stringify(root.toJSON());
      expect(rendered).toContain('允许清单无效');
      expect(rendered).toContain('快照待刷新');
    } finally {
      root?.unmount();
    }
  });
});
