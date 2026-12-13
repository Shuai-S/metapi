import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  selectGet: vi.fn(),
  joinGet: vi.fn(),
  updateSet: vi.fn(),
  updateRun: vi.fn(),
  invalidate: vi.fn(),
  adapter: null as Record<string, unknown> | null,
}));

let joined = false;
const selectChain = {
  from: () => { joined = false; return selectChain; },
  innerJoin: () => { joined = true; return selectChain; },
  where: () => selectChain,
  get: () => (joined ? h.joinGet() : h.selectGet()),
};
const updateChain = {
  set: (values: Record<string, unknown>) => { h.updateSet(values); return updateChain; },
  where: () => updateChain,
  run: () => h.updateRun(),
};

vi.mock('../db/index.js', () => ({
  db: { select: () => selectChain, update: () => updateChain },
  runtimeDbDialect: 'sqlite',
  schema: {
    accounts: { id: 'id', siteId: 'siteId', accessToken: 'accessToken', extraConfig: 'extraConfig', status: 'status', identityRevision: 'identityRevision' },
    sites: { id: 'id', platform: 'platform', url: 'url' },
  },
}));
vi.mock('../db/textComparison.js', () => ({ exactTextMatch: () => 'match' }));
vi.mock('./platforms/index.js', () => ({ getAdapter: () => h.adapter }));
vi.mock('./siteProxy.js', () => ({
  withAccountProxyOverride: (_url: unknown, run: () => unknown) => run(),
  resolveProxyUrlFromExtraConfig: () => undefined,
}));
vi.mock('./tokenRouter.js', () => ({ invalidateTokenRouterCache: h.invalidate }));

import {
  isManagedSessionDue,
  ManagedSessionRefreshError,
  refreshManagedAccountSessionSingleflight,
  revokeOtherManagedSessions,
  supportsManagedSessionRefresh,
} from './managedSessionService.js';

function account(overrides: Record<string, unknown> = {}) {
  return {
    id: 5,
    siteId: 2,
    status: 'active',
    identityRevision: 3,
    accessToken: 'old-access-token',
    extraConfig: JSON.stringify({
      managedSession: {
        kind: 'new-api-refresh-cookie',
        refreshToken: 'sid.secret-one',
        sessionId: 'sid',
        tokenExpiresAt: Date.now() + 60_000,
      },
    }),
    ...overrides,
  };
}

function site(overrides: Record<string, unknown> = {}) {
  return { id: 2, platform: 'new-api', url: 'https://site.example', status: 'active', ...overrides };
}

