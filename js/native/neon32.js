// ARMv7 Advanced SIMD (NEON) to WebAssembly SIMD. neon32(w, e) gets the A32 encoding of one instruction and the
// Region of arm32.js (see its header), emits code and returns true, or returns false without having emitted anything
// that matters (the caller discards it). Registers: a D operand is used as a v128 with both halves equal, so lanewise
// operations need no special case. Float arithmetic flushes denormals to zero like the ARMv7 NEON unit; NaN results
// keep whatever WebAssembly produces. FPSCR.QC is not maintained.
import { I32, I64, F32, F64, V128 } from './wasm.js';

// opcodes per element size index 0..3 (8, 16, 32, 64 bit)
const ADD = [110, 142, 174, 206], SUB = [113, 145, 177, 209], ABS = [96, 128, 160, 192], NEG = [97, 129, 161, 193];
const SHL = [107, 139, 171, 203], SHRS = [108, 140, 172, 204], SHRU = [109, 141, 173, 205];
const MINS = [118, 150, 182], MINU = [119, 151, 183], MAXS = [120, 152, 184], MAXU = [121, 153, 185];
const EQ = [35, 45, 55, 214], NE = [36, 46, 56, 215], GTS = [39, 49, 59, 217], GTU = [40, 50, 60], GES = [43, 53, 63, 219], GEU = [44, 54, 64], LTS = [37, 47, 57, 216], LES = [41, 51, 61, 218];
const EXTS = [21, 24, 27, 29], EXTU = [22, 25, 27, 29], REPL = [23, 26, 28, 30];
const ADDSS = [111, 143], ADDSU = [112, 144], SUBSS = [114, 146], SUBSU = [115, 147];
// lengthening from element size index 0..2, [signed, unsigned]
const EXTEND = [[135, 137], [167, 169], [199, 201]], EXTMUL = [[156, 158], [188, 190], [220, 222]];
const M64 = (1n << 64n) - 1n;
const rep = (v, bits) => { v = BigInt.asUintN(bits, BigInt(v)); for (let s = bits; s < 64; s *= 2) v |= v << BigInt(s); return v & M64; };

class Ctx {
  constructor(w, e) {
    this.w = w; this.e = e; const c = this.c = e.c;
    this.d = w >>> 12 & 15 | w >>> 18 & 16; this.n = w >>> 16 & 15 | w >>> 3 & 16; this.m = w & 15 | w >>> 1 & 16;
    this.Q = w >>> 6 & 1;
    this.A = e.tmp(V128, 0); this.B = e.tmp(V128, 1); this.D = e.tmp(V128, 2); this.R = e.tmp(V128, 3);
    this.x = e.tmp(I64, 0); this.y = e.tmp(I64, 1); this.z = e.tmp(I64, 2); this.p = e.tmp(I64, 3);
    this.a = e.tmp(I32, 0); this.i = e.tmp(I32, 1); this.j = e.tmp(I32, 2);
    this.c = c;
  }
  // ---- vectors ----
  V(r, Q = this.Q) { if (Q) this.e.getQ(r >> 1); else { this.e.getD(r); this.c.v(18); } return this.c; }
  W(r, Q = this.Q) { if (Q) this.e.setQ(r >> 1); else { this.c.lane(29, 0); this.e.setD(r); } }
  load(local, r, Q = this.Q) { this.V(r, Q); this.c.set(local); }
  get(l) { return this.c.get(l); }
  k(value, bits) { const v = rep(value, bits); this.c.vconst(v, v); return this.c; }
  op(n) { return this.c.v(n); }
  op2(n, a, b) { this.c.get(a).get(b); return this.c.v(n); }
  shift(n, amount) { this.c.i32(amount); return this.c.v(n); }
  // shuffle of the two vectors on the stack, 16 byte indices
  shuffle(idx) { this.c.v(13); for (const x of idx) this.c.op(x); return this.c; }
  // lanes of `eb` bytes chosen by fn(lane) -> [source 0|1, source lane]
  pick(eb, lanes, fn) { const out = []; for (let i = 0; i < 16; i++) { const l = i / eb | 0; if (l >= lanes) { out.push(out[i % (lanes * eb)]); continue; } const [s, j] = fn(l); out.push(s * 16 + j * eb + i % eb); } return this.shuffle(out); }
  // ---- single lanes as i64 ----
  lane(local, i, s, signed) { const c = this.c; c.get(local).lane(signed ? EXTS[s] : EXTU[s], i); if (s < 3) c.op(signed ? 0xac : 0xad); return c; }
  // stores the i64 on the stack into lane i of the result vector
  put(i, s) { const c = this.c; if (s < 3) { c.op(0xa7).set(this.j).get(this.R).get(this.j); } else { c.set(this.p).get(this.R).get(this.p); } c.lane(REPL[s], i).set(this.R); }
  each(count, s, fn) { this.c.vconst(0n, 0n).set(this.R); for (let i = 0; i < count; i++) { fn(i); this.put(i, s); } return this.c.get(this.R); }
  // clamps the i64 on the stack (signed comparison) to [lo, hi]
  clamp(lo, hi) { const c = this.c, z = this.z; c.set(z).i64(lo).get(z).get(z).i64(lo).op(0x53, 0x1b).set(z).i64(hi).get(z).get(z).i64(hi).op(0x55, 0x1b); return c; }
  // a saturating 64 bit add or subtract of locals a and b
  sat64(a, b, sub, signed) {
    const c = this.c, r = this.z;
    c.get(a).get(b).op(sub ? 0x7d : 0x7c).set(r);
    if (signed) {
      c.get(a).i64(63).op(0x87).i64(0x7fffffffffffffffn).op(0x85).get(r);
      c.get(a).get(b).op(0x85); if (!sub) c.i64(-1).op(0x85); c.get(a).get(r).op(0x85, 0x83).i64(0).op(0x53, 0x1b);
    } else if (sub) { c.i64(0).get(r).get(a).get(b).op(0x54, 0x1b); } else { c.i64(-1).get(r).get(r).get(a).op(0x54, 0x1b); }
    return c;
  }
  // shift of the value in local x (already extended from es bits) by the signed amount in local y
  shiftLane(es, signed, round, sat, usat = !signed) {
    const c = this.c, x = this.x, y = this.y, shr = signed ? 0x87 : 0x88;
    const max = usat ? (1n << BigInt(es)) - 1n : (1n << BigInt(es - 1)) - 1n, min = usat ? 0n : -(1n << BigInt(es - 1));
    const satValue = () => { if (usat && !signed) c.i64(max); else c.i64(min).i64(max).get(x).i64(0).op(0x53, 0x1b); };
    c.get(y).i64(0).op(0x59, 0x04, I64); // left
    c.get(y).i64(es).op(0x59, 0x04, I64);
    if (sat) { c.i64(0); satValue(); c.get(x).op(0x50, 0x1b); } else c.i64(0);
    c.op(0x05);
    if (!sat) c.get(x).get(y).op(0x86);
    else if (es < 64) { c.get(x).get(y).op(0x86); this.clamp(min, max); } // es <= 32: exact in 64 bits
    else { c.get(x).get(y).op(0x86).set(this.z); satValue(); c.get(this.z).get(this.z).get(y).op(shr).get(x).op(0x52, 0x1b); }
    c.op(0x0b, 0x05); // right by k = -y
    if (round) {
      // (x >> (k-1) >> 1) + ((x >> (k-1)) & 1), with k-1 capped at 63
      c.get(x).get(y).i64(-1).op(0x85).i64(63).get(y).i64(-1).op(0x85).i64(63).op(0x54, 0x1b).op(shr).set(this.z);
      c.i64(0).get(this.z).i64(1).op(shr).get(this.z).i64(1).op(0x83, 0x7c).get(y).i64(-64).op(0x53, 0x1b);
    } else {
      c.get(x).i64(0).get(y).op(0x7d).set(this.z);
      c.i64(63).get(this.z).get(this.z).i64(63).op(0x56, 0x1b).op(shr);
      if (!signed) c.set(x).i64(0).get(x).get(this.z).i64(63).op(0x56, 0x1b);
    }
    c.op(0x0b);
    return c;
  }
  // ---- floats ----
  // flush denormal lanes of the vector on the stack to a zero of the same sign
  ftz() {
    const c = this.c, t = this.e.tmp(V128, 3); c.set(t).get(t); this.k(0x80000000, 32); c.v(78).get(t).get(t); this.k(0x7f800000, 32); c.v(78); this.k(0, 32); c.v(EQ[2]).v(82); return c;
  }
  loadF(local, r, Q = this.Q) { this.V(r, Q); this.ftz(); this.c.set(local); }
}
class Unsupported extends Error { }
const no = () => { throw new Unsupported(); };

