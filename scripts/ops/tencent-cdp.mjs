
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let sharp = null;
try { sharp = require('sharp'); } catch { sharp = null; }

const GEOM_EXPR = '(() => {' +
  'const q=(s)=>document.querySelector(s);' +
  'const get=(e)=>{if(!e)return null;const s=e.style.backgroundImage||"";if(s.indexOf("url(")<0)return null;return s.charAt(4)===String.fromCharCode(34)?s.slice(5,-2):s.slice(4,-1);};' +
  'const bg=q(".tencent-captcha-dy__verify-bg-img"),fg=q(".tencent-captcha-dy__fg-item"),area=q(".tencent-captcha-dy__image-area"),slider=q(".tencent-captcha-dy__slider-block");' +
  'const br=bg?bg.getBoundingClientRect():null,fr=fg?fg.getBoundingClientRect():null,ar=area?area.getBoundingClientRect():null,sr=slider?slider.getBoundingClientRect():null;' +
  'return JSON.stringify({bg:get(bg),bgW:br?br.width:0,bgH:br?br.height:0,fgLeft:fr?fr.left:0,fgTop:fr?fr.top:0,fgW:fr?fr.width:0,areaLeft:ar?ar.left:0,areaTop:ar?ar.top:0,areaW:ar?ar.width:0,sliderX:sr?sr.left+sr.width/2:0,sliderY:sr?sr.top+sr.height/2:0});' +
'})()';

const STATE_EXPR = '(() => {' +
  'const q=(s)=>document.querySelector(s);' +
  'const err=q(".tencent-captcha-dy__verify-error-text-aria");' +
  'const dlg=q("#tCaptchaDyContent");' +
  'const box=q(".tencent-captcha-dy__verify-success, .tencent-captcha-dy__success, [class*=success]");' +
  'return JSON.stringify({err:err?err.innerText:"",dialog:!!dlg&&getComputedStyle(dlg).display!=="none",success:!!box});' +
'})()';

async function findTargets(cdpUrl, siteUrl) {
  const list = await (await fetch(cdpUrl + '/json/list')).json();
  const pages = list.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!pages.length) throw new Error('CDP 没有可用页面');
  let host = '';
  try { host = new URL(siteUrl).host; } catch { host = ''; }
  const matched = pages.filter((t) => { try { return host && new URL(t.url).host === host; } catch { return false; } });
  // bsk 会保留旧标签页；优先当前登录页，避免抓到后台/已隐藏的验证码 DOM。
  return matched.sort((a, b) => Number(b.url.includes('/login')) - Number(a.url.includes('/login')));
}

async function openSession(wsUrl) {
  if (typeof WebSocket !== 'function') throw new Error('当前 Node 没有全局 WebSocket，需 Node >= 22');
  const ws = new WebSocket(wsUrl);
  const pending = new Map();
  let seq = 0;
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (!m.id || !pending.has(m.id)) return;
    const p = pending.get(m.id); pending.delete(m.id);
    if (m.error) p.reject(new Error(JSON.stringify(m.error))); else p.resolve(m.result);
  };
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP WebSocket 连接超时')), 10000);
    ws.onopen = () => { clearTimeout(timer); resolve(); };
    ws.onerror = () => { clearTimeout(timer); reject(new Error('CDP WebSocket 连接失败')); };
  });
  const send = (method, params) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });
  const evalv = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
    return r.result.value;
  };
  return { send, evalv, close: () => ws.close() };
}

