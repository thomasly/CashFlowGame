/**
 * 校验引擎测试 —— 直接从 现金流游戏记录卡.html 中抽取 <script id="cf-logic"> 的
 * 纯逻辑代码后运行，确保测的就是页面里那份代码。
 *
 * 运行： node tests/check.test.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const htmlPath = join(here, '..', '现金流游戏记录卡.html');
const html = readFileSync(htmlPath, 'utf8');

const m = html.match(/<script id="cf-logic">([\s\S]*?)<\/script>/);
if (!m) throw new Error('未在 HTML 中找到 <script id="cf-logic">，无法抽取校验引擎');
const src = m[1];

const sandbox = { window: {}, console };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(src, sandbox, { filename: 'cf-logic.js' });
const CF = sandbox.window.CF;
if (!CF) throw new Error('cf-logic 未导出 window.CF');

/* ------------------------------------------------------------------ */
let passed = 0, failed = 0;
const failures = [];

function ok(cond, name) {
  if (cond) { passed++; }
  else { failed++; failures.push(name); }
}
function eq(actual, expected, name) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  ok(a === e, `${name}  期望=${e} 实际=${a}`);
}

const fmt = (n) => CF.fmtNum(n);
const CARD = (name) => CF.CAREER_BY_NAME[name];

/** 按职业卡把整张表填成“刚选完职业、还没开始交易”的状态 */
function fillByCard(sheet, name) {
  sheet.meta.jobType = name;
  CF.applyCareerCard(sheet.cur, name);   // 与页面“选职业自动填好”走同一套逻辑
  sheet.edited = {};
  sheet.children.count = 0;
  return sheet;
}
/** 秘书样例第 12 页的“当前”状态（数值全部取自该页印刷内容） */
function secretarySample(mutate) {
  const s = CF.makeSheet();
  s.meta.jobType = '秘书';
  s.meta.player = '张军';
  s.meta.auditor = '李明';
  CF.applyCareerCard(s.cur, '秘书');   // 先按职业卡填好，再改成样例第 12 页的数值
  s.edited = {};
  // 当前数值：收入
  s.cur.salary = fmt(2500);
  s.cur.dividend = fmt(100);
  s.cur.realEstate = fmt(940);
  s.cur.business = fmt(1600);
  s.cur.nonLabor = fmt(2640);
  s.cur.totalIncome = fmt(5140);
  // 当前数值：支出
  // 样例第 12 页九项明细的真实求和 = 2,600
  //   （460+400+0+80+60+50+570+280+700）
  // 而印刷的“总支出”栏写的是 2,490、“月现金流”写的是 2,650 —— 该样例自身对不上。
  // 页面按“玩家自己填写的明细之和”核对，所以这里以明细求和为准。
  s.cur.tax = fmt(460);
  s.cur.housing = fmt(400);
  s.cur.extra = fmt(50);
  s.cur.other = fmt(570);
  s.cur.childExpense = fmt(280);
  s.cur.perChild = fmt(140);
  s.children.count = 2;
  s.cur.bankLoanExpense = fmt(700);
  s.cur.totalExpense = fmt(2600);      // 九项明细之和
  s.cur.cashflow = fmt(2540);          // 5,140 − 2,600
  // 当前数值：资产负债表
  s.cur.savings = fmt(710);
  s.cur.housingDebt = fmt(38000);
  s.cur.educationDebt = fmt(4000);
  s.cur.realEstateMortgage = fmt(36000);
  s.cur.businessDebt = fmt(80000);
  s.cur.bankLoan = fmt(7000);
  s.cash.savingsCancelled = true;
  s.cash.atGameStart = false;      // 样例已是“游戏中”状态
  if (mutate) mutate(s);
  return s;
}
/** 按卡填写阶段：所有数值都与职业卡一致（刚选完职业） */
function cardPhase(name, mutate) {
  const s = fillByCard(CF.makeSheet(), name);
  s.meta.player = '测试';
  s.cash.savingsCancelled = true;
  s.cash.atGameStart = true;
  if (mutate) mutate(s);
  return s;
}

/** 只做算式检查（游戏中阶段，不与职业卡比较） */
function inPlay(mutate) {
  return secretarySample((s) => {
    s.cash.atGameStart = false;
    if (mutate) mutate(s);
  });
}
const errLabels = (r) => r.errors.map((e) => e.label).sort();
const errWhats = (r) => r.errors.map((e) => e.what).join(' | ');

