import { and, eq } from 'drizzle-orm';
import { db, runtimeDbDialect, schema } from '../db/index.js';
import { exactTextMatch } from '../db/textComparison.js';
import { getAutoReloginConfig, getManagedSessionFromExtraConfig, getSub2ApiAuthFromExtraConfig, mergeAccountExtraConfig } from './accountExtraConfig.js';
import { isAuthRecoveryBlocked, nextAuthFailure, nextAuthSuccess, readAuthRecovery, type AuthRecoveryState } from './authRecoveryPolicy.js';
import { formatUtcSqlDateTime } from './localTimeService.js';

type Account = typeof schema.accounts.$inferSelect;

export function authSuccessPatch(extraConfig: string | null | undefined) {
  const previous = readAuthRecovery(extraConfig);
  // 即使同一毫秒内重新授权且凭据值相同，也要区分两次成功记录。
  const previousMs = previous?.lastSuccessAt ? Date.parse(previous.lastSuccessAt) : 0;
  return { authRecovery: nextAuthSuccess(previous, Math.max(Date.now(), previousMs + 1)) };
}

/**
 * A rejected refresh token is recoverable when the account still stores a
 * login password: the caller may fall back to a password login instead of
 * waiting for a human to rebind the account.
 */
export function isRecoverableRefreshRejection(extraConfig: string | null | undefined): boolean {
  const state = readAuthRecovery(extraConfig);
  // 刷新令牌被拒后，只要还留着登录密码就能换一次新会话；没有密码才必须人工处理。
  return state?.reason === 'refresh_rejected' && Boolean(getAutoReloginConfig(extraConfig)?.passwordCipher);
}

export function blockedRecovery(extraConfig: string | null, nowMs = Date.now()) {
  const state = readAuthRecovery(extraConfig);
  return isAuthRecoveryBlocked(state, nowMs) ? state : null;
}

/**
 * 是否允许在恢复被阻塞时再试一次。
 *
 * 只有历史遗留的 action_required + refresh_rejected（当时还不会写冷却）
 * 才放行一次，让下一次失败把它推进到带 nextRetryAt 的冷却态；
 * 已经进入 cooldown 的账号必须等到退避到期，避免每个调度轮次都打上游。
 */
export function canRetryBlockedAuthRecovery(
  extraConfig: string | null | undefined,
  nowMs = Date.now(),
): boolean {
  const blocked = blockedRecovery(extraConfig ?? null, nowMs);
  if (!blocked) return true;
  return blocked.state === 'action_required' && isRecoverableRefreshRejection(extraConfig);
}

export class AuthRecoveryPausedError extends Error {
  constructor(public readonly recovery: AuthRecoveryState) {
    super(recovery.message);
    this.name = 'AuthRecoveryPausedError';
  }
}

export function sameRecoveryOwner(before: Account, current: Account): boolean {
  return before.identityRevision === current.identityRevision
    && before.siteId === current.siteId && before.accessToken === current.accessToken
    && readAuthRecovery(before.extraConfig)?.lastSuccessAt === readAuthRecovery(current.extraConfig)?.lastSuccessAt
    && getManagedSessionFromExtraConfig(before.extraConfig)?.refreshToken === getManagedSessionFromExtraConfig(current.extraConfig)?.refreshToken
    && getSub2ApiAuthFromExtraConfig(before.extraConfig)?.refreshToken === getSub2ApiAuthFromExtraConfig(current.extraConfig)?.refreshToken;
}

async function notifyAuthFailure(accountId: number, state: AuthRecoveryState) {
  const title = state.state === 'action_required' ? '账号需要人工处理' : '账号续期暂缓';
  const message = `账号 #${accountId} ${state.message}`;
  try {
    await db.insert(schema.events).values({
      type: 'token', title, message, level: 'warning', relatedId: accountId, relatedType: 'account',
      createdAt: formatUtcSqlDateTime(new Date()),
    }).run();
    const { sendNotification } = await import('./notifyService.js');
    await sendNotification(title, message, 'warning');
  } catch {
    console.warn(`[auth-recovery] 账号 #${accountId} 的提醒发送失败`);
  }
}

// 网络请求结束后重新校验账号代次和凭据。并发任务只能由写入成功的一方发出提醒。
export async function recordAuthFailure(account: Account, error: unknown): Promise<AuthRecoveryState | null> {
  const now = Date.now();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = await db.select().from(schema.accounts).where(eq(schema.accounts.id, account.id)).get();
    if (!current || current.status === 'disabled' || !sameRecoveryOwner(account, current)) return null;
    const previous = readAuthRecovery(current.extraConfig);
    const recoverableRefreshRejection = isRecoverableRefreshRejection(current.extraConfig);
    // 普通冷却/人工状态不重复累加；refresh_rejected 例外，要把它推进到可退避的冷却态。
    if (isAuthRecoveryBlocked(previous, now) && !recoverableRefreshRejection) return previous;
    const state = nextAuthFailure(previous, error, now, { recoverableRefreshRejection });
    const expiresAt = getSub2ApiAuthFromExtraConfig(current.extraConfig)?.tokenExpiresAt
      ?? getManagedSessionFromExtraConfig(current.extraConfig)?.tokenExpiresAt;
    // 临期提前刷新遇到暂时故障时，当前访问凭据可能依旧有效。
    const expired = state.state === 'action_required' || (expiresAt !== undefined && expiresAt <= now);
    const result = await db.update(schema.accounts).set({
      ...(expired ? { status: 'expired' } : {}),
      extraConfig: mergeAccountExtraConfig(current.extraConfig, { authRecovery: state }),
      updatedAt: new Date(now).toISOString(),
    }).where(and(
      eq(schema.accounts.id, account.id), eq(schema.accounts.identityRevision, current.identityRevision),
      eq(schema.accounts.status, current.status),
      exactTextMatch(schema.accounts.accessToken, current.accessToken, runtimeDbDialect),
      exactTextMatch(schema.accounts.extraConfig, current.extraConfig, runtimeDbDialect),
    )).run();
    if (result.changes !== 1) continue;
    if (previous?.state !== state.state || previous.reason !== state.reason) {
      await notifyAuthFailure(account.id, state);
    }
    return state;
  }
  return null;
}
