import { and, eq, inArray, notInArray } from 'drizzle-orm';
import { config } from '../config.js';
import { db, runtimeDbDialect, schema } from '../db/index.js';
import { mapWithConcurrency } from '../shared/async.js';
import { errorMessage } from '../shared/errors.js';
import { isApiKeyConnection } from './accountExtraConfig.js';
import { getAccountTokenGroupSnapshotView } from './accountTokenGroupService.js';
import { listAccountTokenGroupModels } from './accountTokenModelPolicy.js';
import { probeTokenModelsByTokenId, supportsTokenModelProbe } from './accountTokenModelProbeService.js';
import { fetchModelPricingCatalog } from './modelPricingService.js';
import type { ApiTokenGroupInfo } from './platforms/base.js';

/**
 * 「账号 × 分组」的模型清单落库层。
 *
 * 列表、分组页、模型详情都只读这张表，请求链路不再等上游；真正拉目录/探测的上游
 * 请求全部交给 accountGroupModelRefreshScheduler 在后台按设置周期执行。这样即使
 * 站点走慢代理、单个目录要 20 秒，也只影响后台任务，不影响页面。
 */

export const ACCOUNT_GROUP_MODEL_STATUSES = ['ready', 'failed', 'unsupported'] as const;
export type AccountGroupModelStatus = (typeof ACCOUNT_GROUP_MODEL_STATUSES)[number];
export type AccountGroupModelSource = 'pricing' | 'probe';

/** 后台刷新同时处理的账号数：上游多为慢代理，太高只会一起超时。 */
export const ACCOUNT_GROUP_MODEL_REFRESH_CONCURRENCY = 4;
/** 单个账号拉定价目录的超时：慢代理下 8 秒不够，20 秒实测能覆盖大多数站点。 */
export const ACCOUNT_GROUP_MODEL_FETCH_TIMEOUT_MS = 20_000;
/** 失败结果的重试冷却：别让一个挂掉的站点每轮都占满并发。 */
export const ACCOUNT_GROUP_MODEL_FAILURE_RETRY_MS = 5 * 60 * 1000;
const DEFAULT_GROUP_VALUE = 'default';

export type AccountGroupModelRecord = {
  accountId: number;
  groupValue: string;
  models: string[];
  status: AccountGroupModelStatus;
  source: AccountGroupModelSource;
  errorMessage: string | null;
  fetchedAt: string | null;
};

type AccountGroupModelRow = typeof schema.accountGroupModels.$inferSelect;
type AccountSiteRow = {
  accounts: typeof schema.accounts.$inferSelect;
  sites: typeof schema.sites.$inferSelect;
};
type TokenGroupRow = {
  id: number;
  token: string;
  tokenGroup: string | null;
  valueStatus: string | null;
  enabled: boolean | null;
};

/** 当前生效的模型目录刷新周期，来自设置项（分钟）。 */
export function resolveAccountGroupModelTtlMs(): number {
  return Math.max(5, Math.trunc(config.accountTokenModelRefreshIntervalMinutes || 60)) * 60 * 1000;
}

function normalizeGroupValue(value: string | null | undefined): string {
  return (value ?? '').trim() || DEFAULT_GROUP_VALUE;
}

function parseStoredModels(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    return [];
  }
}

function toRecord(row: AccountGroupModelRow): AccountGroupModelRecord {
  const status = (ACCOUNT_GROUP_MODEL_STATUSES as readonly string[]).includes(row.status)
    ? (row.status as AccountGroupModelStatus)
    : 'failed';
  return {
    accountId: row.accountId,
    groupValue: row.groupValue,
    models: parseStoredModels(row.models),
    status,
    source: row.source === 'probe' ? 'probe' : 'pricing',
    errorMessage: row.errorMessage ?? null,
    fetchedAt: row.fetchedAt ?? null,
  };
}

