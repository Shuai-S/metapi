#!/usr/bin/env node
/**
 * 一次性“浏览器协助登录”脚本（metapi × sub2api 站点）
 *
 * 背景：部分 sub2api 站点在登录接口前挂了 Cloudflare Turnstile，服务端无法伪造，
 * 导致 metapi 的自动重登录必然失败。本脚本用真浏览器（bsk 驱动的 Chrome）打开站点
 * 登录页，等 Turnstile 自动通过后，在页面内 fetch 调用 /api/v1/auth/login 拿
 * access_token/refresh_token。
 *
 * 回写方式：只把新 refresh_token 注入账号（PUT /api/accounts/:id），再触发一次
 * POST /api/accounts/:id/balance，让 metapi 自己的托管刷新链
 * （src/server/services/sub2apiManagedAuth.ts）去换 access_token 并把账号置回 active。
 * 不走 rebind-session：那条路径会做 platformUserId 身份判定，历史上按用户名尾号
 * 猜出来的 id 会被误判成“身份迁移”，进而重建 extraConfig、隔离全部令牌。
 *
 * 账号凭据来源（二选一）：
 *   1) metapi 账号 extraConfig.autoRelogin.passwordCipher（脚本用 AUTH_TOKEN 解密）
 *   2) --creds 指定的 JSON 文件 [{id,email,password}]
 *
 * 用法：
 *   METAPI_AUTH_TOKEN=$(ssh home-services 'docker exec metapi-prod printenv AUTH_TOKEN') \\
 *     node scripts/ops/browser-assisted-login.mjs --ids 11,68,93 --dry-run
 *
 * 参数：
 *   --metapi <url>      metapi 地址（默认 http://10.10.10.8:4002）
 *   --token <token>     metapi AUTH_TOKEN（默认读 METAPI_AUTH_TOKEN）
 *   --ids <a,b,c>       只处理这些账号 id（默认：status=expired 且有密码的 sub2api 账号）
 *   --creds <file>      明文凭据文件 [{id,email,password}]
 *   --dry-run           只登录取 token，不回写 metapi
 *   --limit <n>         最多处理 n 个账号
 *   --out <file>        报告输出路径（默认 /tmp/browser-assisted-login-report.json）
 *   --fix-metadata      登录成功后顺带修正 autoRelogin.username 与账号显示名
 *   --tencent <mode>    腾讯滑块验证码处理方式：skip（默认，直接报告需要人工）/ manual（弹出人工协助面板）/ auto（通过 CDP 识别缺口并模拟真人拖动）
 *   --tencent-wait <s>  manual 模式等待人工完成的秒数（默认 300）
 *   --tencent-dx <px>   auto 模式的拖动距离（CSS 像素）
 *   --cdp <url>         auto 模式使用的 Chrome DevTools 地址（默认 http://127.0.0.1:16003）
 *   --verbose           打印 bsk 输出摘要
 */
import { spawnSync } from 'node:child_process';
import { createHash, createDecipheriv } from 'node:crypto';
import fs from 'node:fs';
import { autoDragTencentCaptcha, submitTencentLogin } from './tencent-cdp.mjs';

const BSK = process.env.BSK || '/vol1/@appshare/Harness/.local/bin/bsk';
const BSK_ENV = { ...process.env, PATH: `${process.env.PATH || ''}:/vol1/@appshare/Harness/.local/bin` };
const BASE = (argValue('metapi') || process.env.METAPI_BASE_URL || 'http://10.10.10.8:4002').replace(/\/$/, '');
const TOKEN = argValue('token') || process.env.METAPI_AUTH_TOKEN || '';
const SECRET = process.env.METAPI_CREDENTIAL_SECRET || TOKEN;
const DRY_RUN = hasFlag('dry-run');
const FIX_METADATA = hasFlag('fix-metadata');
const CLEAR_RECOVERY = hasFlag('clear-recovery');
const VERBOSE = hasFlag('verbose');
const OUT = argValue('out') || '/tmp/browser-assisted-login-report.json';
const LIMIT = Number(argValue('limit') || 0);
const ONLY_IDS = (argValue('ids') || '').split(',').map((v) => Number(v.trim())).filter((v) => Number.isFinite(v) && v > 0);
const CREDS_FILE = argValue('creds');
const TENCENT_MODE = (argValue('tencent') || 'skip').toLowerCase();
const TENCENT_WAIT = Math.max(30, Number(argValue('tencent-wait') || 300));
const TENCENT_DX = Number(argValue('tencent-dx') || 0);
const CDP_URL = argValue('cdp') || process.env.CDP_URL || 'http://127.0.0.1:16003';

