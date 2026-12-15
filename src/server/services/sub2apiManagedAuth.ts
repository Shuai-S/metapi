import { authSuccessPatch, AuthRecoveryPausedError, blockedRecovery, canRetryBlockedAuthRecovery, recordAuthFailure, sameRecoveryOwner } from './authRecoveryService.js';
import { fetch, Headers } from 'undici';
import { errorMessage } from '../shared/errors.js';
import { isRecord } from '../shared/values.js';
import { exactTextMatch } from '../db/textComparison.js';
import { and, eq } from 'drizzle-orm';
import { db, runtimeDbDialect, schema } from '../db/index.js';
import {
  getSub2ApiAuthFromExtraConfig,
  mergeAccountExtraConfig,
  resolveProxyUrlFromExtraConfig,
} from './accountExtraConfig.js';
import { withSiteRecordProxyRequestInit } from './siteProxy.js';
import { normalizeSessionToken, parseSiteUrl, protectSessionHeaders } from './checkinPresets/transport.js';

export const SUB2API_MANAGED_REFRESH_LEAD_MS = 120 * 1000;

/**
 * Slow deployments answer /api/v1/auth/refresh in 15s or more, and a refresh
 * response rotates the one-shot token: aborting a request that already reached
 * the server loses the new refresh token and strands the account. Keep this
 * well above observed latency instead of a tight client budget.
 */
export const SUB2API_REFRESH_TIMEOUT_MS = 30 * 1000;

type Sub2ApiRefreshedCredentials = {
  accessToken: string;
  refreshToken: string;
  tokenExpiresAt: number;
};

function normalizeNonEmptyString(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.trim();
}

function normalizeErrorSnippet(value: string): string {
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (!normalized) return '';
  return normalized.length > 200
    ? `${normalized.slice(0, 197)}...`
    : normalized;
}

function parseSub2ApiRefreshPayload(payload: unknown): Sub2ApiRefreshedCredentials | null {
  if (!isRecord(payload)) return null;
  const code = typeof payload.code === 'number'
    ? payload.code
    : (typeof payload.code === 'string' ? Number.parseInt(payload.code.trim(), 10) : Number.NaN);
  if (!Number.isFinite(code) || code !== 0) return null;
  if (!isRecord(payload.data)) return null;
  const data = payload.data;

  const accessToken = normalizeNonEmptyString(data.access_token);
  const refreshToken = normalizeNonEmptyString(data.refresh_token);
  const expiresInSeconds = typeof data.expires_in === 'number' && Number.isFinite(data.expires_in)
    ? data.expires_in
    : (typeof data.expires_in === 'string' ? Number.parseInt(data.expires_in.trim(), 10) : Number.NaN);

  if (!accessToken || !refreshToken || !Number.isFinite(expiresInSeconds) || expiresInSeconds <= 0) {
    return null;
  }

  return {
    accessToken,
    refreshToken,
    tokenExpiresAt: Date.now() + Math.trunc(expiresInSeconds) * 1000,
  };
}

function parseJsonPayload(rawText: string): unknown {
  if (!rawText.trim()) return null;
  try {
    return JSON.parse(rawText) as unknown;
  } catch {
    return null;
  }
}

function buildSub2ApiRefreshFailureMessage(input: {
  status?: number;
  rawText?: string;
  payload?: unknown;
}): string {
  const prefix = typeof input.status === 'number' && Number.isFinite(input.status) && input.status > 0
    ? `sub2api token refresh failed: HTTP ${Math.trunc(input.status)}`
    : 'sub2api token refresh failed';

  if (isRecord(input.payload)) {
    const message = normalizeNonEmptyString(
      input.payload.message
      ?? input.payload.error
      ?? input.payload.error_description,
    );
    const reason = normalizeNonEmptyString(input.payload.reason);
    if (message && reason && reason.toLowerCase() !== message.toLowerCase()) {
      return `${prefix}: ${message} (${reason})`;
    }
    if (message) {
      return `${prefix}: ${message}`;
    }
    if (reason) {
      return `${prefix}: ${reason}`;
    }
  }

  const fallbackSnippet = normalizeErrorSnippet(input.rawText || '');
  if (fallbackSnippet) {
    return `${prefix}: ${fallbackSnippet}`;
  }

  return prefix;
}

export function isSub2ApiPlatform(platform?: string | null): boolean {
  return (platform || '').trim().toLowerCase() === 'sub2api';
}