/** 读取落库结果，按账号归组成 Map；accountIds 为空时读全量。 */
export async function listAccountGroupModelRecords(
  accountIds?: readonly number[],
): Promise<Map<number, Map<string, AccountGroupModelRecord>>> {
  const ids = accountIds ? [...new Set(accountIds.filter((id) => Number.isFinite(id)))] : null;
  if (ids && ids.length === 0) return new Map();
  const query = db.select().from(schema.accountGroupModels);
  const rows = ids
    ? await query.where(inArray(schema.accountGroupModels.accountId, ids)).all()
    : await query.all();
  const map = new Map<number, Map<string, AccountGroupModelRecord>>();
  for (const row of rows) {
    let groups = map.get(row.accountId);
    if (!groups) {
      groups = new Map();
      map.set(row.accountId, groups);
    }
    groups.set(row.groupValue, toRecord(row));
  }
  return map;
}

export async function getAccountGroupModelRecord(
  accountId: number,
  groupValue: string,
): Promise<AccountGroupModelRecord | null> {
  const row = await db.select()
    .from(schema.accountGroupModels)
    .where(and(
      eq(schema.accountGroupModels.accountId, accountId),
      eq(schema.accountGroupModels.groupValue, groupValue),
    ))
    .get();
  return row ? toRecord(row) : null;
}

export type AccountGroupModelRefreshSummary = {
  scannedAccounts: number;
  refreshedAccounts: number;
  writtenGroups: number;
  readyGroups: number;
  failedGroups: number;
  unsupportedGroups: number;
  durationMs: number;
};

let activeRefresh: Promise<AccountGroupModelRefreshSummary> | null = null;
let lastRefreshAt: number | null = null;

export function isAccountGroupModelRefreshRunning(): boolean {
  return activeRefresh !== null;
}

export function getAccountGroupModelRefreshState(): { refreshing: boolean; lastRefreshAt: number | null } {
  return { refreshing: activeRefresh !== null, lastRefreshAt };
}

export async function waitForAccountGroupModelRefresh(): Promise<void> {
  while (activeRefresh) {
    await activeRefresh.catch(() => undefined);
  }
}

export function resetAccountGroupModelRefreshStateForTests(): void {
  activeRefresh = null;
  lastRefreshAt = null;
  lastRequestAt = 0;
}

/** 测试用：只重置「页面触发补刷」的节流时间戳。 */
export function resetRequestStateForTests(): void {
  lastRequestAt = 0;
}

function isTokenUsable(token: TokenGroupRow): boolean {
  return token.valueStatus !== 'masked_pending' && token.token.trim().length > 0;
}

function pickGroupToken(tokens: TokenGroupRow[], groupValue: string): TokenGroupRow | null {
  const candidates = tokens.filter((token) => isTokenUsable(token) && normalizeGroupValue(token.tokenGroup) === groupValue);
  if (candidates.length === 0) return null;
  const enabled = candidates.find((token) => token.enabled !== false);
  return enabled ?? candidates[0];
}

async function listAccountSiteRows(accountIds?: readonly number[]): Promise<AccountSiteRow[]> {
  const ids = accountIds ? [...new Set(accountIds)] : null;
  if (ids && ids.length === 0) return [];
  const query = db.select()
    .from(schema.accounts)
    .innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id));
  return ids
    ? await query.where(inArray(schema.accounts.id, ids)).all()
    : await query.all();
}

async function listTokenRowsByAccount(accountIds: readonly number[]): Promise<Map<number, TokenGroupRow[]>> {
  const map = new Map<number, TokenGroupRow[]>();
  if (accountIds.length === 0) return map;
  const rows = await db.select({
    id: schema.accountTokens.id,
    accountId: schema.accountTokens.accountId,
    token: schema.accountTokens.token,
    tokenGroup: schema.accountTokens.tokenGroup,
    valueStatus: schema.accountTokens.valueStatus,
    enabled: schema.accountTokens.enabled,
  })
    .from(schema.accountTokens)
    .where(inArray(schema.accountTokens.accountId, [...accountIds]))
    .all();
  for (const row of rows) {
    const list = map.get(row.accountId) ?? [];
    list.push(row);
    map.set(row.accountId, list);
  }
  return map;
}