function argValue(name) {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && i + 1 < process.argv.length) return process.argv[i + 1];
  const p = process.argv.find((a) => a.startsWith(`--${name}=`));
  return p ? p.slice(name.length + 3) : '';
}
function hasFlag(name) { return process.argv.includes(`--${name}`); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function decryptSecret(cipherText) {
  if (!SECRET) return null;
  const parts = String(cipherText || '').split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') return null;
  try {
    const key = createHash('sha256').update(SECRET.trim()).digest();
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(parts[1], 'base64url'));
    d.setAuthTag(Buffer.from(parts[2], 'base64url'));
    return Buffer.concat([d.update(Buffer.from(parts[3], 'base64url')), d.final()]).toString('utf8');
  } catch { return null; }
}

async function api(path, init = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${TOKEN}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers || {}) },
  });
  const text = await res.text();
  let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

function bsk(args, timeoutMs = 120000) {
  const res = spawnSync(BSK, args, { encoding: 'utf8', timeout: timeoutMs, env: BSK_ENV, maxBuffer: 32 * 1024 * 1024 });
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '', error: res.error };
}
function bskJson(args, timeoutMs) {
  const r = bsk([...args, '--json'], timeoutMs);
  const text = r.stdout.trim();
  const start = text.indexOf('{');
  if (start < 0) return { ok: false, error: (r.stderr || text).slice(0, 400), raw: r };
  try { return { ok: true, value: JSON.parse(text.slice(start)) }; }
  catch (e) { return { ok: false, error: `bad json: ${e.message}: ${text.slice(0, 200)}`, raw: r }; }
}

const PAGE_PROBE = `(async () => {
  const ts = window.turnstile;
  let resp = null;
  try { resp = ts && ts.getResponse ? ts.getResponse() : null; } catch (e) { resp = null; }
  let settings = null;
  try {
    const r = await fetch('/api/v1/settings/public', { credentials: 'include' });
    if (r.ok) settings = await r.json();
  } catch (e) { settings = null; }
  const tencentWidget = typeof window.TencentCaptcha === 'function'
    || !!document.querySelector('#tencent-captcha-dy__robot_id, [class*="tencent-captcha-dy__"]');
  return JSON.stringify({
    url: location.href,
    title: document.title,
    ready: document.readyState,
    turnstile: typeof ts,
    token: resp ? String(resp) : null,
    tencent: tencentWidget,
    tencentEnabled: !!(settings && (settings.tencent_captcha_enabled === true || settings.tencentCaptchaEnabled === true)),
    turnstileEnabled: !!(settings && (settings.turnstile_enabled === true || settings.turnstileEnabled === true)),
    siteKey: (settings && (settings.turnstile_site_key || settings.turnstileSiteKey)) || null,
    hasLoginForm: !!document.querySelector('input[type="password"]'),
    hasStoredRefresh: !!localStorage.getItem('refresh_token'),
    text: (document.body ? document.body.innerText : '').slice(0, 400),
  });
})()`;

async function probePage(scope) {
  const r = bskJson(['evaluate', '--scope', scope, '--unverified', PAGE_PROBE], 60000);
  if (!r.ok) return { ok: false, error: r.error };
  try { return { ok: true, data: JSON.parse(r.value.value) }; }
  catch { return { ok: false, error: 'probe parse failed' }; }
}

