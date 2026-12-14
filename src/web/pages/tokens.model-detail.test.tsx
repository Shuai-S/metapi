import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, create } from 'react-test-renderer';
import { collectText, flushMicrotasks } from '../test-utils/renderer.js';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../components/Toast.js';
import { TokensPanel } from './accounts/TokensPanel.js';

const { apiMock } = vi.hoisted(() => ({
  apiMock: {
    getAccountTokensPage: vi.fn(),
    getAccountTokens: vi.fn(),
    getAccounts: vi.fn(),
    getAccountsSnapshot: vi.fn(),
    getSites: vi.fn(),
    getAccountTokenGroups: vi.fn(),
    getAccountTokenModelsPage: vi.fn(),
    batchUpdateAccountTokens: vi.fn(),
  },
}));

vi.mock('../api.js', () => ({ api: apiMock }));

vi.mock('../components/useIsMobile.js', () => ({ useIsMobile: () => false }));

function buildRow(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id, accountId: 1, name: 'token-' + id, tokenMasked: 'sk-***' + id, valueStatus: 'ready', revision: 1,
    tokenGroup: 'vip', enabled: true, isDefault: false, updatedAt: '2026-03-21T10:00:00.000Z',
    groupRatio: 0.8, stale: false, modelCount: 2, modelsPreview: ['gpt-4o', 'claude-3'], allowlistInvalid: false,
    account: { id: 1, username: 'alpha', status: 'active' },
    site: { id: 1, name: 'Site A', url: 'https://site-a.example.com', platform: 'new-api' },
    ...overrides,
  };
}

function buildRoot() {
  return create(
    <ToastProvider>
      <MemoryRouter initialEntries={['/accounts?tab=tokens']}>
        <TokensPanel />
      </MemoryRouter>
    </ToastProvider>,
  );
}

