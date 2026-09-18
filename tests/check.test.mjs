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
  s.cur.savings = '';                  // 开局领走起始现金后储蓄已归零（规则书第 12 页的卡片就是这样）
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
/** 按卡填写阶段：所有数值都与职业卡一致（刚选完职业，起始现金已领走、储蓄已归零） */
function cardPhase(name, mutate) {
  const s = fillByCard(CF.makeSheet(), name);
  s.meta.player = '测试';
  s.cur.savings = '';                  // 领走起始现金 → 银行储蓄归零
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
  // 医生：只填职业卡数值（起始现金已领走、储蓄已归零），当前=职业卡 → 也应为全对
  const s = fillByCard(CF.makeSheet(), '医生');
  s.meta.player = '测试';
  s.cur.savings = '';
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
    s.cur.savings = '';                // 领走起始现金 → 银行储蓄归零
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
  s.cur.savings = '';                  // 领走起始现金 → 银行储蓄归零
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
  // 手头现金与 月现金流+储蓄 不符 → 提示（储蓄归零后，参照值要回退到职业卡上的储蓄）
  const s = fillByCard(CF.makeSheet(), '医生');
  s.meta.player = '测试';
  s.cur.savings = '';                  // 已领走并归零
  s.cash.savingsCancelled = true;
  s.cash.declared = fmt(1000);
  const r = CF.validateSheet(s);
  ok(r.warnings.some((w) => w.label === '手头现金'), '手头现金与月现金流+储蓄不符 → 提示');
  const s2 = fillByCard(CF.makeSheet(), '医生');
  s2.meta.player = '测试';
  s2.cur.savings = '';
  s2.cash.savingsCancelled = true;
  s2.cash.declared = fmt(3950);
  const r2 = CF.validateSheet(s2);
  ok(!r2.warnings.some((w) => w.label === '手头现金'), '手头现金正确 → 无提示');
  eq(r2.startCash, 3950, '储蓄已归零，起始现金仍按职业卡储蓄 400 计算');

  const s3 = fillByCard(CF.makeSheet(), '门卫');
  s3.meta.player = '测试';
  s3.cur.savings = '';
  s3.cash.savingsCancelled = true;
  s3.cash.atGameStart = false;
  s3.cash.declared = fmt(1190 - 10);   // 比 月现金流630+储蓄560 差 10
  const r3 = CF.validateSheet(s3);
  eq(r3.startCash, 1190, '门卫起始现金 = 月现金流 630 + 储蓄 560');
  ok(r3.warnings.some((w) => w.label === '手头现金'), '手头现金少 10 → 出提示');
}

/* ================================================================== */
/* 9b. 起始现金与“银行储蓄”归零（开局结算）                            */
/* ================================================================== */
{
  // 正确状态：领走起始现金、储蓄归零 → 不该报任何东西
  const s = fillByCard(CF.makeSheet(), '医生');
  s.meta.player = '测试';
  s.cur.savings = '';
  s.cash.savingsCancelled = true;
  s.cash.declared = fmt(3950);         // 月现金流 3,550 + 储蓄 400
  const r = CF.validateSheet(s);
  ok(r.ok, `储蓄归零 + 手头现金 3,950 → 通过：${errLabels(r).join('/')} ${errWhats(r)}`);
  ok(!r.warnings.some((w) => w.label === '手头现金'),
     '储蓄归零不再误报“手头现金与月现金流+储蓄不符”（这里曾经会误报）');
  eq(r.settlement.ready, true, '结算动作已完成 → settlement.ready');
  eq(r.settlement.ok, true, '手头现金对得上 → settlement.ok（UI 据此判定“正式开局”）');
}

