import { fetch, type RequestInit as UndiciRequestInit } from 'undici';
import { parseFiniteNumber } from '../../shared/numbers.js';
import { withSiteProxyRequestInit, withSiteRecordProxyRequestInit, type SiteProxyConfigLike } from '../siteProxy.js';

export interface CheckinResult {
  success: boolean;
  message: string;
  reward?: string;
}

export interface SubscriptionPlanSummary {
  id?: number;
  groupId?: number;
  groupName?: string;
  status?: string;
  expiresAt?: string;
  dailyUsedUsd?: number;
  dailyLimitUsd?: number;
  weeklyUsedUsd?: number;
  weeklyLimitUsd?: number;
  monthlyUsedUsd?: number;
  monthlyLimitUsd?: number;
}

export interface SubscriptionSummary {
  activeCount: number;
  totalUsedUsd: number;
  subscriptions: SubscriptionPlanSummary[];
}

/** 上游余额缺失或无效时拒绝把失败读取当成 0；允许协议中的有限数字字符串。 */
export function requireBalanceNumber(value: unknown): number {
  const amount = parseFiniteNumber(value);
  if (amount !== undefined) return amount;
  throw new Error('上游未返回有效余额');
}

export interface BalanceInfo {
  /** 本次可靠货币观察的单位；缺失表示不可用于余额阈值告警。 */
  currency?: 'USD';
  balance: number;
  used: number;
  quota: number;
  todayIncome?: number;
  todayQuotaConsumption?: number;
  subscriptionSummary?: SubscriptionSummary;
}

export function emptyBalance(): BalanceInfo {
  return { balance: 0, used: 0, quota: 0 };
}

export interface LoginResult {
  /** 失败分类只使用状态、错误码和退避提示，不保留完整响应头。 */
  code?: string;
  status?: number;
  headers?: { 'retry-after': string };
  success: boolean;
  accessToken?: string;
  /**
   * Site-side display name (what the site calls the user). Sub2API returns
   * values such as "海绵宝宝"; that is not a credential and must never be
   * sent back to the login endpoint. Persist it as the account display name.
   */
  username?: string;
  /**
   * Identifier the adapter actually authenticated with: the email for
   * Sub2API, the username for New API compatible sites. Callers persist this
   * as the automatic re-login credential so the next attempt sends the same
   * value the site accepted, even when `username` is a display name.
   */
  loginIdentifier?: string;
  tokenExpiresAt?: number;
  message?: string;
  /**
   * Site-side user id (the value of the `New-Api-User` header).
   * Most New API compatible sites return it in the login payload as
   * `data.id`, so adapters can surface it here instead of forcing callers
   * to guess it from the username or re-discover it on every request.
   */
  platformUserId?: number;
  /**
   * Long-lived refresh token returned by session-based logins (currently
   * Sub2API's `POST /api/v1/auth/login`). Callers persist it so the access
   * token can be rotated later without asking the user to paste a new
   * session by hand.
   */
  refreshToken?: string;
  /**
   * Reusable dashboard session returned by the login endpoint. Adapters that
   * fill this let Metapi renew the access token instead of creating a brand
   * new login session on every expiry (New API caps concurrent sessions per
   * user, so password re-logins eventually fail with `AUTH_SESSION_LIMIT`).
   */
  session?: ManagedSessionCredential;
}

/**
 * Credential that can renew a dashboard access token without a password
 * login. The shape is protocol agnostic; `kind` names the strategy so a
 * future adapter can add its own without changing the persisted contract.
 */
export interface ManagedSessionCredential {
  /** Strategy identifier, e.g. `new-api-refresh-cookie`. */
  kind: string;
  /** Opaque long-lived token the site rotates on every refresh. */
  refreshToken?: string;
  /** Dashboard session id, when the protocol needs one on refresh. */
  sessionId?: string;
  /** Access-token expiry as epoch milliseconds, when the site reports it. */
  tokenExpiresAt?: number;
  /** ISO timestamp of the last successful renewal/persistence. */
  updatedAt?: string;
}

