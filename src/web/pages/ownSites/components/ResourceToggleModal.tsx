import { useRef, useState } from 'react';
import type { ListingResult, ListingToggle } from '../../../../shared/siteListings.js';
import { api, type SiteChannelRow } from '../../../api.js';
import CenteredModal from '../../../components/CenteredModal.js';
import { useAsyncResource } from '../../../components/useAsyncResource.js';
import { tr } from '../../../i18n.js';
import ListingPreviewDetails from '../listings/ListingPreviewDetails.js';
import { entityKindLabel } from './siteChannelLabels.js';

function toggleAction(row: SiteChannelRow): ListingToggle['action'] | null {
  if (row.syncState !== 'present' || row.isMultiKey || row.sources.some((source) => source.stale)) return null;
  if (row.entityKind === 'account') {
    if (row.status !== 'enabled' || row.schedulable == null || (row.cooldownUntil && !(Date.parse(row.cooldownUntil) <= Date.now()))) return null;
    return row.schedulable ? 'disable' : 'enable';
  }
  if (row.entityKind !== 'channel') return null;
  return row.status === 'enabled' ? 'disable' : row.status === 'disabled' ? 'enable' : null;
}

export function toggleLabel(row: SiteChannelRow): string | null {
  const action = toggleAction(row);
  if (!action) return null;
  if (row.entityKind === 'account') return action === 'disable' ? tr('暂停调度') : tr('恢复调度');
  return action === 'disable' ? tr('停用此渠道') : tr('恢复此渠道');
}

type Props = { row: SiteChannelRow; onClose: () => void; onChanged: () => void };

/** 仅由用户点击具体行的操作打开。关闭即丢弃计划，执行结果不明也不可复用。 */
export default function ResourceToggleModal({ row, onClose, onChanged }: Props) {
  const action = toggleAction(row);
  const label = toggleLabel(row);
  const [executing, setExecuting] = useState(false);
  const [result, setResult] = useState<ListingResult | null>(null);
  const submitted = useRef(false);
  const { data: preview, loading, error } = useAsyncResource(async () => {
    if (!action) throw new Error(tr('资源不支持此操作'));
    const plan = await api.previewListing({ action, siteId: row.siteId, siteChannelId: row.id });
    if (!plan.planId || plan.action.action !== action || plan.action.siteId !== row.siteId || plan.action.siteChannelId !== row.id) {
      throw new Error(tr('预览与目标不一致，请重新同步'));
    }
    return plan;
  });
  const execute = async () => {
    if (!preview || submitted.current) return;
    submitted.current = true;
    if (!(Date.parse(preview.expiresAt) > Date.now())) {
      setResult({ status: 'failed', message: tr('预览已失效，请关闭后重新预览') });
      return;
    }
    setExecuting(true);
    try {
      setResult(await api.executeListing(preview.planId));
    } catch {
      setResult({ status: 'pending', message: tr('执行结果待核对，请先同步并核实原站状态，不要重复操作。') });
    } finally {
      setExecuting(false);
      onChanged();
    }
  };
  return (
    <CenteredModal open title={`${tr('操作预览')} · ${label}`} maxWidth={580} showCloseButton={!executing}
      onClose={() => { if (!executing) onClose(); }} footer={<>
        <button type="button" className="btn btn-ghost" disabled={executing} onClick={onClose}>{tr('关闭')}</button>
        {preview && !result && <button type="button" className="btn btn-primary" disabled={executing} onClick={execute}>
          {executing ? tr('执行中…') : tr('确认') + label}
        </button>}
      </>}>
      <div className="resource-section">
        <strong>{entityKindLabel(row.entityKind)} #{row.externalId} · {row.name}</strong>
        {loading && <span>{tr('复查资源中…')}</span>}
        {error && <div className="alert alert-error">{error.message}</div>}
        {preview && <>
          <ListingPreviewDetails preview={preview} />
          <div className="resource-warning">{tr('当前 Key 不可复核。操作影响上述整个资源的所有投放组与模型，保留配置及上游令牌。')}</div>
        </>}
        {result && <div role="status" className={'alert alert-' + (result.status === 'succeeded' ? 'success' : result.status === 'pending' ? 'warning' : 'error')}>
          {result.status === 'succeeded' ? tr('操作成功') : result.status === 'pending' ? tr('结果待核对') : tr('操作失败')}：{result.message}
        </div>}
      </div>
    </CenteredModal>
  );
}
