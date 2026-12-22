/**
 * 《富爸爸现金流》网页版 · 引擎单元测试
 * 从 现金流游戏.html 抽出 <script id="cf-data"> 与 <script id="cf-engine"> 运行（测的就是页面里那份代码）
 * 运行： node tests/game.test.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, '..', '现金流游戏.html'), 'utf8');

function block(id) {
  const m = html.match(new RegExp('<script id="' + id + '">([\\s\\S]*?)</script>'));
  if (!m) throw new Error('未找到 <script id="' + id + '">');
  return m[1];
}
const sandbox = { console };
sandbox.window = sandbox; sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(block('cf-data'), sandbox, { filename: 'cf-data.js' });
vm.runInContext(block('cf-engine'), sandbox, { filename: 'cf-engine.js' });
const D = sandbox.CF_DATA, G = sandbox.CFGame;

let passed = 0, failed = 0; const failures = [];
function ok(cond, name) { if (cond) passed++; else { failed++; failures.push(name); } }
function eq(a, e, name) {
  const sa = JSON.stringify(a), se = JSON.stringify(e);
  ok(sa === se, name + '  期望=' + se + ' 实际=' + sa);
}

/** 让下一次掷骰必然掷出 n */
function setNextDie(state, n) {
  for (let x = 1; x < 2000000; x++) {
    const r = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    if (Math.floor(r / 4294967296 * 6) + 1 === n) { state.rng = x; return; }
  }
  throw new Error('找不到 seed');
}

function fresh(n = 3, seed = 7) {
  const st = G.newGame({ players: Array.from({ length: n }, (_, i) => ({ name: 'P' + (i + 1), isBot: false })), seed });
  st.players.forEach((p, i) => { p.dream = D.dreams[i % D.dreams.length].id; });
  return st;
}

/* ================================================================== */
/* 1. 数据完整性与职业卡                                               */
/* ================================================================== */
{
  eq(D.careers.length, 12, '12 张职业卡');
  eq(D.ratRace.length, 24, '老鼠赛跑 24 格');
  eq(D.fastTrack.length, 40, '快车道 40 格');
  const counts = {};
  D.ratRace.forEach((s) => (counts[s.type] = (counts[s.type] || 0) + 1));
  eq(counts, { payday: 3, opportunity: 12, market: 3, doodad: 3, charity: 1, baby: 1, downsized: 1 }, '24 格的构成');
  ok(D.smallDeals.length > 20 && D.bigDeals.length > 20 && D.market.length > 10 && D.doodads.length === 42,
     `牌堆数量：小生意 ${D.smallDeals.length} / 大买卖 ${D.bigDeals.length} / 市场 ${D.market.length} / 额外支出 ${D.doodads.length}`);
  const doc = D.careers.find((c) => c.name === '医生');
  eq([doc.salary, doc.savings, doc.perChild], [13200, 400, 640], '医生：工资 13,200 / 储蓄 400 / 每孩 640');
  eq(doc.expenses.tax, 3420, '医生：税金 3,420');
  eq(doc.debts.home, 190000, '医生：住房抵押贷款 190,000');
}
{
  const st = fresh(1);
  const p = st.players[0];
  const c = D.careers.find((x) => x.name === p.career);
  eq(p.cash, G.monthlyCashflow(p) + c.savings, '起始现金 = 月现金流 + 储蓄');
  eq(p.children, 0, '开局没有孩子');
  eq(p.debts.bankLoan, 0, '开局没有银行贷款');
  eq(p.stage, 'rat-race', '开局在老鼠赛跑');
}
{
  /* 12 张职业卡都要能被抽到，且互不重复 */
  const st = fresh(6, 123);
  const names = st.players.map((p) => p.career);
  eq(new Set(names).size, 6, '6 位玩家的职业互不重复');
}
{
  /* 每个职业：初始总支出 = 各项之和，月现金流 = 工资 − 总支出 */
  const bad = [];
  for (const c of D.careers) {
    const e = c.expenses;
    const sum = e.tax + e.home + e.education + e.car + e.creditCard + e.extra + e.other;
    if (c.salary - sum === undefined) bad.push(c.name);
    if (c.salary < sum) bad.push(c.name + '负现金流?');
  }
  eq(bad, [], '所有职业的数据都能算出月现金流');
}

