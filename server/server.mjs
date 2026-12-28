#!/usr/bin/env node
/* =========================================================================
 * CASHFLOW 101 · 本机联机房间服务
 * 仅使用 Node 内置模块：静态页面 + HTTP API + SSE 实时推送。
 * 规则校验全部在服务端执行；浏览器里看不到其他玩家的私有令牌。
 * ========================================================================= */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

/* ------------------------------ 载入游戏引擎 ------------------------------ */
function loadGame() {
  const sandbox = { console, setTimeout, clearTimeout, setInterval, clearInterval, Math, Date };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  for (const rel of ['assets/data.js', 'assets/engine.js', 'assets/ai.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), sandbox, { filename: rel });
  }
  return { G: sandbox.CFGame, AI: sandbox.CFAI, D: sandbox.CF_DATA };
}
const { G, AI, D } = loadGame();

const MAX_PLAYERS = 6;
const MIN_PLAYERS = 2;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 4;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, data) {
  if (res.headersSent) { try { res.end(); } catch {} return; }
  const body = Buffer.from(JSON.stringify(data), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function readJson(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('请求内容过大'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) { resolve({}); return; }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(Object.assign(new Error('请求格式不正确'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function cleanName(raw) {
  return String(raw == null ? '' : raw)
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 12);
}

function normalizeCode(raw) {
  return String(raw || '').trim().toUpperCase();
}

function randomToken() {
  return crypto.randomBytes(24).toString('base64url');
}

function randomCode(rooms) {
  for (let tries = 0; tries < 2000; tries++) {
    let code = '';
    for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
    if (!rooms.has(code)) return code;
  }
  return 'R' + crypto.randomBytes(4).toString('hex').toUpperCase();
}

/* =========================================================================
 * createGameServer(options)
 *   port / host 由调用方 listen；测试可传 aiDelayMs、reactionTimeoutMs。
 * ========================================================================= */
export function createGameServer(options = {}) {
  const aiDelayMs = options.aiDelayMs == null ? 900 : Math.max(0, Number(options.aiDelayMs));
  const reactionTimeoutMs = options.reactionTimeoutMs == null ? 45000 : Math.max(10, Number(options.reactionTimeoutMs));
  const rooms = new Map();

  function reindex(room) {
    room.members.forEach((m, i) => { m.pid = i; });
  }

  function memberByToken(room, token) {
    if (!token) return null;
    return room.members.find((m) => !m.isBot && m.token === token) || null;
  }

  function addMember(room, name, isBot) {
    const member = {
      id: (isBot ? 'b' : 'h') + crypto.randomBytes(6).toString('hex'),
      pid: room.members.length,
      name,
      isBot: !!isBot,
      connected: true,
      token: isBot ? null : randomToken(),
      departed: false,
    };
    room.members.push(member);
    reindex(room);
    return member;
  }

  function newRoom(code, hostName) {
    const room = {
      code,
      stage: 'lobby',                 // lobby | dream | playing
      createdAt: Date.now(),
      updatedAt: Date.now(),
      hostId: null,
      members: [],
      state: null,
      dreamQueue: [],
      reaction: null,
      aiTimer: null,
      reactionTimer: null,
      clients: new Set(),             // { res, token, heartbeat }
      botCounter: 0,
    };
    const host = addMember(room, hostName, false);
    room.hostId = host.id;
    rooms.set(code, room);
    return room;
  }

  function publicRoom(room) {
    const host = room.members.find((m) => m.id === room.hostId);
    return {
      code: room.code,
      stage: room.stage,
      minPlayers: MIN_PLAYERS,
      maxPlayers: MAX_PLAYERS,
      hostPid: host ? host.pid : null,
      lanUrls: Array.isArray(room.lanUrls) ? room.lanUrls.slice() : [],
      members: room.members.map((m) => ({
        pid: m.pid, name: m.name, isBot: m.isBot, connected: m.connected,
        isHost: m.id === room.hostId,
      })),
    };
  }

  function snapshotFor(room, member) {
    return {
      v: 1,
      serverTime: Date.now(),
      room: publicRoom(room),
      me: { pid: member.pid, name: member.name, isHost: member.id === room.hostId },
      state: room.stage === 'lobby' ? null : room.state,
      dreamQueue: room.stage === 'dream' ? room.dreamQueue.slice() : [],
      reaction: room.reaction ? {
        kind: room.reaction.kind,
        decisionPid: room.reaction.decisionPid,
        queue: room.reaction.queue.slice(),
        index: room.reaction.index,
        done: room.reaction.done.slice(),
      } : null,
    };
  }

  function writeSse(res, event, data) {
    if (res.writableEnded || res.destroyed) return;
    try { res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'); } catch {}
  }

  function broadcast(room) {
    room.updatedAt = Date.now();
    for (const client of room.clients) {
      const member = memberByToken(room, client.token);
      if (!member) continue;
      writeSse(client.res, 'snapshot', snapshotFor(room, member));
    }
  }

  function clearAiTimer(room) {
    if (room.aiTimer) { clearTimeout(room.aiTimer); room.aiTimer = null; }
  }

  function clearReactionTimer(room) {
    if (room.reactionTimer) { clearTimeout(room.reactionTimer); room.reactionTimer = null; }
  }

  function clearRoomTimers(room) {
    clearAiTimer(room);
    clearReactionTimer(room);
  }

  /* ------------------------------ 出牌后的公共窗口（股票/市场卖出） ------------------------------ */
  function isReactionPhase(state) {
    if (!state || state.over || !state.pending) return false;
    if (state.phase === 'stockSell') return true;
    return state.phase === 'market' && state.pending.card && state.pending.card.kind === 'buyer';
  }

  function eligibleForReaction(state, reaction, pid) {
    const card = state.pending && state.pending.card;
    if (!card) return [];
    let all = [];
    if (reaction.kind === 'stockSell') all = G.stockSellEligible(state, card);
    else all = G.marketEligible(state, card);
    return all.filter((e) => e.pid === pid);
  }

  function assetKey(pid, asset) { return pid + ':' + asset.id; }

  function armReactionTimeout(room) {
    clearReactionTimer(room);
    if (!room.reaction) return;
    room.reactionTimer = setTimeout(() => {
      room.reactionTimer = null;
      if (!room.reaction) return;
      const pid = room.reaction.decisionPid;
      finishReactionDecision(room, pid, []);
    }, reactionTimeoutMs);
    room.reactionTimer.unref && room.reactionTimer.unref();
  }

  function startReaction(room) {
    if (room.reaction) return true;
    const state = room.state;
    if (!isReactionPhase(state)) return false;
    const card = state.pending.card;
    const elig = state.phase === 'stockSell' ? G.stockSellEligible(state, card) : G.marketEligible(state, card);
    // 求购型市场风云如果没有任何持有者：不自动掠过，保留卡面让抽中的人类玩家点击关闭。
    if (state.phase === 'market' && card.kind === 'buyer' && !elig.length) return false;
    const botIds = [];
    const humanPids = [];
    for (const e of elig) {
      const owner = state.players[e.pid];
      if (!owner) continue;
      if (owner.isBot) {
        let sell = false;
        let reason = '';
        if (state.phase === 'stockSell') {
          sell = card.price > (e.asset.price || 0);
          reason = '今日价 $' + G.fmt(card.price) + (sell ? ' 高于' : ' 不高于') + '成本 $' + G.fmt(e.asset.price || 0);
        } else {
          const choice = AI.evalSell(state, card, e.pid, e.asset);
          sell = !!(choice && choice.sell);
          reason = choice && choice.reason ? choice.reason : '';
        }
        if (sell) botIds.push(assetKey(e.pid, e.asset));
        G.log(state, 'ai', '🤖 ' + owner.name + '：' + (sell ? '按今日规则卖出' : '不卖') + '「' + e.asset.name + '」', reason);
      } else if (!humanPids.includes(e.pid)) {
        humanPids.push(e.pid);
      }
    }
    if (humanPids.length) {
      room.reaction = {
        kind: state.phase === 'stockSell' ? 'stockSell' : 'market',
        queue: humanPids,
        index: 0,
        decisionPid: humanPids[0],
        done: [],
        sellIds: botIds,
      };
      armReactionTimeout(room);
      return true;
    }
    // 没有人类需要决定，直接按机器人的选择结算。
    if (state.phase === 'stockSell') G.resolveStockSell(state, { sellIds: botIds });
    else G.resolveMarket(state, { sellIds: botIds });
    return false;
  }

  function finishReactionDecision(room, pid, rawIds) {
    const reaction = room.reaction;
    if (!reaction || reaction.decisionPid !== pid) return false;
    const state = room.state;
    if (!state || !state.pending) { room.reaction = null; clearReactionTimer(room); return false; }
    const allowed = new Set(eligibleForReaction(state, reaction, pid).map((e) => assetKey(e.pid, e.asset)));
    const picked = [];
    if (Array.isArray(rawIds)) {
      for (const raw of rawIds) {
        const key = String(raw);
        if (allowed.has(key) && !picked.includes(key)) picked.push(key);
      }
    }
    for (const key of picked) reaction.sellIds.push(key);
    reaction.done.push(pid);
    reaction.index += 1;
    clearReactionTimer(room);
    if (reaction.index < reaction.queue.length) {
      reaction.decisionPid = reaction.queue[reaction.index];
      armReactionTimeout(room);
      broadcast(room);
      return true;
    }
    const done = reaction;
    room.reaction = null;
    if (done.kind === 'stockSell') G.resolveStockSell(state, { sellIds: done.sellIds });
    else G.resolveMarket(state, { sellIds: done.sellIds });
    afterChange(room);
    return true;
  }

  /* ------------------------------ AI 回合推进 ------------------------------ */
  function scheduleAI(room) {
    if (room.aiTimer || room.reaction || !room.state || room.state.over || room.stage !== 'playing') return;
    const cur = room.state.players[room.state.cur];
    if (!cur || !cur.isBot) return;
    if (isReactionPhase(room.state)) return;
    room.aiTimer = setTimeout(() => {
      room.aiTimer = null;
      runAIStep(room);
    }, aiDelayMs);
    room.aiTimer.unref && room.aiTimer.unref();
  }

  function runAIStep(room) {
    if (room.stage !== 'playing' || !room.state || room.state.over || room.reaction) return;
    const state = room.state;
    const cur = state.players[state.cur];
    if (!cur || !cur.isBot) return;
    if (isReactionPhase(state)) { afterChange(room); return; }
    let rec = null;
    try {
      rec = AI.act(state);
    } catch (err) {
      console.error('[ai]', err);
      broadcast(room);
      return;
    }
    if (!rec) { broadcast(room); return; }
    afterChange(room);
  }

  function afterChange(room) {
    if (!room.state || room.stage !== 'playing' || room.state.over) {
      clearRoomTimers(room);
      room.reaction = null;
      broadcast(room);
      return;
    }
    // 人类卖家向机器人买家报价后，由机器人立刻按自己的估值接受、还价或拒绝。
    if (room.state.pending && room.state.pending.trade) {
      const trp = G.tradeResponderPid(room.state);
      const responder = room.state.players[trp];
      if (responder && responder.isBot && trp === room.state.pending.trade.buyerPid) {
        try { AI.respondTrade(room.state); } catch (err) { console.error('[trade-ai]', err); }
      }
    }
    if (isReactionPhase(room.state) && !room.reaction) {
      const waiting = startReaction(room);
      if (waiting) { broadcast(room); return; }
    }
    if (!room.reaction && room.stage === 'playing' && !room.state.over) {
      const cur = room.state.players[room.state.cur];
      if (cur && cur.isBot) scheduleAI(room);
      else clearAiTimer(room);
    }
    broadcast(room);
  }

  /* ------------------------------ 退出 / 认输 / 房主重开 ------------------------------ */
  function detachClientToken(room, token) {
    if (!token) return;
    for (const c of [...room.clients]) {
      if (c.token !== token) continue;
      clearInterval(c.heartbeat);
      room.clients.delete(c);
      try { c.res.end(); } catch {}
    }
  }

  function pruneDeparted(room) {
    const before = room.members.length;
    room.members = room.members.filter((m) => !m.departed);
    if (room.members.length === before) return false;
    if (!room.members.some((m) => m.id === room.hostId)) {
      const next = room.members.find((m) => !m.isBot) || room.members[0];
      room.hostId = next ? next.id : null;
    }
    reindex(room);
    return true;
  }

  function closeRoom(room) {
    clearRoomTimers(room);
    room.reaction = null;
    for (const c of [...room.clients]) {
      clearInterval(c.heartbeat);
      room.clients.delete(c);
      try { c.res.end(); } catch {}
    }
    rooms.delete(room.code);
  }

  function settleReactionForExit(room) {
    if (!room.reaction) return;
    const rr = room.reaction;
    clearReactionTimer(room);
    room.reaction = null;
    if (!room.state || !room.state.pending) return;
    G.log(room.state, 'system', '有玩家退出，尚未完成的卖出决定按「不卖」处理');
    if (rr.kind === 'stockSell') G.resolveStockSell(room.state, { sellIds: rr.sellIds });
    else G.resolveMarket(room.state, { sellIds: rr.sellIds });
  }

  // 把一位仍在局内的人类标记为出局；如果他是当前玩家就顺延回合，人数只剩一人时直接判胜。
  // 只修改 state，不负责广播或成员清理，调用方接着执行 afterChange / leave 处理。
  function doResign(room, member, leaving) {
    const state = room.state;
    const p = state && state.players[member.pid];
    if (!state || !p || p.isBot || p.out || state.over) return false;
    settleReactionForExit(room);
    if (state.pending && state.pending.trade && state.pending.trade.buyerPid === member.pid) {
      delete state.pending.trade;
      G.log(state, 'deal', '↩️ ' + p.name + ' 已退出，转卖协商自动取消');
    }
    p.out = true;
    G.log(state, 'event', p.name + (leaving ? ' 离开房间，视同认输' : ' 认输，退出本局'));
    const wasCur = state.cur === member.pid;
    const alive = state.players.filter((q) => !q.out);
    if (wasCur) {
      state.pending = null;
      state.dice = null;
      state.moveInfo = null;
      G.advance(state);
    } else if (alive.length <= 1) {
      state.over = true;
      state.phase = 'over';
      state.pending = null;
      state.winner = alive.length === 1 ? alive[0].id : null;
      G.log(state, alive.length === 1 ? 'win' : 'system',
        alive.length === 1 ? '🏆 ' + alive[0].name + ' 是最后留在场上的玩家 —— 获胜！' : '所有玩家都已退出 —— 游戏结束');
    }
    return true;
  }

  function leaveGame(room, member) {
    if (room.stage === 'dream') {
      // 还在选梦想阶段：直接退回大厅，避免留下已选/未选的错位座位。
      must(room.members.some((m) => m.id === member.id), '玩家不存在');
      clearRoomTimers(room);
      room.reaction = null;
      room.state = null;
      room.dreamQueue = [];
      room.stage = 'lobby';
      detachClientToken(room, member.token);
      member.token = null;
      member.connected = false;
      room.members = room.members.filter((m) => m.id !== member.id);
      if (room.hostId === member.id) {
        const next = room.members.find((m) => !m.isBot);
        room.hostId = next ? next.id : null;
      }
      reindex(room);
      if (!room.members.some((m) => !m.isBot)) closeRoom(room);
      else broadcast(room);
      return { changed: true, left: true };
    }
    if (room.stage === 'playing' && room.state) {
      if (!room.state.over) doResign(room, member, true);
      detachClientToken(room, member.token);
      member.token = null;
      member.connected = false;
      member.departed = true;
      if (room.hostId === member.id) {
        const next = room.members.find((m) => !m.isBot && !m.departed);
        room.hostId = next ? next.id : null;
      }
      if (!room.members.some((m) => !m.isBot && !m.departed)) closeRoom(room);
      else afterChange(room);
      return { changed: true, left: true };
    }
    throw err('现在不能离开房间');
  }

  /* ------------------------------ 游戏动作 ------------------------------ */
  function err(message, status = 400) {
    return Object.assign(new Error(message), { status });
  }

  function must(condition, message) {
    if (!condition) throw err(message);
  }

  function requireMyTurn(room, member) {
    must(room.stage === 'playing' && room.state, '对局还没有开始');
    const state = room.state;
    must(!state.over, '本局已经结束');
    must(!room.reaction, '请先完成当前的卖出决定');
    must(state.players[state.cur] && !state.players[state.cur].isBot, '现在是机器人回合，请稍候');
    must(member.pid === state.cur, '还没轮到你操作');
    return state;
  }

  function flag(v) { return v === true || v === 1 || v === '1' || v === 'true'; }

  function beginPlay(room) {
    const state = room.state;
    const start = crypto.randomInt(0, state.players.length);
    state.cur = start;
    state.round = 1;
    G.log(state, 'system', '掷骰定先手：' + state.players[start].name + ' 先走。');
    G.beginTurn(state);
    room.stage = 'playing';
    room.updatedAt = Date.now();
  }

  function applyFreshGame(room) {
    clearRoomTimers(room);
    room.reaction = null;
    const state = G.newGame({ players: room.members.map((m) => ({ name: m.name, isBot: m.isBot })) });
    room.state = state;
    room.dreamQueue = [];
    room.stage = 'dream';
    for (const p of state.players) {
      if (p.isBot) p.dream = D.dreams[crypto.randomInt(0, D.dreams.length)].id;
      else room.dreamQueue.push(p.id);
    }
  }

  function startGame(room) {
    pruneDeparted(room);
    must(room.members.length >= MIN_PLAYERS, '至少需要 2 位玩家；可以先添加机器人');
    // 第一位人类选择后，其余人类依次选择；队员顺序即座位顺序。
    applyFreshGame(room);
    broadcast(room);
  }

  function dispatchAction(room, member, msg) {
    const action = String(msg.action || '');

    if (action === 'addBot') {
      must(member.id === room.hostId, '只有房主可以添加机器人');
      must(room.stage === 'lobby', '对局开始后不能添加机器人');
      must(room.members.length < MAX_PLAYERS, '房间已满');
      let n = room.botCounter + 1;
      let name = '机器人' + n;
      while (room.members.some((m) => m.name === name)) { n++; name = '机器人' + n; }
      room.botCounter = n;
      addMember(room, name, true);
      broadcast(room);
      return { changed: true };
    }

    if (action === 'removeBot') {
      must(member.id === room.hostId, '只有房主可以移除机器人');
      must(room.stage === 'lobby', '对局开始后不能移除机器人');
      const target = room.members.find((m) => m.pid === Number(msg.pid) && m.id !== room.hostId && (m.isBot || !m.connected));
      must(target, '只能移除机器人或已经离线的非房主玩家');
      if (!target.isBot) detachClientToken(room, target.token);
      room.members = room.members.filter((m) => m.id !== target.id);
      reindex(room);
      broadcast(room);
      return { changed: true };
    }

    if (action === 'startGame') {
      must(member.id === room.hostId, '只有房主可以开始游戏');
      must(room.stage === 'lobby', '游戏已经开始');
      startGame(room);
      return { changed: true };
    }

    if (action === 'restartGame') {
      must(member.id === room.hostId, '只有房主可以新开一局');
      must(room.stage === 'dream' || room.stage === 'playing', '当前不在对局中');
      must(room.members.filter((m) => !m.departed).length >= MIN_PLAYERS, '人数不足 2 位，请先回大厅添加机器人或等待玩家');
      pruneDeparted(room);
      applyFreshGame(room);
      broadcast(room);
      return { changed: true };
    }

    if (action === 'terminateGame') {
      must(member.id === room.hostId, '只有房主可以终止本局');
      must(room.stage === 'dream' || room.stage === 'playing', '当前不在对局中');
      clearRoomTimers(room);
      room.reaction = null;
      pruneDeparted(room);
      room.state = null;
      room.dreamQueue = [];
      room.stage = 'lobby';
      broadcast(room);
      return { changed: true };
    }

    if (action === 'rematch') {
      must(member.id === room.hostId, '只有房主可以开始下一局');
      must(room.stage === 'playing' && room.state && room.state.over, '本局还没有结束');
      clearRoomTimers(room);
      room.reaction = null;
      pruneDeparted(room);
      room.state = null;
      room.dreamQueue = [];
      room.stage = 'lobby';
      broadcast(room);
      return { changed: true };
    }

    if (action === 'leave') {
      must(room.stage === 'lobby', '对局开始后请刷新页面或保留窗口重新连接');
      const idx = room.members.findIndex((m) => m.id === member.id);
      must(idx >= 0, '玩家不存在');
      detachClientToken(room, member.token);
      room.members.splice(idx, 1);
      if (room.hostId === member.id) {
        const nextHost = room.members.find((m) => !m.isBot) || room.members[0];
        room.hostId = nextHost ? nextHost.id : null;
      }
      reindex(room);
      if (!room.members.some((m) => !m.isBot)) {
        closeRoom(room);
      } else {
        broadcast(room);
      }
      return { changed: true, left: true };
    }

    if (action === 'chooseDream') {
      must(room.stage === 'dream' && room.state, '现在不能选择梦想');
      must(room.dreamQueue.length && room.dreamQueue[0] === member.pid, '还没轮到你选择梦想');
      const dreamId = String(msg.dreamId || '');
      must(D.dreams.some((d) => d.id === dreamId), '梦想不存在');
      room.state.players[member.pid].dream = dreamId;
      room.dreamQueue.shift();
      if (!room.dreamQueue.length) beginPlay(room);
      afterChange(room);
      return { changed: true };
    }

    if (action === 'resign') {
      must(room.stage === 'playing' && room.state, '现在不在对局中');
      must(!room.state.over, '对局已经结束');
      const rp = room.state.players[member.pid];
      must(rp && !rp.isBot, '只有人类玩家可以认输');
      must(!rp.out, '你已经认输或出局了');
      doResign(room, member, false);
      afterChange(room);
      return { changed: true };
    }

    if (action === 'leaveGame') {
      const out = leaveGame(room, member);
      return out;
    }

    if (action === 'tradeOffer') {
      const st = room.state;
      must(room.stage === 'playing' && st, '对局还没有开始');
      must(!st.over, '本局已经结束');
      must(st.phase === 'deal' && st.pending && st.pending.card, '现在没有可以转卖的机会卡');
      must(member.pid === st.cur, '只有抽到机会卡的人可以发起转卖');
      must(!st.pending.trade, '已经有一笔转卖正在协商');
      must(G.dealCanResell(st.pending.card), '这张机会卡不允许转卖');
      const buyerPid = Number(msg.buyerPid), price = Number(msg.price);
      must(Number.isInteger(buyerPid) && buyerPid >= 0 && buyerPid < st.players.length, '请选择一位买家');
      must(Number.isInteger(price) && price >= 0 && price <= 1000000000, '转卖价必须是 0 或正整数');
      must(buyerPid !== member.pid, '不能把机会卖给自己');
      const buyer = st.players[buyerPid];
      must(buyer && !buyer.out && buyer.stage !== 'fast-track', '这位玩家现在不能接手机会');
      must(buyer.cash >= price, '买家的现金不足以支付这个转卖价');
      must(G.startTrade(st, buyerPid, price), '不能发起这次转卖');
      afterChange(room);
      return { changed: true };
    }

    if (action === 'tradeResponse') {
      const st = room.state;
      must(room.stage === 'playing' && st, '对局还没有开始');
      must(!st.over, '本局已经结束');
      must(st.phase === 'deal' && st.pending && st.pending.trade, '现在没有正在协商的转卖');
      const decision = String(msg.decision || '');
      must(decision === 'accept' || decision === 'reject' || decision === 'counter', '未知的转卖回应');
      const price = Number(msg.price);
      if (decision === 'counter') must(Number.isInteger(price) && price >= 0 && price <= 1000000000, '还价必须是 0 或正整数');
      must(member.pid === G.tradeResponderPid(st), '现在不是由你回应这笔转卖');
      const ok = G.respondTrade(st, member.pid, decision, decision === 'counter' ? price : undefined);
      must(ok, decision === 'counter' ? '还价需与当前价格不同，且不能超过买方现金' : '这次转卖已经不能成交');
      afterChange(room);
      return { changed: true };
    }

    if (action === 'tradeCancel') {
      const st = room.state;
      must(room.stage === 'playing' && st, '对局还没有开始');
      must(!st.over, '本局已经结束');
      must(st.phase === 'deal' && st.pending && st.pending.trade, '现在没有正在协商的转卖');
      must(G.cancelTrade(st, member.pid), '只有买卖双方可以撤回这笔转卖');
      afterChange(room);
      return { changed: true };
    }

    if (action === 'reaction') {
      must(room.reaction, '现在没有等待中的卖出决定');
      must(member.pid === room.reaction.decisionPid, '还没轮到你做卖出决定');
      const ok = finishReactionDecision(room, member.pid, Array.isArray(msg.sellIds) ? msg.sellIds : []);
      must(ok, '卖出决定处理失败');
      return { changed: true, handled: true };
    }

    // 以下动作都需要轮到当前人类玩家。
    const state = requireMyTurn(room, member);
    const p = state.players[state.cur];
    let handled = false;

    switch (action) {
      case 'roll': {
        must(state.phase === 'roll', '现在不是掷骰阶段');
        const n = Number(msg.n);
        must(Number.isInteger(n) && G.diceChoices(state).includes(n), '不能掷这么多粒骰子');
        const res = G.rollDice(state, n);
        must(res, '掷骰失败');
        handled = true;
        break;
      }
      case 'enterFastTrack': {
        must(state.phase === 'roll', '现在不能进入快车道');
        must(G.enterFastTrack(state), '尚未满足进入快车道的条件');
        handled = true;
        break;
      }
      case 'endTurn': {
        must(state.phase === 'end', '请先处理完当前事项');
        G.endTurn(state);
        state.dice = null;
        state.moveInfo = null;
        handled = true;
        break;
      }
      case 'chooseDeal': {
        must(state.phase === 'dealChoice', '现在不能抽机会卡');
        const deck = String(msg.deck || '');
        must(deck === 'small' || deck === 'big', '未知牌堆');
        G.chooseDeal(state, deck);
        handled = true;
        break;
      }
      case 'buyDeal': {
        must(state.phase === 'deal' && state.pending && state.pending.card, '现在没有待买入的机会卡');
        must(!(state.pending && state.pending.trade), '正在协商转卖机会，请先接受、拒绝或撤回');
        const card = state.pending.card;
        if (card.type === 'stock') {
          const shares = Number(msg.shares);
          must(Number.isInteger(shares) && shares >= 1, '买入股数必须是正整数');
          must(shares * card.price <= p.cash, '现金不足，买不了这么多股');
          G.resolveDeal(state, { buy: true, shares });
        } else {
          G.resolveDeal(state, { buy: true });
        }
        handled = true;
        break;
      }
      case 'passDeal': {
        must(state.phase === 'deal' && state.pending && state.pending.card, '现在没有待放弃的机会卡');
        must(!(state.pending && state.pending.trade), '正在协商转卖机会，请先接受、拒绝或撤回');
        G.resolveDeal(state, { buy: false });
        handled = true;
        break;
      }
      case 'resolveSpecialDeal': {
        must(state.phase === 'deal' && state.pending && state.pending.card, '现在没有待处理的事件卡');
        const type = state.pending.card.type;
        must(type === 'stockSplit' || type === 'damage', '这张卡需要做买入或放弃决定');
        G.resolveDeal(state, {});
        handled = true;
        break;
      }
      case 'doDoodad': {
        must(state.phase === 'doodad' && state.pending && state.pending.card, '现在没有额外支出需要支付');
        const opt = String(msg.opt || '');
        G.resolveDoodad(state, opt === 'credit' ? { credit: true } : opt === 'finance' ? { finance: true } : {});
        handled = true;
        break;
      }
      case 'marketSkip': {
        must(state.phase === 'market' && state.pending && state.pending.card, '现在没有市场风云需要结算');
        must(
          state.pending.card.kind !== 'buyer' || G.marketEligible(state, state.pending.card).length === 0,
          '这张市场卡需要先处理卖出决定'
        );
        G.resolveMarket(state, {});
        handled = true;
        break;
      }
      case 'doCharity': {
        must(state.phase === 'charity', '现在没有慈善捐款需要决定');
        G.resolveCharity(state, flag(msg.yes));
        handled = true;
        break;
      }
      case 'ftBusiness': {
        must(state.phase === 'ftBusiness', '现在没有快车道企业需要决定');
        G.resolveFtBusiness(state, flag(msg.buy));
        handled = true;
        break;
      }
      case 'ftDream': {
        must(state.phase === 'ftDream' && state.pending, '现在没有梦想需要决定');
        G.resolveFtDream(state, flag(msg.buy));
        handled = true;
        break;
      }
      case 'ftCharity': {
        must(state.phase === 'ftCharity', '现在没有快车道慈善需要决定');
        G.resolveFtCharity(state, flag(msg.yes));
        handled = true;
        break;
      }
      case 'doLoan': {
        must(p.stage === 'rat-race', '快车道不能向银行贷款');
        must(state.phase === 'roll' || state.phase === 'end', '现在不能贷款');
        const amount = Number(msg.amount);
        must(Number.isInteger(amount) && amount >= 1000 && amount % 1000 === 0, '贷款金额必须是 $1,000 的正整数倍');
        must(G.takeLoan(state, amount), '贷款失败');
        handled = true;
        break;
      }
      case 'doRepayLoan': {
        must(p.stage === 'rat-race', '快车道不能向银行贷款');
        must(state.phase === 'roll' || state.phase === 'end', '现在不能还款');
        const amount = Number(msg.amount);
        must(Number.isInteger(amount) && amount >= 1000 && amount % 1000 === 0, '还款金额必须是 $1,000 的正整数倍');
        must(G.repayLoan(state, amount), '还款失败：请检查金额与现金');
        handled = true;
        break;
      }
      case 'doRepayDebt': {
        must(p.stage === 'rat-race', '快车道不能向银行还款');
        must(state.phase === 'roll' || state.phase === 'end', '现在不能还款');
        const key = String(msg.key || '');
        must(['home', 'education', 'car', 'creditCard', 'extra'].includes(key), '未知负债类型');
        must(G.repayDebt(state, key), '还款失败：请检查现金');
        handled = true;
        break;
      }
      default:
        throw err('未知操作：' + action);
    }

    if (handled) afterChange(room);
    return { changed: handled };
  }

  /* ------------------------------ 静态文件 ------------------------------ */
  async function serveStatic(req, res, pathname) {
    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    let target;
    if (pathname === '/' || pathname === '/online.html') target = path.join(ROOT, 'online.html');
    else if (pathname === '/index.html') target = path.join(ROOT, 'index.html');
    else if (pathname.startsWith('/assets/')) {
      const rel = pathname.slice('/assets/'.length);
      if (!rel || rel.includes('..') || rel.includes('\\') || rel.startsWith('.')) { sendJson(res, 404, { ok: false, error: '文件不存在' }); return; }
      target = path.join(ROOT, 'assets', rel);
      if (!target.startsWith(path.join(ROOT, 'assets') + path.sep)) { sendJson(res, 404, { ok: false, error: '文件不存在' }); return; }
      if (!fs.existsSync(target) || !fs.statSync(target).isFile()) { sendJson(res, 404, { ok: false, error: '文件不存在' }); return; }
    } else { sendJson(res, 404, { ok: false, error: '页面不存在' }); return; }
    const ext = path.extname(target).toLowerCase();
    if (!MIME[ext]) { sendJson(res, 404, { ok: false, error: '文件不存在' }); return; }
    try {
      const body = await fsp.readFile(target);
      res.writeHead(200, {
        'Content-Type': MIME[ext],
        'Content-Length': body.length,
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
      sendJson(res, 404, { ok: false, error: '文件不存在' });
    }
  }

  /* ------------------------------ HTTP 路由 ------------------------------ */
  const server = http.createServer(async (req, res) => {
    try {
      const proto = req.headers['x-forwarded-proto'] || 'http';
      const url = new URL(req.url, proto + '://' + (req.headers.host || 'localhost'));
      const pathname = url.pathname;

      if (req.method === 'GET' || req.method === 'HEAD') {
        if (pathname === '/api/health') { sendJson(res, 200, { ok: true, name: 'cashflow-101', rooms: rooms.size }); return; }

        let m = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]+)$/);
        if (m) {
          const room = rooms.get(normalizeCode(m[1]));
          if (!room) { sendJson(res, 404, { ok: false, error: '房间不存在或已过期' }); return; }
          const member = memberByToken(room, url.searchParams.get('token'));
          if (!member) { sendJson(res, 401, { ok: false, error: '身份已失效，请重新加入房间' }); return; }
          sendJson(res, 200, { ok: true, snap: snapshotFor(room, member) });
          return;
        }

        m = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]+)\/events$/);
        if (m) {
          const room = rooms.get(normalizeCode(m[1]));
          if (!room) { sendJson(res, 404, { ok: false, error: '房间不存在或已过期' }); return; }
          const member = memberByToken(room, url.searchParams.get('token'));
          if (!member) { sendJson(res, 401, { ok: false, error: '身份已失效，请重新加入房间' }); return; }
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
            'X-Content-Type-Options': 'nosniff',
          });
          res.write(': connected\nretry: 1500\n\n');
          member.connected = true;
          const client = { res, token: member.token, heartbeat: null };
          client.heartbeat = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 15000);
          client.heartbeat.unref && client.heartbeat.unref();
          room.clients.add(client);
          writeSse(res, 'snapshot', snapshotFor(room, member));
          broadcast(room);
          req.on('close', () => {
            clearInterval(client.heartbeat);
            room.clients.delete(client);
            const still = [...room.clients].some((c) => c.token === member.token);
            if (!still) member.connected = false;
            if (rooms.has(room.code)) broadcast(room);
          });
          return;
        }

        await serveStatic(req, res, pathname);
        return;
      }

      if (req.method === 'POST') {
        const body = await readJson(req);

        if (pathname === '/api/rooms') {
          const name = cleanName(body.name);
          if (!name) { sendJson(res, 400, { ok: false, error: '请先填写昵称' }); return; }
          const code = randomCode(rooms);
          const room = newRoom(code, name);
          room.lanUrls = lanAddresses().map((ip) => 'http://' + ip + ':' + req.socket.localPort);
          const member = room.members[0];
          sendJson(res, 201, { ok: true, token: member.token, snap: snapshotFor(room, member) });
          return;
        }

        let m = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]+)\/join$/);
        if (m) {
          const room = rooms.get(normalizeCode(m[1]));
          if (!room) { sendJson(res, 404, { ok: false, error: '房间不存在，请检查房间号' }); return; }
          if (room.stage !== 'lobby') { sendJson(res, 409, { ok: false, error: '这局游戏已经开始了，暂时不能再加入' }); return; }
          if (room.members.length >= MAX_PLAYERS) { sendJson(res, 409, { ok: false, error: '房间已满（最多 6 位）' }); return; }
          const name = cleanName(body.name);
          if (!name) { sendJson(res, 400, { ok: false, error: '请先填写昵称' }); return; }
          if (room.members.some((x) => !x.isBot && x.name.toLowerCase() === name.toLowerCase())) {
            sendJson(res, 409, { ok: false, error: '这个昵称已经有玩家用了，换一个吧' });
            return;
          }
          const member = addMember(room, name, false);
          if (!room.lanUrls || !room.lanUrls.length) room.lanUrls = lanAddresses().map((ip) => 'http://' + ip + ':' + req.socket.localPort);
          broadcast(room);
          sendJson(res, 201, { ok: true, token: member.token, snap: snapshotFor(room, member) });
          return;
        }

        m = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]+)\/action$/);
        if (m) {
          const room = rooms.get(normalizeCode(m[1]));
          if (!room) { sendJson(res, 404, { ok: false, error: '房间不存在或已过期' }); return; }
          const member = memberByToken(room, body.token);
          if (!member) { sendJson(res, 401, { ok: false, error: '身份已失效，请刷新页面重新加入' }); return; }
          try {
            const out = dispatchAction(room, member, body);
            sendJson(res, 200, { ok: true, changed: !!out.changed, left: !!out.left });
          } catch (e) {
            if (e && e.status) sendJson(res, e.status, { ok: false, error: e.message });
            else { console.error('[action]', e); sendJson(res, 500, { ok: false, error: '服务器处理操作时出错' }); }
          }
          return;
        }
      }

      sendJson(res, 404, { ok: false, error: '接口不存在' });
    } catch (e) {
      if (e && e.status) sendJson(res, e.status, { ok: false, error: e.message });
      else { console.error('[http]', e); sendJson(res, 500, { ok: false, error: '服务器错误' }); }
    }
  });

  async function close() {
    for (const room of rooms.values()) {
      clearRoomTimers(room);
      for (const c of room.clients) {
        clearInterval(c.heartbeat);
        try { c.res.end(); } catch {}
      }
      room.clients.clear();
    }
    await new Promise((resolve) => {
      server.close(() => resolve());
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    });
  }

  return { server, rooms, close };
}

/* ------------------------------ 直接启动 ------------------------------ */
function lanAddresses() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const key of Object.keys(ifaces)) {
    for (const it of ifaces[key] || []) {
      if (it.family === 'IPv4' && !it.internal) out.push(it.address);
    }
  }
  return [...new Set(out)];
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 8788);
  const host = process.env.HOST || '0.0.0.0';
  const app = createGameServer({
    aiDelayMs: process.env.AI_DELAY_MS ? Number(process.env.AI_DELAY_MS) : undefined,
    reactionTimeoutMs: process.env.REACTION_TIMEOUT_MS ? Number(process.env.REACTION_TIMEOUT_MS) : undefined,
  });
  app.server.listen(port, host, () => {
    console.log('');
    console.log('  CASHFLOW 101 · 本机联机服务已启动');
    console.log('  本机访问：   http://localhost:' + port + '/');
    for (const ip of lanAddresses()) console.log('  同一 Wi-Fi： http://' + ip + ':' + port + '/');
    console.log('  离线单机：   http://localhost:' + port + '/index.html');
    console.log('  按 Ctrl+C 停止服务。');
    console.log('');
  });
  const stop = async () => { await app.close(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

export { G, AI, D };
