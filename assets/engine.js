/* =========================================================================
 * 《富爸爸现金流》CASHFLOW 101 · 游戏引擎（纯逻辑，无 DOM）
 * 数据口径：2026-12-22 用户确认稿
 * ========================================================================= */
(function (root) {
  'use strict';

  var D = root.CF_DATA;

  /* ------------------------------ 随机数 ------------------------------ */
  function rand(state) {
    state.rng = (Math.imul(state.rng, 1664525) + 1013904223) >>> 0;
    return state.rng / 4294967296;
  }
  function shuffle(state, arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rand(state) * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  /* ------------------------------ 格式化 ------------------------------ */
  function fmt(n) { n = Math.round(n || 0); return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function money(n) { return '$' + fmt(n); }

  /* ------------------------------ 日志 -------------------------------- */
  function log(state, kind, text, detail) {
    state.log.push({ round: state.round, kind: kind || 'system', text: text, detail: detail || '' });
    if (state.log.length > 600) state.log.splice(0, state.log.length - 600);
  }

  /* 把卡面全文（名称以外）压成一条可直接写进对局记录的内容 */
  function cardSummary(card) {
    if (!card) return '';
    var p = [];
    if (card.i !== undefined && card.type === 'business') {
      // 快车道企业格
      p.push('总价 ' + money(card.cost));
      if (card.special) {
        p.push(card.note || '');
        if (card.special.kind === 'rollCF') p.push('成功概率 ' + Math.round((7 - card.special.min) / 6 * 100) + '%（掷 1 骰 ≥' + card.special.min + '）');
        else if (card.special.kind === 'ipo') p.push('成功概率 ' + Math.round((7 - card.special.min) / 6 * 100) + '%（掷 1 骰 ≥' + card.special.min + '）');
      } else {
        p.push('月现金流 +' + money(card.cf), 'ROI ' + (card.roi || '—'));
      }
      return p.join(' · ');
    }
    if (card.i !== undefined && card.type === 'dream') {
      var dd = dreamById(card.dreamId);
      return dd ? ('梦想「' + dd.name + '」 · ' + dd.desc) : '';
    }
    if (card.type === 'realEstate' || card.type === 'business') {
      p.push('总成本 ' + money(card.cost), '首期支付 ' + money(card.down), '抵押贷款 ' + money(card.mortgage || 0),
        '月现金流 ' + (card.cf >= 0 ? '+' : '-') + money(Math.abs(card.cf)));
    } else if (card.type === 'stock') {
      p.push('代码 ' + card.symbol, '今日价 ' + money(card.price),
        '股息 ' + (card.dividend ? money(card.dividend) + '/月' : '无'),
        '价格区间 ' + money(card.lo || 0) + ' – ' + money(card.hi || 0));
    } else if (card.type === 'stockSplit') {
      p.push(card.symbol + (card.ratio > 1 ? ' 拆股 1:' + card.ratio : ' 合股 1:2'));
    } else if (card.type === 'gold') {
      p.push(card.count + ' 枚金币', '总价 ' + money(card.cost));
    } else if (card.type === 'startup') {
      p.push((card.subtype === 'widget' ? 'Widget 小工具' : '软件') + '公司', '投入 ' + money(card.cost));
    } else if (card.type === 'land') {
      p.push(card.acres + ' 英亩土地', '总价 ' + money(card.cost));
    } else if (card.type === 'privateLoan') {
      p.push('借出 ' + money(card.cost), '承诺还款 ' + money(card.payout || 0));
    } else if (card.type === 'damage') {
      p.push('事件：拥有出租房产时支付 ' + money(card.cost));
    } else if (card.kind === 'buyer' || card.kind === 'damage' || card.kind === 'inflation' || card.kind === 'improve' || card.kind === 'lpSold') {
      p.push(card.desc || '');
      if (card.rule) p.push(card.rule);
      if (card.instr) p.push(card.instr);
    } else if (card.id && /^D\d+$/.test(card.id)) {
      p.push('金额 ' + money(card.cost), card.nameCn || '');
    }
    var mk = card.kind === 'buyer' || card.kind === 'damage' || card.kind === 'inflation' || card.kind === 'improve' || card.kind === 'lpSold';
    if (card.desc && !mk) p.push('“' + card.desc + '”');
    if (card.note && card.id && !/^D\d+$/.test(card.id)) p.push(card.note);
    return p.filter(function (x) { return !!x; }).join(' · ');
  }

  /* ------------------------------ 派生值 ------------------------------ */
  function totalIncome(p) { return p.salary + p.passive.interest + p.passive.dividend + p.passive.realEstate + p.passive.business; }
  function totalExpenses(p) {
    var e = p.expenses;
    return e.tax + e.home + e.education + e.car + e.creditCard + e.extra + e.other + e.child + e.bankLoan;
  }
  function monthlyCashflow(p) { return totalIncome(p) - totalExpenses(p); }
  function passiveIncome(p) { return p.passive.interest + p.passive.dividend + p.passive.realEstate + p.passive.business; }
  function isQualified(p) { return passiveIncome(p) > totalExpenses(p); }
  function ftIncome(p) {
    var s = p.ftInitial;
    for (var i = 0; i < p.ftBusinesses.length; i++) s += p.ftBusinesses[i].cf;
    return s;
  }
  function dreamById(id) { for (var i = 0; i < D.dreams.length; i++) if (D.dreams[i].id === id) return D.dreams[i]; return null; }
  function dreamPrice(state, id) {
    var d = dreamById(id);
    if (!d) return 0;
    return d.cost * (1 + (state.dreamRaise[id] || 0));
  }

  /* ------------------------------ 新游戏 ------------------------------ */
  function newPlayer(state, spec, idx) {
    var career = D.careers[state._careerOrder[idx]];
    var p = {
      id: idx,
      name: spec.name || ('玩家' + (idx + 1)),
      isBot: !!spec.isBot,
      color: ['#e4585b', '#4f9de8', '#57c785', '#e8b04a', '#b07ce8', '#3fc4c9'][idx % 6],
      career: career.name,
      salary: career.salary,
      cash: 0,
      passive: { interest: 0, dividend: 0, realEstate: 0, business: 0 },
      expenses: {
        tax: career.expenses.tax, home: career.expenses.home, education: career.expenses.education,
        car: career.expenses.car, creditCard: career.expenses.creditCard, extra: career.expenses.extra,
        other: career.expenses.other, child: 0, bankLoan: 0,
      },
      perChild: career.perChild,
      children: 0,
      debts: { home: career.debts.home, education: career.debts.education, car: career.debts.car,
        creditCard: career.debts.creditCard, extra: career.debts.extra, bankLoan: 0 },
      rates: career.rates || null,
      assets: [],
      pos: D.ratRace.length - 1,
      stage: 'rat-race',
      ftPos: D.fastTrack.length - 1,
      ftInitial: 0,
      ftBusinesses: [],
      skipTurns: 0,
      charityTurns: 0,
      charityFromTurn: -1,
      ftCharity: false,
      dream: null,
      dreamBought: false,
      out: false,
      _nextAssetId: 1,
    };
    p.cash = monthlyCashflow(p) + career.savings;
    return p;
  }

  function newGame(config) {
    config = config || {};
    var specs = (config.players || [{ name: '你', isBot: false }]).slice(0, 6);
    var seed = config.seed === undefined ? ((Date.now() >>> 0) % 1e9) : config.seed;
    var state = {
      version: 2,
      seed: seed, rng: seed >>> 0 || 1,
      players: [], cur: 0, round: 1, turnNo: 0,
      phase: 'roll', pending: null,
      decks: {}, discard: {},
      log: [], winner: null, over: false,
      dreamRaise: {}, ftTaken: {},
      _careerOrder: [],
      _aiPreparedTurn: -1,
    };
    state._careerOrder = shuffle(state, D.careers.map(function (_, i) { return i; }));
    for (var i = 0; i < specs.length; i++) state.players.push(newPlayer(state, specs[i], i));
    state.decks = {
      small: shuffle(state, D.smallDeals.map(function (c) { return c.id; })),
      big: shuffle(state, D.bigDeals.map(function (c) { return c.id; })),
      market: shuffle(state, D.market.map(function (c) { return c.id; })),
      doodad: shuffle(state, D.doodads.map(function (c) { return c.id; })),
    };
    state.discard = { small: [], big: [], market: [], doodad: [] };
    log(state, 'system', '游戏开始：' + state.players.map(function (p) { return p.name + '（' + p.career + '）'; }).join('、'));
    return state;
  }

  function cardById(state, deck, id) {
    var arr = deck === 'small' ? D.smallDeals : deck === 'big' ? D.bigDeals : deck === 'market' ? D.market : D.doodads;
    for (var i = 0; i < arr.length; i++) if (arr[i].id === id) return arr[i];
    return null;
  }
  function drawCard(state, deck) {
    if (!state.decks[deck].length) {
      state.decks[deck] = shuffle(state, state.discard[deck]);
      state.discard[deck] = [];
    }
    var id = state.decks[deck].pop();
    state.discard[deck].push(id);
    return cardById(state, deck, id);
  }

  /* ------------------------------ 回合流转 ---------------------------- */
  function beginTurn(state) {
    state.pending = null;
    state.turnNo++;
    var p = state.players[state.cur];
    if (p.out) { advance(state); return; }
    if (p.skipTurns > 0) {
      p.skipTurns--;
      log(state, 'system', p.name + ' 停赛一轮（还剩 ' + p.skipTurns + ' 轮）');
      advance(state);
      return;
    }
    state.phase = 'roll';
    log(state, 'round', '—— 第 ' + state.round + ' 轮 · ' + p.name + ' 的回合 ——');
  }

  function checkGameEnd(state) {
    if (state.over) return true;
    var alive = [];
    for (var i = 0; i < state.players.length; i++) if (!state.players[i].out) alive.push(state.players[i]);
    if (alive.length === 0) {
      state.over = true; state.winner = null; state.phase = 'over';
      log(state, 'system', '所有玩家都已出局 —— 游戏结束');
      return true;
    }
    if (alive.length === 1) {
      state.over = true; state.winner = alive[0].id; state.phase = 'over';
      log(state, 'win', '🏆 ' + alive[0].name + ' 是最后留在场上的玩家 —— 获胜！');
      return true;
    }
    return false;
  }

  function advance(state) {
    if (checkGameEnd(state)) return;
    state.cur = (state.cur + 1) % state.players.length;
    if (state.cur === 0) state.round++;
    beginTurn(state);
  }
  function endTurn(state) {
    if (state.phase !== 'end') return;
    var p = state.players[state.cur];
    if (p.charityTurns > 0 && state.turnNo > p.charityFromTurn) p.charityTurns--;
    advance(state);
  }

  /* ------------------------------ 掷骰 / 移动 ------------------------- */
  function diceChoices(state) {
    var p = state.players[state.cur];
    if (state.phase !== 'roll') return [];
    if (p.stage === 'fast-track') return p.ftCharity ? [1, 2, 3] : [2];
    return p.charityTurns > 0 ? [1, 2] : [1];
  }

  function rollDice(state, count) {
    if (state.phase !== 'roll') return null;
    var p = state.players[state.cur];
    var allowed = diceChoices(state);
    if (!count) count = allowed[allowed.length - 1];
    if (allowed.indexOf(count) < 0) return null;
    var dice = [];
    for (var i = 0; i < count; i++) dice.push(1 + Math.floor(rand(state) * 6));
    var sum = dice.reduce(function (a, b) { return a + b; }, 0);
    state.dice = dice;
    state.phase = 'moving';
    var from = p.stage === 'fast-track' ? p.ftPos : p.pos;
    var path = [];
    if (p.stage === 'fast-track') {
      for (var k = 0; k < sum; k++) {
        p.ftPos = (p.ftPos + 1) % D.fastTrack.length;
        path.push(p.ftPos);
        if (D.fastTrack[p.ftPos].type === 'cashflow_day') {
          p.cash += ftIncome(p);
          log(state, 'money', p.name + ' 经过「月现金流量日」，领取 ' + money(ftIncome(p)));
        }
      }
      log(state, 'dice', p.name + ' 掷出 ' + dice.join(' + ') + ' = ' + sum + ' → 快车道第 ' + (p.ftPos + 1) + ' 格 · ' + fastTrackLabel(p.ftPos));
      resolveFastTrackLanding(state, p);
    } else {
      for (var k2 = 0; k2 < sum; k2++) {
        p.pos = (p.pos + 1) % D.ratRace.length;
        path.push(p.pos);
        if (D.ratRace[p.pos].type === 'payday') {
          var cf = monthlyCashflow(p);
          p.cash += cf;
          log(state, 'money', p.name + ' 经过「银行结算日」：' + (cf >= 0 ? '领取 ' : '支付 ') + money(Math.abs(cf)));
          if (p.cash < 0) { doBankruptcy(state, p); break; }
        }
      }
      if (state.phase !== 'end' && state.phase !== 'over' && !p.out) {
        log(state, 'dice', p.name + ' 掷出 ' + dice.join(' + ') + ' = ' + sum + ' → 第 ' + (p.pos + 1) + ' 格 · ' + D.ratRace[p.pos].label);
        resolveRatRaceLanding(state, p);
      }
    }
    state.dice = dice;
    state.moveInfo = { pid: p.id, from: from, path: path, fast: p.stage === 'fast-track' };
    return dice;
  }

  function fastTrackLabel(i) {
    var s = D.fastTrack[i];
    if (s.type === 'business') return '企业投资 · ' + s.name + '（' + money(s.cost) + '）';
    if (s.type === 'dream') { var d = dreamById(s.dreamId); return '梦想 · ' + (d ? d.name : ''); }
    if (s.type === 'cashflow_day') return '月现金流量日';
    if (s.type === 'charity') return '慈善事业';
    if (s.type === 'taxAudit') return '税务审计';
    if (s.type === 'divorce') return '离婚';
    if (s.type === 'lawsuit') return '官司';
    return s.type;
  }

  /* ------------------------------ 落点 -------------------------------- */
  function resolveRatRaceLanding(state, p) {
    var space = D.ratRace[p.pos];
    switch (space.type) {
      case 'payday': state.phase = 'end'; break;
      case 'opportunity': state.pending = { type: 'dealChoice' }; state.phase = 'dealChoice'; break;
      case 'market': {
        var mcard = drawCard(state, 'market');
        log(state, 'card', '🃏 ' + p.name + ' 抽到「市场风云卡 · ' + mcard.name + '」', cardSummary(mcard));
        state.pending = { type: 'market', card: mcard };
        state.phase = 'market';
        break;
      }
      case 'doodad': {
        var dcard = drawCard(state, 'doodad');
        log(state, 'card', '🃏 ' + p.name + ' 抽到「额外支出卡 · ' + (dcard.nameCn || dcard.name) + '」', cardSummary(dcard));
        state.pending = { type: 'doodad', card: dcard };
        state.phase = 'doodad';
        break;
      }
      case 'charity':
        state.pending = { type: 'charity', amount: Math.round(totalIncome(p) * 0.1) };
        state.phase = 'charity';
        break;
      case 'baby':
        if (p.children < 3) {
          p.children++; p.expenses.child += p.perChild;
          log(state, 'event', p.name + ' 生了一个孩子（第 ' + p.children + ' 个），每月支出 +' + money(p.perChild));
        } else log(state, 'event', p.name + ' 已经有 3 个孩子，不再增加');
        state.phase = 'end';
        break;
      case 'downsized':
        var pay = totalExpenses(p);
        payFromCash(state, p, pay);
        p.skipTurns = 2; p.charityTurns = 0;
        log(state, 'event', p.name + ' 失业！支付总支出 ' + money(pay) + '，停赛 2 轮');
        state.phase = 'end';
        break;
      default: state.phase = 'end';
    }
  }

  function payFromCash(state, p, amount) {
    if (amount <= 0) return;
    if (p.cash < amount) {
      var need = amount - p.cash;
      var loan = Math.ceil(need / 1000) * 1000;
      p.cash += loan; p.debts.bankLoan += loan; p.expenses.bankLoan += Math.round(loan * 0.1);
      log(state, 'money', p.name + ' 向银行借入 ' + money(loan) + '（月息 10% → 每月利息 +' + money(Math.round(loan * 0.1)) + '）');
    }
    p.cash -= amount;
  }

  /* ------------------------------ 机会卡 ------------------------------ */
  function chooseDeal(state, deck) {
    if (state.phase !== 'dealChoice' || (deck !== 'small' && deck !== 'big')) return null;
    var card = drawCard(state, deck);
    var p = state.players[state.cur];
    log(state, 'card', '🃏 ' + p.name + ' 抽到「' + (deck === 'small' ? '小生意卡' : '大买卖卡') + ' · ' + card.name + '」', cardSummary(card));
    state.pending = { type: 'deal', deck: deck, card: card };
    state.phase = 'deal';
    return card;
  }

  function hasRental(p) {
    for (var i = 0; i < p.assets.length; i++) if (p.assets[i].kind === 'realEstate') return true;
    return false;
  }
  function addAsset(p, card, extra) {
    var a = { id: p._nextAssetId++, kind: card.type, name: card.name, en: card.en || '', symbol: card.symbol || '',
      cls: card.cls || '', cost: card.cost || 0, down: card.down || 0, mortgage: card.mortgage || 0, cf: card.cf || 0,
      shares: 0, price: 0, dividend: 0, units: card.units || 1, subtype: card.subtype || '', acres: card.acres || 0, count: card.count || 0 };
    if (extra) for (var k in extra) a[k] = extra[k];
    p.assets.push(a);
    return a;
  }
  function removeAsset(p, a) {
    if (a.kind === 'realEstate') p.passive.realEstate -= a.cf || 0;
    else if (a.kind === 'business' || a.kind === 'startup') p.passive.business -= a.cf || 0;
    else if (a.kind === 'stock' && a.dividend) p.passive.dividend -= a.dividend * (a.shares || 0);
    var i = p.assets.indexOf(a);
    if (i >= 0) p.assets.splice(i, 1);
  }

  function applySplit(state, card) {
    var parts = [];
    for (var i = 0; i < state.players.length; i++) {
      var p = state.players[i];
      for (var j = 0; j < p.assets.length; j++) {
        var a = p.assets[j];
        if (a.kind === 'stock' && a.symbol === card.symbol && a.shares > 0) {
          a.shares = Math.max(1, Math.floor(a.shares * card.ratio));
          parts.push(p.name + ' → ' + a.shares + ' 股');
        }
      }
    }
    log(state, 'event', '📈 ' + card.symbol + (card.ratio > 1 ? ' 拆股 1:' + card.ratio + '（持股数翻倍）' : ' 合股 1:2（持股数减半）') +
      (parts.length ? '：' + parts.join('，') : '（无人持有）'));
  }

  /* ------------------------- 机会转卖（原版可选动作） ------------------------- */
  var RESALE_RULE_FRAGMENT = 'sell to another player';

  function dealCanResell(card) {
    return !!(card && (card.type === 'realEstate' || card.type === 'business') &&
      String(card.rule || '').toLowerCase().indexOf(RESALE_RULE_FRAGMENT) >= 0);
  }

  function tradeBuyerList(state) {
    var out = [];
    if (!state || state.phase !== 'deal' || !state.pending || !state.pending.card) return out;
    for (var i = 0; i < state.players.length; i++) {
      var p = state.players[i];
      if (p.id === state.cur || p.out || p.stage === 'fast-track') continue;
      out.push(p);
    }
    return out;
  }

  function validTradePrice(price) {
    return typeof price === 'number' && isFinite(price) && Math.floor(price) === price && price >= 0 && price <= 1000000000;
  }

  function startTrade(state, buyerPid, price) {
    if (!state || state.phase !== 'deal' || !state.pending || !state.pending.card || state.pending.trade) return false;
    if (!dealCanResell(state.pending.card) || !validTradePrice(price)) return false;
    var seller = state.players[state.cur];
    var buyer = state.players[buyerPid];
    if (!seller || !buyer || buyer.id === seller.id || buyer.out || buyer.stage === 'fast-track') return false;
    if (buyer.cash < price) return false;
    state.pending.trade = {
      sellerPid: seller.id, buyerPid: buyer.id, price: price,
      proposedBy: 'seller', round: 1,
    };
    log(state, 'deal', '🤝 ' + seller.name + ' 向 ' + buyer.name + ' 报价 ' + money(price) + '，转卖「' + state.pending.card.name + '」的购买机会');
    return true;
  }

  function tradeResponderPid(state) {
    var t = state && state.pending && state.pending.trade;
    if (!t) return -1;
    return t.proposedBy === 'seller' ? t.buyerPid : t.sellerPid;
  }

  function cancelTrade(state, actorPid) {
    var t = state && state.pending && state.pending.trade;
    if (!t) return false;
    if (actorPid !== t.sellerPid && actorPid !== t.buyerPid) return false;
    var actor = state.players[actorPid];
    if (!actor) return false;
    delete state.pending.trade;
    log(state, 'deal', '↩️ ' + actor.name + ' 撤回了「' + state.pending.card.name + '」的转卖协商');
    return true;
  }

  function executeTrade(state, t) {
    return resolveDeal(state, { buy: true, buyerPid: t.buyerPid, tradePrice: t.price }) === true;
  }

  function respondTrade(state, actorPid, decision, price) {
    if (!state || state.phase !== 'deal' || !state.pending || !state.pending.card) return false;
    var t = state.pending.trade;
    if (!t || actorPid !== tradeResponderPid(state) || !dealCanResell(state.pending.card)) return false;
    var actor = state.players[actorPid], seller = state.players[t.sellerPid], buyer = state.players[t.buyerPid];
    if (!actor || !seller || !buyer || buyer.out) return false;
    if (decision === 'accept') {
      if (buyer.cash < t.price) return false;
      return executeTrade(state, t);
    }
    if (decision === 'reject') {
      delete state.pending.trade;
      log(state, 'deal', '❌ ' + actor.name + ' 拒绝了' + (t.proposedBy === 'seller' ? ' ' + seller.name + ' 的转卖报价 ' : ' ' + buyer.name + ' 的还价 ') + money(t.price));
      return true;
    }
    if (decision === 'counter') {
      if (!validTradePrice(price) || price === t.price || buyer.cash < price) return false;
      t.price = price;
      t.proposedBy = actorPid === t.buyerPid ? 'buyer' : 'seller';
      t.round = (t.round || 1) + 1;
      log(state, 'deal', '💬 ' + actor.name + (actorPid === t.buyerPid ? ' 还价 ' : ' 再报价 ') + money(price) +
        '（' + (actorPid === t.buyerPid ? '买方还价' : '卖方报价') + '，第 ' + t.round + ' 轮）');
      return true;
    }
    return false;
  }

  function resolveDeal(state, opt) {
    if (state.phase !== 'deal') return false;
    opt = opt || {};
    var p = state.players[state.cur];
    var card = state.pending.card;

    if (card.type === 'stockSplit') { applySplit(state, card); state.pending = null; state.phase = 'end'; return true; }
    if (card.type === 'damage') {
      if (hasRental(p)) { payFromCash(state, p, card.cost); log(state, 'event', p.name + '「' + card.name + '」：支付 ' + money(card.cost)); }
      else log(state, 'event', p.name + '「' + card.name + '」：没有出租房产，不受影响');
      state.pending = null; state.phase = 'end'; return true;
    }

    if (opt.buy) {
      var buyer = p;
      if (opt.buyerPid !== undefined && opt.buyerPid !== null) {
        var tb = state.players[+opt.buyerPid];
        var fee = Number(opt.tradePrice) || 0;
        if (!tb || tb.id === p.id || tb.out || !validTradePrice(fee) || tb.cash < fee) return false;
        buyer = tb;
        if (fee > 0) { buyer.cash -= fee; p.cash += fee; }
        log(state, 'deal', '🤝 ' + p.name + ' 把「' + card.name + '」的购买机会转卖给 ' + buyer.name + '，议价 ' + money(fee) + '（买方已付给卖方）');
      }
      if (card.type === 'realEstate' || card.type === 'business') {
        var down = card.down;
        if (buyer.cash < down) {
          var need = down - buyer.cash;
          var loan = Math.ceil(need / 1000) * 1000;
          buyer.cash += loan; buyer.debts.bankLoan += loan; buyer.expenses.bankLoan += Math.round(loan * 0.1);
          log(state, 'money', buyer.name + ' 为付首付向银行借入 ' + money(loan) + '（月息 10% → 每月利息 +' + money(Math.round(loan * 0.1)) + '）');
        }
        buyer.cash -= down;
        addAsset(buyer, card);
        if (card.type === 'realEstate') buyer.passive.realEstate += card.cf || 0;
        else buyer.passive.business += card.cf || 0;
        log(state, 'buy', buyer.name + ' 买下「' + card.name + '」：首付 ' + money(down) + '，月现金流 +' + money(card.cf));
      } else if (card.type === 'stock') {
        var shares = Math.max(0, Math.floor(opt.shares || 0));
        var cost = shares * card.price;
        if (shares > 0 && cost <= buyer.cash) {
          buyer.cash -= cost;
          addAsset(buyer, card, { shares: shares, price: card.price, cost: cost, dividend: card.dividend || 0 });
          if (card.dividend) buyer.passive.dividend += card.dividend * shares;
          log(state, 'buy', buyer.name + ' 买入 ' + shares + ' 股「' + card.name + '」@' + money(card.price) + '，共 ' + money(cost) +
            (card.dividend ? '，月股息 +' + money(card.dividend * shares) : ''));
        }
      } else if (card.type === 'gold') {
        if (buyer.cash < card.cost) { state.pending = null; state.phase = 'end'; return true; }
        buyer.cash -= card.cost;
        addAsset(buyer, card, { count: card.count, cost: card.cost });
        log(state, 'buy', buyer.name + ' 买下 ' + card.count + ' 枚金币，花费 ' + money(card.cost));
      } else if (card.type === 'startup' || card.type === 'land' || card.type === 'privateLoan') {
        if (buyer.cash < card.cost) { state.pending = null; state.phase = 'end'; return true; }
        buyer.cash -= card.cost;
        addAsset(buyer, card, { cost: card.cost });
        log(state, 'buy', buyer.name + ' 买下「' + card.name + '」：' + money(card.cost));
      }
      if (buyer.stage === 'rat-race' && isQualified(buyer)) log(state, 'event', buyer.name + ' 的非工资收入已超过总支出 —— 可在任意一轮开始时进入快车道');
    } else {
      log(state, 'pass', p.name + ' 放弃了这个机会');
    }
    if (card.type === 'stock') {
      var sse = stockSellEligible(state, card);
      if (sse.length) { state.pending = { type: 'stockSell', card: card }; state.phase = 'stockSell'; return true; }
    }
    state.pending = null;
    state.phase = 'end';
    return true;
  }

  /* 股票机会卡：所有人可按此价卖出（先让所有人都有机会卖，再结束） */
  function stockSellEligible(state, card) {
    var out = [];
    for (var i = 0; i < state.players.length; i++) {
      var p = state.players[i];
      if (p.out) continue;
      for (var j = 0; j < p.assets.length; j++) {
        var a = p.assets[j];
        if (a.kind === 'stock' && a.symbol === card.symbol && a.shares > 0) out.push({ pid: p.id, asset: a });
      }
    }
    return out;
  }
  function resolveStockSell(state, opt) {
    if (state.phase !== 'stockSell') return;
    var card = state.pending.card;
    var ids = (opt && opt.sellIds) || [];
    for (var i = 0; i < ids.length; i++) {
      var parts = String(ids[i]).split(':');
      var p = state.players[+parts[0]], aid = +parts[1];
      if (!p) continue;
      var a = null;
      for (var j = 0; j < p.assets.length; j++) if (p.assets[j].id === aid) a = p.assets[j];
      if (!a || a.kind !== 'stock' || a.symbol !== card.symbol) continue;
      p.cash += a.shares * card.price;
      if (a.dividend) p.passive.dividend -= a.dividend * a.shares;
      log(state, 'sell', p.name + ' 按 $' + fmt(card.price) + ' 卖出 ' + a.shares + ' 股「' + a.name + '」');
      p.assets.splice(p.assets.indexOf(a), 1);
    }
    if (opt && opt.keepOpen) { state.pending.humanChoice = true; state.phase = 'stockSell'; return; }
    state.pending = null;
    state.phase = 'end';
  }

  /* ------------------------------ 市场风云 ---------------------------- */
  function assetMatches(card, a) {
    var t = card.target;
    if (t === '2br' || t === '3br') return a.kind === 'realEstate' && a.cls === t;
    if (t === 'plex') return a.kind === 'realEstate' && (a.units === 2 || a.units === 4 || a.units === 8);
    if (t === '8plex') return a.kind === 'realEstate' && a.units === 8;
    if (t === 'apartment') return a.kind === 'realEstate' && a.cls === 'apartment';
    if (t === 'apartment12') return a.kind === 'realEstate' && a.cls === 'apartment' && (a.units || 0) >= 12;
    if (t === 'rental') return a.kind === 'realEstate';
    if (t === 'bnb' || t === 'carwash' || t === 'mall' || t === 'pizza') return a.kind === 'business' && a.cls === t;
    if (t === 'widget' || t === 'software') return a.kind === 'startup' && a.subtype === t;
    if (t === 'land10') return a.kind === 'land' && (a.acres || 0) >= 10;
    if (t === 'land20') return a.kind === 'land' && (a.acres || 0) >= 20;
    if (t === 'gold') return a.kind === 'gold';
    if (t === 'lp') return a.kind === 'business' && a.cls === 'lp';
    return false;
  }

  function marketPrice(card, a) {
    if (card.kind === 'lpSold') return (a.cost || 0) * (card.multiple || 1);
    switch (card.pricing) {
      case 'fixed': return card.value || 0;
      case 'perUnit': return (card.value || 0) * (a.units || 1);
      case 'costPlus': return (a.cost || 0) + (card.value || 0);
      case 'perCoin': return (a.count || 0) * (card.value || 0);
      default: return 0;
    }
  }

  function marketEligible(state, card) {
    var out = [];
    for (var i = 0; i < state.players.length; i++) {
      if (card.scope === 'drawer' && i !== state.cur) continue;
      var p = state.players[i];
      if (p.out) continue;
      for (var j = 0; j < p.assets.length; j++) if (assetMatches(card, p.assets[j])) out.push({ pid: p.id, asset: p.assets[j] });
    }
    return out;
  }

  function resolveMarket(state, opt) {
    if (state.phase !== 'market') return;
    opt = opt || {};
    var card = state.pending.card;

    if (card.kind === 'buyer') {
      var ids = opt.sellIds || [];
      for (var i = 0; i < ids.length; i++) {
        var parts = String(ids[i]).split(':');
        var owner = state.players[+parts[0]]; var aid = +parts[1];
        if (!owner) continue;
        var a = null;
        for (var j = 0; j < owner.assets.length; j++) if (owner.assets[j].id === aid) a = owner.assets[j];
        if (!a || !assetMatches(card, a)) continue;
        var price = marketPrice(card, a);
        if (a.kind === 'realEstate' || a.kind === 'business' || a.kind === 'startup') {
          owner.cash += price - (a.mortgage || 0);
          log(state, 'sell', owner.name + ' 卖掉「' + a.name + '」：成交 ' + money(price) + '，还清抵押 ' + money(a.mortgage || 0));
        } else {
          owner.cash += price;
          log(state, 'sell', owner.name + ' 卖掉「' + a.name + '」，得到 ' + money(price));
        }
        removeAsset(owner, a);
      }
    } else if (card.kind === 'damage') {
      for (var i2 = 0; i2 < state.players.length; i2++) {
        var q = state.players[i2]; if (q.out) continue;
        var hit = false;
        for (var j2 = 0; j2 < q.assets.length; j2++) if (assetMatches(card, q.assets[j2])) { hit = true; break; }
        if (hit) { payFromCash(state, q, card.value); log(state, 'event', q.name + '「' + card.name + '」：支付 ' + money(card.value)); }
      }
    } else if (card.kind === 'inflation') {
      for (var i3 = 0; i3 < state.players.length; i3++) {
        var q3 = state.players[i3];
        for (var j3 = q3.assets.length - 1; j3 >= 0; j3--) if (assetMatches(card, q3.assets[j3])) {
          log(state, 'event', q3.name + ' 的「' + q3.assets[j3].name + '」被银行收回（通货膨胀）');
          removeAsset(q3, q3.assets[j3]);
        }
      }
    } else if (card.kind === 'improve') {
      for (var i4 = 0; i4 < state.players.length; i4++) {
        var q4 = state.players[i4];
        for (var j4 = 0; j4 < q4.assets.length; j4++) {
          var a4 = q4.assets[j4];
          if (a4.kind === 'startup') { a4.cf += card.value; q4.passive.business += card.value; }
        }
      }
      log(state, 'event', '小企业业绩提升：所有「兼职公司」月现金流 +' + money(card.value));
    } else if (card.kind === 'lpSold') {
      for (var i5 = 0; i5 < state.players.length; i5++) {
        var q5 = state.players[i5];
        for (var j5 = q5.assets.length - 1; j5 >= 0; j5--) {
          var a5 = q5.assets[j5];
          if (a5.kind === 'business' && a5.cls === 'lp') {
            q5.cash += (a5.cost || 0) * (card.multiple || 1);
            log(state, 'sell', q5.name + ' 的有限合伙被收购：' + money((a5.cost || 0) * (card.multiple || 1)));
            removeAsset(q5, a5);
          }
        }
      }
    }
    if (opt.keepOpen) { state.pending.humanChoice = true; state.phase = 'market'; return; }
    state.pending = null;
    state.phase = 'end';
  }

  /* ------------------------------ 慈善 / 额外支出 -------------------- */
  function resolveCharity(state, accept) {
    if (state.phase !== 'charity') return;
    var p = state.players[state.cur];
    if (accept) {
      var amt = Math.round(totalIncome(p) * 0.1);
      p.cash -= amt; p.charityTurns = 3; p.charityFromTurn = state.turnNo;
      log(state, 'event', p.name + ' 捐款 ' + money(amt) + '（总收入的 10%），接下来 3 轮可掷 2 粒骰子');
    }
    state.pending = null; state.phase = 'end';
  }
  function resolveDoodad(state, opt) {
    if (state.phase !== 'doodad') return;
    var p = state.players[state.cur]; var card = state.pending.card;
    opt = opt || {};
    if (card.id === 'D41' && opt.credit) {
      p.debts.creditCard += 4000; p.expenses.creditCard += 120;
      log(state, 'event', p.name + ' 额外支出「' + (card.nameCn || card.name) + '」：刷信用卡 $4,000（信用卡负债 +$4,000，月供 +$120）');
    } else if (card.id === 'D42' && opt.finance) {
      p.cash -= 1000; p.debts.extra += 17000; p.expenses.extra += 340;
      log(state, 'event', p.name + ' 额外支出「' + (card.nameCn || card.name) + '」：首付 $1,000 + 游艇贷款 $17,000（月供 +$340）');
    } else {
      payFromCash(state, p, card.cost);
      log(state, 'event', p.name + ' 额外支出「' + (card.nameCn || card.name) + '」：' + money(card.cost));
    }
    state.pending = null; state.phase = 'end';
  }

  /* ------------------------------ 银行 -------------------------------- */
  function takeLoan(state, amount) {
    var p = state.players[state.cur];
    if (p.stage === 'fast-track') return false;
    amount = Math.floor(amount / 1000) * 1000;
    if (amount <= 0) return false;
    p.cash += amount; p.debts.bankLoan += amount; p.expenses.bankLoan += Math.round(amount * 0.1);
    log(state, 'money', p.name + ' 向银行借入 ' + money(amount) + '：每月利息 +' + money(Math.round(amount * 0.1)));
    return true;
  }
  function repayLoan(state, amount) {
    var p = state.players[state.cur];
    amount = Math.floor(amount / 1000) * 1000;
    if (amount <= 0 || amount > p.debts.bankLoan || p.cash < amount) return false;
    p.cash -= amount; p.debts.bankLoan -= amount; p.expenses.bankLoan -= Math.round(amount * 0.1);
    log(state, 'money', p.name + ' 偿还银行贷款 ' + money(amount));
    return true;
  }
  var NONBANK = { home: 'home', education: 'education', car: 'car', creditCard: 'creditCard', extra: 'extra' };
  function repayDebt(state, key) {
    var p = state.players[state.cur];
    if (!NONBANK[key]) return false;
    var debt = p.debts[key];
    if (!debt || p.cash < debt) return false;
    p.cash -= debt; p.debts[key] = 0; p.expenses[key] = 0;
    log(state, 'money', p.name + ' 一次性还清「' + ({ home: '住房抵押贷款', education: '教育贷款', car: '购车贷款', creditCard: '信用卡', extra: '额外负债' })[key] + '」' + money(debt));
    return true;
  }

  /* ------------------------------ 破产 -------------------------------- */
  function doBankruptcy(state, p) {
    log(state, 'event', '💥 ' + p.name + ' 现金不足支付到期款项 —— 破产！');
    var proceeds = 0;
    for (var i = 0; i < p.assets.length; i++) proceeds += Math.round((p.assets[i].down || p.assets[i].cost || 0) / 2);
    p.assets = [];
    p.passive = { interest: 0, dividend: 0, realEstate: 0, business: 0 };
    p.cash += proceeds;
    log(state, 'money', '以首期付款的一半出售全部资产，得到 ' + money(proceeds));
    p.skipTurns = 3; p.charityTurns = 0;
    if (p.cash < 0) p.cash = 0;
    if (!isQualified(p) && monthlyCashflow(p) < 0) {
      ['car', 'creditCard', 'extra'].forEach(function (k) { p.debts[k] = Math.round(p.debts[k] / 2); p.expenses[k] = Math.round(p.expenses[k] / 2); });
      log(state, 'event', '购车贷款、信用卡、额外负债及其支出减半');
    }
    if (monthlyCashflow(p) < 0) { p.out = true; log(state, 'event', p.name + ' 月现金流仍为负 → 出局'); }
    else log(state, 'event', p.name + ' 停赛 3 轮');
    state.phase = 'end';
    checkGameEnd(state);
  }

  /* ------------------------------ 快车道 ------------------------------ */
  function enterFastTrack(state) {
    var p = state.players[state.cur];
    if (state.phase !== 'roll' || p.stage !== 'rat-race' || !isQualified(p)) return false;
    p.stage = 'fast-track';
    p.ftInitial = Math.round(passiveIncome(p) / 1000) * 1000 * 100;
    p.ftBusinesses = [];
    p.ftPos = D.fastTrack.length - 1;
    p.ftCharity = false; p.skipTurns = 0;
    p.cash += p.ftInitial;
    log(state, 'event', '🎉 ' + p.name + ' 非工资收入 ' + money(passiveIncome(p)) + ' > 总支出 ' + money(totalExpenses(p)) +
      ' —— 进入快车道！初始「现金流量日」收入 = ' + money(p.ftInitial) + '（非工资收入按千元四舍五入 × 100）');
    return true;
  }

  function resolveFastTrackLanding(state, p) {
    var s = D.fastTrack[p.ftPos];
    switch (s.type) {
      case 'cashflow_day': state.phase = 'end'; break;
      case 'business':
        if (state.ftTaken[p.ftPos] !== undefined) {
          log(state, 'event', '「' + s.name + '」已被 ' + state.players[state.ftTaken[p.ftPos]].name + ' 买走，此格无机会');
          state.phase = 'end'; break;
        }
        log(state, 'card', '🏭 ' + p.name + ' 来到「' + s.name + '」', cardSummary(s));
        state.pending = { type: 'ftBusiness', space: s, idx: p.ftPos }; state.phase = 'ftBusiness'; break;
      case 'dream': {
        var owner = null;
        for (var k = 0; k < state.players.length; k++) if (state.players[k].dream === s.dreamId) owner = state.players[k];
        if (owner && owner.id !== p.id) {
          state.dreamRaise[s.dreamId] = (state.dreamRaise[s.dreamId] || 0) + 1;
          log(state, 'event', p.name + ' 踩到 ' + owner.name + ' 的梦想 → 其梦想价格 +$150,000，现在 ' + money(dreamPrice(state, s.dreamId)));
          state.phase = 'end';
        } else if (owner && owner.id === p.id) {
          var sd = dreamById(s.dreamId);
          log(state, 'card', '✦ ' + p.name + ' 踩到自己的梦想「' + (sd ? sd.name : '') + '」', sd ? (sd.desc + ' · 需要 ' + money(dreamPrice(state, s.dreamId))) : '');
          state.pending = { type: 'ftDream', dreamId: s.dreamId, price: dreamPrice(state, s.dreamId) };
          state.phase = 'ftDream';
        } else state.phase = 'end';
        break;
      }
      case 'charity': state.pending = { type: 'ftCharity' }; state.phase = 'ftCharity'; break;
      case 'taxAudit': p.cash = Math.floor(p.cash / 2); log(state, 'event', p.name + ' 税务审计：支付一半现金'); state.phase = 'end'; break;
      case 'lawsuit': p.cash = Math.floor(p.cash / 2); log(state, 'event', p.name + ' 官司：支付一半现金'); state.phase = 'end'; break;
      case 'divorce': p.cash = 0; log(state, 'event', p.name + ' 离婚：失去全部现金'); state.phase = 'end'; break;
      default: state.phase = 'end';
    }
  }

  function resolveFtBusiness(state, buy) {
    if (state.phase !== 'ftBusiness') return;
    var p = state.players[state.cur]; var s = state.pending.space; var idx = state.pending.idx;
    if (buy) {
      if (p.cash < s.cost) { state.pending = null; state.phase = 'end'; return; }
      p.cash -= s.cost;
      if (s.special) {
        var die = 1 + Math.floor(rand(state) * 6);
        var ok = die >= s.special.min;
        log(state, 'dice', p.name + ' 投资「' + s.name + '」$' + fmt(s.cost) + '，掷出 ' + die + (ok ? ' → 成功！' : ' → 失败'));
        if (ok) {
          if (s.special.kind === 'rollCF') { p.ftBusinesses.push({ name: s.name, cost: s.cost, cf: s.special.cf }); state.ftTaken[idx] = p.id; log(state, 'event', '  月现金流 +' + money(s.special.cf)); }
          else if (s.special.kind === 'ipo') { p.cash += s.special.cash; state.ftTaken[idx] = p.id; log(state, 'event', '  从银行领取 ' + money(s.special.cash)); }
          checkWin(state, p);
        }
      } else {
        p.ftBusinesses.push({ name: s.name, cost: s.cost, cf: s.cf });
        state.ftTaken[idx] = p.id;
        log(state, 'buy', p.name + ' 买下快车道企业「' + s.name + '」：' + money(s.cost) + '，月现金流 +' + money(s.cf));
        checkWin(state, p);
      }
    }
    state.pending = null;
    state.phase = state.over ? 'over' : 'end';
  }

  function resolveFtDream(state, buy) {
    if (state.phase !== 'ftDream') return;
    var p = state.players[state.cur];
    if (buy && p.cash >= state.pending.price) {
      p.cash -= state.pending.price; p.dreamBought = true;
      log(state, 'win', '🏆 ' + p.name + ' 买下了自己的梦想！');
      state.winner = p.id; state.over = true; state.phase = 'over'; state.pending = null; return;
    }
    state.pending = null; state.phase = 'end';
  }

  function resolveFtCharity(state, accept) {
    if (state.phase !== 'ftCharity') return;
    var p = state.players[state.cur];
    if (accept) { p.cash -= 100000; p.ftCharity = true; log(state, 'event', p.name + ' 捐 $100,000 → 之后每回合可选 1 / 2 / 3 颗骰子'); }
    state.pending = null; state.phase = 'end';
  }

  function checkWin(state, p) {
    if (p.stage !== 'fast-track') return false;
    if (p.dreamBought) { state.winner = p.id; state.over = true; state.phase = 'over'; return true; }
    if (ftIncome(p) - p.ftInitial >= 50000) {
      state.winner = p.id; state.over = true; state.phase = 'over';
      log(state, 'win', '🏆 ' + p.name + ' 的「现金流量日」收入达到 ' + money(ftIncome(p)) + '（比初始多 ' + money(ftIncome(p) - p.ftInitial) + '）—— 获胜！');
      return true;
    }
    return false;
  }

  /* ------------------------------ 导出 -------------------------------- */
  var API = {
    newGame: newGame, beginTurn: beginTurn, endTurn: endTurn, advance: advance,
    rollDice: rollDice, diceChoices: diceChoices,
    chooseDeal: chooseDeal, resolveDeal: resolveDeal,
    dealCanResell: dealCanResell, tradeBuyerList: tradeBuyerList, startTrade: startTrade,
    respondTrade: respondTrade, cancelTrade: cancelTrade, tradeResponderPid: tradeResponderPid,
    marketEligible: marketEligible, marketPrice: marketPrice, resolveMarket: resolveMarket,
    resolveCharity: resolveCharity, resolveDoodad: resolveDoodad,
    stockSellEligible: stockSellEligible, resolveStockSell: resolveStockSell,
    takeLoan: takeLoan, repayLoan: repayLoan, repayDebt: repayDebt,
    enterFastTrack: enterFastTrack, resolveFtBusiness: resolveFtBusiness, resolveFtDream: resolveFtDream,
    resolveFtCharity: resolveFtCharity, fastTrackLabel: fastTrackLabel, dreamPrice: dreamPrice, dreamById: dreamById,
    totalIncome: totalIncome, totalExpenses: totalExpenses, monthlyCashflow: monthlyCashflow,
    passiveIncome: passiveIncome, isQualified: isQualified, ftIncome: ftIncome,
    log: log, fmt: fmt, money: money,
  };
  root.CFGame = API;
  if (typeof module !== 'undefined' && module && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : globalThis);
