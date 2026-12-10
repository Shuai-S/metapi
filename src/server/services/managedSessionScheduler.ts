import { eq } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { errorMessage } from '../shared/errors.js';
import { isSiteDisabled } from '../shared/siteStatus.js';
import { getManagedSessionFromExtraConfig } from './accountExtraConfig.js';
import { getAdapter } from './platforms/index.js';
import {
  isManagedSessionDue,
  ManagedSessionRefreshError,
  refreshManagedAccountSessionSingleflight,
  supportsManagedSessionRefresh,
} from './managedSessionService.js';

const ACTIVE_STATUS = 'active';
const EXPIRED_STATUS = 'expired';

/**
 * Access tokens are renewed ahead of expiry, so a five minute sweep is enough
 * to keep every managed account usable even when the hot paths (balance,
 * check-in, token sync) never touch it. Deployments can shorten the cadence
 * with an environment variable instead of a rebuild.
 */
export const MANAGED_SESSION_SCHEDULER_INTERVAL_MS = 5 * 60 * 1000;
export const MANAGED_SESSION_SCHEDULER_INTERVAL_ENV = 'METAPI_MANAGED_SESSION_REFRESH_INTERVAL_MS';
/** Refreshing more often than once a minute cannot help: the refresh lead is shorter than that. */
const MANAGED_SESSION_SCHEDULER_MIN_INTERVAL_MS = 60_000;

/**
 * Codes that mean the site will keep answering the same thing until the user
 * logs in again. They stay on the debug channel so a stale credential does
 * not flood the log every sweep.
 */
/**
 * A stored session without a known expiry is refreshed at most this often. Some
 * sites omit the token lifetime, and re-rotating the secret on every sweep
 * would burn the site's refresh rate for no gain.
 */
const UNKNOWN_EXPIRY_REFRESH_MIN_AGE_MS = 60 * 60 * 1000;

const QUIET_SKIP_REFRESH_ERROR_CODES = new Set<string>([
  'unsupported_platform',
  'credential_missing',
  'refresh_rejected',
]);

export type ManagedSessionRefreshPassResult = {
  /** Account rows joined with their site, before any filter. */
  scanned: number;
  /** Accounts whose stored session is due this round. */
  candidates: number;
  refreshed: number;
  failed: number;
  /** Rows that were not candidates plus candidates skipped without a state change. */
  skipped: number;
  refreshedAccountIds: number[];
  failedAccountIds: number[];
};

let managedSessionSchedulerTimer: ReturnType<typeof setInterval> | null = null;
let managedSessionPassInFlight: Promise<void> | null = null;

function clearManagedSessionSchedulerTimer(): void {
  if (!managedSessionSchedulerTimer) return;
  clearInterval(managedSessionSchedulerTimer);
  managedSessionSchedulerTimer = null;
}

function normalizeLifecycleStatus(value?: string | null): string {
  if (typeof value !== 'string') return ACTIVE_STATUS;
  const normalized = value.trim().toLowerCase();
  return normalized || ACTIVE_STATUS;
}

function isRefreshableLifecycleStatus(value?: string | null): boolean {
  const normalized = normalizeLifecycleStatus(value);
  return normalized === ACTIVE_STATUS || normalized === EXPIRED_STATUS;
}

function shouldRefreshManagedSessionAccount(input: {
  account: typeof schema.accounts.$inferSelect;
  site: typeof schema.sites.$inferSelect;
  nowMs: number;
}): boolean {
  if (!isRefreshableLifecycleStatus(input.account.status)) return false;
  if (isSiteDisabled(normalizeLifecycleStatus(input.site.status))) return false;

  const session = getManagedSessionFromExtraConfig(input.account.extraConfig);
  if (!session) return false;
  if (typeof session.tokenExpiresAt !== 'number') {
    // No lifetime was reported: renew slowly, or immediately once the account
    // already stands expired and only a refresh can revive it.
    if (normalizeLifecycleStatus(input.account.status) === EXPIRED_STATUS) return true;
    const updatedAtMs = session.updatedAt ? Date.parse(session.updatedAt) : Number.NaN;
    if (!Number.isFinite(updatedAtMs)) return true;
    return input.nowMs - updatedAtMs >= UNKNOWN_EXPIRY_REFRESH_MIN_AGE_MS;
  }
  return isManagedSessionDue(session.tokenExpiresAt, input.nowMs);
}

function isQuietSkipError(error: unknown): boolean {
  return error instanceof ManagedSessionRefreshError
    && QUIET_SKIP_REFRESH_ERROR_CODES.has(error.code);
}

