/* 浏览器端到端冒烟：启动静态服务器 + 无头 Chrome，经 CDP 验证 Vue 挂载/交互/告警，并截图。
 * 运行：node test/browser-smoke.mjs
 */
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOT_DIR = '/tmp/cut-paper-shots';
fs.mkdirSync(SHOT_DIR, { recursive: true });
const PORT = 8137;
const CDP_PORT = 9337;
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PROFILE = `/tmp/cut-chrome-profile-${process.pid}`;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json'
};
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const fp = path.join(ROOT, p);
  if (!fp.startsWith(ROOT)) { res.writeHead(403); return res.end('forbidden'); }
  fs.readFile(fp, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found: ' + p); }
    res.writeHead(200, { 'content-type': MIME[path.extname(fp)] || 'application/octet-stream' });
    res.end(data);
  });
});
await new Promise(r => server.listen(PORT, '127.0.0.1', r));

const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--disable-extensions', `--remote-debugging-port=${CDP_PORT}`, '--remote-allow-origins=*',
  `--user-data-dir=${PROFILE}`, '--window-size=1500,1080', 'about:blank'
], { stdio: ['ignore', 'pipe', 'pipe'] });
chrome.stderr.on('data', d => { /* 保留但不刷屏 */ });

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function getJson(url, opts) {
  for (let i = 0; i < 40; i++) {
    try { return await (await fetch(url, opts)).json(); } catch { await sleep(250); }
  }
  throw new Error('DevTools endpoint not ready: ' + url);
}

let failures = 0;
function assert(cond, msg) {
  if (cond) console.log('  ✓ ' + msg);
  else { console.error('  ✗ ' + msg); failures++; }
}

