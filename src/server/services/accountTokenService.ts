import {
  isAccountTokenCurrentIdentity,
  parseAccountTokenModelAllowlist,
  readAccountTokenModelAllowlist,
  resolveAccountTokenAvailableModels,
} from './accountTokenModelPolicy.js';
import { and, asc, desc, eq, ne, or, sql, type SQL } from 'drizzle-orm';
import { withAccountIdentityTransaction as withTokenOwnerTransaction } from './accountIdentityTransaction.js';
import { db, schema } from '../db/index.js';
import { getInsertedRowId } from '../db/insertHelpers.js';
import { parsePositiveInteger } from '../shared/numbers.js';
import {
  buildStoredAccountTokenGroups,
  mergeAccountExtraConfig,
  resolveAccountTokenGroupInfo,
  isApiKeyConnection,
} from './accountExtraConfig.js';
import { getAccountTokenGroupSnapshotView } from './accountTokenGroupService.js';
import { fetchModelPricingCatalog, getCachedModelPricingCatalog } from './modelPricingService.js';
import {
  TOKEN_MODEL_PROBE_GROUP,
  probeTokenModelsByTokenId,
  supportsTokenModelProbe,
} from './accountTokenModelProbeService.js';
import { mapWithConcurrency } from '../shared/async.js';
import type { ApiTokenGroupInfo } from './platforms/base.js';

type UpstreamApiToken = {
  name?: string | null;
  key?: string | null;
  enabled?: boolean | null;
  tokenGroup?: string | null;
  tokenGroupName?: string | null;
  tokenGroupRateMultiplier?: number | null;
};

type AccountTokenRow = typeof schema.accountTokens.$inferSelect;

export const ACCOUNT_TOKEN_VALUE_STATUS_READY = 'ready' as const;
export const ACCOUNT_TOKEN_VALUE_STATUS_MASKED_PENDING = 'masked_pending' as const;
export type AccountTokenValueStatus =
  | typeof ACCOUNT_TOKEN_VALUE_STATUS_READY
  | typeof ACCOUNT_TOKEN_VALUE_STATUS_MASKED_PENDING;

export function normalizeTokenForDisplay(token?: string | null, platform?: string | null): string {
  const value = token?.trim();
  if (!value) return '';
  if (!value.toLowerCase().startsWith('sk-')) {
    return `sk-${value}`;
  }
  return value;
}

export function maskToken(token?: string | null, platform?: string | null): string {
  const value = normalizeTokenForDisplay(token, platform);
  if (!value) return '';
  if (value.length <= 7) return 'sk-***';
  const visibleMiddle = value.slice(3, 6);
  if (value.length <= 12) return `sk-${visibleMiddle}***${value.slice(-2)}`;
  return `sk-${visibleMiddle}***${value.slice(-4)}`;
}

function normalizeTokenName(name: string | null | undefined, fallbackIndex = 1): string {
  const trimmed = (name || '').trim();
  if (trimmed) return trimmed;
  return fallbackIndex === 1 ? 'default' : `token-${fallbackIndex}`;
}