export function neon32(w, e) {
  w >>>= 0;
  const mark = e.c.b.length;
  try {
    const x = new Ctx(w, e);
    if (w >>> 24 === 0xf4) loadStore(x); else if (w >>> 25 === 0x79) data(x); else no();
    return true;
  } catch (err) { if (!(err instanceof Unsupported)) throw err; e.c.b.length = mark; return false; }
}

function data(x) {
  const w = x.w, U = w >>> 24 & 1, size = w >>> 20 & 3;
  if (!(w & 0x00800000)) return threeSame(x, U, size);
  if (w & 0x10) { if (!(w & 0x00380080)) return modImm(x); return shiftImm(x, U); }
  if (size !== 3) return w & 0x40 ? byScalar(x, U, size) : threeDiff(x, U, size);
  if (!U) return vext(x);
  if (!(w & 0x800)) return twoMisc(x);
  if ((w & 0xc00) === 0x800) return tbl(x);
  if ((w & 0xf80) === 0xc00) return dupScalar(x);
  no();
}

// ---- three registers of the same length ----
// integer operations on the vectors in x.A and x.B (x.D: the old destination); leaves the result on the stack
function intOp(x, opc, B, U, s) {
  const c = x.c, { A, B: Bv, D } = x, es = 8 << s, signed = !U, bytes = x.Q ? 16 : 8, count = bytes >> s;
  const g = () => c.get(A), h = () => c.get(Bv);
  const lanes = fn => x.each(count, s, i => { x.lane(A, i, s, signed); c.set(x.x); x.lane(Bv, i, s, signed); c.set(x.y); fn(i); });
  switch (opc << 1 | B) {
    case 0: case 2: case 4: { // VHADD, VRHADD, VHSUB
      if (s === 3) no(); const shr = signed ? SHRS[s] : SHRU[s];
      if (opc === 0) { g(); h(); c.v(78); g(); h(); c.v(81); x.shift(shr, 1); c.v(ADD[s]); }
      else if (opc === 1) { g(); h(); c.v(80); g(); h(); c.v(81); x.shift(shr, 1); c.v(SUB[s]); }
      else { g(); h(); c.v(81); x.shift(shr, 1); h(); g(); c.v(79); c.v(SUB[s]); }
      return;
    }
    case 1: case 5: { // VQADD, VQSUB
      const sub = opc === 2;
      if (s < 2) { g(); h(); c.v((sub ? signed ? SUBSS : SUBSU : signed ? ADDSS : ADDSU)[s]); return; }
      lanes(() => { if (s === 3) { x.sat64(x.x, x.y, sub, signed); return; } c.get(x.x).get(x.y).op(sub ? 0x7d : 0x7c); x.clamp(signed ? -0x80000000n : 0n, signed ? 0x7fffffffn : 0xffffffffn); });
      return;
    }
    case 6: case 7: if (s === 3) no(); g(); h(); c.v((B ? signed ? GES : GEU : signed ? GTS : GTU)[s]); return;
    case 8: case 9: case 10: case 11: { // VSHL, VQSHL, VRSHL, VQRSHL: value in m (B), amount in n (A)
      const round = opc === 5, sat = B === 1;
      x.each(count, s, i => { x.lane(Bv, i, s, signed); c.set(x.x); c.get(A).lane(EXTS[s], i); if (s < 3) c.op(0xac); c.op(0xc2).set(x.y); x.shiftLane(es, signed, round, sat); });
      return;
    }
    case 12: case 13: if (s === 3) no(); g(); h(); c.v((B ? signed ? MINS : MINU : signed ? MAXS : MAXU)[s]); return;
    case 14: case 15: { // VABD, VABA
      if (s === 3) no(); if (B) c.get(D);
      g(); h(); c.v((signed ? MAXS : MAXU)[s]); g(); h(); c.v((signed ? MINS : MINU)[s]); c.v(SUB[s]); if (B) c.v(ADD[s]); return;
    }
    case 16: g(); h(); c.v((U ? SUB : ADD)[s]); return;
    case 17: if (s === 3) no(); g(); h(); if (U) c.v(EQ[s]); else { c.v(78); x.k(0, 8); c.v(NE[s]); } return;
    case 18: if (s === 3) no(); c.get(D); mul(x, A, Bv, s); c.v((U ? SUB : ADD)[s]); return;
    case 19: {
      if (!U) { if (s === 3) no(); mul(x, A, Bv, s); return; }
      if (s !== 0) no(); // polynomial
      x.k(0, 8);
      for (let b = 0; b < 8; b++) { g(); x.shift(SHL[0], b); h(); x.k(1 << b, 8); c.v(78); x.k(0, 8); c.v(NE[0]); c.v(78).v(81); }
      return;
    }
    case 22: { // VQDMULH, VQRDMULH
      if (s === 1 && U) { g(); h(); c.v(130); return; }
      if (s !== 1 && s !== 2) no();
      x.each(count, s, i => { x.lane(A, i, s, true); x.lane(Bv, i, s, true); c.op(0x7e); if (U) c.i64(1n << BigInt(es - 2)).op(0x7c); c.i64(es - 1).op(0x87); x.clamp(-(1n << BigInt(es - 1)), (1n << BigInt(es - 1)) - 1n); });
      return;
    }
    default: no();
  }
}
// lane-wise product of two vector locals
function mul(x, a, b, s) {
  const c = x.c;
  if (s === 1) x.op2(149, a, b); else if (s === 2) x.op2(181, a, b);
  else if (s === 0) { x.op2(156, a, b); x.op2(157, a, b); x.shuffle([0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30]); }
  else no();
  return c;
}
// VPADD, VPMAX, VPMIN on D registers: op is applied to the even and odd lanes of n:m
function pairwise(x, s, op, float) {
  const c = x.c, { A, B, R } = x, eb = 1 << s, cnt = 8 >> s;
  c.get(A).get(B); x.shuffle([0, 1, 2, 3, 4, 5, 6, 7, 16, 17, 18, 19, 20, 21, 22, 23]); if (float) x.ftz(); c.set(R);
  c.get(R).get(R); x.pick(eb, cnt, i => [0, 2 * i]); c.get(R).get(R); x.pick(eb, cnt, i => [0, 2 * i + 1]); c.v(op);
}
// correctly rounded f32 fused multiply-add of lane i: D + A * B (negate: D - A * B)
function fusedLane(x, i, negate) {
  const c = x.c, e = x.e, p = e.tmp(F64, 0), a = e.tmp(F64, 1), s = e.tmp(F64, 2), t = e.tmp(F64, 3), bits = x.p;
  c.get(x.D).lane(31, i).op(0xbb).set(a);
  c.get(x.A).lane(31, i).op(0xbb); if (negate) c.op(0x9a); c.get(x.B).lane(31, i).op(0xbb, 0xa2).set(p);
  // round to odd in f64, then to f32
  c.get(a).get(p).op(0xa0).set(s); c.get(s).get(a).op(0xa1).set(t); c.get(a).get(s).get(t).op(0xa1, 0xa1).get(p).get(t).op(0xa1, 0xa0).set(t);
  c.get(s).op(0xbd).set(bits).get(t).f64(0).op(0x62).get(t).get(t).op(0x61, 0x71).get(bits).i64(1).op(0x83, 0x50, 0x71, 0x04, 0x40);
  c.get(bits).i64(1).i64(-1).get(t).f64(0).op(0x64).get(s).f64(0).op(0x64, 0x46, 0x1b, 0x7c, 0xbf).set(s).op(0x0b);
  c.get(s).op(0xb6);
}
// float operations on x.A, x.B (flushed already) and x.D; leaves the unflushed result, returns false if it is a mask
function floatOp(x, opc, B, U, hi) {
  const c = x.c, { A, B: Bv, D, R } = x;
  const ab = op => x.op2(op, A, Bv);
  switch (opc << 1 | B) {
    case 25: // VFMA, VFMS
      if (U) no();
      c.vconst(0n, 0n).set(R);
      for (let i = 0; i < (x.Q ? 4 : 2); i++) { fusedLane(x, i, hi); const f = x.e.tmp(F32, 0); c.set(f).get(R).get(f).lane(32, i).set(R); }
      c.get(R); return true;
    case 26:
      if (!U) { ab(hi ? 229 : 228); return true; }
      if (hi) { ab(229); c.v(224); return true; }
      if (x.Q) no(); pairwise(x, 2, 228, true); return true;
    case 27:
      if (!U) { c.get(D); ab(230); x.ftz(); c.v(hi ? 229 : 228); return true; }
      if (hi) no(); ab(230); return true;
    case 28:
      if (!U) { if (hi) no(); ab(65); return false; }
      ab(hi ? 68 : 70); return false;
    case 29: if (!U) no(); c.get(A).v(224).get(Bv).v(224).v(hi ? 68 : 70); return false;
    case 30:
      if (!U) { ab(hi ? 232 : 233); return true; }
      if (x.Q) no(); pairwise(x, 2, hi ? 232 : 233, true); return true;
    case 31: { // VRECPS: 2 - a*b, VRSQRTS: (3 - a*b) / 2
      if (U) no(); const k = hi ? 0x40400000 : 0x40000000;
      x.k(k, 32); ab(230); x.ftz(); c.set(R);
      // 0 * infinity counts as 2 (VRSQRTS: 3, giving 1.5)
      x.k(hi ? 0 : 0, 32); c.get(R); c.get(A).v(224); x.k(0, 32); c.v(65).get(Bv).v(224); x.k(0x7f800000, 32); c.v(65).v(78);
      c.get(Bv).v(224); x.k(0, 32); c.v(65).get(A).v(224); x.k(0x7f800000, 32); c.v(65).v(78).v(80).v(82);
      c.v(229); if (hi) { x.k(0x3f000000, 32); c.v(230); }
      return true;
    }
  }
  no();
}
function threeSame(x, U, size) {
  const c = x.c, w = x.w, opc = w >>> 8 & 15, B = w >>> 4 & 1, { A, B: Bv, D } = x;
  if (x.Q && (x.d | x.n | x.m) & 1) no();
  if (opc === 1 && B) { // logical
    x.load(A, x.n); x.load(Bv, x.m); const sel = U << 2 | size;
    if (sel >= 5) x.load(D, x.d);
    if (sel === 0) x.op2(78, A, Bv); else if (sel === 1) x.op2(79, A, Bv); else if (sel === 2) x.op2(80, A, Bv); else if (sel === 3) { c.get(A).get(Bv).v(77).v(80); } else if (sel === 4) x.op2(81, A, Bv);
    else if (sel === 5) c.get(A).get(Bv).get(D).v(82); // VBSL
    else if (sel === 6) c.get(A).get(D).get(Bv).v(82); // VBIT
    else c.get(D).get(A).get(Bv).v(82); // VBIF
    return x.W(x.d);
  }
  if (opc >= 12) {
    if (opc === 12 && !B || size & 1) no();
    x.loadF(A, x.n); x.loadF(Bv, x.m); x.loadF(D, x.d);
    if (floatOp(x, opc, B, U, size >> 1)) x.ftz();
    return x.W(x.d);
  }
  if (opc === 10 || opc === 11 && B) { // pairwise
    if (x.Q || size === 3) no(); x.load(A, x.n); x.load(Bv, x.m);
    if (opc === 11) { if (U) no(); pairwise(x, size, ADD[size]); } else pairwise(x, size, (B ? U ? MINU : MINS : U ? MAXU : MAXS)[size]);
    return x.W(x.d);
  }
  x.load(A, x.n); x.load(Bv, x.m); if (opc === 7 || opc === 9) x.load(D, x.d);
  intOp(x, opc, B, U, size);
  x.W(x.d);
}