/* ================================================================== */
/* 9c. 开局结算完成 → 游戏开始，自动结束「对照职业卡阶段」              */
/* ================================================================== */
/** 已经正式开局的秘书卡：结算完成、记了 settledAt、勾选已自动取消 */
function afterStart(mutate) {
  const s = fillByCard(CF.makeSheet(), '秘书');
  s.meta.player = '测试';
  s.cur.savings = '';
  s.cash.savingsCancelled = true;
  s.cash.declared = fmt(1590);          // 月现金流 880 + 储蓄 710
  s.cash.atGameStart = false;           // 由 UI 在判定开局时自动取消
  s.cash.settledAt = '2026-03-05T06:00:00.000Z';
  if (mutate) mutate(s);
  return s;
}
{
  // 开局后买了资产：非工资收入 / 总收入 / 月现金流 都与职业卡不同，也不该再收到“与职业卡不一致”
  const s = afterStart();
  s.cur.realEstate = fmt(300);
  s.cur.nonLabor = fmt(300);
  s.cur.totalIncome = fmt(2800);
  s.cur.cashflow = fmt(1180);
  s.cash.declared = fmt(1090);          // 首付花掉 500
  const r = CF.validateSheet(s);
  ok(r.ok, `开局后的正常变动应通过：${errLabels(r).join('/')} ${errWhats(r)}`);
  eq(r.warnings.filter((w) => /职业卡数值不一致/.test(w.what)).length, 0,
     '开局后不再出现「与职业卡数值不一致」提示');
  ok(!r.warnings.some((w) => w.label === '手头现金'),
     '开局后不再出现「手头现金与月现金流+储蓄不符」提示');
  eq(r.started, true, 'started = true');
}
{
  // 同一个状态、但还没记 settledAt（对照职业卡阶段仍勾着）→ 提示照旧
  const s = afterStart((x) => {
    x.cash.settledAt = ''; x.cash.atGameStart = true;
    x.cur.realEstate = fmt(300); x.cur.nonLabor = fmt(300);
    x.cur.totalIncome = fmt(2800); x.cur.cashflow = fmt(1180);
    x.cash.declared = fmt(1090);
  });
  const r = CF.validateSheet(s);
  ok(r.warnings.some((w) => /职业卡数值不一致/.test(w.what)),
     '还没开局（对照阶段）→ 仍然提示与职业卡不一致');
  ok(r.warnings.some((w) => w.label === '手头现金'), '还没开局 → 仍然提示手头现金不符');
  eq(r.started, false, 'started = false');
}
{
  // 结算做错了（忘了把储蓄算进现金）→ settlement.ok = false，不该被当成“开局”
  const s = fillByCard(CF.makeSheet(), '秘书');
  s.meta.player = '测试';
  s.cur.savings = '';
  s.cash.savingsCancelled = true;
  s.cash.declared = fmt(880);           // 少了 710
  const r = CF.validateSheet(s);
  eq(r.settlement.ready, true, '动作做了 → ready');
  eq(r.settlement.ok, false, '金额对不上 → 不能算开局');
  ok(r.warnings.some((w) => w.label === '手头现金'), '金额对不上 → 仍然提示');
}
{
  // 只填了现金但还没把储蓄归零 → 不算开局（那一栏还留着钱）
  const s = fillByCard(CF.makeSheet(), '秘书');
  s.meta.player = '测试';
  s.cash.declared = fmt(1590);
  const r = CF.validateSheet(s);
  eq(r.settlement.ready, false, '储蓄没归零 → ready = false');
  ok(errErrorsInclude(r, '银行储蓄'), '储蓄没归零 → 判错');
}
{
  // 领走了钱却把储蓄留在卡上 → 判错
  const s = fillByCard(CF.makeSheet(), '医生');
  s.meta.player = '测试';
  s.cash.declared = fmt(3950);
  const r = CF.validateSheet(s);
  ok(errErrorsInclude(r, '银行储蓄'), '领走起始现金却没把“银行储蓄”归零 → 判错');
  ok(/归零/.test(errWhats(r)), '报错文案说明要归零');
}
{
  // 勾了“储蓄已注销”但金额还在 → 同样判错
  const s = fillByCard(CF.makeSheet(), '医生');
  s.meta.player = '测试';
  s.cash.savingsCancelled = true;
  const r = CF.validateSheet(s);
  ok(errErrorsInclude(r, '银行储蓄'), '勾了“储蓄已注销”却没归零 → 判错');
}
{
  // 还没领（没填手头现金、也没勾注销）→ 只提示，不判错
  const s = fillByCard(CF.makeSheet(), '医生');
  s.meta.player = '测试';
  const r = CF.validateSheet(s);
  eq(errLabels(r), [], '还没领走起始现金 → 不判错');
  ok(r.hints.some((h) => /注销/.test(h.what)), '还没领走 → 灰色提示去注销');
}
{
  // 领走的钱忘了算进手头现金 → 仍然提示（金额对不上）
  const s = fillByCard(CF.makeSheet(), '医生');
  s.meta.player = '测试';
  s.cur.savings = '';
  s.cash.savingsCancelled = true;
  s.cash.declared = fmt(3550);         // 少了 400
  const r = CF.validateSheet(s);
  eq(r.startCash, 3950, '起始现金仍是 3,550 + 400');
  ok(r.warnings.some((w) => w.label === '手头现金'), '忘了把储蓄算进手头现金 → 提示');
}

