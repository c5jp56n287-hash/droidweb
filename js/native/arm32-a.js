// A32 (ARM state) decoder.
import { sext } from './arm32.js';
import * as o from './arm32-ops.js';
import { vfp32, simdA32 } from './vfp32.js';

const DP = ['and', 'eor', 'sub', 'rsb', 'add', 'adc', 'sbc', 'rsc', 'tst', 'teq', 'cmp', 'cmn', 'orr', 'mov', 'bic', 'mvn'];
const ror = (v, r) => r ? (v >>> r | v << 32 - r) | 0 : v | 0;

export function decodeA32(w, pc) {
  const cond = w >>> 28;
  if (cond === 15) return unconditional(w, pc);
  const x = conditional(w, pc); x.cond = cond; return x;
}
function unconditional(w, pc) {
  if ((w & 0x0e000000) === 0x0a000000) { const to = (pc + 8 + sext(w & 0xffffff, 24) * 4 + (w >>> 23 & 2) | 1) >>> 0; return o.call(to, pc + 4); }
  if ((w & 0xfe000000) >>> 0 === 0xf2000000 || (w & 0xff100000) >>> 0 === 0xf4000000) return simdA32(w);
  if ((w >>> 0) === 0xf57ff01f) return o.clrex();
  if ((w & 0xfffffff0) >>> 0 === 0xf57ff040 || (w & 0xfffffff0) >>> 0 === 0xf57ff050 || (w & 0xfffffff0) >>> 0 === 0xf57ff060) return o.nop(); // DSB, DMB, ISB
  if ((w & 0x0d70f000) === 0x0550f000 || (w & 0x0d70f000) === 0x0510f000 || (w & 0x0d70f000) === 0x0450f000) return o.nop(); // PLD, PLDW, PLI
  if (w >>> 24 >= 0xfc && w >>> 24 <= 0xfe) return vfp32(w);
  return o.un('unconditional ' + (w >>> 0).toString(16));
}
function conditional(w, pc) {
  const op = w >>> 25 & 7, n = w >>> 16 & 15, d = w >>> 12 & 15, s = w >>> 8 & 15, m = w & 15, S = w >>> 20 & 1, b4 = w >>> 4 & 1, b7 = w >>> 7 & 1;
  const bad = () => o.un('A32 ' + (w >>> 0).toString(16));
  switch (op) {
    case 0: {
      if (b4 && b7) return mulExtra(w, n, d, s, m, bad);
      const opc = w >>> 21 & 15;
      if (opc >= 8 && opc < 12 && !S) return misc(w, pc, n, d, s, m, bad);
      const type = w >>> 5 & 3;
      return o.dp(DP[opc], S, d, n, b4 ? { m, type, s } : o.immShift(m, type, w >>> 7 & 31));
    }
    case 1: {
      const opc = w >>> 21 & 15;
      if (opc >= 8 && opc < 12 && !S) {
        if (opc === 8) return o.movw(d, (w >>> 4 & 0xf000) | w & 0xfff);
        if (opc === 10) return o.movt(d, (w >>> 4 & 0xf000) | w & 0xfff);
        if (!n) return o.nop(); // hints
        return n & 12 ? o.msr(-1, ror(w & 255, s * 2), n) : o.nop();
      }
      const imm = ror(w & 255, s * 2);
      return o.dp(DP[opc], S, d, n, { imm, carry: s ? imm >>> 31 : undefined });
    }
    case 2: case 3: {
      if (op === 3 && b4) return media(w, n, d, s, m, bad);
      const P = w >>> 24 & 1, U = w >>> 23 & 1, B = w >>> 22 & 1, W = w >>> 21 & 1;
      const off = op === 2 ? { imm: w & 0xfff } : o.immShift(m, w >>> 5 & 3, w >>> 7 & 31);
      return o.ldst(S, B ? 1 : 4, false, d, n, off, P, U, P && W);
    }
    case 4: return o.ldm(S, n, w & 0xffff, w >>> 23 & 1, w >>> 24 & 1, w >>> 21 & 1);
    case 5: {
      const to = (pc + 8 + sext(w & 0xffffff, 24) * 4) >>> 0;
      return w >>> 24 & 1 ? o.call(to, pc + 4) : o.b(to);
    }
    default:
      if ((w & 0x0f000000) === 0x0f000000) return o.svc(pc + 4);
      if ((w & 0x0fff0fff) === 0x0e1d0f70 || (w & 0x0fff0fff) === 0x0e1d0f50) return o.readTls(d); // MRC p15, TPIDRURO/RW
      if ((w & 0x0f000f10) === 0x0e000f10) return o.nop(); // other CP15 writes (barriers)
      return vfp32(w);
  }
}
function mulExtra(w, n, d, s, m, bad) {
  const type = w >>> 5 & 3, S = w >>> 20 & 1;
  if (!type) {
    if (!(w >>> 24 & 1)) {
      switch (w >>> 21 & 7) {
        case 0: return o.mul(n, m, s, -1, false, S);
        case 1: return o.mul(n, m, s, d, false, S);
        case 2: return S ? bad() : o.mull(d, n, m, s, false, 2, 0);
        case 3: return S ? bad() : o.mul(n, m, s, d, true, 0);
        case 4: return o.mull(d, n, m, s, false, 0, S);
        case 5: return o.mull(d, n, m, s, false, 1, S);
        case 6: return o.mull(d, n, m, s, true, 0, S);
        default: return o.mull(d, n, m, s, true, 1, S);
      }
    }
    switch (w >>> 20 & 15) {
      case 0: return o.swp(false, d, m, n);
      case 4: return o.swp(true, d, m, n);
      case 8: return o.strex(4, d, m, n, 0);
      case 9: return o.ldrex(4, d, n, 0);
      case 10: return o.strex(8, d, m, n, 0, m + 1);
      case 11: return o.ldrex(8, d, n, 0, d + 1);
      case 12: return o.strex(1, d, m, n, 0);
      case 13: return o.ldrex(1, d, n, 0);
      case 14: return o.strex(2, d, m, n, 0);
      case 15: return o.ldrex(2, d, n, 0);
    }
    return bad();
  }
  const P = w >>> 24 & 1, U = w >>> 23 & 1, I = w >>> 22 & 1, W = w >>> 21 & 1;
  const off = I ? { imm: s << 4 | m } : { m, type: 0, amt: 0 };
  if (!S && type === 2) return o.ldst(true, 8, false, d, n, off, P, U, P && W, d + 1);
  if (!S && type === 3) return o.ldst(false, 8, false, d, n, off, P, U, P && W, d + 1);
  return o.ldst(S, type === 2 ? 1 : 2, type !== 1, d, n, off, P, U, P && W);
}
function misc(w, pc, n, d, s, m, bad) {
  const op = w >>> 21 & 3, low = w >>> 4 & 15;
  if (low === 0) return op & 1 ? (n & 12 ? o.msr(m, 0, n) : o.nop()) : o.mrs(d);
  if (low === 1) return op === 1 ? o.bx(m) : op === 3 ? o.clz(d, m) : bad();
  if (low === 3 && op === 1) return o.blx(m, pc + 4);
  if (low === 5) return o.qadd(d, m, n, op & 1, op >> 1);
  if (low === 7) return o.udf(pc); // BKPT
  if ((low & 9) === 8) {
    const x = w >>> 5 & 1, y = w >>> 6 & 1;
    if (op === 0) return o.smulxy(n, m, s, d, x, y);
    if (op === 1) return x ? o.smulw(n, m, s, -1, y) : o.smulw(n, m, s, d, y);
    if (op === 2) return o.smlalxy(d, n, m, s, x, y);
    return o.smulxy(n, m, s, -1, x, y);
  }
  return bad();
}
function media(w, n, d, s, m, bad) {
  const op1 = w >>> 20 & 31, op2 = w >>> 5 & 7, rot = (w >>> 10 & 3) * 8;
  if (op1 < 8) return o.parallel(d, n, m, op1 & 7, op2);
  if (op1 < 16) {
    if (op1 === 8 && !(op2 & 1)) return o.pkh(d, n, m, w >>> 6 & 1, w >>> 7 & 31);
    if (op1 === 8 && op2 === 5) return o.sel(d, n, m);
    if ((op1 & 10) === 10 && !(op2 & 1)) return o.sat(d, m, (w >>> 16 & 31) + (op1 & 4 ? 0 : 1), op1 & 4, w >>> 5 & 2, w >>> 7 & 31);
    if ((op1 & 11) === 10 && op2 === 1) return o.sat16(d, m, (w >>> 16 & 15) + (op1 & 4 ? 0 : 1), op1 & 4);
    if (op2 === 3) {
      const signed = !(op1 & 4), kind = op1 & 3;
      if (kind === 0) return o.extend(d, n === 15 ? -1 : n, m, rot, 32, signed);
      if (kind >= 2) return o.extend(d, n === 15 ? -1 : n, m, rot, kind === 2 ? 8 : 16, signed);
      return o.rev(d, m, 0); // 01011 001 handled below
    }
    if (op2 === 1 && op1 === 11) return o.rev(d, m, 0);
    if (op2 === 5 && op1 === 11) return o.rev(d, m, 1);
    if (op2 === 1 && op1 === 15) return o.rbit(d, m);
    if (op2 === 5 && op1 === 15) return o.rev(d, m, 2);
    return bad();
  }
  if (op1 < 24) {
    const rd = n, ra = d, rm = s, rn = m, x = w >>> 5 & 1;
    if (op1 === 16 && !(op2 & 4)) return o.smlad(rd, rn, rm, ra === 15 ? -1 : ra, op2 >> 1, x);
    if (op1 === 17 && !op2) return o.div(rd, rn, rm, true);
    if (op1 === 19 && !op2) return o.div(rd, rn, rm, false);
    if (op1 === 20 && !(op2 & 4)) return o.smlad(rd, rn, rm, ra, op2 >> 1, x, true);
    if (op1 === 21 && !(op2 & 4)) return o.smmul(rd, rn, rm, ra === 15 ? -1 : ra, false, x);
    if (op1 === 21 && (op2 & 6) === 6) return o.smmul(rd, rn, rm, ra, true, x);
    return bad();
  }
  const lsb = w >>> 7 & 31, wm = w >>> 16 & 31;
  if (op1 === 24 && !op2) return o.usad8(n, m, s, d === 15 ? -1 : d);
  if ((op1 & 30) === 26 && (op2 & 3) === 2) return o.bfx(d, m, lsb, wm + 1, true);
  if ((op1 & 30) === 28 && !(op2 & 3)) return o.bfi(d, m, lsb, wm - lsb + 1);
  if ((op1 & 30) === 30 && (op2 & 3) === 2) return o.bfx(d, m, lsb, wm + 1, false);
  return o.udf(0); // UDF
}
