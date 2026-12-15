import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { ListingKind } from '../../../../shared/siteListings.js';
import { api, type SiteChannelSite, type SiteChannelRow } from '../../../api.js';
import { MobileCard, MobileField } from '../../../components/MobileCard.js';
import ModernSelect from '../../../components/ModernSelect.js';
import { PaginationBar } from '../../../components/PaginationBar.js';
import ResponsiveFilterPanel from '../../../components/ResponsiveFilterPanel.js';
import { useAsyncResource } from '../../../components/useAsyncResource.js';
import { clampPage, usePagination } from '../../../components/usePagination.js';
import { formInputStyle } from '../../../components/formStyles.js';
import { useIsMobile } from '../../../components/useIsMobile.js';
import { tr } from '../../../i18n.js';
import ChannelDetailModal from './ChannelDetailModal.js';
import { comparisonSummary } from './ModelComparison.js';
import { ResourceAddress, ResourceStatus, SourcePath } from './ResourceFields.js';
import ResourceToggleModal, { toggleLabel } from './ResourceToggleModal.js';
import { channelStatusLabel, entityKindLabel, sensitiveSearch } from './siteChannelLabels.js';

type Props = { site: SiteChannelSite; kind: ListingKind; syncVersion: number; onChanged: () => void };

export default function ResourcePanel({ site, kind, syncVersion, onChanged }: Props) {
  const mobile = useIsMobile();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [target, setTarget] = useState<SiteChannelRow | null>(null);
  const [params, setParams] = useSearchParams();
  const query = params.get('q') ?? '';
  const status = params.get('status') || undefined;
  const filter = params.get('source');
  const source = filter === 'manual' || filter === 'receipt' || filter === 'none' ? filter : undefined;
  const account = kind === 'account';
  const { page, pageSize, setPage, setPageSize } = usePagination({ total: null });
  const detailId = Number(params.get('channelId'));
  const invalidQuery = sensitiveSearch(query);
  const { data, loading, error, reload } = useAsyncResource((signal) => api.listSiteChannels(site.siteId, {
    q: query.trim() || undefined, status, source, page, pageSize,
  }, { signal }), { autoLoad: false, enabled: !invalidQuery });
  useEffect(() => { void reload(); }, [query, status, source, page, pageSize, syncVersion, reload]);
  useEffect(() => {
    if (data && !loading && data.page === page && page !== clampPage(page, pageSize, data.total)) setPage(clampPage(page, pageSize, data.total));
  }, [data, loading, page, pageSize, setPage]);
  const [rejected, setRejected] = useState(false);
  const update = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [name, value] of Object.entries(patch)) {
      if (value) next.set(name, value);
      else next.delete(name);
    }
    setParams(next, { replace: true });
  };
  const changed = () => { void reload(); onChanged(); };
  const statusOptions = ['enabled', 'disabled', 'auto-disabled', ...(account ? ['error', 'expired'] : []), 'missing'];
  const filters = (
    <div className="resource-filters">
      <label>{tr('搜索')}
        <input id="site-channel-search" type="search" value={invalidQuery ? '' : query} maxLength={100} style={formInputStyle} aria-label={account ? tr('搜索账号') : tr('搜索渠道')}
          placeholder={tr('名称 / 编号 / 分组 / 模型')} autoComplete="off" onChange={(event) => {
            const value = event.target.value;
            setRejected(sensitiveSearch(value));
            if (!sensitiveSearch(value)) update({ q: value, page: '' });
          }} />
        {(rejected || invalidQuery) && <span className="resource-warning">{tr('请勿搜索明文 Key')}</span>}
      </label>
      <div>{tr('状态')}
        <ModernSelect value={status ?? ''} aria-label={account ? tr('账号状态') : tr('渠道状态')}
          onChange={(value) => update({ status: value, page: '' })}
          options={[{ value: '', label: tr('全部状态') }, ...statusOptions.map((value) => ({ value, label: value === 'missing' ? tr('缺失') : channelStatusLabel(value) }))]} />
      </div>
      <div>{tr('上游来源')}
        <ModernSelect value={source ?? ''} aria-label={tr('上游来源')} onChange={(value) => update({ source: value, page: '' })}
          options={[{ value: '', label: tr('全部来源') }, { value: 'receipt', label: tr('Metapi 已投放') },
            { value: 'manual', label: tr('人工登记') }, { value: 'none', label: tr('来源未确认') }]} />
      </div>
    </div>
  );

  const renderRow = (row: SiteChannelRow) => {
    const open = (view = '') => update({ channelId: String(row.id), view });
    const info = [entityKindLabel(row.entityKind), '#' + row.externalId, row.platform, row.accountType,
      row.isMultiKey && tr('多 Key')].filter(Boolean).join(' · ');
    const statusCell = <ResourceStatus row={row} />;
    const url = <ResourceAddress row={row} />;
    const sources = row.sources.length
      ? row.sources.map((item) => <SourcePath key={item.id} source={item} />)
      : <span className="badge badge-muted">{tr('来源未确认')}</span>;
    const groups = <button type="button" className="btn btn-link btn-compact" title={row.groups.join('、')} onClick={() => open()}>
      {row.groups.length > 1 ? `${row.groups.length} ${tr('个组')}` : row.groups[0] || '—'}
    </button>;
    const models = <button type="button" className="btn btn-link btn-compact" onClick={() => open('models')}>
      {comparisonSummary(row)}
    </button>;
    const metrics = `${row.concurrency ?? '—'} / ${row.priority ?? '—'} / ${row.rateMultiplier != null ? row.rateMultiplier + '×' : '—'}`;
    const action = toggleLabel(row);
    const actions = <div className="resource-line">
      <button type="button" className="btn btn-ghost btn-compact" onClick={() => open()}>{tr('查看详情')}</button>
      {action && <button type="button" className="btn btn-link btn-compact" onClick={() => setTarget(row)}>{action}</button>}
    </div>;
    return mobile ? (
      <MobileCard key={row.id} title={row.name} subtitle={info} headerActions={statusCell} footerActions={actions}>
        <MobileField label={tr('上游 URL')} value={url} stacked />
        <MobileField label={tr('上游来源')} value={sources} stacked />
        <MobileField label={tr('本站投放组')} value={groups} />
        <MobileField label={tr('模型对比')} value={models} />
        {account && <MobileField label={tr('并发/优先级/倍率')} value={metrics} />}
      </MobileCard>
    ) : (
      <tr key={row.id} onClick={(event) => {
        if (!(event.target as Element).closest('a,button')) open();
      }}>
        <td><strong>{row.name}</strong><div className="resource-meta">{info}</div>
          {account && <div className="resource-meta" title={tr('并发/优先级/倍率')}>{metrics}</div>}</td>
        <td>{statusCell}</td><td>{url}</td><td>{sources}</td><td>{groups}</td><td>{models}</td><td>{actions}</td>
      </tr>
    );
  };
  const rows = invalidQuery ? [] : data?.items.filter((row) => row.siteId === site.siteId && row.entityKind === kind) ?? [];
  return (
    <>
      <ResponsiveFilterPanel isMobile={mobile} mobileOpen={filtersOpen} onMobileOpen={() => setFiltersOpen(true)}
        onMobileClose={() => setFiltersOpen(false)} mobileTitle={account ? tr('筛选账号') : tr('筛选渠道')}
        mobileContent={filters} desktopContent={<div className="toolbar">{filters}</div>} />
      {error && <div className="alert alert-error">{tr('加载资源失败')} <button className="btn btn-link" onClick={() => void reload()}>{tr('重试')}</button></div>}
      {loading && <p>{tr('加载资源…')}</p>}
      {!loading && !error && data && !rows.length && <div className="empty-state">{tr('没有匹配的资源，请同步或调整筛选条件。')}</div>}
      {!loading && !error && rows.length > 0 && (mobile
        ? <div className="mobile-card-list">{rows.map(renderRow)}</div>
        : <div className="table-container"><table className="data-table resource-table">
            <thead><tr><th>{tr('本站资源')}</th><th>{tr('状态')}</th><th>{tr('上游 URL')} ↗</th><th>{tr('上游来源 / Key')}</th>
              <th>{tr('本站投放组')}</th><th>{tr('模型对比')}</th><th>{tr('操作')}</th></tr></thead>
            <tbody>{rows.map(renderRow)}</tbody>
          </table></div>)}
      <PaginationBar page={page} pageSize={pageSize} total={data?.total ?? 0} labelPrefix={tr('资源')}
        onPageChange={setPage} onPageSizeChange={setPageSize} />
      {!target && Number.isSafeInteger(detailId) && detailId > 0 && <ChannelDetailModal key={detailId} site={site} id={detailId} kind={kind} modelsFirst={params.get('view') === 'models'}
        onClose={() => update({ channelId: '', view: '' })} onChanged={changed} onToggle={setTarget} />}
      {target && <ResourceToggleModal row={target} onClose={() => setTarget(null)} onChanged={changed} />}
    </>
  );
}
