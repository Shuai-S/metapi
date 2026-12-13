import type { ProxyLogDetail } from "../../api.js";

const PROXY_LOG_CLIENT_FAMILY_LABELS: Record<string, string> = {
  codex: "Codex",
  claude_code: "Claude Code",
  gemini_cli: "Gemini CLI",
  generic: "通用",
};

export function formatLatency(ms: number) {
  if (ms >= 1000) {
    return `${(ms / 1000).toFixed(ms >= 10000 ? 0 : 1)}s`;
  }
  return `${ms}ms`;
}

export function latencyColor(ms: number) {
  if (ms >= 3000) return "var(--color-danger)";
  if (ms >= 2000)
    return "color-mix(in srgb, var(--color-warning) 30%, var(--color-danger))";
  if (ms >= 1500)
    return "color-mix(in srgb, var(--color-warning) 60%, var(--color-danger))";
  if (ms >= 1000) return "var(--color-warning)";
  if (ms > 500)
    return "color-mix(in srgb, var(--color-success) 60%, var(--color-warning))";
  return "var(--color-success)";
}

export function latencyBgColor(ms: number) {
  if (ms >= 3000)
    return "color-mix(in srgb, var(--color-danger) 12%, transparent)";
  if (ms >= 1000)
    return "color-mix(in srgb, var(--color-warning) 12%, transparent)";
  return "color-mix(in srgb, var(--color-success) 12%, transparent)";
}

export function firstByteColor(ms: number) {
  if (ms >= 3000) return "var(--color-danger)";
  if (ms >= 1000) return "var(--color-warning)";
  return "var(--color-primary)";
}

export function firstByteBgColor(ms: number) {
  if (ms >= 3000)
    return "color-mix(in srgb, var(--color-danger) 12%, transparent)";
  if (ms >= 1000)
    return "color-mix(in srgb, var(--color-warning) 12%, transparent)";
  return "color-mix(in srgb, var(--color-primary) 12%, transparent)";
}

export function formatStreamModeLabel(isStream: boolean | null | undefined) {
  if (isStream == null) return null;
  return isStream ? "流式" : "非流";
}

export function formatFirstByteLabel(ms: number | null | undefined) {
  if (!Number.isFinite(ms) || typeof ms !== "number" || ms < 0) return null;
  return `首字 ${formatLatency(ms)}`;
}

export function formatProxyLogTokenValue(value: number | null | undefined): string {
  return typeof value === "number" ? value.toLocaleString() : "--";
}

export function renderDownstreamKeySummary(log: ProxyLogDetail) {
  const parts = [
    log.downstreamKeyName ? `下游 Key: ${log.downstreamKeyName}` : null,
    log.downstreamKeyGroupName ? `主分组: ${log.downstreamKeyGroupName}` : null,
    Array.isArray(log.downstreamKeyTags) && log.downstreamKeyTags.length > 0
      ? `标签: ${log.downstreamKeyTags.join(" / ")}`
      : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join("，") : null;
}

function formatProxyLogClientFamilyLabel(
  clientFamily?: string | null,
  options?: { includeGeneric?: boolean },
) {
  const normalized =
    typeof clientFamily === "string" ? clientFamily.trim().toLowerCase() : "";
  if (!normalized) return null;
  if (!options?.includeGeneric && normalized === "generic") return null;
  return PROXY_LOG_CLIENT_FAMILY_LABELS[normalized] || clientFamily || null;
}

export function resolveProxyLogClientDisplay(
  log: Pick<
    ProxyLogDetail,
    "clientFamily" | "clientAppName" | "clientConfidence"
  >,
  options?: { includeGeneric?: boolean },
) {
  const familyLabel = formatProxyLogClientFamilyLabel(
    log.clientFamily,
    options,
  );
  const appName =
    typeof log.clientAppName === "string" ? log.clientAppName.trim() : "";
  if (appName) {
    return {
      primary: appName,
      secondary: familyLabel,
      heuristic: log.clientConfidence === "heuristic",
    };
  }
  return {
    primary: familyLabel,
    secondary: null,
    heuristic: false,
  };
}

export function renderProxyLogClientCell(
  log: Pick<
    ProxyLogDetail,
    "clientFamily" | "clientAppName" | "clientConfidence"
  >,
  options?: { includeGeneric?: boolean },
) {
  const display = resolveProxyLogClientDisplay(log, options);
  if (!display.primary) {
    return <span style={{ color: "var(--color-text-muted)" }}>-</span>;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          flexWrap: "wrap",
        }}
      >
        <span>{display.primary}</span>
        {display.heuristic ? (
          <span
            className="badge"
            style={{
              fontSize: 10,
              color: "var(--color-text-muted)",
              borderColor: "var(--color-border)",
            }}
          >
            推测
          </span>
        ) : null}
      </div>
      {display.secondary ? (
        <span style={{ fontSize: 11, color: "var(--color-text-muted)" }}>
          {display.secondary}
        </span>
      ) : null}
    </div>
  );
}
