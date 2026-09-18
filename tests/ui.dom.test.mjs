/**
 * 真实的 DOM 端到端测试：解析 HTML 建真实元素树 + 事件冒泡，
 * 复现用户操作：选职业 → 从损益表往下填写 → 点「检查」→ 快车道。
 * 运行： node tests/ui.e2e.test.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, '..', '现金流游戏记录卡.html'), 'utf8');
const logicSrc = html.match(/<script id="cf-logic">([\s\S]*?)<\/script>/)[1];
const uiSrc = html.match(/<script id="cf-ui">([\s\S]*?)<\/script>/)[1];

/* ============================ DOM 桩 ============================ */
const VOID = new Set(['input', 'br', 'img', 'meta', 'link', 'hr']);
const allNodes = [];

function mkEl(tag) {
  const el = {
    tagName: String(tag).toUpperCase(), nodeType: 1,
    id: '', type: '', value: '', checked: false, title: '', placeholder: '', disabled: false,
    _attrs: {}, _handlers: {}, _texts: [], children: [], parentNode: null,
    _cls: new Set(),
    style: {},
    get textContent() {
      let s = this._texts.join('');
      for (const c of this.children) s += c.textContent;
      return s;
    },
    set textContent(v) { this._texts = [String(v)]; this.children = []; },
    get innerHTML() { return this._html || ''; },
    set innerHTML(v) { this._html = String(v); this._texts = []; this.children = []; },
    get className() { return [...this._cls].join(' '); },
    set className(v) { this._cls = new Set(String(v).split(/\s+/).filter(Boolean)); },
    get classList() {
      const self = this;
      return {
        add: (c) => self._cls.add(c),
        remove: (c) => self._cls.delete(c),
        contains: (c) => self._cls.has(c),
        toggle: (c) => (self._cls.has(c) ? self._cls.delete(c) : self._cls.add(c))
      };
    },
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c; },
    setAttribute(k, v) { this._attrs[k] = String(v); if (k === 'id') this.id = String(v); },
    getAttribute(k) { return this._attrs[k] === undefined ? null : this._attrs[k]; },
    addEventListener(t, fn) { (this._handlers[t] = this._handlers[t] || []).push(fn); },
    scrollIntoView() {}, focus() {}, blur() {}, click() { fireEvent(this, 'click'); },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      const self = this;
      return selectAll(sel).filter((e) => {
        if (e === self) return false;
        for (let p = e.parentNode; p; p = p.parentNode) if (p === self) return true;
        return false;
      });
    },
    append(...n) { n.forEach((x) => this.appendChild(x)); }
  };
  allNodes.push(el);
  return el;
}

/* 解析 HTML → 真实元素树（input 等 void 元素按自闭合处理，不压栈） */
const stack = [];
let root = null;
const byId = new Map();

const BODY_START = html.indexOf('<body');
const LOGIC_START = html.indexOf('<script id="cf-logic"');
const SEG = html.slice(BODY_START >= 0 ? BODY_START : 0,
                       LOGIC_START > 0 ? LOGIC_START : html.length);
const tokenRe = /<\/?[a-zA-Z][\w-]*(?:"[^"]*"|[^>"])*?>/g;
{
  let last = 0, m;
  const takeText = (upto) => {
    if (upto <= last) return;
    const txt = SEG.slice(last, upto).replace(/\s+/g, ' ').trim();
    if (txt) {
      const node = mkEl('#text');
      node.nodeType = 3;
      node._texts = [txt];
      const parent = stack[stack.length - 1];
      if (parent) parent.appendChild(node);
    }
  };
  while ((m = tokenRe.exec(SEG)) !== null) {
    takeText(m.index);
    last = tokenRe.lastIndex;
    const token = m[0];
    if (/^<\//.test(token)) { if (stack.length > 1) stack.pop(); continue; }
    const tag = (token.match(/^<([a-zA-Z][\w-]*)/) || [])[1].toLowerCase();
    const attrs = token.slice(1 + tag.length);
    if (tag === 'script' || tag === 'style') { stack.push(mkEl(tag)); continue; }
    const el = mkEl(tag);
    for (const a of attrs.matchAll(/([\w:-]+)="([^"]*)"/g)) {
      el.setAttribute(a[1], a[2]);
      if (a[1] === 'type') el.type = a[2];
    }
    if (el.id) byId.set(el.id, el);
    const parent = stack[stack.length - 1] || root;
    if (parent) parent.appendChild(el); else root = el;
    if (!VOID.has(tag)) stack.push(el);
  }
  takeText(SEG.length);
}
root = root || html;

