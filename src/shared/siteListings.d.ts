/** 本站资源的公开类型：只传内部 ID 和可展示的配置，不传令牌值。 */
export type ListingKind = 'channel' | 'account';
export type ListingSource = 'manual' | 'receipt';
export type ListingState = 'enabled' | 'disabled' | 'unknown' | 'missing';
export type ListingToken = {
  tokenId: number; tokenName: string; tokenRevision: number; accountId: number; accountName: string;
  upstreamSiteId: number; upstreamSiteName: string; groupId: number | null; groupName: string | null;
  groupValue: string | null; usable: boolean; upstreamUrl: string | null;
};
export type ListingLink = ListingToken & {
  id: number; source: ListingSource; stale: boolean; createdAt: string;
};
export type ListingPosition = {
  siteChannelId: number | null; externalId: string | null; name: string; kind: ListingKind;
  source: ListingSource | 'pending'; state: ListingState; stale: boolean;
};
export type ListingInventoryRow = ListingToken & {
  positions: ListingPosition[]; models: string[]; modelSource: 'token' | 'group' | 'unknown';
  evidence: 'manual' | 'receipt' | 'pending' | 'none';
};
export type ListingInventoryQuery = {
  siteId: number; upstreamSiteId?: number; accountId?: number; groupId?: number; groupValue?: string;
  tokenId?: number; q?: string; model?: string; state?: 'enabled' | 'disabled' | 'none' | 'pending' | 'manual' | 'receipt' | 'duplicate';
  page?: number; pageSize?: number;
};
export type ListingInventory = {
  items: ListingInventoryRow[]; total: number; page: number; pageSize: number;
  counts: { total: number; enabled: number; disabled: number; none: number; pending: number; duplicate: number };
};
export type ListingScope = { upstreamSiteId: number } | { accountId: number; groupValue?: string } | { groupId: number } | { tokenId: number };
export type ListingSiteSummary = {
  siteId: number; siteName: string; recorded: number; unavailableRecorded?: number; enabled: number; disabled: number; pending: number; total: number;
};
export type ListingSummary = { scope: ListingScope; ownSites: ListingSiteSummary[] };
export type ListingComparison = {
  tokenId: number; tokenName: string; source: ListingSource; stale: boolean;
  modelSource: 'token' | 'group' | 'unknown'; checkedAt: string | null; upstreamModels: string[];
  rows: { local: string; target: string | null; status: 'matched' | 'review' | 'unknown' }[];
  extra: string[]; excluded: string[]; note?: string;
};
export type ListingCreate = {
  action: 'create'; siteId: number; tokenId: number; tokenRevision: number; name: string; groups: string[]; models: string[];
  channelType?: number; platform?: string; priority?: number; weight?: number; concurrency?: number;
  mapping?: Record<string, string>;
};
export type ListingToggle = { action: 'enable' | 'disable'; siteId: number; siteChannelId: number };
export type ListingAction = ListingCreate | ListingToggle;
export type ListingPreview = {
  action: ListingAction; planId: string; resourceName: string; siteName: string; warnings: string[];
  baseUrl: string | null; groups: string[]; models: string[]; expiresAt: string;
};
export type ListingResult = {
  status: 'succeeded' | 'pending' | 'failed'; message: string; externalId?: string | null;
};
export type ListingRegistration = { siteChannelId: number; tokenId: number; tokenRevision: number };
