import { describe, expect, it } from 'vitest';
import {
  BALANCE_REFRESH_BACKOFF_DELAYS_MS,
  clearAccountRefreshBackoff,
  isBalanceRefreshIntervalElapsed,
  isAccountRefreshBackoffDue,
  nextAccountRefreshBackoff,
  readAccountRefreshBackoff,
  writeAccountRefreshBackoff,
} from './accountRefreshBackoff.js';

const minute = 60_000;
const now = Date.parse('2026-12-14T08:00:00.000Z');

describe('account refresh backoff', () => {
  it('walks the 5m → 15m → 1h → 6h → 24h ladder and then stays capped', () => {
    let state: ReturnType<typeof nextAccountRefreshBackoff> | null = null;
    const retryAt: string[] = [];
    for (let index = 0; index < BALANCE_REFRESH_BACKOFF_DELAYS_MS.length + 1; index += 1) {
      state = nextAccountRefreshBackoff(state, 'fetch failed', now);
      retryAt.push(state.nextRetryAt);
    }
    expect(state?.failures).toBe(6);
    expect(retryAt).toEqual([
      new Date(now + 5 * minute).toISOString(),
      new Date(now + 15 * minute).toISOString(),
      new Date(now + 60 * minute).toISOString(),
      new Date(now + 6 * 60 * minute).toISOString(),
      new Date(now + 24 * 60 * minute).toISOString(),
      new Date(now + 24 * 60 * minute).toISOString(),
    ]);
  });

  it('is due only after nextRetryAt and treats invalid input as due', () => {
    const state = nextAccountRefreshBackoff(null, 'timeout', now);
    expect(isAccountRefreshBackoffDue(state, now + 5 * minute - 1)).toBe(false);
    expect(isAccountRefreshBackoffDue(state, now + 5 * minute)).toBe(true);
    expect(isAccountRefreshBackoffDue(null, now)).toBe(true);
  });

  it('round-trips through extraConfig without dropping other keys', () => {
    const state = nextAccountRefreshBackoff(null, 'HTTP 502', now);
    const encoded = writeAccountRefreshBackoff(JSON.stringify({ note: 'keep', sub2apiAuth: { refreshToken: 'rt' } }), 'balanceRefreshRetry', state);
    expect(readAccountRefreshBackoff(encoded, 'balanceRefreshRetry')).toEqual(state);
    const parsed = JSON.parse(encoded);
    expect(parsed).toMatchObject({ note: 'keep', sub2apiAuth: { refreshToken: 'rt' } });

    const cleared = JSON.parse(clearAccountRefreshBackoff(encoded, 'balanceRefreshRetry'));
    expect(cleared).toMatchObject({ note: 'keep', sub2apiAuth: { refreshToken: 'rt' } });
    expect(cleared.balanceRefreshRetry).toBeUndefined();
    expect(readAccountRefreshBackoff(cleared, 'balanceRefreshRetry')).toBeNull();
  });

  it('ignores malformed backoff records', () => {
    expect(readAccountRefreshBackoff(JSON.stringify({ balanceRefreshRetry: { failures: 0 } }), 'balanceRefreshRetry')).toBeNull();
    expect(readAccountRefreshBackoff('not-json', 'balanceRefreshRetry')).toBeNull();
  });

  it('gates the batch refresh by the account-level minimum interval', () => {
    const last = new Date(now - 10 * minute).toISOString();
    expect(isBalanceRefreshIntervalElapsed(last, now, 15 * minute)).toBe(false);
    expect(isBalanceRefreshIntervalElapsed(new Date(now - 15 * minute).toISOString(), now, 15 * minute)).toBe(true);
    expect(isBalanceRefreshIntervalElapsed(null, now, 15 * minute)).toBe(true);
    expect(isBalanceRefreshIntervalElapsed('not-a-date', now, 15 * minute)).toBe(true);
    expect(isBalanceRefreshIntervalElapsed(new Date(now + minute).toISOString(), now, 15 * minute)).toBe(false);
    expect(isBalanceRefreshIntervalElapsed(last, now, 0)).toBe(true);
  });
});
