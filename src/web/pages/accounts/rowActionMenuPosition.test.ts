import { describe, expect, it } from 'vitest';
import { resolveRowMenuPosition } from './RowActionMenu.js';

describe('resolveRowMenuPosition', () => {
  it('贴按钮下沿并按视口重算右偏移', () => {
    expect(
      resolveRowMenuPosition({ bottom: 120, right: 900, width: 48 }, 1024),
    ).toEqual({ top: 124, right: 124, minWidth: 132 });
  });

  it('按钮宽度大于最小宽度时按按钮宽度撑开菜单', () => {
    expect(
      resolveRowMenuPosition({ bottom: 40, right: 200, width: 180 }, 400),
    ).toEqual({ top: 44, right: 200, minWidth: 180 });
  });

  it('贴近视口右缘时保留最小边距', () => {
    expect(
      resolveRowMenuPosition({ bottom: 40, right: 1024, width: 48 }, 1024),
    ).toEqual({ top: 44, right: 8, minWidth: 132 });
  });
});