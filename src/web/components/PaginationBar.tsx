import { useMemo } from 'react';
import { tr } from '../i18n.js';
import ModernSelect from './ModernSelect.js';
import { useIsMobile } from './useIsMobile.js';
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from './usePagination.js';

export type PaginationBarProps = {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
  pageSizeOptions?: readonly number[];
  disabled?: boolean;
  className?: string;
  labelPrefix?: string;
  showRange?: boolean;
};

export type PageToken = number | 'ellipsis-start' | 'ellipsis-end';

/**
 * 生成页码序列：首末页 + 当前页 ±1，中间用省略号折叠，
 * 例如第 5 页 / 共 20 页得到 [1, 'ellipsis-start', 4, 5, 6, 'ellipsis-end', 20]。
 */
export function buildPageTokens(page: number, pageCount: number): PageToken[] {
  const safePageCount = Number.isFinite(pageCount) ? Math.max(1, Math.trunc(pageCount)) : 1;
  if (safePageCount <= 7) return Array.from({ length: safePageCount }, (_, index) => index + 1);

  const current = Math.min(Math.max(1, Number.isFinite(page) ? Math.trunc(page) : 1), safePageCount);
  const start = Math.max(2, current - 1);
  const end = Math.min(safePageCount - 1, current + 1);
  const tokens: PageToken[] = [1];
  if (start > 2) tokens.push('ellipsis-start');
  for (let pageNumber = start; pageNumber <= end; pageNumber += 1) tokens.push(pageNumber);
  if (end < safePageCount - 1) tokens.push('ellipsis-end');
  tokens.push(safePageCount);
  return tokens;
}

function toSafePageSize(pageSize: number): number {
  return Number.isFinite(pageSize) && pageSize >= 1 ? Math.trunc(pageSize) : DEFAULT_PAGE_SIZE;
}

function toSafeTotal(total: number): number {
  return Number.isFinite(total) && total > 0 ? Math.trunc(total) : 0;
}

export function PaginationBar({
  page,
  pageSize,
  total,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions,
  disabled = false,
  className,
  labelPrefix = '',
  showRange = false,
}: PaginationBarProps) {
  const isMobile = useIsMobile();
  const safeTotal = toSafeTotal(total);
  const safePageSize = toSafePageSize(pageSize);
  const pageCount = Math.max(1, Math.ceil(safeTotal / safePageSize));
  const currentPage = Math.min(Math.max(1, Number.isFinite(page) ? Math.trunc(page) : 1), pageCount);
  const rootClassName = className ? `pagination ${className}` : 'pagination';

  const sizeOptions = useMemo(() => {
    const provided = pageSizeOptions && pageSizeOptions.length > 0 ? pageSizeOptions : PAGE_SIZE_OPTIONS;
    const unique: number[] = [];
    for (const value of provided) {
      if (!Number.isFinite(value) || value < 1) continue;
      const size = Math.trunc(value);
      if (!unique.includes(size)) unique.push(size);
    }
    if (!unique.includes(safePageSize)) unique.push(safePageSize);
    return unique.sort((left, right) => left - right).map((size) => ({ value: String(size), label: String(size) }));
  }, [pageSizeOptions, safePageSize]);

  if (safeTotal <= 0) {
    return (
      <nav className={rootClassName} aria-label={labelPrefix + tr('分页')}>
        <span className="pagination-info">暂无数据</span>
      </nav>
    );
  }

  const tokens = buildPageTokens(currentPage, pageCount);

  return (
    <nav className={rootClassName} aria-label={labelPrefix + tr('分页')}>
      {(!isMobile || showRange) && (
        <span className="pagination-info">
          {showRange && `显示第 ${(currentPage - 1) * safePageSize + 1} - ${Math.min(currentPage * safePageSize, safeTotal)} 条，`}
          共 {safeTotal} 条
        </span>
      )}

      <button
        type="button"
        className="pagination-btn"
        aria-label={labelPrefix + tr('上一页')}
        disabled={disabled || currentPage <= 1}
        onClick={() => onPageChange(currentPage - 1)}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
        </svg>
      </button>

      {tokens.map((token) => (
        typeof token === 'number' ? (
          <button
            key={`page-${token}`}
            type="button"
            className={`pagination-btn${token === currentPage ? ' active' : ''}`}
            aria-current={token === currentPage ? 'page' : undefined}
            disabled={disabled}
            onClick={() => onPageChange(token)}
          >
            {token}
          </button>
        ) : (
          <span
            key={token}
            className="pagination-ellipsis"
            aria-hidden="true"
            style={{ padding: '0 4px', color: 'var(--color-text-secondary)' }}
          >
            …
          </span>
        )
      ))}

      <button
        type="button"
        className="pagination-btn"
        aria-label={labelPrefix + tr('下一页')}
        disabled={disabled || currentPage >= pageCount}
        onClick={() => onPageChange(currentPage + 1)}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
        </svg>
      </button>

      {onPageSizeChange && (
        <div className="pagination-size">
          <span>{tr('每页条数')}</span>
          <div style={{ minWidth: 86 }}>
            <ModernSelect
              size="sm"
              disabled={disabled}
              value={String(safePageSize)}
              options={sizeOptions}
              aria-label={labelPrefix + tr('每页条数')}
              onChange={(next) => {
                const parsed = Number(next);
                if (Number.isFinite(parsed) && parsed > 0) onPageSizeChange(parsed);
              }}
            />
          </div>
        </div>
      )}
    </nav>
  );
}
