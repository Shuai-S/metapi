import { migrateTestDb } from '../test-fixtures/tempDb.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

type DbModule = typeof import('../db/index.js');
type BalanceGateModule = typeof import('./balanceGate.js');

const HEARTBEAT_AT = '2026-12-12T00:00:00.000Z';
const NOW_MS = Date.parse('2026-12-12T00:05:00.000Z');

describe('balanceGate', () => {
  let db: DbModule['db'];
  let schema: DbModule['schema'];
  let gate: BalanceGateModule;

  const account = (overrides: Partial<BalanceGateModule.BalanceGateAccount> = {}) => ({
    balance: 0,
    lastBalanceRefresh: '2026-12-12T00:00:30.000Z',
    extraConfig: '{}',
    credentialMode: 'session',
    accessToken: 'session-token',
    oauthProvider: null,
    ...overrides,
  });

  const context = (overrides: Partial<BalanceGateModule.BalanceGateContext> = {}) => ({
    heartbeatAt: HEARTBEAT_AT,
    platform: 'new-api',
    nowMs: NOW_MS,
    ...overrides,
  });

  beforeAll(async () => {
    ({ db, schema } = await migrateTestDb());
    gate = await import('./balanceGate.js');
  });

  beforeEach(async () => {
    gate.__resetBalanceGateForTests();
    await db.delete(schema.settings).run();
  });

  afterAll(() => {
    gate.__resetBalanceGateForTests();
  });

  describe('余额能力判定（fail-open 方向）', () => {
    it('apikey 连接不拦：余额永远是列的默认 0', () => {
      expect(gate.isBalanceInsufficient(account({ credentialMode: 'apikey', accessToken: '' }), context())).toBe(false);
      expect(gate.resolveBalanceInsufficientReason(account({ credentialMode: 'apikey', accessToken: '' }), context())).toBeNull();
    });

    it('auto 模式且没有 session token 视为 apikey 连接，不拦', () => {
      expect(gate.isBalanceInsufficient(account({ credentialMode: 'auto', accessToken: '' }), context())).toBe(false);
    });

    it('OAuth 账号不拦（只跑代理流量，不观察余额）', () => {
      const oauthAccount = account({
        oauthProvider: 'codex',
        extraConfig: JSON.stringify({ credentialMode: 'session', oauth: { provider: 'codex' } }),
      });
      expect(gate.isBalanceInsufficient(oauthAccount, context())).toBe(false);
    });

    it.each(['codex', 'antigravity', 'openai'])('平台 %s 的 supportsBalance=false，不拦', (platform) => {
      expect(gate.isBalanceGateApplicable(account(), platform)).toBe(false);
      expect(gate.isBalanceInsufficient(account(), context({ platform }))).toBe(false);
    });

    it('未知平台按不适用处理，不拦', () => {
      expect(gate.isBalanceGateApplicable(account(), 'unknown-platform')).toBe(false);
      expect(gate.isBalanceInsufficient(account(), context({ platform: 'unknown-platform' }))).toBe(false);
      expect(gate.isBalanceInsufficient(account(), context({ platform: null }))).toBe(false);
    });

    it('可观察余额的平台（new-api / sub2api / one-api）适用门槛', () => {
      for (const platform of ['new-api', 'sub2api', 'one-api']) {
        expect(gate.isBalanceGateApplicable(account(), platform)).toBe(true);
      }
    });
  });

  describe('新鲜度（账号自身刷新有效期 + 心跳兜底）', () => {
    it('账号自己刚刷新过，即使没有心跳也算观测到 → 拦', () => {
      // 手动单账号刷新（refreshBalance）不写心跳，必须立刻生效。
      expect(gate.isBalanceInsufficient(account(), context({ heartbeatAt: null }))).toBe(true);
      expect(gate.isBalanceInsufficient(account(), context({ heartbeatAt: 'not-a-time' }))).toBe(true);
    });

    it('从未刷新过的账号（lastBalanceRefresh 为空）→ 未知 → 不拦', () => {
      expect(gate.isBalanceInsufficient(account({ lastBalanceRefresh: null }), context())).toBe(false);
      expect(gate.isBalanceInsufficient(account({ lastBalanceRefresh: '' }), context())).toBe(false);
    });

    it('刷新结果超出有效期（90 分钟）且没有心跳 → 未知 → 不拦', () => {
      const stale = '2026-12-11T22:00:00.000Z'; // now - 125 分钟
      expect(gate.isBalanceInsufficient(account({ lastBalanceRefresh: stale }), context({ heartbeatAt: null }))).toBe(false);
    });

    it('超出有效期但落在最近一轮心跳窗口内（长轮次）仍算观测到', () => {
      const heartbeat = '2026-12-11T22:30:00.000Z'; // 95 分钟前开始的一轮
      const refreshedInPass = '2026-12-11T22:31:00.000Z';
      expect(gate.isBalanceInsufficient(account({ lastBalanceRefresh: refreshedInPass }), context({ heartbeatAt: heartbeat }))).toBe(true);
    });

    it('刷新时间落在未来（时钟漂移）→ 未知 → 不拦', () => {
      const futureRefresh = '2026-12-12T01:00:00.000Z';
      expect(gate.isBalanceInsufficient(account({ lastBalanceRefresh: futureRefresh }), context({ heartbeatAt: null }))).toBe(false);
    });

    it('心跳落在未来（时钟漂移）→ 未知 → 不拦', () => {
      const futureHeartbeat = '2026-12-12T01:00:00.000Z';
      const staleRefresh = '2026-12-11T22:00:00.000Z';
      expect(gate.isBalanceInsufficient(account({ lastBalanceRefresh: staleRefresh }), context({ heartbeatAt: futureHeartbeat }))).toBe(false);
    });

    it('有效期窗口是 90 分钟：窗口内算新鲜，窗口外靠心跳兜底', () => {
      const nowMs = Date.parse('2026-12-20T00:00:10.000Z');
      expect(gate.isBalanceInsufficient(account({ lastBalanceRefresh: '2026-12-19T22:31:00.000Z' }), { heartbeatAt: null, platform: 'new-api', nowMs })).toBe(true);
      expect(gate.isBalanceInsufficient(account({ lastBalanceRefresh: '2026-12-19T21:00:00.000Z' }), { heartbeatAt: null, platform: 'new-api', nowMs })).toBe(false);
    });
  });

  describe('余额数值判定', () => {
    it('已知 balance=0 且新鲜 → 拦，理由含金额', () => {
      expect(gate.resolveBalanceInsufficientReason(account({ balance: 0 }), context())).toBe('余额不足=0');
    });

    it('已知负余额 → 拦，理由含金额', () => {
      expect(gate.resolveBalanceInsufficientReason(account({ balance: -1.25 }), context())).toBe('余额不足=-1.25');
    });

    it('余额为正不拦', () => {
      expect(gate.isBalanceInsufficient(account({ balance: 0.5 }), context())).toBe(false);
    });

    it('余额未知（列为空）不拦', () => {
      expect(gate.isBalanceInsufficient(account({ balance: null }), context())).toBe(false);
    });
  });

  describe('订阅账号豁免', () => {
    const subscribed = account({
      balance: 0,
      extraConfig: JSON.stringify({ sub2apiSubscription: { activeCount: 1 } }),
    });

    it('sub2api 订阅 activeCount>0：余额 0 但有额度 → 豁免', () => {
      expect(gate.isBalanceInsufficient(subscribed, context({ platform: 'sub2api' }))).toBe(false);
    });

    it('订阅已失效（activeCount=0 且无订阅项）仍按余额拦', () => {
      const expired = account({
        balance: 0,
        extraConfig: JSON.stringify({ sub2apiSubscription: { activeCount: 0, subscriptions: [] } }),
      });
      expect(gate.resolveBalanceInsufficientReason(expired, context({ platform: 'sub2api' }))).toBe('余额不足=0');
    });
  });

  describe('心跳读写', () => {
    it('写入后同步快照立即可读，并落到 settings 表', async () => {
      await gate.recordBalanceRefreshHeartbeat('2026-12-12T00:00:00.000Z');
      expect(gate.getBalanceRefreshHeartbeatAt()).toBe('2026-12-12T00:00:00.000Z');

      const row = await db.select().from(schema.settings).all();
      const heartbeatRow = row.find((item: { key: string }) => item.key === gate.BALANCE_REFRESH_HEARTBEAT_KEY);
      expect(heartbeatRow).toBeTruthy();
      expect(JSON.parse(heartbeatRow!.value as string)).toBe('2026-12-12T00:00:00.000Z');
      expect(await gate.refreshBalanceGateHeartbeat()).toBe('2026-12-12T00:00:00.000Z');
    });

    it('没有心跳行时读出 null（未知 → 不拦）', async () => {
      expect(await gate.refreshBalanceGateHeartbeat()).toBeNull();
      expect(gate.getBalanceRefreshHeartbeatAt()).toBeNull();
    });

    it('非法心跳值按未知处理', async () => {
      await db.insert(schema.settings).values({ key: gate.BALANCE_REFRESH_HEARTBEAT_KEY, value: JSON.stringify('garbage') }).run();
      expect(await gate.refreshBalanceGateHeartbeat()).toBeNull();
    });
  });
});
