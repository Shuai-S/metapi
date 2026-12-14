import { describe, expect, it } from 'vitest';
import {
  type AuthRecoveryState,
  isAuthRecoveryBlocked,
  nextAuthFailure,
  nextAuthSuccess,
  readAuthRecovery,
} from './authRecoveryPolicy.js';

const now = Date.parse('2026-04-06T02:00:00Z');
const minute = 60_000;
const iso = (ms = now) => new Date(ms).toISOString();

describe('auth recovery policy', () => {
  it.each([
    ['TURNSTILE_VERIFICATION_FAILED', 'verification_required'],
    ['腾讯云验证码校验失败', 'verification_required'],
    ['请先完成二次验证', 'verification_required'],
    ['腾讯防水墙验证失败', 'verification_required'],
    [{ response: { status: 403, data: { reason: 'TENCENT_CAPTCHA_REQUIRED' } } }, 'verification_required'],
    [{ shieldBlocked: true, message: '站点登录被验证码或反爬验证拦截' }, 'verification_required'],
    [{ shieldBlocked: true }, 'site_blocked'],
    ['HTTP 403 Forbidden', 'site_blocked'],
    ['站点拒绝访问', 'site_blocked'],
    ['Cloudflare: Sorry, you have been blocked', 'site_blocked'],
    ['Access denied by site', 'site_blocked'],
    ['USER_DISABLED', 'account_disabled'],
    ['用户已停用', 'account_disabled'],
    [{ status: 401, reason: 'INVALID_CREDENTIALS' }, 'credentials_invalid'],
    ['Sub2API 登录失败：邮箱或密码不正确', 'credentials_invalid'],
    ['AUTH_SESSION_LIMIT', 'session_limit'],
    ['AUTH_SESSION_ISSUANCE_LIMIT', 'session_limit'],
    ['登录会话数已达上限', 'session_limit'],
    ['登录设备已满', 'session_limit'],
    ['maximum number of active sessions reached', 'session_limit'],
    ['HTTP 401: invalid refresh token (REFRESH_TOKEN_INVALID)', 'refresh_rejected'],
    ['REFRESH_TOKEN_REVOKED', 'refresh_rejected'],
    ['AUTH_REFRESH_INVALID', 'refresh_rejected'],
    ['invalid_grant', 'refresh_rejected'],
    ['new-api session refresh failed: AUTH_SESSION_EXPIRED', 'refresh_rejected'],
    ['new-api session refresh failed: rotated refresh cookie missing', 'refresh_rejected'],
    ['刷新凭证已被撤销', 'refresh_rejected'],
    [{ code: 'refresh_rejected' }, 'refresh_rejected'],
  ] as const)('requires manual action for %j', (error, reason) => {
    const state = nextAuthFailure(null, error, now);
    expect(state).toMatchObject({
      state: 'action_required', reason, failures: 1, lastFailureAt: iso(), lastSuccessAt: null, nextRetryAt: null,
    });
    expect(isAuthRecoveryBlocked(state, now + 365 * 24 * 60 * minute)).toBe(true);
  });

  it('keeps a verification block through a late timeout and resets backoff on success', () => {
    const initial = nextAuthSuccess(null, now);
    const blocked = nextAuthFailure(initial, new Error('Turnstile failed'), now + 1);
    const late = nextAuthFailure(blocked, 'timeout', now + 2);
    expect(late).toEqual({ ...blocked, lastFailureAt: iso(now + 2), failures: 2 });
    expect(late.lastSuccessAt).toBe(iso());
    const healthy = nextAuthSuccess(late, now + 3);
    expect(healthy).toMatchObject({
      state: 'healthy', reason: null, failures: 0, nextRetryAt: null,
      lastSuccessAt: iso(now + 3), lastFailureAt: iso(now + 2),
    });
    expect(isAuthRecoveryBlocked(healthy, now + 3)).toBe(false);
    expect(nextAuthFailure(healthy, 'timeout', now + 4).nextRetryAt).toBe(iso(now + 4 + 5 * minute));
  });

  it('turns a refresh rejection with a stored password into a growing cooldown instead of a manual block', () => {
    let previous: AuthRecoveryState | null = null;
    let ms = now;
    for (const delay of [5, 15, 60, 6 * 60, 24 * 60]) {
      previous = nextAuthFailure(previous, 'REFRESH_TOKEN_INVALID', ms, { recoverableRefreshRejection: true });
      ms += delay * minute;
      expect(previous).toMatchObject({ state: 'cooldown', reason: 'refresh_rejected', nextRetryAt: iso(ms) });
      expect(isAuthRecoveryBlocked(previous, ms - 1)).toBe(true);
      expect(isAuthRecoveryBlocked(previous, ms)).toBe(false);
    }
  });

  it('backs off network failures for 5, 15, then at most 60 minutes, until the exact deadline', () => {
    let previous: AuthRecoveryState | null = null;
    let ms = now;
    expect(isAuthRecoveryBlocked(previous, ms)).toBe(false);
    for (const [error, delay] of [
      [new Error('fetch failed'), 5],
      [{ code: 'refresh_rejected', cause: { code: 'ECONNRESET' } }, 15],
      ['网络连接超时', 60],
      [{ code: 'UND_ERR_CONNECT_TIMEOUT' }, 60],
    ] as const) {
      previous = nextAuthFailure(previous, error, ms);
      ms += delay * minute;
      expect(previous).toMatchObject({ state: 'cooldown', reason: 'network', nextRetryAt: iso(ms) });
      expect(isAuthRecoveryBlocked(previous, ms - 1)).toBe(true);
      expect(isAuthRecoveryBlocked(previous, ms)).toBe(false);
    }
  });

  it.each([
    { code: 'refresh_rejected', message: 'HTTP 502' },
    { status: 502, message: 'Cloudflare Bad Gateway' },
    { statusCode: 503 },
    { response: { status: 503 }, message: 'fetch failed' },
  ])('waits 30 minutes for upstream errors %j', (error) => {
    expect(nextAuthFailure(null, error, now)).toMatchObject({
      state: 'cooldown', reason: 'upstream', nextRetryAt: iso(now + 30 * minute),
    });
  });

  it.each([
    [{ status: 429, retryAfterMs: 1234 }, 1234],
    [{ status: 429, retryAfterMs: 3000, headers: { 'Retry-After': '60' } }, 3000],
    [{ code: 'refresh_rejected', cause: { statusCode: 429, retryAfterMs: 2345 } }, 2345],
    [{ message: 'HTTP 429', headers: { 'Retry-After': '120' } }, 120_000],
    [{ response: { status: 429, headers: new Headers({ 'Retry-After': '90' }) } }, 90_000],
    [{ cause: { response: { status: 429, headers: { 'Retry-After': new Date(now + minute).toUTCString() } } } }, minute],
    [{ status: 429, retryAfterMs: -1, response: { headers: { 'retry-after': '45' } } }, 45_000],
    [{ status: 429, headers: { 'retry-after': 'malformed' } }, 15 * minute],
    [{ status: 429, headers: { 'retry-after': '-30' } }, 15 * minute],
    [{ status: 429, retryAfterMs: 1e15 }, 15 * minute],
    [{ status: 429, retryAfterMs: Number.MAX_VALUE }, 15 * minute],
  ] as const)('handles 429 retry hints %j', (error, delay) => {
    expect(nextAuthFailure(null, error, now)).toMatchObject({
      state: 'cooldown', reason: 'rate_limited', nextRetryAt: iso(now + delay),
    });
  });

  it('ignores arbitrary upstream content and stores only a fixed message', () => {
    const error = { message: 'raw-user-data', details: 'private-response' };
    const state = nextAuthFailure(null, error, now);
    expect(state).toEqual(nextAuthFailure(null, null, now));
    expect(state).toMatchObject({ reason: 'unknown', nextRetryAt: iso(now + 15 * minute) });
    for (const expected of [state, nextAuthSuccess(state, now + 1), nextAuthFailure(null, 'captcha', now)]) {
      const authRecovery = { ...expected, ...error };
      expect(readAuthRecovery(JSON.stringify({ authRecovery }))).toEqual(expected);
    }
  });

  it('ignores missing, corrupt or inconsistent state in extraConfig', () => {
    for (const config of [null, undefined, 'broken', '[]', '{}', '{"authRecovery":true}']) {
      expect(readAuthRecovery(config)).toBeNull();
    }
    const state = nextAuthFailure(null, 'network', now);
    for (const invalid of [
      { state: 'action_required' }, { reason: 'captcha' }, { reason: 'account_disabled' },
      { failures: -1 }, { failures: 0.5 }, { failures: '1' }, { lastFailureAt: null },
      { lastSuccessAt: '01/01/2026' }, { nextRetryAt: 'not-a-date' }, { nextRetryAt: null },
    ]) {
      expect(readAuthRecovery(JSON.stringify({ authRecovery: { ...state, ...invalid } }))).toBeNull();
    }
  });
});
