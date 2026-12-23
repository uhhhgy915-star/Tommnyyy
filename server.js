// เซิร์ฟเวอร์โลกพิกเซล: เสิร์ฟหน้าเกม + รีเลย์ WebSocket + ลีดเดอร์บอร์ดถาวร
// รัน: npm install && ADMIN_KEY=รหัสลับ node server.js
const http = require('http'), fs = require('fs'), path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');   // บนเครื่องเรา = ./data, บน Render = disk (/var/data)
const ADMIN_KEY = process.env.ADMIN_KEY || '';          // ว่าง = ปิดคำสั่งแอดมินทั้งหมด
const PAGE = ['index.html', 'index_1.html', 'index (1).html', 'pixelgame.html', 'public/index.html']
  .map(f => path.join(__dirname, f)).find(f => fs.existsSync(f)) || path.join(__dirname, 'index.html');
const LB_FILE = path.join(DATA_DIR, 'leaderboard.json');
const ID = /^[a-z0-9]{1,8}$/;
const DIRECT = new Set(['bt', 'duel', 'duelok',
  'trade_req', 'trade_acc', 'trade_no', 'trade_offer', 'trade_ok', 'trade_fin', 'trade_cancel']);

const clean = (v, n) => String(v == null ? '' : v).replace(/[<>&"'`\\]/g, '').slice(0, n);
const num = v => (Number.isFinite(v) ? Math.round(v) : 0);
const small = v => (v && typeof v === 'object' && JSON.stringify(v).length < 12000 ? v : null);

// ---------- ลีดเดอร์บอร์ด (บันทึกไฟล์แบบปลอดภัย ไม่เขียนทับครึ่งๆ) ----------
let lb = {}, lbDirty = false, saving = false;
try { lb = JSON.parse(fs.readFileSync(LB_FILE, 'utf8')); } catch (e) { lb = {}; }
function saveLb() {
  if (!lbDirty || saving) return;
  saving = true; lbDirty = false;
  fs.mkdirSync(path.dirname(LB_FILE), { recursive: true });
  const tmp = LB_FILE + '.tmp';
  fs.writeFile(tmp, JSON.stringify(lb), err => {
    if (!err) fs.renameSync(tmp, LB_FILE); else lbDirty = true;
    saving = false;
  });
}
const lbTop = () => Object.fromEntries(Object.entries(lb).sort((a, b) => b[1] - a[1]).slice(0, 50));

// ---------- บัญชี + เซฟบนเซิร์ฟเวอร์ (ชื่อ + PIN, เก็บ PIN แบบ scrypt) ----------
const crypto = require('crypto');
const DATA = DATA_DIR, AC_FILE = path.join(DATA, 'accounts.json'), SF = path.join(DATA, 'secret.txt');
fs.mkdirSync(path.join(DATA, 'saves'), { recursive: true });
const atomic = (f, s) => { fs.writeFileSync(f + '.tmp', s); fs.renameSync(f + '.tmp', f); };
let ac = Object.create(null);
try { Object.assign(ac, JSON.parse(fs.readFileSync(AC_FILE, 'utf8'))); } catch (e) {}
const canon = n => n.normalize('NFC').replace(/[\s\u200B-\u200D\uFEFF]/g, '').toLowerCase();
const byKey = Object.create(null); for (const n in ac) byKey[canon(n)] = n;   // ชื่อซ้ำไม่ได้ (ไม่สนตัวพิมพ์เล็กใหญ่)
const ES_FILE = path.join(DATA, 'escrow.json');                              // เงินโอนที่รอผู้รับ + เงินคืน
let esc = { pays: {}, refunds: {} }; try { esc = JSON.parse(fs.readFileSync(ES_FILE, 'utf8')); } catch (e) {}
const persistEsc = () => atomic(ES_FILE, JSON.stringify(esc));
let SECRET; try { SECRET = fs.readFileSync(SF, 'utf8'); } catch (e) { SECRET = crypto.randomBytes(32).toString('hex'); atomic(SF, SECRET); }
const hashPin = (pin, salt) => crypto.scryptSync(pin, salt, 32).toString('hex');
const tokenOf = n => n + '.' + crypto.createHmac('sha256', SECRET + ac[n].hash).update(n).digest('hex');
const nameOf = t => { const n = String(t || '').split('.')[0]; return ac[n] && tokenOf(n) === t ? n : null; };
const saveFile = n => path.join(DATA, 'saves', crypto.createHash('sha256').update(n).digest('hex').slice(0, 32) + '.json');
const readSave = n => { try { return JSON.parse(fs.readFileSync(saveFile(n), 'utf8')); } catch (e) { return { save: null, t: 0 }; } };
const J = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
const fails = new Map();                                   // กันเดา PIN: ผิด 8 ครั้ง/10 นาที ต่อ IP

function api(req, res) {
  const ip = req.socket.remoteAddress, f = fails.get(ip) || { n: 0, t: 0 };
  if (Date.now() - f.t > 6e5) f.n = 0;
  let raw = '';
  req.on('data', d => { raw += d; if (raw.length > 40000) req.destroy(); });
  req.on('end', () => {
    let b; try { b = JSON.parse(raw); } catch (e) { return J(res, 400, { err: 'ข้อมูลไม่ถูกต้อง' }); }
    if (!b || typeof b !== 'object') return J(res, 400, { err: 'ข้อมูลไม่ถูกต้อง' });
    if (req.url === '/api/login') {
      if (f.n >= 8) return J(res, 429, { err: 'ลองผิดบ่อยเกินไป รอสักครู่' });
      let name = String(b.name || '').normalize('NFC').trim(); const pin = String(b.pin || '');
      if (name.length < 2 || clean(name, 12) !== name || /[\s\u200B-\u200D\uFEFF]/.test(name) || !/^\d{4,8}$/.test(pin))
        return J(res, 400, { err: 'ชื่อ 2-12 ตัว (ห้ามเว้นวรรค/อักขระพิเศษ) และ PIN 4-8 หลัก' });
      if (/admin|แอดมิน|ระบบ|system/i.test(name)) return J(res, 400, { err: 'ชื่อนี้ถูกสงวนไว้' });
      const key = canon(name); if (byKey[key]) name = byKey[key];            // Tom = tom = TOM → บัญชีเดียวกัน
      let isNew = false;
      if (!ac[name]) {
        const salt = crypto.randomBytes(16).toString('hex');
        ac[name] = { salt, hash: hashPin(pin, salt) }; byKey[key] = name; atomic(AC_FILE, JSON.stringify(ac)); isNew = true;
      } else if (hashPin(pin, ac[name].salt) !== ac[name].hash) {
        f.n++; f.t = Date.now(); fails.set(ip, f);
        return J(res, 401, { err: 'PIN ไม่ถูกต้อง หรือชื่อนี้มีคนใช้แล้ว' });
      }
      return J(res, 200, { token: tokenOf(name), name, isNew, ...readSave(name) });
    }
    const name = nameOf(b.token);
    if (!name) return J(res, 401, { err: 'หมดอายุ' });
    if (req.url === '/api/resume') return J(res, 200, { name, ...readSave(name) });
    if (req.url === '/api/save') {
      if (typeof b.save !== 'string' || b.save.length > 30000) return J(res, 400, { err: 'ข้อมูลไม่ถูกต้อง' });
      const t = Date.now(); atomic(saveFile(name), JSON.stringify({ save: b.save, t }));
      return J(res, 200, { t });
    }
    J(res, 404, {});
  });
}

// ---------- HTTP ----------
const server = http.createServer((req, res) => {
  if (req.method === 'POST' && req.url.startsWith('/api/')) return api(req, res);
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, version: '3.0.0', online: wss.clients.size, disk: !!process.env.DATA_DIR }));
  }
  if (req.url.split('?')[0] === '/') {
    return fs.readFile(PAGE, (err, buf) => {
      if (err) { res.writeHead(500); return res.end('ไม่พบ public/index.html'); }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end(buf);
    });
  }
  res.writeHead(404); res.end('Not found');
});

