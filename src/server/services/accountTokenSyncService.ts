import { and, eq } from 'drizzle-orm';
import { SITE_ROLE_UPSTREAM, siteRoleCondition } from './siteScope.js';
import { config } from '../config.js';
import { db, schema } from '../db/index.js';
import { withTimeout } from '../shared/async.js';
import { isSiteDisabled } from '../shared/siteStatus.js';
import { getAdapter } from './platforms/index.js';
import {
  createApiTokenFetchDiagnostics,
  resolveApiTokenPlaintextFailure,
  type ApiTokenPlaintextFailureReason,
} from './platforms/base.js';
import {
  getProxyUrlFromExtraConfig,
  isApiKeyConnection,
  resolvePlatformUserId,
} from './accountExtraConfig.js';
import { withAccountProxyOverride } from './siteProxy.js';
import { type ModelRefreshResult } from './modelService.js';
import { recordAccountTokenSyncStateSafely } from './accountTokenSyncStateService.js';
import {
  type CoverageBatchRebuildResult,
  convergeAccountMutation,
  refreshAccountCoverageBatch,
} from './accountMutationWorkflow.js';

type AccountWithSiteRow = {
  accounts: typeof schema.accounts.$inferSelect;
  sites: typeof schema.sites.$inferSelect;
};

export type SyncExecutionResult = {
  accountId: number;
  accountName: string;
  accountStatus: string | null;
  siteId: number;
  siteName: string;
  siteStatus: string | null;
  status: 'synced' | 'skipped' | 'failed';
  reason?: string;
  message?: string;
  synced: boolean;
  created: number;
  updated: number;
  maskedPending?: number;
  /** 打码令牌未能补全明文的上游原因；仅在 maskedPending > 0 时设置。 */
  plaintextFailure?: ApiTokenPlaintextFailureReason | null;
  pendingTokenIds?: number[];
  createdTokenIds?: number[];
  total: number;
  defaultTokenId?: number | null;
};

type CoverageRefreshFailureItem = {
  accountId: number;
  refreshed: false;
  status: 'failed';
  errorCode: 'coverage_refresh_failed';
  errorMessage: string;
  modelCount: 0;
  modelsPreview: string[];
  reason: 'coverage_refresh_failed';
  tokenScanned: 0;
  discoveredByCredential: false;
  discoveredApiToken: false;
};

export type CoverageRefreshItem = ModelRefreshResult | CoverageRefreshFailureItem;
export type CoverageRefreshRebuildResult = CoverageBatchRebuildResult;

export type TokenSyncSummary = {
  total: number;
  synced: number;
  skipped: number;
  failed: number;
  created: number;
  updated: number;
};

export type CoverageRefreshResult = {
  refresh: CoverageRefreshItem[];
  rebuild: CoverageRefreshRebuildResult | null;
};

export type AccountTokenSyncAllResult = {
  summary: TokenSyncSummary;
  results: SyncExecutionResult[];
  coverageRefresh: CoverageRefreshResult;
};

const TOKEN_SYNC_TIMEOUT_MS = 15_000;
const SYNC_ALL_BATCH_SIZE = 3;

export function buildSyncAccountLabel(item: SyncExecutionResult): string {
  const account = (item.accountName || `#${item.accountId}`).trim();
  const site = (item.siteName || 'unknown-site').trim();
  return `${account} @ ${site}`;
}

export function buildSyncReason(item: SyncExecutionResult): string {
  const message = String(item.message || item.reason || '').trim();
  if (!message) return '';
  if (message.length <= 32) return message;
  return `${message.slice(0, 32)}...`;
}

export function buildTokenSyncTaskDetailMessage(results: SyncExecutionResult[]): string {
  if (!Array.isArray(results) || results.length === 0) return '';

  const synced = results.filter((item) => item.status === 'synced');
  const skipped = results.filter((item) => item.status === 'skipped');
  const failed = results.filter((item) => item.status === 'failed');

  const renderRows = (rows: SyncExecutionResult[], withReason = false) => {
    const sliced = rows.slice(0, 12).map((item) => {
      const base = buildSyncAccountLabel(item);
      if (!withReason) return base;
      const reason = buildSyncReason(item);
      return reason ? `${base}(${reason})` : base;
    });
    if (rows.length > 12) sliced.push(`...等${rows.length}个`);
    return sliced.join('、');
  };

  const segments: string[] = [
    `成功(${synced.length}): ${synced.length > 0 ? renderRows(synced) : '-'}`,
    `跳过(${skipped.length}): ${skipped.length > 0 ? renderRows(skipped, true) : '-'}`,
    `失败(${failed.length}): ${failed.length > 0 ? renderRows(failed, true) : '-'}`,
  ];
  return segments.join('\n');
}

