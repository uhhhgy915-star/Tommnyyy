// เครื่องคำนวณของเซิร์ฟเวอร์: รันสคริปต์เกมจริงใน sandbox (ไม่มี DOM) เพื่อให้ผลเหมือนฝั่งเบราว์เซอร์
const vm = require('vm'), fs = require('fs');

function makeCtx() {
  const stub = () => new Proxy(function () {}, {
    get: (t, k) => (k === Symbol.toPrimitive ? () => 0 : stub()),
    apply: () => stub(), construct: () => stub(), set: () => true
  });
  return {
    console: { log() {}, warn() {}, error() {} },
    setInterval: () => 0, setTimeout: () => 0, clearTimeout() {}, clearInterval() {},
    requestAnimationFrame: () => 0, performance: { now: () => 0 },
    crypto: { getRandomValues: a => a },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    addEventListener() {}, removeEventListener() {},
    WebSocket: function () { return stub(); }, Audio: function () { return stub(); },
    AudioContext: function () { return stub(); }, Image: function () { return stub(); },
    location: { search: '', href: '', protocol: 'https:', host: 'x' }, navigator: { userAgent: '' },
    innerWidth: 800, innerHeight: 600, devicePixelRatio: 1, document: stub(),
    alert() {}, confirm: () => false, prompt: () => null,
    URLSearchParams, JSON, Math, Date, Set, Map, Array, Object, String, Number, Boolean, Uint8Array, Float32Array
  };
}

function gameJs(pagePath) {
  const html = fs.readFileSync(pagePath, 'utf8');
  return [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n');
}

// ตารางสปีชีส์ (ใช้ตรวจค่าสัตว์ทั้งในรอบตรวจค่าและเครื่องคำนวณ)
function loadEngine(pagePath) {
  try {
    const ctx = makeCtx(); ctx.window = ctx; ctx.self = ctx;
    const vmc = vm.createContext(ctx);
    vm.runInContext(gameJs(pagePath), vmc, { timeout: 8000 });
    // บนเซิร์ฟเวอร์ไม่มีหน้าจอ: ทำให้ฟังก์ชันแสดงผลและจบเทิร์นเป็นค่าว่าง ไม่กระทบการคำนวณ
    vm.runInContext('afterTurn = function () {}; toast = function () {};', vmc);
    const SP = vm.runInContext('SP', vmc).map(s => ({ n: s.n, th: s.th, b: s.b.slice(), mv: s.mv.map(m => m.slice()) }));
    if (!Array.isArray(SP) || SP.length < 10) throw new Error('ตารางสปีชีส์ผิดรูป');
    return {
      SPECIES: SP,
      // คำนวณหนึ่งเทิร์น: a = ฝั่งเจ้าภาพ (p), b = ฝั่งผู้ท้า (e) คืนบันทึกข้อความของเทิร์น
      sim(A, Bm, pa, pb, seed) {
        ctx.__A = A; ctx.__Bm = Bm; ctx.__pa = pa; ctx.__pb = pb; ctx.__seed = seed;
        vm.runInContext(
          `setBattleRng(__seed);
           B = { p: __A, e: __Bm, duel: true, resolving: true, oppPick: __pb, logBuf: [], phase: 'input', over: false, onDone: null, caught: false, wild: false };
           Q = []; cur = null;
           turn(__pa);
           for (let k = 0; k < 4000 && (cur || Q.length || B.onDone); k++) updBattle(0.05);`,
          vmc, { timeout: 3000 });
        return vm.runInContext('B.logBuf', vmc).slice();
      },
      blocked(m, i) {
        ctx.__m = m; ctx.__i = i;
        return !!vm.runInContext('blockedMv(__m, __m.mv[__i])', vmc);
      }
    };
  } catch (e) {
    console.error('โหลดเครื่องคำนวณไม่สำเร็จ การต่อสู้ผู้เล่นจะถูกปฏิเสธ:', String(e).slice(0, 200));
    return null;
  }
}

// ตรวจว่าค่าสัตว์ 1 ตัวเป็นไปได้ (ขอบเขตกว้างตามที่อธิบายไว้ก่อนหน้า)
function checkMon(mon, SPECIES) {
  if (!SPECIES || !mon || typeof mon !== 'object') return false;
  if (!Number.isInteger(mon.si)) return false;
  const s = SPECIES[mon.si];
  if (!s) return false;
  const l = mon.lvl;
  if (!Number.isInteger(l) || l < 1 || l > 100) return false;
  if (!(mon.n === s.n || mon.n === s.n + ' ★')) return false;
  if (mon.th !== s.th) return false;
  if (!Array.isArray(mon.mv) || mon.mv.length !== s.mv.length) return false;
  if (mon.mv.some((m, i) => !Array.isArray(m) || m[0] !== s.mv[i][0])) return false;
  const b = s.b;
  const base = {
    maxHp: Math.floor(b[0] * .6 + l * 2.2) + 8,
    atk: Math.floor(b[1] * .3 + l * .9) + 5,
    def: Math.floor(b[2] * .3 + l * .9) + 5,
    sp: Math.floor(b[3] * .3 + l * .8) + 5
  };
  const k = 1.2 * 1.1 * 1.5;
  for (const st of ['maxHp', 'atk', 'def', 'sp']) {
    const v = mon[st];
    const mult = k * (st === 'atk' && mon.si === 8 ? 3 : 1);
    const hi = Math.ceil(base[st] * mult) + 200;
    if (!Number.isInteger(v) || v < base[st] || v > hi) return false;
  }
  if (!Number.isInteger(mon.hp) || mon.hp < 0 || mon.hp > mon.maxHp) return false;
  return true;
}

module.exports = { loadEngine, checkMon };