/* ================================================================== */
/* 10. 资产明细行（房地产 / 企业投资）                                 */
/* ================================================================== */
/**
 * 秘书样例的「明细行」版本：只往页面上真正能输入的三个地方填
 * —— 损益表明细（名称 + 现金流）、资产负债表明细（首期支付 + 总成本）、负债明细（贷款）。
 */
function secretaryByDetails(mutate) {
  const s = CF.makeSheet();
  s.meta.jobType = '秘书';
  s.meta.player = '张军';
  CF.applyCareerCard(s.cur, '秘书');
  s.edited = {};
  s.cur.salary = fmt(2500);
  s.rows.div = [{ name: '能源公司', amount: fmt(100) }];
  s.rows.re = [{ name: '分期购置的公寓', amount: fmt(140) }, { name: '4 套组合式公寓', amount: fmt(800) }];
  s.rows.biz = [{ name: '电子游戏/弹子球公司', amount: fmt(1600) }];
  s.reRows = [{ name: '', down: fmt(4000), cost: fmt(40000), mortgage: fmt(36000) },
              { name: '', down: fmt(20000), cost: fmt(100000), mortgage: fmt(80000) }];
  s.bizRows = [{ name: '', down: fmt(20000), cost: fmt(100000), debt: fmt(80000) }];
  s.cur.nonLabor = fmt(2640);
  s.cur.totalIncome = fmt(5140);
  s.cur.tax = fmt(460); s.cur.housing = fmt(400); s.cur.car = fmt(80);
  s.cur.creditCard = fmt(60); s.cur.extra = fmt(50); s.cur.other = fmt(570);
  s.cur.childExpense = fmt(280); s.cur.perChild = fmt(140);
  s.children.count = 2;
  s.cur.bankLoanExpense = fmt(700); s.cur.bankLoan = fmt(7000);
  s.cur.totalExpense = fmt(2600);
  s.cur.cashflow = fmt(2540);
  s.cur.savings = '';                  // 开局领走起始现金后储蓄已归零
  s.cash.declared = fmt(2000);
  s.cash.savingsCancelled = true;
  s.cash.atGameStart = false;
  if (mutate) mutate(s);
  return s;
}
/** 最小场景：1 套公寓（首付 4,000），基准 = 现金 2,000 / 贷款 7,000 / Σ首付 40,000 */
function oneApartment(mutate) {
  return secretaryByDetails((s) => {
    s.rows.div = [{ name: '能源公司', amount: fmt(100) }];
    s.rows.re = [{ name: '分期购置的公寓', amount: fmt(140) }];
    s.rows.biz = [{ name: '', amount: '' }];
    s.reRows = [{ name: '', down: fmt(44000), cost: fmt(84000), mortgage: fmt(40000) }];
    s.bizRows = [{ name: '', down: '', cost: '', debt: '' }];
    s.cur.nonLabor = fmt(240);
    s.cur.totalIncome = fmt(2740);
    s.cur.cashflow = fmt(140);
    s.base = { cash: fmt(2000), loan: fmt(7000), downSum: fmt(40000), at: '2026-03-05T06:00:00.000Z' };
    if (mutate) mutate(s);
  });
}

