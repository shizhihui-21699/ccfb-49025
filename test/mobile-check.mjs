/* 窄屏溢出诊断：420px 视口下测量关键容器/按钮的盒模型与 scrollWidth */
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8139, CDP = 9339;
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PROFILE = `/tmp/cut-chrome-mobile-${process.pid}`;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const fp = path.join(ROOT, p);
  fs.readFile(fp, (e, d) => { if (e) { res.writeHead(404); res.end(); } else { res.writeHead(200, { 'content-type': MIME[path.extname(fp)] || 'application/octet-stream' }); res.end(d); } });
});
await new Promise(r => server.listen(PORT, '127.0.0.1', r));
const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run',
  `--remote-debugging-port=${CDP}`, '--remote-allow-origins=*', `--user-data-dir=${PROFILE}`, 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function getJson(u) { for (let i = 0; i < 40; i++) { try { return await (await fetch(u)).json(); } catch { await sleep(200); } } throw new Error('cdp not ready'); }

try {
  await getJson(`http://127.0.0.1:${CDP}/json/version`);
  const list = await getJson(`http://127.0.0.1:${CDP}/json/list`);
  const t = list.find(x => x.type === 'page');
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pend = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async expr => (await send('Runtime.evaluate', { expression: expr, returnByValue: true })).result.result.value;
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 420, height: 900, deviceScaleFactor: 1, mobile: true });
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/index.html` });
  await sleep(2500);
  const report = await ev(`(()=>{
    const box = el => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return { x: Math.round(r.x), w: Math.round(r.width), cssW: cs.width, flex: cs.flex, wrap: cs.flexWrap, minW: cs.minWidth, padL: cs.paddingLeft, font: cs.fontSize, ws: cs.whiteSpace }; };
    const ta = document.querySelector('.top-actions');
    const br = document.querySelector('.btn-row');
    const seg5 = document.querySelector('.seg-5');
    return {
      innerW: window.innerWidth, scrollW: document.documentElement.scrollWidth,
      app: box(document.getElementById('app')),
      topbar: box(document.querySelector('.topbar')),
      topActions: box(ta),
      topBtns: [...ta.children].map(b => ({ t: b.textContent.trim(), ...box(b) })),
      btnRow: box(br),
      rowBtns: [...br.children].map(b => ({ t: b.textContent.trim(), ...box(b) })),
      seg5: box(seg5),
      seg5Btns: [...seg5.children].map(b => ({ t: b.textContent.trim(), ...box(b) }))
    };
  })()`);
  console.log(JSON.stringify(report, null, 1));
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync('/tmp/mobile-cdp.png', Buffer.from(shot.result.data, 'base64'));
  console.log('screenshot /tmp/mobile-cdp.png');
  ws.close();
} finally { chrome.kill(); server.close(); try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {} }
