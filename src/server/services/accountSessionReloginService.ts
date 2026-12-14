import { and, eq } from 'drizzle-orm';
import { db, runtimeDbDialect, schema } from '../db/index.js';
import { exactTextMatch } from '../db/textComparison.js';
import { authSuccessPatch, blockedRecovery, isRecoverableRefreshRejection, recordAuthFailure, sameRecoveryOwner } from './authRecoveryService.js';
import {
  getAutoReloginConfig,
  guessPlatformUserIdFromUsername,
  mergeAccountExtraConfig,
  resolvePlatformUserId,
  resolveProxyUrlFromExtraConfig,
  toStoredManagedSession,
} from './accountExtraConfig.js';
import {
  decryptAccountPassword,
  encryptAccountPassword,
} from './accountCredentialService.js';
import {
  ensureDefaultTokenForAccount,
  syncTokensFromUpstream,
} from './accountTokenService.js';
import { carryActiveTokensToIdentityRevision } from './accountIdentityTransaction.js';
import { setAccountRuntimeHealth } from './accountHealthService.js';
import { getAdapter } from './platforms/index.js';
import { revokeOtherManagedSessions } from './managedSessionService.js';
import type { ApiTokenInfo } from './platforms/base.js';
import { withAccountProxyOverride } from './siteProxy.js';

type AccountRow = typeof schema.accounts.$inferSelect;
type SiteRow = typeof schema.sites.$inferSelect;

type PasswordReloginFailureReason =
  | 'account_not_found'
  | 'recovery_paused'
  | 'credentials_unavailable'
  | 'password_decrypt_failed'
  | 'platform_unsupported'
  | 'login_failed';

export type AccountPasswordReloginResult =
  | {
      success: true;
      accountId: number;
      username: string;
      accessToken: string;
      preferredApiToken: string | null;
      apiTokens: ApiTokenInfo[];
      extraConfig: string | null;
      account: AccountRow | null;
    }
  | {
      success: false;
      accountId: number;
      reason: PasswordReloginFailureReason;
      message: string;
      shieldBlocked?: boolean;
    };

const reloginInFlight = new Map<number, Promise<AccountPasswordReloginResult>>();

function normalizeLoginFailure(message?: string | null): {
  message: string;
  shieldBlocked: boolean;
} {
  const raw = String(message || '').trim();
  const lowered = raw.toLowerCase();
  const shieldBlocked = (
    (lowered.includes('unexpected token')
      && lowered.includes('not valid json')
      && (lowered.includes('<html') || lowered.includes('<script')))
    || lowered.includes('acw_sc__v2')
    || lowered.includes('var arg1')
    || lowered.includes('captcha')
    || lowered.includes('turnstile')
    || lowered.includes('验证码')
    || lowered.includes('challenge')
    || lowered.includes('cloudflare tunnel error')
  );

  if (shieldBlocked) {
    return {
      shieldBlocked: true,
      message: '站点登录被验证码或反爬验证拦截，请在目标站点手动登录后重新绑定 Session Token。',
    };
  }

  return {
    shieldBlocked: false,
    message: raw || '账号密码登录失败',
  };
}

async function loadAccountWithSite(accountId: number): Promise<{
  account: AccountRow;
  site: SiteRow;
} | null> {
  const row = await db
    .select()
    .from(schema.accounts)
    .innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id))
    .where(eq(schema.accounts.id, accountId))
    .get();
  if (!row) return null;
  return { account: row.accounts, site: row.sites };
}

async function invalidateRoutingCache(): Promise<void> {
  try {
    const { invalidateTokenRouterCache } = await import('./tokenRouter.js');
    invalidateTokenRouterCache();
  } catch {}
}

type PasswordReloginOrigin = 'automatic' | 'interactive';

