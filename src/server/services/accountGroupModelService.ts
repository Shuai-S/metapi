import { and, eq, inArray } from 'drizzle-orm';
import { config } from '../config.js';
import { db, runtimeDbDialect, schema } from '../db/index.js';
import { mapWithConcurrency } from '../shared/async.js';
import { errorMessage } from '../shared/errors.js';
import { loadAccountTokenGroupSnapshotIndex, type AccountSiteRow } from './accountTokenGroupSnapshot.js';
import { listAccountTokenGroupModels } from './accountTokenModelPolicy.js';
import {
  probeTokenModelsByTokenId,
  supportsTokenModelProbe,
  type TokenModelProbeOutcome,
} from './accountTokenModelProbeService.js';
import {
  listAccountTokenGroupCatalogs,
  type AccountTokenGroupCatalogRow,
} from './accountTokenGroupCatalogService.js';
import { fetchModelPricingCatalog } from './modelPricingService.js';
import type { ApiTokenGroupInfo } from './platforms/base.js';

/**
 * 「账号 × 分组」的模型清单落库层。
 *
 * 列表、分组页、模型详情都只读这张表，请求链路不再等上游；真正拉目录/探测的上游
 * 请求全部交给 accountGroupModelRefreshScheduler 在后台按设置周期执行。这样即使
 * 站点走慢代理、单个目录要 20 秒，也只影响后台任务，不影响页面。
 */

export const ACCOUNT_GROUP_MODEL_STATUSES = ['ready', 'stale', 'failed', 'unsupported'] as const;
export type AccountGroupModelStatus = (typeof ACCOUNT_GROUP_MODEL_STATUSES)[number];
export type AccountGroupModelSource = 'pricing' | 'probe';

/** 后台刷新同时处理的账号数：上游多为慢代理，太高只会一起超时。 */
export const ACCOUNT_GROUP_MODEL_REFRESH_CONCURRENCY = 4;
/** 单个账号拉定价目录的超时：慢代理下 8 秒不够，20 秒实测能覆盖大多数站点。 */
export const ACCOUNT_GROUP_MODEL_FETCH_TIMEOUT_MS = 20_000;
/** 失败结果的重试冷却：别让一个挂掉的站点每轮都占满并发。 */
export const ACCOUNT_GROUP_MODEL_FAILURE_RETRY_MS = 30 * 60 * 1000;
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
type TokenGroupRow = {
  id: number;
  token: string;
  tokenGroup: string | null;
  valueStatus: string | null;
  enabled: boolean | null;
};

