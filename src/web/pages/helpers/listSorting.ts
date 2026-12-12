/**
 * 页内列表排序模式：custom = 手动顺序，其余 = 排序键 + 方向。
 * connectivity / balanceStatus 是连接列表服务端分页投影出来的两列（见
 * connectionListQuery），方向固定 asc = 最差在前。
 */
export type SortMode =
  | 'custom'
  | 'balance-desc'
  | 'balance-asc'
  | 'connectivity-asc'
  | 'balanceStatus-asc';

type SortableBase = {
  id: number;
  isPinned?: boolean | null;
  sortOrder?: number | null;
};

export function sortItemsForDisplay<T extends SortableBase>(
  items: T[],
  mode: SortMode,
  getBalance: (item: T) => number,
): T[] {
  const list = [...items];
  const customComparator = (a: T, b: T) => {
    const aPinned = a.isPinned ? 1 : 0;
    const bPinned = b.isPinned ? 1 : 0;
    if (aPinned !== bPinned) return bPinned - aPinned;

    const aOrder = Number.isFinite(a.sortOrder as number) ? Number(a.sortOrder) : Number.MAX_SAFE_INTEGER;
    const bOrder = Number.isFinite(b.sortOrder as number) ? Number(b.sortOrder) : Number.MAX_SAFE_INTEGER;
    if (aOrder !== bOrder) return aOrder - bOrder;
    return a.id - b.id;
  };

  // 客户端的金额排序只认 balance-*；其它模式（如服务端排序键）保持手动顺序。
  if (mode !== 'balance-desc' && mode !== 'balance-asc') {
    return list.sort(customComparator);
  }

  return list.sort((a, b) => {
    const aPinned = a.isPinned ? 1 : 0;
    const bPinned = b.isPinned ? 1 : 0;
    if (aPinned !== bPinned) return bPinned - aPinned;

    const aBalance = Number.isFinite(getBalance(a)) ? getBalance(a) : 0;
    const bBalance = Number.isFinite(getBalance(b)) ? getBalance(b) : 0;
    if (aBalance !== bBalance) {
      return mode === 'balance-desc' ? bBalance - aBalance : aBalance - bBalance;
    }

    return customComparator(a, b);
  });
}

export function buildCustomReorderUpdates<T extends SortableBase>(
  items: T[],
  targetId: number,
  direction: 'up' | 'down',
  visibleIds?: number[],
): Array<{ id: number; sortOrder: number }> {
  const sorted = sortItemsForDisplay(items, 'custom', () => 0);
  const target = sorted.find((item) => item.id === targetId);
  if (!target) return [];

  const targetPinned = !!target.isPinned;
  const group = sorted.filter((item) => !!item.isPinned === targetPinned);
  const visibleGroup = visibleIds ? group.filter((item) => visibleIds.includes(item.id)) : group;
  const visibleIndex = visibleGroup.findIndex((item) => item.id === targetId);
  if (visibleIndex < 0) return [];

  const swapVisibleIndex = direction === 'up' ? visibleIndex - 1 : visibleIndex + 1;
  if (swapVisibleIndex < 0 || swapVisibleIndex >= visibleGroup.length) return [];
  const index = group.findIndex((item) => item.id === targetId);
  const swapIndex = group.findIndex((item) => item.id === visibleGroup[swapVisibleIndex].id);

  const next = [...group];
  const temp = next[index];
  next[index] = next[swapIndex];
  next[swapIndex] = temp;

  const updates: Array<{ id: number; sortOrder: number }> = [];
  next.forEach((item, idx) => {
    const prev = Number.isFinite(item.sortOrder as number) ? Number(item.sortOrder) : Number.MAX_SAFE_INTEGER;
    if (prev !== idx) {
      updates.push({ id: item.id, sortOrder: idx });
    }
  });

  return updates;
}
