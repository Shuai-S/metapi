import { fetch } from 'undici';
import { mapWithConcurrency, sleep } from '../shared/async.js';
import { errorMessage } from '../shared/errors.js';
import { isSiteDisabled } from '../shared/siteStatus.js';
import { config } from '../config.js';
import { blockedRecovery, canRetryBlockedAuthRecovery } from './authRecoveryService.js';
import { AccountUpdateConflictError, withAccountIdentityTransaction } from './accountIdentityTransaction.js';
import {
  clearAccountRefreshBackoff,
  isBalanceRefreshIntervalElapsed,
  isAccountRefreshBackoffDue,
  nextAccountRefreshBackoff,
  readAccountRefreshBackoff,
  writeAccountRefreshBackoff,
} from './accountRefreshBackoff.js';
import { observeAccountBalance } from './balanceNotificationService.js';
import { db, schema } from '../db/index.js';
import { getAdapter } from './platforms/index.js';
import { and, eq } from 'drizzle-orm';
import { SITE_ROLE_UPSTREAM, siteRoleCondition } from './siteScope.js';
import { appendSessionTokenRebindHint, isTokenExpiredError } from './alertRules.js';
import { reportTokenExpired } from './alertService.js';
import {
  buildStoredSub2ApiSubscriptionSummary,
  getSub2ApiAuthFromExtraConfig,
  mergeAccountExtraConfig,
  resolveProxyUrlFromExtraConfig,
  resolvePlatformUserId,
  isApiKeyConnection,
  getManagedSessionFromExtraConfig,
  getPlatformUserIdFromExtraConfig,
} from './accountExtraConfig.js';
import { setAccountRuntimeHealth } from './accountHealthService.js';
import { autoReloginAccountWithStoredPasswordSingleflight } from './accountSessionReloginService.js';
import { recordBalanceRefreshHeartbeat } from './balanceGate.js';
import { getCachedTodayIncomeValue, updateTodayIncomeSnapshot } from './todayIncomeRewardService.js';
import type { BalanceInfo } from './platforms/base.js';
import { withAccountProxyOverride, withSiteProxyRequestInit } from './siteProxy.js';
import {
  isManagedSub2ApiTokenDue,
  isSub2ApiPlatform,
} from './sub2apiManagedAuth.js';
import { refreshSub2ApiManagedSessionSingleflight } from './sub2apiRefreshSingleflight.js';
import {
  ManagedSessionRefreshError,
  refreshManagedAccountSessionSingleflight,
  supportsManagedSessionRefresh,
} from './managedSessionService.js';

function shouldAttemptAutoRelogin(message?: string | null): boolean {
  if (!message) return false;
  if (isTokenExpiredError({ message })) return true;

  const text = message.toLowerCase();
  return (
    text.includes('access token') ||
    text.includes('new-api-user') ||
    text.includes('unauthorized') ||
    text.includes('forbidden') ||
    text.includes('not login') ||
    text.includes('not logged')
  );
}

function shouldReportExpired(message?: string | null): boolean {
  if (!message) return false;
  return isTokenExpiredError({ message });
}

const INCOME_LOG_TYPES = [1, 4] as const;
const LOG_PAGE_SIZE = 100;
const LOG_MAX_PAGES = 6;
/** 一轮批量刷新同时访问的上游账号数；避免 60+ 账号同一秒打到同一站点。 */
export const BALANCE_REFRESH_CONCURRENCY = 6;
/** 同批候选之间的抖动上限，打散同一站点的并发峰值。 */
const BALANCE_REFRESH_JITTER_MS = 750;

function supportsTodayIncomeLogFallback(platform?: string | null): boolean {
  const normalized = (platform || '').toLowerCase();
  return (
    normalized === 'new-api' ||
    normalized === 'anyrouter' ||
    normalized === 'one-api' ||
    normalized === 'veloera'
  );
}

/**
 * 余额刷新失败后写账号级退避标记。
 * 只影响批量轮询；手动刷新（/accounts/:id/balance）仍会立即访问上游。
 */
