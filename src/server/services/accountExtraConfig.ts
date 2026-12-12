import assert from 'node:assert/strict';
import { asNonEmptyString, isNonEmptyString, isRecord, parseRecordOrEmpty } from '../shared/values.js';
import { parsePositiveInteger } from '../shared/numbers.js';
import { parseTimestampOrIsoDateTime } from '../shared/dateTime.js';
import { config } from '../config.js';
import type { ApiTokenGroupInfo, ManagedSessionCredential, SubscriptionPlanSummary, SubscriptionSummary } from './platforms/base.js';

type AutoReloginConfig = {
  username?: unknown;
  passwordCipher?: unknown;
  updatedAt?: unknown;
};

type Sub2ApiAuthConfig = {
  refreshToken?: unknown;
  tokenExpiresAt?: unknown;
};

type Sub2ApiSubscriptionConfig = {
  updatedAt?: unknown;
  activeCount?: unknown;
  totalUsedUsd?: unknown;
  subscriptions?: unknown;
};

type Sub2ApiGroupsConfig = {
  updatedAt?: unknown;
  groups?: unknown;
};

export type AccountCredentialMode = 'auto' | 'session' | 'apikey';

const VALID_CREDENTIAL_MODES = new Set<AccountCredentialMode>([
  'auto',
  'session',
  'apikey',
]);

type AccountExtraConfig = {
  platformUserId?: unknown;
  credentialMode?: unknown;
  useSystemProxy?: unknown;
  oauth?: {
    provider?: unknown;
    [key: string]: unknown;
  };
  autoRelogin?: AutoReloginConfig;
  accountTokenGroups?: Sub2ApiGroupsConfig;
  sub2apiAuth?: Sub2ApiAuthConfig;
  sub2apiSubscription?: Sub2ApiSubscriptionConfig;
  sub2apiGroups?: Sub2ApiGroupsConfig;
  [key: string]: unknown;
};

type ExtraConfigInput = string | Record<string, unknown> | null | undefined;
type OauthProviderCarrier = {
  extraConfig?: ExtraConfigInput;
  oauthProvider?: unknown;
};
type OauthProviderInput = ExtraConfigInput | OauthProviderCarrier;

function isOauthProviderCarrier(value: unknown): value is OauthProviderCarrier {
  return isRecord(value) && ('extraConfig' in value || 'oauthProvider' in value);
}

function parseExtraConfig(extraConfig?: ExtraConfigInput): AccountExtraConfig {
  if (!extraConfig) return {};
  if (isRecord(extraConfig)) return extraConfig as AccountExtraConfig;
  if (typeof extraConfig !== 'string') return {};
  return parseRecordOrEmpty(extraConfig) as AccountExtraConfig;
}

function normalizeUserId(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return Math.trunc(raw);
  if (typeof raw === 'string') {
    const n = Number.parseInt(raw.trim(), 10);
    if (!Number.isNaN(n) && n > 0) return n;
  }
  return undefined;
}

