import { inArray } from 'drizzle-orm';
import { db, runtimeDbDialect, schema } from '../db/index.js';
import { errorMessage } from '../shared/errors.js';

/**
 * 每个账号最近一次令牌同步的结果。
 *
 * 同步失败原因此前只写进 events 事件流（type='token'），页面按账号拿不到，
 * 于是「failed 19」在界面上永远是一个黑盒。这里把最近一次结果按账号落一行：
 * 写入方是 `executeAccountTokenSync`，读取方是令牌列表与分组页。
 */

export type AccountTokenSyncStateStatus = 'synced' | 'skipped' | 'failed' | 'never';

export type AccountTokenSyncStateView = {
  accountId: number;
  status: AccountTokenSyncStateStatus;
  reason: string | null;
  message: string | null;
  tokenTotal: number;
  maskedPending: number;
  syncedAt: string | null;
};

export type AccountTokenSyncStateInput = {
  accountId: number;
  status: Exclude<AccountTokenSyncStateStatus, 'never'>;
  reason?: string | null;
  message?: string | null;
  tokenTotal?: number;
  maskedPending?: number;
  syncedAt?: string;
};

function toOptionalText(value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim() : '';
  return text ? text : null;
}

function toCount(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : 0;
}

/** 落库最近一次同步结果；同一账号始终只保留一行。 */
export async function recordAccountTokenSyncState(input: AccountTokenSyncStateInput): Promise<void> {
  const accountId = Number(input.accountId);
  if (!Number.isInteger(accountId) || accountId <= 0) return;
  const nowIso = input.syncedAt ?? new Date().toISOString();
  const values = {
    accountId,
    status: input.status,
    reason: toOptionalText(input.reason),
    message: toOptionalText(input.message),
    tokenTotal: toCount(input.tokenTotal),
    maskedPending: toCount(input.maskedPending),
    syncedAt: nowIso,
    updatedAt: nowIso,
  };

  const insert = db.insert(schema.accountTokenSyncStates).values(values) as unknown as {
    onDuplicateKeyUpdate: (input: { set: Record<string, unknown> }) => { run: () => Promise<unknown> };
    onConflictDoUpdate: (input: { target: unknown[]; set: Record<string, unknown> }) => { run: () => Promise<unknown> };
  };
  const set = {
    status: values.status,
    reason: values.reason,
    message: values.message,
    tokenTotal: values.tokenTotal,
    maskedPending: values.maskedPending,
    syncedAt: values.syncedAt,
    updatedAt: values.updatedAt,
  };
  if (runtimeDbDialect === 'mysql') {
    await insert.onDuplicateKeyUpdate({ set }).run();
    return;
  }
  await insert.onConflictDoUpdate({
    target: [schema.accountTokenSyncStates.accountId],
    set,
  }).run();
}

/** 同步链路用：状态写入失败不能影响令牌同步本身。 */
export async function recordAccountTokenSyncStateSafely(input: AccountTokenSyncStateInput): Promise<void> {
  try {
    await recordAccountTokenSyncState(input);
  } catch (error) {
    console.warn(
      `[account-token-sync] failed to record sync state for account ${input.accountId}: ${errorMessage(error, 'unknown error')}`,
    );
  }
}

export async function listAccountTokenSyncStates(
  accountIds: readonly number[],
): Promise<Map<number, AccountTokenSyncStateView>> {
  const ids = [...new Set(accountIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))];
  const result = new Map<number, AccountTokenSyncStateView>();
  if (ids.length === 0) return result;

  const rows = await db
    .select()
    .from(schema.accountTokenSyncStates)
    .where(inArray(schema.accountTokenSyncStates.accountId, ids))
    .all();

  for (const row of rows) {
    result.set(Number(row.accountId), {
      accountId: Number(row.accountId),
      status: (row.status as AccountTokenSyncStateStatus) ?? 'never',
      reason: row.reason ?? null,
      message: row.message ?? null,
      tokenTotal: Number(row.tokenTotal ?? 0),
      maskedPending: Number(row.maskedPending ?? 0),
      syncedAt: row.syncedAt ?? null,
    });
  }
  return result;
}