describe('token model detail modal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.getAccountsSnapshot.mockResolvedValue({ accounts: [], sites: [], generatedAt: '2026-04-09T00:00:00.000Z' });
    apiMock.getAccounts.mockResolvedValue([]);
    apiMock.getSites.mockResolvedValue([]);
    apiMock.getAccountTokenGroups.mockResolvedValue({ success: true, groups: [] });
    apiMock.getAccountTokensPage.mockResolvedValue({
      items: [buildRow(7)], total: 1, page: 1, pageSize: 20, hasMore: false,
    });
    apiMock.getAccountTokenModelsPage.mockResolvedValue({
      tokenId: 7, tokenName: 'token-7', tokenGroup: 'vip', groupRatio: 0.8,
      stale: false, allowlistInvalid: false,
      items: ['claude-3', 'gpt-4o'], total: 2, page: 1, pageSize: 20, hasMore: false,
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('renders the model count and opens the detail modal on click without opening the editor', async () => {
    let root!: WebTestRenderer;
    try {
      await act(async () => { root = buildRoot(); });
      await flushMicrotasks();

      const button = root.root.findAll((node) => node.type === 'button' && node.props['data-testid'] === 'token-models-7')[0];
      expect(button).toBeTruthy();
      expect(String(button.children.join(''))).toContain('2');

      await act(async () => { button.props.onClick({ stopPropagation: () => {} }); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
      await flushMicrotasks();

      expect(apiMock.getAccountTokenModelsPage).toHaveBeenCalledWith(7, { q: undefined, page: 1, pageSize: 20 });
      expect(root.root.findAll((node) => node.props?.['data-testid'] === 'token-model-search')).toHaveLength(1);
      const text = JSON.stringify(root.toJSON());
      expect(text).toContain('claude-3');
      expect(text).toContain('gpt-4o');
      expect(text).toContain('模型详情 · token-7');
      expect(root.root.findAll((node) => node.props?.className === 'pagination-info' && String(node.children?.join?.('')) === '共 2 条').length).toBeGreaterThanOrEqual(1);
      // 点击模型数不应打开令牌编辑弹窗。
      expect(root.root.findAll((node) => node.type === 'button' && String(node.children?.join?.('')).includes('保存修改'))).toHaveLength(0);
    } finally {
      root?.unmount();
    }
  });

  it('debounces the search box and resets to the first page', async () => {
    vi.useFakeTimers();
    let root!: WebTestRenderer;
    try {
      await act(async () => { root = buildRoot(); });
      await flushMicrotasks();
      const button = root.root.findAll((node) => node.type === 'button' && node.props['data-testid'] === 'token-models-7')[0];
      await act(async () => { button.props.onClick({ stopPropagation: () => {} }); });
      await act(async () => { vi.advanceTimersByTime(0); });
      await flushMicrotasks();
      apiMock.getAccountTokenModelsPage.mockClear();

      const input = root.root.findAll((node) => node.props?.['data-testid'] === 'token-model-search')[0];
      await act(async () => { input.props.onChange({ target: { value: 'gpt' } }); });
      await act(async () => { vi.advanceTimersByTime(100); });
      expect(apiMock.getAccountTokenModelsPage).not.toHaveBeenCalled();
      await act(async () => { vi.advanceTimersByTime(200); });
      await flushMicrotasks();
      expect(apiMock.getAccountTokenModelsPage).toHaveBeenCalledWith(7, { q: 'gpt', page: 1, pageSize: 20 });
    } finally {
      vi.useRealTimers();
      root?.unmount();
    }
  });

  it('keeps the last successful model count for a stale catalog but flags it and explains the failure', async () => {
    apiMock.getAccountTokensPage.mockResolvedValue({
      items: [buildRow(7, {
        modelStatus: 'stale',
        modelCount: 2,
        modelErrorMessage: '上游模型目录请求超时',
      })],
      total: 1, page: 1, pageSize: 20, hasMore: false,
    });
    apiMock.getAccountTokenModelsPage.mockResolvedValue({
      tokenId: 7, tokenName: 'token-7', tokenGroup: 'vip', groupRatio: 0.8,
      stale: false, allowlistInvalid: false,
      modelStatus: 'stale', modelErrorMessage: '上游模型目录请求超时',
      modelFetchedAt: '2026-12-13T10:00:00.000Z',
      items: ['claude-3', 'gpt-4o'], total: 2, page: 1, pageSize: 20, hasMore: false,
    });

    let root!: WebTestRenderer;
    try {
      await act(async () => { root = buildRoot(); });
      await flushMicrotasks();

      const button = root.root.findAll((node) => node.type === 'button' && node.props['data-testid'] === 'token-models-7')[0];
      expect(collectText(button)).toContain('2 个');
      expect(collectText(button)).toContain('⚠');
      expect(button.props.title).toBe('上次成功结果，本次刷新失败：上游模型目录请求超时');

      await act(async () => { button.props.onClick({ stopPropagation: () => {} }); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
      await flushMicrotasks();

      const notice = root.root.findAll((node) => node.props?.['data-testid'] === 'token-model-stale-notice')[0];
      expect(notice).toBeTruthy();
      expect(collectText(notice)).toContain('以下为上次成功结果，本次刷新失败：上游模型目录请求超时');
      expect(JSON.stringify(root.toJSON())).toContain('claude-3');
    } finally {
      root?.unmount();
    }
  });

  it('shows 0 models and the upstream failure reason when the catalog is unavailable', async () => {
    apiMock.getAccountTokensPage.mockResolvedValue({
      items: [buildRow(7, {
        modelStatus: 'unavailable',
        modelCount: 0,
        modelErrorMessage: '上游返回 HTTP 500',
      })],
      total: 1, page: 1, pageSize: 20, hasMore: false,
    });
    apiMock.getAccountTokenModelsPage.mockResolvedValue({
      tokenId: 7, tokenName: 'token-7', tokenGroup: 'vip', groupRatio: 0.8,
      stale: false, allowlistInvalid: false,
      modelStatus: 'unavailable', modelErrorMessage: '上游返回 HTTP 500',
      modelFetchedAt: null, items: [], total: 0, page: 1, pageSize: 20, hasMore: false,
    });

    let root!: WebTestRenderer;
    try {
      await act(async () => { root = buildRoot(); });
      await flushMicrotasks();

      const button = root.root.findAll((node) => node.type === 'button' && node.props['data-testid'] === 'token-models-7')[0];
      expect(collectText(button).trim()).toBe('0 个');
      expect(button.props.title).toBe('上游未返回模型：上游返回 HTTP 500');

      await act(async () => { button.props.onClick({ stopPropagation: () => {} }); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
      await flushMicrotasks();

      const text = JSON.stringify(root.toJSON());
      expect(text).toContain('上游未返回模型：上游返回 HTTP 500');
      expect(text).not.toContain('该令牌当前没有可用模型');
      expect(root.root.findAll((node) => node.props?.['data-testid'] === 'token-model-stale-notice')).toHaveLength(0);
    } finally {
      root?.unmount();
    }
  });
});