async function executePasswordRelogin(input: {
  account: AccountRow;
  site: SiteRow;
  username: string;
  password: string;
  passwordCipher?: string | null;
  /**
   * Automatic recovery (stored password) vs. a user re-binding the password in
   * the UI. Only automatic recovery closes the sessions its login left behind.
   */
  origin?: PasswordReloginOrigin;
}): Promise<AccountPasswordReloginResult> {
  const { account, site } = input;
  const adapter = getAdapter(site.platform);
  if (!adapter) {
    return {
      success: false,
      accountId: account.id,
      reason: 'platform_unsupported',
      message: `平台不支持账号密码登录: ${site.platform}`,
    };
  }

  const failed = async (error: unknown, rawMessage?: string): Promise<AccountPasswordReloginResult> => {
    const normalized = normalizeLoginFailure(rawMessage);
    const state = input.origin === 'automatic' ? await recordAuthFailure(account, error) : null;
    return {
      success: false, accountId: account.id, reason: 'login_failed',
      message: state?.message ?? normalized.message,
      shieldBlocked: normalized.shieldBlocked || state?.reason === 'verification_required' || state?.reason === 'site_blocked',
    };
  };
  let loginResult: Awaited<ReturnType<typeof adapter.login>>;
  try {
    loginResult = await withAccountProxyOverride(
      resolveProxyUrlFromExtraConfig(account.extraConfig),
      () => adapter.login(site.url, input.username, input.password),
    );
  } catch (error) {
    return failed(error, error instanceof Error ? error.message : String(error || ''));
  }

  const accessToken = String(loginResult.accessToken || '').trim();
  if (!loginResult.success || !accessToken) {
    return failed(loginResult, loginResult.message);
  }

  // Keep the credential and the display name apart: the identifier we sent to
  // the login endpoint (an email for Sub2API) must survive as the stored
  // re-login credential, while `username` from the payload is only the
  // site-side display name shown in the UI.
  const loginIdentifier = String(loginResult.loginIdentifier || input.username).trim() || input.username;
  const siteDisplayName = String(loginResult.username || '').trim();
  const loginDisplayName = siteDisplayName || loginIdentifier;
  // Only a display name that differs from the identifier is a real site-side
  // name; an echoed email must not replace the stored account label.
  const hasSiteDisplayName = Boolean(siteDisplayName) && siteDisplayName !== loginIdentifier;
  const platformUserId = (
    loginResult.platformUserId
    || resolvePlatformUserId(account.extraConfig, loginDisplayName)
    || guessPlatformUserIdFromUsername(loginDisplayName)
  );
  const accountProxyUrl = resolveProxyUrlFromExtraConfig(account.extraConfig);
  let directApiToken: string | null = null;
  let apiTokens: ApiTokenInfo[] = [];

  try {
    directApiToken = await withAccountProxyOverride(
      accountProxyUrl,
      () => adapter.getApiToken(site.url, accessToken, platformUserId),
    );
  } catch {}
  try {
    const resolved = await withAccountProxyOverride(
      accountProxyUrl,
      () => adapter.getApiTokens(site.url, accessToken, platformUserId),
    );
    apiTokens = Array.isArray(resolved)
      ? resolved.filter((item) => typeof item?.key === 'string' && item.key.trim())
      : [];
  } catch {}

  const preferredApiToken = (
    apiTokens.find((item) => item.enabled !== false && item.key?.trim())?.key?.trim()
    || directApiToken?.trim()
    || null
  );
  const extraConfigPatch: Record<string, unknown> = {
    credentialMode: 'session',
    autoRelogin: {
      username: loginIdentifier,
      passwordCipher: input.passwordCipher || encryptAccountPassword(input.password),
      updatedAt: new Date().toISOString(),
    },
  };
  if (platformUserId) {
    extraConfigPatch.platformUserId = platformUserId;
  }
  if ((site.platform || '').toLowerCase() === 'sub2api') {
    extraConfigPatch.sub2apiAuth = loginResult.refreshToken
      ? {
          refreshToken: loginResult.refreshToken,
          ...(loginResult.tokenExpiresAt
            ? { tokenExpiresAt: Math.trunc(loginResult.tokenExpiresAt) }
            : {}),
        }
      : undefined;
  }
  // Persist the renewable dashboard session handed back by the login so the
  // next recovery can refresh instead of logging in with the password again.
  if (loginResult.session && (loginResult.session.refreshToken || loginResult.session.sessionId)) {
    extraConfigPatch.managedSession = toStoredManagedSession(loginResult.session);
  }

  const latestOwner = await db.select().from(schema.accounts).where(eq(schema.accounts.id, account.id)).get();
  const changed = { success: false, accountId: account.id, reason: 'login_failed', message: '账号已变更，请重新读取' } as const;
  const blockedNow = input.origin === 'automatic' && blockedRecovery(latestOwner?.extraConfig ?? null);
  const recoverableNow = isRecoverableRefreshRejection(latestOwner?.extraConfig ?? null);
  if (!latestOwner || !sameRecoveryOwner(account, latestOwner) || latestOwner.status !== account.status
    || (blockedNow && !recoverableNow)) return changed;
  const extraConfig = mergeAccountExtraConfig(latestOwner.extraConfig, {
    ...extraConfigPatch, ...authSuccessPatch(latestOwner.extraConfig),
  });
  // 新的密码登录签发了新凭据，语义等同一次凭据轮换：递增身份代次并搬运令牌，
  // 与 PUT /accounts/:id、rebind-session 的代次语义保持一致；旧代次的后台操作随即失效。
  const nextIdentityRevision = latestOwner.identityRevision + 1;
  const saved = await db.transaction(async (tx) => {
    const persisted = await tx.update(schema.accounts)
      .set({
        accessToken,
        username: hasSiteDisplayName ? loginDisplayName : latestOwner.username,
        ...(preferredApiToken ? { apiToken: preferredApiToken } : {}),
        identityRevision: nextIdentityRevision,
        status: latestOwner.status === 'disabled' ? 'disabled' : 'active',
        extraConfig,
        updatedAt: new Date().toISOString(),
      })
      .where(and(
        eq(schema.accounts.id, account.id), eq(schema.accounts.identityRevision, account.identityRevision),
        eq(schema.accounts.status, latestOwner.status),
        exactTextMatch(schema.accounts.accessToken, latestOwner.accessToken, runtimeDbDialect),
        exactTextMatch(schema.accounts.extraConfig, latestOwner.extraConfig, runtimeDbDialect),
      )).run();
    if (persisted.changes !== 1) return false;
    await carryActiveTokensToIdentityRevision(tx, account.id, latestOwner.identityRevision, nextIdentityRevision);
    return true;
  });
  if (!saved) return changed;

  // Automatic recovery only: this login left the previous dashboard sessions
  // open, and sites cap concurrent sessions, so close them before the next
  // renewal needs a slot. Best effort — a failed revoke never fails the login.
  if (input.origin === 'automatic') {
    await revokeOtherManagedSessions({ account, site, accessToken, adapter });
  }

  try {
    if (apiTokens.length > 0) {
      await syncTokensFromUpstream(account.id, apiTokens);
    } else if (preferredApiToken) {
      await ensureDefaultTokenForAccount(account.id, preferredApiToken, {
        name: 'default',
        source: 'password-relogin',
      });
    }
  } catch {}

  await invalidateRoutingCache();
  if (account.status !== 'disabled') {
    try {
      await setAccountRuntimeHealth(account.id, {
        state: 'healthy',
        reason: '账号密码自动重登录成功',
        source: 'password-relogin',
      });
    } catch {}
  }

  let latest: AccountRow | null = null;
  try {
    latest = await db
      .select()
      .from(schema.accounts)
      .where(eq(schema.accounts.id, account.id))
      .get() || null;
  } catch {}

  return {
    success: true,
    accountId: account.id,
    username: loginDisplayName,
    accessToken,
    preferredApiToken,
    apiTokens,
    extraConfig: latest?.extraConfig ?? extraConfig,
    account: latest ?? null,
  };
}

