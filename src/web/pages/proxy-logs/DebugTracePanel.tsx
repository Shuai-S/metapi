import React, { useCallback, useEffect, useRef, useState } from "react";
import { api, type ProxyDebugTraceListItem } from "../../api.js";
import { useToast } from "../../components/Toast.js";
import { showOperationResult } from "../helpers/operationFeedback.js";
import CenteredModal from "../../components/CenteredModal.js";
import MobileDrawer from "../../components/MobileDrawer.js";
import { MobileCard, MobileField } from "../../components/MobileCard.js";
import { formatDateTimeLocal } from "../helpers/checkinLogTime.js";
import { tr } from "../../i18n.js";
import { PaginationBar } from "../../components/PaginationBar.js";
import { usePagination } from "../../components/usePagination.js";
import { DebugSettingsDialog } from "./DebugSettingsDialog.js";
import { DebugTraceDetail, type ProxyDebugTraceDetailState } from "./DebugTraceDetail.js";
import {
  DEFAULT_PROXY_DEBUG_SETTINGS, buildProxyDebugSettingsPayload, formatProxyDebugCaptureSummary,
  formatProxyDebugTargetSummary, normalizeProxyDebugSettings, type ProxyDebugSettingsState,
} from "./debugSettings.js";

const TRACE_TABLE_LIMIT = 20;
const DEBUG_TRACE_PAGE_SIZE = 5;
const PROXY_LOGS_DEBUG_TRACE_PANEL_STORAGE_KEY =
  "metapi.proxyLogs.debugTracePanelExpanded";
const DEBUG_REFRESH_INTERVAL_MS = 2000;
const compactSummaryMetricStyle: React.CSSProperties = {
  display: "grid",
  gap: 4,
  minWidth: 112,
};

function CompactSummaryMetric({
  label,
  value,
}: {
  label: string;
  value: string;
}) {
  return (
    <div style={compactSummaryMetricStyle}>
      <span style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
        {label}
      </span>
      <strong
        style={{
          fontSize: 14,
          color: "var(--color-text-primary)",
          fontWeight: 700,
        }}
      >
        {value}
      </strong>
    </div>
  );
}

function readStoredDebugTracePanelExpanded(): boolean {
  try {
    const stored = globalThis.localStorage?.getItem(
      PROXY_LOGS_DEBUG_TRACE_PANEL_STORAGE_KEY,
    );
    if (stored == null) return true;
    return stored !== "false";
  } catch {
    return true;
  }
}

function persistDebugTracePanelExpanded(expanded: boolean) {
  try {
    globalThis.localStorage?.setItem(
      PROXY_LOGS_DEBUG_TRACE_PANEL_STORAGE_KEY,
      expanded ? "true" : "false",
    );
  } catch {
    // Ignore storage write failures and keep UI responsive.
  }
}

function renderTraceStatusBadge(trace: ProxyDebugTraceListItem) {
  const failed = trace.finalStatus === "failed";
  return (
    <span
      className={`badge ${failed ? "badge-error" : "badge-success"}`}
      style={{ fontSize: 11 }}
    >
      {failed ? "失败" : "成功"}
    </span>
  );
}