async function runAccountTokenSync(row: AccountWithSiteRow, newTokenOptions?: { modelAllowlist: string | null; enabled: boolean }): Promise<SyncExecutionResult> {
  const accountId = row.accounts.id;
  const base = {
    accountId,
    accountName: row.accounts.username || `account-${accountId}`,
    accountStatus: row.accounts.status,
    siteId: row.sites.id,
    siteName: row.sites.name,
    siteStatus: row.sites.status,
  };

  if (isSiteDisabled(row.sites.status)) {
    return {
      ...base,
      status: 'skipped',
      reason: 'site_disabled',
      message: 'site disabled',
      synced: false,
      created: 0,
      updated: 0,
      total: 0,
      defaultTokenId: null,
    };
  }

  if (isApiKeyConnection(row.accounts)) {
    return {
      ...base,
      status: 'skipped',
      reason: 'apikey_connection',
      message: 'apikey connection does not support account tokens',
      synced: false,
      created: 0,
      updated: 0,
      total: 0,
      defaultTokenId: null,
    };
  }

  if (!row.accounts.accessToken) {
    if (row.accounts.apiToken) {
      try {
        const convergence = await convergeAccountMutation({
          accountId,
          expectedIdentityRevision: row.accounts.identityRevision,
          preferredApiToken: row.accounts.apiToken,
          defaultTokenSource: 'legacy',
        });
        if (convergence.defaultTokenId != null) {
          return {
            ...base,
            status: 'synced',
            reason: 'legacy_default_token_restored',
            message: 'restored local default token from legacy api token',
            synced: true,
            created: 0,
            updated: 0,
            total: 0,
            defaultTokenId: convergence.defaultTokenId,
          };
        }
      } catch (error: any) {
        return {
          ...base,
          status: 'failed',
          reason: 'sync_error',
          message: error?.message || 'sync failed',
          synced: false,
          created: 0,
          updated: 0,
          total: 0,
          defaultTokenId: null,
        };
      }
    }
    return {
      ...base,
      status: 'skipped',
      reason: 'missing_access_token',
      synced: false,
      created: 0,
      updated: 0,
      total: 0,
      defaultTokenId: null,
    };
  }

  const adapter = getAdapter(row.sites.platform);
  if (!adapter) {
    return {
      ...base,
      status: 'failed',
      reason: 'unsupported_platform',
      message: `不支持的平台: ${row.sites.platform}`,
      synced: false,
      created: 0,
      updated: 0,
      total: 0,
      defaultTokenId: null,
    };
  }

  try {
    const platformUserId = resolvePlatformUserId(row.accounts.extraConfig, row.accounts.username);
    const accountProxyUrl = getProxyUrlFromExtraConfig(row.accounts.extraConfig);
    const plaintextDiagnostics = createApiTokenFetchDiagnostics();
    let tokens = await withTimeout(
      () => withAccountProxyOverride(accountProxyUrl,
        () => adapter.getApiTokens(
          row.sites.url,
          row.accounts.accessToken,
          platformUserId,
          { diagnostics: plaintextDiagnostics },
        )),
      TOKEN_SYNC_TIMEOUT_MS,
      `token sync timeout (${Math.round(TOKEN_SYNC_TIMEOUT_MS / 1000)}s)`,
    );

    if (tokens.length === 0) {
      const fallback = await withTimeout(
        () => withAccountProxyOverride(accountProxyUrl,
          () => adapter.getApiToken(row.sites.url, row.accounts.accessToken, platformUserId)),
        TOKEN_SYNC_TIMEOUT_MS,
        `token sync timeout (${Math.round(TOKEN_SYNC_TIMEOUT_MS / 1000)}s)`,
      );
      if (fallback) {
        tokens = [{ name: 'default', key: fallback, enabled: true, tokenGroup: 'default' }];
      }
    }

    if (tokens.length === 0) {
      return {
        ...base,
        status: 'skipped',
        reason: 'no_upstream_tokens',
        message: 'upstream returned no api tokens',
        synced: false,
        created: 0,
        updated: 0,
        total: 0,
        defaultTokenId: null,
      };
    }

    const convergence = await convergeAccountMutation({
      accountId,
      expectedIdentityRevision: row.accounts.identityRevision,
      upstreamTokens: tokens,
      newTokenOptions,
    });
    const synced = convergence.tokenSync!;
    if ((synced.maskedPending || 0) > 0) {
      const plaintextFailure = resolveApiTokenPlaintextFailure(plaintextDiagnostics);
      const maskedCount = synced.maskedPending;
      const failureMessage = plaintextFailure === 'session_invalid'
        ? '上游会话已失效或无权限读取明文，请重新登录后再同步。'
        : plaintextFailure === 'transient_error'
          ? '取明文的上游请求超时或被限流，已保留脱敏值，请稍后重试同步。'
          : '上游不返回明文（脱敏接口），已按上游真实返回值保存脱敏记录，请在站点手动查看后补全。';
      return {
        ...base,
        status: 'synced',
        reason: plaintextFailure === 'session_invalid'
          ? 'upstream_masked_tokens_session_invalid'
          : plaintextFailure === 'transient_error'
            ? 'upstream_masked_tokens_transient_error'
            : 'upstream_masked_tokens',
        message: `上游返回 ${maskedCount} 条脱敏令牌，无法取回明文：${failureMessage}`,
        plaintextFailure,
        synced: true,
        ...synced,
      };
    }
    return {
      ...base,
      status: 'synced',
      synced: true,
      plaintextFailure: null,
      ...synced,
    };
  } catch (error: any) {
    return {
      ...base,
      status: 'failed',
      reason: 'sync_error',
      message: error?.message || 'sync failed',
      synced: false,
      created: 0,
      updated: 0,
      total: 0,
      defaultTokenId: null,
    };
  }
}