/** Result of renewing an access token from a stored session credential. */
export interface ManagedSessionRefreshResult {
  accessToken: string;
  tokenExpiresAt?: number;
  /** The rotated credential; the caller must persist it as-is. */
  session: ManagedSessionCredential;
}

/**
 * Raised when the site answered that the refresh endpoint does not exist.
 * Callers fall back to a password login instead of retrying forever.
 */
export class ManagedSessionUnsupportedError extends Error {
  constructor(message = 'site does not expose a session refresh endpoint') {
    super(message);
    this.name = 'ManagedSessionUnsupportedError';
  }
}

export interface UserInfo {
  username: string;
  displayName?: string;
  email?: string;
  role?: number;
}

export interface TokenVerifyResult {
  tokenType: 'session' | 'apikey' | 'unknown';
  /** 认证成功后上游返回的用户 ID，持久化时优先于用户名推断。 */
  platformUserId?: number;
  userInfo?: UserInfo | null;
  balance?: BalanceInfo | null;
  apiToken?: string | null;
  models?: string[];
  /** 凭据里带回的登录态（如站点 Cookie），供后续刷新访问令牌。 */
  session?: ManagedSessionCredential;
}

export interface ApiTokenInfo {
  name: string;
  key: string;
  enabled?: boolean;
  tokenGroup?: string | null;
  tokenGroupName?: string | null;
  tokenGroupRateMultiplier?: number | null;
}

/**
 * 平台取明文的显式声明。同步层据此解释「拿不到明文」的原因，不靠散落的
 * `if (platform === ...)` 分支；适配器也必须如实声明，未声明即视为无能力。
 */
export type ApiTokenPlaintextStrategy =
  /** 管理列表接口本身返回 key 原文，无需额外补全。 */
  | 'listed'
  /** 列表接口只返回打码值，需要显式端点补全。 */
  | 'revealed'
  /** 平台没有取明文能力（或列表打码时无补全端点）。 */
  | 'none';

export interface TokenPlaintextCapability {
  strategy: ApiTokenPlaintextStrategy;
  /** 上游取明文的接口依据或限制，用于同步失败原因与排障。 */
  detail: string;
}

/** 打码令牌无法补全明文的原因分类。 */
export type ApiTokenPlaintextFailureReason =
  /** 上游会话失效或无权限（HTTP 401/403 等）。 */
  | 'session_invalid'
  /** 上游接口存在但不返回明文（打码/空值/端点缺失）。 */
  | 'plaintext_unavailable'
  /** 超时、网络错误或上游 5xx/429，属于可重试失败。 */
  | 'transient_error';

export interface ApiTokenFetchDiagnostics {
  /** 上游列表里出现打码 key 的条数。 */
  masked: number;
  /** 已成功补全明文的条数。 */
  revealed: number;
  /** 未补全的原因计数；同一令牌只记一次，按 session_invalid > transient_error > plaintext_unavailable 归并。 */
  failures: Partial<Record<ApiTokenPlaintextFailureReason, number>>;
}

export interface ApiTokenFetchOptions {
  /** 同步层传入时，适配器记录取明文结果，用于区分「会话失效」与「上游不返回明文」。 */
  diagnostics?: ApiTokenFetchDiagnostics;
}

export interface ApiTokenGroupInfo {
  value: string;
  name: string;
  description?: string | null;
  id?: string | null;
  rateMultiplier?: number | null;
}

const MASKED_API_TOKEN_KEY_PATTERN = /[*…]/;

/** 上游打码 key 的唯一判定入口（New API 用 \`*\`，部分兼容实现用 \`…\`）。 */
export function isMaskedApiTokenKey(key: string | null | undefined): boolean {
  return typeof key === 'string' && MASKED_API_TOKEN_KEY_PATTERN.test(key);
}

export function createApiTokenFetchDiagnostics(): ApiTokenFetchDiagnostics {
  return { masked: 0, revealed: 0, failures: {} };
}

