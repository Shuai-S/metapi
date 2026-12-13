import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, create } from 'react-test-renderer';
import { collectText, flushMicrotasks } from '../test-utils/renderer.js';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../components/Toast.js';
import { TokensPanel } from './accounts/TokensPanel.js';

const { apiMock } = vi.hoisted(() => ({
  apiMock: {
    getAccountTokensPage: vi.fn(),
    getAccountsSnapshot: vi.fn(async () => ({ accounts: [] })),
    getAccountTokenGroups: vi.fn(),
  },
}));

vi.mock('../api.js', () => ({ api: apiMock }));
vi.mock('../components/useIsMobile.js', () => ({ useIsMobile: () => false }));

function buildRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    accountId: 1,
    name: 'token-1',
    tokenMasked: 'sk-***1',
    valueStatus: 'ready',
    revision: 1,
    tokenGroup: 'default',
    enabled: true,
    isDefault: false,
    updatedAt: '2026-03-21T10:00:00.000Z',
    groupRatio: 1,
    stale: false,
    modelCount: 0,
    modelsPreview: [],
    allowlistInvalid: false,
    account: { id: 1, username: 'alpha', status: 'active' },
    site: { id: 1, name: 'Site A', url: 'https://site-a.example.com', platform: 'sub2api' },
    ...overrides,
  };
}

function pageResult(items: ReturnType<typeof buildRow>[]) {
  return { items, total: items.length, page: 1, pageSize: 20, hasMore: false };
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

function modelButtonText(root: WebTestRenderer): string {
  const button = root.root.findAll((node) => node.type === 'button' && node.props['data-testid'] === 'token-models-1')[0];
  return button ? collectText(button).trim() : '';
}

describe('token model status', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    apiMock.getAccountTokensPage.mockReset();
    apiMock.getAccountsSnapshot.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows a placeholder while the catalog is pending and refills it silently', async () => {
    apiMock.getAccountTokensPage
      .mockResolvedValueOnce(pageResult([buildRow({ modelStatus: 'pending' })]))
      .mockResolvedValueOnce(pageResult([buildRow({ modelStatus: 'ready', modelCount: 3, modelsPreview: ['gpt-4o'] })]));

    let root!: WebTestRenderer;
    await act(async () => { root = buildRoot(); });
    await act(async () => { await flushMicrotasks(); });

    expect(apiMock.getAccountTokensPage).toHaveBeenCalledTimes(1);
    expect(modelButtonText(root)).toBe('…');

    await act(async () => { vi.advanceTimersByTime(2600); });
    await act(async () => { await flushMicrotasks(); });

    expect(apiMock.getAccountTokensPage).toHaveBeenCalledTimes(2);
    expect(modelButtonText(root)).toBe('3 个');
    // 静默补齐不需要重拉账号快照。
    expect(apiMock.getAccountsSnapshot).toHaveBeenCalledTimes(1);
    root.unmount();
  });
});
