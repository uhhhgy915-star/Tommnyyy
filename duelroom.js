// ห้องการต่อสู้ผู้เล่น: เซิร์ฟเวอร์เป็นผู้คำนวณทุกเทิร์น ฝั่งเบราว์เซอร์ส่งแค่ท่าและการสลับตัว
// ฝั่ง a = ผู้ที่มี ID น้อยกว่า (เจ้าภาพ) ฝั่ง b = ผู้ท้า
const crypto = require('crypto');
const { checkMon } = require('./duelcheck');

module.exports = function createHub(ENG, deps) {
  const send = deps.send, getPeer = deps.getPeer;
  const snap = x => JSON.parse(JSON.stringify(x));
  const rooms = new Set();
  const otherOf = L => (L === 'a' ? 'b' : 'a');
  const alive = s => s.team.filter((m, i) => i !== s.ai && m.hp > 0).length;

  function firstFree(s) {
    const cur = s.team[s.ai];
    for (let i = 0; i < cur.mv.length; i++) if (!ENG.blocked(cur, i)) return i;
    return 0;
  }
  function reject(ws, peer) {
    send(ws, { type: 'duel_bad' });
    if (peer) send(peer, { type: 'duel_bad' });
  }

  function handle(ws, m) {
    if (!ENG) return reject(ws, null);
    if (m.type === 'duel_init') return onInit(ws, m);
    if (m.type === 'duel_mv') return onPick(ws, m);
    if (m.type === 'duel_sw') return onSwitch(ws, m);
  }

  // ยกเลิกห้องเดิมที่ค้างอยู่ (เช่น ปิดการต่อสู้ไปแล้วฝั่งหนึ่ง) ก่อนเริ่มศึกใหม่
  function cancelRoom(room, text) {
    if (room.over) return;
    room.over = 'draw';
    for (const X of ['a', 'b']) {
      const me = room[X], op = room[otherOf(X)];
      send(me.ws, { type: 'duel_res', log: [text], p: snap(op.team[op.ai]), e: snap(me.team[me.ai]), over: 'draw', gsw: false });
    }
    finish(room);
  }

  function onInit(ws, m) {
    const peer = getPeer(String(m.to));
    if (!peer || peer === ws || peer.readyState !== 1) return reject(ws, null);
    // ห้องที่เพิ่งสร้างกับคู่นี้ (ไม่เกิน 6 วินาที) คือการส่งซ้ำของศึกเดิม ให้ข้ามไป ห้องที่เก่ากว่านั้นถือว่าค้าง ยกเลิกทิ้ง
    const dupe = r => !!r && (r.a.ws === peer || r.b.ws === peer) && Date.now() - r.created < 6000;
    if (ws.room && !dupe(ws.room)) cancelRoom(ws.room, 'การต่อสู้เดิมถูกยกเลิก');
    if (peer.room && !dupe(peer.room)) cancelRoom(peer.room, 'การต่อสู้เดิมถูกยกเลิก');
    if (dupe(ws.room) || dupe(peer.room)) return;
    const team = Array.isArray(m.team) ? m.team.slice(0, 6) : [];
    const ai = Number.isInteger(m.active) ? m.active : -1;
    // ท่าใช้ค่าจากเกมเสมอ ไม่ใช้ค่าที่ส่งมา (ทีมที่ส่งมาจึงไม่ต้องมีข้อมูลท่า ทำให้ข้อความเล็กลง)
    for (const x of team) {
      if (x && typeof x === 'object' && Number.isInteger(x.si) && ENG.SPECIES[x.si]) x.mv = ENG.SPECIES[x.si].mv.map(v => v.slice());
    }
    const good = team.length >= 1 && team.every(x => checkMon(x, ENG)) && !!team[ai] && team[ai].hp > 0;
    if (!good) return reject(ws, peer);
    ws.init = { to: peer.id, team, ai };
    if (peer.init && peer.init.to === ws.id) start(ws, peer);
  }

  function start(p, q) {
    const A = p.id < q.id ? p : q, B = A === p ? q : p;
    const room = {
      a: { ws: A, team: A.init.team, ai: A.init.ai, pick: null, wait: false },
      b: { ws: B, team: B.init.team, ai: B.init.ai, pick: null, wait: false },
      seed: crypto.randomBytes(4).readUInt32LE(0), turn: 0, over: null, timer: null, created: Date.now()
    };
    A.init = null; B.init = null;
    A.room = room; A.side = 'a'; A.duelPeer = B.id;
    B.room = room; B.side = 'b'; B.duelPeer = A.id;
    rooms.add(room);
    send(A, { type: 'duel_start', p: snap(room.b.team[room.b.ai]) });
    send(B, { type: 'duel_start', p: snap(room.a.team[room.a.ai]) });
    armTimer(room);
  }

  function armTimer(room) {
    clearTimeout(room.timer);
    if (room.over) return;
    room.timer = setTimeout(() => {
      for (const L of ['a', 'b']) { const s = room[L]; if (!s.wait && s.pick === null) s.pick = firstFree(s); }
      maybeResolve(room);
    }, 30000);
  }

  function maybeResolve(room) {
    if (room.over || room.a.wait || room.b.wait) return;
    if (room.a.pick === null || room.b.pick === null) return;
    resolve(room);
  }

  function onPick(ws, m) {
    const room = ws.room; if (!room || room.over) return;
    const s = room[ws.side]; if (!s || s.wait || s.pick !== null) return;
    const cur = s.team[s.ai];
    if (!Number.isInteger(m.mv) || m.mv < 0 || m.mv >= cur.mv.length) return;
    s.pick = m.mv;
    maybeResolve(room);
  }

  function resolve(room) {
    clearTimeout(room.timer);
    const A = room.a, Bs = room.b;
    const cA = A.team[A.ai], cB = Bs.team[Bs.ai];
    const pa = ENG.blocked(cA, A.pick) ? firstFree(A) : A.pick;
    const pb = ENG.blocked(cB, Bs.pick) ? firstFree(Bs) : Bs.pick;
    const seed = (room.seed ^ Math.imul(room.turn + 1, 2654435761)) >>> 0;
    const log = ENG.sim(cA, cB, pa, pb, seed);
    room.turn++; A.pick = null; Bs.pick = null;

    const aFaint = cA.hp <= 0, bFaint = cB.hp <= 0;
    const aLost = aFaint && alive(A) === 0, bLost = bFaint && alive(Bs) === 0;
    room.over = aLost && bLost ? 'draw' : aLost ? 'guest' : bLost ? 'host' : null;
    A.wait = aFaint && !room.over;
    Bs.wait = bFaint && !room.over;

    for (const [me, op] of [[A, Bs], [Bs, A]]) {
      send(me.ws, { type: 'duel_res', log, p: snap(op.team[op.ai]), e: snap(me.team[me.ai]), over: room.over, gsw: me.wait });
    }
    spectate(room, log);
    if (room.over) return finish(room);
    if (A.wait || Bs.wait) {
      clearTimeout(room.timer);
      const L = A.wait ? 'a' : 'b';
      room.timer = setTimeout(() => forfeit(room, L), 40000);
    } else {
      armTimer(room);
    }
  }

  function onSwitch(ws, m) {
    const room = ws.room; if (!room || room.over) return;
    const L = ws.side, s = room[L]; if (!s || !s.wait) return;
    const idx = m.idx;
    if (!Number.isInteger(idx) || idx < 0 || idx >= s.team.length || idx === s.ai || s.team[idx].hp <= 0) return;
    s.ai = idx; s.wait = false;
    send(room[otherOf(L)].ws, { type: 'duel_opp', mon: snap(s.team[idx]) });
    if (!room.a.wait && !room.b.wait) {
      if (room.a.pick !== null && room.b.pick !== null) resolve(room); else armTimer(room);
    }
  }

  function forfeit(room, L) {
    if (room.over) return;
    room.over = L === 'a' ? 'guest' : 'host';
    const log = ['⏱ หมดเวลาเปลี่ยนตัว'];
    for (const X of ['a', 'b']) {
      const me = room[X], op = room[otherOf(X)];
      send(me.ws, { type: 'duel_res', log, p: snap(op.team[op.ai]), e: snap(me.team[me.ai]), over: room.over, gsw: false });
    }
    finish(room);
  }

  function finish(room) {
    clearTimeout(room.timer);
    rooms.delete(room);
    for (const X of ['a', 'b']) {
      const ws = room[X].ws;
      if (ws.room === room) { ws.room = null; ws.side = null; ws.duelPeer = null; }
    }
  }

  function onClose(ws) {
    ws.init = null;
    const room = ws.room;
    if (!room || room.over) return;
    const L = ws.side;
    room.over = L === 'a' ? 'guest' : 'host';
    const op = room[otherOf(L)];
    send(op.ws, { type: 'duel_res', log: ['อีกฝ่ายออกจากการต่อสู้'], p: snap(room[L].team[room[L].ai]), e: snap(op.team[op.ai]), over: room.over, gsw: false });
    finish(room);
  }

  // ผู้ดูเห็นผลของเทิร์นย้อนหลัง 10 วินาที
  function spectate(room, log) {
    const A = room.a.ws, Bs = room.b.ws;
    const audience = [...A.viewers, ...Bs.viewers];
    if (!audience.length) return;
    const ev = { type: 'spec', kind: 'duel_res', res: { log, p: snap(room.a.team[room.a.ai]), e: snap(room.b.team[room.b.ai]), over: room.over } };
    setTimeout(() => {
      for (const v of audience) {
        if (v.readyState === 1 && v.watching && (v.watching === A.id || v.watching === Bs.id)) send(v, ev);
      }
    }, 10000);
  }

  return { handle, onClose };
};
