import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toPositiveInteger } from '../numberFormat.js';

export const PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;
export const DEFAULT_PAGE_SIZE = 20;

export type Pagination = {
  page: number;
  pageSize: number;
};

export type UsePaginationOptions = {
  /** 未收到服务端响应时传 null，此时保留 URL 页码。 */
  total: number | null;
  /** 默认每页条数，缺省 DEFAULT_PAGE_SIZE。 */
  defaultPageSize?: number;
  /** 是否读写 URL（page / pageSize），缺省 true。为 false 时只做内存态分页。 */
  urlSync?: boolean;
  /** 值变化时回到第 1 页（筛选条件变更等场景）。 */
  resetKey?: string;
};

export type PaginationControls = Pagination & {
  /** 总页数，total <= 0 时为 1。 */
  pageCount: number;
  setPage: (page: number) => void;
  setPageSize: (size: number) => void;
  reset: () => void;
  /** 当前页数据在整表中的 1-based 闭区间；空列表返回 { from: 0, to: 0 }。 */
  range: { from: number; to: number };
  rememberScroll: (key?: string) => void;
  restoreScroll: (key?: string) => void;
};

const PAGE_PARAM = 'page';
const PAGE_SIZE_PARAM = 'pageSize';
const DEFAULT_SCROLL_KEY = 'default';

function countPages(pageSize: number, total: number): number {
  const size = toPositiveInteger(pageSize) ?? DEFAULT_PAGE_SIZE;
  const safeTotal = toPositiveInteger(total) ?? 0;
  if (safeTotal <= 0) return 1;
  return Math.max(1, Math.ceil(safeTotal / size));
}

/** 纯函数：页码从 1 开始；total <= 0 返回 1；越界收敛到末页。 */
export function clampPage(page: number, pageSize: number, total: number): number {
  const requested = toPositiveInteger(page) ?? 1;
  return Math.min(requested, countPages(pageSize, total));
}

function isKnownPageSize(size: number, defaultPageSize: number): boolean {
  return size === defaultPageSize || PAGE_SIZE_OPTIONS.includes(size as (typeof PAGE_SIZE_OPTIONS)[number]);
}

function resolvePageSize(raw: string | null, defaultPageSize: number): number {
  const parsed = toPositiveInteger(Number(raw ?? ''));
  if (parsed === null) return defaultPageSize;
  return isKnownPageSize(parsed, defaultPageSize) ? parsed : defaultPageSize;
}

function readSearch(search: string, defaultPageSize: number): Pagination {
  const params = new URLSearchParams(search);
  return {
    page: toPositiveInteger(Number(params.get(PAGE_PARAM) ?? '')) ?? 1,
    pageSize: resolvePageSize(params.get(PAGE_SIZE_PARAM), defaultPageSize),
  };
}

function needsParam(params: URLSearchParams, key: string, value: string | null): boolean {
  return value === null ? params.has(key) : params.get(key) !== value;
}

function scrollKey(key?: string): string {
  return key ?? DEFAULT_SCROLL_KEY;
}

export function usePagination(options: UsePaginationOptions): PaginationControls {
  const { total, defaultPageSize = DEFAULT_PAGE_SIZE, urlSync = true, resetKey } = options;
  // useSearchParams 必须无条件调用，因此即使 urlSync=false 也需要 Router 上下文；
  // urlSync 只控制是否读写 URL。
  const [searchParams, setSearchParams] = useSearchParams();
  const search = searchParams.toString();
  const normalizedDefaultPageSize = toPositiveInteger(defaultPageSize) ?? DEFAULT_PAGE_SIZE;

  // URL 模式直接从路由派生状态，切换页签、前进和后退不会被上一帧的本地状态覆盖。
  const [local, setLocal] = useState<Pagination>({ page: 1, pageSize: normalizedDefaultPageSize });
  const pagination = urlSync ? readSearch(search, normalizedDefaultPageSize) : local;
  const { pageSize } = pagination;
  const previous = useRef({ resetKey, urlSync, search });
  const shouldReset = previous.current.resetKey !== resetKey
    && previous.current.urlSync === urlSync && (!urlSync || previous.current.search === search);
  const requested = shouldReset ? 1 : pagination.page;
  const page = total === null ? requested : clampPage(requested, pageSize, total);
  const pageCount = total === null ? page : countPages(pageSize, total);

  const commit = useCallback((next: Pagination) => {
    if (!urlSync) {
      setLocal(next);
      return;
    }
    const params = new URLSearchParams(search);
    const pageParam = next.page > 1 ? String(next.page) : null;
    const sizeParam = next.pageSize === normalizedDefaultPageSize ? null : String(next.pageSize);
    if (!needsParam(params, PAGE_PARAM, pageParam) && !needsParam(params, PAGE_SIZE_PARAM, sizeParam)) return;
    if (pageParam === null) params.delete(PAGE_PARAM);
    else params.set(PAGE_PARAM, pageParam);
    if (sizeParam === null) params.delete(PAGE_SIZE_PARAM);
    else params.set(PAGE_SIZE_PARAM, sizeParam);
    setSearchParams(params, { replace: true });
  }, [normalizedDefaultPageSize, search, setSearchParams, urlSync]);

  useEffect(() => {
    previous.current = { resetKey, urlSync, search };
    if (urlSync || pagination.page !== page) commit({ page, pageSize });
  }, [commit, page, pageSize, pagination.page, resetKey, search, urlSync]);

  const setPage = useCallback((next: number) => {
    const target = total === null ? toPositiveInteger(next) ?? 1 : clampPage(next, pageSize, total);
    commit({ page: target, pageSize });
  }, [commit, pageSize, total]);

  const setPageSize = useCallback((size: number) => {
    const next = toPositiveInteger(size);
    if (next !== null && isKnownPageSize(next, normalizedDefaultPageSize) && next !== pageSize) {
      commit({ page: 1, pageSize: next });
    }
  }, [commit, normalizedDefaultPageSize, pageSize]);

  const reset = useCallback(() => commit({ page: 1, pageSize }), [commit, pageSize]);

  const scrollPositionsRef = useRef<Map<string, number>>(new Map());

  const rememberScroll = useCallback((key?: string) => {
    if (typeof window === 'undefined') return;
    const top = Number.isFinite(window.scrollY) ? window.scrollY : 0;
    scrollPositionsRef.current.set(scrollKey(key), top);
  }, []);

  const restoreScroll = useCallback((key?: string) => {
    if (typeof window === 'undefined') return;
    const top = scrollPositionsRef.current.get(scrollKey(key));
    if (top === undefined) return;
    const apply = () => {
      if (typeof window.scrollTo === 'function') window.scrollTo({ top, behavior: 'auto' });
    };
    if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(apply);
    else apply();
  }, []);

  const safeTotal = toPositiveInteger(total) ?? 0;
  const range = safeTotal > 0
    ? { from: (page - 1) * pagination.pageSize + 1, to: Math.min(safeTotal, page * pagination.pageSize) }
    : { from: 0, to: 0 };

  return {
    page,
    pageSize: pagination.pageSize,
    pageCount,
    setPage,
    setPageSize,
    reset,
    range,
    rememberScroll,
    restoreScroll,
  };
}
