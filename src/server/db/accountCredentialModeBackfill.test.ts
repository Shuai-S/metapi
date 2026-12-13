import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import {
  buildAccountCredentialModeBackfillSql,
  normalizeAccountCredentialModeCounts,
  runSqliteAccountCredentialModeBackfill,
} from './accountCredentialModeBackfill.js';

function createDatabase() {
  const sqlite = new Database(':memory:');
  sqlite.exec(`
    CREATE TABLE accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      access_token text,
      extra_config text,
      credential_mode text NOT NULL DEFAULT 'auto'
    )
  `);
  return sqlite;
}

describe('account credential mode backfill', () => {
  it('casts JSON columns to text for external dialects', () => {
    expect(buildAccountCredentialModeBackfillSql('postgres')).toContain(
      "CAST(COALESCE(extra_config, '{}'::jsonb) AS TEXT)",
    );
    expect(buildAccountCredentialModeBackfillSql('mysql')).toContain(
      'CAST(COALESCE(extra_config, JSON_OBJECT()) AS CHAR)',
    );
    expect(buildAccountCredentialModeBackfillSql('sqlite')).toContain("COALESCE(extra_config, '')");
  });

  it('derives the column from the legacy JSON key and empty access token', () => {
    const sqlite = createDatabase();
    const insert = sqlite.prepare('INSERT INTO accounts (access_token, extra_config) VALUES (?, ?)');
    insert.run('sess-1', JSON.stringify({ credentialMode: 'session' }));
    insert.run('', JSON.stringify({ credentialMode: 'apikey' }));
    insert.run('sess-2', JSON.stringify({ platformUserId: 1 }));
    insert.run('', null);
    insert.run('sess-3', JSON.stringify({ other: true }));

    const counts = runSqliteAccountCredentialModeBackfill(sqlite);
    expect(counts).toEqual({ apikey: 2, session: 3, auto: 0, unexpected: 0 });
    const explicitAuto = sqlite.prepare("SELECT COUNT(*) AS count FROM accounts WHERE credential_mode = 'auto'").get() as { count: number };
    expect(explicitAuto.count).toBe(0);
    const mismatched = sqlite.prepare("SELECT COUNT(*) AS count FROM accounts WHERE credential_mode = 'apikey' AND COALESCE(access_token, '') <> ''").get() as { count: number };
    expect(mismatched.count).toBe(0);
    sqlite.close();
  });

  it('is idempotent and leaves explicit values untouched', () => {
    const sqlite = createDatabase();
    sqlite.prepare('INSERT INTO accounts (access_token, extra_config, credential_mode) VALUES (?, ?, ?)')
      .run('', JSON.stringify({ credentialMode: 'apikey' }), 'session');
    sqlite.prepare('INSERT INTO accounts (access_token, extra_config) VALUES (?, ?)')
      .run('sess-1', JSON.stringify({ credentialMode: 'apikey' }));

    expect(runSqliteAccountCredentialModeBackfill(sqlite)).toEqual({ apikey: 1, session: 1, auto: 0, unexpected: 0 });
    expect(runSqliteAccountCredentialModeBackfill(sqlite)).toEqual({ apikey: 1, session: 1, auto: 0, unexpected: 0 });
    const rows = sqlite.prepare('SELECT access_token, credential_mode FROM accounts ORDER BY id').all() as Array<{ access_token: string; credential_mode: string }>;
    expect(rows).toEqual([
      { access_token: '', credential_mode: 'session' },
      { access_token: 'sess-1', credential_mode: 'apikey' },
    ]);
    sqlite.close();
  });

  it('summarizes unknown values separately instead of dropping them', () => {
    expect(normalizeAccountCredentialModeCounts([
      { mode: 'apikey', count: 2 },
      { mode: 'session', count: '3' },
      { mode: null, count: 1 },
    ])).toEqual({ apikey: 2, session: 3, auto: 0, unexpected: 1 });
  });
});