function selMatch(el, sel) {
  sel = sel.trim();
  if (sel === 'input') return el.tagName === 'INPUT';
  if (sel === '[data-path]') return el.getAttribute('data-path') !== null;
  let m = /^\[data-path\^="([^"]*)"\]$/.exec(sel);
  if (m) { const d = el.getAttribute('data-path'); return d !== null && d.startsWith(m[1]); }
  m = /^\[data-path="([^"]*)"\]$/.exec(sel);
  if (m) return el.getAttribute('data-path') === m[1];
  if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
  return false;
}
function matchesSimple(el, part) {
  part = part.trim();
  if (!part) return true;
  if (part.startsWith('#')) return el.id === part.slice(1);
  if (part.startsWith('.')) return el.classList.contains(part.slice(1));
  if (part === '[data-path]') return el.getAttribute('data-path') !== null;
  let m = /^\[data-path\^="([^"]*)"\]$/.exec(part);
  if (m) { const d = el.getAttribute('data-path'); return d !== null && d.startsWith(m[1]); }
  m = /^\[data-path="([^"]*)"\]$/.exec(part);
  if (m) return el.getAttribute('data-path') === m[1];
  return el.tagName === part.toUpperCase();
}
function descendants(node, out) {
  for (const c of node.children) { out.push(c); descendants(c, out); }
  return out;
}
function selectAll(sel) {
  const parts = String(sel).trim().split(/\s+(?![^\[]*\])/);
  let cur = parts[0].startsWith('#')
    ? [byId.get(parts[0].slice(1))].filter(Boolean)
    : allNodes.filter((e) => e !== root && matchesSimple(e, parts[0]));
  for (let i = 1; i < parts.length; i++) {
    const next = [];
    for (const base of cur) {
      for (const d of descendants(base, [])) {
        if (matchesSimple(d, parts[i]) && !next.includes(d)) next.push(d);
      }
    }
    cur = next;
  }
  return cur;
}
const qa = (sel) => selectAll(sel);



function fireEvent(target, type) {
  /* 真实浏览器里事件会从 target 冒泡到 document（真正的 document 节点），
     我们的桩里 document 不在 parentNode 链上，所以最后单独派发一次。 */
  for (let n = target; n; n = n.parentNode) {
    for (const fn of (n._handlers[type] || [])) fn({ target, type, preventDefault() {}, stopPropagation() {} });
  }
  const docFn = documentStub._h && documentStub._h[type];
  if (docFn) docFn({ target, type, preventDefault() {}, stopPropagation() {} });
}

const documentStub = {
  documentElement: root || mkEl('html'),
  body: allNodes.find((n) => n.tagName === 'BODY'),
  getElementById: (id) => byId.get(id) || null,
  createElement: (t) => mkEl(t),
  createTextNode: (t) => { const n = mkEl('#text'); n.nodeType = 3; n._texts = [String(t)]; return n; },
  querySelector: (sel) => qa(sel)[0] || null,
  querySelectorAll: (sel) => qa(sel),
  addEventListener: (t, fn) => { (documentStub._h = documentStub._h || {})[t] = fn; },
  _h: {},
  _handlers: {}
};

const storage = new Map();
const sandbox = {
  console, document: documentStub,
  localStorage: {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k)
  },
  setTimeout: (fn) => { fn(); return 0; }, clearTimeout() {},
  alert: () => {}, confirm: () => true,
  Blob: class {}, URL: { createObjectURL: () => 'blob:', revokeObjectURL() {} },
  Date, Math, JSON, Object, Array, String, Number, isFinite, RegExp, Error, parseInt, parseFloat
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
sandbox.window.addEventListener = () => {};

vm.createContext(sandbox);
vm.runInContext(logicSrc, sandbox, { filename: 'cf-logic.js' });
vm.runInContext(uiSrc, sandbox, { filename: 'cf-ui.js' });

/* ============================ 断言 ============================ */
let pass = 0, fail = 0; const bad = [];
const ok = (c, n) => { if (c) pass++; else { fail++; bad.push(n); } };
const eq = (a, e, name) => {
  const sa = JSON.stringify(a), se = JSON.stringify(e);
  ok(sa === se, name + '  期望=' + se + ' 实际=' + sa);
};