async function detectHole(buf) {
  if (!sharp) throw new Error('缺少 sharp 依赖，无法识别滑块缺口');
  const { data, info } = await sharp(buf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height;
  const mask = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i += 1) {
    const r = data[i * 3], g = data[i * 3 + 1], b = data[i * 3 + 2];
    const brown = r >= 45 && r <= 110 && g >= 25 && g <= 80 && b >= 5 && b <= 55;
    // 部分主题的缺口是暗灰色而不是棕褐色；用低亮度+低饱和兜底。
    const hi = Math.max(r, g, b), lo = Math.min(r, g, b);
    const dark = hi <= 100 && hi - lo <= 40 && g >= 30 && lo >= 20;
    if (brown || dark) mask[i] = 1;
  }
  const seen = new Uint8Array(W * H);
  const comps = [];
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const idx = y * W + x;
      if (!mask[idx] || seen[idx]) continue;
      const stack = [idx]; seen[idx] = 1;
      let n = 0, minx = x, maxx = x, miny = y, maxy = y;
      while (stack.length) {
        const q = stack.pop(); const qx = q % W, qy = (q - qx) / W;
        n += 1;
        if (qx < minx) minx = qx; if (qx > maxx) maxx = qx;
        if (qy < miny) miny = qy; if (qy > maxy) maxy = qy;
        for (const d of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = qx + d[0], ny = qy + d[1];
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const ni = ny * W + nx;
          if (mask[ni] && !seen[ni]) { seen[ni] = 1; stack.push(ni); }
        }
      }
      comps.push({ n, minx, maxx, miny, maxy, w: maxx - minx + 1, h: maxy - miny + 1 });
    }
  }
  comps.sort((a, b) => b.n - a.n);
  const pick = comps.find((c) => c.n >= 3000 && c.n <= 8000 && c.w >= 50 && c.w <= 120 && c.h >= 50 && c.h <= 120);
  if (!pick) return null;
  return { cx: (pick.minx + pick.maxx) / 2, cy: (pick.miny + pick.maxy) / 2, bbox: pick, width: W, height: H };
}

async function humanDrag(send, sx, sy, dx) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: sx, y: sy, button: 'none', buttons: 0 });
  await sleep(350);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: sx, y: sy, button: 'left', buttons: 1, clickCount: 1 });
  await sleep(500);
  // 步数按距离缩放：短距离仍走 120 步会慢到不像人（86px 要 3 秒），容易被风控判为脚本。
  const steps = Math.max(24, Math.min(120, Math.round(Math.abs(dx) / 2)));
  for (let i = 1; i <= steps; i += 1) {
    const p = i / steps;
    const e = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
    const jitter = (Math.random() - 0.5) * 2.5 * Math.sin(p * Math.PI);
    const x = sx + dx * e + jitter;
    const y = sy + (Math.random() - 0.5) * 1.6;
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 });
    await sleep(15 + Math.random() * 20);
  }
  await sleep(700);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: sx + dx, y: sy, button: 'left', buttons: 0, clickCount: 1 });
}

