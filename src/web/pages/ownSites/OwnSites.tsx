import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, type SiteChannelCredentialInput, type SiteChannelSite } from '../../api.js';
import { BrandGlyph } from '../../components/BrandIcon.js';
import DeleteConfirmModal from '../../components/DeleteConfirmModal.js';
import { MobileCard, MobileField } from '../../components/MobileCard.js';
import PageHeader from '../../components/PageHeader.js';
import { useToast } from '../../components/Toast.js';
import { isAbortError } from '../../components/useAsyncResource.js';
import { useIsMobile } from '../../components/useIsMobile.js';
import { tr } from '../../i18n.js';
import RowActionMenu from '../../components/RowActionMenu.js';
import CredentialModal from './components/CredentialModal.js';
import OwnSiteCreateModal, { type OwnSiteCreateInput } from './components/OwnSiteCreateModal.js';

function formatTime(value?: string | null): string {
  if (!value) return '—';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? '—' : parsed.toLocaleString();
}

function CredentialBadge({ site }: { site: SiteChannelSite }) {
  const credential = site.credential;
  if (!credential) {
    return <span className="badge badge-muted">{tr('未配置')}</span>;
  }
  let statusText: string = credential.status;
  let statusClass = 'badge badge-warning';
  if (credential.status === 'verified') {
    statusText = tr('已验证');
    statusClass = 'badge badge-success';
  } else if (credential.status === 'invalid') {
    statusText = tr('失效');
    statusClass = 'badge badge-error';
  } else if (credential.status === 'unverified') {
    statusText = tr('待验证');
  }
  const capabilities = credential.capabilities;
  const capabilityRows = [
    { label: tr('账号读取'), value: capabilities?.accountsRead },
    { label: tr('用户读取'), value: capabilities?.usersRead },
    { label: tr('渠道读取'), value: capabilities?.channelsRead },
  ];
  const checkedRows = capabilityRows.filter((row) => typeof row.value === 'boolean');
  const allowedRows = checkedRows.filter((row) => row.value === true);
  const deniedRows = checkedRows.filter((row) => row.value === false);
  let capabilityLabel = tr('权限未探测');
  let capabilityClass = 'badge badge-muted';
  if (allowedRows.length > 0 && deniedRows.length === 0) {
    capabilityLabel = tr('权限充足');
    capabilityClass = 'badge badge-success';
  } else if (checkedRows.length > 0 && allowedRows.length === 0) {
    capabilityLabel = tr('无权限');
    capabilityClass = 'badge badge-error';
  } else if (deniedRows.length > 0) {
    capabilityLabel = tr('权限受限');
    capabilityClass = 'badge badge-warning';
  }
  const capabilityHint = capabilityRows
    .map((row) => row.label + ': ' + (typeof row.value === 'boolean' ? (row.value ? '✓' : '✕') : '—'))
    .join(' · ');
  return (
    <div style={{ display: 'grid', gap: 2 }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <span className={statusClass}>{statusText}</span>
        {credential.secretMasked ? (
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--font-size-meta)', color: 'var(--color-text-muted)' }}>
            {credential.secretMasked}
          </span>
        ) : null}
        <span className={capabilityClass} title={capabilityHint}>{capabilityLabel}</span>
      </div>
      {credential.lastError ? (
        <span
          title={credential.lastError}
          style={{
            maxWidth: 200,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            fontSize: 'var(--font-size-meta)',
            color: 'var(--color-danger)',
          }}
        >
          {credential.lastError}
        </span>
      ) : null}
    </div>
  );
}

/** 表格里只显示主机名：完整 URL 放 title，避免一整列被长域名撑爆。 */
function siteHost(url?: string | null): string {
  if (!url) return '—';
  try {
    return new URL(url).host;
  } catch {
    return String(url);
  }
}

/** 平台术语：sub2api 的资源单位是账号，new-api 是渠道。 */
function resourceNoun(platform: string): string {
  return platform === 'sub2api' ? tr('账号') : tr('渠道');
}

function PlatformBadge({ platform }: { platform: string }) {
  return (
    <span className="badge badge-muted" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      <BrandGlyph fallbackText={platform} size={14} />
      {platform || '-'}
    </span>
  );
}