// 少数部署只输出 Turnstile 容器却从不挂载组件（mhapi.net 即如此），
// 表现为页面里没有 iframe、getResponse() 永远为空。这里显式 render 一次兜底。
const RENDER_TURNSTILE = (siteKey) => `(async () => {
  const ts = window.turnstile;
  if (!ts || typeof ts.render !== 'function') return JSON.stringify({ ok: false, reason: 'turnstile 未加载' });
  const host = document.querySelector('.turnstile-container > div > div')
    || document.querySelector('.cf-turnstile')
    || document.querySelector('[data-sitekey]');
  if (!host) return JSON.stringify({ ok: false, reason: '未找到 Turnstile 容器' });
  if (!host.dataset.metapiRendered) {
    host.dataset.metapiRendered = '1';
    try { ts.render(host, { sitekey: ${JSON.stringify(siteKey)}, theme: 'auto' }); }
    catch (e) { return JSON.stringify({ ok: false, reason: String((e && e.message) || e) }); }
  }
  return JSON.stringify({ ok: true });
})()`;

async function renderTurnstileFallback(scope, siteKey) {
  if (!siteKey) return { ok: false, error: '缺少 turnstile sitekey' };
  const started = evalJson(scope, RENDER_TURNSTILE(siteKey), 60000);
  if (!started.ok) return { ok: false, error: started.error };
  if (!started.data.ok) return { ok: false, error: started.data.reason };
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const p = await probePage(scope);
    if (p.ok && p.data.token) return { ok: true, token: p.data.token };
    await sleep(2000);
  }
  return { ok: false, error: '显式渲染后仍未取得 token' };
}

function evalJson(scope, expr, timeoutMs = 60000) {
  const r = bskJson(['evaluate', '--scope', scope, '--unverified', expr], timeoutMs);
  if (!r.ok) return { ok: false, error: r.error };
  try { return { ok: true, data: JSON.parse(r.value.value) }; }
  catch (e) { return { ok: false, error: `evaluate 结果解析失败: ${e.message}` }; }
}

function currentObservation(scope) {
  const r = bskJson(['sync', '--scope', scope], 60000);
  return r.ok ? r.value.observation_id : '';
}

const STORED_AUTH_EXPR = `(() => {
  let user = null;
  try { user = JSON.parse(localStorage.getItem('auth_user') || 'null'); } catch (e) { user = null; }
  const exp = Number(localStorage.getItem('token_expires_at')) || 0;
  return JSON.stringify({
    access_token: localStorage.getItem('auth_token'),
    refresh_token: localStorage.getItem('refresh_token'),
    expires_in: exp ? Math.max(0, Math.round((exp - Date.now()) / 1000)) : null,
    user_id: user && (user.id ?? user.user_id ?? null),
    username: (user && (user.username || user.nickname)) || null,
  });
})()`;

async function readStoredAuth(scope) {
  return evalJson(scope, STORED_AUTH_EXPR);
}

async function refreshInPage(scope, refreshToken) {
  const expr = `(async () => {
    const resp = await fetch('/api/v1/auth/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: ${JSON.stringify(JSON.stringify({ refresh_token: refreshToken }))} });
    const text = await resp.text();
    let data = null; try { data = JSON.parse(text); } catch (e) { data = null; }
    const d = data && data.data;
    return JSON.stringify({
      status: resp.status,
      access_token: d && d.access_token,
      refresh_token: d && d.refresh_token || null,
      expires_in: d && d.expires_in || null,
      user_id: d && d.user && (d.user.id ?? d.user.user_id ?? null),
      username: d && d.user && (d.user.username || d.user.nickname) || null,
    });
  })()`;
  const r = await evalJson(scope, expr, 60000);
  if (!r.ok || !r.data || r.data.status !== 200 || !r.data.access_token) return { ok: false, result: r.data || null, error: r.error || `HTTP ${r.data && r.data.status}` };
  return { ok: true, data: r.data };
}