// ---------- WebSocket ----------
const wss = new WebSocketServer({ server, maxPayload: 32 * 1024 });
const byId = new Map();

function send(ws, obj) {
  if (ws.readyState === 1 && ws.bufferedAmount < 1e6) ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj));
}
function broadcast(from, obj) {
  const data = JSON.stringify(obj);
  for (const c of wss.clients) if (c !== from && c.id) send(c, data);
}

// กรองข้อความให้เหลือเฉพาะฟิลด์ที่ปลอดภัย (ผู้เล่นปลอมแปลงข้อมูลแปลกๆ ไม่ได้)
function sanitize(m, ws) {
  const o = { type: m.type, id: ws.id };
  o.name = ws.acct;                                    // ชื่อมาจากบัญชีเสมอ ปลอมชื่อคนอื่นไม่ได้
  switch (m.type) {
    case 'pos':
      Object.assign(o, { x: num(m.x), y: num(m.y), d: num(m.d), w: num(m.w) });
      if (m.look && typeof m.look === 'object' && JSON.stringify(m.look).length < 1000) o.look = m.look;
      if (m.lead) o.lead = { si: num(m.lead.si), lvl: num(m.lead.lvl) };
      o.fol = Array.isArray(m.fol) ? m.fol.slice(0, 4).filter(f => f && Array.isArray(f.sh) && f.sh.length >= 3 && f.sh.length <= 4 && f.sh.every(v => typeof v === 'string' && v.length <= 20)).map(f => ({ sh: f.sh.slice(0) })) : [];
      break;
    case 'chat': o.scope = clean(m.scope, 6); o.text = clean(m.text, 120); break;
    case 'duel': o.lead = { si: num(m.lead && m.lead.si), lvl: num(m.lead && m.lead.lvl) }; break;
    case 'bt': o.k = clean(m.k, 8); o.d = small(m.d); break;
    case 'pay': case 'paydecl': o.amount = Math.max(0, Math.min(1e9, num(m.amount))); break;
    case 'trade_offer':
      o.ver = num(m.ver); o.coins = Math.max(0, Math.min(1e9, num(m.coins)));
      o.items = (Array.isArray(m.items) ? m.items.slice(0, 8) : []).map(q => ({ si: num(q && q.si), lvl: num(q && q.lvl), exp: num(q && q.exp), hp: num(q && q.hp), mega: !!(q && q.mega), ball: q && typeof q.ball === 'string' ? clean(q.ball, 8) : null }));
      o.bag = {}; for (const k of ['stone', 'basic', 'great', 'max']) o.bag[k] = Math.max(0, Math.min(9999, num(m.bag && m.bag[k])));
      break;
    case 'trade_ok': o.ver = num(m.ver); o.seen = num(m.seen); break;
    case 'trade_fin': o.ver = num(m.ver); break;
    case 'adm': Object.assign(o, m); o.id = ws.id; break;
  }
  if (typeof m.to === 'string' && ID.test(m.to)) o.to = m.to;
  return o;
}