{
  const r = CF.validateSheet(secretaryByDetails());
  ok(r.ok, `按明细行填写的秘书样例应通过：${errLabels(r).join('/') || 'OK'} ${errWhats(r)}`);
  eq(errLabels(r).length, 0, '明细行秘书样例错误条数');
  eq(r.downSum, 44000, 'Σ首期支付 = 4,000 + 20,000 + 20,000');
}
{
  const r = CF.validateSheet(secretaryByDetails((s) => { s.reRows[0].down = ''; }));
  eq(errLabels(r), ['分期购置的公寓 · 首期支付'], '缺首期支付 → 只报该行首期支付');
  ok(errWhats(r).indexOf('尚未填写') >= 0, '缺项文案含“尚未填写”（页面据此套虚线红样式）');
}
{
  const r = CF.validateSheet(secretaryByDetails((s) => { s.reRows[0].cost = ''; }));
  eq(errLabels(r), ['分期购置的公寓 · 总成本'], '缺总成本 → 只报该行总成本');
}
{
  const r = CF.validateSheet(secretaryByDetails((s) => { s.rows.re[0].amount = ''; }));
  eq(errLabels(r), ['分期购置的公寓 · 房地产现金流'],
     '缺现金流 → 只报该行现金流（不连带报“非工资收入”）');
}
{
  const r = CF.validateSheet(secretaryByDetails((s) => { s.rows.biz[0].name = ''; }));
  eq(errLabels(r), ['企业投资第 1 行 · 名称'], '缺名称 → 报该行名称');
}
{
  const r = CF.validateSheet(secretaryByDetails((s) => { s.reRows[0].mortgage = ''; }));
  eq(errLabels(r), [], '贷款 / 负债留空 → 不判错（现金全额买入合法）');
  ok(r.warnings.some((w) => w.label === '分期购置的公寓 · 抵押贷款'), '贷款 / 负债留空 → 出提示');
}
{
  const r = CF.validateSheet(secretaryByDetails((s) => {
    s.rows.re.push({ name: '', amount: '' });
    s.reRows.push({ name: '', down: '', cost: '', mortgage: '' });
  }));
  ok(r.ok, `整行全空的资产行不报错：${errLabels(r).join('/') || 'OK'}`);
  eq(errLabels(r).length, 0, '空行错误条数');
}
{
  const r = CF.validateSheet(secretaryByDetails((s) => { s.reRows[0].down = '四万'; }));
  ok(errErrorsInclude(r, '首期支付') && errWhats(r).indexOf('不是有效数字') >= 0, '首付填文字 → 报不是有效数字');
}
{
  const r = CF.validateSheet(secretaryByDetails((s) => { s.reRows[0].cost = fmt(-1); }));
  ok(errErrorsInclude(r, '总成本') && errWhats(r).indexOf('不能为负') >= 0, '总成本为负 → 报不能为负');
}
{
  const r = CF.validateSheet(secretaryByDetails((s) => { s.reRows[0].mortgage = '很多'; }));
  ok(errErrorsInclude(r, '抵押贷款') && errWhats(r).indexOf('不是有效数字') >= 0,
     '贷款填文字 → 判错（“填错”与“没有”是两回事）');
}

