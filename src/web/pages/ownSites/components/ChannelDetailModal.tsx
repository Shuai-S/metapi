import type { ListingKind } from '../../../../shared/siteListings.js';
import { api, type SiteChannelRow, type SiteChannelSite } from '../../../api.js';
import CenteredModal from '../../../components/CenteredModal.js';
import { useAsyncResource } from '../../../components/useAsyncResource.js';
import { tr } from '../../../i18n.js';
import ModelComparison from './ModelComparison.js';
import { ResourceAddress, ResourceStatus } from './ResourceFields.js';
import SourceRegistration from './SourceRegistration.js';
import { toggleLabel } from './ResourceToggleModal.js';
import { entityKindLabel, formatSyncTime } from './siteChannelLabels.js';

type Props = {
  id: number; site: SiteChannelSite; kind: ListingKind; modelsFirst: boolean;
  onClose: () => void; onChanged: () => void;
  onToggle: (row: SiteChannelRow) => void;
};

export default function ChannelDetailModal({ id, site, kind, modelsFirst, onClose, onChanged, onToggle }: Props) {
  const { data: row, loading, error, reload } = useAsyncResource(async (signal) => {
    const detail = await api.getSiteChannel(id, { signal });
    if (detail.siteId !== site.siteId || detail.id !== id || detail.entityKind !== kind) {
      throw new Error(tr('资源与目标站点或分类不符，请核对链接'));
    }
    return detail;
  });
  const models = row && <ModelComparison row={row} />;
  return (
    <CenteredModal open title={`${site.name} #${site.siteId} · ${row?.name ?? tr('资源详情')}`} onClose={onClose} maxWidth={900}
      footer={<>
        {!loading && !error && row && toggleLabel(row) && (
          <button type="button" className="btn btn-ghost" onClick={() => onToggle(row)}>{toggleLabel(row)}</button>
        )}
        <button type="button" className="btn btn-ghost" disabled={loading} onClick={() => void reload()}>{tr('刷新快照')}</button>
        <button type="button" className="btn btn-primary" onClick={onClose}>{tr('关闭')}</button>
      </>}>
      {loading && <p>{tr('加载详情…')}</p>}
      {error && <div className="alert alert-error">{error.message}</div>}
      {!loading && !error && row && <div className="resource-detail">
        <div className="resource-line">
          <strong>{entityKindLabel(kind)} #{row.externalId} · {row.name}</strong>
          <ResourceStatus row={row} />
          <span className="resource-meta">{tr('最近出现')} {formatSyncTime(row.lastSeenAt)}</span>
        </div>
        {row.syncState === 'missing' && <span className="resource-warning">{tr('远端资源缺失，仅保留上次快照。')}</span>}
        {modelsFirst && models}
        <div className="resource-section">
          <div>{tr('本站投放组')}：{row.groups.join('、') || '—'}</div>
          <div>{tr('上游 URL')}：<ResourceAddress row={row} /></div>
          {kind === 'account' ? <>
            <div>{tr('平台 / 类型')}：{row.platform || '—'} / {row.accountType || '—'}</div>
            <div>{tr('并发/优先级/倍率')}：{row.concurrency ?? '—'} / {row.priority ?? '—'} / {row.rateMultiplier ?? '—'}</div>
            <div>{tr('最近使用')}：{formatSyncTime(row.lastUsedAt)}</div>
          </> : <div>{tr('计费模式')}：{row.billingMode || '—'}</div>}
        </div>
        <SourceRegistration row={row} siteName={site.name} onChanged={() => { void reload(); onChanged(); }} />
        {!modelsFirst && models}
      </div>}
    </CenteredModal>
  );
}
