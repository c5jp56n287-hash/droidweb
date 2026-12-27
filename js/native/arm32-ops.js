// Integer operations shared by the A32 and Thumb decoders.
import { Unsupported, CTX, HOST, N, Z, C, Vf, NZCV, FN, FZ, FC, FV, T0, T1, T2, T3, T4, T5, T6, L0, L1, EA } from './arm32.js';
import { I32 } from './wasm.js';

export const un = what => { throw new Unsupported(what); };
export const ins = (run, o) => ({ len: 4, cond: 14, u: 0, w: 0, run, ...o });
export const nop = () => ins(() => { });

// ---- the second operand ----
// {imm, carry} | {m, type: 0 lsl 1 lsr 2 asr 3 ror 4 rrx, amt} | {m, type, s: register holding the amount}
export const immShift = (m, type, imm5) => ({ m, type: type === 3 && !imm5 ? 4 : type, amt: (type === 1 || type === 2) && !imm5 ? 32 : type === 3 && !imm5 ? 1 : imm5 });
// pushes the value; if wantC the carry out is stored in the C flag
function operand(R, o, wantC) {
  const c = R.c;
  if (o.imm !== undefined) { if (wantC && o.carry !== undefined) { c.i32(o.carry); R.setFlag(FC); } c.i32(o.imm); return; }
  if (o.s === undefined) {
    const { m, type, amt } = o;
    if (type === 4) { R.flag(FC).i32(31).op(0x74); R.r(m).i32(1).op(0x76, 0x72); if (wantC) { R.r(m).i32(1).op(0x71); R.setFlag(FC); } return; }
    if (!amt) { R.r(m); return; }
    if (wantC) { R.r(m).i32(type === 0 ? 32 - amt : amt - 1 & 31).op(0x76).i32(1).op(0x71); if (type === 3) { c.op(0x1a); R.r(m).i32(amt - 1).op(0x76).i32(1).op(0x71); } R.setFlag(FC); }
    if (type === 0) R.r(m).i32(amt).op(0x74); else if (type === 1) { if (amt === 32) c.i32(0); else R.r(m).i32(amt).op(0x76); } else if (type === 2) R.r(m).i32(Math.min(amt, 31)).op(0x75); else R.r(m).i32(amt).op(0x78);
    return;
  }
  const { m, type, s } = o;
  R.r(s).i32(255).op(0x71).set(T6);
  if (type === 3) {
    R.r(m).get(T6).op(0x78);
    if (wantC) { c.tee(T5).i32(31).op(0x76); R.flag(FC).get(T6).op(0x1b); R.setFlag(FC); c.get(T5); }
    return;
  }
  R.r(m).op(type === 2 ? 0xac : 0xad); if (type) c.i64(32).op(0x86);
  c.get(T6).i32(63).get(T6).i32(63).op(0x49, 0x1b, 0xad).op([0x86, 0x88, 0x87][type]).set(L1);
  if (wantC) { c.get(L1).i64(type ? 31 : 32).op(0x88, 0xa7).i32(1).op(0x71); R.flag(FC).get(T6).op(0x1b); R.setFlag(FC); }
  c.get(L1); if (type) c.i64(32).op(0x88); c.op(0xa7);
}
const operandUses = (o, logicalS) => (o.type === 4 ? C : 0) | (logicalS && o.s !== undefined ? C : 0);

// a + b + carry with flags; a and b are in T0, T1, the carry (0/1) is on the stack. Leaves the result.
function addWithCarry(R) {
  const c = R.c; c.op(0xad).get(T0).op(0xad, 0x7c).get(T1).op(0xad, 0x7c).set(L0);
  c.get(L0).op(0xa7).set(T2);
  if (R.need & C) { c.get(L0).i64(32).op(0x88, 0xa7); R.setFlag(FC); }
  if (R.need & Vf) { c.get(T0).get(T2).op(0x73).get(T1).get(T2).op(0x73, 0x71).i32(31).op(0x76); R.setFlag(FV); }
  c.get(T2); R.nz();
}

