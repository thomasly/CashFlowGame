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
  var ONLINE = !!window.CF_NET_MODE;
  var ONLINE_NAME_KEY = 'cashflow101-online-name';
  var ONLINE_TOKEN_PREFIX = 'cashflow101-online-token-';
  var PLAYER_COLORS = ['#e4585b', '#4f9de8', '#57c785', '#e8b04a', '#b07ce8', '#3fc4c9'];

  var state = null;            // 引擎 state
  var setupPlayers = [{ name: '你', isBot: false }];
  var dreamQueue = [];         // 等待选梦想的人类玩家 id
  var online = {
    code: '', token: '', name: '', joinCode: '',
    room: null, me: null, reaction: null, dreamQueue: [],
    es: null, connected: false, pending: false, loading: false, error: ''
  };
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
    tradeDraft: null,       // 本地“转卖机会”报价草稿（尚未发给其他玩家）
  };

  try { var qsp = new URLSearchParams(location.search).get('speed'); if (qsp) ui.speed = +qsp; else { var sp = localStorage.getItem(SPEED_KEY); if (sp) ui.speed = +sp; } } catch (e) {}

  function wait(ms) { return new Promise(function (r) { setTimeout(r, Math.max(20, Math.round(ms / ui.speed))); }); }
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function cur() { return state.players[state.cur]; }
  function isHumanTurn() { return state && !state.over && !cur().isBot; }
  function money(n) { return G.money(n); }

  /* ----------------------------- 存档 ----------------------------- */
  function save() {
    if (ONLINE || !state) return;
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
      cells.push('<div class="cell ftcell ' + FT_CLASS[t] + taken + '" data-ft="' + i + '" style="grid-row:' + c[0] + ';grid-column:' + c[1] + '" aria-label="' + esc(tip) + '">' +
        '<span class="cell-num">' + (i + 1) + '</span><span class="cell-ico">' + icon + '</span><span class="cell-label">' + esc(label) + '</span>' +
        '<span class="toks">' + tokensAt(i, true) + '</span></div>');
    }
    for (var j = 0; j < 24; j++) {
      var rs = D.ratRace[j], cc = innerCoord(j);
      cells.push('<div class="cell ratcell ' + RAT_CLASS[rs.type] + '" data-rat="' + j + '" style="grid-row:' + cc[0] + ';grid-column:' + cc[1] + '" aria-label="' + esc(ratTip(rs)) + '">' +
        '<span class="cell-num">' + (j + 1) + '</span><span class="cell-ico">' + RAT_ICON[rs.type] + '</span><span class="cell-label">' + esc(rs.label) + '</span>' +
        '<span class="toks">' + tokensAt(j, false) + '</span></div>');
    }
    var centerClass = 'board-center' + (state.players[state.cur].stage === 'fast-track' ? ' fast-center' : '');
    cells.push('<div class="' + centerClass + '" style="grid-row:5 / span 5;grid-column:5 / span 5">' + centerHTML() + '</div>');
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

  /* ----------------------------- 格子说明气泡 ----------------------------- */
  var TIP_RAT_RULES = {
    opportunity: [
      '停在机会格时，在「小生意」和「大买卖」中二选一抽一张卡，再按卡面决定买入或放弃。',
      '小生意门槛较低；大买卖通常涉及更大的房产或企业。若抽到股票机会卡，抽卡者可以买入，其他持有该股票的人也可以按今日价卖出。',
      '已买下的房产、企业等资产不能直接卖给其他玩家；只有卡面明确注明可以转卖的机会卡，抽卡者才可将「机会」按双方议价转给他人，买家仍须立即按卡面价买入。'
    ],
    doodad: [
      '停在额外支出格，抽一张「额外支出卡」，按卡面金额立即支付。',
      '若卡面提供信用卡或分期选项，可以改选对应付款方式：「买大屏电视」可刷信用卡（信用卡负债 +$4,000，每月多付 $120）；「买新游艇」可首付 $1,000 + 游艇贷款 $17,000（每月多付 $340）。'
    ],
    payday: [
      '停在或经过银行结算日时，领取一个月的月现金流（总收入 − 总支出）。',
      '月现金流为负时改为支付相应金额；一次移动中每经过或停在银行结算日一次，结算一次。'
    ],
    market: [
      '停在市场风云格，抽一张市场风云卡并公开执行。',
      '当卡面求购某种资产时，所有符合条件的玩家都可以按卡面价格卖出，不只是抽卡者；也可以选择不卖。租客损坏、通货膨胀、企业业绩提升、有限合伙被收购等情形，按卡面自动结算。'
    ],
    charity: [
      '停在慈善事业格：可选择捐出当前总收入的 10%，之后 3 轮可以掷 2 粒骰子。',
      '不捐则本格无事发生。'
    ],
    baby: [
      '停在生孩子格：如果还没有 3 个孩子，就增加 1 个孩子，每月总支出增加你职业卡上的「每个孩子支出」。',
      '最多 3 个孩子；已经有 3 个孩子时，再停在孩子格不再增加。'
    ],
    downsized: [
      '停在失业格：立即支付当前总支出，并停赛 2 轮。',
      '如果现金不够，会自动向银行借入 $1,000 的整数倍（月息 10%）；已有的慈善双骰次数同时清零。'
    ]
  };
  var TIP_FAST_RULES = {
    cashflow_day: [
      '停在或经过「月现金流量日」时，领取当前的「现金流量日」收入。',
      '当前收入 = 进入快车道时的初始「现金流量日」收入 + 之后买下的企业每月带来的现金流。一次移动中每经过或停在现金流量日一次，领取一次。'
    ],
    charity: [
      '快车道慈善事业：可选择捐出 $100,000。',
      '捐款后，之后每个回合都可以自由选择掷 1、2 或 3 粒骰子；不捐则本格无事发生。'
    ],
    taxAudit: [
      '停在税务审计格：立即支付手头现金的一半（向下取整）。'
    ],
    lawsuit: [
      '停在官司格：立即支付手头现金的一半（向下取整）。'
    ],
    divorce: [
      '停在离婚格：立即失去全部现金。'
    ]
  };
  var TIP_FAST_TITLES = {
    cashflow_day: '现金日（月现金流量日）',
    charity: '慈善事业',
    taxAudit: '税务审计',
    lawsuit: '官司',
    divorce: '离婚'
  };
  var tipPop = null, tipCell = null, tipKey = null;

  function buildCellTip(cell) {
    var tip = { kicker: '', title: '', sub: '', badges: [], facts: [], sections: [] };
    if (cell.hasAttribute('data-rat')) {
      var i = +cell.getAttribute('data-rat'), rs = D.ratRace[i];
      tip.kicker = '老鼠赛跑 · 第 ' + (i + 1) + ' 格';
      tip.title = rs.label;
      tip.sections.push({ label: '规则', paras: TIP_RAT_RULES[rs.type] || ['这个格子的规则说明暂缺。'] });
      return tip;
    }
    var j = +cell.getAttribute('data-ft'), s = D.fastTrack[j];
    tip.kicker = '快车道 · 第 ' + (j + 1) + ' 格';
    if (s.type === 'business') {
      var takenId = state.ftTaken ? state.ftTaken[j] : undefined;
      var owner = takenId === undefined ? null : state.players[takenId];
      tip.title = s.name;
      tip.sub = s.en || '';
      tip.badges = ['企业投资', owner ? '已被 ' + owner.name + ' 买走' : '尚未被买走'];
      if (s.special && s.special.kind === 'ipo') {
        tip.facts = [
          ['投入', money(s.cost)],
          ['成功回报', money(s.special.cash)],
          ['成功概率', Math.round((7 - s.special.min) / 6 * 100) + '%']
        ];
      } else if (s.special) {
        tip.facts = [
          ['总价', money(s.cost)],
          ['成功月现金流', '+' + money(s.special.cf)],
          ['成功概率', Math.round((7 - s.special.min) / 6 * 100) + '%']
        ];
      } else {
        tip.facts = [
          ['总价', money(s.cost)],
          ['月现金流', '+' + money(s.cf)],
          ['年化 ROI', s.roi || '—']
        ];
      }
      tip.sections.push({ label: '规则', paras: [
        '停在尚未被买走的企业格，可以按总价全款买下；快车道不能向银行贷款。',
        '买下后，企业带来的月现金流会计入你的「现金流量日」收入。每个企业只能被一名玩家买下；已被买走的格子再次踩到不会触发购买。'
      ] });
      var effect = String(s.note || '').replace(/[；;]+$/, '');
      var detail;
      if (s.special && s.special.kind === 'ipo') detail = '「' + s.name + '」是股票 IPO 投资：' + effect + '。';
      else if (s.special) detail = '「' + s.name + '」需要掷骰决定收益：' + effect + '。';
      else detail = '「' + s.name + '」是一项企业投资：总价 ' + money(s.cost) + '，买下后每月现金流 +' + money(s.cf) + '，年化 ROI ' + (s.roi || '—') + '。';
      tip.sections.push({ label: '具体内容', paras: [detail] });
      return tip;
    }
    if (s.type === 'dream') {
      var d = G.dreamById(s.dreamId) || { name: '未知梦想', en: '', desc: '', cost: 0, id: s.dreamId };
      var price = G.dreamPrice(state, s.dreamId);
      var owners = [];
      for (var k = 0; k < state.players.length; k++) if (state.players[k].dream === s.dreamId) owners.push(state.players[k].name);
      tip.title = d.name;
      tip.sub = d.en || '';
      tip.badges = price > d.cost ? ['梦想', '价格已上涨'] : ['梦想'];
      tip.facts = [
        ['当前价格', money(price)],
        ['梦想归属', owners.length ? owners.join('、') : '未认领']
      ];
      tip.sections.push({ label: '规则', paras: [
        '这是快车道的梦想格。每位玩家开局会选定一个梦想；停在属于自己的梦想格，可以支付当前价格买下它并立即获胜。',
        '停在别人的梦想格，对方的梦想价格 +$150,000；如果还没有人选这个梦想，则不触发效果。买梦想不能贷款，现金不足时无法买下。'
      ] });
      if (d.desc) tip.sections.push({ label: '梦想介绍（卡面原文）', paras: [d.desc] });
      return tip;
    }
    tip.title = TIP_FAST_TITLES[s.type] || s.type;
    tip.sections.push({ label: '规则', paras: TIP_FAST_RULES[s.type] || ['这个格子的规则说明暂缺。'] });
    return tip;
  }

  function tipPopoverHTML(tip) {
    var h = '<div class="cell-pop-kicker">' + esc(tip.kicker) + '</div>' +
      '<div class="cell-pop-title">' + esc(tip.title) + '</div>';
    if (tip.sub) h += '<div class="cell-pop-sub">' + esc(tip.sub) + '</div>';
    if (tip.badges.length) h += '<div class="cell-pop-badges">' + tip.badges.map(function (b) { return '<span class="cell-pop-badge">' + esc(b) + '</span>'; }).join('') + '</div>';
    if (tip.facts.length) h += '<div class="cell-pop-facts">' + tip.facts.map(function (f) {
      return '<div class="cell-pop-fact"><span>' + esc(f[0]) + '</span><b>' + esc(f[1]) + '</b></div>';
    }).join('') + '</div>';
    for (var i = 0; i < tip.sections.length; i++) {
      var sec = tip.sections[i];
      h += '<div class="cell-pop-section"><div class="cell-pop-label">' + esc(sec.label) + '</div>' +
        sec.paras.map(function (p) { return '<p>' + esc(p) + '</p>'; }).join('') + '</div>';
    }
    return h;
  }

  function positionCellPopover(cell) {
    if (!tipPop || !tipCell) return;
    var margin = 10, gap = 12;
    var r = cell.getBoundingClientRect();
    var vw = document.documentElement.clientWidth || window.innerWidth;
    var vh = window.innerHeight || document.documentElement.clientHeight;
    var bar = document.querySelector('.topbar');
    var safeTop = margin;
    if (bar) { var br = bar.getBoundingClientRect(); if (br.bottom > 0) safeTop = Math.max(margin, br.bottom + 8); }
    tipPop.style.maxHeight = Math.max(180, vh - safeTop - margin) + 'px';
    var pw = tipPop.offsetWidth, ph = tipPop.offsetHeight;
    var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    var centeredLeft = Math.max(margin, Math.min(vw - margin - pw, cx - pw / 2));
    var sideTop = Math.max(safeTop, Math.min(vh - margin - ph, cy - ph / 2));
    var above = r.top - gap - ph, below = r.bottom + gap;
    var left = centeredLeft, top = above, placement = 'above';
    if (above >= safeTop) {
      placement = 'above'; top = above;
    } else if (below + ph <= vh - margin) {
      placement = 'below'; top = below;
    } else if (r.right + gap + pw <= vw - margin) {
      placement = 'right'; left = r.right + gap; top = sideTop;
    } else if (r.left - gap - pw >= margin) {
      placement = 'left'; left = r.left - gap - pw; top = sideTop;
    } else {
      // 屏幕太小、四周都放不下时，选择空间较大的一侧，并限制气泡高度让内容在气泡内滚动。
      var roomAbove = r.top - safeTop - gap, roomBelow = vh - margin - r.bottom - gap;
      if (roomBelow >= roomAbove) {
        placement = 'below';
        tipPop.style.maxHeight = Math.max(120, Math.min(ph, roomBelow)) + 'px';
        ph = tipPop.offsetHeight;
        top = r.bottom + gap;
      } else {
        placement = 'above';
        tipPop.style.maxHeight = Math.max(120, Math.min(ph, roomAbove)) + 'px';
        ph = tipPop.offsetHeight;
        top = r.top - gap - ph;
      }
    }
    if (top + ph > vh - margin) top = vh - margin - ph;
    if (top < safeTop) top = safeTop;
    tipPop.style.left = Math.round(left + window.scrollX) + 'px';
    tipPop.style.top = Math.round(top + window.scrollY) + 'px';
    tipPop.style.setProperty('--arrow-left', Math.round(Math.max(16, Math.min(pw - 16, cx - left))) + 'px');
    tipPop.style.setProperty('--arrow-top', Math.round(Math.max(16, Math.min(ph - 16, cy - top))) + 'px');
    tipPop.setAttribute('data-placement', placement);
  }

  function showCellPopover(cell) {
    closeCellPopover();
    var tip = buildCellTip(cell);
    tipCell = cell;
    tipKey = cell.hasAttribute('data-rat') ? '.board .cell[data-rat="' + cell.getAttribute('data-rat') + '"]' : '.board .cell[data-ft="' + cell.getAttribute('data-ft') + '"]';
    tipPop = document.createElement('div');
    tipPop.className = 'cell-tip-popover';
    tipPop.id = 'cellTipPopover';
    tipPop.setAttribute('role', 'dialog');
    tipPop.setAttribute('aria-label', '格子说明');
    tipPop.innerHTML = '<button type="button" class="cell-pop-close" aria-label="关闭说明">×</button>' +
      '<div class="cell-tip-scroll">' + tipPopoverHTML(tip) + '</div>';
    document.body.appendChild(tipPop);
    cell.classList.add('cell-tip-open');
    positionCellPopover(cell);
  }

  function closeCellPopover() {
    var had = false;
    if (tipPop) {
      if (tipPop.parentNode) tipPop.parentNode.removeChild(tipPop);
      tipPop = null; had = true;
    }
    if (tipCell) {
      tipCell.classList.remove('cell-tip-open');
      tipCell = null; had = true;
    }
    tipKey = null;
    return had;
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
        (ONLINE ? '<div class="center-wait">等待房主开始下一局…</div>' : '<button class="btn primary" data-act="restart">再来一局</button>');
    }
    var p = state.players[state.cur];
    var mine = !ONLINE || (online.me && p.id === online.me.pid);
    var h = '<div class="center-kicker">' + (p.stage === 'fast-track' ? 'FAST TRACK · 快车道' : 'RAT RACE · 老鼠赛跑') + '</div>';
    h += '<div class="center-name" style="color:' + p.color + '">' + esc(p.name) + '<span class="center-sub">' + esc(p.career) + ' · ' + (p.isBot ? '机器人' : (mine ? '你的回合' : '等待操作')) + '</span></div>';
    h += '<div class="center-cash"><small>现金</small>' + money(p.cash) + '</div>';
    h += '<div class="center-stats"><span>月现金流 <b>' + (G.monthlyCashflow(p) >= 0 ? '+' : '') + money(G.monthlyCashflow(p)) + '</b></span>' +
      '<span>非工资 <b>' + money(G.passiveIncome(p)) + '</b></span><span>总支出 <b>' + money(G.totalExpenses(p)) + '</b></span></div>';
    if (p.stage === 'fast-track') {
      h += '<div class="center-ft">现金流量日 <b>' + money(G.ftIncome(p)) + '</b> <span class="dim">目标 ' + money(p.ftInitial + 50000) + '</span></div>';
    }
    h += '<div class="center-dice">' + diceHTML() + '</div>';
    if (ui.busy || (ONLINE && online.pending)) {
      h += '<div class="center-wait"><span class="dots"><i></i><i></i><i></i></span>' + (p.isBot ? '机器人正在行动…' : '正在同步…') + '</div>';
      return h;
    }
    if (p.isBot) { h += '<div class="center-wait">' + (ui.aiPaused ? '⏸ 卡片已停住，看完后点底部「看完了，继续」' : '<span class="dots"><i></i><i></i><i></i></span>机器人正在思考…') + '</div>'; return h; }
    if (ONLINE && !mine) { h += '<div class="center-wait">等待 ' + esc(p.name) + ' 行动…</div>'; return h; }
    if (ONLINE && online.reaction) { h += '<div class="center-wait">请先处理弹窗中的卖出决定…</div>'; return h; }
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
          '<li><b>机会</b>：二选一抽「小生意」或「大买卖」。小生意 ≤ $5,000，大买卖 $6,000 起。已买下的资产不能直接卖给其他玩家；仅卡面写明可转卖的机会可由抽卡者议价转让，买家须立即按卡面价买入。</li>' +
          '<li><b>转卖机会</b>：卡面写有 “Use this yourself or sell to another player.” 的 51 张房产/企业机会卡，抽卡者可在自己的卡面点「转卖机会…」，选择买家并报价；买方可接受、拒绝或还价，反复议价直到成交。成交时买方先付转卖价给抽卡者，再按卡面首付立即买下资产；首付不足会按规则自动贷款。</li>' +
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
    var onlineFoot = '';
    if (ONLINE) {
      onlineFoot = (online.me && online.me.isHost)
        ? '<button class="btn ghost" data-act="onlineTerminate">终止本局，回大厅</button>'
        : '<button class="btn ghost" data-act="netLeave">退出房间</button>';
    }
    return '<div class="overlay"><div class="modal dreammodal" role="dialog" aria-modal="true">' +
      '<div class="modal-kicker">DREAM BOARD · 选择你的目标</div><h2>' + esc(p.name) + '，选择你的梦想</h2>' +
      '<p class="muted">把奶酪放在快车道的梦想格上。将来停在自己的梦想格并买下它，就赢下这场游戏。所有梦想 $150,000。</p>' +
      '<div class="dreamgrid">' + D.dreams.map(function (d) {
        return '<button class="dreambtn" data-act="pickDream" data-id="' + d.id + '"><b>' + esc(d.name) + '</b><span>' + money(d.cost) + '</span><small>' + esc(d.desc.slice(0, 46)) + (d.desc.length > 46 ? '…' : '') + '</small></button>';
      }).join('') + '</div>' +
      '<div class="modalfoot"><button class="btn ghost" data-act="randomDream">随机选一个</button>' + onlineFoot + '</div></div></div>';
  }

  /* ----------------------------- 转卖机会 ----------------------------- */
  function suggestResalePrice(card, buyer) {
    var cf = Number(card && card.cf) || 0;
    if (cf <= 0) return 0;
    var price = Math.max(100, Math.round(cf * 6 / 100) * 100);
    // 默认报价不要超过买家现有现金；先给一个容易谈成的礼貌价。
    if (buyer && buyer.cash < price) price = Math.max(0, Math.floor(buyer.cash * 0.5 / 100) * 100);
    return price;
  }

  function tradeCardFactsHTML(c) {
    return '<div class="card-top">' + (c.type === 'business' ? '🏭 ' : '🏠 ') + esc(c.name) + '</div>' +
      '<p class="carddesc">' + esc(c.desc || '') + '</p>' +
      '<div class="cardnums"><div><span>总成本</span><b>' + money(c.cost) + '</b></div><div><span>首期支付</span><b>' + money(c.down) + '</b></div>' +
      '<div><span>抵押贷款</span><b>' + money(c.mortgage || 0) + '</b></div>' +
      '<div><span>月现金流</span><b class="' + (c.cf < 0 ? 'neg' : 'pos') + '">' + (c.cf >= 0 ? '+' : '') + money(c.cf) + '</b></div></div>';
  }

  function tradeViewerRole(t) {
    if (!ONLINE) return 'respond';
    if (!online.me) return 'observer';
    var pid = online.me.pid;
    if (pid === t.sellerPid) return t.proposedBy === 'buyer' ? 'respond' : 'wait';
    if (pid === t.buyerPid) return t.proposedBy === 'seller' ? 'respond' : 'wait';
    return 'observer';
  }

  function tradeDraftHTML(pd) {
    var c = pd.card;
    var buyers = G.tradeBuyerList(state);
    var wanted = ui.tradeDraft && ui.tradeDraft.buyerPid !== undefined ? ui.tradeDraft.buyerPid : -1;
    var hasWanted = buyers.some(function (p) { return p.id === wanted; });
    var selected = hasWanted ? wanted : (buyers[0] ? buyers[0].id : -1);
    var selectedBuyer = buyers.filter(function (p) { return p.id === selected; })[0] || null;
    var price = ui.tradeDraft && ui.tradeDraft.price !== undefined ? ui.tradeDraft.price : suggestResalePrice(c, selectedBuyer);
    var opts = buyers.map(function (p) {
      return '<option value="' + p.id + '"' + (p.id === selected ? ' selected' : '') + '>' + esc(p.name) + ' · 现金 ' + money(p.cash) + '</option>';
    }).join('');
    return '<div class="overlay"><div class="modal tradecardmodal" role="dialog" aria-modal="true">' +
      '<div class="modal-kicker">RESELL THE OPTION · 转卖机会</div>' +
      tradeCardFactsHTML(c) +
      '<div class="tradebox"><h3>把购买权转让给谁？</h3>' +
      '<p class="muted">卡面明确允许：这张机会卡可以自用，也可以按双方谈好的价格，把“购买这个投资的机会”转给另一位老鼠赛跑中的玩家。</p>' +
      '<div class="tradefields"><label>买家<select id="tradeBuyer">' + opts + '</select></label>' +
      '<label>转卖价 $<input id="tradePriceInput" type="number" min="0" step="100" value="' + esc(price) + '"></label></div>' +
      '<p class="trade-rule-note">买方接受后先付你转卖价，再按卡面首付买下资产；如果买方现金不够首付，会按现有规则向银行贷款。对方也可以拒绝或还价。</p>' +
      '<div class="modalfoot"><button class="btn primary" data-act="tradeOfferSend">发送报价</button>' +
      '<button class="btn ghost" data-act="tradeDraftCancel">返回</button></div></div></div></div>';
  }

  function tradeHTML(t) {
    var c = state.pending.card, seller = state.players[t.sellerPid], buyer = state.players[t.buyerPid];
    if (!seller || !buyer) return '';
    var role = tradeViewerRole(t);
    var responderPid = G.tradeResponderPid(state), responder = state.players[responderPid];
    var down = c.down || 0, price = t.price;
    var after = buyer.cash - price;
    var shortfall = Math.max(0, down - after);
    var loan = shortfall > 0 ? Math.ceil(shortfall / 1000) * 1000 : 0;
    var interest = Math.round(loan * 0.1);
    var proposedBySeller = t.proposedBy === 'seller';
    var priceLabel = proposedBySeller ? seller.name + ' 的报价' : buyer.name + ' 的还价';
    var h = '<div class="overlay"><div class="modal tradecardmodal" role="dialog" aria-modal="true">' +
      '<div class="modal-kicker">NEGOTIATING · 转卖机会议价</div>' +
      tradeCardFactsHTML(c) +
      '<div class="tradebox"><div class="traderow"><span>卖方 · 抽卡者</span><b>' + esc(seller.name) + '</b></div>' +
      '<div class="traderow"><span>买方</span><b>' + esc(buyer.name) + '</b></div>' +
      '<div class="tradeprice"><span>' + esc(priceLabel) + '</span><strong>' + money(price) + '</strong></div>' +
      '<div class="traderow"><span>买方现有现金</span><b>' + money(buyer.cash) + '</b></div></div>';
    if (role === 'respond') {
      var buyerResponding = responderPid === t.buyerPid;
      h += '<p class="tradeask">' + (buyerResponding
        ? '<b>' + esc(buyer.name) + '</b>，是否接受这个转卖报价？接受后，你要付给卖方 <b>' + money(price) + '</b>，再付卡面首付 <b>' + money(down) + '</b> 买下「' + esc(c.name) + '」。'
        : '<b>' + esc(seller.name) + '</b>，是否接受 <b>' + esc(buyer.name) + '</b> 的还价？接受后，买方付你 <b>' + money(price) + '</b>，并立即以卡面首付买下「' + esc(c.name) + '」。') + '</p>';
      if (loan > 0) h += '<p class="warnline">买方付完转卖价后，首付还差 ' + money(shortfall) + '；成交会自动向银行借 ' + money(loan) + '（月息 10%，每月利息 +' + money(interest) + '）。</p>';
      else h += '<p class="muted">买方现金足够：付完转卖价和首付后，还能剩 ' + money(after - down) + '。</p>';
      h += '<div class="tradeactions"><button class="btn primary" data-act="tradeAccept">接受，成交</button>' +
        '<button class="btn ghost" data-act="tradeReject">拒绝</button></div>' +
        '<div class="tradecounter"><label for="tradeCounterPrice">另提一个价格 $</label><input id="tradeCounterPrice" type="number" min="0" step="100" value="' + t.price + '">' +
        '<button class="btn gold" data-act="tradeCounter">还价</button></div>' +
        '<p class="trade-rule-note">' + (buyerResponding ? '接受后由你作为买方买下资产，卖方取得转卖价。' : '接受后买方买下资产，你取得转卖价。') +
        '还价会发回给对方，由对方接受、拒绝或继续还价。</p>';
    } else if (role === 'wait') {
      var waitOther = online.me.pid === t.sellerPid ? buyer : seller;
      var cancelLabel = online.me.pid === t.sellerPid ? '撤回报价' : '撤回还价';
      h += '<div class="trade-wait-note">⏳ 等待 <b>' + esc(waitOther.name) + '</b> ' + (proposedBySeller ? '考虑你的报价' : '回应你的还价') + '…</div>' +
        '<p class="muted">对方可以接受、拒绝或还价。在对方回应前，你可以撤回并重新决定。</p>' +
        '<div class="modalfoot"><button class="btn ghost" data-act="tradeCancel">' + cancelLabel + '</button></div>';
    } else {
      h += '<div class="trade-wait-note">👀 正在协商：' + esc(seller.name) + ' 与 ' + esc(buyer.name) + ' 正在议价，等待 <b>' + esc(responder ? responder.name : '') + '</b> ' +
        (proposedBySeller ? '回应卖方报价' : '回应买方还价') + '…</div>' +
        '<p class="muted">只有买卖双方可以接受、拒绝或还价；你目前是旁听。</p>';
    }
    h += '</div></div>';
    return h;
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
        if (pd.trade) return tradeHTML(pd.trade);
        if (ui.tradeDraft) return tradeDraftHTML(pd);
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
          var canResell = G.dealCanResell(c);
          var tradeBuyers = canResell ? G.tradeBuyerList(state) : [];
          body = '<div class="card-top">' + (c.type === 'business' ? '🏭 ' : '🏠 ') + esc(c.name) + '</div><p class="carddesc">' + esc(c.desc || '') + '</p>' +
            '<div class="cardnums"><div><span>总成本</span><b>' + money(c.cost) + '</b></div><div><span>首期支付</span><b>' + money(c.down) + '</b></div><div><span>抵押贷款</span><b>' + money(c.mortgage || 0) + '</b></div>' +
            '<div><span>月现金流</span><b class="' + (c.cf < 0 ? 'neg' : 'pos') + '">' + (c.cf >= 0 ? '+' : '') + money(c.cf) + '</b></div></div>' +
            (cur().cash < c.down ? '<p class="warnline">现金不够付首付（差 ' + money(c.down - cur().cash) + '）—— 买入会自动向银行借 $1,000 整数倍的贷款（月息 10%）</p>' : '') +
            (canResell ? '<p class="tradehintline">💬 卡面允许“自用或转卖给其他玩家”。' + (tradeBuyers.length ? '可以把购买权按双方议价转让给另一位玩家。' : '当前没有可接手的其他玩家。') + '</p>' : '') +
            '<div class="modalfoot"><button class="btn primary" data-act="buyDeal">买下（付首付 ' + money(c.down) + '）</button>' +
            (tradeBuyers.length ? '<button class="btn gold" data-act="tradeDraft">转卖机会…</button>' : '') +
            '<button class="btn ghost" data-act="passDeal">放弃</button></div>';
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
          if (!elig.length) return '<div class="overlay"><div class="modal">' + head + '<p class="muted">目前没有玩家持有符合条件的资产。</p><div class="modalfoot"><button class="btn primary" data-act="marketSkip">知道了，关闭卡片</button></div></div></div>';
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
    if (!state) { closeCellPopover(); renderSetup(); return; }
    if (dreamQueue.length) { closeCellPopover(); app.innerHTML = dreamPickHTML(); return; }
    var keepTipKey = tipPop ? tipKey : null;
    app.innerHTML = gameHTML();
    if (keepTipKey) {
      var freshTipCell = app.querySelector(keepTipKey);
      if (freshTipCell) {
        if (tipCell) tipCell.classList.remove('cell-tip-open');
        tipCell = freshTipCell;
        tipCell.classList.add('cell-tip-open');
        positionCellPopover(tipCell);
      } else closeCellPopover();
    }
    var ls = document.getElementById('logscroll');
    if (ls) ls.scrollTop = ls.scrollHeight;
  }

  function gameHTML() {
    var p = state.players[state.cur];
    var h = '<div class="game-shell">';
    h += '<header class="topbar"><div class="brand"><span class="brand-mark">C</span><div class="brand-text"><b>CASHFLOW <i>101</i></b><small>富爸爸 · 现金流</small></div></div>' +
      '<div class="turnbar"><span class="pill">第 ' + state.round + ' 轮</span><span>轮到</span><b style="color:' + p.color + '">' + esc(p.name) + '</b>' +
      (p.stage === 'fast-track' ? '<span class="pill fastpill">快车道</span>' : '<span class="pill ratpill">老鼠赛跑</span>') + '</div>' +
      '<div class="topactions">' + (ONLINE ? '<span class="pill roompill" id="netStatus"><i class="netdot"></i>房间 ' + esc(online.code) + '</span>' : '') +
      '<button class="btn tiny" data-act="cycleSpeed">节奏：' + (ui.speed >= 2 ? '快' : ui.speed <= 0.5 ? '慢' : '正常') + '</button>' +
      '<button class="btn tiny" data-act="showRules">规则</button><button class="btn tiny" data-act="openStatement" data-pid="' + state.cur + '">记录卡</button>' +
      (ONLINE ? '' : '<button class="btn tiny" data-act="restart">重开</button>') + '</div></header>';
    h += '<div class="layout"><main class="boardarea"><div class="board-frame">' + boardHTML() + '</div>' +
      '<div class="legend"><span><i class="sw rt-opp"></i>机会</span><span><i class="sw rt-mkt"></i>市场风云</span><span><i class="sw rt-doo"></i>额外支出</span><span><i class="sw rt-pay"></i>银行结算日</span>' +
      '<span><i class="sw ft-dream"></i>梦想</span><span><i class="sw ft-biz"></i>企业投资</span><span><i class="sw ft-cash"></i>现金流量日</span><span><i class="sw ft-risk"></i>审计/离婚/官司</span>' +
      '<span class="startmark">START HERE → 内圈第 1 格 · ENTER HERE → 外圈第 1 格</span></div></main>' +
      '<aside class="sidebar"><div class="sidetitle">玩家财务 <span>' + state.players.length + ' 位</span></div>' + state.players.map(playerCard).join('') +
      '<div class="aibox"><div class="aibox-title">最新 AI 决策</div>' + latestAiHTML() + '</div>' +
      '<div class="logbox"><div class="loghead">对局记录 <label><input type="checkbox" data-act="toggleLogFilter"' + (ui.logOnlyAI ? ' checked' : '') + '> 只看 AI</label></div><div class="logscroll" id="logscroll">' + logHTML() + '</div></div></aside></div>';
    h += '<div id="overlayRoot">' + overlayHTML() + '</div>';
    if (ONLINE) {
      var menuOpen = ui.modal && ui.modal.kind === 'onlineMenu';
      h += '<button type="button" class="online-fab' + (menuOpen ? ' is-open' : '') + '" data-act="onlineMenu" aria-label="' +
        (menuOpen ? '关闭对局菜单' : '打开对局菜单') + '">' + (menuOpen ? '✕ 关闭' : '⚙ 对局菜单') + '</button>';
    }
    h += '</div>';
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
      if (ui.modal.kind === 'onlineMenu') return onlineMenuHTML();
    }
    if (state.over) {
      var w = state.winner === null ? null : state.players[state.winner];
      var again = ONLINE
        ? (online.me && online.me.isHost
          ? '<button class="btn primary" data-act="onlineRematch">再来一局</button>'
          : '<div class="online-wait-note">等待房主开始下一局…</div>')
        : '<button class="btn primary" data-act="restart">再来一局</button>';
      return '<div class="overlay"><div class="modal winmodal" role="dialog" aria-modal="true"><div class="trophy">' + (w ? '🏆' : '💀') + '</div>' +
        '<h2>' + (w ? esc(w.name) + ' 获胜！' : '全员出局') + '</h2><p class="muted">第 ' + state.round + ' 轮' + (w ? ' · ' + esc(w.career) : '') + '</p>' +
        '<div class="modalfoot">' + again + '</div></div></div>';
    }
    if (ONLINE && online.reaction) return onlineReactionHTML();
    if (ONLINE && state.pending && state.pending.trade) return pendingHTML();
    var ph = pendingHTML();
    if (ph && ONLINE) {
      if (!onlineCanAct()) return onlineReadonlyOverlay(ph);
      return ph;
    }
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

  /* ----------------------------- 联机模式 ----------------------------- */
  var toastTimer = null;
  function showOnlineToast(text, tone) {
    var el = document.getElementById('onlineToast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'onlineToast';
      el.className = 'online-toast';
      el.setAttribute('role', 'status');
      document.body.appendChild(el);
    }
    el.textContent = text;
    el.className = 'online-toast show' + (tone === 'error' ? ' is-error' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.className = 'online-toast'; }, 3600);
  }

  function onlineCleanName(v) {
    return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 12);
  }
  function onlineCleanCode(v) { return String(v == null ? '' : v).trim().toUpperCase(); }
  function onlineInviteUrl(code) {
    var origin = location.origin;
    var localHost = /^(localhost|127\.0\.0\.1|\[?::1\]?)$/i.test(location.hostname || '');
    if (localHost && online.room && online.room.lanUrls && online.room.lanUrls.length) origin = online.room.lanUrls[0];
    return origin + location.pathname + '?room=' + encodeURIComponent(code || online.code);
  }
  function onlineTokenKey(code) { return ONLINE_TOKEN_PREFIX + code; }
  function readOnlineToken(code) { try { return localStorage.getItem(onlineTokenKey(code)) || ''; } catch (e) { return ''; } }
  function saveOnlineToken(code, token) { try { localStorage.setItem(onlineTokenKey(code), token); } catch (e) {} }
  function clearOnlineToken(code) { try { localStorage.removeItem(onlineTokenKey(code)); } catch (e) {} }
  function readOnlineName() { try { return localStorage.getItem(ONLINE_NAME_KEY) || ''; } catch (e) { return ''; } }
  function saveOnlineName(name) { try { localStorage.setItem(ONLINE_NAME_KEY, name); } catch (e) {} }
  function setBrowserRoom(code) {
    try { history.replaceState(null, '', code ? '?room=' + encodeURIComponent(code) : location.pathname); } catch (e) {}
  }

  function onlineCanAct() {
    if (!ONLINE || !online.room || online.room.stage !== 'playing' || !state || state.over || !online.me) return false;
    if (online.reaction || online.pending) return false;
    var p = state.players[state.cur];
    return !!(p && !p.isBot && p.id === online.me.pid);
  }

  function onlineCanSubmit(action) {
    if (!ONLINE || !online.room || online.room.stage !== 'playing' || !state || state.over || !online.me || online.pending) return false;
    if (online.reaction) return action === 'reaction' && online.reaction.decisionPid === online.me.pid;
    var p = state.players[state.cur];
    return !!(p && !p.isBot && p.id === online.me.pid);
  }

  function updateNetStatus() {
    var lobby = document.getElementById('lobbyNetStatus');
    if (lobby) {
      lobby.classList.toggle('offline', !online.connected);
      var txt = lobby.querySelector('.nettext');
      if (txt) txt.textContent = online.connected ? '实时连接正常' : '连接中断，正在重连…';
    }
    var pill = document.getElementById('netStatus');
    if (pill) pill.classList.toggle('offline', !online.connected);
  }

  async function requestOnlineJson(method, url, body) {
    var opts = { method: method, headers: {} };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    var res;
    try { res = await fetch(url, opts); }
    catch (e) { throw new Error('连接不上房间服务，请确认服务已启动'); }
    var data = null;
    try { data = await res.json(); } catch (e) {}
    if (!res.ok || !data || data.ok === false) {
      var err = new Error((data && data.error) || ('请求失败（' + res.status + '）'));
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function postOnlineAction(action, payload) {
    if (!online.code || !online.token) return Promise.reject(new Error('尚未加入房间'));
    var body = {};
    if (payload) for (var k in payload) body[k] = payload[k];
    body.token = online.token;
    body.action = action;
    return requestOnlineJson('POST', '/api/rooms/' + encodeURIComponent(online.code) + '/action', body);
  }

  function closeOnlineEvents() {
    if (online.es) { try { online.es.close(); } catch (e) {} online.es = null; }
  }

  function openOnlineEvents() {
    closeOnlineEvents();
    if (!online.code || !online.token) return;
    var es = new EventSource('/api/rooms/' + encodeURIComponent(online.code) + '/events?token=' + encodeURIComponent(online.token));
    online.es = es;
    online.connected = false;
    es.onopen = function () {
      if (online.es !== es) return;
      online.connected = true;
      updateNetStatus();
    };
    es.addEventListener('snapshot', function (ev) {
      if (online.es !== es) return;
      var snap;
      try { snap = JSON.parse(ev.data); } catch (e) { return; }
      if (snap && snap.room) applyOnlineSnapshot(snap);
    });
    es.onerror = function () {
      if (online.es !== es) return;
      // 断线后 EventSource 会自行重连；保留当前画面，不把玩家踢回首页。
      online.connected = false;
      updateNetStatus();
    };
  }

  function applyOnlineSnapshot(snap) {
    online.room = snap.room;
    online.me = snap.me;
    online.code = snap.room.code;
    online.reaction = snap.reaction || null;
    online.dreamQueue = snap.dreamQueue || [];
    online.pending = false;
    online.loading = false;
    online.error = '';
    online.connected = true;
    ui.busy = false;
    ui.anim = null;
    ui.diceFaces = null;
    ui.aiPaused = false;
    ui.tradeDraft = null;
    if (snap.room.stage === 'lobby') {
      state = null;
      dreamQueue = [];
      ui.modal = null;
    } else if (snap.room.stage === 'dream') {
      state = snap.state;
      dreamQueue = [];
      ui.modal = null;
    } else {
      state = snap.state;
      dreamQueue = [];
      if (ui.modal && (ui.modal.kind === 'loan' || ui.modal.kind === 'repay') && !onlineCanAct()) ui.modal = null;
    }
    renderOnlineView();
  }

  function renderOnlineView() {
    updateNetStatus();
    if (!online.room) { renderOnlineLanding(); return; }
    if (online.room.stage === 'lobby') { renderOnlineLobby(); return; }
    if (online.room.stage === 'dream') {
      var first = online.dreamQueue && online.dreamQueue[0];
      if (first === online.me.pid) {
        dreamQueue = [online.me.pid];
        render();
      } else {
        dreamQueue = [];
        app.innerHTML = onlineDreamWaitHTML(online.room, online.dreamQueue || []);
      }
      updateNetStatus();
      return;
    }
    render();
    updateNetStatus();
  }

  function onlineLandingHTML() {
    var busy = online.loading;
    var err = online.error ? '<div class="online-error" role="alert">' + esc(online.error) + '</div>' : '';
    return '<main class="setup online-setup">' +
      '<section class="hero"><div class="kicker">ONLINE TABLE · 同一 Wi-Fi 联机</div>' +
      '<div class="brandline"><div class="logo">C</div><h1>CASHFLOW <span>101</span></h1></div>' +
      '<div class="hero-cn">富爸爸 · 现金流</div>' +
      '<p class="lede">各自拿一台设备，<br>坐在同一张<em>现金流桌子</em>旁。</p>' +
      '<div class="features"><div><b>2–6 人</b><span>朋友、家人或机器人同桌</span></div><div><b>4 位房间号</b><span>免注册 · 一个链接就能加入</span></div><div><b>实时同步</b><span>卡牌公开 · 服务端统一裁判</span></div></div>' +
      '<p class="footnote">本机联机房间服务 · 仅在受信任的同一 Wi-Fi 使用</p></section>' +
      '<section class="setuppanel online-panel"><div class="panelhead"><h2>网络对战</h2><span>本机房间服务</span></div>' +
      '<div class="online-form">' +
      '<label class="online-field"><span>你的昵称</span><input id="onlineName" data-online-field="name" type="text" maxlength="12" autocomplete="nickname" value="' + esc(online.name) + '"' + (busy ? ' disabled' : '') + '></label>' +
      '<button class="btn primary startbtn" data-act="netCreate"' + (busy ? ' disabled' : '') + '>' + (busy ? '连接中…' : '创建新房间 →') + '</button>' +
      '<div class="online-or"><span>已经有房间号？</span></div>' +
      '<div class="online-joinrow"><input id="onlineCode" data-online-field="code" type="text" maxlength="8" placeholder="4 位房间号" autocomplete="off" autocapitalize="characters" value="' + esc(online.joinCode) + '"' + (busy ? ' disabled' : '') + '><button class="btn gold" data-act="netJoin"' + (busy ? ' disabled' : '') + '>加入房间</button></div>' +
      err +
      '<div class="online-help">同一 Wi-Fi 下的电脑或手机都能加入。免注册，最多 6 位；房主可补机器人。<br>卡牌、现金、资产与决定对房间内所有人公开。</div>' +
      '<a class="online-offline-link" href="index.html">不同网络？先玩单机版 →</a>' +
      '</div></section></main>';
  }

  function renderOnlineLanding() {
    state = null;
    dreamQueue = [];
    online.room = null;
    online.me = null;
    online.reaction = null;
    online.dreamQueue = [];
    app.innerHTML = onlineLandingHTML();
  }

  function renderOnlineLobby() {
    var room = online.room, me = online.me;
    if (!room || !me) { renderOnlineLanding(); return; }
    var isHost = !!me.isHost;
    var invite = onlineInviteUrl(room.code);
    var members = room.members.map(function (m) {
      var role = m.isBot ? '🤖 机器人' : (m.connected ? (m.isHost ? '👑 房主' : '🧑 玩家') : '⚪ 暂离');
      return '<div class="online-member' + (m.pid === me.pid ? ' is-me' : '') + (m.connected ? '' : ' is-offline') + '">' +
        '<span class="dot" style="background:' + PLAYER_COLORS[m.pid % 6] + '"></span>' +
        '<b>' + esc(m.name) + '</b>' + (m.pid === me.pid ? '<span class="tag cur">你</span>' : '') +
        '<span class="tag">' + role + '</span>' +
        (isHost && m.pid !== me.pid && (m.isBot || !m.connected) ? '<button class="btn tiny online-removebot" data-act="netRemoveBot" data-pid="' + m.pid + '"' + (online.pending ? ' disabled' : '') + '>移除</button>' : '') +
        '</div>';
    }).join('');
    var enough = room.members.length >= room.minPlayers;
    var missing = Math.max(0, room.minPlayers - room.members.length);
    var hostBar = '<div class="online-hostbar"><button class="btn tiny" data-act="netAddBot"' + (isHost && room.members.length < room.maxPlayers && !online.pending ? '' : ' disabled') + '>＋ 添加机器人</button><span class="muted">' +
      (isHost ? '机器人由服务端自动行动 · 至少 ' + room.minPlayers + ' 位' : '等候房主开始游戏…') + '</span></div>';
    var startArea = isHost
      ? '<button class="btn primary startbtn" data-act="netStart"' + (enough && !online.pending ? '' : ' disabled') + '>开始游戏 →</button>' +
        (enough ? '<div class="online-hint">开局后所有人进入选梦想阶段，不能再加入或增减机器人。</div>' : '<div class="online-hint">还差 ' + missing + ' 位，可先添加机器人一起玩。</div>')
      : '<div class="online-wait-note">✔ 已入座，等候房主开始游戏…</div>';
    app.innerHTML = '<main class="setup online-setup">' +
      '<section class="hero"><div class="kicker">ONLINE TABLE · 房间已创建</div>' +
      '<div class="brandline"><div class="logo">C</div><h1>CASHFLOW <span>101</span></h1></div>' +
      '<div class="hero-cn">富爸爸 · 现金流</div>' +
      '<p class="lede">先把朋友叫到桌边，<br>再一起走出<em>老鼠赛跑</em>。</p>' +
      '<div class="online-roombig">房间号 <b>' + esc(room.code) + '</b></div>' +
      '<p class="footnote">联机由本机服务端统一保存与裁判 · 房间内卡牌公开</p></section>' +
      '<section class="setuppanel online-panel"><div class="panelhead"><h2>玩家已入座</h2><span>' + room.members.length + ' / ' + room.maxPlayers + ' 位</span></div>' +
      '<div class="online-conn" id="lobbyNetStatus"><i class="netdot"></i><span class="nettext">' + (online.connected ? '实时连接正常' : '实时连接中…') + '</span></div>' +
      '<div class="online-invite"><div class="online-invite-label">邀请链接</div><div class="online-linkrow"><input id="onlineInvite" type="text" readonly value="' + esc(invite) + '"><button class="btn tiny" data-act="onlineCopyInvite">复制</button></div></div>' +
      '<div class="online-members">' + members + '</div>' +
      hostBar + startArea +
      '<button class="btn ghost online-leave" data-act="netLeave"' + (online.pending ? ' disabled' : '') + '>退出房间</button>' +
      '<div class="online-help">让朋友连同一个 Wi-Fi，打开上面的邀请链接，输入昵称就能入座。也可以只把 4 位房间号告诉他们。</div>' +
      '</section></main>';
    updateNetStatus();
  }

  function onlineDreamWaitHTML(room, queue) {
    var first = queue[0];
    var p = first !== undefined && state ? state.players[first] : null;
    var humans = room.members.filter(function (m) { return !m.isBot; }).length;
    var picked = Math.max(0, humans - queue.length);
    var nextNames = queue.map(function (pid) { return state && state.players[pid] ? state.players[pid].name : ''; }).filter(Boolean).join('、');
    var leaveAction = (online.me && online.me.isHost)
      ? '<button class="btn ghost" data-act="onlineTerminate">终止本局，回大厅</button>'
      : '<button class="btn ghost" data-act="netLeave">退出房间</button>';
    return '<main class="online-wait-page"><section class="online-wait-card">' +
      '<div class="kicker">DREAM BOARD · 选择梦想</div>' +
      '<h2>等待 ' + esc(p ? p.name : '其他玩家') + ' 选择梦想</h2>' +
      '<p class="muted">所有玩家依次选择自己的梦想格。<br>已选 ' + picked + ' / ' + humans + ' 位人类玩家</p>' +
      '<div class="online-progressbar"><i style="width:' + (humans ? Math.round(picked / humans * 100) : 100) + '%"></i></div>' +
      (nextNames ? '<p class="online-hint">顺序：' + esc(nextNames) + '</p>' : '') +
      '<div class="online-roomline"><span>房间 <b>' + esc(room.code) + '</b></span><button class="btn tiny" data-act="onlineCopyInvite">复制邀请链接</button></div>' +
      '<div class="online-dream-actions">' + leaveAction + '</div>' +
      '</section></main>';
  }

  function onlineMenuHTML() {
    var room = online.room, me = online.me;
    if (!room || !me || !state) return '';
    var p = state.players[me.pid] || null;
    var isHost = !!me.isHost;
    var out = !!(p && p.out);
    var over = !!state.over;
    var h = '<div class="overlay"><div class="modal onlinemenu" role="dialog" aria-modal="true">' +
      '<div class="modal-kicker">TABLE MENU · 对局菜单</div>' +
      '<h2>房间 ' + esc(room.code) + '</h2>' +
      '<p class="muted">第 ' + state.round + ' 轮 · 你是 ' + esc(p ? p.name : me.name) + (isHost ? '（房主）' : '') + (out ? ' · 已认输，正在观战' : '') + '</p>' +
      '<div class="online-menu">';
    if (isHost) {
      h += '<button class="btn gold" data-act="onlineNewGame">' + (over ? '再来一局（原班人马）' : '新开一局（原班人马）') + '</button>' +
        '<button class="btn ghost danger" data-act="onlineTerminate">终止本局，返回大厅</button>';
    }
    if (!out && !over) h += '<button class="btn ghost danger" data-act="onlineResign">认输，退出本局</button>';
    h += '<button class="btn ghost danger" data-act="onlineLeaveGame">离开房间</button></div>' +
      '<div class="online-menu-note"><b>新开一局</b>：保留原班玩家和机器人，立刻重新选梦想、重新开局。<br>' +
      '<b>终止本局</b>：丢弃本局进度，全员回大厅并保留座位，可调整机器人后再开始。<br>' +
      '<b>认输</b>：你退出本局，留在房间观战；剩下最后一名玩家获胜。<br>' +
      '<b>离开房间</b>：退出并视同认输；房主离开时，房主自动转给下一位仍在房间的人类玩家。</div>' +
      '<div class="modalfoot"><button class="btn primary" data-act="onlineMenuClose">返回对局</button></div></div></div>';
    return h;
  }

  function onlineReadonlyOverlay(ph) {
    var p = state.players[state.cur];
    var msg = p.isBot ? '🤖 ' + p.name + ' 正在行动…' : '等待 ' + p.name + ' 操作…';
    var out = ph.replace('<div class="overlay">', '<div class="overlay viewer-readonly">');
    return out.replace(/<div class="modal([^"]*)"([^>]*)>/, '<div class="modal$1"$2><div class="online-wait-note">👀 ' + esc(msg) + '</div>');
  }

  function onlineReactionHTML() {
    var r = online.reaction, pd = state.pending, card = pd && pd.card;
    if (!card) return '';
    var owner = state.players[r.decisionPid] || null;
    var mine = !!(online.me && online.me.pid === r.decisionPid);
    var head = '<div class="card-top">' + (r.kind === 'stockSell' ? '📈 股票机会卡 · ' : '📣 市场风云 · ') + esc(card.name) + '</div>' +
      '<p class="carddesc">' + esc(card.desc || '') + '</p>';
    if (!mine) {
      return '<div class="overlay viewer-readonly"><div class="modal marketmodal"><div class="online-wait-note">👀 等待 ' + esc(owner ? owner.name : '其他玩家') + ' 决定是否卖出…</div>' + head +
        '<p class="muted">' + (r.kind === 'stockSell' ? '这是股票机会卡的全体卖出窗口；只有持有人可以决定自己的股份。' : '这是市场风云的求购窗口；只有持有人可以决定自己的资产。') + '</p>' +
        '<div class="online-progress">已决定 ' + r.done.length + ' / ' + r.queue.length + ' 位玩家</div></div></div>';
    }
    var all = r.kind === 'stockSell' ? G.stockSellEligible(state, card) : G.marketEligible(state, card);
    var own = all.filter(function (e) { return e.pid === r.decisionPid; });
    var rows = own.map(function (e) {
      var a = e.asset, id = e.pid + ':' + a.id;
      if (r.kind === 'stockSell') {
        var pnl = (card.price - (a.price || 0)) * a.shares;
        return '<label class="sellrow"><input type="checkbox" data-online-sell="' + esc(id) + '"> <span class="sellname">' + esc(a.name) + ' · ' + a.shares + ' 股</span>' +
          '<span class="sellnum">成本 ' + money(a.price || 0) + ' / 股 → 今日 ' + money(card.price) + ' / 股，差 ' + (pnl >= 0 ? '+' : '-') + money(Math.abs(pnl)) + '</span></label>';
      }
      var price = G.marketPrice(card, a), net = price - (a.mortgage || 0);
      return '<label class="sellrow"><input type="checkbox" data-online-sell="' + esc(id) + '"> <span class="sellname">' + esc(a.name) + '</span>' +
        '<span class="sellnum">出价 ' + money(price) + (a.kind === 'gold' ? '' : ' · 还抵押 ' + money(a.mortgage || 0) + ' → 净得 ' + money(net)) + '</span></label>';
    }).join('');
    return '<div class="overlay"><div class="modal marketmodal">' + head +
      '<p class="muted">🤖 机器人已按自己的理由结算。轮到你决定是否卖出自己的资产（' + (r.index + 1) + ' / ' + r.queue.length + '）。</p>' +
      '<div class="selllist">' + (rows || '<div class="muted">没有可以卖出的资产。</div>') + '</div>' +
      '<div class="modalfoot"><button class="btn primary" data-act="onlineConfirmReaction">确认卖出（勾选项）</button><button class="btn ghost" data-act="onlineSkipReaction">都不卖</button></div></div></div>';
  }

  function fallbackCopyText(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.left = '-9999px'; ta.style.top = '0';
      document.body.appendChild(ta); ta.focus(); ta.select();
      var ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }

  async function copyOnlineText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      try { await navigator.clipboard.writeText(text); return true; } catch (e) {}
    }
    return fallbackCopyText(text);
  }

  async function onlineCopyInvite() {
    if (!online.room) return;
    var link = onlineInviteUrl(online.room.code);
    var ok = await copyOnlineText(link);
    showOnlineToast(ok ? '邀请链接已复制' : '复制失败，请手动复制浏览器地址栏链接', ok ? 'ok' : 'error');
  }

  async function createOnlineRoom() {
    if (online.loading) return;
    var name = onlineCleanName(online.name);
    if (!name) { online.error = '请先填写昵称'; renderOnlineLanding(); return; }
    online.name = name;
    online.error = ''; online.loading = true;
    renderOnlineLanding();
    try {
      var data = await requestOnlineJson('POST', '/api/rooms', { name: name });
      finishOnlineEntry(data, name);
    } catch (e) {
      online.loading = false; online.error = e.message || '创建房间失败'; renderOnlineLanding();
    }
  }

  async function joinOnlineRoom() {
    if (online.loading) return;
    var name = onlineCleanName(online.name);
    var code = onlineCleanCode(online.joinCode);
    if (!name) { online.error = '请先填写昵称'; renderOnlineLanding(); return; }
    if (!/^[A-Z0-9]{4}$/.test(code)) { online.error = '房间号是 4 位字母或数字'; renderOnlineLanding(); return; }
    online.name = name; online.joinCode = code; online.error = ''; online.loading = true;
    renderOnlineLanding();
    try {
      var data = await requestOnlineJson('POST', '/api/rooms/' + encodeURIComponent(code) + '/join', { name: name });
      finishOnlineEntry(data, name);
    } catch (e) {
      online.loading = false; online.error = e.message || '加入房间失败'; renderOnlineLanding();
    }
  }

  function finishOnlineEntry(data, name) {
    var snap = data.snap;
    online.loading = false; online.error = '';
    online.code = snap.room.code; online.token = data.token;
    online.name = name; saveOnlineName(name);
    saveOnlineToken(online.code, data.token);
    setBrowserRoom(online.code);
    openOnlineEvents();
    applyOnlineSnapshot(snap);
  }

  async function resumeOnline(code, token) {
    online.loading = true; online.joinCode = code; online.error = '';
    renderOnlineLanding();
    try {
      var data = await requestOnlineJson('GET', '/api/rooms/' + encodeURIComponent(code) + '?token=' + encodeURIComponent(token));
      online.code = code; online.token = token;
      online.name = data.snap.me.name; saveOnlineName(online.name);
      online.loading = false;
      setBrowserRoom(code);
      openOnlineEvents();
      applyOnlineSnapshot(data.snap);
    } catch (e) {
      online.loading = false;
      if (e.status === 401 || e.status === 404) clearOnlineToken(code);
      online.error = e.status === 404 ? '这个房间不存在或已过期'
        : e.status === 401 ? '上次的座位身份已失效，请重新填写昵称加入'
        : (e.message || '连接房间失败');
      online.joinCode = code;
      renderOnlineLanding();
    }
  }

  async function leaveOnlineRoom() {
    if (online.pending) return;
    if (!online.room) { renderOnlineLanding(); return; }
    online.pending = true;
    var leaveAction = online.room.stage === 'lobby' ? 'leave' : 'leaveGame';
    try { await postOnlineAction(leaveAction, {}); }
    catch (e) {
      online.pending = false;
      if (e.status !== 401 && e.status !== 404) { showOnlineToast(e.message || '退出房间失败', 'error'); renderOnlineView(); return; }
    }
    var oldCode = online.code;
    clearOnlineToken(oldCode);
    closeOnlineEvents();
    online.code = ''; online.token = ''; online.room = null; online.me = null; online.reaction = null;
    online.dreamQueue = []; online.pending = false; online.connected = false; online.loading = false; online.error = '';
    state = null; dreamQueue = []; ui.modal = null;
    setBrowserRoom('');
    renderOnlineLanding();
  }

  function sendOnlineSessionAction(action, extra) {
    if (online.pending || !online.room) return false;
    online.pending = true;
    postOnlineAction(action, extra).then(function () {
      online.pending = false;
      if (action === 'resign') showOnlineToast('你已认输，可继续留在房间观战', 'ok');
    }).catch(function (e) {
      online.pending = false;
      showOnlineToast(e.message || '操作没有成功', 'error');
      renderOnlineView();
    });
    return true;
  }

  function sendOnlineTradeAction(action, extra) {
    if (online.pending || !online.room || !state) return false;
    online.pending = true;
    postOnlineAction(action, extra).then(function () {
      online.pending = false;
    }).catch(function (e) {
      online.pending = false;
      showOnlineToast(e.message || '转卖操作没有成功', 'error');
      renderOnlineView();
    });
    return true;
  }

  function sendOnlineGameAction(action, extra) {
    if (!onlineCanSubmit(action)) return false;
    online.pending = true;
    postOnlineAction(action, extra).then(function () {
      online.pending = false;
    }).catch(function (e) {
      online.pending = false;
      showOnlineToast(e.message || '操作没有成功', 'error');
      renderOnlineView();
    });
    return true;
  }

  function sendOnlineLobbyAction(action, extra) {
    if (online.pending || !online.room) return false;
    online.pending = true;
    postOnlineAction(action, extra).then(function () {
      online.pending = false;
    }).catch(function (e) {
      online.pending = false;
      showOnlineToast(e.message || '操作没有成功', 'error');
      renderOnlineView();
    });
    return true;
  }

  function chooseOnlineDream(dreamId) {
    if (online.pending || !online.room || online.room.stage !== 'dream') return false;
    if (!online.dreamQueue || online.me.pid !== online.dreamQueue[0]) return false;
    online.pending = true;
    postOnlineAction('chooseDream', { dreamId: dreamId }).then(function () {
      online.pending = false;
    }).catch(function (e) {
      online.pending = false;
      showOnlineToast(e.message || '选择梦想失败', 'error');
      renderOnlineView();
    });
    return true;
  }

  function handleOnlineAction(act, el) {
    if (act === 'netCreate') { createOnlineRoom(); return; }
    if (act === 'netJoin') { joinOnlineRoom(); return; }
    if (act === 'netAddBot') { sendOnlineLobbyAction('addBot', {}); return; }
    if (act === 'netRemoveBot') { sendOnlineLobbyAction('removeBot', { pid: Number(el.getAttribute('data-pid')) }); return; }
    if (act === 'netStart') { sendOnlineLobbyAction('startGame', {}); return; }
    if (act === 'netLeave') {
      if (online.room && online.room.stage !== 'lobby' && !window.confirm('确定退出房间吗？')) return;
      leaveOnlineRoom(); return;
    }
    if (act === 'onlineCopyInvite') { onlineCopyInvite(); return; }
    if (act === 'onlineRematch') { sendOnlineLobbyAction('rematch', {}); return; }
    if (act === 'onlineMenu') {
      if (!online.room || online.room.stage !== 'playing' || !state) return;
      ui.modal = (ui.modal && ui.modal.kind === 'onlineMenu') ? null : { kind: 'onlineMenu' };
      renderOnlineView(); return;
    }
    if (act === 'onlineMenuClose') {
      if (ui.modal && ui.modal.kind === 'onlineMenu') ui.modal = null;
      renderOnlineView(); return;
    }
    if (act === 'onlineNewGame') {
      if (!window.confirm('确定现在新开一局吗？\n保留原班玩家和机器人，当前对局进度将作废，所有人立刻重新选择梦想。')) return;
      ui.modal = null;
      sendOnlineSessionAction('restartGame', {});
      return;
    }
    if (act === 'onlineTerminate') {
      var tmsg = online.room && online.room.stage === 'dream'
        ? '确定取消本局并返回房间大厅吗？'
        : '确定终止当前对局并返回房间大厅吗？\n本局进度将清空，所有玩家保留座位（离线的玩家可在回到大厅后由房主移除）。';
      if (!window.confirm(tmsg)) return;
      ui.modal = null;
      sendOnlineSessionAction('terminateGame', {});
      return;
    }
    if (act === 'onlineResign') {
      if (!window.confirm('确定认输吗？\n你会退出本局并留在房间观战，剩下最后一名玩家获胜。')) return;
      ui.modal = null;
      sendOnlineSessionAction('resign', {});
      return;
    }
    if (act === 'onlineLeaveGame') {
      if (!window.confirm('确定离开房间吗？\n若对局正在进行，会视同认输；如果你是房主，房主会自动转给下一位仍在房间的人类玩家。')) return;
      ui.modal = null;
      leaveOnlineRoom();
      return;
    }

    if (act === 'cycleSpeed') {
      ui.speed = ui.speed >= 2 ? 0.5 : ui.speed <= 0.5 ? 1 : 2;
      try { localStorage.setItem(SPEED_KEY, String(ui.speed)); } catch (e) {}
      renderOnlineView(); return;
    }
    if (act === 'showRules') { ui.modal = { kind: 'rules' }; render(); return; }
    if (act === 'closeModal') { ui.modal = null; renderOnlineView(); return; }
    if (act === 'openStatement') {
      if (!state) return;
      var sp = el.getAttribute('data-pid');
      ui.statementPid = sp === null ? state.cur : +sp;
      ui.modal = { kind: 'statement' };
      render(); return;
    }
    if (act === 'toggleLogFilter') { ui.logOnlyAI = !ui.logOnlyAI; render(); return; }
    if (act === 'loanQuick') {
      var inp = document.getElementById('loanAmt');
      if (inp) inp.value = el.getAttribute('data-n');
      return;
    }
    if (act === 'openLoan') { if (onlineCanAct()) { ui.modal = { kind: 'loan' }; render(); } return; }
    if (act === 'openRepay') { if (onlineCanAct()) { ui.modal = { kind: 'repay' }; render(); } return; }

    if (!state || !online.room) return;
    if (online.room.stage === 'dream') {
      if (act === 'pickDream') { chooseOnlineDream(el.getAttribute('data-id')); return; }
      if (act === 'randomDream') { chooseOnlineDream(D.dreams[Math.floor(Math.random() * D.dreams.length)].id); return; }
      return;
    }
    if (act === 'tradeDraft') {
      if (!onlineCanAct() || !state.pending || !G.dealCanResell(state.pending.card)) return;
      var buyers = G.tradeBuyerList(state);
      if (!buyers.length) return;
      ui.tradeDraft = { buyerPid: buyers[0].id, price: suggestResalePrice(state.pending.card, buyers[0]) };
      renderOnlineView(); return;
    }
    if (act === 'tradeDraftCancel') { ui.tradeDraft = null; renderOnlineView(); return; }
    if (act === 'tradeOfferSend') {
      var tb = document.getElementById('tradeBuyer'), tp = document.getElementById('tradePriceInput');
      var rawPrice = tp ? String(tp.value).trim() : '';
      var offerPrice = Number(rawPrice);
      if (rawPrice === '' || !Number.isFinite(offerPrice)) { showOnlineToast('请输入转卖价（0 或正整数）', 'error'); return; }
      if (sendOnlineTradeAction('tradeOffer', { buyerPid: Number(tb && tb.value), price: offerPrice })) ui.tradeDraft = null;
      return;
    }
    if (act === 'tradeAccept') { sendOnlineTradeAction('tradeResponse', { decision: 'accept' }); return; }
    if (act === 'tradeReject') { sendOnlineTradeAction('tradeResponse', { decision: 'reject' }); return; }
    if (act === 'tradeCounter') {
      var ci = document.getElementById('tradeCounterPrice');
      var rawCounter = ci ? String(ci.value).trim() : '';
      var counterPrice = Number(rawCounter);
      if (rawCounter === '' || !Number.isFinite(counterPrice)) { showOnlineToast('请输入还价（0 或正整数）', 'error'); return; }
      sendOnlineTradeAction('tradeResponse', { decision: 'counter', price: counterPrice });
      return;
    }
    if (act === 'tradeCancel') { sendOnlineTradeAction('tradeCancel', {}); return; }
    if (act === 'onlineConfirmReaction') {
      var ids = [];
      Array.prototype.forEach.call(document.querySelectorAll('[data-online-sell]'), function (cb) {
        if (cb.checked) ids.push(cb.getAttribute('data-online-sell'));
      });
      sendOnlineGameAction('reaction', { sellIds: ids });
      return;
    }
    if (act === 'onlineSkipReaction') { sendOnlineGameAction('reaction', { sellIds: [] }); return; }

    switch (act) {
      case 'roll': if (onlineCanAct()) doHumanRoll(+el.getAttribute('data-n')); return;
      case 'enterFastTrack': sendOnlineGameAction('enterFastTrack', {}); return;
      case 'endTurn': sendOnlineGameAction('endTurn', {}); return;
      case 'chooseDeal': sendOnlineGameAction('chooseDeal', { deck: el.getAttribute('data-deck') }); return;
      case 'buyDeal': {
        var card = state.pending && state.pending.card;
        var payload = {};
        if (card && card.type === 'stock') {
          var sh = document.getElementById('shareAmt');
          var shares = Number(sh && sh.value);
          if (!Number.isInteger(shares) || shares < 1) { showOnlineToast('买入股数必须是正整数', 'error'); return; }
          payload.shares = shares;
        }
        sendOnlineGameAction('buyDeal', payload); return;
      }
      case 'passDeal': sendOnlineGameAction('passDeal', {}); return;
      case 'resolveSpecialDeal': sendOnlineGameAction('resolveSpecialDeal', {}); return;
      case 'marketSkip': sendOnlineGameAction('marketSkip', {}); return;
      case 'doDoodad': sendOnlineGameAction('doDoodad', { opt: el.getAttribute('data-opt') || '' }); return;
      case 'doCharity': sendOnlineGameAction('doCharity', { yes: el.getAttribute('data-yes') === '1' }); return;
      case 'ftBusiness': sendOnlineGameAction('ftBusiness', { buy: el.getAttribute('data-buy') === '1' }); return;
      case 'ftDream': sendOnlineGameAction('ftDream', { buy: el.getAttribute('data-buy') === '1' }); return;
      case 'ftCharity': sendOnlineGameAction('ftCharity', { yes: el.getAttribute('data-yes') === '1' }); return;
      case 'doLoan': {
        var la = document.getElementById('loanAmt');
        if (sendOnlineGameAction('doLoan', { amount: Number(la && la.value) })) { ui.modal = null; renderOnlineView(); }
        return;
      }
      case 'doRepayLoan': {
        var ra = document.getElementById('repayAmt');
        if (sendOnlineGameAction('doRepayLoan', { amount: Number(ra && ra.value) })) { ui.modal = null; renderOnlineView(); }
        return;
      }
      case 'doRepayDebt': {
        if (sendOnlineGameAction('doRepayDebt', { key: el.getAttribute('data-key') })) { ui.modal = null; renderOnlineView(); }
        return;
      }
    }
  }

  function onlineHotkey(e) {
    if (e.key === 'Escape' && ui.tradeDraft) { ui.tradeDraft = null; renderOnlineView(); return; }
    if (e.key === 'Escape' && ui.modal) { ui.modal = null; renderOnlineView(); return; }
    if (!state || ui.modal || !onlineCanAct()) return;
    var tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.code === 'Space' && state.phase === 'roll') {
      e.preventDefault();
      doHumanRoll(G.diceChoices(state).slice(-1)[0]);
    } else if (e.key === 'Enter' && state.phase === 'end') {
      e.preventDefault();
      sendOnlineGameAction('endTurn', {});
    }
  }

  function initOnline() {
    if (location.protocol === 'file:') {
      app.innerHTML = '<main class="online-wait-page"><section class="online-wait-card"><div class="kicker">ONLINE TABLE</div><h2>联机版需要通过房间服务打开</h2>' +
        '<p class="muted">请先在电脑的 CashFlowGame 文件夹运行 <b>npm start</b> 或 <b>node server/server.mjs</b>，然后打开终端显示的 http 地址。</p></section></main>';
      return;
    }
    online.name = readOnlineName() || ('玩家' + Math.floor(10 + Math.random() * 90));
    var params = new URLSearchParams(location.search);
    var room = onlineCleanCode(params.get('room') || '');
    online.joinCode = room.slice(0, 8);
    if (room) {
      var token = readOnlineToken(room);
      if (token) { resumeOnline(room, token); return; }
    }
    renderOnlineLanding();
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
    ui.modal = null; ui.busy = false; ui.anim = null; ui.aiPaused = false; ui.tradeDraft = null;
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
    if (ONLINE) {
      if (!onlineCanAct() || online.pending) return;
      ui.busy = true; ui.diceFaces = null;
      render();
      await rollAnimation(n);
      ui.busy = false;
      sendOnlineGameAction('roll', { n: n });
      return;
    }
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

  // 离线/同屏模式下，转卖给机器人后立刻让机器人买家估值并回应。
  function runBotTradeReplies() {
    var guard = 0;
    while (state && state.pending && state.pending.trade && guard++ < 6) {
      var rp = G.tradeResponderPid(state);
      var p = state.players[rp];
      if (!p || !p.isBot || rp !== state.pending.trade.buyerPid) break;
      if (!AI.respondTrade(state)) break;
    }
  }

  /* ----------------------------- 事件 ----------------------------- */
  document.addEventListener('click', function (e) {
    var target = e.target;
    if (target && target.closest) {
      if (target.closest('.cell-pop-close')) { closeCellPopover(); return; }
      var boardCell = target.closest('.board .cell[data-rat], .board .cell[data-ft]');
      if (boardCell) {
        if (tipCell === boardCell && tipPop) closeCellPopover();
        else showCellPopover(boardCell);
        return;
      }
      if (target.closest('.cell-tip-popover')) return;
    }
    closeCellPopover();
    var el = target.closest ? target.closest('[data-act]') : null;
    if (!el) return;
    var act = el.getAttribute('data-act');

    if (ONLINE) { handleOnlineAction(act, el); return; }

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
    if (act === 'restart') { if (state && !state.over && !window.confirm('当前这局还没结束，确定重新开始吗？')) return; state = null; dreamQueue = []; ui.modal = null; ui.busy = false; ui.aiPaused = false; ui.tradeDraft = null; clearSave(); renderSetup(); return; }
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
    if (act === 'tradeDraft') {
      if (!state.pending || state.phase !== 'deal' || !G.dealCanResell(state.pending.card)) return;
      var buyers = G.tradeBuyerList(state);
      if (!buyers.length) return;
      ui.tradeDraft = { buyerPid: buyers[0].id, price: suggestResalePrice(state.pending.card, buyers[0]) };
      render(); return;
    }
    if (act === 'tradeDraftCancel') { ui.tradeDraft = null; render(); return; }
    if (act === 'tradeOfferSend') {
      var sel = document.getElementById('tradeBuyer'), inp = document.getElementById('tradePriceInput');
      var raw = inp ? String(inp.value).trim() : '';
      var offerPrice = Number(raw);
      if (raw === '' || !Number.isFinite(offerPrice)) { showOnlineToast('请输入转卖价（0 或正整数）', 'error'); return; }
      if (!G.startTrade(state, Number(sel && sel.value), offerPrice)) { showOnlineToast('无法发送报价：请检查买家与转卖价（不能超过买方现金）', 'error'); return; }
      ui.tradeDraft = null;
      runBotTradeReplies();
      save(); render(); return;
    }
    if (act === 'tradeAccept' || act === 'tradeReject') {
      var rpid = G.tradeResponderPid(state);
      if (rpid >= 0 && G.respondTrade(state, rpid, act === 'tradeAccept' ? 'accept' : 'reject')) {
        runBotTradeReplies(); save(); render();
      } else showOnlineToast(act === 'tradeAccept' ? '成交失败：买方现金不足或报价已失效' : '无法拒绝这笔转卖', 'error');
      return;
    }
    if (act === 'tradeCounter') {
      var ci = document.getElementById('tradeCounterPrice');
      var rawc = ci ? String(ci.value).trim() : '';
      var cprice = Number(rawc);
      if (rawc === '' || !Number.isFinite(cprice)) { showOnlineToast('请输入还价（0 或正整数）', 'error'); return; }
      var rp2 = G.tradeResponderPid(state);
      if (rp2 >= 0 && G.respondTrade(state, rp2, 'counter', cprice)) { runBotTradeReplies(); save(); render(); }
      else showOnlineToast('还价没有被接受：需与原价不同，且不能超过买方现金', 'error');
      return;
    }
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
    if (ui.tradeDraft && t && t.getAttribute) {
      if (t.id === 'tradeBuyer') ui.tradeDraft.buyerPid = Number(t.value);
      else if (t.id === 'tradePriceInput') ui.tradeDraft.price = t.value;
    }
    if (ONLINE && t && t.getAttribute) {
      var of = t.getAttribute('data-online-field');
      if (of === 'name') online.name = t.value;
      else if (of === 'code') online.joinCode = t.value.toUpperCase();
    }
    if (t && t.getAttribute && t.getAttribute('data-pname') !== null) setupPlayers[+t.getAttribute('data-pname')].name = t.value;
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && closeCellPopover()) return;
    if (ONLINE) { onlineHotkey(e); return; }
    if (e.key === 'Escape' && ui.tradeDraft) { ui.tradeDraft = null; render(); return; }
    if (e.key === 'Escape' && ui.modal) { ui.modal = null; render(); }
    if (!state || ui.busy || ui.modal || !isHumanTurn()) return;
    var tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.code === 'Space' && state.phase === 'roll') { e.preventDefault(); doHumanRoll(G.diceChoices(state).slice(-1)[0]); }
    else if (e.key === 'Enter' && state.phase === 'end') { e.preventDefault(); G.endTurn(state); save(); render(); if (state.players[state.cur].isBot) scheduleAI(); }
  });

  window.addEventListener('beforeunload', save);
  window.addEventListener('resize', closeCellPopover);

  /* ----------------------------- 启动 ----------------------------- */
  if (ONLINE) initOnline(); else renderSetup();
})();
