import { errorMessage } from '../shared/errors.js';
import {
  getAccountTokenGroupSnapshotView,
  resolveAccountTokenGroupSnapshotTtlMs,
  isAccountTokenGroupRefreshRunning,
  startAccountTokenGroupRefresh,
} from './accountTokenGroupSnapshot.js';

/** 定时任务的轮询粒度：每分钟检查一次是否有快照过期。 */
export const ACCOUNT_TOKEN_GROUP_REFRESH_SCHEDULER_TICK_MS = 60_000;

let schedulerTimer: ReturnType<typeof setInterval> | null = null;
let refreshPassInFlight: Promise<void> | null = null;

function clearSchedulerTimer(): void {
  if (!schedulerTimer) return;
  clearInterval(schedulerTimer);
  schedulerTimer = null;
}

export type AccountTokenGroupScheduledRefreshSummary = {
  scanned: number;
  refreshed: number;
  failed: number;
  skipped: number;
};

/**
 * 后台定时刷新的一轮：只挑出快照缺失或超过刷新周期的账号，串行地交给批量刷新，
 * 单账号失败只记录在服务状态里，不会阻塞下一轮。
 */
export async function executeAccountTokenGroupScheduledRefresh(
  input: { now?: number } = {},
): Promise<AccountTokenGroupScheduledRefreshSummary> {
  const view = await getAccountTokenGroupSnapshotView({ now: input.now });
  const scanned = view.eligibleAccountIds.length;
  // 缺访问凭据的账号只能降级展示已有快照，刷不动，计为 skipped 而不是 failed。
  const degraded = new Set(view.degradedAccountIds);
  const refreshable = view.staleAccountIds.filter((accountId) => !degraded.has(accountId));
  if (refreshable.length === 0 || isAccountTokenGroupRefreshRunning()) {
    return { scanned, refreshed: 0, failed: 0, skipped: scanned - refreshable.length };
  }
  const result = await startAccountTokenGroupRefresh({
    accountIds: refreshable,
  });
  return {
    scanned,
    refreshed: result.refreshedAccountIds.length,
    failed: result.failures.length,
    skipped: scanned - result.refreshedAccountIds.length - result.failures.length,
  };
}

async function runScheduledRefreshPass(): Promise<void> {
  if (refreshPassInFlight) return refreshPassInFlight;

  refreshPassInFlight = executeAccountTokenGroupScheduledRefresh()
    .then((summary) => {
      if (summary.refreshed > 0 || summary.failed > 0) {
        console.log(
          `[account-token-groups] scheduled refresh: refreshed ${summary.refreshed}, failed ${summary.failed}, skipped ${summary.skipped}`,
        );
      }
    })
    .catch((error) => {
      console.warn(`[account-token-groups] scheduled refresh failed: ${errorMessage(error, 'unknown error')}`);
    })
    .finally(() => {
      refreshPassInFlight = null;
    });

  return refreshPassInFlight;
}

export function startAccountTokenGroupRefreshScheduler(
  tickMs = ACCOUNT_TOKEN_GROUP_REFRESH_SCHEDULER_TICK_MS,
) {
  clearSchedulerTimer();

  const safeTickMs = Math.max(ACCOUNT_TOKEN_GROUP_REFRESH_SCHEDULER_TICK_MS, Math.trunc(tickMs));
  void runScheduledRefreshPass();
  schedulerTimer = setInterval(() => {
    void runScheduledRefreshPass();
  }, safeTickMs);
  schedulerTimer.unref();

  return {
    enabled: true,
    tickMs: safeTickMs,
    refreshIntervalMs: resolveAccountTokenGroupSnapshotTtlMs(),
  };
}

export async function stopAccountTokenGroupRefreshScheduler(): Promise<void> {
  clearSchedulerTimer();
  if (refreshPassInFlight) {
    await refreshPassInFlight;
  }
}

export async function __resetAccountTokenGroupRefreshSchedulerForTests(): Promise<void> {
  await stopAccountTokenGroupRefreshScheduler();
  refreshPassInFlight = null;
}