export async function autoDragTencentCaptcha(opts) {
  const cdpUrl = (opts.cdpUrl || 'http://127.0.0.1:16003').replace(/\/$/, '');
  const targets = await findTargets(cdpUrl, opts.siteUrl);
  if (!targets.length) throw new Error('CDP 没有该站点的标签页');
  let lastError = '未找到可见的腾讯验证码';
  for (const target of targets) {
    const session = await openSession(target.webSocketDebuggerUrl);
    try {
      let geom = null;
      let clickedBox = false;
      for (let i = 0; i < 24; i += 1) {
        const raw = await session.evalv(GEOM_EXPR);
        const candidate = raw ? JSON.parse(raw) : null;
        // 离屏/隐藏的旧对话框 rect 会变成 0 或负值，必须跳过。
        if (candidate && candidate.bg && candidate.fgW > 0 && candidate.areaLeft > -1000 && candidate.sliderX > 0) { geom = candidate; break; }
        // 页面刚打开时 bsk 的 click 可能点在按钮挂载之前，这里用 CDP 真鼠标补点一次。
        if (!clickedBox && i === 4) {
          clickedBox = true;
          const boxRaw = await session.evalv('(() => { const b=document.querySelector("#tencent-captcha-dy__robot_id"); if(!b) return null; const r=b.getBoundingClientRect(); return JSON.stringify({x:r.left+r.width/2,y:r.top+r.height/2,w:r.width}); })()');
          const box = boxRaw ? JSON.parse(boxRaw) : null;
          if (box && box.w > 0) {
            await session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y, button: 'none', buttons: 0 });
            await sleep(200);
            await session.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', buttons: 1, clickCount: 1 });
            await sleep(80);
            await session.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', buttons: 0, clickCount: 1 });
          }
        }
        await sleep(500);
      }
      if (!geom) continue;
      const buf = Buffer.from(await (await fetch(geom.bg)).arrayBuffer());
      if (!buf.length) { lastError = '验证码背景图下载为空'; continue; }
      const hole = await detectHole(buf);
      if (!hole) return { ok: false, error: '未能从背景图识别滑块缺口' };
      const holeCx = (hole.cx / hole.width) * geom.bgW + geom.areaLeft;
      const computed = holeCx - (geom.fgLeft + geom.fgW / 2);
      const dx = opts.overrideDx ? Number(opts.overrideDx) : computed;
      if (!(dx > 5) || dx > geom.areaW * 0.9) return { ok: false, error: '滑块拖动距离异常: ' + Math.round(dx) };
      await humanDrag(session.send, geom.sliderX, geom.sliderY, dx);
      await sleep(2500);
      const state = JSON.parse(await session.evalv(STATE_EXPR));
      if (state.err) return { ok: false, error: '腾讯验证码未通过: ' + state.err, dx };
      return { ok: true, dx, hole: hole.bbox, state };
    } finally {
      session.close();
    }
  }
  return { ok: false, error: lastError };
}


/** 滑块通过后用 CDP 提交登录并读取 localStorage，避免 bsk 会话在页面跳转后失效。 */
export async function submitTencentLogin(opts) {
  const cdpUrl = (opts.cdpUrl || 'http://127.0.0.1:16003').replace(/\/$/, '');
  const targets = await findTargets(cdpUrl, opts.siteUrl);
  let lastError = '没有该站点的标签页';
  for (const target of targets) {
    const session = await openSession(target.webSocketDebuggerUrl);
    try {
      let clicked = 0;
      for (let i = 0; i < 30; i += 1) {
        const raw = await session.evalv('JSON.stringify({url:location.href,rt:localStorage.getItem("refresh_token"),at:localStorage.getItem("access_token"),exp:localStorage.getItem("token_expires_at"),user:localStorage.getItem("auth_user")})');
        const st = raw ? JSON.parse(raw) : null;
        if (st && st.rt) {
          let user = null;
          try { user = st.user ? JSON.parse(st.user) : null; } catch { user = null; }
          return { ok: true, data: { access_token: st.at, refresh_token: st.rt, token_expires_at: Number(st.exp) || null, user_id: user && (user.id ?? user.user_id) || null, username: user && (user.username || user.nickname) || null } };
        }
        if (i === 0 || i % 6 === 0) {
          const btnRaw = await session.evalv('(() => { const b=[...document.querySelectorAll("button")].find((x)=>/登录|sign in|login/i.test(x.textContent||"")&&!x.disabled); if(!b) return null; const r=b.getBoundingClientRect(); return JSON.stringify({x:r.left+r.width/2,y:r.top+r.height/2,w:r.width}); })()');
          const btn = btnRaw ? JSON.parse(btnRaw) : null;
          if (btn && btn.w > 0) {
            await session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: btn.x, y: btn.y, button: 'none', buttons: 0 });
            await sleep(150);
            await session.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: btn.x, y: btn.y, button: 'left', buttons: 1, clickCount: 1 });
            await sleep(80);
            await session.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: btn.x, y: btn.y, button: 'left', buttons: 0, clickCount: 1 });
            clicked += 1;
          } else {
            lastError = '没有可点击的登录按钮';
          }
        }
        await sleep(800);
      }
      lastError = '未读到登录态（点击 ' + clicked + ' 次）';
    } finally {
      session.close();
    }
  }
  return { ok: false, error: lastError };
}