async function fillLoginForm(scope, email, password) {
  const expr = `(() => {
    const set = (el, val) => {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      desc.set.call(el, val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.dispatchEvent(new Event('blur', { bubbles: true }));
    };
    const inputs = [...document.querySelectorAll('input')];
    const emailEl = inputs.find((e) => e.type === 'email')
      || inputs.find((e) => /邮箱|email/i.test(e.placeholder || '') || /email/i.test(e.name || '') || /email/i.test(e.autocomplete || ''));
    const pwEl = inputs.find((e) => e.type === 'password')
      || inputs.find((e) => /密码|password/i.test(e.placeholder || ''));
    if (!emailEl || !pwEl) return JSON.stringify({ ok: false, inputs: inputs.map((e) => ({ type: e.type, placeholder: e.placeholder })) });
    set(emailEl, ${JSON.stringify(email)});
    set(pwEl, ${JSON.stringify(password)});
    return JSON.stringify({ ok: true });
  })()`;
  return evalJson(scope, expr);
}

async function openTencentCaptcha(scope) {
  const obs = currentObservation(scope);
  if (!obs) return { ok: false, error: '无法获取 observation' };
  const r = bskJson(['click', '#tencent-captcha-dy__robot_id', '--scope', scope, '--observation', obs], 60000);
  await sleep(1500);
  return { ok: r.ok, error: r.ok ? '' : r.error };
}

async function requestTencentHelp(scope, { accountId, email }) {
  const prompt = `账号 #${accountId}（${email}）需要登录：请在浏览器里完成腾讯滑块验证，然后点击“登录”。完成后页面会进入控制台。`;
  const criteria = JSON.stringify({ any: [{ url_contains: '/dashboard' }], stable_for_ms: 1000 });
  const r = bsk(['request-help', '--scope', scope, '--prompt', prompt,
    '--target', '#tencent-captcha-dy__robot_id', '--completion-criteria', criteria,
    '--timeout', `${TENCENT_WAIT}s`], (TENCENT_WAIT + 30) * 1000);
  const text = `${r.stdout || ''}\n${r.stderr || ''}`.trim();
  if (/outcome=timed_out/.test(text)) return { ok: false, error: `等待人工完成超时（${TENCENT_WAIT}s）` };
  return { ok: r.status === 0, error: text.slice(0, 400) };
}

async function clickLoginButton(scope) {
  const expr = `(() => {
    const b = [...document.querySelectorAll('button')].find((x) => /登录|sign in|login/i.test(x.textContent || '') && !x.disabled);
    if (!b) return JSON.stringify({ ok: false, reason: '没有可点击的登录按钮' });
    b.click();
    return JSON.stringify({ ok: true, text: (b.textContent || '').trim() });
  })()`;
  return evalJson(scope, expr);
}

