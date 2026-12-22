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
      // ค่าสถิติที่เกมคำนวณเองจากสปีชีส์กับเลเวล (ใช้ statsOf จริงของเกม)
      refStats(si, lvl, mega) {
        ctx.__si = si; ctx.__l = lvl; ctx.__mg = !!mega;
        return vm.runInContext(
          `(() => { const m = mk(__si, __l); if (__mg) { m.mega = true; statsOf(m); }
                    return { maxHp: m.maxHp, atk: m.atk, def: m.def, sp: m.sp }; })()`, vmc);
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

// ตรวจค่าสัตว์ 1 ตัว: ค่าต่ำสุด = statsOf ของเกมเอง (ไม่ปัดเศษหรือสูตรเอง)
// ค่าสูงสุด = ค่าเมกะ/ตัวโกงของเกม + ส่วนเผื่อ passive 10% และโบนัสคงที่ 200
function checkMon(mon, ENG) {
  if (!ENG || !mon || typeof mon !== 'object') return false;
  if (!Number.isInteger(mon.si)) return false;
  const s = ENG.SPECIES[mon.si];
  if (!s) return false;
  const l = mon.lvl;
  if (!Number.isInteger(l) || l < 1 || l > 100) return false;
  if (!(mon.n === s.n || mon.n === s.n + ' ★')) return false;
  if (mon.th !== s.th) return false;
  if (!Array.isArray(mon.mv) || mon.mv.length !== s.mv.length) return false;
  if (mon.mv.some((m, i) => !Array.isArray(m) || m[0] !== s.mv[i][0])) return false;
  const lo = ENG.refStats(mon.si, l, false), hi = ENG.refStats(mon.si, l, true);
  for (const st of ['maxHp', 'atk', 'def', 'sp']) {
    const v = mon[st];
    if (!Number.isInteger(v) || v < lo[st] || v > Math.ceil(hi[st] * 1.1) + 200) return false;
  }
  if (!Number.isInteger(mon.hp) || mon.hp < 0 || mon.hp > mon.maxHp) return false;
  return true;
}

module.exports = { loadEngine, checkMon };
