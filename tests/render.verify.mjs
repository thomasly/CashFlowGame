/**
 * 用 Edge（Chromium）+ CDP 做真实浏览器验证并截图。
 *   1) 打开页面，抓控制台报错与初始化自检
 *   2) 量关键元素的几何位置（表头 ↔ 栏位是否对齐）
 *   3) 真实点击「检 查」、选职业、加行
 *   4) 输出截图到 .verify/
 *
 * 运行： node tests/render.verify.mjs
 * 注意：Chromium 内核在受限沙箱下会启动即崩溃（0x80000003），需要放开沙箱权限。
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PAGE = 'file:///' + resolve('现金流游戏记录卡.html').replace(/\\/g, '/').replace(/#/g, '%23');
const OUT = resolve('.verify');
mkdirSync(OUT, { recursive: true });

const PORT = 9355;
const edge = spawn(EDGE, [
  '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run',
  '--disable-extensions', '--disable-breakpad', '--disable-crash-reporter', '--no-crashpad',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(tmpdir(), 'cf-verify-' + Date.now())}`,
  '--hide-scrollbars', '--window-size=1500,1200',
  '--enable-logging=stderr', '--v=0', PAGE
], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
let stderrBuf = '';
edge.stderr.on('data', (d) => { stderrBuf += d.toString(); });

let list = null;
for (let i = 0; i < 60; i++) {
  try { list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); } catch { list = null; }
  if (list && list.some((t) => t.type === 'page' && t.webSocketDebuggerUrl)) break;
  await new Promise((r) => setTimeout(r, 500));
}
if (!list) { console.log('CDP 未就绪；stderr：\n' + stderrBuf.slice(0, 600)); edge.kill(); process.exit(1); }
const target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res) => { ws.onopen = res; });
let id = 0; const pending = new Map(); const events = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  else if (m.method) events.push(m);
};
const send = (method, params = {}) => new Promise((res, rej) => {
  const i = ++id; pending.set(i, (m) => (m.error ? rej(new Error(method + ': ' + m.error.message)) : res(m.result)));
  ws.send(JSON.stringify({ id: i, method, params }));
});
const evalJS = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('页面异常: ' + JSON.stringify(r.exceptionDetails.exception));
  return r.result.value;
};

await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');
for (let i = 0; i < 40; i++) {
  if ((await evalJS('document.documentElement.getAttribute("data-ready")')) === '1') break;
  await new Promise((r) => setTimeout(r, 250));
}

console.log('\n===== 1. 页面健康 =====');
console.log('console 错误:', events.filter((e) => e.method === 'Log.entryAdded' && e.params.entry.level === 'error').map((e) => e.params.entry.text).join(' | ') || '无');
console.log('未捕获异常:', events.filter((e) => e.method === 'Runtime.exceptionThrown').map((e) => e.params.exceptionDetails.text).join(' | ') || '无');
console.log('初始化自检:', await evalJS("document.getElementById('jserr').style.display === 'block' ? document.getElementById('jserr').textContent : '未触发（正常）'"));
console.log('绑定字段数:', await evalJS('document.querySelectorAll("[data-path]").length'));

console.log('\n===== 2. 收入栏结构 =====');
console.log(await evalJS(`(() => {
  const t = (id) => [...document.querySelectorAll('#' + id + ' thead th')].map(x => x.textContent).join(' | ');
  const n = (id) => document.querySelectorAll('#' + id + ' tbody tr').length;
  return [
    '工资/利息 单行表行数: ' + document.querySelectorAll('#tbl-income-single tr').length,
    '股利      表头: ' + t('tbl-income-div') + '   行数: ' + n('tbl-income-div'),
    '房地产    表头: ' + t('tbl-income-re') + '   行数: ' + n('tbl-income-re'),
    '企业投资  表头: ' + t('tbl-income-biz') + '   行数: ' + n('tbl-income-biz'),
    '资产负债表·房地产行数: ' + n('tbl-asset-re') + '   企业投资行数: ' + n('tbl-asset-biz'),
    '负债明细行数: ' + n('tbl-debt-detail')
  ].join('\\n');
})()`));

console.log('\n===== 3. 表头 ↔ 栏位对齐（实测像素） =====');
console.log(await evalJS(`(() => {
  const out = [];
  const R = (s) => { const n = document.querySelector(s); return n ? n.getBoundingClientRect() : null; };
  const pair = (label, headSel, inpSel) => {
    const h = R(headSel), i = R(inpSel);
    if (!h || !i) { out.push(label + ': 元素缺失'); return; }
    out.push(label + ': 表头[' + h.left.toFixed(0) + ',' + h.right.toFixed(0) + ']  输入框右边缘 ' + i.right.toFixed(0) + '  差 ' + Math.abs(h.right - i.right).toFixed(1) + 'px');
  };
  pair('股利·股利列    ', '#tbl-income-div thead th.col:nth-child(2)', '#tbl-income-div tbody tr:nth-child(1) td.col input');
  pair('房地产·现金流  ', '#tbl-income-re thead th.col:nth-child(2)', '#tbl-income-re tbody tr:nth-child(1) td.col input');
  pair('房地产·首期支付', '#tbl-asset-re thead th.col:nth-child(2)', '#tbl-asset-re tbody tr:nth-child(1) td.col:nth-child(2) input');
  pair('房地产·总成本  ', '#tbl-asset-re thead th.col:nth-child(3)', '#tbl-asset-re tbody tr:nth-child(1) td.col:nth-child(3) input');
  const a = R('#tbl-asset tr:nth-child(1) th.lab'), b = R('#tbl-asset-re thead th.nm');
  out.push('合计行标签左边缘 ' + a.left.toFixed(1) + '  vs  明细表头左边缘 ' + b.left.toFixed(1));
  return out.join('\\n');
})()`));

console.log('\n===== 4. 真实点击「检 查」 =====');
console.log(await evalJS(`(() => {
  const btn = document.getElementById('btnCheck');
  const r = btn.getBoundingClientRect();
  const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  const before = getComputedStyle(document.getElementById('result')).display;
  btn.click();
  const box = document.getElementById('result');
  return JSON.stringify({ 命中元素: at ? (at.id || at.tagName) : null, 点击前: before,
    点击后: getComputedStyle(box).display, class: box.className,
    首行: (box.textContent || '').slice(0, 80) });
})()`));

console.log('\n===== 5. 真实交互：选职业 + 收入栏加行 =====');
console.log(await evalJS(`(() => {
  const s = document.getElementById('f-jobType');
  s.value = '医生';
  s.dispatchEvent(new Event('change', { bubbles: true }));
  const before = document.querySelectorAll('#tbl-income-re tbody tr').length;
  document.getElementById('btn-add-inc-re').click();
  const after = document.querySelectorAll('#tbl-income-re tbody tr').length;
  const bsAfter = document.querySelectorAll('#tbl-asset-re tbody tr').length;
  const debtAfter = document.querySelectorAll('#tbl-debt-detail tbody tr').length;
  const n = document.querySelectorAll('[data-path="rows.re.' + (after - 1) + '.name"]');
  n[0].value = '4 套组合式公寓';
  n[0].dispatchEvent(new Event('input', { bubbles: true }));
  const synced = n[1] && n[1].value === '4 套组合式公寓' && n[2] && n[2].value === '4 套组合式公寓';
  const inc = document.querySelector('[data-path="rows.re.' + (after - 1) + '.amount"]');
  if (inc) { inc.value = '800'; inc.dispatchEvent(new Event('input', { bubbles: true })); }
  const mort = document.querySelector('[data-path="reRows.' + (after - 1) + '.mortgage"]');
  if (mort) { mort.value = '80,000'; mort.dispatchEvent(new Event('input', { bubbles: true })); }
  document.getElementById('btnCheck').click();
  return JSON.stringify({ 工资: document.querySelector('[data-path="cur.salary"]').value,
    收入栏行数: before + ' → ' + after, 资产负债表行数: bsAfter, 负债明细行数: debtAfter,
    名称三处同步: synced, 名称输入框个数: n.length });
})()`));
await new Promise((r) => setTimeout(r, 400));

console.log('\n===== 6. 截图 =====');
async function shoot(name, clipExpr, scale) {
  const m = await send('Page.getLayoutMetrics');
  const W = Math.ceil(m.cssContentSize.width), H = Math.ceil(m.cssContentSize.height);
  const clip = clipExpr ? JSON.parse(await evalJS(clipExpr)) : null;
  await send('Emulation.setDeviceMetricsOverride', {
    width: clip ? 1400 : Math.max(W, 1440), height: clip ? 1000 : H,
    deviceScaleFactor: scale || 1, mobile: false
  });
  await new Promise((r) => setTimeout(r, 350));
  const res = await send('Page.captureScreenshot', {
    format: 'png', ...(clip ? { clip: { ...clip, scale: scale || 1 } } : {}), captureBeyondViewport: true
  });
  writeFileSync(join(OUT, name), Buffer.from(res.data, 'base64'));
  console.log('已保存 .verify/' + name);
}
/* 收入栏局部（含右侧汇总栏与资产负债表） */
await shoot('income.png', `(() => {
  const paper = document.getElementById('pageRatRace');
  const r = paper.getBoundingClientRect();
  const h = [...paper.querySelectorAll('h1')].find(x => x.textContent.includes('损 益 表'));
  const hr = h.getBoundingClientRect();
  const cash = paper.querySelector('#cashbox').getBoundingClientRect();
  return JSON.stringify({ x: Math.max(0, r.left - 14), y: hr.top + window.scrollY - 6,
    width: r.width + 28, height: (cash.top - hr.top) - 8 });
})()`, 2);
/* 整页 */
await send('Emulation.clearDeviceMetricsOverride');
await new Promise((r) => setTimeout(r, 300));
await shoot('full.png', null, 1);

ws.close(); edge.kill();
setTimeout(() => process.exit(0), 300);