function normalizeTimestampMs(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return Math.trunc(raw);
  if (typeof raw === 'string') {
    const parsed = Number.parseInt(raw.trim(), 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}


function normalizeNonNegativeNumber(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return Math.round(raw * 1_000_000) / 1_000_000;
  }
  if (typeof raw === 'string') {
    const parsed = Number(raw.trim());
    if (Number.isFinite(parsed) && parsed >= 0) {
      return Math.round(parsed * 1_000_000) / 1_000_000;
    }
  }
  return undefined;
}

export function normalizeCredentialMode(raw: unknown): AccountCredentialMode | undefined {
  if (typeof raw !== 'string') return undefined;
  const normalized = raw.trim().toLowerCase();
  if (!VALID_CREDENTIAL_MODES.has(normalized as AccountCredentialMode)) return undefined;
  return normalized as AccountCredentialMode;
}

export function getProxyUrlFromExtraConfig(extraConfig?: ExtraConfigInput): string | null {
  const parsed: AccountExtraConfig = parseRecordOrEmpty(extraConfig);
  return asNonEmptyString(parsed.proxyUrl) ?? null;
}

export function getUseSystemProxyFromExtraConfig(extraConfig?: ExtraConfigInput): boolean {
  const parsed: AccountExtraConfig = parseRecordOrEmpty(extraConfig);
  return parsed.useSystemProxy === true;
}

export function resolveProxyUrlFromExtraConfig(
  extraConfig?: ExtraConfigInput,
  systemProxyUrl = config.systemProxyUrl,
): string | null {
  const explicitProxyUrl = getProxyUrlFromExtraConfig(extraConfig);
  if (explicitProxyUrl) return explicitProxyUrl;
  if (!getUseSystemProxyFromExtraConfig(extraConfig)) return null;
  return systemProxyUrl.trim() || null;
}

export function getPlatformUserIdFromExtraConfig(extraConfig?: ExtraConfigInput): number | undefined {
  const parsed: AccountExtraConfig = parseRecordOrEmpty(extraConfig);
  return parsePositiveInteger(parsed.platformUserId);
}

export type AccountCredentialModeCarrier = {
  credentialMode?: string | null;
  extraConfig?: ExtraConfigInput;
};

/**
 * 连接方式的唯一读点：优先读 accounts.credential_mode 列，列缺失时才回退旧 JSON 键。
 * 回退只为「还没落列的旧备份包/内存对象」保留，收口后数据库行恒有列。
 */
export function resolveAccountCredentialMode(account: AccountCredentialModeCarrier): AccountCredentialMode {
  const fromColumn = normalizeCredentialMode(account.credentialMode);
  if (fromColumn) return fromColumn;
  const parsed: AccountExtraConfig = parseRecordOrEmpty(account.extraConfig);
  return normalizeCredentialMode(parsed.credentialMode) ?? 'auto';
}

export function getOauthProviderFromExtraConfig(extraConfig?: ExtraConfigInput): string | undefined {
  const parsed: AccountExtraConfig = parseRecordOrEmpty(extraConfig);
  return asNonEmptyString(parsed.oauth?.provider);
}

function getOauthProvider(input?: OauthProviderInput): string | undefined {
  if (!isOauthProviderCarrier(input)) {
    return getOauthProviderFromExtraConfig(input);
  }
  return asNonEmptyString(input.oauthProvider)
    ?? getOauthProviderFromExtraConfig(input.extraConfig);
}

export function hasOauthProvider(input?: OauthProviderInput): boolean {
  return !!getOauthProvider(input);
}

type DirectAccountRoutingInput = {
  accessToken?: string | null;
  apiToken?: string | null;
  credentialMode?: string | null;
  extraConfig?: ExtraConfigInput;
  oauthProvider?: string | null;
};

export function supportsDirectAccountRoutingConnection(account: DirectAccountRoutingInput): boolean {
  const credentialMode = resolveAccountCredentialMode(account);
  if (hasOauthProvider(account)) {
    return isNonEmptyString(account.accessToken) || isNonEmptyString(account.apiToken);
  }
  if (credentialMode === 'apikey') {
    return isNonEmptyString(account.apiToken);
  }
  if (credentialMode === 'session') {
    return false;
  }
  if (isNonEmptyString(account.accessToken)) return false;
  return isNonEmptyString(account.apiToken);
}

export function requiresManagedAccountTokens(account: DirectAccountRoutingInput): boolean {
  const credentialMode = resolveAccountCredentialMode(account);
  if (hasOauthProvider(account)) return false;
  if (credentialMode === 'apikey') return false;
  if (credentialMode === 'session') return true;
  if (isNonEmptyString(account.apiToken) && !isNonEmptyString(account.accessToken)) return false;
  return true;
}

export type ManagedSub2ApiAuth = {
  refreshToken: string;
  tokenExpiresAt?: number;
};

/**
 * Persisted dashboard session that lets Metapi renew an access token without
 * a password login. Stored under `extraConfig.managedSession` so it follows
 * the account row through backups and updates.
 */
export function getManagedSessionFromExtraConfig(
  extraConfig?: ExtraConfigInput,
): ManagedSessionCredential | null {
  const parsed: AccountExtraConfig = parseRecordOrEmpty(extraConfig);
  const raw = parsed.managedSession;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const kind = asNonEmptyString(record.kind);
  if (!kind) return null;
  const refreshToken = asNonEmptyString(record.refreshToken);
  const sessionId = asNonEmptyString(record.sessionId);
  // A credential without any renewable material is dead weight and would
  // make every caller retry a refresh that cannot succeed.
  if (!refreshToken && !sessionId) return null;
  const tokenExpiresAt = parsePositiveInteger(record.tokenExpiresAt);
  const updatedAt = asNonEmptyString(record.updatedAt);
  return {
    kind,
    ...(refreshToken ? { refreshToken } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(tokenExpiresAt ? { tokenExpiresAt } : {}),
    ...(updatedAt ? { updatedAt } : {}),
  };
}

/** Normalize a credential returned by an adapter before it is persisted. */
export function toStoredManagedSession(
  credential: ManagedSessionCredential,
  now = new Date(),
): ManagedSessionCredential {
  return {
    kind: credential.kind,
    ...(credential.refreshToken ? { refreshToken: credential.refreshToken } : {}),
    ...(credential.sessionId ? { sessionId: credential.sessionId } : {}),
    ...(credential.tokenExpiresAt ? { tokenExpiresAt: Math.trunc(credential.tokenExpiresAt) } : {}),
    updatedAt: now.toISOString(),
  };
}

export type StoredSub2ApiSubscriptionSummary = SubscriptionSummary & {
  updatedAt: number;
};

export type StoredSub2ApiGroupInfo = ApiTokenGroupInfo;

export type StoredSub2ApiGroups = {
  updatedAt: number;
  groups: StoredSub2ApiGroupInfo[];
};

export type StoredAccountTokenGroupInfo = StoredSub2ApiGroupInfo;
export type StoredAccountTokenGroups = StoredSub2ApiGroups;

export function getSub2ApiAuthFromExtraConfig(extraConfig?: ExtraConfigInput): ManagedSub2ApiAuth | null {
  const parsed: AccountExtraConfig = parseRecordOrEmpty(extraConfig);
  const raw = parsed.sub2apiAuth;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const refreshToken = asNonEmptyString(raw.refreshToken);
  if (!refreshToken) return null;
  const tokenExpiresAt = parsePositiveInteger(raw.tokenExpiresAt);
  return tokenExpiresAt
    ? { refreshToken, tokenExpiresAt }
    : { refreshToken };
}

function normalizeSub2ApiGroupItem(raw: unknown): StoredSub2ApiGroupInfo | null {
  if (raw == null) return null;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    const value = String(Math.trunc(raw));
    return { value, id: value, name: value };
  }
  if (typeof raw === 'string') {
    const value = raw.trim();
    return value ? { value, name: value } : null;
  }
  if (!isRecord(raw)) return null;

  const rawValue = asNonEmptyString(raw.value);
  const rawId = asNonEmptyString(raw.id) ?? asNonEmptyString(raw.groupId ?? raw.group_id);
  const parsedId = normalizeUserId(raw.id ?? raw.groupId ?? raw.group_id ?? raw.value);
  const id = rawId ?? (parsedId ? String(parsedId) : undefined);
  const name = asNonEmptyString(raw.name ?? raw.groupName ?? raw.group_name ?? raw.title ?? raw.label);
  const value = rawValue ?? id ?? name;
  if (!value) return null;

  const rateMultiplier = normalizeNonNegativeNumber(
    raw.rateMultiplier
    ?? raw.rate_multiplier
    ?? raw.multiplier
    ?? raw.ratio
    ?? raw.groupRatio
    ?? raw.group_ratio,
  );

  const description = asNonEmptyString(raw.description ?? raw.desc ?? raw.remark ?? raw.note);

  return {
    value,
    ...(id ? { id } : {}),
    name: name ?? value,
    ...(description ? { description } : {}),
    ...(rateMultiplier !== undefined ? { rateMultiplier } : {}),
  };
}

function normalizeSub2ApiGroupItems(raw: unknown): StoredSub2ApiGroupInfo[] {
  const source = Array.isArray(raw)
    ? raw
    : (isRecord(raw) && Array.isArray(raw.groups) ? raw.groups : []);
  const byValue = new Map<string, StoredSub2ApiGroupInfo>();
  for (const item of source) {
    const normalized = normalizeSub2ApiGroupItem(item);
    if (!normalized) continue;
    const value = normalized.value.trim();
    if (!value) continue;
    const existing = byValue.get(value);
    if (!existing) {
      byValue.set(value, normalized);
      continue;
    }
    byValue.set(value, {
      ...existing,
      id: existing.id || normalized.id,
      name: existing.name === existing.value && normalized.name !== normalized.value
        ? normalized.name
        : existing.name,
      description: existing.description || normalized.description,
      rateMultiplier: existing.rateMultiplier ?? normalized.rateMultiplier,
    });
  }
  return Array.from(byValue.values());
}

export function normalizeSub2ApiGroups(raw: unknown): StoredSub2ApiGroups | null {
  if (!raw) return null;
  const groups = normalizeSub2ApiGroupItems(raw);
  if (groups.length === 0) return null;
  const updatedAt = isRecord(raw)
    ? normalizeTimestampMs(raw.updatedAt ?? raw.updated_at)
    : undefined;
  return {
    groups,
    updatedAt: updatedAt ?? Date.now(),
  };
}

export function buildStoredSub2ApiGroups(
  groups: ApiTokenGroupInfo[],
  updatedAt = Date.now(),
): StoredSub2ApiGroups | null {
  return normalizeSub2ApiGroups({ groups, updatedAt });
}

export function buildStoredAccountTokenGroups(
  groups: ApiTokenGroupInfo[],
  updatedAt = Date.now(),
): StoredAccountTokenGroups | null {
  return normalizeSub2ApiGroups({ groups, updatedAt });
}

export function getAccountTokenGroupsFromExtraConfig(
  extraConfig?: ExtraConfigInput,
): StoredAccountTokenGroups | null {
  const parsed = parseExtraConfig(extraConfig);
  return normalizeSub2ApiGroups(parsed.accountTokenGroups)
    ?? normalizeSub2ApiGroups(parsed.sub2apiGroups);
}

export function getSub2ApiGroupsFromExtraConfig(
  extraConfig?: ExtraConfigInput,
): StoredSub2ApiGroups | null {
  const parsed = parseExtraConfig(extraConfig);
  return normalizeSub2ApiGroups(parsed.sub2apiGroups);
}

export function resolveSub2ApiGroupInfo(
  extraConfig: ExtraConfigInput,
  groupValue?: string | null,
): StoredSub2ApiGroupInfo | null {
  return resolveAccountTokenGroupInfo(extraConfig, groupValue);
}

export function resolveAccountTokenGroupInfo(
  extraConfig: ExtraConfigInput,
  groupValue?: string | null,
): StoredAccountTokenGroupInfo | null {
  const normalized = (groupValue || '').trim();
  if (!normalized) return null;
  const stored = getAccountTokenGroupsFromExtraConfig(extraConfig);
  if (!stored) return null;
  return stored.groups.find((group) => {
    const candidates = [group.value, group.id, group.name]
      .map((candidate) => String(candidate || '').trim())
      .filter(Boolean);
    return candidates.includes(normalized);
  }) || null;
}

function normalizeSubscriptionItem(raw: unknown): SubscriptionPlanSummary | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const item = raw as Record<string, unknown>;
  const normalized: SubscriptionPlanSummary = {};

  const id = parsePositiveInteger(item.id);
  if (id) normalized.id = id;

  const groupId = parsePositiveInteger(item.groupId ?? item.group_id);
  if (groupId) normalized.groupId = groupId;

  const groupName = asNonEmptyString(item.groupName ?? item.group_name);
  if (groupName) normalized.groupName = groupName;

  const status = asNonEmptyString(item.status);
  if (status) normalized.status = status;

  const expiresAt = parseTimestampOrIsoDateTime(
    item.expiresAt
    ?? item.expires_at
    ?? item.expiredAt
    ?? item.expired_at
    ?? item.endAt
    ?? item.end_at,
  );
  if (expiresAt) normalized.expiresAt = expiresAt;

  const dailyUsedUsd = normalizeNonNegativeNumber(item.dailyUsedUsd ?? item.daily_used_usd);
  if (dailyUsedUsd !== undefined) normalized.dailyUsedUsd = dailyUsedUsd;

  const dailyLimitUsd = normalizeNonNegativeNumber(item.dailyLimitUsd ?? item.daily_limit_usd);
  if (dailyLimitUsd !== undefined) normalized.dailyLimitUsd = dailyLimitUsd;

  const weeklyUsedUsd = normalizeNonNegativeNumber(item.weeklyUsedUsd ?? item.weekly_used_usd);
  if (weeklyUsedUsd !== undefined) normalized.weeklyUsedUsd = weeklyUsedUsd;

  const weeklyLimitUsd = normalizeNonNegativeNumber(item.weeklyLimitUsd ?? item.weekly_limit_usd);
  if (weeklyLimitUsd !== undefined) normalized.weeklyLimitUsd = weeklyLimitUsd;

  const monthlyUsedUsd = normalizeNonNegativeNumber(item.monthlyUsedUsd ?? item.monthly_used_usd);
  if (monthlyUsedUsd !== undefined) normalized.monthlyUsedUsd = monthlyUsedUsd;

  const monthlyLimitUsd = normalizeNonNegativeNumber(item.monthlyLimitUsd ?? item.monthly_limit_usd);
  if (monthlyLimitUsd !== undefined) normalized.monthlyLimitUsd = monthlyLimitUsd;

  return Object.keys(normalized).length > 0 ? normalized : null;
}

