import { fetch, type RequestInit as UndiciRequestInit } from 'undici';
import { parseFiniteNumber } from '../../shared/numbers.js';
import { isRecord, parseJsonSafe } from '../../shared/values.js';
import { withSiteProxyRequestInit } from '../siteProxy.js';
import {
  ManagedSessionUnsupportedError,
  type ManagedSessionCredential,
  type ManagedSessionRefreshResult,
} from './base.js';

/** HttpOnly cookie New API issues on login; it is the long-lived session key. */
export const NEW_API_REFRESH_COOKIE = 'new_api_refresh';
export const NEW_API_MANAGED_SESSION_KIND = 'new-api-refresh-cookie';

/** Refresh rotate the HttpOnly cookie; aborting a sent request strands the session. */
const NEW_API_REFRESH_TIMEOUT_MS = 30_000;

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

function baseUrlOrigin(baseUrl: string): string {
  try {
    return new URL(normalizeBaseUrl(baseUrl)).origin;
  } catch {
    return '';
  }
}

function cookieValueFromText(cookieText: string, name: string): string {
  if (!cookieText) return '';
  for (const part of cookieText.split(';')) {
    const pair = part.trim();
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    if (pair.slice(0, eq).trim() !== name) continue;
    return pair.slice(eq + 1).trim();
  }
  return '';
}

/** Extract the New API refresh cookie from a Cookie header or Set-Cookie list. */
export function readNewApiRefreshCookie(cookieText: string): string {
  if (!cookieText) return '';
  const direct = cookieValueFromText(cookieText, NEW_API_REFRESH_COOKIE);
  if (direct) return direct;
  // Callers may hand us a newline-joined Set-Cookie block.
  for (const line of cookieText.split('\n')) {
    const value = cookieValueFromText(line, NEW_API_REFRESH_COOKIE);
    if (value) return value;
  }
  return '';
}

function sessionIdFromRefreshToken(refreshToken: string): string | undefined {
  const [sid, secret] = refreshToken.split('.');
  if (!sid || !secret || secret.includes('.')) return undefined;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sid) ? sid : undefined;
}

export function buildNewApiManagedSession(
  refreshToken: string,
  tokenExpiresAt?: number,
): ManagedSessionCredential {
  const trimmed = refreshToken.trim();
  const session: ManagedSessionCredential = {
    kind: NEW_API_MANAGED_SESSION_KIND,
    refreshToken: trimmed,
  };
  const sessionId = sessionIdFromRefreshToken(trimmed);
  if (sessionId) session.sessionId = sessionId;
  if (typeof tokenExpiresAt === 'number' && Number.isFinite(tokenExpiresAt) && tokenExpiresAt > 0) {
    session.tokenExpiresAt = Math.trunc(tokenExpiresAt);
  }
  return session;
}

export function parseNewApiAccessExpiresAt(value: unknown): number | undefined {
  const seconds = parseFiniteNumber(value);
  if (seconds === undefined || seconds <= 0) return undefined;
  return Math.trunc(seconds * 1000);
}

function readSetCookieRefreshToken(headers: Headers): string {
  try {
    const getSetCookie = (headers as { getSetCookie?: () => string[] }).getSetCookie;
    if (typeof getSetCookie === 'function') {
      for (const raw of getSetCookie.call(headers)) {
        const value = cookieValueFromText(String(raw || '').split(';')[0] || '', NEW_API_REFRESH_COOKIE);
        if (value) return value;
      }
    }
    const single = headers.get('set-cookie') || '';
    return readNewApiRefreshCookie(single);
  } catch {
    return '';
  }
}

function refreshFailureMessage(payload: unknown, status: number, rawText: string): string {
  if (isRecord(payload)) {
    const message = typeof payload.message === 'string' ? payload.message.trim() : '';
    const code = typeof payload.code === 'string' ? payload.code.trim() : '';
    if (message && code) return `${message} (${code})`;
    if (message) return message;
    if (code) return code;
  }
  const snippet = rawText.replace(/\s+/g, ' ').trim().slice(0, 160);
  return snippet ? `HTTP ${status}: ${snippet}` : `HTTP ${status}`;
}

/**
 * Exchange the stored `new_api_refresh` cookie for a fresh dashboard access
 * token. New API rotates the refresh secret on every call, so the rotated
 * value must be persisted by the caller; reusing the old secret revokes the
 * session.
 */