const jserr = byId.get('jserr');
ok(!/JS-ERROR/.test(jserr.textContent), `初始化无脚本错误（${jserr.textContent.slice(0, 150)}）`);
ok((byId.get('btnCheck')._handlers.click || []).length > 0, '「检查」按钮已挂上 click 处理器');
ok(!!byId.get('btnRevert'), '工具栏有「回到上次通过」按钮');
ok(byId.get('btnRevert').disabled === true, '还没有回退点时「回到上次通过」是禁用的');
ok((byId.get('btnRevert')._handlers.click || []).length > 0, '「回到上次通过」按钮已挂上 click 处理器');
ok(!!documentStub._h.input, 'document 已挂 input 监听');

function setField(path, value) {
  const n = documentStub.querySelector('[data-path="' + path + '"]');
  if (!n) throw new Error('找不到字段 ' + path);
  n.value = String(value);
  fireEvent(n, 'input');
  return n;
}
function blurField(path) { fireEvent(documentStub.querySelector('[data-path="' + path + '"]'), 'blur'); }
function setCheckbox(path, checked) {
  const n = documentStub.querySelector('[data-path="' + path + '"]');
  if (!n) throw new Error('找不到复选框 ' + path);
  n.checked = !!checked;
  fireEvent(n, 'input');
  return n;
}
function runCheck() { fireEvent(byId.get('btnCheck'), 'click'); return byId.get('result'); }

/* ---- 步骤 0：12 种职业卡对照表已渲染 ---- */
{
  const rows = documentStub.querySelectorAll('#tbl-ref tbody tr');
  ok(rows.length === 12, '职业卡对照表渲染出 12 行（实际 ' + rows.length + '）');
  const heads = documentStub.querySelectorAll('#tbl-ref thead th');
  ok(heads.length === 13, '对照表有 13 列（实际 ' + heads.length + '）');
  const doctor = rows.find((r) => r.getAttribute('data-job') === '医生');
  ok(!!doctor, '对照表包含“医生”一行');
  ok(doctor && doctor.textContent.indexOf('13,200') >= 0, '医生的工资 13,200 出现在对照表里');
  ok(doctor && doctor.textContent.indexOf('9,650') >= 0, '医生的总支出 9,650 出现在对照表里');
}

/* ---- 步骤 0b：资产负债表的结构与表头 ---- */
{
  function heads(id) {
    return documentStub.querySelectorAll('#' + id + ' thead th').map((th) => th.textContent);
  }
  function bodyRows(id) {
    return documentStub.querySelectorAll('#' + id + ' tbody tr');
  }
  eq(heads('tbl-asset-stock'), ['股票 / 基金名称', '股数', '每股成本'], '股票明细表表头');
  eq(heads('tbl-asset-re'), ['房地产种类', '首期支付', '总成本'], '房地产明细表表头');
  eq(heads('tbl-asset-biz'), ['企业名称', '首期支付', '总成本'], '企业投资明细表表头');

  ok(bodyRows('tbl-asset-stock').length === 2, '股票明细默认 2 行（实际 ' + bodyRows('tbl-asset-stock').length + '）');
  /* 房地产 / 企业投资的行数由收入栏决定，默认各 1 行 */
  ok(bodyRows('tbl-asset-re').length === 1, '房地产明细默认 1 行（跟收入栏一致，实际 ' + bodyRows('tbl-asset-re').length + '）');
  ok(bodyRows('tbl-asset-biz').length === 1, '企业投资明细默认 1 行（跟收入栏一致，实际 ' + bodyRows('tbl-asset-biz').length + '）');

  /* 每行必须是 3 个单元格（名称 / 金额 / 金额），否则与表头对不齐 */
  for (const id of ['tbl-asset-stock', 'tbl-asset-re', 'tbl-asset-biz']) {
    const rows = bodyRows(id);
    const widths = rows.map((r) => r.children.length);
    ok(widths.every((w) => w === 3), id + ' 每行都是 3 列（实际 ' + widths.join(',') + '）');
  }
  /* 负债明细默认行数 = 1 房地产 + 1 企业 = 2 */
  ok(bodyRows('tbl-debt-detail').length === 2, '负债明细默认 2 行（实际 ' + bodyRows('tbl-debt-detail').length + '）');

  /* 资产 / 负债合计表各单元格 2 列 */
  for (const id of ['tbl-asset', 'tbl-liability']) {
    const rows = documentStub.querySelectorAll('#' + id + ' tr');
    ok(rows.every((r) => r.children.length === 2), id + ' 合计表每行 2 列');
  }
}

