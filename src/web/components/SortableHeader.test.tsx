import { describe, expect, it, vi } from 'vitest';
import { act, create } from 'react-test-renderer';
import { collectText } from '../test-utils/renderer.js';
import SortableHeader, { resolveSortClick, type SortableHeaderProps } from './SortableHeader.js';

function renderHeader(overrides: Partial<SortableHeaderProps> = {}) {
  let root!: WebTestRenderer;
  act(() => {
    root = create(
      <table>
        <thead>
          <tr>
            <SortableHeader
              label="余额"
              field="balance"
              activeField="balance"
              direction="desc"
              onSort={() => undefined}
              testId="sort-balance"
              {...overrides}
            />
          </tr>
        </thead>
      </table>,
    );
  });
  return root;
}

describe('SortableHeader', () => {
  it('renders the label, an aria-sort state and the direction arrow', () => {
    const root = renderHeader();
    try {
      const th = root.root.find((node) => node.type === 'th');
      expect(th.props['aria-sort']).toBe('descending');
      expect(collectText(th)).toContain('余额');
      expect(collectText(th)).toContain('↓');
    } finally {
      root.unmount();
    }
  });

  it('reports no sort when the column is not the active one', () => {
    const root = renderHeader({ activeField: 'name', direction: 'asc' });
    try {
      const th = root.root.find((node) => node.type === 'th');
      expect(th.props['aria-sort']).toBe('none');
      expect(collectText(th)).toContain('↕');
    } finally {
      root.unmount();
    }
  });

  it('calls onSort with the field when the header button is clicked', () => {
    const onSort = vi.fn();
    const root = renderHeader({ onSort, testId: 'sort-balance' });
    try {
      const button = root.root.find((node) => node.props['data-testid'] === 'sort-balance');
      act(() => {
        button.props.onClick();
      });
      expect(onSort).toHaveBeenCalledWith('balance');
    } finally {
      root.unmount();
    }
  });

  it('flips direction on the same field and uses the first direction on a new field', () => {
    expect(resolveSortClick({ field: 'balance', direction: 'desc' }, 'balance')).toEqual({
      field: 'balance',
      direction: 'asc',
    });
    expect(resolveSortClick({ field: 'balance', direction: 'asc' }, 'balance')).toEqual({
      field: 'balance',
      direction: 'desc',
    });
    expect(resolveSortClick({ field: 'balance', direction: 'asc' }, 'name', 'asc')).toEqual({
      field: 'name',
      direction: 'asc',
    });
    expect(resolveSortClick({ field: 'name', direction: 'asc' }, 'balance', 'desc')).toEqual({
      field: 'balance',
      direction: 'desc',
    });
  });
});