// ---- different lengths ----
function extend(x, local, r, s, U) { x.V(r, 0); x.c.v(EXTEND[s][U]); x.c.set(local); }
// saturated doubled product of lane i of A and B (element size index s), result of double width
function qdmull(x, i, s, high) {
  const c = x.c, es = 8 << s;
  x.lane(x.A, i, s, true); x.lane(x.B, i, s, true); c.op(0x7e).set(x.y);
  c.i64((1n << BigInt(2 * es - 1)) - 1n).get(x.y).i64(1).op(0x86).get(x.y).i64(1n << BigInt(2 * es - 2)).op(0x51, 0x1b);
}
// long multiplications of the low halves of x.A and x.B into q register x.d: kind 'mla' | 'mls' | 'mul' | 'qd' ...
function longMul(x, s, U, accumulate, doubling) {
  const c = x.c, ws = s + 1, { A, B, D } = x;
  if (accumulate) x.load(D, x.d, 1);
  if (doubling) {
    if (U || s === 0) no(); const n = 4 >> (s - 1);
    x.each(n, ws, i => qdmull(x, i, s));
    if (accumulate) {
      c.set(B); // products
      x.each(n, ws, i => {
        x.lane(D, i, ws, true); c.set(x.x); x.lane(B, i, ws, true); c.set(x.y);
        if (ws === 3) x.sat64(x.x, x.y, accumulate < 0, true); else { c.get(x.x).get(x.y).op(accumulate < 0 ? 0x7d : 0x7c); x.clamp(-0x80000000n, 0x7fffffffn); }
      });
    }
  } else {
    if (accumulate) c.get(D);
    x.op2(EXTMUL[s][U], A, B);
    if (accumulate) c.v((accumulate < 0 ? SUB : ADD)[ws]);
  }
  x.W(x.d, 1);
}
function threeDiff(x, U, s) {
  const c = x.c, opc = x.w >>> 8 & 15, { A, B, D } = x, ws = s + 1, es = 8 << s;
  if (opc === 4 || opc === 6) { // VADDHN, VSUBHN, rounding with U
    if ((x.n | x.m) & 1) no();
    x.load(A, x.n, 1); x.load(B, x.m, 1); x.op2((opc === 4 ? ADD : SUB)[ws], A, B);
    if (U) { x.k(1n << BigInt(es - 1), es * 2); c.v(ADD[ws]); }
    c.set(A).get(A).get(A); const eb = 1 << s; x.pick(eb, 8 >> s, i => [0, 2 * i + 1]); return x.W(x.d, 0);
  }
  const needD = opc !== 4 && opc !== 6 && x.d & 1; if (needD) no();
  if (opc === 14) { // VMULL.P8
    if (s !== 0) no(); extend(x, A, x.n, 0, 1); extend(x, B, x.m, 0, 1);
    x.k(0, 8); for (let b = 0; b < 8; b++) { c.get(A); x.shift(SHL[1], b); c.get(B); x.k(1 << b, 16); c.v(78); x.k(0, 8); c.v(NE[1]); c.v(78).v(81); }
    return x.W(x.d, 1);
  }
  if (opc === 8 || opc === 10 || opc === 12) { x.load(A, x.n, 0); x.load(B, x.m, 0); return longMul(x, s, U, opc === 8 ? 1 : opc === 10 ? -1 : 0, false); }
  if (opc === 9 || opc === 11 || opc === 13) { x.load(A, x.n, 0); x.load(B, x.m, 0); return longMul(x, s, U, opc === 9 ? 1 : opc === 11 ? -1 : 0, true); }
  if (opc === 1 || opc === 3) { if (x.n & 1) no(); x.load(A, x.n, 1); } else extend(x, A, x.n, s, U);
  extend(x, B, x.m, s, U);
  if (opc === 0 || opc === 1) x.op2(ADD[ws], A, B); else if (opc === 2 || opc === 3) x.op2(SUB[ws], A, B);
  else if (opc === 5 || opc === 7) {
    if (opc === 5) { x.load(D, x.d, 1); c.get(D); }
    x.op2(SUB[ws], A, B); c.v(ABS[ws]); if (opc === 5) c.v(ADD[ws]);
  } else no();
  x.W(x.d, 1);
}

