import { errorMessage } from '../shared/errors.js';
import {
  executeSiteChannelSyncAll,
  getSiteChannelSyncLastFinishedAt,
  isSiteChannelSyncRunning,
  resolveSiteChannelSyncIntervalMs,
  type SiteChannelSyncAllSummary,
} from './siteChannelSyncService.js';

/** 定时任务的轮询粒度：每分钟检查一次本轮是否到期。 */
export const SITE_CHANNEL_SYNC_SCHEDULER_TICK_MS = 60_000;

let schedulerTimer: ReturnType<typeof setInterval> | null = null;
let syncPassInFlight: Promise<void> | null = null;

function clearSchedulerTimer(): void {
  if (!schedulerTimer) return;
  clearInterval(schedulerTimer);
  schedulerTimer = null;
}

export type SiteChannelSyncScheduledPassResult =
  | { ran: false; reason: 'in_flight' | 'not_due' }
  | { ran: true; summary: SiteChannelSyncAllSummary };

export async function executeSiteChannelSyncScheduledPass(
  input: { now?: number; force?: boolean } = {},
): Promise<SiteChannelSyncScheduledPassResult> {
  if (isSiteChannelSyncRunning()) return { ran: false, reason: 'in_flight' };
  const now = input.now ?? Date.now();
  const lastFinishedAt = getSiteChannelSyncLastFinishedAt();
  if (!input.force && lastFinishedAt !== null && now - lastFinishedAt < resolveSiteChannelSyncIntervalMs()) {
    return { ran: false, reason: 'not_due' };
  }
  const summary = await executeSiteChannelSyncAll();
  return { ran: true, summary };
}

async function runScheduledSyncPass(): Promise<void> {
  if (syncPassInFlight) return syncPassInFlight;
  syncPassInFlight = executeSiteChannelSyncScheduledPass()
    .then((outcome) => {
      if (!outcome.ran) return;
      const { summary } = outcome;
      if (summary.synced > 0 || summary.failed > 0) {
        console.log(
          '[site-channel-sync] scheduled sync: sites ' + summary.sites + ', synced ' + summary.synced +
          ', skipped ' + summary.skipped + ', failed ' + summary.failed,
        );
      }
    })
    .catch((error) => {
      console.warn('[site-channel-sync] scheduled sync failed: ' + errorMessage(error, 'unknown error'));
    })
    .finally(() => {
      syncPassInFlight = null;
    });
  return syncPassInFlight;
}

export function startSiteChannelSyncScheduler(tickMs = SITE_CHANNEL_SYNC_SCHEDULER_TICK_MS) {
  clearSchedulerTimer();
  const safeTickMs = Math.max(SITE_CHANNEL_SYNC_SCHEDULER_TICK_MS, Math.trunc(tickMs));
  void runScheduledSyncPass();
  schedulerTimer = setInterval(() => {
    void runScheduledSyncPass();
  }, safeTickMs);
  schedulerTimer.unref();
  return {
    enabled: true,
    tickMs: safeTickMs,
    syncIntervalMs: resolveSiteChannelSyncIntervalMs(),
  };
}

export async function stopSiteChannelSyncScheduler(): Promise<void> {
  clearSchedulerTimer();
  if (syncPassInFlight) await syncPassInFlight;
}

export async function __resetSiteChannelSyncSchedulerForTests(): Promise<void> {
  await stopSiteChannelSyncScheduler();
  syncPassInFlight = null;
}