const PLAINTEXT_FAILURE_PRIORITY: ApiTokenPlaintextFailureReason[] = [
  'session_invalid',
  'transient_error',
  'plaintext_unavailable',
];

export function mergeApiTokenPlaintextFailure(
  current: ApiTokenPlaintextFailureReason | undefined,
  next: ApiTokenPlaintextFailureReason,
): ApiTokenPlaintextFailureReason {
  if (!current) return next;
  return PLAINTEXT_FAILURE_PRIORITY.indexOf(current) <= PLAINTEXT_FAILURE_PRIORITY.indexOf(next)
    ? current
    : next;
}

export function recordApiTokenPlaintextFailure(
  diagnostics: ApiTokenFetchDiagnostics | undefined,
  reason: ApiTokenPlaintextFailureReason,
): void {
  if (!diagnostics) return;
  diagnostics.failures[reason] = (diagnostics.failures[reason] || 0) + 1;
}

/** 同步层读取诊断时使用；多数失败原因优先，保证提示最可操作的那一个。 */
export function resolveApiTokenPlaintextFailure(
  diagnostics: ApiTokenFetchDiagnostics | undefined,
): ApiTokenPlaintextFailureReason | null {
  if (!diagnostics) return null;
  return PLAINTEXT_FAILURE_PRIORITY.find((reason) => (diagnostics.failures[reason] || 0) > 0) || null;
}

/**
 * 把上游异常归入稳定的失败分类。fetchJson 在非 2xx 时抛出带 status 的 Error；
 * 其余按错误文本识别超时/网络错误，均不允许把打码值当成明文。
 */
export function classifyApiTokenPlaintextError(error: unknown): ApiTokenPlaintextFailureReason {
  const status = Number((error as { status?: unknown } | null)?.status);
  if (Number.isFinite(status) && status > 0) {
    if (status === 401 || status === 403) return 'session_invalid';
    if (status === 408 || status === 429 || status >= 500) return 'transient_error';
    return 'plaintext_unavailable';
  }
  const message = String((error as { message?: unknown } | null)?.message || '').toLowerCase();
  if (/timeout|timed out|etimedout|econnreset|econnrefused|enotfound|eai_again|socket|network|fetch failed|aborterror/.test(message)) {
    return 'transient_error';
  }
  if (/unauthorized|forbidden|permission|无权限|未授权|登录已过期|会话失效|令牌失效/.test(message)) {
    return 'session_invalid';
  }
  return 'plaintext_unavailable';
}

export function selectApiTokenKey(tokens: ApiTokenInfo[]): string | null {
  // 打码值不是凭据：任何调用方（verifyToken、模型发现、同步兜底）都不得拿到它。
  const plaintextTokens = tokens.filter(
    (token) => typeof token.key === 'string' && token.key.trim() !== '' && !isMaskedApiTokenKey(token.key),
  );
  return plaintextTokens.find((token) => token.enabled !== false)?.key || plaintextTokens[0]?.key || null;
}

export interface SiteAnnouncement {
  sourceKey: string;
  title: string;
  content: string;
  level: 'info' | 'warning' | 'error';
  sourceUrl?: string | null;
  startsAt?: string | null;
  endsAt?: string | null;
  upstreamCreatedAt?: string | null;
  upstreamUpdatedAt?: string | null;
  rawPayload?: unknown;
}

export interface CreateApiTokenOptions {
  name?: string;
  group?: string;
  unlimitedQuota?: boolean;
  remainQuota?: number;
  expiredTime?: number;
  allowIps?: string;
  modelLimitsEnabled?: boolean;
  modelLimits?: string;
}

/**
 * 创建令牌的结果。历史适配器只返回 boolean，所以契约保留 `boolean |` 联合；
 * `upstreamId` 是上游主键，调用方靠它精确回读刚建的这条令牌（而不是按名字猜）。
 */
export interface ApiTokenCreateResult {
  ok: boolean;
  upstreamId?: string;
}

/** 创建令牌成功的唯一判定入口：兼容历史 `boolean` 返回值。 */
export function isApiTokenCreateSuccess(result: boolean | ApiTokenCreateResult | null | undefined): boolean {
  if (typeof result === 'boolean') return result;
  return result?.ok === true;
}

