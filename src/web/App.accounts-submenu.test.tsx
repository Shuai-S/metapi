import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, create } from 'react-test-renderer';
import type { ReactTestInstance } from 'react-test-renderer';
import { collectText, flushMicrotasks } from './test-utils/renderer.js';
import { MemoryRouter } from 'react-router-dom';
import App, { SIDEBAR_GROUPS, isSidebarChildActive, resolveSidebarChildren } from './App.js';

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
vi.mock('./pages/Sites.js', () => ({ default: () => <main>上游站点页面</main> }));
vi.mock('./pages/CustomerBalances.js', () => ({ default: () => <main>客户余额页面</main> }));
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

const CONNECT_CHILDREN: Array<{ href: string; label: string }> = [
  { href: '/accounts', label: '账号连接管理' },
  { href: '/accounts/tokens', label: '上游令牌管理' },
  { href: '/accounts/groups', label: '上游分组查询' },
  { href: '/sites', label: '上游站点管理' },
];

const OWN_SITE_CHILDREN: Array<{ href: string; label: string }> = [
  { href: '/own-sites', label: '自营站点' },
  { href: '/own-sites/resources', label: '本站资源' },
  { href: '/own-sites/balances', label: '客户余额' },
];

const hasClass = (node: ReactTestInstance, name: string) => (
  String(node.props.className || '').split(/\s+/).includes(name)
);

const consoleGroupItems = () => {
  const group = SIDEBAR_GROUPS.find((entry) => entry.label === '控制台');
  if (!group) throw new Error('缺少控制台分组');
  return group.items;
};

describe('侧栏单一真源', () => {
  it('连接域与自营域的子项都从 SIDEBAR_GROUPS 派生', () => {
    const connectParent = consoleGroupItems().find((item) => item.label === '上游连接管理');
    expect(connectParent?.to).toBe('/accounts');
    expect(connectParent?.children?.map((child) => [child.to, child.label])).toEqual(
      CONNECT_CHILDREN.map((child) => [child.href, child.label]),
    );

    const ownSiteParent = consoleGroupItems().find((item) => item.label === '站点管理');
    expect(ownSiteParent?.to).toBe('/own-sites');
    expect(ownSiteParent?.children?.map((child) => [child.to, child.label])).toEqual(
      OWN_SITE_CHILDREN.map((child) => [child.href, child.label]),
    );
  });

  it('控制台顶层不再有 /sites 与 /customer-balances 独立项', () => {
    const topLevelPaths = consoleGroupItems().map((item) => item.to);
    expect(topLevelPaths).not.toContain('/sites');
    expect(topLevelPaths).not.toContain('/customer-balances');
    expect(topLevelPaths).toContain('/site-announcements');
    expect(consoleGroupItems().map((item) => item.label)).toContain('站点公告');
  });

  it('叶子项高亮只做路径精确匹配', () => {
    expect(isSidebarChildActive({ to: '/accounts', label: '账号连接管理' }, '/accounts')).toBe(true);
    expect(isSidebarChildActive({ to: '/accounts', label: '账号连接管理' }, '/accounts/tokens')).toBe(false);
    expect(isSidebarChildActive({ to: '/accounts/tokens', label: '上游令牌管理' }, '/accounts/tokens')).toBe(true);
    expect(isSidebarChildActive({ to: '/sites', label: '上游站点管理' }, '/accounts')).toBe(false);
  });

  it('resolveSidebarChildren 按路径域返回子项', () => {
    expect(resolveSidebarChildren('/accounts')?.map((child) => child.to)).toEqual(
      CONNECT_CHILDREN.map((child) => child.href),
    );
    expect(resolveSidebarChildren('/accounts/tokens')?.map((child) => child.to)).toEqual(
      CONNECT_CHILDREN.map((child) => child.href),
    );
    expect(resolveSidebarChildren('/accounts/groups')?.map((child) => child.to)).toEqual(
      CONNECT_CHILDREN.map((child) => child.href),
    );
    expect(resolveSidebarChildren('/sites')?.map((child) => child.to)).toEqual(
      CONNECT_CHILDREN.map((child) => child.href),
    );
    expect(resolveSidebarChildren('/own-sites')?.map((child) => child.to)).toEqual(
      OWN_SITE_CHILDREN.map((child) => child.href),
    );
    expect(resolveSidebarChildren('/own-sites/resources')?.map((child) => child.to)).toEqual(
      OWN_SITE_CHILDREN.map((child) => child.href),
    );
    expect(resolveSidebarChildren('/own-sites/balances')?.map((child) => child.to)).toEqual(
      OWN_SITE_CHILDREN.map((child) => child.href),
    );
    expect(resolveSidebarChildren('/oauth')).toBeUndefined();
    expect(resolveSidebarChildren('/')).toBeUndefined();
  });
});