async function loginWithTencent({ email, password, scope, accountId, siteUrl }) {
  // 浏览器里可能还留着上一次登录的会话：先用 refresh 验证，能复用就不碰验证码。
  const stored = await readStoredAuth(scope);
  if (stored.ok && stored.data.refresh_token) {
    const refreshed = await refreshInPage(scope, stored.data.refresh_token);
    if (refreshed.ok) return { ok: true, result: refreshed.data, provider: 'tencent', reused: true };
  }

  const filled = await fillLoginForm(scope, email, password);
  if (!filled.ok || !filled.data.ok) {
    return { ok: false, stage: 'tencent', error: `填写登录表单失败: ${filled.error || JSON.stringify(filled.data)}` };
  }
  await openTencentCaptcha(scope);

  if (TENCENT_MODE === 'auto') {
    const auto = await autoDragTencentCaptcha({ siteUrl, cdpUrl: CDP_URL, overrideDx: TENCENT_DX });
    if (!auto.ok) return { ok: false, stage: 'tencent', error: auto.error };
    if (VERBOSE) console.log(`  [cdp] 滑块拖动 ${Math.round(auto.dx)}px，缺口 ${JSON.stringify(auto.hole)}`);
    // 登录提交与 token 读取都走 CDP：bsk 会话在页面跳转后会结束，容易读不到 localStorage。
    const submitted = await submitTencentLogin({ siteUrl, cdpUrl: CDP_URL });
    if (submitted.ok) {
      return { ok: true, result: submitted.data, provider: 'tencent', reused: false };
    }
    return { ok: false, stage: 'tencent', error: submitted.error };
  } else if (TENCENT_MODE === 'manual') {
    const help = await requestTencentHelp(scope, { accountId, email });
    if (!help.ok) return { ok: false, stage: 'tencent', error: `人工协助未完成: ${help.error}` };
  } else {
    return { ok: false, stage: 'tencent', error: '站点启用了腾讯滑块验证码：请加 --tencent manual（人工完成）或 --tencent auto --tencent-dx <像素>' };
  }

  // 滑块通过后立刻提交登录，再轮询 localStorage；不要把等待放在点击之前，
  // 否则验证码票据/按钮状态可能已经变化，登录请求根本不会发出。
  let lastClick = null;
  for (let i = 0; i < 20; i += 1) {
    const s = await readStoredAuth(scope);
    if (s.ok && s.data.refresh_token) return { ok: true, result: s.data, provider: 'tencent', reused: false };
    if (i === 0 || i === 6 || i === 12) {
      lastClick = await clickLoginButton(scope);
      if (VERBOSE && lastClick.ok) console.log(`  [tencent] 点击登录: ${JSON.stringify(lastClick.data)}`);
    }
    await sleep(1000);
  }
  return { ok: false, stage: 'tencent', error: `腾讯滑块流程结束但未读到登录态（点击结果 ${JSON.stringify(lastClick && lastClick.data)}）` };
}

const WAF_MARKERS = ['Sorry, you have been blocked', 'Attention Required', 'Just a moment', 'Enable JavaScript and cookies'];
function classifyBlock(text) {
  const hit = WAF_MARKERS.find((m) => text.includes(m));
  return hit || null;
}

function parseCfg(raw) {
  try { return JSON.parse(raw || '{}'); } catch { return {}; }
}

/** 历史版本会把用户名末尾数字（如 1397762773 → 97762773）当作 platformUserId 存下来。 */
function guessTailId(username) {
  const m = String(username || '').trim().match(/(\d{3,8})$/);
  return m ? Number(m[1]) : 0;
}

function describeIdentity(cfg, username, reportedUserId) {
  const siteUserId = Number(reportedUserId) || 0;
  const storedUserId = Number(cfg.platformUserId) || 0;
  const guessId = guessTailId(username);
  const idState = !siteUserId ? 'unknown'
    : !storedUserId ? 'missing'
      : storedUserId === siteUserId ? 'match'
        : storedUserId === guessId ? 'guessed' : 'conflict';
  return { siteUserId, storedUserId, idState };
}