function normalizeSubscriptionItems(raw: unknown): SubscriptionPlanSummary[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => normalizeSubscriptionItem(item))
    .filter((item): item is SubscriptionPlanSummary => !!item);
}

export function normalizeSub2ApiSubscriptionSummary(
  raw: unknown,
): StoredSub2ApiSubscriptionSummary | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const body = raw as Record<string, unknown>;
  const subscriptions = normalizeSubscriptionItems(body.subscriptions);
  const activeCount = normalizeNonNegativeNumber(body.activeCount ?? body.active_count);
  const totalUsedUsd = normalizeNonNegativeNumber(body.totalUsedUsd ?? body.total_used_usd);
  const updatedAt = parsePositiveInteger(body.updatedAt ?? body.updated_at);

  return {
    activeCount: Math.trunc(activeCount ?? subscriptions.length),
    totalUsedUsd: totalUsedUsd ?? 0,
    subscriptions,
    updatedAt: updatedAt ?? Date.now(),
  };
}

export function buildStoredSub2ApiSubscriptionSummary(
  summary: SubscriptionSummary,
  updatedAt = Date.now(),
): StoredSub2ApiSubscriptionSummary {
  const normalized = normalizeSub2ApiSubscriptionSummary({ ...summary, updatedAt });
  assert(normalized);
  return normalized;
}

