import { z } from 'zod';
import { getResponseHeader } from '../shared/headers.js';
import { parseFiniteNumber } from '../shared/numbers.js';
import { asRecordOrEmpty, parseRecordOrEmpty } from '../shared/values.js';

const manualReason = z.enum([
  'verification_required', 'credentials_invalid', 'session_limit',
  'account_disabled', 'site_blocked', 'refresh_rejected',
]);
const retryReason = z.enum(['rate_limited', 'network', 'upstream', 'unknown', 'refresh_rejected']);
const timestamp = z.iso.datetime();
const failure = z.object({
  message: z.string(),
  failures: z.int().positive(),
  lastFailureAt: timestamp,
  lastSuccessAt: timestamp.nullable(),
});
const recovery = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('healthy'),
    reason: z.null(),
    message: z.string(),
    failures: z.literal(0),
    lastFailureAt: timestamp.nullable(),
    lastSuccessAt: timestamp,
    nextRetryAt: z.null(),
  }),
  failure.extend({ state: z.literal('action_required'), reason: manualReason, nextRetryAt: z.null() }),
  failure.extend({ state: z.literal('cooldown'), reason: retryReason, nextRetryAt: timestamp }),
]);

export type AuthRecoveryState = z.infer<typeof recovery>;
type FailureReason = NonNullable<AuthRecoveryState['reason']>;

const messages: Record<FailureReason | 'healthy', string> = {
  healthy: '账号认证正常。',
  verification_required: '请在站点完成安全验证后重新绑定账号。',
  credentials_invalid: '账号或密码有误，请核对后重新绑定账号。',
  session_limit: '登录会话已达上限，请在站点清理旧会话后重新绑定账号。',
  account_disabled: '账号已被停用，请联系站点管理员。',
  site_blocked: '访问被站点拦截，请在站点确认访问权限。',
  refresh_rejected: '登录凭据已失效，请重新授权或绑定账号。',
  rate_limited: '站点限制了请求频率，稍后自动重试。',
  network: '网络连接失败，稍后自动重试。',
  upstream: '站点服务暂不可用，稍后自动重试。',
  unknown: '账号认证暂未成功，稍后自动重试。',
};

export function readAuthRecovery(extraConfig: string | null | undefined): AuthRecoveryState | null {
  const parsed = recovery.safeParse(parseRecordOrEmpty(extraConfig).authRecovery);
  if (!parsed.success) return null;
  // 旧备份里的提示可能包含上游响应，只按已校验的状态重建文案。
  return { ...parsed.data, message: messages[parsed.data.reason ?? 'healthy'] };
}

export function isAuthRecoveryBlocked(state: AuthRecoveryState | null, nowMs: number): boolean {
  return state?.state === 'action_required'
    || (state?.state === 'cooldown' && Date.parse(state.nextRetryAt) > nowMs);
}

export function nextAuthSuccess(previous: AuthRecoveryState | null, nowMs: number): AuthRecoveryState {
  return {
    state: 'healthy',
    reason: null,
    message: messages.healthy,
    failures: 0,
    lastFailureAt: previous?.lastFailureAt ?? null,
    lastSuccessAt: new Date(nowMs).toISOString(),
    nextRetryAt: null,
  };
}

function authFailureReason(error: unknown): FailureReason {
  const source = asRecordOrEmpty(error);
  const cause = asRecordOrEmpty(source.cause);
  const response = asRecordOrEmpty(source.response ?? cause.response);
  const payload = asRecordOrEmpty(response.data);
  // 只看常见的错误字段，避免遍历请求配置、请求头或循环引用。
  const text = [
    error, source.cause, response.data,
    ...[source, cause, payload].flatMap((part) => [
      part.message, part.code, part.reason, part.error, part.error_description, part.name,
    ]),
  ].filter((value) => typeof value === 'string').join(' ').toLowerCase().replace(/[\s_-]+/g, ' ');
  const status = [source.status, source.statusCode, response.status, cause.status, cause.statusCode, source.code]
    .map(parseFiniteNumber).find((code) => code !== undefined && code >= 400 && code < 600)
    ?? Number(text.match(/\b(401|403|408|429|5\d\d)\b/)?.[1]);

  if (/turnstile|captcha|challenge|tencent verification|human verification|verification required/.test(text)
    || /验证码|人机验证|安全验证|腾讯验证|腾讯防水墙|两步验证|二次验证|反爬验证/.test(text)) {
    return 'verification_required';
  }
  if (/(user|account).{0,18}(disabled|inactive|suspended|banned|deactivated|not active|blocked)/.test(text)
    || /(账号|账户|用户).{0,10}(停用|禁用|封禁|冻结|未激活)/.test(text)) {
    return 'account_disabled';
  }
  if (/(?:session (issuance )?limit|too many (active )?sessions|max(imum)?.{0,20}sessions)/.test(text)
    || /(?:会话|登录设备).{0,12}(上限|已满|过多|超限)/.test(text)) {
    return 'session_limit';
  }
  if (/(invalid|wrong|incorrect|bad) (credentials|(?:email or |username or )?password)/.test(text)
    || /(credentials|password).{0,12}(invalid|incorrect|wrong)|password decrypt failed/.test(text)
    || /密码.{0,6}(错误|不正确|不对|无效|解密失败)/.test(text)) {
    return 'credentials_invalid';
  }
  if (source.shieldBlocked === true || /access (denied|blocked)|site blocked|you have been blocked|acw sc/.test(text)
    || /拒绝访问|访问.{0,8}(拒绝|拦截|受限)|站点.{0,8}拦截|风控拦截|反爬/.test(text)) {
    return 'site_blocked';
  }

  // 托管会话服务会将网络和 HTTP 错误也包装为 refresh_rejected，先识别可重试的原因。
  if (status === 429 || /rate limit|too many requests|请求过于频繁|限流/.test(text)) return 'rate_limited';
  if (status >= 500 || /bad gateway|service unavailable|gateway timeout/.test(text)) return 'upstream';
  if (status === 408 || /fetch failed|network|timeout|timed out|socket|connection (reset|refused)|网络|超时/.test(text)
    || /econn|enotfound|etimedout|eai again|ehostunreach|enetunreach/.test(text)) {
    return 'network';
  }
  if (status === 401 || /invalid grant|credential missing|(?:invalid|expired|revoked) (refresh|session)/.test(text)
    || /(?:refresh|session).{0,24}(invalid|rejected|revoked|expired|reused|missing)/.test(text)
    || /(?:刷新|会话|登录态|凭据).{0,12}(过期|拒绝|失效|无效|撤销|吊销)/.test(text)) {
    return 'refresh_rejected';
  }
  if (status === 403 || /forbidden|cloudflare/.test(text)) return 'site_blocked';
  return 'unknown';
}