async function loginOnSite({ siteUrl, email, password, scope, accountId }) {
  bsk(['close', '--scope', scope], 30000);
  const opened = bskJson(['open', `${siteUrl.replace(/\/$/, '')}/login`, '--scope', scope, '--timeout-ms', '45000'], 90000);
  if (!opened.ok) return { ok: false, stage: 'open', error: opened.error };

  const deadline = Date.now() + 45000;
  let probe = null;
  let lastProbeError = '';
  while (Date.now() < deadline) {
    const p = await probePage(scope);
    if (p.ok) {
      probe = p.data;
      const blocked = classifyBlock(probe.text || '');
      if (blocked) return { ok: false, stage: 'waf', error: `Cloudflare 拦截: ${blocked}` };
      if (probe.tencent || probe.tencentEnabled) break;
      if (probe.token) break;
    } else {
      lastProbeError = p.error || '';
    }
    await sleep(1500);
  }
  if (!probe) return { ok: false, stage: 'probe', error: `页面探测失败: ${lastProbeError}` };
  // 浏览器里已有登录态时直接刷新复用，避免为了拿 token 再创建一次会话。
  if (probe.hasStoredRefresh) {
    const stored = await readStoredAuth(scope);
    if (stored.ok && stored.data.refresh_token) {
      const refreshed = await refreshInPage(scope, stored.data.refresh_token);
      if (refreshed.ok) return { ok: true, result: refreshed.data, provider: 'browser-session', reused: true };
    }
  }
  if (probe.tencent || probe.tencentEnabled) {
    return loginWithTencent({ email, password, scope, accountId, siteUrl });
  }
  let token = probe.token || '';
  if (!token && (probe.siteKey || probe.turnstileEnabled)) {
    const fallback = await renderTurnstileFallback(scope, probe.siteKey);
    if (fallback.ok) {
      token = fallback.token;
      if (VERBOSE) console.log(`  ${scope}: Turnstile 首次未渲染，已显式兜底`);
    } else if (VERBOSE) {
      console.log(`  ${scope}: Turnstile 兜底失败（${fallback.error}），仍按无 token 继续`);
    }
  }

  const payload = { email, password, turnstile_token: token };
  const expr = `(async () => { const resp = await fetch('/api/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: ${JSON.stringify(JSON.stringify(payload))} }); const text = await resp.text(); let data = null; try { data = JSON.parse(text); } catch {} const d = data && data.data; return JSON.stringify({ status: resp.status, code: data && data.code, message: data && (data.message || data.reason || ''), access_token: d && d.access_token, refresh_token: d && d.refresh_token || null, expires_in: d && d.expires_in || null, requires_2fa: !!(d && d.requires_2fa), user_id: d && d.user && (d.user.id ?? d.user.user_id ?? null), username: d && d.user && d.user.username || null }); })()`;
  const r = bskJson(['evaluate', '--scope', scope, '--unverified', expr], 60000);
  if (!r.ok) return { ok: false, stage: 'login', error: r.error };
  let result;
  try { result = JSON.parse(r.value.value); } catch { return { ok: false, stage: 'login', error: 'login 结果解析失败' }; }
  if (result.status === 200 && result.access_token) return { ok: true, result, provider: 'turnstile', turnstile: !!token };
  return { ok: false, stage: 'login', error: `HTTP ${result.status} ${result.message || ''}`.trim(), result };
}