/* ---- 步骤 0c：收入栏的多行结构 ---- */
{
  function heads(id) {
    return documentStub.querySelectorAll('#' + id + ' thead th').map((th) => th.textContent);
  }
  eq(heads('tbl-income-div'), ['股票 / 基金名称', '股利（现金流）'], '股利明细表表头');
  eq(heads('tbl-income-re'), ['房地产种类', '现金流'], '房地产收入明细表表头');
  eq(heads('tbl-income-biz'), ['企业名称', '现金流'], '企业投资收入明细表表头');

  /* 工资 / 利息仍然各一行（单行表里 2 行） */
  eq(documentStub.querySelectorAll('#tbl-income-single tr').length, 2, '工资与利息各一行');

  for (const [id, label] of [['tbl-income-div', '股利'], ['tbl-income-re', '房地产'], ['tbl-income-biz', '企业投资']]) {
    const rows = documentStub.querySelectorAll('#' + id + ' tbody tr');
    ok(rows.length === 1, label + ' 收入明细默认 1 行（实际 ' + rows.length + '）');
    ok(rows.every((r) => r.children.length === 2), label + ' 收入明细每行 2 列');
  }
}

/* ---- 步骤 0d：收入加行 → 资产负债表同步 ---- */
{
  const incBefore = documentStub.querySelectorAll('#tbl-income-re tbody tr').length;
  const bsBefore = documentStub.querySelectorAll('#tbl-asset-re tbody tr').length;

  fireEvent(byId.get('btn-add-inc-re'), 'click');

  const incAfter = documentStub.querySelectorAll('#tbl-income-re tbody tr').length;
  const bsAfter = documentStub.querySelectorAll('#tbl-asset-re tbody tr').length;
  ok(incAfter === incBefore + 1, '收入栏“房地产”加一行（' + incBefore + ' → ' + incAfter + '）');
  ok(bsAfter === incAfter, '资产负债表的房地产明细同步到同样行数（' + bsAfter + '）');
  ok(documentStub.querySelectorAll('#tbl-debt-detail tbody tr').length === bsAfter + 1,
     '负债明细也同步（房地产行数 + 企业投资行数）');

  /* 新增行带删除按钮 */
  const newIncRow = documentStub.querySelectorAll('#tbl-income-re tbody tr')[incAfter - 1];
  ok(newIncRow.classList.contains('extra'), '收入新增行带 extra 标记');
  const delBtn = newIncRow.querySelectorAll('button').find((b) => b.getAttribute('data-del'));
  ok(!!delBtn, '收入新增行有删除按钮');

  /* 名称在“收入栏”和“资产负债表”两处出现，改一处另一处同步 */
  /* 名称在收入栏、资产负债表、负债明细三处出现，改一处三处同步 */
  const nameInputs = documentStub.querySelectorAll('[data-path="rows.re.' + (incAfter - 1) + '.name"]');
  ok(nameInputs.length === 3, '房地产名称在三处各有一个输入框（实际 ' + nameInputs.length + '）');
  nameInputs[0].value = '分期购置的公寓';
  fireEvent(nameInputs[0], 'input');
  ok(nameInputs[1].value === '分期购置的公寓' && nameInputs[2].value === '分期购置的公寓',
     '在一处输入名称，另外两处自动同步');

  /* 删掉这一行：两边一起回到原行数 */
  fireEvent(delBtn, 'click');
  ok(documentStub.querySelectorAll('#tbl-income-re tbody tr').length === incBefore,
     '删除后收入栏回到原行数');
  ok(documentStub.querySelectorAll('#tbl-asset-re tbody tr').length === bsBefore,
     '删除后资产负债表也回到原行数');
}

/* ---- 步骤 0e：资产负债表的“＋ 增加一行”也会影响收入栏 ---- */
{
  const incBefore = documentStub.querySelectorAll('#tbl-income-biz tbody tr').length;
  const bsBefore = documentStub.querySelectorAll('#tbl-asset-biz tbody tr').length;
  fireEvent(byId.get('btn-add-inc-biz'), 'click');
  const bsAfter = documentStub.querySelectorAll('#tbl-asset-biz tbody tr').length;
  const incAfter = documentStub.querySelectorAll('#tbl-income-biz tbody tr').length;
  ok(bsAfter === bsBefore + 1, '资产负债表“企业投资”跟着加一行（' + bsBefore + ' → ' + bsAfter + '）');
  ok(incAfter === bsAfter, '收入栏“企业投资”行数保持一致（' + incAfter + '）');
  fireEvent(byId.get('btn-add-inc-biz'), 'click');
  fireEvent(byId.get('btn-add-inc-biz'), 'click');
  eq(documentStub.querySelectorAll('#tbl-income-biz tbody tr').length, incAfter + 2, '连续加行后收入栏行数');
  eq(documentStub.querySelectorAll('#tbl-asset-biz tbody tr').length, incAfter + 2, '连续加行后资产负债表行数');
}