function normalizeTokenValue(token: string | null | undefined): string | null {
  const trimmed = (token || '').trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function isMaskedTokenValue(token: string | null | undefined): boolean {
  const value = (token || '').trim();
  if (!value) return false;
  return value.includes('*') || value.includes('•');
}

function normalizeMaskedTokenForCompare(token: string | null | undefined): string {
  return normalizeTokenForDisplay(token).replace(/•/g, '*');
}

function matchesMaskedTokenValue(
  fullToken: string | null | undefined,
  maskedToken: string | null | undefined,
): boolean {
  const normalizedFull = normalizeTokenForDisplay(fullToken);
  const normalizedMasked = normalizeMaskedTokenForCompare(maskedToken);
  if (!normalizedFull || !normalizedMasked) return false;

  const firstMaskIndex = normalizedMasked.indexOf('*');
  if (firstMaskIndex < 0) return normalizedFull === normalizedMasked;
  const lastMaskIndex = normalizedMasked.lastIndexOf('*');

  const prefix = normalizedMasked.slice(0, firstMaskIndex);
  const suffix = normalizedMasked.slice(lastMaskIndex + 1);
  const visiblePrefix = prefix.replace(/^sk-/i, '');
  if (!visiblePrefix && !suffix) return false;
  if (normalizedFull.length < prefix.length + suffix.length) return false;
  return normalizedFull.startsWith(prefix) && normalizedFull.endsWith(suffix);
}

function normalizeTokenValueStatus(value: string | null | undefined): AccountTokenValueStatus {
  const normalized = (value || '').trim().toLowerCase();
  return normalized === ACCOUNT_TOKEN_VALUE_STATUS_MASKED_PENDING
    ? ACCOUNT_TOKEN_VALUE_STATUS_MASKED_PENDING
    : ACCOUNT_TOKEN_VALUE_STATUS_READY;
}

export function resolveAccountTokenValueStatus(
  value: Pick<AccountTokenRow, 'token' | 'valueStatus'> | string | null | undefined,
): AccountTokenValueStatus {
  if (typeof value === 'string' || value == null) {
    return normalizeTokenValueStatus(value);
  }

  const explicit = normalizeTokenValueStatus(value.valueStatus);
  if (explicit === ACCOUNT_TOKEN_VALUE_STATUS_MASKED_PENDING) {
    return ACCOUNT_TOKEN_VALUE_STATUS_MASKED_PENDING;
  }
  return isMaskedTokenValue(value.token)
    ? ACCOUNT_TOKEN_VALUE_STATUS_MASKED_PENDING
    : ACCOUNT_TOKEN_VALUE_STATUS_READY;
}

export function isReadyAccountToken(token: Pick<AccountTokenRow, 'token' | 'valueStatus'> | null | undefined): boolean {
  if (!token) return false;
  return resolveAccountTokenValueStatus(token) === ACCOUNT_TOKEN_VALUE_STATUS_READY
    && !isMaskedTokenValue(token.token);
}

export function isMaskedPendingAccountToken(token: Pick<AccountTokenRow, 'token' | 'valueStatus'> | null | undefined): boolean {
  if (!token) return false;
  return resolveAccountTokenValueStatus(token) === ACCOUNT_TOKEN_VALUE_STATUS_MASKED_PENDING;
}

export function isUsableAccountToken(token: AccountTokenRow | null | undefined): boolean {
  if (!token) return false;
  return token.identityStatus !== 'quarantined' && token.enabled === true && isReadyAccountToken(token);
}

function normalizeTokenGroup(value: string | null | undefined, tokenName?: string | null): string | null {
  const explicit = (value || '').trim();
  if (explicit.length > 0) return explicit;

  const name = (tokenName || '').trim();
  if (!name) return null;
  const normalized = name.toLowerCase();
  if (normalized === 'default' || normalized === '默认' || /^default($|[-_\s])/.test(normalized)) {
    return 'default';
  }
  if (/^token-\d+$/.test(normalized)) return null;
  return name;
}

function sameTokenGroup(
  leftGroup: string | null | undefined,
  leftName: string | null | undefined,
  rightGroup: string | null | undefined,
  rightName: string | null | undefined,
): boolean {
  return normalizeTokenGroup(leftGroup, leftName) === normalizeTokenGroup(rightGroup, rightName);
}

async function updateAccountApiToken(accountId: number, tokenValue: string | null, database = db) {
  await database.update(schema.accounts)
    .set({ apiToken: tokenValue || null, updatedAt: new Date().toISOString() })
    .where(eq(schema.accounts.id, accountId))
    .run();
}

function collectUpstreamTokenGroupDetails(tokens: UpstreamApiToken[]): ApiTokenGroupInfo[] {
  const groups = new Map<string, ApiTokenGroupInfo>();
  for (const token of tokens) {
    const value = (token.tokenGroup || token.tokenGroupName || '').trim();
    if (!value) continue;
    const name = (token.tokenGroupName || value).trim() || value;
    const rateMultiplier = token.tokenGroupRateMultiplier;
    const existing = groups.get(value);
    groups.set(value, {
      value,
      name: existing?.name && existing.name !== existing.value ? existing.name : name,
      rateMultiplier: existing?.rateMultiplier ?? (
        typeof rateMultiplier === 'number' && Number.isFinite(rateMultiplier)
          ? rateMultiplier
          : undefined
      ),
    });
  }
  return Array.from(groups.values());
}

async function storeAccountTokenGroupDetailsForAccount(accountId: number, groups: ApiTokenGroupInfo[]) {
  if (groups.length === 0) return;
  const row = await db.select({
    extraConfig: schema.accounts.extraConfig,
  })
    .from(schema.accounts)
    .innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id))
    .where(eq(schema.accounts.id, accountId))
    .get();
  if (!row) return;

  const stored = buildStoredAccountTokenGroups(groups);
  if (!stored) return;
  const nextExtraConfig = mergeAccountExtraConfig(row?.extraConfig, {
    accountTokenGroups: stored,
  });
  await db.update(schema.accounts)
    .set({
      extraConfig: nextExtraConfig,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(schema.accounts.id, accountId))
    .run();
}

function resolveTokenGroupDisplay(input: {
  tokenGroup?: string | null;
  accountExtraConfig?: string | null;
}) {
  const tokenGroup = (input.tokenGroup || '').trim() || 'default';
  const groupInfo = resolveAccountTokenGroupInfo(input.accountExtraConfig, tokenGroup);
  return {
    tokenGroupDisplayName: groupInfo?.name || tokenGroup,
    tokenGroupRateMultiplier: groupInfo?.rateMultiplier ?? null,
  };
}
export async function getPreferredAccountToken(accountId: number) {
  const owner = await db.select().from(schema.accounts).where(eq(schema.accounts.id, accountId)).get();
  if (!owner) return null;
  const tokens = await db.select()
    .from(schema.accountTokens)
    .where(and(eq(schema.accountTokens.accountId, accountId), eq(schema.accountTokens.enabled, true)))
    .all();

  const usableTokens = tokens.filter((token) => isUsableAccountToken(token) && isAccountTokenCurrentIdentity(token, owner));
  if (usableTokens.length === 0) return null;

  const preferred = usableTokens.find((t) => t.isDefault) || usableTokens[0];
  return preferred;
}