export function getSub2ApiSubscriptionFromExtraConfig(
  extraConfig?: ExtraConfigInput,
): StoredSub2ApiSubscriptionSummary | null {
  const parsed: AccountExtraConfig = parseRecordOrEmpty(extraConfig);
  return normalizeSub2ApiSubscriptionSummary(parsed.sub2apiSubscription);
}

export function guessPlatformUserIdFromUsername(username?: string | null): number | undefined {
  const text = (username || '').trim();
  if (!text) return undefined;
  const match = text.match(/(\d{3,8})$/);
  if (!match?.[1]) return undefined;
  return parsePositiveInteger(match[1]);
}

export function resolvePlatformUserId(extraConfig?: ExtraConfigInput, username?: string | null): number | undefined {
  return getPlatformUserIdFromExtraConfig(extraConfig) || guessPlatformUserIdFromUsername(username);
}

/**
 * Resolve the platform identity returned by a login, with the legacy username
 * suffix guess retained only as a compatibility fallback.
 *
 * Keeping this policy in the account service layer prevents HTTP route adapters
 * from encoding platform-specific identity rules themselves.
 */
export function resolvePlatformUserIdFromLogin(
  reportedPlatformUserId: number | undefined,
  username?: string | null,
): number | undefined {
  return parsePositiveInteger(reportedPlatformUserId) || guessPlatformUserIdFromUsername(username);
}