/** 当前生效的模型目录刷新周期，来自设置项（分钟）。 */
export function resolveAccountGroupModelTtlMs(): number {
  return Math.max(5, Math.trunc(config.accountTokenModelRefreshIntervalMinutes || 360)) * 60 * 1000;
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
  /** 本次没问出结果、但保留了上次成功清单的分组数。 */
  staleGroups: number;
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
  clearPendingAccountGroupModelRefresh();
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

/**
 * 刷新目标只取分组目录里 active 的行（I1/I3）：目录是唯一真值来源，
 * 令牌上的 token_group 只是绑定引用，绝不能反过来生产刷新目标。
 * 目录里没有的组只能等目录恢复或人工重绑，绝不在这里凭空探测。
 */
function resolveGroupTargets(
  catalogRows: readonly AccountTokenGroupCatalogRow[],
): { values: string[]; infoByValue: Map<string, ApiTokenGroupInfo> } {
  const infoByValue = new Map<string, ApiTokenGroupInfo>();
  for (const row of catalogRows) {
    if (row.status !== 'active') continue;
    const value = (row.groupValue || '').trim();
    if (!value) continue;
    infoByValue.set(value, {
      value,
      name: (row.name || '').trim() || value,
      description: row.description ?? undefined,
      rateMultiplier: row.rateMultiplier ?? undefined,
    });
  }
  return { values: [...infoByValue.keys()], infoByValue };
}

function isRecordFresh(record: AccountGroupModelRecord, now: number, ttlMs: number): boolean {
  if (!record.fetchedAt) return false;
  const fetchedAt = Date.parse(record.fetchedAt);
  if (!Number.isFinite(fetchedAt)) return false;
  // stale 与 failed 一样按失败冷却重试：上游刚拒过，别每轮巡检都再打一次。
  const window = record.status === 'failed' || record.status === 'stale'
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
  retiredGroups: readonly string[],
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

  // 只清「目录已判定 retired」的旧行（I5：目录只增不删，模型行也只随 retired 退场）；
  // missing 仍有复活可能，历史模型数必须留着，删了页面就会把「暂时缺席」显示成 0。
  if (retiredGroups.length === 0) return;
  await db.delete(schema.accountGroupModels)
    .where(and(
      eq(schema.accountGroupModels.accountId, row.accounts.id),
      inArray(schema.accountGroupModels.groupValue, [...retiredGroups]),
    ))
    .run();
}
type GroupModelResolution = Omit<AccountGroupModelRecord, 'accountId' | 'groupValue'>;
type GroupModelOutcome = Omit<GroupModelResolution, 'fetchedAt'> & { status: Exclude<AccountGroupModelStatus, 'stale'> };

function sortModels(models: readonly string[]): string[] {
  return [...new Set(models)].sort((left, right) => left.localeCompare(right));
}

/**
 * 令牌优先：平台声明了「裸 API key → 模型清单」通道时（`tokenModelProbe`），
 * 直接拿分组里的一个令牌问上游。令牌本身就是秘钥，答案就是这个 key 真的能调的
 * 模型集合，比运营侧的定价目录更贴近真实可用集，也不依赖账号会话状态。
 */
async function resolveByTokenProbe(
  row: AccountSiteRow,
  pending: readonly string[],
  tokens: readonly TokenGroupRow[],
): Promise<Map<string, GroupModelOutcome>> {
  const outcomes = new Map<string, GroupModelOutcome>();
  const candidates = pending
    .map((groupValue) => ({ groupValue, token: pickGroupToken([...tokens], groupValue) }))
    .filter((candidate): candidate is { groupValue: string; token: TokenGroupRow } => candidate.token !== null);
  const probed = candidates.length > 0
    ? await probeTokenModelsByTokenId(candidates.map((candidate) => ({
      tokenId: candidate.token.id,
      platform: row.sites.platform,
      siteUrl: row.sites.url,
      token: candidate.token.token,
      group: candidate.groupValue,
    })))
    : new Map<number, TokenModelProbeOutcome>();
  for (const groupValue of pending) {
    const candidate = candidates.find((item) => item.groupValue === groupValue);
    if (!candidate) {
      outcomes.set(groupValue, {
        models: [],
        status: 'failed',
        source: 'probe',
        errorMessage: '该分组没有可用令牌，无法探测模型',
      });
      continue;
    }
    const probedOutcome = probed.get(candidate.token.id) ?? null;
    const models = probedOutcome?.models ?? null;
    if (!models || models.length === 0) {
      outcomes.set(groupValue, {
        models: [],
        status: 'failed',
        source: 'probe',
        // 探测失败原因（HTTP 状态码 + 响应片段，如「HTTP 403：INSUFFICIENT_BALANCE」）直接落库，
        // 否则线上 148 个令牌会统一显示「上游未返回该分组的模型」，无法区分额度不足与被封禁。
        errorMessage: probedOutcome?.errorMessage
          ?? (probedOutcome ? `上游模型目录为空（分组 ${groupValue}）` : '上游未返回该分组的模型'),
      });
      continue;
    }
    outcomes.set(groupValue, { models: sortModels(models), status: 'ready', source: 'probe', errorMessage: null });
  }
  return outcomes;
}

/**
 * 定价目录通道：平台没有令牌模型通道（或该通道整体失败）时，用账号凭据 + 已同步
 * 的 API 令牌拉运营侧目录，再按分组名过滤出该分组的模型。
 */
async function resolveByPricingCatalog(
  row: AccountSiteRow,
  pending: readonly string[],
  infoByValue: Map<string, ApiTokenGroupInfo>,
  tokens: readonly TokenGroupRow[],
): Promise<Map<string, GroupModelOutcome>> {
  const outcomes = new Map<string, GroupModelOutcome>();
  // 候选令牌只取几枚：每枚都是一次上游请求，慢代理下太多只会一起超时。
  const tokenCandidates = [...new Set(tokens.filter(isTokenUsable).map((token) => token.token.trim()))].slice(0, 3);
  const catalog = await fetchModelPricingCatalog(buildCatalogInput(row), {
    timeoutMs: ACCOUNT_GROUP_MODEL_FETCH_TIMEOUT_MS,
    tokenCandidates,
  }).catch(() => null);
  if (!catalog) {
    for (const groupValue of pending) {
      outcomes.set(groupValue, {
        models: [],
        status: 'unsupported',
        source: 'pricing',
        errorMessage: '未获取到上游模型目录',
      });
    }
    return outcomes;
  }
  for (const groupValue of pending) {
    const info = infoByValue.get(groupValue);
    const models = listAccountTokenGroupModels({
      groupValue,
      groupAliases: [info?.name],
      models: catalog.models,
    });
    const sorted = sortModels(models);
    if (sorted.length > 0) {
      outcomes.set(groupValue, { models: sorted, status: 'ready', source: 'pricing', errorMessage: null });
      continue;
    }
    // 空模型集合一律不得 ready：否则页面会显示「启用/正常但 0 个模型」，
    // 把「目录里没有这个分组」谎报成「这个分组正常可用」。
    outcomes.set(groupValue, {
      models: [],
      status: 'failed',
      source: 'pricing',
      errorMessage: catalog.models.length === 0
        ? `上游模型目录为空（分组 ${groupValue}）`
        : `上游模型目录中没有分组 ${groupValue} 的模型`,
    });
  }
  return outcomes;
}

/**
 * 失败不清零：模型清单是「上次成功」的观测结果，上游一次抖动（403/410/超时/额度不足）
 * 不该把它抹成 0——那会把「暂时问不到」显示成「这个令牌没有模型」，还丢掉仍然有效的
 * 历史模型数。所以保留上次清单并标记 stale，把本次失败原因单独记进 error_message。
 */
function keepLastKnownModels(
  outcome: GroupModelOutcome,
  previous: AccountGroupModelRecord | undefined,
  fetchedAt: string,
): GroupModelResolution {
  const previousModels = previous?.models ?? [];
  if (outcome.status === 'ready' || previousModels.length === 0) return { ...outcome, fetchedAt };
  return {
    models: previousModels,
    status: 'stale',
    source: previous!.source,
    errorMessage: outcome.errorMessage,
    fetchedAt,
  };
}

async function refreshOneAccount(
  row: AccountSiteRow,
  input: {
    tokens: TokenGroupRow[];
    catalog: readonly AccountTokenGroupCatalogRow[];
    existing: Map<string, AccountGroupModelRecord>;
    force: boolean;
    now: number;
    ttlMs: number;
  },
): Promise<AccountGroupModelRecord[]> {
  const { values: targetGroups, infoByValue } = resolveGroupTargets(input.catalog);
  if (targetGroups.length === 0) return [];

  const pending = input.force
    ? targetGroups
    : targetGroups.filter((groupValue) => {
      const record = input.existing.get(groupValue);
      return !record || !isRecordFresh(record, input.now, input.ttlMs);
    });
  if (pending.length === 0) return [];

  const fetchedAt = new Date().toISOString();
  const probePlatform = supportsTokenModelProbe(row.sites.platform);
  const outcomes = probePlatform
    ? await resolveByTokenProbe(row, pending, input.tokens)
    : await resolveByPricingCatalog(row, pending, infoByValue, input.tokens);
  // 令牌通道没问出结果的分组再退一步试定价目录：两条通道的失败原因往往不同（
  // 例如分组里没有令牌、或 key 没开 /v1 权限但运营目录公开可读），能救回来的就不该落成 0 模型。
  // 目录请求按账号缓存，只要还有分组未 ready 就补一次，只采纳 ready 的结果，保留 probe 的失败原因。
  if (probePlatform && pending.some((groupValue) => outcomes.get(groupValue)?.status !== 'ready')) {
    const catalogOutcomes = await resolveByPricingCatalog(row, pending, infoByValue, input.tokens);
    for (const [groupValue, outcome] of catalogOutcomes) {
      if (outcome.status === 'ready' && outcomes.get(groupValue)?.status !== 'ready') outcomes.set(groupValue, outcome);
    }
  }

  const records: AccountGroupModelRecord[] = [];
  for (const groupValue of pending) {
    const outcome = outcomes.get(groupValue);
    if (!outcome) continue;
    records.push({
      accountId: row.accounts.id,
      groupValue,
      ...keepLastKnownModels(outcome, input.existing.get(groupValue), fetchedAt),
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
  const { rows: eligibleRows } = await loadAccountTokenGroupSnapshotIndex({ accountIds: options.accountIds });
  // 站点停用时不发上游请求：旧结果继续展示，等站点恢复后再刷新。
  const rows = eligibleRows.filter((row) => row.sites.status === 'active');
  const accountIds = rows.map((row) => row.accounts.id);
  const [tokensByAccount, existingByAccount, catalogByAccount] = await Promise.all([
    listTokenRowsByAccount(accountIds),
    listAccountGroupModelRecords(accountIds),
    listAccountTokenGroupCatalogs(accountIds),
  ]);

  let refreshedAccounts = 0;
  let writtenGroups = 0;
  let readyGroups = 0;
  let staleGroups = 0;
  let failedGroups = 0;
  let unsupportedGroups = 0;

  await mapWithConcurrency(rows, ACCOUNT_GROUP_MODEL_REFRESH_CONCURRENCY, async (row) => {
    const accountId = row.accounts.id;
    try {
      const catalog = catalogByAccount.get(accountId) ?? [];
      const tokens = tokensByAccount.get(accountId) ?? [];
      const retiredGroups = catalog.filter((item) => item.status === 'retired').map((item) => item.groupValue);
      const records = await refreshOneAccount(row, {
        tokens,
        catalog,
        existing: existingByAccount.get(accountId) ?? new Map(),
        force: options.force === true,
        now,
        ttlMs,
      });
      if (records.length === 0) return null;
      await persistRecords(row, records, retiredGroups);
      refreshedAccounts += 1;
      writtenGroups += records.length;
      for (const record of records) {
        if (record.status === 'ready') readyGroups += 1;
        else if (record.status === 'stale') staleGroups += 1;
        else if (record.status === 'unsupported') unsupportedGroups += 1;
        else failedGroups += 1;
      }
    } catch (error) {
      console.warn(`[account-group-models] 账号 ${accountId} 刷新失败: ${errorMessage(error, 'unknown error')}`);
    }
    return null;
  });

  // 局部补刷不改变全量巡检的到期时间。
  if (!options.accountIds) lastRefreshAt = Date.now();
  return {
    scannedAccounts: rows.length,
    refreshedAccounts,
    writtenGroups,
    readyGroups,
    staleGroups,
    failedGroups,
    unsupportedGroups,
    durationMs: Date.now() - startedAt,
  };
}

const REQUEST_THROTTLE_MS = 30_000;
const pendingAccountIds = new Set<number>();
let requestTimer: ReturnType<typeof setTimeout> | null = null;
let lastRequestAt: number | null = null;

export function clearPendingAccountGroupModelRefresh(): void {
  if (requestTimer) clearTimeout(requestTimer);
  requestTimer = null;
  pendingAccountIds.clear();
  lastRequestAt = null;
}

function flushPendingAccountGroupModelRefresh(): void {
  if (activeRefresh || requestTimer || pendingAccountIds.size === 0) return;
  const now = Date.now();
  const delay = lastRequestAt === null ? 0 : lastRequestAt + REQUEST_THROTTLE_MS - now;
  if (delay > 0) {
    requestTimer = setTimeout(() => {
      requestTimer = null;
      flushPendingAccountGroupModelRefresh();
    }, delay);
    requestTimer.unref();
    return;
  }
  const accountIds = [...pendingAccountIds];
  pendingAccountIds.clear();
  lastRequestAt = now;
  void startAccountGroupModelRefresh({ accountIds });
}

/** 快速翻页或已有任务在跑时合并下一批账号，页面补刷 30 秒内最多启动一次。 */
export function requestAccountGroupModelRefresh(accountIds: readonly number[]): void {
  for (const accountId of accountIds) pendingAccountIds.add(accountId);
  flushPendingAccountGroupModelRefresh();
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
          `[account-group-models] refreshed ${summary.refreshedAccounts}/${summary.scannedAccounts} accounts, ${summary.writtenGroups} groups (ready ${summary.readyGroups}, stale ${summary.staleGroups}, failed ${summary.failedGroups}, unsupported ${summary.unsupportedGroups}) in ${summary.durationMs}ms`,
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
        staleGroups: 0,
        failedGroups: 0,
        unsupportedGroups: 0,
        durationMs: 0,
      };
    })
    .finally(() => {
      activeRefresh = null;
      flushPendingAccountGroupModelRefresh();
    });
  return activeRefresh;
}