const MINUTE = 60_000;
const NETWORK_DELAYS = [5 * MINUTE, 15 * MINUTE, 60 * MINUTE];
/**
 * 刷新令牌被拒但账号还存有登录密码时的重试梯度。
 * 先按短间隔给一次机会，再逐步拉长，避免每分钟重复密码登录。
 */
const REFRESH_REJECTION_DELAYS = [
  5 * MINUTE,
  15 * MINUTE,
  60 * MINUTE,
  6 * 60 * MINUTE,
  24 * 60 * MINUTE,
];

function rateLimitDelay(error: unknown, nowMs: number): number {
  const source = asRecordOrEmpty(error);
  const cause = asRecordOrEmpty(source.cause);
  const response = asRecordOrEmpty(source.response ?? cause.response);
  const explicitMs = parseFiniteNumber(source.retryAfterMs ?? cause.retryAfterMs ?? response.retryAfterMs);
  const headers = asRecordOrEmpty(response.headers ?? source.headers ?? cause.headers);
  const header = getResponseHeader(headers, 'retry-after');
  const fromHeader = header && /^\d+$/.test(header)
    ? Number(header) * 1000
    : header?.endsWith('GMT') ? Date.parse(header) - nowMs : undefined;
  for (const delay of [explicitMs, fromHeader]) {
    if (delay && delay > 0 && new Date(nowMs + Math.ceil(delay)).getUTCFullYear() <= 9999) return Math.ceil(delay);
  }
  return 15 * MINUTE;
}

function isManual(reason: FailureReason): reason is z.infer<typeof manualReason> {
  return Object.hasOwn(manualReason.enum, reason);
}

export function nextAuthFailure(
  previous: AuthRecoveryState | null,
  error: unknown,
  nowMs: number,
  options: { recoverableRefreshRejection?: boolean } = {},
): AuthRecoveryState {
  let reason = authFailureReason(error);
  const recoverableRefreshRejection = reason === 'refresh_rejected'
    && options.recoverableRefreshRejection === true;
  // 迟到的短暂故障不能解除已记录的人工验证要求。
  if (previous?.state === 'action_required' && !isManual(reason) && !recoverableRefreshRejection) {
    reason = previous.reason;
  }
  const failures = Math.min((previous?.failures ?? 0) + 1, Number.MAX_SAFE_INTEGER);
  const details = {
    failures,
    message: messages[reason],
    lastFailureAt: new Date(nowMs).toISOString(),
    lastSuccessAt: previous?.lastSuccessAt ?? null,
  };
  if (recoverableRefreshRejection) {
    const delay = REFRESH_REJECTION_DELAYS[Math.min(failures, REFRESH_REJECTION_DELAYS.length) - 1];
    return {
      ...details,
      state: 'cooldown',
      reason: 'refresh_rejected',
      nextRetryAt: new Date(nowMs + delay).toISOString(),
    };
  }
  if (isManual(reason)) {
    return { ...details, state: 'action_required', reason, nextRetryAt: null };
  }

  let delay = 15 * MINUTE;
  if (reason === 'network') delay = NETWORK_DELAYS[Math.min(failures, NETWORK_DELAYS.length) - 1];
  if (reason === 'upstream') delay = 30 * MINUTE;
  if (reason === 'rate_limited') delay = rateLimitDelay(error, nowMs);
  return { ...details, state: 'cooldown', reason, nextRetryAt: new Date(nowMs + delay).toISOString() };
}
