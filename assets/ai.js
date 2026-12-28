/* =========================================================================
 * 《富爸爸现金流》CASHFLOW 101 · AI 玩家（非愚蠢 + 可解释决策）
 * 每个决定都写入 state.log（kind='ai'）并返回 { text, reason } 供 UI 展示
 * ========================================================================= */
(function (root) {
  'use strict';
  var G = root.CFGame, D = root.CF_DATA;

  function pct(x) { return Math.round(x * 100) + '%'; }
  function totalExp(p) { return G.totalExpenses(p); }

  function say(state, p, text, reason) {
    G.log(state, 'ai', '🤖 ' + p.name + '：' + text, reason || '');
    return { type: 'ai', text: text, reason: reason || '' };
  }

  /* ------------------------- 掷骰选择 ------------------------- */
  function diceDistribution(n) {
    if (n === 1) return [[1,1],[2,1],[3,1],[4,1],[5,1],[6,1]];
    if (n === 2) return [[2,1],[3,2],[4,3],[5,4],[6,5],[7,6],[8,5],[9,4],[10,3],[11,2],[12,1]];
    var out = [];
    for (var a = 1; a <= 6; a++) for (var b = 1; b <= 6; b++) for (var c = 1; c <= 6; c++) {
      var s = a + b + c, f = out.find(function (x) { return x[0] === s; });
      if (f) f[1]++; else out.push([s, 1]);
    }
    out.sort(function (x, y) { return x[0] - y[0]; });
    return out;
  }

  function ratLandingValue(state, p, idx) {
    var t = D.ratRace[idx].type;
    if (t === 'opportunity') return 3.0;
    if (t === 'payday') return 2.4;
    if (t === 'market') return 1.0;
    if (t === 'charity') return 0.5;
    if (t === 'doodad') return -1.8;
    if (t === 'baby') return p.children < 3 ? -1.2 : 0;
    if (t === 'downsized') return -3.0;
    return 0;
  }
  function fastLandingValue(state, p, idx) {
    var s = D.fastTrack[idx], v = 0;
    if (s.type === 'dream') {
      if (s.dreamId === p.dream) v = (p.cash >= G.dreamPrice(state, s.dreamId)) ? 100 : 6;
      else {
        var owned = state.players.some(function (q) { return q.id !== p.id && q.dream === s.dreamId; });
        v = owned ? -0.6 : 0;
      }
    } else if (s.type === 'business') {
      if (state.ftTaken[idx] !== undefined) v = 0;
      else if (s.special) v = 1.5;
      else if (p.cash >= s.cost) v = 2.2;
      else v = 0.2;
    } else if (s.type === 'cashflow_day') v = 2.5;
    else if (s.type === 'charity') v = 0.5;
    else if (s.type === 'taxAudit' || s.type === 'lawsuit') v = -2.5;
    else if (s.type === 'divorce') v = -4;
    return v;
  }

  function chooseDiceCount(state) {
    var p = state.players[state.cur], opts = G.diceChoices(state);
    if (opts.length <= 1) return opts[0] || 1;
    var best = opts[0], bestScore = -Infinity;
    opts.forEach(function (n) {
      var dist = diceDistribution(n), score = 0;
      dist.forEach(function (pair) {
        var sum = pair[0], weight = pair[1];
        var idx;
        if (p.stage === 'fast-track') idx = (p.ftPos + sum) % D.fastTrack.length;
        else idx = (p.pos + sum) % D.ratRace.length;
        var v = p.stage === 'fast-track' ? fastLandingValue(state, p, idx) : ratLandingValue(state, p, idx);
        // 途中经过的现金流量日/银行结算日也计入
        if (p.stage === 'fast-track') for (var k = 1; k < sum; k++) if (D.fastTrack[(p.ftPos + k) % D.fastTrack.length].type === 'cashflow_day') v += 1.5;
        else for (var k2 = 1; k2 < sum; k2++) if (D.ratRace[(p.pos + k2) % D.ratRace.length].type === 'payday') v += 1.5;
        score += weight * v;
      });
      if (score > bestScore) { bestScore = score; best = n; }
    });
    return best;
  }

  /* ------------------------- 机会卡估值 ------------------------- */
  function maxGoldOffer() {
    var max = 0;
    for (var i = 0; i < D.market.length; i++) if (D.market[i].kind === 'buyer' && D.market[i].target === 'gold') max = Math.max(max, D.market[i].value || 0);
    return max || 600;
  }

  function evalDeal(state, p, c) {
    var reason = '', buy = false, shares = 0;

    if (c.type === 'stock') {
      var mid = (c.lo + c.hi) / 2;
      if (c.dividend) {
        var yld = c.dividend * 12 / c.price;
        if (yld >= 0.08 && p.cash >= c.price) {
          shares = Math.floor(p.cash * 0.5 / c.price);
          buy = shares > 0;
          reason = '股息 $' + c.dividend + '/月/股，年化 ' + pct(yld) + '（' + (buy ? '≥8%，买入 ' + shares + ' 股' : '但现金不足') + '）';
        } else reason = '股息年化 ' + pct(yld) + ' < 8%，不买';
      } else {
        var pos = (c.price - c.lo) / Math.max(1, c.hi - c.lo);
        if (pos <= 0.35 && p.cash >= c.price) {
          shares = Math.floor(p.cash * 0.3 / c.price);
          buy = shares > 0;
          reason = '今日价 $' + c.price + '，区间 $' + c.lo + '–$' + c.hi + ' 的 ' + pct(pos) + ' 分位（低位），买 ' + shares + ' 股';
        } else reason = '今日价 $' + c.price + ' 在区间 $' + c.lo + '–$' + c.hi + ' 的 ' + pct(pos) + ' 分位，不便宜，不买';
      }
    } else if (c.type === 'gold') {
      var per = c.cost / (c.count || 1), mx = maxGoldOffer();
      if (per <= mx * 0.6 && p.cash >= c.cost) { buy = true; reason = '每枚成本 $' + Math.round(per) + '，市场最高出价 $' + mx + '，有 ' + Math.round((mx / per - 1) * 100) + '% 空间，买'; }
      else reason = '每枚成本 $' + Math.round(per) + '，相对市场价 $' + mx + ' 空间小，放弃';
    } else if (c.type === 'startup') {
      var potential = c.subtype === 'software' ? 100000 : 50000;
      if (p.cash >= c.cost && c.cost <= p.cash * 0.2) { buy = true; reason = '投入 ' + G.money(c.cost) + '，对应市场买家出价 ' + G.money(potential) + '，用小钱博一个大机会'; }
      else reason = '投机性创业，现金不够宽裕，放弃';
    } else if (c.type === 'land') {
      var landOffer = c.acres >= 20 ? 200000 : 150000;
      if (p.cash >= c.cost && p.cash >= c.cost * 3) { buy = true; reason = c.acres + ' 英亩土地成本 ' + G.money(c.cost) + '，最高可卖 ' + G.money(landOffer) + '，买'; }
      else reason = '土地无现金流、变现靠市场风云，现金不宽裕，放弃';
    } else if (c.type === 'privateLoan') {
      reason = '无现金流、$10,000 还款不确定，放弃';
    } else if (c.type === 'realEstate' || c.type === 'business') {
      var down = c.down || 0, cf = c.cf || 0;
      var roi = down > 0 ? cf * 12 / down : Infinity;
      var loan = 0, interest = 0, net = cf;
      if (p.cash < down) { loan = Math.ceil((down - p.cash) / 1000) * 1000; interest = Math.round(loan * 0.1); net = cf - interest; }
      var after = p.cash - down;
      var roiTxt = down > 0 ? ('年化 ROI ' + pct(roi)) : '零首付';
      if (cf <= 0) reason = '月现金流 ' + G.money(cf) + ' ≤ 0，是负债，不买';
      else if (loan > 0 && net <= 0) reason = '首付差 ' + G.money(down - p.cash) + '，需借 ' + G.money(loan) + '（月息 ' + G.money(interest) + '），月现金流 ' + G.money(cf) + ' 抵不过利息，不买';
      else if (down > 0 && roi < 0.25) reason = roiTxt + ' < 25%，不买';
      else if (loan === 0 && after < Math.max(2000, totalExp(p)) && (down === 0 || roi < 0.5)) reason = '买完现金只剩 ' + G.money(after) + '，安全垫不足，不买';
      else { buy = true; reason = '首付 ' + G.money(down) + '，月现金流 +' + G.money(cf) + '，' + roiTxt + (loan > 0 ? '；借 ' + G.money(loan) + ' 后净月现金流 ' + G.money(net) : '') + ' → 买'; }
    } else {
      reason = '特殊卡：自动处理';
    }
    return { buy: buy, shares: shares, reason: reason, roi: 0 };
  }

  /* ------------------------- 转卖机会：机器人买家估值 ------------------------- */
  function tradeDecision(state, buyerPid, price) {
    var buyer = state.players[buyerPid];
    var card = state.pending && state.pending.card;
    if (!buyer || !card) return { decision: 'reject', reason: '没有可承接的资产' };
    var down = card.down || 0, cf = card.cf || 0;
    var buffer = Math.max(2000, totalExp(buyer));
    var base = '首付 ' + G.money(down) + '、月现金流 ' + G.money(cf) + '；付完转卖价和首付后至少保留 ' + G.money(buffer) + ' 现金';
    if (cf <= 0) return { decision: 'reject', reason: '月现金流 ' + G.money(cf) + ' 不高于 0，不接手' };
    if (buyer.cash < price) return { decision: 'reject', reason: '现金 ' + G.money(buyer.cash) + ' 不够支付转卖价 ' + G.money(price) };
    if (buyer.cash < down + buffer) return { decision: 'reject', reason: '现金 ' + G.money(buyer.cash) + ' 不够付首付 ' + G.money(down) + ' 并保留 ' + G.money(buffer) + ' 安全垫' };
    var cashRoom = buyer.cash - down - buffer;
    var roiRoom = Math.floor(cf * 12 / 0.25 - down);
    if (roiRoom < 0 || cashRoom < 0) return { decision: 'reject', reason: '首付 ' + G.money(down) + ' 对应的年化回报不足 25%，不接手' };
    var max = Math.min(cashRoom, roiRoom);
    var roiNow = (down + price) > 0 ? cf * 12 / (down + price) : Infinity;
    if (price <= max) return { decision: 'accept', reason: base + '；含转卖价后年化 ' + pct(roiNow) + '，不低于 25%' };
    var counter = Math.floor(max / 100) * 100;
    if (counter >= 100) return { decision: 'counter', price: counter, reason: base + '；按年化 25% 和资金安全垫，最多愿出 ' + G.money(counter) + '（当前报价 ' + G.money(price) + '）' };
    return { decision: 'reject', reason: '按年化 25% 和资金安全垫测算，可接受的转卖价不足 $100；' + base };
  }

  function respondTrade(state) {
    var t = state.pending && state.pending.trade;
    if (!t) return null;
    var rp = G.tradeResponderPid(state);
    var p = state.players[rp];
    if (!p || !p.isBot || rp !== t.buyerPid) return null;
    var card = state.pending.card, price = t.price;
    var d = tradeDecision(state, rp, price);
    if (d.decision === 'accept') {
      if (!G.respondTrade(state, rp, 'accept')) return null;
      return say(state, p, '接受转卖报价 ' + G.money(price) + '，买下「' + card.name + '」', d.reason);
    }
    if (d.decision === 'counter') {
      if (!G.respondTrade(state, rp, 'counter', d.price)) return null;
      return say(state, p, '还价 ' + G.money(d.price) + ' 接手「' + card.name + '」的机会', d.reason);
    }
    if (!G.respondTrade(state, rp, 'reject')) return null;
    return say(state, p, '拒绝 ' + G.money(price) + ' 的转卖报价', d.reason);
  }

  /* ------------------------- 市场风云估值 ------------------------- */
  function evalSell(state, card, pid, a) {
    var price = G.marketPrice(card, a);
    var net = price - (a.mortgage || 0);
    if (a.kind === 'gold') {
      var per = a.cost / (a.count || 1);
      return { sell: card.value >= per * 1.1, reason: '每枚出价 $' + card.value + ' vs 成本 $' + Math.round(per) };
    }
    if (net <= 0) return { sell: false, reason: '净得 ' + G.money(net) + ' ≤ 0，不卖' };
    var down = a.down || 0;
    var cf = a.cf || 0;
    var alt = net * 0.2 / 12;
    var sell = net >= down * 2 || net >= (a.cost || 0) * 1.5 || (net > down && alt > cf);
    var reason = '净得 ' + G.money(net) + '（成本 ' + G.money(a.cost || 0) + ' / 首付 ' + G.money(down) + '），放弃月现金流 ' + G.money(cf) + (sell ? ' → 卖出' : ' → 保留');
    return { sell: sell, reason: reason };
  }

  function allEligibleForAi(state, card) {
    var elig = G.marketEligible(state, card);
    var ids = [], lines = [];
    for (var i = 0; i < elig.length; i++) {
      var e = elig[i];
      var owner = state.players[e.pid];
      var r = evalSell(state, card, e.pid, e.asset);
      if (r.sell) ids.push(e.pid + ':' + e.asset.id);
      lines.push(owner.name + '·' + e.asset.name + '：' + r.reason);
    }
    return { ids: ids, lines: lines };
  }

  /* ------------------------- 主要行动 ------------------------- */
  function aiPrepare(state, p) {
    if (state._aiPreparedTurn === state.turnNo) return null;
    state._aiPreparedTurn = state.turnNo;
    if (p.debts.bankLoan > 0 && p.cash >= p.debts.bankLoan + 2000) {
      var amt = p.debts.bankLoan;
      G.repayLoan(state, amt);
      return say(state, p, '先还清银行贷款 ' + G.money(amt) + '（月供压力 -' + G.money(Math.round(amt * 0.1)) + '）', '现金 ' + G.money(p.cash) + ' 足够，还款后每月少付利息');
    }
    var debtKeys = ['creditCard', 'extra', 'car', 'education', 'home'];
    for (var i = 0; i < debtKeys.length; i++) {
      var k = debtKeys[i], d = p.debts[k];
      if (d > 0 && p.cash >= d + Math.max(3000, totalExp(p) * 2)) {
        G.repayDebt(state, k);
        return say(state, p, '一次性还清' + ({ creditCard: '信用卡', extra: '额外负债', car: '购车贷款', education: '教育贷款', home: '住房抵押贷款' })[k] + ' ' + G.money(d), '现金充足，减少每月固定支出');
      }
    }
    return null;
  }

  function act(state) {
    if (state.over) return null;
    var p = state.players[state.cur];
    if (!p.isBot) return null;
    if (state.pending && state.pending.trade) return null;

    if (state.phase === 'roll') {
      if (p.stage === 'rat-race' && G.isQualified(p)) {
        G.enterFastTrack(state);
        return say(state, p, '非工资收入 ' + G.money(G.passiveIncome(p)) + ' > 总支出 ' + G.money(totalExp(p)) + ' → 进入快车道', '达到出圈条件，立刻进入快车道（初始现金流量日收入 ' + G.money(p.ftInitial) + '）');
      }
      var prep = aiPrepare(state, p);
      if (prep) return prep;
      var n = chooseDiceCount(state);
      var dice = G.rollDice(state, n);
      return { type: 'roll', text: '掷 ' + n + ' 粒骰子 → ' + (dice ? dice.join(' + ') + ' = ' + dice.reduce(function (a,b) { return a+b; },0) : ''), reason: n > 1 ? '比较期望落点后选 ' + n + ' 粒骰子' : '掷 1 粒骰子' };
    }

    if (state.phase === 'dealChoice') {
      var useBig = p.cash >= 6000 && (p.cash >= 10000 || G.passiveIncome(p) > totalExp(p) * 0.5);
      G.chooseDeal(state, useBig ? 'big' : 'small');
      return say(state, p, '选择「' + (useBig ? '大买卖卡' : '小生意卡') + '」', useBig ? '现金 ' + G.money(p.cash) + ' ≥ $10,000，大买卖首付更高但回报也更大' : '现金 ' + G.money(p.cash) + ' 不足 $10,000，先从低成本的小生意开始');
    }

    if (state.phase === 'deal') {
      var c = state.pending.card;
      if (c.type === 'stockSplit' || c.type === 'damage') { G.resolveDeal(state, {}); return say(state, p, '特殊卡「' + c.name + '」自动处理', '按卡面效果结算'); }
      var ev = evalDeal(state, p, c);
      if (ev.buy) {
        if (c.type === 'stock') G.resolveDeal(state, { buy: true, shares: ev.shares });
        else G.resolveDeal(state, { buy: true });
        return say(state, p, '买下「' + c.name + '」', ev.reason);
      }
      G.resolveDeal(state, { buy: false });
      return say(state, p, '放弃「' + c.name + '」', ev.reason);
    }

    if (state.phase === 'stockSell') {
      var sc = state.pending.card;
      var el2 = G.stockSellEligible(state, sc), ids2 = [], lines2 = [], human2 = false;
      for (var k2 = 0; k2 < el2.length; k2++) {
        var ee = el2[k2], aa = ee.asset, own2 = state.players[ee.pid];
        if (!own2.isBot) { human2 = true; continue; }   // 人类自己的股份由人类自己决定
        var doSell = sc.price > (aa.price || 0);
        if (doSell) ids2.push(ee.pid + ':' + aa.id);
        lines2.push(own2.name + ' ' + aa.shares + ' 股：成本 $' + (aa.price || 0) + ' → 今日 $' + sc.price + (doSell ? ' 卖' : ' 不卖'));
      }
      if (human2) {
        G.resolveStockSell(state, { sellIds: ids2, keepOpen: true });
        return say(state, p, '股票机会卡「' + sc.name + '」：机器人已结算，等你决定是否按 $' + sc.price + ' 卖出', lines2.join('；') || '机器人没有符合条件股份');
      }
      G.resolveStockSell(state, { sellIds: ids2 });
      return say(state, p, '股票机会卡「' + sc.name + '」的全体卖出窗口：' + (ids2.length ? '卖出 ' + ids2.length + ' 项' : '无人卖'), lines2.join('；') || '无人持有');
    }

    if (state.phase === 'market') {
      var mc = state.pending.card;
      if (mc.kind === 'buyer') {
        var eligM = G.marketEligible(state, mc), idsM = [], linesM = [], humanM = false;
        for (var km = 0; km < eligM.length; km++) {
          var em = eligM[km], am = em.asset, ownm = state.players[em.pid];
          if (!ownm.isBot) { humanM = true; continue; }   // 人类自己的资产由人类自己决定
          var rm = evalSell(state, mc, em.pid, am);
          if (rm.sell) idsM.push(em.pid + ':' + am.id);
          linesM.push(ownm.name + '·' + am.name + '：' + rm.reason);
        }
        if (humanM) {
          G.resolveMarket(state, { sellIds: idsM, keepOpen: true });
          return say(state, p, '市场风云「' + mc.name + '」：机器人已结算，等你决定是否卖出', linesM.join('；') || '机器人没有符合条件的资产');
        }
        G.resolveMarket(state, { sellIds: idsM });
        return say(state, p, '市场风云「' + mc.name + '」：' + (idsM.length ? '卖出 ' + idsM.length + ' 项' : '不卖'), linesM.join('；') || '无人有符合条件的资产');
      }
      G.resolveMarket(state, {});
      return say(state, p, '市场风云「' + mc.name + '」：结算', mc.desc || '');
    }

    if (state.phase === 'charity') {
      var amt = state.pending.amount;
      var yes = p.cash > amt * 4 && p.cash - amt > Math.max(1000, totalExp(p) * 0.5);
      G.resolveCharity(state, yes);
      return say(state, p, yes ? '捐款 ' + G.money(amt) + '（总收入的 10%）' : '不捐', yes ? '换来 3 轮双骰，增加经过银行结算日的机会' : '现金不够宽裕，保留现金');
    }

    if (state.phase === 'doodad') {
      var dc = state.pending.card;
      if (dc.id === 'D41' && p.cash < 4000) { G.resolveDoodad(state, { credit: true }); return say(state, p, '额外支出「' + (dc.nameCn || dc.name) + '」：刷信用卡 $4,000', '现金不足，信用卡月供 $120'); }
      if (dc.id === 'D42' && p.cash < 18000) { G.resolveDoodad(state, { finance: true }); return say(state, p, '额外支出「' + (dc.nameCn || dc.name) + '」：首付 $1,000 + 游艇贷款 $17,000', '现金不足，月供 $340'); }
      G.resolveDoodad(state);
      return say(state, p, '额外支出「' + (dc.nameCn || dc.name) + '」：支付 ' + G.money(dc.cost), '强制支出，必须支付');
    }

    if (state.phase === 'ftBusiness') {
      var s = state.pending.space;
      var can = p.cash >= s.cost;
      var good = false, why = '';
      if (s.special) {
        var prob = (7 - s.special.min) / 6;
        if (s.special.kind === 'rollCF') { good = prob * s.special.cf * 12 / s.cost >= 0.2; why = '成功概率 ' + Math.round(prob * 100) + '%，期望月现金流 ' + G.money(Math.round(prob * s.special.cf)); }
        else { good = prob * s.special.cash > s.cost; why = '成功概率 ' + Math.round(prob * 100) + '%，期望回报 ' + G.money(Math.round(prob * s.special.cash)); }
      } else { good = s.cf * 12 / s.cost >= 0.2; why = '月现金流 ' + G.money(s.cf) + '，年化 ' + pct(s.cf * 12 / s.cost); }
      var buyFt = can && good;
      G.resolveFtBusiness(state, buyFt);
      return say(state, p, buyFt ? '买下快车道企业「' + s.name + '」' : '放弃快车道企业「' + s.name + '」', why + (can ? '' : '；现金不足'));
    }

    if (state.phase === 'ftDream') {
      var pd = state.pending;
      var canDream = p.cash >= pd.price;
      G.resolveFtDream(state, canDream);
      return say(state, p, canDream ? '买下自己的梦想！' : '现金不足，暂不买梦想', '需要 ' + G.money(pd.price) + '，现有 ' + G.money(p.cash));
    }

    if (state.phase === 'ftCharity') {
      var take = p.cash >= 120000;
      G.resolveFtCharity(state, take);
      return say(state, p, take ? '快车道慈善：捐 $100,000' : '不做快车道慈善', take ? '以后每回合可选 1/2/3 颗骰子' : '现金不足 $120,000，保留现金');
    }

    if (state.phase === 'end') {
      G.endTurn(state);
      return { type: 'endTurn', text: '结束回合', reason: '' };
    }

    return null;
  }

  root.CFAI = { act: act, evalDeal: evalDeal, evalSell: evalSell, tradeDecision: tradeDecision, respondTrade: respondTrade, chooseDiceCount: chooseDiceCount, diceDistribution: diceDistribution };
})(typeof window !== 'undefined' ? window : globalThis);
