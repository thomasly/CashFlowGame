/**
 * headless Chrome + CDP 端到端：启动游戏 → 选梦想 → 人类玩家自动走若干回合 → 机器人自动玩 → 直到分出胜负
 * 用法： node tests/game.ui.verify.mjs
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PAGE = 'file://' + resolve('现金流游戏.html');
const PORT = 9377;
const profile = mkdtempSync(join(tmpdir(), 'cfgame-chrome-'));

const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run',
  '--disable-extensions', '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + profile, '--window-size=1500,1100', 'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] });

let list = null;
for (let i = 0; i < 60; i++) {
  try { list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); } catch { list = null; }
  if (list && list.some((t) => t.type === 'page' && t.webSocketDebuggerUrl)) break;
  await new Promise((r) => setTimeout(r, 300));
}
if (!list) { console.log('CDP 没就绪'); chrome.kill(); process.exit(1); }
const target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res) => (ws.onopen = res));

let id = 0; const pending = new Map(); const errors = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  else if (m.method === 'Runtime.exceptionThrown') errors.push('EXC ' + ((m.params.exceptionDetails.exception||{}).description || m.params.exceptionDetails.text));
  else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push('CONSOLE ' + JSON.stringify(m.params.args.map((a) => a.value)));
  else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errors.push('LOG ' + m.params.entry.text);
};
const send = (method, params = {}) => new Promise((res, rej) => {
  const i = ++id; pending.set(i, (m) => (m.error ? rej(new Error(method + ': ' + m.error.message)) : res(m.result)));
  ws.send(JSON.stringify({ id: i, method, params }));
});
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('页面异常: ' + JSON.stringify(r.exceptionDetails));
  return r.result.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');
await send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.__CF_SPEED = 40;' });
await send('Page.navigate', { url: PAGE });
await sleep(1200);

console.log('=== 1. 初始界面 ===');
console.log(await ev('JSON.stringify({h1: document.querySelector("h1").textContent, rows: document.querySelectorAll(".prow").length})'));

console.log('\n=== 2. 1 人类 + 2 机器人 → 开始 ===');
console.log(await ev(`(() => {
  document.querySelector('[data-act="add"]').click();
  document.querySelector('[data-act="add"]').click();
  document.querySelectorAll('[data-act="toggle"]')[1].click();
  document.querySelectorAll('[data-act="toggle"]')[2].click();
  document.querySelector('[data-act="start"]').click();
  return JSON.stringify({ modal: (document.querySelector('.modal h2')||{}).textContent,
    players: window.__cfState.players.map(p => p.name + (p.isBot ? '(bot)' : '(人)') + ' ' + p.career + ' 现金 ' + p.cash) });
})()`));

console.log('\n=== 2b. 布局度量 ===');
console.log(await ev(`(() => { const b=document.querySelector('.board').getBoundingClientRect(); const cell=document.querySelector('.cell').getBoundingClientRect(); return JSON.stringify({winW:innerWidth, bodyW:document.documentElement.scrollWidth, board:[Math.round(b.width),Math.round(b.height)], cell:[Math.round(cell.width),Math.round(cell.height)], sidebar: Math.round(document.querySelector('.sidebar').getBoundingClientRect().width)}); })()`));
writeFileSync('/tmp/cfgame_start.png', Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));

console.log('\n=== 3. 选梦想 → 自动跑完整局 ===');
let acted = 0;
for (let step = 0; step < 4000; step++) {
  const st = await ev(`(() => { const s = window.__cfState; if (!s) return 'nostate'; return JSON.stringify({phase:s.phase, cur:s.cur, bot:s.players[s.cur].isBot, winner:s.winner, over:s.over, round:s.round}); })()`);
  if (st === 'nostate') { await sleep(200); continue; }
  const s = JSON.parse(st);
  if (s.over) break;

  if (s.bot) { await sleep(80); continue; }

  /* 人类回合：按当前界面该做什么就点什么 */
  const r = await ev(`(() => {
    const m = document.querySelector('#modalRoot');
    if (m && m.querySelector('.modal')) {
      const pick = (sel) => { const b = m.querySelector(sel); if (b && !b.disabled) { b.click(); return b.getAttribute('data-act'); } return null; };
      let a = pick('[data-act="pickDream"]') || pick('[data-act="doDoodad"]') || pick('[data-act="doSell"]') ||
              pick('[data-act="marketSkip"]') || pick('[data-act="buyDeal"]') || pick('[data-act="passDeal"]') ||
              pick('[data-act="chooseDeal"]') || pick('[data-act="doCharity"]') || pick('[data-act="ftBusiness"]') ||
              pick('[data-act="ftDream"]') || pick('[data-act="ftCharity"]') || pick('[data-act="closeModal"]');
      if (a) return 'modal:' + a;
      return 'modal-stuck:' + m.innerText.slice(0,120);
    }
    const roll = document.querySelector('[data-act="roll"]');
    if (roll) { roll.click(); return 'roll'; }
    const end = document.querySelector('[data-act="endTurn"]');
    if (end) { end.click(); return 'end'; }
    return 'idle:' + (document.querySelector('#boardCenter')||{}).textContent;
  })()`);
  acted++;
  if (String(r).startsWith('modal-stuck') || String(r).startsWith('idle')) { console.log('stuck:', r); break; }
  await sleep(30);
}

const fin = JSON.parse(await ev(`(() => { const s = window.__cfState; return JSON.stringify({winner:s.winner, over:s.over, round:s.round, players:s.players.map(p=>({name:p.name, bot:p.isBot, stage:p.stage, cash:p.cash, passive:CFGame.passiveIncome(p), exp:CFGame.totalExpenses(p), ftInit:p.ftInitial, ftInc:CFGame.ftIncome(p), assets:p.assets.length, out:p.out}))}); })()`));
console.log('\n=== 4. 结果 ===');
console.log(JSON.stringify(fin, null, 1));
console.log('人类操作次数:', acted);
console.log('末 8 条日志:', await ev('JSON.stringify(window.__cfState.log.slice(-8).map(l=>l.text))'));

console.log('\n=== 5. 页面错误 ===');
console.log(errors.length ? errors.join('\n') : '无错误');

await send('Page.captureScreenshot', { format: 'png' }).then((r) => writeFileSync('/tmp/cfgame_probe.png', Buffer.from(r.data, 'base64')));
console.log('screenshot /tmp/cfgame_probe.png');

ws.close(); chrome.kill();
setTimeout(() => process.exit(errors.length ? 1 : 0), 300);
