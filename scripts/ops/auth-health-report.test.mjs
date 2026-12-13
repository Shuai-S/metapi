import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { accountSql, compareSnapshot, recordFailure, remoteScript, runReport } from './auth-health-report.mjs';

// 本文件既能通过 node --test 单跑，也纳入仓库 Vitest 全量回归。
const { test } = process.env.VITEST ? await import('vitest') : await import('node:test');
const now = Date.parse('2026-06-15T10:00:00Z');
const iso = (time) => new Date(time).toISOString();
const account = (id, fields = {}) => ({ id, site: '站点 A', status: 'active', expiresAt: null, ...fields });
const event = (id, reason = 'network', lastAt = now - 1000) => ({ id, reason, count: 1, lastAt });
const snapshot = (accounts, groups = [], checkedAt = now) => ({ checkedAt, accounts, groups });

function withTempDir(callback) {
  const directory = mkdtempSync(join(tmpdir(), 'metapi-auth-report-'));
  try {
    callback(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('旧版两种 sub2api 日志、中文托管会话失败按账号分类，忽略跳过和无关日志', () => {
  const groups = new Map();
  const lines = [
    '[sub2api-refresh] failed to recover expired account 65 with stored password: TURNSTILE_VERIFICATION_FAILED',
    '[sub2api-refresh] failed to recover expired account 65 with stored password: 腾讯验证码',
    '[sub2api-refresh] failed to refresh account 68: HTTP 401 secret_marker; password relogin: Invalid credentials',
    '[sub2api-refresh] failed to refresh account 68: refresh_token revoked; password relogin: unknown',
    '[managed-session-scheduler] 账号 #71 刷新失败: 会话已达上限',
    '[managed-session] 账号 #72 刷新失败：用户已被禁用',
    '[managed-session-scheduler] 跳过账号 #72：用户已被禁用',
    '[managed-session-scheduler] 本轮完成：扫描 2 个账号，候选 2 个，成功 1 个（#22），失败 1 个（#72）',
    '[other] [sub2api-refresh] failed to refresh account 91: network',
  ];
  for (const line of lines) recordFailure(groups, `2026-06-15T09:59:59.000123456Z ${line}`);
  assert.deepEqual([...groups.values()], [
    { ...event(65, 'verification_required'), count: 2 }, event(68, 'credentials_invalid'),
    event(68, 'refresh_rejected'), event(71, 'session_limit'), event(72, 'account_disabled'),
  ]);
});

test('网络、限流、拦截、上游及未知错误只保留固定类别', () => {
  const groups = new Map();
  const errors = ['fetch failed', 'HTTP 429', 'access denied', 'HTTP 503', 'secret_marker'];
  for (const error of errors) recordFailure(groups, `${iso(now)} [managed-session-scheduler] 账号 #1 刷新失败: ${error}`);
  assert.deepEqual([...groups.values()].map((group) => group.reason), [
    'network', 'rate_limited', 'site_blocked', 'upstream', 'unknown',
  ]);
});

test('本地替身执行实际采集管道，只读 SQL 和远端脱敏兼容旧版与新版，日志命令失败则整次失败', () => {
  withTempDir((directory) => {
    const path = join(directory, 'fixture.db');
    const db = new Database(path);
    db.exec(`
      CREATE TABLE accounts(id INTEGER, status TEXT, site_id INTEGER, extra_config TEXT);
      CREATE TABLE sites(id INTEGER, name TEXT, status TEXT);
      INSERT INTO sites VALUES (1, '站点 A', 'active'), (2, 'https://secret_marker@example.test', 'active');
      INSERT INTO accounts VALUES (65, 'expired', 1, 'not JSON');
    `);
    const insert = db.prepare("INSERT INTO accounts VALUES (?, 'active', ?, ?)");
    insert.run(68, 2, JSON.stringify({
      authRecovery: { state: 'action_required', reason: 'verification_required', message: 'secret_marker' },
      managedSession: { tokenExpiresAt: now + 1234, refreshToken: 'secret_marker' },
      autoRelogin: { passwordCipher: 'secret_marker' },
    }));
    insert.run(69, 1, JSON.stringify({
      authRecovery: { state: 'cooldown', reason: 'secret_marker', nextRetryAt: 'secret_marker' },
      sub2apiAuth: { tokenExpiresAt: now - 1 },
    }));
    assert.doesNotMatch(accountSql, /refreshToken|password|message|username|access_token|SELECT\s+\*/i);
    assert.doesNotMatch(JSON.stringify(db.prepare(accountSql).all()[1]), /refreshToken|password|message/);
    db.close();
    const script = remoteScript();
    assert.match(script, /readonly: true, fileMustExist: true/);
    // 用 Bash 函数截获 docker 两个子命令，不调用 SSH、Docker 或真实数据库。
    const input = [
      `date() { echo ${now / 1000}; }`,
      'docker() {',
      '  case $1 in',
      '    logs)',
      `      [[ $* = "logs --timestamps --since ${now / 1000 - 7200} --until ${now / 1000} metapi-prod" ]] || return 2`,
      `      echo '${iso(now - 1000)} [sub2api-refresh] failed to recover expired account 65 with stored password: secret_marker' >&2`,
      `      echo '${iso(now - 500)} [sub2api-refresh] failed to refresh account 68，详见认证状态'`,
      `      echo '${iso(now - 500)} [managed-session-scheduler] 账号 #69 刷新失败，详见认证状态'`,
      '      return "$LOG_STATUS" ;;',
      '    exec)',
      '      [[ $2 = -i && $3 = metapi-prod && $4 = node ]] || return 2',
      '      shift 4',
      '      node "$@" ;;',
      '    *) return 2 ;;',
      '  esac',
      '}',
      script.replace('/app/bootstrap/node_modules/better-sqlite3', 'better-sqlite3').replace('/app/data/hub.db', path),
    ].join('\n');
    const offline = (status) => spawnSync('bash', ['-s'], {
      input, encoding: 'utf8', env: { PATH: process.env.PATH, LOG_STATUS: String(status) },
    });
    const result = offline(0);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /secret_marker|refreshToken|passwordCipher|extra_config|https:/);
    const data = JSON.parse(result.stdout);
    assert.deepEqual(data.groups, [event(65, 'unknown'), event(68, 'verification_required', now - 500), event(69, 'unknown', now - 500)]);
    assert.equal(data.accounts[1].site, '#2');
    assert.equal(data.accounts[1].expiresAt, now + 1234);
    assert.equal(data.accounts[2].expiresAt, now - 1);
    assert.equal(data.accounts[2].nextRetryAt, null);
    assert.equal(offline(3).status, 3);
  });
});

test('初次包含过期存量、active 异常，重复失败次数或冷却时间变化不重复通知', () => {
  const rows = [
    account(1, { status: 'expired' }), account(2), account(3, { expiresAt: now - 1 }),
    account(4, { state: 'cooldown', reason: 'rate_limited', nextRetryAt: iso(now + 12000) }),
    account(5, { status: 'disabled' }), account(6, { siteDisabled: true, status: 'expired' }), account(7),
  ];
  const first = compareSnapshot(snapshot(rows, [event(2), event(4, 'network'), event(5)]));
  assert.deepEqual(first.report.summary, {
    accounts: 7, active: 4, expired: 1, disabled: 2, activeIssues: 3, unresolved: 4, logFailures2h: 3,
  });
  assert.deepEqual(first.report.added.map((a) => a.state), ['expired', 'refresh_failed', 'session_expired', 'cooldown']);
  assert.equal(first.report.issues[3].reason, 'rate_limited');
  rows[3].nextRetryAt = iso(now + 20000);
  const second = compareSnapshot(snapshot(rows, [{ ...event(2, 'network', now + 1), count: 40 }], now + 100), first.next);
  assert.deepEqual(second.report.added, []);
  assert.deepEqual(second.report.changed, []);
  assert.deepEqual(second.report.recovered, []);
  assert.equal(second.report.summary.logFailures2h, 40);
  rows[3] = account(4, { state: 'action_required', reason: 'verification_required' });
  const third = compareSnapshot(snapshot(rows, [event(2, 'upstream', now + 200)], now + 300), second.next);
  assert.deepEqual(third.report.changed.map((a) => a.reason), ['upstream', 'verification_required']);
});

test('不以日志消失或停用、删除为恢复，只有明确成功或有效期推进才解除', () => {
  const rows = [account(1), account(2, { status: 'expired' }), account(3, { expiresAt: now - 50 }), account(4), account(5)];
  const first = compareSnapshot(snapshot(rows, [event(1), event(4), event(5)]));
  const quiet = compareSnapshot(snapshot(rows, [], now + 7200000), first.next);
  assert.equal(quiet.report.issues.length, 5);
  assert.deepEqual(quiet.report.recovered, []);
  assert.deepEqual(quiet.report.changed, []);
  const after = compareSnapshot(snapshot([
    account(1, { state: 'healthy', lastSuccessAt: iso(now + 1000) }), account(2),
    account(3, { expiresAt: now + 86400000 }), account(4, { status: 'disabled' }),
  ], [], now + 7200050), quiet.next);
  assert.deepEqual(after.report.recovered.map((a) => a.id), [1, 2, 3]);
  assert.equal(after.report.issues.length, 0);
});

test('同窗失败早于成功则忽略，跨窗重叠旧日志不重复打开已恢复的异常', () => {
  const first = compareSnapshot(snapshot([
    account(1, { state: 'healthy', lastSuccessAt: iso(now - 1) }),
    account(2, { sessionUpdatedAt: iso(now - 1) }), account(3, { status: 'expired' }),
  ], [event(1), event(2), event(3)]));
  assert.deepEqual(first.report.added.map((a) => a.id), [3]);
  const second = compareSnapshot(snapshot([account(1), account(2), account(3)], [event(1), event(2), event(3)], now + 1), first.next);
  assert.deepEqual(second.report.issues, []);
  assert.deepEqual(second.report.recovered.map((a) => a.id), [3]);
});

test('连续过期不算恢复，也不清除已发现的验证提醒', () => {
  const rows = [account(65, { status: 'expired', state: 'action_required', reason: 'refresh_rejected' })];
  const initial = compareSnapshot(snapshot(rows, [event(65, 'verification_required')]));
  const repeated = compareSnapshot(snapshot(rows, [], now + 1), initial.next);
  assert.deepEqual(repeated.report.changed, []);
  assert.deepEqual(repeated.report.recovered, []);
  assert.equal(repeated.report.issues[0].verificationPending, true);
});

test('已有冷却或较新的网络错误不遮盖人工验证，新成功记录解除提醒', () => {
  const accounts = [account(65, { state: 'cooldown', reason: 'network' })];
  const first = compareSnapshot(snapshot(accounts, [event(65, 'network')]));
  const second = compareSnapshot(snapshot(accounts, [event(65, 'verification_required', now + 1), event(65, 'network', now + 2)], now + 3), first.next);
  assert.equal(second.report.changed[0].reason, 'network');
  assert.equal(second.report.changed[0].verificationPending, true);
  const third = compareSnapshot(snapshot(accounts, [], now + 4), second.next);
  assert.deepEqual(third.report.changed, []);
  assert.equal(third.report.issues[0].verificationPending, true);
  const last = compareSnapshot(snapshot([account(65, { state: 'healthy', lastSuccessAt: iso(now + 5) })], [], now + 6), third.next);
  assert.equal(last.report.recovered[0].id, 65);
});

test('dry-run 不创建或更新基线，正常运行保留 0600 私有状态并支持去重', () => {
  withTempDir((dir) => {
    const path = join(dir, 'private', 'state.json');
    const args = ['--state', path];
    const collect = () => snapshot([account(1)], [event(1)]);
    assert.equal(runReport([...args, '--dry-run'], collect).firstRun, true);
    assert.equal(existsSync(path), false);
    assert.equal(runReport(args, collect).added.length, 1);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    const contents = readFileSync(path, 'utf8');
    assert.doesNotMatch(contents, /站点|site/);
    const preview = runReport(['--dry-run', ...args], () => snapshot([account(1, { lastSuccessAt: iso(now) })]));
    assert.equal(preview.firstRun, false);
    assert.equal(preview.recovered.length, 1);
    assert.equal(readFileSync(path, 'utf8'), contents);
    assert.equal(runReport(args, collect).added.length, 0);
  });
});

test('参数、采集或基线异常只返回固定错误且不覆盖现有状态', () => {
  withTempDir((dir) => {
    const path = join(dir, 'state.json');
    const args = ['--state', path];
    const failed = () => { throw new Error('secret_marker'); };
    assert.deepEqual(runReport(['--state', '--dry-run'], failed), { ok: false, error: 'invalid_arguments' });
    runReport(args, () => snapshot([account(1)]));
    const contents = readFileSync(path, 'utf8');
    for (const collect of [failed, () => snapshot([], [event(1, 'secret_marker')]), () => snapshot([], [], now - 1)]) {
      assert.deepEqual(runReport(args, collect), { ok: false, error: 'inspection_failed' });
      assert.equal(readFileSync(path, 'utf8'), contents);
    }
    writeFileSync(path, 'secret_marker');
    assert.deepEqual(runReport(args, failed), { ok: false, error: 'state_read_failed' });
    assert.equal(readFileSync(path, 'utf8'), 'secret_marker');
  });
});
