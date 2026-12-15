import { useEffect, useState, type ReactNode } from 'react';
import { api, type SiteChannelDetail, type SiteChannelLink } from '../../../api.js';
import CenteredModal from '../../../components/CenteredModal.js';
import { formFieldLabelStyle, formInputStyle } from '../../../components/formStyles.js';
import { useToast } from '../../../components/Toast.js';
import { tr } from '../../../i18n.js';
import { channelStatusLabel, entityKindLabel, linkBadgeClass, linkMatchLabel, linkStatusLabel } from './siteChannelLabels.js';

type ChannelDetailModalProps = {
  siteId: number | null;
  channel: SiteChannelDetail | null;
  loading: boolean;
  onClose: () => void;
  onChanged: () => Promise<void> | void;
};


function Field({ label, value }: { label: ReactNode; value: ReactNode }) {
  return (
    <div>
      <div style={{ fontSize: 'var(--font-size-meta)', color: 'var(--color-text-muted)' }}>{label}</div>
      <div style={{ fontSize: 'var(--font-size-body)', color: 'var(--color-text-primary)', wordBreak: 'break-word' }}>{value}</div>
    </div>
  );
}

const sectionTitleStyle = {
  margin: '0 0 var(--space-2)',
  fontSize: 'var(--font-size-label)',
  fontWeight: 600,
  color: 'var(--color-text-primary)',
} as const;

