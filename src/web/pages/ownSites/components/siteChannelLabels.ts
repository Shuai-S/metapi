import type { SiteChannelLink } from '../../../api.js';
import { tr } from '../../../i18n.js';

export function formatSyncTime(value?: string | null): string {
  if (!value) return '—';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? '—' : parsed.toLocaleString();
}

export function entityKindLabel(entityKind: string): string {
  if (entityKind === 'channel') return tr('渠道');
  if (entityKind === 'account-type') return tr('账号类型');
  return entityKind || '-';
}

export function channelStatusLabel(status: string): string {
  if (status === 'enabled' || status === 'active') return tr('启用');
  if (status === 'disabled') return tr('禁用');
  if (status === 'auto-disabled') return tr('自动禁用');
  return status || '-';
}

export function linkMatchLabel(link: SiteChannelLink): string {
  if (link.status === 'suggested') return tr('建议');
  if (link.status === 'orphan') return tr('孤立');
  return link.matchSource === 'auto' ? tr('自动') : tr('手工');
}

export function linkBadgeClass(link: SiteChannelLink): string {
  if (link.status === 'suggested') return 'badge badge-warning';
  if (link.status === 'orphan') return 'badge badge-error';
  if (link.status === 'rejected') return 'badge badge-muted';
  return link.matchSource === 'auto' ? 'badge badge-info' : 'badge badge-success';
}

export function linkStatusLabel(link: SiteChannelLink): string {
  if (link.status === 'suggested') return tr('待确认');
  if (link.status === 'orphan') return tr('孤立');
  if (link.status === 'rejected') return tr('已撤销');
  return tr('已生效');
}