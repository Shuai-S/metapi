import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, create } from 'react-test-renderer';
import { collectText, flushMicrotasks } from '../test-utils/renderer.js';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../components/Toast.js';
import PageHeader from '../components/PageHeader.js';
import MobileBatchBar from '../components/MobileBatchBar.js';
import Sites from './Sites.js';

const { apiMock } = vi.hoisted(() => ({
  apiMock: {
    getSites: vi.fn(),
    batchUpdateSites: vi.fn(),
  },
}));

vi.mock('../api.js', () => ({
  api: apiMock,
}));

vi.mock('../components/useIsMobile.js', () => ({
  useIsMobile: () => true,
}));

describe('Sites mobile actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.getSites.mockResolvedValue([
      {
        id: 1,
        name: 'Site A',
        url: 'https://a.example.com',
        apiEndpoints: [{ url: 'https://api.a.example.com', enabled: true }],
        platform: 'new-api',
        status: 'active',
        useSystemProxy: false,
      },
      {
        id: 2,
        name: 'Site B',
        url: 'https://b.example.com',
        platform: 'new-api',
        status: 'active',
        useSystemProxy: false,
      },
    ]);
    apiMock.batchUpdateSites.mockResolvedValue({
      success: true,
      successIds: [1, 2],
      failedItems: [],
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('supports select-all-visible and preserves the primary site url in mobile cards', async () => {
    let root!: WebTestRenderer;
    try {
      await act(async () => {
        root = create(
          <MemoryRouter initialEntries={['/sites']}>
            <ToastProvider>
              <Sites />
            </ToastProvider>
          </MemoryRouter>,
        );
      });
      await flushMicrotasks();

      const header = root.root.findByType(PageHeader);
      expect(header.findAllByType('button').map(collectText))
        .toEqual(expect.arrayContaining(['排序与操作', '全选可见项', '+ 添加站点']));
      const selectAllButton = header.findByProps({ 'data-testid': 'sites-mobile-select-all' });
      await act(async () => {
        selectAllButton.props.onClick();
      });
      await flushMicrotasks();
      expect(collectText(selectAllButton)).toContain('取消全选');

      const clearVisibleButton = root.root.find((node) => node.props['data-testid'] === 'sites-mobile-select-all');
      await act(async () => {
        clearVisibleButton.props.onClick();
      });
      await flushMicrotasks();
      expect(collectText(clearVisibleButton)).toContain('全选可见项');

      const reselectVisibleButton = root.root.find((node) => node.props['data-testid'] === 'sites-mobile-select-all');
      await act(async () => {
        reselectVisibleButton.props.onClick();
      });
      await flushMicrotasks();

      const bar = root.root.findByType(MobileBatchBar);
      expect(bar.findAllByType('button').map(collectText)).toEqual(expect.arrayContaining([
        '批量开启系统代理', '批量关闭系统代理', '批量启用', '批量禁用', '批量删除',
      ]));
      const batchButton = bar.findByProps({ 'data-testid': 'sites-batch-enable-system-proxy' });
      await act(async () => {
        batchButton.props.onClick();
      });
      await flushMicrotasks();

      expect(apiMock.batchUpdateSites).toHaveBeenCalledWith({
        ids: [1, 2],
        action: 'enableSystemProxy',
      });

      const cards = root.root.findAllByProps({ className: 'mobile-card' });
      expect(cards).toHaveLength(2);
      const linkProps = { href: 'https://a.example.com' };
      const card = cards.find((item) => item.findAllByProps(linkProps).length > 0)!;
      expect(card.findByProps(linkProps).props.target).toBe('_blank');
      const details = card.find((node) => node.type === 'button' && collectText(node) === '详情');
      await act(async () => { details.props.onClick(); });
      const endpointField = card.findByProps({ label: 'API 请求地址' });
      expect(collectText(endpointField)).toContain('https://api.a.example.com');
    } finally {
      root?.unmount();
    }
  });
});