/* ================================================================== */
/* 11. 非工资收入取“明细合计”（第 5 条）                              */
/* ================================================================== */
{
  const r = CF.validateSheet(secretaryByDetails((s) => { s.rows.div[0].amount = fmt(0); }));
  eq(errLabels(r), ['非工资收入'], '明细合计写错 → 只报非工资收入');
  ok(!/2,540|2,640/.test(errWhats(r)), '报错信息不泄漏正确数字');
}
{
  /* 资产现金流已经记上、非工资收入却留空 → 就是“对不上”，不能因为留空就放过 */
  const r = CF.validateSheet(secretaryByDetails((s) => { s.cur.nonLabor = ''; }));
  eq(errLabels(r), ['总收入', '非工资收入'],
     '非工资收入留空而资产有现金流 → 判错（总收入也跟着对不上）');
  ok(/尚未填写/.test(errWhats(r)), '留空时的文案是“尚未填写”');
}
{
  /* 只填利息、非工资收入留空 → 同样判错 */
  const r = CF.validateSheet(secretaryByDetails((s) => {
    s.rows.div = [{ name: '', amount: '' }];
    s.rows.re = [{ name: '', amount: '' }];
    s.rows.biz = [{ name: '', amount: '' }];
    s.reRows = [{ name: '', down: '', cost: '', mortgage: '' }];
    s.bizRows = [{ name: '', down: '', cost: '', debt: '' }];
    s.cur.interest = fmt(100);
    s.cur.nonLabor = '';
    s.cur.totalIncome = fmt(2600);
    s.cur.cashflow = fmt(0);
  }));
  ok(errErrorsInclude(r, '非工资收入'), '只有利息也有人金额 → 非工资收入留空要判错');
}
{
  /* 缺首期支付 / 总成本不再吞掉“非工资收入不符”（两件事各报一条） */
  const r = CF.validateSheet(secretaryByDetails((s) => {
    s.reRows[0].down = ''; s.reRows[0].cost = '';
    s.cur.nonLabor = fmt(999);
  }));
  ok(errErrorsInclude(r, '非工资收入'), '首期支付 / 总成本缺填时仍要报“非工资收入不符”');
  ok(errErrorsInclude(r, '首期支付') && errErrorsInclude(r, '总成本'), '缺项本身也各报一条');
}
{
  /* 但“这一行的现金流还算不出来”时，不重复报非工资收入 */
  const r = CF.validateSheet(secretaryByDetails((s) => {
    s.rows.re[0].amount = '';
    s.cur.nonLabor = fmt(999);
  }));
  eq(errLabels(r), ['分期购置的公寓 · 房地产现金流'], '现金流留空 → 只报该行，不连带报非工资收入');
}
{
  /* 老存档：明细行全空 → 回退到旧字段 cur.dividend / realEstate / business */
  const r = CF.validateSheet(secretaryByDetails((s) => {
    s.rows.div = [{ name: '', amount: '' }];
    s.rows.re = [{ name: '', amount: '' }];
    s.rows.biz = [{ name: '', amount: '' }];
    s.reRows = [{ name: '', down: '', cost: '', mortgage: '' }];
    s.bizRows = [{ name: '', down: '', cost: '', debt: '' }];
    s.cur.dividend = fmt(100); s.cur.realEstate = fmt(940); s.cur.business = fmt(1600);
  }));
  ok(r.ok, `明细全空时回退旧字段：${errLabels(r).join('/') || 'OK'} ${errWhats(r)}`);
}

