// VFPv3/v4 (scalar and short-less) and the transfers between core and extension registers, A32 encodings (the
// Thumb encodings are identical from bit 27 down). Advanced SIMD proper goes to neon32.js.
// S, D and Q registers overlap: Q(n) is one v128 local, S(4n+k) and D(2n+k) are its lanes.
import { CTX, T0, T1, S0, D0, D1, D2, EA, L0 } from './arm32.js';
import { ins, un } from './arm32-ops.js';
import { neon32 } from './neon32.js';

export const simdA32 = w => ins(R => { if (!neon32(w, R)) un('NEON ' + w.toString(16)); });

const getS = (R, n) => R.q(n >> 2).lane(27, n & 3); // as i32 bits
const getF = (R, n, dbl) => dbl ? R.q(n >> 1).lane(33, n & 1) : R.q(n >> 2).lane(31, n & 3);
// the value is on the stack
function setLane(R, q, tmp, op, lane) { const c = R.c; c.set(tmp); R.q(q).get(tmp).lane(op, lane); R.setq(q); }
const setS = (R, n) => setLane(R, n >> 2, T1, 28, n & 3);
const setF = (R, n, dbl) => dbl ? setLane(R, n >> 1, D0, 34, n & 1) : setLane(R, n >> 2, S0, 32, n & 3);

export function vfp32(w) {
  const bad = () => un('VFP ' + (w >>> 0).toString(16));
  const cp = w >>> 8 & 15;
  if ((cp & 14) !== 10 || w >>> 28 === 15) return bad();
  const dbl = cp & 1;
  const Dd = w >>> 22 & 1, Vd = w >>> 12 & 15, Vn = w >>> 16 & 15, Vm = w & 15, Nb = w >>> 7 & 1, Mb = w >>> 5 & 1;
  const d = dbl ? Dd << 4 | Vd : Vd << 1 | Dd, n = dbl ? Nb << 4 | Vn : Vn << 1 | Nb, m = dbl ? Mb << 4 | Vm : Vm << 1 | Mb;
  const top = w >>> 24 & 15;
  if (top === 0x0e && !(w & 0x10)) return dataProc(w, dbl, d, n, m, bad);
  if (top === 0x0e) return transfer(w, bad);
  if ((w >>> 25 & 7) === 6) return memory(w, dbl, d, m, bad);
  return bad();
}

