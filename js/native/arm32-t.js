// Thumb and Thumb-2 decoder. mem is the Uint16Array of the process, pc an even guest address.
import { sext } from './arm32.js';
import * as o from './arm32-ops.js';
import { vfp32, simdA32 } from './vfp32.js';

const ror = (v, r) => r ? (v >>> r | v << 32 - r) | 0 : v | 0;
const T16 = i => { i.len = 2; return i; };
const bad = w => o.un('Thumb ' + w.toString(16));

export function decodeThumb(mem, pc, insns) {
  const h = mem[pc >>> 1];
  if (h >= 0xe800) return decode32(h, mem[(pc >>> 1) + 1], pc);
  if ((h & 0xff00) === 0xbf00 && h & 15) return itBlock(mem, pc, h, insns);
  return T16(decode16(h, pc, false));
}
// IT: the following one to four instructions get their condition now
function itBlock(mem, pc, h, insns) {
  const first = h >> 4 & 15, mask = h & 15, count = 4 - (31 - Math.clz32(mask & -mask));
  let at = pc + 2;
  for (let i = 0; i < count; i++) {
    const hw = mem[at >>> 1], cond = i === 0 ? first : first & 14 | mask >> 4 - i & 1;
    let x;
    try { x = hw >= 0xe800 ? decode32(hw, mem[(at >>> 1) + 1], at) : T16(decode16(hw, at, true)); }
    catch (e) { x = { len: hw >= 0xe800 ? 4 : 2, u: 15, w: 0, end: true, run: (a => R => R.trap(a))(at) }; }
    x.cond = cond; x.pending = true; insns.set(at, x); at += x.len;
  }
  return T16(o.nop());
}

