import type { OAuthQuotaInfo, OAuthQuotaWindowInfo } from '../../api.js';
import { asTrimmedString } from '../../valueHelpers.js';

function resolveQuotaStatusLabel(status?: OAuthQuotaInfo['status']): string {
  if (status === 'unsupported') return '不支持';
  if (status === 'error') return '获取失败';
  return '支持';
}

function resolveQuotaSourceLabel(source?: OAuthQuotaInfo['source']): string {
  return source === 'official' ? '官方' : '响应头推断';
}

function formatResetLabel(value?: string | null): string {
  const text = asTrimmedString(value);
  if (!text) return '';
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return text;
  const diffMs = date.getTime() - Date.now();
  if (diffMs <= 0) return '现在';
  const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
  const diffMinutes = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));
  if (diffHours >= 24) {
    const days = Math.floor(diffHours / 24);
    return `${days}d ${diffHours % 24}h`;
  }
  if (diffHours > 0) return `${diffHours}h ${diffMinutes}m`;
  return `${Math.max(1, diffMinutes)}m`;
}

function resolveQuotaWindowPercent(window?: OAuthQuotaWindowInfo | null): number | null {
  if (!window?.supported) return null;
  if (typeof window.used === 'number' && typeof window.limit === 'number' && window.limit > 0) {
    return Math.max(0, Math.min(100, Math.round((window.used / window.limit) * 100)));
  }
  if (typeof window.remaining === 'number' && typeof window.limit === 'number' && window.limit > 0) {
    return Math.max(0, Math.min(100, Math.round(((window.limit - window.remaining) / window.limit) * 100)));
  }
  return null;
}

function resolveQuotaWindowSummary(window?: OAuthQuotaWindowInfo | null): string {
  if (!window || !window.supported) return '';
  if (typeof window.used === 'number' && typeof window.limit === 'number') {
    return `${window.used} / ${window.limit}`;
  }
  if (typeof window.remaining === 'number' && typeof window.limit === 'number') {
    return `剩余 ${window.remaining} / ${window.limit}`;
  }
  if (typeof window.limit === 'number') return `总量 ${window.limit}`;
  return window.message || '官方未提供';
}

function QuotaWindowRow({
  label,
  window,
}: {
  label: string;
  window?: OAuthQuotaWindowInfo | null;
}) {
  const percent = resolveQuotaWindowPercent(window);
  const summary = resolveQuotaWindowSummary(window);
  const tone = percent != null && percent >= 90
    ? 'var(--color-danger)'
    : percent != null && percent >= 70
      ? 'var(--color-warning)'
      : 'var(--color-primary)';

  return (
    <div className="oauth-window-row">
      <div className="oauth-window-row-header">
        <span className="oauth-window-pill">{label}</span>
        <div className="oauth-window-meter">
          <div
            className="oauth-window-meter-fill"
            style={{
              width: `${percent ?? 0}%`,
              background: percent == null ? 'var(--color-border)' : tone,
            }}
          />
        </div>
        <span className="oauth-window-value">{percent == null ? 'N/A' : `${percent}%`}</span>
        {summary && percent == null ? <span className="oauth-window-summary">{summary}</span> : null}
        {window?.resetAt ? (
          <span className="oauth-window-reset">重置 {formatResetLabel(window.resetAt)}</span>
        ) : null}
      </div>
    </div>
  );
}

export default function OAuthQuota({ quota }: { quota: OAuthQuotaInfo }) {
  return (
    <>
      <div className="oauth-quota-meta">
        <span className={`badge oauth-badge ${quota.status === 'error' ? 'badge-warning' : quota.status === 'unsupported' ? 'badge-muted' : 'badge-info'}`}>
          {resolveQuotaStatusLabel(quota.status)}
        </span>
        <span className="oauth-cell-tertiary">{resolveQuotaSourceLabel(quota.source)}</span>
      </div>
      <QuotaWindowRow label="5h" window={quota.windows.fiveHour} />
      <QuotaWindowRow label="7d" window={quota.windows.sevenDay} />
    </>
  );
}