/**
 * One sweep: pick the accounts whose stored dashboard session is due and
 * renew them one by one. Accounts are few (well under 200), so the filter
 * runs in process over a plain select instead of JSON predicates in SQL.
 */
export async function executeManagedSessionRefreshPass(
  input: { nowMs?: number } = {},
): Promise<ManagedSessionRefreshPassResult> {
  const nowMs = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs)
    ? input.nowMs
    : Date.now();
  const rows = await db.select()
    .from(schema.accounts)
    .innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id))
    .all();

  const candidates = rows.filter((row) => shouldRefreshManagedSessionAccount({
    account: row.accounts,
    site: row.sites,
    nowMs,
  }));
  const refreshedAccountIds: number[] = [];
  const failedAccountIds: number[] = [];
  let skipped = rows.length - candidates.length;

  for (const row of candidates) {
    const accountId = row.accounts.id;
    const adapter = getAdapter(row.sites.platform);
    if (!supportsManagedSessionRefresh(adapter)) {
      skipped += 1;
      console.debug(`[managed-session-scheduler] 跳过账号 #${accountId}：平台 ${row.sites.platform} 不支持登录态刷新`);
      continue;
    }

    try {
      await refreshManagedAccountSessionSingleflight(accountId);
      refreshedAccountIds.push(accountId);
    } catch (error) {
      if (isQuietSkipError(error)) {
        skipped += 1;
        console.debug(`[managed-session-scheduler] 跳过账号 #${accountId}：${errorMessage(error, 'unknown error')}`);
        continue;
      }
      failedAccountIds.push(accountId);
      console.warn(`[managed-session-scheduler] 账号 #${accountId} 刷新失败: ${errorMessage(error, 'unknown error')}`);
    }
  }

  if (candidates.length > 0) {
    const refreshedDetail = refreshedAccountIds.length > 0
      ? `（${refreshedAccountIds.map((id) => `#${id}`).join(', ')}）`
      : '';
    const failedDetail = failedAccountIds.length > 0
      ? `（${failedAccountIds.map((id) => `#${id}`).join(', ')}）`
      : '';
    console.log(
      `[managed-session-scheduler] 本轮完成：扫描 ${rows.length} 个账号，候选 ${candidates.length} 个，`
      + `成功 ${refreshedAccountIds.length} 个${refreshedDetail}，失败 ${failedAccountIds.length} 个${failedDetail}，跳过 ${skipped} 个`,
    );
  }

  return {
    scanned: rows.length,
    candidates: candidates.length,
    refreshed: refreshedAccountIds.length,
    failed: failedAccountIds.length,
    skipped,
    refreshedAccountIds,
    failedAccountIds,
  };
}

async function runScheduledManagedSessionRefreshPass(): Promise<void> {
  if (managedSessionPassInFlight) {
    return managedSessionPassInFlight;
  }

  managedSessionPassInFlight = executeManagedSessionRefreshPass()
    .then(() => undefined)
    .catch((error) => {
      console.warn(`[managed-session-scheduler] 本轮执行失败: ${errorMessage(error, 'unknown error')}`);
    })
    .finally(() => {
      managedSessionPassInFlight = null;
    });

  return managedSessionPassInFlight;
}

export function resolveManagedSessionSchedulerIntervalMs(overrideMs?: number): number {
  const requested = typeof overrideMs === 'number' && Number.isFinite(overrideMs)
    ? overrideMs
    : Number.parseFloat(process.env[MANAGED_SESSION_SCHEDULER_INTERVAL_ENV] || '');
  if (!Number.isFinite(requested) || requested <= 0) return MANAGED_SESSION_SCHEDULER_INTERVAL_MS;
  return Math.max(MANAGED_SESSION_SCHEDULER_MIN_INTERVAL_MS, Math.trunc(requested));
}

export function startManagedSessionRefreshScheduler(intervalMs?: number) {
  clearManagedSessionSchedulerTimer();

  const safeIntervalMs = resolveManagedSessionSchedulerIntervalMs(intervalMs);
  void runScheduledManagedSessionRefreshPass();
  managedSessionSchedulerTimer = setInterval(() => {
    void runScheduledManagedSessionRefreshPass();
  }, safeIntervalMs);
  managedSessionSchedulerTimer.unref();

  return {
    enabled: true,
    intervalMs: safeIntervalMs,
  };
}

export async function stopManagedSessionRefreshScheduler() {
  clearManagedSessionSchedulerTimer();
  if (managedSessionPassInFlight) {
    await managedSessionPassInFlight;
  }
}

export async function __resetManagedSessionRefreshSchedulerForTests() {
  await stopManagedSessionRefreshScheduler();
  managedSessionPassInFlight = null;
}