/** 创建成功后上游返回的令牌 id；没有 id 时返回 undefined，调用方需回读列表反查。 */
export function resolveApiTokenCreateUpstreamId(
  result: boolean | ApiTokenCreateResult | null | undefined,
): string | undefined {
  if (typeof result === 'boolean' || !result?.ok) return undefined;
  const id = result.upstreamId;
  if (id === undefined || id === null) return undefined;
  const normalized = String(id).trim();
  return normalized ? normalized : undefined;
}

export type PlatformDetectionContext = {
  siteProxy?: SiteProxyConfigLike | null;
};

/**
 * Optional side channel for model discovery. Adapters keep returning a plain
 * model list, but may describe per-endpoint failures here so callers can show
 * the real upstream reason instead of a generic "no models" message.
 */
export interface ModelDiscoveryDiagnostics {
  failures: string[];
  /** True when at least one endpoint answered with an HTTP success. */
  successfulResponse: boolean;
}

export interface PlatformAdapter {
  readonly platformName: string;
  readonly supportsCheckinPresets: boolean;
  readonly supportsCheckin?: boolean;
  detect(url: string, context?: PlatformDetectionContext): Promise<boolean>;
  /** Returns the deployment base that answered a platform probe, if any. */
  detectPrimaryUrl?(url: string, context?: PlatformDetectionContext): Promise<string | undefined>;
  resolvePrimaryUrl?(url: string, options?: { preserveVersionPrefix?: boolean }): Promise<string>;
  login(baseUrl: string, username: string, password: string): Promise<LoginResult>;
  /**
   * True when `refreshSession()` can renew an access token in place. Adapters
   * without it keep the historical behaviour: the account expires and a
   * password login creates a new session.
   */
  readonly supportsManagedSessionRefresh?: boolean;
  /**
   * True when a bare API key can list the models it may call through an OpenAI
   * compatible `/v1/models` style route. Model refresh prefers this channel:
   * the token is the secret, so the answer is the exact set this credential can
   * call, while a management-side pricing catalog only describes what the site
   * sells. Adapters whose upstream never answers that route keep the default
   * (false) so callers fall back to the catalog instead of probing blindly.
   */
  readonly tokenModelProbe?: boolean;
  /**
   * 平台取明文的显式能力声明；缺失等同 \`none\`，同步层不会假设适配器能补全。
   */
  readonly tokenPlaintext?: TokenPlaintextCapability;
  /**
   * Renew the dashboard access token from a stored session credential. Must
   * return the rotated credential so the caller can persist it; reusing a
   * rotated secret revokes the session on New API compatible sites.
   */
  refreshSession?(baseUrl: string, session: ManagedSessionCredential): Promise<ManagedSessionRefreshResult>;
  /**
   * Revoke the user's other dashboard login sessions and return how many were
   * closed. Used after an automatic password recovery login so stale sessions
   * do not pile up against the site's concurrent-session limit.
   */
  revokeOtherSessions?(baseUrl: string, accessToken: string): Promise<number | null>;
  /** False when getBalance() can only return placeholder zeros. */
  readonly supportsBalance: boolean;
  getUserInfo(baseUrl: string, accessToken: string, platformUserId?: number): Promise<UserInfo | null>;
  verifyToken(baseUrl: string, token: string, platformUserId?: number): Promise<TokenVerifyResult>;
  checkin(baseUrl: string, accessToken: string, platformUserId?: number): Promise<CheckinResult>;
  getBalance(baseUrl: string, accessToken: string, platformUserId?: number): Promise<BalanceInfo>;
  getModels(baseUrl: string, token: string, platformUserId?: number, contextSourceScope?: string, diagnostics?: ModelDiscoveryDiagnostics): Promise<string[]>;
  getApiToken(baseUrl: string, accessToken: string, platformUserId?: number): Promise<string | null>;
  getApiTokens(baseUrl: string, accessToken: string, platformUserId?: number, options?: ApiTokenFetchOptions): Promise<ApiTokenInfo[]>;
  getSiteAnnouncements(baseUrl: string, accessToken: string, platformUserId?: number): Promise<SiteAnnouncement[]>;
  getUserGroups(baseUrl: string, accessToken: string, platformUserId?: number): Promise<string[]>;
  getUserGroupDetails?(baseUrl: string, accessToken: string, platformUserId?: number): Promise<ApiTokenGroupInfo[]>;
  /** 返回 boolean 或带 upstreamId 的结果对象；用 isApiTokenCreateSuccess 判定成功。 */
  createApiToken(baseUrl: string, accessToken: string, platformUserId?: number, options?: CreateApiTokenOptions): Promise<boolean | ApiTokenCreateResult>;
  deleteApiToken(baseUrl: string, accessToken: string, tokenKey: string, platformUserId?: number): Promise<boolean>;
}