function resolveGroupTargets(
  groups: readonly ApiTokenGroupInfo[],
  tokens: readonly TokenGroupRow[],
): { values: string[]; infoByValue: Map<string, ApiTokenGroupInfo> } {
  const infoByValue = new Map<string, ApiTokenGroupInfo>();
  for (const group of groups) {
    const value = (group.value || '').trim();
    if (value) infoByValue.set(value, group);
  }
  const values = new Set<string>(infoByValue.keys());
  for (const token of tokens) values.add(normalizeGroupValue(token.tokenGroup));
  return { values: [...values], infoByValue };
}

function isRecordFresh(record: AccountGroupModelRecord, now: number, ttlMs: number): boolean {
  if (!record.fetchedAt) return false;
  const fetchedAt = Date.parse(record.fetchedAt);
  if (!Number.isFinite(fetchedAt)) return false;
  const window = record.status === 'failed'
    ? Math.min(ttlMs, ACCOUNT_GROUP_MODEL_FAILURE_RETRY_MS)
    : ttlMs;
  return now - fetchedAt < window;
}

function buildCatalogInput(row: AccountSiteRow) {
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

async function persistRecords(
  row: AccountSiteRow,
  records: AccountGroupModelRecord[],
  targetGroups: readonly string[],
): Promise<void> {
  const nowIso = new Date().toISOString();
  for (const record of records) {
    const values = {
      accountId: row.accounts.id,
      siteId: row.sites.id,
      groupValue: record.groupValue,
      models: JSON.stringify(record.models),
      modelCount: record.models.length,
      source: record.source,
      status: record.status,
      errorMessage: record.errorMessage,
      fetchedAt: record.fetchedAt ?? nowIso,
      updatedAt: nowIso,
    };
    const insert = db.insert(schema.accountGroupModels).values(values) as unknown as {
      onDuplicateKeyUpdate: (input: { set: Record<string, unknown> }) => { run: () => Promise<unknown> };
      onConflictDoUpdate: (input: { target: unknown[]; set: Record<string, unknown> }) => { run: () => Promise<unknown> };
    };
    if (runtimeDbDialect === 'mysql') {
      await insert.onDuplicateKeyUpdate({
        set: {
          siteId: values.siteId,
          models: values.models,
          modelCount: values.modelCount,
          source: values.source,
          status: values.status,
          errorMessage: values.errorMessage,
          fetchedAt: values.fetchedAt,
          updatedAt: values.updatedAt,
        },
      }).run();
      continue;
    }
    await insert.onConflictDoUpdate({
      target: [schema.accountGroupModels.accountId, schema.accountGroupModels.groupValue],
      set: {
        siteId: values.siteId,
        models: values.models,
        modelCount: values.modelCount,
        source: values.source,
        status: values.status,
        errorMessage: values.errorMessage,
        fetchedAt: values.fetchedAt,
        updatedAt: values.updatedAt,
      },
    }).run();
  }

  // 分组已从上游消失时清掉旧行，否则令牌页会一直显示已不存在分组的历史模型数。
  const scope = eq(schema.accountGroupModels.accountId, row.accounts.id);
  const where = targetGroups.length > 0
    ? and(scope, notInArray(schema.accountGroupModels.groupValue, [...targetGroups]))
    : scope;
  await db.delete(schema.accountGroupModels).where(where).run();
}

async function refreshOneAccount(
  row: AccountSiteRow,
  input: {
    tokens: TokenGroupRow[];
    groups: readonly ApiTokenGroupInfo[];
    existing: Map<string, AccountGroupModelRecord>;
    force: boolean;
    now: number;
    ttlMs: number;
  },
): Promise<AccountGroupModelRecord[]> {
  const { values: targetGroups, infoByValue } = resolveGroupTargets(input.groups, input.tokens);
  if (targetGroups.length === 0) return [];

  const pending = input.force
    ? targetGroups
    : targetGroups.filter((groupValue) => {
      const record = input.existing.get(groupValue);
      return !record || !isRecordFresh(record, input.now, input.ttlMs);
    });
  if (pending.length === 0) return [];

  const records: AccountGroupModelRecord[] = [];
  const fetchedAt = new Date().toISOString();
  const probePlatform = supportsTokenModelProbe(row.sites.platform);

  if (probePlatform) {
    // sub2api 没有定价接口，只能拿分组里的一个令牌问上游「这个 key 能用哪些模型」。
    const candidates = pending
      .map((groupValue) => ({ groupValue, token: pickGroupToken(input.tokens, groupValue) }))
      .filter((candidate): candidate is { groupValue: string; token: TokenGroupRow } => candidate.token !== null);
    const probed = candidates.length > 0
      ? await probeTokenModelsByTokenId(candidates.map((candidate) => ({
        tokenId: candidate.token.id,
        platform: row.sites.platform,
        siteUrl: row.sites.url,
        token: candidate.token.token,
        group: candidate.groupValue,
      })))
      : new Map<number, string[] | null>();
    for (const groupValue of pending) {
      const candidate = candidates.find((item) => item.groupValue === groupValue);
      if (!candidate) {
        records.push({
          accountId: row.accounts.id,
          groupValue,
          models: [],
          status: 'failed',
          source: 'probe',
          errorMessage: '该分组没有可用令牌，无法探测模型',
          fetchedAt,
        });
        continue;
      }
      const models = probed.get(candidate.token.id);
      if (!models) {
        records.push({
          accountId: row.accounts.id,
          groupValue,
          models: [],
          status: 'failed',
          source: 'probe',
          errorMessage: '上游未返回该分组的模型',
          fetchedAt,
        });
        continue;
      }
      records.push({
        accountId: row.accounts.id,
        groupValue,
        models: [...new Set(models)].sort((left, right) => left.localeCompare(right)),
        status: 'ready',
        source: 'probe',
        errorMessage: null,
        fetchedAt,
      });
    }
    return records;
  }

  const catalog = await fetchModelPricingCatalog(buildCatalogInput(row), {
    timeoutMs: ACCOUNT_GROUP_MODEL_FETCH_TIMEOUT_MS,
  }).catch(() => null);
  if (!catalog) {
    for (const groupValue of pending) {
      records.push({
        accountId: row.accounts.id,
        groupValue,
        models: [],
        status: 'unsupported',
        source: 'pricing',
        errorMessage: '未获取到上游模型目录',
        fetchedAt,
      });
    }
    return records;
  }

  for (const groupValue of pending) {
    const info = infoByValue.get(groupValue);
    const models = listAccountTokenGroupModels({
      groupValue,
      groupAliases: [info?.name],
      models: catalog.models,
    });
    records.push({
      accountId: row.accounts.id,
      groupValue,
      models: [...new Set(models)].sort((left, right) => left.localeCompare(right)),
      status: 'ready',
      source: 'pricing',
      errorMessage: null,
      fetchedAt,
    });
  }
  return records;
}

async function runRefresh(options: {
  accountIds?: readonly number[];
  force?: boolean;
  now?: number;
}): Promise<AccountGroupModelRefreshSummary> {
  const startedAt = Date.now();
  const now = options.now ?? startedAt;
  const ttlMs = resolveAccountGroupModelTtlMs();
  const rows = (await listAccountSiteRows(options.accountIds))
    .filter((row) => row.accounts && row.sites)
    .filter((row) => !isApiKeyConnection(row.accounts))
    // 站点停用时不发上游请求：旧结果继续展示，等站点恢复后再刷新。
    .filter((row) => row.sites.status === 'active');

  const accountIds = rows.map((row) => row.accounts.id);
  const [snapshotView, tokensByAccount, existingByAccount] = await Promise.all([
    getAccountTokenGroupSnapshotView({ ttlMs, now }),
    listTokenRowsByAccount(accountIds),
    listAccountGroupModelRecords(accountIds),
  ]);
  const groupsByAccount = new Map<number, ApiTokenGroupInfo[]>();
  for (const snapshot of snapshotView.snapshots) {
    groupsByAccount.set(snapshot.accountId, snapshot.groups);
  }

  let refreshedAccounts = 0;
  let writtenGroups = 0;
  let readyGroups = 0;
  let failedGroups = 0;
  let unsupportedGroups = 0;

  await mapWithConcurrency(rows, ACCOUNT_GROUP_MODEL_REFRESH_CONCURRENCY, async (row) => {
    const accountId = row.accounts.id;
    try {
      const { values: targetGroups } = resolveGroupTargets(groupsByAccount.get(accountId) ?? [], tokensByAccount.get(accountId) ?? []);
      const records = await refreshOneAccount(row, {
        tokens: tokensByAccount.get(accountId) ?? [],
        groups: groupsByAccount.get(accountId) ?? [],
        existing: existingByAccount.get(accountId) ?? new Map(),
        force: options.force === true,
        now,
        ttlMs,
      });
      if (records.length === 0) return null;
      await persistRecords(row, records, targetGroups);
      refreshedAccounts += 1;
      writtenGroups += records.length;
      for (const record of records) {
        if (record.status === 'ready') readyGroups += 1;
        else if (record.status === 'unsupported') unsupportedGroups += 1;
        else failedGroups += 1;
      }
    } catch (error) {
      console.warn(`[account-group-models] 账号 ${accountId} 刷新失败: ${errorMessage(error, 'unknown error')}`);
    }
    return null;
  });

  lastRefreshAt = Date.now();
  return {
    scannedAccounts: rows.length,
    refreshedAccounts,
    writtenGroups,
    readyGroups,
    failedGroups,
    unsupportedGroups,
    durationMs: Date.now() - startedAt,
  };
}

const REQUEST_THROTTLE_MS = 30_000;
let lastRequestAt = 0;

/**
 * 页面发现某些账号还没有落库结果时调用：只在对应用户可见账号上补一次，
 * 30 秒内最多触发一次，避免每次翻页都打一轮上游。
 */
export function requestAccountGroupModelRefresh(accountIds: readonly number[]): void {
  if (accountIds.length === 0) return;
  const now = Date.now();
  if (activeRefresh || now - lastRequestAt < REQUEST_THROTTLE_MS) return;
  lastRequestAt = now;
  void startAccountGroupModelRefresh({ accountIds });
}

/** 启动一轮后台刷新；已有任务在跑时直接复用，绝不并发跑两轮。 */
export function startAccountGroupModelRefresh(options: {
  accountIds?: readonly number[];
  force?: boolean;
  now?: number;
} = {}): Promise<AccountGroupModelRefreshSummary> {
  if (activeRefresh) return activeRefresh;
  activeRefresh = runRefresh(options)
    .then((summary) => {
      if (summary.writtenGroups > 0) {
        console.log(
          `[account-group-models] refreshed ${summary.refreshedAccounts}/${summary.scannedAccounts} accounts, ${summary.writtenGroups} groups (ready ${summary.readyGroups}, failed ${summary.failedGroups}, unsupported ${summary.unsupportedGroups}) in ${summary.durationMs}ms`,
        );
      }
      return summary;
    })
    .catch((error) => {
      console.warn(`[account-group-models] refresh failed: ${errorMessage(error, 'unknown error')}`);
      return {
        scannedAccounts: 0,
        refreshedAccounts: 0,
        writtenGroups: 0,
        readyGroups: 0,
        failedGroups: 0,
        unsupportedGroups: 0,
        durationMs: 0,
      };
    })
    .finally(() => {
      activeRefresh = null;
    });
  return activeRefresh;
}
