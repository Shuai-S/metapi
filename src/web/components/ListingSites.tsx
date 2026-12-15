import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import type { ListingScope, ListingSiteSummary } from '../../shared/siteListings.js';
import { api } from '../api.js';
import CenteredModal from './CenteredModal.js';
import { MobileField } from './MobileCard.js';
import ModernSelect from './ModernSelect.js';
import './ListingSites.css';

type Origin = { scope: ListingScope; upstreamSiteId?: number; accountId?: number };

function scopeKey(scope: ListingScope) {
  if ('accountId' in scope) return JSON.stringify(['account', scope.accountId, scope.groupValue]);
  return JSON.stringify(scope);
}

function listingPath(siteId: number, origin: Origin) {
  const params = new URLSearchParams({ tab: 'listings', siteId: String(siteId) });
  const { scope } = origin;
  const upstreamSiteId = 'upstreamSiteId' in scope ? scope.upstreamSiteId : origin.upstreamSiteId;
  const accountId = 'accountId' in scope ? scope.accountId : origin.accountId;
  if (upstreamSiteId) params.set('upstreamSiteId', String(upstreamSiteId));
  if (accountId) params.set('accountId', String(accountId));
  if ('groupId' in scope) params.set('groupId', String(scope.groupId));
  if ('groupValue' in scope && scope.groupValue !== undefined) params.set('groupValue', scope.groupValue);
  if ('tokenId' in scope) params.set('tokenId', String(scope.tokenId));
  return `/own-sites/resources?${params}`;
}

function hasRecord(site: ListingSiteSummary) {
  return site.recorded > 0 || site.pending > 0 || !!site.unavailableRecorded;
}

function describeSite(site: ListingSiteSummary) {
  if (!site.total && !hasRecord(site)) return '—';
  if (!hasRecord(site)) return '无投放记录';
  return [
    site.recorded && `有记录 ${site.recorded}/${site.total}`,
    site.enabled && `开启 ${site.enabled}`,
    site.disabled && `停用 ${site.disabled}`,
    site.pending && `待核对 ${site.pending}`,
    site.unavailableRecorded && `来源不可用 ${site.unavailableRecorded}`,
  ].filter(Boolean).join(' · ');
}

const filters = [
  { value: 'all', label: '全部状态' },
  { value: 'recorded', label: '有记录' },
  { value: 'enabled', label: '开启' },
  { value: 'disabled', label: '停用' },
  { value: 'pending', label: '待核对' },
  { value: 'none', label: '无投放记录' },
];

type LinkProps = { origin: Origin; onLeave: () => void };
type SitesProps = LinkProps & { sites: ListingSiteSummary[] };

function SiteLink({ site, origin, onLeave }: LinkProps & { site: ListingSiteSummary }) {
  const label = `${site.siteName} #${site.siteId} · ${describeSite(site)}`;
  return (
    <Link
      to={listingPath(site.siteId, origin)}
      onClick={onLeave}
      className={`listing-site-link badge ${site.pending || site.unavailableRecorded ? 'badge-warning' : site.recorded ? 'badge-info' : 'badge-muted'}`}
      title={`${label}（当前 Key 未核验）`}
    >
      <span translate="no">{label}</span>
    </Link>
  );
}

function AllSites({ sites, origin, onLeave, close }: SitesProps & { close: () => void }) {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');
  const keyword = search.trim().toLowerCase();
  const visible = sites.filter((site) => {
    if (!`${site.siteName} #${site.siteId}`.toLowerCase().includes(keyword)) return false;
    if (status === 'none') return site.total > 0 && !hasRecord(site);
    if (status === 'pending') return site.pending > 0 || (site.total > 0 && !hasRecord(site));
    if (status === 'recorded') return site.recorded > 0 || !!site.unavailableRecorded;
    if (status === 'enabled' || status === 'disabled') return site[status] > 0;
    return true;
  });
  return (
    <CenteredModal open title="全部自营站点" onClose={close} closeOnEscape closeOnBackdrop maxWidth={560}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <input type="search" aria-label="搜索自营站点" placeholder="搜索站点名称或 ID"
          style={{ flex: '1 1 180px', minWidth: 0 }} value={search} onChange={(event) => setSearch(event.target.value)} />
        <ModernSelect aria-label="投放状态" value={status} onChange={setStatus} options={filters} />
      </div>
      <p style={{ fontSize: 12, color: 'var(--color-text-muted)', whiteSpace: 'normal' }}>
        按可用 Key 去重统计投放回执和人工登记，不可用来源另列。开启与停用指资源状态。当前 Key 未核验，无投放记录也可能已在原站使用。
      </p>
      <div style={{ display: 'grid', gap: 10, justifyItems: 'start', maxHeight: '48vh', overflowY: 'auto' }}>
        {visible.map((site) => <SiteLink key={site.siteId} site={site} origin={origin} onLeave={onLeave} />)}
        {visible.length === 0 && <span>没有符合条件的站点</span>}
      </div>
    </CenteredModal>
  );
}