/* ================================================================== */
/* 1. 内置职业卡表自检                                                 */
/* ================================================================== */
{
  const bad = CF.auditCareerTable();
  ok(bad.length === 0, `内置职业卡表自检（12 张卡明细必须等于印刷总额）：${bad.join('; ') || 'OK'}`);
  eq(CF.CAREERS.length, 12, '职业卡张数');
  eq(CF.CAREERS.map((c) => c.name).sort(),
     ['律师','经理','机械师','秘书','小学教师','飞机驾驶员','卡车司机','门卫','工程师','护士','警官','医生'].sort(),
     '职业名称集合');
}
{
  // 卡面事实核查：飞机驾驶员的住房抵押贷款 13,300 不是 1,000 的整数倍
  const pilot = CARD('飞机驾驶员');
  eq(pilot.housingDebt, 13300, '飞机驾驶员住房抵押贷款（卡面 13,300）');
  ok(pilot.housingDebt % 1000 !== 0, '飞机驾驶员贷款非千元整数倍（卡面事实，页面只做提示不判错）');
}

/* ================================================================== */
/* 2. 秘书样例（规则书第 12 页）应为全对                               */
/* ================================================================== */
{
  const r = CF.validateSheet(inPlay());
  ok(r.ok, `秘书样例应通过：${errLabels(r).join('/') || 'OK'} ${errWhats(r)}`);
  eq(errLabels(r).length, 0, '秘书样例错误条数');
}
{
  // 医生：只填职业卡数值，当前=职业卡 → 也应为全对
  const s = fillByCard(CF.makeSheet(), '医生');
  s.meta.player = '测试';
  s.cash.savingsCancelled = true;
  s.cur.bankLoan = ''; // 职业卡上没有银行贷款
  const r = CF.validateSheet(s);
  ok(r.ok, `医生初始状态应通过：${errLabels(r).join('/')} ${errWhats(r)}`);
  eq(r.startCash, 3950, '医生起始现金 = 月现金流 3550 + 储蓄 400');
}

/* ================================================================== */
/* 3. 每一张职业卡：正确填写都应通过                                  */
/* ================================================================== */
{
  const problems = [];
  for (const c of CF.CAREERS) {
    const s = fillByCard(CF.makeSheet(), c.name);
    s.meta.player = c.name;
    s.cash.savingsCancelled = true;
    const r = CF.validateSheet(s);
    if (!r.ok) problems.push(c.name + '→' + errLabels(r).join('/'));
  }
  eq(problems, [], '12 张职业卡逐张校验');
}

/* ================================================================== */
/* 4. 算术错误定位                                                     */
/* ================================================================== */
{
  const r = CF.validateSheet(inPlay((s) => { s.cur.totalIncome = fmt(5240); s.cur.cashflow = fmt(2640); }));
  eq(errLabels(r), ['总收入'], '总收入写错 → 只报总收入');
  ok(!errWhats(r).includes('5140'), '报错信息不得泄漏正确数字');
}
{
  const r = CF.validateSheet(inPlay((s) => { s.cur.totalExpense = fmt(3300); s.cur.cashflow = fmt(1840); }));
  eq(errLabels(r), ['总支出'], '总支出写错 → 只报总支出');
}
{
  const r = CF.validateSheet(inPlay((s) => { s.cur.dividend = fmt(0); s.cur.nonLabor = fmt(2640); }));
  eq(errLabels(r), ['非工资收入'], '非工资收入写错 → 只报非工资收入');
}
{
  // 月现金流与总收入−总支出不符：改总收入会让总收入自己先报错，
  // 所以改月现金流，只报月现金流。
  const r = CF.validateSheet(inPlay((s) => { s.cur.cashflow = fmt(2755); }));
  eq(errLabels(r), ['月现金流'], '月现金流写错 → 只报月现金流');
}
{
  // 漏加一项支出：把总支出写成少了 700 的值
  const r = CF.validateSheet(inPlay((s) => { s.cur.totalExpense = fmt(1900); s.cur.cashflow = fmt(3240); }));
  eq(errLabels(r), ['总支出'], '总支出漏加银行贷款支出 → 只报总支出');
}
{
  // 孩子支出 与 孩子个数 × 每个孩子支出 不符
  const r = CF.validateSheet(inPlay((s) => { s.cur.childExpense = fmt(300); }));
  ok(errLabels(r).includes('孩子支出'), '孩子支出与个数×每孩支出不符 → 报孩子支出');
}

