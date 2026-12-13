import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, create } from 'react-test-renderer';
import { collectText, flushMicrotasks } from '../test-utils/renderer.js';
import { MemoryRouter, useLocation } from 'react-router-dom';
import ModernSelect from '../components/ModernSelect.js';
import { ToastProvider } from '../components/Toast.js';
import Models from './Models.js';

const { apiMock } = vi.hoisted(() => ({
  apiMock: {
    getModelsMarketplace: vi.fn(),
  },
}));

vi.mock('../api.js', () => ({
  api: apiMock,
}));

describe('Models mobile layout', () => {
  const originalDocument = globalThis.document;
  const originalMutationObserver = globalThis.MutationObserver;
  const originalWindow = globalThis.window;
  const originalMatchMedia = globalThis.matchMedia;

  beforeEach(() => {
    vi.clearAllMocks();
    globalThis.document = {
      documentElement: {
        getAttribute: () => 'light',
      },
    } as unknown as Document;
    globalThis.MutationObserver = class {
      observe() {}
      disconnect() {}
    } as unknown as typeof MutationObserver;
    const nextWindow = (originalWindow ? { ...originalWindow } : {}) as Window & typeof globalThis;
    nextWindow.innerWidth = 768;
    nextWindow.addEventListener = nextWindow.addEventListener || (() => {});
    nextWindow.removeEventListener = nextWindow.removeEventListener || (() => {});
    nextWindow.matchMedia = (() => ({
      matches: true,
      media: '(max-width: 768px)',
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
    globalThis.window = nextWindow;
    globalThis.matchMedia = nextWindow.matchMedia;
    apiMock.getModelsMarketplace.mockResolvedValue({
      models: [
        {
          name: 'gpt-4o',
          accountCount: 2,
          tokenCount: 3,
          avgLatency: 420,
          successRate: 96,
          description: '旗舰聊天模型',
          tags: ['chat'],
          supportedEndpointTypes: ['openai'],
          pricingSources: [],
          accounts: [
            {
              id: 1,
              site: '站点 A',
              username: 'alice',
              latency: 320,
              balance: 12.5,
              tokens: [{ id: 1, name: 'default', isDefault: true }],
            },
            {
              id: 2,
              site: '站点 B',
              username: 'bob',
              latency: 540,
              balance: 8.4,
              tokens: [{ id: 2, name: 'backup', isDefault: false }],
            },
          ],
        },
      ],
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
    globalThis.document = originalDocument;
    globalThis.MutationObserver = originalMutationObserver;
    globalThis.window = originalWindow;
    globalThis.matchMedia = originalMatchMedia;
  });

  it('keeps a mobile filter entry and hides the table-view toggle on small screens', async () => {
    let root!: WebTestRenderer;

    try {
      await act(async () => {
        root = create(
          <MemoryRouter initialEntries={['/models']}>
            <ToastProvider>
              <Models />
            </ToastProvider>
          </MemoryRouter>,
        );
      });
      await flushMicrotasks();

      expect(collectText(root!.root)).toContain('筛选');
      expect(root!.root.findAll((node) => (
        node.type === 'button'
        && node.props['aria-label'] === '表格视图'
      ))).toHaveLength(0);
    } finally {
      root?.unmount();
    }
  });

  it('paginates filtered cards locally without changing the route or refetching the marketplace', async () => {
    function LocationProbe() {
      return <output>{useLocation().search}</output>;
    }
    const query = '?page=2&pageSize=50&q=gpt';
    apiMock.getModelsMarketplace.mockResolvedValue({
      models: Array.from({ length: 23 }, (_, index) => ({
        name: `gpt-test-${String(index).padStart(2, '0')}`,
        accountCount: 1, tokenCount: 1, avgLatency: 10, successRate: 100,
        tags: [], supportedEndpointTypes: [], pricingSources: [], accounts: [],
      })),
    });
    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = create(
          <MemoryRouter initialEntries={[`/models${query}`]}>
            <LocationProbe />
            <ToastProvider><Models /></ToastProvider>
          </MemoryRouter>,
        );
      });
      const cards = () => root.root.findAllByProps({ className: 'model-card' });
      const next = () => root.root.findByProps({ 'aria-label': '模型列表下一页' });
      expect(cards()).toHaveLength(20);
      await act(async () => { next().props.onClick(); });
      expect(cards()).toHaveLength(3);
      expect(next().props.disabled).toBe(true);
      const select = root.root.findByType(ModernSelect);
      expect(select.props.options.map((option: { value: string }) => option.value)).toEqual(['10', '20', '50']);
      await act(async () => { select.props.onChange('10'); });
      expect(cards()).toHaveLength(10);
      await act(async () => { next().props.onClick(); });
      const input = root.root.findByProps({ placeholder: '搜索模型（支持名称片段）' });
      await act(async () => { input.props.onChange({ target: { value: 'gpt-test' } }); });
      expect(root.root.findByProps({ 'aria-label': '模型列表上一页' }).props.disabled).toBe(true);
      await act(async () => { input.props.onChange({ target: { value: 'test-22' } }); });
      expect(cards()).toHaveLength(1);
      expect(collectText(cards()[0])).toContain('gpt-test-22');
      expect(collectText(root.root.findByType('output'))).toBe(query);
      expect(apiMock.getModelsMarketplace).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => { root?.unmount(); });
    }
  });

  it('renders stacked account detail cards instead of tables when a mobile card expands', async () => {
    let root!: WebTestRenderer;

    try {
      await act(async () => {
        root = create(
          <MemoryRouter initialEntries={['/models']}>
            <ToastProvider>
              <Models />
            </ToastProvider>
          </MemoryRouter>,
        );
      });
      await flushMicrotasks();

      const modelCard = root!.root.find((node) => (
        node.type === 'div'
        && typeof node.props.className === 'string'
        && node.props.className.includes('model-card')
        && typeof node.props.onClick === 'function'
      ));

      await act(async () => {
        modelCard.props.onClick();
      });
      await flushMicrotasks();

      expect(collectText(root!.root)).toContain('账号明细');
      const collapse = modelCard.findByProps({ 'aria-label': '收起' });
      expect(collapse.props['aria-expanded']).toBe(true);
      await act(async () => { collapse.props.onClick(); });
      expect(collectText(root.root)).not.toContain('账号明细');
      await act(async () => { modelCard.findByProps({ 'aria-label': '展开' }).props.onClick(); });
      expect(collectText(root!.root)).toContain('站点 A');
      expect(collectText(root!.root)).toContain('alice');
      expect(root!.root.findAll((node) => node.type === 'table')).toHaveLength(0);
    } finally {
      root?.unmount();
    }
  });
});