/* ---- 步骤 1：选职业 ---- */
{
  const sel = byId.get('f-jobType');
  sel.value = '医生';
  fireEvent(sel, 'change');
  ok(documentStub.querySelector('[data-path="cur.salary"]').value !== '', '选职业后损益表已按职业卡预填');
  ok(documentStub.querySelector('[data-path="cur.tax"]').value === '3,420', '税金预填 3,420');
  ok(documentStub.querySelector('[data-path="cur.cashflow"]').value === '3,550', '月现金流预填 3,550');
  ok(documentStub.querySelector('[data-path="cur.interest"]').value === '', '职业卡上为 0 的项目留空（利息）');
  ok(documentStub.querySelector('[data-path="cur.childExpense"]').value === '', '孩子支出初始留空');
  const row = documentStub.querySelectorAll('#tbl-ref tbody tr').find((r) => r.getAttribute('data-job') === '医生');
  ok(row && row.classList.contains('on'), '对照表里当前职业那一行被高亮');
}

/* ---- 步骤 2：直接点检查 ---- */
{
  const box = runCheck();
  ok(box.classList.contains('show'), `点「检查」后面板可见（class=${box.className}）`);
  /* 输入框一旦被改过，面板会被内联 display:none 隐藏；点检查必须把它清掉，否则面板永远看不见 */
  ok(box.style.display === '', `点「检查」后面板的内联 display 已被清掉（实际 ${JSON.stringify(box.style.display)}）`);
  ok(box.textContent.length > 0, '面板有内容');
  ok(/玩家/.test(box.textContent), '未填玩家 → 提示玩家未填');
  ok(byId.get('btnRevert').disabled === false, '点过一次检查后就有可返回的状态');
  ok(/回到上次通过/.test(box.textContent), '❌ 面板里带“回到上次通过”入口');
}

/* ---- 步骤 3：填完必填项 → 通过 ---- */
{
  setField('meta.player', '张军');
  const box = runCheck();
  ok(/检查通过/.test(box.textContent), `填完必填项后通过（${box.textContent.slice(0, 70)}）`);
}

/* ---- 步骤 4：改错一个算式 → 精确报错且不泄漏答案 ---- */
{
  setField('cur.totalExpense', '9,000');
  const box = runCheck();
  ok(/总支出/.test(box.textContent), '总支出写错 → 面板报总支出');
  ok(!/9,650/.test(box.textContent), '报错面板不泄漏正确数字');
  setField('cur.totalExpense', '9,650');
  ok(/检查通过/.test(runCheck().textContent), '改回后再次通过');
}

/* ---- 步骤 5：银行贷款月息 10% ---- */
{
  setField('cur.bankLoan', '10,000');
  setField('cur.bankLoanExpense', '1,200');
  setField('cur.totalExpense', '10,850');
  setField('cur.cashflow', '2,350');          // 13,200 − 10,850
  const box = runCheck();
  ok(/银行贷款支出/.test(box.textContent), '利息不是 10% → 报银行贷款支出');
  setField('cur.bankLoanExpense', '1,000');
  setField('cur.totalExpense', '10,650');
  setField('cur.cashflow', '2,550');          // 13,200 − 10,650
  const box2 = runCheck();
  ok(/检查通过/.test(box2.textContent), `改为 10% 后通过（面板：${box2.textContent.slice(0, 170)}）`);
}

/* ---- 步骤 6：数字格式化 ---- */
{
  setField('cur.other', '  2,880 ');
  blurField('cur.other');
  ok(documentStub.querySelector('[data-path="cur.other"]').value === '2,880', 'blur 后规范化为 2,880');
}

/* ---- 步骤 7：快车道 ---- */
{
  setField('fastTrack.nonLabor', '3,550');
  setField('fastTrack.initial', '2,550');
  setField('fastTrack.target', '50,000');
  setField('fastTrack.newIncome', '52,550');
  const box3 = runCheck();
  ok(/检查通过/.test(box3.textContent), '快车道等式正确 → 通过（面板：' + box3.textContent.slice(0, 170) + '）');
  setField('fastTrack.newIncome', '60,000');
  ok(/新的/.test(runCheck().textContent), '快车道等式写错 → 报新的现金流量日收入');
}

