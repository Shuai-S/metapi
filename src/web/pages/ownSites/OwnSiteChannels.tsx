import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { ListingKind } from '../../../shared/siteListings.js';
import { api, type SiteChannelSite } from '../../api.js';
import ModernSelect from '../../components/ModernSelect.js';
import PageHeader from '../../components/PageHeader.js';
import { useToast } from '../../components/Toast.js';
import { useAsyncResource } from '../../components/useAsyncResource.js';
import { tr } from '../../i18n.js';
import ResourcePanel from './components/ResourcePanel.js';
import { formatSyncTime, safeUpstreamUrl, sourceCoverage, syncSummary } from './components/siteChannelLabels.js';
import ListingPanel from './listings/ListingPanel.js';
import { listingPlatform } from './listings/listingPlatforms.js';
import './ownSiteResources.css';

type Tab = ListingKind | 'listings';

function kindOf(site: SiteChannelSite): ListingKind | null {
  const platform = listingPlatform(site.platform);
  return platform ? (platform.account ? 'account' : 'channel') : null;
}

function SiteSummary({ site }: { site: SiteChannelSite }) {
  const kind = kindOf(site);
  const account = kind === 'account';
  const capabilities = site.credential?.capabilities;
  const readable = account ? capabilities?.accountsRead : capabilities?.channelsRead;
  const scope = readable == null ? tr('读取权限未探测') : readable ? tr('仅授权范围') : tr('无读取权限');
  return (
    <div className="resource-line resource-meta">
      <span>{tr('资源最近同步')}：{formatSyncTime(site.lastSyncedAt)} · {scope}</span>
      <span>{tr('已同步')} {site.channelCount - site.missingCount} · {sourceCoverage(site)}</span>
      <span>{tr('当前 Key 未核验')} · {!kind ? tr('当前平台不支持') : account ? tr('原站不提供在线读回') : tr('需原站验证')}</span>
    </div>
  );
}

export default function OwnSiteResources() {
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [syncing, setSyncing] = useState(false);
  const [syncVersion, setSyncVersion] = useState(0);
  const { data, loading, error, reload } = useAsyncResource((signal) => api.getSiteChannelSites({ signal }));
  const sites = data ?? [];
  const requested = sites.find((site) => String(site.siteId) === params.get('siteId'));
  const requestedTab = params.get('tab') ?? params.get('kind');
  const tab: Tab = requestedTab === 'listings' || requestedTab === 'channel' || requestedTab === 'account'
    ? requestedTab : requested ? kindOf(requested) ?? 'listings' : 'channel';
  const options = sites.filter((site) => tab === 'listings' || kindOf(site) === tab);
  const selected = requested && options.includes(requested) ? requested : null;
  const tabs: { id: Tab; label: string; count?: number }[] = [
    { id: 'channel', label: tr('本站渠道'), count: sites.filter((site) => kindOf(site) === 'channel').length },
    { id: 'account', label: tr('本站账号'), count: sites.filter((site) => kindOf(site) === 'account').length },
    { id: 'listings', label: tr('上架管理') },
  ];

  // 仅首次无目标进入只读列表时默认选站；指定目标无效或切换到不兼容的分类时必须重选。
  useEffect(() => {
    if (params.has('siteId') || params.has('channelId') || tab === 'listings' || !options.length) return;
    const next = new URLSearchParams(params);
    next.set('siteId', String(options[0].siteId));
    setParams(next, { replace: true });
  }, [params, tab, options, setParams]);

  const changeTarget = (nextTab: Tab, siteId: string | null) => {
    const next = new URLSearchParams(params);
    next.set('tab', nextTab);
    if (siteId != null) next.set('siteId', siteId);
    for (const key of ['kind', 'page', 'channelId', 'view']) next.delete(key);
    if (nextTab !== tab) {
      for (const key of ['q', 'model', 'pageSize', 'status', 'source', 'state']) next.delete(key);
    }
    setParams(next, { replace: true });
  };
  const refreshSites = () => { void reload({ silent: true }); };
  const sync = async () => {
    if (!selected?.credential || syncing) return;
    setSyncing(true);
    try {
      const result = await api.syncSiteChannelSite(selected.siteId);
      toast.success(`${selected.name} · ${syncSummary(result)}`);
      setSyncVersion((value) => value + 1);
      refreshSites();
    } catch (err) {
      toast.error(tr('同步失败') + '：' + (err instanceof Error ? err.message : tr('请稍后再试')));
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="own-resources">
      <PageHeader title={tr('本站资源')} description={tr('同步只读取可见配置。投放回执和人工登记不能证明当前 Key 未被替换。')}
        actions={<button type="button" className="btn btn-primary" disabled={!selected?.credential || !kindOf(selected) || syncing || !!error} onClick={sync}>
          {syncing ? tr('同步中…') : tr('立即同步')}
        </button>} />
      <div className="tabs" role="tablist" aria-label={tr('本站资源分类')}>
        {tabs.map(({ id, label, count }) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'tab active' : 'tab'}
            onClick={() => { if (tab !== id) changeTarget(id, params.get('siteId')); }}>
            {label}{count ? ` (${count})` : ''}
          </button>
        ))}
      </div>
      {loading && !data && <p>{tr('加载站点…')}</p>}
      {error && <div className="alert alert-error">{tr('加载自营站点失败')} <button className="btn btn-link" onClick={refreshSites}>{tr('重试')}</button></div>}
      {!error && data && options.length === 0 && (
        <div className="empty-state">
          <div className="empty-state-title">{!sites.length ? tr('还没有自营站点') : tr('当前分类没有适用的自营站点')}</div>
          <Link className="btn btn-primary" to="/own-sites">{tr('去配置自营站点')}</Link>
        </div>
      )}
      {options.length > 0 && (
        <div className="list-toolbar">
          <div className="resource-line">
            <span>{tr('目标站点')}</span>
            <div className="resource-select">
              <ModernSelect value={selected ? String(selected.siteId) : ''} onChange={(id) => changeTarget(tab, id)}
                options={options.map((site) => ({ value: String(site.siteId), label: `${site.name} #${site.siteId}`,
                  description: `${site.platform} · ${safeUpstreamUrl(site.url) ?? '—'}` }))}
                aria-label={tr('选择站点')} placeholder={tr('请选择目标站点')} searchable />
            </div>
            {selected && <SiteSummary site={selected} />}
          </div>
          {!selected && <span className="resource-warning">{params.has('siteId') ? tr('原目标不适用于当前分类，请重新选择站点。') : tr('请先选择目标站点。')}</span>}
        </div>
      )}
      {selected && !selected.credential && <div className="alert alert-warning">
        {tr('该站点还没有配置管理凭据，配置后才能同步资源。')} <Link to="/own-sites">{tr('去配置凭据')}</Link>
      </div>}
      {!error && selected?.credential && (tab === 'listings'
        ? <ListingPanel key={`${selected.siteId}:${syncVersion}`} siteId={selected.siteId} platform={selected.platform} onChanged={refreshSites} />
        : <ResourcePanel key={`${selected.siteId}:${tab}`} site={selected} kind={tab} syncVersion={syncVersion} onChanged={refreshSites} />)}
    </div>
  );
}