function dataProc(w, dbl, d, n, m, bad) {
  const op = (w >>> 23 & 1) << 2 | w >>> 20 & 3, o6 = w >>> 6 & 1;
  const add = dbl ? 0xa0 : 0x92, sub = dbl ? 0xa1 : 0x93, mul = dbl ? 0xa2 : 0x94, div = dbl ? 0xa3 : 0x95, neg = dbl ? 0x9a : 0x8c;
  if (op === 0 || op === 1) return ins(R => { // VMLA, VMLS, VNMLA, VNMLS (two roundings)
    const c = R.c; getF(R, d, dbl); if (op === 1) c.op(neg); getF(R, n, dbl); getF(R, m, dbl); c.op(mul);
    if (op === 0 ? o6 : o6) c.op(neg); c.op(add); setF(R, d, dbl);
  });
  if (op === 2 || op === 3 || op === 4) return ins(R => { const c = R.c; getF(R, n, dbl); getF(R, m, dbl); c.op(op === 4 ? div : op === 3 ? o6 ? sub : add : mul); if (op === 2 && o6) c.op(neg); setF(R, d, dbl); });
  if (op === 5 || op === 6) return ins(R => { // fused: VFNMA, VFNMS, VFMA, VFMS
    const c = R.c, negd = op === 5, negn = op === 5 ? o6 : o6;
    const get = r => { getF(R, r, dbl); if (!dbl) c.op(0xbb); };
    get(n); if (negn) c.op(0x9a); get(m); c.op(0xa2).set(D2); get(d); if (negd) c.op(0x9a); c.get(D2);
    if (dbl) c.op(0xa0); else fmaRound(c);
    setF(R, d, dbl);
  });
  if (!o6) { // VMOV immediate
    const imm8 = (w >>> 16 & 15) << 4 | w & 15;
    return ins(R => { const c = R.c, v = vfpExpand(imm8, dbl); if (dbl) { c.i64(v); setLane(R, d >> 1, L0, 30, d & 1); } else { c.i32(Number(v) | 0); setS(R, d); } });
  }
  return other(w, dbl, d, m, bad);
}
function other(w, dbl, d, m, bad) {
  const opc2 = w >>> 16 & 15, b7 = w >>> 7 & 1, Vd = w >>> 12 & 15, Dd = w >>> 22 & 1;
  const sd = Vd << 1 | Dd, sm = (w & 15) << 1 | w >>> 5 & 1;
  const mov = R => { if (dbl) { R.q(m >> 1).lane(29, m & 1); setLane(R, d >> 1, L0, 30, d & 1); } else { getS(R, m); setS(R, d); } };
  if (opc2 === 0) return b7 ? ins(R => { getF(R, m, dbl); R.c.op(dbl ? 0x99 : 0x8b); setF(R, d, dbl); }) : ins(mov);
  if (opc2 === 1) return ins(R => { getF(R, m, dbl); R.c.op(b7 ? dbl ? 0x9f : 0x91 : dbl ? 0x9a : 0x8c); setF(R, d, dbl); });
  if (opc2 === 2 || opc2 === 3) return ins(R => { // VCVTB, VCVTT
    const c = R.c;
    if (opc2 === 2) { getS(R, sm); if (b7) c.i32(16).op(0x76); else c.i32(0xffff).op(0x71); c.set(T0); halfToFloat(c); if (dbl) c.op(0xbb); setF(R, d, dbl); }
    else { getF(R, m, dbl); if (dbl) c.op(0xb6); c.op(0xbc).set(T0); floatToHalf(c); if (b7) c.i32(16).op(0x74); c.set(T0); getS(R, sd); c.i32(b7 ? 0xffff : 0xffff0000 | 0).op(0x71).get(T0).op(0x72); setS(R, sd); }
  });
  if (opc2 === 4 || opc2 === 5) return ins(R => { // VCMP, VCMPE
    const c = R.c, eq = dbl ? 0x61 : 0x5b, lt = dbl ? 0x63 : 0x5d, ne = dbl ? 0x62 : 0x5c;
    const a = () => getF(R, d, dbl), b = () => opc2 === 5 ? dbl ? c.f64(0) : c.f32(0) : getF(R, m, dbl);
    c.get(0).get(0).load(0x28, CTX.FPSCR).i32(0x0fffffff).op(0x71);
    a(); b(); c.op(lt).i32(31).op(0x74, 0x72); a(); b(); c.op(eq).i32(30).op(0x74, 0x72); a(); b(); c.op(lt, 0x45).i32(29).op(0x74, 0x72);
    a(); a(); c.op(ne); b(); b(); c.op(ne, 0x72).i32(28).op(0x74, 0x72).store(0x36, CTX.FPSCR);
  });
  if (opc2 === 7 && b7) return ins(R => { // double <-> single
    getF(R, m, dbl); R.c.op(dbl ? 0xb6 : 0xbb); setF(R, dbl ? sd : (w >>> 22 & 1) << 4 | Vd, !dbl);
  });
  if (opc2 === 8) return ins(R => { getS(R, sm); R.c.op((dbl ? 0xb7 : 0xb2) + (b7 ? 0 : 1)); setF(R, d, dbl); });
  if (opc2 === 12 || opc2 === 13) return ins(R => { // to integer; without bit 7 the FPSCR rounding mode (nearest)
    const c = R.c; getF(R, m, dbl); if (!b7) c.op(dbl ? 0x9e : 0x90); c.op(0xfc, (dbl ? 2 : 0) + (opc2 === 13 ? 0 : 1)); setS(R, sd);
  });
  if (opc2 >= 10) { // fixed point
    const toFixed = opc2 & 4, unsigned = opc2 & 1, size = b7 ? 32 : 16, fbits = size - ((w & 15) << 1 | w >>> 5 & 1), k = 2 ** fbits;
    return ins(R => {
      const c = R.c;
      if (!toFixed) {
        if (dbl) R.q(d >> 1).lane(29, d & 1).op(0xa7); else getS(R, d);
        if (size === 16) { if (unsigned) c.i32(0xffff).op(0x71); else c.op(0xc1); }
        c.op((dbl ? 0xb7 : 0xb2) + (unsigned ? 1 : 0)); if (dbl) c.f64(1 / k).op(0xa2); else c.f32(1 / k).op(0x94); setF(R, d, dbl); return;
      }
      getF(R, d, dbl); if (!dbl) c.op(0xbb); c.f64(k).op(0xa2);
      if (size === 16) { c.f64(unsigned ? 0 : -32768).op(0xa5).f64(unsigned ? 65535 : 32767).op(0xa4); }
      c.op(0xfc, 2 + (unsigned ? 1 : 0));
      if (dbl) { c.op(unsigned ? 0xad : 0xac); setLane(R, d >> 1, L0, 30, d & 1); } else setS(R, d);
    });
  }
  return bad();
}

