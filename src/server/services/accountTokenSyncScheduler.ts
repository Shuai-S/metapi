import { errorMessage } from '../shared/errors.js';
import { reconcileAccountTokenCoverage } from './accountTokenCoverageService.js';
import {
  executeSyncAllAccountTokens,
  getAccountTokenSyncAllLastFinishedAt,
  isAccountTokenSyncAllRunning,
  resolveAccountTokenSyncIntervalMs,
  type TokenSyncSummary,
} from './accountTokenSyncService.js';

/** 定时任务的轮询粒度：每分钟检查一次本轮是否到期。 */
export const ACCOUNT_TOKEN_SYNC_SCHEDULER_TICK_MS = 60_000;

let schedulerTimer: ReturnType<typeof setInterval> | null = null;
let syncPassInFlight: Promise<void> | null = null;

function clearSchedulerTimer(): void {
  if (!schedulerTimer) return;
  clearInterval(schedulerTimer);
  schedulerTimer = null;
}

export type AccountTokenSyncScheduledPassResult =
  | { ran: false; reason: 'in_flight' | 'not_due' }
  | { ran: true; summary: TokenSyncSummary };

/**
 * 后台定时同步的一轮：距上一轮结束不足同步周期时跳过，
 * 正在同步时直接复用同一把单飞锁（路由触发的那一轮）。
 */
export async function executeAccountTokenSyncScheduledPass(
  input: { now?: number; force?: boolean } = {},
): Promise<AccountTokenSyncScheduledPassResult> {
  if (isAccountTokenSyncAllRunning()) {
    return { ran: false, reason: 'in_flight' };
  }
  const now = input.now ?? Date.now();
  const lastFinishedAt = getAccountTokenSyncAllLastFinishedAt();
  if (!input.force && lastFinishedAt !== null && now - lastFinishedAt < resolveAccountTokenSyncIntervalMs()) {
    return { ran: false, reason: 'not_due' };
  }
  const result = await executeSyncAllAccountTokens();
  return { ran: true, summary: result.summary };
}

/**
 * 每个 tick 在令牌同步之后串行跑一轮分组覆盖补齐（设计 §3.5「触发」）。
 * 服务内自带单飞锁与开关判定：开关关闭时只规划不执行。
 */
async function runCoverageReconcilePass(): Promise<void> {
  try {
    const outcome = await reconcileAccountTokenCoverage();
    if (outcome.created > 0 || outcome.failed > 0 || outcome.coveredMarked > 0) {
      console.log(
        `[account-token-coverage] reconcile: planned ${outcome.planned.length}, ` +
        `created ${outcome.created}, failed ${outcome.failed}, covered ${outcome.coveredMarked}`,
      );
    }
  } catch (error) {
    console.warn(`[account-token-coverage] reconcile failed: ${errorMessage(error, 'unknown error')}`);
  }
}

async function runScheduledSyncPass(): Promise<void> {
  if (syncPassInFlight) return syncPassInFlight;

  syncPassInFlight = executeAccountTokenSyncScheduledPass()
    .then(async (outcome) => {
      if (outcome.ran) {
        const { summary } = outcome;
        console.log(
          `[account-token-sync] scheduled sync: total ${summary.total}, synced ${summary.synced}, ` +
          `skipped ${summary.skipped}, failed ${summary.failed}`,
        );
      }
      await runCoverageReconcilePass();
    })
    .catch((error) => {
      console.warn(`[account-token-sync] scheduled sync failed: ${errorMessage(error, 'unknown error')}`);
    })
    .finally(() => {
      syncPassInFlight = null;
    });

  return syncPassInFlight;
}

export function startAccountTokenSyncScheduler(
  tickMs = ACCOUNT_TOKEN_SYNC_SCHEDULER_TICK_MS,
) {
  clearSchedulerTimer();

  const safeTickMs = Math.max(ACCOUNT_TOKEN_SYNC_SCHEDULER_TICK_MS, Math.trunc(tickMs));
  void runScheduledSyncPass();
  schedulerTimer = setInterval(() => {
    void runScheduledSyncPass();
  }, safeTickMs);
  schedulerTimer.unref();

  return {
    enabled: true,
    tickMs: safeTickMs,
    syncIntervalMs: resolveAccountTokenSyncIntervalMs(),
  };
}

export async function stopAccountTokenSyncScheduler(): Promise<void> {
  clearSchedulerTimer();
  if (syncPassInFlight) {
    await syncPassInFlight;
  }
}

export async function __resetAccountTokenSyncSchedulerForTests(): Promise<void> {
  await stopAccountTokenSyncScheduler();
  syncPassInFlight = null;
}
