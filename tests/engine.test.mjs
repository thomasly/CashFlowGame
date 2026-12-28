/**
 * 《富爸爸现金流》CASHFLOW 101 · 引擎与 AI 单元测试（全新版本）
 * 运行： node tests/engine.test.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const sandbox = { console };
sandbox.window = sandbox; sandbox.globalThis = sandbox;
vm.createContext(sandbox);
for (const f of ['assets/data.js', 'assets/engine.js', 'assets/ai.js']) {
  vm.runInContext(readFileSync(join(root, f), 'utf8'), sandbox, { filename: f });
}
const D = sandbox.CF_DATA, G = sandbox.CFGame, AI = sandbox.CFAI;

let passed = 0, failed = 0; const failures = [];
function ok(cond, name) { if (cond) passed++; else { failed++; failures.push(name); } }
function eq(a, e, name) { const sa = JSON.stringify(a), se = JSON.stringify(e); ok(sa === se, name + ' 期望=' + se + ' 实际=' + sa); }

function setNextDie(state, n) {
  for (let x = 1; x < 2000000; x++) {
    const r = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    if (Math.floor(r / 4294967296 * 6) + 1 === n) { state.rng = x; return; }
  }
  throw new Error('找不到 seed');
}
function fresh(n = 2, seed = 7) {
  const st = G.newGame({ players: Array.from({ length: n }, (_, i) => ({ name: 'P' + (i + 1), isBot: false })), seed });
  st.players.forEach((p, i) => { p.dream = D.dreams[i % D.dreams.length].id; });
  return st;
}

/* 1. 数据 */
{
  eq(D.careers.length, 12, '12 张职业卡');
  eq(D.ratRace.length, 24, '老鼠赛跑 24 格');
  eq(D.fastTrack.length, 48, '快车道 48 格');
  eq(D.dreams.length, 23, '梦想 23');
  eq(D.smallDeals.length, 56, '小生意 56');
  eq(D.bigDeals.length, 42, '大买卖 42');
  eq(D.market.length, 45, '市场风云 45');
  eq(D.doodads.length, 42, '额外支出 42');
  const rc = {}; D.ratRace.forEach((s) => rc[s.type] = (rc[s.type] || 0) + 1);
  eq(rc, { opportunity: 12, doodad: 3, charity: 1, payday: 3, market: 3, baby: 1, downsized: 1 }, '老鼠赛跑格构成');
  const fc = {}; D.fastTrack.forEach((s) => fc[s.type] = (fc[s.type] || 0) + 1);
  eq(fc, { dream: 23, business: 18, charity: 1, cashflow_day: 3, taxAudit: 1, divorce: 1, lawsuit: 1 }, '快车道格构成');
  const doc = D.careers.find((c) => c.name === '医生');
  eq([doc.salary, doc.savings, doc.perChild], [13200, 400, 640], '医生数据');
  for (const c of D.careers) {
    const e = c.expenses;
    const sum = e.tax + e.home + e.education + e.car + e.creditCard + e.extra + e.other;
    ok(c.salary - sum > 0, c.name + ' 工资−总支出>0');
  }
}
/* 2. 开局 */
{
  const st = fresh(1);
  const p = st.players[0], c = D.careers.find((x) => x.name === p.career);
  eq(p.cash, G.monthlyCashflow(p) + c.savings, '起始现金 = 月现金流 + 储蓄');
  eq(p.pos, 23, '开局在开始箭头（第 1 格前）');
  eq(p.stage, 'rat-race', '老鼠赛跑');
  setNextDie(st, 1); G.rollDice(st, 1);
  eq(p.pos, 0, '第一步落到第 1 格');
  eq(st.phase, 'dealChoice', '第 1 格是机会');
}
/* 3. 银行结算日 */
{
  const st = fresh(1);
  const p = st.players[0]; p.pos = 4; p.cash = 0;
  const cf = G.monthlyCashflow(p);
  setNextDie(st, 1); G.rollDice(st, 1);
  eq(p.pos, 5, '第 6 格 = 银行结算日');
  eq(p.cash, cf, '停在银行结算日领月现金流');
  eq(st.phase, 'end', '可结束回合');
}
/* 4. 买房 / 股息 / 拆股 */
{
  const st = fresh(1); const p = st.players[0];
  const card = D.smallDeals.find((c) => c.type === 'realEstate' && c.cf > 0);
  st.phase = 'deal'; st.pending = { type: 'deal', deck: 'small', card };
  p.cash = 100000; G.resolveDeal(st, { buy: true });
  eq(p.cash, 100000 - card.down, '付首付');
  eq(p.passive.realEstate, card.cf, '月现金流增加');
}
{
  const st = fresh(1); const p = st.players[0];
  const card = D.smallDeals.find((c) => c.type === 'stock' && c.dividend > 0);
  st.phase = 'deal'; st.pending = { type: 'deal', deck: 'small', card };
  p.cash = 100000; G.resolveDeal(st, { buy: true, shares: 10 });
  eq(p.passive.dividend, card.dividend * 10, '股息计入非工资收入');
}
{
  const st = fresh(1); const p = st.players[0];
  p.assets.push({ id: 1, kind: 'stock', name: 'MYT4U', symbol: 'MYT4U', shares: 100, price: 10, cost: 1000, dividend: 0, cf: 0 });
  const split = D.smallDeals.find((c) => c.type === 'stockSplit' && c.ratio === 2);
  st.phase = 'deal'; st.pending = { type: 'deal', deck: 'small', card: split };
  G.resolveDeal(st, {});
  eq(p.assets[0].shares, 200, '2:1 拆股 → 200 股');
}
/* 5. 慈善 3 轮倒计时 */
{
  const st = fresh(2); const p = st.players[0];
  p.pos = 2; setNextDie(st, 1); G.rollDice(st, 1);
  eq(st.phase, 'charity', '第 4 格是慈善');
  G.resolveCharity(st, true);
  eq(p.charityTurns, 3, '慈善 3 轮');
  st.phase = 'roll';
  eq(G.diceChoices(st).join(','), '1,2', '可掷 1 或 2 粒');
  st.phase = 'end'; G.endTurn(st);       // 到 P2
  st.phase = 'end'; G.endTurn(st);       // 回到 P1
  eq(p.charityTurns, 3, '回到自己时还没扣');
  st.phase = 'end'; G.endTurn(st);       // P1 这一轮结束 → 扣 1
  eq(p.charityTurns, 2, '下一轮结束扣 1 → 2');
}
/* 6. 孩子 / 失业 */
{
  const st = fresh(1); const p = st.players[0];
  p.pos = 10; setNextDie(st, 1); G.rollDice(st, 1);
  eq(p.children, 1, '孩子 +1');
  eq(p.expenses.child, p.perChild, '孩子支出增加');
  p.pos = 18; st.phase = 'roll'; setNextDie(st, 1); G.rollDice(st, 1);
  eq(p.skipTurns, 2, '失业停 2 轮');
}
/* 7. 快车道 */
{
  const st = fresh(1); const p = st.players[0];
  Object.keys(p.expenses).forEach((k) => p.expenses[k] = 0);
  p.passive.realEstate = 2642;
  eq(G.enterFastTrack(st), true, '可进入快车道');
  eq(p.ftInitial, 300000, '2,642 → 3,000 → 300,000');
  eq(G.diceChoices(st).join(','), '2', '快车道 2 粒骰子');
  eq(G.takeLoan(st, 1000), false, '快车道不能贷款');
}
{
  const st = fresh(1); const p = st.players[0];
  p.stage = 'fast-track'; p.ftPos = 14; p.cash = 5000; p.ftCharity = true;
  st.phase = 'roll'; setNextDie(st, 1); G.rollDice(st, 1);
  eq(p.ftPos, 15, '第 16 格 = 税务审计');
  eq(p.cash, 2500, '交一半现金');
  p.ftPos = 30; st.phase = 'roll'; p.cash = 5000; setNextDie(st, 1); G.rollDice(st, 1);
  eq(p.cash, 0, '第 32 格 = 离婚');
}
/* 8. 市场风云：所有人可卖 */
{
  const st = fresh(2); const [p0, p1] = st.players;
  p0.assets.push({ id: 1, kind: 'realEstate', name: '2室1厅', cls: '2br', units: 1, cost: 40000, down: 5000, mortgage: 35000, cf: 220 });
  p1.assets.push({ id: 1, kind: 'realEstate', name: '2室1厅', cls: '2br', units: 1, cost: 40000, down: 5000, mortgage: 35000, cf: 220 });
  const card = D.market.find((c) => c.kind === 'buyer' && c.target === '2br');
  eq(G.marketEligible(st, card).length, 2, '所有玩家都可卖');
  st.phase = 'market'; st.pending = { type: 'market', card };
  G.resolveMarket(st, { sellIds: ['0:1', '1:1'] });
  eq(p0.assets.length + p1.assets.length, 0, '两人都卖掉');
  ok(p0.cash > 0, '收到净额');
}
/* 9. 破产 / 结束 */
{
  const st = fresh(1); const p = st.players[0];
  p.cash = 0; p.expenses.other += 100000; p.pos = 4;
  setNextDie(st, 1); G.rollDice(st, 1);
  ok(p.out || p.skipTurns === 3, '破产处理');
}
/* 10. AI 全流程 & 日志 */
{
  /* AI 抽到市场风云时，只能替机器人自己决定；人类的资产必须停下来问人类 */
  const st = G.newGame({ players: [{ name: 'H', isBot: false }, { name: 'B', isBot: true }], seed: 1 });
  st.cur = 1;
  st.players[0].assets.push({ id: 1, kind: 'realEstate', name: '2室1厅', cls: '2br', units: 1, cost: 40000, down: 5000, mortgage: 35000, cf: 220 });
  st.players[1].assets.push({ id: 1, kind: 'realEstate', name: '2室1厅', cls: '2br', units: 1, cost: 40000, down: 5000, mortgage: 35000, cf: 220 });
  st.players[0].passive.realEstate = 220; st.players[1].passive.realEstate = 220;
  const card = D.market.find((c) => c.kind === 'buyer' && c.target === '2br');
  st.phase = 'market'; st.pending = { type: 'market', card };
  AI.act(st);
  ok(st.pending && st.pending.humanChoice === true, 'AI 的市场风云不会擅自卖掉人类资产 → 停下来等人类');
  eq(st.players[0].assets.length, 1, '人类资产还在');
  eq(st.players[1].assets.length, 0, 'AI 自己的那项已按它的规则结算');
  st.phase = 'market'; st.pending = { type: 'market', card, humanChoice: true };
  G.resolveMarket(st, { sellIds: ['0:1'] });
  eq(st.players[0].assets.length, 0, '人类确认后才卖掉');
  ok(st.log.some((l) => l.kind === 'ai' && /等你决定/.test(l.text)), 'AI 决策里写明“等人类决定”');
}
{
  /* 抽到的卡要写进对局记录，含具体数值与说明 */
  let cardLog = null;
  for (let seed = 1; seed < 200; seed++) {
    const st0 = fresh(1, seed);
    st0.phase = 'dealChoice';
    G.chooseDeal(st0, 'small');
    if (st0.pending.card.type === 'realEstate') { cardLog = st0.log.filter((l) => l.kind === 'card').pop(); break; }
  }
  ok(cardLog && cardLog.detail && cardLog.detail.length > 10, '抽卡日志有完整细节');
  ok(cardLog && /小生意卡 ·/.test(cardLog.text) && /总成本/.test(cardLog.detail) && /首期支付/.test(cardLog.detail), '抽卡日志含卡面数值');
}
{
  /* AI 的股票机会窗口：机器人自己的股票先按定价卖出；人类持股必须停下等人类决定 */
  const st = G.newGame({ players: [{ name: 'H', isBot: false }, { name: 'B', isBot: true }], seed: 2 });
  st.cur = 1;
  st.players[0].assets.push({ id: 1, kind: 'stock', name: 'MYT4U', symbol: 'MYT4U', shares: 100, price: 5, cost: 500, dividend: 0, cf: 0 });
  st.players[1].assets.push({ id: 1, kind: 'stock', name: 'MYT4U', symbol: 'MYT4U', shares: 100, price: 5, cost: 500, dividend: 0, cf: 0 });
  const sc = D.smallDeals.find((c) => c.type === 'stock' && c.symbol === 'MYT4U' && c.price > 5);
  st.phase = 'stockSell'; st.pending = { type: 'stockSell', card: sc };
  AI.act(st);
  ok(st.pending && st.pending.humanChoice === true, 'AI 的股票窗口：人类持股 → 停下等人类决定');
  eq(st.players[0].assets.length, 1, '人类持股没有被 AI 卖掉');
  eq(st.players[1].assets.length, 0, '机器人自己的持股按它的规则卖掉了');
  st.phase = 'stockSell'; st.pending = { type: 'stockSell', card: sc, humanChoice: true };
  G.resolveStockSell(st, { sellIds: ['0:1'] });
  eq(st.players[0].assets.length, 0, '人类确认后才卖掉');
}
/* 11. AI 全流程 & 日志 */
{
  const st = G.newGame({ players: [{ name: 'A', isBot: true }, { name: 'B', isBot: true }, { name: 'C', isBot: true }], seed: 42 });
  st.players.forEach((p, i) => p.dream = D.dreams[i].id);
  let steps = 0;
  while (!st.over && steps < 100000) { const rec = AI.act(st); if (!rec) break; steps++; }
  ok(st.over, 'AI 能打完一局（' + steps + ' 步，' + st.round + ' 轮）');
  ok(st.log.some((l) => l.kind === 'ai' && l.detail), 'AI 决策有原因记录');
  ok(st.log.filter((l) => l.kind === 'ai').length > 5, 'AI 决策有详细日志');
}