async function ensureDefaultTokenForAccountInTransaction(
  accountId: number,
  tokenValue: string,
  options: { name?: string; source?: string; enabled?: boolean; tokenGroup?: string | null } | undefined,
  database: typeof db,
  owner: typeof schema.accounts.$inferSelect,
): Promise<number | null> {
  const normalizedToken = normalizeTokenValue(tokenValue);
  if (!normalizedToken) return null;
  if (isMaskedTokenValue(normalizedToken)) return null;
  const tokenGroup = normalizeTokenGroup(options?.tokenGroup, options?.name) || 'default';

  const now = new Date().toISOString();
  const tokens = await database.select()
    .from(schema.accountTokens)
    .where(eq(schema.accountTokens.accountId, accountId))
    .all();

  const currentTokens = tokens.filter((token) => isAccountTokenCurrentIdentity(token, owner));
  let target = currentTokens.find((t) => t.token === normalizedToken) || null;
  if (!target) {
    const inserted = await database.insert(schema.accountTokens)
      .values({
        accountId,
        accountIdentityRevision: owner.identityRevision,
        name: normalizeTokenName(options?.name, tokens.length + 1),
        token: normalizedToken,
        tokenGroup,
        valueStatus: ACCOUNT_TOKEN_VALUE_STATUS_READY,
        source: options?.source || 'manual',
        enabled: options?.enabled ?? true,
        isDefault: true,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    const insertedId = getInsertedRowId(inserted);
    target = insertedId != null
      ? (await database.select().from(schema.accountTokens).where(eq(schema.accountTokens.id, insertedId)).get()) ?? null
      : null;
    if (!target) return null;
  } else {
    await database.update(schema.accountTokens)
      .set({
        // 默认名称只用于新令牌；已有令牌的名称和分组由同步或显式编辑维护。
        tokenGroup: options?.tokenGroup === undefined ? target.tokenGroup : tokenGroup,
        valueStatus: ACCOUNT_TOKEN_VALUE_STATUS_READY,
        source: options?.source || target.source || 'manual',
        enabled: options?.enabled ?? target.enabled,
        isDefault: true,
        updatedAt: now,
      })
      .where(eq(schema.accountTokens.id, target.id))
      .run();
  }

  if (!(options?.enabled ?? target.enabled)) {
    const preferred = await repairDefaultTokenForDatabase(accountId, database);
    return preferred?.id ?? null;
  }

  await database.update(schema.accountTokens)
    .set({ isDefault: false, updatedAt: now })
    .where(and(eq(schema.accountTokens.accountId, accountId), ne(schema.accountTokens.id, target.id)))
    .run();

  await updateAccountApiToken(accountId, normalizedToken, database);
  return target.id;
}

export async function setDefaultToken(tokenId: number): Promise<boolean> {
  const target = await db.select().from(schema.accountTokens).where(eq(schema.accountTokens.id, tokenId)).get();
  if (!target) return false;
  return withTokenOwnerTransaction(target.accountId, target.accountIdentityRevision, async (database, owner) => {
    const current = await database.select().from(schema.accountTokens).where(eq(schema.accountTokens.id, tokenId)).get();
    if (!current || !isUsableAccountToken(current) || !isAccountTokenCurrentIdentity(current, owner)) return false;
    const now = new Date().toISOString();
    await database.update(schema.accountTokens).set({ isDefault: false, updatedAt: now }).where(eq(schema.accountTokens.accountId, owner.id)).run();
    await database.update(schema.accountTokens).set({ isDefault: true, enabled: true, updatedAt: now }).where(eq(schema.accountTokens.id, tokenId)).run();
    await updateAccountApiToken(owner.id, current.token, database);
    return true;
  });
}

export async function repairDefaultTokenForDatabase(accountId: number, database: typeof db) {
  const tokens = await database.select()
    .from(schema.accountTokens)
    .where(eq(schema.accountTokens.accountId, accountId))
    .all();

  const owner = await database.select().from(schema.accounts).where(eq(schema.accounts.id, accountId)).get();
  if (!owner) return null;
  const enabled = tokens.filter((token) => isUsableAccountToken(token) && isAccountTokenCurrentIdentity(token, owner));
  if (enabled.length === 0) {
    await database.update(schema.accountTokens).set({ isDefault: false }).where(eq(schema.accountTokens.accountId, accountId)).run();
    await updateAccountApiToken(accountId, null, database);
    return null;
  }

  const currentDefault = enabled.find((t) => t.isDefault) || enabled[0];
  const now = new Date().toISOString();

  await database.update(schema.accountTokens)
    .set({ isDefault: false, updatedAt: now })
    .where(eq(schema.accountTokens.accountId, accountId))
    .run();

  await database.update(schema.accountTokens)
    .set({ isDefault: true, enabled: true, updatedAt: now })
    .where(eq(schema.accountTokens.id, currentDefault.id))
    .run();

  await updateAccountApiToken(accountId, currentDefault.token, database);
  return currentDefault;
}

async function syncTokensFromUpstreamInTransaction(accountId: number, upstreamTokens: UpstreamApiToken[], database: typeof db, owner: typeof schema.accounts.$inferSelect, newTokenOptions?: { modelAllowlist: string | null; enabled: boolean }) {
  const now = new Date().toISOString();
  await storeAccountTokenGroupDetailsForAccount(accountId, collectUpstreamTokenGroupDetails(upstreamTokens));
  const existing = await database.select()
    .from(schema.accountTokens)
    .where(and(eq(schema.accountTokens.accountId, accountId), eq(schema.accountTokens.accountIdentityRevision, owner.identityRevision), eq(schema.accountTokens.identityStatus, 'active')))
    .all();

  const createdTokenIds: number[] = [];
  let updated = 0;
  let maskedPending = 0;
  const pendingTokenIds: number[] = [];
  let index = existing.length + 1;

  for (const upstream of upstreamTokens) {
    const tokenValue = normalizeTokenValue(upstream.key);
    if (!tokenValue) continue;
    const tokenName = normalizeTokenName(upstream.name, index);
    const enabled = upstream.enabled ?? true;
    const tokenGroup = normalizeTokenGroup(upstream.tokenGroup, tokenName);
    const nextValueStatus = isMaskedTokenValue(tokenValue)
      ? ACCOUNT_TOKEN_VALUE_STATUS_MASKED_PENDING
      : ACCOUNT_TOKEN_VALUE_STATUS_READY;

    const byToken = existing.find((row) => (
      row.token === tokenValue
      && resolveAccountTokenValueStatus(row) === ACCOUNT_TOKEN_VALUE_STATUS_READY
    ));
    if (byToken) {
      const nextEnabled = byToken.enabled ?? enabled;
      await database.update(schema.accountTokens)
        .set({
          name: tokenName,
          tokenGroup,
          valueStatus: ACCOUNT_TOKEN_VALUE_STATUS_READY,
          source: 'sync',
          enabled: nextEnabled,
          updatedAt: now,
        })
        .where(eq(schema.accountTokens.id, byToken.id))
        .run();
      byToken.name = tokenName;
      byToken.tokenGroup = tokenGroup;
      byToken.valueStatus = ACCOUNT_TOKEN_VALUE_STATUS_READY;
      byToken.enabled = nextEnabled;
      byToken.source = 'sync';
      byToken.updatedAt = now;
      updated++;
      continue;
    }

    const matchingReadyByMaskedValue = nextValueStatus === ACCOUNT_TOKEN_VALUE_STATUS_MASKED_PENDING
      ? existing.filter((row) => (
        resolveAccountTokenValueStatus(row) === ACCOUNT_TOKEN_VALUE_STATUS_READY
        && matchesMaskedTokenValue(row.token, tokenValue)
        && row.name === tokenName
        && sameTokenGroup(row.tokenGroup, row.name, tokenGroup, tokenName)
      ))
      : [];
    const readyMaskedMatch = matchingReadyByMaskedValue.length === 1
      ? matchingReadyByMaskedValue[0]
      : null;
    if (readyMaskedMatch) {
      const nextEnabled = readyMaskedMatch.enabled ?? enabled;
      const staleMaskedPlaceholders = existing.filter((row) => (
        row.id !== readyMaskedMatch.id
        && resolveAccountTokenValueStatus(row) === ACCOUNT_TOKEN_VALUE_STATUS_MASKED_PENDING
        && matchesMaskedTokenValue(row.token, tokenValue)
        && row.name === tokenName
        && sameTokenGroup(row.tokenGroup, row.name, tokenGroup, tokenName)
      ));

      await database.update(schema.accountTokens)
        .set({
          name: tokenName,
          tokenGroup,
          valueStatus: ACCOUNT_TOKEN_VALUE_STATUS_READY,
          source: 'sync',
          enabled: nextEnabled,
          updatedAt: now,
        })
        .where(eq(schema.accountTokens.id, readyMaskedMatch.id))
        .run();
      readyMaskedMatch.name = tokenName;
      readyMaskedMatch.tokenGroup = tokenGroup;
      readyMaskedMatch.valueStatus = ACCOUNT_TOKEN_VALUE_STATUS_READY;
      readyMaskedMatch.enabled = nextEnabled;
      readyMaskedMatch.source = 'sync';
      readyMaskedMatch.updatedAt = now;

      if (staleMaskedPlaceholders.length > 0) {
        for (const placeholder of staleMaskedPlaceholders) {
          await database.delete(schema.accountTokens)
            .where(eq(schema.accountTokens.id, placeholder.id))
            .run();
        }
        for (const placeholder of staleMaskedPlaceholders) {
          const placeholderIndex = existing.findIndex((row) => row.id === placeholder.id);
          if (placeholderIndex >= 0) {
            existing.splice(placeholderIndex, 1);
          }
        }
      }

      updated++;
      continue;
    }

    const matchingPlaceholder = existing.find((row) => (
      isMaskedPendingAccountToken(row)
      && row.name === tokenName
      && sameTokenGroup(row.tokenGroup, row.name, tokenGroup, tokenName)
    ));

    if (matchingPlaceholder) {
      const nextEnabled = nextValueStatus === ACCOUNT_TOKEN_VALUE_STATUS_READY ? enabled : false;
      await database.update(schema.accountTokens)
        .set({
          name: tokenName,
          token: tokenValue,
          tokenGroup,
          valueStatus: nextValueStatus,
          source: 'sync',
          enabled: nextEnabled,
          isDefault: false,
          updatedAt: now,
        })
        .where(eq(schema.accountTokens.id, matchingPlaceholder.id))
        .run();
      matchingPlaceholder.name = tokenName;
      matchingPlaceholder.token = tokenValue;
      matchingPlaceholder.tokenGroup = tokenGroup;
      matchingPlaceholder.valueStatus = nextValueStatus;
      matchingPlaceholder.source = 'sync';
      matchingPlaceholder.enabled = nextEnabled;
      matchingPlaceholder.isDefault = false;
      matchingPlaceholder.updatedAt = now;
      updated++;
      if (nextValueStatus === ACCOUNT_TOKEN_VALUE_STATUS_MASKED_PENDING) {
        maskedPending++;
        pendingTokenIds.push(matchingPlaceholder.id);
      }
      continue;
    }

    const inserted = await database.insert(schema.accountTokens)
      .values({
        accountId,
        accountIdentityRevision: owner.identityRevision,
        name: tokenName,
        token: tokenValue,
        tokenGroup,
        valueStatus: nextValueStatus,
        source: 'sync',
        ...(newTokenOptions ? { modelAllowlist: newTokenOptions.modelAllowlist } : {}),
        enabled: nextValueStatus === ACCOUNT_TOKEN_VALUE_STATUS_READY ? (newTokenOptions?.enabled ?? enabled) : false,
        isDefault: false,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    const insertedId = getInsertedRowId(inserted);
    if (insertedId == null) continue;
    const createdRow = await database.select().from(schema.accountTokens).where(eq(schema.accountTokens.id, insertedId)).get();
    if (!createdRow) continue;

    existing.push(createdRow);
    createdTokenIds.push(createdRow.id);
    index++;
    if (nextValueStatus === ACCOUNT_TOKEN_VALUE_STATUS_MASKED_PENDING) {
      maskedPending++;
      pendingTokenIds.push(createdRow.id);
    }
  }

  const repaired = await repairDefaultTokenForDatabase(accountId, database);

  return {
    created: createdTokenIds.length,
    ...(newTokenOptions ? { createdTokenIds } : {}),
    updated,
    maskedPending,
    pendingTokenIds,
    total: existing.length,
    defaultTokenId: repaired?.id || null,
  };
}

export async function listTokensWithRelations(accountId?: number) {
  const base = db.select()
    .from(schema.accountTokens)
    .innerJoin(schema.accounts, eq(schema.accountTokens.accountId, schema.accounts.id))
    .innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id));

  const rows = accountId
    ? await base.where(eq(schema.accountTokens.accountId, accountId)).all()
    : await base.all();

  return rows
    .filter((row) => !isApiKeyConnection(row.accounts))
    .map((row) => {
    const { token, ...tokenMeta } = row.account_tokens;
    const tokenGroupDisplay = resolveTokenGroupDisplay({
      tokenGroup: row.account_tokens.tokenGroup,
      accountExtraConfig: row.accounts.extraConfig,
    });
    return {
      ...tokenMeta,
      ...tokenGroupDisplay,
      modelAllowlist: readAccountTokenModelAllowlist(tokenMeta.modelAllowlist),
      valueStatus: resolveAccountTokenValueStatus(row.account_tokens),
      tokenMasked: maskToken(token, row.sites.platform),
      account: {
        id: row.accounts.id,
        username: row.accounts.username,
        status: row.accounts.status,
      },
      site: {
        id: row.sites.id,
        name: row.sites.name,
        url: row.sites.url,
        platform: row.sites.platform,
      },
    };
    });
}

export const ACCOUNT_TOKEN_PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;
export const ACCOUNT_TOKEN_PAGE_DEFAULT_PAGE_SIZE = 20;
export const ACCOUNT_TOKEN_PAGE_SORT_FIELDS = ['name', 'tokenGroup', 'createdAt', 'enabled'] as const;
/** 模型预览只回传前 5 个模型名，完整清单留给详情弹窗按需拉取。 */
const ACCOUNT_TOKEN_PAGE_MODELS_PREVIEW_LIMIT = 5;
/** LIKE 转义符统一用 '!'：MySQL 字符串字面量里反斜杠本身也是转义符，跨方言不安全。 */
const ACCOUNT_TOKEN_PAGE_LIKE_ESCAPE = '!';

export type AccountTokenPageSortField = (typeof ACCOUNT_TOKEN_PAGE_SORT_FIELDS)[number];
export type AccountTokenPageOrder = 'asc' | 'desc';

export type AccountTokenPageQuery = {
  page?: unknown;
  pageSize?: unknown;
  q?: unknown;
  accountId?: unknown;
  tokenGroup?: unknown;
  enabled?: unknown;
  sort?: unknown;
  order?: unknown;
};

type NormalizedAccountTokenPageQuery = {
  page: number;
  pageSize: number;
  q: string;
  accountId?: number;
  tokenGroup?: string;
  enabled?: boolean;
  sort: AccountTokenPageSortField;
  order: AccountTokenPageOrder;
};

type AccountTokenPageRowSource = {
  account_tokens: AccountTokenRow;
  accounts: typeof schema.accounts.$inferSelect;
  sites: typeof schema.sites.$inferSelect;
};

function escapeAccountTokenLikePattern(value: string): string {
  return value.replace(/[!%_]/g, (character) => ACCOUNT_TOKEN_PAGE_LIKE_ESCAPE + character);
}

function normalizeAccountTokenPageSize(value: unknown): number {
  const parsed = parsePositiveInteger(value);
  if (parsed !== undefined && (ACCOUNT_TOKEN_PAGE_SIZE_OPTIONS as readonly number[]).includes(parsed)) return parsed;
  return ACCOUNT_TOKEN_PAGE_DEFAULT_PAGE_SIZE;
}

function normalizeAccountTokenPageEnabled(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  return undefined;
}

/** 排序字段只承认真实列；模型数、倍率、健康度都是每页附带计算，进不了 SQL 白名单。 */
function normalizeAccountTokenPageSort(value: unknown): AccountTokenPageSortField {
  const normalized = typeof value === 'string' ? value.trim() : '';
  return ACCOUNT_TOKEN_PAGE_SORT_FIELDS.find((field) => field === normalized) ?? 'createdAt';
}

function normalizeAccountTokenPageOrder(value: unknown): AccountTokenPageOrder {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return normalized === 'asc' ? 'asc' : 'desc';
}

function normalizeAccountTokenPageQuery(input: AccountTokenPageQuery): NormalizedAccountTokenPageQuery {
  const normalized: NormalizedAccountTokenPageQuery = {
    page: parsePositiveInteger(input.page) ?? 1,
    pageSize: normalizeAccountTokenPageSize(input.pageSize),
    q: typeof input.q === 'string' ? input.q.trim() : '',
    sort: normalizeAccountTokenPageSort(input.sort),
    order: normalizeAccountTokenPageOrder(input.order),
  };
  const accountId = parsePositiveInteger(input.accountId);
  if (accountId !== undefined) normalized.accountId = accountId;
  const tokenGroup = typeof input.tokenGroup === 'string' ? input.tokenGroup.trim() : '';
  if (tokenGroup) normalized.tokenGroup = tokenGroup;
  const enabled = normalizeAccountTokenPageEnabled(input.enabled);
  if (enabled !== undefined) normalized.enabled = enabled;
  return normalized;
}

/**
 * API Key 连接的令牌没有 session 令牌语义，必须在 SQL 里排除，
 * 否则 count(*) 会把它们算进 total，分页每页也会缺行。判定口径与
 * accountExtraConfig.isApiKeyConnection 保持一致：session 连接恒为 session，
 * auto 连接看 access_token 是否为空。
 */
function buildAccountTokenPageWhere(query: NormalizedAccountTokenPageQuery): SQL | undefined {
  const conditions: SQL[] = [
    sql`(${schema.accounts.credentialMode} = 'session' or (${schema.accounts.credentialMode} = 'auto' and trim(${schema.accounts.accessToken}) <> ''))`,
  ];
  if (query.accountId !== undefined) {
    conditions.push(eq(schema.accountTokens.accountId, query.accountId));
  }
  if (query.tokenGroup !== undefined) {
    conditions.push(sql`lower(coalesce(nullif(trim(${schema.accountTokens.tokenGroup}), ''), 'default')) = ${query.tokenGroup.toLowerCase()}`);
  }
  if (query.enabled !== undefined) {
    conditions.push(eq(schema.accountTokens.enabled, query.enabled));
  }
  if (query.q) {
    const pattern = `%${escapeAccountTokenLikePattern(query.q.toLowerCase())}%`;
    const search = or(
      sql`lower(${schema.accountTokens.name}) like ${pattern} escape '!'`,
      sql`lower(coalesce(${schema.accountTokens.tokenGroup}, '')) like ${pattern} escape '!'`,
      sql`lower(${schema.accounts.username}) like ${pattern} escape '!'`,
      sql`lower(${schema.sites.name}) like ${pattern} escape '!'`,
    );
    if (search) conditions.push(search);
  }
  return and(...conditions);
}

/** 真实列排序 + id 兜底，保证同一时间戳下翻页顺序稳定。 */
function resolveAccountTokenPageOrderBy(query: NormalizedAccountTokenPageQuery) {
  const direction = query.order === 'asc' ? asc : desc;
  switch (query.sort) {
    case 'name':
      return [direction(schema.accountTokens.name), direction(schema.accountTokens.id)];
    case 'tokenGroup':
      return [direction(schema.accountTokens.tokenGroup), direction(schema.accountTokens.id)];
    case 'enabled':
      return [direction(schema.accountTokens.enabled), direction(schema.accountTokens.id)];
    default:
      return [direction(schema.accountTokens.createdAt), direction(schema.accountTokens.id)];
  }
}

const ACCOUNT_TOKEN_CATALOG_FETCH_CONCURRENCY = 12;
/**
 * 目录拉取不能拖住列表：站点走代理或上游抖动时单个请求能挂满 8 秒超时，
 * 20 行一页会等到 25 秒。这里只等一小段时间，超时就先返回 0 个模型，
 * 让后台继续把目录写进缓存，下次打开列表即可命中。
 */
const ACCOUNT_TOKEN_CATALOG_WAIT_MS = 1200;
/** 列表不等待目录，但后台请求本身要留足时间：慢代理下 8 秒常常不够 20 行目录。 */
const ACCOUNT_TOKEN_CATALOG_FETCH_TIMEOUT_MS = 20000;
/** 逐个令牌探测同样不阻塞首屏：超时就先按「暂无模型信息」渲染，后台结果进缓存。 */
const ACCOUNT_TOKEN_PROBE_WAIT_MS = 1200;
/** 打开模型详情时用户已在等这一屏，可以多给一点时间，避免弹窗里先空一次。 */
const ACCOUNT_TOKEN_DETAIL_WAIT_MS = 4000;

function waitWithin<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

function buildCatalogInput(row: AccountTokenPageRowSource) {
  return {
    site: { id: row.sites.id, url: row.sites.url, platform: row.sites.platform },
    // apikey 连接没有 accessToken，凭证在 apiToken 上；两个都传，缺少任意一个都可能拉不到目录。
    account: {
      id: row.accounts.id,
      accessToken: row.accounts.accessToken,
      apiToken: row.accounts.apiToken,
    },
    modelName: '',
  };
}

/**
 * 令牌的模型数完全由定价目录推导，而该缓存过去只在代理计费时被动填充：
 * 服务重启后目录为空，列表会整页显示 0 个模型。这里按账号去重先读缓存，
 * 未命中且账号与站点都可用时才向上游拉一次（并发受限），失败按无目录处理。
 */
async function resolveTokenModelCatalogs(
  rows: AccountTokenPageRowSource[],
  waitMs: number = ACCOUNT_TOKEN_CATALOG_WAIT_MS,
) {
  const uniqueByAccount = new Map<number, AccountTokenPageRowSource>();
  for (const row of rows) {
    if (!uniqueByAccount.has(row.accounts.id)) uniqueByAccount.set(row.accounts.id, row);
  }
  const catalogs = new Map<number, ReturnType<typeof getCachedModelPricingCatalog>>();
  await mapWithConcurrency(
    [...uniqueByAccount.values()],
    ACCOUNT_TOKEN_CATALOG_FETCH_CONCURRENCY,
    async (row) => {
      const input = buildCatalogInput(row);
      const cached = getCachedModelPricingCatalog(input);
      if (cached || row.accounts.status !== 'active' || row.sites.status !== 'active') {
        catalogs.set(row.accounts.id, cached);
        return null;
      }
      const fetched = await waitWithin(
        fetchModelPricingCatalog(input, { timeoutMs: ACCOUNT_TOKEN_CATALOG_FETCH_TIMEOUT_MS }).catch(() => null),
        waitMs,
      );
      catalogs.set(row.accounts.id, fetched);
      return null;
    },
  );
  return catalogs;
}

/**
 * 没有定价目录的平台（例如 sub2api）改用逐个令牌探测：拿令牌自己的 key 问上游
 * 「这个 key 能用哪些模型」。只对目录缺失的行探测，且并发受限、结果带 TTL 缓存。
 */
async function resolveProbedTokenModels(
  rows: AccountTokenPageRowSource[],
  catalogByAccount: Map<number, ReturnType<typeof getCachedModelPricingCatalog>>,
  waitMs: number = ACCOUNT_TOKEN_PROBE_WAIT_MS,
) {
  const candidates: Array<Parameters<typeof probeTokenModelsByTokenId>[0][number]> = [];
  for (const row of rows) {
    if (catalogByAccount.get(row.accounts.id)) continue;
    if (!supportsTokenModelProbe(row.sites.platform)) continue;
    // 站点停用时探测只会白等；账号过期不代表它的 key 失效，仍然探测。
    if (row.sites.status !== 'active') continue;
    candidates.push({
      tokenId: row.account_tokens.id,
      platform: row.sites.platform,
      siteUrl: row.sites.url,
      token: row.account_tokens.token,
      group: (row.account_tokens.tokenGroup || '').trim() || 'default',
    });
  }
  if (candidates.length === 0) return new Map<number, string[] | null>();
  return (await waitWithin(probeTokenModelsByTokenId(candidates), waitMs))
    ?? new Map<number, string[] | null>();
}

function resolveAvailableModelsForRow(
  row: AccountTokenPageRowSource,
  input: {
    catalog: ReturnType<typeof getCachedModelPricingCatalog>;
    groupInfo: ApiTokenGroupInfo | null;
    tokenGroup: string;
    probedModels: string[] | null | undefined;
  },
): string[] {
  // 探测结果本身已按该令牌所属分组裁剪过，直接套允许清单即可。
  if (input.probedModels && input.probedModels.length > 0) {
    return resolveAccountTokenAvailableModels({
      allowlist: row.account_tokens.modelAllowlist,
      groupValue: TOKEN_MODEL_PROBE_GROUP,
      models: input.probedModels.map((modelName) => ({ modelName, enableGroups: [TOKEN_MODEL_PROBE_GROUP] })),
    });
  }
  return resolveAccountTokenAvailableModels({
    allowlist: row.account_tokens.modelAllowlist,
    groupValue: input.tokenGroup,
    groupAliases: [input.groupInfo?.value, input.groupInfo?.name],
    models: input.catalog ? input.catalog.models : null,
  });
}

/** 每页只做批量读取：分组快照 + 定价目录（缓存命中或按需拉取）；仅无定价接口的平台逐个令牌探测。 */
async function buildAccountTokenPageItems(rows: AccountTokenPageRowSource[]) {
  if (rows.length === 0) return [];

  const snapshotView = await getAccountTokenGroupSnapshotView();
  const groupsByAccount = new Map<number, ApiTokenGroupInfo[]>();
  for (const snapshot of snapshotView.snapshots) {
    groupsByAccount.set(snapshot.accountId, snapshot.groups);
  }
  const staleAccountIds = new Set(snapshotView.staleAccountIds);

  // 目录拉取与令牌探测互不依赖：探测候选只看「缓存里有没有目录」，
  // 所以并行发出，慢站点下首屏等待时间从两段叠加变成取较长的一段。
  const cachedCatalogByAccount = new Map<number, ReturnType<typeof getCachedModelPricingCatalog>>();
  for (const row of rows) {
    if (cachedCatalogByAccount.has(row.accounts.id)) continue;
    cachedCatalogByAccount.set(row.accounts.id, getCachedModelPricingCatalog(buildCatalogInput(row)));
  }
  const [catalogByAccount, probedByTokenId] = await Promise.all([
    resolveTokenModelCatalogs(rows),
    resolveProbedTokenModels(rows, cachedCatalogByAccount),
  ]);

  return rows.map((row) => {
    const { token, ...tokenMeta } = row.account_tokens;
    const accountId = row.accounts.id;
    const tokenGroup = (tokenMeta.tokenGroup || '').trim() || 'default';
    const groups = groupsByAccount.get(accountId) ?? [];
    const groupInfo = groups.find((group) => (group.value || '').trim() === tokenGroup
      || (group.name || '').trim() === tokenGroup) ?? null;
    const allowlistPolicy = parseAccountTokenModelAllowlist(tokenMeta.modelAllowlist);
    const catalog = catalogByAccount.get(accountId) ?? null;
    const availableModels = resolveAvailableModelsForRow(row, {
      catalog,
      groupInfo,
      tokenGroup,
      probedModels: probedByTokenId.get(tokenMeta.id),
    });
    // 目录与探测都可能还没回来（上游慢），这时 0 只是「暂时没有」，前端据此静默重试。
    const modelStatus = catalog
      || (probedByTokenId.get(tokenMeta.id)?.length ?? 0) > 0
      || allowlistPolicy.invalid
      ? 'ready'
      : 'pending';

    return {
      ...tokenMeta,
      tokenGroupDisplayName: groupInfo?.name || resolveTokenGroupDisplay({
        tokenGroup: row.account_tokens.tokenGroup,
        accountExtraConfig: row.accounts.extraConfig,
      }).tokenGroupDisplayName,
      groupRatio: groupInfo?.rateMultiplier ?? null,
      stale: staleAccountIds.has(accountId) || groups.length === 0,
      modelAllowlist: allowlistPolicy.models,
      allowlistInvalid: allowlistPolicy.invalid,
      modelCount: availableModels.length,
      modelsPreview: availableModels.slice(0, ACCOUNT_TOKEN_PAGE_MODELS_PREVIEW_LIMIT),
      modelStatus,
      valueStatus: resolveAccountTokenValueStatus(row.account_tokens),
      tokenMasked: maskToken(token, row.sites.platform),
      account: {
        id: accountId,
        username: row.accounts.username,
        status: row.accounts.status,
      },
      site: {
        id: row.sites.id,
        name: row.sites.name,
        url: row.sites.url,
        platform: row.sites.platform,
      },
    };
  });
}

export async function listAccountTokensPage(input: AccountTokenPageQuery = {}) {
  const query = normalizeAccountTokenPageQuery(input);
  const where = buildAccountTokenPageWhere(query);
  const countRow = await db.select({ total: sql<number>`count(*)` })
    .from(schema.accountTokens)
    .innerJoin(schema.accounts, eq(schema.accountTokens.accountId, schema.accounts.id))
    .innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id))
    .where(where)
    .get();
  const total = Number(countRow?.total ?? 0);
  const pageCount = total > 0 ? Math.ceil(total / query.pageSize) : 1;
  const page = Math.min(query.page, pageCount);
  const offset = (page - 1) * query.pageSize;

  const rows: AccountTokenPageRowSource[] = total === 0 ? [] : await db.select()
    .from(schema.accountTokens)
    .innerJoin(schema.accounts, eq(schema.accountTokens.accountId, schema.accounts.id))
    .innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id))
    .where(where)
    .orderBy(...resolveAccountTokenPageOrderBy(query))
    .limit(query.pageSize)
    .offset(offset)
    .all();

  const items = await buildAccountTokenPageItems(rows);

  return {
    items,
    total,
    page,
    pageSize: query.pageSize,
    hasMore: offset + items.length < total,
  };
}

