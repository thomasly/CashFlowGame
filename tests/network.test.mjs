/**
 * CASHFLOW 101 · 本机联机服务测试
 * 运行：node tests/network.test.mjs
 */
import { createGameServer, G, D } from '../server/server.mjs';

let passed = 0, failed = 0;
const failures = [];
function ok(cond, name) { if (cond) passed++; else { failed++; failures.push(name); } }
function eq(actual, expected, name) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  ok(a === e, name + ' 期望=' + e + ' 实际=' + a);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class SseClient {
  constructor(url, label) {
    this.url = url; this.label = label; this.snaps = []; this.last = null; this.waiters = []; this.error = null;
    this.abort = new AbortController();
    this.ready = this.open();
  }
  async open() {
    const res = await fetch(this.url, { signal: this.abort.signal });
    if (!res.ok) throw new Error(this.label + ' SSE HTTP ' + res.status);
    this.reader = res.body.getReader();
    this._pump();
    return res.status;
  }
  async _pump() {
    const dec = new TextDecoder();
    let buf = '';
    try {
      while (true) {
        const { done, value } = await this.reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const raw = buf.slice(0, idx); buf = buf.slice(idx + 2);
          let event = 'message', data = '';
          for (const line of raw.split('\n')) {
            if (line.startsWith('event:')) event = line.slice(6).trim();
            else if (line.startsWith('data:')) data += line.slice(5).trim();
          }
          if (event === 'snapshot' && data) {
            const snap = JSON.parse(data);
            this.snaps.push(snap); this.last = snap;
            for (const w of [...this.waiters]) {
              if (w.pred(snap)) { this.waiters.splice(this.waiters.indexOf(w), 1); clearTimeout(w.timer); w.resolve(snap); }
            }
          }
        }
      }
    } catch (e) { if (!this.abort.signal.aborted) this.error = e; }
  }
  waitFor(pred, opts = {}) {
    const from = opts.from == null ? 0 : opts.from;
    const found = this.snaps.slice(from).find(pred);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const w = { pred, resolve };
      w.timer = setTimeout(() => {
        const i = this.waiters.indexOf(w); if (i >= 0) this.waiters.splice(i, 1);
        reject(new Error(this.label + ' 等待快照超时（已有 ' + this.snaps.length + ' 条）'));
      }, opts.timeout || 5000);
      this.waiters.push(w);
    });
  }
  close() { try { this.abort.abort(); } catch {} }
  get count() { return this.snaps.length; }
}

const app = createGameServer({ aiDelayMs: 12, reactionTimeoutMs: 8000 });
await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
const base = 'http://127.0.0.1:' + app.server.address().port;
const sseClients = [];

async function api(method, path, body, token) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  try { data = await res.json(); } catch {}
  return { status: res.status, ...(data || {}) };
}
async function act(code, token, action, extra = {}) {
  return api('POST', '/api/rooms/' + code + '/action', { token, action, ...extra });
}
function connect(code, token, label) {
  const c = new SseClient(base + '/api/rooms/' + code + '/events?token=' + encodeURIComponent(token), label);
  sseClients.push(c);
  return c;
}