async function recordBalanceRefreshFailure(accountId: number, message: string): Promise<void> {
  const current = await db.select().from(schema.accounts).where(eq(schema.accounts.id, accountId)).get();
  if (!current) return;
  try {
    await withAccountIdentityTransaction(accountId, current.identityRevision, async (database, latest) => {
      const previous = readAccountRefreshBackoff(latest.extraConfig, 'balanceRefreshRetry');
      const retry = nextAccountRefreshBackoff(previous, message);
      await database.update(schema.accounts).set({
        extraConfig: writeAccountRefreshBackoff(latest.extraConfig, 'balanceRefreshRetry', retry),
      }).where(eq(schema.accounts.id, accountId)).run();
    });
  } catch (error) {
    // 身份已变更说明有更新的结果落库，退避标记不是关键数据，丢弃即可。
    if (!(error instanceof AccountUpdateConflictError)) throw error;
  }
}

function getTodayUnixSecondsRange(now = new Date()): { start: number; end: number } {
  const startDate = new Date(now);
  startDate.setHours(0, 0, 0, 0);

  const endDate = new Date(now);
  endDate.setHours(23, 59, 59, 999);

  return {
    start: Math.floor(startDate.getTime() / 1000),
    end: Math.floor(endDate.getTime() / 1000),
  };
}

function parsePositiveNumber(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  if (typeof value === 'string') {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 0;
}

function parseIncomeFromContent(content: unknown): number {
  if (typeof content !== 'string') return 0;
  const normalized = content.replace(/,/g, '');
  const match = normalized.match(/[-+]?\d+(?:\.\d+)?/);
  if (!match) return 0;
  const parsed = Number(match[0]);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return parsed;
}

function extractLogItems(payload: any): Array<{ quota?: unknown; content?: unknown }> {
  if (Array.isArray(payload?.data?.items)) return payload.data.items;
  if (Array.isArray(payload?.items)) return payload.items;
  if (Array.isArray(payload?.data)) return payload.data;
  return [];
}

function extractLogTotal(payload: any): number | null {
  const candidates = [payload?.data?.total, payload?.total];
  for (const value of candidates) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
    if (typeof value === 'string') {
      const parsed = Number.parseInt(value.trim(), 10);
      if (!Number.isNaN(parsed) && parsed >= 0) return parsed;
    }
  }
  return null;
}

function resolveQuotaConversionFactor(platform?: string | null): number {
  return (platform || '').toLowerCase() === 'veloera' ? 1_000_000 : 500_000;
}

async function fetchTodayIncomeFromLogs(params: {
  baseUrl: string;
  accessToken: string;
  platform?: string | null;
  platformUserId?: number;
}): Promise<number | null> {
  const baseUrl = params.baseUrl.trim();
  const accessToken = params.accessToken.trim();
  if (!baseUrl || !accessToken) return null;

  const { start, end } = getTodayUnixSecondsRange();
  const conversionFactor = resolveQuotaConversionFactor(params.platform);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
  };
  if (typeof params.platformUserId === 'number' && Number.isFinite(params.platformUserId)) {
    headers['New-Api-User'] = String(Math.trunc(params.platformUserId));
  }

  let hasAnyLogResponse = false;
  let totalIncome = 0;

  for (const logType of INCOME_LOG_TYPES) {
    let page = 1;
    while (page <= LOG_MAX_PAGES) {
      const query = new URLSearchParams({
        p: String(page),
        page_size: String(LOG_PAGE_SIZE),
        type: String(logType),
        token_name: '',
        model_name: '',
        start_timestamp: String(start),
        end_timestamp: String(end),
        group: '',
      });

      try {
        const requestUrl = `${baseUrl}/api/log/self?${query.toString()}`;
        const response = await fetch(requestUrl, await withSiteProxyRequestInit(requestUrl, {
          method: 'GET',
          headers,
        }));
        if (!response.ok) break;

        const payload = await response.json().catch(() => null);
        if (!payload || typeof payload !== 'object') break;
        hasAnyLogResponse = true;

        const items = extractLogItems(payload);
        for (const item of items) {
          const quotaRaw = parsePositiveNumber(item?.quota);
          if (quotaRaw > 0) {
            totalIncome += quotaRaw / conversionFactor;
            continue;
          }
          totalIncome += parseIncomeFromContent(item?.content);
        }

        const total = extractLogTotal(payload);
        if (items.length === 0) break;
        if (total != null && page * LOG_PAGE_SIZE >= total) break;
        page += 1;
      } catch {
        break;
      }
    }
  }

  if (!hasAnyLogResponse) return null;
  return Math.round(totalIncome * 1_000_000) / 1_000_000;
}

