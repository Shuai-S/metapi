import React, { useCallback, useState } from "react";
import type { ProxyDebugTraceDetail } from "../../api.js";
import { copyToClipboard } from "../../browser.js";
import { useToast } from "../../components/Toast.js";

export type ProxyDebugTraceDetailState = {
  loading: boolean;
  data?: ProxyDebugTraceDetail;
  error?: string;
};

type ProxyDebugTraceAttempt = ProxyDebugTraceDetail["attempts"][number];
type StoredDebugPreviewPayload = {
  __metapiTruncated?: boolean;
  preview?: string;
  originalBytes?: number;
  storedBytes?: number;
};

const formSectionStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 12,
  padding: 14,
  border: "1px solid var(--color-border-light)",
  borderRadius: "var(--radius-md)",
  background: "var(--color-bg-card)",
};
const debugCodeBlockStyle: React.CSSProperties = {
  whiteSpace: "pre-wrap",
  wordBreak: "break-word",
  margin: 0,
  padding: 12,
  borderRadius: "var(--radius-sm)",
  border: "1px solid var(--color-border-light)",
  background: "var(--color-bg)",
  fontFamily: "var(--font-mono)",
  fontSize: 12,
  lineHeight: 1.5,
  overflowX: "auto",
};
const detailInfoGridStyle: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(min(180px, 100%), 1fr))",
  gap: 12,
};
const detailInfoItemStyle: React.CSSProperties = {
  display: "grid",
  gap: 4,
  minWidth: 0,
};
const detailInfoLabelStyle: React.CSSProperties = {
  fontSize: 12,
  color: "var(--color-text-muted)",
};
const detailInfoValueStyle: React.CSSProperties = {
  fontSize: 13,
  color: "var(--color-text-primary)",
  fontWeight: 600,
  minWidth: 0,
  wordBreak: "break-word",
};
const detailSectionTitleStyle: React.CSSProperties = {
  fontSize: 13,
  fontWeight: 600,
  color: "var(--color-text-primary)",
};
const detailExpandableCardStyle: React.CSSProperties = {
  border: "1px solid var(--color-border-light)",
  borderRadius: "var(--radius-sm)",
  background: "var(--color-bg-card)",
  overflow: "hidden",
};
const detailExpandableSummaryStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 10,
  width: "100%",
  padding: "10px 12px",
  fontSize: 13,
  fontWeight: 600,
  color: "var(--color-text-primary)",
  borderBottom: "1px solid var(--color-border-light)",
  background:
    "color-mix(in srgb, var(--color-bg-card) 86%, var(--color-bg) 14%)",
};

type DetailDisclosureCardProps = {
  title: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
};

function DetailDisclosureCard({
  title,
  defaultOpen = false,
  children,
}: DetailDisclosureCardProps) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div style={detailExpandableCardStyle}>
      <button
        type="button"
        aria-expanded={open}
        aria-label={`${open ? "收起" : "展开"}${title}`}
        style={{
          ...detailExpandableSummaryStyle,
          border: "none",
          cursor: "pointer",
        }}
        onClick={() => setOpen((current) => !current)}
      >
        <span style={{ overflowWrap: "anywhere", textAlign: "left" }}>{title}</span>
        <span
          style={{
            fontSize: 12,
            color: "var(--color-text-muted)",
            flexShrink: 0,
          }}
        >
          {open ? "收起" : "展开"}
        </span>
      </button>
      {open ? children : null}
    </div>
  );
}