const LOGIC = new Set(['and', 'eor', 'orr', 'orn', 'mov', 'mvn', 'bic', 'tst', 'teq']);
// data processing: rd = rn <op> operand, S sets the flags
export function dp(op, S, d, n, o) {
  const test = op === 'tst' || op === 'teq' || op === 'cmp' || op === 'cmn'; if (test) S = 1;
  if (S && d === 15 && !test) un('exception return');
  const logic = LOGIC.has(op), shifterC = o.type !== undefined ? o.type !== 0 || o.amt !== 0 || o.s !== undefined : o.carry !== undefined;
  const w = !S ? 0 : logic ? N | Z | (shifterC ? C : 0) : NZCV;
  const u = operandUses(o, S && logic) | (op === 'adc' || op === 'sbc' || op === 'rsc' ? C : 0);
  return ins(R => {
    const c = R.c, wantC = logic && S && !!(R.need & C);
    const rn = () => { if (n === 15) c.i32(R.pcv & ~3); else R.r(n); };
    const arith = (inva, invb) => { // generic add with carry
      rn(); if (inva) c.i32(-1).op(0x73); c.set(T0); operand(R, o, false); if (invb) c.i32(-1).op(0x73); c.set(T1);
      R.flag(FC); addWithCarry(R);
    };
    const sub = rev => {
      if (rev) { operand(R, o, false); c.set(T0); rn(); c.set(T1); } else { rn(); c.set(T0); operand(R, o, false); c.set(T1); }
      if (R.need & C) { c.get(T0).get(T1).op(0x4f); R.setFlag(FC); }
      c.get(T0).get(T1).op(0x6b).set(T2);
      if (R.need & Vf) { c.get(T0).get(T1).op(0x73).get(T0).get(T2).op(0x73, 0x71).i32(31).op(0x76); R.setFlag(FV); }
      c.get(T2); R.nz();
    };
    switch (op) {
      case 'add': case 'cmn':
        if (!R.need) { rn(); operand(R, o, false); c.op(0x6a); break; }
        rn(); c.set(T0); operand(R, o, false); c.set(T1); c.get(T0).get(T1).op(0x6a).set(T2);
        if (R.need & C) { c.get(T2).get(T0).op(0x49); R.setFlag(FC); }
        if (R.need & Vf) { c.get(T0).get(T2).op(0x73).get(T1).get(T2).op(0x73, 0x71).i32(31).op(0x76); R.setFlag(FV); }
        c.get(T2); R.nz(); break;
      case 'sub': case 'cmp': if (!R.need) { rn(); operand(R, o, false); c.op(0x6b); } else sub(false); break;
      case 'rsb': if (!R.need) { operand(R, o, false); c.set(T0); rn(); c.set(T1); c.get(T0).get(T1).op(0x6b); } else sub(true); break;
      case 'adc': arith(false, false); break;
      case 'sbc': arith(false, true); break;
      case 'rsc': arith(true, false); break;
      default: {
        if (op !== 'mov' && op !== 'mvn') rn();
        // the carry of the shifter is written before N and Z
        operand(R, o, wantC);
        if (op === 'and' || op === 'tst') c.op(0x71); else if (op === 'eor' || op === 'teq') c.op(0x73); else if (op === 'orr') c.op(0x72); else if (op === 'bic') c.i32(-1).op(0x73, 0x71); else if (op === 'orn') c.i32(-1).op(0x73, 0x72); else if (op === 'mvn') c.i32(-1).op(0x73);
        if (S) R.nz();
      }
    }
    if (test) c.op(0x1a); else R.set(d);
  }, { u, w, end: d === 15 && !test });
}

export const movw = (d, imm) => ins(R => { R.c.i32(imm); R.set(d); });
export const movt = (d, imm) => ins(R => { R.r(d).i32(0xffff).op(0x71).i32(imm << 16).op(0x72); R.set(d); });

