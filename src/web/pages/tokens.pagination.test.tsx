import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, create } from 'react-test-renderer';
import { flushMicrotasks } from '../test-utils/renderer.js';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { ToastProvider } from '../components/Toast.js';
import { TokensPanel } from './Tokens.js';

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
  return null;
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

function buildRoot(initialEntry: string, props: Record<string, unknown> = {}) {
  return create(
    <ToastProvider>
      <MemoryRouter initialEntries={[initialEntry]}>
        <LocationProbe />
        <TokensPanel {...props} />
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
    apiMock.getAccountTokensPage.mockResolvedValue(buildPageResult([51], 1, 2, 10));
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


  it('clamps a deep-linked out-of-range page to the last page and refetches it', async () => {
    apiMock.getAccountTokensPage.mockImplementation(async (query: { page?: number; pageSize?: number }) => {
      const pageSize = query.pageSize ?? 20;
      const requested = query.page ?? 1;
      const lastPage = Math.ceil(25 / pageSize);
      const page = Math.min(requested, lastPage);
      return buildPageResult([(page - 1) * pageSize + 1], 25, page, pageSize);
    });
    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = buildRoot('/accounts?tab=tokens&page=99&pageSize=20');
      });
      await flushMicrotasks();

      expect(apiMock.getAccountTokensPage).toHaveBeenLastCalledWith({ page: 2, pageSize: 20 });
      expect(locationState.search).toContain('page=2');
    } finally {
      root?.unmount();
    }
  });

 it('reads and writes pagination in the URL when the panel is embedded', async () => {
   apiMock.getAccountTokensPage.mockImplementation(async (query: { page?: number; pageSize?: number }) => (
     buildPageResult([31], 40, query.page ?? 1, query.pageSize ?? 20)
   ));
   let root!: WebTestRenderer;
   try {
     await act(async () => {
       root = buildRoot('/accounts?tab=tokens&page=2&pageSize=10', { embedded: true });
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
