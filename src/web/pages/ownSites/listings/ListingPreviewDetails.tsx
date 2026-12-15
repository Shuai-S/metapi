import type { ListingPreview } from '../../../../shared/siteListings.js';
import { tr } from '../../../i18n.js';
import { formatSyncTime, safeUpstreamUrl } from '../components/siteChannelLabels.js';

/** 新增和启停共用服务端预览。只展示待确认字段，不回显请求体。 */
export default function ListingPreviewDetails({ preview }: { preview: ListingPreview }) {
  const { action, groups, models, warnings } = preview;
  const create = action.action === 'create' ? action : null;
  return (
    <div style={{ display: 'grid', gap: 'var(--space-2)', overflowWrap: 'anywhere' }}>
      <div>{tr('目标站点')}：<strong>{preview.siteName} #{action.siteId}</strong></div>
      <div>{tr('资源名称')}：{preview.resourceName}</div>
      <div>{tr('上游 API 地址')}：{safeUpstreamUrl(preview.baseUrl) || tr('未知')}</div>
      <div>{tr('本站投放组')}：{groups.join('、') || tr('未知')}</div>
      <div>{tr('模型范围')}：{models.join('、') || tr('未知')}</div>
      {create && (
        <>
          <div>
            {create.platform
              ? `sub2api · ${create.platform} · ${tr('并发')} ${create.concurrency}`
              : `new-api · ${tr('渠道类型')} ${create.channelType} · ${tr('权重')} ${create.weight}`}
            {' · '}{tr('优先级')} {create.priority}
          </div>
          {create.mapping && Object.keys(create.mapping).length > 0 && (
            <div>{tr('模型映射')}：{Object.entries(create.mapping).map(([from, to]) => `${from} → ${to}`).join('、')}</div>
          )}
        </>
      )}
      <div>{tr('预览有效期至')}：{formatSyncTime(preview.expiresAt)}</div>
      {warnings.map((warning, index) => <div className="alert alert-warning" key={index}>{warning}</div>)}
    </div>
  );
}
