import { eq, isNotNull } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { isSiteDisabled } from '../shared/siteStatus.js';
import { isApiKeyConnection } from './accountExtraConfig.js';

/**
 * 上游可用分组覆盖汇总（只读）。
 *
 * 目录页只显示「active 行数」，看不出缺口里哪些能自动补建、哪些是账号/站点本身不可用。
 * 这里把 account_token_groups(status='active') 一次 join accounts/sites 读出，
 * 再把 account_tokens.group_ref_id 集合一次读进内存分桶，不做 N+1、不调任何上游接口。
 *
 * 判定顺序（与设计一致）：站点 disabled → covered → 账号状态 → apikey/accessToken。
 * 站点先于 covered：禁用站点上的目录行一律算 siteDisabled（即使已有令牌），
 * 因此 gaps = activeGroups - covered 与各桶之和恒等。
 */
export type AccountTokenCoverageSummary = {
  /** status='active' 的目录行总数。 */
  activeGroups: number;
  /** 已有令牌按 group_ref_id 绑定到该目录行（掩码令牌也算覆盖）。 */
  covered: number;
  /** activeGroups - covered。 */
  gaps: number;
  /** 缺口且账号/站点可用、非 apikey 连接、有 accessToken：可自动补建。 */
  eligibleGaps: number;
  /** 缺口且账号 status='expired'。 */
  accountExpired: number;
  /** 缺口且账号 status 既不是 active 也不是 expired（含 disabled）。 */
  accountDisabled: number;
  /** 缺口且站点不是 active。 */
  siteDisabled: number;
  /** 缺口、账号/站点可用，但没有会话凭据（apikey 连接或 accessToken 为空）。 */
  missingCredential: number;
  /** 按站点平台聚合，按 eligibleGaps 降序。 */
  byPlatform: Array<{
    platform: string;
    activeGroups: number;
    covered: number;
    eligibleGaps: number;
  }>;
};

type CatalogRow = {
  id: number;
  accountId: number;
  platform: string | null;
  siteStatus: string | null;
  accountStatus: string | null;
  credentialMode: string | null;
  extraConfig: string | null;
  accessToken: string | null;
};

type PlatformBucket = {
  platform: string;
  activeGroups: number;
  covered: number;
  eligibleGaps: number;
};

function pickPlatformKey(platform: string | null | undefined): string {
  const trimmed = typeof platform === 'string' ? platform.trim() : '';
  return trimmed || 'unknown';
}

async function listActiveCatalogRows(): Promise<CatalogRow[]> {
  return db
    .select({
      id: schema.accountTokenGroups.id,
      accountId: schema.accountTokenGroups.accountId,
      platform: schema.sites.platform,
      siteStatus: schema.sites.status,
      accountStatus: schema.accounts.status,
      credentialMode: schema.accounts.credentialMode,
      extraConfig: schema.accounts.extraConfig,
      accessToken: schema.accounts.accessToken,
    })
    .from(schema.accountTokenGroups)
    .innerJoin(schema.accounts, eq(schema.accountTokenGroups.accountId, schema.accounts.id))
    .innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id))
    .where(eq(schema.accountTokenGroups.status, 'active'))
    .all();
}

/** 已绑定到目录行的令牌 id 集合；一次性读全表，内存里判覆盖。 */
async function listCoveredCatalogIds(): Promise<Set<number>> {
  const rows = await db
    .select({ groupRefId: schema.accountTokens.groupRefId })
    .from(schema.accountTokens)
    .where(isNotNull(schema.accountTokens.groupRefId))
    .all();
  const covered = new Set<number>();
  for (const row of rows) {
    if (row.groupRefId != null) covered.add(Number(row.groupRefId));
  }
  return covered;
}

export async function summarizeAccountTokenCoverage(): Promise<AccountTokenCoverageSummary> {
  const [catalogRows, coveredCatalogIds] = await Promise.all([
    listActiveCatalogRows(),
    listCoveredCatalogIds(),
  ]);

  let covered = 0;
  let eligibleGaps = 0;
  let accountExpired = 0;
  let accountDisabled = 0;
  let siteDisabled = 0;
  let missingCredential = 0;
  const byPlatform = new Map<string, PlatformBucket>();

  for (const row of catalogRows) {
    const platformKey = pickPlatformKey(row.platform);
    let bucket = byPlatform.get(platformKey);
    if (!bucket) {
      bucket = { platform: platformKey, activeGroups: 0, covered: 0, eligibleGaps: 0 };
      byPlatform.set(platformKey, bucket);
    }
    bucket.activeGroups += 1;

    // 1) 站点先判：禁用站点上的行一律归 siteDisabled。
    if (isSiteDisabled(row.siteStatus)) {
      siteDisabled += 1;
      continue;
    }
    // 2) covered 优先于账号状态：已绑定的行不算缺口。
    if (coveredCatalogIds.has(Number(row.id))) {
      covered += 1;
      bucket.covered += 1;
      continue;
    }
    // 3) 账号状态。
    const accountStatus = typeof row.accountStatus === 'string' ? row.accountStatus.trim() : '';
    if (accountStatus === 'expired') {
      accountExpired += 1;
      continue;
    }
    if (accountStatus !== 'active') {
      accountDisabled += 1;
      continue;
    }
    // 4) 凭据：apikey 连接没有会话凭据，accessToken 空的也补不了。
    const account = {
      credentialMode: row.credentialMode,
      extraConfig: row.extraConfig,
      accessToken: row.accessToken,
    };
    const accessToken = typeof row.accessToken === 'string' ? row.accessToken.trim() : '';
    if (!accessToken || isApiKeyConnection(account)) {
      missingCredential += 1;
      continue;
    }
    eligibleGaps += 1;
    bucket.eligibleGaps += 1;
  }

  const activeGroups = catalogRows.length;
  const platforms = [...byPlatform.values()].sort((left, right) => {
    if (right.eligibleGaps !== left.eligibleGaps) return right.eligibleGaps - left.eligibleGaps;
    if (right.activeGroups !== left.activeGroups) return right.activeGroups - left.activeGroups;
    return left.platform.localeCompare(right.platform, 'en');
  });

  return {
    activeGroups,
    covered,
    gaps: activeGroups - covered,
    eligibleGaps,
    accountExpired,
    accountDisabled,
    siteDisabled,
    missingCredential,
    byPlatform: platforms,
  };
}
