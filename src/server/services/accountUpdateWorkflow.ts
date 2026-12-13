import { and, eq } from 'drizzle-orm';
import { db, runtimeDbDialect, schema } from '../db/index.js';
import { exactTextMatch } from '../db/textComparison.js';
import { parseRecordOrEmpty } from '../shared/values.js';
import {
  getPlatformUserIdFromExtraConfig,
  getProxyUrlFromExtraConfig,
  getUseSystemProxyFromExtraConfig,
  isApiKeyConnection,
} from './accountExtraConfig.js';
import { AccountUpdateConflictError, carryActiveTokensToIdentityRevision } from './accountIdentityTransaction.js';
import { invalidateSiteCaches } from './siteConfigurationService.js';
import { getOauthInfoFromAccount } from './oauth/oauthAccount.js';
import {
  convergeAccountMutation,
  rebuildRoutesBestEffort,
} from './accountMutationWorkflow.js';

type AccountUpdateWorkflowInput = {
  accountId: number;
  expectedIdentityRevision?: number;
  expectedAccount?: typeof schema.accounts.$inferSelect;
  expectedSite?: typeof schema.sites.$inferSelect;
  verifiedPlatformUserId?: number;
  updates: Partial<typeof schema.accounts.$inferInsert>;
  preferredApiToken?: string | null;
  refreshModels: boolean;
  preserveExpiredStatus?: boolean;
  allowInactiveModelRefresh?: boolean;
  reactivateAfterSuccessfulModelRefresh?: boolean;
  continueOnError?: boolean;
  /** 密码登录成功后，同站点内的凭证模式切换已由上游登录认证，允许直接落库。 */
  allowCredentialModeTransition?: boolean;
};

export { AccountUpdateConflictError };

function credentialMetadata(extraConfig: string | null) {
  const value = parseRecordOrEmpty(extraConfig);
  return JSON.stringify([value.sub2apiAuth, value.autoRelogin, value.oauth]);
}

type AccountUpdateImpactSource = {
  status?: string | null;
  accessToken?: string | null;
  apiToken?: string | null;
  extraConfig?: string | null;
};

export type AccountUpdateImpact = {
  credentialsChanged: boolean;
  statusChanged: boolean;
  proxyChanged: boolean;
  finalStatus: string;
};

/**
 * 本次更新对路由/凭据的影响面。唯一的判定点：持久化用它决定身份代次是否递增，
 * 工作流用它决定是否需要重建路由。
 */
export function resolveAccountUpdateImpact(
  source: AccountUpdateImpactSource,
  updates: Partial<typeof schema.accounts.$inferInsert>,
  options: { preserveExpiredStatus?: boolean } = {},
): AccountUpdateImpact {
  const next = { ...source, ...updates } as AccountUpdateImpactSource;
  const credentialsChanged = next.accessToken !== source.accessToken || next.apiToken !== source.apiToken
    || credentialMetadata(next.extraConfig ?? null) !== credentialMetadata(source.extraConfig ?? null);
  const finalStatus = options.preserveExpiredStatus
    ? 'expired'
    : next.status || source.status || 'active';
  return {
    credentialsChanged,
    statusChanged: finalStatus !== (source.status || 'active'),
    proxyChanged: getProxyUrlFromExtraConfig(next.extraConfig) !== getProxyUrlFromExtraConfig(source.extraConfig)
      || getUseSystemProxyFromExtraConfig(next.extraConfig) !== getUseSystemProxyFromExtraConfig(source.extraConfig),
    finalStatus,
  };
}