function pending(ws) {                                 // ส่งเงินโอนที่ค้าง/เงินคืนให้ตอนล็อกอิน
  if (esc.gifts && esc.gifts[ws.acct] && esc.gifts[ws.acct].length) { const g = esc.gifts[ws.acct]; delete esc.gifts[ws.acct]; persistEsc(); send(ws, { type: 'gift', items: g }); }
  for (const [eid, e] of Object.entries(esc.pays)) if (e.to === ws.acct) send(ws, { type: 'pay', id: e.fid, name: e.from, amount: e.amount, eid });
  const r = esc.refunds[ws.acct];
  if (r) { delete esc.refunds[ws.acct]; persistEsc(); send(ws, { type: 'payback', amount: r }); }
}
// ---------- ดูการต่อสู้สด: ผู้ดูเห็นผลย้อนหลัง 10 วินาที ดูได้อย่างเดียว ----------
function notifyViewers(t) { send(t, { type: 'viewers', n: t.viewers.size }); }
function unwatch(ws) {
  if (!ws.watching) return;
  const t = byId.get(ws.watching);
  ws.watching = null;
  if (t && t.viewers.delete(ws)) notifyViewers(t);
}
function handleWatch(ws, m) {
  if (m.type === 'unwatch') { unwatch(ws); return send(ws, { type: 'spec_off' }); }
  const t = byId.get(String(m.to));
  if (!t || t === ws || t.readyState !== 1 || !t.duelPeer) return send(ws, { type: 'spec_none' });
  unwatch(ws);
  ws.watching = t.id; t.viewers.add(ws); notifyViewers(t);
  send(ws, { type: 'spec_on', name: t.acct, id: t.id });
}
// ผู้ดูเห็นผลของเทิร์น (มุมเจ้าภาพ) ย้อนหลัง 10 วินาที
function spectate(a, b, res) {
  if (!res) return;
  const aud = [...a.viewers, ...b.viewers];
  if (!aud.length) return;
  setTimeout(() => {
    for (const v of aud) if (v.readyState === 1 && v.watching && (v.watching === a.id || v.watching === b.id)) send(v, { type: 'spec', kind: 'duel_res', res });
  }, 10000);
}
// รายชื่อการต่อสู้ผู้เล่นที่กำลังดูได้ ส่งให้ทุกคนทุก 3 วินาที
setInterval(() => {
  const list = [...wss.clients].filter(c => c.id && c.acct && c.duelPeer).map(c => ({ id: c.id, name: c.acct }));
  const d = JSON.stringify({ type: 'fights', list });
  for (const c of wss.clients) if (c.id) send(c, d);
}, 3000);

