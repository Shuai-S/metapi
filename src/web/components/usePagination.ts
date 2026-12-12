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
  /** 总条数，用于推导页数。 */
  total: number;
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

  const [pagination, setPagination] = useState<Pagination>(() => (
    urlSync ? readSearch(search, normalizedDefaultPageSize) : { page: 1, pageSize: normalizedDefaultPageSize }
  ));
  const lastSearchRef = useRef(search);

  const pageCount = countPages(pagination.pageSize, total);
  const page = clampPage(pagination.page, pagination.pageSize, total);

  // 外部 URL 变化（浏览器前进/后退、别处写入）时回读。
  useEffect(() => {
    if (!urlSync || lastSearchRef.current === search) return;
    lastSearchRef.current = search;
    const next = readSearch(search, normalizedDefaultPageSize);
    setPagination((current) => (current.page === next.page && current.pageSize === next.pageSize ? current : next));
  }, [normalizedDefaultPageSize, search, urlSync]);

  // 越界（总条数变少、URL 直填）时收敛到末页。
  useEffect(() => {
    if (pagination.page === page) return;
    setPagination((current) => (current.page === page ? current : { ...current, page }));
  }, [page, pagination.page]);

  // resetKey 变化时回到第 1 页。
  const resetKeyRef = useRef(resetKey);
  useEffect(() => {
    if (resetKeyRef.current === resetKey) return;
    resetKeyRef.current = resetKey;
    setPagination((current) => (current.page === 1 ? current : { ...current, page: 1 }));
  }, [resetKey]);

  // 回写 URL：默认值不落 URL，用 replace 避免每翻一页多一条历史。
  useEffect(() => {
    if (!urlSync) return;
    const params = new URLSearchParams(search);
    const nextPage = page > 1 ? String(page) : null;
    const nextPageSize = pagination.pageSize === normalizedDefaultPageSize ? null : String(pagination.pageSize);
    if (!needsParam(params, PAGE_PARAM, nextPage) && !needsParam(params, PAGE_SIZE_PARAM, nextPageSize)) return;
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      if (nextPage === null) next.delete(PAGE_PARAM);
      else next.set(PAGE_PARAM, nextPage);
      if (nextPageSize === null) next.delete(PAGE_SIZE_PARAM);
      else next.set(PAGE_SIZE_PARAM, nextPageSize);
      return next;
    }, { replace: true });
  }, [normalizedDefaultPageSize, page, pagination.pageSize, search, setSearchParams, urlSync]);

  const setPage = useCallback((nextPage: number) => {
    setPagination((current) => {
      const target = clampPage(nextPage, current.pageSize, total);
      return current.page === target ? current : { ...current, page: target };
    });
  }, [total]);

  const setPageSize = useCallback((size: number) => {
    setPagination((current) => {
      const next = toPositiveInteger(size);
      if (next === null || !isKnownPageSize(next, normalizedDefaultPageSize)) return current;
      if (current.pageSize === next) return current;
      return { page: 1, pageSize: next };
    });
  }, [normalizedDefaultPageSize]);

  const reset = useCallback(() => {
    setPagination((current) => (current.page === 1 ? current : { ...current, page: 1 }));
  }, []);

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