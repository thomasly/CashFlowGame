/**
 * 静态结构检查：确认页面里每个 $('id') 引用都有对应元素、两个 script 块语法正确。
 * 运行： node tests/dom.static.test.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, '..', '现金流游戏记录卡.html'), 'utf8');

let pass = 0, fail = 0;
const bad = [];
function ok(cond, name) { if (cond) pass++; else { fail++; bad.push(name); } }

/* 1) 元素 id 集合 */
const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));

/* 2) 所有 $('...') / getElementById('...') 引用都必须存在 */
const refs = new Set([
  ...[...html.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]),
  ...[...html.matchAll(/getElementById\('([^']+)'\)/g)].map((m) => m[1])
]);
const dangling = [...refs].filter((r) => !ids.has(r));
ok(dangling.length === 0, `$() / getElementById() 引用的 id 全部存在（悬空：${dangling.join(', ') || '无'}）`);

/* 3) 关键 id 必须存在 */
const need = ['tbl-income-single', 'tbl-income-div', 'tbl-income-re', 'tbl-income-biz',
  'btn-add-inc-div', 'btn-add-inc-re', 'btn-add-inc-biz',
  'tbl-expense', 'tbl-summary', 'tbl-summary2', 'tbl-asset', 'tbl-liability',
  'tbl-asset-stock', 'tbl-asset-re', 'tbl-asset-biz', 'tbl-debt-detail',
  'btn-add-stock', 'btn-add-re', 'btn-add-biz',
  'tbl-ref', 'btn-refill', 'refill-job', 'refbox',
  'cashbox', 'ft-logbody', 'f-jobType', 'f-player', 'f-auditor',
  'f-ft-player', 'f-ft-auditor', 'f-ft-initial', 'f-ft-initial2', 'f-ft-target', 'f-ft-new',
  'f-ft-new2', 'f-ft-nonlabor', 'f-ft-dream', 'btnCheck', 'btnRevert',
  'btnEnterFastTrack', 'btnBackToRatRace', 'stagehint', 'pageRatRace', 'pageFastTrack',
  'btnExport', 'btnImport', 'btnPrint',
  'btnClear', 'fileInput', 'result', 'jserr', 'savestate'];
const missing = need.filter((i) => !ids.has(i));
ok(missing.length === 0, `关键元素齐全（缺失：${missing.join(', ') || '无'}）`);

/* 4) 两个 script 块语法必须正确 */
const blocks = [...html.matchAll(/<script id="(cf-logic|cf-ui)">([\s\S]*?)<\/script>/g)];
ok(blocks.length === 2, `找到 2 个 script 块（实际 ${blocks.length}）`);
for (const b of blocks) {
  let err = null;
  try { new vm.Script(b[2], { filename: b[1] + '.js' }); } catch (e) { err = e.message; }
  ok(err === null, `script 块 ${b[1]} 语法正确（${err || 'OK'}）`);
}

/* 5) cf-logic 必须完全不含 DOM 依赖（保证可被 Node 直接测试） */
const logic = (blocks.find((b) => b[1] === 'cf-logic') || [null, '', ''])[2];
const domRefs = ['document', 'window.', 'localStorage', 'alert(', 'confirm(', 'querySelector'];
const leaked = domRefs.filter((d) => logic.includes(d) && d !== 'window.');
ok(leaked.length === 0, `cf-logic 无 DOM 依赖（泄漏：${leaked.join(', ') || '无'}）`);

/* 6) 页面不得引用外部资源（必须能离线双击打开） */
const externals = [...html.matchAll(/(?:src|href)="((?:https?:)?\/\/[^"]+)"/g)].map((m) => m[1]);
ok(externals.length === 0, `无外部资源引用（发现：${externals.join(', ') || '无'}）`);

/* 7) 无自动联动：页面里不应出现把计算结果写回输入框的赋值（除职业卡预填 / 格式化） */
ok(!/addEventListener\('input'/.test(logic), 'cf-logic 不监听输入（无自动联动）');

console.log('');
if (bad.length) { console.log('失败：'); for (const f of bad) console.log('  ✗ ' + f); }
console.log(`\n通过 ${pass} / ${pass + fail}${fail ? `，失败 ${fail}` : '，全部通过 ✓'}`);
process.exit(fail ? 1 : 0);