/**
 * 同步单账号令牌，并把最近一次结果按账号落到 account_token_sync_states。
 * 失败原因因此能在令牌列表直接看到，而不只是事件流里的一行。
 */
export async function executeAccountTokenSync(
  row: AccountWithSiteRow,
  newTokenOptions?: { modelAllowlist: string | null; enabled: boolean },
): Promise<SyncExecutionResult> {
  const result = await runAccountTokenSync(row, newTokenOptions);
  await recordAccountTokenSyncStateSafely({
    accountId: result.accountId,
    status: result.status,
    reason: result.reason ?? null,
    message: result.message ?? null,
    tokenTotal: result.total,
    maskedPending: result.maskedPending ?? 0,
  });
  return result;
}

export async function appendTokenSyncEvent(result: SyncExecutionResult) {
  const title = result.status === 'synced'
    ? '令牌同步成功'
    : (result.status === 'skipped' ? '令牌同步跳过' : '令牌同步失败');
  const level = result.status === 'synced'
    ? 'info'
    : (result.status === 'skipped' ? 'warning' : 'error');
  const detail = result.status === 'synced'
    ? `新增 ${result.created}，更新 ${result.updated}，待补全 ${result.maskedPending || 0}，总数 ${result.total}`
    : (result.message || result.reason || 'sync skipped');

  try {
    await db.insert(schema.events).values({
      type: 'token',
      title,
      message: `${result.accountName} @ ${result.siteName}: ${detail}`,
      level,
      relatedId: result.accountId,
      relatedType: 'account',
      createdAt: new Date().toISOString(),
    }).run();
  } catch {}
}

export async function refreshCoverageForAccounts(accountIds: number[]): Promise<CoverageRefreshResult> {
  const result = await refreshAccountCoverageBatch({
    accountIds,
    batchSize: SYNC_ALL_BATCH_SIZE,
    mapFailure: buildCoverageRefreshFailureItem,
  });

  result.refresh.forEach((item) => {
    if ((item as CoverageRefreshFailureItem).reason === 'coverage_refresh_failed') {
      const failed = item as CoverageRefreshFailureItem;
      console.warn(`[account-tokens] coverage refresh failed for account ${failed.accountId}: ${failed.errorMessage}`);
    }
  });
  if (result.rebuild && !result.rebuild.success) {
    console.warn(`[account-tokens] token route rebuild failed after coverage refresh: ${result.rebuild.error}`);
  }

  return {
    refresh: result.refresh as CoverageRefreshItem[],
    rebuild: result.rebuild as CoverageRefreshRebuildResult | null,
  };
}

