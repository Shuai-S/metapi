import React, { useCallback, useEffect, useMemo, useState } from "react";
import { api, type ProxyLogStatusFilter } from "../api.js";
import { useToast } from "../components/Toast.js";
import { ModelBadge } from "../components/BrandIcon.js";
import SiteBadgeLink from "../components/SiteBadgeLink.js";
import { MobileCard } from "../components/MobileCard.js";
import PageHeader from "../components/PageHeader.js";
import { PaginationBar } from "../components/PaginationBar.js";
import ResponsiveFilterPanel from "../components/ResponsiveFilterPanel.js";
import { useIsMobile } from "../components/useIsMobile.js";
import { formatDateTimeLocal } from "./helpers/checkinLogTime.js";
import ModernSelect from "../components/ModernSelect.js";
import { tr } from "../i18n.js";
import { DebugTracePanel } from "./proxy-logs/DebugTracePanel.js";
import { LogDetails, type ProxyLogDetailState } from "./proxy-logs/LogDetails.js";
import {
  firstByteBgColor, firstByteColor, formatFirstByteLabel, formatLatency, formatProxyLogTokenValue,
  formatStreamModeLabel, latencyBgColor, latencyColor, renderDownstreamKeySummary,
  renderProxyLogClientCell, resolveProxyLogClientDisplay,
} from "./proxy-logs/logDisplay.js";
import { PAGE_SIZES } from "./proxy-logs/route.js";
import { useProxyLogsQuery } from "./proxy-logs/useProxyLogsQuery.js";

