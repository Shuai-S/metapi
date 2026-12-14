import { eq } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { errorMessage } from '../shared/errors.js';
import { refreshBalance } from './balanceService.js';
import { rebindAccountTokensForAccount } from './accountTokenGroupCatalogService.js';
import {
  ensureDefaultTokenForAccount,
  syncTokensFromUpstream,
} from './accountTokenService.js';
import {
  refreshModelsForAccount,
  type ModelRefreshResult,
} from './modelService.js';
import * as routeRefreshWorkflow from './routeRefreshWorkflow.js';

type UpstreamTokenLike = {
  name?: string | null;
  key?: string | null;
  enabled?: boolean | null;
  tokenGroup?: string | null;
  tokenGroupName?: string | null;
  tokenGroupRateMultiplier?: number | null;
};

export type CoverageBatchRebuildResult =
  | { success: true; result: Awaited<ReturnType<typeof routeRefreshWorkflow.rebuildRoutesOnly>> }
  | { success: false; error: string };

export async function rebuildRoutesBestEffort(): Promise<boolean> {
  return routeRefreshWorkflow.rebuildRoutesBestEffort();
}

const batchActions = ['enable', 'disable', 'delete', 'refreshBalance'] as const;
type AccountBatchAction = (typeof batchActions)[number];

export function isAccountBatchAction(action: string): action is AccountBatchAction {
  return batchActions.some((item) => item === action);
}

async function deleteAccountRow(id: number) {
  await db.delete(schema.accounts).where(eq(schema.accounts.id, id)).run();
}

export async function deleteAccount(id: number) {
  // 单删保持幂等。删除已提交，重建失败不改变删除结果。
  await deleteAccountRow(id);
  await rebuildRoutesBestEffort();
}

export async function batchUpdateAccounts(ids: number[], action: AccountBatchAction) {
  const successIds: number[] = [];
  const failedItems: Array<{ id: number; message: string }> = [];

  for (const id of ids) {
    try {
      if (action === 'refreshBalance') {
        if (!await refreshBalance(id)) {
          failedItems.push({ id, message: 'Account not found or balance refresh unsupported' });
          continue;
        }
      } else {
        const existing = await db.select({ id: schema.accounts.id }).from(schema.accounts)
          .where(eq(schema.accounts.id, id)).get();
        if (!existing) {
          failedItems.push({ id, message: 'Account not found' });
          continue;
        }
        if (action === 'delete') {
          await deleteAccountRow(id);
        } else {
          await db.update(schema.accounts)
            .set({ status: action === 'enable' ? 'active' : 'disabled', updatedAt: new Date().toISOString() })
            .where(eq(schema.accounts.id, id)).run();
        }
      }
      successIds.push(id);
    } catch (error) {
      failedItems.push({ id, message: errorMessage(error, 'Batch operation failed') });
    }
  }

  if (action === 'delete' && successIds.length > 0) await rebuildRoutesBestEffort();
  return { successIds, failedItems };
}

