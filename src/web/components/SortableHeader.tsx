import type { CSSProperties, ReactNode } from 'react';

export type SortDirection = 'asc' | 'desc';

export type SortState = {
  field: string;
  direction: SortDirection;
};

export type SortableHeaderProps = {
  /** 表头文案。 */
  label: ReactNode;
  /** 服务端/内存排序字段名。 */
  field: string;
  /** 当前生效的排序字段（未排序时传空字符串）。 */
  activeField: string;
  /** 当前排序方向。 */
  direction: SortDirection;
  onSort: (field: string) => void;
  align?: 'left' | 'right';
  width?: number | string;
  testId?: string;
  style?: CSSProperties;
};

/**
 * 点击排序的表头单元格。渲染 `<th>` 本身，因此调用方直接把它放进 `<tr>`：
 * 三个列表页共用同一套交互（点当前列切方向、点其它列回到该列首点方向）。
 */
export default function SortableHeader({
  label,
  field,
  activeField,
  direction,
  onSort,
  align = 'left',
  width,
  testId,
  style,
}: SortableHeaderProps) {
  const active = activeField === field;
  return (
    <th
      scope="col"
      aria-sort={active ? (direction === 'asc' ? 'ascending' : 'descending') : 'none'}
      className={`sortable-header-cell${align === 'right' ? ' is-right' : ''}`}
      style={{ ...(width !== undefined ? { width } : null), ...style }}
    >
      <button
        type="button"
        className={`sortable-header${active ? ' is-active' : ''}`}
        data-testid={testId}
        onClick={() => onSort(field)}
        title={typeof label === 'string' ? `按${label}排序` : undefined}
      >
        <span className="sortable-header-label">{label}</span>
        <span aria-hidden="true" className="sortable-header-arrow">
          {active ? (direction === 'asc' ? '↑' : '↓') : '↕'}
        </span>
      </button>
    </th>
  );
}

/**
 * 点击表头的下一次排序状态：换列回到该列的首点方向，同列则翻转方向。
 */
export function resolveSortClick(
  current: SortState,
  field: string,
  firstDirection: SortDirection = 'asc',
): SortState {
  if (current.field !== field) return { field, direction: firstDirection };
  return { field, direction: current.direction === 'asc' ? 'desc' : 'asc' };
}
