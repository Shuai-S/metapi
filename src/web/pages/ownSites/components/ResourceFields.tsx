import { Link } from 'react-router-dom';
import type { ListingLink } from '../../../../shared/siteListings.js';
import type { SiteChannelRow } from '../../../api.js';
import { copyToClipboard } from '../../../browser.js';
import { useToast } from '../../../components/Toast.js';
import { buildAccountFocusPath, buildSiteFocusPath, buildTokenFocusPath } from '../../../domain/navigationFocus.js';
import { tr } from '../../../i18n.js';
import { channelStatusLabel, cooldownLabel, formatSyncTime, safeUpstreamUrl, sourceLabel } from './siteChannelLabels.js';

export function CopyName({ value, label }: { value: string; label: string }) {
  const toast = useToast();
  return (
    <button type="button" className="btn btn-link btn-compact" aria-label={label}
      onClick={() => void copyToClipboard(value).then(() => toast.success(tr('已复制')), () => toast.error(tr('复制失败')))}>
      {tr('复制')}
    </button>
  );
}

function Endpoint({ url }: { url: string }) {
  return (
    <span className="resource-url">
      <a href={url} title={url} target="_blank" rel="noopener noreferrer">{url} ↗</a>
      <CopyName value={url} label={tr('复制地址')} />
    </span>
  );
}

export function ResourceAddress({ row }: { row: SiteChannelRow }) {
  const url = safeUpstreamUrl(row.upstreamUrl);
  const endpoints = Object.entries(row.protocolUrls ?? {}).flatMap(([protocol, value]) => {
    const address = safeUpstreamUrl(value);
    return address ? [{ protocol, address }] : [];
  });
  const registered = new Set(row.sources.map((source) => safeUpstreamUrl(source.upstreamUrl)).filter((v): v is string => !!v));
  if (url) registered.delete(url);
  for (const { address } of endpoints) registered.delete(address);
  return (
    <div className="resource-stack">
      {url ? <Endpoint url={url} /> : !endpoints.length && <span className="resource-meta">{row.entityKind === 'account' ? tr('地址未知') : tr('默认地址未解析')}</span>}
      {endpoints.map(({ protocol, address }) => (
        <div key={protocol}><span className="resource-meta">{protocol} </span><Endpoint url={address} /></div>
      ))}
      {(url || endpoints.length > 0) && registered.size > 0 && <span className="resource-warning">{tr('地址待核对')}</span>}
      {Array.from(registered).map((address) => (
        <div key={address}><span className="resource-meta">{tr('上游登记地址')} </span><Endpoint url={address} /></div>
      ))}
    </div>
  );
}

export function SourcePath({ source, detailed = false }: { source: ListingLink; detailed?: boolean }) {
  const groupParams = new URLSearchParams({ siteId: String(source.upstreamSiteId), accountId: String(source.accountId) });
  if (source.groupId) groupParams.set('groupId', String(source.groupId));
  else if (source.groupValue) groupParams.set('groupValue', source.groupValue);
  return (
    <div className="resource-stack">
      <div className="resource-path">
        {source.stale ? <span>{source.upstreamSiteName} / {source.accountName} · {source.tokenName}</span> : <>
          <Link to={buildSiteFocusPath(source.upstreamSiteId)}>{source.upstreamSiteName}</Link> /{' '}
          <Link to={`${buildAccountFocusPath(source.accountId)}&q=%23${source.accountId}&hideDisabled=0`}>{source.accountName}</Link> /{' '}
          {source.groupId || source.groupValue
            ? <Link to={`/accounts/groups?${groupParams}`}>{source.groupName || source.groupValue || '#' + source.groupId}</Link>
            : tr('未绑定')} ·{' '}
          <Link to={`${buildTokenFocusPath(source.tokenId)}&accountId=${source.accountId}&tokenId=${source.tokenId}`}>{source.tokenName} #{source.tokenId}</Link>
        </>}
      </div>
      <div>
        <span className={source.stale ? 'badge badge-warning' : 'badge badge-info'}>{sourceLabel(source.source)}</span>
        {source.stale && <span className="resource-warning"> · {tr('来源已变化，待核对')}</span>}
        {!source.usable && <span className="resource-warning"> · {tr('令牌不可用')}</span>}
      </div>
      {detailed && <span className="resource-meta">{tr('记录时间')} {formatSyncTime(source.createdAt)} · {tr('令牌版本')} {source.tokenRevision}</span>}
    </div>
  );
}

function statusBadgeClass(status: string): string {
  if (status === 'enabled' || status === 'active') return 'badge badge-success';
  if (status === 'disabled') return 'badge badge-muted';
  if (status === 'error') return 'badge badge-error';
  return 'badge badge-warning';
}

export function ResourceStatus({ row }: { row: SiteChannelRow }) {
  if (row.syncState === 'missing') return <span className="badge badge-error">{tr('缺失')} · {row.missingRounds} {tr('轮')}</span>;
  return (
    <div className="resource-stack">
      <span className={statusBadgeClass(row.status)}>{channelStatusLabel(row.status)}</span>
      {row.entityKind === 'account' && <span className="resource-meta">
        {row.schedulable == null ? tr('调度状态未知') : row.schedulable ? tr('可调度') : tr('不可调度')}
      </span>}
      {row.cooldownUntil && <span className="resource-warning">{cooldownLabel(row.cooldownUntil)}</span>}
    </div>
  );
}
