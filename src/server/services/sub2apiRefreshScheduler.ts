import { canRetryBlockedAuthRecovery } from './authRecoveryService.js';
import { errorMessage } from '../shared/errors.js';
import { and, eq, sql } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import {
  getAutoReloginConfig,
  getSub2ApiAuthFromExtraConfig,
} from './accountExtraConfig.js';
import {
  isManagedSub2ApiTokenDue,
  isSub2ApiPlatform,
} from './sub2apiManagedAuth.js';
import { refreshSub2ApiManagedSessionSingleflight } from './sub2apiRefreshSingleflight.js';
import { autoReloginAccountWithStoredPasswordSingleflight } from './accountSessionReloginService.js';
import { SITE_ROLE_UPSTREAM, siteRoleCondition } from './siteScope.js';

const ACTIVE_STATUS = 'active';
const EXPIRED_STATUS = 'expired';
const SUB2API_PLATFORM = 'sub2api';
const SUB2API_REFRESH_SCHEDULER_INTERVAL_MS = 60_000;
export const SUB2API_REFRESH_SCHEDULER_CONCURRENCY = 4;

let sub2ApiRefreshSchedulerTimer: ReturnType<typeof setInterval> | null = null;
let sub2ApiRefreshPassInFlight: Promise<void> | null = null;

function clearSub2ApiRefreshSchedulerTimer(): void {
  if (!sub2ApiRefreshSchedulerTimer) return;
  clearInterval(sub2ApiRefreshSchedulerTimer);
  sub2ApiRefreshSchedulerTimer = null;
}

function normalizeLifecycleStatus(value?: string | null): string {
  if (typeof value !== 'string') return ACTIVE_STATUS;
  const normalized = value.trim().toLowerCase();
  return normalized || ACTIVE_STATUS;
}

function normalizedLifecycleStatusSql(column: typeof schema.accounts.status | typeof schema.sites.status) {
  return sql<string>`coalesce(nullif(lower(trim(${column})), ''), ${ACTIVE_STATUS})`;
}

function normalizedPlatformSql(column: typeof schema.sites.platform) {
  return sql<string>`coalesce(lower(trim(${column})), '')`;
}

function shouldRefreshManagedSub2ApiAccount(input: {
  account: typeof schema.accounts.$inferSelect;
  site: typeof schema.sites.$inferSelect;
  nowMs: number;
}): boolean {
  if (!isSub2ApiPlatform(input.site.platform)) return false;
  if (normalizeLifecycleStatus(input.site.status) !== ACTIVE_STATUS) return false;

  if (!canRetryBlockedAuthRecovery(input.account.extraConfig, input.nowMs)) return false;
  const status = normalizeLifecycleStatus(input.account.status);
  const managed = getSub2ApiAuthFromExtraConfig(input.account.extraConfig);
  if (status === EXPIRED_STATUS) return !!managed || !!getAutoReloginConfig(input.account.extraConfig);
  return status === ACTIVE_STATUS && isManagedSub2ApiTokenDue(managed?.tokenExpiresAt, input.nowMs);
}

export async function executeSub2ApiManagedRefreshPass(input: {
  nowMs?: number;
} = {}) {
  const nowMs = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs)
    ? input.nowMs
    : Date.now();
  const rows = await db.select()
    .from(schema.accounts)
    .innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id))
    .where(and(
      sql`${normalizedLifecycleStatusSql(schema.accounts.status)} in (${ACTIVE_STATUS}, ${EXPIRED_STATUS})`,
      sql`${normalizedLifecycleStatusSql(schema.sites.status)} = ${ACTIVE_STATUS}`,
      sql`${normalizedPlatformSql(schema.sites.platform)} = ${SUB2API_PLATFORM}`,
      // 设计稿 D12：托管会话刷新只针对上游站点。
      siteRoleCondition(SITE_ROLE_UPSTREAM),
    ))
    .all();

  const refreshCandidates = rows.filter((row) => shouldRefreshManagedSub2ApiAccount({
    account: row.accounts,
    site: row.sites,
    nowMs,
  }));
  const refreshedAccountIds: number[] = [];
  const failedAccountIds: number[] = [];
  const skipped = rows.length - refreshCandidates.length;

  let cursor = 0;
  const workerCount = Math.max(1, Math.min(SUB2API_REFRESH_SCHEDULER_CONCURRENCY, refreshCandidates.length || 1));
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (true) {
      const row = refreshCandidates[cursor];
      cursor += 1;
      if (!row) return;

      try {
        if (getSub2ApiAuthFromExtraConfig(row.accounts.extraConfig)) {
          await refreshSub2ApiManagedSessionSingleflight({
            account: row.accounts,
            site: row.sites,
            currentAccessToken: row.accounts.accessToken || '',
            currentExtraConfig: row.accounts.extraConfig,
          });
        } else {
          // 只有没有托管续期机制的旧账号才使用原有的恢复入口。
          const result = await autoReloginAccountWithStoredPasswordSingleflight(row.accounts.id);
          if (!result.success) throw new Error('recovery failed');
        }
        refreshedAccountIds.push(row.accounts.id);
      } catch {
        failedAccountIds.push(row.accounts.id);
        console.warn(`[sub2api-refresh] failed to refresh account ${row.accounts.id}，详见认证状态`);
      }
    }
  }));

  return {
    scanned: rows.length,
    refreshed: refreshedAccountIds.length,
    failed: failedAccountIds.length,
    skipped,
    refreshedAccountIds,
    failedAccountIds,
  };
}

async function runScheduledSub2ApiRefreshPass(): Promise<void> {
  if (sub2ApiRefreshPassInFlight) {
    return sub2ApiRefreshPassInFlight;
  }

  sub2ApiRefreshPassInFlight = executeSub2ApiManagedRefreshPass()
    .then(() => undefined)
    .catch((error) => {
      console.warn(`[sub2api-refresh] scheduled pass failed: ${errorMessage(error, 'unknown error')}`);
    })
    .finally(() => {
      sub2ApiRefreshPassInFlight = null;
    });

  return sub2ApiRefreshPassInFlight;
}

export function startSub2ApiManagedRefreshScheduler(intervalMs = SUB2API_REFRESH_SCHEDULER_INTERVAL_MS) {
  clearSub2ApiRefreshSchedulerTimer();

  const safeIntervalMs = Math.max(SUB2API_REFRESH_SCHEDULER_INTERVAL_MS, Math.trunc(intervalMs));
  void runScheduledSub2ApiRefreshPass();
  sub2ApiRefreshSchedulerTimer = setInterval(() => {
    void runScheduledSub2ApiRefreshPass();
  }, safeIntervalMs);
  sub2ApiRefreshSchedulerTimer.unref();

  return {
    enabled: true,
    intervalMs: safeIntervalMs,
  };
}

export async function stopSub2ApiManagedRefreshScheduler() {
  clearSub2ApiRefreshSchedulerTimer();
  if (sub2ApiRefreshPassInFlight) {
    await sub2ApiRefreshPassInFlight;
  }
}

export async function __resetSub2ApiManagedRefreshSchedulerForTests() {
  await stopSub2ApiManagedRefreshScheduler();
  sub2ApiRefreshPassInFlight = null;
}
