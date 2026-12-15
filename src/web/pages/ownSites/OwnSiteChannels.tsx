import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, type SiteChannelDetail, type SiteChannelRow, type SiteChannelSite } from '../../api.js';
import { MobileCard, MobileField } from '../../components/MobileCard.js';
import ModernSelect from '../../components/ModernSelect.js';
import PageHeader from '../../components/PageHeader.js';
import { PaginationBar } from '../../components/PaginationBar.js';
import ResponsiveFilterPanel from '../../components/ResponsiveFilterPanel.js';
import { useToast } from '../../components/Toast.js';
import { isAbortError } from '../../components/useAsyncResource.js';
import { useIsMobile } from '../../components/useIsMobile.js';
import { formFieldLabelStyle } from '../../components/formStyles.js';
import { tr } from '../../i18n.js';
import ChannelDetailModal from './components/ChannelDetailModal.js';
import { channelStatusLabel, entityKindLabel, formatSyncTime, linkBadgeClass, linkMatchLabel } from './components/siteChannelLabels.js';

/** 关联 badge 组：建议用待确认色，孤立用告警色，自动/手工用信息/成功色。 */
function LinkBadges({ links }: { links: SiteChannelRow['links'] }) {
  const visible = links.filter((link) => link.status !== 'rejected');
  if (visible.length === 0) {
    return <span className="badge badge-muted">{tr('未关联')}</span>;
  }
  return (
    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
      {visible.slice(0, 2).map((link) => (
        <span key={link.id} className={linkBadgeClass(link)} title={tr('置信度') + ' ' + link.confidence}>
          {linkMatchLabel(link) + ' · ' + (link.groupLabel || '#' + link.tokenGroupId)}
        </span>
      ))}
      {visible.length > 2 ? <span className="badge badge-muted">{'+' + (visible.length - 2)}</span> : null}
    </div>
  );
}

function channelStatusBadgeClass(status: string): string {
  if (status === 'enabled' || status === 'active') return 'badge badge-success';
  if (status === 'disabled') return 'badge badge-muted';
  return 'badge badge-warning';
}

