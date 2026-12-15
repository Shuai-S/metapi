import { and, eq, sql } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { mapWithConcurrency } from '../shared/async.js';
import { errorMessage } from '../shared/errors.js';
import { getAutoReloginConfig, getManagedSessionFromExtraConfig } from './accountExtraConfig.js';
import { canRetryBlockedAuthRecovery } from './authRecoveryService.js';
import { isSub2ApiPlatform } from './sub2apiManagedAuth.js';
import { autoReloginAccountWithStoredPasswordSingleflight } from './accountSessionReloginService.js';
import { SITE_ROLE_UPSTREAM, siteRoleCondition } from './siteScope.js';

/**
 * 非 sub2api 过期账号的恢复调度器。
 *
 * sub2api 有自己的托管刷新调度器，new-api 家族没有；过去只能靠余额轮询捎带，
 * 一旦把过期账号移出余额轮询就再也不会恢复。这里按 60 秒扫描一次，
 * 只处理「过期 + 站点可用 + 存有登录密码」的账号，失败退避由 authRecovery 统一记录。
 */

const ACTIVE_STATUS = 'active';
const EXPIRED_STATUS = 'expired';
export const ACCOUNT_RECOVERY_SCHEDULER_INTERVAL_MS = 60_000;
export const ACCOUNT_RECOVERY_SCHEDULER_CONCURRENCY = 3;

let recoverySchedulerTimer: ReturnType<typeof setInterval> | null = null;
let recoveryPassInFlight: Promise<void> | null = null;

function normalizedLifecycleStatusSql(column: typeof schema.accounts.status | typeof schema.sites.status) {
  return sql<string>`coalesce(nullif(lower(trim(${column})), ''), ${ACTIVE_STATUS})`;
}

/** 与 SQL 口径保持一致：空值与大小写变体都按同一个生命周期状态处理。 */
function normalizeLifecycleStatus(value?: string | null): string {
  const normalized = (value ?? '').trim().toLowerCase();
  return normalized || ACTIVE_STATUS;
}

export function shouldRecoverExpiredAccount(input: {
  account: typeof schema.accounts.$inferSelect;
  site: typeof schema.sites.$inferSelect;
  nowMs?: number;
}): boolean {
  const { account, site } = input;
  const nowMs = input.nowMs ?? Date.now();
  if (normalizeLifecycleStatus(account.status) !== EXPIRED_STATUS) return false;
  if (normalizeLifecycleStatus(site.status) !== ACTIVE_STATUS) return false;
  if (isSub2ApiPlatform(site.platform)) return false;
  // 有托管会话的 new-api 账号由 managedSessionScheduler 续期，避免两边同时刷新。
  if (getManagedSessionFromExtraConfig(account.extraConfig)) return false;
  if (!getAutoReloginConfig(account.extraConfig)) return false;
  return canRetryBlockedAuthRecovery(account.extraConfig, nowMs);
}

export async function executeAccountRecoveryPass(input: { nowMs?: number } = {}) {
  const nowMs = input.nowMs ?? Date.now();
  const rows = await db.select()
    .from(schema.accounts)
    .innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id))
    .where(and(
      sql`${normalizedLifecycleStatusSql(schema.accounts.status)} = ${EXPIRED_STATUS}`,
      sql`${normalizedLifecycleStatusSql(schema.sites.status)} = ${ACTIVE_STATUS}`,
      // 设计稿 D12：自动恢复只针对上游站点。
      siteRoleCondition(SITE_ROLE_UPSTREAM),
    ))
    .all() as Array<{
      accounts: typeof schema.accounts.$inferSelect;
      sites: typeof schema.sites.$inferSelect;
    }>;

  const candidates = rows.filter((row) => shouldRecoverExpiredAccount({
    account: row.accounts,
    site: row.sites,
    nowMs,
  }));
  const recoveredAccountIds: number[] = [];
  const failedAccountIds: number[] = [];

  await mapWithConcurrency(candidates, ACCOUNT_RECOVERY_SCHEDULER_CONCURRENCY, async (row) => {
    try {
      const result = await autoReloginAccountWithStoredPasswordSingleflight(row.accounts.id);
      if (!result.success) throw new Error('recovery failed');
      recoveredAccountIds.push(row.accounts.id);
    } catch {
      failedAccountIds.push(row.accounts.id);
    }
  });

  return {
    scanned: rows.length,
    candidates: candidates.length,
    recovered: recoveredAccountIds.length,
    failed: failedAccountIds.length,
    recoveredAccountIds,
    failedAccountIds,
  };
}

async function runScheduledAccountRecoveryPass(): Promise<void> {
  if (recoveryPassInFlight) return recoveryPassInFlight;
  recoveryPassInFlight = executeAccountRecoveryPass()
    .then(() => undefined)
    .catch((error) => {
      console.warn(`[account-recovery] scheduled pass failed: ${errorMessage(error, 'unknown error')}`);
    })
    .finally(() => {
      recoveryPassInFlight = null;
    });
  return recoveryPassInFlight;
}

export function startAccountRecoveryScheduler(intervalMs = ACCOUNT_RECOVERY_SCHEDULER_INTERVAL_MS) {
  if (recoverySchedulerTimer) clearInterval(recoverySchedulerTimer);
  const safeIntervalMs = Math.max(ACCOUNT_RECOVERY_SCHEDULER_INTERVAL_MS, Math.trunc(intervalMs));
  void runScheduledAccountRecoveryPass();
  recoverySchedulerTimer = setInterval(() => {
    void runScheduledAccountRecoveryPass();
  }, safeIntervalMs);
  recoverySchedulerTimer.unref();
  return { enabled: true, intervalMs: safeIntervalMs };
}

export async function stopAccountRecoveryScheduler(): Promise<void> {
  if (recoverySchedulerTimer) {
    clearInterval(recoverySchedulerTimer);
    recoverySchedulerTimer = null;
  }
  if (recoveryPassInFlight) await recoveryPassInFlight;
}

export async function __resetAccountRecoverySchedulerForTests(): Promise<void> {
  await stopAccountRecoveryScheduler();
  recoveryPassInFlight = null;
}