export function isManagedSub2ApiTokenDue(
  tokenExpiresAt?: number,
  nowMs = Date.now(),
): boolean {
  if (!(typeof tokenExpiresAt === 'number' && Number.isFinite(tokenExpiresAt) && tokenExpiresAt > 0)) {
    return false;
  }
  return tokenExpiresAt - nowMs <= SUB2API_MANAGED_REFRESH_LEAD_MS;
}

export async function refreshSub2ApiManagedSession(params: {
  account: typeof schema.accounts.$inferSelect;
  site: typeof schema.sites.$inferSelect;
  currentAccessToken: string;
  currentExtraConfig: string | null;
}): Promise<{ accessToken: string; extraConfig: string }> {
  const currentOwner = await db.select().from(schema.accounts).where(eq(schema.accounts.id, params.account.id)).get();
  const expectedOwner = { ...params.account, accessToken: params.currentAccessToken, extraConfig: params.currentExtraConfig };
  if (!currentOwner || currentOwner.status === 'disabled' || !sameRecoveryOwner(expectedOwner, currentOwner)) {
    throw new Error('sub2api credentials changed before refresh');
  }
  const paused = blockedRecovery(currentOwner.extraConfig);
  // A rejected refresh token is retried once so the caller can fall back to a
  // password login; other manual states stay blocked.
  if (paused && !canRetryBlockedAuthRecovery(currentOwner.extraConfig)) throw new AuthRecoveryPausedError(paused);
  const managedAuth = getSub2ApiAuthFromExtraConfig(params.currentExtraConfig);
  const refreshToken = managedAuth?.refreshToken || '';
  if (!refreshToken) throw new Error('sub2api managed refresh token missing');

  const siteUrl = parseSiteUrl(params.site.url);
  if (!siteUrl) throw new Error('Invalid Sub2API site URL');
  siteUrl.pathname = `${siteUrl.pathname.replace(/\/+$/, '')}/api/v1/auth/refresh`;
  let status = 0;
  let retryAfter: string | null = null;
  let rawText = '';
  let payload: unknown = null;
  try {
    const init = withSiteRecordProxyRequestInit(params.site, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(SUB2API_REFRESH_TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: refreshToken }),
    }, resolveProxyUrlFromExtraConfig(params.currentExtraConfig));
    const headers = protectSessionHeaders(new Headers(init.headers), normalizeSessionToken(params.currentAccessToken));
    headers.set('content-type', 'application/json');
    const response = await fetch(siteUrl.toString(), { ...init, headers: Object.fromEntries(headers) });
    status = response.status;
    retryAfter = response.headers?.get?.('retry-after') ?? null;
    rawText = await response.text().catch(() => '');
    payload = parseJsonPayload(rawText);
  } catch (err) {
    await recordAuthFailure(currentOwner, err);
    throw new Error(errorMessage(err, 'sub2api token refresh request failed'));
  }

  const refreshed = status >= 200 && status < 300 ? parseSub2ApiRefreshPayload(payload) : null;
  if (!refreshed) {
    const failure = Object.assign(new Error(buildSub2ApiRefreshFailureMessage({ status, rawText, payload })), {
      status, headers: { 'retry-after': retryAfter },
    });
    await recordAuthFailure(currentOwner, failure);
    throw failure;
  }

  // 网络请求期间允许编辑账户；只在凭据未被替换时合并当前配置。
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = await db.select().from(schema.accounts).where(eq(schema.accounts.id, params.account.id)).get();
    if (!current || !sameRecoveryOwner(currentOwner, current)) {
      throw new Error('sub2api credentials changed during refresh');
    }
    const nextExtraConfig = mergeAccountExtraConfig(current.extraConfig, {
      ...authSuccessPatch(current.extraConfig),
      sub2apiAuth: { refreshToken: refreshed.refreshToken, tokenExpiresAt: refreshed.tokenExpiresAt },
    });
    const result = await db.update(schema.accounts).set({
      accessToken: refreshed.accessToken,
      extraConfig: nextExtraConfig,
      status: current.status === 'expired' ? 'active' : current.status,
      updatedAt: new Date().toISOString(),
    }).where(and(
      eq(schema.accounts.id, current.id),
      eq(schema.accounts.identityRevision, params.account.identityRevision),
      exactTextMatch(schema.accounts.accessToken, current.accessToken, runtimeDbDialect),
      eq(schema.accounts.status, current.status),
      exactTextMatch(schema.accounts.extraConfig, current.extraConfig, runtimeDbDialect),
    )).run();
    if (result.changes === 1) return { accessToken: refreshed.accessToken, extraConfig: nextExtraConfig };
  }
  throw new Error('sub2api account changed during refresh');
}