export async function refreshBalance(accountId: number, expectedIdentityRevision?: number) {
  const rows = await db
    .select()
    .from(schema.accounts)
    .innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id))
    // 设计稿 D12：余额刷新只触碰上游站点的连接。
    .where(and(eq(schema.accounts.id, accountId), siteRoleCondition(SITE_ROLE_UPSTREAM)))
    .all();

  if (rows.length === 0) return null;

  const account = rows[0].accounts;
  const site = rows[0].sites;
  if (expectedIdentityRevision !== undefined && account.identityRevision !== expectedIdentityRevision) return null;

  if (isSiteDisabled(site.status)) {
    await setAccountRuntimeHealth(account.id, {
      expectedIdentityRevision: account.identityRevision,
      state: 'disabled',
      reason: '站点已禁用',
      source: 'balance',
    });
    return {
      balance: account.balance ?? 0,
      used: account.balanceUsed ?? 0,
      quota: account.quota ?? 0,
      skipped: true,
      reason: 'site_disabled',
    };
  }

  const adapter = getAdapter(site.platform);
  if (!adapter) return null;

  if (isApiKeyConnection(account)) {
    return {
      balance: account.balance ?? 0,
      used: account.balanceUsed ?? 0,
      quota: account.quota ?? 0,
      skipped: true,
      reason: 'proxy_only',
    };
  }

  // Platforms that cannot observe a real balance would otherwise overwrite the
  // stored value with placeholder zeros on every refresh.
  if (adapter.supportsBalance === false) {
    return {
      balance: account.balance ?? 0,
      used: account.balanceUsed ?? 0,
      quota: account.quota ?? 0,
      skipped: true,
      reason: 'balance_unsupported',
    };
  }

  const paused = blockedRecovery(account.extraConfig);
  if (paused && !canRetryBlockedAuthRecovery(account.extraConfig)) {
    // 冷却中的账号必须等退避到期；只有历史的 refresh_rejected 人工态再放行一次。
    return { balance: account.balance ?? 0, used: account.balanceUsed ?? 0, quota: account.quota ?? 0, skipped: true, reason: paused.reason };
  }

  let platformUserId = resolvePlatformUserId(account.extraConfig, account.username);
  let activeAccessToken = account.accessToken;
  let activeExtraConfig = account.extraConfig;
  let balanceInfo: BalanceInfo | null = null;

  const accountProxyUrl = resolveProxyUrlFromExtraConfig(account.extraConfig);
  const tryPasswordRelogin = async () => {
    const relogin = await autoReloginAccountWithStoredPasswordSingleflight(account.id);
    if (!relogin.success) return false;
    activeAccessToken = relogin.accessToken;
    activeExtraConfig = relogin.extraConfig;
    return true;
  };

  let preRefreshAttempted = false;
  let preRefreshError: unknown = null;
  if (isSub2ApiPlatform(site.platform)) {
    const managedAuth = getSub2ApiAuthFromExtraConfig(activeExtraConfig);
    if (managedAuth?.refreshToken && isManagedSub2ApiTokenDue(managedAuth.tokenExpiresAt)) {
      preRefreshAttempted = true;
      try {
        const refreshed = await refreshSub2ApiManagedSessionSingleflight({
          account, site, currentAccessToken: activeAccessToken, currentExtraConfig: activeExtraConfig,
        });
        activeAccessToken = refreshed.accessToken;
        activeExtraConfig = refreshed.extraConfig;
      } catch (refreshError) {
        preRefreshError = refreshError;
        // The refresh service already recorded the failure. Try the stored
        // password once instead of turning the whole balance refresh into an
        // unrecoverable error; without one, keep the original failure path.
        preRefreshAttempted = !(await tryPasswordRelogin());
      }
    }
  }
  const readBalance = async (token: string) => withAccountProxyOverride(accountProxyUrl,
    () => adapter.getBalance(site.url, token, platformUserId));
  const handleBalanceError = async (err: unknown) => {
    const message = appendSessionTokenRebindHint(errorMessage(err, 'unknown error'));
    await recordBalanceRefreshFailure(account.id, message);
    await setAccountRuntimeHealth(account.id, {
      expectedIdentityRevision: account.identityRevision,
      state: 'unhealthy',
      reason: message,
      source: 'balance',
    });
    if (shouldReportExpired(message)) {
      await reportTokenExpired({
        accountId: account.id,
        expectedIdentityRevision: account.identityRevision,
        username: account.username,
        siteName: site.name,
        detail: message,
        attemptPasswordRelogin: false,
      });
    }
    throw new Error(message);
  };
  const tryManagedSessionRefresh = async (): Promise<'refreshed' | 'fallback' | 'abandon'> => {
    if (!supportsManagedSessionRefresh(adapter)) return 'fallback';
    if (!getManagedSessionFromExtraConfig(activeExtraConfig)) return 'fallback';
    try {
      const refreshed = await refreshManagedAccountSessionSingleflight(account.id);
      activeAccessToken = refreshed.accessToken;
      activeExtraConfig = refreshed.extraConfig;
      const adoptedPlatformUserId = getPlatformUserIdFromExtraConfig(activeExtraConfig);
      if (adoptedPlatformUserId) platformUserId = adoptedPlatformUserId;
      return 'refreshed';
    } catch (error) {
      if (error instanceof ManagedSessionRefreshError && error.code === 'credentials_changed') {
        // Another worker already replaced the credential; this attempt is stale.
        return 'abandon';
      }
      // Managed refresh already recorded the failure. Let the caller fall
      // back to the stored password instead of aborting recovery here.
      return 'fallback';
    }
  };
  const buildStaleSkip = () => ({
    skipped: true as const,
    reason: 'credentials_changed',
    balance: account.balance ?? 0,
    used: account.balanceUsed ?? 0,
    quota: account.quota ?? 0,
  });
  const readBalanceAfterRecovery = async () => {
    try {
      balanceInfo = await readBalance(activeAccessToken);
    } catch (retryErr) {
      await handleBalanceError(retryErr);
    }
  };

  try {
    balanceInfo = await readBalance(activeAccessToken);
  } catch (err) {
    const message = errorMessage(err, 'unknown error');
    if (preRefreshAttempted) {
      await handleBalanceError(preRefreshError ?? err);
    } else if (shouldAttemptAutoRelogin(message)) {
      if (isSub2ApiPlatform(site.platform) && getSub2ApiAuthFromExtraConfig(activeExtraConfig)) {
        try {
          const refreshed = await refreshSub2ApiManagedSessionSingleflight({
            account, site, currentAccessToken: activeAccessToken, currentExtraConfig: activeExtraConfig,
          });
          activeAccessToken = refreshed.accessToken;
          activeExtraConfig = refreshed.extraConfig;
          await readBalanceAfterRecovery();
        } catch (refreshError) {
          if (await tryPasswordRelogin()) {
            platformUserId = getPlatformUserIdFromExtraConfig(activeExtraConfig) ?? platformUserId;
            await readBalanceAfterRecovery();
          } else {
            await handleBalanceError(refreshError);
          }
        }
      } else {
        const managed = await tryManagedSessionRefresh();
        if (managed === 'abandon') return buildStaleSkip();
        if (managed === 'refreshed' || await tryPasswordRelogin()) {
          platformUserId = getPlatformUserIdFromExtraConfig(activeExtraConfig) ?? platformUserId;
          await readBalanceAfterRecovery();
        } else {
          await handleBalanceError(err);
        }
      }
    } else {
      await handleBalanceError(err);
    }
  }

  if (!balanceInfo) {
    throw new Error('failed to fetch balance');
  }

  let todayIncomeFromCache = false;
  if (
    !(typeof balanceInfo.todayIncome === 'number' && Number.isFinite(balanceInfo.todayIncome)) &&
    supportsTodayIncomeLogFallback(site.platform)
  ) {
    const cachedIncome = getCachedTodayIncomeValue(activeExtraConfig);
    if (cachedIncome !== null) {
      // 一小时内已经翻过日志，直接复用快照，不再为同一账号重复请求 /api/log/self。
      balanceInfo.todayIncome = cachedIncome;
      todayIncomeFromCache = true;
    } else {
      try {
        const fallbackIncome = await withAccountProxyOverride(accountProxyUrl, () => fetchTodayIncomeFromLogs({
          baseUrl: site.url,
          accessToken: activeAccessToken,
          platform: site.platform,
          platformUserId,
        }));
        if (typeof fallbackIncome === 'number' && Number.isFinite(fallbackIncome)) {
          balanceInfo.todayIncome = fallbackIncome;
        }
      } catch (error) {
        console.warn(`[Balance] 账号 #${accountId} 的补充收入查询失败`, error instanceof Error ? error.name : typeof error);
      }
    }
  }

  const observedBalance = balanceInfo;
  const saved = await withAccountIdentityTransaction(account.id, account.identityRevision, async (database, latest) => {
    let extraConfig = latest.extraConfig;
    if (
      !todayIncomeFromCache &&
      typeof observedBalance.todayIncome === 'number' && Number.isFinite(observedBalance.todayIncome)
    ) {
      extraConfig = updateTodayIncomeSnapshot(extraConfig, observedBalance.todayIncome);
    }
    extraConfig = clearAccountRefreshBackoff(extraConfig, 'balanceRefreshRetry');
    if (observedBalance.subscriptionSummary && isSub2ApiPlatform(site.platform)) {
      extraConfig = mergeAccountExtraConfig(extraConfig, {
        sub2apiSubscription: buildStoredSub2ApiSubscriptionSummary(observedBalance.subscriptionSummary),
      });
    }
    await database.update(schema.accounts).set({
      balance: observedBalance.balance,
      balanceUsed: observedBalance.used,
      quota: observedBalance.quota,
      status: latest.status === 'expired' && !blockedRecovery(latest.extraConfig) ? 'active' : latest.status,
      lastBalanceRefresh: new Date().toISOString(),
      extraConfig,
    }).where(eq(schema.accounts.id, account.id)).run();
    return { ...latest, extraConfig };
  }).catch((error: unknown) => {
    if (error instanceof AccountUpdateConflictError) return null;
    throw error;
  });
  if (!saved) {
    return { skipped: true, reason: 'identity_changed', balance: account.balance ?? 0, used: account.balanceUsed ?? 0, quota: account.quota ?? 0 };
  }
  await setAccountRuntimeHealth(account.id, {
    expectedIdentityRevision: account.identityRevision,
    state: 'healthy',
    reason: '余额刷新成功',
    source: 'balance',
  });
  await observeAccountBalance(saved, site.name, observedBalance);

  return balanceInfo;
}