function stringifyStoredDebugValue(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function parseStoredDebugPreview(value: unknown): {
  raw: string | null;
  displayText: string;
  truncated: boolean;
  note: string | null;
} {
  const raw = stringifyStoredDebugValue(value);
  if (!raw) {
    return {
      raw: null,
      displayText: "-",
      truncated: false,
      note: null,
    };
  }

  try {
    const parsed = JSON.parse(raw) as StoredDebugPreviewPayload | string;
    if (typeof parsed === "string") {
      return {
        raw,
        displayText: parsed || "-",
        truncated: false,
        note: null,
      };
    }

    if (
      parsed &&
      typeof parsed === "object" &&
      parsed.__metapiTruncated &&
      typeof parsed.preview === "string"
    ) {
      const originalBytes = Number(parsed.originalBytes || 0);
      const storedBytes = Number(parsed.storedBytes || 0);
      return {
        raw,
        displayText: parsed.preview || "-",
        truncated: true,
        note:
          originalBytes > 0 && storedBytes > 0
            ? `内容已截断展示，原始 ${originalBytes} bytes，当前保留 ${storedBytes} bytes。复制按钮会复制当前数据库里保存的内容。`
            : "内容已截断展示。复制按钮会复制当前数据库里保存的内容。",
      };
    }
  } catch {
    // Fall through to display the saved raw value directly.
  }

  return {
    raw,
    displayText: raw,
    truncated: false,
    note: null,
  };
}

export function DebugTraceDetail({
  selectedDebugTraceId, selectedDebugTraceDetail,
}: {
  selectedDebugTraceId: number | null;
  selectedDebugTraceDetail?: ProxyDebugTraceDetailState;
}) {
  const toast = useToast();
  const handleCopyStoredDebugValue = useCallback(
    async (label: string, value: unknown) => {
      const normalized = parseStoredDebugPreview(value);
      if (!normalized.raw) {
        toast.error(`${label}为空，无法复制`);
        return;
      }
      try {
        await copyToClipboard(normalized.raw);
        toast.success(`已复制${label}`);
      } catch (error: any) {
        toast.error(error?.message || `复制${label}失败`);
      }
    },
    [toast],
  );

  function renderAttemptDetail(attempt: ProxyDebugTraceAttempt) {
    const serializedAttempt = [
      `targetUrl: ${attempt.targetUrl}`,
      `runtimeExecutor: ${attempt.runtimeExecutor || "-"}`,
      `recoverApplied: ${attempt.recoverApplied ? "true" : "false"}`,
      `downgradeDecision: ${attempt.downgradeDecision ? "true" : "false"}`,
      `downgradeReason: ${attempt.downgradeReason || "-"}`,
      "",
      "requestHeaders:",
      stringifyStoredDebugValue(attempt.requestHeadersJson) || "-",
      "",
      "requestBody:",
      stringifyStoredDebugValue(attempt.requestBodyJson) || "-",
      "",
      "responseHeaders:",
      stringifyStoredDebugValue(attempt.responseHeadersJson) || "-",
      "",
      "responseBody:",
      stringifyStoredDebugValue(attempt.responseBodyJson) || "-",
      "",
      "rawErrorText:",
      attempt.rawErrorText || "-",
      "",
      "memoryWrite:",
      stringifyStoredDebugValue(attempt.memoryWriteJson) || "-",
    ].join("\n");

    return (
      <DetailDisclosureCard
        key={attempt.id}
        title={`#${attempt.attemptIndex + 1} · ${attempt.endpoint} · ${attempt.responseStatus ?? "-"} · ${attempt.requestPath}`}
      >
        <div style={{ padding: 12, display: "grid", gap: 12 }}>
          <div style={detailInfoGridStyle}>
            <div style={detailInfoItemStyle}>
              <div style={detailInfoLabelStyle}>目标地址</div>
              <div
                style={{
                  ...detailInfoValueStyle,
                  fontFamily: "var(--font-mono)",
                  fontSize: 12,
                }}
              >
                {attempt.targetUrl || "-"}
              </div>
            </div>
            <div style={detailInfoItemStyle}>
              <div style={detailInfoLabelStyle}>执行器</div>
              <div style={detailInfoValueStyle}>
                {attempt.runtimeExecutor || "-"}
              </div>
            </div>
            <div style={detailInfoItemStyle}>
              <div style={detailInfoLabelStyle}>恢复逻辑</div>
              <div style={detailInfoValueStyle}>
                {attempt.recoverApplied ? "已应用" : "未应用"}
              </div>
            </div>
            <div style={detailInfoItemStyle}>
              <div style={detailInfoLabelStyle}>降级决策</div>
              <div style={detailInfoValueStyle}>
                {attempt.downgradeDecision ? "已触发" : "未触发"}
              </div>
            </div>
          </div>
          {attempt.downgradeReason ? (
            <div style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
              降级原因：{attempt.downgradeReason}
            </div>
          ) : null}
          <pre style={debugCodeBlockStyle}>{serializedAttempt}</pre>
        </div>
      </DetailDisclosureCard>
    );
  }

  function renderStoredDebugDetails(
    title: string,
    value: unknown,
    options?: { defaultOpen?: boolean; copyLabel?: string },
  ) {
    const normalized = parseStoredDebugPreview(value);
    const copyLabel = options?.copyLabel || title;

    return (
      <DetailDisclosureCard title={title} defaultOpen={options?.defaultOpen}>
        <div style={{ padding: 12, display: "grid", gap: 10 }}>
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button
              type="button"
              className="btn btn-ghost"
              style={{
                border: "1px solid var(--color-border)",
                padding: "6px 12px",
              }}
              aria-label={`复制${copyLabel}`}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                void handleCopyStoredDebugValue(copyLabel, value);
              }}
            >
              复制当前保存内容
            </button>
          </div>
          {normalized.note ? (
            <div style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
              {normalized.note}
            </div>
          ) : null}
          <pre style={debugCodeBlockStyle}>{normalized.displayText}</pre>
        </div>
      </DetailDisclosureCard>
    );
  }

  if (!selectedDebugTraceId) {
    return (
      <div style={{ color: "var(--color-text-muted)", fontSize: 13 }}>
        暂无追踪详情。请选择一条最近追踪后再查看。
      </div>
    );
  }

  if (selectedDebugTraceDetail?.loading) {
    return (
      <div style={{ color: "var(--color-text-muted)", fontSize: 13 }}>
        加载追踪详情中...
      </div>
    );
  }

  if (selectedDebugTraceDetail?.error) {
    return (
      <div style={{ color: "var(--color-danger)", fontSize: 13 }}>
        {selectedDebugTraceDetail.error}
      </div>
    );
  }

  if (!selectedDebugTraceDetail?.data) {
    return (
      <div style={{ color: "var(--color-text-muted)", fontSize: 13 }}>
        暂无追踪详情。
      </div>
    );
  }

  const traceDetail = selectedDebugTraceDetail.data.trace;

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <div style={{ ...formSectionStyle, gap: 10 }}>
        <div style={detailSectionTitleStyle}>基础信息</div>
        <div style={detailInfoGridStyle}>
          <div style={detailInfoItemStyle}>
            <div style={detailInfoLabelStyle}>下游路径</div>
            <div style={detailInfoValueStyle}>
              {traceDetail.downstreamPath || "-"}
            </div>
          </div>
          <div style={detailInfoItemStyle}>
            <div style={detailInfoLabelStyle}>Session</div>
            <div style={detailInfoValueStyle}>
              {traceDetail.sessionId || "-"}
            </div>
          </div>
          <div style={detailInfoItemStyle}>
            <div style={detailInfoLabelStyle}>模型</div>
            <div style={detailInfoValueStyle}>
              {traceDetail.requestedModel || "-"}
            </div>
          </div>
          <div style={detailInfoItemStyle}>
            <div style={detailInfoLabelStyle}>最终上游路径</div>
            <div style={detailInfoValueStyle}>
              {traceDetail.finalUpstreamPath || "-"}
            </div>
          </div>
        </div>
      </div>

      <div style={{ display: "grid", gap: 10 }}>
        {renderStoredDebugDetails(
          "候选 endpoint",
          traceDetail.endpointCandidatesJson,
          {
            copyLabel: "候选 endpoint",
          },
        )}
        {renderStoredDebugDetails(
          "原始下游请求头",
          traceDetail.requestHeadersJson,
          {
            copyLabel: "原始下游请求头",
          },
        )}
        {renderStoredDebugDetails(
          "原始下游请求体",
          traceDetail.requestBodyJson,
          {
            copyLabel: "原始下游请求体",
          },
        )}
        {renderStoredDebugDetails(
          "最终响应",
          traceDetail.finalResponseBodyJson,
          {
            copyLabel: "最终响应",
          },
        )}
      </div>

      <DetailDisclosureCard
        title={`Attempt 记录 (${selectedDebugTraceDetail.data.attempts.length})`}
      >
        <div style={{ padding: 12, display: "grid", gap: 8 }}>
          {selectedDebugTraceDetail.data.attempts.length === 0 ? (
            <div style={{ color: "var(--color-text-muted)", fontSize: 13 }}>
              暂无 attempt 记录
            </div>
          ) : (
            selectedDebugTraceDetail.data.attempts.map(renderAttemptDetail)
          )}
        </div>
      </DetailDisclosureCard>
    </div>
  );
}