// ---- multiply and divide ----
export const mul = (d, n, m, a, sub, S) => ins(R => {
  const c = R.c; if (a >= 0) R.r(a); R.r(n); R.r(m).op(0x6c); if (a >= 0) c.op(sub ? 0x6b : 0x6a); if (S) R.nz(); R.set(d);
}, { w: S ? N | Z : 0 });
// 64 bit results: RdHi:RdLo = Rn*Rm [+ RdHi:RdLo | + RdHi + RdLo]
export const mull = (lo, hi, n, m, signed, acc, S) => ins(R => {
  const c = R.c, ext = signed ? 0xac : 0xad;
  R.r(n).op(ext); R.r(m).op(ext, 0x7e);
  if (acc === 1) { R.r(hi).op(0xad).i64(32).op(0x86); R.r(lo).op(0xad, 0x84, 0x7c); }
  if (acc === 2) { R.r(hi).op(0xad, 0x7c); R.r(lo).op(0xad, 0x7c); }
  c.set(L0); c.get(L0).op(0xa7); R.set(lo); c.get(L0).i64(32).op(0x88, 0xa7); R.set(hi);
  if (S) { if (R.need & N) { c.get(L0).i64(63).op(0x88, 0xa7); R.setFlag(FN); } if (R.need & Z) { c.get(L0).op(0x50); R.setFlag(FZ); } }
}, { w: S ? N | Z : 0 });
export const div = (d, n, m, signed) => ins(R => {
  const c = R.c; R.r(n).set(T0); R.r(m).set(T1);
  c.get(T1).op(0x45, 0x04, I32).i32(0).op(0x05);
  if (signed) { c.get(T1).i32(-1).op(0x46, 0x04, I32).i32(0).get(T0).op(0x6b, 0x05).get(T0).get(T1).op(0x6d, 0x0b); } else c.get(T0).get(T1).op(0x6e);
  c.op(0x0b); R.set(d);
});
const half = (R, r, top) => { R.r(r); if (top) R.c.i32(16).op(0x75); else R.c.op(0xc1); };
// SMLA<x><y>, SMUL<x><y>, SMLAW<y>, SMULW<y>, SMLAL<x><y>
export const smulxy = (d, n, m, a, x, y) => ins(R => { const c = R.c; if (a >= 0) R.r(a).op(0xac); half(R, n, x); half(R, m, y); c.op(0x6c); if (a >= 0) { c.op(0xac, 0x7c); wrapQ(c); } R.set(d); });
export const smulw = (d, n, m, a, y) => ins(R => { const c = R.c; if (a >= 0) R.r(a).op(0xac); R.r(n).op(0xac); half(R, m, y); c.op(0xac, 0x7e).i64(16).op(0x87); if (a >= 0) { c.op(0x7c); wrapQ(c); } else c.op(0xa7); R.set(d); });
export const smlalxy = (lo, hi, n, m, x, y) => ins(R => { const c = R.c; half(R, n, x); c.op(0xac); half(R, m, y); c.op(0xac, 0x7e); R.r(hi).op(0xad).i64(32).op(0x86); R.r(lo).op(0xad, 0x84, 0x7c).set(L0); c.get(L0).op(0xa7); R.set(lo); c.get(L0).i64(32).op(0x88, 0xa7); R.set(hi); });
// SMUAD/SMUSD/SMLAD/SMLSD (d, a) and SMLALD/SMLSLD (long: a = lo, d = hi)
export const smlad = (d, n, m, a, sub, swap, long) => ins(R => {
  const c = R.c; R.r(m); if (swap) c.i32(16).op(0x78); c.set(T0);
  half(R, n, 0); c.get(T0).op(0xc1, 0x6c, 0xac); half(R, n, 1); c.get(T0).i32(16).op(0x75, 0x6c, 0xac); c.op(sub ? 0x7d : 0x7c);
  if (long) { R.r(d).op(0xad).i64(32).op(0x86); R.r(a).op(0xad, 0x84, 0x7c).set(L0); c.get(L0).op(0xa7); R.set(a); c.get(L0).i64(32).op(0x88, 0xa7); R.set(d); return; }
  if (a >= 0) { R.r(a).op(0xac, 0x7c); } if (sub && a < 0) c.op(0xa7); else wrapQ(c); R.set(d);
});
export const smmul = (d, n, m, a, sub, round) => ins(R => {
  const c = R.c; if (a >= 0) { R.r(a).op(0xad).i64(32).op(0x86); } R.r(n).op(0xac); R.r(m).op(0xac, 0x7e); if (a >= 0) c.op(sub ? 0x7d : 0x7c); if (round) c.i64(0x80000000n).op(0x7c); c.i64(32).op(0x88, 0xa7); R.set(d);
});