function transfer(w, bad) {
  const L = w >>> 20 & 1, t = w >>> 12 & 15, Vn = w >>> 16 & 15, Nb = w >>> 7 & 1, cp = w >>> 8 & 15, op = w >>> 21 & 7;
  if (cp === 10) {
    if (op === 0) { const s = Vn << 1 | Nb; return ins(R => { if (L) { getS(R, s); R.set(t); } else { R.r(t); setS(R, s); } }); }
    if (op === 7) { // VMRS, VMSR (FPSCR; other system registers read as constants)
      if (L && Vn === 1) return t === 15 ? ins(R => { const c = R.c; c.get(0).get(0).load(0x28, CTX.FPSCR).i32(28).op(0x76); c.set(T0).op(0x1a); for (const [f, sh] of [[32, 3], [33, 2], [34, 1], [35, 0]]) { c.get(T0).i32(sh).op(0x76).i32(1).op(0x71); R.setFlag(f); } }, { w: 15 }) : ins(R => { R.c.get(0).load(0x28, CTX.FPSCR); R.set(t); });
      if (!L && Vn === 1) return ins(R => { R.c.get(0); R.r(t); R.c.store(0x36, CTX.FPSCR); });
      if (L) return ins(R => { R.c.i32(0x41023075 | 0); R.set(t); });
    }
    return bad();
  }
  const dn = Nb << 4 | Vn, q = dn >> 1, hi = dn & 1, opc2 = w >>> 5 & 3;
  if (!L && w & 0x800000) { // VDUP from a core register
    const size = w >>> 22 & 1 ? 8 : w >>> 5 & 1 ? 16 : 32, wide = w >>> 21 & 1;
    return ins(R => {
      const c = R.c; R.r(t).v(size === 8 ? 15 : size === 16 ? 16 : 17);
      if (wide) { if (hi) un('VDUP'); R.setq(q); return; }
      c.lane(29, 0); setLane(R, q, L0, 30, hi);
    });
  }
  const opc1 = w >>> 21 & 3, U = w >>> 23 & 1;
  let es, idx;
  if (opc1 & 2) { es = 8; idx = (opc1 & 1) << 2 | opc2; } else if (opc2 & 1) { es = 16; idx = (opc1 & 1) << 1 | opc2 >> 1; } else if (!opc2) { es = 32; idx = opc1 & 1; } else return bad();
  const lane = hi * (64 / es) + idx, base = es === 8 ? 21 : es === 16 ? 24 : 27;
  return ins(R => {
    if (L) { R.q(q).lane(es === 32 ? 27 : base + U, lane); R.set(t); }
    else { R.r(t).set(T1); R.q(q).get(T1).lane(es === 32 ? 28 : base + 2, lane); R.setq(q); }
  });
}

function memory(w, dbl, d, m, bad) {
  const P = w >>> 24 & 1, U = w >>> 23 & 1, W = w >>> 21 & 1, L = w >>> 20 & 1, n = w >>> 16 & 15, t = w >>> 12 & 15, imm8 = w & 255;
  if (!P && !U && !W) { // two core registers and a D register or two S registers
    if (!(w >>> 22 & 1)) return bad();
    const t2 = n;
    return ins(R => {
      if (dbl) {
        if (L) { R.q(m >> 1).lane(29, m & 1); R.c.set(L0).get(L0).op(0xa7); R.set(t); R.c.get(L0).i64(32).op(0x88, 0xa7); R.set(t2); }
        else { R.r(t2).op(0xad).i64(32).op(0x86); R.r(t).op(0xad, 0x84); setLane(R, m >> 1, L0, 30, m & 1); }
      } else if (L) { getS(R, m); R.set(t); getS(R, m + 1); R.set(t2); } else { R.r(t); setS(R, m); R.r(t2); setS(R, m + 1); }
    });
  }
  const load = (R, reg, off) => { const c = R.c; if (dbl) { c.get(EA).load(0x29, off); setLane(R, reg >> 1, L0, 30, reg & 1); } else { c.get(EA).load(0x28, off); setS(R, reg); } };
  const store = (R, reg, off) => { const c = R.c; c.get(EA); if (dbl) { R.q(reg >> 1).lane(29, reg & 1); c.store(0x37, off); } else { getS(R, reg); c.store(0x36, off); } };
  if (P && !W) return ins(R => { const c = R.c; R.rAligned(n); if (imm8) c.i32(imm8 * 4).op(U ? 0x6a : 0x6b); c.set(EA); (L ? load : store)(R, d, 0); });
  if (P === U) return bad();
  const count = dbl ? imm8 >> 1 : imm8, size = imm8 * 4;
  if (!count || d + count > 32) return bad();
  return ins(R => {
    const c = R.c; R.r(n); if (P) c.i32(size).op(0x6b); c.set(EA);
    for (let i = 0; i < count; i++) (L ? load : store)(R, d + i, i * (dbl ? 8 : 4));
    if (W) { R.r(n).i32(size).op(U ? 0x6a : 0x6b); R.set(n); }
  });
}

