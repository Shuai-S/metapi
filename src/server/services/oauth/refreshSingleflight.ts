import { eq } from 'drizzle-orm';
import { db, schema } from '../../db/index.js';
import { mergeAccountExtraConfig } from '../accountExtraConfig.js';
import { ResourceIdentityError } from '../accountIdentityError.js';
import { withAccountIdentityTransaction } from '../accountIdentityTransaction.js';
import { buildOauthInfoFromAccount, buildStoredOauthStateFromAccount, getOauthInfoFromAccount } from './oauthAccount.js';
import { getOAuthProviderDefinition } from './providers.js';
import { resolveOauthAccountProxyUrl } from './requestProxy.js';

export async function refreshOauthAccessToken(accountId: number, expectedIdentityRevision?: number) {
  const account = await db.select().from(schema.accounts)
    .where(eq(schema.accounts.id, accountId))
    .get();
  if (!account) {
    throw new Error('oauth account not found');
  }
  if (expectedIdentityRevision !== undefined && account.identityRevision !== expectedIdentityRevision) throw new ResourceIdentityError(409, 'OAuth 连接身份已变更，取消旧请求刷新');
  const oauth = getOauthInfoFromAccount(account);
  if (!oauth?.refreshToken) {
    throw new Error('oauth refresh token missing');
  }
  const definition = getOAuthProviderDefinition(oauth.provider);
  if (!definition) {
    throw new Error(`unsupported oauth provider: ${oauth.provider}`);
  }

  const refreshed = await definition.refreshAccessToken({
    refreshToken: oauth.refreshToken,
    oauth: {
      projectId: oauth.projectId,
      providerData: oauth.providerData,
    },
    proxyUrl: await resolveOauthAccountProxyUrl({
      siteId: account.siteId,
      extraConfig: account.extraConfig,
    }),
  });
  return withAccountIdentityTransaction(accountId, account.identityRevision, async (database, latest) => {
    const current = getOauthInfoFromAccount(latest);
    if (!current || latest.accessToken !== account.accessToken || current.refreshToken !== oauth.refreshToken) {
      throw new ResourceIdentityError(409, '刷新期间 OAuth 凭据已变更');
    }
    const nextOauth = buildOauthInfoFromAccount(latest, {
      provider: current.provider,
      accountId: refreshed.accountId || current.accountId,
      accountKey: refreshed.accountKey || current.accountKey || refreshed.accountId || current.accountId,
      email: refreshed.email || current.email,
      planType: refreshed.planType || current.planType,
      projectId: refreshed.projectId || current.projectId,
      refreshToken: refreshed.refreshToken || current.refreshToken,
      tokenExpiresAt: refreshed.tokenExpiresAt || current.tokenExpiresAt,
      idToken: refreshed.idToken || current.idToken,
      providerData: {
        ...current.providerData,
        ...refreshed.providerData,
      },
    });
    const extraConfig = mergeAccountExtraConfig(latest.extraConfig, {
      credentialMode: 'session',
      oauth: buildStoredOauthStateFromAccount(latest, nextOauth),
    });
    await database.update(schema.accounts).set({
      accessToken: refreshed.accessToken,
      oauthProvider: current.provider,
      oauthAccountKey: nextOauth.accountKey || nextOauth.accountId || null,
      oauthProjectId: nextOauth.projectId || null,
      extraConfig,
      status: latest.status === 'disabled' ? 'disabled' : 'active',
      updatedAt: new Date().toISOString(),
    }).where(eq(schema.accounts.id, accountId)).run();
    return {
      accountId,
      identityRevision: latest.identityRevision,
      accessToken: refreshed.accessToken,
      accountKey: nextOauth.accountKey || nextOauth.accountId,
      extraConfig,
    };
  });
}

const refreshInFlight = new Map<string, Promise<Awaited<ReturnType<typeof refreshOauthAccessToken>>>>();

export async function refreshOauthAccessTokenSingleflight(accountId: number, expectedIdentityRevision?: number) {
  const account = await db.select({ identityRevision: schema.accounts.identityRevision }).from(schema.accounts).where(eq(schema.accounts.id, accountId)).get();
  if (!account) throw new Error('oauth account not found');
  if (expectedIdentityRevision !== undefined && account.identityRevision !== expectedIdentityRevision) throw new Error('OAuth 连接身份已变更，取消旧请求刷新');
  const key = `${accountId}:${account.identityRevision}`;
  const existing = refreshInFlight.get(key);
  if (existing) {
    return existing;
  }

  const promise = refreshOauthAccessToken(accountId, account.identityRevision).finally(() => {
    refreshInFlight.delete(key);
  });
  refreshInFlight.set(key, promise);
  return promise;
}
