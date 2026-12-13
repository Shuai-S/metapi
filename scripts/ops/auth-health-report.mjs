#!/usr/bin/env node
/**
 * node scripts/ops/auth-health-report.mjs [--dry-run] [--state <本地文件>]
 * 每两小时只读巡检。原始日志仅在远端流水线中匹配，不经 SSH 回传或落盘。
 * 首次 added 包含存量异常。定时通知只看 added / changed / recovered 和 ok。
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const reasons = [
  'verification_required', 'credentials_invalid', 'session_limit', 'account_disabled',
  'site_blocked', 'refresh_rejected', 'rate_limited', 'network', 'upstream', 'unknown',
];

// 只提取明确允许的标量，不 SELECT 整段 extra_config、message 或任何凭据列。
export const accountSql = `
  SELECT a.id, a.status, s.id AS siteId, s.name AS site, s.status AS siteStatus,
    ${[
      ['authRecovery.state', 'state'], ['authRecovery.reason', 'reason'],
      ['authRecovery.lastFailureAt', 'lastFailureAt'], ['authRecovery.lastSuccessAt', 'lastSuccessAt'],
      ['authRecovery.nextRetryAt', 'nextRetryAt'], ['managedSession.updatedAt', 'sessionUpdatedAt'],
      ['managedSession.tokenExpiresAt', 'managedExpiresAt'], ['sub2apiAuth.tokenExpiresAt', 'subExpiresAt'],
    ].map(([path, alias]) => `CASE WHEN json_valid(a.extra_config)
      THEN json_extract(a.extra_config, '$.${path}') END AS ${alias}`).join(',\n    ')}
  FROM accounts a JOIN sites s ON a.site_id = s.id ORDER BY a.id`;

// 旧版只有自由文本。优先展示最后一次重登录的明确原因，再回退到刷新错误。
function legacyReason(text) {
  const value = text.toLowerCase().replace(/[\s_-]+/g, ' ');
  if (/turnstile|captcha|challenge|(?:tencent|human) verification|verification required|验证码|人机验证|两步验证|二次验证|反爬验证|安全验证|腾讯验证/.test(value)) return 'verification_required';
  if (/(?:user|account).{0,18}(?:disabled|inactive|banned|suspended|deactivated|not active|blocked)|(?:用户|账号|账户).{0,10}(?:停用|禁用|封禁|冻结|未激活)/.test(value)) return 'account_disabled';
  if (/(?:session limit|too many (?:active )?sessions|max(?:imum)? (?:active )?sessions)|(?:会话|登录设备).{0,12}(?:上限|已满|过多|超限)/.test(value)) return 'session_limit';
  if (/(?:invalid|wrong|incorrect|bad) (?:credentials|(?:email or |username or )?password)|(?:credentials|password).{0,12}(?:invalid|incorrect|wrong)|密码.{0,8}(?:不正确|错误|无效|解密失败)|凭据无效/.test(value)) return 'credentials_invalid';
  if (/\b429\b|rate limit|too many requests|限流|过于频繁/.test(value)) return 'rate_limited';
  if (/site blocked|access (?:denied|blocked)|forbidden|\b403\b|cloudflare|风控|站点.*拦截|拒绝访问|访问.{0,8}(?:拒绝|拦截|受限)/.test(value)) return 'site_blocked';
  if (/\b5\d\d\b|bad gateway|service unavailable|gateway timeout|上游异常/.test(value)) return 'upstream';
  if (/\b408\b|timeout|timed out|network|fetch failed|socket|econn|etimedout|eai again|enotfound|网络|超时/.test(value)) return 'network';
  if (/\b401\b|invalid grant|(?:invalid|revoked|expired).{0,15}(?:token|refresh|session)|(?:token|refresh|session).{0,24}(?:invalid|revoked|expired|rejected|missing)|(?:刷新|会话|登录态|凭据).{0,12}(?:失效|拒绝|无效|过期|撤销)/.test(value)) return 'refresh_rejected';
  return 'unknown';
}

export function recordFailure(groups, line) {
  const match = line.match(/^(\S+) (?:\[sub2api-refresh\] failed to (?:recover expired account (\d+) with stored password|refresh account (\d+))|\[managed-session(?:-scheduler)?\] 账号 #(\d+) 刷新失败)[:：，]\s*(.*)$/u);
  if (!match) return;
  const id = Number(match[2] ?? match[3] ?? match[4]);
  const time = Date.parse(match[1]);
  if (!Number.isSafeInteger(id) || id <= 0 || !Number.isFinite(time)) return;
  const [refresh, relogin] = match[5].split('; password relogin: ');
  const retryReason = legacyReason(relogin || '');
  const reason = retryReason === 'unknown' ? legacyReason(refresh) : retryReason;
  const key = `${id}:${reason}`;
  const group = groups.get(key) ?? { id, reason, count: 0, lastAt: 0 };
  group.count += 1;
  group.lastAt = Math.max(group.lastAt, time);
  groups.set(key, group);
}

function safeAccount(row) {
  const iso = (value) => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value)
    && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
  const status = row.status?.trim().toLowerCase() || 'active';
  const name = row.site?.trim();
  const expiry = row.subExpiresAt ?? row.managedExpiresAt;
  return {
    id: row.id,
    site: name && /^[\p{L}\p{N} ._()（）·-]{1,64}$/u.test(name) && !/[a-zA-Z0-9_-]{32,}/.test(name) ? name : `#${row.siteId}`,
    status: ['active', 'expired', 'disabled'].includes(status) ? status : 'unknown',
    siteDisabled: row.siteStatus?.trim().toLowerCase() === 'disabled',
    state: ['healthy', 'action_required', 'cooldown'].includes(row.state) ? row.state : null,
    reason: reasons.includes(row.reason) ? row.reason : 'unknown',
    lastFailureAt: iso(row.lastFailureAt), lastSuccessAt: iso(row.lastSuccessAt),
    nextRetryAt: iso(row.nextRetryAt), sessionUpdatedAt: iso(row.sessionUpdatedAt),
    expiresAt: Number.isSafeInteger(expiry) && expiry > 0 && expiry < 8640000000000000 ? expiry : null,
  };
}

// 在容器内执行，日志和 DB 读取任一失败都不接受部分结果。
async function collectInContainer() {
  const groups = new Map();
  const lines = require('node:readline').createInterface({ input: process.stdin });
  for await (const line of lines) recordFailure(groups, line);
  const Database = require('/app/bootstrap/node_modules/better-sqlite3');
  const db = new Database('/app/data/hub.db', { readonly: true, fileMustExist: true });
  try {
    const accounts = db.prepare(accountSql).all().map(safeAccount);
    const byId = new Map(accounts.map((account) => [account.id, account]));
    for (const group of groups.values()) {
      const account = byId.get(group.id);
      if (group.reason === 'unknown' && account?.state && account.state !== 'healthy') group.reason = account.reason;
    }
    process.stdout.write(JSON.stringify({ checkedAt: Number(process.argv[1]) * 1000, accounts, groups: [...groups.values()] }));
  } finally {
    db.close();
  }
}

export function remoteScript() {
  const source = [
    `const accountSql = ${JSON.stringify(accountSql)}, reasons = ${JSON.stringify(reasons)};`,
    legacyReason, recordFailure, safeAccount, collectInContainer,
    'collectInContainer().catch(() => { process.exitCode = 1; });',
  ].join('\n');
  return [
    'set -eo pipefail',
    'until=$(date -u +%s)',
    'docker logs --timestamps --since "$((until - 7200))" --until "$until" metapi-prod 2>&1 |',
    `  awk '$2 == "[sub2api-refresh]" || $2 == "[managed-session-scheduler]" || $2 == "[managed-session]"' |`,
    `  docker exec -i metapi-prod node --input-type=commonjs -e '${source.replaceAll("'", "'\\''")}' "$until"`,
  ].join('\n');
}

function collectSnapshot() {
  const stdout = execFileSync('ssh', [
    '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=10',
    'home-services', 'bash -s',
  ], { input: remoteScript(), stdio: ['pipe', 'pipe', 'ignore'], encoding: 'utf8', timeout: 60_000 });
  return JSON.parse(stdout);
}

const issueStates = ['action_required', 'cooldown', 'expired', 'session_expired', 'refresh_failed'];
const validId = (id) => Number.isSafeInteger(id) && id > 0;

function getIssue(account, previous, recent, checkedAt, verificationAt) {
  const { id, site, status, state, expiresAt, lastSuccessAt, sessionUpdatedAt } = account;
  const blocked = state === 'action_required' || state === 'cooldown';
  const success = Math.max(Date.parse(lastSuccessAt) || 0, Date.parse(sessionUpdatedAt) || 0);
  const failed = recent && recent.lastAt >= success;
  const expired = expiresAt && expiresAt <= checkedAt;
  // active 账号的一条失败日志可能落在两个窗口中。无成功证据时跨窗口保留。
  const renewed = previous && ((previous.status === 'expired' && status === 'active' && !blocked && !expired) || success > previous.lastFailureAt
    || (previous.expiresAt && expiresAt > previous.expiresAt && !expired));
  if (status === 'active' && !blocked && !expired && !failed && (!previous || renewed)) return null;
  const issueState = blocked ? state : status === 'expired' ? 'expired' : expired ? 'session_expired' : 'refresh_failed';
  const reason = blocked ? account.reason : failed ? recent.reason : previous?.reason ?? 'unknown';
  const lastFailureAt = Math.max(previous?.lastFailureAt || 0, Date.parse(account.lastFailureAt) || 0, recent?.lastAt || 0);
  return {
    id, site, status, state: issueState, reason,
    // 本轮日志中的人机验证与当前数据库原因分别保留，只有明确的成功证据才能解除提示。
    verificationPending: reason === 'verification_required' || (verificationAt !== undefined && verificationAt >= success)
      || Boolean(previous?.verificationPending && !renewed),
    lastFailureAt: lastFailureAt ? new Date(lastFailureAt).toISOString() : null,
    nextRetryAt: blocked ? account.nextRetryAt : null,
  };
}

export function compareSnapshot(snapshot, baseline) {
  const { checkedAt, accounts, groups } = snapshot;
  if (!validId(checkedAt) || !Array.isArray(accounts) || !Array.isArray(groups)
    || checkedAt < (baseline?.checkedAt ?? 0)) throw new Error('invalid snapshot');
  const previous = new Map(baseline?.issues.map((issue) => [issue.id, issue]));
  const recent = new Map();
  const verifications = new Map();
  const recentFailures = [];
  for (const { id, reason, count, lastAt } of groups) {
    if (!validId(id) || !validId(count) || !reasons.includes(reason) || !validId(lastAt)
      || lastAt > checkedAt || lastAt < checkedAt - 7200000) throw new Error('invalid group');
    recentFailures.push({ id, reason, count, lastAt: new Date(lastAt).toISOString() });
    if (reason === 'verification_required' && lastAt >= (baseline?.checkedAt ?? 0)) {
      verifications.set(id, Math.max(lastAt, verifications.get(id) ?? 0));
    }
    if (lastAt >= (baseline?.checkedAt ?? 0) && lastAt >= (recent.get(id)?.lastAt ?? 0)) {
      recent.set(id, { reason, lastAt });
    }
  }
  const summary = {
    accounts: accounts.length, active: 0, expired: 0, disabled: 0, activeIssues: 0, unresolved: 0,
    logFailures2h: recentFailures.reduce((total, item) => total + item.count, 0),
  };
  const issues = [], added = [], changed = [], recovered = [];
  const next = { version: 1, checkedAt, issues: [] };
  for (const account of accounts) {
    const { id, site, status, siteDisabled, expiresAt } = account;
    if (!validId(id) || typeof site !== 'string' || !['active', 'expired', 'disabled'].includes(status)) {
      throw new Error('invalid account');
    }
    if (siteDisabled || status === 'disabled') {
      summary.disabled++;
      continue;
    }
    summary[status]++;
    const before = previous.get(id);
    const issue = getIssue(account, before, recent.get(id), checkedAt, verifications.get(id));
    if (!issue) {
      if (before) recovered.push({ id, site, status, previousReason: before.reason });
      continue;
    }
    issues.push(issue);
    if (status === 'active') summary.activeIssues++;
    if (!before) added.push(issue);
    else if (before.status !== status || before.state !== issue.state || before.reason !== issue.reason
      || Boolean(before.verificationPending) !== issue.verificationPending) {
      changed.push(issue);
    }
    next.issues.push({
      id, status, state: issue.state, reason: issue.reason, expiresAt, verificationPending: issue.verificationPending,
      lastFailureAt: Date.parse(issue.lastFailureAt) || checkedAt,
    });
  }
  summary.unresolved = issues.length;
  return {
    report: {
      ok: true, checkedAt: new Date(checkedAt).toISOString(), firstRun: !baseline, summary,
      issues, recentFailures, added, changed, recovered,
    },
    next,
  };
}

function readBaseline(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || (stat.mode & 0o077)) throw new Error('unsafe state file');
  const state = JSON.parse(readFileSync(path, 'utf8'));
  if (state.version !== 1 || !validId(state.checkedAt) || !Array.isArray(state.issues)
    || state.issues.some((item) => !validId(item.id) || !issueStates.includes(item.state)
      || !reasons.includes(item.reason) || !['active', 'expired'].includes(item.status)
      || !validId(item.lastFailureAt) || (item.expiresAt !== null && !validId(item.expiresAt)))) {
    throw new Error('invalid state');
  }
  return state;
}

function writeBaseline(path, state) {
  mkdirSync(dirname(path), { mode: 0o700, recursive: true });
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function runReport(argv, collect = collectSnapshot) {
  let error = 'invalid_arguments';
  try {
    let dryRun = false;
    let path = join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'metapi', 'auth-health.json');
    for (let i = 0; i < argv.length; i++) {
      if (argv[i] === '--dry-run') dryRun = true;
      else if (argv[i] === '--state' && argv[i + 1] && !argv[i + 1].startsWith('-')) path = argv[++i];
      else return { ok: false, error };
    }
    error = 'state_read_failed';
    const baseline = readBaseline(path);
    error = 'inspection_failed';
    const { report, next } = compareSnapshot(collect(), baseline);
    error = 'state_write_failed';
    if (!dryRun) writeBaseline(path, next);
    return { ...report, dryRun };
  } catch {
    // 不返回异常文本、SSH stderr、数据库错误或本地路径。
    return { ok: false, error };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = runReport(process.argv.slice(2));
  process.stdout.write(`${JSON.stringify(report)}\n`);
  if (!report.ok) process.exitCode = 1;
}