export function vfpExpand(imm8, dbl) { const s = imm8 >> 7, b = imm8 >> 6 & 1, rest = imm8 & 63; const e = dbl ? 11 : 8, f = dbl ? 52 : 23; const exp = BigInt(b ^ 1) << BigInt(e - 1) | (b ? (1n << BigInt(e - 3)) - 1n : 0n) << 2n | BigInt(rest >> 4); return BigInt(s) << BigInt(e + f) | exp << BigInt(f) | BigInt(rest & 15) << BigInt(f - 4); }
// stack: two f64 terms (the second an exact product of two f32) -> their sum correctly rounded to f32 (round to odd)
function fmaRound(c) {
  const D3 = D2 + 1, L2 = L0 + 2;
  c.set(D1).set(D0).get(D0).get(D1).op(0xa0).set(D2);
  c.get(D2).get(D0).op(0xa1).set(D3);
  c.get(D0).get(D2).get(D3).op(0xa1, 0xa1).get(D1).get(D3).op(0xa1, 0xa0).set(D3);
  c.get(D2).op(0xbd).set(L2).get(D3).f64(0).op(0x62).get(D3).get(D3).op(0x61, 0x71).get(L2).i64(1).op(0x83, 0x50, 0x71, 0x04, 0x40);
  c.get(L2).i64(1).i64(-1).get(D3).f64(0).op(0x64).get(D2).f64(0).op(0x64, 0x46, 0x1b, 0x7c, 0xbf).set(D2).op(0x0b);
  c.get(D2).op(0xb6);
}
function halfToFloat(c) { // T0 holds the half precision bits; leaves an f32
  c.get(T0).i32(0x8000).op(0x71).i32(16).op(0x74);
  c.get(T0).i32(0x7fff).op(0x71).i32(13).op(0x74).i32(0x38000000).op(0x6a);
  c.get(T0).i32(0x3ff).op(0x71, 0xb3).f32(2 ** -24).op(0x94, 0xbc);
  c.get(T0).i32(0x7c00).op(0x71).i32(0).op(0x47, 0x1b);
  c.get(T0).i32(0x7fff).op(0x71).i32(13).op(0x74).i32(0x7f800000).op(0x72);
  c.get(T0).i32(0x7c00).op(0x71).i32(0x7c00).op(0x47, 0x1b);
  c.op(0x72, 0xbe);
}
// T0 holds f32 bits; leaves the half precision bits (round to nearest even)
function floatToHalf(c) {
  const sign = () => c.get(T0).i32(16).op(0x76).i32(0x8000).op(0x71), abs = () => c.get(T0).i32(0x7fffffff).op(0x71);
  sign();
  // normal range: rebias and round; overflow gives infinity
  abs(); c.i32(0x38000000).op(0x6b).i32(0x0fff).op(0x6a); abs(); c.i32(13).op(0x76).i32(1).op(0x71, 0x6a).i32(13).op(0x76);
  // subnormal: value * 2^24 rounded to nearest
  abs(); c.op(0xbe).f32(2 ** 24).op(0x94, 0x90, 0xfc, 1);
  abs(); c.i32(0x38800000).op(0x49, 0x45, 0x1b); // abs >= 2^-14 ? normal : subnormal
  // out of range
  c.i32(0x7c00); abs(); c.i32(0x477ff000).op(0x49, 0x1b);
  abs(); c.i32(13).op(0x76).i32(0x7fff).op(0x71).i32(0x7e00).op(0x72); abs(); c.i32(0x7f800000).op(0x4d, 0x1b);
  c.op(0x72);
}
