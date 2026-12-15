import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('自营资源的读写边界', () => {
  const source = (name: string) => readFileSync(resolve('src/server', name + '.ts'), 'utf8');
  it('普通盘点、库存和模型查询不能发起远程变更，也不能恢复评分关联', () => {
    for (const name of ['siteChannelSyncService', 'siteChannelQueryService', 'siteListingQueryService', 'siteListingModelService']) {
      const service = source(`services/${name}`);
      expect(service).not.toMatch(/siteListingOperationService|siteChannelLinkService|siteChannelGroupLinks|\.(createResource|setResourceEnabled)\b/);
    }
  });
  it('路由只委派业务操作，不直接读取令牌值或使用远端凭据', () => {
    const route = source('routes/api/siteChannels');
    expect(route).not.toMatch(/requireSiteChannelAdminSession|schema\.|\bdb\.|decryptSecret|\bfetch\(/);
  });
});