function decode16(h, pc, it) {
  const S = it ? 0 : 1, r0 = h & 7, r3 = h >> 3 & 7, r6 = h >> 6 & 7, r8 = h >> 8 & 7, imm8 = h & 255, imm5 = h >> 6 & 31;
  switch (h >> 11) {
    case 0: return o.dp('mov', S, r0, 0, o.immShift(r3, 0, imm5));
    case 1: return o.dp('mov', S, r0, 0, o.immShift(r3, 1, imm5));
    case 2: return o.dp('mov', S, r0, 0, o.immShift(r3, 2, imm5));
    case 3: {
      const sub = h >> 9 & 1 ? 'sub' : 'add';
      return o.dp(sub, S, r0, r3, h & 0x400 ? { imm: r6 } : { m: r6, type: 0, amt: 0 });
    }
    case 4: return o.dp('mov', S, r8, 0, { imm: imm8 });
    case 5: return o.dp('cmp', 1, 0, r8, { imm: imm8 });
    case 6: return o.dp('add', S, r8, r8, { imm: imm8 });
    case 7: return o.dp('sub', S, r8, r8, { imm: imm8 });
    case 8: {
      if (h < 0x4400) {
        const op = h >> 6 & 15, plain = { m: r3, type: 0, amt: 0 };
        switch (op) {
          case 0: return o.dp('and', S, r0, r0, plain);
          case 1: return o.dp('eor', S, r0, r0, plain);
          case 2: case 3: case 4: return o.dp('mov', S, r0, 0, { m: r0, type: op - 2, s: r3 });
          case 5: return o.dp('adc', S, r0, r0, plain);
          case 6: return o.dp('sbc', S, r0, r0, plain);
          case 7: return o.dp('mov', S, r0, 0, { m: r0, type: 3, s: r3 });
          case 8: return o.dp('tst', 1, 0, r0, plain);
          case 9: return o.dp('rsb', S, r0, r3, { imm: 0 });
          case 10: return o.dp('cmp', 1, 0, r0, plain);
          case 11: return o.dp('cmn', 1, 0, r0, plain);
          case 12: return o.dp('orr', S, r0, r0, plain);
          case 13: return o.mul(r0, r3, r0, -1, false, S);
          case 14: return o.dp('bic', S, r0, r0, plain);
          default: return o.dp('mvn', S, r0, 0, plain);
        }
      }
      const rdn = r0 | h >> 4 & 8, rm = h >> 3 & 15, plain = { m: rm, type: 0, amt: 0 };
      switch (h >> 8 & 3) {
        case 0: return o.dp('add', 0, rdn, rdn, plain);
        case 1: return o.dp('cmp', 1, 0, rdn, plain);
        case 2: return o.dp('mov', 0, rdn, 0, plain);
        default: return h & 0x80 ? o.blx(rm, pc + 2 | 1) : o.bx(rm);
      }
    }
    case 9: return o.ldst(true, 4, false, r8, 15, { imm: imm8 * 4 }, 1, 1, 0);
    case 10: case 11: {
      const [load, size, signed] = [[false, 4], [false, 2], [false, 1], [true, 1, true], [true, 4], [true, 2], [true, 1], [true, 2, true]][h >> 9 & 7];
      return o.ldst(load, size, !!signed, r0, r3, { m: r6, type: 0, amt: 0 }, 1, 1, 0);
    }
    case 12: case 13: return o.ldst(!!(h & 0x800), 4, false, r0, r3, { imm: imm5 * 4 }, 1, 1, 0);
    case 14: case 15: return o.ldst(!!(h & 0x800), 1, false, r0, r3, { imm: imm5 }, 1, 1, 0);
    case 16: case 17: return o.ldst(!!(h & 0x800), 2, false, r0, r3, { imm: imm5 * 2 }, 1, 1, 0);
    case 18: case 19: return o.ldst(!!(h & 0x800), 4, false, r8, 13, { imm: imm8 * 4 }, 1, 1, 0);
    case 20: return o.movw(r8, (pc + 4 & ~3) + imm8 * 4 | 0);
    case 21: return o.dp('add', 0, r8, 13, { imm: imm8 * 4 });
    case 22: case 23: return misc16(h, pc);
    case 24: return o.ldm(false, r8, imm8, 1, 0, 1);
    case 25: return o.ldm(true, r8, imm8, 1, 0, !(imm8 >> r8 & 1));
    case 26: case 27: {
      const cc = h >> 8 & 15;
      if (cc === 15) return o.svc(pc + 2 | 1);
      if (cc === 14) return o.udf(pc);
      const i = o.b((pc + 4 + sext(imm8, 8) * 2 | 1) >>> 0); i.cond = cc; return i;
    }
    case 28: return o.b((pc + 4 + sext(h & 0x7ff, 11) * 2 | 1) >>> 0);
  }
  return bad(h);
}
function misc16(h, pc) {
  const r0 = h & 7, r3 = h >> 3 & 7;
  if ((h & 0xff00) === 0xb000) return o.dp(h & 0x80 ? 'sub' : 'add', 0, 13, 13, { imm: (h & 127) * 4 });
  if ((h & 0xf500) === 0xb100) return o.cbz(r0, !!(h & 0x800), (pc + 4 + ((h >> 3 & 31) | (h >> 4 & 32)) * 2 | 1) >>> 0);
  if ((h & 0xff00) === 0xb200) { const op = h >> 6 & 3; return o.extend(r0, -1, r3, 0, op & 1 ? 8 : 16, !(op & 2)); }
  if ((h & 0xfe00) === 0xb400) return o.ldm(false, 13, h & 255 | (h & 0x100) << 6, 0, 1, 1);
  if ((h & 0xfe00) === 0xbc00) return o.ldm(true, 13, h & 255 | (h & 0x100) << 7, 1, 0, 1);
  if ((h & 0xff00) === 0xba00) { const op = h >> 6 & 3; if (op === 2) return bad(h); return o.rev(r0, r3, op === 3 ? 2 : op); }
  if ((h & 0xff00) === 0xbe00) return o.udf(pc);
  if ((h & 0xff00) === 0xbf00) return o.nop();
  return bad(h);
}