export default function OwnSites() {
  const isMobile = useIsMobile();
  const toast = useToast();
  const navigate = useNavigate();
  const [sites, setSites] = useState<SiteChannelSite[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [credentialSite, setCredentialSite] = useState<SiteChannelSite | null>(null);
  const [savingCredential, setSavingCredential] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<SiteChannelSite | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [syncingSiteId, setSyncingSiteId] = useState<number | null>(null);
  const [verifyingSiteId, setVerifyingSiteId] = useState<number | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    api.getSiteChannelSites({ signal: controller.signal })
      .then((payload) => {
        if (controller.signal.aborted) return;
        setSites(Array.isArray(payload) ? payload : []);
        setError(null);
      })
      .catch((err) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [reloadToken]);

  const reload = () => setReloadToken((value) => value + 1);

  const handleSaveCredential = async (input: SiteChannelCredentialInput) => {
    if (!credentialSite) return;
    setSavingCredential(true);
    try {
      await api.putSiteChannelCredential(credentialSite.siteId, input);
      toast.success(tr('凭据已保存'));
      setCredentialSite(null);
      reload();
    } catch (err) {
      toast.error(tr('保存凭据失败') + '：' + (err instanceof Error ? err.message : String(err)));
    } finally {
      setSavingCredential(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.deleteSiteChannelCredential(deleteTarget.siteId);
      toast.success(tr('凭据已删除'));
      setDeleteTarget(null);
      reload();
    } catch (err) {
      toast.error(tr('删除凭据失败') + '：' + (err instanceof Error ? err.message : String(err)));
    } finally {
      setDeleting(false);
    }
  };

  const handleCreateSite = async (input: OwnSiteCreateInput) => {
    setCreating(true);
    setCreateError(null);
    try {
      await api.addSite({ name: input.name, url: input.url, ...(input.platform ? { platform: input.platform } : {}), role: 'own' });
      toast.success(tr('自营站点已创建'));
      setCreateOpen(false);
      reload();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setCreateError(message);
    } finally {
      setCreating(false);
    }
  };

  const handleSync = async (site: SiteChannelSite) => {
    setSyncingSiteId(site.siteId);
    try {
      const result = await api.syncSiteChannelSite(site.siteId);
      const links = result.links ?? { linked: 0, suggested: 0, orphaned: 0 };
      toast.success(
        tr('同步完成') + '：' + tr('新增') + ' ' + result.created + ' ' + tr('更新') + ' ' + result.updated + ' ' + tr('缺失') + ' ' + result.missing + ' ' + tr('关联') + ' ' + links.linked + ' / ' + tr('建议') + ' ' + links.suggested + ' / ' + tr('孤立') + ' ' + links.orphaned,
      );
      reload();
    } catch (err) {
      toast.error(tr('同步失败') + '：' + (err instanceof Error ? err.message : String(err)));
    } finally {
      setSyncingSiteId(null);
    }
  };

  const handleVerifyCredential = async (site: SiteChannelSite) => {
    setVerifyingSiteId(site.siteId);
    try {
      await api.verifySiteChannelCredential(site.siteId);
      toast.success(tr('权限探测完成'));
      reload();
    } catch (err) {
      toast.error(tr('权限探测失败') + '：' + (err instanceof Error ? err.message : String(err)));
    } finally {
      setVerifyingSiteId(null);
    }
  };

  /** 主操作留在行内，其余动作收进「更多」菜单：4 个按钮平铺会把操作列撑出视口。 */
  const renderActions = (site: SiteChannelSite) => (
    <div style={{ display: 'flex', gap: 6, alignItems: 'center', justifyContent: 'flex-end' }}>
      <button
        type="button"
        className="btn btn-soft-primary btn-compact"
        disabled={syncingSiteId === site.siteId}
        onClick={() => void handleSync(site)}
      >
        {syncingSiteId === site.siteId ? tr('同步中…') : tr('立即同步')}
      </button>
      <RowActionMenu
        data-testid={'own-site-row-menu-' + site.siteId}
        actions={[
          {
            key: 'credential',
            label: site.credential ? tr('更新凭据') : tr('配置凭据'),
            onSelect: () => setCredentialSite(site),
          },
          ...(site.credential
            ? [
                {
                  key: 'verify-credential',
                  label: verifyingSiteId === site.siteId ? tr('探测中…') : tr('重新探测权限'),
                  onSelect: () => { if (verifyingSiteId !== site.siteId) void handleVerifyCredential(site); },
                },
                {
                  key: 'delete-credential',
                  label: tr('删除凭据'),
                  tone: 'danger' as const,
                  onSelect: () => setDeleteTarget(site),
                },
              ]
            : []),
          {
            key: 'resources',
            label: tr('本站资源'),
            onSelect: () => navigate('/own-sites/resources?siteId=' + site.siteId),
          },
        ]}
      />
    </div>
  );

  const newSiteButton = (
    <button
      type="button"
      className="btn btn-primary"
      onClick={() => {
        setCreateError(null);
        setCreateOpen(true);
      }}
    >
      {tr('新建自营站点')}
    </button>
  );

  return (
    <div>
      <PageHeader
        title={tr('自营站点')}
        description={tr('管理本站保存的自营站点渠道快照与上游管理凭据。')}
        actions={newSiteButton}
      />
      {error ? (
        <div className="alert alert-error" style={{ marginBottom: 'var(--space-3)' }}>
          {error}
          <button type="button" className="btn btn-link btn-compact" onClick={reload}>
            {tr('重试')}
          </button>
        </div>
      ) : null}
      {loading && sites.length === 0 ? (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: 'var(--space-4)', color: 'var(--color-text-muted)' }}>
          <span className="spinner spinner-sm" />
          {tr('加载中…')}
        </div>
      ) : null}
      {!loading && sites.length === 0 && !error ? (
        <div className="empty-state">
          <div className="empty-state-title">{tr('还没有自营站点')}</div>
          <div className="empty-state-desc">{tr('点击右上角「新建自营站点」添加站点，再配置管理凭据。')}</div>
          {newSiteButton}
        </div>
      ) : null}
      {sites.length > 0 && isMobile ? (
        <div className="mobile-card-list">
          {sites.map((site) => (
            <MobileCard
              key={site.siteId}
              title={<Link to={'/own-sites/resources?siteId=' + site.siteId} style={{ color: 'var(--color-primary)' }}>{site.name}</Link>}
              subtitle={site.url}
              footerActions={renderActions(site)}
            >
              <MobileField label={tr('平台')} value={<PlatformBadge platform={site.platform} />} />
              <MobileField label={tr('凭据')} value={<CredentialBadge site={site} />} stacked />
              <MobileField
                label={tr('快照')}
                value={
                  site.channelCount + ' ' + resourceNoun(site.platform) + ' · ' + site.linkCount + ' ' + tr('关联') + ' · ' + site.suggestedCount + ' ' + tr('待确认') +
                  (site.missingCount > 0 ? ' · ' + site.missingCount + ' ' + tr('缺失') : '')
                }
              />
              <MobileField label={tr('最近同步')} value={formatTime(site.lastSyncedAt)} />
            </MobileCard>
          ))}
        </div>
      ) : null}
      {sites.length > 0 && !isMobile ? (
        <div className="table-container">
          <table className="data-table">
            <thead>
              <tr>
                <th>{tr('站点')}</th>
                <th>{tr('平台')}</th>
                <th>{tr('凭据')}</th>
                <th>{tr('快照')}</th>
                <th>{tr('最近同步')}</th>
                <th className="col-actions" style={{ textAlign: 'right' }}>{tr('操作')}</th>
              </tr>
            </thead>
            <tbody>
              {sites.map((site) => (
                <tr key={site.siteId}>
                  <td>
                    <div style={{ display: 'grid', gap: 2 }}>
                      <Link to={'/own-sites/resources?siteId=' + site.siteId} style={{ color: 'var(--color-primary)', fontWeight: 600 }}>
                        {site.name}
                      </Link>
                      {site.url ? (
                        <a
                          href={site.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          title={site.url}
                          style={{ fontSize: 'var(--font-size-meta)', color: 'var(--color-text-muted)' }}
                        >
                          {siteHost(site.url)}
                        </a>
                      ) : null}
                    </div>
                  </td>
                  <td><PlatformBadge platform={site.platform} /></td>
                  <td><CredentialBadge site={site} /></td>
                  <td>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                      <span style={{ color: 'var(--color-text-secondary)' }}>
                        {site.channelCount} {resourceNoun(site.platform)} · {site.linkCount} {tr('关联')} · {site.suggestedCount} {tr('待确认')}
                      </span>
                      {site.missingCount > 0 ? (
                        <span className="badge badge-error">{site.missingCount} {tr('缺失')}</span>
                      ) : null}
                    </div>
                  </td>
                  <td>{formatTime(site.lastSyncedAt)}</td>
                  <td className="col-actions">{renderActions(site)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <CredentialModal
        site={credentialSite}
        saving={savingCredential}
        onClose={() => {
          if (!savingCredential) setCredentialSite(null);
        }}
        onSubmit={(input) => void handleSaveCredential(input)}
        onRequestDelete={() => {
          if (!credentialSite) return;
          setDeleteTarget(credentialSite);
          setCredentialSite(null);
        }}
      />
      <DeleteConfirmModal
        open={deleteTarget != null}
        title={tr('删除凭据')}
        description={tr('删除后该站点将无法同步渠道，直到重新配置凭据；已保存的渠道快照会保留。')}
        confirmText={tr('删除凭据')}
        loading={deleting}
        onConfirm={() => void handleConfirmDelete()}
        onClose={() => {
          if (!deleting) setDeleteTarget(null);
        }}
      />
      <OwnSiteCreateModal
        open={createOpen}
        saving={creating}
        error={createError}
        onClose={() => {
          if (!creating) setCreateOpen(false);
        }}
        onSubmit={(input) => void handleCreateSite(input)}
      />
    </div>
  );
}