/* ================================================================== */
/* 5. 职业卡抄录比对                                                   */
/* ================================================================== */
{
  // 页面已自动填好；玩家没动过却与职业卡不符 → 给提示（不算错），且不写出正确数字
  const r = CF.validateSheet(cardPhase('秘书', (s) => { s.cur.housing = fmt(460); s.cur.totalExpense = fmt(1620); }));
  ok(r.warnings.some((w) => w.label === '住房抵押贷款'), '数值与职业卡不符 → 出提示');
  ok(!/400/.test(r.warnings.map((w) => w.what).join(' ')), '提示里不写出职业卡上的正确数字');
  ok(!errLabels(r).includes('住房抵押贷款'), '不把“与职业卡不符”当成错误');
}
{
  // 玩家自己改过（edited）→ 不再提示，因为那可能正是游戏中的变动
  const r = CF.validateSheet(cardPhase('秘书', (s) => {
    s.cur.housing = fmt(460);
    s.cur.totalExpense = fmt(1620);
    s.edited['cur.housing'] = true;
  }));
  ok(!r.warnings.some((w) => w.label === '住房抵押贷款'), '玩家改过的字段不再提示与职业卡不符');
}

/* ================================================================== */
/* 6. 银行贷款月息 10%                                                 */
/* ================================================================== */
{
  const r = CF.validateSheet(inPlay((s) => { s.cur.bankLoanExpense = fmt(600); s.cur.totalExpense = fmt(2500); s.cur.cashflow = fmt(2640); }));
  eq(errLabels(r), ['银行贷款支出'],
     '利息写成 600（应为 700）→ 只报利率不符（总分按明细自洽，故不额外报错）');
  ok(/10%/.test(errWhats(r)), '应指出与月息 10% 不符');
}
{
  // 有贷款却不填利息：同步改总支出与月现金流，隔离该条错误
  const r = CF.validateSheet(inPlay((s) => {
    s.cur.bankLoanExpense = '';
    s.cur.totalExpense = fmt(1900);   // 2,600 − 700
    s.cur.cashflow = fmt(3240);
  }));
  eq(errLabels(r), ['银行贷款支出'], '有银行贷款却无利息支出 → 报银行贷款支出');
}
{
  // 贷款不是 1000 的整数倍 → 提示（不算错）
  const r = CF.validateSheet(inPlay((s) => { s.cur.bankLoan = fmt(7500); }));
  ok(r.warnings.some((w) => w.label === '银行贷款'), '贷款非千元整数倍 → 出提示');
}

/* ================================================================== */
/* 7. 格式 / 边界                                                      */
/* ================================================================== */
{
  const r = CF.validateSheet(inPlay((s) => { s.cur.tax = '大约一千'; }));
  eq(errLabels(r), ['税金'], '非数字 → 报该字段不是有效数字');
}
{
  const r = CF.validateSheet(inPlay((s) => { s.cur.tax = fmt(-460); }));
  eq(errLabels(r), ['税金'], '负数 → 报不能为负');
}
{
  const r = CF.validateSheet(inPlay((s) => { s.children.count = 4; }));
  ok(errLabels(r).includes('孩子个数'), '孩子 4 个 → 报上限');
}
{
  const r = CF.validateSheet(inPlay((s) => { s.children.count = 0; }));
  ok(errLabels(r).includes('孩子支出'), '孩子数 0 但孩子支出 280 → 报错');
}
{
  const s = secretarySample();
  delete s.meta.jobType;
  const r = CF.validateSheet(s);
  ok(errLabels(r).includes('职业'), '未选职业 → 报职业未选');
}
{
  const s = secretarySample();
  s.meta.player = '';
  const r = CF.validateSheet(s);
  ok(errLabels(r).includes('玩家'), '未填玩家 → 报玩家未填');
}