export default function OwnSiteChannels() {
  const isMobile = useIsMobile();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialSiteId = Number(searchParams.get('siteId'));
  const [siteId, setSiteId] = useState<number | null>(
    Number.isFinite(initialSiteId) && initialSiteId > 0 ? initialSiteId : null,
  );
  const [sites, setSites] = useState<SiteChannelSite[]>([]);
  const [sitesLoading, setSitesLoading] = useState(true);
  const [sitesToken, setSitesToken] = useState(0);
  const [channels, setChannels] = useState<SiteChannelRow[]>([]);
  const [total, setTotal] = useState(0);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [mobileFilterOpen, setMobileFilterOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [detail, setDetail] = useState<SiteChannelDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const detailRequestRef = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    setSitesLoading(true);
    api.getSiteChannelSites({ signal: controller.signal })
      .then((payload) => {
        if (controller.signal.aborted) return;
        const list = Array.isArray(payload) ? payload : [];
        setSites(list);
        setSiteId((current) => {
          if (current != null && list.some((item) => item.siteId === current)) return current;
          return list[0]?.siteId ?? null;
        });
      })
      .catch((err) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        toast.error(tr('加载自营站点失败') + '：' + (err instanceof Error ? err.message : String(err)));
      })
      .finally(() => {
        if (!controller.signal.aborted) setSitesLoading(false);
      });
    return () => controller.abort();
  }, [sitesToken]);

  useEffect(() => {
    if (siteId == null) return;
    if (Number(searchParams.get('siteId')) === siteId) return;
    setSearchParams({ siteId: String(siteId) }, { replace: true });
  }, [siteId, searchParams, setSearchParams]);

  useEffect(() => {
    const selected = sites.find((item) => item.siteId === siteId) ?? null;
    // 站点列表未就绪或站点未配置凭据时都不请求渠道，避免无意义的 401。
    if (siteId == null || sitesLoading || !selected || !selected.credential) {
      setChannels([]);
      setTotal(0);
      setListLoading(false);
      return;
    }
    const controller = new AbortController();
    setListLoading(true);
    setListError(null);
    api.listSiteChannels(
      siteId,
      {
        q: query.trim() || undefined,
        status: statusFilter || undefined,
        page,
        pageSize,
      },
      { signal: controller.signal },
    )
      .then((payload) => {
        if (controller.signal.aborted) return;
        setChannels(Array.isArray(payload?.items) ? payload.items : []);
        setTotal(Number(payload?.total) || 0);
      })
      .catch((err) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        setListError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) setListLoading(false);
      });
    return () => controller.abort();
  }, [siteId, sites, sitesLoading, query, statusFilter, page, pageSize, reloadToken]);

  const selectedSite = sites.find((item) => item.siteId === siteId) ?? null;
  const needsCredential = selectedSite != null && !selectedSite.credential;

  const reloadList = () => setReloadToken((value) => value + 1);

  const handleSiteChange = (value: string) => {
    const next = Number(value);
    if (!Number.isFinite(next) || next <= 0) return;
    setSiteId(next);
    setPage(1);
  };

  const handleSync = async () => {
    if (!siteId) return;
    setSyncing(true);
    try {
      const result = await api.syncSiteChannelSite(siteId);
      const links = result.links ?? { linked: 0, suggested: 0, orphaned: 0 };
      toast.success(
        tr('同步完成') + '：' + tr('新增') + ' ' + result.created + ' ' + tr('更新') + ' ' + result.updated + ' ' + tr('缺失') + ' ' + result.missing + ' ' + tr('关联') + ' ' + links.linked + ' / ' + tr('建议') + ' ' + links.suggested + ' / ' + tr('孤立') + ' ' + links.orphaned,
      );
      setSitesToken((value) => value + 1);
      reloadList();
    } catch (err) {
      toast.error(tr('同步失败') + '：' + (err instanceof Error ? err.message : String(err)));
    } finally {
      setSyncing(false);
    }
  };

  const openDetail = async (row: SiteChannelRow) => {
    setDetail(row);
    const requestId = detailRequestRef.current + 1;
    detailRequestRef.current = requestId;
    setDetailLoading(true);
    try {
      const payload = await api.getSiteChannel(row.id);
      if (detailRequestRef.current === requestId) setDetail(payload);
    } catch (err) {
      if (detailRequestRef.current === requestId && !isAbortError(err)) {
        toast.error(tr('加载渠道详情失败，先展示列表数据'));
      }
    } finally {
      if (detailRequestRef.current === requestId) setDetailLoading(false);
    }
  };

  const closeDetail = () => {
    detailRequestRef.current += 1;
    setDetail(null);
    setDetailLoading(false);
  };

  const handleDetailChanged = async () => {
    reloadList();
    setSitesToken((value) => value + 1);
    if (!detail) return;
    try {
      const payload = await api.getSiteChannel(detail.id);
      setDetail(payload);
    } catch (err) {
      if (!isAbortError(err)) toast.error(tr('刷新渠道详情失败'));
    }
  };

  const statusOptions = [
    { value: '', label: tr('全部状态') },
    { value: 'enabled', label: tr('启用') },
    { value: 'disabled', label: tr('禁用') },
    { value: 'missing', label: tr('缺失') },
  ];

  /** 桌面端横排、移动抽屉竖排：筛选只有两个字段，竖排会把表格挤到首屏之外。 */
  const renderFilters = (inline: boolean) => (
    <div
      style={{
        display: inline ? 'flex' : 'grid',
        flexWrap: inline ? 'wrap' : undefined,
        gap: 'var(--space-3)',
        alignItems: inline ? 'flex-end' : undefined,
      }}
    >
      <div style={inline ? { flex: '1 1 220px', minWidth: 200 } : undefined}>
        <label htmlFor="site-channel-search" style={formFieldLabelStyle}>{tr('搜索')}</label>
        <div className="toolbar-search">
          <input
            id="site-channel-search"
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setPage(1);
            }}
            placeholder={tr('渠道名 / 分组 / 模型')}
            aria-label={tr('搜索渠道')}
          />
        </div>
      </div>
      <div style={inline ? { flex: '0 0 160px' } : undefined}>
        <label style={formFieldLabelStyle}>{tr('状态')}</label>
        <ModernSelect
          value={statusFilter}
          onChange={(value) => {
            setStatusFilter(value);
            setPage(1);
          }}
          options={statusOptions}
          aria-label={tr('渠道状态')}
        />
      </div>
    </div>
  );

  const syncButton = (
    <button
      type="button"
      className="btn btn-primary"
      disabled={syncing || !siteId || needsCredential}
      onClick={() => void handleSync()}
    >
      {syncing ? tr('同步中…') : tr('立即同步')}
    </button>
  );

  return (
    <div>
      <PageHeader
        title={tr('本站渠道')}
        description={tr('本站保存自营站点的渠道快照，并把渠道关联到上游分组；上游删除的渠道保留为缺失。')}
        actions={syncButton}
      />

      {sitesLoading && sites.length === 0 ? (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: 'var(--space-4)', color: 'var(--color-text-muted)' }}>
          <span className="spinner spinner-sm" />
          {tr('加载站点…')}
        </div>
      ) : null}

      {!sitesLoading && sites.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state-title">{tr('还没有自营站点')}</div>
          <div className="empty-state-desc">{tr('先到 站点管理 → 自营站点 添加站点并配置凭据。')}</div>
          <Link className="btn btn-primary" to="/own-sites">{tr('去配置自营站点')}</Link>
        </div>
      ) : null}

      {sites.length > 0 ? (
        <div className="list-toolbar">
          <div className="list-toolbar-row" style={{ justifyContent: 'flex-start' }}>
            <span style={{ fontSize: 'var(--font-size-label)', color: 'var(--color-text-secondary)' }}>{tr('站点')}</span>
            <div style={{ minWidth: 220 }}>
              <ModernSelect
                value={siteId == null ? '' : String(siteId)}
                onChange={handleSiteChange}
                options={sites.map((site) => ({ value: String(site.siteId), label: site.name, description: site.url }))}
                aria-label={tr('选择站点')}
                emptyLabel={tr('选择站点')}
                searchable
              />
            </div>
            <span className="list-toolbar-summary">
              {selectedSite ? tr('最近同步：') + formatSyncTime(selectedSite.lastSyncedAt) : ''}
            </span>
          </div>
        </div>
      ) : null}

      {needsCredential ? (
        <div className="alert alert-warning" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
          <span>{tr('该站点还没有配置管理凭据，配置后才能同步渠道。')}</span>
          <Link className="btn btn-primary btn-compact" to="/own-sites">{tr('去配置凭据')}</Link>
        </div>
      ) : null}

      {!needsCredential && sites.length > 0 ? (
        <>
          <ResponsiveFilterPanel
            isMobile={isMobile}
            mobileOpen={mobileFilterOpen}
            onMobileOpen={() => setMobileFilterOpen(true)}
            onMobileClose={() => setMobileFilterOpen(false)}
            mobileTitle={tr('筛选渠道')}
            mobileContent={renderFilters(false)}
            desktopContent={<div className="toolbar">{renderFilters(true)}</div>}
          />

          {listError ? (
            <div className="alert alert-error" style={{ marginBottom: 'var(--space-3)' }}>
              {listError}
              <button type="button" className="btn btn-link btn-compact" onClick={reloadList}>
                {tr('重试')}
              </button>
            </div>
          ) : null}

          {listLoading ? (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', color: 'var(--color-text-muted)', marginBottom: 'var(--space-2)' }}>
              <span className="spinner spinner-sm" />
              {tr('加载渠道…')}
            </div>
          ) : null}

          {!listLoading && channels.length === 0 && !listError ? (
            <div className="empty-state">
              <div className="empty-state-title">{tr('没有匹配的渠道快照')}</div>
              <div className="empty-state-desc">{tr('先点「立即同步」拉取上游渠道，或调整搜索与状态筛选。')}</div>
            </div>
          ) : null}

          {channels.length > 0 && !isMobile ? (
            <div className="table-container">
              <table className="data-table">
                <thead>
                  <tr>
                    <th style={{ minWidth: 220 }}>{tr('渠道名')}</th>
                    <th>{tr('类型')}</th>
                    <th>{tr('状态')}</th>
                    <th style={{ textAlign: 'right' }}>{tr('分组数')}</th>
                    <th style={{ textAlign: 'right' }}>{tr('模型数')}</th>
                    <th>{tr('关联上游分组')}</th>
                    <th>{tr('缺失')}</th>
                  </tr>
                </thead>
                <tbody>
                  {channels.map((row) => (
                    <tr key={row.id} style={{ cursor: 'pointer' }} onClick={() => void openDetail(row)}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{row.name}</div>
                        <div style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--font-size-meta)', color: 'var(--color-text-muted)' }}>
                          {row.externalId}
                        </div>
                      </td>
                      <td>{entityKindLabel(row.entityKind)}</td>
                      <td>
                        <span className={channelStatusBadgeClass(row.status)}>{channelStatusLabel(row.status)}</span>
                      </td>
                      <td style={{ textAlign: 'right' }} title={row.groups.join('、')}>{row.groups.length}</td>
                      <td style={{ textAlign: 'right' }} title={row.models.slice(0, 8).join('、')}>{row.modelCount}</td>
                      <td><LinkBadges links={row.links} /></td>
                      <td>
                        {row.syncState === 'missing' ? (
                          <span className="badge badge-error" title={tr('连续缺失') + ' ' + row.missingRounds + ' ' + tr('轮')}>
                            {tr('上游已删除')}
                          </span>
                        ) : '-'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          {channels.length > 0 && isMobile ? (
            <div className="mobile-card-list">
              {channels.map((row) => (
                <MobileCard
                  key={row.id}
                  title={row.name}
                  subtitle={entityKindLabel(row.entityKind) + ' · ' + row.externalId}
                  headerActions={<span className={channelStatusBadgeClass(row.status)}>{channelStatusLabel(row.status)}</span>}
                  footerActions={(
                    <button type="button" className="btn btn-ghost btn-compact" onClick={() => void openDetail(row)}>
                      {tr('查看详情')}
                    </button>
                  )}
                >
                  <MobileField label={tr('分组数')} value={row.groups.length} />
                  <MobileField label={tr('模型数')} value={row.modelCount} />
                  <MobileField label={tr('关联')} value={<LinkBadges links={row.links} />} stacked />
                  <MobileField label={tr('缺失')} value={row.syncState === 'missing' ? tr('上游已删除') : '-'} />
                </MobileCard>
              ))}
            </div>
          ) : null}

          <PaginationBar
            page={page}
            pageSize={pageSize}
            total={total}
            onPageChange={setPage}
            onPageSizeChange={(nextPageSize) => {
              setPageSize(nextPageSize);
              setPage(1);
            }}
            labelPrefix={tr('渠道分页')}
          />
        </>
      ) : null}

      <ChannelDetailModal
        siteId={siteId}
        channel={detail}
        loading={detailLoading}
        onClose={closeDetail}
        onChanged={handleDetailChanged}
      />
    </div>
  );
}