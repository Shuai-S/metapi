import { authSuccessPatch } from '../../services/authRecoveryService.js';
import { parseBatchIds } from "../../shared/numbers.js";
import { withTimeout } from "../../shared/async.js";
import { isNonEmptyString, parseQueryFlag } from "../../shared/values.js";
import { parseAccountIdentityChange, parseIdentityCoverageRefresh } from '../../contracts/resourceIdentityPayloads.js';
import { changeAccountIdentity, refreshAccountIdentityCoverage, ResourceIdentityError } from '../../services/accountIdentityService.js';
import { projectManagementAccount } from '../../services/managementResourceProjection.js';
import { FastifyInstance } from "fastify";
import { db, schema, runtimeDbDialect } from "../../db/index.js";
import { and, eq } from "drizzle-orm";
import { refreshBalance } from "../../services/balanceService.js";
import { getAdapter } from "../../services/platforms/index.js";
import {
  convergeAccountMutation,
  rebuildRoutesBestEffort,
} from "../../services/accountMutationWorkflow.js";
import {
  resolveAccountCredentialMode,
  getAutoReloginConfig,
  getPlatformUserIdFromExtraConfig,
  getSub2ApiAuthFromExtraConfig,
  guessPlatformUserIdFromUsername,
  mergeAccountExtraConfig,
  normalizeCredentialMode as normalizeCredentialModeInput,
  type AccountCredentialMode,
} from "../../services/accountExtraConfig.js";
import { encryptAccountPassword } from "../../services/accountCredentialService.js";
import { reauthorizeAccountWithPassword } from "../../services/accountSessionReloginService.js";
import { AccountLoginError, loginAndPersistAccount } from "../../services/accountLoginWorkflow.js";
import { AccountUpdateConflictError, applyAccountUpdateWorkflow } from "../../services/accountUpdateWorkflow.js";
import { updateAccountSessionCredentials } from "../../services/accountCredentialUpdateService.js";
import { startBackgroundTask } from "../../services/backgroundTaskService.js";
import {
  buildRuntimeHealthForAccount,
  setAccountRuntimeHealth,
  type RuntimeHealthState,
} from "../../services/accountHealthService.js";
import { appendSessionTokenRebindHint } from "../../services/alertRules.js";
import {
  parseSiteProxyUrlInput,
  withAccountProxyOverride,
  withSiteRecordProxyRequestInit,
} from "../../services/siteProxy.js";
import { createRateLimitGuard } from "../../middleware/requestRateLimit.js";
import {
  getAccountsPage,
  getAccountsSnapshot,
  buildCapabilitiesForAccount,
  buildCapabilitiesFromCredentialMode,
  resolveStoredCredentialMode,
} from "../../services/accountsOverviewService.js";
import {
  type AccountCreatePayload,
  parseAccountBatchPayload,
  parseAccountCreatePayload,
  parseAccountHealthRefreshPayload,
  parseAccountLoginPayload,
  parseAccountManualModelsPayload,
  parseAccountRebindPasswordPayload,
  parseAccountRebindSessionPayload,
  parseAccountUpdatePayload,
  parseAccountVerifyTokenPayload,
} from "../../contracts/accountsRoutePayloads.js";
import {
  requireSiteApiBaseUrl,
} from "../../services/siteApiEndpointService.js";
import {
  diagnoseAccountVerificationFailure,
  type AccountVerificationFailureReason,
} from "../../services/accountVerificationDiagnostics.js";
import {
  buildBatchApiKeyConnectionName,
  parseBatchApiKeys,
} from "../../services/shared/apiKeyBatchCore.js";
import {
  ACCOUNT_VERIFY_TIMEOUT_MS,
  buildAccountVerifyTimeoutMessage,
  createManualAccount,
  getModelsWithSiteApiEndpointPool,
} from "../../services/manualAccountCreationService.js";
import {
  AccountManualModelServiceError,
  removeManualModelsFromAccount,
} from "../../services/accountManualModelService.js";

type AccountWithSiteRow = {
  accounts: typeof schema.accounts.$inferSelect;
  sites: typeof schema.sites.$inferSelect;
};

function managementAccountMutationResult(account: typeof schema.accounts.$inferSelect | undefined): { success: true; id: number; identityRevision: number } {
  if (!account) throw new AccountUpdateConflictError('连接已变更或删除，请重新读取');
  return { success: true, id: account.id, identityRevision: account.identityRevision };
}

type AccountHealthRefreshResult = {
  accountId: number;
  username: string | null;
  siteName: string;
  status: "success" | "failed" | "skipped";
  state: RuntimeHealthState;
  message: string;
};

const limitAccountLogin = createRateLimitGuard({
  bucket: "accounts-login",
  max: 5,
  windowMs: 60_000,
});

const limitAccountVerifyToken = createRateLimitGuard({
  bucket: "accounts-verify-token",
  max: 5,
  windowMs: 60_000,
});

function resolveRequestedCredentialMode(input: unknown): AccountCredentialMode {
  return normalizeCredentialModeInput(input) || "auto";
}

function normalizePinnedFlag(input: unknown): boolean | null {
  if (input === undefined || input === null) return null;
  if (typeof input === "boolean") return input;
  if (typeof input === "number") return input !== 0;
  if (typeof input === "string") {
    const normalized = input.trim().toLowerCase();
    if (normalized === "true" || normalized === "1") return true;
    if (normalized === "false" || normalized === "0") return false;
  }
  return null;
}

function resolveRequestedCreateTokens(
  body: AccountCreatePayload,
  credentialMode: AccountCredentialMode,
): string[] {
  if (credentialMode !== "apikey") {
    const single = String(body.accessToken || "").trim();
    return single ? [single] : [];
  }

  const batchTokens = parseBatchApiKeys(body.accessTokens);
  if (batchTokens.length > 0) return batchTokens;
  return parseBatchApiKeys(body.accessToken);
}

function normalizeSortOrder(input: unknown): number | null {
  if (input === undefined || input === null || input === "") return null;
  const parsed = Number.parseInt(String(input), 10);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(0, parsed);
}