function ListingSites({ sites, origin, onLeave, mobile }: SitesProps & { mobile: boolean }) {
  const [open, setOpen] = useState(false);
  if (!sites.length) return <Link to="/own-sites" onClick={onLeave}>添加自营站点</Link>;
  const preview = sites.slice(0, mobile ? 1 : 2);
  const other = sites.length - preview.length;
  return (
    <div className="listing-sites">
      {preview.map((site) => <SiteLink key={site.siteId} site={site} origin={origin} onLeave={onLeave} />)}
      <button type="button" className="btn btn-link btn-link-info" style={{ fontSize: 12 }} onClick={() => setOpen(true)}>
        {other > 0 ? `+${other} · ` : ''}全部站点
        {!hasRecord(sites[0]) && sites[0].total > 0 ? ` · 待核对 ${sites.length} 站` : ''}
      </button>
      {open && <AllSites sites={sites} origin={origin} onLeave={onLeave} close={() => setOpen(false)} />}
    </div>
  );
}

const BATCH_LIMIT = 200;
type Batch = { scopes: ListingScope[]; sitesByScope: Map<string, ListingSiteSummary[]> };

// 只保留最近一次离开列表时的滚动位置；路由返回后等异步标签撑开行高再还原。
let returnScroll: { key: string; top: number } | undefined;

/** 按页面一次收集全部来源。选择器仅返回定位所需字段，不发送行对象。 */
export function useListingSites<Row>(rows: Row[], mobile: boolean, getOrigin: (row: Row) => Origin | null) {
  const { key } = useLocation();
  const scopes = useMemo(() => {
    const unique = new Map<string, ListingScope>();
    for (const row of rows) {
      const origin = getOrigin(row);
      if (origin) unique.set(scopeKey(origin.scope), origin.scope);
    }
    return Array.from(unique.values());
  }, [rows, getOrigin]);
  const [batch, setBatch] = useState<Batch>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!scopes.length) return;
    const controller = new AbortController();
    async function load() {
      const sitesByScope = new Map<string, ListingSiteSummary[]>();
      for (let start = 0; start < scopes.length; start += BATCH_LIMIT) {
        try {
          const summaries = await api.getListingSummaries(scopes.slice(start, start + BATCH_LIMIT), { signal: controller.signal });
          if (controller.signal.aborted) return;
          for (const { scope, ownSites } of summaries) {
            sitesByScope.set(scopeKey(scope), [...ownSites].sort((a, b) => Number(hasRecord(b)) - Number(hasRecord(a))));
          }
        } catch {
          // 缺失的范围显示重试入口；不能把查询失败当成没有自营站点。
          if (controller.signal.aborted) return;
        }
      }
      setBatch({ scopes, sitesByScope });
    }
    void load();
    return () => controller.abort();
  }, [scopes, retry]);

  const loaded = batch?.scopes === scopes;
  useLayoutEffect(() => {
    if (!loaded || typeof window === 'undefined') return;
    if (returnScroll?.key === key) {
      window.scrollTo({ top: returnScroll.top });
      returnScroll = undefined;
    } else if (mobile) {
      document.querySelector('.mobile-card.row-focus-highlight')?.scrollIntoView?.({ block: 'center' });
    }
  }, [loaded, key, mobile]);
  function onLeave() {
    if (typeof window !== 'undefined') returnScroll = { key, top: window.scrollY };
  }

  return (row: Row) => {
    const origin = getOrigin(row);
    const sites = origin && batch?.sitesByScope.get(scopeKey(origin.scope));
    const content = !origin ? '—' : !loaded ? '加载中…' : sites ? (
      <ListingSites sites={sites} mobile={mobile} origin={origin} onLeave={onLeave} />
    ) : (
      <button type="button" className="btn btn-link" onClick={() => { setBatch(undefined); setRetry((n) => n + 1); }}>
        查询失败，重试
      </button>
    );
    return mobile
      ? <MobileField label="自营站点" stacked value={content} />
      : <td onClick={(event) => event.stopPropagation()}>{content}</td>;
  };
}