export function resolveVerifiedPlatformUserId(
  reportedPlatformUserId: number | undefined,
  requestedPlatformUserId: number | undefined,
  username?: string | null,
): number | undefined {
  return parsePositiveInteger(reportedPlatformUserId)
    || parsePositiveInteger(requestedPlatformUserId)
    || guessPlatformUserIdFromUsername(username);
}

export function mergeAccountExtraConfig(
  extraConfig: ExtraConfigInput,
  patch: Record<string, unknown>,
): string {
  const merged: Record<string, unknown> = {
    ...parseRecordOrEmpty(extraConfig),
    ...patch,
  };
  return JSON.stringify(merged);
}

export function getAutoReloginConfig(extraConfig?: ExtraConfigInput): {
  username: string;
  passwordCipher: string;
} | null {
  const parsed: AccountExtraConfig = parseRecordOrEmpty(extraConfig);
  const relogin = parsed.autoRelogin;
  if (!relogin || typeof relogin !== 'object' || Array.isArray(relogin)) return null;

  const username = typeof relogin.username === 'string' ? relogin.username.trim() : '';
  const passwordCipher = typeof relogin.passwordCipher === 'string' ? relogin.passwordCipher.trim() : '';
  if (!username || !passwordCipher) return null;

  return { username, passwordCipher };
}

export function isApiKeyConnection(account: {
  credentialMode?: string | null;
  extraConfig: ExtraConfigInput;
  accessToken: string | null;
}): boolean {
  const mode = resolveAccountCredentialMode(account);
  if (mode === 'apikey') return true;
  if (mode === 'session') return false;
  return !(account.accessToken || '').trim();
}

export function getAccountDisplayMetadata(extraConfig?: ExtraConfigInput): { displayName: string; note: string } {
  const parsed = parseRecordOrEmpty(extraConfig);
  return {
    displayName: typeof parsed.displayName === 'string' ? parsed.displayName : '',
    note: typeof parsed.note === 'string' ? parsed.note : '',
  };
}
