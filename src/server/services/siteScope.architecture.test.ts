import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 站点作用域架构守卫（设计稿 D11：docs/plans/2026-12-15-upstream-rename-and-site-channels.md §5.3）。
 *
 * 规则：对 sites 的全表遍历（from(schema.sites) 后面没有 .where(...)）必须走
 * src/server/services/siteScope.ts 的 role 过滤（siteRoleCondition / listUpstreamSiteIds /
 * requireUpstreamSite / requireOwnSite）。站点级调度、批量刷新、探测、公告抓取只要忘了
 * role 过滤，自营站点就会被混进上游侧的统计与调度里。
 *
 * 判定方式：从 from(schema.sites) 往后看查询链，第一个出现的链方法如果是 .where，
 * 说明这条查询带了条件；如果是 .all/.get/.run/.orderBy/.limit/.groupBy/.leftJoin/...，
 * 说明它直接把整张 sites 表拉了出来。
 *
 * 允许清单只减不增：这里的每一条都是「当前确实可以全表遍历」的既有位置；
 * 修好一条就把它删掉，新增位置必须走 siteScope，不要往清单里加。
*/
type AllowedSiteScan = {
  /** 该文件里允许存在的全表遍历次数。 */
  count: number;
  /** 为什么这里不需要 role 过滤。 */
  reason: string;
};

const UNFILTERED_SITE_SCAN_ALLOWLIST: Record<string, AllowedSiteScan> = {
  'src/server/services/accountsOverviewService.ts': {
    count: 1,
    reason: '只用于把账号列表关联到站点名，不做站点级调度或统计。',
  },
  'src/server/services/backupService.ts': {
    count: 3,
    reason: '备份与恢复必须覆盖所有 role 的站点，否则自营站点会丢。',
  },
  'src/server/services/customerBalanceService.ts': {
    count: 1,
    reason: '下游客户余额的站点选项，按平台能力过滤后展示，不分上游/自营。',
  },
  'src/server/services/dashboardResourceSummary.ts': {
    count: 1,
    reason: '仪表盘站点总数统计，口径是全部站点。',
  },
  'src/server/services/defaultSiteSeedService.ts': {
    count: 1,
    reason: '种子数据只在完全没有站点时写入，这里只是探测是否已有站点。',
  },
  'src/server/services/oauth/oauthSiteRegistry.ts': {
    count: 1,
    reason: '计算下一个站点排序号，排序号跨 role 统一分配。',
  },
  'src/server/services/siteApiKeyMigrationService.ts': {
    count: 1,
    reason: '历史 site.api_key 到账号的一次性迁移，必须覆盖所有站点。',
  },
  'src/server/services/siteConfigurationService.ts': {
    count: 1,
    reason: '新建站点时计算全局排序号（max(sortOrder)），不涉及站点范围。',
  },
  'src/server/services/siteProxy.ts': {
    count: 1,
    reason: '按 URL 建立站点代理/自定义头映射，所有 role 共用同一张表。',
  },
  'src/server/routes/api/sites.ts': {
    count: 1,
    reason: '列表接口 ?role=all 分支显式全量返回。',
  },
  'src/server/routes/api/stats.ts': {
    count: 1,
    reason: '统计页的站点点下拉选项，口径是全部站点。',
  },
};

const SCAN_ROOTS = ['src/server/services', 'src/server/routes'] as const;

const SITE_SCAN_PATTERN = 'from(schema.sites)';
const CHAIN_METHOD_PATTERN = /\.(where|all|get|run|orderBy|limit|groupBy|leftJoin|innerJoin|offset)\s*\(/;

function listServerSourceFiles(): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.name.endsWith('.ts')) continue;
      if (entry.name.endsWith('.test.ts')) continue;
      files.push(full);
    }
  };
  for (const root of SCAN_ROOTS) walk(path.resolve(process.cwd(), root));
  return files;
}

/** 统计一个源文件里「没有 .where(...) 的 sites 全表遍历」次数。 */
export function countUnfilteredSiteScans(source: string): number {
  let count = 0;
  let index = source.indexOf(SITE_SCAN_PATTERN);
  while (index >= 0) {
    const tail = source.slice(index, index + 600);
    const match = tail.match(CHAIN_METHOD_PATTERN);
    const firstChainMethod = match?.[1];
    if (firstChainMethod && firstChainMethod !== 'where') count += 1;
    index = source.indexOf(SITE_SCAN_PATTERN, index + 1);
  }
  return count;
}

describe('站点作用域架构守卫', () => {
  it('sites 的全表遍历只允许出现在白名单里', () => {
    const actual: Record<string, number> = {};
    for (const file of listServerSourceFiles()) {
      const relative = path.relative(process.cwd(), file).split(path.sep).join('/');
      const count = countUnfilteredSiteScans(readFileSync(file, 'utf8'));
      if (count > 0) actual[relative] = count;
    }

    const unexpected = Object.entries(actual)
      .filter(([file, count]) => (UNFILTERED_SITE_SCAN_ALLOWLIST[file]?.count ?? 0) < count)
      .map(([file, count]) => `${file}（${count} 处，白名单 ${UNFILTERED_SITE_SCAN_ALLOWLIST[file]?.count ?? 0} 处）`);
    expect(unexpected, `新增了未经过 siteScope 的 sites 全表遍历，请改用 siteScope 的 role 过滤：\n${unexpected.join('\n')}`).toEqual([]);

    const stale = Object.entries(UNFILTERED_SITE_SCAN_ALLOWLIST)
      .filter(([file, entry]) => (actual[file] ?? 0) !== entry.count)
      .map(([file, entry]) => `${file}（白名单 ${entry.count} 处，实际 ${actual[file] ?? 0} 处）`);
    expect(stale, `白名单已经过期（只减不增，请同步收窄）：\n${stale.join('\n')}`).toEqual([]);
  });

  it('siteScope 暴露上游/自营两套作用域守卫', async () => {
    const siteScope = await import('../services/siteScope.js');
    expect(siteScope.SITE_ROLE_UPSTREAM).toBe('upstream');
    expect(siteScope.SITE_ROLE_OWN).toBe('own');
    for (const name of ['requireUpstreamSite', 'requireOwnSite', 'listUpstreamSiteIds'] as const) {
      expect(typeof siteScope[name]).toBe('function');
    }
    expect(siteScope.normalizeSiteRole(undefined)).toBe('upstream');
    expect(siteScope.normalizeSiteRole('own')).toBe('own');
    expect(siteScope.parseSiteRoleFilter(undefined)).toBe('upstream');
    expect(siteScope.parseSiteRoleFilter('own')).toBe('own');
    expect(siteScope.parseSiteRoleFilter('all')).toBe('all');
  });
});
