import { authSuccessPatch, AuthRecoveryPausedError, blockedRecovery, isRecoverableRefreshRejection, recordAuthFailure } from './authRecoveryService.js';
import { and, eq } from 'drizzle-orm';
import { db, runtimeDbDialect, schema } from '../db/index.js';
import { exactTextMatch } from '../db/textComparison.js';
import { errorMessage } from '../shared/errors.js';
import {
  getManagedSessionFromExtraConfig,
  getSub2ApiAuthFromExtraConfig,
  mergeAccountExtraConfig,
  resolveProxyUrlFromExtraConfig,
  toStoredManagedSession,
} from './accountExtraConfig.js';
import { getAdapter } from './platforms/index.js';
import type { PlatformAdapter } from './platforms/base.js';
import { withAccountProxyOverride } from './siteProxy.js';

type AccountRow = typeof schema.accounts.$inferSelect;
type SiteRow = typeof schema.sites.$inferSelect;

/**
 * Renew the access token this long before it expires so hot paths (balance,
 * check-in, token sync) never observe a dead token.
 */
export const MANAGED_SESSION_REFRESH_LEAD_MS = 120 * 1000;

const refreshInFlight = new Map<number, Promise<ManagedSessionRefreshOutcome>>();

export type ManagedSessionRefreshOutcome = {
  accessToken: string;
  extraConfig: string;
};

export class ManagedSessionRefreshError extends Error {
  constructor(message: string, public readonly code:
    | 'unsupported_platform'
    | 'credential_missing'
    | 'refresh_rejected'
    | 'credentials_changed') {
    super(message);
    this.name = 'ManagedSessionRefreshError';
  }
}

export function supportsManagedSessionRefresh(adapter?: PlatformAdapter | null): boolean {
  return Boolean(adapter?.supportsManagedSessionRefresh && typeof adapter.refreshSession === 'function');
}

export function isManagedSessionDue(
  tokenExpiresAt?: number,
  nowMs = Date.now(),
): boolean {
  if (!(typeof tokenExpiresAt === 'number' && Number.isFinite(tokenExpiresAt) && tokenExpiresAt > 0)) {
    return false;
  }
  return tokenExpiresAt - nowMs <= MANAGED_SESSION_REFRESH_LEAD_MS;
}

async function invalidateRoutingCache(): Promise<void> {
  try {
    const { invalidateTokenRouterCache } = await import('./tokenRouter.js');
    invalidateTokenRouterCache();
  } catch {}
}

/**
 * Exchange a stored session credential for a fresh access token and persist
 * both sides idempotently. The site rotates the refresh secret on every call,
 * so the write is a compare-and-set: when another worker already rotated the
 * credential we re-read its result instead of overwriting it with ours.
 */
