import { isRecord } from '../../valueHelpers.js';
import { formatDateTimeMinuteLocal, parseServerUtcDateTime } from '../../domain/checkinLogTime.js';
import { parseAccountExtraConfig } from '../helpers/accountConnection.js';
import type { ConnectionAuthState } from '../helpers/connectionListQuery.js';

export const authRecoveryBadges = {
  action_required: { label: '需人工授权', cls: 'badge-error' },
  cooldown: { label: '续期冷却中', cls: 'badge-warning' },
  healthy: { label: '认证正常', cls: 'badge-success' },
} satisfies Record<ConnectionAuthState, { label: string; cls: string }>;

// 兼容旧配置时只展示已知原因，绝不把上游错误、任意 message 或原始配置写入 DOM。
const reasons = new Map([
  ['verification_required', '站点要求人工验证'],
  ['credentials_invalid', '登录凭据无效'],
  ['session_limit', '登录会话已达上限'],
  ['account_disabled', '站点已停用账号'],
  ['site_blocked', '站点限制访问'],
  ['refresh_rejected', '站点拒绝续期'],
  ['rate_limited', '请求过于频繁'],
  ['network', '网络连接失败'],
  ['upstream', '上游服务暂不可用'],
]);

function recoveryTime(value: unknown) {
  return typeof value === 'string' && parseServerUtcDateTime(value)
    ? formatDateTimeMinuteLocal(value)
    : null;
}

// 仅允许打开站点本身，不携带 API 路径、参数或片段，也不接受含用户信息的 URL。
export function authorizationSiteOrigin(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    return url.username || url.password ? undefined : url.origin;
  } catch {
    return undefined;
  }
}

export function resolveAuthRecovery(account: { authRecovery?: unknown; extraConfig?: unknown }) {
  const raw = account.authRecovery ?? parseAccountExtraConfig(account).authRecovery;
  if (!isRecord(raw)) return null;
  const { state, failures, reason } = raw;
  if (state !== 'action_required' && state !== 'healthy' && state !== 'cooldown') return null;
  return {
    state,
    reason: typeof reason === 'string' ? reasons.get(reason) : undefined,
    failures: typeof failures === 'number' && Number.isSafeInteger(failures) && failures > 0 ? failures : 0,
    lastSuccessAt: recoveryTime(raw.lastSuccessAt),
    lastFailureAt: recoveryTime(raw.lastFailureAt),
    nextRetryAt: recoveryTime(raw.nextRetryAt),
  } as const;
}

type AuthRecoveryNoticeProps = {
  recovery: NonNullable<ReturnType<typeof resolveAuthRecovery>>;
  siteOrigin?: string;
};

export default function AuthRecoveryNotice({ recovery, siteOrigin }: AuthRecoveryNoticeProps) {
  const { state, reason, failures, lastSuccessAt, lastFailureAt, nextRetryAt } = recovery;
  const badge = authRecoveryBadges[state];
  const manual = state === 'action_required';
  return (
    <div style={{ fontSize: 12, lineHeight: 1.6, overflowWrap: 'anywhere' }}>
      <details onClick={(event) => event.stopPropagation()}>
        <summary style={{ cursor: 'pointer' }} title="查看认证详情">
          <span className={`badge ${badge.cls}`} style={{ fontSize: 11 }}>{badge.label}</span>
          {state !== 'healthy' && <span style={{ display: 'block' }}>{reason ?? '续期失败，原因未知'}</span>}
        </summary>
        <div style={{ color: 'var(--color-text-muted)' }}>
          <div>上次续期：{lastSuccessAt ?? '暂无记录'}</div>
          {lastFailureAt && <div>上次失败：{lastFailureAt}</div>}
          {failures > 0 && <div>连续失败：{failures} 次</div>}
          <div>下次重试：{manual ? '等待人工授权' : nextRetryAt ?? '暂无计划'}</div>
          {manual && <div>请在原站完成验证，再回到这里修复连接。</div>}
        </div>
      </details>
      {manual && siteOrigin && (
        <a className="btn btn-link btn-link-primary" href={siteOrigin} target="_blank" rel="noopener noreferrer">
          前往原站授权 ↗
        </a>
      )}
    </div>
  );
}