/* ---- 步骤 8：本地保存 ---- */
ok(storage.size > 0, '数据已自动保存到 localStorage');

/* ---- 步骤 9：一键返回（此刻快车道等式正被改坏，处于 ❌ 状态）---- */
{
  const btn = byId.get('btnRevert');
  ok(documentStub.querySelector('[data-path="fastTrack.newIncome"]').value === '60,000',
     '改坏后的值是 60,000');
  fireEvent(btn, 'click');
  ok(documentStub.querySelector('[data-path="fastTrack.newIncome"]').value === '52,550',
     '一键返回 → 值回到上次通过时的 52,550');
  const box = byId.get('result');
  ok(/已回到/.test(box.textContent), `返回后面板提示“已回到…”（${box.textContent.slice(0, 40)}）`);
  ok(!box.classList.contains('bad') && !box.classList.contains('ok'), '返回后的面板是中性的（不染红也不染绿）');
  ok(/上次核对基准/.test(box.textContent), '面板显示上次核对基准');
  ok(!/JS-ERROR/.test(jserr.textContent), `返回过程没有脚本错误（${jserr.textContent.slice(0, 80)}）`);
  fireEvent(btn, 'click');
  ok(documentStub.querySelector('[data-path="fastTrack.newIncome"]').value === '52,550',
     '再点一次仍是同一状态（幂等）');
}

/* ---- 步骤 10：记录一笔资产 —— 缺项提醒 + 首期支付付款核对 ---- */
{
  /* 开局结算：手头现金 = 月现金流 + 储蓄（此前的步骤已把月现金流改成 2,550，故 2,550 + 400 = 2,950）；
     领走之后“银行储蓄”必须归零，否则判错 */
  setField('cash.declared', '2,950');
  ok(/银行储蓄/.test(runCheck().textContent), '领走起始现金却没把“银行储蓄”归零 → 判错');
  setField('cur.savings', '');
  setCheckbox('cash.savingsCancelled', true);
  const cashBox = runCheck();
  ok(/检查通过/.test(cashBox.textContent), `储蓄归零后通过（${cashBox.textContent.slice(0, 60)}）`);
  ok(!/手头现金：/.test(cashBox.textContent), '储蓄归零后不再误报“手头现金与月现金流+储蓄不符”');
  /* 结算完成 + 检查通过 → 正式开局：记下时间、自动结束「对照职业卡阶段」 */
  const phaseNode = documentStub.querySelector('[data-path="cash.atGameStart"]');
  ok(phaseNode && phaseNode.checked === false, '正式开局后“对照职业卡阶段”自动取消勾选');
  const savedSheet = JSON.parse(storage.get('cashflow-game-sheet-v1'));
  ok(!!savedSheet.cash.settledAt, `记录卡里存下了开局时间（${savedSheet.cash.settledAt}）`);
  ok(/阶段：游戏中/.test(cashBox.textContent), '面板底部显示当前阶段为“游戏中”');
  /* 开局后再改数字（其他支出 2,880 → 3,000）→ 不再出现“与职业卡数值不一致” */
  setField('cur.other', '3,000');
  setField('cur.totalExpense', '10,770');
  setField('cur.cashflow', '2,430');
  const afterStartBox = runCheck();
  ok(/检查通过/.test(afterStartBox.textContent), '开局后改动与职业卡不同的数字仍通过');
  ok(!/职业卡数值不一致/.test(afterStartBox.textContent), '开局后不再提示“与职业卡数值不一致”');
  setField('cur.other', '2,880');
  setField('cur.totalExpense', '10,650');
  setField('cur.cashflow', '2,550');
  ok(/检查通过/.test(runCheck().textContent), '改回后再次通过（后支出恢复 2,880）');

  const before = documentStub.querySelectorAll('#tbl-income-re tbody tr').length;
  fireEvent(byId.get('btn-add-inc-re'), 'click');
  const idx = before;
  setField('rows.re.' + idx + '.name', '分期购置的公寓');
  setField('rows.re.' + idx + '.amount', '140');
  /* 取“当前渲染出来的”三处名称输入框（DOM 桩不清空游离节点，不能用 [data-path] 计数） */
  const cellInput = (tableId, rowIdx, cellIdx) => {
    const tr = documentStub.querySelectorAll('#' + tableId + ' tbody tr')[rowIdx];
    const td = tr && tr.children[cellIdx];
    return td && td.children[0];
  };
  const vIncome = cellInput('tbl-income-re', idx, 0);
  const vAsset = cellInput('tbl-asset-re', idx, 0);
  const vDebt = cellInput('tbl-debt-detail', idx, 0);
  ok(!!vIncome && !!vAsset && !!vDebt, '三处名称输入框都已渲染');
  ok(vIncome.value === '分期购置的公寓' && vAsset.value === vIncome.value && vDebt.value === vIncome.value,
     `新资产的名称在损益表 / 资产负债表 / 负债明细三处同步（${vIncome.value}/${vAsset.value}/${vDebt.value}）`);

  let box = runCheck();
  ok(/首期支付/.test(box.textContent), '只填名称与现金流 → 面板报“首期支付”');
  ok(/总成本/.test(box.textContent), '面板同时报“总成本”');
  ok(documentStub.querySelector('[data-path="reRows.' + idx + '.down"]').classList.contains('miss'),
     '缺项输入框套上 miss 样式');
  /* 资产现金流已经记上、非工资收入还没跟上 —— 这本身就是“对不上”，要一并报出来 */
  ok(/非工资收入：/.test(box.textContent), '资产现金流已记但非工资收入没跟上 → 报“非工资收入”');

  /* 填齐资产明细 + 更新损益表与银行贷款（先只借钱、不动现金） */
  setField('reRows.' + idx + '.down', '4,000');
  setField('reRows.' + idx + '.cost', '40,000');
  setField('reRows.' + idx + '.mortgage', '36,000');
  setField('cur.nonLabor', '140');
  setField('cur.totalIncome', '13,340');
  setField('cur.bankLoan', '13,000');
  setField('cur.bankLoanExpense', '1,300');
  setField('cur.totalExpense', '10,950');
  setField('cur.cashflow', '2,390');
  box = runCheck();
  ok(/首期支付付款核对/.test(box.textContent), '资产填齐但现金没少 → 报首期支付付款核对');

  /* 现金从 2,950 降到 1,950：付现 1,000 + 借 3,000 = 首付 4,000 */
  setField('cash.declared', '1,950');
  box = runCheck();
  ok(/检查通过/.test(box.textContent),
     `付现 + 借款 = 首付 → 通过（面板：${box.textContent.slice(0, 90)}）`);
  ok(/首期支付付款核对|上次核对基准/.test(box.textContent), '面板底部显示上次核对基准');

  const saved = JSON.parse(storage.get('cashflow-game-sheet-v1'));
  ok(!!saved.base && Number(saved.base.downSum) === 4000, '记录卡里存下了付款基准（Σ首付 4,000）');
  ok(!!saved.lastPass && !!saved.lastPass.data, '记录卡里存下了一键返回的快照');
  ok(!saved.lastPass.data.lastPass, '快照里没有嵌套快照');
}