export async function convergeAccountMutation(input: {
  accountId: number;
  expectedIdentityRevision?: number;
  newTokenOptions?: { modelAllowlist: string | null; enabled: boolean };
  preferredApiToken?: string | null;
  defaultTokenSource?: string;
  ensurePreferredTokenBeforeSync?: boolean;
  upstreamTokens?: UpstreamTokenLike[];
  refreshBalance?: boolean;
  refreshModels?: boolean;
  allowInactiveModelRefresh?: boolean;
  rebuildRoutes?: boolean;
  continueOnError?: boolean;
}): Promise<{
  defaultTokenId: number | null;
  tokenSync: Awaited<ReturnType<typeof syncTokensFromUpstream>> | null;
  refreshedBalance: boolean;
  refreshedModels: boolean;
  rebuiltRoutes: boolean;
  balanceResult: Awaited<ReturnType<typeof refreshBalance>> | null;
  modelRefreshResult: ModelRefreshResult | null;
  rebuildResult: Awaited<ReturnType<typeof routeRefreshWorkflow.rebuildRoutesOnly>> | null;
}> {
  const result = {
    defaultTokenId: null as number | null,
    tokenSync: null as Awaited<ReturnType<typeof syncTokensFromUpstream>> | null,
    refreshedBalance: false,
    refreshedModels: false,
    rebuiltRoutes: false,
    balanceResult: null as Awaited<ReturnType<typeof refreshBalance>> | null,
    modelRefreshResult: null as ModelRefreshResult | null,
    rebuildResult: null as Awaited<ReturnType<typeof routeRefreshWorkflow.rebuildRoutesOnly>> | null,
  };

  const { preferredApiToken, upstreamTokens, expectedIdentityRevision } = input;
  const defaultTokenOptions = { name: 'default', source: input.defaultTokenSource || 'manual', expectedIdentityRevision };
  const runStep = async <T>(step: string, fn: () => Promise<T>): Promise<T | null> => {
    if (!input.continueOnError) return fn();
    try {
      return await fn();
    } catch (error) {
      console.warn(`[AccountMutation] 账号 #${input.accountId} 的 ${step} 失败`, error instanceof Error ? error.name : typeof error);
      return null;
    }
  };

  if (input.ensurePreferredTokenBeforeSync && preferredApiToken?.trim()) {
    const defaultTokenId = await runStep('ensureDefaultTokenForAccount', () => ensureDefaultTokenForAccount(
      input.accountId,
      preferredApiToken,
      defaultTokenOptions,
    ));
    if (defaultTokenId != null) {
      result.defaultTokenId = defaultTokenId;
    }
  }

  if (upstreamTokens?.length) {
    const tokenSync = await runStep('syncTokensFromUpstream', () => {
      if (expectedIdentityRevision === undefined && !input.newTokenOptions) {
        return syncTokensFromUpstream(input.accountId, upstreamTokens);
      }
      return syncTokensFromUpstream(input.accountId, upstreamTokens, expectedIdentityRevision, input.newTokenOptions);
    });
    if (tokenSync) {
      result.tokenSync = tokenSync;
      result.defaultTokenId = tokenSync.defaultTokenId ?? result.defaultTokenId;
    }
    if (!input.ensurePreferredTokenBeforeSync && preferredApiToken?.trim()) {
      const defaultTokenId = await runStep('ensureDefaultTokenForAccount', () => ensureDefaultTokenForAccount(
        input.accountId,
        preferredApiToken,
        defaultTokenOptions,
      ));
      if (defaultTokenId != null) {
        result.defaultTokenId = defaultTokenId;
      }
    }
  } else if (!input.ensurePreferredTokenBeforeSync && preferredApiToken?.trim()) {
    const defaultTokenId = await runStep('ensureDefaultTokenForAccount', () => ensureDefaultTokenForAccount(
      input.accountId,
      preferredApiToken,
      defaultTokenOptions,
    ));
    if (defaultTokenId != null) {
      result.defaultTokenId = defaultTokenId;
    }
  }

  if (input.refreshBalance) {
    const balanceResult = await runStep('refreshBalance', () => expectedIdentityRevision === undefined
      ? refreshBalance(input.accountId)
      : refreshBalance(input.accountId, expectedIdentityRevision));
    if (balanceResult) {
      result.balanceResult = balanceResult;
      result.refreshedBalance = true;
    }
  }

  if (input.refreshModels) {
    const modelRefreshResult = await runStep('refreshModelsForAccount', () => (
      input.allowInactiveModelRefresh || expectedIdentityRevision !== undefined
        ? refreshModelsForAccount(input.accountId, { allowInactive: input.allowInactiveModelRefresh, expectedIdentityRevision })
        : refreshModelsForAccount(input.accountId)
    ));
    if (modelRefreshResult) {
      result.modelRefreshResult = modelRefreshResult;
      result.refreshedModels = modelRefreshResult.refreshed === true;
    }
  }

  if (input.rebuildRoutes) {
    const rebuildResult = await runStep('rebuildRoutesOnly', () => routeRefreshWorkflow.rebuildRoutesOnly());
    if (rebuildResult) {
      result.rebuildResult = rebuildResult;
      result.rebuiltRoutes = true;
    }
  }

  // 令牌行/分组原文一变，绑定派生列就重算一次；失败不影响主流程（下次同步或目录刷新会再修）。
  await runStep('rebindAccountTokensForAccount', () => rebindAccountTokensForAccount(input.accountId));

  return result;
}

export async function refreshAccountCoverageBatch<TFailure>(input: {
  accountIds: number[];
  batchSize: number;
  mapFailure: (accountId: number, errorMessage: string) => TFailure;
}): Promise<{
  refresh: Array<ModelRefreshResult | TFailure>;
  rebuild: CoverageBatchRebuildResult | null;
}> {
  if (!Number.isInteger(input.batchSize) || input.batchSize <= 0) {
    throw new Error('batchSize must be a positive integer');
  }

  const batchSize = input.batchSize;
  const uniqueAccountIds = Array.from(new Set(
    input.accountIds.filter((id) => Number.isFinite(id) && id > 0),
  ));

  if (uniqueAccountIds.length === 0) {
    return { refresh: [], rebuild: null };
  }

  const refresh: Array<ModelRefreshResult | TFailure> = [];
  for (let offset = 0; offset < uniqueAccountIds.length; offset += batchSize) {
    const batch = uniqueAccountIds.slice(offset, offset + batchSize);
    const settled = await Promise.allSettled(
      batch.map(async (accountId) => refreshModelsForAccount(accountId)),
    );
    settled.forEach((entry, index) => {
      if (entry.status === 'fulfilled') {
        refresh.push(entry.value);
        return;
      }

      refresh.push(input.mapFailure(batch[index], errorMessage(entry.reason || 'coverage refresh failed')));
    });
  }

  try {
    return {
      refresh,
      rebuild: {
        success: true,
        result: await routeRefreshWorkflow.rebuildRoutesOnly(),
      },
    };
  } catch (error) {
    return {
      refresh,
      rebuild: {
        success: false,
        error: errorMessage(error || 'route rebuild failed'),
      },
    };
  }
}