// ---- bits, bytes, extension ----
export const clz = (d, m) => ins(R => { R.r(m).op(0x67); R.set(d); });
// swaps the bytes of T0
function bswap(c) { c.get(T0).i32(8).op(0x78).i32(0xff00ff00 | 0).op(0x71).get(T0).i32(8).op(0x77).i32(0x00ff00ff).op(0x71, 0x72); }
export const rbit = (d, m) => ins(R => {
  const c = R.c; R.r(m).set(T0);
  for (const [mask, sh] of [[0x55555555, 1], [0x33333333, 2], [0x0f0f0f0f, 4]]) c.get(T0).i32(sh).op(0x76).i32(mask).op(0x71).get(T0).i32(mask).op(0x71).i32(sh).op(0x74, 0x72).set(T0);
  bswap(c); R.set(d);
});
export const rev = (d, m, kind) => ins(R => { // REV, REV16, REVSH
  const c = R.c; R.r(m).set(T0);
  if (kind === 0) bswap(c);
  else { c.get(T0).i32(8).op(0x76).i32(0x00ff00ff).op(0x71).get(T0).i32(8).op(0x74).i32(0xff00ff00 | 0).op(0x71, 0x72); if (kind === 2) c.op(0xc1); }
  R.set(d);
});
// SXT/UXT [A]{B,H,B16}: d = [n +] extend(ror(m, rot))
export const extend = (d, n, m, rot, size, signed) => ins(R => {
  const c = R.c;
  const val = () => { R.r(m); if (rot) c.i32(rot).op(0x78); };
  if (size === 32) {
    val(); c.set(T0); c.get(T0); if (signed) c.op(0xc0); else c.i32(255).op(0x71);
    if (n >= 0) R.r(n).op(0x6a); c.i32(0xffff).op(0x71);
    c.get(T0).i32(16).op(0x76); if (signed) c.op(0xc0); else c.i32(255).op(0x71);
    if (n >= 0) R.r(n).i32(16).op(0x76, 0x6a); c.i32(16).op(0x74, 0x72); R.set(d); return;
  }
  if (n >= 0) R.r(n); val(); if (signed) c.op(size === 8 ? 0xc0 : 0xc1); else c.i32(size === 8 ? 255 : 65535).op(0x71); if (n >= 0) c.op(0x6a); R.set(d);
});
export const bfi = (d, n, lsb, width) => ins(R => { // BFC when n is 15
  if (width < 1 || lsb + width > 32) un('bfi');
  const c = R.c, mask = (width === 32 ? -1 : (1 << width) - 1) << lsb;
  R.r(d).i32(~mask).op(0x71); if (n !== 15) { R.r(n).i32(lsb).op(0x74).i32(mask).op(0x71, 0x72); } R.set(d);
});
export const bfx = (d, n, lsb, width, signed) => ins(R => {
  if (lsb + width > 32) un('bfx'); const c = R.c; R.r(n); if (32 - lsb - width) c.i32(32 - lsb - width).op(0x74); if (32 - width) c.i32(32 - width).op(signed ? 0x75 : 0x76); R.set(d);
});
// Q |= the i32 condition that `cond` pushes
const stickyQ = (c, cond) => { c.get(0).get(0).load(0x28, CTX.QF); cond(); c.op(0x72).store(0x36, CTX.QF); };
// the i64 on the stack as i32, Q if that loses something
function wrapQ(c) { c.set(L0); stickyQ(c, () => c.get(L0).op(0xa7, 0xac).get(L0).op(0x52)); c.get(L0).op(0xa7); }
// clamp the i64 on the stack to [min, max]
function clamp64(c, min, max) { c.set(L0); stickyQ(c, () => c.get(L0).i64(max).op(0x55).get(L0).i64(min).op(0x53, 0x72)); c.get(L0).i64(max).get(L0).i64(max).op(0x53, 0x1b).set(L0).get(L0).i64(min).get(L0).i64(min).op(0x55, 0x1b); }
export const sat = (d, n, bits, unsigned, type, amt) => ins(R => {
  const c = R.c; operand(R, immShift(n, type, amt), false); c.op(0xac);
  if (unsigned) clamp64(c, 0n, (1n << BigInt(bits)) - 1n); else clamp64(c, -(1n << BigInt(bits - 1)), (1n << BigInt(bits - 1)) - 1n);
  c.op(0xa7); R.set(d);
}, { u: type === 3 && !amt ? C : 0 });
export const sat16 = (d, n, bits, unsigned) => ins(R => {
  const c = R.c, min = unsigned ? 0 : -(1 << bits - 1), max = unsigned ? (1 << bits) - 1 : (1 << bits - 1) - 1;
  c.i32(0).set(T3);
  for (const top of [0, 1]) { half(R, n, top); c.set(T0); stickyQ(c, () => c.get(T0).i32(max).op(0x4a).get(T0).i32(min).op(0x48, 0x72)); c.get(T0).i32(max).get(T0).i32(max).op(0x48, 0x1b).set(T0).get(T0).i32(min).get(T0).i32(min).op(0x4a, 0x1b); if (!top) c.i32(0xffff).op(0x71); else c.i32(16).op(0x74); c.get(T3).op(0x72).set(T3); }
  c.get(T3); R.set(d);
});
// QADD, QSUB, QDADD, QDSUB: sat(Rm +- sat(Rn * 2))
export const qadd = (d, m, n, sub, dbl) => ins(R => {
  const c = R.c; R.r(m).op(0xac); R.r(n).op(0xac);
  if (dbl) { c.i64(1).op(0x86); clamp64(c, -0x80000000n, 0x7fffffffn); }
  c.op(sub ? 0x7d : 0x7c); clamp64(c, -0x80000000n, 0x7fffffffn); c.op(0xa7); R.set(d);
});
// parallel add and subtract: prefix 1 S, 2 Q, 3 SH, 5 U, 6 UQ, 7 UH; kind 0 add16, 1 asx, 2 sax, 3 sub16, 4 add8, 7 sub8
export const parallel = (d, n, m, prefix, kind) => {
  if (!(prefix & 3) || kind === 5 || kind === 6) return un('parallel');
  return ins(R => {
    const c = R.c, u = prefix & 4, mode = prefix & 3, es = kind >= 4 ? 8 : 16, k = 32 / es, mask = es === 8 ? 255 : 65535;
    const lane = (r, i) => { R.r(r); if (u) { if (i) c.i32(i * es).op(0x76); if (i < k - 1) c.i32(mask).op(0x71); } else { c.i32(32 - es - i * es).op(0x74).i32(32 - es).op(0x75); } };
    c.i32(0).set(T3).i32(0).set(T4);
    for (let i = 0; i < k; i++) {
      const sub = kind === 3 || kind === 7 || kind === 1 && i === 0 || kind === 2 && i === 1, j = kind === 1 || kind === 2 ? 1 - i : i;
      lane(n, i); lane(m, j); c.op(sub ? 0x6b : 0x6a).set(T0);
      if (mode === 1) { // GE bits, kept as a byte mask
        c.i32(mask << i * es).i32(0).get(T0); if (u && !sub) c.i32(mask + 1).op(0x4e); else c.i32(0).op(0x4e); c.op(0x1b).get(T4).op(0x72).set(T4); c.get(T0);
      } else if (mode === 3) c.get(T0).i32(1).op(0x75);
      else { const min = u ? 0 : -(1 << es - 1), max = u ? mask : (1 << es - 1) - 1; c.get(T0).i32(max).get(T0).i32(max).op(0x48, 0x1b).set(T0).get(T0).i32(min).get(T0).i32(min).op(0x4a, 0x1b); }
      c.i32(mask).op(0x71); if (i) c.i32(i * es).op(0x74); c.get(T3).op(0x72).set(T3);
    }
    if (mode === 1) c.get(0).get(T4).store(0x36, CTX.GE);
    c.get(T3); R.set(d);
  });
};
export const sel = (d, n, m) => ins(R => { const c = R.c; c.get(0).load(0x28, CTX.GE).set(T0); R.r(n).get(T0).op(0x71); R.r(m).get(T0).i32(-1).op(0x73, 0x71, 0x72); R.set(d); });
export const pkh = (d, n, m, tb, amt) => ins(R => {
  const c = R.c; R.r(n).i32(tb ? 0xffff0000 | 0 : 0xffff).op(0x71); operand(R, tb ? immShift(m, 2, amt) : immShift(m, 0, amt), false); c.i32(tb ? 0xffff : 0xffff0000 | 0).op(0x71, 0x72); R.set(d);
});
export const usad8 = (d, n, m, a) => ins(R => {
  const c = R.c; if (a >= 0) R.r(a); else c.i32(0);
  for (let i = 0; i < 4; i++) { R.r(n).i32(i * 8).op(0x76).i32(255).op(0x71); R.r(m).i32(i * 8).op(0x76).i32(255).op(0x71, 0x6b).set(T0).get(T0).i32(31).op(0x75).set(T1).get(T0).get(T1).op(0x73).get(T1).op(0x6b, 0x6a); }
  R.set(d);
});