export async function refreshAllBalances() {
  // 心跳取本轮开始时刻：本轮落库的 lastBalanceRefresh 都 >= 它，长轮次里的早期刷新不会被判成未知。
  const passStartedAt = new Date().toISOString();
  const nowMs = Date.now();
  const minIntervalMs = Math.max(0, config.balanceRefreshMinIntervalMinutes) * 60_000;
  const rows = (await db.select().from(schema.accounts).all()).filter((account) => {
    // 过期账号交给专门的续期调度器；余额轮询只覆盖仍可用的会话。
    if (account.status !== 'active') return false;
    // cron 可以配得比账号级最小间隔更密，这里按账号自己的上次成功时间做闸门。
    if (!isBalanceRefreshIntervalElapsed(account.lastBalanceRefresh, nowMs, minIntervalMs)) return false;
    const retry = readAccountRefreshBackoff(account.extraConfig, 'balanceRefreshRetry');
    return isAccountRefreshBackoffDue(retry, nowMs);
  });

  const results: Array<{ accountId: number; balance: number | null }> = [];

  await mapWithConcurrency<typeof schema.accounts.$inferSelect, void>(rows, BALANCE_REFRESH_CONCURRENCY, async (account, index) => {
    // 同一批候选不要在同一毫秒发车：按序号错开，避免站点侧瞬时并发。
    await sleep((index % 8) * (BALANCE_REFRESH_JITTER_MS / 8));
    try {
      const info = await refreshBalance(account.id);
      results.push({ accountId: account.id, balance: info?.balance ?? null });
    } catch (error) {
      console.warn(`[Balance] 批量刷新账号 #${account.id} 的余额失败`, error instanceof Error ? error.name : typeof error);
      results.push({ accountId: account.id, balance: null });
    }
  });

  // 成功跑完一轮才写心跳（余额新鲜度的唯一真源，见 services/balanceGate.ts）。
  // 手动单账号刷新（refreshBalance）不写心跳，避免制造「全库刚刚刷新过」的新鲜假象。
  try {
    await recordBalanceRefreshHeartbeat(passStartedAt);
  } catch (error) {
    console.warn('[Balance] 写入余额刷新心跳失败', error instanceof Error ? error.name : typeof error);
  }

  return results;
}
