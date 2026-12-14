import { parseRecordOrEmpty } from '../shared/values.js';
import { parseTimestampOrIsoDateTime } from '../shared/dateTime.js';
import { mergeAccountExtraConfig } from './accountExtraConfig.js';

/** 余额刷新失败的退避梯度：5 分钟 → 15 分钟 → 1 小时 → 6 小时 → 24 小时。 */
export const BALANCE_REFRESH_BACKOFF_DELAYS_MS = [
  5 * 60_000,
  15 * 60_000,
  60 * 60_000,
  6 * 60 * 60_000,
  24 * 60 * 60_000,
] as const;

export type AccountRefreshBackoffKey = 'balanceRefreshRetry';

export type AccountRefreshBackoffState = {
  failures: number;
  nextRetryAt: string;
  lastError: string;
  updatedAt: string;
};

function normalizeBackoffState(raw: unknown): AccountRefreshBackoffState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const failures = typeof record.failures === 'number' && Number.isFinite(record.failures)
    ? Math.max(1, Math.trunc(record.failures))
    : 0;
  const nextRetryAt = typeof record.nextRetryAt === 'string'
    ? record.nextRetryAt.trim()
    : '';
  if (!failures || !nextRetryAt || !Number.isFinite(Date.parse(nextRetryAt))) return null;
  return {
    failures,
    nextRetryAt,
    lastError: typeof record.lastError === 'string' ? record.lastError : '',
    updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : '',
  };
}

export function readAccountRefreshBackoff(
  extraConfig: string | Record<string, unknown> | null | undefined,
  key: AccountRefreshBackoffKey,
): AccountRefreshBackoffState | null {
  return normalizeBackoffState(parseRecordOrEmpty(extraConfig)[key]);
}

export function isAccountRefreshBackoffDue(
  state: AccountRefreshBackoffState | null,
  nowMs = Date.now(),
): boolean {
  if (!state) return true;
  const retryAt = Date.parse(state.nextRetryAt);
  return !Number.isFinite(retryAt) || retryAt <= nowMs;
}

/**
 * 批量余额刷新是否已经过了账号级最小间隔。
 * 未知/非法的历史时间按「该刷新」处理，未来时间按「刚刷新过」跳过，避免时钟漂移导致连打上游。
 */
export function isBalanceRefreshIntervalElapsed(
  lastBalanceRefresh: string | null | undefined,
  nowMs = Date.now(),
  minIntervalMs = 0,
): boolean {
  if (minIntervalMs <= 0) return true;
  if (!lastBalanceRefresh) return true;
  const normalized = parseTimestampOrIsoDateTime(lastBalanceRefresh);
  if (!normalized) return true;
  const lastMs = Date.parse(normalized);
  if (lastMs > nowMs) return false;
  return nowMs - lastMs >= minIntervalMs;
}

export function nextAccountRefreshBackoff(
  previous: AccountRefreshBackoffState | null,
  error: string,
  nowMs = Date.now(),
  delays: readonly number[] = BALANCE_REFRESH_BACKOFF_DELAYS_MS,
): AccountRefreshBackoffState {
  const failures = (previous?.failures ?? 0) + 1;
  const index = Math.min(failures - 1, Math.max(0, delays.length - 1));
  const delayMs = delays[index] ?? delays[delays.length - 1] ?? 15 * 60_000;
  return {
    failures,
    nextRetryAt: new Date(nowMs + delayMs).toISOString(),
    lastError: error.slice(0, 500),
    updatedAt: new Date(nowMs).toISOString(),
  };
}

export function writeAccountRefreshBackoff(
  extraConfig: string | Record<string, unknown> | null | undefined,
  key: AccountRefreshBackoffKey,
  state: AccountRefreshBackoffState,
): string {
  return mergeAccountExtraConfig(extraConfig, { [key]: state });
}

/** 成功刷新后清掉退避标记；保留 extraConfig 里的其他键。 */
export function clearAccountRefreshBackoff(
  extraConfig: string | Record<string, unknown> | null | undefined,
  key: AccountRefreshBackoffKey,
): string {
  const parsed = { ...parseRecordOrEmpty(extraConfig) };
  delete parsed[key];
  return JSON.stringify(parsed);
}