function JsonBlock({ label, value }: { label: string; value: unknown }) {
  if (value == null) return null;
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return (
    <details style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', padding: 'var(--space-2)' }}>
      <summary style={{ cursor: 'pointer', fontSize: 'var(--font-size-label)', fontWeight: 600 }}>{label}</summary>
      <pre style={{ margin: 'var(--space-2) 0 0', maxHeight: 260, overflow: 'auto', fontSize: 'var(--font-size-meta)', fontFamily: 'var(--font-mono)', whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{text}</pre>
    </details>
  );
}

/** 资源（渠道/账号）详情与关联管理：raw/pricing 只读展示，关联动作回写后由页面刷新列表。 */
export default function ChannelDetailModal({ siteId, channel, loading, onClose, onChanged }: ChannelDetailModalProps) {
  const toast = useToast();
  const [busyLinkId, setBusyLinkId] = useState<number | null>(null);
  const [manualGroupId, setManualGroupId] = useState('');
  const [manualNote, setManualNote] = useState('');
  const [manualSaving, setManualSaving] = useState(false);
  const [reconciling, setReconciling] = useState(false);

  useEffect(() => {
    setManualGroupId('');
    setManualNote('');
    setBusyLinkId(null);
  }, [channel?.id]);

  const fail = (message: string, error: unknown) => {
    const detail = error instanceof Error ? error.message : String(error);
    toast.error(detail ? message + '：' + detail : message);
  };

  const changeLinkStatus = async (link: SiteChannelLink, status: 'active' | 'rejected') => {
    setBusyLinkId(link.id);
    try {
      await api.patchSiteChannelLink(link.id, { status });
      toast.success(status === 'active' ? tr('已启用关联') : tr('已撤销关联'));
      await onChanged();
    } catch (error) {
      fail(tr('更新关联失败'), error);
    } finally {
      setBusyLinkId(null);
    }
  };

  const handleCreateLink = async () => {
    if (!channel) return;
    const tokenGroupId = Number(manualGroupId);
    if (!Number.isInteger(tokenGroupId) || tokenGroupId <= 0) {
      toast.error(tr('请输入有效的上游分组 ID'));
      return;
    }
    setManualSaving(true);
    try {
      await api.createSiteChannelLink({
        siteChannelId: channel.id,
        tokenGroupId,
        note: manualNote.trim() || undefined,
      });
      setManualGroupId('');
      setManualNote('');
      toast.success(tr('已创建手工关联'));
      await onChanged();
    } catch (error) {
      fail(tr('创建关联失败'), error);
    } finally {
      setManualSaving(false);
    }
  };

  const handleReconcile = async () => {
    if (!siteId) return;
    setReconciling(true);
    try {
      const result = await api.reconcileSiteChannelLinks(siteId);
      toast.success(tr('已重算自动关联') + '：' + tr('关联') + ' ' + result.linked + ' / ' + tr('建议') + ' ' + result.suggested + ' / ' + tr('孤立') + ' ' + result.orphaned);
      await onChanged();
    } catch (error) {
      fail(tr('重算自动关联失败'), error);
    } finally {
      setReconciling(false);
    }
  };

  const links = channel?.links ?? [];

  return (
    <CenteredModal
      open={channel != null}
      onClose={onClose}
      title={channel ? channel.name : tr('资源详情')}
      maxWidth={820}
      footer={(
        <div style={{ display: 'flex', width: '100%', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-2)' }}>
          <button type="button" className="btn btn-ghost" onClick={() => void handleReconcile()} disabled={reconciling || !siteId}>
            {reconciling ? tr('重算中…') : tr('重算自动关联')}
          </button>
          <button type="button" className="btn btn-primary" onClick={onClose}>
            {tr('关闭')}
          </button>
        </div>
      )}
    >
      {channel ? (
        <div style={{ display: 'grid', gap: 'var(--space-4)' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 'var(--space-3)' }}>
            <Field label={tr('类型')} value={entityKindLabel(channel.entityKind)} />
            <Field label={tr('状态')} value={channelStatusLabel(channel.status)} />
            <Field label={tr('外部 ID')} value={channel.externalId || '-'} />
            <Field label={tr('Missing 轮次')} value={channel.missingRounds || 0} />
            <Field label={tr('密钥')} value={channel.keyMasked || '-'} />
            <Field label={tr('计费模式')} value={channel.billingMode || '-'} />
            <Field label={tr('最近出现')} value={channel.lastSeenAt ? new Date(channel.lastSeenAt).toLocaleString() : '-'} />
            <Field label={tr('分组')} value={channel.groups.length > 0 ? channel.groups.join('、') : '-'} />
            {channel.entityKind === 'account' ? (
              <>
                <Field label={tr('平台')} value={channel.platform || '-'} />
                <Field label={tr('账号类型')} value={channel.accountType || '-'} />
                <Field label={tr('并发')} value={channel.concurrency ?? '-'} />
                <Field label={tr('优先级')} value={channel.priority ?? '-'} />
                <Field label={tr('倍率')} value={channel.rateMultiplier != null ? channel.rateMultiplier + '×' : '-'} />
                <Field label={tr('可调度')} value={channel.schedulable == null ? '-' : channel.schedulable ? tr('是') : tr('否')} />
                <Field label={tr('冷却到期')} value={channel.cooldownUntil ? new Date(channel.cooldownUntil).toLocaleString() : '-'} />
                <Field label={tr('最近使用')} value={channel.lastUsedAt ? new Date(channel.lastUsedAt).toLocaleString() : '-'} />
                <Field label={tr('模型更新时间')} value={channel.modelsFetchedAt ? new Date(channel.modelsFetchedAt).toLocaleString() : '-'} />
              </>
            ) : null}
          </div>

          {channel.entityKind === 'account' && channel.modelsError ? (
            <div className="alert alert-warning">
              {tr('账号模型拉取失败：') + channel.modelsError}
            </div>
          ) : null}

          {channel.syncState === 'missing' ? (
            <div className="alert alert-warning">
              {tr('上游已删除：该资源连续缺失') + ' ' + (channel.missingRounds || 0) + ' ' + tr('轮同步，仅保留本地快照。')}
            </div>
          ) : null}

          <section>
            <h4 style={sectionTitleStyle}>{tr('关联上游分组')}</h4>
            {links.length === 0 ? (
              <div style={{ padding: 'var(--space-3)', border: '1px dashed var(--color-border)', borderRadius: 'var(--radius-sm)', color: 'var(--color-text-muted)', fontSize: 'var(--font-size-meta)' }}>
                {tr('暂无关联')}
              </div>
            ) : (
              <div style={{ display: 'grid', gap: 'var(--space-1)' }}>
                {links.map((link) => (
                  <div
                    key={link.id}
                    style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', padding: 'var(--space-2) 0', borderBottom: '1px solid var(--color-border-light)' }}
                  >
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', minWidth: 0 }}>
                      <span style={{ fontWeight: 600 }}>{link.groupLabel || '#' + link.tokenGroupId}</span>
                      <span style={{ fontSize: 'var(--font-size-meta)', color: 'var(--color-text-muted)' }}>{'#' + link.tokenGroupId}</span>
                      <span className={linkBadgeClass(link)}>{linkMatchLabel(link)}</span>
                      <span className={linkBadgeClass(link)}>{linkStatusLabel(link)}</span>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      {link.status === 'rejected' ? (
                        <button type="button" className="btn btn-link btn-compact" disabled={busyLinkId === link.id} onClick={() => void changeLinkStatus(link, 'active')}>
                          {tr('恢复')}
                        </button>
                      ) : (
                        <button type="button" className="btn btn-link-danger btn-compact" disabled={busyLinkId === link.id} onClick={() => void changeLinkStatus(link, 'rejected')}>
                          {tr('撤销')}
                        </button>
                      )}
                      {link.status === 'suggested' ? (
                        <button type="button" className="btn btn-link btn-compact" disabled={busyLinkId === link.id} onClick={() => void changeLinkStatus(link, 'active')}>
                          {tr('采纳')}
                        </button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'flex-end', marginTop: 'var(--space-3)' }}>
              <div>
                <label htmlFor="site-channel-manual-group" style={formFieldLabelStyle}>{tr('上游分组 ID')}</label>
                <input
                  id="site-channel-manual-group"
                  type="number"
                  min={1}
                  value={manualGroupId}
                  onChange={(event) => setManualGroupId(event.target.value)}
                  style={{ ...formInputStyle, width: 160 }}
                  aria-label={tr('上游分组 ID')}
                />
              </div>
              <div style={{ flex: '1 1 200px' }}>
                <label htmlFor="site-channel-manual-note" style={formFieldLabelStyle}>{tr('备注')}</label>
                <input
                  id="site-channel-manual-note"
                  value={manualNote}
                  onChange={(event) => setManualNote(event.target.value)}
                  style={formInputStyle}
                  aria-label={tr('备注')}
                />
              </div>
              <button type="button" className="btn btn-primary" onClick={() => void handleCreateLink()} disabled={manualSaving}>
                {manualSaving ? tr('关联中…') : tr('手工关联')}
              </button>
            </div>
            <div style={{ marginTop: 'var(--space-1)', fontSize: 'var(--font-size-meta)', color: 'var(--color-text-muted)' }}>
              {tr('分组列表接口尚未提供可选项，手工关联请直接填写上游 tokenGroupId；等分组选择接口补齐后替换为下拉。')}
            </div>
          </section>

          <JsonBlock label={tr('pricing')} value={channel.pricing} />
          <JsonBlock label={tr('原始 JSON')} value={channel.raw} />
        </div>
      ) : null}
      {loading ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', marginTop: 'var(--space-3)', color: 'var(--color-text-muted)' }}>
          <span className="spinner spinner-sm" />
          {tr('加载详情…')}
        </div>
      ) : null}
    </CenteredModal>
  );
}