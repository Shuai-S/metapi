import { migrateTestDb } from '../test-fixtures/tempDb.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type DbModule = typeof import('../db/index.js');

const fetchModelPricingCatalogMock = vi.fn();

// 定价目录必须可控：真实网络会让「目录里没有该分组」这类断言随机漂移。
vi.mock('./modelPricingService.js', () => ({
  fetchModelPricingCatalog: (arg: unknown, options?: unknown) => fetchModelPricingCatalogMock(arg, options),
}));

const fetchMock = vi.fn();

// 令牌探测服务会经平台适配器链静态拉起数据库模块，必须在 tempDb 分配目录之后再导入。
let clearTokenModelProbeCache: (typeof import('./accountTokenModelProbeService.js'))['clearTokenModelProbeCache'];

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: '',
    headers: new Headers(),
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response;
}

function groupConfig() {
  return JSON.stringify({
    accountTokenGroups: { groups: [{ value: 'vip', name: 'VIP' }], updatedAt: Date.now() },
  });
}

describe('account group model page refresh', { timeout: 20_000 }, () => {
  let db: DbModule['db'];
  let schema: DbModule['schema'];
  let service: typeof import('./accountGroupModelService.js');
  let scheduler: typeof import('./accountGroupModelRefreshScheduler.js');

  beforeAll(async () => {
    ({ db, schema } = await migrateTestDb());
    service = await import('./accountGroupModelService.js');
    scheduler = await import('./accountGroupModelRefreshScheduler.js');
    ({ clearTokenModelProbeCache } = await import('./accountTokenModelProbeService.js'));
    await db.insert(schema.sites).values([
      { id: 1, name: 'groups', url: 'https://groups.example.com', platform: 'sub2api', status: 'active' },
      // 未声明 tokenModelProbe 能力的平台只走定价目录。
      { id: 2, name: 'claude-site', url: 'https://claude.example.com', platform: 'claude', status: 'active' },
    ]).run();
    await db.insert(schema.accounts).values([
      ...[1, 2, 3, 4].map((id) => ({
        id, siteId: 1, username: `account-${id}`, accessToken: 'session', credentialMode: 'session',
        extraConfig: groupConfig(),
      })),
      ...[5, 6, 7].map((id) => ({
        id, siteId: 2, username: `account-${id}`, accessToken: 'session', credentialMode: 'session',
        extraConfig: groupConfig(),
      })),
      ...[8, 9].map((id) => ({
        id, siteId: 1, username: `account-${id}`, accessToken: 'session', credentialMode: 'session',
        extraConfig: groupConfig(),
      })),
    ]).run();
    // 刷新目标只认分组目录（account_token_groups）里的 active 行。
    await db.insert(schema.accountTokens).values([
      { id: 81, accountId: 8, name: 'vip', token: 'sk-account-8', tokenGroup: 'vip' },
      { id: 91, accountId: 9, name: 'vip', token: 'sk-account-9', tokenGroup: 'vip' },
      // 1 号账号有一枚目录里不存在的分组令牌：它不该成为刷新目标（I3：令牌分组绝不反写目录）。
      { id: 101, accountId: 1, name: 'ghost', token: '{{SECRET_qgiqi2gn}}', tokenGroup: 'ghost-group' },
    ]).run();

  });

  beforeEach(async () => {
    await db.delete(schema.accountGroupModels).run();
    await db.delete(schema.accountTokenGroups).run();
    await db.insert(schema.accountTokenGroups).values([
      ...[1, 2, 3, 4, 8].map((id) => ({
        accountId: id, siteId: 1, groupValue: 'vip', name: 'VIP', status: 'active', origin: 'upstream',
      })),
      ...[5, 6, 7, 9].map((id) => ({
        accountId: id, siteId: 2, groupValue: 'vip', name: 'VIP', status: 'active', origin: 'upstream',
      })),
    ]).run();
    clearTokenModelProbeCache();
    fetchModelPricingCatalogMock.mockReset();
    fetchModelPricingCatalogMock.mockResolvedValue(null);
    // 默认让上游拒绝探测：sub2api 的典型失败是额度不足/账号被停用。
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => jsonResponse({ code: 'INSUFFICIENT_BALANCE' }, 403));
    vi.stubGlobal('fetch', fetchMock);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  });

  afterEach(async () => {
    await service.waitForAccountGroupModelRefresh();
    service.resetAccountGroupModelRefreshStateForTests();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function refreshedAccounts() {
    await service.waitForAccountGroupModelRefresh();
    const records = await db.select().from(schema.accountGroupModels).all();
    return records.map((record) => record.accountId).sort();
  }

  async function groupRecord(accountId: number) {
    const records = await db.select().from(schema.accountGroupModels).all();
    const record = records.find((item) => item.accountId === accountId);
    if (!record) throw new Error(`missing accountGroupModels row for account ${accountId}`);
    return record;
  }

  async function seedReadyRecord(accountId: number, source: 'probe' | 'pricing') {
    const fetchedAt = new Date().toISOString();
    await db.insert(schema.accountGroupModels).values({
      accountId,
      siteId: source === 'probe' ? 1 : 2,
      groupValue: 'vip',
      models: JSON.stringify(['gpt-4o', 'gpt-4o-mini']),
      modelCount: 2,
      source,
      status: 'ready',
      fetchedAt,
      updatedAt: fetchedAt,
    }).run();
  }

  it('retains accounts requested during a running pass and its throttle window', async () => {
    service.requestAccountGroupModelRefresh([1]);
    service.requestAccountGroupModelRefresh([2]);
    expect(await refreshedAccounts()).toEqual([1]);
    service.requestAccountGroupModelRefresh([3, 3]);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(await refreshedAccounts()).toEqual([1]);
    await vi.advanceTimersByTimeAsync(1);
    expect(await refreshedAccounts()).toEqual([1, 2, 3]);
  });

  it('does not postpone the scheduled full scan when one page is refreshed', async () => {
    service.requestAccountGroupModelRefresh([1]);
    expect(await refreshedAccounts()).toEqual([1]);
    await scheduler.executeAccountGroupModelScheduledRefresh();
    expect(await refreshedAccounts()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('keeps the last known models and marks the group stale when a refresh fails', async () => {
    await seedReadyRecord(1, 'probe');
    const summary = await service.startAccountGroupModelRefresh({ accountIds: [1], force: true });
    expect(summary.staleGroups).toBe(1);
    expect(summary.failedGroups).toBe(0);
    const record = await groupRecord(1);
    expect(record.status).toBe('stale');
    expect(record.source).toBe('probe');
    expect(JSON.parse(record.models)).toEqual(['gpt-4o', 'gpt-4o-mini']);
    expect(record.modelCount).toBe(2);
    expect(record.errorMessage).toBe('该分组没有可用令牌，无法探测模型');
  });

  it('stores the upstream refusal reason when a token probe fails', async () => {
    const summary = await service.startAccountGroupModelRefresh({ accountIds: [8], force: true });
    expect(summary.failedGroups).toBe(1);
    expect(summary.readyGroups).toBe(0);
    const record = await groupRecord(8);
    expect(record.status).toBe('failed');
    expect(record.source).toBe('probe');
    expect(record.modelCount).toBe(0);
    // 148 个 sub2api 令牌统一显示「未返回模型」的根因就是这里丢了原因。
    expect(record.errorMessage).toBe('HTTP 403：INSUFFICIENT_BALANCE');
  });

  it('downgrades a ready group to stale when the token probe starts failing', async () => {
    await seedReadyRecord(8, 'probe');
    const summary = await service.startAccountGroupModelRefresh({ accountIds: [8], force: true });
    expect(summary.staleGroups).toBe(1);
    expect(summary.failedGroups).toBe(0);
    const record = await groupRecord(8);
    expect(record.status).toBe('stale');
    expect(JSON.parse(record.models)).toEqual(['gpt-4o', 'gpt-4o-mini']);
    expect(record.errorMessage).toBe('HTTP 403：INSUFFICIENT_BALANCE');
  });

  it('marks the group failed when the probe returns an empty model list', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [] }));
    const summary = await service.startAccountGroupModelRefresh({ accountIds: [9], force: true });
    expect(summary.readyGroups).toBe(0);
    expect(summary.failedGroups).toBe(1);
    const record = await groupRecord(9);
    expect(record.status).toBe('failed');
    expect(record.modelCount).toBe(0);
    expect(record.errorMessage).toBe('上游模型目录为空（分组 vip）');
  });

  it('never writes ready when the pricing catalog has no models for the group', async () => {
    fetchModelPricingCatalogMock.mockResolvedValue({
      models: [{ modelName: 'gpt-4o', enableGroups: ['default'] }],
    });
    const summary = await service.startAccountGroupModelRefresh({ accountIds: [5], force: true });
    expect(summary.readyGroups).toBe(0);
    expect(summary.failedGroups).toBe(1);
    const record = await groupRecord(5);
    expect(record.status).toBe('failed');
    expect(record.modelCount).toBe(0);
    expect(record.source).toBe('pricing');
    expect(record.errorMessage).toBe('上游模型目录中没有分组 vip 的模型');
  });

  it('downgrades a ready pricing group to stale when its models disappear from the catalog', async () => {
    fetchModelPricingCatalogMock.mockResolvedValue({
      models: [{ modelName: 'gpt-4o', enableGroups: ['default'] }],
    });
    await seedReadyRecord(6, 'pricing');
    const summary = await service.startAccountGroupModelRefresh({ accountIds: [6], force: true });
    expect(summary.staleGroups).toBe(1);
    expect(summary.failedGroups).toBe(0);
    const record = await groupRecord(6);
    expect(record.status).toBe('stale');
    expect(JSON.parse(record.models)).toEqual(['gpt-4o', 'gpt-4o-mini']);
    expect(record.modelCount).toBe(2);
    expect(record.errorMessage).toBe('上游模型目录中没有分组 vip 的模型');
  });

  it('keeps the group ready when the pricing catalog lists its models', async () => {
    fetchModelPricingCatalogMock.mockResolvedValue({
      models: [
        { modelName: 'gpt-4o', enableGroups: ['vip'] },
        { modelName: 'claude-3', enableGroups: ['VIP'] },
      ],
    });
    const summary = await service.startAccountGroupModelRefresh({ accountIds: [7], force: true });
    expect(summary.readyGroups).toBe(1);
    expect(summary.failedGroups).toBe(0);
    const record = await groupRecord(7);
    expect(record.status).toBe('ready');
    expect(JSON.parse(record.models)).toEqual(['claude-3', 'gpt-4o']);
    expect(record.modelCount).toBe(2);
    expect(record.errorMessage).toBeNull();
  });

  it('never probes a token group that the catalog does not list', async () => {
    const summary = await service.startAccountGroupModelRefresh({ accountIds: [1], force: true });
    expect(summary.writtenGroups).toBe(1);
    const records = await db.select().from(schema.accountGroupModels).all();
    expect(records.map((record) => record.groupValue)).toEqual(['vip']);
  });

  it('drops model rows only for retired catalog groups and keeps missing ones', async () => {
    await db.insert(schema.accountTokenGroups).values([
      { accountId: 3, siteId: 1, groupValue: 'old-group', name: 'old', status: 'retired', origin: 'upstream' },
      { accountId: 3, siteId: 1, groupValue: 'soon-group', name: 'soon', status: 'missing', origin: 'upstream' },
    ]).run();
    const fetchedAt = new Date().toISOString();
    await db.insert(schema.accountGroupModels).values([
      { accountId: 3, siteId: 1, groupValue: 'old-group', models: JSON.stringify(['legacy']), modelCount: 1, source: 'probe', status: 'ready', fetchedAt, updatedAt: fetchedAt },
      { accountId: 3, siteId: 1, groupValue: 'soon-group', models: JSON.stringify(['kept']), modelCount: 1, source: 'probe', status: 'ready', fetchedAt, updatedAt: fetchedAt },
    ]).run();
    await service.startAccountGroupModelRefresh({ accountIds: [3], force: true });
    const records = await db.select().from(schema.accountGroupModels).all();
    expect(records.map((record) => record.groupValue).sort()).toEqual(['soon-group', 'vip']);
  });

  it('cancels the trailing page refresh when the scheduler stops', async () => {
    service.requestAccountGroupModelRefresh([1]);
    await service.waitForAccountGroupModelRefresh();
    service.requestAccountGroupModelRefresh([2]);
    await scheduler.stopAccountGroupModelRefreshScheduler();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await refreshedAccounts()).toEqual([1]);
  });
});