export default function ProxyLogs() {
  const {
    route, searchInput, updateFilters, setPage, logs, total, loading,
    sites, clientOptions, summary, autoRefresh, setAutoRefresh, hasInvalidTimeRange, refresh,
  } = useProxyLogsQuery();
  const {
    page, pageSize, status: statusFilter, client: clientFilter,
    siteId: siteFilter, from: fromInput, to: toInput,
  } = route;
  const [expanded, setExpanded] = useState<number | null>(null);
  const [detailById, setDetailById] = useState<
    Record<number, ProxyLogDetailState>
  >({});
  const [showFilters, setShowFilters] = useState(false);
  const isMobile = useIsMobile();
  const toast = useToast();

  const siteOptions = useMemo(() => {
    const options = sites.map((site) => ({
      value: String(site.id),
      label: site.status === "disabled" ? `${site.name}（已禁用）` : site.name,
    }));
    if (
      siteFilter &&
      !options.some((option) => option.value === String(siteFilter))
    ) {
      options.unshift({
        value: String(siteFilter),
        label: `站点 #${siteFilter}（已删除）`,
      });
    }
    return [{ value: "", label: "全部站点" }, ...options];
  }, [siteFilter, sites]);

  const resolvedClientOptions = useMemo(() => {
    const options = [...clientOptions];
    if (
      clientFilter &&
      !options.some((option) => option.value === clientFilter)
    ) {
      options.unshift({
        value: clientFilter,
        label: clientFilter,
      });
    }
    return [{ value: "", label: "全部客户端" }, ...options];
  }, [clientFilter, clientOptions]);

  const activeSiteLabel = useMemo(() => {
    if (!siteFilter) return "全部站点";
    return (
      siteOptions.find((option) => option.value === String(siteFilter))
        ?.label || `站点 #${siteFilter}`
    );
  }, [siteFilter, siteOptions]);
  const siteIdByName = useMemo(() => {
    const index = new Map<string, number>();
    for (const site of sites) {
      const siteName = site.name.trim();
      const siteId = site.id;
      if (
        !siteName ||
        !Number.isFinite(siteId) ||
        siteId <= 0 ||
        index.has(siteName)
      )
        continue;
      index.set(siteName, Math.trunc(siteId));
    }
    return index;
  }, [sites]);

  useEffect(() => {
    setExpanded((current) =>
      current !== null && logs.some((log) => log.id === current)
        ? current
        : null,
    );
  }, [logs]);

  const loadDetail = useCallback(
    async (id: number) => {
      const existing = detailById[id];
      if (existing?.loading || existing?.data) return;

      setDetailById((current) => ({
        ...current,
        [id]: { loading: true },
      }));

      try {
        const data = await api.getProxyLogDetail(id);
        setDetailById((current) => ({
          ...current,
          [id]: { loading: false, data },
        }));
      } catch (e: any) {
        const message = e?.message || "加载日志详情失败";
        setDetailById((current) => ({
          ...current,
          [id]: { loading: false, error: message },
        }));
        toast.error(message);
      }
    },
    [detailById, toast],
  );

  const handleToggleExpand = useCallback(
    (id: number) => {
      const shouldExpand = expanded !== id;
      setExpanded(shouldExpand ? id : null);
      if (shouldExpand) {
        void loadDetail(id);
      }
    },
    [expanded, loadDetail],
  );

  const filterControls = (
    <>
      <div className="pill-tabs">
        {[
          {
            key: "all" as ProxyLogStatusFilter,
            label: "全部",
            count: summary.totalCount,
          },
          {
            key: "success" as ProxyLogStatusFilter,
            label: "成功",
            count: summary.successCount,
          },
          {
            key: "failed" as ProxyLogStatusFilter,
            label: "失败",
            count: summary.failedCount,
          },
        ].map((tab) => (
          <button
            key={tab.key}
            className={`pill-tab ${statusFilter === tab.key ? "active" : ""}`}
            aria-pressed={statusFilter === tab.key}
            onClick={() => updateFilters({ status: tab.key })}
          >
            {tab.label}{" "}
            <span style={{ fontVariantNumeric: "tabular-nums", opacity: 0.7 }}>
              {tab.count}
            </span>
          </button>
        ))}
      </div>
      <div className="proxy-logs-filter-select">
        <ModernSelect
          size="sm"
          value={clientFilter}
          onChange={(client) => updateFilters({ client })}
          options={resolvedClientOptions}
          placeholder="全部客户端"
        />
      </div>
      <div className="proxy-logs-filter-select">
        <ModernSelect
          size="sm"
          value={siteFilter ? String(siteFilter) : ""}
          onChange={(value) => updateFilters({ siteId: value ? Number(value) : null })}
          options={siteOptions}
          placeholder="全部站点"
        />
      </div>
      <label className="proxy-logs-time-field">
        <span>开始</span>
        <input
          type="datetime-local"
          value={fromInput}
          max={toInput || undefined}
          onChange={(e) => updateFilters({ from: e.target.value })}
        />
      </label>
      <label className="proxy-logs-time-field">
        <span>结束</span>
        <input
          type="datetime-local"
          value={toInput}
          min={fromInput || undefined}
          onChange={(e) => updateFilters({ to: e.target.value })}
        />
      </label>
      <div className="toolbar-search" style={{ maxWidth: isMobile ? "100%" : 280 }}>
        <svg
          width="14"
          height="14"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
          />
        </svg>
        <input
          value={searchInput}
          onChange={(e) => updateFilters({ search: e.target.value })}
          aria-label="搜索使用日志"
          placeholder="搜索模型、下游 Key、主分组、标签..."
        />
      </div>
      <button
        type="button"
        className="btn btn-ghost proxy-logs-filter-reset"
        onClick={() => updateFilters({
          status: "all", client: "", siteId: null, from: "", to: "", search: "",
        })}
      >
        清空筛选
      </button>
    </>
  );

  return (
    <div className="animate-fade-in">
      <PageHeader
        title={tr("使用日志")}
        description="按站点、客户端和时间筛选代理请求，并在需要时查看最近调试追踪。"
        actions={
          <>
            <span className="kpi-chip">{activeSiteLabel}</span>
            <span className="kpi-chip kpi-chip-success">
              消耗总额 ${summary.totalCost.toFixed(4)}
            </span>
            <span className="kpi-chip kpi-chip-warning">
              {summary.totalTokensAll.toLocaleString()} tokens
            </span>
            <button
              onClick={() => setAutoRefresh((v) => !v)}
              aria-pressed={autoRefresh}
              className={`btn btn-ghost${autoRefresh ? " btn-ghost-active" : ""}`}
              style={{
                border: "1px solid var(--color-border)",
                padding: "6px 14px",
              }}
              title={autoRefresh ? "关闭自动刷新" : "开启自动刷新（每2秒）"}
            >
              <svg
                width="14"
                height="14"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                style={{
                  animation: autoRefresh ? "spin 1s linear infinite" : "none",
                }}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                />
              </svg>
              {autoRefresh ? "自动刷新中" : "自动刷新"}
            </button>
            <button
              onClick={refresh}
              disabled={loading}
              className="btn btn-ghost"
              style={{
                border: "1px solid var(--color-border)",
                padding: "6px 14px",
              }}
            >
              <svg
                width="14"
                height="14"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                style={{
                  animation: loading ? "spin 1s linear infinite" : "none",
                }}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                />
              </svg>
              {loading ? "加载中..." : "刷新"}
            </button>
          </>
        }
      />

      <ResponsiveFilterPanel
        isMobile={isMobile}
        mobileOpen={showFilters}
        onMobileOpen={() => setShowFilters(true)}
        onMobileClose={() => setShowFilters(false)}
        mobileTitle={tr("筛选日志")}
        mobileContent={filterControls}
        desktopContent={
          <div className="toolbar" style={{ marginBottom: 12 }}>
            {filterControls}
          </div>
        }
      />

      <DebugTracePanel isMobile={isMobile} />

      {hasInvalidTimeRange && (
        <div className="alert alert-error" style={{ marginBottom: 12 }}>
          结束时间必须晚于开始时间
        </div>
      )}

      <div className="card" style={{ overflowX: "auto" }}>
        {loading ? (
          <div
            style={{
              padding: 24,
              display: "flex",
              flexDirection: "column",
              gap: 10,
            }}
          >
            {[...Array(8)].map((_, i) => (
              <div key={i} style={{ display: "flex", gap: 16 }}>
                <div className="skeleton" style={{ width: 140, height: 16 }} />
                <div className="skeleton" style={{ width: 200, height: 16 }} />
                <div className="skeleton" style={{ width: 50, height: 16 }} />
                <div className="skeleton" style={{ width: 50, height: 16 }} />
                <div className="skeleton" style={{ width: 50, height: 16 }} />
                <div className="skeleton" style={{ width: 70, height: 16 }} />
              </div>
            ))}
          </div>
        ) : isMobile ? (
          <div className="mobile-card-list">
            {logs.map((log) => {
              const detailState = detailById[log.id];
              const detail = detailState?.data;
              const detailLog = detail ? { ...log, ...detail } : log;
              const isExpanded = expanded === log.id;
              const clientDisplay = resolveProxyLogClientDisplay(detailLog);
              const streamModeLabel = formatStreamModeLabel(detailLog.isStream);
              const firstByteLabel = formatFirstByteLabel(
                detailLog.firstByteLatencyMs,
              );

              return (
                <MobileCard
                  key={log.id}
                  title={detailLog.modelRequested || "unknown"}
                  subtitle={formatDateTimeLocal(log.createdAt)}
                  compact
                  headerActions={
                    <span
                      className={`badge ${log.status === "success" ? "badge-success" : "badge-error"}`}
                      style={{ fontSize: 10 }}
                    >
                      {log.status === "success" ? "成功" : "失败"}
                    </span>
                  }
                  footerActions={
                    <button
                      type="button"
                      className="btn btn-link"
                      aria-expanded={isExpanded}
                      onClick={() => handleToggleExpand(log.id)}
                    >
                      {isExpanded ? "收起详情" : "详情"}
                    </button>
                  }
                >
                  <div className="mobile-inline-meta-row">
                    <SiteBadgeLink
                      siteId={log.siteId ?? siteIdByName.get(
                        (log.siteName || "").trim(),
                      )}
                      siteName={log.siteName}
                      badgeStyle={{ fontSize: 11 }}
                    />
                    {clientDisplay.primary ? (
                      <span
                        className="badge badge-muted"
                        style={{ fontSize: 10 }}
                      >
                        {clientDisplay.primary}
                      </span>
                    ) : null}
                    {clientDisplay.secondary ? (
                      <span
                        className="badge badge-muted"
                        style={{ fontSize: 10 }}
                      >
                        {clientDisplay.secondary}
                      </span>
                    ) : null}
                    {streamModeLabel ? (
                      <span
                        className="badge badge-muted"
                        style={{ fontSize: 10 }}
                      >
                        {streamModeLabel}
                      </span>
                    ) : null}
                    {firstByteLabel ? (
                      <span
                        className="badge"
                        style={{
                          fontSize: 10,
                          color: firstByteColor(
                            detailLog.firstByteLatencyMs ?? 0,
                          ),
                          background: firstByteBgColor(
                            detailLog.firstByteLatencyMs ?? 0,
                          ),
                          borderColor: "transparent",
                        }}
                      >
                        {firstByteLabel}
                      </span>
                    ) : null}
                  </div>
                  <div className="mobile-summary-grid">
                    <div className="mobile-summary-metric">
                      <div className="mobile-summary-metric-label">用时</div>
                      <div className="mobile-summary-metric-value">
                        {formatLatency(log.latencyMs)}
                      </div>
                    </div>
                    <div className="mobile-summary-metric">
                      <div className="mobile-summary-metric-label">输入</div>
                      <div className="mobile-summary-metric-value">
                        {formatProxyLogTokenValue(log.promptTokens)}
                      </div>
                    </div>
                    <div className="mobile-summary-metric">
                      <div className="mobile-summary-metric-label">输出</div>
                      <div className="mobile-summary-metric-value">
                        {formatProxyLogTokenValue(log.completionTokens)}
                      </div>
                    </div>
                    <div className="mobile-summary-metric">
                      <div className="mobile-summary-metric-label">花费</div>
                      <div className="mobile-summary-metric-value">
                        {typeof log.estimatedCost === "number"
                          ? `$${log.estimatedCost.toFixed(6)}`
                          : "-"}
                      </div>
                    </div>
                  </div>
                  {isExpanded ? (
                    <div className="mobile-card-extra">
                      <LogDetails log={detailLog} state={detailState} />
                    </div>
                  ) : null}
                </MobileCard>
              );
            })}
          </div>
        ) : (
          <table className="data-table" style={{ width: "100%" }}>
            <thead>
              <tr>
                <th style={{ width: 28 }} />
                <th>时间</th>
                <th>模型</th>
                <th>站点</th>
                <th>客户端</th>
                <th>{tr("状态")}</th>
                <th style={{ textAlign: "center" }}>用时</th>
                <th style={{ textAlign: "right" }}>输入</th>
                <th style={{ textAlign: "right" }}>输出</th>
                <th style={{ textAlign: "right" }}>花费</th>
                <th style={{ textAlign: "center" }}>重试</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((log) => {
                const detailState = detailById[log.id];
                const detail = detailState?.data;
                const detailLog = detail ? { ...log, ...detail } : log;
                const downstreamKeySummary =
                  renderDownstreamKeySummary(detailLog);
                const streamModeLabel = formatStreamModeLabel(
                  detailLog.isStream,
                );
                const firstByteLabel = formatFirstByteLabel(
                  detailLog.firstByteLatencyMs,
                );

                return (
                  <React.Fragment key={log.id}>
                    <tr
                      data-testid={`proxy-log-row-${log.id}`}
                      onClick={() => handleToggleExpand(log.id)}
                      style={{
                        cursor: "pointer",
                        background:
                          expanded === log.id
                            ? "var(--color-primary-light)"
                            : undefined,
                        transition: "background 0.15s",
                      }}
                    >
                      <td style={{ padding: "8px 4px 8px 12px" }}>
                        <button
                          type="button"
                          className="btn btn-link"
                          aria-expanded={expanded === log.id}
                          aria-label={`${expanded === log.id ? "收起" : "展开"}日志详情 ${log.id}`}
                          style={{ padding: 4 }}
                        >
                          <svg
                            width="10"
                            height="10"
                            fill="none"
                            viewBox="0 0 24 24"
                            stroke="currentColor"
                            style={{
                              transform:
                                expanded === log.id ? "rotate(90deg)" : "none",
                              transition: "transform 0.2s",
                              color: "var(--color-text-muted)",
                            }}
                          >
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              strokeWidth={2.5}
                              d="M9 5l7 7-7 7"
                            />
                          </svg>
                        </button>
                      </td>
                      <td
                        style={{
                          fontSize: 12,
                          whiteSpace: "nowrap",
                          fontVariantNumeric: "tabular-nums",
                          color: "var(--color-text-secondary)",
                        }}
                      >
                        {formatDateTimeLocal(log.createdAt)}
                      </td>
                      <td>
                        <div
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            gap: 4,
                          }}
                        >
                          <ModelBadge
                            model={log.modelRequested}
                            style={{ alignSelf: "flex-start" }}
                          />
                          {downstreamKeySummary ? (
                            <div
                              style={{
                                fontSize: 11,
                                lineHeight: 1.45,
                                color: "var(--color-text-muted)",
                              }}
                            >
                              {downstreamKeySummary}
                            </div>
                          ) : null}
                          {streamModeLabel || firstByteLabel ? (
                            <div
                              style={{
                                display: "flex",
                                gap: 6,
                                flexWrap: "wrap",
                              }}
                            >
                              {streamModeLabel ? (
                                <span
                                  className="badge badge-muted"
                                  style={{ fontSize: 10 }}
                                >
                                  {streamModeLabel}
                                </span>
                              ) : null}
                              {firstByteLabel ? (
                                <span
                                  className="badge"
                                  style={{
                                    fontSize: 10,
                                    color: firstByteColor(
                                      detailLog.firstByteLatencyMs ?? 0,
                                    ),
                                    background: firstByteBgColor(
                                      detailLog.firstByteLatencyMs ?? 0,
                                    ),
                                    borderColor: "transparent",
                                  }}
                                >
                                  {firstByteLabel}
                                </span>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      </td>
                      <td
                        style={{
                          fontSize: 12,
                          color: "var(--color-text-secondary)",
                        }}
                      >
                        <SiteBadgeLink
                          siteId={log.siteId ?? siteIdByName.get(
                            (log.siteName || "").trim(),
                          )}
                          siteName={log.siteName}
                          badgeStyle={{ fontSize: 11 }}
                        />
                      </td>
                      <td
                        style={{
                          fontSize: 12,
                          color: "var(--color-text-secondary)",
                        }}
                      >
                        {renderProxyLogClientCell(detailLog)}
                      </td>
                      <td>
                        <span
                          className={`badge ${log.status === "success" ? "badge-success" : "badge-error"}`}
                          style={{ fontSize: 11, fontWeight: 600 }}
                        >
                          <span
                            style={{
                              width: 6,
                              height: 6,
                              borderRadius: "50%",
                              background:
                                log.status === "success"
                                  ? "var(--color-success)"
                                  : "var(--color-danger)",
                            }}
                          />
                          {log.status === "success" ? "成功" : "失败"}
                        </span>
                      </td>
                      <td style={{ textAlign: "center" }}>
                        <span
                          style={{
                            fontVariantNumeric: "tabular-nums",
                            fontSize: 12,
                            fontWeight: 600,
                            color: latencyColor(log.latencyMs),
                            background: latencyBgColor(log.latencyMs),
                            padding: "2px 8px",
                            borderRadius: 4,
                          }}
                        >
                          {formatLatency(log.latencyMs)}
                        </span>
                      </td>
                      <td
                        style={{
                          textAlign: "right",
                          fontSize: 12,
                          fontVariantNumeric: "tabular-nums",
                          color: "var(--color-text-secondary)",
                        }}
                      >
                        {formatProxyLogTokenValue(log.promptTokens)}
                      </td>
                      <td
                        style={{
                          textAlign: "right",
                          fontSize: 12,
                          fontVariantNumeric: "tabular-nums",
                          color: "var(--color-text-secondary)",
                        }}
                      >
                        {formatProxyLogTokenValue(log.completionTokens)}
                      </td>
                      <td
                        style={{
                          textAlign: "right",
                          fontSize: 12,
                          fontVariantNumeric: "tabular-nums",
                          fontWeight: 500,
                        }}
                      >
                        {typeof log.estimatedCost === "number"
                          ? `$${log.estimatedCost.toFixed(6)}`
                          : "-"}
                      </td>
                      <td style={{ textAlign: "center" }}>
                        {log.retryCount > 0 ? (
                          <span
                            className="badge badge-warning"
                            style={{ fontSize: 11 }}
                          >
                            {log.retryCount}
                          </span>
                        ) : (
                          <span
                            style={{
                              color: "var(--color-text-muted)",
                              fontSize: 12,
                            }}
                          >
                            0
                          </span>
                        )}
                      </td>
                    </tr>
                    {expanded === log.id && (
                      <tr style={{ background: "var(--color-bg)" }}>
                        <td colSpan={11} style={{ padding: 0 }}>
                          <div className="anim-collapse is-open">
                            <div className="anim-collapse-inner">
                              <div className="animate-fade-in" style={{ padding: "14px 20px 14px 40px" }}>
                                <LogDetails log={detailLog} state={detailState} />
                              </div>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        )}
        {!loading && logs.length === 0 && (
          <div className="empty-state">
            <svg
              className="empty-state-icon"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1}
                d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2"
              />
            </svg>
            <div className="empty-state-title">{tr("暂无使用日志")}</div>
            <div className="empty-state-desc">
              当请求通过代理时，日志将显示在这里
            </div>
          </div>
        )}
      </div>

      {total > 0 && (
        <PaginationBar
          labelPrefix="使用日志"
          page={page}
          pageSize={pageSize}
          pageSizeOptions={PAGE_SIZES}
          total={total}
          onPageChange={setPage}
          onPageSizeChange={(next) => updateFilters({ pageSize: next })}
          showRange
        />
      )}
    </div>
  );
}