describe('managedSessionService', () => {
  beforeEach(() => {
    joined = false;
    h.selectGet.mockReset();
    h.joinGet.mockReset();
    h.updateSet.mockReset();
    h.updateRun.mockReset().mockReturnValue({ changes: 1 });
    h.invalidate.mockReset();
    h.adapter = null;
  });

  it('only treats a session as due inside the refresh lead window', () => {
    const now = 1_700_000_000_000;
    expect(isManagedSessionDue(undefined, now)).toBe(false);
    expect(isManagedSessionDue(now + 60_000, now)).toBe(true);
    expect(isManagedSessionDue(now + 120_000, now)).toBe(true);
    expect(isManagedSessionDue(now + 10 * 60_000, now)).toBe(false);
  });

  it('reports whether an adapter can reuse a stored login session', () => {
    expect(supportsManagedSessionRefresh(null)).toBe(false);
    expect(supportsManagedSessionRefresh({} as never)).toBe(false);
    expect(supportsManagedSessionRefresh({ supportsManagedSessionRefresh: true } as never)).toBe(false);
    expect(supportsManagedSessionRefresh({ supportsManagedSessionRefresh: true, refreshSession: () => null } as never)).toBe(true);
  });

  it('exchanges the stored session and persists the rotated credential', async () => {
    h.adapter = {
      supportsManagedSessionRefresh: true,
      refreshSession: vi.fn().mockResolvedValue({
        accessToken: 'new-access-token',
        tokenExpiresAt: 1_700_000_900_000,
        session: { kind: 'new-api-refresh-cookie', refreshToken: 'sid.secret-two', sessionId: 'sid' },
      }),
    };
    const row = account();
    h.joinGet.mockResolvedValue({ accounts: row, sites: site() });
    h.selectGet.mockResolvedValue(row);

    const result = await refreshManagedAccountSessionSingleflight(5);

    expect(result.accessToken).toBe('new-access-token');
    const saved = h.updateSet.mock.calls[0][0] as Record<string, unknown>;
    expect(saved.accessToken).toBe('new-access-token');
    expect(saved.status).toBe('active');
    const stored = JSON.parse(String(saved.extraConfig)).managedSession;
    expect(stored.refreshToken).toBe('sid.secret-two');
    expect(stored.tokenExpiresAt).toBe(1_700_000_900_000);
    expect(h.invalidate).toHaveBeenCalledTimes(1);
  });

  it('reuses the credential another worker already rotated', async () => {
    h.adapter = {
      supportsManagedSessionRefresh: true,
      refreshSession: vi.fn().mockResolvedValue({
        accessToken: 'new-access-token',
        session: { kind: 'new-api-refresh-cookie', refreshToken: 'sid.secret-two' },
      }),
    };
    h.joinGet.mockResolvedValue({ accounts: account(), sites: site() });
    const winnerExtraConfig = JSON.stringify({
      managedSession: {
        kind: 'new-api-refresh-cookie',
        refreshToken: 'sid.secret-winner',
        sessionId: 'sid',
      },
    });
    h.selectGet.mockResolvedValue(account({
      accessToken: 'someone-else-token',
      extraConfig: winnerExtraConfig,
    }));

    await expect(refreshManagedAccountSessionSingleflight(5)).resolves.toEqual({
      accessToken: 'someone-else-token',
      extraConfig: winnerExtraConfig,
    });
    expect(h.updateSet).not.toHaveBeenCalled();
  });

  it('re-reads the winner after a compare-and-set conflict', async () => {
    h.adapter = {
      supportsManagedSessionRefresh: true,
      refreshSession: vi.fn().mockResolvedValue({
        accessToken: 'new-access-token',
        session: { kind: 'new-api-refresh-cookie', refreshToken: 'sid.secret-two' },
      }),
    };
    h.joinGet.mockResolvedValue({ accounts: account(), sites: site() });
    const winnerExtraConfig = JSON.stringify({
      managedSession: {
        kind: 'new-api-refresh-cookie',
        refreshToken: 'sid.secret-winner',
        sessionId: 'sid',
      },
    });
    h.selectGet
      .mockResolvedValueOnce(account())
      .mockResolvedValueOnce(account())
      .mockResolvedValueOnce(account())
      .mockResolvedValue(account({
        accessToken: 'winner-token',
        status: 'active',
        extraConfig: winnerExtraConfig,
      }));
    h.updateRun.mockReturnValue({ changes: 0 });

    await expect(refreshManagedAccountSessionSingleflight(5)).resolves.toEqual({
      accessToken: 'winner-token',
      extraConfig: winnerExtraConfig,
    });
  });

  it('reports a rejected refresh and a platform that cannot refresh', async () => {
    h.adapter = {
      supportsManagedSessionRefresh: true,
      refreshSession: vi.fn().mockRejectedValue(new Error('HTTP 401 AUTH_REFRESH_INVALID')),
    };
    h.joinGet.mockResolvedValue({ accounts: account(), sites: site() });
    await expect(refreshManagedAccountSessionSingleflight(5)).rejects.toMatchObject({ code: 'refresh_rejected' });

    h.adapter = { supportsManagedSessionRefresh: false };
    await expect(refreshManagedAccountSessionSingleflight(5)).rejects.toBeInstanceOf(ManagedSessionRefreshError);
    await expect(refreshManagedAccountSessionSingleflight(5)).rejects.toMatchObject({ code: 'unsupported_platform' });
  });

  it('shares one refresh across concurrent callers', async () => {
    const refreshSession = vi.fn().mockResolvedValue({
      accessToken: 'new-access-token',
      session: { kind: 'new-api-refresh-cookie', refreshToken: 'sid.secret-two' },
    });
    h.adapter = { supportsManagedSessionRefresh: true, refreshSession };
    h.joinGet.mockResolvedValue({ accounts: account(), sites: site() });
    h.selectGet.mockResolvedValue(account());

    const [first, second] = await Promise.all([
      refreshManagedAccountSessionSingleflight(5),
      refreshManagedAccountSessionSingleflight(5),
    ]);
    expect(first).toEqual(second);
    expect(refreshSession).toHaveBeenCalledTimes(1);
  });

  it('closes other sessions best effort', async () => {
    const revokeOtherSessions = vi.fn().mockResolvedValue(3);
    h.adapter = { revokeOtherSessions };
    await expect(revokeOtherManagedSessions({ account: account() as never, site: site() as never, accessToken: 'token' })).resolves.toBe(3);

    h.adapter = { revokeOtherSessions: vi.fn().mockRejectedValue(new Error('403')) };
    await expect(revokeOtherManagedSessions({ account: account() as never, site: site() as never, accessToken: 'token' })).resolves.toBeNull();

    h.adapter = {};
    await expect(revokeOtherManagedSessions({ account: account() as never, site: site() as never, accessToken: 'token' })).resolves.toBeNull();
  });
});
