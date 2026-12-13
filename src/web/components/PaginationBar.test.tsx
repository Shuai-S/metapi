// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tr } from '../i18n.js';
import { renderDom } from '../test-utils/renderer.js';
import { MOBILE_BREAKPOINT } from './mobileLayout.js';
import { PaginationBar, buildPageTokens } from './PaginationBar.js';

function stubViewport(width: number) {
  vi.stubGlobal('innerWidth', width);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width <= MOBILE_BREAKPOINT,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
}

function pageButtons(host: HTMLElement): HTMLButtonElement[] {
  return Array.from(host.querySelectorAll<HTMLButtonElement>('button.pagination-btn'))
    .filter((button) => (button.textContent ?? '').trim().length > 0);
}

function buttonByLabel(host: HTMLElement, label: string): HTMLButtonElement | null {
  return host.querySelector<HTMLButtonElement>('button[aria-label="' + label + '"]');
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('buildPageTokens', () => {
  it('首末页 + 当前页 ±1，中间用省略号折叠', () => {
    expect(buildPageTokens(1, 10_000_000_000)).toEqual([1, 2, 'ellipsis-end', 10_000_000_000]);
    expect(buildPageTokens(1, 1)).toEqual([1]);
    expect(buildPageTokens(4, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(buildPageTokens(5, 20)).toEqual([1, 'ellipsis-start', 4, 5, 6, 'ellipsis-end', 20]);
    expect(buildPageTokens(1, 20)).toEqual([1, 2, 'ellipsis-end', 20]);
    expect(buildPageTokens(20, 20)).toEqual([1, 'ellipsis-start', 19, 20]);
  });
});

describe('PaginationBar', () => {
  it('渲染总数、页码序列与活动态', async () => {
    const host = await renderDom(<PaginationBar page={5} pageSize={10} total={200} onPageChange={vi.fn()} />);

    expect(host.textContent).toContain('共 200 条');
    expect(pageButtons(host).map((button) => button.textContent?.trim())).toEqual(['1', '4', '5', '6', '20']);
    expect(host.querySelectorAll('.pagination-ellipsis')).toHaveLength(2);

    const active = host.querySelector('.pagination-btn.active');
    expect(active?.textContent?.trim()).toBe('5');
    expect(active?.getAttribute('aria-current')).toBe('page');
  });

  it('上一页/下一页在边界禁用，点击回调目标页码', async () => {
    const onPageChange = vi.fn();
    const first = await renderDom(<PaginationBar page={1} pageSize={10} total={30} onPageChange={onPageChange} />);
    const prev = buttonByLabel(first, tr('上一页'));
    const next = buttonByLabel(first, tr('下一页'));

    expect(prev?.disabled).toBe(true);
    expect(next?.disabled).toBe(false);
    await act(async () => { next?.click(); });
    expect(onPageChange).toHaveBeenCalledWith(2);

    const last = await renderDom(<PaginationBar page={3} pageSize={10} total={30} onPageChange={onPageChange} />);
    expect(buttonByLabel(last, tr('下一页'))?.disabled).toBe(true);
    expect(buttonByLabel(last, tr('上一页'))?.disabled).toBe(false);
  });

  it('disabled 时全部按钮禁用', async () => {
    const host = await renderDom(<PaginationBar page={2} pageSize={10} total={100} disabled onPageChange={vi.fn()} />);
    const buttons = Array.from(host.querySelectorAll('button'));
    expect(buttons.length).toBeGreaterThan(0);
    expect(buttons.every((button) => button.disabled)).toBe(true);
  });

  it('total=0 时整条只显示暂无数据', async () => {
    const host = await renderDom(
      <PaginationBar page={1} pageSize={20} total={0} onPageChange={vi.fn()} onPageSizeChange={vi.fn()} />,
    );

    expect(host.textContent).toBe('暂无数据');
    expect(host.querySelectorAll('button')).toHaveLength(0);
  });

  it('只在提供 onPageSizeChange 时渲染每页条数下拉', async () => {
    const withoutHandler = await renderDom(<PaginationBar page={1} pageSize={20} total={100} onPageChange={vi.fn()} />);
    expect(withoutHandler.querySelector('[role="combobox"]')).toBeNull();

    const onPageSizeChange = vi.fn();
    const host = await renderDom(
      <PaginationBar page={1} pageSize={20} total={100} onPageChange={vi.fn()} onPageSizeChange={onPageSizeChange} />,
    );
    const options = Array.from(host.querySelectorAll('[role="option"]'));
    expect(options.map((option) => option.textContent?.trim())).toEqual(['10', '20', '50', '100']);

    const fifty = options.find((option) => option.textContent?.trim() === '50');
    await act(async () => { (fifty as HTMLButtonElement | undefined)?.click(); });
    expect(onPageSizeChange).toHaveBeenCalledWith(50);
  });

  it('自定义 pageSizeOptions 且保留当前每页条数', async () => {
    const host = await renderDom(
      <PaginationBar
        page={1}
        pageSize={25}
        total={100}
        pageSizeOptions={[25, 50]}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
      />,
    );

    expect(Array.from(host.querySelectorAll('[role="option"]')).map((option) => option.textContent?.trim()))
      .toEqual(['25', '50']);
  });

  it('移动端保留页宽选择，双分页可按名称识别', async () => {
    stubViewport(480);
    const host = await renderDom(
      <PaginationBar page={1} pageSize={20} total={200} labelPrefix="调试追踪" onPageChange={vi.fn()} onPageSizeChange={vi.fn()} />,
    );

    expect(host.textContent).not.toContain('共 200 条');
    expect(host.querySelector('[role="combobox"]')).not.toBeNull();
    expect(buttonByLabel(host, '调试追踪' + tr('下一页'))).not.toBeNull();
    expect(pageButtons(host).length).toBeGreaterThan(0);
    expect(host.querySelector('.pagination-btn.active')?.textContent?.trim()).toBe('1');
  });

  it('className 合并到根节点', async () => {
    const host = await renderDom(
      <PaginationBar page={1} pageSize={20} total={40} className="custom-bar" onPageChange={vi.fn()} />,
    );

    expect(host.querySelector('nav.pagination.custom-bar')).not.toBeNull();
  });
});
