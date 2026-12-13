import { MemoryRouter, useLocation, useNavigationType } from 'react-router-dom';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithAct } from '../test-utils/renderer.js';
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS, clampPage, usePagination } from './usePagination.js';

type HookResult = ReturnType<typeof usePagination>;

type HarnessProps = {
  total: number | null;
  defaultPageSize?: number;
  urlSync?: boolean;
  resetKey?: string;
};

const mounted: ReturnType<typeof renderWithAct>[] = [];
const observed: { pagination: HookResult | null; search: string; navigationType: string } = {
  pagination: null,
  search: '',
  navigationType: '',
};

function current(): HookResult {
  if (!observed.pagination) throw new Error('usePagination 尚未渲染');
  return observed.pagination;
}

function Harness(props: HarnessProps) {
  const pagination = usePagination(props);
  const location = useLocation();
  const navigationType = useNavigationType();
  observed.pagination = pagination;
  observed.search = location.search;
  observed.navigationType = navigationType;
  return null;
}

function element(path: string, props: HarnessProps) {
  return (
    <MemoryRouter initialEntries={[path]}>
      <Harness {...props} />
    </MemoryRouter>
  );
}

function renderAt(path: string, props: HarnessProps) {
  const renderer = renderWithAct(element(path, props));
  mounted.push(renderer);
  return renderer;
}

afterEach(() => {
  act(() => {
    for (const renderer of mounted.splice(0)) renderer.unmount();
  });
  observed.pagination = null;
  vi.unstubAllGlobals();
});

describe('clampPage', () => {
  it('页码从 1 开始并收敛到末页', () => {
    expect(clampPage(3, 20, 100)).toBe(3);
    expect(clampPage(99, 20, 100)).toBe(5);
    expect(clampPage(9, 10, 45)).toBe(5);
    expect(clampPage(0, 20, 100)).toBe(1);
    expect(clampPage(Number.NaN, 20, 100)).toBe(1);
    expect(clampPage(1, 0, 100)).toBe(1);
  });

  it('空列表恒为第 1 页', () => {
    expect(clampPage(3, 20, 0)).toBe(1);
    expect(clampPage(3, 20, -10)).toBe(1);
  });

  it('导出约定的常量', () => {
    expect(PAGE_SIZE_OPTIONS).toEqual([10, 20, 50, 100]);
    expect(DEFAULT_PAGE_SIZE).toBe(20);
  });
});

