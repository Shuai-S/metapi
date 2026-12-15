import type { SiteChannelRow, SiteChannelSite, SiteChannelSyncResult } from '../../../api.js';
import type { ListingSource } from '../../../../shared/siteListings.js';
import { tr } from '../../../i18n.js';

export function formatSyncTime(value?: string | null): string {
  if (!value) return '—';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? '—' : parsed.toLocaleString();
}

export function entityKindLabel(entityKind: string): string {
  if (entityKind === 'channel') return tr('渠道');
  if (entityKind === 'account') return tr('账号');
  if (entityKind === 'account-type') return tr('账号类型');
  return entityKind || '-';
}

export function channelStatusLabel(status: string): string {
  if (status === 'enabled' || status === 'active') return tr('启用');
  if (status === 'disabled') return tr('禁用');
  if (status === 'auto-disabled') return tr('自动禁用');
  if (status === 'error') return tr('异常');
  if (status === 'expired') return tr('已过期');
  return status || '-';
}

/** 账号冷却到期：有到期时间就展示绝对时间，避免「冷却中」无法判断多久恢复。 */
export function cooldownLabel(value?: string | null): string {
  if (!value) return '';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return '';
  return tr('冷却至') + ' ' + parsed.toLocaleString();
}

export function syncSummary(result: SiteChannelSyncResult): string {
  const { created, updated, missing, modelsFetched = 0, modelsFailed = 0 } = result;
  const models = modelsFetched + modelsFailed > 0
    ? ` · ${tr('模型')} ${modelsFetched} / ${tr('失败')} ${modelsFailed}` : '';
  return `${tr('同步完成')}：${tr('新增')} ${created} · ${tr('更新')} ${updated} · ${tr('缺失')} ${missing}${models}`;
}

export function sourceCoverage({ channelCount, missingCount, linkCount }: SiteChannelSite): string {
  return `${tr('来源有记录')} ${linkCount} · ${tr('待核对')} ${Math.max(0, channelCount - missingCount - linkCount)}`;
}

export function sourceLabel(source: ListingSource): string {
  return source === 'receipt' ? tr('Metapi 已投放 · 当前值未复核') : tr('人工登记 · 未核验');
}

export function modelCountLabel(row: SiteChannelRow): string {
  const label = row.entityKind === 'account' ? tr('账号目录') : tr('本站');
  return label + ' ' + (row.modelsError ? tr('待刷新') : row.modelCount);
}

/** 仅展示可识别的公开 API 路径。提示、复制、外链统一使用这个值。 */
export { safeSiteResourceUrl as safeUpstreamUrl } from '../../../../shared/urlNormalization.js';

/** 不把误粘贴的凭据发往搜索接口或放入页面链接。 */
export function sensitiveSearch(query: string): boolean {
  return /(?:^|\s)(?:bearer\s|sk-|sess-|AIza|[a-z0-9_-]{36,})|(?:token|key|secret|authorization)\s*[:=]/i.test(query);
}