// ---- two registers and a scalar ----
function byScalar(x, U, s) {
  const c = x.c, w = x.w, opc = w >>> 8 & 15, { A, B, D } = x;
  if (s === 0) no();
  const dm = s === 1 ? w & 7 : w & 15, idx = s === 1 ? (w >>> 5 & 1) << 1 | w >>> 3 & 1 : w >>> 5 & 1, eb = 1 << s;
  // B = the scalar in every lane
  x.V(dm, 0); c.set(B); c.get(B).get(B); x.pick(eb, 16 >> s, () => [0, idx]); c.set(B);
  if (opc === 2 || opc === 6 || opc === 10) { if (x.d & 1) no(); x.load(A, x.n, 0); return longMul(x, s, U, opc === 2 ? 1 : opc === 6 ? -1 : 0, false); }
  if (opc === 3 || opc === 7 || opc === 11) { if (x.d & 1) no(); x.load(A, x.n, 0); return longMul(x, s, U, opc === 3 ? 1 : opc === 7 ? -1 : 0, true); }
  x.Q = U; // bit 24 is Q here
  if (x.Q && (x.d | x.n) & 1) no();
  if (opc === 1 || opc === 5 || opc === 9) {
    if (s !== 2) no(); c.get(B); x.ftz(); c.set(B); x.loadF(A, x.n);
    if (opc === 9) x.op2(230, A, B); else { x.loadF(D, x.d); c.get(D); x.op2(230, A, B); x.ftz(); c.v(opc === 5 ? 229 : 228); }
    x.ftz(); return x.W(x.d);
  }
  x.load(A, x.n);
  if (opc === 0 || opc === 4) { x.load(D, x.d); c.get(D); mul(x, A, B, s); c.v((opc ? SUB : ADD)[s]); }
  else if (opc === 8) mul(x, A, B, s);
  else if (opc === 12 || opc === 13) intOp(x, 11, 0, opc & 1, s);
  else no();
  x.W(x.d);
}