/* 数字解析：全角、货币符号、千分位、留空 */
{
  eq(CF.parseNum('１３,２００').value, 13200, '全角数字解析');
  eq(CF.parseNum('$13,200').value, 13200, '美元符号与千分位');
  eq(CF.parseNum('¥ 13,200 元').value, 13200, '人民币符号与“元”字');
  eq(CF.parseNum('   ').blank, true, '空白视为留空');
  eq(CF.parseNum('').blank, true, '空串视为留空');
  eq(CF.parseNum('1,2,3').value, 123, '容错千分位');
  eq(CF.parseNum('abc').ok, false, '文字不可解析');
  eq(CF.parseNum('12.5').value, 12.5, '小数');
  eq(CF.fmtNum(13200), '13,200', '格式化千分位');
  eq(CF.fmtNum(3950), '3,950', '格式化千分位2');
  eq(CF.fmtNum(0), '0', '格式化0');
}

/* ================================================================== */
/* 8. 快车道                                                          */
/* ================================================================== */
{
  const r = CF.validateSheet(inPlay((s) => {
    s.fastTrack.nonLabor = fmt(2640);
    s.fastTrack.initial = fmt(2540);
    s.fastTrack.target = fmt(50000);
    s.fastTrack.newIncome = fmt(52540);
    s.fastTrack.log = [];
  }));
  eq(errLabels(r), [], '快车道：2,540 + 50,000 = 52,540 应通过');
}
{
  const r = CF.validateSheet(inPlay((s) => {
    s.fastTrack.initial = fmt(2540);
    s.fastTrack.target = fmt(50000);
    s.fastTrack.newIncome = fmt(50000);
    s.fastTrack.log = [];
  }));
  ok(errLabels(r).includes('新的"现金流量日"收入') || errErrorsInclude(r, '新的'),
     '快车道等式写错 → 报新的现金流量日收入');
}
{
  // 记录表累计：初始 2,680 + 记录表 50,000 = 新的 52,680（正好获胜）
  const r = CF.validateSheet(inPlay((s) => {
    s.fastTrack.initial = fmt(2540);
    s.fastTrack.target = fmt(50000);
    s.fastTrack.log = [{ date: '3月', name: '弹性球公司', amount: fmt(50000) }];
    s.fastTrack.newIncome = fmt(52540);
  }));
  eq(errLabels(r), [], '快车道：2,540 + 记录表 50,000 = 52,540 应通过');
  eq(r.logSum, 50000, '记录表累计');
  ok(r.hints.some((h) => /胜出/.test(h.what)), '达到获胜目标 → 提示已胜出');
}
{
  // 记录表累计：分两次记录，仍应自洽
  const r = CF.validateSheet(inPlay((s) => {
    s.fastTrack.initial = fmt(2540);
    s.fastTrack.target = fmt(50000);
    s.fastTrack.log = [
      { date: '3月', name: '弹性球公司', amount: fmt(20000) },
      { date: '4月', name: '科技公司', amount: fmt(30000) }
    ];
    s.fastTrack.newIncome = fmt(52540);
  }));
  eq(errLabels(r), [], '快车道：两笔记录合计 50,000 → 应通过');
  eq(r.logSum, 50000, '两笔记录累计');
}
{
  // 目标 50,000，但记录表只累计了 7,350 → 两条等式都对不上
  const r = CF.validateSheet(inPlay((s) => {
    s.fastTrack.initial = fmt(2540);
    s.fastTrack.target = fmt(50000);
    s.fastTrack.log = [{ date: '3月', name: '弹性球公司', amount: fmt(7350) }];
    s.fastTrack.newIncome = fmt(10050);
  }));
  ok(errErrorsInclude(r, '所需增加的现金流量'), '记录表累计与目标不符 → 报新的现金流量日收入');
}
{
  // 记录表累计与“新的收入”不符（初始+目标 也同时对不上）
  const r = CF.validateSheet(inPlay((s) => {
    s.fastTrack.initial = fmt(2540);
    s.fastTrack.target = fmt(50000);
    s.fastTrack.log = [{ date: '3月', name: '弹性球公司', amount: fmt(7350) }];
    s.fastTrack.newIncome = fmt(52540);
  }));
  ok(errErrorsInclude(r, '记录表累计'), '记录表累计与新的收入不符 → 报错');
}
{
  const r = CF.validateSheet(inPlay((s) => {
    s.fastTrack.initial = fmt(2540);
    s.fastTrack.target = fmt(50000);
    s.fastTrack.newIncome = fmt(52540);
    s.fastTrack.dream = true;
    s.fastTrack.log = [];
  }));
  ok(r.hints.some((h) => /梦想/.test(h.what)), '买下梦想 → 提示已达成获胜条件之一');
}
{
  const r = CF.validateSheet(inPlay((s) => {
    s.fastTrack.nonLabor = fmt(2640);
    s.fastTrack.initial = fmt(2000);
    s.fastTrack.target = fmt(50000);
    s.fastTrack.newIncome = fmt(52000);
    s.fastTrack.log = [];
  }));
  ok(r.errors.length === 0, '快车道自洽但初始收入与月现金流不同 → 只提示不报错');
  ok(r.warnings.some((w) => w.label && w.label.indexOf('初始') >= 0), '初始收入与月现金流不符 → 出提示');
}
{
  const r = CF.validateSheet(inPlay((s) => {
    s.fastTrack.target = '';
  }));
  ok(errLabels(r).includes('所需增加的现金流量'), '快车道目标未填 → 报错');
}