// ---- loads and stores ----
const LOADS = { u1: 0x2d, s1: 0x2c, u2: 0x2f, s2: 0x2e, u4: 0x28, s4: 0x28 }, STORES = { 1: 0x3a, 2: 0x3b, 4: 0x36 };
// o: {imm} or {m, type, amt}. P pre-indexed, U add, W write back
export function ldst(load, size, signed, t, n, o, P, U, W, t2 = -1) {
  const wb = !P || W;
  if (wb && n === 15) un('writeback to pc');
  return ins(R => {
    const c = R.c;
    R.rAligned(n);
    const addOff = () => { if (o.imm !== undefined) { if (o.imm) c.i32(o.imm).op(U ? 0x6a : 0x6b); } else { operand(R, o, false); c.op(U ? 0x6a : 0x6b); } };
    if (P) { addOff(); c.set(EA); } else c.set(EA);
    const newBase = () => { c.get(EA); if (!P) addOff(); };
    if (load) {
      if (size === 8) { c.get(EA).load(0x28).set(T0).get(EA).load(0x28, 4).set(T1); if (wb) { newBase(); R.set(n); } c.get(T0); R.set(t); c.get(T1); R.set(t2); return; }
      c.get(EA).load(LOADS[(signed ? 's' : 'u') + size]); c.set(T0);
      if (wb) { newBase(); R.set(n); }
      c.get(T0); R.setI(t);
    } else {
      c.get(EA); R.r(t); c.store(STORES[size === 8 ? 4 : size]);
      if (size === 8) { c.get(EA); R.r(t2); c.store(0x36, 4); }
      if (wb) { newBase(); R.set(n); }
    }
  }, { u: o.type === 4 ? C : 0, end: load && t === 15 });
}
// LDM/STM: list is a bit mask, inc/before describe the addressing mode
export function ldm(load, n, list, inc, before, W) {
  const regs = []; for (let i = 0; i < 16; i++) if (list >> i & 1) regs.push(i);
  if (!regs.length || n === 15) un('ldm');
  const size = regs.length * 4, low = inc ? before ? 4 : 0 : before ? -size : -size + 4;
  return ins(R => {
    const c = R.c; R.r(n); if (low) c.i32(low).op(0x6a); c.set(EA);
    const back = () => { R.r(n).i32(inc ? size : -size).op(0x6a); R.set(n); };
    if (load) {
      let pcAt = -1;
      if (W && !(list >> n & 1)) back();
      regs.forEach((r, i) => { if (r === 15) pcAt = i; else { c.get(EA).load(0x28, i * 4); R.set(r); } });
      if (pcAt >= 0) { c.get(EA).load(0x28, pcAt * 4); R.setI(15); }
    } else {
      regs.forEach((r, i) => { c.get(EA); R.r(r); c.store(0x36, i * 4); });
      if (W) back();
    }
  }, { end: load && !!(list >> 15 & 1) });
}
export const ldrex = (size, t, n, imm, t2) => ins(R => {
  const c = R.c; R.r(n); if (imm) c.i32(imm).op(0x6a); c.set(EA).get(0).get(EA).store(0x36, CTX.EXCL);
  if (size === 8) { c.get(EA).load(0x28); R.set(t); c.get(EA).load(0x28, 4); R.set(t2); }
  else { c.get(EA).load(size === 1 ? 0x2d : size === 2 ? 0x2f : 0x28); R.set(t); }
});
export const strex = (size, d, t, n, imm, t2) => ins(R => {
  const c = R.c; R.r(n); if (imm) c.i32(imm).op(0x6a); c.set(EA);
  c.get(0).load(0x28, CTX.EXCL).get(EA).op(0x46, 0x04, 0x40);
  c.get(EA); R.r(t); c.store(STORES[size === 8 ? 4 : size]); if (size === 8) { c.get(EA); R.r(t2); c.store(0x36, 4); }
  c.i32(0); R.set(d); c.op(0x05).i32(1); R.set(d); c.op(0x0b);
  c.get(0).i32(0).store(0x36, CTX.EXCL);
});
export const clrex = () => ins(R => { R.c.get(0).i32(0).store(0x36, CTX.EXCL); });
export const swp = (byte, t, t2, n) => ins(R => { const c = R.c; R.r(n).set(EA); c.get(EA).load(byte ? 0x2d : 0x28).set(T0).get(EA); R.r(t2); c.store(byte ? 0x3a : 0x36).get(T0); R.set(t); });