// ---- modified immediates ----
function modImm(x) {
  const c = x.c, w = x.w, cmode = w >>> 8 & 15, op = w >>> 5 & 1;
  const imm8 = BigInt((w >>> 24 & 1) << 7 | (w >>> 16 & 7) << 4 | w & 15);
  if (x.Q && x.d & 1) no();
  let v, orr = false;
  if (cmode < 8) { v = rep(imm8 << BigInt((cmode >> 1) * 8), 32); orr = cmode & 1; }
  else if (cmode < 12) { v = rep(imm8 << BigInt((cmode >> 1 & 1) * 8), 16); orr = cmode & 1; }
  else if (cmode < 14) v = rep(cmode & 1 ? imm8 << 16n | 0xffffn : imm8 << 8n | 0xffn, 32);
  else if (cmode === 14) { if (!op) v = rep(imm8, 8); else { v = 0n; for (let i = 0; i < 8; i++) if (imm8 >> BigInt(i) & 1n) v |= 0xffn << BigInt(i * 8); } }
  else { if (op) no(); const b = imm8 >> 6n & 1n; v = rep((imm8 >> 7n) << 31n | (b ^ 1n) << 30n | (b ? 0x1fn : 0n) << 25n | (imm8 & 63n) << 19n, 32); }
  const inv = op && cmode < 14;
  if (orr) { x.V(x.d); c.vconst(v, v).v(inv ? 79 : 80); } else { if (inv) v ^= M64; c.vconst(v, v); }
  x.W(x.d);
}

// ---- shifts by immediate, fixed point conversions ----
function shiftImm(x, U) {
  const c = x.c, w = x.w, opc = w >>> 8 & 15, imm6 = w >>> 16 & 63, L = w >>> 7 & 1, { A, D, R } = x;
  const s = L ? 3 : imm6 & 32 ? 2 : imm6 & 16 ? 1 : 0, es = 8 << s;
  const right = s === 3 ? 64 - imm6 : 2 * es - imm6, left = s === 3 ? imm6 : imm6 - es;
  // vector on the stack (local v) shifted right by k in 1..es, element size index t
  const shr = (v, k, t, unsigned, round) => {
    const bits = 8 << t, one = () => { c.get(v); if (k >= bits) { if (unsigned) x.k(0, 8), c.v(78); else x.shift(SHRS[t], bits - 1); } else x.shift((unsigned ? SHRU : SHRS)[t], k); };
    one();
    if (round) { c.get(v); x.shift((unsigned ? SHRU : SHRS)[t], k - 1); x.k(1, bits); c.v(78).v(ADD[t]); }
  };
  if (opc === 8 || opc === 9) { // narrowing
    if (L || x.m & 1) no(); const round = x.Q, ws = s + 1;
    const sat = opc === 9 || U, srcSigned = opc === 8 ? !!U : !U, dstSigned = opc === 9 && !U;
    x.load(A, x.m, 1);
    const eb = 1 << s, trunc = () => { c.set(R).get(R).get(R); x.pick(eb, 8 >> s, i => [0, 2 * i]); };
    if (!sat) { shr(A, right, ws, true, round); trunc(); }
    else if (ws < 3) {
      shr(A, right, ws, !srcSigned, round);
      if (!srcSigned) { x.k((1n << BigInt(es)) - 1n, es * 2); c.v(MINU[ws]); }
      c.set(R).get(R).get(R).v(ws === 1 ? dstSigned ? 101 : 102 : dstSigned ? 133 : 134);
    } else {
      x.each(2, 2, i => {
        x.lane(A, i, 3, false); c.set(x.x); c.get(x.x).i64(right).op(srcSigned ? 0x87 : 0x88);
        if (round) c.get(x.x).i64(right - 1).op(0x88).i64(1).op(0x83, 0x7c);
        if (srcSigned) x.clamp(dstSigned ? -0x80000000n : 0n, dstSigned ? 0x7fffffffn : 0xffffffffn);
        else { c.set(x.y).i64(0xffffffffn).get(x.y).get(x.y).i64(0xffffffffn).op(0x56, 0x1b); }
      });
    }
    return x.W(x.d, 0);
  }
  if (opc === 10) { // VSHLL, VMOVL
    if (L || x.Q || x.d & 1) no(); x.V(x.m, 0); c.v(EXTEND[s][U]); x.shift(SHL[s + 1], left); return x.W(x.d, 1);
  }
  if (x.Q && (x.d | x.m) & 1) no();
  if (opc === 14 || opc === 15) { // VCVT with fraction bits
    if (!(imm6 & 32) || L) no(); const k = 2 ** (64 - imm6);
    x.V(x.m);
    if (opc === 14) { c.v(U ? 251 : 250); c.vconst(f32x2(1 / k), f32x2(1 / k)).v(230); }
    else { c.vconst(f32x2(k), f32x2(k)).v(230).v(U ? 249 : 248); }
    return x.W(x.d);
  }
  x.load(A, x.m);
  if (opc < 4) { // VSHR, VSRA, VRSHR, VRSRA
    if (opc & 1) { x.load(D, x.d); c.get(D); }
    shr(A, right, s, U, opc & 2);
    if (opc & 1) c.v(ADD[s]);
    return x.W(x.d);
  }
  if (opc === 4) { // VSRI
    if (!U) no(); x.load(D, x.d);
    if (right >= es) c.get(D);
    else { const mask = ((1n << BigInt(es)) - 1n) >> BigInt(right); c.get(D); x.k(mask, es); c.v(79); c.get(A); x.shift(SHRU[s], right); c.v(80); }
    return x.W(x.d);
  }
  if (opc === 5) {
    if (!U) { c.get(A); x.shift(SHL[s], left); return x.W(x.d); }
    x.load(D, x.d); c.get(D); x.k((1n << BigInt(left)) - 1n, es); c.v(78); c.get(A); x.shift(SHL[s], left); c.v(80); return x.W(x.d);
  }
  if (opc === 6 || opc === 7) { // VQSHL, VQSHLU
    if (opc === 6 && !U) no(); const signed = opc === 6 || !U, usat = !!U;
    const count = (x.Q ? 16 : 8) >> s;
    x.each(count, s, i => {
      x.lane(A, i, s, signed); c.set(x.x);
      if (s === 3 && signed && usat) { // signed to unsigned 64 bit
        c.i64(0).i64(-1).get(x.x).i64(left).op(0x86).get(x.x).i64(left).op(0x86).i64(left).op(0x88).get(x.x).op(0x52, 0x1b).get(x.x).i64(0).op(0x53, 0x1b);
      } else { c.i64(left).set(x.y); x.shiftLane(es, signed, false, true, usat); }
    });
    return x.W(x.d);
  }
  no();
}
const f32x2 = v => { const b = new DataView(new ArrayBuffer(4)); b.setFloat32(0, v, true); return rep(b.getUint32(0, true), 32); };