wss.on('connection', ws => {
  ws.alive = true; ws.id = null; ws.admin = false; ws.tokens = 40; ws.stamp = Date.now();
  ws.viewers = new Set(); ws.watching = null; ws.duelPeer = null;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('error', () => {});

  ws.on('message', raw => {
    // จำกัดความถี่: ~20 ข้อความ/วินาที กันสแปม
    const now = Date.now();
    ws.tokens = Math.min(40, ws.tokens + (now - ws.stamp) / 50); ws.stamp = now;
    if (ws.tokens < 1) return;
    ws.tokens--;

    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || typeof m !== 'object' || typeof m.type !== 'string') return;

    if (m.type === 'hello') {
      if (!ID.test(m.id || '')) return ws.close(1008);
      const acct = nameOf(m.token);
      if (!acct) return;                                 // ต้องล็อกอินก่อนจึงเข้าโลกออนไลน์ได้
      const old = byId.get(m.id);
      if (old && old !== ws) old.terminate();          // เชื่อมต่อซ้ำ (เน็ตหลุดแล้วต่อใหม่) ใช้ตัวใหม่
      ws.id = m.id; ws.acct = acct; byId.set(m.id, ws);
      for (const c of wss.clients) if (c !== ws && c.acct === acct && c.id !== m.id) { send(c, { type: 'kicked' }); c.close(4002); }  // 1 บัญชี = 1 ที่
      ws.admin = !!ADMIN_KEY && m.key === ADMIN_KEY;
      pending(ws);
      return send(ws, { type: 'lbs', data: lbTop() });
    }
    if (!ws.id) return;

    if (m.type === 'lb') {                             // ส่งชนะ: รับเฉพาะค่าที่สมเหตุสมผล
      const name = ws.acct, wins = num(m.wins);
      if (name && wins >= 0 && wins <= 1e6 && lb[name] !== wins) { lb[name] = wins; lbDirty = true; }
      return;
    }
    if (m.type === 'pay') {                            // ฝากเงินไว้กับเซิร์ฟเวอร์จนกว่าผู้รับจะตอบ
      const amount = Math.max(0, Math.min(1e9, num(m.amount))), t = byId.get(String(m.to));
      if (!amount || !t || t === ws || t.readyState !== 1 || !t.acct) return send(ws, { type: 'bounce', msg: { type: 'pay', amount } });
      const eid = crypto.randomBytes(6).toString('hex');
      esc.pays[eid] = { from: ws.acct, fid: ws.id, to: t.acct, amount }; persistEsc();
      return send(t, { type: 'pay', id: ws.id, name: ws.acct, amount, eid });
    }
    if (m.type === 'payacc' || m.type === 'paydecl') {
      const e = typeof m.eid === 'string' ? esc.pays[m.eid] : null;
      if (!e || e.to !== ws.acct) return;
      delete esc.pays[m.eid];
      let snd = null;
      if (m.type === 'paydecl') {
        snd = [...wss.clients].find(c => c.acct === e.from && c.readyState === 1);
        if (!snd) esc.refunds[e.from] = (esc.refunds[e.from] || 0) + e.amount;   // ผู้ส่งออฟไลน์ → คืนตอนล็อกอินครั้งหน้า
      }
      persistEsc();
      if (m.type === 'payacc') send(ws, { type: 'payget', amount: e.amount }); else if (snd) send(snd, { type: 'payback', amount: e.amount });
      return;
    }
    if (m.type === 'gift') {                            // ของขวัญจากแอดมิน
      if (!ws.admin) return;
      const to = typeof m.to === 'string' ? m.to.slice(0, 30) : '';
      if (!to || !m.gift || typeof m.gift !== 'object' || JSON.stringify(m.gift).length > 60000) return;
      esc.gifts = esc.gifts || {};
      const on = [...wss.clients].find(c => c.acct === to && c.readyState === 1);
      if (on) return send(on, { type: 'gift', items: [m.gift] });
      (esc.gifts[to] = esc.gifts[to] || []).push(m.gift); persistEsc();
      return;
    }
    if (m.type === 'duel_leave') {                     // ออกจากศึก: แจ้งอีกฝ่ายทันที (ส่งต่อเท่านั้น ไม่ตรวจค่า)
      const t = byId.get(String(m.to));
      if (t && ws.duelPeer === t.id) {
        ws.duelPeer = null;
        if (t.duelPeer === ws.id) { t.duelPeer = null; send(t, { type: 'duel_gone' }); }
      }
      return;
    }
    if (m.type === 'watch' || m.type === 'unwatch') return handleWatch(ws, m);
    if (m.type === 'adm' && !ws.admin) return;
    if (m.type !== 'pos' && m.type !== 'chat' && m.type !== 'adm' && !DIRECT.has(m.type)) return;

    if (m.type === 'duel' || m.type === 'trade_req') {   // คูลดาวน์ส่งคำขอ 30 วินาที (กันเครื่องที่แก้ไฟล์ข้ามคูลดาวน์)
      ws.req = ws.req || {}; const t = Date.now();
      if (t - (ws.req[m.type] || 0) < 29000) { if (m.type === 'duel') send(ws, { type: 'duel_ack', to: ws.id, ok: false }); return; }
      ws.req[m.type] = t;
    }
    const out = sanitize(m, ws);
    if (m.type === 'duel' && out.to) send(ws, { type: 'duel_ack', to: ws.id, ok: true });
    if (out.to) {
      const t = byId.get(out.to);
      if (t && t.readyState === 1) {
        if (m.type === 'bt' && m.k === 'hi') { ws.duelPeer = t.id; t.duelPeer = ws.id; }
        if (m.type === 'bt' && m.k === 'turn') {
          if (out.d && out.d.over) { ws.duelPeer = null; t.duelPeer = null; }
          spectate(ws, t, out.d);
        }
        return send(t, out);
      }
      // ปลายทางออฟไลน์: เด้งกลับให้ผู้ส่งคืนเหรียญ/แจ้งเตือน
      if (DIRECT.has(m.type) && !['duelok', 'trade_no'].includes(m.type))
        send(ws, { type: 'bounce', msg: { type: m.type, amount: out.amount || 0 } });
      return;
    }
    broadcast(ws, out);
  });

  ws.on('close', () => {
    unwatch(ws);
    for (const v of ws.viewers) { v.watching = null; send(v, { type: 'spec_off' }); }
    if (ws.duelPeer) { const p = byId.get(ws.duelPeer); if (p && p.duelPeer === ws.id) { p.duelPeer = null; send(p, { type: 'duel_gone' }); } ws.duelPeer = null; }
    if (ws.id && byId.get(ws.id) === ws) { byId.delete(ws.id); broadcast(ws, { type: 'leave', id: ws.id }); }
  });
});

