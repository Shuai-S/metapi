import type { ProxyLogDetail, ProxyLogUsageSource } from "../../api.js";
import { formatDateTimeLocal } from "../helpers/checkinLogTime.js";
import { parseProxyLogPathMeta } from "../helpers/proxyLogPathMeta.js";
import {
  formatFirstByteLabel, formatLatency, formatProxyLogTokenValue, formatStreamModeLabel,
  renderDownstreamKeySummary, renderProxyLogClientCell,
} from "./logDisplay.js";

export type ProxyLogDetailState = {
  loading: boolean;
  data?: ProxyLogDetail;
  error?: string;
};

function formatCompactNumber(value: number, digits = 6) {
  if (!Number.isFinite(value)) return "0";
  const formatted = value.toFixed(digits).replace(/\.?0+$/, "");
  return formatted || "0";
}

function formatPerMillionPrice(value: number) {
  return `$${formatCompactNumber(value)} / 1M tokens`;
}

function formatBillingDetailSummary(log: ProxyLogDetail) {
  const detail = log.billingDetails;
  if (!detail) return null;
  return `模型倍率 ${formatCompactNumber(detail.pricing.modelRatio)}，输出倍率 ${formatCompactNumber(detail.pricing.completionRatio)}，缓存倍率 ${formatCompactNumber(detail.pricing.cacheRatio)}，缓存创建倍率 ${formatCompactNumber(detail.pricing.cacheCreationRatio)}，分组倍率 ${formatCompactNumber(detail.pricing.groupRatio)}`;
}

function formatProxyLogUsageSource(
  source: ProxyLogUsageSource | undefined,
): string | null {
  if (source === "upstream") return "上游返回";
  if (source === "self-log") return "站点日志回填";
  if (source === "unknown") return "未知";
  return null;
}

function buildBillingProcessLines(log: ProxyLogDetail) {
  const detail = log.billingDetails;
  if (!detail) return [];

  const lines = [
    `提示价格：${formatPerMillionPrice(detail.breakdown.inputPerMillion)}`,
    `补全价格：${formatPerMillionPrice(detail.breakdown.outputPerMillion)}`,
  ];

  if (detail.usage.cacheReadTokens > 0) {
    lines.push(
      `缓存价格：${formatPerMillionPrice(detail.breakdown.cacheReadPerMillion)} (缓存倍率: ${formatCompactNumber(detail.pricing.cacheRatio)})`,
    );
  }

  if (detail.usage.cacheCreationTokens > 0) {
    lines.push(
      `缓存创建价格：${formatPerMillionPrice(detail.breakdown.cacheCreationPerMillion)} (缓存创建倍率: ${formatCompactNumber(detail.pricing.cacheCreationRatio)})`,
    );
  }

  const parts = [
    `提示 ${detail.usage.billablePromptTokens.toLocaleString()} tokens / 1M tokens * $${formatCompactNumber(detail.breakdown.inputPerMillion)}`,
  ];

  if (detail.usage.cacheReadTokens > 0) {
    parts.push(
      `缓存 ${detail.usage.cacheReadTokens.toLocaleString()} tokens / 1M tokens * $${formatCompactNumber(detail.breakdown.cacheReadPerMillion)}`,
    );
  }

  if (detail.usage.cacheCreationTokens > 0) {
    parts.push(
      `缓存创建 ${detail.usage.cacheCreationTokens.toLocaleString()} tokens / 1M tokens * $${formatCompactNumber(detail.breakdown.cacheCreationPerMillion)}`,
    );
  }

  parts.push(
    `补全 ${detail.usage.completionTokens.toLocaleString()} tokens / 1M tokens * $${formatCompactNumber(detail.breakdown.outputPerMillion)} = $${detail.breakdown.totalCost.toFixed(6)}`,
  );
  lines.push(parts.join(" + "));

  return lines;
}

function BillingDetails({ log }: { log: ProxyLogDetail }) {
  const usage = log.billingDetails?.usage;
  const process = buildBillingProcessLines(log);
  return (
    <>
      {usage && usage.cacheReadTokens > 0 && (
        <div>缓存 Tokens：{usage.cacheReadTokens.toLocaleString()}</div>
      )}
      {usage && usage.cacheCreationTokens > 0 && (
        <div>缓存创建 Tokens：{usage.cacheCreationTokens.toLocaleString()}</div>
      )}
      <strong>计费过程</strong>
      {process.length > 0 ? (
        <div>
          <div>{formatBillingDetailSummary(log)}</div>
          {process.map((line) => <div key={line}>{line}</div>)}
          <span style={{ color: "var(--color-text-muted)" }}>仅供参考，以实际扣费为准</span>
        </div>
      ) : (
        <div>
          输入 {formatProxyLogTokenValue(log.promptTokens)} tokens + 输出{" "}
          {formatProxyLogTokenValue(log.completionTokens)} tokens = 总计{" "}
          {formatProxyLogTokenValue(log.totalTokens)} tokens
          {typeof log.estimatedCost === "number" && (
            <>，预估费用 <strong>${log.estimatedCost.toFixed(6)}</strong></>
          )}
        </div>
      )}
    </>
  );
}

export function LogDetails({ log, state }: { log: ProxyLogDetail; state?: ProxyLogDetailState }) {
  const paths = parseProxyLogPathMeta(log.errorMessage ?? undefined);
  const mode = formatStreamModeLabel(log.isStream);
  const firstByte = formatFirstByteLabel(log.firstByteLatencyMs);
  const keySummary = renderDownstreamKeySummary(log);
  const usageSource = formatProxyLogUsageSource(log.usageSource ?? paths.usageSource);
  const success = log.status === "success";

  return (
    <section
      aria-label="日志详情"
      style={{
        display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 6, minWidth: 0,
        fontSize: 12, lineHeight: 1.65, color: "var(--color-text-secondary)", overflowWrap: "anywhere",
      }}
    >
      <strong style={{ color: "var(--color-warning)" }}>日志详情</strong>
      <div>
        请求模型: <strong>{log.modelRequested}</strong>
        {log.modelActual && log.modelActual !== log.modelRequested && (
          <> → 实际模型: <strong>{log.modelActual}</strong></>
        )}
      </div>
      <div>
        时间: {formatDateTimeLocal(log.createdAt)}，状态:{" "}
        <strong style={{ color: success ? "var(--color-success)" : "var(--color-danger)" }}>
          {success ? "成功" : "失败"}
        </strong>
        {mode && `，模式: ${mode}`}
        {firstByte && `，${firstByte}`}
        ，用时: {formatLatency(log.latencyMs)}，重试: {log.retryCount || 0}
      </div>
      {state?.loading && <span role="status">加载详情中...</span>}
      {state?.error && <span role="alert" style={{ color: "var(--color-danger)" }}>{state.error}</span>}
      {state?.data && (
        <div>站点: {log.siteName || "未知站点"}，账号: {log.username || "未知账号"}</div>
      )}
      <div>用量来源：{usageSource || "未知"}</div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        客户端：{renderProxyLogClientCell(log, { includeGeneric: true })}
      </div>
      {keySummary && <div>{keySummary}</div>}
      <BillingDetails log={log} />
      {state?.data && (
        <>
          <div>下游请求路径：<code>{paths.downstreamPath || "未记录"}</code></div>
          <div>上游请求路径：<code>{paths.upstreamPath || "未记录"}</code></div>
          {paths.errorMessage && (
            <div style={{ whiteSpace: "pre-wrap", color: "var(--color-danger)" }}>
              错误信息：{paths.errorMessage}
            </div>
          )}
        </>
      )}
    </section>
  );
}