export async function refreshManagedAccountSession(params: {
  account: AccountRow;
  site: SiteRow;
  adapter?: PlatformAdapter | null;
}): Promise<ManagedSessionRefreshOutcome> {
  const adapter = params.adapter ?? getAdapter(params.site.platform);
  if (!supportsManagedSessionRefresh(adapter)) {
    throw new ManagedSessionRefreshError(
      `平台不支持登录态复用: ${params.site.platform}`,
      'unsupported_platform',
    );
  }
  const paused = blockedRecovery(params.account.extraConfig);
  // A rejected refresh token is retried once so the caller can fall back to a
  // password login; other manual states stay blocked.
  if (paused && !isRecoverableRefreshRejection(params.account.extraConfig)) throw new AuthRecoveryPausedError(paused);
  const stored = getManagedSessionFromExtraConfig(params.account.extraConfig);
  if (!stored) {
    throw new ManagedSessionRefreshError('账号没有可复用的登录态凭据', 'credential_missing');
  }

  let refreshed;
  try {
    refreshed = await withAccountProxyOverride(
      resolveProxyUrlFromExtraConfig(params.account.extraConfig),
      () => adapter!.refreshSession!(params.site.url, stored),
    );
  } catch (error) {
    const message = errorMessage(error, '登录态刷新失败');
    await recordAuthFailure(params.account, error);
    throw new ManagedSessionRefreshError(message, 'refresh_rejected');
  }

  const accessToken = String(refreshed?.accessToken || '').trim();
  if (!accessToken) {
    await recordAuthFailure(params.account, new Error('AUTH_REFRESH_INVALID'));
    throw new ManagedSessionRefreshError('登录态刷新未返回访问令牌', 'refresh_rejected');
  }
  const nextSession = toStoredManagedSession({
    ...refreshed.session,
    kind: refreshed.session.kind || stored.kind,
    refreshToken: refreshed.session.refreshToken || stored.refreshToken,
    sessionId: refreshed.session.sessionId || stored.sessionId,
    tokenExpiresAt: refreshed.tokenExpiresAt ?? refreshed.session.tokenExpiresAt,
  });

  // The network call may have taken seconds; only merge into the credential
  // that was actually refreshed, otherwise a concurrent login wins.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = await db.select().from(schema.accounts)
      .where(eq(schema.accounts.id, params.account.id)).get();
    if (!current || current.status === 'disabled') {
      throw new ManagedSessionRefreshError(
        '刷新期间账号已失效，跳过本次写入',
        'credentials_changed',
      );
    }
    if (!sameRefreshOwner(params.account, current)) {
      // Another worker rotated the same credential first. Its access token is
      // the only one that matches the stored refresh secret; overwriting with
      // ours would leave a consumed secret in the database.
      const winner = adoptedRefreshOutcome(current);
      if (winner) return winner;
      throw new ManagedSessionRefreshError(
        '刷新期间登录凭据已被替换，跳过本次写入',
        'credentials_changed',
      );
    }
    const nextExtraConfig = mergeAccountExtraConfig(current.extraConfig, {
      ...authSuccessPatch(current.extraConfig),
      managedSession: nextSession,
    });
    const result = await db.update(schema.accounts).set({
      accessToken,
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
    if (result.changes === 1) {
      await invalidateRoutingCache();
      return { accessToken, extraConfig: nextExtraConfig };
    }
  }
  const latest = await db.select().from(schema.accounts)
    .where(eq(schema.accounts.id, params.account.id)).get();
  if (latest && !sameRefreshOwner(params.account, latest)) {
    const winner = adoptedRefreshOutcome(latest);
    if (winner) return winner;
  }
  throw new ManagedSessionRefreshError('刷新期间账号已被修改，跳过本次写入', 'credentials_changed');
}

/**
 * Compare only the credential fields a refresh competes over. Recovery metadata
 * (for example authRecovery.lastSuccessAt) changes on every successful balance
 * probe and must not be mistaken for another worker taking the credential.
 */
function sameRefreshOwner(before: AccountRow, current: AccountRow): boolean {
  const currentManaged = getManagedSessionFromExtraConfig(current.extraConfig);
  const beforeManaged = getManagedSessionFromExtraConfig(before.extraConfig);
  const currentSub2Api = getSub2ApiAuthFromExtraConfig(current.extraConfig);
  const beforeSub2Api = getSub2ApiAuthFromExtraConfig(before.extraConfig);
  return before.identityRevision === current.identityRevision
    && before.siteId === current.siteId
    && before.accessToken === current.accessToken
    && (beforeManaged?.refreshToken ?? '') === (currentManaged?.refreshToken ?? '')
    && (beforeSub2Api?.refreshToken ?? '') === (currentSub2Api?.refreshToken ?? '');
}

/** Another worker already exchanged the credential; reuse its result. */
function adoptedRefreshOutcome(current: AccountRow | null | undefined): ManagedSessionRefreshOutcome | null {
  if (!current || current.status === 'disabled') return null;
  const accessToken = String(current.accessToken || '').trim();
  if (!accessToken) return null;
  return { accessToken, extraConfig: current.extraConfig || '' };
}

async function loadAccountWithSite(accountId: number): Promise<{
  account: AccountRow;
  site: SiteRow;
} | null> {
  const row = await db
    .select()
    .from(schema.accounts)
    .innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id))
    .where(eq(schema.accounts.id, accountId))
    .get();
  if (!row) return null;
  return { account: row.accounts, site: row.sites };
}

export async function refreshManagedAccountSessionSingleflight(
  accountId: number,
): Promise<ManagedSessionRefreshOutcome> {
  const existing = refreshInFlight.get(accountId);
  if (existing) return existing;
  const task = (async () => {
    const loaded = await loadAccountWithSite(accountId);
    if (!loaded) {
      throw new ManagedSessionRefreshError(`账号 #${accountId} 不存在`, 'credentials_changed');
    }
    if (loaded.account.status === 'disabled' || loaded.site.status === 'disabled') {
      throw new ManagedSessionRefreshError(`账号 #${accountId} 或站点已禁用`, 'credentials_changed');
    }
    return refreshManagedAccountSession(loaded);
  })().finally(() => {
    refreshInFlight.delete(accountId);
  });
  refreshInFlight.set(accountId, task);
  return task;
}

/**
 * Close the user's other dashboard sessions. Automatic recovery logins call
 * this so old sessions stop counting against the site's session cap; the
 * current token's own session is kept by the site.
 */
export async function revokeOtherManagedSessions(params: {
  account: AccountRow;
  site: SiteRow;
  accessToken: string;
  adapter?: PlatformAdapter | null;
}): Promise<number | null> {
  const adapter = params.adapter ?? getAdapter(params.site.platform);
  if (!adapter?.revokeOtherSessions) return null;
  try {
    return await withAccountProxyOverride(
      resolveProxyUrlFromExtraConfig(params.account.extraConfig),
      () => adapter.revokeOtherSessions!(params.site.url, params.accessToken),
    );
  } catch (error) {
    console.warn(`[managed-session] 账号 #${params.account.id} 撤销其它会话失败: ${errorMessage(error, 'unknown error')}`);
    return null;
  }
}