/* ================================================================== */
/* 12. 首期支付付款核对（第 3 条 + 自动基准）                          */
/* ================================================================== */
{
  const r = CF.validateSheet(oneApartment());
  eq(r.payment.hasBase, true, '基准在 → hasBase');
  eq(r.payment.judged, true, '有新增首付 → 进入判定');
  eq(r.payment.deltaDown, 4000, 'Δ首付 = 4,000');
  ok(!r.ok && errErrorsInclude(r, '首期支付付款核对'), '现金与银行贷款都没动 → 判错');
  eq(r.payment.newBase, null, '判定不通过 → 不推进基准');
}
{
  const r = CF.validateSheet(oneApartment((s) => { s.cash.declared = ''; }));
  eq(r.payment.judged, false, '手头现金为空 → 不判定');
  eq(r.errors.length, 0, '手头现金为空 → 不判错');
  ok(r.warnings.some((w) => w.label === '手头现金'), '手头现金为空 → 只提示');
  eq(r.payment.newBase, null, '手头现金为空 → 不推进基准');
}
{
  const r = CF.validateSheet(oneApartment((s) => {
    s.cash.declared = fmt(1000); s.cur.bankLoan = fmt(10000);
    s.cur.bankLoanExpense = fmt(1000); s.cur.totalExpense = fmt(2900); s.cur.cashflow = fmt(-160);
  }));
  ok(r.ok, `付现 1,000 + 借 3,000 = 首付 4,000 → 通过：${errLabels(r).join('/')} ${errWhats(r)}`);
  eq(r.payment.ok, true, '付款等式成立');
  eq(r.payment.newBase.downSum, 44000, '等式成立 → 推进基准');
  ok(!r.warnings.some((w) => w.label === '手头现金'),
     '判定生效时不再重复提示“手头现金与月现金流+储蓄不符”');
}
{
  const r = CF.validateSheet(oneApartment((s) => {
    s.cash.declared = fmt(1500); s.cur.bankLoan = fmt(9000);
    s.cur.bankLoanExpense = fmt(900); s.cur.totalExpense = fmt(2800); s.cur.cashflow = fmt(-60);
  }));
  ok(errErrorsInclude(r, '首期支付付款核对'), '付款不足 → 判错');
  ok(/小于/.test(errWhats(r)), '文案指出“小于”');
}
{
  const r = CF.validateSheet(oneApartment((s) => {
    s.cash.declared = fmt(0); s.cur.bankLoan = fmt(20000);
    s.cur.bankLoanExpense = fmt(2000); s.cur.totalExpense = fmt(3900); s.cur.cashflow = fmt(-1160);
  }));
  ok(errErrorsInclude(r, '首期支付付款核对'), '付款超出 → 判错');
  ok(/大于/.test(errWhats(r)), '文案指出“大于”');
}
{
  const r = CF.validateSheet(oneApartment((s) => { s.reRows[0].down = fmt(0); }));
  eq(r.payment.judged, false, '卖出资产（Σ首付变小）→ 不判定');
  eq(r.payment.newBase.downSum, 0, '卖出 → 基准直接跟上，不误报');
  ok(r.ok, `卖出不会误报：${errLabels(r).join('/') || 'OK'}`);
}
{
  const r = CF.validateSheet(oneApartment((s) => { s.reRows[0].down = fmt(42000); }));
  eq(r.payment.deltaDown, 2000, '首付改大 → 视为新增购买');
  ok(errErrorsInclude(r, '首期支付付款核对'), '改大后付款没跟上 → 判错');
}
{
  const r = CF.validateSheet(oneApartment((s) => { s.base = { cash: '', loan: '', downSum: '', at: '' }; }));
  eq(r.payment.hasBase, false, '没有基准 → hasBase=false');
  eq(r.payment.judged, false, '第一次检查 → 不判定');
  eq(r.errors.length, 0, '第一次检查不报付款错误');
  eq(r.payment.newBase.downSum, 44000, '第一次检查 → 建立基准');
}
{
  const r = CF.validateSheet(oneApartment((s) => {
    s.base = { cash: '', loan: fmt(7000), downSum: fmt(40000), at: '' };
  }));
  eq(r.payment.judged, false, '基准里没填过手头现金 → 不判定');
  ok(r.warnings.some((w) => w.label === '首期支付付款核对'), '基准缺值 → 只提示');
  ok(r.payment.newBase !== null, '基准缺值 → 重建基准（下次就能核对了）');
}