describe('上游连接管理侧栏子菜单', () => {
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
    node.type === 'a' && hasClass(node, 'sidebar-sub-item')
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

  it('把连接管理的四块内容作为侧栏子菜单呈现', async () => {
    const root = await renderApp(1024, '/accounts');
    const links = subItems(root.findByType('aside'));
    expect(links.map((node) => node.props.href)).toEqual(CONNECT_CHILDREN.map((child) => child.href));
    expect(links.map((node) => collectText(node))).toEqual(CONNECT_CHILDREN.map((child) => child.label));
    expect(activeLabels(root.findByType('aside'))).toEqual(['账号连接管理']);
    await vi.waitFor(() => expect(collectText(root)).toContain('连接管理页面'));
  });

  it('令牌与分组子项走独立路径并各自高亮', async () => {
    const tokensRoot = await renderApp(1024, '/accounts/tokens');
    const tokensSidebar = tokensRoot.findByType('aside');
    expect(subItems(tokensSidebar).map((node) => String(node.props.className))).toEqual([
      'sidebar-sub-item',
      'sidebar-sub-item active',
      'sidebar-sub-item',
      'sidebar-sub-item',
    ]);
    await vi.waitFor(() => expect(collectText(tokensRoot)).toContain('连接管理页面'));

    await act(async () => { renderer?.unmount(); });
    const groupsRoot = await renderApp(1024, '/accounts/groups');
    const groupsSidebar = groupsRoot.findByType('aside');
    expect(activeLabels(groupsSidebar)).toEqual(['上游分组查询']);
    expect(subItems(groupsSidebar).map((node) => String(node.props.className))).toEqual([
      'sidebar-sub-item',
      'sidebar-sub-item',
      'sidebar-sub-item active',
      'sidebar-sub-item',
    ]);
    await vi.waitFor(() => expect(collectText(groupsRoot)).toContain('连接管理页面'));
  });

  it('上游站点管理用 /sites 路径并挂在连接域下', async () => {
    const root = await renderApp(1024, '/sites');
    const sidebar = root.findByType('aside');
    expect(subItems(sidebar).map((node) => node.props.href)).toEqual(CONNECT_CHILDREN.map((child) => child.href));
    expect(activeLabels(sidebar)).toEqual(['上游站点管理']);
    await vi.waitFor(() => expect(collectText(root)).toContain('上游站点页面'));
  });

  it('自营站点域渲染三个子项并高亮客户余额', async () => {
    const root = await renderApp(1024, '/own-sites/balances');
    const sidebar = root.findByType('aside');
    const links = subItems(sidebar);
    expect(links.map((node) => node.props.href)).toEqual(OWN_SITE_CHILDREN.map((child) => child.href));
    expect(links.map((node) => collectText(node))).toEqual(OWN_SITE_CHILDREN.map((child) => child.label));
    expect(activeLabels(sidebar)).toEqual(['客户余额']);
    await vi.waitFor(() => expect(collectText(root)).toContain('客户余额页面'));
  });

  it('旧的 /customer-balances 路由不再存在', async () => {
    const root = await renderApp(1024, '/customer-balances');
    const sidebar = root.findByType('aside');
    expect(subItems(sidebar)).toHaveLength(0);
    expect(collectText(root)).not.toContain('客户余额页面');
  });

  it('离开连接域后收起子菜单', async () => {
    const root = await renderApp(1024, '/oauth');
    expect(subItems(root.findByType('aside'))).toHaveLength(0);
    await vi.waitFor(() => expect(collectText(root)).toContain('OAuth 页面'));
  });

  it('收起侧栏时隐藏子菜单', async () => {
    const root = await renderApp(1024, '/accounts');
    const sidebar = root.findByType('aside');
    expect(subItems(sidebar)).toHaveLength(4);
    await act(async () => { sidebar.findByProps({ className: 'sidebar-collapse-btn' }).props.onClick(); });
    expect(subItems(sidebar)).toHaveLength(0);
  });

  it('子菜单命中时父项高亮并带 has-active-child', async () => {
    const root = await renderApp(1024, '/accounts/groups');
    const parents = root.findByType('aside').findAll((node: ReactTestInstance) => (
      node.type === 'a' && hasClass(node, 'sidebar-item') && hasClass(node, 'active')
    ));
    expect(parents.map((node) => collectText(node))).toEqual(['上游连接管理']);
    for (const parent of parents) {
      expect(hasClass(parent, 'sidebar-item')).toBe(true);
      expect(hasClass(parent, 'active')).toBe(true);
      expect(hasClass(parent, 'has-active-child')).toBe(true);
    }
  });

  it('移动端抽屉里常显子菜单，点击后关闭抽屉', async () => {
    const root = await renderApp(768, '/accounts/tokens');
    await act(async () => { root.findByProps({ 'aria-label': '打开导航' }).props.onClick(); });
    const drawer = root.findByProps({ className: 'mobile-nav' });
    const items = drawer.findAll((node: ReactTestInstance) => (
      node.type === 'a' && hasClass(node, 'mobile-nav-sub-item')
    ));
    expect(items.map((node) => collectText(node))).toEqual(CONNECT_CHILDREN.map((child) => child.label));
    expect(items.map((node) => node.props['aria-current'])).toEqual([undefined, 'page', undefined, undefined]);

    await act(async () => { items[2]!.props.onClick({ defaultPrevented: false, preventDefault: () => {} }); });
    await act(async () => { vi.advanceTimersByTime(300); });
    expect(collectText(root)).not.toContain('导航菜单');
  });
});
