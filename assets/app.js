/* =========================================================================
 * 《富爸爸现金流》CASHFLOW 101 · 界面层
 * 全新实现：双环棋盘（13×13 外环 48 格 + 7×7 内环 24 格）、逐格动画、AI 决策播报
 * ========================================================================= */
(function () {
  'use strict';
  var D = window.CF_DATA, G = window.CFGame, AI = window.CFAI;
  var app = document.getElementById('app');

  var SAVE_KEY = 'cashflow101-fresh-v1';
  var SPEED_KEY = 'cashflow101-speed';

  var state = null;            // 引擎 state
  var setupPlayers = [{ name: '你', isBot: false }];
  var dreamQueue = [];         // 等待选梦想的人类玩家 id
  var ui = {
    busy: false,
    anim: null,                // { pid, path, idx, fast }
    diceFaces: null,
    speed: 1,                  // 1 正常；2 快；0.5 慢（乘在时长上）
    modal: null,               // { kind: 'rules' | 'statement' | 'loan' | 'repay' | ... }
    statementPid: 0,
    logOnlyAI: false,
    toast: null,
    aiBanner: null,
    aiPaused: false,        // AI 抽卡后停住，等人类看完点击继续
  };

  try { var qsp = new URLSearchParams(location.search).get('speed'); if (qsp) ui.speed = +qsp; else { var sp = localStorage.getItem(SPEED_KEY); if (sp) ui.speed = +sp; } } catch (e) {}

  function wait(ms) { return new Promise(function (r) { setTimeout(r, Math.max(20, Math.round(ms / ui.speed))); }); }
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function cur() { return state.players[state.cur]; }
  function isHumanTurn() { return state && !state.over && !cur().isBot; }
  function money(n) { return G.money(n); }

  /* ----------------------------- 存档 ----------------------------- */
  function save() {
    if (!state) return;
    try { localStorage.setItem(SAVE_KEY, JSON.stringify({ state: state, setupPlayers: setupPlayers, dreamQueue: dreamQueue })); } catch (e) {}
  }
  function readSave() {
    try { var raw = localStorage.getItem(SAVE_KEY); if (!raw) return null; var x = JSON.parse(raw); return (x && x.state) ? x : null; } catch (e) { return null; }
  }
  function clearSave() { try { localStorage.removeItem(SAVE_KEY); } catch (e) {} }

  /* ----------------------------- 数据小工具 ----------------------------- */
  var RAT_ICON = { opportunity: '💼', market: '📈', doodad: '💸', payday: '💰', charity: '❤', baby: '👶', downsized: '🚫' };
  var RAT_CLASS = { opportunity: 'rt-opp', market: 'rt-mkt', doodad: 'rt-doo', payday: 'rt-pay', charity: 'rt-char', baby: 'rt-baby', downsized: 'rt-down' };
  var FT_CLASS = { dream: 'ft-dream', business: 'ft-biz', cashflow_day: 'ft-cash', charity: 'ft-char', taxAudit: 'ft-risk', divorce: 'ft-risk', lawsuit: 'ft-risk' };

  function shortBiz(name) {
    return name
      .replace('家庭餐厅连锁店', '家庭餐厅')
      .replace('汉堡包特许经营店', '汉堡加盟')
      .replace('快餐店（三家）', '快餐×3')
      .replace('冷暖气服务公司', '冷暖服务')
      .replace('汽车配件制造公司', '汽配制造')
      .replace('购买一座金矿', '金矿')
      .replace('鸡肉专卖店（2家）', '鸡肉×2')
      .replace('美容院（三家）', '美容×3')
      .replace('汽车修理店', '汽修店')
      .replace('俄罗斯石油贸易', '俄石油')
      .replace('T恤衫商店（5家分店）', 'T恤×5')
      .replace('软件公司股票', '软件IPO')
      .replace('60个单元的公寓楼房', '60户公寓')
      .replace('比萨饼专卖店（2家分店）', '比萨×2')
      .replace('200个货位的小型仓库', '迷你仓')
      .replace('生物科技公司股票', '生物IPO')
      .replace('干洗店（2间）', '干洗×2')
      .replace('炊具经销公司', '炊具公司');
  }
  function dreamName(id) { var d = G.dreamById(id); return d ? d.name : ''; }

  /* ----------------------------- 棋盘坐标 ----------------------------- */
  function outerCoord(i) {
    if (i < 13) return [1, i + 1];
    if (i < 25) return [i - 12, 13];
    if (i < 37) return [13, 37 - i];
    return [49 - i, 1];
  }
  function innerCoord(i) {
    if (i < 7) return [4, i + 4];
    if (i < 13) return [i - 2, 10];
    if (i < 19) return [10, 22 - i];
    return [28 - i, 4];
  }
  function tokenPos(p) {
    if (ui.anim && ui.anim.pid === p.id) {
      var k = Math.min(ui.anim.idx, ui.anim.path.length - 1);
      return ui.anim.path[k];
    }
    return p.stage === 'fast-track' ? p.ftPos : p.pos;
  }
  function tokensAt(pos, fast) {
    var s = '';
    for (var i = 0; i < state.players.length; i++) {
      var p = state.players[i];
      if (p.out) continue;
      if ((p.stage === 'fast-track') !== fast) continue;
      if (tokenPos(p) === pos) {
        s += '<span class="token" style="--tc:' + p.color + '" title="' + esc(p.name) + '">' + esc(p.name.slice(0, 1)) + '</span>';
      }
    }
    return s;
  }

  function boardHTML() {
    var cells = [];
    for (var i = 0; i < 48; i++) {
      var s = D.fastTrack[i], c = outerCoord(i), t = s.type;
      var label = t === 'dream' ? '梦想' : t === 'business' ? shortBiz(s.name) : t === 'cashflow_day' ? '现金日' : t === 'charity' ? '慈善' : t === 'taxAudit' ? '审计' : t === 'divorce' ? '离婚' : t === 'lawsuit' ? '官司' : '';
      var icon = t === 'dream' ? '✦' : t === 'business' ? '▣' : t === 'cashflow_day' ? '◈' : t === 'charity' ? '♥' : (t === 'taxAudit' || t === 'divorce' || t === 'lawsuit') ? '⚠' : '';
      var tip = fastTip(s);
      var taken = t === 'business' && state.ftTaken[i] !== undefined ? ' taken' : '';
      cells.push('<div class="cell ftcell ' + FT_CLASS[t] + taken + '" data-ft="' + i + '" style="grid-row:' + c[0] + ';grid-column:' + c[1] + '" title="' + esc(tip) + '">' +
        '<span class="cell-num">' + (i + 1) + '</span><span class="cell-ico">' + icon + '</span><span class="cell-label">' + esc(label) + '</span>' +
        '<span class="toks">' + tokensAt(i, true) + '</span></div>');
    }
    for (var j = 0; j < 24; j++) {
      var rs = D.ratRace[j], cc = innerCoord(j);
      cells.push('<div class="cell ratcell ' + RAT_CLASS[rs.type] + '" data-rat="' + j + '" style="grid-row:' + cc[0] + ';grid-column:' + cc[1] + '" title="' + esc(ratTip(rs)) + '">' +
        '<span class="cell-num">' + (j + 1) + '</span><span class="cell-ico">' + RAT_ICON[rs.type] + '</span><span class="cell-label">' + esc(rs.label) + '</span>' +
        '<span class="toks">' + tokensAt(j, false) + '</span></div>');
    }
    cells.push('<div class="board-center" style="grid-row:5 / span 5;grid-column:5 / span 5">' + centerHTML() + '</div>');
    return '<div class="board" role="grid" aria-label="CASHFLOW 101 棋盘：外圈快车道 48 格，内圈老鼠赛跑 24 格">' + cells.join('') + '</div>';
  }

  function fastTip(s) {
    if (s.type === 'business') return s.name + ' · ' + money(s.cost) + ' · ' + (s.special ? s.note : '月现金流 +' + money(s.cf));
    if (s.type === 'dream') return '梦想 · ' + dreamName(s.dreamId) + ' · ' + money(G.dreamPrice(state, s.dreamId));
    if (s.type === 'cashflow_day') return '月现金流量日：停在或经过，领取「现金流量日」收入';
    if (s.type === 'charity') return '快车道慈善：捐 $100,000 → 之后可选 1/2/3 粒骰子';
    if (s.type === 'taxAudit') return '税务审计：交出一半现金';
    if (s.type === 'divorce') return '离婚：失去全部现金';
    if (s.type === 'lawsuit') return '官司：交出一半现金';
    return '';
  }
  function ratTip(s) {
    var m = { opportunity: '机会：二选一抽「小生意」或「大买卖」', market: '市场风云：抽一张，所有玩家可按价出售', doodad: '额外支出：强制支付', payday: '银行结算日：停在或经过领月现金流', charity: '慈善：捐总收入的 10% → 3 轮双骰', baby: '孩子：+1（最多 3 个）', downsized: '失业：付总支出，停 2 轮' };
    return m[s.type] || s.label;
  }

  /* ----------------------------- 中央面板 ----------------------------- */
  function diceHTML() {
    var faces = ui.diceFaces || state.dice;
    if (!faces) return '<div class="dice-empty">🎲</div>';
    return '<div class="dice">' + faces.map(function (x) { return '<span class="die">' + x + '</span>'; }).join('') + '</div>';
  }

  function centerHTML() {
    if (state.over) {
      var w = state.winner === null ? null : state.players[state.winner];
      return '<div class="center-kicker">GAME OVER</div><div class="center-big">' + (w ? '🏆 ' + esc(w.name) + ' 获胜' : '全员出局') + '</div>' +
        '<button class="btn primary" data-act="restart">再来一局</button>';
    }
    var p = state.players[state.cur];
    var h = '<div class="center-kicker">' + (p.stage === 'fast-track' ? 'FAST TRACK · 快车道' : 'RAT RACE · 老鼠赛跑') + '</div>';
    h += '<div class="center-name" style="color:' + p.color + '">' + esc(p.name) + '<span class="center-sub">' + esc(p.career) + ' · ' + (p.isBot ? '机器人' : '你的回合') + '</span></div>';
    h += '<div class="center-cash"><small>现金</small>' + money(p.cash) + '</div>';
    h += '<div class="center-stats"><span>月现金流 <b>' + (G.monthlyCashflow(p) >= 0 ? '+' : '') + money(G.monthlyCashflow(p)) + '</b></span>' +
      '<span>非工资 <b>' + money(G.passiveIncome(p)) + '</b></span><span>总支出 <b>' + money(G.totalExpenses(p)) + '</b></span></div>';
    if (p.stage === 'fast-track') {
      h += '<div class="center-ft">现金流量日 <b>' + money(G.ftIncome(p)) + '</b> <span class="dim">目标 ' + money(p.ftInitial + 50000) + '</span></div>';
    }
    h += '<div class="center-dice">' + diceHTML() + '</div>';
    if (ui.busy) {
      h += '<div class="center-wait"><span class="dots"><i></i><i></i><i></i></span>' + (p.isBot ? '机器人正在行动…' : '正在处理…') + '</div>';
      return h;
    }
    if (p.isBot) { h += '<div class="center-wait">' + (state.pending && state.pending.humanChoice ? '⏳ 已暂停 —— 等待你决定是否卖出' : (ui.aiPaused ? '⏸ 卡片已停住，看完后点底部「看完了，继续」' : '<span class="dots"><i></i><i></i><i></i></span>机器人正在思考…')) + '</div>'; return h; }
    if (state.phase === 'roll') {
      if (p.stage === 'rat-race' && G.isQualified(p)) h += '<button class="btn gold enter" data-act="enterFastTrack">🚀 进入快车道</button>';
      var opts = G.diceChoices(state);
      h += '<div class="rollrow">' + opts.map(function (n) {
        return '<button class="btn primary rollbtn" data-act="roll" data-n="' + n + '">🎲 掷 ' + n + ' 粒骰子</button>';
      }).join('') + '</div>';
      h += '<div class="center-actions">' + (p.stage === 'rat-race' ? '<button class="btn tiny" data-act="openLoan">🏦 贷款</button>' : '') + '<button class="btn tiny" data-act="openRepay">💳 还款</button></div>';
      if (p.stage === 'rat-race' && !G.isQualified(p)) h += '<div class="center-hint">非工资收入需 > 总支出，才能出圈</div>';
      return h;
    }
    if (state.phase === 'end') {
      h += '<button class="btn primary" data-act="endTurn">结束回合 →</button>';
      h += '<div class="center-actions">' + (p.stage === 'rat-race' ? '<button class="btn tiny" data-act="openLoan">🏦 贷款</button>' : '') + '<button class="btn tiny" data-act="openRepay">💳 还款</button></div>';
      return h;
    }
    h += '<div class="center-hint">请处理弹窗中的事项…</div>';
    return h;
  }

  /* ----------------------------- 玩家卡片 ----------------------------- */
  function playerCard(p, idx) {
    var tc = p.stage === 'fast-track';
    var cf = tc ? G.ftIncome(p) : G.monthlyCashflow(p);
    var q = G.isQualified(p);
    return '<div class="pcard' + (idx === state.cur ? ' active' : '') + (p.out ? ' out' : '') + '" data-act="openStatement" data-pid="' + p.id + '" role="button" tabindex="0">' +
      '<div class="pcard-top"><span class="dot" style="background:' + p.color + '"></span><b>' + esc(p.name) + '</b>' +
      '<span class="tag">' + (p.isBot ? '🤖 机器人' : '🧑 人类') + '</span>' + (idx === state.cur ? '<span class="tag cur">当前</span>' : '') +
      '<span class="pcareer">' + esc(p.career) + '</span></div>' +
      '<div class="pnums"><span>现金 <b>' + money(p.cash) + '</b></span><span>月现金流 <b class="' + (cf < 0 ? 'neg' : 'pos') + '">' + (cf >= 0 ? '+' : '') + money(cf) + '</b></span>' +
      '<span>非工资 <b>' + money(G.passiveIncome(p)) + '</b></span><span>总支出 <b>' + money(G.totalExpenses(p)) + '</b></span></div>' +
      (tc ? '<div class="pft">快车道 · 初始 ' + money(p.ftInitial) + ' → 现在 ' + money(G.ftIncome(p)) + '</div>' :
        '<div class="pqual ' + (q ? 'yes' : '') + '">' + (q ? '✔ 已达标，可进入快车道' : '非工资收入 ' + money(G.passiveIncome(p)) + ' / 总支出 ' + money(G.totalExpenses(p))) + '</div>') +
      (p.skipTurns > 0 ? '<div class="pflag">停赛 ' + p.skipTurns + ' 轮</div>' : '') +
      (p.charityTurns > 0 ? '<div class="pflag">慈善 ' + p.charityTurns + ' 轮</div>' : '') +
      (p.ftCharity ? '<div class="pflag">快车道慈善</div>' : '') +
      (p.children ? '<div class="pflag">孩子 ×' + p.children + '</div>' : '') +
      (p.dream ? '<div class="pdream">梦想：' + esc(dreamName(p.dream)) + '</div>' : '') +
      '</div>';
  }

  /* ----------------------------- 日志 ----------------------------- */
  function logHTML() {
    var arr = state.log.slice(-200);
    if (ui.logOnlyAI) arr = arr.filter(function (l) { return l.kind === 'ai' || l.kind === 'win'; });
    var h = '';
    for (var i = 0; i < arr.length; i++) {
      var l = arr[i];
      if (l.kind === 'round') h += '<div class="log-round">' + esc(l.text) + '</div>';
      else if (l.kind === 'ai') h += '<div class="log-item log-ai"><div class="log-text">' + esc(l.text) + '</div>' + (l.detail ? '<div class="log-detail">' + esc(l.detail) + '</div>' : '') + '</div>';
      else if (l.kind === 'card') h += '<div class="log-item log-card"><div class="log-text">' + esc(l.text) + '</div>' + (l.detail ? '<div class="log-detail">' + esc(l.detail) + '</div>' : '') + '</div>';
      else h += '<div class="log-item log-' + l.kind + '">' + esc(l.text) + '</div>';
    }
    return h || '<div class="log-empty">暂无记录</div>';
  }

  /* ----------------------------- 弹窗：规则 ----------------------------- */
  function rulesHTML() {
    return '<div class="overlay"><div class="modal rulesmodal" role="dialog" aria-modal="true">' +
      '<div class="modal-kicker">RULEBOOK · 规则速查</div><h2>《富爸爸现金流》规则</h2>' +
      '<div class="rulecols">' +
      '<section><h3>目标</h3><ul>' +
      '<li><b>老鼠赛跑（内圈 24 格）</b>：买正向现金流资产，让<b>非工资收入 &gt; 总支出</b>，即可在任意回合开始时进入快车道。</li>' +
      '<li><b>快车道（外圈 48 格）</b>：先买下自己的「梦想」，或让「现金流量日」收入比初始多 <b>$50,000</b> 即获胜。</li>' +
      '<li>初始「现金流量日」收入 = 非工资收入按千元四舍五入后 × 100。</li></ul>' +
      '<h3>老鼠赛跑的格子</h3><ul>' +
      '<li><b>银行结算日</b>：停在或经过领月现金流（负则付）。必须主动要，忘领作废。</li>' +
      '<li><b>机会</b>：二选一抽「小生意」或「大买卖」。小生意 ≤ $5,000，大买卖 $6,000 起。</li>' +
      '<li><b>市场风云</b>：所有持有卡上资产的玩家都可按价出售。</li>' +
      '<li><b>额外支出</b>：强制支付。 <b>慈善</b>：捐总收入 10% → 3 轮可掷 2 粒骰子。</li>' +
      '<li><b>孩子</b>：最多 3 个，每个孩子支出加入总支出。 <b>失业</b>：付总支出，停 2 轮（慈善失效）。</li></ul>' +
      '<h3>贷款与破产</h3><ul>' +
      '<li><b>银行贷款</b>：$1,000 为单位，月息 10%（每 $1,000 → 月息 $100）。</li>' +
      '<li><b>还债</b>：除银行贷款外必须一次还清；税、其他支出、孩子支出不能还。银行贷款可 $1,000 分次还。</li>' +
      '<li><b>破产</b>：银行结算日月现金流为负且付不出 → 资产按首付一半卖回银行 → 停 3 轮 → 卖光仍负：车贷/信用卡/额外负债减半 → 仍负出局。</li></ul>' +
      '<h3>快车道</h3><ul>' +
      '<li>掷 2 粒骰子；不再抽机会/市场/额外支出卡；不能向银行借款。</li>' +
      '<li><b>现金流量日</b>：停或经过领收入。 <b>企业投资（绿格）</b>：付全款买下，月现金流增加。</li>' +
      '<li><b>梦想（粉格）</b>：踩到别人的梦想 → 其价格 +$150,000（每次）。</li>' +
      '<li><b>慈善</b>：捐 $100,000 → 之后每回合可选 1/2/3 粒骰子。 <b>税务审计 / 官司</b>：交一半现金；<b>离婚</b>：失去全部现金。</li></ul>' +
      '</section></div>' +
      '<div class="modalfoot"><button class="btn primary" data-act="closeModal">知道了</button></div>' +
      '</div></div>';
  }

  /* ----------------------------- 弹窗：记录卡 ----------------------------- */
  function statementHTML(pid) {
    var p = state.players[pid] || cur();
    var inc = G.totalIncome(p), exp = G.totalExpenses(p), cf = G.monthlyCashflow(p);
    function row(name, v) { return '<div class="srow"><span>' + name + '</span><b>' + (v >= 0 ? money(v) : '-' + money(-v)) + '</b></div>'; }
    var assetRows = p.assets.map(function (a) {
      if (a.kind === 'stock') return '<div class="srow"><span>' + esc(a.name) + ' · ' + a.shares + ' 股 @' + money(a.price) + '</span><b>' + money(a.cost) + '</b></div>';
      if (a.kind === 'gold') return '<div class="srow"><span>' + esc(a.name) + ' · ' + a.count + ' 枚</span><b>' + money(a.cost) + '</b></div>';
      return '<div class="srow"><span>' + esc(a.name) + (a.units > 1 ? ' ×' + a.units : '') + '</span><b>' + money(a.cost) + '</b></div>';
    }).join('') || '<div class="srow dim">（无资产）</div>';
    var debtRows = [['home', '住房抵押贷款'], ['education', '教育贷款'], ['car', '购车贷款'], ['creditCard', '信用卡'], ['extra', '额外负债'], ['bankLoan', '银行贷款']].map(function (d) {
      return p.debts[d[0]] ? '<div class="srow"><span>' + d[1] + '</span><b>' + money(p.debts[d[0]]) + '</b></div>' : '';
    }).join('') || '<div class="srow dim">（无负债）</div>';

    return '<div class="overlay"><div class="modal stmtmodal" role="dialog" aria-modal="true">' +
      '<div class="modal-kicker">GAME CARD · 玩家记录卡</div>' +
      '<div class="stmt-tabs">' + state.players.map(function (q) {
        return '<button class="stab' + (q.id === p.id ? ' on' : '') + '" data-act="openStatement" data-pid="' + q.id + '">' + esc(q.name) + '</button>';
      }).join('') + '</div>' +
      '<h2>' + esc(p.name) + ' · ' + esc(p.career) + '</h2>' +
      '<div class="stmtgrid">' +
        '<section><h3>损益表 · 收入</h3>' +
          row('工资', p.salary) + row('利息', p.passive.interest) + row('股利', p.passive.dividend) + row('房地产', p.passive.realEstate) + row('企业', p.passive.business) +
          row('非工资收入', G.passiveIncome(p)) + row('总收入', inc) +
          '<h3>损益表 · 支出</h3>' + row('税金', p.expenses.tax) + row('住房', p.expenses.home) + row('教育贷款', p.expenses.education) + row('购车贷款', p.expenses.car) + row('信用卡', p.expenses.creditCard) + row('额外支出', p.expenses.extra) + row('其他支出', p.expenses.other) + row('孩子支出', p.expenses.child) + row('银行贷款支出', p.expenses.bankLoan) + row('总支出', exp) +
          '<div class="sbig ' + (cf >= 0 ? 'pos' : 'neg') + '">月现金流 ' + (cf >= 0 ? '+' : '') + money(cf) + '</div>' +
        '</section>' +
        '<section><h3>资产</h3>' + assetRows + '<h3>负债</h3>' + debtRows +
          '<div class="srow"><span>现金</span><b>' + money(p.cash) + '</b></div>' +
          (p.stage === 'fast-track' ? '<div class="srow"><span>初始现金流量日收入</span><b>' + money(p.ftInitial) + '</b></div>' : '') +
        '</section>' +
      '</div>' +
      '<div class="modalfoot"><button class="btn primary" data-act="closeModal">关闭</button></div></div></div>';
  }

  /* ----------------------------- 弹窗：贷款 / 还款 ----------------------------- */
  function loanHTML() {
    var p = cur();
    return '<div class="overlay"><div class="modal"><div class="modal-kicker">CAPITAL · 银行贷款</div><h2>🏦 银行贷款</h2>' +
      '<p class="muted">以 $1,000 为单位，月息 10%：每借 $1,000 → 每月利息 +$100。</p>' +
      '<div class="loanrow"><input id="loanAmt" type="number" min="1000" step="1000" value="1000"> 美元</div>' +
      '<div class="quickrow">' + [1000, 5000, 10000, 20000].map(function (n) { return '<button class="btn tiny" data-act="loanQuick" data-n="' + n + '">' + money(n) + '</button>'; }).join('') + '</div>' +
      '<p class="muted">当前现金 ' + money(p.cash) + ' · 现有银行贷款 ' + money(p.debts.bankLoan) + '</p>' +
      '<div class="modalfoot"><button class="btn primary" data-act="doLoan">借入</button><button class="btn ghost" data-act="closeModal">取消</button></div></div></div>';
  }
  function repayHTML() {
    var p = cur();
    var rows = '<div class="repayrow"><span>银行贷款（可分次，$1,000 单位）</span><b>' + money(p.debts.bankLoan) + '</b>' +
      (p.debts.bankLoan > 0 ? '<input id="repayAmt" type="number" min="1000" step="1000" value="' + Math.min(1000, p.debts.bankLoan) + '"><button class="btn tiny" data-act="doRepayLoan">还</button>' : '') + '</div>';
    [['home', '住房抵押贷款'], ['education', '教育贷款'], ['car', '购车贷款'], ['creditCard', '信用卡'], ['extra', '额外负债']].forEach(function (d) {
      if (p.debts[d[0]] > 0) rows += '<div class="repayrow"><span>' + d[1] + '（需一次还清）</span><b>' + money(p.debts[d[0]]) + '</b><button class="btn tiny" data-act="doRepayDebt" data-key="' + d[0] + '">还清</button></div>';
    });
    return '<div class="overlay"><div class="modal"><div class="modal-kicker">BALANCE SHEET · 还款</div><h2>💳 还款</h2>' +
      '<p class="muted">当前现金 ' + money(p.cash) + '。除银行贷款外，其他负债必须一次性还清。</p>' + rows +
      '<div class="modalfoot"><button class="btn ghost" data-act="closeModal">关闭</button></div></div></div>';
  }

  /* ----------------------------- 弹窗：梦想选择 ----------------------------- */
  function dreamPickHTML() {
    var pid = dreamQueue[0];
    var p = state.players[pid];
    return '<div class="overlay"><div class="modal dreammodal" role="dialog" aria-modal="true">' +
      '<div class="modal-kicker">DREAM BOARD · 选择你的目标</div><h2>' + esc(p.name) + '，选择你的梦想</h2>' +
      '<p class="muted">把奶酪放在快车道的梦想格上。将来停在自己的梦想格并买下它，就赢下这场游戏。所有梦想 $150,000。</p>' +
      '<div class="dreamgrid">' + D.dreams.map(function (d) {
        return '<button class="dreambtn" data-act="pickDream" data-id="' + d.id + '"><b>' + esc(d.name) + '</b><span>' + money(d.cost) + '</span><small>' + esc(d.desc.slice(0, 46)) + (d.desc.length > 46 ? '…' : '') + '</small></button>';
      }).join('') + '</div>' +
      '<div class="modalfoot"><button class="btn ghost" data-act="randomDream">随机选一个</button></div></div></div>';
  }

  /* ----------------------------- 弹窗：待处理事项 ----------------------------- */
  function pendingHTML() {
    if (ui.busy || ui.anim) return '';
    var pd = state.pending;
    if (!pd) return '';
    switch (state.phase) {
      case 'dealChoice':
        return '<div class="overlay"><div class="modal"><div class="modal-kicker">OPPORTUNITY</div><h2>机会！抽哪种卡？</h2>' +
          '<p class="muted">小生意卡：$5,000 以下的投资 · 大买卖卡：$6,000 以上的大投资</p>' +
          '<div class="dealchoice"><button class="bigchoice small" data-act="chooseDeal" data-deck="small"><b>小生意卡</b><span>股票 · 基金 · 小房产 · 金币</span></button>' +
          '<button class="bigchoice big" data-act="chooseDeal" data-deck="big"><b>大买卖卡</b><span>公寓楼 · 企业 · 大房产</span></button></div></div></div>';

      case 'deal': {
        var c = pd.card, body = '';
        if (c.type === 'stock') {
          body = '<div class="card-top">📈 ' + esc(c.name) + '</div><p class="carddesc">' + esc(c.desc || '') + '</p>' +
            '<div class="cardnums"><div><span>今日价格</span><b>' + money(c.price) + '</b></div><div><span>价格范围</span><b>' + money(c.lo) + ' – ' + money(c.hi) + '</b></div>' +
            (c.dividend ? '<div><span>股息 / 月</span><b>' + money(c.dividend) + ' / 股</b></div>' : '') + '</div>' +
            '<p class="muted">' + (c.kind === 'preferred' || c.kind === 'cd' ? '所有人可按此价买卖。' : '只有你能按这个价格买；所有人都可按此价卖出。') + '</p>' +
            '<div class="loanrow">买入股数：<input id="shareAmt" type="number" min="1" step="1" value="' + Math.max(1, Math.floor(cur().cash / c.price / 2)) + '"> 股 <span class="muted">（最多 ' + Math.floor(cur().cash / c.price) + ' 股）</span></div>' +
            '<div class="modalfoot"><button class="btn primary" data-act="buyDeal">买入</button><button class="btn ghost" data-act="passDeal">放弃</button></div>';
        } else if (c.type === 'gold') {
          body = '<div class="card-top">🪙 ' + esc(c.name) + '</div><p class="carddesc">' + esc(c.desc || '') + '</p><div class="cardnums"><div><span>数量</span><b>' + c.count + ' 枚</b></div><div><span>总价</span><b>' + money(c.cost) + '</b></div></div>' +
            '<div class="modalfoot"><button class="btn primary" data-act="buyDeal">买下</button><button class="btn ghost" data-act="passDeal">放弃</button></div>';
        } else if (c.type === 'startup' || c.type === 'land' || c.type === 'privateLoan') {
          body = '<div class="card-top">' + (c.type === 'land' ? '🌱 ' : c.type === 'startup' ? '💡 ' : '🤝 ') + esc(c.name) + '</div><p class="carddesc">' + esc(c.desc || '') + '</p>' +
            '<div class="cardnums"><div><span>价格</span><b>' + money(c.cost) + '</b></div><div><span>' + (c.type === 'land' ? '面积' : c.type === 'startup' ? '类型' : '承诺还款') + '</span><b>' +
            (c.type === 'land' ? c.acres + ' 英亩' : c.type === 'startup' ? (c.subtype === 'widget' ? 'Widget 小工具' : '软件') : money(c.payout || 0)) + '</b></div></div>' +
            '<div class="modalfoot"><button class="btn primary" data-act="buyDeal">买下（' + money(c.cost) + '）</button><button class="btn ghost" data-act="passDeal">放弃</button></div>';
        } else if (c.type === 'stockSplit') {
          body = '<div class="card-top">📈 拆股 / 合股 · ' + esc(c.symbol) + '</div><p class="carddesc">' + esc(c.desc || '') + '</p><p><b>' + (c.ratio > 1 ? '1 拆 ' + c.ratio + '：所有持有者股数翻倍' : '1 并 2：所有持有者股数减半') + '</b></p>' +
            '<div class="modalfoot"><button class="btn primary" data-act="resolveSpecialDeal">知道了</button></div>';
        } else if (c.type === 'damage') {
          body = '<div class="card-top">⚠️ 事件 · ' + esc(c.name) + '</div><p class="carddesc">' + esc(c.desc || '') + '</p><p>如果你拥有出租房产，支付 <b>' + money(c.cost) + '</b>；否则不受影响。</p>' +
            '<div class="modalfoot"><button class="btn primary" data-act="resolveSpecialDeal">知道了</button></div>';
        } else {
          body = '<div class="card-top">' + (c.type === 'business' ? '🏭 ' : '🏠 ') + esc(c.name) + '</div><p class="carddesc">' + esc(c.desc || '') + '</p>' +
            '<div class="cardnums"><div><span>总成本</span><b>' + money(c.cost) + '</b></div><div><span>首期支付</span><b>' + money(c.down) + '</b></div><div><span>抵押贷款</span><b>' + money(c.mortgage || 0) + '</b></div>' +
            '<div><span>月现金流</span><b class="' + (c.cf < 0 ? 'neg' : 'pos') + '">' + (c.cf >= 0 ? '+' : '') + money(c.cf) + '</b></div></div>' +
            (cur().cash < c.down ? '<p class="warnline">现金不够付首付（差 ' + money(c.down - cur().cash) + '）—— 买入会自动向银行借 $1,000 整数倍的贷款（月息 10%）</p>' : '') +
            '<div class="modalfoot"><button class="btn primary" data-act="buyDeal">买下（付首付 ' + money(c.down) + '）</button><button class="btn ghost" data-act="passDeal">放弃</button></div>';
        }
        return '<div class="overlay"><div class="modal cardmodal">' + body + '</div></div>';
      }

      case 'stockSell': {
        var sc = pd.card;
        var selig = G.stockSellEligible(state, sc);
        if (pd.humanChoice) selig = selig.filter(function (e) { return !state.players[e.pid].isBot; });
        var slist = selig.map(function (e) {
          var a = e.asset, owner = state.players[e.pid];
          var sell = owner.isBot ? (sc.price > (a.price || 0)) : false;
          return '<label class="sellrow' + (owner.isBot ? ' isbot' : '') + '"><input type="checkbox" data-stocksell="' + e.pid + ':' + a.id + '"' + (sell ? ' checked' : '') + (owner.isBot ? ' disabled' : '') + '> ' +
            '<span class="sellname">' + esc(owner.name) + ' · ' + esc(a.name) + ' · ' + a.shares + ' 股</span>' +
            '<span class="sellnum">成本 $' + (a.price || 0) + ' / 股 → 今日价 $' + sc.price + ' / 股' + (owner.isBot ? '（🤖 预选）' : '') + '</span></label>';
        }).join('');
        return '<div class="overlay"><div class="modal marketmodal"><div class="card-top">📈 所有人可按此价卖出 · ' + esc(sc.name) + '</div>' +
          '<p class="carddesc">' + esc(sc.desc || '') + '</p><p class="muted">' +
          (pd.humanChoice ? '🤖 机器人已按自己的理由结算。<b>轮到你决定</b>是否按今日价格卖出你持有的这只股票。' : '这是股票机会卡：只有抽卡者可以买入；<b>所有人都可以按今日价格卖出</b>自己持有的这只股票。') + '</p>' +
          '<div class="selllist">' + slist + '</div><div class="modalfoot"><button class="btn primary" data-act="doStockSell">确认卖出（勾选项）</button>' +
          '<button class="btn ghost" data-act="stockSellSkip">都不卖</button></div></div></div>';
      }

      case 'market': {
        var mc = pd.card;
        var head = '<div class="card-top">📣 市场风云 · ' + esc(mc.name) + '</div><p class="carddesc">' + esc(mc.desc || '') + '</p>';
        if (mc.kind === 'buyer') {
          var elig = G.marketEligible(state, mc);
          if (pd.humanChoice) elig = elig.filter(function (e) { return !state.players[e.pid].isBot; });
          if (!elig.length) return '<div class="overlay"><div class="modal">' + head + '<p class="muted">目前没有玩家持有符合条件的资产。</p><div class="modalfoot"><button class="btn primary" data-act="marketSkip">知道了</button></div></div></div>';
          var list = elig.map(function (e) {
            var a = e.asset, owner = state.players[e.pid], price = G.marketPrice(mc, a), net = price - (a.mortgage || 0);
            var bot = owner.isBot ? AI.evalSell(state, mc, e.pid, a) : null;
            var checked = bot && bot.sell ? ' checked' : '';
            var dis = owner.isBot ? ' disabled' : '';
            return '<label class="sellrow' + (owner.isBot ? ' isbot' : '') + '"><input type="checkbox" data-sell="' + e.pid + ':' + a.id + '"' + checked + dis + '> ' +
              '<span class="sellname">' + esc(owner.name) + ' · ' + esc(a.name) + '</span>' +
              '<span class="sellnum">出价 ' + money(price) + (a.kind === 'gold' ? '' : ' · 还抵押 ' + money(a.mortgage || 0) + ' → 净得 ' + money(net)) + '</span>' +
              (bot ? '<span class="aisug">🤖 ' + (bot.sell ? '卖' : '不卖') + '：' + esc(bot.reason) + '</span>' : '') + '</label>';
          }).join('');
          return '<div class="overlay"><div class="modal marketmodal">' + head + '<p class="muted">' +
            (pd.humanChoice ? '🤖 机器人已按自己的理由结算。<b>轮到你决定</b>是否卖出自己的资产。' : '所有玩家都可按此价出售。🤖 机器人的选择已预选并写明理由。') + '</p>' +
            '<div class="selllist">' + list + '</div><div class="modalfoot"><button class="btn primary" data-act="doSell">确认出售（勾选项）</button><button class="btn ghost" data-act="marketSkip">全部不卖</button></div></div></div>';
        }
        var extra = mc.kind === 'damage' ? '<p>所有拥有对应资产的玩家都要支付。</p>' : mc.kind === 'inflation' ? '<p>所有玩家的 3室2厅住宅被银行收回，失去其月现金流。</p>' : mc.kind === 'improve' ? '<p>所有玩家「兼职公司」的月现金流 +' + money(mc.value) + '。</p>' : mc.kind === 'lpSold' ? '<p>所有玩家的「有限合伙人」按原成本 ' + mc.multiple + ' 倍被收购。</p>' : '';
        return '<div class="overlay"><div class="modal">' + head + extra + '<div class="modalfoot"><button class="btn primary" data-act="marketSkip">结算</button></div></div></div>';
      }

      case 'doodad': {
        var dd = pd.card;
        var dopts = '<button class="btn primary" data-act="doDoodad">支付 ' + money(dd.cost) + '</button>';
        if (dd.id === 'D41') dopts = '<button class="btn primary" data-act="doDoodad">付 $4,000</button><button class="btn gold" data-act="doDoodad" data-opt="credit">刷信用卡（负债 +$4,000，月供 +$120）</button>';
        if (dd.id === 'D42') dopts = '<button class="btn primary" data-act="doDoodad">付 $18,000</button><button class="btn gold" data-act="doDoodad" data-opt="finance">首付 $1,000 + 贷款 $17,000（月供 +$340）</button>';
        return '<div class="overlay"><div class="modal"><div class="card-top">💸 额外支出</div><h2>' + esc(dd.nameCn || dd.name) + '</h2><p>' + esc(dd.note || '') + '</p><p>金额 <b>' + money(dd.cost) + '</b>' + (cur().cash < dd.cost ? '（现金不够会自动向银行借）' : '') + '</p><div class="modalfoot">' + dopts + '</div></div></div>';
      }

      case 'charity':
        return '<div class="overlay"><div class="modal"><div class="card-top">❤ 慈善事业</div><p>捐出总收入的 10%（<b>' + money(pd.amount) + '</b>），换取接下来 3 轮可掷 2 粒骰子。</p><div class="modalfoot"><button class="btn primary" data-act="doCharity" data-yes="1">捐款</button><button class="btn ghost" data-act="doCharity" data-yes="0">不捐</button></div></div></div>';

      case 'ftBusiness': {
        var s = pd.space;
        var nums = s.special ? '<div class="cardnums"><div><span>价格（付全款）</span><b>' + money(s.cost) + '</b></div><div class="span2"><span>特殊规则</span><b>' + esc(s.note || '') + '</b></div></div>'
          : '<div class="cardnums"><div><span>价格（付全款）</span><b>' + money(s.cost) + '</b></div><div><span>月现金流</span><b class="pos">+' + money(s.cf) + '</b></div></div>';
        return '<div class="overlay"><div class="modal"><div class="card-top">🏭 快车道 · 企业投资</div><h2>' + esc(s.name) + '</h2>' + nums +
          '<p class="muted">当前现金 ' + money(cur().cash) + '。快车道上不能向银行贷款。</p><div class="modalfoot"><button class="btn primary" data-act="ftBusiness" data-buy="1"' + (cur().cash < s.cost ? ' disabled' : '') + '>买下</button><button class="btn ghost" data-act="ftBusiness" data-buy="0">放弃</button></div></div></div>';
      }

      case 'ftDream': {
        var dd = G.dreamById(pd.dreamId) || { name: '梦想', desc: '' };
        return '<div class="overlay"><div class="modal"><div class="card-top">✦ 梦想</div><h2>' + esc(dd.name) + '</h2><p class="carddesc">' + esc(dd.desc || '') + '</p>' +
          '<p>买下它需要 <b>' + money(pd.price) + '</b>。' + (cur().dream === pd.dreamId ? ' 这是<b>你的梦想</b> —— 买下就获胜！' : '') + '</p>' +
          '<div class="modalfoot"><button class="btn primary" data-act="ftDream" data-buy="1"' + (cur().cash < pd.price ? ' disabled' : '') + '>买下</button><button class="btn ghost" data-act="ftDream" data-buy="0">放弃</button></div></div></div>';
      }

      case 'ftCharity':
        return '<div class="overlay"><div class="modal"><div class="card-top">❤ 快车道 · 慈善事业</div><p>捐 <b>$100,000</b>，之后每一轮你都可以选择掷 1 / 2 / 3 粒骰子。</p><div class="modalfoot"><button class="btn primary" data-act="ftCharity" data-yes="1"' + (cur().cash < 100000 ? ' disabled' : '') + '>接受</button><button class="btn ghost" data-act="ftCharity" data-yes="0">不要</button></div></div></div>';
      default: return '';
    }
  }

  /* ----------------------------- 总渲染 ----------------------------- */
  function render() {
    window.__cfState = state;
    if (!state) { renderSetup(); return; }
    if (dreamQueue.length) { app.innerHTML = dreamPickHTML(); return; }
    app.innerHTML = gameHTML();
    var ls = document.getElementById('logscroll');
    if (ls) ls.scrollTop = ls.scrollHeight;
  }

  function gameHTML() {
    var p = state.players[state.cur];
    var h = '<div class="game-shell">';
    h += '<header class="topbar"><div class="brand"><span class="brand-mark">C</span><div class="brand-text"><b>CASHFLOW <i>101</i></b><small>富爸爸 · 现金流</small></div></div>' +
      '<div class="turnbar"><span class="pill">第 ' + state.round + ' 轮</span><span>轮到</span><b style="color:' + p.color + '">' + esc(p.name) + '</b>' +
      (p.stage === 'fast-track' ? '<span class="pill fastpill">快车道</span>' : '<span class="pill ratpill">老鼠赛跑</span>') + '</div>' +
      '<div class="topactions"><button class="btn tiny" data-act="cycleSpeed">节奏：' + (ui.speed >= 2 ? '快' : ui.speed <= 0.5 ? '慢' : '正常') + '</button>' +
      '<button class="btn tiny" data-act="showRules">规则</button><button class="btn tiny" data-act="openStatement" data-pid="' + state.cur + '">记录卡</button>' +
      '<button class="btn tiny" data-act="restart">重开</button></div></header>';
    h += '<div class="layout"><main class="boardarea"><div class="board-frame">' + boardHTML() + '</div>' +
      '<div class="legend"><span><i class="sw rt-opp"></i>机会</span><span><i class="sw rt-mkt"></i>市场风云</span><span><i class="sw rt-doo"></i>额外支出</span><span><i class="sw rt-pay"></i>银行结算日</span>' +
      '<span><i class="sw ft-dream"></i>梦想</span><span><i class="sw ft-biz"></i>企业投资</span><span><i class="sw ft-cash"></i>现金流量日</span><span><i class="sw ft-risk"></i>审计/离婚/官司</span>' +
      '<span class="startmark">START HERE → 内圈第 1 格 · ENTER HERE → 外圈第 1 格</span></div></main>' +
      '<aside class="sidebar"><div class="sidetitle">玩家财务 <span>' + state.players.length + ' 位</span></div>' + state.players.map(playerCard).join('') +
      '<div class="aibox"><div class="aibox-title">最新 AI 决策</div>' + latestAiHTML() + '</div>' +
      '<div class="logbox"><div class="loghead">对局记录 <label><input type="checkbox" data-act="toggleLogFilter"' + (ui.logOnlyAI ? ' checked' : '') + '> 只看 AI</label></div><div class="logscroll" id="logscroll">' + logHTML() + '</div></div></aside></div>';
    h += '<div id="overlayRoot">' + overlayHTML() + '</div></div>';
    return h;
  }

  function latestAiHTML() {
    var last = null;
    for (var i = state.log.length - 1; i >= 0; i--) if (state.log[i].kind === 'ai') { last = state.log[i]; break; }
    if (!last) return '<div class="ai-empty">还没有 AI 决策。机器人每一步都会在这里写明做了什么、为什么。</div>';
    return '<div class="ai-last"><div class="ai-last-text">' + esc(last.text) + '</div><div class="ai-last-detail">' + esc(last.detail) + '</div></div>';
  }

  function overlayHTML() {
    if (dreamQueue.length) return dreamPickHTML();
    if (ui.modal) {
      if (ui.modal.kind === 'rules') return rulesHTML();
      if (ui.modal.kind === 'statement') return statementHTML(ui.statementPid);
      if (ui.modal.kind === 'loan') return loanHTML();
      if (ui.modal.kind === 'repay') return repayHTML();
    }
    if (state.over) {
      var w = state.winner === null ? null : state.players[state.winner];
      return '<div class="overlay"><div class="modal winmodal" role="dialog" aria-modal="true"><div class="trophy">' + (w ? '🏆' : '💀') + '</div>' +
        '<h2>' + (w ? esc(w.name) + ' 获胜！' : '全员出局') + '</h2><p class="muted">第 ' + state.round + ' 轮' + (w ? ' · ' + esc(w.career) : '') + '</p>' +
        '<div class="modalfoot"><button class="btn primary" data-act="restart">再来一局</button></div></div></div>';
    }
    var ph = pendingHTML();
    if (ph && ui.aiPaused) {
      ph = ph.replace('<div class="overlay">', '<div class="overlay botview">');
      ph += botReadBarHTML();
    }
    return ph;
  }

  function botReadBarHTML() {
    var p = state.players[state.cur];
    var lastCard = null;
    for (var i = state.log.length - 1; i >= 0; i--) if (state.log[i].kind === 'card') { lastCard = state.log[i]; break; }
    return '<div class="ai-readbar" role="status"><div class="air-copy"><b>🤖 ' + esc(p.name) + ' 的卡片停在这里了</b><span>' +
      (lastCard ? esc(lastCard.text) : '请看完卡片内容') + ' — 看完再点右侧按钮，卡片不会自动消失。</span></div>' +
      '<button class="btn primary" data-act="continueAI">看完了，继续 →</button></div>';
  }

  /* ----------------------------- 设置界面 ----------------------------- */
  function renderSetup() {
    var saved = readSave();
    var resume = saved && saved.state && !saved.state.over
      ? '<button class="btn gold resumebtn" data-act="resumeGame">↻ 继续上次的游戏（第 ' + saved.state.round + ' 轮）</button>' : '';
    var rows = setupPlayers.map(function (p, i) {
      return '<div class="prow"><span class="dot" style="background:' + ['#e4585b','#4f9de8','#57c785','#e8b04a','#b07ce8','#3fc4c9'][i] + '"></span>' +
        '<input class="pname" data-pname="' + i + '" value="' + esc(p.name) + '" maxlength="12">' +
        '<button class="btn toggle' + (p.isBot ? ' bot' : '') + '" data-act="toggleBot" data-i="' + i + '">' + (p.isBot ? '🤖 机器人' : '🧑 人类') + '</button>' +
        (setupPlayers.length > 1 ? '<button class="btn remove" data-act="removePlayer" data-i="' + i + '">×</button>' : '') + '</div>';
    }).join('');
    app.innerHTML = '<main class="setup">' +
      '<section class="hero"><div class="kicker">THE CASHFLOW BOARD GAME · EST. 1996</div>' +
      '<div class="brandline"><div class="logo">C</div><h1>CASHFLOW <span>101</span></h1></div>' +
      '<div class="hero-cn">富爸爸 · 现金流</div>' +
      '<p class="lede">让钱为你工作。<br>走出<em>老鼠赛跑</em>，驶入<em>快车道</em>。</p>' +
      '<div class="features"><div><b>24 + 48 格</b><span>双环棋盘 · 完整复刻</span></div><div><b>182 张卡</b><span>小生意 · 大买卖 · 市场 · 额外支出</span></div><div><b>1–6 人</b><span>人类与机器人同桌</span></div></div>' +
      '<p class="footnote">规则 / 卡牌 / 棋盘：2026-12-22 确认稿 · 全部 1:1 复刻</p></section>' +
      '<section class="setuppanel"><div class="panelhead"><h2>开始游戏</h2><span>' + setupPlayers.length + ' / 6 位</span></div>' +
      '<div class="plist">' + rows + '</div>' +
      '<div class="setupactions"><button class="btn tiny" data-act="addPlayer"' + (setupPlayers.length >= 6 ? ' disabled' : '') + '>＋ 添加玩家</button><span class="muted">最多 6 位 · 可混搭人类 / 机器人</span></div>' +
      '<button class="btn primary startbtn" data-act="startGame">开始游戏 →</button>' + resume +
      '<div class="setuprules"><b>胜利条件</b>：先买下自己的梦想，或让快车道「现金流量日」收入比初始多 $50,000。<br>开局：每人抽 1 张职业卡，起始现金 = 月现金流 + 储蓄。</div></section></main>';
  }

  /* ----------------------------- 开始游戏 / 选梦想 ----------------------------- */
  function startGame() {
    clearSave();
    state = G.newGame({ players: setupPlayers.map(function (p, i) { return { name: p.name || ('玩家' + (i + 1)), isBot: p.isBot }; }) });
    dreamQueue = [];
    state.players.forEach(function (p) {
      if (p.isBot) p.dream = D.dreams[Math.floor(Math.random() * D.dreams.length)].id;
      else dreamQueue.push(p.id);
    });
    ui.modal = null; ui.busy = false; ui.anim = null; ui.aiPaused = false;
    save();
    render();
  }
  function pickDream(id) {
    if (!dreamQueue.length) return;
    var p = state.players[dreamQueue.shift()];
    p.dream = id;
    if (!dreamQueue.length) beginPlay();
    save(); render();
  }
  function beginPlay() {
    var start = Math.floor(Math.random() * state.players.length);
    state.cur = start; state.round = 1;
    G.log(state, 'system', '掷骰定先手：' + state.players[start].name + ' 先走。');
    G.beginTurn(state);
    save();
    render();
    if (state.players[state.cur].isBot) scheduleAI();
  }

  /* ----------------------------- 动画 ----------------------------- */
  async function animateDiceAndMove() {
    var info = state.moveInfo;
    if (info) {
      ui.anim = { pid: info.pid, path: info.path, idx: 0, fast: info.fast };
      for (var i = 0; i < info.path.length; i++) {
        ui.anim.idx = i;
        render();
        await wait(300);
      }
      ui.anim = null;
    }
  }

  async function doHumanRoll(n) {
    if (ui.busy || !state || state.phase !== 'roll' || cur().isBot) return;
    ui.busy = true; ui.diceFaces = null;
    render();
    await rollAnimation(n);
    var before = cur().pos, beforeFt = cur().ftPos;
    G.rollDice(state, n);
    await animateDiceAndMove();
    ui.busy = false;
    save(); render();
    if (state.over) return;
    if (state.players[state.cur].isBot) scheduleAI();
  }

  async function rollAnimation(n) {
    for (var k = 0; k < 8; k++) {
      ui.diceFaces = [];
      for (var i = 0; i < n; i++) ui.diceFaces.push(1 + Math.floor(Math.random() * 6));
      render();
      await wait(70);
    }
    ui.diceFaces = null;
  }

  /* ----------------------------- AI 驱动 ----------------------------- */
  var aiTimer = null;
  function scheduleAI(delay) {
    // 只要还有人类的决定没做完，就绝不安排 AI 的下一步。
    if (state && state.pending && state.pending.humanChoice) return;
    if (aiTimer) clearTimeout(aiTimer);
    aiTimer = setTimeout(function () { aiTimer = null; runAIStep(); }, delay === undefined ? Math.round(900 / ui.speed) : delay);
  }

  function aiIsWaitingAtCard() {
    return !!(state && !state.over && state.pending && state.pending.type !== 'dealChoice' && !state.pending.humanChoice && state.players[state.cur].isBot);
  }

  async function runAIStep() {
    if (!state || state.over || ui.busy || ui.aiPaused) return;
    if (!state.players[state.cur].isBot) return;
    if (state.pending && state.pending.humanChoice) return;
    ui.busy = true;
    render();
    await wait(650);
    var rec = AI.act(state);
    // 机器人抽到股票卡后，先把「机器人自己」的卖出决定一次做完；
    // 如果人类也有这只股票，就留下 humanChoice 状态，展示给人类决定（不自动闪过）。
    if (state.phase === 'stockSell' && state.pending && !state.pending.humanChoice && state.players[state.cur].isBot) {
      AI.act(state);
    }
    if (rec && rec.type === 'roll') {
      await animateDiceAndMove();
      await wait(700);   // 停一下看落点
    } else if (rec && rec.type !== 'endTurn') {
      render();
      await wait(1000);  // 看清 AI 的决策与理由
    } else {
      await wait(180);
    }
    // AI 抽到卡 / 落到需要展示的格：停住，等人类点「看完了，继续」；不再自动闪过
    if (aiIsWaitingAtCard()) {
      ui.busy = false;
      ui.aiPaused = true;
      save(); render();
      return;
    }
    ui.busy = false;
    save(); render();
    if (!state.over && state.players[state.cur].isBot && !(state.pending && state.pending.humanChoice)) scheduleAI(300);
  }

  function afterModalStep() {
    save(); render();
    if (state && !state.over && state.players[state.cur].isBot && !(state.pending && state.pending.humanChoice)) scheduleAI(300);
  }

  /* ----------------------------- 事件 ----------------------------- */
  document.addEventListener('click', function (e) {
    var el = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!el) return;
    var act = el.getAttribute('data-act');

    /* setup */
    if (act === 'toggleBot') { var i = +el.getAttribute('data-i'); setupPlayers[i].isBot = !setupPlayers[i].isBot; renderSetup(); return; }
    if (act === 'removePlayer') { setupPlayers.splice(+el.getAttribute('data-i'), 1); renderSetup(); return; }
    if (act === 'addPlayer') { if (setupPlayers.length < 6) setupPlayers.push({ name: '玩家' + (setupPlayers.length + 1), isBot: false }); renderSetup(); return; }
    if (act === 'startGame') { startGame(); return; }
    if (act === 'resumeGame') { var sv = readSave(); if (sv) { state = sv.state; setupPlayers = sv.setupPlayers || setupPlayers; dreamQueue = sv.dreamQueue || []; ui.busy = false; ui.anim = null; ui.aiPaused = !!(state && !state.over && state.pending && state.players[state.cur].isBot && !state.pending.humanChoice); render(); if (state && !state.over && state.players[state.cur].isBot && !ui.aiPaused) scheduleAI(); } return; }

    if (!state) return;

    if (act === 'continueAI') { if (!ui.aiPaused) return; ui.aiPaused = false; scheduleAI(0); return; }

    if (act === 'pickDream') { pickDream(el.getAttribute('data-id')); return; }
    if (act === 'randomDream') { pickDream(D.dreams[Math.floor(Math.random() * D.dreams.length)].id); return; }
    if (act === 'cycleSpeed') { ui.speed = ui.speed >= 2 ? 0.5 : ui.speed <= 0.5 ? 1 : 2; try { localStorage.setItem(SPEED_KEY, String(ui.speed)); } catch (e) {} render(); return; }
    if (act === 'showRules') { ui.modal = { kind: 'rules' }; render(); return; }
    if (act === 'closeModal') { ui.modal = null; render(); return; }
    if (act === 'openStatement') { ui.statementPid = +el.getAttribute('data-pid') || state.cur; ui.modal = { kind: 'statement' }; render(); return; }
    if (act === 'restart') { if (state && !state.over && !window.confirm('当前这局还没结束，确定重新开始吗？')) return; state = null; dreamQueue = []; ui.modal = null; ui.busy = false; ui.aiPaused = false; clearSave(); renderSetup(); return; }
    if (act === 'toggleLogFilter') { ui.logOnlyAI = !ui.logOnlyAI; render(); return; }
    if (act === 'openLoan') { ui.modal = { kind: 'loan' }; render(); return; }
    if (act === 'openRepay') { ui.modal = { kind: 'repay' }; render(); return; }
    if (act === 'loanQuick') { var inp = document.getElementById('loanAmt'); if (inp) inp.value = el.getAttribute('data-n'); return; }
    if (act === 'doLoan') { var amt = +document.getElementById('loanAmt').value; G.takeLoan(state, amt); ui.modal = null; save(); render(); return; }
    if (act === 'doRepayLoan') { var ra = +document.getElementById('repayAmt').value; G.repayLoan(state, ra); ui.modal = null; save(); render(); return; }
    if (act === 'doRepayDebt') { G.repayDebt(state, el.getAttribute('data-key')); ui.modal = null; save(); render(); return; }

    if (ui.busy) return;

    if (act === 'roll') { doHumanRoll(+el.getAttribute('data-n')); return; }
    if (act === 'enterFastTrack') { if (G.enterFastTrack(state)) { save(); render(); } return; }
    if (act === 'endTurn') { G.endTurn(state); state.dice = null; state.moveInfo = null; save(); render(); if (state.players[state.cur].isBot) scheduleAI(); return; }

    if (act === 'chooseDeal') { G.chooseDeal(state, el.getAttribute('data-deck')); save(); render(); return; }
    if (act === 'buyDeal') {
      var c = state.pending.card;
      if (c.type === 'stock') G.resolveDeal(state, { buy: true, shares: +document.getElementById('shareAmt').value });
      else G.resolveDeal(state, { buy: true });
      save(); render(); return;
    }
    if (act === 'passDeal') { G.resolveDeal(state, { buy: false }); save(); render(); return; }
    if (act === 'resolveSpecialDeal') { G.resolveDeal(state, {}); save(); render(); return; }
    if (act === 'doSell') {
      var ids = [];
      Array.prototype.forEach.call(document.querySelectorAll('[data-sell]'), function (cb) { if (cb.checked) ids.push(cb.getAttribute('data-sell')); });
      G.resolveMarket(state, { sellIds: ids }); afterModalStep(); return;
    }
    if (act === 'marketSkip') { G.resolveMarket(state, {}); afterModalStep(); return; }
    if (act === 'stockSellSkip') { G.resolveStockSell(state, {}); afterModalStep(); return; }
    if (act === 'doStockSell') {
      var sids = [];
      Array.prototype.forEach.call(document.querySelectorAll('[data-stocksell]'), function (cb) { if (cb.checked) sids.push(cb.getAttribute('data-stocksell')); });
      G.resolveStockSell(state, { sellIds: sids }); afterModalStep(); return;
    }
    if (act === 'doDoodad') { var dopt = el.getAttribute('data-opt'); G.resolveDoodad(state, dopt === 'credit' ? { credit: true } : dopt === 'finance' ? { finance: true } : {}); save(); render(); return; }
    if (act === 'doCharity') { G.resolveCharity(state, el.getAttribute('data-yes') === '1'); save(); render(); return; }
    if (act === 'ftBusiness') { G.resolveFtBusiness(state, el.getAttribute('data-buy') === '1'); save(); render(); return; }
    if (act === 'ftDream') { G.resolveFtDream(state, el.getAttribute('data-buy') === '1'); save(); render(); return; }
    if (act === 'ftCharity') { G.resolveFtCharity(state, el.getAttribute('data-yes') === '1'); save(); render(); return; }
  });

  document.addEventListener('input', function (e) {
    var t = e.target;
    if (t && t.getAttribute && t.getAttribute('data-pname') !== null) setupPlayers[+t.getAttribute('data-pname')].name = t.value;
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && ui.modal) { ui.modal = null; render(); }
    if (!state || ui.busy || ui.modal || !isHumanTurn()) return;
    var tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.code === 'Space' && state.phase === 'roll') { e.preventDefault(); doHumanRoll(G.diceChoices(state).slice(-1)[0]); }
    else if (e.key === 'Enter' && state.phase === 'end') { e.preventDefault(); G.endTurn(state); save(); render(); if (state.players[state.cur].isBot) scheduleAI(); }
  });

  window.addEventListener('beforeunload', save);

  /* ----------------------------- 启动 ----------------------------- */
  renderSetup();
})();
