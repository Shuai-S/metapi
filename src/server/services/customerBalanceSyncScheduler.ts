import { config } from '../config.js';
import { errorMessage } from '../shared/errors.js';
import {
  executeCustomerBalanceSyncAll,
  getCustomerBalanceSyncLastFinishedAt,
  isCustomerBalanceSyncRunning,
  type CustomerBalanceSyncAllSummary,
} from './customerBalanceService.js';

/** 定时任务的轮询粒度：每分钟检查一次本轮是否到期。 */
export const CUSTOMER_BALANCE_SYNC_SCHEDULER_TICK_MS = 60_000;
/** 启动后先等 5 分钟：避开启动高峰，也避免刚部署就抢上游配额。 */
export const CUSTOMER_BALANCE_SYNC_STARTUP_DELAY_MS = 5 * 60_000;

let schedulerTimer: ReturnType<typeof setInterval> | null = null;
let startupTimer: ReturnType<typeof setTimeout> | null = null;
let syncPassInFlight: Promise<void> | null = null;

function clearSchedulerTimers(): void {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
  if (startupTimer) {
    clearTimeout(startupTimer);
    startupTimer = null;
  }
}

export function resolveCustomerBalanceSyncIntervalMs(): number {
  const minutes = Number(config.customerBalanceSyncIntervalMinutes);
  const safeMinutes = Number.isFinite(minutes) && minutes > 0 ? minutes : 360;
  return Math.max(60, safeMinutes) * 60_000;
}

export type CustomerBalanceSyncScheduledPassResult =
  | { ran: false; reason: 'in_flight' | 'not_due' }
  | { ran: true; summary: CustomerBalanceSyncAllSummary };

export async function executeCustomerBalanceSyncScheduledPass(
  input: { now?: number; force?: boolean } = {},
): Promise<CustomerBalanceSyncScheduledPassResult> {
  if (isCustomerBalanceSyncRunning()) return { ran: false, reason: 'in_flight' };
  const now = input.now ?? Date.now();
  const lastFinishedAt = getCustomerBalanceSyncLastFinishedAt();
  if (!input.force && lastFinishedAt !== null && now - lastFinishedAt < resolveCustomerBalanceSyncIntervalMs()) {
    return { ran: false, reason: 'not_due' };
  }
  const summary = await executeCustomerBalanceSyncAll();
  return { ran: true, summary };
}

async function runScheduledSyncPass(): Promise<void> {
  if (syncPassInFlight) return syncPassInFlight;
  syncPassInFlight = executeCustomerBalanceSyncScheduledPass()
    .then((outcome) => {
      if (!outcome.ran) return;
      const { summary } = outcome;
      if (summary.synced > 0 || summary.failed > 0) {
        console.log(
          '[customer-balance-sync] scheduled sync: sites ' + summary.sites + ', synced ' + summary.synced +
          ', skipped ' + summary.skipped + ', failed ' + summary.failed,
        );
      }
    })
    .catch((error) => {
      console.warn('[customer-balance-sync] scheduled sync failed: ' + errorMessage(error, 'unknown error'));
    })
    .finally(() => {
      syncPassInFlight = null;
    });
  return syncPassInFlight;
}

export function startCustomerBalanceSyncScheduler(tickMs = CUSTOMER_BALANCE_SYNC_SCHEDULER_TICK_MS) {
  clearSchedulerTimers();
  const safeTickMs = Math.max(CUSTOMER_BALANCE_SYNC_SCHEDULER_TICK_MS, Math.trunc(tickMs));
  startupTimer = setTimeout(() => {
    startupTimer = null;
    void runScheduledSyncPass();
  }, CUSTOMER_BALANCE_SYNC_STARTUP_DELAY_MS);
  startupTimer.unref();
  schedulerTimer = setInterval(() => {
    void runScheduledSyncPass();
  }, safeTickMs);
  schedulerTimer.unref();
  return {
    enabled: true,
    tickMs: safeTickMs,
    syncIntervalMs: resolveCustomerBalanceSyncIntervalMs(),
    startupDelayMs: CUSTOMER_BALANCE_SYNC_STARTUP_DELAY_MS,
  };
}

export async function stopCustomerBalanceSyncScheduler(): Promise<void> {
  clearSchedulerTimers();
  if (syncPassInFlight) await syncPassInFlight;
}

export async function __resetCustomerBalanceSyncSchedulerForTests(): Promise<void> {
  await stopCustomerBalanceSyncScheduler();
  syncPassInFlight = null;
}