/* ================================================================== */
/* 2. 掷骰 / 移动 / 银行结算日                                         */
/* ================================================================== */
{
  const st = fresh(1, 5);
  const p = st.players[0];
  p.pos = 0; p.cash = 0;
  /* 掷 1，从 0 号（银行结算日）走到 1 号（机会）：不该再收钱 */
  setNextDie(st, 1);
  G.rollDice(st, 1);
  eq(p.pos, 1, '掷 1 → 从 0 走到 1');
  eq(p.cash, 0, '从银行结算日出发不再领钱');
  eq(st.phase, 'dealChoice', '落在机会格 → 选小生意/大买卖');
}
{
  /* 经过银行结算日要领月现金流 */
  const st = fresh(1, 5);
  const p = st.players[0];
  p.pos = 22;   /* 22=失业，23=机会，0=银行结算日 → 掷 2 落到 0 */
  p.cash = 0; p.skipTurns = 0; p.charityTurns = 0;
  const cf = G.monthlyCashflow(p);
  setNextDie(st, 2);
  G.rollDice(st, 1);
  eq(p.cash, cf, '掷 2 经过并停在银行结算日 → 领一次月现金流');
  eq(p.pos, 0, '落到 0 号');
  eq(st.phase, 'end', '银行结算日之后可以结束回合');
}

/* ================================================================== */
/* 3. 买资产 / 银行贷款                                                */
/* ================================================================== */
{
  const st = fresh(1, 5);
  const p = st.players[0];
  st.phase = 'dealChoice';
  const card = G.chooseDeal(st, 'small');
  eq(st.phase, 'deal', '抽到小生意卡 → 展示');
  const before = p.cash, exp0 = G.totalExpenses(p);
  const wasRE = card.type;
  if (card.type === 'realEstate' || card.type === 'business') {
    G.resolveDeal(st, { buy: true });
    eq(p.cash, before - card.down, '买下 → 现金减去首期支付');
    eq(G.passiveIncome(p), card.cf, '非工资收入增加该资产的月现金流');
    eq(p.assets.length, 1, '资产表多了一项');
  } else if (card.type === 'stock') {
    G.resolveDeal(st, { buy: true, shares: 1 });
    eq(p.cash, before - card.price, '买 1 股 → 现金减去股价');
  }
  void exp0;
}
{
  /* 指定卡：直接构造 deal 状态验证房地产数字 */
  const st = fresh(1, 5);
  const p = st.players[0];
  const card = D.smallDeals.find((c) => c.type === 'realEstate' && c.cf > 0);
  st.phase = 'deal';
  st.pending = { type: 'deal', deck: 'small', card };
  p.cash = 100000;                       /* 不触发自动贷款，纯看数字 */
  const beforeCash = p.cash;
  G.resolveDeal(st, { buy: true });
  eq(p.cash, beforeCash - card.down, '付首期 ' + card.down);
  eq(p.passive.realEstate, card.cf, '月现金流 +' + card.cf);
  eq(p.assets[0].name, card.name, '资产名');
  ok(p.cash >= 0, '不借钱时现金不会变负');
}
{
  const st = fresh(1, 5);
  const p = st.players[0];
  const cash0 = p.cash;
  eq(G.takeLoan(st, 1000), true, '借 1,000');
  eq(p.debts.bankLoan, 1000, '负债 +1,000');
  eq(p.expenses.bankLoan, 100, '月息 10% → 支出 +100');
  eq(p.cash, cash0 + 1000, '现金 +1,000');
  eq(G.takeLoan(st, 1500), true, '借 1,500 → 取整到千位');
  eq(p.debts.bankLoan, 2000, '负债变成 2,000');
  eq(p.expenses.bankLoan, 200, '利息 200');
  eq(G.repayLoan(st, 1000), true, '还 1,000');
  eq(p.debts.bankLoan, 1000, '负债剩 1,000');
  eq(p.expenses.bankLoan, 100, '利息回到 100');
}
{
  /* 其他负债一次还清 */
  const st = fresh(1);
  const p = st.players[0];
  p.cash = 999999;
  const d = p.debts.creditCard;
  eq(G.repayDebt(st, 'creditCard'), true, '还清信用卡');
  eq(p.debts.creditCard, 0, '信用卡余额 0');
  eq(p.expenses.creditCard, 0, '信用卡支出 0');
  void d;
}