/* ================================================================== */
/* 13. 快照（一键返回）                                                */
/* ================================================================== */
{
  const s = secretaryByDetails();
  const cp = CF.buildCheckpoint(s, '2026-03-05T06:00:00.000Z');
  const snapshot = JSON.stringify(cp.data);
  ok(!('lastPass' in cp.data), '快照里不含 lastPass（避免层层嵌套）');
  s.cur.salary = fmt(9999);
  s.rows.re.push({ name: '新买的', amount: fmt(50) });
  eq(JSON.stringify(cp.data), snapshot, '快照是深拷贝：改原表不影响快照');
  const back = CF.applySnapshot(s, cp);
  eq(JSON.stringify(back), snapshot, 'applySnapshot 恢复出的内容与快照一致');
  back.cur.salary = fmt(1);
  eq(cp.data.cur.salary, fmt(2500), 'applySnapshot 返回的也是深拷贝');
  ok(CF.isValidCheckpoint(cp), '正常快照通过校验');
  ok(!CF.isValidCheckpoint(null), 'null 不是合法快照');
  ok(!CF.isValidCheckpoint({ at: 'x' }), '缺 data 的快照不合法');
  ok(!CF.isValidCheckpoint({ at: 'x', data: {} }), 'data 里没有记录卡字段的快照不合法');
  s.lastPass = cp;
  ok(!('lastPass' in CF.makeSnapshot(s)), 'makeSnapshot 会剔除 sheet 里已有的 lastPass');
}