export async function reauthorizeAccountWithPassword(input: {
  accountId: number;
  username?: string | null;
  password?: string | null;
  origin?: PasswordReloginOrigin;
}): Promise<AccountPasswordReloginResult> {
  const loaded = await loadAccountWithSite(input.accountId);
  if (!loaded) {
    return {
      success: false,
      accountId: input.accountId,
      reason: 'account_not_found',
      message: '账号不存在',
    };
  }

  if (input.origin === 'automatic') {
    const paused = blockedRecovery(loaded.account.extraConfig);
    // A rejected refresh token may be replaced by a stored password; all
    // other manual states still require a human to rebind the account.
    const recoverableRefresh = isRecoverableRefreshRejection(loaded.account.extraConfig);
    if ((paused && !recoverableRefresh) || loaded.account.status === 'disabled' || loaded.site.status === 'disabled') {
      return {
        success: false, accountId: input.accountId, reason: 'recovery_paused',
        message: paused?.message ?? '该账号不允许自动密码登录，请使用官方续期或重新授权。',
        shieldBlocked: paused?.reason === 'verification_required' || paused?.reason === 'site_blocked',
      };
    }
  }
  const stored = getAutoReloginConfig(loaded.account.extraConfig);
  const explicitPassword = typeof input.password === 'string' ? input.password : '';
  const hasExplicitPassword = explicitPassword.length > 0;
  const username = String(
    input.username || stored?.username || loaded.account.username || '',
  ).trim();
  if (!username) {
    return {
      success: false,
      accountId: loaded.account.id,
      reason: 'credentials_unavailable',
      message: '缺少登录账号',
    };
  }

  if (!hasExplicitPassword && stored?.username && username !== stored.username) {
    return {
      success: false,
      accountId: loaded.account.id,
      reason: 'credentials_unavailable',
      message: '登录账号已变更，请重新输入密码',
    };
  }

  const password = hasExplicitPassword
    ? explicitPassword
    : (stored ? decryptAccountPassword(stored.passwordCipher) : null);
  if (!password && stored && input.origin === 'automatic') {
    await recordAuthFailure(loaded.account, 'password_decrypt_failed');
  }
  if (!password) {
    return {
      success: false,
      accountId: loaded.account.id,
      reason: stored ? 'password_decrypt_failed' : 'credentials_unavailable',
      message: stored
        ? '已保存密码无法解密，请重新输入密码并保存'
        : '没有可用的已保存密码，请输入账号密码',
    };
  }

  return executePasswordRelogin({
    ...loaded,
    username,
    password,
    passwordCipher: hasExplicitPassword ? null : stored?.passwordCipher,
    origin: input.origin ?? 'interactive',
  });
}

export async function autoReloginAccountWithStoredPasswordSingleflight(
  accountId: number,
): Promise<AccountPasswordReloginResult> {
  const existing = reloginInFlight.get(accountId);
  if (existing) return existing;

  const promise: Promise<AccountPasswordReloginResult> = reauthorizeAccountWithPassword({
    accountId,
    origin: 'automatic',
  })
    .catch((error): AccountPasswordReloginResult => ({
      success: false,
      accountId,
      reason: 'login_failed',
      message: `账号密码自动重登录失败: ${error instanceof Error ? error.message : String(error || 'unknown error')}`,
    }))
    .finally(() => {
      reloginInFlight.delete(accountId);
    });
  reloginInFlight.set(accountId, promise);
  return promise;
}

export function __resetAccountPasswordReloginSingleflightForTests(): void {
  reloginInFlight.clear();
}