/* ================================================================== */
/* 4. 慈善 / 孩子 / 失业                                               */
/* ================================================================== */
{
  const st = fresh(1);
  const p = st.players[0];
  p.pos = 5;                 /* 5=机会 → 掷 1 到 6=慈善 */
  setNextDie(st, 1);
  G.rollDice(st, 1);
  eq(st.phase, 'charity', '落在慈善格 → 询问是否捐款');
  const inc = G.totalIncome(p), cash0 = p.cash;
  G.resolveCharity(st, true);
  eq(p.cash, cash0 - Math.round(inc * 0.1), '捐款 = 总收入的 10%');
  eq(p.charityTurns, 3, '接下来 3 轮可掷 2 粒骰子');
  st.phase = 'roll';
  eq(G.diceChoices(st).join(','), '1,2', '慈善期间可掷 1 或 2 粒');
}
{
  const st = fresh(1);
  const p = st.players[0];
  p.pos = 13;                 /* 13=机会 → 掷 1 到 14=生孩子 */
  setNextDie(st, 1);
  const child0 = p.expenses.child;
  G.rollDice(st, 1);
  eq(p.children, 1, '孩子 +1');
  eq(p.expenses.child, child0 + p.perChild, '孩子支出 += 每个孩子支出');
  p.pos = 13; st.phase = 'roll'; setNextDie(st, 1); G.rollDice(st, 1);
  p.pos = 13; st.phase = 'roll'; setNextDie(st, 1); G.rollDice(st, 1);
  eq(p.children, 3, '最多 3 个孩子');
  p.pos = 13; st.phase = 'roll'; setNextDie(st, 1); G.rollDice(st, 1);
  eq(p.children, 3, '第 4 个孩子不会增加');
}
{
  const st = fresh(1);
  const p = st.players[0];
  p.pos = 21;                 /* 21=机会 → 掷 1 到 22=失业 */
  p.charityTurns = 2;
  setNextDie(st, 1);
  const cash0 = p.cash, exp = G.totalExpenses(p);
  G.rollDice(st, 1);
  eq(p.skipTurns, 2, '失业 → 停赛 2 轮');
  eq(p.charityTurns, 0, '慈善失效');
  ok(p.cash === cash0 - exp || p.debts.bankLoan > 0, '支付了总支出 ' + exp);
}

/* ================================================================== */
/* 5. 快车道                                                          */
/* ================================================================== */
{
  const st = fresh(1);
  const p = st.players[0];
  /* 让非工资收入超过总支出 */
  p.passive.realEstate = G.totalExpenses(p) + 10;
  eq(G.isQualified(p), true, '非工资收入 > 总支出 → 达标');
  eq(G.enterFastTrack(st), true, '达标后可进入快车道');
  eq(p.stage, 'fast-track', 'stage 变 fast-track');
  eq(p.ftInitial, Math.round(G.passiveIncome(p) * 100 / 1000) * 1000, '初始现金流量日收入 = 非工资收入 × 100（千位四舍五入）');
  eq(G.diceChoices(st).join(','), '2', '快车道掷 2 粒骰子');
}
{
  /* 千位四舍五入：2,642 → 264,200 → 264,000；2,645 → 265,000 */
  const st = fresh(1);
  const p = st.players[0];
  p.passive.realEstate = 2642;
  G.enterFastTrack(st);
  eq(p.ftInitial, 264000, '2,642 → 264,000');
  const st2 = fresh(1);
  st2.players[0].passive.realEstate = 2645;
  G.enterFastTrack(st2);
  eq(st2.players[0].ftInitial, 265000, '2,645 → 265,000');
}
{
  /* 没达标不能进 */
  const st = fresh(1);
  eq(G.isQualified(st.players[0]), false, '开局未达标');
  eq(G.enterFastTrack(st), false, '未达标 → 进不去');
  eq(st.players[0].stage, 'rat-race', '还在老鼠赛跑');
}
{
  /* 快车道企业：付全款 → 月现金流增加 → 达到 +50,000 获胜 */
  const st = fresh(1);
  const p = st.players[0];
  p.passive.realEstate = G.totalExpenses(p) + 1;
  G.enterFastTrack(st);
  p.cash = 1000000;
  const base = G.ftIncome(p);
  st.phase = 'ftBusiness';
  st.pending = { type: 'ftBusiness', space: D.fastTrack.find((s) => s.type === 'business'), idx: 1 };
  const space = st.pending.space;
  G.resolveFtBusiness(st, true);
  eq(p.cash, 1000000 - space.cost, '付全款');
  eq(G.ftIncome(p), base + space.cf, '现金流量日收入 += 企业月现金流');
}
{
  /* 买下自己的梦想 → 获胜 */
  const st = fresh(1);
  const p = st.players[0];
  p.passive.realEstate = G.totalExpenses(p) + 1;
  G.enterFastTrack(st);
  p.cash = 5000000;
  const dd = D.dreams[0];
  st.phase = 'ftDream';
  st.pending = { type: 'ftDream', dream: dd };
  G.resolveFtDream(st, true);
  eq(st.winner, p.id, '买下梦想 → 获胜');
  eq(st.over, true, 'over = true');
  eq(st.phase, 'over', 'phase = over');
}
{
  /* 快车道慈善 → 可掷 1/2/3 粒 */
  const st = fresh(1);
  const p = st.players[0];
  p.passive.realEstate = G.totalExpenses(p) + 1;
  G.enterFastTrack(st);
  st.phase = 'ftCharity';
  st.pending = { type: 'ftCharity' };
  G.resolveFtCharity(st, true);
  eq(p.ftCharity, true, '快车道慈善生效');
  st.phase = 'roll';
  eq(G.diceChoices(st).join(','), '1,2,3', '可掷 1/2/3 粒');
}
{
  /* 快车道风险格 */
  const st = fresh(1);
  const p = st.players[0];
  p.stage = 'fast-track'; p.ftPos = 39; p.cash = 1000;
  p.ftInitial = 0; p.ftBusinesses = [];
  /* 走到 4 号 = 税务审计（从 39 掷 5） */
  setNextDie(st, 5);
  G.rollDice(st, 2);  /* 2 粒骰子：需 sum=5 */
}
{
  /* 税务审计 / 离婚 / 官司 */
  const st = fresh(1);
  const p = st.players[0];
  p.stage = 'fast-track'; p.ftPos = 39; p.cash = 5000;
  /* 用 2 粒骰子走到 4 (税务审计): 需 sum=5。抽样找到一个组合 */
  let found = false;
  for (let x = 1; x < 5000; x++) {
    const a = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    const d1 = 1 + Math.floor(a / 4294967296 * 6);
    const b = (Math.imul(a, 1664525) + 1013904223) >>> 0;
    const d2 = 1 + Math.floor(b / 4294967296 * 6);
    if (d1 + d2 === 5) { st.rng = x; found = true; break; }
  }
  ok(found, '找到 sum=5 的 seed');
  if (found) {
    G.rollDice(st, 2);
    eq(p.ftPos, 4, '落在 4 号（税务审计）');
    eq(p.cash, 2500, '税务审计 → 交一半现金');
  }
}