try {
  /* ---------- 1. 静态页面与服务可访问 ---------- */
  {
    const home = await fetch(base + '/');
    const html = await home.text();
    ok(home.status === 200 && html.includes('CF_NET_MODE'), '首页就是联机入口');
    const appJs = await fetch(base + '/assets/app.js');
    ok(appJs.status === 200 && (await appJs.text()).includes('online'), '静态资源可读取');
    const leak = await fetch(base + '/server/server.mjs');
    ok(leak.status === 404, '服务端源码不会作为静态文件泄露');
    const h = await api('GET', '/api/health');
    ok(h.status === 200 && h.ok === true, '健康检查正常');
  }

  /* ---------- 2. 建房、加入、房间号与昵称校验 ---------- */
  let code, hostToken, guestToken, hostSse, guestSse;
  {
    const h = await api('POST', '/api/rooms', { name: '甲玩家' });
    ok(h.status === 201 && h.ok && h.token, '创建房间成功');
    code = h.snap.room.code; hostToken = h.token;
    ok(/^[A-Z0-9]{4}$/.test(code), '房间号为 4 位大写字母数字');
    eq(h.snap.room.stage, 'lobby', '新房间在大厅');
    eq(h.snap.me.isHost, true, '创建者是房主');
    const bad = await api('POST', '/api/rooms', { name: '   ' });
    ok(bad.status === 400 && !bad.ok, '空昵称被拒绝');
    const noRoom = await api('POST', '/api/rooms/ZZZZ/join', { name: '乙玩家' });
    ok(noRoom.status === 404 && !noRoom.ok, '加入不存在的房间失败');

    const g = await api('POST', '/api/rooms/' + code + '/join', { name: '乙玩家' });
    ok(g.status === 201 && g.ok && g.token, '第二位玩家加入成功');
    guestToken = g.token;
    eq(g.snap.room.members.map((m) => m.name), ['甲玩家', '乙玩家'], '成员列表按入座顺序排列');
    eq(g.snap.me.pid, 1, '第二位玩家座位号为 1');
    const dup = await api('POST', '/api/rooms/' + code + '/join', { name: '乙玩家' });
    ok(dup.status === 409 && !dup.ok, '重复昵称被拒绝');
    const stateBeforeSse = await api('GET', '/api/rooms/' + code + '?token=' + encodeURIComponent(hostToken));
    ok(stateBeforeSse.status === 200 && stateBeforeSse.snap.me.pid === 0, '凭令牌可恢复房间身份');
    const badGet = await api('GET', '/api/rooms/' + code + '?token=wrong');
    ok(badGet.status === 401, '错误令牌不能读取房间');
  }

  /* 先验证这个房间的 SSE。 */
  {
    hostSse = connect(code, hostToken, 'host');
    guestSse = connect(code, guestToken, 'guest');
    await hostSse.ready; await guestSse.ready;
    const snap = await hostSse.waitFor((s) => s.me && s.me.pid === 0);
    ok(snap.room.members.length >= 2, 'SSE 收到房间快照');
    await guestSse.waitFor((s) => s.me && s.me.pid === 1);
    const before = await api('GET', '/api/rooms/' + code + '?token=' + encodeURIComponent(guestToken));
    eq(before.snap.room.members.find((m) => m.pid === 0).isHost, true, '房主标记正确');
  }

  /* ---------- 3. 权限与大厅操作 ---------- */
  {
    const nonHostStart = await act(code, guestToken, 'startGame');
    ok(nonHostStart.status === 400 && !nonHostStart.ok, '非房主不能开始游戏');
    const nonHostBot = await act(code, guestToken, 'addBot');
    ok(nonHostBot.status === 400 && !nonHostBot.ok, '非房主不能添加机器人');
    const beforeCount = hostSse.count;
    const add = await act(code, hostToken, 'addBot');
    ok(add.ok, '房主可以添加机器人');
    const added = await hostSse.waitFor((s) => s.room.members.some((m) => m.isBot), { from: beforeCount });
    ok(added.room.members.some((m) => m.isBot), 'SSE 广播机器人加入');
    const bot = added.room.members.find((m) => m.isBot);
    const rem = await act(code, hostToken, 'removeBot', { pid: bot.pid });
    ok(rem.ok, '房主可以移除机器人');
    const removed = await hostSse.waitFor((s) => !s.room.members.some((m) => m.isBot), { from: beforeCount + 1 });
    ok(!removed.room.members.some((m) => m.isBot), 'SSE 广播机器人离开');
    const badAct = await act(code, hostToken, 'dropDatabase');
    ok(badAct.status === 400 && !badAct.ok, '未知动作被拒绝');
  }

  /* ---------- 4. 选梦想、先手、轮流操作与实时同步 ---------- */
  let playSnap;
  {
    const from = hostSse.count;
    const started = await act(code, hostToken, 'startGame');
    ok(started.ok, '房主可以开始游戏');
    const dreamSnap = await hostSse.waitFor((s) => s.room.stage === 'dream', { from });
    eq(dreamSnap.dreamQueue, [0, 1], '人类玩家按座位顺序依次选梦想');
    ok((await act(code, guestToken, 'chooseDream', { dreamId: 'd1' })).status === 400, '还没轮到的人不能先选梦想');
    const from2 = hostSse.count;
    ok((await act(code, hostToken, 'chooseDream', { dreamId: 'd1' })).ok, '第一位玩家选梦想成功');
    const nextDream = await hostSse.waitFor((s) => s.room.stage === 'dream' && s.dreamQueue[0] === 1, { from: from2 });
    eq(nextDream.dreamQueue, [1], '选完梦想后顺延到第二位玩家');
    ok((await act(code, guestToken, 'chooseDream', { dreamId: 'd2' })).ok, '第二位玩家选梦想成功');
    playSnap = await hostSse.waitFor((s) => s.room.stage === 'playing' && s.state && s.state.players.every((p) => p.dream), { from: from2 });
    eq(await guestSse.waitFor((s) => s.room.stage === 'playing'), guestSse.last, '两端收到相同阶段');
    ok(playSnap.state.players[0].dream === 'd1' && playSnap.state.players[1].dream === 'd2', '两人梦想被写入服务端对局');
    const cur = playSnap.state.cur, other = 1 - cur;
    const curToken = cur === 0 ? hostToken : guestToken;
    const otherToken = other === 0 ? hostToken : guestToken;
    const n = G.diceChoices(playSnap.state).slice(-1)[0];
    const out = await act(code, otherToken, 'roll', { n });
    ok(out.status === 400 && !out.ok, '没轮到的人不能掷骰');
    const from3 = hostSse.count;
    const rolled = await act(code, curToken, 'roll', { n });
    ok(rolled.ok, '当前玩家掷骰成功');
    const afterRoll = await hostSse.waitFor((s) => JSON.stringify(s.state) !== JSON.stringify(playSnap.state), { from: from3 });
    const guestAfter = await guestSse.waitFor((s) => JSON.stringify(s.state) === JSON.stringify(afterRoll.state), { from: from3 });
    ok(JSON.stringify(guestAfter.state) === JSON.stringify(afterRoll.state), '另一端实时收到同一份新状态');
    ok(afterRoll.state.moveInfo && afterRoll.state.moveInfo.path.length >= 1, '服务端记录了移动路径');
    ok(JSON.stringify(afterRoll.state.players[0]).includes('dream') && afterRoll.state.log.length > playSnap.state.log.length, '对局日志随动作同步');
  }

  /* ---------- 5. 股票机会卡：全体卖出窗口逐个人类决定 ---------- */
  {
    const room = app.rooms.get(code);
    const st = room.state;
    // 构造两个人类都持有 MYT4U 的“待处理股票机会卡”场景，通过 API 的 passDeal 进入公共卖出窗口。
    const stockCard = D.smallDeals.find((c) => c.type === 'stock' && c.symbol === 'MYT4U' && c.price === 10);
    ok(!!stockCard, '测试用股票卡存在');
    for (const p of st.players) {
      p.assets = [{ id: 900 + p.id, kind: 'stock', name: stockCard.name, symbol: 'MYT4U', shares: 5, price: 5, cost: 25, dividend: 0 }];
      p.out = false;
    }
    // 清理可能存在的上一阶段状态，指定甲为当前玩家并让其处理这张股票机会卡。
    room.reaction = null;
    st.over = false; st.winner = null; st.cur = 0; st.phase = 'deal';
    st.pending = { type: 'deal', deck: 'small', card: stockCard };
    const cashBefore = st.players.map((p) => p.cash);
    const from = hostSse.count;
    const pass = await act(code, hostToken, 'passDeal');
    ok(pass.ok, '放弃买入后进入全体卖出窗口');
    const r1 = await hostSse.waitFor((s) => s.reaction && s.reaction.kind === 'stockSell', { from });
    eq(r1.reaction.queue, [0, 1], '两个人类持有人依次决定是否卖出');
    eq(r1.reaction.decisionPid, 0, '先由座位 0 决定');
    const wrong1 = await act(code, guestToken, 'reaction', { sellIds: ['0:900'] });
    ok(wrong1.status === 400 && !wrong1.ok, '还没轮到的人不能操作别人的卖出决定');
    // 先提交一个不属于自己的资产，应当被忽略；然后提交自己的股份。
    const from2 = hostSse.count;
    const decide0 = await act(code, hostToken, 'reaction', { sellIds: ['1:901', '0:900'] });
    ok(decide0.ok, '第一位持有人提交决定');
    const r2 = await hostSse.waitFor((s) => s.reaction && s.reaction.decisionPid === 1, { from: from2 });
    eq(r2.reaction.done, [0], '记录已完成决定的玩家');
    const wrong2 = await act(code, hostToken, 'reaction', { sellIds: [] });
    ok(wrong2.status === 400 && !wrong2.ok, '已决定的人不能重复提交');
    const from3 = hostSse.count;
    const decide1 = await act(code, guestToken, 'reaction', { sellIds: ['1:901'] });
    ok(decide1.ok, '第二位持有人提交决定');
    const finished = await hostSse.waitFor((s) => !s.reaction && s.state.phase === 'end', { from: from3 });
    ok(finished.state.players[0].assets.every((a) => a.kind !== 'stock'), '甲的股份按决定卖出');
    eq(finished.state.players[1].assets.filter((a) => a.kind === 'stock').length, 0, '乙的股份被卖出');
    eq(finished.state.players[0].cash - cashBefore[0], 50, '甲按今日价收到 5 × $10');
    eq(finished.state.players[1].cash - cashBefore[1], 50, '乙按今日价收到 5 × $10');
  }

  /* ---------- 6. 落到市场风云求购：机器人自动决定，人类持有人单独决定，再继续回合 ---------- */
  {
    const room = app.rooms.get(code);
    const st = room.state;
    const marketCard = D.market.find((c) => c.id === 'M01');
    ok(!!marketCard && marketCard.kind === 'buyer', '测试用市场求购卡存在');
    room.reaction = null;
    st.over = false; st.winner = null; st.pending = null; st.phase = 'roll'; st.cur = 1;
    st.players[0].isBot = true; st.players[1].isBot = false;
    st.players[0].skipTurns = 0; st.players[1].skipTurns = 0;
    st.players[0].charityTurns = 0; st.players[1].charityTurns = 0;
    st.players[0].stage = 'rat-race'; st.players[1].stage = 'rat-race';
    for (const p of st.players) {
      p.out = false;
      p.assets = [{
        id: 1100 + p.id, kind: 'realEstate', name: '2室1厅公寓', cls: '2br', units: 1,
        cost: 40000, down: 5000, mortgage: 30000, cf: 220,
      }];
    }
    // 算出服务端下一次掷 1 粒骰子的点数，把玩家放到能正好落到第 7 格（市场风云）的位置。
    const next = (Math.imul(st.rng, 1664525) + 1013904223) >>> 0;
    const die = Math.floor(next / 4294967296 * 6) + 1;
    st.players[1].pos = (7 - die + D.ratRace.length) % D.ratRace.length;
    const deck = st.decks.market;
    const at = deck.indexOf('M01');
    if (at >= 0) deck.splice(at, 1);
    deck.push('M01');
    const from = guestSse.count;
    const rolled = await act(code, guestToken, 'roll', { n: 1 });
    ok(rolled.ok, '人类玩家掷骰落到市场风云');
    const waitSnap = await guestSse.waitFor((s) => s.reaction && s.reaction.kind === 'market', { from, timeout: 8000 });
    eq(waitSnap.reaction.decisionPid, 1, '机器人已自动结算，轮到人类持有人决定');
    ok(waitSnap.state.log.some((l) => l.kind === 'ai' && l.text.includes('卖出')), '机器人卖出决定写入 AI 日志');
    ok(waitSnap.state.log.some((l) => l.kind === 'card' && l.text.includes('M01') === false && l.text.includes('求购')), '市场风云卡面已公开记录');
    const wrong = await act(code, hostToken, 'reaction', { sellIds: ['1:1101'] });
    ok(wrong.status === 400 && !wrong.ok, '当前不是决定者的玩家不能卖出别人的资产');
    const cashBeforeSell = waitSnap.state.players[1].cash;
    const from2 = guestSse.count;
    const decided = await act(code, guestToken, 'reaction', { sellIds: ['1:1101'] });
    ok(decided.ok, '人类持有人可以决定卖出自己的资产');
    const doneSnap = await hostSse.waitFor((s) => !s.reaction && s.state.phase === 'end' && s.state.cur === 1, { from: from2 });
    eq(doneSnap.state.players[1].assets.filter((a) => a.cls === '2br').length, 0, '卖出的房产从人类玩家资产中移除');
    eq(doneSnap.state.players[1].cash - cashBeforeSell, 45000 - 30000, '卖出所得 = 成交价 - 剩余抵押贷款（净得 $15,000）');
    st.players[0].isBot = false;
    // 这个回合已经结束，再验证一次普通“结束回合”的跨端同步。
    const from3 = hostSse.count;
    const end = await act(code, guestToken, 'endTurn');
    ok(end.ok, '处理完市场风云后可以结束回合');
    const afterEnd = await hostSse.waitFor((s) => s.state && s.state.cur !== 1, { from: from3 });
    eq(afterEnd.state.cur, 0, '结束回合后轮到下一位玩家');
    const guestEnd = await guestSse.waitFor((s) => s.state && s.state.cur === 0, { from: from3 });
    ok(!!guestEnd, '结束回合同步给另一端');
  }

  /* ---------- 6b. 无需选择的公众市场卡（租客损坏等）由当前玩家确认后结算 ---------- */
  {
    const room = app.rooms.get(code);
    const st = room.state;
    room.reaction = null;
    st.over = false; st.winner = null; st.cur = 0; st.phase = 'market';
    st.players[0].isBot = false;
    st.pending = { type: 'market', card: D.market.find((c) => c.id === 'M31') };
    const from = hostSse.count;
    const res = await act(code, hostToken, 'marketSkip');
    ok(res.ok, '无需选择的公众市场卡可以确认结算');
    const done = await hostSse.waitFor((s) => s.state && s.state.phase === 'end' && !s.state.pending, { from });
    ok(done.state.phase === 'end' && !done.state.pending, '结算后清空待办并回到回合结束阶段');
    const again = await act(code, hostToken, 'marketSkip');
    ok(again.status === 400 && !again.ok, '已结算的市场卡不能重复结算');
  }

  /* ---------- 6c. 全员人类且求购卡无人持有对应资产：仍停住显示，等抽卡者点关闭 ---------- */
  {
    const room = app.rooms.get(code);
    const st = room.state;
    room.reaction = null;
    st.over = false; st.winner = null; st.pending = null; st.phase = 'roll'; st.cur = 0;
    for (const p of st.players) {
      p.isBot = false; p.out = false; p.skipTurns = 0; p.charityTurns = 0; p.stage = 'rat-race';
      p.assets = [];
    }
    const next = (Math.imul(st.rng, 1664525) + 1013904223) >>> 0;
    const die = Math.floor(next / 4294967296 * 6) + 1;
    st.players[0].pos = (7 - die + D.ratRace.length) % D.ratRace.length;
    const deck = st.decks.market;
    const at = deck.indexOf('M01');
    if (at >= 0) deck.splice(at, 1);
    deck.push('M01');

    const from = hostSse.count;
    ok((await act(code, hostToken, 'roll', { n: 1 })).ok, '全员人类时抽到求购型市场风云');
    const shown = await hostSse.waitFor((s) => s.state && s.state.phase === 'market' && s.state.pending && !s.reaction, { from, timeout: 8000 });
    eq(shown.state.pending.card.id, 'M01', '无人持有对应资产时求购卡仍留在待确认状态');
    eq(shown.reaction, null, '无人持有对应资产时不会自动发起卖出决定');
    const wrong = await act(code, guestToken, 'marketSkip');
    ok(wrong.status === 400 && !wrong.ok, '非抽卡者不能关闭这张市场风云卡');
    const from2 = hostSse.count;
    const close = await act(code, hostToken, 'marketSkip');
    ok(close.ok, '抽到卡的人类玩家可以点击关闭无人受影响的求购卡');
    const closed = await hostSse.waitFor((s) => s.state && s.state.phase === 'end' && !s.state.pending, { from: from2 });
    ok(closed.state.over === false && closed.reaction === null, '关闭后回到本回合结束阶段，等待玩家继续');
  }

  /* ---------- 7. 再来一局（房主重开大厅）与离开房间 ---------- */
  {
    const room = app.rooms.get(code);
    room.state.over = true; room.state.winner = 1; room.state.phase = 'over';
    const guestTry = await act(code, guestToken, 'rematch');
    ok(guestTry.status === 400 && !guestTry.ok, '非房主不能重开下一局');
    const from = hostSse.count;
    const rm = await act(code, hostToken, 'rematch');
    ok(rm.ok, '本局结束后房主可以重开');
    const lobby = await hostSse.waitFor((s) => s.room.stage === 'lobby' && s.state === null, { from });
    eq(lobby.room.members.length, 2, '重开后保留原座位与机器人设置');
    ok(!lobby.reaction, '重开后清空卖出决定');
    const restarted = await act(code, hostToken, 'startGame');
    ok(restarted.ok, '重开后可以再次开始');
    await hostSse.waitFor((s) => s.room.stage === 'dream', { from });

    const h2 = await api('POST', '/api/rooms', { name: '房主二' });
    const j2 = await api('POST', '/api/rooms/' + h2.snap.room.code + '/join', { name: '客人二' });
    ok(h2.ok && j2.ok, '可创建第二个房间');
    const c2 = h2.snap.room.code;
    const from2 = 0;
    const cA = connect(c2, h2.token, 'cA');
    const cB = connect(c2, j2.token, 'cB');
    await cA.ready; await cB.ready;
    await cA.waitFor((s) => s.room.members.length === 2, { from: from2 });
    const leaveGuest = await act(c2, j2.token, 'leave');
    ok(leaveGuest.ok && leaveGuest.left, '客人可以退出还在大厅的房间');
    await cA.waitFor((s) => s.room.members.length === 1 && s.room.members[0].pid === 0, { from: from2 + 1 });
    const leaveHost = await act(c2, h2.token, 'leave');
    ok(leaveHost.ok && leaveHost.left, '最后一位玩家退出后房间删除');
    ok(!app.rooms.has(c2), '空房间已从内存移除');
  }

  /* ---------- 8. 房主新开一局 / 终止本局，玩家认输与离开（两人房间） ---------- */
  {
    const room = app.rooms.get(code);
    // 接第 7 节：房间已由房主用原班两人重新开始，目前正在选梦想阶段。
    eq(room.stage, 'dream', '重开后当前处于选梦想阶段');
    ok((await act(code, guestToken, 'terminateGame')).status === 400, '非房主不能终止本局');
    const from = hostSse.count;
    const term = await act(code, hostToken, 'terminateGame');
    ok(term.ok, '房主可以在选梦想阶段终止本局并回大厅');
    const l1 = await hostSse.waitFor((s) => s.room.stage === 'lobby' && s.state === null, { from });
    eq(l1.room.members.map((m) => m.name), ['甲玩家', '乙玩家'], '终止本局后保留大厅座位');

    ok((await act(code, hostToken, 'startGame')).ok, '终止后可以再次开始');
    await hostSse.waitFor((s) => s.room.stage === 'dream', { from });
    await act(code, hostToken, 'chooseDream', { dreamId: 'd3' });
    await act(code, guestToken, 'chooseDream', { dreamId: 'd4' });
    const playing1 = await hostSse.waitFor((s) => s.room.stage === 'playing', { from });
    ok(playing1.state.players[0].dream === 'd3' && playing1.state.players[1].dream === 'd4', '新一局梦想重新选择成功');
    ok((await act(code, guestToken, 'restartGame')).status === 400, '非房主不能新开一局');
    const from2 = hostSse.count;
    const restart = await act(code, hostToken, 'restartGame');
    ok(restart.ok, '房主可以在对局进行中新开一局');
    const fresh = await hostSse.waitFor((s) => s.room.stage === 'dream' && s.state && s.state.turnNo === 0 && s.state.log.length === 1, { from: from2 });
    eq(fresh.state.round, 1, '新开的一局回到第 1 轮');
    eq(fresh.state.players.map((p) => p.name), ['甲玩家', '乙玩家'], '新开一局保留原班玩家');
    eq(fresh.dreamQueue, [0, 1], '新开一局重新进入选梦想阶段');
    await act(code, hostToken, 'chooseDream', { dreamId: 'd5' });
    await act(code, guestToken, 'chooseDream', { dreamId: 'd6' });
    await hostSse.waitFor((s) => s.room.stage === 'playing', { from });

    const from3 = hostSse.count;
    const resign = await act(code, guestToken, 'resign');
    ok(resign.ok, '玩家可以中途认输');
    const won = await hostSse.waitFor((s) => s.state && s.state.over, { from: from3 });
    eq(won.state.winner, 0, '两人局一人认输后另一位玩家立即获胜');
    eq(won.state.players[1].out, true, '认输者标记为出局');
    ok(won.state.log.some((l) => l.kind === 'event' && l.text.includes('认输')), '认输写入对局记录');
    eq(room.members.length, 2, '认输后仍留在房间观战');
    ok((await act(code, guestToken, 'resign')).status === 400, '已认输的玩家不能重复认输');

    const from4 = hostSse.count;
    const leave = await act(code, guestToken, 'leaveGame');
    ok(leave.ok && leave.left, '认输后的玩家可以再离开房间');
    eq(room.members.find((m) => m.pid === 1).departed, true, '离开的玩家不再参与后续新局');
    const noRestart = await act(code, hostToken, 'restartGame');
    ok(noRestart.status === 400 && !noRestart.ok, '只剩 1 位在座玩家时不能直接新开一局');
    ok(room.state && room.state.over, '新开失败不会破坏当前已结束的对局');
    const from5 = hostSse.count;
    const term2 = await act(code, hostToken, 'terminateGame');
    ok(term2.ok, '房主终止本局返回大厅并清理已离开玩家');
    const l2 = await hostSse.waitFor((s) => s.room.stage === 'lobby' && s.state === null && s.room.members.length === 1, { from: from5 });
    eq(l2.room.members[0].name, '甲玩家', '离开的座位被移除，房主仍在大厅');
  }

  /* ---------- 9. 三人局：中途认输后继续；当前玩家认输则直接决出胜者 ---------- */
  {
    const h = await api('POST', '/api/rooms', { name: '甲三' });
    const g = await api('POST', '/api/rooms/' + h.snap.room.code + '/join', { name: '乙三' });
    const k = await api('POST', '/api/rooms/' + h.snap.room.code + '/join', { name: '丙三' });
    const c3 = h.snap.room.code;
    const tokens3 = [h.token, g.token, k.token];
    const sH = connect(c3, h.token, 'sH3');
    const sG = connect(c3, g.token, 'sG3');
    const sK = connect(c3, k.token, 'sK3');
    await sH.ready; await sG.ready; await sK.ready;
    await sH.waitFor((s) => s.room.members.length === 3);
    ok((await act(c3, h.token, 'startGame')).ok, '三人房间开始游戏');
    await sH.waitFor((s) => s.room.stage === 'dream');
    for (let i = 0; i < 3; i++) ok((await act(c3, tokens3[i], 'chooseDream', { dreamId: 'd' + (i + 1) })).ok, '三人依次选梦想 ' + (i + 1));
    const p0 = await sH.waitFor((s) => s.room.stage === 'playing');
    const cur = p0.state.cur;
    const noncur = (cur + 1) % 3;
    const from = sH.count;
    const r1 = await act(c3, tokens3[noncur], 'resign');
    ok(r1.ok, '三人局中非当前玩家可以认输');
    const afterR1 = await sH.waitFor((s) => s.state && s.state.players[noncur].out, { from });
    ok(afterR1.state.over === false && afterR1.state.cur === cur, '仍有两人在局内，游戏继续且回合不变');
    const remaining = [0, 1, 2].find((i) => i !== cur && i !== noncur);
    const from2 = sH.count;
    const r2 = await act(c3, tokens3[cur], 'resign');
    ok(r2.ok, '当前玩家可以中途认输');
    const afterR2 = await sH.waitFor((s) => s.state && s.state.over, { from: from2 });
    eq(afterR2.state.winner, remaining, '当前玩家认输且仅剩一人时直接判胜');
    ok(afterR2.state.players[cur].out === true && afterR2.state.phase === 'over', '当前玩家出局，整局进入结束状态');
    ok((await act(c3, tokens3[remaining], 'startGame')).status === 400, '对局进行中不能再次开始');
  }

  /* ---------- 10. 玩家在对局中离开：视同认输，房主离开时房主自动转移 ---------- */
  {
    const h = await api('POST', '/api/rooms', { name: '甲四' });
    const g = await api('POST', '/api/rooms/' + h.snap.room.code + '/join', { name: '乙四' });
    const k = await api('POST', '/api/rooms/' + h.snap.room.code + '/join', { name: '丙四' });
    const c4 = h.snap.room.code;
    const tokens4 = [h.token, g.token, k.token];
    const sH = connect(c4, h.token, 'sH4');
    const sG = connect(c4, g.token, 'sG4');
    const sK = connect(c4, k.token, 'sK4');
    await sH.ready; await sG.ready; await sK.ready;
    await sH.waitFor((s) => s.room.members.length === 3);
    await act(c4, h.token, 'startGame');
    await sH.waitFor((s) => s.room.stage === 'dream');
    for (let i = 0; i < 3; i++) await act(c4, tokens4[i], 'chooseDream', { dreamId: 'd' + (i + 5) });
    const playing = await sH.waitFor((s) => s.room.stage === 'playing');
    ok(playing.room.hostPid === 0, '开局时房主仍是第一位玩家');
    const fromG = sG.count, fromK = sK.count;
    const left = await act(c4, h.token, 'leaveGame');
    ok(left.ok && left.left, '房主在对局中也能离开房间');
    const afterLeave = await sG.waitFor((s) => s.state && s.state.players[0].out, { from: fromG });
    eq(afterLeave.room.hostPid, 1, '房主离开后自动转给下一位仍在房间的人类玩家');
    eq(afterLeave.me.isHost, true, '新房主收到房主身份');
    ok(afterLeave.state.over === false, '三人局离开一人后其余两人继续对战');
    ok(afterLeave.state.log.some((l) => l.text.includes('离开房间，视同认输')), '中途离开视同认输并写入记录');
    const newHostSnap = await sK.waitFor((s) => s.room.hostPid === 1, { from: fromK });
    eq(newHostSnap.me.isHost, false, '另一位玩家看到新房主但自己不是房主');
    ok((await api('GET', '/api/rooms/' + c4 + '?token=' + encodeURIComponent(h.token))).status === 401, '离开房间后旧令牌立即失效');
    const fromEnd = sG.count;
    const newHostTerm = await act(c4, g.token, 'terminateGame');
    ok(newHostTerm.ok, '新房主可以终止本局');
    const l4 = await sG.waitFor((s) => s.room.stage === 'lobby' && s.state === null, { from: fromEnd });
    eq(l4.room.members.map((m) => m.name), ['乙四', '丙四'], '离开玩家被清理，剩余座位重新排列');
    eq(l4.room.hostPid, 0, '新房主在大厅排第 0 位');
  }

  /* ---------- 11. 转卖机会：人类抽卡者向另一位人类报价、还价、成交 ---------- */
  {
    const h = await api('POST', '/api/rooms', { name: '甲交' });
    const g = await api('POST', '/api/rooms/' + h.snap.room.code + '/join', { name: '乙交' });
    const cT = h.snap.room.code, ht = h.token, gt = g.token;
    const sH = connect(cT, ht, 'tH'), sG = connect(cT, gt, 'tG');
    await sH.ready; await sG.ready;
    await sH.waitFor((s) => s.room.members.length === 2);
    await act(cT, ht, 'startGame');
    await sH.waitFor((s) => s.room.stage === 'dream');
    await act(cT, ht, 'chooseDream', { dreamId: 'd3' });
    await act(cT, gt, 'chooseDream', { dreamId: 'd4' });
    await sH.waitFor((s) => s.room.stage === 'playing');
    const room = app.rooms.get(cT), st = room.state;
    const estate = D.bigDeals.find((c) => c.id === 'B09');
    const setupDeal = () => {
      room.reaction = null;
      st.over = false; st.winner = null; st.cur = 0; st.phase = 'deal';
      st.players.forEach((p) => { p.cash = 30000; p.assets = []; p.out = false; });
      st.pending = { type: 'deal', deck: 'big', card: estate };
    };
    setupDeal();
    st.pending.card = D.smallDeals.find((c) => c.id === 'S17');
    ok((await act(cT, ht, 'tradeOffer', { buyerPid: 1, price: 100 })).status === 400, '股票机会卡不能发起转卖');
    st.pending.card = estate;
    ok((await act(cT, gt, 'tradeOffer', { buyerPid: 0, price: 100 })).status === 400, '没抽到卡的人不能发起转卖');
    ok((await act(cT, ht, 'tradeOffer', { buyerPid: 0, price: 100 })).status === 400, '不能把机会卖给自己');
    ok((await act(cT, ht, 'tradeOffer', { buyerPid: 1, price: -1 })).status === 400, '负数转卖价被拒绝');
    ok((await act(cT, ht, 'tradeOffer', { buyerPid: 1, price: 30001 })).status === 400, '超过买方现金的报价被拒绝');

    const fromOffer = sH.count;
    ok((await act(cT, ht, 'tradeOffer', { buyerPid: 1, price: 3000 })).ok, '抽卡者向人类玩家发出转卖报价');
    const t1 = await sH.waitFor((s) => s.state && s.state.pending && s.state.pending.trade, { from: fromOffer });
    eq(t1.state.pending.trade, { sellerPid: 0, buyerPid: 1, price: 3000, proposedBy: 'seller', round: 1 }, '报价状态同步给所有人');
    const g1 = await sG.waitFor((s) => s.state && s.state.pending && s.state.pending.trade, { from: 0 });
    ok(g1.state.pending.trade.price === 3000, '另一端也收到报价');
    ok((await act(cT, ht, 'buyDeal', {})).status === 400, '转卖协商中抽卡者不能直接买下');
    ok((await act(cT, ht, 'passDeal', {})).status === 400, '转卖协商中抽卡者不能直接放弃');
    ok((await act(cT, ht, 'tradeResponse', { decision: 'accept' })).status === 400, '报价方不能自己接受报价');

    const fromCounter = sH.count;
    ok((await act(cT, gt, 'tradeResponse', { decision: 'counter', price: 2000 })).ok, '没轮到回合的买方可以针对转卖还价');
    const t2 = await sH.waitFor((s) => s.state.pending && s.state.pending.trade && s.state.pending.trade.proposedBy === 'buyer', { from: fromCounter });
    eq(t2.state.pending.trade.price, 2000, '买方还价同步');
    ok((await act(cT, gt, 'tradeResponse', { decision: 'accept' })).status === 400, '还价方不能立刻接受自己的还价');

    ok((await act(cT, ht, 'tradeResponse', { decision: 'counter', price: 2500 })).ok, '卖方可以再报价');
    await sG.waitFor((s) => s.state && s.state.pending && s.state.pending.trade && s.state.pending.trade.proposedBy === 'seller' && s.state.pending.trade.price === 2500, { from: 0 });
    const fromAcceptG = sG.count, fromAcceptH = sH.count;
    ok((await act(cT, gt, 'tradeResponse', { decision: 'accept' })).ok, '买方接受最终报价');
    const done = await sG.waitFor((s) => s.state && s.state.phase === 'end' && !s.state.pending, { from: fromAcceptG });
    eq(done.state.players[0].cash, 32500, '卖方收到转卖价：30000 + 2500');
    eq(done.state.players[1].cash, 15500, '买方支付 2500 转卖价 + 12000 首付');
    eq(done.state.players[1].assets.length, 1, '资产归买方');
    eq(done.state.players[0].assets.length, 0, '卖方不保留资产');
    const doneH = await sH.waitFor((s) => s.state && s.state.phase === 'end' && !s.state.pending, { from: fromAcceptH });
    eq(doneH.state.players[1].assets[0].name, '双拼别墅（2户）', '双方同步看到买方买下资产');
    ok(done.state.log.some((l) => l.kind === 'deal' && l.text.includes('议价 $2,500')), '成交写入共享记录');

    // 买方拒绝：协商清空，机会仍属于抽卡者
    setupDeal();
    const fromOffer2 = sH.count;
    ok((await act(cT, ht, 'tradeOffer', { buyerPid: 1, price: 500 })).ok, '再次发起报价');
    await sH.waitFor((s) => s.state.pending && s.state.pending.trade, { from: fromOffer2 });
    const fromReject = sH.count;
    ok((await act(cT, gt, 'tradeResponse', { decision: 'reject' })).ok, '买方拒绝转卖报价');
    const rejected = await sH.waitFor((s) => s.state && s.state.pending && s.state.pending.card && !s.state.pending.trade, { from: fromReject });
    ok(rejected.state.phase === 'deal' && rejected.state.cur === 0, '被拒绝后机会仍有效，回到抽卡者决定');
    ok((await act(cT, gt, 'tradeResponse', { decision: 'accept' })).status === 400, '被拒绝的报价不能隔空接受');
    ok((await act(cT, ht, 'passDeal', {})).ok, '拒绝后抽卡者可以放弃机会');
    await sH.waitFor((s) => s.state && s.state.phase === 'end', { from: fromReject });

    // 发起方撤回报价
    setupDeal();
    const fromOffer3 = sH.count;
    ok((await act(cT, ht, 'tradeOffer', { buyerPid: 1, price: 800 })).ok, '第三次发起报价');
    await sH.waitFor((s) => s.state.pending && s.state.pending.trade, { from: fromOffer3 });
    const fromCancel = sH.count;
    ok((await act(cT, ht, 'tradeCancel', {})).ok, '卖方可以撤回报价');
    const cancelled = await sH.waitFor((s) => s.state && s.state.pending && !s.state.pending.trade, { from: fromCancel });
    ok(cancelled.state.phase === 'deal' && cancelled.state.cur === 0, '撤回后回到抽卡者的机会卡决定');
  }

  /* ---------- 12. 机器人买家：自动接受、自动还价 ---------- */
  {
    const h = await api('POST', '/api/rooms', { name: '人机交' });
    const cT = h.snap.room.code, ht = h.token;
    await act(cT, ht, 'addBot', {});
    const sH = connect(cT, ht, 'botTradeH');
    await sH.ready;
    await sH.waitFor((s) => s.room.members.length === 2);
    await act(cT, ht, 'startGame');
    await sH.waitFor((s) => s.room.stage === 'dream');
    await act(cT, ht, 'chooseDream', { dreamId: 'd5' });
    await sH.waitFor((s) => s.room.stage === 'playing');
    const room = app.rooms.get(cT), st = room.state;
    const estate = D.bigDeals.find((c) => c.id === 'B09');
    const setupDeal = () => {
      room.reaction = null;
      st.over = false; st.winner = null; st.cur = 0; st.phase = 'deal';
      st.players.forEach((p) => { p.cash = 30000; p.assets = []; p.out = false; });
      st.pending = { type: 'deal', deck: 'big', card: estate };
    };
    setupDeal();
    const from1 = sH.count;
    ok((await act(cT, ht, 'tradeOffer', { buyerPid: 1, price: 1000 })).ok, '人类向机器人买家报价 $1,000');
    const accepted = await sH.waitFor((s) => s.state && s.state.phase === 'end' && !s.state.pending, { from: from1, timeout: 8000 });
    eq(accepted.state.players[1].assets[0].name, '双拼别墅（2户）', '机器人在估值内自动接受，资产归机器人');
    eq(room.state.players[0].cash, 31000, '人类卖方收到转卖价 $1,000');
    ok(room.state.players[1].cash === 17000, '机器人支付 1000 转卖价 + 12000 首付后余 17000');
    ok(room.state.log.some((l) => l.kind === 'ai' && l.text.includes('接受转卖报价')), '机器人接受报价写入 AI 日志');

    setupDeal();
    const from2 = sH.count;
    ok((await act(cT, ht, 'tradeOffer', { buyerPid: 1, price: 10000 })).ok, '人类向机器人报出高于估值上限的价格');
    const counter = await sH.waitFor((s) => s.state && s.state.pending && s.state.pending.trade && s.state.pending.trade.proposedBy === 'buyer', { from: from2, timeout: 8000 });
    const botPrice = counter.state.pending.trade.price;
    ok(botPrice > 0 && botPrice < 10000, '机器人自动还价，价格低于要价');
    ok(room.state.log.some((l) => l.kind === 'ai' && l.text.includes('还价')), '机器人还价写入 AI 日志');
    const from3 = sH.count;
    ok((await act(cT, ht, 'tradeResponse', { decision: 'accept' })).ok, '人类卖方接受机器人还价');
    await sH.waitFor((s) => s.state && s.state.phase === 'end' && !s.state.pending, { from: from3 });
    eq(room.state.players[0].cash, 30000 + botPrice, '按机器人还价成交，卖方收到相应金额');
    eq(room.state.players[1].assets.length, 1, '还价成交后资产归机器人');
  }

  /* ---------- 13. 买方在议价中离开：只取消报价，不破坏卖方仍在处理的机会卡 ---------- */
  {
    const h = await api('POST', '/api/rooms', { name: '甲离交' });
    const cT = h.snap.room.code;
    const g = await api('POST', '/api/rooms/' + cT + '/join', { name: '乙离交' });
    const k = await api('POST', '/api/rooms/' + cT + '/join', { name: '丙离交' });
    const ht = h.token, gt = g.token, kt = k.token;
    const sH = connect(cT, ht, 'leaveTradeH'), sK = connect(cT, kt, 'leaveTradeK');
    await sH.ready; await sK.ready;
    await sH.waitFor((s) => s.room.members.length === 3);
    await act(cT, ht, 'startGame');
    await sH.waitFor((s) => s.room.stage === 'dream');
    await act(cT, ht, 'chooseDream', { dreamId: 'd1' });
    await act(cT, gt, 'chooseDream', { dreamId: 'd2' });
    await act(cT, kt, 'chooseDream', { dreamId: 'd3' });
    await sH.waitFor((s) => s.room.stage === 'playing');
    const room = app.rooms.get(cT), st = room.state;
    room.reaction = null;
    st.over = false; st.winner = null; st.cur = 0; st.phase = 'deal';
    st.players.forEach((p) => { p.cash = 30000; p.assets = []; p.out = false; });
    st.pending = { type: 'deal', deck: 'big', card: D.bigDeals.find((c) => c.id === 'B09') };
    const from = sH.count;
    ok((await act(cT, ht, 'tradeOffer', { buyerPid: 1, price: 1000 })).ok, '卖方向买方乙报价');
    await sH.waitFor((s) => s.state && s.state.pending && s.state.pending.trade, { from });
    const fromLeave = sH.count;
    ok((await act(cT, gt, 'leaveGame')).ok, '买方乙在议价中离开房间');
    const afterLeave = await sH.waitFor((s) => s.state && s.state.phase === 'deal' && s.state.pending && s.state.pending.card && !s.state.pending.trade, { from: fromLeave });
    eq(afterLeave.state.pending.card.id, 'B09', '买方离开只取消报价，机会卡仍归抽卡者');
    eq(afterLeave.state.phase, 'deal', '抽卡者仍可继续决定这张机会卡');
    eq(afterLeave.state.cur, 0, '回合仍属于抽卡者');
    ok(afterLeave.state.players[1].out === true, '离开的买方视同认输出局');
    ok((await act(cT, ht, 'tradeOffer', { buyerPid: 2, price: 500 })).ok, '抽卡者可以改向另一位在局玩家报价');
    await sK.waitFor((s) => s.state && s.state.pending && s.state.pending.trade && s.state.pending.trade.buyerPid === 2, { from: 0 });
    ok((await act(cT, kt, 'tradeResponse', { decision: 'reject' })).ok, '新的买方可以拒绝');
    ok((await act(cT, ht, 'passDeal', {})).ok, '所有协商取消后抽卡者仍可放弃机会');
    await sH.waitFor((s) => s.state && s.state.phase === 'end', { from: fromLeave });
  }

  console.log('\n──────────────────────────────────────────');
  if (failures.length) { console.log('失败：'); failures.forEach((f) => console.log('  ✗ ' + f)); }
  console.log(`通过 ${passed} / ${passed + failed}${failed ? `，失败 ${failed}` : '，全部通过 ✓'}`);
} catch (e) {
  failed++;
  console.error('测试异常：', e);
} finally {
  for (const c of sseClients) c.close();
  await app.close();
}
process.exit(failed ? 1 : 0);
