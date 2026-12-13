import { errorMessage } from '../shared/errors.js';
import {
  clearPendingAccountGroupModelRefresh,
  getAccountGroupModelRefreshState,
  resolveAccountGroupModelTtlMs,
  startAccountGroupModelRefresh,
  waitForAccountGroupModelRefresh,
} from './accountGroupModelService.js';

/** 定时任务的轮询粒度：每分钟检查一次模型目录是否到了刷新周期。 */
export const ACCOUNT_GROUP_MODEL_REFRESH_SCHEDULER_TICK_MS = 60_000;

let schedulerTimer: ReturnType<typeof setInterval> | null = null;
let refreshPassInFlight: Promise<void> | null = null;

function clearSchedulerTimer(): void {
  if (!schedulerTimer) return;
  clearInterval(schedulerTimer);
  schedulerTimer = null;
}

/**
 * 后台定时刷新的一轮：本轮只处理超过刷新周期的「账号 × 分组」，周期由设置项决定
 * （默认 1 小时）。失败行按更短的冷却时间重试，不会把整轮卡在坏站点上。
 */
export async function executeAccountGroupModelScheduledRefresh(
  input: { now?: number; force?: boolean } = {},
): Promise<void> {
  const now = input.now ?? Date.now();
  if (!input.force) {
    const state = getAccountGroupModelRefreshState();
    if (state.refreshing) return;
    if (state.lastRefreshAt !== null && now - state.lastRefreshAt < resolveAccountGroupModelTtlMs()) return;
  }
  await startAccountGroupModelRefresh({ force: input.force, now });
}

async function runScheduledRefreshPass(): Promise<void> {
  if (refreshPassInFlight) return refreshPassInFlight;
  refreshPassInFlight = executeAccountGroupModelScheduledRefresh()
    .catch((error) => {
      console.warn(`[account-group-models] scheduled refresh failed: ${errorMessage(error, 'unknown error')}`);
    })
    .finally(() => {
      refreshPassInFlight = null;
    });
  return refreshPassInFlight;
}

export function startAccountGroupModelRefreshScheduler(
  tickMs = ACCOUNT_GROUP_MODEL_REFRESH_SCHEDULER_TICK_MS,
) {
  clearSchedulerTimer();

  const safeTickMs = Math.max(ACCOUNT_GROUP_MODEL_REFRESH_SCHEDULER_TICK_MS, Math.trunc(tickMs));
  void runScheduledRefreshPass();
  schedulerTimer = setInterval(() => {
    void runScheduledRefreshPass();
  }, safeTickMs);
  schedulerTimer.unref();

  return {
    enabled: true,
    tickMs: safeTickMs,
    refreshIntervalMs: resolveAccountGroupModelTtlMs(),
  };
}

export async function stopAccountGroupModelRefreshScheduler(): Promise<void> {
  clearSchedulerTimer();
  clearPendingAccountGroupModelRefresh();
  if (refreshPassInFlight) {
    await refreshPassInFlight;
  }
  await waitForAccountGroupModelRefresh();
}

export async function __resetAccountGroupModelRefreshSchedulerForTests(): Promise<void> {
  await stopAccountGroupModelRefreshScheduler();
  refreshPassInFlight = null;
}
