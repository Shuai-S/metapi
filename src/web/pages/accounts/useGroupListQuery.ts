import { useSearchParams } from 'react-router-dom';
import { parsePositiveInt } from '../helpers/accountConnection.js';
import type { GroupSortField } from './AccountGroupsPanel.js';

const fields: GroupSortField[] = ['account', 'site', 'group', 'rateMultiplier', 'status', 'modelCount'];
const statuses = ['ready', 'stale', 'failed', 'missing', 'retired'];

/** 与账号、令牌列表一样，由路由保存分组筛选和排序，返回时不丢失分页。 */
export function useGroupListQuery() {
  const [params, setParams] = useSearchParams();
  const siteId = parsePositiveInt(params.get('siteId'));
  const accountId = parsePositiveInt(params.get('accountId'));
  const groupId = parsePositiveInt(params.get('groupId'));
  const groupValue = groupId ? null : params.get('groupValue');
  const field = fields.find((name) => name === params.get('sort')) ?? 'account';
  const order = params.get('order') === 'desc' ? 'desc' : 'asc';
  const update = (patch: Partial<Record<'q' | 'model' | 'status' | 'siteId' | 'sort' | 'order', string>>) => {
    const next = new URLSearchParams(params);
    next.delete('page');
    next.delete('groupId');
    next.delete('accountId');
    next.delete('groupValue');
    if (groupValue && !params.has('q')) next.set('q', groupValue);
    for (const [key, value] of Object.entries(patch)) {
      if (value && !(value === 'all' && (key === 'siteId' || key === 'status'))) next.set(key, value);
      else next.delete(key);
    }
    setParams(next, { replace: true });
  };
  return {
    groupSearch: params.get('q') ?? groupValue ?? '',
    groupModelSearch: params.get('model') ?? '',
    groupStatusFilter: statuses.find((status) => status === params.get('status')) ?? 'all',
    groupSiteFilter: siteId ? String(siteId) : 'all',
    groupSort: { field, order } as const,
    focusGroup: groupId || accountId ? { accountId, groupId, groupValue } : null,
    updateGroupQuery: update,
  };
}