export async function persistAccountUpdates(input: AccountUpdateWorkflowInput) {
  const source: typeof schema.accounts.$inferSelect | undefined = input.expectedAccount ?? await db.select().from(schema.accounts).where(eq(schema.accounts.id, input.accountId)).get();
  if (!source || (input.expectedIdentityRevision !== undefined && source.identityRevision !== input.expectedIdentityRevision)) {
    throw new AccountUpdateConflictError('连接身份已变更，请重新读取');
  }
  const next = { ...source, ...input.updates };
  const sourceOauth = getOauthInfoFromAccount(source);
  const nextOauth = getOauthInfoFromAccount(next);
  const credentialModeChanged = isApiKeyConnection(next) !== isApiKeyConnection(source);
  if (next.siteId !== source.siteId || (credentialModeChanged && !input.allowCredentialModeTransition)
    || next.oauthProvider !== source.oauthProvider || next.oauthAccountKey !== source.oauthAccountKey || next.oauthProjectId !== source.oauthProjectId
    || sourceOauth?.provider !== nextOauth?.provider || sourceOauth?.accountKey !== nextOauth?.accountKey || sourceOauth?.projectId !== nextOauth?.projectId
    || (getPlatformUserIdFromExtraConfig(next.extraConfig) !== getPlatformUserIdFromExtraConfig(source.extraConfig)
      && !(getPlatformUserIdFromExtraConfig(source.extraConfig) === undefined && getPlatformUserIdFromExtraConfig(next.extraConfig) === input.verifiedPlatformUserId))) {
    throw new AccountUpdateConflictError('连接身份变更需要重新验证，请使用身份变更操作');
  }
  const { credentialsChanged } = resolveAccountUpdateImpact(source, input.updates, {
    preserveExpiredStatus: input.preserveExpiredStatus,
  });
  const identityRevision = source.identityRevision + Number(credentialsChanged);
  const persistedUpdates: Partial<typeof schema.accounts.$inferInsert> = {
    ...input.updates,
    identityRevision,
    // 保留 expired 只覆盖「客户端未显式指定状态」的更新，显式 active/disabled 永远优先。
    ...(input.preserveExpiredStatus && input.updates.status === undefined ? { status: 'expired' } : {}),
    updatedAt: new Date().toISOString(),
  };

  await db.transaction(async (tx) => {
    if (input.expectedSite) {
      const site = input.expectedSite;
      const locked = await tx.update(schema.sites).set({ updatedAt: new Date().toISOString() })
        .where(and(eq(schema.sites.id, site.id), exactTextMatch(schema.sites.url, site.url, runtimeDbDialect), eq(schema.sites.platform, site.platform), eq(schema.sites.status, site.status))).run();
      if (locked.changes !== 1) throw new AccountUpdateConflictError('验证期间目标站点已变更，请重新读取并验证');
    }
    const persisted = await tx.update(schema.accounts)
      .set(persistedUpdates)
      .where(and(
        eq(schema.accounts.id, input.accountId), eq(schema.accounts.identityRevision, source.identityRevision),
        exactTextMatch(schema.accounts.status, source.status, runtimeDbDialect),
        exactTextMatch(schema.accounts.accessToken, source.accessToken, runtimeDbDialect),
        exactTextMatch(schema.accounts.apiToken, source.apiToken, runtimeDbDialect),
        exactTextMatch(schema.accounts.extraConfig, source.extraConfig, runtimeDbDialect),
        exactTextMatch(schema.accounts.updatedAt, source.updatedAt, runtimeDbDialect),
      ))
      .run();
    if (persisted.changes !== 1) throw new AccountUpdateConflictError('连接身份或配置已变更，请重新读取');
    if (credentialsChanged) {
      // 同一身份的凭据轮换保留令牌策略、默认关系及通道，但旧代次后台操作不能再提交。
      await carryActiveTokensToIdentityRevision(tx, source.id, source.identityRevision, identityRevision);
      if (isApiKeyConnection(source) && next.apiToken && source.apiToken && next.apiToken !== source.apiToken) {
        await tx.update(schema.accountTokens).set({ token: next.apiToken, updatedAt: new Date().toISOString() })
          .where(and(eq(schema.accountTokens.accountId, source.id), eq(schema.accountTokens.accountIdentityRevision, identityRevision), eq(schema.accountTokens.identityStatus, 'active'), exactTextMatch(schema.accountTokens.token, source.apiToken, runtimeDbDialect))).run();
      }
    }
  });
  if (credentialsChanged) invalidateSiteCaches();
  return identityRevision;
}

export async function applyAccountUpdateWorkflow(input: AccountUpdateWorkflowInput) {
  const source: typeof schema.accounts.$inferSelect | undefined = input.expectedAccount
    ?? await db.select().from(schema.accounts).where(eq(schema.accounts.id, input.accountId)).get();
  if (!source) throw new AccountUpdateConflictError('连接身份已变更，请重新读取');
  const impact = resolveAccountUpdateImpact(source, input.updates, {
    preserveExpiredStatus: input.preserveExpiredStatus,
  });
  const identityRevision = await persistAccountUpdates({ ...input, expectedAccount: source });

  const convergence = await convergeAccountMutation({
    accountId: input.accountId,
    expectedIdentityRevision: identityRevision,
    preferredApiToken: input.preferredApiToken,
    defaultTokenSource: 'manual',
    refreshModels: input.refreshModels,
    allowInactiveModelRefresh: input.allowInactiveModelRefresh,
    rebuildRoutes: false,
    continueOnError: input.continueOnError,
  });

  if (
    input.reactivateAfterSuccessfulModelRefresh
    && convergence.modelRefreshResult?.status === 'success'
  ) {
    await db.update(schema.accounts)
      .set({
        status: 'active',
        updatedAt: new Date().toISOString(),
      })
      .where(and(eq(schema.accounts.id, input.accountId), eq(schema.accounts.identityRevision, identityRevision), eq(schema.accounts.status, 'expired')))
      .run();
  }

  const account: typeof schema.accounts.$inferSelect | undefined = await db.select()
    .from(schema.accounts)
    .where(and(eq(schema.accounts.id, input.accountId), eq(schema.accounts.identityRevision, identityRevision)))
    .get();

  if (!account) throw new AccountUpdateConflictError('本次更新已提交，但连接身份随后再次变更，请重新读取');

  // 只有真正改变了路由可见面的更新才重建：凭据、状态或代理变化，且更新前或更新后
  // 至少有一侧是 active（停用 active 连接必须让它的通道下线；停用态内的改动无需重建）。
  const finalStatus = account.status || impact.finalStatus;
  const previousStatusActive = (source.status || 'active') === 'active';
  const routeVisibleChange = impact.credentialsChanged || impact.statusChanged || impact.proxyChanged;
  const shouldRebuildRoutes = routeVisibleChange && (finalStatus === 'active' || previousStatusActive);
  if (shouldRebuildRoutes) {
    await rebuildRoutesBestEffort();
  }

  return {
    account,
    convergence,
  };
}
