type MockLike = ((...args: any[]) => any) & {
  mockImplementation?: (impl: (...args: any[]) => any) => unknown;
};

type AccountsCompatApiMock = {
  getAccounts?: MockLike;
  getAccountsSnapshot?: MockLike;
  getAccountsPage?: MockLike;
  getOperationsSettings?: MockLike;
  getSites?: MockLike;
  getAccountTokens?: MockLike;
  getAccountTokensPage?: MockLike;
};

type DashboardCompatApiMock = {
  getDashboard?: MockLike;
  getDashboardSnapshot?: MockLike;
  getDashboardInsights?: MockLike;
  getSiteDistribution?: MockLike;
  getSiteTrend?: MockLike;
  getSites?: MockLike;
  getSiteSnapshot?: MockLike;
};

const FIXTURE_GENERATED_AT = '2026-04-09T00:00:00.000Z';

function buildDerivedSites(accounts: any[]): any[] {
  const siteMap = new Map<number, any>();
  for (const account of accounts) {
    const site = account?.site;
    const siteId = Number(site?.id);
    if (!Number.isFinite(siteId) || siteId <= 0) continue;
    if (!siteMap.has(siteId)) {
      siteMap.set(siteId, { ...site });
    }
  }
  return Array.from(siteMap.values());
}

export function installAccountsSnapshotCompat(apiMock: AccountsCompatApiMock) {
  // 连接列表会读取低余额阈值；未显式 mock 设置接口时给默认值，避免在 effect 里调用未定义方法。
  if (typeof apiMock.getOperationsSettings !== "function") {
    apiMock.getOperationsSettings = (async () => ({ notifyBalanceThresholdUsd: 1 })) as MockLike;
  }
  // 仅在测试以 getAccounts 驱动快照时派生快照；直接 mock 快照的测试保留自身实现。
  if (typeof apiMock.getAccounts === 'function') {
    apiMock.getAccountsSnapshot?.mockImplementation?.(async () => {
      const accountsResult = await apiMock.getAccounts!();
      const siteResult = typeof apiMock.getSites === 'function'
        ? await apiMock.getSites()
        : [];
      const accounts = Array.isArray(accountsResult) ? accountsResult : [];
      const sites = Array.isArray(siteResult) && siteResult.length > 0
        ? siteResult
        : buildDerivedSites(accounts);

      return {
        generatedAt: FIXTURE_GENERATED_AT,
        accounts,
        sites,
      };
    });
  }

  // 令牌面板已改为调用分页端点；测试仍以整表 mock 驱动，这里派生分页结果。
  if (typeof apiMock.getAccountTokensPage !== 'function') {
    apiMock.getAccountTokensPage = (async (query: { page?: number; pageSize?: number } = {}) => {
      const result = typeof apiMock.getAccountTokens === 'function'
        ? await apiMock.getAccountTokens()
        : [];
      const rows = Array.isArray(result) ? result : [];
      const pageSize = Number(query?.pageSize) > 0 ? Number(query.pageSize) : 20;
      const requestedPage = Number(query?.page) > 0 ? Number(query.page) : 1;
      const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
      const page = Math.min(requestedPage, pageCount);
      const items = rows.slice((page - 1) * pageSize, page * pageSize);
      return {
        items,
        total: rows.length,
        page,
        pageSize,
        hasMore: page * pageSize < rows.length,
      };
    }) as MockLike;
  }
  // 连接列表已改为调用服务端分页端点；测试仍以整表 mock 驱动，这里派生过滤/排序/分页结果。
  if (typeof apiMock.getAccountsPage !== 'function') {
    apiMock.getAccountsPage = (async (query: {
      page?: number;
      pageSize?: number;
      q?: string;
      sort?: string;
      order?: string;
      siteId?: number;
      credentialMode?: string;
      hideDisabled?: boolean | string;
    } = {}) => {
      const result = typeof apiMock.getAccounts === 'function'
        ? await apiMock.getAccounts()
        : typeof apiMock.getAccountsSnapshot === 'function'
          ? (await apiMock.getAccountsSnapshot())?.accounts
          : [];
      const rows = Array.isArray(result) ? [...result] : [];
      const keyword = typeof query?.q === 'string' ? query.q.trim().toLowerCase() : '';
      const siteId = Number(query?.siteId);
      const hideDisabled = query?.hideDisabled === true
        || query?.hideDisabled === '1'
        || query?.hideDisabled === 'true';
      const credentialMode = query?.credentialMode === 'apikey' || query?.credentialMode === 'session'
        ? query.credentialMode
        : 'all';
      const filtered = rows.filter((account: any) => {
        if (credentialMode !== 'all' && account?.credentialMode !== credentialMode) return false;
        if (Number.isFinite(siteId) && siteId > 0 && account?.siteId !== siteId) return false;
        if (hideDisabled && (account?.status === 'disabled' || account?.site?.status === 'disabled')) return false;
        if (!keyword) return true;
        return [
          account?.id,
          `#${account?.id}`,
          account?.displayName,
          account?.username,
          account?.remark,
          account?.status,
          account?.credentialMode,
          account?.site?.name,
          account?.site?.url,
          account?.site?.platform,
          account?.site?.status,
        ]
          .filter((field) => field !== undefined && field !== null && field !== '')
          .some((field) => String(field).toLowerCase().includes(keyword));
      });
      const sort = query?.sort === 'balance' || query?.sort === 'name' ? query.sort : 'custom';
      const direction = query?.order === 'desc' ? -1 : 1;
      filtered.sort((a: any, b: any) => {
        const pinned = (b?.isPinned ? 1 : 0) - (a?.isPinned ? 1 : 0);
        if (pinned !== 0) return pinned;
        if (sort === 'custom') {
          const aOrder = Number.isFinite(a?.sortOrder) ? Number(a.sortOrder) : Number.MAX_SAFE_INTEGER;
          const bOrder = Number.isFinite(b?.sortOrder) ? Number(b.sortOrder) : Number.MAX_SAFE_INTEGER;
          if (aOrder !== bOrder) return aOrder - bOrder;
          return Number(a?.id) - Number(b?.id);
        }
        const compared = sort === 'name'
          ? String(a?.username ?? a?.displayName ?? '').localeCompare(String(b?.username ?? b?.displayName ?? ''), 'zh-CN')
          : Number(a?.balance ?? 0) - Number(b?.balance ?? 0);
        if (compared !== 0) return compared * direction;
        return Number(a?.id) - Number(b?.id);
      });
      const pageSize = Number(query?.pageSize) > 0 ? Number(query.pageSize) : 20;
      const requestedPage = Number(query?.page) > 0 ? Number(query.page) : 1;
      const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
      const page = Math.min(requestedPage, pageCount);
      const items = filtered.slice((page - 1) * pageSize, page * pageSize);
      return {
        items,
        total: filtered.length,
        page,
        pageSize,
        hasMore: page * pageSize < filtered.length,
      };
    }) as MockLike;
  }
}