// ---- branches ----
export const b = to => ins(R => R.jump(to), { to, end: true });
// BL/BLX with a known target
export const call = (to, ret) => ins(R => { R.c.i32(ret); R.set(14); R.c.i32(to); R.exit(); }, { call: true, end: true });
export const bx = m => ins(R => { R.r(m); R.exit(); }, { end: true });
export const blx = (m, ret) => ins(R => { const c = R.c; R.r(m).set(T0); c.i32(ret); R.set(14); c.get(T0); R.exit(); }, { call: true, end: true });
export const cbz = (n, nonzero, to) => ins(R => { const c = R.c; R.r(n); if (!nonzero) c.op(0x45); c.op(0x04, 0x40); R.depth++; R.jump(to); R.depth--; c.op(0x0b); }, { to });
export const tbb = (n, m, h) => ins(R => {
  const c = R.c; R.r(n); R.r(m); if (h) c.i32(1).op(0x74); c.op(0x6a).load(h ? 0x2f : 0x2d).i32(1).op(0x74).i32(R.pcv).op(0x6a).i32(1).op(0x72); R.exit();
}, { end: true });

// ---- system ----
export const svc = next => ins(R => { R.c.get(0).i32(next).store(0x36, CTX.SVC).i32(HOST.SVC); R.exit(); }, { call: true, end: true });
export const udf = at => ins(R => R.trap(at), { end: true, u: NZCV });
// APSR: NZCV in wasm locals, Q and GE (kept as a byte mask) in the context block. mask: 8 nzcvq, 4 g.
export const mrs = d => ins(R => { const c = R.c; R.flag(FN).i32(31).op(0x74); R.flag(FZ).i32(30).op(0x74, 0x72); R.flag(FC).i32(29).op(0x74, 0x72); R.flag(FV).i32(28).op(0x74, 0x72).i32(0x10).op(0x72);
  c.get(0).load(0x28, CTX.QF).i32(27).op(0x74, 0x72); c.get(0).load(0x28, CTX.GE).i32(7).op(0x76).i32(0x01010101).op(0x71).i32(0x10204080).op(0x6c).i32(28).op(0x76).i32(16).op(0x74, 0x72); R.set(d); }, { u: NZCV });
export const msr = (m, imm, mask = 8) => ins(R => { const c = R.c, val = () => { if (m >= 0) R.r(m); else c.i32(imm); };
  if (mask & 8) { for (const [f, sh] of [[FN, 31], [FZ, 30], [FC, 29], [FV, 28]]) { val(); c.i32(sh).op(0x76).i32(1).op(0x71); R.setFlag(f); } c.get(0); val(); c.i32(27).op(0x76).i32(1).op(0x71).store(0x36, CTX.QF); }
  if (mask & 4) { c.get(0); val(); c.i32(16).op(0x76).i32(15).op(0x71).i32(0x00204081).op(0x6c).i32(0x01010101).op(0x71).i32(255).op(0x6c).store(0x36, CTX.GE); }
}, { w: mask & 8 ? NZCV : 0 });
export const readTls = d => ins(R => { R.c.get(0).load(0x28, CTX.TPIDR); R.set(d); });