function buildCoverageRefreshFailureItem(
  accountId: number,
  errorMessage: string,
): CoverageRefreshFailureItem {
  return {
    accountId,
    refreshed: false,
    status: 'failed',
    errorCode: 'coverage_refresh_failed',
    errorMessage,
    modelCount: 0,
    modelsPreview: [],
    reason: 'coverage_refresh_failed',
    tokenScanned: 0,
    discoveredByCredential: false,
    discoveredApiToken: false,
  };
}

/**
 * 全部账号的同步候选：站点必须启用，且不是 API Key 连接。
 * 账号自身状态不再作为排除条件——过期/禁用账号的令牌同样需要同步，
 * 只是把 active 账号排在前面，让健康账号先跑。
 */
async function listSyncAllAccountTokenRows(): Promise<AccountWithSiteRow[]> {
  const rows = await db.select().from(schema.accounts)
    .innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id))
    // 设计稿 D12：令牌同步只跑上游站点。
    .where(and(eq(schema.sites.status, 'active'), siteRoleCondition(SITE_ROLE_UPSTREAM)))
    .all();
  return rows
    .filter((row) => !isApiKeyConnection(row.accounts))
    .map((row, index) => ({ row, index }))
    .sort((left, right) => {
      const leftActive = left.row.accounts.status === 'active' ? 0 : 1;
      const rightActive = right.row.accounts.status === 'active' ? 0 : 1;
      return leftActive - rightActive || left.index - right.index;
    })
    .map(({ row }) => row);
}

async function runSyncAllAccountTokens(): Promise<AccountTokenSyncAllResult> {
  const rows = await listSyncAllAccountTokenRows();

  const results: SyncExecutionResult[] = [];
  for (let offset = 0; offset < rows.length; offset += SYNC_ALL_BATCH_SIZE) {
    const batch = rows.slice(offset, offset + SYNC_ALL_BATCH_SIZE);
    const batchResults = await Promise.all(
      batch.map(async (row) => {
        const result = await executeAccountTokenSync(row);
        appendTokenSyncEvent(result);
        return result;
      }),
    );
    results.push(...batchResults);
  }

  const coverageRefresh = await refreshCoverageForAccounts(
    results
      .filter((item) => item.status === 'synced')
      .map((item) => item.accountId),
  );

  const summary: TokenSyncSummary = {
    total: results.length,
    synced: results.filter((item) => item.status === 'synced').length,
    skipped: results.filter((item) => item.status === 'skipped').length,
    failed: results.filter((item) => item.status === 'failed').length,
    created: results.reduce((acc, item) => acc + item.created, 0),
    updated: results.reduce((acc, item) => acc + item.updated, 0),
  };

  return { summary, results, coverageRefresh };
}

let activeSyncAll: Promise<AccountTokenSyncAllResult> | null = null;
let lastSyncAllFinishedAt: number | null = null;

export function isAccountTokenSyncAllRunning(): boolean {
  return activeSyncAll !== null;
}

/** 上一轮全部账号同步的结束时间；定时任务用它做 TTL 门禁。 */
export function getAccountTokenSyncAllLastFinishedAt(): number | null {
  return lastSyncAllFinishedAt;
}

/**
 * 同步全部账号令牌：路由按钮、后台任务与定时任务共用同一把单飞锁，
 * 同一时刻只允许一轮，后来者直接加入正在跑的那一轮。
 */
export function executeSyncAllAccountTokens(): Promise<AccountTokenSyncAllResult> {
  if (activeSyncAll) return activeSyncAll;
  const run = runSyncAllAccountTokens().finally(() => {
    activeSyncAll = null;
    lastSyncAllFinishedAt = Date.now();
  });
  activeSyncAll = run;
  return run;
}

export async function waitForAccountTokenSyncAll(): Promise<void> {
  while (activeSyncAll) {
    await activeSyncAll.catch(() => undefined);
  }
}

/** 定时同步周期：复用分组刷新周期设置（分钟），最短 5 分钟。 */
export function resolveAccountTokenSyncIntervalMs(): number {
  return Math.max(5, Math.trunc(config.accountTokenGroupRefreshIntervalMinutes || 60)) * 60 * 1000;
}

export function resetAccountTokenSyncStateForTests(): void {
  activeSyncAll = null;
  lastSyncAllFinishedAt = null;
}

export const ACCOUNT_TOKEN_SYNC_BATCH_SIZE = SYNC_ALL_BATCH_SIZE;
