import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PAGE='file://'+resolve(here, '..', 'index.html')+'?speed=8';
const PORT=9384;
const profile=mkdtempSync(join(tmpdir(),'cf-e2e-'));
const chrome=spawn(CHROME,['--headless=new','--disable-gpu','--no-sandbox','--no-first-run','--disable-extensions','--remote-debugging-port='+PORT,'--user-data-dir='+profile,'--window-size=1500,1100','about:blank'],{stdio:['ignore','pipe','pipe']});
let list=null; for(let i=0;i<60;i++){try{list=await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()}catch{}; if(list&&list.some(t=>t.type==='page'&&t.webSocketDebuggerUrl))break; await new Promise(r=>setTimeout(r,300));}
const ws=new WebSocket(list.find(t=>t.type==='page'&&t.webSocketDebuggerUrl).webSocketDebuggerUrl); await new Promise(r=>ws.onopen=r);
let id=0; const pending=new Map(); const errors=[];
ws.onmessage=e=>{const m=JSON.parse(e.data); if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);} else if(m.method==='Runtime.exceptionThrown') errors.push('EXC '+JSON.stringify(m.params.exceptionDetails)); else if(m.method==='Runtime.consoleAPICalled'&&m.params.type==='error') errors.push('CONSOLE '+JSON.stringify(m.params.args.map(a=>a.value))); else if(m.method==='Log.entryAdded'&&m.params.entry.level==='error') errors.push('LOG '+m.params.entry.text);};
const send=(method,params={})=>new Promise((res,rej)=>{const i=++id;pending.set(i,m=>m.error?rej(new Error(method+': '+m.error.message)):res(m.result));ws.send(JSON.stringify({id:i,method,params}));});
const ev=async expr=>{const r=await send('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true}); if(r.exceptionDetails) throw new Error('页面异常 '+JSON.stringify(r.exceptionDetails)); return r.result.value;};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');
await send('Page.navigate',{url:PAGE}); await sleep(800);
await ev(`document.querySelector('[data-act="addPlayer"]').click(); document.querySelector('[data-act="addPlayer"]').click(); document.querySelectorAll('[data-act="toggleBot"]')[1].click(); document.querySelectorAll('[data-act="toggleBot"]')[2].click(); document.querySelector('[data-act="startGame"]').click();`);
await sleep(200);
await ev(`document.querySelector('.dreambtn').click()`); await sleep(200);
let clicks=0;
for(let step=0; step<5000; step++) {
  const st=JSON.parse(await ev(`JSON.stringify({phase:window.__cfState?window.__cfState.phase:'none', cur:window.__cfState?window.__cfState.cur:-1, over:window.__cfState?window.__cfState.over:false, winner:window.__cfState?window.__cfState.winner:null, round:window.__cfState?window.__cfState.round:0, busy:!!document.querySelector('.center-wait'), modal:!!document.querySelector('.overlay')})`));
  if(st.over) break;
  const paused = await ev(`!!document.querySelector('.ai-readbar [data-act="continueAI"]')`);
  if(paused) { await ev(`document.querySelector('.ai-readbar [data-act="continueAI"]').click()`); clicks++; await sleep(120); continue; }
  if(st.modal) {
    const r=await ev(`(() => {
      const m=document.querySelector('.overlay'); if(!m) return 'none';
      const q=(s)=>m.querySelector(s);
      const click=(el)=>{ if(el && !el.disabled){el.click(); return el.getAttribute('data-act');} return null; };
      let a = click(q('[data-act="chooseDeal"][data-deck="small"]')) || click(q('[data-act="buyDeal"]')) || click(q('[data-act="doSell"]')) || click(q('[data-act="doStockSell"]')) || click(q('[data-act="stockSellSkip"]')) ||
              click(q('[data-act="doDoodad"]')) || click(q('[data-act="doCharity"][data-yes="1"]')) || click(q('[data-act="resolveSpecialDeal"]')) ||
              click(q('[data-act="ftBusiness"][data-buy="1"]')) || click(q('[data-act="ftDream"][data-buy="1"]')) || click(q('[data-act="ftCharity"][data-yes="1"]')) ||
              click(q('[data-act="marketSkip"]')) || click(q('[data-act="passDeal"]'));
      if(a) return a;
      return 'STUCK '+m.innerText.slice(0,200).replace(/\\n/g,' ');
    })()`);
    if(String(r).startsWith('STUCK')) { console.log('stuck modal',r); break; }
    clicks++; await sleep(80); continue;
  }
  if(st.busy) { await sleep(100); continue; }
  if(st.cur===0 && st.phase==='roll') { const r=await ev(`(() => { const b=document.querySelector('[data-act="roll"]'); if(b){b.click(); return 'roll';} return 'no-roll-btn'; })()`); if(r==='no-roll-btn') console.log('no roll btn', await ev('document.body.innerText.slice(0,300)')); clicks++; await sleep(80); continue; }
  if(st.cur===0 && st.phase==='end') { await ev(`document.querySelector('[data-act="endTurn"]').click()`); clicks++; await sleep(80); continue; }
  await sleep(100);
}
console.log('loop done step', await ev(`JSON.stringify({phase:window.__cfState.phase,over:window.__cfState.over,winner:window.__cfState.winner,round:window.__cfState.round,loglen:window.__cfState.log.length})`));
console.log('clicks',clicks,'errors',errors.length?errors.slice(0,3):'none');
await sleep(700);
writeFileSync('/tmp/new-e2e-end.png',Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64'));
ws.close(); chrome.kill(); setTimeout(()=>process.exit(errors.length?1:0),200);