// ThumbExpandImm with carry
function modImm(imm12) {
  const b = imm12 & 255;
  if (!(imm12 & 0xc00)) { const k = imm12 >> 8 & 3; return { imm: (k === 0 ? b : k === 1 ? b << 16 | b : k === 2 ? b << 24 | b << 8 : b << 24 | b << 16 | b << 8 | b) | 0 }; }
  const v = ror(128 | imm12 & 127, imm12 >> 7); return { imm: v, carry: v >>> 31 };
}
const DP32 = { 0: 'and', 1: 'bic', 2: 'orr', 3: 'orn', 4: 'eor', 8: 'add', 10: 'adc', 11: 'sbc', 13: 'sub', 14: 'rsb' };
function dp32(op, S, d, n, operand, w) {
  let name = DP32[op]; if (!name) return bad(w);
  if (d === 15 && S) name = { and: 'tst', eor: 'teq', add: 'cmn', sub: 'cmp' }[name] || bad(w);
  if (n === 15 && (op === 2 || op === 3)) name = op === 2 ? 'mov' : 'mvn';
  return o.dp(name, S, d, n, operand);
}

function decode32(h1, h2, pc) {
  const w = (h1 << 16 | h2) >>> 0, op1 = h1 >> 11 & 3, op2 = h1 >> 4 & 127, n = h1 & 15, t = h2 >> 12, d = h2 >> 8 & 15, m = h2 & 15;
  if ((h1 & 0xec00) === 0xec00) { // coprocessor and Advanced SIMD space
    if ((h1 & 0xef00) === 0xef00) return simdA32((w & 0x00ffffff | (h1 & 0x1000 ? 0xf3000000 : 0xf2000000)) >>> 0);
    if ((w & 0xffff0fff) >>> 0 === 0xee1d0f70 || (w & 0xffff0fff) >>> 0 === 0xee1d0f50) return o.readTls(t);
    if ((w & 0xff100f10) >>> 0 === 0xee000f10) return o.nop();
    return vfp32(w);
  }
  if (op1 === 1) {
    if (!(op2 & 0x64)) return multiple(w, h1, h2, pc);
    if ((op2 & 0x64) === 4) return dual(w, h1, h2, pc);
    if ((op2 & 0x60) === 0x20) { // data processing, shifted register
      const op = h1 >> 5 & 15, S = h1 >> 4 & 1, type = h2 >> 4 & 3, imm5 = (h2 >> 10 & 28) | h2 >> 6 & 3;
      if (op === 6) return o.pkh(d, n, m, h2 >> 5 & 1, imm5);
      return dp32(op, S, d, n, o.immShift(m, type, imm5), w);
    }
  }
  if (op1 === 2) {
    if (!(h2 & 0x8000)) {
      const imm12 = (h1 & 0x400) << 1 | (h2 & 0x7000) >> 4 | h2 & 255;
      if (!(h1 & 0x200)) return dp32(h1 >> 5 & 15, h1 >> 4 & 1, d, n, modImm(imm12), w);
      const imm16 = n << 12 | imm12, lsb = (h2 >> 10 & 28) | h2 >> 6 & 3, wm = h2 & 31;
      switch (h1 >> 4 & 31) {
        case 0: return n === 15 ? o.movw(d, (pc + 4 & ~3) + imm12 | 0) : o.dp('add', 0, d, n, { imm: imm12 });
        case 4: return o.movw(d, imm16);
        case 10: return n === 15 ? o.movw(d, (pc + 4 & ~3) - imm12 | 0) : o.dp('sub', 0, d, n, { imm: imm12 });
        case 12: return o.movt(d, imm16);
        case 16: return o.sat(d, n, wm + 1, 0, 0, lsb);
        case 18: return lsb ? o.sat(d, n, wm + 1, 0, 2, lsb) : o.sat16(d, n, (wm & 15) + 1, 0);
        case 20: return o.bfx(d, n, lsb, wm + 1, true);
        case 22: return o.bfi(d, n, lsb, wm - lsb + 1);
        case 24: return o.sat(d, n, wm, 1, 0, lsb);
        case 26: return lsb ? o.sat(d, n, wm, 1, 2, lsb) : o.sat16(d, n, wm & 15, 1);
        case 28: return o.bfx(d, n, lsb, wm + 1, false);
      }
      return bad(w);
    }
    return branches(w, h1, h2, pc);
  }
  if (op1 === 3) {
    if ((h1 & 0xff10) === 0xf900) return simdA32((w & 0x00ffffff | 0xf4000000) >>> 0);
    if ((op2 & 0x60) === 0) return loadStore(w, h1, h2, pc);
    if ((op2 & 0x70) === 0x20) return register(w, h1, h2);
    if ((op2 & 0x78) === 0x30) { // multiply
      const op = h1 >> 4 & 7, x = h2 >> 4 & 3, a = t === 15 ? -1 : t;
      if (op === 0) return x === 0 ? o.mul(d, n, m, a, false, 0) : x === 1 ? o.mul(d, n, m, t, true, 0) : bad(w);
      if (op === 1) return o.smulxy(d, n, m, a, x >> 1, x & 1);
      if (op === 2) return o.smlad(d, n, m, a, 0, x & 1);
      if (op === 3) return o.smulw(d, n, m, a, x & 1);
      if (op === 4) return o.smlad(d, n, m, a, 1, x & 1);
      if (op === 5) return o.smmul(d, n, m, a, false, x & 1);
      if (op === 6) return o.smmul(d, n, m, t, true, x & 1);
      return o.usad8(d, n, m, a);
    }
    if ((op2 & 0x78) === 0x38) { // long multiply and divide
      const op = h1 >> 4 & 7, x = h2 >> 4 & 15;
      if (op === 0 && !x) return o.mull(t, d, n, m, true, 0, 0);
      if (op === 1 && x === 15) return o.div(d, n, m, true);
      if (op === 2 && !x) return o.mull(t, d, n, m, false, 0, 0);
      if (op === 3 && x === 15) return o.div(d, n, m, false);
      if (op === 4 && !x) return o.mull(t, d, n, m, true, 1, 0);
      if (op === 4 && (x & 12) === 8) return o.smlalxy(t, d, n, m, x >> 1 & 1, x & 1);
      if (op === 4 && (x & 14) === 12) return o.smlad(d, n, m, t, 0, x & 1, true);
      if (op === 5 && (x & 14) === 12) return o.smlad(d, n, m, t, 1, x & 1, true);
      if (op === 6 && !x) return o.mull(t, d, n, m, false, 1, 0);
      if (op === 6 && x === 6) return o.mull(t, d, n, m, false, 2, 0);
      return bad(w);
    }
  }
  return bad(w);
}
function multiple(w, h1, h2, pc) {
  const op = h1 >> 7 & 3, L = h1 >> 4 & 1, W = h1 >> 5 & 1, n = h1 & 15;
  if (op === 1) return o.ldm(!!L, n, h2, 1, 0, W);
  if (op === 2) return o.ldm(!!L, n, h2, 0, 1, W);
  return bad(w);
}
function dual(w, h1, h2, pc) {
  const n = h1 & 15, t = h2 >> 12, d = h2 >> 8 & 15, m = h2 & 15, P = h1 >> 8 & 1, U = h1 >> 7 & 1, W = h1 >> 5 & 1, L = h1 >> 4 & 1, imm = h2 & 255;
  if (P || W) return o.ldst(!!L, 8, false, t, n, { imm: imm * 4 }, P, U, P && W, d);
  const op = h1 >> 7 & 3, op3 = h2 >> 4 & 15;
  if (op === 0) return L ? o.ldrex(4, t, n, imm * 4) : o.strex(4, d, t, n, imm * 4);
  if (op === 1) {
    if (L && op3 < 2) return o.tbb(n, m, op3);
    if (op3 === 4) return L ? o.ldrex(1, t, n, 0) : o.strex(1, m, t, n, 0);
    if (op3 === 5) return L ? o.ldrex(2, t, n, 0) : o.strex(2, m, t, n, 0);
    if (op3 === 7) return L ? o.ldrex(8, t, n, 0, d) : o.strex(8, m, t, n, 0, d);
  }
  return bad(w);
}
function branches(w, h1, h2, pc) {
  const S = h1 >> 10 & 1, J1 = h2 >> 13 & 1, J2 = h2 >> 11 & 1;
  if (h2 & 0x5000) { // B.W, BL, BLX
    const I1 = 1 ^ J1 ^ S, I2 = 1 ^ J2 ^ S, imm = sext(S << 24 | I1 << 23 | I2 << 22 | (h1 & 0x3ff) << 12 | (h2 & 0x7ff) << 1, 25);
    if (!(h2 & 0x4000)) return o.b((pc + 4 + imm | 1) >>> 0);
    if (h2 & 0x1000) return o.call((pc + 4 + imm | 1) >>> 0, pc + 4 | 1);
    return o.call(((pc + 4 & ~3) + imm & ~3) >>> 0, pc + 4 | 1);
  }
  const cc = h1 >> 6 & 15;
  if (cc < 14) { const imm = sext(S << 20 | J2 << 19 | J1 << 18 | (h1 & 63) << 12 | (h2 & 0x7ff) << 1, 21); const i = o.b((pc + 4 + imm | 1) >>> 0); i.cond = cc; return i; }
  if ((h1 & 0xffe0) === 0xf380) return h2 & 0xc00 ? o.msr(h1 & 15, 0, h2 >> 8 & 12) : o.nop();
  if ((h1 & 0xffe0) === 0xf3e0) return o.mrs(h2 >> 8 & 15);
  if (h1 === 0xf3bf) return (h2 & 0xf0) === 0x20 ? o.clrex() : o.nop(); // CLREX, DSB, DMB, ISB
  if (h1 === 0xf3af) return o.nop();
  return o.udf(pc);
}
function loadStore(w, h1, h2, pc) {
  const n = h1 & 15, t = h2 >> 12, size = 1 << (h1 >> 5 & 3), load = !!(h1 & 0x10), signed = !!(h1 & 0x100), U12 = h1 >> 7 & 1;
  if (size === 8 || signed && (!load || size === 4)) return bad(w);
  if (load && t === 15 && size !== 4) return o.nop(); // PLD, PLI
  if (n === 15) { if (!load) return bad(w); return o.ldst(true, size, signed, t, 15, { imm: h2 & 0xfff }, 1, U12, 0); }
  if (U12) return o.ldst(load, size, signed, t, n, { imm: h2 & 0xfff }, 1, 1, 0);
  if (h2 & 0x800) { const P = h2 >> 10 & 1, U = h2 >> 9 & 1, W = h2 >> 8 & 1; if (!P && !W) return bad(w); return o.ldst(load, size, signed, t, n, { imm: h2 & 255 }, P, U, P && W); }
  if (h2 & 0xfc0) return bad(w);
  return o.ldst(load, size, signed, t, n, { m: h2 & 15, type: 0, amt: h2 >> 4 & 3 }, 1, 1, 0);
}
function register(w, h1, h2) { // shifts, extensions, parallel arithmetic, miscellaneous
  const n = h1 & 15, d = h2 >> 8 & 15, m = h2 & 15, op1 = h1 >> 4 & 15, op2 = h2 >> 4 & 15;
  if (h2 >> 12 !== 15) return bad(w);
  if (op1 < 8 && !op2) return o.dp('mov', h1 >> 4 & 1, d, 0, { m: n, type: op1 >> 1, s: m });
  if (op1 < 6 && op2 & 8) {
    const kind = op1 >> 1, signed = !(op1 & 1), rot = (op2 & 3) * 8, a = n === 15 ? -1 : n;
    return o.extend(d, a, m, rot, kind === 0 ? 16 : kind === 1 ? 32 : 8, signed);
  }
  if (op1 >= 8 && !(op2 & 8)) {
    const kind = [4, 0, 1, -1, 7, 3, 2, -1][op1 & 7], mode = op2 & 3, u = op2 & 4;
    if (kind < 0 || mode === 3) return bad(w);
    return o.parallel(d, n, m, (u ? 4 : 0) | [1, 2, 3][mode], kind);
  }
  if (op1 >= 8 && op1 < 12 && (op2 & 12) === 8) {
    const a = op1 - 8, b = op2 & 3;
    if (a === 0) return o.qadd(d, m, n, b >> 1, b & 1);
    if (a === 1) return b === 0 ? o.rev(d, m, 0) : b === 1 ? o.rev(d, m, 1) : b === 2 ? o.rbit(d, m) : o.rev(d, m, 2);
    if (a === 2 && b === 0) return o.sel(d, n, m);
    if (a === 3 && b === 0) return o.clz(d, m);
  }
  return bad(w);
}
