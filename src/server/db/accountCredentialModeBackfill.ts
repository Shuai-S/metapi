/**
 * accounts.credential_mode 的历史回填。
 *
 * 2026-12 起连接方式（auto/session/apikey）从 extra_config.credentialMode 迁移到
 * 独立列。新写入只写列；旧数据库行仍停在列默认值 'auto'，需要一次性按旧 JSON
 * 键 + access_token 是否为空推导真实值。回填只处理 credential_mode='auto' 的行，
 * 重复执行幂等。
 */
export type AccountCredentialModeBackfillDialect = 'sqlite' | 'mysql' | 'postgres';

const APIKEY_JSON_PATTERNS = [
  `%"credentialmode":"apikey"%`,
  `%"credentialmode": "apikey"%`,
];

const SESSION_JSON_PATTERNS = [
  `%"credentialmode":"session"%`,
  `%"credentialmode": "session"%`,
];

function buildJsonPatternPredicate(columnSql: string, patterns: string[]): string {
  return patterns
    .map((pattern) => `LOWER(${columnSql}) LIKE '${pattern}'`)
    .join(' OR ');
}

function buildExtraConfigTextExpression(dialect: AccountCredentialModeBackfillDialect): string {
  if (dialect === 'postgres') {
    return "CAST(COALESCE(extra_config, '{}'::jsonb) AS TEXT)";
  }
  if (dialect === 'mysql') {
    return "CAST(COALESCE(extra_config, JSON_OBJECT()) AS CHAR)";
  }
  return "COALESCE(extra_config, '')";
}

export function buildAccountCredentialModeBackfillSql(
  dialect: AccountCredentialModeBackfillDialect = 'sqlite',
): string {
  const extraConfigText = buildExtraConfigTextExpression(dialect);
  return [
    'UPDATE accounts SET credential_mode = CASE',
    `  WHEN ${buildJsonPatternPredicate(extraConfigText, APIKEY_JSON_PATTERNS)} THEN 'apikey'`,
    `  WHEN ${buildJsonPatternPredicate(extraConfigText, SESSION_JSON_PATTERNS)} THEN 'session'`,
    "  WHEN COALESCE(access_token, '') = '' THEN 'apikey'",
    "  ELSE 'session'",
    'END',
    "WHERE credential_mode = 'auto'",
  ].join('\n');
}

export const ACCOUNT_CREDENTIAL_MODE_BACKFILL_SQL = buildAccountCredentialModeBackfillSql();

const ACCOUNT_CREDENTIAL_MODE_COUNT_SQL = [
  'SELECT credential_mode AS mode, COUNT(*) AS count',
  'FROM accounts',
  'GROUP BY credential_mode',
].join(' ');

export interface AccountCredentialModeCounts {
  apikey: number;
  session: number;
  auto: number;
  unexpected: number;
}

export function normalizeAccountCredentialModeCounts(
  rows: Array<{ mode?: unknown; count?: unknown }>,
): AccountCredentialModeCounts {
  const counts: AccountCredentialModeCounts = { apikey: 0, session: 0, auto: 0, unexpected: 0 };
  for (const row of rows) {
    const count = Number(row?.count ?? 0);
    const normalized = Number.isFinite(count) ? count : 0;
    if (row?.mode === 'apikey') counts.apikey += normalized;
    else if (row?.mode === 'session') counts.session += normalized;
    else if (row?.mode === 'auto') counts.auto += normalized;
    else counts.unexpected += normalized;
  }
  return counts;
}

export async function backfillAccountCredentialMode(
  execute: (sqlText: string) => Promise<unknown>,
  dialect: AccountCredentialModeBackfillDialect = 'sqlite',
): Promise<void> {
  await execute(buildAccountCredentialModeBackfillSql(dialect));
}

export interface SqliteAccountCredentialModeBackfillRunner {
  exec(sqlText: string): unknown;
  prepare(sqlText: string): { all(...params: unknown[]): unknown[] };
}

/**
 * SQLite 迁移收尾：执行同一份回填 SQL 并打印一次自检统计。
 * 回填后不应再有 credential_mode='auto' 的行；断言「apikey 行必有 access_token」
 * 只记录不抛错，避免历史数据直接把启动打断。
 */
export function runSqliteAccountCredentialModeBackfill(
  sqlite: SqliteAccountCredentialModeBackfillRunner,
): AccountCredentialModeCounts {
  sqlite.exec(ACCOUNT_CREDENTIAL_MODE_BACKFILL_SQL);
  const counts = normalizeAccountCredentialModeCounts(
    sqlite.prepare(ACCOUNT_CREDENTIAL_MODE_COUNT_SQL).all() as Array<{ mode?: unknown; count?: unknown }>,
  );
  const apikeyRowsWithAccessToken = Number(
    (sqlite.prepare("SELECT COUNT(*) AS count FROM accounts WHERE credential_mode = 'apikey' AND COALESCE(access_token, '') <> ''").all() as Array<{ count?: unknown }>)[0]?.count ?? 0,
  );
  console.log(
    `[db] credential_mode backfill: apikey=${counts.apikey} session=${counts.session} auto=${counts.auto}`
      + ` unexpected=${counts.unexpected} apikey_with_access_token=${apikeyRowsWithAccessToken}`,
  );
  return counts;
}