async function main() {
  if (!TOKEN) { console.error('缺少 metapi AUTH_TOKEN（--token 或 METAPI_AUTH_TOKEN）'); process.exit(2); }
  if (!['skip', 'manual', 'auto'].includes(TENCENT_MODE)) {
    console.error(`无效的 --tencent ${TENCENT_MODE}（可选 skip / manual / auto）`);
    process.exit(2);
  }
  const list = await api('/api/accounts');
  if (list.status !== 200) { console.error(`读取账号失败: HTTP ${list.status}`); process.exit(2); }
  const accounts = list.data.accounts || [];
  const plainCreds = new Map();
  if (CREDS_FILE) {
    for (const c of JSON.parse(fs.readFileSync(CREDS_FILE, 'utf8'))) plainCreds.set(Number(c.id), c);
  }
  const candidates = accounts.filter((a) => {
    if (ONLY_IDS.length) return ONLY_IDS.includes(a.id);
    if (a.site?.platform !== 'sub2api') return false;
    if (a.status !== 'expired') return false;
    const cfg = parseCfg(a.extraConfig);
    return Boolean(cfg.autoRelogin?.passwordCipher) || plainCreds.has(a.id);
  });
  const selected = LIMIT > 0 ? candidates.slice(0, LIMIT) : candidates;
  console.log(`待处理账号 ${selected.length} 个: ${selected.map((a) => a.id).join(',') || '(无)'}`);
  const results = [];
  for (const account of selected) {
    const cfg = parseCfg(account.extraConfig);
    const plain = plainCreds.get(account.id);
    const email = String(plain?.email || cfg.autoRelogin?.username || (account.username || '')).trim();
    const password = plain?.password || decryptSecret(cfg.autoRelogin?.passwordCipher);
    const base = { id: account.id, site: account.site?.name, url: account.site?.url, email };
    if (!/@/.test(email)) { results.push({ ...base, ok: false, stage: 'credential', error: '缺少邮箱登录标识' }); console.log(`#${account.id} 跳过：缺少邮箱`); continue; }
    if (!password) { results.push({ ...base, ok: false, stage: 'credential', error: '缺少密码（无 autoRelogin 且未提供 --creds）' }); console.log(`#${account.id} 跳过：缺少密码`); continue; }
    const scope = `bal-${account.id}`;
    process.stdout.write(`#${account.id} ${account.site?.name} ... `);
    const login = await loginOnSite({ siteUrl: account.site.url, email, password, scope, accountId: account.id });
    bsk(['close', '--scope', scope], 30000);
    if (!login.ok) {
      results.push({ ...base, ok: false, stage: login.stage, error: login.error });
      console.log(`失败(${login.stage}) ${login.error}`);
      continue;
    }
    const t = login.result;
    if (t.requires_2fa) {
      results.push({ ...base, ok: false, stage: '2fa', error: '站点启用了 2FA，需要 TOTP' });
      console.log('需要 2FA');
      continue;
    }
    if (DRY_RUN) {
      const idInfo = describeIdentity(cfg, account.username, t.user_id);
      results.push({ ...base, ok: true, dryRun: true, ...idInfo, hasRefresh: !!t.refresh_token });
      console.log(`登录成功（dry-run，userId=${idInfo.siteUserId}，stored=${idInfo.storedUserId || '-'}，idState=${idInfo.idState}，refresh=${t.refresh_token ? 'yes' : 'no'}）`);
      continue;
    }
    const idInfo = describeIdentity(cfg, account.username, t.user_id);
    const readAccount = async () => {
      const list = await api('/api/accounts');
      return (list.data?.accounts || []).find((item) => item.id === account.id) || {};
    };
    if (!t.refresh_token) {
      results.push({ ...base, ok: false, stage: 'refresh-token', error: '登录响应未返回 refresh_token', ...idInfo });
      console.log('跳过：登录响应未返回 refresh_token');
      continue;
    }
    if (CLEAR_RECOVERY) {
      // 手工登录拿到的是完整会话；直接写入 access token 并清掉 authRecovery，
      // 避免 refresh_rejected 的 action_required 把托管刷新链永久挡住。
      const nextCfg = { ...parseCfg(account.extraConfig) };
      delete nextCfg.authRecovery;
      const tokenExpiresAt = t.expires_in ? Date.now() + Number(t.expires_in) * 1000 : Date.now();
      nextCfg.sub2apiAuth = { refreshToken: t.refresh_token, tokenExpiresAt };
      const inject = await api(`/api/accounts/${account.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          accessToken: t.access_token,
          extraConfig: nextCfg,
          status: account.status === 'disabled' ? 'disabled' : 'active',
          refreshToken: t.refresh_token,
          tokenExpiresAt,
        }),
      });
      if (inject.status !== 200) {
        const injectMsg = typeof inject.data?.message === 'string' ? inject.data.message : '';
        results.push({ ...base, ok: false, stage: 'inject', error: `写入会话失败 HTTP ${inject.status} ${injectMsg}`.trim(), ...idInfo });
        console.log(`写入会话失败 HTTP ${inject.status} ${injectMsg}`.trim());
        continue;
      }
      const balance = await api(`/api/accounts/${account.id}/balance`, { method: 'POST' });
      await sleep(1500);
      const saved = await readAccount();
      if (balance.status !== 200 || saved.status !== 'active') {
        const msg = typeof balance.data?.message === 'string' ? balance.data.message : `HTTP ${balance.status}`;
        results.push({ ...base, ok: false, stage: 'balance', error: msg, status: saved.status, ...idInfo });
        console.log(`刷新失败 ${msg}（status=${saved.status}）`);
        continue;
      }
      results.push({ ...base, ok: true, userId: idInfo.siteUserId, status: saved.status, balance: saved.balance, ...idInfo });
      console.log(`成功（直写会话） userId=${idInfo.siteUserId} status=${saved.status} balance=${saved.balance}`);
      continue;
    }
    // 注入新 refresh token 并把访问令牌标记为到期，交给 metapi 托管刷新链
    // (refreshSub2ApiManagedSession) 换取 access token。该链路不做身份判定，
    // 不会像 rebind-session 那样把历史上按用户名尾号猜出来的 platformUserId
    // 误判成“身份迁移”并重建 extraConfig。
    const inject = await api(`/api/accounts/${account.id}`, {
      method: 'PUT',
      body: JSON.stringify({ refreshToken: t.refresh_token, tokenExpiresAt: Date.now() }),
    });
    if (inject.status !== 200) {
      const injectMsg = typeof inject.data?.message === 'string' ? inject.data.message : '';
      results.push({ ...base, ok: false, stage: 'inject', error: `写入 refresh token 失败 HTTP ${inject.status} ${injectMsg}`.trim(), ...idInfo });
      console.log(`写入 refresh token 失败 HTTP ${inject.status} ${injectMsg}`.trim());
      continue;
    }
    let balance = { status: 0 };
    let saved = {};
    // 后台调度器可能在本轮处理前把账号快照为 expired，失败回写会覆盖刚恢复的状态，
    // 所以刷新后短暂复查，必要时重发一次余额请求（此时 access token 已有效）。
    for (let attempt = 0; attempt < 3; attempt += 1) {
      balance = await api(`/api/accounts/${account.id}/balance`, { method: 'POST' });
      await sleep(1500);
      saved = await readAccount();
      if (balance.status === 200 && saved.status === 'active') break;
      await sleep(4000);
    }
    const savedCfg = parseCfg(saved.extraConfig);
    if (balance.status !== 200 || saved.status !== 'active') {
      const msg = typeof balance.data?.message === 'string' ? balance.data.message : `HTTP ${balance.status}`;
      results.push({ ...base, ok: false, stage: 'balance', error: msg, status: saved.status, health: saved.runtimeHealth?.state, ...idInfo });
      console.log(`刷新失败 ${msg}（status=${saved.status}）`);
      continue;
    }
    if (FIX_METADATA && email && savedCfg.autoRelogin?.username !== email) {
      const nextCfg = { ...savedCfg, autoRelogin: { ...(savedCfg.autoRelogin || {}), username: email } };
      const put = await api(`/api/accounts/${account.id}`, { method: 'PUT', body: JSON.stringify({ extraConfig: nextCfg }) });
      if (put.status !== 200) console.log(`(元数据修正失败 HTTP ${put.status})`);
    }
    results.push({ ...base, ok: true, userId: idInfo.siteUserId, status: saved.status, balance: saved.balance, ...idInfo });
    console.log(`成功 userId=${idInfo.siteUserId} status=${saved.status} balance=${saved.balance}`);
  }
  const summary = {
    at: new Date().toISOString(),
    dryRun: DRY_RUN,
    total: results.length,
    ok: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    results,
  };
  fs.writeFileSync(OUT, JSON.stringify(summary, null, 2));
  console.log(`\n完成：成功 ${summary.ok} / 失败 ${summary.failed}，报告 ${OUT}`);
  for (const r of results.filter((x) => !x.ok)) console.log(`  #${r.id} ${r.site}: [${r.stage}] ${r.error}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
