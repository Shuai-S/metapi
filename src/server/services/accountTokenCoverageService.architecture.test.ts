import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const readSource = (path: string) => readFileSync(resolve(path), 'utf8');

const SERVICE_PATH = 'src/server/services/accountTokenCoverageService.ts';
const SCHEDULER_PATH = 'src/server/services/accountTokenSyncScheduler.ts';
const ROUTE_PATH = 'src/server/routes/api/accountTokenGroups.ts';

describe('account token coverage ownership', () => {
  it('keeps the provision service free of routes, fastify and token router imports', () => {
    const service = readSource(SERVICE_PATH);
    expect(service).not.toMatch(/from ['"][^'"]*routes\//);
    expect(service).not.toMatch(/from ['"]fastify['"]/);
    expect(service).not.toMatch(/tokenRouter/);
  });

  it('keeps the route an adapter: no db writes and no adapter calls', () => {
    const route = readSource(ROUTE_PATH);
    // 路由只解析请求、起后台任务，执行体全部在服务里。
    expect(route).toContain("reconcileAccountTokenCoverage");
    expect(route).not.toMatch(/from ['"][^'"]*db\/index\.js/);
    expect(route).not.toMatch(/from ['"][^'"]*db\/schema\.js/);
    expect(route).not.toContain('getAdapter(');
    expect(route).not.toContain('createApiToken(');
  });

  it('creates provisioned tokens with the D-D unlimited quota parameters', () => {
    const service = readSource(SERVICE_PATH);
    // D-D：补建令牌不限额（unlimitedQuota:true / expiredTime:-1 / 不限模型 / 不写 allowIps）。
    expect(service).toMatch(/unlimitedQuota:\s*true/);
    expect(service).toMatch(/expiredTime:\s*-1/);
    expect(service).toMatch(/modelLimitsEnabled:\s*false/);
    expect(service).not.toMatch(/allowIps/);
    expect(service).not.toMatch(/remainQuota/);
  });

  it('keeps platform differences in the adapter capability layer', () => {
    const service = readSource(SERVICE_PATH);
    // 平台差异必须来自显式能力声明：服务只能 getAdapter(site.platform)。
    expect(service).toContain('getAdapter(site.platform)');
    expect(service).not.toMatch(/platform\s*===\s*'/);
    expect(service).not.toMatch(/case 'sub2api'/);
  });

  it('shares one in-flight lock and lets the scheduler trigger the reconcile', () => {
    const service = readSource(SERVICE_PATH);
    const scheduler = readSource(SCHEDULER_PATH);
    expect(service).toMatch(/if \(activeProvision\) return activeProvision;/);
    expect(service).toMatch(/export function isAccountTokenCoverageRunning\(/);
    expect(scheduler).toContain("from './accountTokenCoverageService.js'");
    expect(scheduler).toContain('reconcileAccountTokenCoverage(');
    // 定时任务不自己建库查询、不自己调适配器。
    expect(scheduler).not.toMatch(/from ['"][^'"]*db\/index\.js/);
    expect(scheduler).not.toContain('schema.');
  });

  it('treats any bound token as coverage regardless of value status or enabled flag', () => {
    const service = readSource(SERVICE_PATH);
    // 掩码令牌（value_status='masked_pending'）与禁用令牌也算已覆盖：规划只看 group_ref_id。
    expect(service).toContain('schema.accountTokens.groupRefId');
    expect(service).not.toMatch(/valueStatus\s*===\s*'ready'/);
    // 规划查询不得按 value_status / enabled 过滤令牌行（只按 group_ref_id）。
    expect(service).not.toMatch(/eq\(schema\.accountTokens\.valueStatus/);
    expect(service).not.toMatch(/eq\(schema\.accountTokens\.enabled/);
  });
});