export function installDashboardSnapshotCompat(apiMock: DashboardCompatApiMock) {
  apiMock.getDashboardSnapshot?.mockImplementation?.(async () => {
    if (typeof apiMock.getDashboard !== 'function') return null;
    return apiMock.getDashboard();
  });

  apiMock.getDashboardInsights?.mockImplementation?.(async () => {
    if (typeof apiMock.getDashboard !== 'function') return null;
    return apiMock.getDashboard();
  });

  apiMock.getSiteSnapshot?.mockImplementation?.(async (days = 7) => {
    const distributionResult = typeof apiMock.getSiteDistribution === 'function'
      ? await apiMock.getSiteDistribution()
      : [];
    const trendResult = typeof apiMock.getSiteTrend === 'function'
      ? await apiMock.getSiteTrend(days)
      : [];
    const sitesResult = typeof apiMock.getSites === 'function'
      ? await apiMock.getSites()
      : [];

    return {
      generatedAt: FIXTURE_GENERATED_AT,
      distribution: Array.isArray(distributionResult?.distribution)
        ? distributionResult.distribution
        : Array.isArray(distributionResult)
          ? distributionResult
          : [],
      trend: Array.isArray(trendResult?.trend)
        ? trendResult.trend
        : Array.isArray(trendResult)
          ? trendResult
          : [],
      sites: Array.isArray(sitesResult) ? sitesResult : [],
    };
  });
}