export abstract class BasePlatformAdapter implements PlatformAdapter {
  abstract readonly platformName: string;
  readonly supportsCheckinPresets: boolean = false;
  readonly supportsCheckin: boolean = false;
  /** 默认不声明令牌级模型探测：只有明确支持 `Authorization: Bearer <key>` 模型清单的上游才打开。 */
  readonly tokenModelProbe: boolean = false;
  /** 默认不声明取明文能力：适配器必须显式打开，避免把打码值误当明文。 */
  readonly tokenPlaintext: TokenPlaintextCapability = {
    strategy: 'none',
    detail: '平台未声明取明文能力',
  };
  /**
   * Whether getBalance() observes a real upstream balance. Adapters that can
   * only return emptyBalance() set this to false so callers do not read the
   * placeholder zeros as "balance is 0" or "balance is unsupported upstream".
   */
  readonly supportsBalance: boolean = true;

  abstract detect(url: string, context?: PlatformDetectionContext): Promise<boolean>;
  abstract checkin(baseUrl: string, accessToken: string): Promise<CheckinResult>;
  abstract getBalance(baseUrl: string, accessToken: string): Promise<BalanceInfo>;
  abstract getModels(baseUrl: string, token: string, platformUserId?: number, contextSourceScope?: string, diagnostics?: ModelDiscoveryDiagnostics): Promise<string[]>;

  async verifyToken(baseUrl: string, token: string, _platformUserId?: number): Promise<TokenVerifyResult> {
    // 1. Try as session/access token first (for management APIs)
    const userInfo = await this.getUserInfo(baseUrl, token);
    if (userInfo) {
      let balance: BalanceInfo | null = null;
      try { balance = await this.getBalance(baseUrl, token); } catch {}
      let apiToken: string | null = null;
      try { apiToken = await this.getApiToken(baseUrl, token); } catch {}
      return { tokenType: 'session', userInfo, balance, apiToken };
    }

    // 2. Try as API key (for /v1/models)
    try {
      const models = await this.getModels(baseUrl, token);
      if (models.length > 0) {
        return { tokenType: 'apikey', models };
      }
    } catch {}

    return { tokenType: 'unknown' };
  }