try {
  await getJson(`http://127.0.0.1:${CDP_PORT}/json/version`);
  const list = await getJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
  const target = list.find(t => t.type === 'page') || list[0];
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

  let msgId = 0;
  const pending = new Map();
  const consoleErrors = [];
  const exceptions = [];
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      consoleErrors.push(m.params.args.map(a => a.value || a.description || '').join(' '));
    }
    if (m.method === 'Runtime.exceptionThrown') {
      exceptions.push((m.params.exceptionDetails.exception && m.params.exceptionDetails.exception.description)
        || m.params.exceptionDetails.text);
    }
  };
  const send = (method, params = {}) => new Promise(resolve => {
    const id = ++msgId;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evalJs = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) {
      throw new Error('JS exception: ' + JSON.stringify(r.result.exceptionDetails));
    }
    return r.result.result.value;
  };
  const shot = async name => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOT_DIR, name), Buffer.from(r.result.data, 'base64'));
    console.log('  📸 ' + path.join(SHOT_DIR, name));
  };
  const clipShot = async (name, selector) => {
    const rect = await evalJs(`(()=>{const c=document.querySelector(${JSON.stringify(selector)});const r=c.getBoundingClientRect();return {x:r.left,y:r.top,width:r.width,height:r.height};})()`);
    const r = await send('Page.captureScreenshot', { format: 'png', clip: { ...rect, scale: 2 } });
    fs.writeFileSync(path.join(SHOT_DIR, name), Buffer.from(r.result.data, 'base64'));
    console.log('  🔍 ' + path.join(SHOT_DIR, name));
  };
  const clickByText = async text => evalJs(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim().includes(${JSON.stringify(text)})); if(!b) throw new Error('button not found: '+${JSON.stringify(text)}); b.click(); return true;})()`);

  await send('Runtime.enable');
  await send('Page.enable');

  // 1) 初始安全样例（团花 8 份）
  console.log('— 初始加载（http, 团花-8 安全样例）—');
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/index.html` });
  await sleep(2800);
  assert(await evalJs('!!window.__cutVm'), 'Vue 应用已挂载（window.__cutVm 存在）');
  assert(await evalJs('window.__cutVm.preset.id') === 'round-8', '默认预设为 round-8');
  assert(await evalJs('window.__cutVm.strokes.length') === 4, '载入 4 笔安全样例');
  assert(await evalJs('__cutVm.issues.danger.length') === 0, '安全样例无剪断告警');
  assert(await evalJs('__cutVm.issues.margin.length') === 0, '安全样例无留边告警');
  assert(await evalJs('__cutVm.issues.conflict.length') === 0, '安全样例无阴阳混用');
  assert(await evalJs('document.querySelectorAll("canvas").length') === 2, '两个画布均存在');
  await shot('01-safe-round8.png');
  await clipShot('01b-preview-zoom.png', '.preview-wrap canvas');

  // 像素级验证：阴刻圆心与阳刻线中心应被 destination-out 挖空（alpha=0），红纸处不透明
  const px = await evalJs(`(()=>{
    const c=__cutVm.$refs.previewCanvas, ctx=c.getContext('2d');
    const r=c.getBoundingClientRect(), dpr=c.width/r.width;
    const pad=Math.max(16,Math.min(r.width,r.height)*0.055);
    const sc=(Math.min(r.width,r.height)-pad*2)/200, ox=r.width/2, oy=r.height/2;
    const sample=(sx,sy)=>{const x=Math.round((ox+sx*sc)*dpr),y=Math.round((oy+sy*sc)*dpr);const d=ctx.getImageData(x,y,1,1).data;return [d[0],d[1],d[2],d[3]];};
    return { yin: sample(0,74), yang: sample(0,58.5), paper: sample(-90,-90) };
  })()`);
  assert(px.yin[3] === 0, '阴刻圆孔中心已挖空 (alpha=0): ' + JSON.stringify(px.yin));
  assert(px.yang[3] === 0, '阳刻剪口线中心已挖空 (alpha=0): ' + JSON.stringify(px.yang));
  assert(px.paper[3] === 255 && px.paper[0] > 150, '红纸区域不透明且为红色: ' + JSON.stringify(px.paper));

  // 2) 风险样例 → 三类告警 + 红标
  console.log('— 载入风险样例 —');
  await clickByText('载入风险样例');
  await sleep(700);
  const risk = await evalJs(`({d:__cutVm.issues.danger.length,m:__cutVm.issues.margin.length,c:__cutVm.issues.conflict.length, ids:__cutVm.issues.danger.map(x=>x.strokeId), banner:!!document.querySelector('.danger-banner')})`);
  assert(risk.d >= 1, '风险样例产生剪断告警行: ' + JSON.stringify(risk));
  assert(risk.m >= 1, '风险样例产生留边告警行');
  assert(risk.c >= 1, '风险样例产生阴阳冲突行');
  assert(risk.ids.includes('risk-cut'), 'risk-cut 被标为剪断: ' + risk.ids);
  assert(risk.banner, '红色风险横幅显示');
  await shot('02-risk-round8.png');
  await clipShot('02b-risk-preview-zoom.png', '.preview-wrap canvas');

  // 3) 切换折法到对折 3 次
  console.log('— 切换对折 3 次 —');
  await clickByText('对折');
  await sleep(300);
  await clickByText('3 次 · 8 层');
  await sleep(500);
  assert(await evalJs('__cutVm.preset.id') === 'half-3', '切换到 half-3');
  assert(await evalJs('__cutVm.strokes.length') === 3, 'half-3 载入其安全样例 3 笔');
  assert(await evalJs('__cutVm.issues.danger.length+__cutVm.issues.margin.length+__cutVm.issues.conflict.length') === 0, 'half-3 安全样例零告警');
  await shot('03-safe-half3.png');
  await clipShot('03b-fold-zoom.png', '.fold-wrap canvas');

  // 4) 真实指针拖拽绘制（CDP 输入事件）
  console.log('— CDP 真实拖拽绘制一笔 —');
  const target_pt = await evalJs(`(()=>{
    const vm=window.__cutVm, c=vm.$refs.foldCanvas, r=c.getBoundingClientRect();
    const pts=vm.preset.packet.vertices, bb=PaperCut.bboxOf(pts);
    const cw=r.width, ch=r.height, pad=Math.max(22,Math.min(cw,ch)*0.08);
    const sc=Math.min((cw-pad*2)/(bb.maxX-bb.minX),(ch-pad*2)/(bb.maxY-bb.minY));
    const ox=cw/2-((bb.minX+bb.maxX)/2)*sc, oy=ch/2-((bb.minY+bb.maxY)/2)*sc;
    const toS=p=>({x:r.left+ox+p.x*sc, y:r.top+oy+p.y*sc});
    return { a:toS({x:60,y:-45}), b:toS({x:90,y:-45}) };
  })()`);
  const mouse = (type, x, y, buttons) => send('Input.dispatchMouseEvent', {
    type, x: Math.round(x), y: Math.round(y), button: type === 'mouseReleased' ? 'left' : 'left',
    buttons: buttons || 0, clickCount: 1
  });
  await mouse('mouseMoved', target_pt.a.x, target_pt.a.y, 0);
  await mouse('mousePressed', target_pt.a.x, target_pt.a.y, 1);
  for (let i = 1; i <= 10; i++) {
    await mouse('mouseMoved',
      target_pt.a.x + (target_pt.b.x - target_pt.a.x) * i / 10,
      target_pt.a.y + (target_pt.b.y - target_pt.a.y) * i / 10, 1);
    await sleep(16);
  }
  await mouse('mouseReleased', target_pt.b.x, target_pt.b.y, 0);
  await sleep(500);
  const drawn = await evalJs(`(()=>{const vm=__cutVm;const last=vm.strokes[vm.strokes.length-1];return {n:vm.strokes.length,lastPts:last&&last.points?last.points.length:-1,lastId:last&&last.id,hasUser:vm.strokes.some(s=>String(s.id).indexOf('u')===0)};})()`);
  console.log('    拖拽结果: ' + JSON.stringify(drawn));
  assert(drawn.n === 4 && drawn.hasUser && drawn.lastPts >= 2, '拖拽产生 1 笔新剪口（共 4 笔，用户笔点数=' + drawn.lastPts + '）');
  await shot('04-after-draw.png');

  // 5) file:// 直接打开（用户双击场景）
  console.log('— file:// 双击打开场景 —');
  await send('Page.navigate', { url: 'file://' + path.join(ROOT, 'index.html') });
  await sleep(2500);
  assert(await evalJs('!!window.__cutVm') === true, 'file:// 下 Vue 正常挂载');
  assert(await evalJs('__cutVm.strokes.length') === 4, 'file:// 下样例正常载入');
  await shot('05-file-protocol.png');

  // 6) 控制台错误汇总
  await sleep(300);
  assert(exceptions.length === 0, '无未捕获 JS 异常' + (exceptions.length ? '：' + exceptions.join(' | ') : ''));
  const realConsoleErrors = consoleErrors.filter(e => !/favicon|Failed to load resource.*favicon/i.test(e));
  assert(realConsoleErrors.length === 0, '无 console.error' + (realConsoleErrors.length ? '：' + realConsoleErrors.join(' | ') : ''));

  ws.close();
} catch (e) {
  console.error('冒烟脚本异常:', e);
  failures++;
} finally {
  try { chrome.kill(); } catch {}
  server.close();
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}
}

console.log(failures === 0 ? '\n浏览器冒烟全部通过，截图在 ' + SHOT_DIR : `\n浏览器冒烟有 ${failures} 项失败`);
process.exit(failures === 0 ? 0 : 1);