function normalizeManagedRefreshToken(input: unknown): string | undefined {
  if (typeof input !== "string") return undefined;
  const trimmed = input.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeManagedTokenExpiresAt(input: unknown): number | undefined {
  if (typeof input === "number" && Number.isFinite(input) && input > 0)
    return Math.trunc(input);
  if (typeof input === "string") {
    const parsed = Number.parseInt(input.trim(), 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

function normalizeOptionalRemark(input: unknown): {
  present: boolean;
  remark: string | null;
} {
  if (input === undefined) {
    return { present: false, remark: null };
  }
  if (input === null) {
    return { present: true, remark: null };
  }
  const trimmed = String(input).trim();
  return { present: true, remark: trimmed || null };
}

type LoginFailureInfo = {
  message: string;
  shieldBlocked: boolean;
};

function normalizeLoginFailure(
  message: string | null | undefined,
): LoginFailureInfo {
  const raw = (message || "").trim();
  const lowered = raw.toLowerCase();
  const looksLikeHtmlJsonParseError =
    lowered.includes("unexpected token") &&
    lowered.includes("not valid json") &&
    (lowered.includes("<html") || lowered.includes("<script"));
  const looksLikeShieldChallenge =
    lowered.includes("acw_sc__v2") ||
    lowered.includes("var arg1") ||
    lowered.includes("captcha") ||
    lowered.includes("challenge") ||
    lowered.includes("cloudflare tunnel error");

  if (looksLikeHtmlJsonParseError || looksLikeShieldChallenge) {
    return {
      shieldBlocked: true,
      message:
        "This site is shielded by anti-bot challenge. Account/password login is blocked. Create an API key on the target site and import that key.",
    };
  }

  return {
    shieldBlocked: false,
    message: raw || "login failed",
  };
}

const ACCOUNT_HEALTH_REFRESH_TIMEOUT_MS = 10_000;

function summarizeAccountHealthRefresh(results: AccountHealthRefreshResult[]) {
  return {
    total: results.length,
    healthy: results.filter((item) => item.state === "healthy").length,
    unhealthy: results.filter((item) => item.state === "unhealthy").length,
    degraded: results.filter((item) => item.state === "degraded").length,
    disabled: results.filter((item) => item.state === "disabled").length,
    unknown: results.filter((item) => item.state === "unknown").length,
    success: results.filter((item) => item.status === "success").length,
    failed: results.filter((item) => item.status === "failed").length,
    skipped: results.filter((item) => item.status === "skipped").length,
  };
}

function isVerificationTimeoutError(error: unknown): boolean {
  const name =
    typeof error === "object" && error && "name" in error
      ? String((error as { name?: unknown }).name || "")
      : "";
  const message =
    typeof error === "object" && error && "message" in error
      ? String((error as { message?: unknown }).message || "")
      : String(error || "");
  const lowered = `${name} ${message}`.toLowerCase();
  return (
    lowered.includes("timeout") ||
    lowered.includes("timed out") ||
    lowered.includes("abort")
  );
}

async function refreshRuntimeHealthForRow(
  row: AccountWithSiteRow,
): Promise<AccountHealthRefreshResult> {
  const accountId = row.accounts.id;
  const username = row.accounts.username;
  const siteName = row.sites.name;
  const capabilities = buildCapabilitiesForAccount(row.accounts, row.sites.platform);

  if (
    (row.accounts.status || "active") === "disabled" ||
    (row.sites.status || "active") === "disabled"
  ) {
    setAccountRuntimeHealth(accountId, {
      expectedIdentityRevision: row.accounts.identityRevision,
      state: "disabled",
      reason: "账号或站点已禁用",
      source: "health-refresh",
    });
    return {
      accountId,
      username,
      siteName,
      status: "skipped",
      state: "disabled",
      message: "账号或站点已禁用",
    };
  }

  if (capabilities.proxyOnly) {
    return {
      accountId,
      username,
      siteName,
      status: "skipped",
      state: "unknown",
      message: "仅代理账号不支持会话健康检查",
    };
  }

  try {
    await withTimeout(
      () => refreshBalance(accountId),
      ACCOUNT_HEALTH_REFRESH_TIMEOUT_MS,
      `站点健康检查超时（${Math.max(1, Math.round(ACCOUNT_HEALTH_REFRESH_TIMEOUT_MS / 1000))}s）`,
    );
    const refreshedAccount = await db
      .select()
      .from(schema.accounts)
      .where(eq(schema.accounts.id, accountId))
      .get();
    const runtimeHealth = buildRuntimeHealthForAccount({
      accountStatus: refreshedAccount?.status || row.accounts.status,
      siteStatus: row.sites.status,
      extraConfig: refreshedAccount?.extraConfig ?? row.accounts.extraConfig,
      sessionCapable: capabilities.canRefreshBalance,
    });

    return {
      accountId,
      username,
      siteName,
      status: runtimeHealth.state === "unhealthy" ? "failed" : "success",
      state: runtimeHealth.state,
      message: runtimeHealth.reason,
    };
  } catch (error: any) {
    const message = String(error?.message || "健康检查失败");
    setAccountRuntimeHealth(accountId, {
      expectedIdentityRevision: row.accounts.identityRevision,
      state: "unhealthy",
      reason: message,
      source: "health-refresh",
    });
    return {
      accountId,
      username,
      siteName,
      status: "failed",
      state: "unhealthy",
      message,
    };
  }
}

async function executeRefreshAccountRuntimeHealth(accountId?: number) {
  const rows = await db
    .select()
    .from(schema.accounts)
    .innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id))
    .all();

  const targetRows = Number.isFinite(accountId as number)
    ? rows.filter((row) => row.accounts.id === accountId)
    : rows;

  const results: AccountHealthRefreshResult[] = [];
  for (const row of targetRows) {
    results.push(await refreshRuntimeHealthForRow(row));
  }

  return {
    summary: summarizeAccountHealthRefresh(results),
    results,
  };
}

export async function accountsRoutes(app: FastifyInstance) {
  app.post<{ Params: { id: string }; Body: unknown }>('/api/accounts/:id/coverage', async (request, reply) => {
    const accountId = Number(request.params.id);
    const parsed = parseIdentityCoverageRefresh(request.body);
    if (!Number.isSafeInteger(accountId) || accountId <= 0 || !parsed.success) return reply.code(400).send({ message: '模型刷新参数无效' });
    try {
      return await refreshAccountIdentityCoverage(accountId, parsed.data.expectedRevision);
    } catch (error) {
      if (error instanceof ResourceIdentityError) return reply.code(error.statusCode).send({ message: error.message });
      throw error;
    }
  });
  app.post<{ Params: { id: string }; Body: unknown }>("/api/accounts/:id/identity-change", async (request, reply) => {
    const accountId = Number(request.params.id);
    const parsed = parseAccountIdentityChange(request.body);
    if (!Number.isSafeInteger(accountId) || accountId <= 0 || !parsed.success) return reply.code(400).send({ message: '身份变更参数无效' });
    try {
      return await changeAccountIdentity(accountId, parsed.data);
    } catch (error) {
      if (error instanceof ResourceIdentityError) return reply.code(error.statusCode).send({ message: error.message });
      throw error;
    }
  });
  // List all accounts (with site info)
  app.get<{ Querystring: { refresh?: string; view?: string } }>(
    "/api/accounts",
    async (request, reply) => {
      const snapshot = await getAccountsSnapshot({
        forceRefresh: request.query.view === "management" || parseQueryFlag(request.query.refresh),
      });
      reply.header("x-accounts-snapshot-cache", snapshot.cacheStatus);
      if (request.query.view === "management") {
        reply.header("Cache-Control", "no-store");
        return { generatedAt: snapshot.generatedAt, accounts: snapshot.payload.accounts.map(projectManagementAccount) };
      }
      return {
        generatedAt: snapshot.generatedAt,
        accounts: snapshot.payload.accounts,
        sites: snapshot.payload.sites,
      };
    },
  );

  // Paginated connection list. Filters/sorting/slicing run on the 15s accounts
  // snapshot, so derived columns (connectivity, balanceStatus) are sortable and
  // filterable here without widening the SQL contract.
  app.get<{
    Querystring: {
      page?: string;
      pageSize?: string;
      q?: string;
      sort?: string;
      order?: string;
      siteId?: string;
      credentialMode?: string;
      hideDisabled?: string;
      /** RuntimeHealthState value; 'all'/illegal are ignored. */
      health?: string;
      authState?: string;
      /** AccountBalanceStatus value; 'all'/illegal are ignored. */
      balanceStatus?: string;
      /** 'enabled' | 'disabled'; 'all'/illegal are ignored. */
      checkin?: string;
    };
  }>("/api/accounts/page", async (request, reply) => {
    const payload = await getAccountsPage(request.query);
    reply.header("Cache-Control", "no-store");
    return payload;
  });

  // Login to a site and auto-create account
  app.post<{ Body: unknown; Querystring: { view?: string } }>(
    "/api/accounts/login",
    { preHandler: [limitAccountLogin] },
    async (request, reply) => {
      const parsedBody = parseAccountLoginPayload(request.body);
      if (!parsedBody.success) {
        return reply
          .code(400)
          .send({ success: false, message: parsedBody.error });
      }

      try {
        const result = await loginAndPersistAccount(parsedBody.data);
        if (request.query.view === 'management' && result.success) {
          const saved = managementAccountMutationResult(result.account);
          return { success: true, account: { id: saved.id, identityRevision: saved.identityRevision }, tokenCount: result.tokenCount, reusedAccount: result.reusedAccount };
        }
        return result;
      } catch (error) {
        if (error instanceof AccountLoginError) return reply.code(error.statusCode).send({ success: false, message: error.message });
        throw error;
      }
    },
  );

  // Verify credentials against a site.
  app.post<{ Body: unknown }>(
    "/api/accounts/verify-token",
    { preHandler: [limitAccountVerifyToken] },
    async (request, reply) => {
      const parsedBody = parseAccountVerifyTokenPayload(request.body);
      if (!parsedBody.success) {
        return reply
          .code(400)
          .send({ success: false, message: parsedBody.error });
      }

      const { siteId, platformUserId } = parsedBody.data;
      const parsedProxy = parseSiteProxyUrlInput(parsedBody.data.proxyUrl);
      if (!parsedProxy.valid) return reply.code(400).send({ success: false, message: "Invalid proxyUrl" });
      const accessToken = (parsedBody.data.accessToken || "").trim();
      const credentialMode = resolveRequestedCredentialMode(
        parsedBody.data.credentialMode,
      );
      const site = await db
        .select()
        .from(schema.sites)
        .where(eq(schema.sites.id, siteId))
        .get();
      if (!site) return { success: false, message: "site not found" };

      if (!accessToken) {
        return { success: false, message: "Token 不能为空" };
      }

      const adapter = getAdapter(site.platform);
      if (!adapter)
        return { success: false, message: `不支持的平台: ${site.platform}` };

      const normalizedPlatform = String(
        adapter.platformName || site.platform || "",
      )
        .trim()
        .toLowerCase();
      const parsedPlatformUserId =
        typeof platformUserId === "number" &&
        Number.isFinite(platformUserId) &&
        platformUserId > 0
          ? Math.trunc(platformUserId)
          : undefined;
      const hasProvidedUserId = parsedPlatformUserId !== undefined;
      const skipRawShieldDetection =
        normalizedPlatform === "new-api" || normalizedPlatform === "anyrouter";
      const diagnoseVerificationFailure = async (
        options: { useApiEndpointPool?: boolean } = {},
      ): Promise<AccountVerificationFailureReason> => {
        let diagnosticBaseUrl: string;
        try {
          diagnosticBaseUrl = options.useApiEndpointPool
            ? await requireSiteApiBaseUrl(site)
            : site.url;
        } catch {
          // Endpoint selection failures were historically best-effort
          // diagnostics; retain the generic verification response.
          return null;
        }

        const diagnostic = await diagnoseAccountVerificationFailure({
          baseUrl: diagnosticBaseUrl,
          accessToken,
          platformUserId: parsedPlatformUserId,
          skipRawShieldDetection,
          requestInit: (headers, signal) => withSiteRecordProxyRequestInit(site, {
            headers,
            signal,
          }, parsedProxy.proxyUrl),
        });
        return diagnostic.reason;
      };
      const buildVerificationFailureResponse = (
        failureReason: AccountVerificationFailureReason,
      ) => {
        if (failureReason === "needs-user-id") {
          return {
            success: false,
            needsUserId: true,
            message:
              "This site requires a user ID. Please fill in your site user ID.",
          };
        }

        if (failureReason === "invalid-user-id") {
          return {
            success: false,
            invalidUserId: true,
            message:
              "The provided user ID does not match this token. Please check your site user ID.",
          };
        }

        if (failureReason === "shield-blocked") {
          return {
            success: false,
            shieldBlocked: true,
            message:
              "This site is shielded by anti-bot challenge. Create an API key on the target site and import that key.",
          };
        }

        return null;
      };

      if (
        !hasProvidedUserId &&
        (normalizedPlatform === "new-api" || normalizedPlatform === "anyrouter")
      ) {
        const preflightReason = await diagnoseVerificationFailure({
          useApiEndpointPool: credentialMode === "apikey",
        });
        if (preflightReason === "needs-user-id") {
          return buildVerificationFailureResponse(preflightReason);
        }
      }

      if (credentialMode === "apikey") {
        try {
          const models = await withAccountProxyOverride(parsedProxy.proxyUrl, () => getModelsWithSiteApiEndpointPool(
            site,
            adapter,
            accessToken,
            parsedPlatformUserId,
          ));
          const availableModels = Array.isArray(models)
            ? models.filter(
                (item) => typeof item === "string" && item.trim().length > 0,
              )
            : [];
          if (availableModels.length === 0) {
            return {
              success: false,
              message: "API Key 验证失败：未获取到可用模型",
            };
          }
          return {
            success: true,
            tokenType: "apikey",
            modelCount: availableModels.length,
            models: availableModels.slice(0, 10),
          };
        } catch (err: any) {
          if (isVerificationTimeoutError(err)) {
            const failure = buildVerificationFailureResponse(
              await diagnoseVerificationFailure({
                useApiEndpointPool: true,
              }),
            );
            if (failure) return failure;
          }
          return {
            success: false,
            message: err?.message || "API Key 验证失败",
          };
        }
      }

      let result: any;
      try {
        result = await withTimeout(
          () =>
            withAccountProxyOverride(parsedProxy.proxyUrl, () => adapter.verifyToken(site.url, accessToken, parsedPlatformUserId)),
          ACCOUNT_VERIFY_TIMEOUT_MS,
          buildAccountVerifyTimeoutMessage(),
        );
      } catch (err: any) {
        if (isVerificationTimeoutError(err)) {
          const failure = buildVerificationFailureResponse(
            await diagnoseVerificationFailure(),
          );
          if (failure) return failure;
        }
        return {
          success: false,
          message: appendSessionTokenRebindHint(
            err?.message || "Token 验证失败",
          ),
        };
      }

      if (result.tokenType === "session") {
        return {
          success: true,
          tokenType: "session",
          platformUserId: result.platformUserId,
          userInfo: result.userInfo,
          balance: result.balance,
          apiToken: result.apiToken,
        };
      }

      if (result.tokenType === "apikey") {
        if (credentialMode === "session") {
          return {
            success: false,
            message:
              "当前凭证是 API Key，请切换到 API Key 模式，或改用 Session Token",
          };
        }
        return {
          success: true,
          tokenType: "apikey",
          modelCount: result.models?.length || 0,
          models: result.models?.slice(0, 10),
        };
      }

      // Try to explain unknown failures: missing user id vs anti-bot challenge page.
      const failureReason = await diagnoseVerificationFailure();
      const failureResponse = buildVerificationFailureResponse(failureReason);
      if (failureResponse) return failureResponse;

      return {
        success: false,
        message:
          credentialMode === "session"
            ? "Session Token 验证失败"
            : "Token invalid: cannot use it as session cookie or API key",
      };
    },
  );

  // 创建前置查重：同一站点 + 同一平台身份是否已经有连接。
  app.get<{
    Querystring: { siteId?: string; platformUserId?: string };
  }>("/api/accounts/lookup", async (request, reply) => {
    const siteId = Number.parseInt(String(request.query.siteId ?? ""), 10);
    const platformUserId = Number.parseInt(
      String(request.query.platformUserId ?? ""),
      10,
    );
    if (!Number.isFinite(siteId) || siteId <= 0) {
      return reply.code(400).send({ success: false, message: "siteId 无效" });
    }
    if (!Number.isFinite(platformUserId) || platformUserId <= 0) {
      return reply
        .code(400)
        .send({ success: false, message: "platformUserId 无效" });
    }

    const snapshot = await getAccountsSnapshot();
    const matches = snapshot.payload.accounts
      .filter(
        (account) =>
          account.siteId === siteId &&
          getPlatformUserIdFromExtraConfig(account.extraConfig) ===
            platformUserId,
      )
      .map((account) => ({
        id: account.id,
        username: account.username,
        status: account.status ?? "active",
        credentialMode: account.credentialMode,
        identityRevision: account.identityRevision,
        siteId: account.siteId,
        balance: account.balance,
        platformUserId,
        authRecoveryState: account.authRecovery?.state ?? null,
      }));

    return { success: true, matches };
  });

  app.post<{ Params: { id: string }; Body: unknown }>(
    "/api/accounts/:id/rebind-password",
    { preHandler: [limitAccountLogin] },
    async (request, reply) => {
      const parsedBody = parseAccountRebindPasswordPayload(request.body);
      if (!parsedBody.success) {
        return reply
          .code(400)
          .send({ success: false, message: parsedBody.error });
      }

      const accountId = Number.parseInt(request.params.id, 10);
      if (!Number.isFinite(accountId) || accountId <= 0) {
        return reply
          .code(400)
          .send({ success: false, message: "账号 ID 无效" });
      }

      if (parsedBody.data.expectedIdentityRevision !== undefined) {
        const currentIdentity = await db
          .select({ identityRevision: schema.accounts.identityRevision })
          .from(schema.accounts)
          .where(eq(schema.accounts.id, accountId))
          .get();
        if (!currentIdentity) {
          return reply.code(404).send({ success: false, message: "账号不存在" });
        }
        if (
          currentIdentity.identityRevision !==
          parsedBody.data.expectedIdentityRevision
        ) {
          return reply
            .code(409)
            .send({ success: false, message: "连接身份已变更，请重新读取并验证" });
        }
      }

      const result = await reauthorizeAccountWithPassword({
        accountId,
        username: parsedBody.data.username,
        password: parsedBody.data.password,
      });
      if (!result.success) {
        return reply
          .code(result.reason === "account_not_found" ? 404 : 400)
          .send({
            success: false,
            message: result.message,
            shieldBlocked: result.shieldBlocked === true,
          });
      }

      // 停用的连接换密码不改变路由可见面，跳过重建。
      const rebuildRoutesAfterRelogin =
        (result.account?.status || "active") === "active";
      const convergence = await convergeAccountMutation({
        accountId,
        preferredApiToken: result.preferredApiToken,
        defaultTokenSource: "password-relogin",
        refreshBalance: true,
        refreshModels: true,
        rebuildRoutes: rebuildRoutesAfterRelogin,
        continueOnError: true,
      });
      const latest = await db
        .select()
        .from(schema.accounts)
        .where(eq(schema.accounts.id, accountId))
        .get();

      return {
        success: true,
        account: latest,
        tokenType: "session",
        credentialMode: "session",
        capabilities: latest
          ? buildCapabilitiesForAccount(latest)
          : buildCapabilitiesFromCredentialMode("session", true, null),
        apiTokenFound: !!result.preferredApiToken,
        refreshedBalance: convergence.refreshedBalance,
        refreshedModels: convergence.refreshedModels,
      };
    },
  );

  app.post<{ Params: { id: string }; Body: unknown; Querystring: { view?: string } }>(
    "/api/accounts/:id/rebind-session",
    async (request, reply) => {
      const parsedBody = parseAccountRebindSessionPayload(request.body);
      if (!parsedBody.success) {
        return reply
          .code(400)
          .send({ success: false, message: parsedBody.error });
      }

      const accountId = Number.parseInt(request.params.id, 10);
      if (!Number.isFinite(accountId) || accountId <= 0) {
        return reply
          .code(400)
          .send({ success: false, message: "账号 ID 无效" });
      }

      const nextAccessToken = (parsedBody.data.accessToken || "").trim();
      if (!nextAccessToken) {
        return reply
          .code(400)
          .send({ success: false, message: "请提供新的 Session Token" });
      }

      const row = await db
        .select()
        .from(schema.accounts)
        .innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id))
        .where(eq(schema.accounts.id, accountId))
        .get();
      if (!row) {
        return reply.code(404).send({ success: false, message: "账号不存在" });
      }

      const account = row.accounts;
      const site = row.sites;
      try {
        if (parsedBody.data.expectedIdentityRevision !== undefined && parsedBody.data.expectedIdentityRevision !== account.identityRevision) {
          throw new ResourceIdentityError(409, '连接身份已变更，请重新读取并验证');
        }
        const result = await updateAccountSessionCredentials(account, site, {
          accessToken: nextAccessToken,
          platformUserId: parsedBody.data.platformUserId,
          refreshToken: normalizeManagedRefreshToken(parsedBody.data.refreshToken),
          tokenExpiresAt: normalizeManagedTokenExpiresAt(parsedBody.data.tokenExpiresAt),
          reactivate: true,
        });
        const saved = managementAccountMutationResult(result.account);
        return {
          success: true,
          account: request.query.view === 'management' ? { id: saved.id, identityRevision: saved.identityRevision } : result.account,
          tokenType: "session", credentialMode: "session",
          capabilities: buildCapabilitiesForAccount(result.account, site.platform),
          apiTokenFound: result.apiTokenFound, identityChanged: result.identityChanged,
          identityRevision: saved.identityRevision,
        };
      } catch (error) {
        const statusCode = error instanceof Error && 'statusCode' in error ? Number(error.statusCode) : 400;
        return reply.code(statusCode).send({ success: false, message: error instanceof Error ? appendSessionTokenRebindHint(error.message) : 'Token 验证失败' });
      }
    },
  );

  // Add an account (manual credential input)
  app.post<{ Body: unknown; Querystring: { view?: string } }>("/api/accounts", async (request, reply) => {
    const parsedBody = parseAccountCreatePayload(request.body);
    if (!parsedBody.success) {
      return reply
        .code(400)
        .send({ success: false, message: parsedBody.error });
    }

    const body = parsedBody.data;
    const site = await db
      .select()
      .from(schema.sites)
      .where(eq(schema.sites.id, body.siteId))
      .get();
    if (!site) {
      return reply
        .code(400)
        .send({ success: false, message: "site not found" });
    }

    const adapter = getAdapter(site.platform);
    if (!adapter) {
      return reply
        .code(400)
        .send({
          success: false,
          message: `platform not supported: ${site.platform}`,
        });
    }

    const explicitBatchTokens = parseBatchApiKeys(body.accessTokens);
    const credentialMode =
      explicitBatchTokens.length > 0
        ? "apikey"
        : resolveRequestedCredentialMode(body.credentialMode);
    const requestedTokens =
      explicitBatchTokens.length > 0
        ? explicitBatchTokens
        : resolveRequestedCreateTokens(body, credentialMode);
    if (requestedTokens.length === 0) {
      return reply.code(400).send({ success: false, message: "请填写 Token" });
    }

    if (credentialMode === "apikey" && requestedTokens.length > 1) {
      const items: Array<Record<string, unknown>> = [];
      let createdCount = 0;

      for (const [index, token] of requestedTokens.entries()) {
        try {
          const created = await createManualAccount({
            body,
            site,
            adapter,
            credentialMode,
            rawAccessToken: token,
            usernameOverride:
              buildBatchApiKeyConnectionName(
                body.username,
                index,
                requestedTokens.length,
              ) || undefined,
          });
          createdCount += 1;
          items.push({
            index,
            status: "created",
            id: created.account.id,
            identityRevision: created.account.identityRevision,
            username: created.account.username || null,
            queued: created.queued === true,
            message: created.message || null,
            modelCount: created.modelCount || 0,
          });
        } catch (error) {
          items.push({
            index,
            status: "failed",
            message: error instanceof Error ? error.message : "创建失败",
            requiresVerification: error instanceof Error && 'requiresVerification' in error && error.requiresVerification === true,
          });
        }
      }

      if (createdCount === 0) {
        return reply.code(400).send({
          success: false,
          batch: true,
          totalCount: requestedTokens.length,
          createdCount: 0,
          failedCount: requestedTokens.length,
          message: `批量添加失败（0/${requestedTokens.length}）`,
          items,
        });
      }

      return {
        success: true,
        batch: true,
        totalCount: requestedTokens.length,
        createdCount,
        failedCount: requestedTokens.length - createdCount,
        message: `批量添加完成：成功 ${createdCount}，失败 ${requestedTokens.length - createdCount}`,
        items,
      };
    }

    try {
      const created = await createManualAccount({
        body,
        site,
        adapter,
        credentialMode,
        rawAccessToken: requestedTokens[0]!,
      });
      if (request.query.view === 'management') return { ...managementAccountMutationResult(created.account), queued: created.queued, jobId: created.jobId, message: created.message, modelCount: created.modelCount };
      return {
        ...created.account,
        tokenType: created.tokenType,
        credentialMode: resolveStoredCredentialMode(created.account),
        capabilities: buildCapabilitiesForAccount(created.account, site.platform),
        modelCount: created.modelCount,
        apiTokenFound: created.apiTokenFound,
        usernameDetected: created.usernameDetected,
        queued: created.queued,
        jobId: created.jobId,
        message: created.message,
      };
    } catch (err) {
      return reply.code(400).send({
        success: false,
        requiresVerification: err instanceof Error && 'requiresVerification' in err && err.requiresVerification === true,
        message:
          credentialMode !== "apikey"
            ? appendSessionTokenRebindHint(err instanceof Error ? err.message : "Token 验证失败")
            : err instanceof Error ? err.message : "API Key 验证失败",
      });
    }
  });

  // Update an account
  app.put<{ Params: { id: string }; Body: unknown; Querystring: { view?: string } }>(
    "/api/accounts/:id",
    async (request, reply) => {
      const id = parseInt(request.params.id);
      const parsedBody = parseAccountUpdatePayload(request.body);
      if (!parsedBody.success) {
        return reply.code(400).send({ message: parsedBody.error });
      }
      const body = parsedBody.data;
      const row: AccountWithSiteRow | undefined = await db
        .select()
        .from(schema.accounts)
        .innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id))
        .where(eq(schema.accounts.id, id))
        .get();
      if (!row) {
        return reply.code(404).send({ message: "account not found" });
      }
      const account = row.accounts;
      const site = row.sites;
      if (body.expectedIdentityRevision !== undefined && body.expectedIdentityRevision !== account.identityRevision) {
        return reply.code(409).send({ success: false, message: '连接身份已变更，请重新读取并验证' });
      }
      const updates: Partial<typeof schema.accounts.$inferInsert> = {
        ...(body.username !== undefined ? { username: body.username } : {}),
        ...(body.accessToken !== undefined ? { accessToken: body.accessToken } : {}),
        ...(body.apiToken !== undefined ? { apiToken: body.apiToken } : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
        ...(body.checkinEnabled !== undefined ? { checkinEnabled: body.checkinEnabled } : {}),
        ...(body.unitCost !== undefined ? { unitCost: body.unitCost } : {}),
        ...(body.credentialMode !== undefined ? { credentialMode: body.credentialMode } : {}),
        ...(body.extraConfig !== undefined ? { extraConfig: body.extraConfig !== null && typeof body.extraConfig !== 'string' ? JSON.stringify(body.extraConfig) : body.extraConfig } : {}),
      };

      const normalizedRemark = normalizeOptionalRemark(body.remark);
      if (normalizedRemark.present) updates.remark = normalizedRemark.remark;

      const requestedPassword =
        typeof body.password === "string" ? body.password.trim() : "";
      if (requestedPassword) {
        const explicitUsername =
          typeof updates.username === "string" ? updates.username.trim() : "";
        // The account row stores the display name; the credential for a
        // password login is the stored identifier (Sub2API needs the email).
        const storedReloginUsername = String(
          getAutoReloginConfig(account.extraConfig)?.username || "",
        ).trim();
        const credentialUsername =
          explicitUsername
          || storedReloginUsername
          || String(account.username || "").trim();
        if (!credentialUsername) {
          return reply
            .code(400)
            .send({ message: "Password login requires username." });
        }

        const adapter = getAdapter(site.platform);
        if (!adapter) {
          return reply
            .code(400)
            .send({
              message: `platform not supported: ${site.platform}`,
            });
        }

        const loginResult = await adapter.login(
          site.url,
          credentialUsername,
          requestedPassword,
        );
        if (!loginResult.success || !loginResult.accessToken) {
          const normalizedFailure = normalizeLoginFailure(loginResult.message);
          return reply.code(400).send({
            success: false,
            shieldBlocked: normalizedFailure.shieldBlocked,
            message: normalizedFailure.message,
          });
        }

        const loginIdentifier =
          String(loginResult.loginIdentifier || credentialUsername).trim()
          || credentialUsername;
        const siteDisplayName = String(loginResult.username || "").trim();
        const loginDisplayName = siteDisplayName || loginIdentifier;
        // An echoed email is not a display name and must not overwrite the
        // account label on rebind.
        const hasSiteDisplayName =
          Boolean(siteDisplayName) && siteDisplayName !== loginIdentifier;
        const guessedPlatformUserId =
          loginResult.platformUserId
          || guessPlatformUserIdFromUsername(loginDisplayName);
        let apiToken: string | null = null;
        let apiTokens: Array<{
          name?: string | null;
          key?: string | null;
          enabled?: boolean | null;
        }> = [];
        try {
          apiToken = await adapter.getApiToken(
            site.url,
            loginResult.accessToken,
            guessedPlatformUserId,
          );
        } catch {}
        try {
          apiTokens = await adapter.getApiTokens(
            site.url,
            loginResult.accessToken,
            guessedPlatformUserId,
          );
        } catch {}

        const preferredApiToken =
          apiTokens.find((token) => token.enabled !== false && token.key)?.key ||
          apiToken ||
          null;
        const baseExtraConfig =
          typeof updates.extraConfig === "string"
            ? updates.extraConfig
            : account.extraConfig;
        const extraConfigPatch: Record<string, unknown> = {
          ...authSuccessPatch(account.extraConfig),
          autoRelogin: {
            username: loginIdentifier,
            passwordCipher: encryptAccountPassword(requestedPassword),
            updatedAt: new Date().toISOString(),
          },
        };
        if (guessedPlatformUserId) {
          extraConfigPatch.platformUserId = guessedPlatformUserId;
        }
        const normalizedLoginPlatform = String(
          adapter.platformName || site.platform || "",
        )
          .trim()
          .toLowerCase();
        if (normalizedLoginPlatform === "sub2api") {
          if (loginResult.refreshToken) {
            const sub2apiAuth: Record<string, unknown> = {
              refreshToken: loginResult.refreshToken,
            };
            if (
              typeof loginResult.tokenExpiresAt === "number" &&
              Number.isFinite(loginResult.tokenExpiresAt) &&
              loginResult.tokenExpiresAt > 0
            ) {
              sub2apiAuth.tokenExpiresAt = Math.trunc(
                loginResult.tokenExpiresAt,
              );
            }
            extraConfigPatch.sub2apiAuth = sub2apiAuth;
          } else {
            extraConfigPatch.sub2apiAuth = undefined;
          }
        }

        updates.accessToken = loginResult.accessToken;
        updates.credentialMode = "session";
        if (!explicitUsername && hasSiteDisplayName) {
          updates.username = loginDisplayName;
        }
        const hasExplicitApiTokenUpdate = Object.prototype.hasOwnProperty.call(
          updates,
          "apiToken",
        );
        if (preferredApiToken) {
          updates.apiToken = preferredApiToken;
        } else if (
          typeof updates.apiToken === "string" &&
          updates.apiToken.trim()
        ) {
          updates.apiToken = updates.apiToken.trim();
        } else if (hasExplicitApiTokenUpdate) {
          updates.apiToken = null;
        }
        if (updates.status === undefined) {
          // 重新登录只恢复「过期」这类可恢复状态；停用是用户的显式意图，
          // 换密码登录不得越权启用（显式提交 status: "active" 仍然放行）。
          updates.status = account.status === "disabled" ? "disabled" : "active";
        }
        updates.extraConfig = mergeAccountExtraConfig(
          baseExtraConfig,
          extraConfigPatch,
        );
      }

      const wantsManagedSub2ApiAuthPatch =
        Object.prototype.hasOwnProperty.call(body, "refreshToken") ||
        Object.prototype.hasOwnProperty.call(body, "tokenExpiresAt");
      if (
        wantsManagedSub2ApiAuthPatch &&
        (site.platform || "").toLowerCase() === "sub2api"
      ) {
        const baseExtraConfig =
          typeof updates.extraConfig === "string"
            ? updates.extraConfig
            : account.extraConfig;
        const existingManagedAuth =
          getSub2ApiAuthFromExtraConfig(baseExtraConfig);

        const nextRefreshToken = Object.prototype.hasOwnProperty.call(
          body,
          "refreshToken",
        )
          ? normalizeManagedRefreshToken(body.refreshToken)
          : existingManagedAuth?.refreshToken;
        const nextTokenExpiresAt = Object.prototype.hasOwnProperty.call(
          body,
          "tokenExpiresAt",
        )
          ? normalizeManagedTokenExpiresAt(body.tokenExpiresAt)
          : existingManagedAuth?.tokenExpiresAt;

        updates.extraConfig = mergeAccountExtraConfig(baseExtraConfig, {
          sub2apiAuth: nextRefreshToken
            ? nextTokenExpiresAt
              ? {
                  refreshToken: nextRefreshToken,
                  tokenExpiresAt: nextTokenExpiresAt,
                }
              : { refreshToken: nextRefreshToken }
            : undefined,
        });
      }

      if (body.isPinned !== undefined) {
        const normalizedPinned = normalizePinnedFlag(body.isPinned);
        if (normalizedPinned === null) {
          return reply
            .code(400)
            .send({ message: "Invalid isPinned value. Expected boolean." });
        }
        updates.isPinned = normalizedPinned;
      }

      if (body.sortOrder !== undefined) {
        const normalizedSortOrder = normalizeSortOrder(body.sortOrder);
        if (normalizedSortOrder === null) {
          return reply
            .code(400)
            .send({
              message:
                "Invalid sortOrder value. Expected non-negative integer.",
            });
        }
        updates.sortOrder = normalizedSortOrder;
      }

      if (Object.prototype.hasOwnProperty.call(body, "proxyUrl")) {
        const baseExtraConfig =
          typeof updates.extraConfig === "string"
            ? updates.extraConfig
            : account.extraConfig;
        const {
          present,
          valid,
          proxyUrl: normalizedProxy,
        } = parseSiteProxyUrlInput(body.proxyUrl);
        if (present && !valid) {
          return reply.code(400).send({ message: "Invalid proxy URL format" });
        }
        updates.extraConfig = mergeAccountExtraConfig(baseExtraConfig, {
          proxyUrl: normalizedProxy ?? undefined,
        });
      }

      if (body.displayName !== undefined || body.note !== undefined) {
        updates.extraConfig = mergeAccountExtraConfig(updates.extraConfig ?? account.extraConfig, {
          ...(body.displayName !== undefined ? { displayName: body.displayName } : {}),
          ...(body.note !== undefined ? { note: body.note } : {}),
        });
      }

      const nextAccessToken =
        typeof updates.accessToken === "string"
          ? updates.accessToken
          : account.accessToken;
      const nextApiToken = Object.prototype.hasOwnProperty.call(
        updates,
        "apiToken",
      )
        ? updates.apiToken
        : account.apiToken;
      const nextExtraConfig =
        typeof updates.extraConfig === "string"
          ? updates.extraConfig
          : account.extraConfig;
      const explicitNextMode = resolveAccountCredentialMode({
        credentialMode:
          typeof updates.credentialMode === "string"
            ? updates.credentialMode
            : account.credentialMode,
        extraConfig: nextExtraConfig,
      });
      const nextCredentialMode =
        explicitNextMode && explicitNextMode !== "auto"
          ? explicitNextMode
          : isNonEmptyString(nextAccessToken)
            ? "session"
            : "apikey";
      // 密码登录刚由上游签发 Session Token，凭据本身已通过登录认证，无需再次校验。
      const performedPasswordLogin = Boolean(requestedPassword);
      if (!performedPasswordLogin && nextAccessToken !== account.accessToken && nextCredentialMode === 'session' && !account.oauthProvider) {
        const result = await updateAccountSessionCredentials(account, site, {
          accessToken: nextAccessToken, updates,
          refreshToken: normalizeManagedRefreshToken(body.refreshToken),
          tokenExpiresAt: normalizeManagedTokenExpiresAt(body.tokenExpiresAt),
        });
        if (request.query.view === 'management') return { ...managementAccountMutationResult(result.account), identityChanged: result.identityChanged };
        return result.account;
      }
      const requestedStatus =
        typeof updates.status === "string" ? updates.status.trim() : "";
      const nextStatus = requestedStatus || account.status || "active";
      // 显式启用必须有可用凭据：既没有 session 令牌也没有 apiToken 的连接启用后只会空转。
      const hasUsableCredential =
        isNonEmptyString(nextAccessToken) || isNonEmptyString(nextApiToken);
      if (
        requestedStatus === "active" &&
        account.status === "disabled" &&
        !performedPasswordLogin &&
        !hasUsableCredential
      ) {
        return reply
          .code(400)
          .send({ message: "缺少有效凭证，请先更换凭据" });
      }
      // 过期连接只能通过重新授权恢复；显式启用一律拒绝，避免静默停留在 expired。
      if (requestedStatus === "active" && account.status === "expired") {
        return reply
          .code(409)
          .send({ message: "该连接已过期，请重新授权后再启用" });
      }
      const needsModelRefresh =
        Object.prototype.hasOwnProperty.call(body, "accessToken") ||
        Object.prototype.hasOwnProperty.call(body, "apiToken") ||
        Object.prototype.hasOwnProperty.call(body, "extraConfig") ||
        Object.prototype.hasOwnProperty.call(body, "proxyUrl") ||
        wantsManagedSub2ApiAuthPatch;
      const isExpiredApiKeyAccount =
        account.status === "expired" &&
        nextCredentialMode === "apikey" &&
        nextStatus !== "disabled";
      const shouldAttemptExpiredApiKeyRecovery =
        isExpiredApiKeyAccount && needsModelRefresh;

      const { account: updatedAccount } = await applyAccountUpdateWorkflow({
        accountId: id,
        expectedIdentityRevision: account.identityRevision,
        expectedAccount: account,
        updates,
        preferredApiToken:
          nextCredentialMode !== "apikey" && body.apiToken !== undefined ? nextApiToken : null,
        refreshModels: needsModelRefresh,
        preserveExpiredStatus: isExpiredApiKeyAccount,
        allowInactiveModelRefresh: shouldAttemptExpiredApiKeyRecovery,
        reactivateAfterSuccessfulModelRefresh:
          shouldAttemptExpiredApiKeyRecovery,
        continueOnError: true,
        allowCredentialModeTransition: performedPasswordLogin,
      });

      if (request.query.view === 'management') return managementAccountMutationResult(updatedAccount);
      return updatedAccount;
    },
  );

  // Delete an account
  app.delete<{ Params: { id: string } }>(
    "/api/accounts/:id",
    async (request) => {
      const id = parseInt(request.params.id);
      await db.delete(schema.accounts).where(eq(schema.accounts.id, id)).run();
      await rebuildRoutesBestEffort();
      return { success: true };
    },
  );

  app.post<{ Body: unknown }>("/api/accounts/batch", async (request, reply) => {
    const parsedBody = parseAccountBatchPayload(request.body);
    if (!parsedBody.success) {
      return reply.code(400).send({ message: parsedBody.error });
    }

    const ids = parseBatchIds(parsedBody.data.ids);
    const action = String(parsedBody.data.action || "").trim();
    if (ids.length === 0) {
      return reply.code(400).send({ message: "ids is required" });
    }
    if (!["enable", "disable", "delete", "refreshBalance"].includes(action)) {
      return reply.code(400).send({ message: "Invalid action" });
    }

    const successIds: number[] = [];
    const failedItems: Array<{ id: number; message: string }> = [];
    let shouldRebuildRoutes = false;

    for (const id of ids) {
      try {
        if (action === "refreshBalance") {
          const result = await refreshBalance(id);
          if (!result) {
            failedItems.push({
              id,
              message: "Account not found or balance refresh unsupported",
            });
            continue;
          }
          successIds.push(id);
          continue;
        }

        const existing = await db
          .select()
          .from(schema.accounts)
          .where(eq(schema.accounts.id, id))
          .get();
        if (!existing) {
          failedItems.push({ id, message: "Account not found" });
          continue;
        }

        if (action === "delete") {
          await db
            .delete(schema.accounts)
            .where(eq(schema.accounts.id, id))
            .run();
          shouldRebuildRoutes = true;
        } else {
          const nextStatus = action === "enable" ? "active" : "disabled";
          await db
            .update(schema.accounts)
            .set({ status: nextStatus, updatedAt: new Date().toISOString() })
            .where(eq(schema.accounts.id, id))
            .run();
        }

        successIds.push(id);
      } catch (error: any) {
        failedItems.push({
          id,
          message: error?.message || "Batch operation failed",
        });
      }
    }

    if (shouldRebuildRoutes) {
      await rebuildRoutesBestEffort();
    }

    return {
      success: true,
      successIds,
      failedItems,
    };
  });

  app.post<{ Body: unknown }>(
    "/api/accounts/health/refresh",
    async (request, reply) => {
      const parsedBody = parseAccountHealthRefreshPayload(request.body);
      if (!parsedBody.success) {
        return reply
          .code(400)
          .send({ success: false, message: parsedBody.error });
      }

      const accountId = parsedBody.data.accountId;
      const wait = parsedBody.data.wait === true;

      if (wait) {
        const result = await executeRefreshAccountRuntimeHealth(accountId);
        if (accountId && result.summary.total === 0) {
          return reply
            .code(404)
            .send({ success: false, message: "账号不存在" });
        }
        return {
          success: true,
          ...result,
        };
      }

      const taskTitle = accountId
        ? `刷新账号运行健康状态 #${accountId}`
        : "刷新全部账号运行健康状态";
      const dedupeKey = accountId
        ? `refresh-account-runtime-health-${accountId}`
        : "refresh-all-account-runtime-health";

      const { task, reused } = startBackgroundTask(
        {
          type: "status",
          title: taskTitle,
          dedupeKey,
          notifyOnFailure: true,
          successMessage: (currentTask) => {
            const summary = (
              currentTask.result as {
                summary?: ReturnType<typeof summarizeAccountHealthRefresh>;
              }
            )?.summary;
            if (!summary) return `${taskTitle}已完成`;
            return `${taskTitle}完成：健康 ${summary.healthy}，异常 ${summary.unhealthy}，禁用 ${summary.disabled}`;
          },
          failureMessage: (currentTask) =>
            `${taskTitle}失败：${currentTask.error || "unknown error"}`,
        },
        async () => executeRefreshAccountRuntimeHealth(accountId),
      );

      return reply.code(202).send({
        success: true,
        queued: true,
        reused,
        jobId: task.id,
        status: task.status,
        message: reused
          ? "账号运行健康状态刷新进行中，请稍后查看账号列表"
          : "已开始刷新账号运行健康状态，请稍后查看账号列表",
      });
    },
  );

  // Refresh balance for an account
  app.post<{ Params: { id: string } }>(
    "/api/accounts/:id/balance",
    async (request, reply) => {
      const id = parseInt(request.params.id);
      try {
        const result = await refreshBalance(id);
        if (!result) {
          reply.code(404);
          return { message: "account not found or platform not supported" };
        }
        return result;
      } catch (err: any) {
        reply.code(400);
        return { message: err?.message || "failed to fetch balance" };
      }
    },
  );

  // Get model list for an account (available models + disabled status at site level)
  app.get<{ Params: { id: string } }>(
    "/api/accounts/:id/models",
    async (request, reply) => {
      const accountId = parseInt(request.params.id, 10);
      if (!Number.isFinite(accountId) || accountId <= 0) {
        return reply.code(400).send({ message: "账号 ID 无效" });
      }

      const account = await db
        .select()
        .from(schema.accounts)
        .innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id))
        .where(eq(schema.accounts.id, accountId))
        .get();

      if (!account) {
        return reply.code(404).send({ message: "账号不存在" });
      }

      const siteId = account.accounts.siteId;

      // Get available models for this account
      const modelRows = await db
        .select({
          modelName: schema.modelAvailability.modelName,
          available: schema.modelAvailability.available,
          latencyMs: schema.modelAvailability.latencyMs,
          isManual: schema.modelAvailability.isManual,
        })
        .from(schema.modelAvailability)
        .where(eq(schema.modelAvailability.accountId, accountId))
        .all();

      // Get disabled models for this site
      const disabledRows = await db
        .select({
          modelName: schema.siteDisabledModels.modelName,
        })
        .from(schema.siteDisabledModels)
        .where(eq(schema.siteDisabledModels.siteId, siteId))
        .all();

      const disabledSet = new Set(disabledRows.map((r) => r.modelName));

      const models = modelRows
        .filter((r) => r.available)
        .map((r) => ({
          name: r.modelName,
          latencyMs: r.latencyMs,
          disabled: disabledSet.has(r.modelName),
          isManual: !!r.isManual,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));

      return {
        siteId,
        siteName: account.sites.name,
        models,
        totalCount: models.length,
        disabledCount: models.filter((m) => m.disabled).length,
      };
    },
  );

  // Add models manually to an account
  app.post<{ Params: { id: string }; Body: unknown }>(
    "/api/accounts/:id/models/manual",
    async (request, reply) => {
      const parsedBody = parseAccountManualModelsPayload(request.body);
      if (!parsedBody.success) {
        return reply.code(400).send({ message: parsedBody.error });
      }

      const accountId = parseInt(request.params.id, 10);
      if (!Number.isFinite(accountId) || accountId <= 0) {
        return reply.code(400).send({ message: "账号 ID 无效" });
      }

      const { models } = parsedBody.data;
      if (!Array.isArray(models) || models.length === 0) {
        return reply.code(400).send({ message: "模型列表不能为空" });
      }

      const normalizedModels = Array.from(
        new Set(
          models.map((m) => String(m).trim()).filter((m) => m.length > 0),
        ),
      );
      if (normalizedModels.length === 0) {
        return reply.code(400).send({ message: "模型列表不能为空" });
      }

      const account = await db
        .select()
        .from(schema.accounts)
        .where(eq(schema.accounts.id, accountId))
        .get();

      if (!account) {
        return reply.code(404).send({ message: "账号不存在" });
      }

      try {
        await db.transaction(async (tx) => {
          const checkedAt = new Date().toISOString();
          for (const modelName of normalizedModels) {
            if (runtimeDbDialect === "mysql") {
              const existing = await tx
                .select()
                .from(schema.modelAvailability)
                .where(
                  and(
                    eq(schema.modelAvailability.accountId, accountId),
                    eq(schema.modelAvailability.modelName, modelName),
                  ),
                )
                .get();

              if (existing) {
                await tx
                  .update(schema.modelAvailability)
                  .set({
                    available: true,
                    latencyMs: null,
                    isManual: true,
                    checkedAt,
                  })
                  .where(eq(schema.modelAvailability.id, existing.id))
                  .run();
              } else {
                await tx
                  .insert(schema.modelAvailability)
                  .values({
                    accountId,
                    modelName,
                    available: true,
                    isManual: true,
                    latencyMs: null,
                    checkedAt,
                  })
                  .run();
              }
            } else {
              // SQLite / PostgreSQL path
              await (
                tx.insert(schema.modelAvailability).values({
                  accountId,
                  modelName,
                  available: true,
                  isManual: true,
                  latencyMs: null,
                  checkedAt,
                }) as any
              )
                .onConflictDoUpdate({
                  target: [
                    schema.modelAvailability.accountId,
                    schema.modelAvailability.modelName,
                  ],
                  set: {
                    available: true,
                    isManual: true,
                    latencyMs: null,
                    checkedAt,
                  },
                })
                .run();
            }
          }
        });
        await rebuildRoutesBestEffort();

        return { success: true };
      } catch (err: any) {
        return reply
          .code(500)
          .send({ success: false, message: err?.message || "保存失败" });
      }
    },
  );

  // Remove manually added models from an account
  app.delete<{ Params: { id: string }; Body: unknown }>(
    "/api/accounts/:id/models/manual",
    async (request, reply) => {
      const parsedBody = parseAccountManualModelsPayload(request.body);
      if (!parsedBody.success) {
        return reply.code(400).send({ message: parsedBody.error });
      }

      const accountId = parseInt(request.params.id, 10);
      if (!Number.isFinite(accountId) || accountId <= 0) {
        return reply.code(400).send({ message: "账号 ID 无效" });
      }

      const { models } = parsedBody.data;
      if (!Array.isArray(models) || models.length === 0) {
        return reply.code(400).send({ message: "模型列表不能为空" });
      }

      const normalizedModels = Array.from(
        new Set(
          models.map((m) => String(m).trim()).filter((m) => m.length > 0),
        ),
      );
      if (normalizedModels.length === 0) {
        return reply.code(400).send({ message: "模型列表不能为空" });
      }

      try {
        await removeManualModelsFromAccount(accountId, normalizedModels);

        return { success: true };
      } catch (err: any) {
        if (err instanceof AccountManualModelServiceError) {
          return reply.code(err.statusCode).send({ message: err.message });
        }
        return reply
          .code(500)
          .send({ success: false, message: err?.message || "删除失败" });
      }
    },
  );
}
