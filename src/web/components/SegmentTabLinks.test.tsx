import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { renderWithAct } from '../test-utils/renderer.js';
import { SegmentTabLinks, type SegmentTabLink } from './SegmentTabLinks.js';

const items: SegmentTabLink[] = [
  { to: '/accounts', label: '账号连接管理' },
  { to: '/accounts/tokens', label: '上游令牌管理' },
  { to: '/accounts/groups', label: '上游分组查询' },
];

function renderAt(path: string) {
  return renderWithAct(
    <MemoryRouter initialEntries={[path]}>
      <SegmentTabLinks items={items} label="账号连接视图切换" />
    </MemoryRouter>,
  );
}

function linkAt(root: ReturnType<typeof renderAt>, href: string) {
  const link = root.root.findAll((node) => node.type === 'a' && node.props.href === href)[0];
  if (!link) throw new Error(`找不到链接：${href}`);
  return link;
}

describe('SegmentTabLinks', () => {
  it('渲染三条纯链接并指向各自路径', () => {
    const root = renderAt('/accounts');
    const nav = root.root.findByType("nav");
    expect(nav.props.className).toBe('tabs segment-tab-links');
    expect(nav.props['aria-label']).toBe('账号连接视图切换');
    const anchors = root.root.findAll((node) => node.type === 'a');
    expect(anchors.map((node) => node.props.href)).toEqual([
      '/accounts',
      '/accounts/tokens',
      '/accounts/groups',
    ]);
    expect(anchors.map((node) => node.children.join(''))).toEqual([
      '账号连接管理',
      '上游令牌管理',
      '上游分组查询',
    ]);
  });

  it('当前段高亮：/accounts/tokens 只激活令牌链接', () => {
    const root = renderAt('/accounts/tokens');
    expect(linkAt(root, '/accounts').props.className).toBe('tab');
    expect(linkAt(root, '/accounts/tokens').props.className).toBe('tab active');
    expect(linkAt(root, '/accounts/groups').props.className).toBe('tab');
  });

  it('账号连接段在子路径下不误高亮（end 精确匹配）', () => {
    const root = renderAt('/accounts/groups');
    expect(linkAt(root, '/accounts').props.className).toBe('tab');
    expect(linkAt(root, '/accounts/groups').props.className).toBe('tab active');
  });

  it('不渲染 button，也不带 onClick（切换完全交给路由）', () => {
    const root = renderAt('/accounts');
    expect(root.root.findAll((node) => node.type === 'button')).toHaveLength(0);
    const anchors = root.root.findAll((node) => node.type === 'a');
    expect(anchors).toHaveLength(3);
    // 组件自身不接 onClick（NavLink 的 handleClick 是路由内部实现，不算页面逻辑）。
    expect(root.root.findByType('nav').props.onClick).toBeUndefined();
  });
});