export function DebugTracePanel({ isMobile }: { isMobile: boolean }) {
  const [showDebugSettingsModal, setShowDebugSettingsModal] = useState(false);
  const [debugPanelLoading, setDebugPanelLoading] = useState(false);
  const [debugPanelSaving, setDebugPanelSaving] = useState(false);
  const [debugTracePanelExpanded, setDebugTracePanelExpanded] = useState(() =>
    readStoredDebugTracePanelExpanded(),
  );
  const [debugSettings, setDebugSettings] = useState<ProxyDebugSettingsState>(
    DEFAULT_PROXY_DEBUG_SETTINGS,
  );
  const [debugTraces, setDebugTraces] = useState<ProxyDebugTraceListItem[]>([]);
  const [selectedDebugTraceId, setSelectedDebugTraceId] = useState<
    number | null
  >(null);
  const [showDebugTraceDetailModal, setShowDebugTraceDetailModal] =
    useState(false);
  const [debugDetailById, setDebugDetailById] = useState<
    Record<number, ProxyDebugTraceDetailState>
  >({});
  const toast = useToast();
  const selectedDebugTraceIdRef = useRef<number | null>(null);
  const debugDetailByIdRef = useRef<Record<number, ProxyDebugTraceDetailState>>(
    {},
  );
  const debugDetailInFlightRef = useRef<Set<number>>(new Set());
  const { page, pageSize, range, setPage } = usePagination({
    total: debugTraces.length, defaultPageSize: DEBUG_TRACE_PAGE_SIZE, urlSync: false,
  });
  const visibleDebugTraces = debugTraces.slice(range.from - 1, range.to);

  useEffect(() => {
    selectedDebugTraceIdRef.current = selectedDebugTraceId;
  }, [selectedDebugTraceId]);

  useEffect(() => {
    debugDetailByIdRef.current = debugDetailById;
  }, [debugDetailById]);

  const loadDebugTraceDetail = useCallback(
    async (
      id: number,
      options?: {
        force?: boolean;
        suppressToast?: boolean;
      },
    ) => {
      const existing = debugDetailByIdRef.current[id];
      if (debugDetailInFlightRef.current.has(id)) return;
      if (!options?.force && (existing?.loading || existing?.data)) return;

      debugDetailInFlightRef.current.add(id);

      if (!existing?.data) {
        setDebugDetailById((current) => ({
          ...current,
          [id]: { loading: true },
        }));
      }

      try {
        const data = await api.getProxyDebugTraceDetail(id);
        setDebugDetailById((current) => ({
          ...current,
          [id]: { loading: false, data },
        }));
      } catch (error: any) {
        const message = error?.message || "加载调试追踪详情失败";
        setDebugDetailById((current) => ({
          ...current,
          [id]: { loading: false, error: message },
        }));
        if (!options?.suppressToast) {
          toast.error(message);
        }
      } finally {
        debugDetailInFlightRef.current.delete(id);
      }
    },
    [toast],
  );

  const syncDebugTraceItems = useCallback(
    async (
      items: ProxyDebugTraceListItem[],
      options?: { refreshSelectedDetail?: boolean },
    ) => {
      setDebugTraces(items);
      const currentSelectedDebugTraceId = selectedDebugTraceIdRef.current;
      const nextSelectedDebugTraceId =
        currentSelectedDebugTraceId &&
        items.some((item) => item.id === currentSelectedDebugTraceId)
          ? currentSelectedDebugTraceId
          : null;
      selectedDebugTraceIdRef.current = nextSelectedDebugTraceId;
      setSelectedDebugTraceId(nextSelectedDebugTraceId);
      if (nextSelectedDebugTraceId && options?.refreshSelectedDetail) {
        await loadDebugTraceDetail(nextSelectedDebugTraceId, {
          force: true,
          suppressToast: true,
        });
      }
    },
    [loadDebugTraceDetail],
  );

  const loadDebugTraceList = useCallback(
    async (options?: {
      silent?: boolean;
      refreshSelectedDetail?: boolean;
      suppressToast?: boolean;
    }) => {
      if (!options?.silent) setDebugPanelLoading(true);
      try {
        const traceResponse = await api.getProxyDebugTraces({
          limit: TRACE_TABLE_LIMIT,
        });
        await syncDebugTraceItems(traceResponse.items, {
          refreshSelectedDetail: options?.refreshSelectedDetail,
        });
      } catch (error: any) {
        if (!options?.suppressToast) {
          toast.error(error?.message || "加载代理调试追踪失败");
        }
      } finally {
        if (!options?.silent) setDebugPanelLoading(false);
      }
    },
    [syncDebugTraceItems, toast],
  );

  const loadDebugState = useCallback(
    async (silent = false) => {
      if (!silent) setDebugPanelLoading(true);
      try {
        const [runtimeSettings, traceResponse] = await Promise.all([
          api.getRuntimeSettings(),
          api.getProxyDebugTraces({ limit: TRACE_TABLE_LIMIT }),
        ]);
        setDebugSettings(normalizeProxyDebugSettings(runtimeSettings));
        await syncDebugTraceItems(traceResponse.items, { refreshSelectedDetail: true });
      } catch (error: any) {
        toast.error(error?.message || "加载代理调试面板失败");
      } finally {
        if (!silent) setDebugPanelLoading(false);
      }
    },
    [syncDebugTraceItems, toast],
  );

  useEffect(() => {
    void loadDebugState();
  }, [loadDebugState]);

  useEffect(() => {
    if (!selectedDebugTraceId || !showDebugTraceDetailModal) return;
    void loadDebugTraceDetail(selectedDebugTraceId);
  }, [loadDebugTraceDetail, selectedDebugTraceId, showDebugTraceDetailModal]);

  useEffect(() => {
    if (!debugSettings.proxyDebugTraceEnabled) return;
    const timer = setInterval(() => {
      void loadDebugTraceList({
        silent: true,
        refreshSelectedDetail: true,
        suppressToast: true,
      });
    }, DEBUG_REFRESH_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [debugSettings.proxyDebugTraceEnabled, loadDebugTraceList]);

  useEffect(() => {
    persistDebugTracePanelExpanded(debugTracePanelExpanded);
  }, [debugTracePanelExpanded]);

  const persistDebugSettings = useCallback(
    async (
      nextSettings: ProxyDebugSettingsState,
      options?: { successMessage?: string; closeAfterSave?: boolean },
    ) => {
      setDebugPanelSaving(true);
      try {
        const updated = await api.updateRuntimeSettings(
          buildProxyDebugSettingsPayload(nextSettings),
        );
        const normalized = normalizeProxyDebugSettings(updated);
        setDebugSettings(normalized);
        if (normalized.proxyDebugTraceEnabled) {
          setDebugTracePanelExpanded(true);
        }
        if (options?.closeAfterSave) {
          setShowDebugSettingsModal(false);
        }
        if (options?.successMessage) {
          showOperationResult(toast, updated, options.successMessage);
        }
        await loadDebugTraceList({
          silent: true,
          refreshSelectedDetail: true,
          suppressToast: true,
        });
        return normalized;
      } catch (error: any) {
        toast.error(error?.message || "保存代理调试设置失败");
        return null;
      } finally {
        setDebugPanelSaving(false);
      }
    },
    [loadDebugTraceList, toast],
  );

  const handleQuickToggleDebugTrace = useCallback(async () => {
    await persistDebugSettings(
      {
        ...debugSettings,
        proxyDebugTraceEnabled: !debugSettings.proxyDebugTraceEnabled,
      },
      {
        successMessage: debugSettings.proxyDebugTraceEnabled
          ? "代理调试追踪已关闭"
          : "代理调试追踪已开启",
      },
    );
  }, [debugSettings, persistDebugSettings]);

  const selectedDebugTraceDetail = selectedDebugTraceId
    ? debugDetailById[selectedDebugTraceId]
    : undefined;
  const selectedDebugTraceListItem = selectedDebugTraceId
    ? debugTraces.find((trace) => trace.id === selectedDebugTraceId) || null
    : null;
  const closeDebugTraceDetailModal = useCallback(() => {
    setShowDebugTraceDetailModal(false);
  }, []);
  const openDebugTraceDetailModal = useCallback((traceId: number) => {
    selectedDebugTraceIdRef.current = traceId;
    setSelectedDebugTraceId(traceId);
    setShowDebugTraceDetailModal(true);
  }, []);
  const latestDebugTrace = debugTraces[0] || null;
  const traceDetail = (
    <DebugTraceDetail
      key={selectedDebugTraceId}
      selectedDebugTraceId={selectedDebugTraceId}
      selectedDebugTraceDetail={selectedDebugTraceDetail}
    />
  );

  return (
    <>
      <div
        className="card"
        style={{
          marginBottom: 12,
          padding: 14,
          overflowWrap: "anywhere",
          display: "flex",
          flexDirection: "column",
          gap: 12,
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-start",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <div>
            <div
              style={{
                fontSize: 13,
                fontWeight: 600,
                color: "var(--color-text-primary)",
              }}
            >
              代理调试追踪
            </div>
            <div
              style={{
                fontSize: 12,
                color: "var(--color-text-muted)",
                marginTop: 4,
              }}
            >
              未开启时不记录新追踪；追踪详情通过弹窗按需查看。
            </div>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn btn-ghost"
              style={{ border: "1px solid var(--color-border)" }}
              aria-expanded={debugTracePanelExpanded}
              data-debug-trace-panel-toggle
              onClick={() => setDebugTracePanelExpanded((current) => !current)}
            >
              <svg
                width="14"
                height="14"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                style={{
                  transform: debugTracePanelExpanded
                    ? "rotate(180deg)"
                    : "rotate(0deg)",
                  transition: "transform 0.2s ease",
                }}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M19 9l-7 7-7-7"
                />
              </svg>
              {debugTracePanelExpanded ? "收起追踪面板" : "展开追踪面板"}
            </button>
            <button
              type="button"
              className={
                debugSettings.proxyDebugTraceEnabled
                  ? "btn btn-ghost btn-ghost-active"
                  : "btn btn-ghost"
              }
              style={{ border: "1px solid var(--color-border)" }}
              onClick={() => void handleQuickToggleDebugTrace()}
              disabled={debugPanelSaving || debugPanelLoading}
            >
              {debugSettings.proxyDebugTraceEnabled ? "关闭调试" : "开启调试"}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              style={{ border: "1px solid var(--color-border)" }}
              disabled={debugPanelSaving || debugPanelLoading}
              onClick={() => setShowDebugSettingsModal(true)}
            >
              调试设置
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              style={{ border: "1px solid var(--color-border)" }}
              onClick={() => void loadDebugState()}
              disabled={debugPanelLoading || debugPanelSaving}
            >
              {debugPanelLoading ? "刷新中..." : "刷新追踪"}
            </button>
          </div>
        </div>

        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: "12px 18px",
            alignItems: "center",
          }}
        >
          <CompactSummaryMetric
            label="状态"
            value={debugSettings.proxyDebugTraceEnabled ? "已开启" : "未开启"}
          />
          <CompactSummaryMetric
            label="最近追踪"
            value={`${debugTraces.length} 条`}
          />
          <CompactSummaryMetric
            label="最新时间"
            value={
              latestDebugTrace
                ? formatDateTimeLocal(latestDebugTrace.createdAt)
                : "暂无"
            }
          />
        </div>

        <div style={{ display: "grid", gap: 4 }}>
          <div style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
            记录内容：{formatProxyDebugCaptureSummary(debugSettings)}
          </div>
          <div style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
            过滤范围：{formatProxyDebugTargetSummary(debugSettings)}
          </div>
        </div>
      </div>

      <div
        className={`anim-collapse ${debugTracePanelExpanded ? "is-open" : ""}`.trim()}
        data-debug-trace-panel-body
        style={{ marginBottom: debugTracePanelExpanded ? 12 : 0 }}
      >
        <div className="anim-collapse-inner">
          <div className="card" style={{ padding: 12, overflowX: "auto" }}>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 12,
                flexWrap: "wrap",
                marginBottom: 12,
              }}
            >
              <div>
                <div
                  style={{
                    fontSize: 13,
                    fontWeight: 600,
                    color: "var(--color-text-primary)",
                  }}
                >
                  最近调试追踪
                </div>
                <div
                  style={{
                    fontSize: 12,
                    color: "var(--color-text-muted)",
                    marginTop: 4,
                  }}
                >
                  最多抓最近 20 条，列表分页每页 5
                  条；打开详情后各段内容可按需展开和收起。
                </div>
              </div>
              <div style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
                {debugSettings.proxyDebugTraceEnabled
                  ? "开启中，结果会自动刷新"
                  : "尚未开启"}
              </div>
            </div>

            {debugPanelLoading && debugTraces.length === 0 ? (
              <div
                style={{
                  color: "var(--color-text-muted)",
                  fontSize: 13,
                  paddingBottom: 12,
                }}
              >
                加载调试追踪中...
              </div>
            ) : debugTraces.length === 0 ? (
              <div
                style={{
                  padding: 14,
                  borderRadius: "var(--radius-sm)",
                  border: "1px solid var(--color-border-light)",
                  background: "var(--color-bg)",
                  color: "var(--color-text-muted)",
                  fontSize: 12,
                  lineHeight: 1.6,
                }}
              >
                {debugSettings.proxyDebugTraceEnabled
                  ? "暂时还没有新追踪。这里只显示开启后产生的新请求，等下一次代理请求进入就会出现在这里。"
                  : "调试追踪尚未开启。点击上方“开启调试”或“调试设置”后，新的代理请求会出现在这里。"}
              </div>
            ) : isMobile ? (
              <div className="mobile-card-list">
                {visibleDebugTraces.map((trace) => (
                  <MobileCard
                    key={trace.id}
                    title={trace.sessionId || `trace-${trace.id}`}
                    subtitle={formatDateTimeLocal(trace.createdAt)}
                    compact
                    headerActions={renderTraceStatusBadge(trace)}
                    footerActions={
                      <button
                        type="button"
                        className="btn btn-link"
                        onClick={() => openDebugTraceDetailModal(trace.id)}
                      >
                        查看详情
                      </button>
                    }
                  >
                    <MobileField
                      label="模型"
                      value={trace.requestedModel || "-"}
                    />
                    <MobileField
                      label="下游路径"
                      value={trace.downstreamPath || "-"}
                    />
                    <MobileField
                      label="上游路径"
                      value={trace.finalUpstreamPath || "-"}
                    />
                    <MobileField
                      label="客户端"
                      value={trace.clientKind || "-"}
                    />
                  </MobileCard>
                ))}
              </div>
            ) : (
              <table className="data-table" style={{ width: "100%" }}>
                <thead>
                  <tr>
                    <th>时间</th>
                    <th>Session</th>
                    <th>模型</th>
                    <th>下游路径</th>
                    <th>上游路径</th>
                    <th>客户端</th>
                    <th>{tr("状态")}</th>
                    <th style={{ textAlign: "right" }}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleDebugTraces.map((trace) => (
                    <tr key={trace.id}>
                      <td
                        style={{
                          fontSize: 12,
                          whiteSpace: "nowrap",
                          fontVariantNumeric: "tabular-nums",
                          color: "var(--color-text-secondary)",
                        }}
                      >
                        {formatDateTimeLocal(trace.createdAt)}
                      </td>
                      <td style={{ fontSize: 12, fontWeight: 600 }}>
                        {trace.sessionId || `trace-${trace.id}`}
                      </td>
                      <td style={{ fontSize: 12 }}>
                        {trace.requestedModel || "-"}
                      </td>
                      <td
                        style={{
                          fontSize: 12,
                          color: "var(--color-text-secondary)",
                        }}
                      >
                        {trace.downstreamPath || "-"}
                      </td>
                      <td
                        style={{
                          fontSize: 12,
                          color: "var(--color-text-secondary)",
                        }}
                      >
                        {trace.finalUpstreamPath || "-"}
                      </td>
                      <td
                        style={{
                          fontSize: 12,
                          color: "var(--color-text-secondary)",
                        }}
                      >
                        {trace.clientKind || "-"}
                      </td>
                      <td>{renderTraceStatusBadge(trace)}</td>
                      <td style={{ textAlign: "right" }}>
                        <button
                          type="button"
                          className="btn btn-link"
                          onClick={() => openDebugTraceDetailModal(trace.id)}
                        >
                          查看详情
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {debugTraces.length > 0 ? (
              <PaginationBar
                page={page}
                pageSize={pageSize}
                total={debugTraces.length}
                onPageChange={setPage}
                labelPrefix="调试追踪"
                showRange
              />
            ) : null}
          </div>
        </div>
      </div>

      <DebugSettingsDialog
        isMobile={isMobile}
        open={showDebugSettingsModal}
        settings={debugSettings}
        saving={debugPanelSaving}
        onClose={() => setShowDebugSettingsModal(false)}
        onSave={(draft) => void persistDebugSettings(draft, {
          successMessage: "代理调试设置已保存",
          closeAfterSave: true,
        })}
      />

      {isMobile ? (
        <MobileDrawer
          open={showDebugTraceDetailModal}
          onClose={closeDebugTraceDetailModal}
          title={selectedDebugTraceListItem?.sessionId || "追踪详情"}
          closeLabel="关闭追踪详情"
          side="right"
        >
          <div style={{ padding: 16, display: "grid", gap: 16 }}>
            {traceDetail}
          </div>
        </MobileDrawer>
      ) : (
        <CenteredModal
          open={showDebugTraceDetailModal}
          onClose={closeDebugTraceDetailModal}
          title={selectedDebugTraceListItem?.sessionId || "追踪详情"}
          maxWidth={920}
          closeOnBackdrop
          closeOnEscape
        >
          {traceDetail}
        </CenteredModal>
      )}
    </>
  );
}