// ---- VEXT, VTBL, VDUP ----
function vext(x) {
  const c = x.c, imm = x.w >>> 8 & 15;
  if (x.w & 0x10 || x.Q && (x.d | x.n | x.m) & 1 || !x.Q && imm > 7) no();
  x.V(x.n); x.V(x.m); x.shuffle(Array.from({ length: 16 }, (_, i) => { if (x.Q) return i + imm; const j = (i & 7) + imm; return j < 8 ? j : 16 + j - 8; }));
  x.W(x.d);
}
function tbl(x) {
  const c = x.c, w = x.w, len = (w >>> 8 & 3) + 1, ext = w >>> 6 & 1, { A, B, D, R } = x;
  const n = x.n;
  if (n + len > 32) no();
  const table = (local, first, two) => { x.e.getD(first); c.v(18); if (two) { x.e.getD(first + 1); c.lane(30, 1); } else c.i64(0).lane(30, 1); c.set(local); };
  table(A, n, len > 1); if (len > 2) table(B, n + 2, len > 3);
  x.load(D, x.m, 0);
  c.get(A).get(D).v(14);
  if (len > 2) { c.get(B).get(D); x.k(16, 8); c.v(SUB[0]).v(14).v(80); }
  c.set(R);
  c.get(R); if (ext) x.V(x.d, 0); else x.k(0, 8);
  c.get(D); x.k(len * 8, 8); c.v(38).v(82);
  x.W(x.d, 0);
}
function dupScalar(x) {
  const c = x.c, imm4 = x.w >>> 16 & 15;
  const s = imm4 & 1 ? 0 : imm4 & 2 ? 1 : imm4 & 4 ? 2 : no(), idx = imm4 >> s + 1;
  if (x.Q && x.d & 1) no();
  x.load(x.A, x.m, 0); c.get(x.A).get(x.A); x.pick(1 << s, 16 >> s, () => [0, idx]); x.W(x.d);
}