export const ACCOUNT_TOKEN_MODEL_PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;
export const ACCOUNT_TOKEN_MODEL_DEFAULT_PAGE_SIZE = 20;

export type AccountTokenModelPageQuery = {
  q?: unknown;
  page?: unknown;
  pageSize?: unknown;
};

function normalizeAccountTokenModelPageSize(value: unknown): number {
  const parsed = parsePositiveInteger(value);
  if (parsed !== undefined && (ACCOUNT_TOKEN_MODEL_PAGE_SIZE_OPTIONS as readonly number[]).includes(parsed)) return parsed;
  return ACCOUNT_TOKEN_MODEL_DEFAULT_PAGE_SIZE;
}

/** 令牌可用模型详情：与列表的 modelCount 共用同一解析口径，只在这里分页与搜索。 */
export async function listAccountTokenModelsPage(tokenId: number, input: AccountTokenModelPageQuery = {}) {
  const id = parsePositiveInteger(tokenId);
  if (id === undefined) return null;
  const row: AccountTokenPageRowSource | undefined = await db.select()
    .from(schema.accountTokens)
    .innerJoin(schema.accounts, eq(schema.accountTokens.accountId, schema.accounts.id))
    .innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id))
    .where(eq(schema.accountTokens.id, id))
    .get();
  if (!row) return null;

  const tokenGroup = (row.account_tokens.tokenGroup || '').trim() || 'default';
  const snapshotView = await getAccountTokenGroupSnapshotView();
  const groups = snapshotView.snapshots.find((snapshot) => snapshot.accountId === row.accounts.id)?.groups ?? [];
  const groupInfo = groups.find((group) => (group.value || '').trim() === tokenGroup
    || (group.name || '').trim() === tokenGroup) ?? null;
  const catalogs = await resolveTokenModelCatalogs([row], ACCOUNT_TOKEN_DETAIL_WAIT_MS);
  const catalog = catalogs.get(row.accounts.id) ?? null;
  const probedByTokenId = await resolveProbedTokenModels([row], catalogs, ACCOUNT_TOKEN_DETAIL_WAIT_MS);
  const availableModels = resolveAvailableModelsForRow(row, {
    catalog,
    groupInfo,
    tokenGroup,
    probedModels: probedByTokenId.get(row.account_tokens.id),
  }).slice().sort((left, right) => left.localeCompare(right));

  const q = typeof input.q === 'string' ? input.q.trim().toLowerCase() : '';
  const matched = q ? availableModels.filter((name) => name.toLowerCase().includes(q)) : availableModels;
  const pageSize = normalizeAccountTokenModelPageSize(input.pageSize);
  const requestedPage = parsePositiveInteger(input.page) ?? 1;
  const pageCount = matched.length > 0 ? Math.ceil(matched.length / pageSize) : 1;
  const page = Math.min(requestedPage, pageCount);
  const offset = (page - 1) * pageSize;
  const items = matched.slice(offset, offset + pageSize);
  const allowlistPolicy = parseAccountTokenModelAllowlist(row.account_tokens.modelAllowlist);

  return {
    tokenId: row.account_tokens.id,
    tokenName: row.account_tokens.name,
    tokenGroup,
    groupRatio: groupInfo?.rateMultiplier ?? null,
    stale: snapshotView.staleAccountIds.includes(row.accounts.id) || groups.length === 0,
    allowlistInvalid: allowlistPolicy.invalid,
    items,
    total: matched.length,
    page,
    pageSize,
    hasMore: offset + items.length < matched.length,
  };
}
export { withTokenOwnerTransaction };

export function ensureDefaultTokenForAccount(accountId: number, tokenValue: string, options?: { name?: string; source?: string; enabled?: boolean; tokenGroup?: string | null; expectedIdentityRevision?: number }): Promise<number | null> {
  return withTokenOwnerTransaction(accountId, options?.expectedIdentityRevision, (database, owner) => ensureDefaultTokenForAccountInTransaction(accountId, tokenValue, options, database, owner));
}

export function repairDefaultToken(accountId: number) {
  return withTokenOwnerTransaction(accountId, undefined, (database) => repairDefaultTokenForDatabase(accountId, database));
}

export function syncTokensFromUpstream(accountId: number, upstreamTokens: UpstreamApiToken[], expectedIdentityRevision?: number, newTokenOptions?: { modelAllowlist: string | null; enabled: boolean }) {
  return withTokenOwnerTransaction(accountId, expectedIdentityRevision, (database, owner) => syncTokensFromUpstreamInTransaction(accountId, upstreamTokens, database, owner, newTokenOptions));
}
