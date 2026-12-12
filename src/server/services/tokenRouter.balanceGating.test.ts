import { migrateTestDb } from '../test-fixtures/tempDb.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';

type DbModule = typeof import('../db/index.js');
type TokenRouterModule = typeof import('./tokenRouter.js');
type BalanceGateModule = typeof import('./balanceGate.js');

/**
 * 余额门槛接入选路后的集成门控矩阵（切片9）。
 *
 * 覆盖：普通通道拦截、冷却理由并列、心跳缺失放行、最近一轮没刷到放行、
 * apikey 连接放行、订阅额度豁免、route-unit 成员逐成员拦截、codex 平台能力位豁免。
 */
describe('TokenRouter balance gate', () => {
  let db: DbModule['db'];
  let schema: DbModule['schema'];
  let TokenRouter: TokenRouterModule['TokenRouter'];
  let invalidateTokenRouterCache: TokenRouterModule['invalidateTokenRouterCache'];
  let gate: BalanceGateModule;

  beforeAll(async () => {
    ({ db, schema } = await migrateTestDb());
    const tokenRouterModule = await import('./tokenRouter.js');
    TokenRouter = tokenRouterModule.TokenRouter;
    invalidateTokenRouterCache = tokenRouterModule.invalidateTokenRouterCache;
    gate = await import('./balanceGate.js');
  });

  beforeEach(async () => {
    await db.delete(schema.routeChannels).run();
    await db.delete(schema.tokenRoutes).run();
    await db.delete(schema.tokenModelAvailability).run();
    await db.delete(schema.modelAvailability).run();
    await db.delete(schema.accountTokens).run();
    await db.delete(schema.oauthRouteUnitMembers).run();
    await db.delete(schema.oauthRouteUnits).run();
    await db.delete(schema.accounts).run();
    await db.delete(schema.sites).run();
    await db.delete(schema.settings).run();
    gate.__resetBalanceGateForTests();
    invalidateTokenRouterCache();
  });

  afterAll(() => {
    gate.__resetBalanceGateForTests();
    invalidateTokenRouterCache();
  });

  const freshRefreshAt = () => new Date(Date.now() - 5_000).toISOString();
  const staleRefreshAt = () => new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();

  async function createSite(platform: string, name: string) {
    return await db.insert(schema.sites).values({
      name,
      url: `https://${name}.example.com`,
      platform,
      status: 'active',
    }).returning().get();
  }

  async function createRoute(modelPattern: string) {
    return await db.insert(schema.tokenRoutes).values({
      modelPattern,
      enabled: true,
    }).returning().get();
  }

  async function createChannel(
    routeId: number,
    accountId: number,
    extra: { oauthRouteUnitId?: number } = {},
  ) {
    return await db.insert(schema.routeChannels).values({
      routeId,
      accountId,
      tokenId: null,
      oauthRouteUnitId: extra.oauthRouteUnitId ?? null,
      priority: 0,
      weight: 10,
      enabled: true,
      manualOverride: false,
    }).returning().get();
  }

  /** 新鲜零余额账号 + 平台有余额能力：唯一会真的触发余额门槛的形态。 */
  async function seedZeroBalanceNewApiChannel(overrides: { lastBalanceRefresh?: string | null } = {}) {
    const site = await createSite('new-api', 'balance-site');
    const account = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'zero-balance-user',
      accessToken: 'access-zero-balance',
      apiToken: 'sk-zero-balance',
      credentialMode: 'session',
      status: 'active',
      balance: 0,
      lastBalanceRefresh: overrides.lastBalanceRefresh === undefined ? freshRefreshAt() : overrides.lastBalanceRefresh,
    }).returning().get();
    const route = await createRoute('gpt-4o-mini');
    const channel = await createChannel(route.id, account.id);
    return { site, account, route, channel };
  }

  function findCandidate(decision: Awaited<ReturnType<InstanceType<typeof TokenRouter>['explainSelection']>>, channelId: number) {
    return decision.candidates.find((item) => item.channelId === channelId);
  }

  it('挡下新鲜且已知余额 <=0 的账号，理由带金额，selectChannel 跳过', async () => {
    const { channel } = await seedZeroBalanceNewApiChannel();
    await gate.recordBalanceRefreshHeartbeat();

    const router = new TokenRouter();
    const decision = await router.explainSelection('gpt-4o-mini');
    const candidate = findCandidate(decision, channel.id);
    expect(candidate?.eligible).toBe(false);
    expect(candidate?.reason).toContain('余额不足=0');
    expect(await router.selectChannel('gpt-4o-mini')).toBeNull();
  });

  it('余额理由与通道冷却理由并列，互不覆盖', async () => {
    const { channel } = await seedZeroBalanceNewApiChannel();
    await db.update(schema.routeChannels)
      .set({ cooldownUntil: new Date(Date.now() + 10 * 60 * 1000).toISOString() })
      .where(eq(schema.routeChannels.id, channel.id))
      .run();
    await gate.recordBalanceRefreshHeartbeat();

    const decision = await new TokenRouter().explainSelection('gpt-4o-mini');
    const candidate = findCandidate(decision, channel.id);
    expect(candidate?.eligible).toBe(false);
    expect(candidate?.reason).toContain('余额不足=0');
    expect(candidate?.reason).toContain('冷却中');
  });

  it('余额观察已过期且没有心跳时 fail-open 放行', async () => {
    await seedZeroBalanceNewApiChannel({ lastBalanceRefresh: staleRefreshAt() });

    const router = new TokenRouter();
    const decision = await router.explainSelection('gpt-4o-mini');
    expect(decision.candidates.every((item) => item.eligible)).toBe(true);
    expect(await router.selectChannel('gpt-4o-mini')).not.toBeNull();
  });

  it('手动刷新过的新鲜零余额账号，即使没有批量刷新心跳也被挡', async () => {
    const { channel } = await seedZeroBalanceNewApiChannel();

    const router = new TokenRouter();
    const decision = await router.explainSelection('gpt-4o-mini');
    const candidate = findCandidate(decision, channel.id);
    expect(candidate?.eligible).toBe(false);
    expect(candidate?.reason).toContain('余额不足=0');
    expect(await router.selectChannel('gpt-4o-mini')).toBeNull();
  });

  it('最近一轮没刷到该账号（刷新时间早于心跳窗口）时按未知放行', async () => {
    await seedZeroBalanceNewApiChannel({ lastBalanceRefresh: staleRefreshAt() });
    await gate.recordBalanceRefreshHeartbeat();

    const router = new TokenRouter();
    const decision = await router.explainSelection('gpt-4o-mini');
    expect(decision.candidates.every((item) => item.eligible)).toBe(true);
    expect(await router.selectChannel('gpt-4o-mini')).not.toBeNull();
  });

  it('apikey 连接（余额能力不适用，balance 恒为 0）不被拦截', async () => {
    const site = await createSite('new-api', 'apikey-site');
    const account = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'apikey-user',
      accessToken: '',
      apiToken: 'sk-apikey-user',
      credentialMode: 'apikey',
      status: 'active',
      balance: 0,
      lastBalanceRefresh: freshRefreshAt(),
    }).returning().get();
    const route = await createRoute('gpt-4o-mini');
    await createChannel(route.id, account.id);
    await gate.recordBalanceRefreshHeartbeat();

    const router = new TokenRouter();
    const decision = await router.explainSelection('gpt-4o-mini');
    expect(decision.candidates.every((item) => item.eligible)).toBe(true);
    expect(await router.selectChannel('gpt-4o-mini')).not.toBeNull();
  });

  it('sub2api 订阅账号余额为 0 但订阅有效时豁免', async () => {
    const site = await createSite('sub2api', 'sub2api-subscription');
    const account = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'subscription-user',
      accessToken: 'session-subscription',
      apiToken: 'sk-subscription',
      credentialMode: 'session',
      status: 'active',
      balance: 0,
      lastBalanceRefresh: freshRefreshAt(),
      extraConfig: JSON.stringify({ sub2apiSubscription: { activeCount: 1 } }),
    }).returning().get();
    const route = await createRoute('gpt-4o-mini');
    await createChannel(route.id, account.id);
    await gate.recordBalanceRefreshHeartbeat();

    const router = new TokenRouter();
    const decision = await router.explainSelection('gpt-4o-mini');
    expect(decision.candidates.every((item) => item.eligible)).toBe(true);
    expect(await router.selectChannel('gpt-4o-mini')).not.toBeNull();
  });

  it('route-unit 池成员逐个过余额门槛：零余额成员被挡，去掉心跳后整池恢复', async () => {
    const site = await createSite('sub2api', 'sub2api-pool');
    const representative = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'pool-representative',
      accessToken: 'session-pool-representative',
      apiToken: 'sk-pool-representative',
      credentialMode: 'session',
      status: 'active',
      balance: 0,
      lastBalanceRefresh: freshRefreshAt(),
    }).returning().get();
    const memberA = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'pool-member-a',
      accessToken: 'session-pool-member-a',
      apiToken: null,
      credentialMode: 'session',
      status: 'active',
      balance: 0,
      lastBalanceRefresh: freshRefreshAt(),
    }).returning().get();
    const memberB = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'pool-member-b',
      accessToken: 'session-pool-member-b',
      apiToken: null,
      credentialMode: 'session',
      status: 'active',
      balance: 0,
      lastBalanceRefresh: freshRefreshAt(),
    }).returning().get();

    const route = await createRoute('claude-sonnet-4');
    const unit = await db.insert(schema.oauthRouteUnits).values({
      siteId: site.id,
      provider: 'sub2api',
      name: 'Synthetic balance pool',
      strategy: 'round_robin',
      enabled: true,
    }).returning().get();
    await db.insert(schema.oauthRouteUnitMembers).values([
      { unitId: unit.id, accountId: representative.id, sortOrder: 0 },
      { unitId: unit.id, accountId: memberA.id, sortOrder: 1 },
      { unitId: unit.id, accountId: memberB.id, sortOrder: 2 },
    ]).run();
    await db.insert(schema.modelAvailability).values([
      { accountId: representative.id, modelName: 'claude-sonnet-4', available: true },
      { accountId: memberA.id, modelName: 'claude-sonnet-4', available: true },
      { accountId: memberB.id, modelName: 'claude-sonnet-4', available: true },
    ]).run();
    const channel = await createChannel(route.id, representative.id, { oauthRouteUnitId: unit.id });
    await gate.recordBalanceRefreshHeartbeat();

    const router = new TokenRouter();
    const gatedDecision = await router.explainSelection('claude-sonnet-4');
    const gatedCandidate = findCandidate(gatedDecision, channel.id);
    expect(gatedCandidate?.eligible).toBe(false);
    expect(gatedCandidate?.reason).toContain('路由池成员不可用');
    expect(await router.selectChannel('claude-sonnet-4')).toBeNull();

    // 差分：把余额观察改成过期、并抹掉心跳后同样的池必须恢复可选，
    // 证明是成员级余额门槛而不是别的原因挡住。
    await db.delete(schema.settings).run();
    await db.update(schema.accounts)
      .set({ lastBalanceRefresh: staleRefreshAt() })
      .where(eq(schema.accounts.siteId, site.id))
      .run();
    gate.__resetBalanceGateForTests();
    invalidateTokenRouterCache();
    const recoveredDecision = await router.explainSelection('claude-sonnet-4');
    const recoveredCandidate = findCandidate(recoveredDecision, channel.id);
    expect(recoveredCandidate?.eligible).toBe(true);
    expect(await router.selectChannel('claude-sonnet-4')).not.toBeNull();
  });

  it('codex 平台没有余额能力：零余额 + 新鲜心跳也不拦 OAuth 池', async () => {
    const site = await createSite('codex', 'codex-pool');
    const first = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'codex-member-a@example.com',
      accessToken: 'codex-access-a',
      apiToken: null,
      credentialMode: 'session',
      oauthProvider: 'codex',
      status: 'active',
      balance: 0,
      lastBalanceRefresh: freshRefreshAt(),
    }).returning().get();
    const second = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: 'codex-member-b@example.com',
      accessToken: 'codex-access-b',
      apiToken: null,
      credentialMode: 'session',
      oauthProvider: 'codex',
      status: 'active',
      balance: 0,
      lastBalanceRefresh: freshRefreshAt(),
    }).returning().get();

    const route = await createRoute('gpt-5.2-codex');
    const unit = await db.insert(schema.oauthRouteUnits).values({
      siteId: site.id,
      provider: 'codex',
      name: 'Codex pool',
      strategy: 'round_robin',
      enabled: true,
    }).returning().get();
    await db.insert(schema.oauthRouteUnitMembers).values([
      { unitId: unit.id, accountId: first.id, sortOrder: 0 },
      { unitId: unit.id, accountId: second.id, sortOrder: 1 },
    ]).run();
    await db.insert(schema.modelAvailability).values([
      { accountId: first.id, modelName: 'gpt-5.2-codex', available: true },
      { accountId: second.id, modelName: 'gpt-5.2-codex', available: true },
    ]).run();
    await createChannel(route.id, first.id, { oauthRouteUnitId: unit.id });
    await gate.recordBalanceRefreshHeartbeat();

    const router = new TokenRouter();
    const decision = await router.explainSelection('gpt-5.2-codex');
    expect(decision.candidates.every((item) => item.eligible)).toBe(true);
    expect(await router.selectChannel('gpt-5.2-codex')).not.toBeNull();
  });
});
