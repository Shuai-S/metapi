import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  rows: [] as unknown[],
  all: vi.fn(),
  refresh: vi.fn(),
}));

const selectChain = {
  from: () => selectChain,
  innerJoin: () => selectChain,
  all: () => h.all(),
};

vi.mock('../db/index.js', () => ({
  db: { select: () => selectChain },
  schema: { accounts: {}, sites: {} },
}));
vi.mock('./platforms/index.js', () => ({ getAdapter: () => ({}) }));
vi.mock('./managedSessionService.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('./managedSessionService.js')>(),
  supportsManagedSessionRefresh: () => true,
  refreshManagedAccountSessionSingleflight: (...args: unknown[]) => h.refresh(...args),
}));

import {
  executeManagedSessionRefreshPass,
  resolveManagedSessionSchedulerIntervalMs,
  startManagedSessionRefreshScheduler,
  stopManagedSessionRefreshScheduler,
  MANAGED_SESSION_SCHEDULER_INTERVAL_MS,
} from './managedSessionScheduler.js';

function row(input: {
  id: number;
  status?: string;
  siteStatus?: string;
  session?: Record<string, unknown> | null;
}) {
  const extraConfig = input.session === null
    ? JSON.stringify({ credentialMode: 'session' })
    : JSON.stringify({ managedSession: input.session ?? { kind: 'new-api-refresh-cookie', refreshToken: 'sid.secret', sessionId: 'sid' } });
  return {
    accounts: { id: input.id, status: input.status ?? 'active', extraConfig },
    sites: { id: 9, platform: 'new-api', status: input.siteStatus ?? 'active', url: 'https://site.example' },
  };
}

describe('managedSessionScheduler', () => {
  beforeEach(async () => {
    await stopManagedSessionRefreshScheduler();
    h.all.mockReset();
    h.refresh.mockReset().mockResolvedValue({ accessToken: 'new', extraConfig: '{}' });
    delete process.env.METAPI_MANAGED_SESSION_REFRESH_INTERVAL_MS;
  });

  it('only refreshes active accounts whose stored session is due', async () => {
    h.all.mockReturnValue([
      row({ id: 1, session: { kind: 'k', refreshToken: 'a', tokenExpiresAt: Date.now() + 30_000 } }),
      row({ id: 2, siteStatus: 'disabled' }),
      row({ id: 3, session: null }),
      row({ id: 4, status: 'disabled' }),
    ]);

    const result = await executeManagedSessionRefreshPass();

    expect(result.refreshedAccountIds).toEqual([1]);
    expect(result.candidates).toBe(1);
    expect(result.skipped).toBe(3);
  });

  it('revives an expired account whose session has no known expiry', async () => {
    h.all.mockReturnValue([row({ id: 7, status: 'expired', session: { kind: 'k', sessionId: 'sid' } })]);
    const result = await executeManagedSessionRefreshPass();
    expect(result.refreshedAccountIds).toEqual([7]);
  });

  it('counts a refresh failure without aborting the sweep', async () => {
    h.all.mockReturnValue([
      row({ id: 1, session: { kind: 'k', refreshToken: 'a', tokenExpiresAt: Date.now() } }),
      row({ id: 2, session: { kind: 'k', refreshToken: 'b', tokenExpiresAt: Date.now() } }),
    ]);
    h.refresh.mockRejectedValueOnce(new Error('boom'));

    const result = await executeManagedSessionRefreshPass();

    expect(result.failedAccountIds).toEqual([1]);
    expect(result.refreshedAccountIds).toEqual([2]);
  });

  it('resolves the cadence from defaults, env, and the one minute floor', () => {
    expect(resolveManagedSessionSchedulerIntervalMs()).toBe(MANAGED_SESSION_SCHEDULER_INTERVAL_MS);
    process.env.METAPI_MANAGED_SESSION_REFRESH_INTERVAL_MS = '120000';
    expect(resolveManagedSessionSchedulerIntervalMs()).toBe(120_000);
    expect(resolveManagedSessionSchedulerIntervalMs(5_000)).toBe(60_000);
    process.env.METAPI_MANAGED_SESSION_REFRESH_INTERVAL_MS = 'nonsense';
    expect(resolveManagedSessionSchedulerIntervalMs()).toBe(MANAGED_SESSION_SCHEDULER_INTERVAL_MS);
  });

  it('runs one sweep on start and stops cleanly', async () => {
    h.all.mockReturnValue([row({ id: 3, session: { kind: 'k', refreshToken: 'a', tokenExpiresAt: Date.now() } })]);
    const started = startManagedSessionRefreshScheduler(60_000);
    expect(started).toEqual({ enabled: true, intervalMs: 60_000 });
    await stopManagedSessionRefreshScheduler();
    expect(h.refresh).toHaveBeenCalledWith(3);
  });
});