describe('usePagination URL 同步', () => {
  it('未加载时保留页码，拿到结果再区分非空、越界与空列表', () => {
    const path = '/accounts?tab=groups&page=3&pageSize=10';
    const renderer = renderAt(path, { total: null });
    expect(current()).toMatchObject({ page: 3, pageSize: 10, range: { from: 0, to: 0 } });
    expect(observed.search).toBe('?tab=groups&page=3&pageSize=10');
    act(() => { renderer.update(element(path, { total: 90 })); });
    expect(current().page).toBe(3);
    act(() => { renderer.update(element(path, { total: 12 })); });
    expect(current().page).toBe(2);
    act(() => { renderer.update(element(path, { total: 0 })); });
    expect(current().page).toBe(1);
    expect(observed.search).toBe('?tab=groups&pageSize=10');
  });

  it('从 URL 读取 page/pageSize', () => {
    renderAt('/?page=3&pageSize=50', { total: 200 });
    expect(current().page).toBe(3);
    expect(current().pageSize).toBe(50);
    expect(current().pageCount).toBe(4);
    expect(observed.search).toBe('?page=3&pageSize=50');
  });

  it('非法参数回退默认值并清理 URL', () => {
    renderAt('/?page=abc&pageSize=33', { total: 200 });
    expect(current().page).toBe(1);
    expect(current().pageSize).toBe(20);
    expect(observed.search).toBe('');
  });

  it('页码越界时收敛到末页并回写 URL 实际值', () => {
    renderAt('/?page=99', { total: 40 });
    expect(current().page).toBe(2);
    expect(current().pageCount).toBe(2);
    expect(observed.search).toBe('?page=2');
  });

  it('翻页用 replace 写入 URL 并保留其他参数', () => {
    renderAt('/?tab=logs', { total: 100 });
    expect(observed.navigationType).toBe('POP');

    act(() => { current().setPage(3); });
    expect(current().page).toBe(3);
    expect(observed.search).toBe('?tab=logs&page=3');
    expect(observed.navigationType).toBe('REPLACE');

    act(() => { current().setPage(99); });
    expect(current().page).toBe(5);
    expect(observed.search).toBe('?tab=logs&page=5');
  });

  it('修改每页条数回到第 1 页并省略默认值', () => {
    renderAt('/?page=3', { total: 200 });
    act(() => { current().setPageSize(50); });
    expect(current().page).toBe(1);
    expect(current().pageSize).toBe(50);
    expect(observed.search).toBe('?pageSize=50');

    act(() => { current().setPageSize(33); });
    expect(current().pageSize).toBe(50);
  });

  it('reset 回到第 1 页并移除 page 参数', () => {
    renderAt('/?page=4', { total: 200 });
    expect(current().page).toBe(4);
    act(() => { current().reset(); });
    expect(current().page).toBe(1);
    expect(observed.search).toBe('');
  });

  it('resetKey 变化时回到第 1 页', () => {
    const renderer = renderAt('/', { total: 200, resetKey: 'logs:1' });
    act(() => { current().setPage(4); });
    expect(current().page).toBe(4);

    act(() => { renderer.update(element('/', { total: 200, resetKey: 'logs:2' })); });
    expect(current().page).toBe(1);
    expect(observed.search).toBe('');
  });

  it('总条数变少时收敛到新的末页', () => {
    const renderer = renderAt('/?page=5', { total: 200 });
    expect(current().page).toBe(5);

    act(() => { renderer.update(element('/', { total: 20 })); });
    expect(current().page).toBe(1);
    expect(current().pageCount).toBe(1);
    expect(observed.search).toBe('');
  });

  it('自定义默认每页条数不写进 URL', () => {
    renderAt('/?page=2', { total: 200, defaultPageSize: 50 });
    expect(current().pageSize).toBe(50);
    expect(current().page).toBe(2);
    expect(current().pageCount).toBe(4);
    expect(observed.search).toBe('?page=2');
  });

  it('urlSync=false 时不读写 URL', () => {
    renderAt('/?page=3&pageSize=50', { total: 200, urlSync: false });
    expect(current().page).toBe(1);
    expect(current().pageSize).toBe(20);
    expect(observed.search).toBe('?page=3&pageSize=50');

    act(() => { current().setPage(2); });
    expect(current().page).toBe(2);
    expect(observed.search).toBe('?page=3&pageSize=50');
  });
});

describe('usePagination 派生数据', () => {
  it('range 是 1-based 闭区间', () => {
    renderAt('/', { total: 45 });
    expect(current().pageCount).toBe(3);
    expect(current().range).toEqual({ from: 1, to: 20 });

    act(() => { current().setPage(3); });
    expect(current().range).toEqual({ from: 41, to: 45 });
  });

  it('空列表时 pageCount 为 1 且 range 为 0/0', () => {
    renderAt('/', { total: 0 });
    expect(current().pageCount).toBe(1);
    expect(current().range).toEqual({ from: 0, to: 0 });
  });
});

describe('usePagination 滚动恢复', () => {
  it('rememberScroll 记忆位置，restoreScroll 走一帧 rAF 恢复', () => {
    const scrollTo = vi.fn();
    const frames: Array<() => void> = [];
    const fakeWindow = {
      scrollY: 120,
      requestAnimationFrame: (callback: () => void) => { frames.push(callback); return frames.length; },
      scrollTo,
    };
    vi.stubGlobal('window', fakeWindow);

    renderAt('/', { total: 20 });
    act(() => { current().rememberScroll('logs'); });

    fakeWindow.scrollY = 480;
    act(() => { current().restoreScroll('logs'); });
    expect(scrollTo).not.toHaveBeenCalled();
    expect(frames).toHaveLength(1);

    act(() => { for (const frame of frames) frame(); });
    expect(scrollTo).toHaveBeenCalledWith({ top: 120, behavior: 'auto' });

    act(() => { current().restoreScroll('missing'); });
    expect(frames).toHaveLength(1);
  });
});
