import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, create } from 'react-test-renderer';
import type { ReactTestInstance } from 'react-test-renderer';
import { collectText, flushMicrotasks } from './test-utils/renderer.js';
import { MemoryRouter } from 'react-router-dom';
import App from './App.js';

import { api } from './api.js';
import { persistAuthSession } from './authSession.js';

vi.mock('react-dom', async () => {
  const actual = await vi.importActual<typeof import('react-dom')>('react-dom');
  return {
    ...actual,
    createPortal: (node: unknown) => node,
  };
});

vi.mock('./components/SearchModal.js', () => ({ default: () => null }));
vi.mock('./components/NotificationPanel.js', () => ({ default: () => null }));
vi.mock('./components/TooltipLayer.js', () => ({ default: () => null }));

vi.mock('./components/useAnimatedVisibility.js', () => ({
  useAnimatedVisibility: (open: boolean) => ({ shouldRender: open, isVisible: open }),
}));

vi.mock('./i18n.js', () => ({
  I18nProvider: ({ children }: { children: ReactNode }) => children,
  useI18n: () => ({
    language: 'zh',
    toggleLanguage: vi.fn(),
    t: (text: string) => text,
  }),
}));

vi.mock('./pages/Dashboard.js', () => ({ default: () => <main>仪表盘页面</main> }));
vi.mock('./pages/Accounts.js', () => ({ default: () => <main>连接管理页面</main> }));
vi.mock('./pages/OAuthManagement.js', () => ({ default: () => <main>OAuth 页面</main> }));

function createLocalStorage() {
  const store = new Map<string, string>([
    ['metapi.theme.mode', 'light'],
    ['metapi.firstUseDocReminder', '1'],
  ]);
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, String(value)); },
    removeItem: (key: string) => { store.delete(key); },
  };
}

function setupRuntime(width: number) {
  const matchMedia = (query: string) => ({
    matches: query.includes('prefers-color-scheme') ? false : width <= 768,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
    onchange: null,
  });
  const documentElementAttributes = new Map<string, string>();
  const documentElement = {
    setAttribute: (name: string, value: string) => { documentElementAttributes.set(name, value); },
    getAttribute: (name: string) => documentElementAttributes.get(name) ?? null,
  };
  vi.stubGlobal('localStorage', createLocalStorage());
  persistAuthSession(undefined, 'admin-a');
  vi.stubGlobal('window', {
    innerWidth: width,
    matchMedia,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal('document', {
    body: { style: {} },
    documentElement,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
}

describe('连接管理侧栏子菜单', () => {
  let renderer: WebTestRenderer | undefined;

  async function renderApp(width: number, path: string) {
    setupRuntime(width);
    await act(async () => {
      renderer = create(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
    });
    await flushMicrotasks(3);
    return renderer!.root;
  }

  const subItems = (container: ReactTestInstance) => container.findAll((node: ReactTestInstance) => (
    node.type === 'a' && String(node.props.className || '').split(/\s+/).includes('sidebar-sub-item')
  ));

  const activeLabels = (container: ReactTestInstance) => subItems(container)
    .filter((node) => node.props['aria-current'] === 'page')
    .map((node) => collectText(node));

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.spyOn(api, 'getEvents').mockResolvedValue([]);
  });

  afterEach(async () => {
    await act(async () => { renderer?.unmount(); });
    renderer = undefined;
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('把连接管理的三块内容作为侧栏子菜单呈现', async () => {
    const root = await renderApp(1024, '/accounts');
    const links = subItems(root.findByType('aside'));
    expect(links.map((node) => node.props.href)).toEqual([
      '/accounts',
      '/accounts?tab=tokens',
      '/accounts?tab=groups',
    ]);
    expect(links.map((node) => collectText(node))).toEqual(['连接', '账号令牌管理', '分组查询']);
    expect(activeLabels(root.findByType('aside'))).toEqual(['连接']);
    await vi.waitFor(() => expect(collectText(root)).toContain('连接管理页面'));
  });

  it('按 ?tab= 深链高亮对应子菜单', async () => {
    const root = await renderApp(1024, '/accounts?tab=groups');
    const sidebar = root.findByType('aside');
    expect(activeLabels(sidebar)).toEqual(['分组查询']);
    expect(subItems(sidebar).map((node) => String(node.props.className))).toEqual([
      'sidebar-sub-item',
      'sidebar-sub-item',
      'sidebar-sub-item active',
    ]);
  });

  it('离开连接管理后收起子菜单', async () => {
    const root = await renderApp(1024, '/oauth');
    expect(subItems(root.findByType('aside'))).toHaveLength(0);
    await vi.waitFor(() => expect(collectText(root)).toContain('OAuth 页面'));
  });

  it('收起侧栏时隐藏子菜单', async () => {
    const root = await renderApp(1024, '/accounts');
    const sidebar = root.findByType('aside');
    expect(subItems(sidebar)).toHaveLength(3);
    await act(async () => { sidebar.findByProps({ className: 'sidebar-collapse-btn' }).props.onClick(); });
    expect(subItems(sidebar)).toHaveLength(0);
  });

  it('子菜单命中时父项降级为文字强调', async () => {
    const root = await renderApp(1024, '/accounts?tab=groups');
    const parents = root.findByType('aside').findAll((node: ReactTestInstance) => (
      node.type === 'a' && String(node.props.className || '').split(/\s+/).includes('active')
        && String(node.props.className || '').split(/\s+/).includes('sidebar-item')
    ));
    expect(parents.map((node) => String(node.props.className))).toEqual(['sidebar-item active has-active-child']);
  });

  it('移动端抽屉里常显子菜单，点击后关闭抽屉', async () => {
    const root = await renderApp(768, '/accounts?tab=tokens');
    await act(async () => { root.findByProps({ 'aria-label': '打开导航' }).props.onClick(); });
    const drawer = root.findByProps({ className: 'mobile-nav' });
    const items = drawer.findAll((node: ReactTestInstance) => (
      node.type === 'a' && String(node.props.className || '').split(/\s+/).includes('mobile-nav-sub-item')
    ));
    expect(items.map((node) => collectText(node))).toEqual(['连接', '账号令牌管理', '分组查询']);
    expect(items.map((node) => node.props['aria-current'])).toEqual([undefined, 'page', undefined]);

    await act(async () => { items[2]!.props.onClick({ defaultPrevented: false, preventDefault: () => {} }); });
    await act(async () => { vi.advanceTimersByTime(300); });
    expect(collectText(root)).not.toContain('导航菜单');
  });
});