// ---- two registers, miscellaneous ----
function twoMisc(x) {
  const c = x.c, w = x.w, a = w >>> 16 & 3, op = w >>> 7 & 15, s = w >>> 18 & 3, es = 8 << s, eb = 1 << s, Q = x.Q, { A, B, D, R } = x;
  if (w & 0x10) no();
  const d = x.d, m = x.m;
  const evenQ = () => { if (Q && (d | m) & 1) no(); };
  const unary = fn => { evenQ(); x.load(A, m); fn(); x.W(d); };
  // count leading zeros of every lane of the vector local v
  const clz = v => {
    if (s === 3) no();
    for (let k = 1; k < es; k *= 2) { c.get(v).get(v); x.shift(SHRU[s], k); c.v(80).set(v); }
    c.get(v).v(77).v(98); if (s >= 1) c.v(125); if (s === 2) c.v(127);
  };
  if (a === 0) {
    if (op < 3) { // VREV64, VREV32, VREV16
      const group = [8, 4, 2][op]; if (eb >= group) no();
      return unary(() => { c.get(A).get(A); x.shuffle(Array.from({ length: 16 }, (_, i) => { const k = i % group; return i - k + group - eb - (k - k % eb) + k % eb; })); });
    }
    if ((op & 14) === 4 || (op & 14) === 12) { // VPADDL, VPADAL
      const U = op & 1, acc = op & 8; if (s === 3) no();
      return unary(() => {
        if (acc) { x.load(D, d); c.get(D); }
        if (s < 2) c.get(A).v([[124, 125], [126, 127]][s][U]);
        else { const shr = U ? 205 : 204; c.get(A); x.shift(203, 32); x.shift(shr, 32); c.get(A); x.shift(shr, 32); c.v(206); }
        if (acc) c.v(ADD[s + 1]);
      });
    }
    if (op === 8) { if (s === 3) no(); return unary(() => { c.get(A).get(A); x.shift(SHRS[s], es - 1); c.v(81).set(B); clz(B); x.k(1, es); c.v(SUB[s]); }); }
    if (op === 9) return unary(() => clz(A));
    if (op === 10) { if (s) no(); return unary(() => c.get(A).v(98)); }
    if (op === 11) { if (s) no(); return unary(() => c.get(A).v(77)); }
    if (op === 14) { if (s === 3) no(); return unary(() => { c.get(A).v(ABS[s]).set(B); c.get(B).get(B); x.shift(SHRS[s], es - 1); c.v(81); }); }
    if (op === 15) { if (s === 3) no(); return unary(() => { c.get(A).v(NEG[s]); c.get(A); x.k(1n << BigInt(es - 1), es); c.v(EQ[s]).v(81); }); }
    no();
  }
  if (a === 1) {
    const float = op & 8, kind = op & 7;
    if (s === 3 || float && s !== 2) no();
    if (kind === 6) return unary(() => c.get(A).v(float ? 224 : ABS[s]));
    if (kind === 7) return unary(() => c.get(A).v(float ? 225 : NEG[s]));
    if (kind > 4) no();
    return unary(() => { c.get(A); if (float) x.ftz(); x.k(0, 8); c.v(float ? [68, 70, 65, 69, 67][kind] : [GTS, GES, EQ, LES, LTS][kind][s]); });
  }
  if (a === 2) {
    if (op === 0) { if (s) no(); evenQ(); x.load(A, m); x.load(B, d); c.get(A); x.W(d); c.get(B); return x.W(m); }
    if (op === 1 || op === 2 || op === 3) { // VTRN, VUZP, VZIP
      if (s === 3) no(); evenQ(); const cnt = (Q ? 16 : 8) >> s;
      x.load(A, d); x.load(B, m);
      const make = part => {
        c.get(A).get(B);
        x.pick(eb, cnt, i => {
          if (op === 1) return [i & 1, (i & ~1) + part];
          if (op === 2) { const k = 2 * i + part; return k < cnt ? [0, k] : [1, k - cnt]; }
          return [i & 1, part * cnt / 2 + (i >> 1)];
        });
      };
      make(0); c.set(R); make(1); c.set(D);
      c.get(R); x.W(d); c.get(D); return x.W(m);
    }
    const q = w >>> 6 & 31;
    if (op === 4 || op === 5) { // VMOVN, VQMOVUN, VQMOVN
      if (s === 3 || m & 1) no(); const kind = q & 3, ws = s + 1; // 0 movn, 1 sqxtun, 2 signed, 3 unsigned
      x.load(A, m, 1);
      if (kind === 0) { c.get(A).get(A); x.pick(eb, 8 >> s, i => [0, 2 * i]); }
      else if (ws < 3) {
        c.get(A); if (kind === 3) { x.k((1n << BigInt(es)) - 1n, es * 2); c.v(MINU[ws]); }
        c.set(R).get(R).get(R).v(ws === 1 ? kind === 2 ? 101 : 102 : kind === 2 ? 133 : 134);
      } else x.each(2, 2, i => {
        x.lane(A, i, 3, false);
        if (kind === 3) { c.set(x.y).i64(0xffffffffn).get(x.y).get(x.y).i64(0xffffffffn).op(0x56, 0x1b); }
        else x.clamp(kind === 2 ? -0x80000000n : 0n, kind === 2 ? 0x7fffffffn : 0xffffffffn);
      });
      return x.W(d, 0);
    }
    if (q === 12) { // VSHLL by the element size
      if (s === 3 || d & 1) no(); x.V(m, 0); c.v(EXTEND[s][1]); x.shift(SHL[s + 1], es); return x.W(d, 1);
    }
    if (q === 24) { if (s !== 1 || m & 1) no(); x.loadF(A, m, 1); f32ToF16(x); return x.W(d, 0); }
    if (q === 28) { if (s !== 1 || d & 1) no(); x.V(m, 0); c.v(169).set(A); f16ToF32(x); return x.W(d, 1); }
    no();
  }
  // a === 3
  if (s !== 2) no();
  if (op >= 12) { // VCVT between f32 and s32/u32
    return unary(() => { c.get(A); if (op === 12) c.v(250); else if (op === 13) c.v(251); else { x.ftz(); c.v(op === 14 ? 248 : 249); } });
  }
  if (op >= 8) return unary(() => estimate(x, op & 1, op & 2));
  no();
}
// half precision: x.A holds four f32 (flushed), leaves four f16 in the low half
function f32ToF16(x) {
  const c = x.c, { A, B, R } = x;
  c.get(A); x.k(0x7fffffff, 32); c.v(78).set(B); // magnitude
  // below 2^-14: adding 0.5 rounds to the subnormal half ulp
  c.get(B); x.k(0x3f000000, 32); c.v(228); x.k(0x3f000000, 32); c.v(SUB[2]);
  // normal range: rebias and round to nearest even
  c.get(B); x.k(0x38000000, 32); c.v(SUB[2]); x.k(0xfff, 32); c.v(ADD[2]); c.get(B); x.shift(SHRU[2], 13); x.k(1, 32); c.v(78).v(ADD[2]); x.shift(SHRU[2], 13);
  c.get(B); x.k(0x38800000, 32); c.v(LTS[2]).v(82);
  c.set(R);
  // infinity, overflow and NaN
  x.k(0x7e00, 32); x.k(0x7c00, 32); c.get(B); x.k(0x7f800000, 32); c.v(GTS[2]).v(82);
  c.get(R); c.get(B); x.k(0x47800000, 32); c.v(GES[2]).v(82);
  c.get(A); x.shift(SHRU[2], 16); x.k(0x8000, 32); c.v(78).v(80).set(R);
  c.get(R).get(R); x.pick(2, 4, i => [0, 2 * i]);
}
// x.A holds four zero extended f16, leaves four f32
function f16ToF32(x) {
  const c = x.c, { A, B, R } = x;
  c.get(A); x.k(0x7fff, 32); c.v(78); x.shift(SHL[2], 13); c.set(B);
  c.get(B); x.k(0x0f800000, 32); c.v(78).set(R); // exponent
  // normal: rebias; infinity/NaN: rebias twice
  c.get(B); x.k(0x38000000, 32); c.v(ADD[2]); c.get(R); x.k(0x0f800000, 32); c.v(EQ[2]); x.k(0x38000000, 32); c.v(78).v(ADD[2]);
  // subnormal: (o + 1 exponent step) - 2^-14
  c.get(B); x.k(0x38800000, 32); c.v(ADD[2]); x.k(0x38800000, 32); c.v(229);
  c.get(R); x.k(0, 8); c.v(NE[2]).v(82);
  c.get(A); x.k(0x8000, 32); c.v(78); x.shift(SHL[2], 16); c.v(80);
}
// VRECPE and VRSQRTE, 32 bit integer and float, per lane
function estimate(x, sqrt, float) {
  const c = x.c, e = x.e, { A, R } = x, v = x.a, a = x.i, f = e.tmp(I32, 3);
  // the 9 bit estimate (256..511) for the i32 operand in local a
  const table = () => {
    if (!sqrt) { c.i32(1 << 19).get(a).i32(1).op(0x74).i32(1).op(0x72, 0x6e).i32(1).op(0x6a).i32(1).op(0x76); return; }
    // a < 256: 2a+1, else (a | 1)*2 ; b = largest with a*b*b < 2^28
    c.get(a).i32(1).op(0x74).i32(1).op(0x72).get(a).i32(1).op(0x72).i32(1).op(0x74).get(a).i32(256).op(0x49, 0x1b).set(a);
    c.i32((1 << 28) - 1).get(a).op(0x6e, 0xb8, 0x9f, 0xab).i32(1).op(0x6a).i32(1).op(0x76);
  };
  c.vconst(0n, 0n).set(R);
  for (let i = 0; i < (x.Q ? 4 : 2); i++) {
    c.get(A).lane(27, i).set(v);
    if (!float) {
      c.get(v).i32(23).op(0x76).set(a);
      c.i32(-1); table(); c.i32(23).op(0x74).get(v).i32(sqrt ? 30 : 31).op(0x76, 0x45, 0x1b);
    } else {
      const exp = () => c.get(v).i32(23).op(0x76).i32(255).op(0x71);
      if (!sqrt) c.get(v).i32(15).op(0x76).i32(255).op(0x71).i32(256).op(0x72).set(a);
      else { c.get(v).i32(16).op(0x76).i32(127).op(0x71).i32(128).op(0x72); c.get(v).i32(15).op(0x76).i32(255).op(0x71).i32(256).op(0x72); exp(); c.i32(1).op(0x71, 0x1b).set(a); }
      table(); c.i32(255).op(0x71).i32(15).op(0x74);
      if (sqrt) { c.i32(380); exp(); c.op(0x6b).i32(1).op(0x76); } else { c.i32(253); exp(); c.op(0x6b); }
      c.i32(23).op(0x74, 0x72).set(f);
      if (!sqrt) {
        // |x| >= 2^126 -> 0, zero/denormal -> infinity, NaN -> default NaN
        c.i32(0).get(f); exp(); c.i32(253).op(0x4f, 0x1b).get(v).i32(0x80000000).op(0x71, 0x72).set(f);
        c.get(v).i32(0x80000000).op(0x71).i32(0x7f800000).op(0x72).get(f); exp(); c.op(0x45, 0x1b).set(f);
      } else {
        // +infinity -> 0, negative -> default NaN, zero/denormal -> infinity of the same sign
        c.i32(0).get(f).get(v).i32(0x7f800000).op(0x46, 0x1b).set(f);
        c.i32(0x7fc00000).get(f).get(v).i32(31).op(0x76, 0x1b).set(f);
        c.get(v).i32(0x80000000).op(0x71).i32(0x7f800000).op(0x72).get(f); exp(); c.op(0x45, 0x1b).set(f);
      }
      c.i32(0x7fc00000).get(f).get(v).i32(0x7fffffff).op(0x71).i32(0x7f800000).op(0x4b, 0x1b);
    }
    c.set(f).get(R).get(f).lane(28, i).set(R);
  }
  c.get(R);
}