/* ================================================================== */
/* 14. 阶段：老鼠赛跑 → 快车道                                          */
/* ================================================================== */
{
  /* 规则第 5 页：非工资收入 > 总支出才达标（秘书样例 2,640 > 2,600） */
  const info = CF.evaluateStage(secretaryByDetails());
  eq(info.stage, 'rat-race', '默认在老鼠赛跑');
  eq(info.entered, false, '默认没进快车道');
  eq(info.passive, 2640, '非工资收入 = 2,640');
  eq(info.expense, 2600, '总支出 = 2,600');
  eq(info.qualified, true, '非工资收入 > 总支出 → 达标');
}
{
  const s = secretaryByDetails((x) => { x.cur.totalExpense = fmt(3000); x.cur.cashflow = fmt(2140); });
  eq(CF.evaluateStage(s).qualified, false, '总支出更高 → 未达标');
}
{
  const s = secretaryByDetails((x) => { x.cur.totalExpense = fmt(2640); x.cur.cashflow = fmt(2500); });
  eq(CF.evaluateStage(s).qualified, false, '两者相等 → 未达标（规则是“大于”）');
}
{
  /* 没填汇总值时用各项之和判断 */
  const s = secretaryByDetails((x) => { x.cur.nonLabor = ''; x.cur.totalExpense = ''; });
  const info = CF.evaluateStage(s);
  eq(info.passive, 2640, '非工资收入留空 → 用明细合计 2,640');
  eq(info.expense, 2600, '总支出留空 → 用九项之和 2,600');
  eq(info.qualified, true, '仍能判出已达标');
}
{
  /* 自动填：初始收入 = 非工资收入 × 100（千位四舍五入）；目标 = 50,000；新收入 = 两者相加 */
  const d = CF.fastTrackDefaults(secretaryByDetails());
  eq(d.nonLabor, '2,640', '非工资收入带过去');
  eq(d.initial, '264,000', '2,640 × 100 = 264,000');
  eq(d.target, '50,000', '“快车道”所需增加的现金流量 = 50,000');
  eq(d.newIncome, '314,000', '新的“现金流量日”收入 = 264,000 + 50,000');
}
{
  eq(CF.initialCashflowFrom(2642), 264000, '2,642 → 264,200 → 千位四舍五入 264,000');
  eq(CF.initialCashflowFrom(2645), 265000, '2,645 → 264,500 → 千位四舍五入 265,000');
  eq(CF.initialCashflowFrom(2644), 264000, '2,644 → 264,400 → 264,000');
  eq(CF.initialCashflowFrom(0), 0, '非工资收入 0 → 0');
}
{
  /* 快车道里：老鼠赛跑那边的错不再报，快车道自己的问题照报 */
  const s = secretaryByDetails((x) => {
    x.stage = 'fast-track';
    x.cur.totalExpense = fmt(9999);      // 老鼠赛跑的错误
    x.cur.cashflow = fmt(-4000);
    x.cur.nonLabor = '';                 // 老鼠赛跑的错误
    x.fastTrack.player = '';             // 快车道的必填项
    x.fastTrack.target = '';
  });
  const r = CF.validateSheet(s);
  const labels = errLabels(r);
  ok(labels.length === 2 && labels.includes('玩家') && labels.includes('所需增加的现金流量'),
     `快车道阶段只报快车道的问题（实际：${labels.join('/')}）`);
  eq(r.stage.entered, true, 'stage.entered = true');
  eq(r.warnings.length, 0, '老鼠赛跑那边的提示也一并停掉');
}
{
  /* 进入快车道并自动填好之后 → 通过 */
  const s = secretaryByDetails((x) => {
    x.stage = 'fast-track';
    const d = CF.fastTrackDefaults(x);
    x.fastTrack.player = '张军'; x.fastTrack.auditor = '李明';
    x.fastTrack.nonLabor = d.nonLabor; x.fastTrack.initial = d.initial;
    x.fastTrack.target = d.target; x.fastTrack.newIncome = d.newIncome;
  });
  const r = CF.validateSheet(s);
  ok(r.ok, `自动填好后应通过：${errLabels(r).join('/')} ${errWhats(r)}`);
  eq(r.expectInitial, 264000, '期望的初始收入 = 非工资收入 × 100');
}
{
  /* 初始收入照旧抄“月现金流” → 提示改成 ×100 的口径 */
  const s = secretaryByDetails((x) => {
    x.stage = 'fast-track';
    x.fastTrack.player = '张军';
    x.fastTrack.initial = fmt(2540);     // 旧口径
    x.fastTrack.target = fmt(50000);
    x.fastTrack.newIncome = fmt(52540);
  });
  const r = CF.validateSheet(s);
  ok(r.warnings.some((w) => w.label === '初始“现金流量日”收入'),
     '初始收入与“非工资收入 × 100”不符 → 出提示');
  ok(!/264,000|264000/.test(r.warnings.map((w) => w.what).join(' ')), '提示里不写出正确数字');
}
{
  /* 回到老鼠赛跑：完整校验恢复 */
  const s = secretaryByDetails((x) => { x.stage = 'rat-race'; x.cur.totalExpense = fmt(9999); });
  ok(errErrorsInclude(CF.validateSheet(s), '总支出'), '老鼠赛跑阶段照常报总支出不符');
}
{
  /* 老存档没有 stage 字段 → 当作老鼠赛跑 */
  const s = secretaryByDetails((x) => { delete x.stage; });
  eq(CF.evaluateStage(s).stage, 'rat-race', '缺 stage 字段 → 老鼠赛跑');
  eq(CF.evaluateStage(null).stage, 'rat-race', 'null 也不炸，按老鼠赛跑处理');
}

/* ================================================================== */
console.log('\n──────────────────────────────────────────');
if (failures.length) {
  console.log('失败用例：');
  for (const f of failures) console.log('  ✗ ' + f);
}
console.log(`\n通过 ${passed} / ${passed + failed}${failed ? `，失败 ${failed}` : '，全部通过 ✓'}`);
process.exit(failed ? 1 : 0);
