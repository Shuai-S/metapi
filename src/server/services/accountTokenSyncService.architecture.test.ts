import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const readSource = (path: string) => readFileSync(resolve(path), 'utf8');

describe('account token sync ownership', () => {
  it('keeps the sync execution in the service and out of the route adapter', () => {
    const route = readSource('src/server/routes/api/accountTokens.ts');
    const service = readSource('src/server/services/accountTokenSyncService.ts');

    // 路由只做端点注册：同步执行体与任务明细消息都属于服务层。
    expect(route).toContain("from '../../services/accountTokenSyncService.js'");
    expect(route).not.toMatch(/function executeAccountTokenSync\(/);
    expect(route).not.toMatch(/function executeSyncAllAccountTokens\(/);
    expect(route).not.toMatch(/function appendTokenSyncEvent\(/);
    expect(route).not.toMatch(/function buildTokenSyncTaskDetailMessage\(/);
    expect(service).toMatch(/export async function executeAccountTokenSync\(/);
    expect(service).toMatch(/export function executeSyncAllAccountTokens\(/);
    expect(service).toMatch(/export function buildTokenSyncTaskDetailMessage\(/);
  });

  it('keeps the services free of route imports', () => {
    for (const path of [
      'src/server/services/accountTokenSyncService.ts',
      'src/server/services/accountTokenSyncScheduler.ts',
    ]) {
      const source = readSource(path);
      expect(source, path).not.toMatch(/from ['"][^'"]*routes\//);
      expect(source, path).not.toMatch(/from ['"]fastify['"]/);
    }
  });

  it('selects sync candidates by site status instead of account status', () => {
    const service = readSource('src/server/services/accountTokenSyncService.ts');
    // 账号状态只用于排序：过期/禁用账号同样要同步，只有站点状态与 API Key 连接决定候选。
    expect(service).toContain("eq(schema.sites.status, 'active')");
    expect(service).not.toContain("eq(schema.accounts.status, 'active')");
    expect(service).toContain('isApiKeyConnection(row.accounts)');
  });

  it('shares one in-flight lock between the route, the background task and the scheduler', () => {
    const service = readSource('src/server/services/accountTokenSyncService.ts');
    const scheduler = readSource('src/server/services/accountTokenSyncScheduler.ts');

    expect(service).toMatch(/if \(activeSyncAll\) return activeSyncAll;/);
    expect(service).toMatch(/export function isAccountTokenSyncAllRunning\(/);
    expect(scheduler).toContain("from './accountTokenSyncService.js'");
    expect(scheduler).toContain('isAccountTokenSyncAllRunning()');
    expect(scheduler).toContain('executeSyncAllAccountTokens(');
    // 定时任务不自己建数据库查询，一切候选与执行都走服务。
    expect(scheduler).not.toMatch(/from ['"][^'"]*db\/index\.js/);
    expect(scheduler).not.toContain('schema.');
  });
});
