import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { act, create } from 'react-test-renderer';
import { flushMicrotasks } from '../test-utils/renderer.js';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { ToastProvider } from '../components/Toast.js';
import { TokensPanel, type TokensEmbeddedToolbar } from './accounts/TokensPanel.js';

const { apiMock, locationState } = vi.hoisted(() => ({
  apiMock: {
    getAccountTokensPage: vi.fn(),
    getAccountTokens: vi.fn(),
    getAccountsSnapshot: vi.fn(),
    getAccounts: vi.fn(),
    getSites: vi.fn(),
    getAccountTokenGroups: vi.fn(),
    batchUpdateAccountTokens: vi.fn(),
    syncAccountTokens: vi.fn(),
    syncAllAccountTokens: vi.fn(),
  },
  locationState: { search: '' },
}));

vi.mock('../api.js', () => ({
  api: apiMock,
}));

vi.mock('../components/useIsMobile.js', () => ({
  useIsMobile: () => false,
}));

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

function LocationProbe() {
  locationState.search = useLocation().search;
  return null;
}

/** 模拟父页 Accounts 的 ListToolbar：只渲染 TokensPanel 上报的工具栏描述。 */
function ToolbarHost() {
  const [toolbar, setToolbar] = useState<TokensEmbeddedToolbar | null>(null);
  return (
    <>
      <TokensPanel onEmbeddedToolbarChange={setToolbar} />
      {toolbar ? (
        <div>
          <span data-testid="toolbar-summary">{toolbar.summary}</span>
          <input
            data-testid={toolbar.search.testId}
            value={toolbar.search.value}
            placeholder={toolbar.search.placeholder}
            onChange={(event) => toolbar.search.onChange(event.target.value)}
          />
          {toolbar.modelSearch ? (
            <input
              data-testid={toolbar.modelSearch.testId}
              value={toolbar.modelSearch.value}
              placeholder={toolbar.modelSearch.placeholder}
              onChange={(event) => toolbar.modelSearch?.onChange(event.target.value)}
            />
          ) : null}
          {toolbar.filters.map((filter) => (
            <select
              key={filter.key}
              data-testid={filter.testId}
              value={filter.value}
              onChange={(event) => filter.onChange(event.target.value)}
            >
              {filter.options.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          ))}
          {(toolbar.more?.items || []).map((item) => (
            <button
              key={item.key}
              type="button"
              data-testid={item.testId}
              disabled={item.disabled}
              onClick={item.onClick}
            >
              {item.label}
            </button>
          ))}
          {toolbar.primary ? (
            <button type="button" data-testid={toolbar.primary.testId} onClick={toolbar.primary.onClick}>
              {toolbar.primary.label}
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function buildRoot(initialEntry: string) {
  return create(
    <ToastProvider>
      <MemoryRouter initialEntries={[initialEntry]}>
        <LocationProbe />
        <ToolbarHost />
      </MemoryRouter>
    </ToastProvider>,
    {
      createNodeMock: (element) => (element.type === 'tr' || element.type === 'div'
        ? { scrollIntoView: () => undefined }
        : {}),
    },
  );
}

function collectText(node: unknown): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectText).join('');
  const candidate = node as { children?: unknown[] };
  return Array.isArray(candidate.children) ? candidate.children.map(collectText).join('') : '';
}

function findByTestId(root: WebTestRenderer, testId: string) {
  return root.root.findAll((node) => node.props?.['data-testid'] === testId);
}

describe('Tokens embedded toolbar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    locationState.search = '';
    apiMock.getAccountsSnapshot.mockResolvedValue({
      accounts: [
        {
          id: 1,
          username: 'alpha',
          accessToken: '{{SECRET_3oeksv3s}}',
          credentialMode: 'session',
          status: 'active',
          site: { id: 1, name: 'Site A', status: 'active' },
        },
      ],
      sites: [{ id: 1, name: 'Site A', status: 'active' }],
      generatedAt: '2026-04-09T00:00:00.000Z',
    });
    apiMock.getAccountTokens.mockResolvedValue([]);
    apiMock.getAccountTokenGroups.mockResolvedValue({ success: true, groups: ['default'] });
    apiMock.syncAccountTokens.mockResolvedValue({ success: true, synced: true, status: 'synced', created: 0, updated: 0 });
    apiMock.syncAllAccountTokens.mockResolvedValue({ success: true, created: 0, updated: 0, results: [] });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('exposes the search, filters, actions and summary instead of its own page header', async () => {
    apiMock.getAccountTokensPage.mockResolvedValue(buildPageResult([11, 12], 25, 1, 20));
    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = buildRoot('/accounts?tab=tokens');
      });
      await flushMicrotasks();

      expect(root.root.findAll((node) => node.props?.className === 'page-header')).toHaveLength(0);
      expect(findByTestId(root, 'tokens-search-input')).toHaveLength(1);
      expect(findByTestId(root, 'tokens-account-filter')).toHaveLength(1);
      expect(findByTestId(root, 'tokens-group-filter')).toHaveLength(1);
      expect(findByTestId(root, 'tokens-enabled-filter')).toHaveLength(1);
      // 排序已经改成点表头：工具栏不再有排序控件。
      expect(findByTestId(root, 'tokens-sort')).toHaveLength(0);
      expect(findByTestId(root, 'tokens-sort-name').length).toBeGreaterThan(0);
      expect(findByTestId(root, 'tokens-sort-updatedAt').length).toBeGreaterThan(0);
      expect(collectText(root.toJSON())).toContain('共 25 个令牌');
      expect(collectText(root.toJSON())).not.toContain('令牌同步与筛选');
    } finally {
      root?.unmount();
    }
  });

  it('ignores the previous query if it resolves after the newest result', async () => {
    let resolvePrevious!: (page: ReturnType<typeof buildPageResult>) => void;
    apiMock.getAccountTokensPage
      .mockReturnValueOnce(new Promise((resolve) => { resolvePrevious = resolve; }))
      .mockResolvedValueOnce(buildPageResult([91], 1, 1, 10));
    let root!: WebTestRenderer;
    try {
      await act(async () => { root = buildRoot('/accounts?tab=tokens&page=3&pageSize=10'); });
      await act(async () => {
        findByTestId(root, 'tokens-search-input')[0].props.onChange({ target: { value: 'latest' } });
      });
      await act(async () => { resolvePrevious(buildPageResult([21], 52, 3, 10)); });
      await flushMicrotasks();

      expect(apiMock.getAccountTokensPage.mock.calls.map(([query]) => query)).toEqual([
        { page: 3, pageSize: 10 },
        { page: 1, pageSize: 10, q: 'latest' },
      ]);
      expect(findByTestId(root, 'token-row-91')).toHaveLength(1);
      expect(findByTestId(root, 'token-row-21')).toHaveLength(0);
      expect(collectText(root.toJSON())).toContain('共 1 个令牌');
      expect(locationState.search).not.toContain('page=');
    } finally {
      root?.unmount();
    }
  });

  it('writes the search keyword to the URL and resets to the first page', async () => {
    apiMock.getAccountTokensPage.mockImplementation(async (query: { page?: number; pageSize?: number }) => (
      buildPageResult([21], 40, query.page ?? 1, query.pageSize ?? 20)
    ));
    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = buildRoot('/accounts?tab=tokens&page=2&pageSize=10');
      });
      await flushMicrotasks();
      expect(apiMock.getAccountTokensPage).toHaveBeenCalledWith({ page: 2, pageSize: 10 });

      await act(async () => {
        findByTestId(root, 'tokens-search-input')[0].props.onChange({ target: { value: 'alpha' } });
      });
      await flushMicrotasks();

      const keywordPages = apiMock.getAccountTokensPage.mock.calls
        .map((call) => call[0] as { q?: string; page?: number })
        .filter((query) => query.q === 'alpha')
        .map((query) => query.page);
      expect(keywordPages).toEqual([1]);
      expect(apiMock.getAccountTokensPage).toHaveBeenLastCalledWith({ page: 1, pageSize: 10, q: 'alpha' });
      expect(locationState.search).toContain('q=alpha');
      expect(locationState.search).not.toContain('page=');
    } finally {
      root?.unmount();
    }
  });

  it('keeps the model keyword in its own input and sends it as model param', async () => {
    apiMock.getAccountTokensPage.mockImplementation(async (query: { page?: number; pageSize?: number }) => (
      buildPageResult([41], 40, query.page ?? 1, query.pageSize ?? 20)
    ));
    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = buildRoot('/accounts?tab=tokens&page=2&pageSize=10');
      });
      await flushMicrotasks();

      const modelInput = findByTestId(root, 'tokens-model-search-input')[0];
      expect(modelInput.props.placeholder).toBe('搜索模型名称');
      expect(findByTestId(root, 'tokens-search-input')[0].props.placeholder).toBe('搜索令牌名称 / 分组 / 账号 / 站点');

      await act(async () => {
        modelInput.props.onChange({ target: { value: 'gpt-4o' } });
      });
      await flushMicrotasks();

      expect(apiMock.getAccountTokensPage).toHaveBeenLastCalledWith({ page: 1, pageSize: 10, model: 'gpt-4o' });
      expect(locationState.search).toContain('model=gpt-4o');
      expect(locationState.search).not.toContain('q=');
      expect(locationState.search).not.toContain('page=');
    } finally {
      root?.unmount();
    }
  });

  it('maps the account, group and status filters plus header sorting to the server query', async () => {
    apiMock.getAccountTokensPage.mockResolvedValue(buildPageResult([31], 1, 1, 20));
    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = buildRoot('/accounts?tab=tokens');
      });
      await flushMicrotasks();

      await act(async () => {
        findByTestId(root, 'tokens-account-filter')[0].props.onChange({ target: { value: '1' } });
      });
      await flushMicrotasks();
      expect(apiMock.getAccountTokensPage).toHaveBeenLastCalledWith({ page: 1, pageSize: 20, accountId: 1 });

      await act(async () => {
        findByTestId(root, 'tokens-enabled-filter')[0].props.onChange({ target: { value: 'disabled' } });
      });
      await flushMicrotasks();
      expect(apiMock.getAccountTokensPage).toHaveBeenLastCalledWith({ page: 1, pageSize: 20, accountId: 1, enabled: false });

      await act(async () => {
        findByTestId(root, 'tokens-group-filter')[0].props.onChange({ target: { value: 'vip' } });
      });
      await flushMicrotasks();
      expect(apiMock.getAccountTokensPage).toHaveBeenLastCalledWith({
        page: 1,
        pageSize: 20,
        accountId: 1,
        enabled: false,
        tokenGroup: 'vip',
      });

      await act(async () => {
        findByTestId(root, 'tokens-sort-name')[0].props.onClick();
      });
      await flushMicrotasks();
      // 名称列首次点击是升序。
      expect(apiMock.getAccountTokensPage).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'name', order: 'asc' }));
      expect(locationState.search).toContain('sort=name');
      expect(locationState.search).toContain('order=asc');

      await act(async () => {
        findByTestId(root, 'tokens-sort-name')[0].props.onClick();
      });
      await flushMicrotasks();
      // 再点一次同一列翻成降序。
      expect(apiMock.getAccountTokensPage).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'name', order: 'desc' }));
      expect(locationState.search).toContain('order=desc');
    } finally {
      root?.unmount();
    }
  });

  it('runs the sync actions from the more menu', async () => {
    apiMock.getAccountTokensPage.mockResolvedValue(buildPageResult([41], 1, 1, 20));
    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = buildRoot('/accounts?tab=tokens');
      });
      await flushMicrotasks();

      const syncAllButton = findByTestId(root, 'tokens-sync-all')[0];
      expect(syncAllButton.props.disabled).toBe(false);
      await act(async () => {
        await syncAllButton.props.onClick();
      });
      await flushMicrotasks();
      expect(apiMock.syncAllAccountTokens).toHaveBeenCalledTimes(1);

      const syncAccountButton = findByTestId(root, 'tokens-sync-account')[0];
      await act(async () => {
        await syncAccountButton.props.onClick();
      });
      await flushMicrotasks();
      expect(apiMock.syncAccountTokens).toHaveBeenCalledWith(1);
    } finally {
      root?.unmount();
    }
  });

  it('toggles the primary action and only shows the info tip inside the add form', async () => {
    apiMock.getAccountTokensPage.mockResolvedValue(buildPageResult([51], 1, 1, 20));
    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = buildRoot('/accounts?tab=tokens');
      });
      await flushMicrotasks();

      expect(collectText(root.toJSON())).not.toContain('新增令牌会调用站点 API 创建新密钥');
      expect(findByTestId(root, 'tokens-primary-action')[0].children).toContain('+ 新增令牌');

      await act(async () => {
        findByTestId(root, 'tokens-primary-action')[0].props.onClick();
      });
      await flushMicrotasks();

      expect(findByTestId(root, 'tokens-primary-action')[0].children).toContain('取消');
      expect(collectText(root.toJSON())).toContain('新增令牌会调用站点 API 创建新密钥');
    } finally {
      root?.unmount();
    }
  });
});