  async getUserInfo(baseUrl: string, accessToken: string): Promise<UserInfo | null> {
    try {
      const res = await this.fetchJson<any>(`${baseUrl}/api/user/self`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (res?.success && res?.data) {
        return {
          username: res.data.username || res.data.display_name || '',
          displayName: res.data.display_name,
          email: res.data.email,
          role: res.data.role,
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Pull the site-side user id out of the login payload.
   *
   * New API compatible sites return `{ success: true, data: { id, ... } }` on
   * `/api/user/login`, so the id is already there at login time. Without it,
   * callers fall back to `guessPlatformUserIdFromUsername()`, which only works
   * when the username happens to end with the id.
   *
   * This lives on the base adapter so every subclass benefits. Veloera, for
   * one, inherits `login()` as-is, yet its `authHeaders()` only sends
   * `Veloera-User` / `New-API-User` / `User-id` when an id was resolved — so
   * without this it hits the same e-mail-login failure.
   */
  protected extractLoginUserId(payload: any): number | undefined {
    const candidates: unknown[] = [
      payload?.data?.id,
      payload?.data?.user?.id,
      payload?.user?.id,
      payload?.id,
    ];
    for (const candidate of candidates) {
      if (typeof candidate === 'number') {
        if (Number.isSafeInteger(candidate) && candidate > 0) return candidate;
        continue;
      }
      // Only accept a string that is *entirely* digits. `Number.parseInt` would
      // happily turn "80305abc" or "80305.9" into 80305 and we would then send a
      // wrong `New-Api-User` header.
      if (typeof candidate === 'string' && /^\d+$/.test(candidate.trim())) {
        const value = Number(candidate.trim());
        if (Number.isSafeInteger(value) && value > 0) return value;
      }
    }
    return undefined;
  }

  async login(baseUrl: string, username: string, password: string): Promise<LoginResult> {
    try {
      const res = await this.fetchJson<any>(`${baseUrl}/api/user/login`, {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      if (res?.success && res?.data) {
        return {
          success: true,
          accessToken: typeof res.data === 'string' ? res.data : res.data.token || res.data.access_token,
          username,
          loginIdentifier: username,
          platformUserId: this.extractLoginUserId(res),
        };
      }
      return { success: false, message: res?.message || '登录失败' };
    } catch (err: any) {
      return { success: false, message: err.message || '登录请求失败' };
    }
  }

  async getApiToken(_baseUrl: string, _accessToken: string, _platformUserId?: number): Promise<string | null> {
    return null;
  }

  async getApiTokens(baseUrl: string, accessToken: string, platformUserId?: number, _options?: ApiTokenFetchOptions): Promise<ApiTokenInfo[]> {
    const token = await this.getApiToken(baseUrl, accessToken, platformUserId);
    if (!token) return [];
    return [{ name: 'default', key: token, enabled: true, tokenGroup: 'default' }];
  }

  async getSiteAnnouncements(
    _baseUrl: string,
    _accessToken: string,
    _platformUserId?: number,
  ): Promise<SiteAnnouncement[]> {
    return [];
  }

  async createApiToken(
    _baseUrl: string,
    _accessToken: string,
    _platformUserId?: number,
    _options?: CreateApiTokenOptions,
  ): Promise<boolean | ApiTokenCreateResult> {
    return false;
  }

  async getUserGroups(
    _baseUrl: string,
    _accessToken: string,
    _platformUserId?: number,
  ): Promise<string[]> {
    return ['default'];
  }

  async getUserGroupDetails(
    baseUrl: string,
    accessToken: string,
    platformUserId?: number,
  ): Promise<ApiTokenGroupInfo[]> {
    const groups = await this.getUserGroups(baseUrl, accessToken, platformUserId);
    return groups.map((group) => ({ value: group, name: group }));
  }

  async deleteApiToken(
    _baseUrl: string,
    _accessToken: string,
    _tokenKey: string,
    _platformUserId?: number,
  ): Promise<boolean> {
    return false;
  }

  protected async fetchJson<T>(
    url: string,
    options?: UndiciRequestInit,
    context?: PlatformDetectionContext,
  ): Promise<T> {
    const requestOptions: UndiciRequestInit = {
      ...options,
      body: options?.body ?? undefined,
      headers: {
        'Content-Type': 'application/json',
        ...options?.headers,
      },
    };
    const proxiedRequestOptions = context?.siteProxy
      ? withSiteRecordProxyRequestInit(context.siteProxy, requestOptions)
      : await withSiteProxyRequestInit(url, requestOptions);
    const res = await fetch(url, proxiedRequestOptions);
    if (!res.ok) {
      const retryAfter = res.headers?.get?.('retry-after');
      throw Object.assign(new Error(`HTTP ${res.status}: ${await res.text()}`), {
        status: res.status,
        ...(retryAfter ? { retryAfter } : {}),
      });
    }
    return res.json() as Promise<T>;
  }
}