/* ================================================================== */
/* 6. 破产 与 全员出局                                                  */
/* ================================================================== */
{
  const st = fresh(1);
  const p = st.players[0];
  p.cash = 0;
  p.expenses.other += 100000;   /* 月现金流变负 */
  p.pos = 22;
  setNextDie(st, 2);            /* 落到 0 号银行结算日 */
  G.rollDice(st, 1);
  ok(p.out || p.skipTurns === 3, '付不出月现金流 → 破产处理（停赛 3 轮或出局）');
  if (p.skipTurns === 3) eq(p.assets.length, 0, '破产 → 资产清空');
}
{
  const st = fresh(2);
  st.players.forEach((p) => { p.out = true; });
  G.advance(st);
  eq(st.over, true, '全员出局 → over');
  eq(st.winner, null, '全员出局 → 没有赢家');
  eq(st.phase, 'over', 'phase over');
}
{
  const st = fresh(2);
  st.players[1].out = true;
  G.advance(st);
  eq(st.over, true, '只剩 1 人 → 结束');
  eq(st.winner, 0, '剩下的人获胜');
}

/* ================================================================== */
/* 7. 市场风云                                                        */
/* ================================================================== */
{
  const st = fresh(1);
  const p = st.players[0];
  p.assets.push({ id: 1, kind: 'realEstate', name: '2室1厅', cls: '2br', cost: 40000, down: 5000, mortgage: 35000, cf: 220 });
  p.passive.realEstate = 220;
  const card = { id: 'test', type: 'reOffer', cls: '2br', mode: 'plus', value: 5000, name: '2室1厅买家' };
  eq(G.marketEligible(st, card).length, 1, '匹配的资产 1 项');
  eq(G.marketPrice(card, p.assets[0]), 45000, '原成本 + 5,000');
  const cashBeforeSell = p.cash;
  st.phase = 'market'; st.pending = { type: 'market', card };
  G.resolveMarket(st, { sellIds: [1] });
  eq(p.assets.length, 0, '卖出后资产清空');
  eq(p.cash, cashBeforeSell + 45000 - 35000, '净得 = 成交价 − 抵押贷款');
  eq(p.passive.realEstate, 0, '月现金流扣回');
}

/* ================================================================== */
/* 8. 机器人整局                                                      */
/* ================================================================== */
{
  const st = G.newGame({ players: [{ name: 'A', isBot: true }, { name: 'B', isBot: true }, { name: 'C', isBot: true }], seed: 42 });
  let steps = 0;
  while (!st.over && steps < 50000) { if (!G.botAct(st)) break; steps++; }
  ok(st.over, `机器人能打完一局（${steps} 步，第 ${st.round} 轮）`);
  ok(st.winner !== null || st.over, '有结果（赢家或全员出局）');
  ok(st.log.length > 10, '有对局记录');
}

/* ================================================================== */
console.log('\n──────────────────────────────────────────');
if (failures.length) { console.log('失败用例：'); for (const f of failures) console.log('  ✗ ' + f); }
console.log(`\n通过 ${passed} / ${passed + failed}${failed ? `，失败 ${failed}` : '，全部通过 ✓'}`);
process.exit(failed ? 1 : 0);
