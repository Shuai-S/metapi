import { describe, expect, it, vi } from 'vitest';
import { act, create } from 'react-test-renderer';
import { collectText } from '../test-utils/renderer.js';
import ListToolbar from './accounts/ListToolbar.js';

function renderToolbar(overrides: Record<string, any> = {}) {
  const search = { value: '', onChange: vi.fn(), placeholder: '搜索', testId: 'demo-search', mobileTestId: 'demo-mobile-search' };
  const filters = [
    {
      key: 'health',
      label: '连通性',
      value: 'all',
      options: [{ value: 'all', label: '全部连通性' }, { value: 'healthy', label: '健康' }],
      onChange: vi.fn(),
    },
  ];
  const sort = {
    value: 'balance',
    options: [{ value: 'custom', label: '自定义排序' }, { value: 'balance', label: '余额' }],
    onChange: vi.fn(),
    direction: 'desc' as const,
    onDirectionChange: vi.fn(),
  };
  const onClick = vi.fn();
  const onReset = vi.fn();
  const props = {
    title: '连接管理',
    summary: '共 12 个连接',
    primary: <button type="button">+ 添加连接</button>,
    tabs: <div data-testid="demo-tabs">tabs</div>,
    search,
    filters,
    sort,
    more: { items: [{ key: 'checkin-all', label: '全部签到', onClick }] },
    onReset,
    isDirty: true,
    isMobile: false,
    mobilePanelTitle: '筛选',
    testIdPrefix: 'demo',
    ...overrides,
  };
  let root!: WebTestRenderer;
  act(() => {
    root = create(<ListToolbar {...(props as any)} />);
  });
  return { root, props, onClick, onReset };
}

describe('ListToolbar', () => {
  it('renders one header row with tabs and one query row on desktop', () => {
    const { root } = renderToolbar();
    const headers = root.root.findAll((node) =>
      typeof node.props?.className === 'string' && node.props.className.split(/\s+/).includes('page-header'));
    expect(headers).toHaveLength(1);
    expect(collectText(root.root)).toContain('共 12 个连接');
    expect(root.root.findAll((node) => node.props['data-testid'] === 'demo-search').length).toBeGreaterThan(0);
    expect(root.root.find((node) => node.props['data-testid'] === 'demo-tabs')).toBeTruthy();
    expect(root.root.findAll((node) => node.props['data-testid'] === 'demo-filter-health').length).toBeGreaterThan(0);
    root.unmount();
  });

  it('renders the extra model keyword input next to the main search', () => {
    const onModelChange = vi.fn();
    const { root } = renderToolbar({
      secondarySearch: {
        value: 'gpt',
        onChange: onModelChange,
        placeholder: '搜索模型名称',
        testId: 'demo-model-search',
        mobileTestId: 'demo-mobile-model-search',
      },
    });
    const modelInput = root.root.findAll((node) => node.props['data-testid'] === 'demo-model-search')[0];
    expect(modelInput.props.value).toBe('gpt');
    expect(modelInput.props.placeholder).toBe('搜索模型名称');
    act(() => modelInput.props.onChange({ target: { value: 'claude' } }));
    expect(onModelChange).toHaveBeenCalledWith('claude');
    root.unmount();
  });

  it('drives the sort field and direction controls separately', () => {
    const { root, props } = renderToolbar();
    const asc = root.root.findAll((node) => node.props['data-testid'] === 'demo-sort-asc')[0];
    act(() => asc.props.onClick());
    expect(props.sort.onDirectionChange).toHaveBeenCalledWith('asc');
    expect(collectText(root.root)).toContain('↓');
    root.unmount();
  });

  it('hides the direction buttons for custom ordering', () => {
    const { root } = renderToolbar({
      sort: {
        value: 'custom',
        options: [{ value: 'custom', label: '自定义排序' }],
        onChange: vi.fn(),
        direction: 'asc',
        onDirectionChange: vi.fn(),
      },
    });
    expect(root.root.findAll((node) => node.props['data-testid'] === 'demo-sort-asc')).toHaveLength(0);
    root.unmount();
  });

  it('opens the more menu and runs global actions from it', () => {
    const { root, onClick } = renderToolbar();
    const moreButton = root.root.findAll((node) => node.props['data-testid'] === 'demo-more')[0];
    act(() => moreButton.props.onClick());
    const item = root.root.findAll((node) => node.props['data-testid'] === 'demo-more-checkin-all')[0];
    act(() => item.props.onClick());
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(root.root.findAll((node) => node.props['data-testid'] === 'demo-more-checkin-all')).toHaveLength(0);
    root.unmount();
  });

  it('resets the query only when it is dirty', () => {
    const { root, onReset } = renderToolbar();
    const reset = root.root.findAll((node) => node.props['data-testid'] === 'demo-reset')[0];
    act(() => reset.props.onClick());
    expect(onReset).toHaveBeenCalledTimes(1);
    root.unmount();

    const clean = renderToolbar({ isDirty: false });
    expect(clean.root.root.findAll((node) => node.props['data-testid'] === 'demo-reset')).toHaveLength(0);
    clean.root.unmount();
  });

  it('generates the mobile filter panel from the same descriptors', () => {
    const { root, onReset } = renderToolbar({ isMobile: true });
    expect(root.root.findAll((node) => node.props['data-testid'] === 'demo-search')).toHaveLength(0);
    const trigger = root.root.findAll((node) => node.props['data-testid'] === 'demo-mobile-filter-trigger')[0];
    act(() => trigger.props.onClick());
    const mobileSearch = root.root.findAll((node) => node.props['data-testid'] === 'demo-mobile-search')[0];
    expect(mobileSearch.props.value).toBe('');
    const reset = root.root.findAll((node) => node.props['data-testid'] === 'demo-mobile-reset')[0];
    act(() => reset.props.onClick());
    expect(onReset).toHaveBeenCalledTimes(1);
    root.unmount();
  });
});