/* 12. 转卖机会（原版 51 张可转卖卡 + 双方议价 + 资产归买家） */
{
  const smallSellable = D.smallDeals.filter((c) => G.dealCanResell(c));
  const bigSellable = D.bigDeals.filter((c) => G.dealCanResell(c));
  eq(smallSellable.length, 12, '可转卖的小生意卡 12 张（S01–S12）');
  eq(bigSellable.length, 39, '可转卖的大买卖卡 39 张（B01–B39）');
  ok(G.dealCanResell(D.bigDeals.find((c) => c.id === 'B39')), 'B39 招募有限合伙人可转卖');
  ok(!G.dealCanResell(D.smallDeals.find((c) => c.id === 'S13')), 'S13 全员买卖优先股不是机会卡转卖');
  ok(!G.dealCanResell(D.smallDeals.find((c) => c.id === 'S17')), '职工股票机会卡不可转卖');
  ok(!G.dealCanResell(D.bigDeals.find((c) => c.id === 'B40')), '土地大买卖卡不可转卖');

  const st = fresh(3, 21);
  st.players.forEach((p) => { p.cash = 30000; });
  const card = D.bigDeals.find((c) => c.id === 'B09');
  st.cur = 0; st.phase = 'deal'; st.pending = { type: 'deal', deck: 'big', card };
  eq(G.tradeBuyerList(st).map((p) => p.name), ['P2', 'P3'], '可向其他老鼠赛跑玩家报价');
  ok(!G.startTrade(st, 1, -1), '负数转卖价无效');
  ok(!G.startTrade(st, 1, 12.5), '小数转卖价无效');
  ok(!G.startTrade(st, 0, 1000), '不能卖给自己');
  ok(!G.startTrade(st, 1, 30001), '超过买方现金的报价不能发出');
  ok(G.startTrade(st, 1, 3000), '抽卡者可向另一位玩家发出转卖报价');
  ok(!G.startTrade(st, 2, 1000), '已有进行中的报价不能重复发起');
  ok(!G.respondTrade(st, 0, 'accept'), '报价方不能自己接受自己的报价');
  ok(!G.respondTrade(st, 2, 'accept'), '第三位玩家不能替买方接受');
  ok(G.respondTrade(st, 1, 'counter', 2000), '买方可以还价');
  eq(st.pending.trade.proposedBy, 'buyer', '还价方变为买方');
  eq(st.pending.trade.price, 2000, '还价金额写入协商状态');
  ok(!G.respondTrade(st, 0, 'counter', 2000), '不能还出与当前价相同的价格');
  ok(G.respondTrade(st, 0, 'accept'), '卖方可以接受买方还价');
  eq(st.phase, 'end', '成交后机会卡结清，轮到抽卡者结束回合');
  eq(st.pending, null, '成交后清空待办和协商状态');
  eq(st.players[0].cash, 32000, '卖方收到议定的转卖价 $2,000');
  eq(st.players[1].cash, 16000, '买方支付 $2,000 转卖价 + $12,000 首付');
  eq(st.players[0].assets.length, 0, '卖方没有得到资产');
  eq(st.players[1].assets.length, 1, '资产直接归买方');
  eq(st.players[1].assets[0].name, card.name, '买方得到卡面资产');
  ok(st.log.some((l) => l.kind === 'deal' && l.text.includes('议价 $2,000')), '成交写入转卖记录');
  ok(st.log.some((l) => l.kind === 'buy' && l.text.startsWith('P2 买下')), '买方买入写入记录');
}
{
  const st = fresh(2, 22);
  st.players.forEach((p) => { p.cash = 30000; });
  const card = D.bigDeals.find((c) => c.id === 'B09');
  st.cur = 0; st.phase = 'deal'; st.pending = { type: 'deal', deck: 'big', card };
  ok(G.startTrade(st, 1, 1000), '发起报价');
  ok(G.respondTrade(st, 1, 'reject'), '买方可以拒绝');
  ok(!st.pending.trade && st.phase === 'deal', '拒绝后清空协商，机会卡仍属于抽卡者可自用或放弃');
  ok(G.resolveDeal(st, { buy: true }), '拒绝后抽卡者仍可自己买下');
  eq(st.players[0].assets[0].name, card.name, '自用买下归抽卡者');

  const st2 = fresh(2, 23);
  st2.players[0].cash = 10000; st2.players[1].cash = 13000;
  st2.cur = 0; st2.phase = 'deal'; st2.pending = { type: 'deal', deck: 'big', card };
  ok(G.startTrade(st2, 1, 2000), '买方只有 $13,000 也能报价购买（首付可贷款）');
  ok(G.respondTrade(st2, 1, 'accept'), '买方接受后自动补足首付贷款');
  eq(st2.players[1].cash, 0, '买方：13000 - 2000 转卖价 + 借 1000 - 12000 首付 = 0');
  eq(st2.players[1].debts.bankLoan, 1000, '首付差额自动借入 $1,000 银行贷款');
  eq(st2.players[0].cash, 12000, '卖方收到 $2,000');

  const st3 = fresh(2, 24);
  st3.cur = 0; st3.phase = 'deal'; st3.pending = { type: 'deal', deck: 'big', card: D.smallDeals.find((c) => c.id === 'S17') };
  ok(!G.startTrade(st3, 1, 0), '非可转卖卡不能走转卖流程');
}
{
  const card = D.bigDeals.find((c) => c.id === 'B09');
  const st = G.newGame({ players: [{ name: 'H', isBot: false }, { name: 'B', isBot: true }], seed: 31 });
  st.players.forEach((p) => { p.cash = 30000; });
  st.cur = 0; st.phase = 'deal'; st.pending = { type: 'deal', deck: 'big', card };
  ok(G.startTrade(st, 1, 1000), '向机器人买家报价');
  const rec = AI.respondTrade(st);
  ok(!!rec && rec.type === 'ai', '机器人买家给出可解释的回应');
  ok(!st.pending, '机器人在自己的估值范围内接受并立即成交');
  eq(st.players[1].assets[0].name, card.name, '机器人买家获得资产');
  eq(st.players[0].cash, 31000, '人类卖方收到转卖价');
  ok(st.log.some((l) => l.kind === 'ai' && l.text.includes('接受转卖报价')), '机器人接受报价写入 AI 日志');

  const st2 = G.newGame({ players: [{ name: 'H', isBot: false }, { name: 'B', isBot: true }], seed: 32 });
  st2.players.forEach((p) => { p.cash = 30000; });
  st2.cur = 0; st2.phase = 'deal'; st2.pending = { type: 'deal', deck: 'big', card };
  ok(G.startTrade(st2, 1, 10000), '向机器人报出高于其估值的价格');
  const rec2 = AI.respondTrade(st2);
  ok(!!rec2 && rec2.type === 'ai', '机器人会回应超出估值的报价');
  ok(st2.pending && st2.pending.trade && st2.pending.trade.proposedBy === 'buyer', '机器人选择还价');
  ok(st2.pending.trade.price > 0 && st2.pending.trade.price < 10000, '机器人还价低于卖方要价');
  ok(st2.log.some((l) => l.kind === 'ai' && l.text.includes('还价')), '机器人还价写入 AI 日志');
  ok(G.respondTrade(st2, 0, 'accept'), '卖方接受机器人的还价即可成交');
  eq(st2.players[1].assets[0].name, card.name, '还价成交后资产归机器人');

  const st3 = G.newGame({ players: [{ name: 'H', isBot: false }, { name: 'B', isBot: true }], seed: 33 });
  st3.players.forEach((p) => { p.cash = 5000; });
  st3.cur = 0; st3.phase = 'deal'; st3.pending = { type: 'deal', deck: 'big', card };
  ok(G.startTrade(st3, 1, 100), '向现金不足的机器人报价');
  AI.respondTrade(st3);
  ok(st3.pending && !st3.pending.trade, '机器人现金不够首付和安全垫时拒绝，协商清除');
  ok(st3.log.some((l) => l.kind === 'ai' && l.text.includes('拒绝')), '机器人拒绝写入 AI 日志');
}

console.log('\n──────────────────────────────────────────');
if (failures.length) { console.log('失败：'); failures.forEach((f) => console.log('  ✗ ' + f)); }
console.log(`\n通过 ${passed} / ${passed + failed}${failed ? `，失败 ${failed}` : '，全部通过 ✓'}`);
process.exit(failed ? 1 : 0);