/* 辅助：标签里可能带引号差异 */
function errErrorsInclude(r, kw) {
  return r.errors.some((e) => (e.label + e.what).indexOf(kw) >= 0);
}

/* ================================================================== */
/* 9. 提示类                                                          */
/* ================================================================== */
{
  // 月现金流为负
  const s = fillByCard(CF.makeSheet(), '门卫');
  s.meta.player = '测试';
  s.cur.tax = fmt(2000);              // 加大支出
  s.cur.totalExpense = fmt(2690);
  s.cur.cashflow = fmt(-1090);
  const r = CF.validateSheet(s);
  ok(r.hints.some((h) => /破产/.test(h.what)), '月现金流为负 → 提示破产规则');
}
{
  // 非工资收入 < 总支出 → 提示尚未跑出老鼠赛跑
  // 门卫：非工资收入 0（页面上留空表示 0，这里显式把总收入填成工资）< 总支出 970
  const s = fillByCard(CF.makeSheet(), '门卫');
  s.meta.player = '测试';
  s.cash.savingsCancelled = true;
  s.cash.atGameStart = true;
  s.cur.nonLabor = fmt(0);
  const r = CF.validateSheet(s);
  ok(r.errors.length === 0, `门卫初始状态应无错误：${errLabels(r).join('/')}`);
  ok(r.hints.some((h) => /老鼠赛跑/.test(h.what)), '非工资收入未超总支出 → 提示未跑出老鼠赛跑');
}
{
  // 储蓄未注销 → 提示
  const s = fillByCard(CF.makeSheet(), '医生');
  s.meta.player = '测试';
  const r = CF.validateSheet(s);
  ok(r.hints.some((h) => /储蓄/.test(h.what)), '储蓄未注销 → 提示');
}
{
  // 手头现金与 月现金流+储蓄 不符 → 提示
  const s = fillByCard(CF.makeSheet(), '医生');
  s.meta.player = '测试';
  s.cash.savingsCancelled = true;
  s.cash.declared = fmt(1000);
  const r = CF.validateSheet(s);
  ok(r.warnings.some((w) => w.label === '手头现金'), '手头现金与月现金流+储蓄不符 → 提示');
  const s2 = fillByCard(CF.makeSheet(), '医生');
  s2.meta.player = '测试';
  s2.cash.savingsCancelled = true;
  s2.cash.declared = fmt(3950);
  const r2 = CF.validateSheet(s2);
  ok(!r2.warnings.some((w) => w.label === '手头现金'), '手头现金正确 → 无提示');

  const s3 = fillByCard(CF.makeSheet(), '门卫');
  s3.meta.player = '测试';
  s3.cash.savingsCancelled = true;
  s3.cash.atGameStart = false;
  s3.cash.declared = fmt(1190 - 10);   // 比 月现金流630+储蓄560 差 10
  const r3 = CF.validateSheet(s3);
  eq(r3.startCash, 1190, '门卫起始现金 = 月现金流 630 + 储蓄 560');
  ok(r3.warnings.some((w) => w.label === '手头现金'), '手头现金少 10 → 出提示');
}

/* ================================================================== */
console.log('\n──────────────────────────────────────────');
if (failures.length) {
  console.log('失败用例：');
  for (const f of failures) console.log('  ✗ ' + f);
}
console.log(`\n通过 ${passed} / ${passed + failed}${failed ? `，失败 ${failed}` : '，全部通过 ✓'}`);
process.exit(failed ? 1 : 0);