/* ---- 步骤 11：改坏 → 一键返回 ---- */
{
  setField('cur.totalExpense', '9,999');
  setField('rows.re.1.amount', '999');
  const box = runCheck();
  ok(/总支出/.test(box.textContent), '改坏后检查不通过');
  ok(/回到上次通过/.test(box.textContent), '❌ 面板里仍带“回到上次通过”入口');

  fireEvent(byId.get('btnRevert'), 'click');
  ok(documentStub.querySelector('[data-path="cur.totalExpense"]').value === '10,950',
     '一键返回 → 总支出回到上次通过时的 10,950');
  ok(byId.get('result').style.display === '', '一键返回后面板的内联 display 也被清掉（提示看得见）');
  ok(documentStub.querySelector('[data-path="rows.re.1.amount"]').value === '140',
     '一键返回 → 该资产的现金流回到 140');
  ok(documentStub.querySelector('[data-path="reRows.1.down"]').value === '4,000',
     '一键返回 → 首期支付仍在（快照恢复的是整张表）');
  ok(!/JS-ERROR/.test(jserr.textContent), `返回过程没有脚本错误（${jserr.textContent.slice(0, 80)}）`);
}

/* ---- 步骤 11b：阶段切换 —— 老鼠赛跑 → 快车道 ---- */
{
  const enter = byId.get('btnEnterFastTrack'), back = byId.get('btnBackToRatRace');
  ok(!!enter && !!back, '工具栏有「进入快车道」与「回到老鼠赛跑」按钮');
  ok(byId.get('pageRatRace').style.display !== 'none', '默认显示老鼠赛跑那一页');
  ok(byId.get('pageFastTrack').style.display === 'none', '默认不显示快车道那一页');
  ok(enter.classList.contains('dim'), `未达标时按钮是暗淡的（${enter.className}）`);

  /* 把非工资收入抬到超过总支出（10,950）→ 按钮应该亮起来 */
  setField('cur.nonLabor', '12,000');
  ok(enter.classList.contains('ready'), `达标后按钮亮起（${enter.className}）`);
  ok(/已达标/.test(byId.get('stagehint').textContent), '按钮旁提示已达标');

  /* 新界面里快车道那一页在进入前是看不到的，所以那几项本来就是空的 */
  for (const p of ['fastTrack.nonLabor', 'fastTrack.initial', 'fastTrack.newIncome', 'fastTrack.player']) {
    setField(p, '');
  }

  fireEvent(enter, 'click');
  const saved = JSON.parse(storage.get('cashflow-game-sheet-v1'));
  eq(saved.stage, 'fast-track', '点按钮后进入快车道（stage 已保存）');
  ok(byId.get('pageRatRace').style.display === 'none', '老鼠赛跑那一页被收起');
  ok(byId.get('pageFastTrack').style.display !== 'none', '快车道那一页显示出来');
  ok(enter.style.display === 'none' && back.style.display !== 'none', '进入后按钮换成「回到老鼠赛跑」');
  /* 自动填好新阶段的现金流与目标：12,000 × 100 = 1,200,000 */
  eq(documentStub.querySelector('[data-path="fastTrack.nonLabor"]').value, '12,000',
     '快车道·非工资收入自动填好');
  eq(documentStub.querySelector('[data-path="fastTrack.initial"]').value, '1,200,000',
     '初始“现金流量日”收入 = 非工资收入 × 100');
  eq(documentStub.querySelector('[data-path="fastTrack.target"]').value, '50,000',
     '“快车道”所需增加的现金流量自动填 50,000');
  eq(documentStub.querySelector('[data-path="fastTrack.newIncome"]').value, '1,250,000',
     '新的“现金流量日”收入 = 初始 + 目标');
  eq(documentStub.querySelector('[data-path="fastTrack.player"]').value, '张军',
     '快车道的玩家名自动带过来');
  const ftBox = runCheck();
  ok(!/总支出：/.test(ftBox.textContent), '快车道里点检查不再报老鼠赛跑的错');

  fireEvent(back, 'click');
  const saved2 = JSON.parse(storage.get('cashflow-game-sheet-v1'));
  eq(saved2.stage, 'rat-race', '回到老鼠赛跑（stage 已保存）');
  ok(byId.get('pageRatRace').style.display !== 'none', '老鼠赛跑那一页回来了');
  ok(byId.get('pageFastTrack').style.display === 'none', '快车道那一页收起');
  ok(enter.style.display !== 'none' && enter.classList.contains('ready'),
     '按钮换回「进入快车道」且仍然亮着（玩家可以随时再进）');
  /* 再进去一次：非工资收入变了，且快车道收入表还空着 → 按新情况刷新 */
  setField('cur.nonLabor', '13,000');
  fireEvent(enter, 'click');
  eq(documentStub.querySelector('[data-path="fastTrack.initial"]').value, '1,300,000',
     '再进一次：初始收入按最新的非工资收入刷新（13,000 × 100）');
  ok(!/JS-ERROR/.test(jserr.textContent), `阶段切换没有脚本错误（${jserr.textContent.slice(0, 80)}）`);
  fireEvent(back, 'click');
}

/* ---- 步骤 12：清空后按钮回到禁用 ---- */
{
  fireEvent(byId.get('btnClear'), 'click');
  ok(byId.get('btnRevert').disabled === true, '清空后“回到上次通过”回到禁用状态');
  ok(byId.get('pageRatRace').style.display !== 'none', '清空后回到老鼠赛跑那一页');
  ok(byId.get('pageFastTrack').style.display === 'none', '清空后快车道那一页收起');
  ok(byId.get('btnEnterFastTrack').classList.contains('dim'), '清空后“进入快车道”按钮回到暗淡状态');
}

console.log('');
if (bad.length) { console.log('失败：'); for (const f of bad) console.log('  ✗ ' + f); }
console.log(`\n通过 ${pass} / ${pass + fail}${fail ? `，失败 ${fail}` : '，全部通过 ✓'}`);
process.exit(fail ? 1 : 0);