// ตรวจเน็ตหลุดแบบเงียบๆ (ping ทุก 25 วิ) + ส่งอันดับล่าสุดให้ทุกคน
setInterval(() => {
  for (const c of wss.clients) {
    if (!c.alive) { c.terminate(); continue; }
    c.alive = false; c.ping();
  }
}, 25000);
setInterval(() => { saveLb(); const d = JSON.stringify({ type: 'lbs', data: lbTop() }); for (const c of wss.clients) if (c.id) send(c, d); }, 10000);

function shutdown() { lbDirty = true; saving = false; try { fs.mkdirSync(path.dirname(LB_FILE), { recursive: true }); fs.writeFileSync(LB_FILE, JSON.stringify(lb)); } catch (e) {} process.exit(0); }
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
process.on('uncaughtException', e => console.error('error:', e));   // เซิร์ฟเวอร์ไม่ล้มเพราะข้อผิดพลาดเดียว

server.listen(PORT, () => {
  console.log(`โลกพิกเซลออนไลน์ที่ http://localhost:${PORT}`);
  console.log('ข้อมูลผู้เล่นเก็บที่:', DATA_DIR, process.env.DATA_DIR ? '' : '(ยังไม่ได้ตั้ง DATA_DIR ข้อมูลอาจหายตอน deploy ใหม่)');
});