export async function refreshNewApiSession(
  baseUrl: string,
  session: ManagedSessionCredential,
): Promise<ManagedSessionRefreshResult> {
  const refreshToken = (session.refreshToken || '').trim();
  if (!refreshToken) throw new Error('new-api refresh cookie missing');

  const base = normalizeBaseUrl(baseUrl);
  const origin = baseUrlOrigin(base);
  const url = `${base}/api/user/auth/refresh`;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    Cookie: `${NEW_API_REFRESH_COOKIE}=${refreshToken}`,
    'User-Agent': 'metapi',
  };
  // New API's origin guard compares Origin (or Referer) with the request host;
  // without one it answers 403 whenever secure session cookies are enabled.
  if (origin) {
    headers.Origin = origin;
    headers.Referer = `${origin}/`;
  }
  if (session.sessionId) headers['X-Auth-Session'] = session.sessionId;

  const init: UndiciRequestInit = {
    method: 'POST',
    headers,
    body: '',
    redirect: 'error',
    signal: AbortSignal.timeout(NEW_API_REFRESH_TIMEOUT_MS),
  };
  const response = await fetch(url, await withSiteProxyRequestInit(url, init));
  const rawText = await response.text().catch(() => '');

  if (response.status === 404 || response.status === 405 || response.status === 501) {
    throw new ManagedSessionUnsupportedError(`站点未提供 ${url}`);
  }

  const payload: unknown = rawText.trim() ? parseJsonSafe<unknown>(rawText) : null;
  const data = isRecord(payload) && isRecord(payload.data) ? payload.data : null;
  const success = isRecord(payload) && payload.success === true;
  const accessToken = data && typeof data.access_token === 'string' ? data.access_token.trim() : '';
  if (!success || !accessToken) {
    throw Object.assign(new Error(`new-api session refresh failed: ${refreshFailureMessage(payload, response.status, rawText)}`), {
      status: response.status, headers: { 'retry-after': response.headers.get('retry-after') },
    });
  }

  const tokenExpiresAt = parseNewApiAccessExpiresAt(data?.access_expires_at);
  const rotated = readSetCookieRefreshToken(response.headers);
  // New API rotates the long-lived cookie on every refresh. A 200 response
  // without the rotated Set-Cookie means a proxy stripped it or the parser
  // missed it; keeping the old secret would replay a consumed token and get
  // the whole session family revoked, so fail closed instead.
  if (!rotated) {
    throw new Error('new-api session refresh failed: rotated refresh cookie missing');
  }
  const sessionData = isRecord(data?.session) ? data?.session : null;
  const responseSid = sessionData && typeof sessionData.sid === 'string' ? sessionData.sid.trim() : '';

  return {
    accessToken,
    tokenExpiresAt,
    session: {
      kind: NEW_API_MANAGED_SESSION_KIND,
      refreshToken: rotated,
      sessionId: responseSid || session.sessionId || sessionIdFromRefreshToken(rotated),
      tokenExpiresAt,
    },
  };
}

/**
 * Revoke every other dashboard login session of the current user and return
 * how many were closed. Automatic recovery logins call this so stale sessions
 * stop counting against the site's concurrent-session limit.
 */
export async function revokeOtherNewApiSessions(
  baseUrl: string,
  accessToken: string,
): Promise<number | null> {
  const token = (accessToken || '').trim();
  if (!token) return null;
  const url = `${normalizeBaseUrl(baseUrl)}/api/user/sessions/revoke-others`;
  const init: UndiciRequestInit = {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'User-Agent': 'metapi',
    },
    body: '',
    redirect: 'error',
    signal: AbortSignal.timeout(NEW_API_REFRESH_TIMEOUT_MS),
  };
  const response = await fetch(url, await withSiteProxyRequestInit(url, init));
  const rawText = await response.text().catch(() => '');
  if (!response.ok) return null;
  const payload: unknown = rawText.trim() ? parseJsonSafe<unknown>(rawText) : null;
  if (!isRecord(payload) || payload.success !== true || !isRecord(payload.data)) return null;
  const count = parseFiniteNumber(payload.data.revoked_count);
  return count === undefined ? null : Math.max(0, Math.trunc(count));
}
