import '../test-fixtures/isolatedDb.js';
import { describe, expect, it } from 'vitest';
import { buildRuntimeHealthForAccount, shouldReplaceRuntimeHealth } from './accountHealthService.js';

describe('accountHealthService', () => {
  it('marks disabled when site or account is disabled', () => {
    expect(
      buildRuntimeHealthForAccount({ accountStatus: 'active', siteStatus: 'disabled', extraConfig: null }).state,
    ).toBe('disabled');
    expect(
      buildRuntimeHealthForAccount({ accountStatus: 'disabled', siteStatus: 'active', extraConfig: null }).state,
    ).toBe('disabled');
  });

  it('marks unhealthy when account is expired', () => {
    const health = buildRuntimeHealthForAccount({
      accountStatus: 'expired',
      siteStatus: 'active',
      extraConfig: null,
    });
    expect(health.state).toBe('unhealthy');
  });

  it('does not reuse expired session-token health for proxy-only accounts', () => {
    const health = buildRuntimeHealthForAccount({
      accountStatus: 'expired',
      siteStatus: 'active',
      extraConfig: JSON.stringify({ credentialMode: 'apikey' }),
      sessionCapable: false,
    });

    expect(health).toMatchObject({
      state: 'unhealthy',
      source: 'auth',
    });
    expect(health.reason).toContain('连接已过期');
    expect(health.reason).not.toContain('访问令牌已过期');
  });

  it('does not show proxy-only expired accounts as healthy just because models were discovered before expiry', () => {
    const health = buildRuntimeHealthForAccount({
      accountStatus: 'expired',
      siteStatus: 'active',
      extraConfig: JSON.stringify({
        credentialMode: 'apikey',
        runtimeHealth: {
          state: 'healthy',
          reason: '模型探测成功',
          source: 'model-discovery',
          checkedAt: '2026-04-01T10:00:00.000Z',
        },
      }),
      sessionCapable: false,
      hasDiscoveredModels: true,
    });

    expect(health).toMatchObject({
      state: 'unhealthy',
      source: 'auth',
    });
    expect(health.reason).toContain('连接已过期');
  });

  it('uses a generic expired-credential message for oauth-backed accounts', () => {
    const health = buildRuntimeHealthForAccount({
      accountStatus: 'expired',
      siteStatus: 'active',
      extraConfig: JSON.stringify({
        oauth: {
          provider: 'codex',
        },
      }),
      sessionCapable: false,
    });

    expect(health).toMatchObject({
      state: 'unhealthy',
      source: 'auth',
      reason: '连接凭证已过期，请更新凭证',
    });
  });

  it('ignores stored auth failures for proxy-only accounts', () => {
    const health = buildRuntimeHealthForAccount({
      accountStatus: 'active',
      siteStatus: 'active',
      sessionCapable: false,
      extraConfig: JSON.stringify({
        runtimeHealth: {
          state: 'unhealthy',
          reason: '访问令牌失效：无权进行此操作，access token 无效',
          source: 'auth',
          checkedAt: '2026-03-07T09:00:01.432Z',
        },
      }),
    });

    expect(health).toMatchObject({
      state: 'unknown',
      source: 'none',
    });
    expect(health.reason).not.toContain('访问令牌');
  });

  it('returns stored runtime health from extra config when available', () => {
    const health = buildRuntimeHealthForAccount({
      accountStatus: 'active',
      siteStatus: 'active',
      extraConfig: JSON.stringify({
        runtimeHealth: {
          state: 'healthy',
          reason: '余额刷新成功',
          source: 'balance',
          checkedAt: '2026-02-25T12:00:00.000Z',
        },
      }),
    });

    expect(health).toMatchObject({
      state: 'healthy',
      reason: '余额刷新成功',
      source: 'balance',
      checkedAt: '2026-02-25T12:00:00.000Z',
    });
  });

  it('returns stored runtime health when extra config is already a parsed object', () => {
    const health = buildRuntimeHealthForAccount({
      accountStatus: 'active',
      siteStatus: 'active',
      extraConfig: {
        runtimeHealth: {
          state: 'healthy',
          reason: '余额刷新成功',
          source: 'balance',
          checkedAt: '2026-02-25T12:00:00.000Z',
        },
      },
    });

    expect(health).toMatchObject({
      state: 'healthy',
      reason: '余额刷新成功',
      source: 'balance',
      checkedAt: '2026-02-25T12:00:00.000Z',
    });
  });

  it('falls back to unknown when no runtime health info exists', () => {
    const health = buildRuntimeHealthForAccount({
      accountStatus: 'active',
      siteStatus: 'active',
      extraConfig: null,
    });
    expect(health).toMatchObject({
      state: 'unknown',
      source: 'none',
    });
  });

  describe('shouldReplaceRuntimeHealth', () => {
    const health = (state: 'healthy' | 'unhealthy' | 'degraded' | 'unknown' | 'disabled', source: string) => ({
      state,
      source,
      reason: `${source}:${state}`,
      checkedAt: '2026-12-11T00:00:00.000Z',
    });

    it('keeps a model failure when balance refresh succeeds', () => {
      expect(shouldReplaceRuntimeHealth(
        health('unhealthy', 'model-discovery'),
        health('healthy', 'balance'),
      )).toBe(false);
    });

    it('lets balance success clear balance and credential failures', () => {
      expect(shouldReplaceRuntimeHealth(health('unhealthy', 'balance'), health('healthy', 'balance'))).toBe(true);
      expect(shouldReplaceRuntimeHealth(health('unhealthy', 'auth'), health('healthy', 'balance'))).toBe(true);
    });

    it('lets model discovery clear model and credential failures but not balance failures', () => {
      expect(shouldReplaceRuntimeHealth(
        health('unhealthy', 'post-refresh-probe'),
        health('healthy', 'model-discovery'),
      )).toBe(true);
      expect(shouldReplaceRuntimeHealth(health('unhealthy', 'auth'), health('healthy', 'model-discovery'))).toBe(true);
      expect(shouldReplaceRuntimeHealth(
        health('unhealthy', 'balance'),
        health('healthy', 'model-discovery'),
      )).toBe(false);
    });

    it('lets password relogin clear credential failures only', () => {
      expect(shouldReplaceRuntimeHealth(
        health('unhealthy', 'auth'),
        health('healthy', 'password-relogin'),
      )).toBe(true);
      expect(shouldReplaceRuntimeHealth(
        health('unhealthy', 'model-discovery'),
        health('healthy', 'password-relogin'),
      )).toBe(false);
    });

    it('always accepts a new failure and lets manual/system clear any failure', () => {
      expect(shouldReplaceRuntimeHealth(health('healthy', 'balance'), health('unhealthy', 'model-discovery'))).toBe(true);
      expect(shouldReplaceRuntimeHealth(health('unhealthy', 'model-discovery'), health('healthy', 'manual'))).toBe(true);
      expect(shouldReplaceRuntimeHealth(health('unhealthy', 'balance'), health('healthy', 'system'))).toBe(true);
    });

    it('does not let unknown or disabled suppress newer observations', () => {
      expect(shouldReplaceRuntimeHealth(health('unhealthy', 'balance'), health('unknown', 'none'))).toBe(false);
      expect(shouldReplaceRuntimeHealth(health('healthy', 'balance'), health('disabled', 'system'))).toBe(true);
      expect(shouldReplaceRuntimeHealth(health('disabled', 'system'), health('healthy', 'balance'))).toBe(true);
    });
  });
});
