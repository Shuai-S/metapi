import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, create } from 'react-test-renderer';
import { collectText, flushMicrotasks } from '../test-utils/renderer.js';
import GroupModelsModal, { type GroupModelsTarget } from './accounts/GroupModelsModal.js';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { getAccountGroupModelsPage: vi.fn() },
}));

vi.mock('../api.js', () => ({ api: apiMock }));

const target: GroupModelsTarget = {
  accountId: 7,
  accountName: 'alpha',
  groupValue: 'vip',
  groupName: 'VIP 分组',
  rateMultiplier: 0.8,
};

function buildDetail(overrides: Record<string, unknown> = {}) {
  return {
    accountId: 7,
    groupValue: 'vip',
    status: 'ready',
    source: 'pricing',
    fetchedAt: '2026-01-02T00:00:00.000Z',
    errorMessage: null,
    total: 2,
    modelTotal: 2,
    page: 1,
    pageSize: 50,
    hasMore: false,
    models: ['claude-3', 'gpt-4o'],
    ...overrides,
  };
}

async function renderModal() {
  let root!: WebTestRenderer;
  await act(async () => {
    root = create(<GroupModelsModal target={target} onClose={() => undefined} />);
  });
  await act(async () => {
    vi.advanceTimersByTime(1);
  });
  await flushMicrotasks();
  return root;
}

describe('GroupModelsModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    apiMock.getAccountGroupModelsPage.mockResolvedValue(buildDetail());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('lists the persisted models with account, group and ratio badges', async () => {
    const root = await renderModal();
    try {
      expect(apiMock.getAccountGroupModelsPage).toHaveBeenCalledWith(7, 'vip', {
        page: 1,
        pageSize: 50,
        q: undefined,
      });
      const text = collectText(root.root);
      expect(text).toContain('alpha');
      expect(text).toContain('vip');
      expect(text).toContain('0.8x');
      expect(text).toContain('共 2 个模型');
      expect(text).toContain('claude-3');
      expect(text).toContain('gpt-4o');
      expect(collectText(root.root.find((node) => node.props?.['data-testid'] === 'group-models-status'))).toBe('已就绪');
    } finally {
      root.unmount();
    }
  });

  it('searches model names with a debounce and resets to the first page', async () => {
    const root = await renderModal();
    try {
      const search = root.root.find((node) => node.props?.['data-testid'] === 'group-model-search');
      await act(async () => {
        search.props.onChange({ target: { value: 'gpt' } });
      });
      await act(async () => {
        vi.advanceTimersByTime(300);
      });
      await flushMicrotasks();
      expect(apiMock.getAccountGroupModelsPage).toHaveBeenLastCalledWith(7, 'vip', {
        page: 1,
        pageSize: 50,
        q: 'gpt',
      });
    } finally {
      root.unmount();
    }
  });

  it('explains a failed background fetch instead of showing an empty list', async () => {
    apiMock.getAccountGroupModelsPage.mockResolvedValue(buildDetail({
      status: 'failed',
      errorMessage: 'HTTP 401',
      total: 0,
      modelTotal: 0,
      models: [],
    }));
    const root = await renderModal();
    try {
      expect(collectText(root.root)).toContain('拉取失败：HTTP 401');
      expect(collectText(root.root.find((node) => node.props?.['data-testid'] === 'group-models-status'))).toBe('后台拉取失败');
    } finally {
      root.unmount();
    }
  });

  it('shows the pending hint while the background task has not finished', async () => {
    apiMock.getAccountGroupModelsPage.mockResolvedValue(buildDetail({
      status: 'pending',
      total: 0,
      modelTotal: 0,
      models: [],
    }));
    const root = await renderModal();
    try {
      expect(collectText(root.root)).toContain('后台正在拉取该分组的模型');
    } finally {
      root.unmount();
    }
  });

  it('paginates when the group has more models than one page', async () => {
    apiMock.getAccountGroupModelsPage.mockResolvedValue(buildDetail({ total: 120, modelTotal: 120 }));
    const root = await renderModal();
    try {
      const next = root.root.find((node) => node.type === 'button' && node.props['aria-label'] === '下一页');
      await act(async () => {
        next.props.onClick();
      });
      await act(async () => {
        vi.advanceTimersByTime(1);
      });
      await flushMicrotasks();
      expect(apiMock.getAccountGroupModelsPage).toHaveBeenLastCalledWith(7, 'vip', {
        page: 2,
        pageSize: 50,
        q: undefined,
      });
    } finally {
      root.unmount();
    }
  });
});
