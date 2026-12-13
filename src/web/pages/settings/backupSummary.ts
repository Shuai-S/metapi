import type { api } from '../../api.js';

export type BackupType = Parameters<typeof api.saveBackupWebdavConfig>[0]['exportType'];

type ParsedSummary = {
  valid: boolean;
  version: string;
  timestampLabel: string;
  hasAccounts: boolean;
  hasPreferences: boolean;
  hasLegacyData: boolean;
  isAllApiHubV2: boolean;
  sitesCount: number;
  accountsCount: number;
  bookmarksCount: number;
  profilesCount: number;
  tokensCount: number;
  routesCount: number;
  channelsCount: number;
  siteDisabledModelsCount: number;
  manualModelsCount: number;
  downstreamApiKeysCount: number;
  settingsCount: number;
  ignoredSections: string[];
};

export function parseImportSummary(raw: string): ParsedSummary | null {
  if (!raw.trim()) return null;

  const invalidSummary = (): ParsedSummary => ({
    valid: false,
    version: '-',
    timestampLabel: '未知',
    hasAccounts: false,
    hasPreferences: false,
    hasLegacyData: false,
    isAllApiHubV2: false,
    sitesCount: 0,
    accountsCount: 0,
    bookmarksCount: 0,
    profilesCount: 0,
    tokensCount: 0,
    routesCount: 0,
    channelsCount: 0,
    siteDisabledModelsCount: 0,
    manualModelsCount: 0,
    downstreamApiKeysCount: 0,
    settingsCount: 0,
    ignoredSections: [],
  });

  try {
    const data = JSON.parse(raw) as any;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return invalidSummary();
    }

    const accountsSection = (data.accounts && typeof data.accounts === 'object' && !Array.isArray(data.accounts))
      ? data.accounts
      : null;
    const preferencesSection = (data.preferences && typeof data.preferences === 'object' && !Array.isArray(data.preferences))
      ? data.preferences
      : null;

    const legacyAccounts = Boolean(data.data?.accounts || Array.isArray(data.accounts));
    const legacyPrefs = Boolean(data.data?.preferences);
    const profilesCount = Array.isArray(data.apiCredentialProfiles?.profiles) ? data.apiCredentialProfiles.profiles.length : 0;
    const bookmarksCount = Array.isArray(accountsSection?.bookmarks) ? accountsSection.bookmarks.length : 0;
    const isNativeMetapiBackup = Boolean(
      accountsSection
      && Array.isArray(accountsSection.sites)
      && Array.isArray(accountsSection.accountTokens)
      && Array.isArray(accountsSection.tokenRoutes)
      && Array.isArray(accountsSection.routeChannels)
    );
    const hasLegacyAccountRows = Array.isArray(accountsSection?.accounts)
      && accountsSection.accounts.some((row: any) => row && typeof row === 'object' && !Array.isArray(row) && (
        'site_url' in row
        || 'site_type' in row
        || 'account_info' in row
        || 'cookieAuth' in row
        || 'authType' in row
        || 'sub2apiAuth' in row
        || 'managedSession' in row
      ));
    const isAllApiHubV2 = Boolean(
      accountsSection
      && !isNativeMetapiBackup
      && hasLegacyAccountRows
      && Array.isArray(accountsSection.accounts)
      && (
        (typeof data.version === 'string' && data.version.startsWith('2'))
        || 'last_updated' in accountsSection
        || Array.isArray(accountsSection.bookmarks)
        || Array.isArray(accountsSection.pinnedAccountIds)
        || Array.isArray(accountsSection.orderedAccountIds)
        || profilesCount > 0
      )
    );

    const hasAccounts = Boolean(
      data.type === 'accounts'
      || accountsSection
      || legacyAccounts,
    );
    const hasPreferences = Boolean(
      data.type === 'preferences'
      || preferencesSection
      || legacyPrefs,
    );
    const ignoredSections: string[] = [];
    if (bookmarksCount > 0) ignoredSections.push('accounts.bookmarks');
    if (data.channelConfigs && typeof data.channelConfigs === 'object' && !Array.isArray(data.channelConfigs)) ignoredSections.push('channelConfigs');
    if (data.tagStore && typeof data.tagStore === 'object' && !Array.isArray(data.tagStore)) ignoredSections.push('tagStore');

    const toCount = (value: unknown): number => (Array.isArray(value) ? value.length : 0);

    const ts = data.timestamp !== undefined && data.timestamp !== null
      ? new Date(data.timestamp)
      : null;
    const timestampLabel = ts && !Number.isNaN(ts.getTime()) ? ts.toLocaleString() : '未知';

    return {
      valid: hasAccounts || hasPreferences,
      version: typeof data.version === 'string' ? data.version : '1.0',
      timestampLabel,
      hasAccounts,
      hasPreferences,
      hasLegacyData: legacyAccounts || legacyPrefs,
      isAllApiHubV2,
      sitesCount: toCount(accountsSection?.sites),
      accountsCount: toCount(accountsSection?.accounts),
      bookmarksCount,
      profilesCount,
      tokensCount: toCount(accountsSection?.accountTokens),
      routesCount: toCount(accountsSection?.tokenRoutes),
      channelsCount: toCount(accountsSection?.routeChannels),
      siteDisabledModelsCount: toCount(accountsSection?.siteDisabledModels),
      manualModelsCount: toCount(accountsSection?.manualModels),
      downstreamApiKeysCount: toCount(accountsSection?.downstreamApiKeys),
      settingsCount: toCount(preferencesSection?.settings),
      ignoredSections,
    };
  } catch {
    return invalidSummary();
  }
}

export function buildImportSuccessMessage(result: any): string {
  const sections: string[] = [];
  if (result?.sections?.accounts) sections.push('连接与路由策略');
  if (result?.sections?.preferences) sections.push('系统设置');

  const parts = [`导入完成：${sections.length ? sections.join('、') : '无有效数据'}`];
  if (result?.summary) {
    const summary = result.summary;
    parts.push(
      [
        `站点 ${summary.importedSites ?? 0}`,
        `账号 ${summary.importedAccounts ?? 0}`,
        `API Key 连接 ${summary.importedApiKeyConnections ?? summary.importedProfiles ?? 0}`,
        `跳过 ${summary.skippedAccounts ?? 0}`,
      ].join(' / '),
    );

    if (Array.isArray(summary.ignoredSections) && summary.ignoredSections.length > 0) {
      parts.push(`未原生导入 ${summary.ignoredSections.join('、')}`);
    }
  }

  if (Array.isArray(result?.warnings) && result.warnings.length > 0) {
    const preview = result.warnings.slice(0, 2).join('；');
    parts.push(`提示：${preview}${result.warnings.length > 2 ? ` 等 ${result.warnings.length} 项` : ''}`);
  }

  return parts.join('；');
}