// ---- element and structure loads and stores ----
function loadStore(x) {
  const c = x.c, w = x.w, e = x.e, L = w >>> 21 & 1, rn = w >>> 16 & 15, rm = w & 15, d = x.d, addr = x.a;
  if (rn === 15 || w & 0x00100000) no();
  e.getR(rn); c.set(addr);
  const writeback = bytes => {
    if (rm === 15) return;
    c.get(addr); if (rm === 13) c.i32(bytes); else e.getR(rm); c.op(0x6a); e.setR(rn);
  };
  const reg = r => r < 32 ? r : no();
  if (!(w & 0x00800000)) { // multiple structures
    const type = w >>> 8 & 15, s = w >>> 6 & 3;
    const shape = { 7: [1, 1, 1], 10: [1, 2, 1], 6: [1, 3, 1], 2: [1, 4, 1], 8: [2, 1, 1], 9: [2, 1, 2], 3: [2, 2, 2], 4: [3, 1, 1], 5: [3, 1, 2], 0: [4, 1, 1], 1: [4, 1, 2] }[type] || no();
    const [n, regs, inc] = shape; if (n > 1 && s === 3) no();
    const eb = 1 << s, total = 8 * n * regs;
    if (n === 1) for (let r = 0; r < regs; r++) { // consecutive registers: plain 8 byte copies
      if (L) { c.get(addr).load(0x29, 8 * r); e.setD(reg(d + r)); } else { c.get(addr); e.getD(reg(d + r)); c.store(0x37, 8 * r); }
    } else for (let g = 0; g < regs; g++) {
      // one group: n registers, 8n bytes, elements interleaved
      const base = g * 8 * n, D = Array.from({ length: n }, (_, k) => reg(d + g + k * inc)), X = x.A, Y = x.B, P = x.D, Qv = x.R;
      if (L) {
        c.get(addr).vmem(0, base); c.set(X);
        if (n === 3) { c.get(addr).vmem(93, base + 16); c.set(Y); } else if (n === 4) { c.get(addr).vmem(0, base + 16); c.set(Y); } else { c.get(X).set(Y); }
        for (let k = 0; k < n; k++) {
          c.get(X).get(Y); x.shuffle(Array.from({ length: 16 }, (_, i) => { const j = i & 7, el = j / eb | 0; return (el * n + k) * eb + j % eb; }));
          c.lane(29, 0); e.setD(D[k]);
        }
      } else {
        // P = D0:D1, Q = D2:D3; byte t of the memory image comes from register k, byte b
        for (let p = 0; p < 2; p++) {
          const first = D[2 * p], second = D[2 * p + 1];
          if (first === undefined) { c.vconst(0n, 0n).set(p ? Qv : P); continue; }
          e.getD(first); c.v(18); if (second !== undefined) { e.getD(second); c.lane(30, 1); } c.set(p ? Qv : P);
        }
        const source = t => { const el = t / eb | 0, k = el % n, b = (el / n | 0) * eb + t % eb; return k * 8 + b; };
        const bytes = 8 * n;
        for (let part = 0; part < bytes; part += 16) {
          c.get(addr).get(P).get(Qv); x.shuffle(Array.from({ length: 16 }, (_, i) => part + i < bytes ? source(part + i) : 0));
          if (bytes - part >= 16) c.vmem(11, base + part); else { c.lane(29, 0).store(0x37, base + part); }
        }
      }
    }
    return writeback(total);
  }
  let s = w >>> 10 & 3; const n = (w >>> 8 & 3) + 1;
  if (s === 3) { // one element to all lanes
    if (!L) no(); s = w >>> 6 & 3; if (s === 3) { if (n !== 4) no(); s = 2; }
    const T = w >>> 5 & 1, eb = 1 << s, load = [0x31, 0x33, 0x35][s], pattern = [0x0101010101010101n, 0x0001000100010001n, 0x0000000100000001n][s];
    for (let k = 0; k < n; k++) {
      c.get(addr).load(load, k * eb).i64(pattern).op(0x7e);
      if (n === 1) { c.set(x.x); for (let r = 0; r <= T; r++) { c.get(x.x); e.setD(reg(d + r)); } } else e.setD(reg(d + k * (T + 1)));
    }
    return writeback(n * eb);
  }
  const eb = 1 << s, idx = w >>> 5 + s & 7 >> s, inc = n > 1 && s && w >>> 4 + s & 1 ? 2 : 1, shift = idx * eb * 8;
  for (let k = 0; k < n; k++) {
    const r = reg(d + k * inc);
    if (L) {
      e.getD(r); c.i64(BigInt.asIntN(64, ~(((1n << BigInt(eb * 8)) - 1n) << BigInt(shift)))).op(0x83);
      c.get(addr).load([0x31, 0x33, 0x35][s], k * eb); if (shift) c.i64(shift).op(0x86); c.op(0x84); e.setD(r);
    } else {
      c.get(addr); e.getD(r); if (shift) c.i64(shift).op(0x88); c.store([0x3c, 0x3d, 0x3e][s], k * eb);
    }
  }
  writeback(n * eb);
}
