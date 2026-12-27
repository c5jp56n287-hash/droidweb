// AArch64 to WebAssembly translator. Guest registers live in a context block inside the linear memory;
// each translated region keeps them in wasm locals and writes them back when it leaves.
import { Code, moduleBytes, I32, I64, F32, F64, V128 } from './wasm.js';

// context block layout
export const CTX = { X: 0, SP: 248, PC: 256, NZCV: 264, BLOCK: 268, BUDGET: 272, SVC: 276, TPIDR: 280, FPCR: 288, FPSR: 292, EXCL: 296, V: 304, SIZE: 816 };
const SP = 32, V = 33, FN = 65, FZ = 66, FC = 67, FV = 68, BI = 69, BUD = 70, NPC = 71, T0 = 72, T1 = 73, L0 = 74, L1 = 75, L2 = 76, Q0 = 77, Q1 = 78, S0 = 79, D0 = 80, EA = 81, T2 = 82, D1 = 83, D2 = 84, D3 = 85;
const LOCALS = [[32, I64], [32, V128], [4, I32], [2, I32], [1, I64], [2, I32], [3, I64], [2, V128], [1, F32], [1, F64], [2, I32], [3, F64]];
const sext = (v, n) => v << (32 - n) >> (32 - n);
const hex = x => (x >>> 0).toString(16);
class Unsupported extends Error { }
const M64 = (1n << 64n) - 1n;
function bitmask(N, imms, immr) {
  const len = 31 - Math.clz32(N << 6 | (~imms & 63)); if (len < 1) throw new Unsupported('bitmask');
  const es = 1 << len, S = imms & es - 1, R = immr & es - 1, mask = (1n << BigInt(es)) - 1n; let w = (1n << BigInt(S + 1)) - 1n;
  w = (w >> BigInt(R) | w << BigInt(es - R)) & mask; for (let s = es; s < 64; s *= 2) w |= w << BigInt(s); return w & M64;
}

class Region {
  constructor(u32, lo, hi) { this.u32 = u32; this.lo = lo; this.hi = hi; this.c = new Code(); this.used = new Set(); this.written = new Set(); this.depth = 0; }
  // ---- registers ----
  use(i, w) { this.used.add(i); if (w) this.written.add(i); return i; }
  X(n, sf = 1) { const c = this.c; if (n === 31) { sf ? c.i64(0) : c.i32(0); return c; } c.get(this.use(n + 1)); if (!sf) c.op(0xa7); return c; }
  XS(n, sf = 1) { if (n !== 31) return this.X(n, sf); this.c.get(this.use(SP)); if (!sf) this.c.op(0xa7); return this.c; }
  setX(n, sf = 1) { const c = this.c; if (n === 31) return c.op(0x1a); if (!sf) c.op(0xad); return c.set(this.use(n + 1, true)); }
  setXS(n, sf = 1) { if (n !== 31) return this.setX(n, sf); if (!sf) this.c.op(0xad); return this.c.set(this.use(SP, true)); }
  Q(n) { return this.c.get(this.use(V + n)); }
  setQ(n) { return this.c.set(this.use(V + n, true)); }
  F(n, d) { this.Q(n); return this.c.lane(d ? 33 : 31, 0); }
  setF(d, dbl) { const c = this.c; c.set(dbl ? D0 : S0).vconst(0n, 0n).get(dbl ? D0 : S0).lane(dbl ? 34 : 32, 0); return this.setQ(d); }
  // choose the 32 or 64 bit opcode
  A(sf, a, b) { return this.c.op(sf ? b : a); }
  K(sf, v) { return sf ? this.c.i64(v) : this.c.i32(Number(BigInt.asIntN(32, BigInt(v)))); }
  flag(i) { return this.c.get(this.use(i)); }
  setFlag(i) { return this.c.set(this.use(i, true)); }
  cond(cc) {
    const c = this.c; switch (cc >> 1) {
      case 0: this.flag(FZ); break; case 1: this.flag(FC); break; case 2: this.flag(FN); break; case 3: this.flag(FV); break;
      case 4: this.flag(FC); this.flag(FZ).op(0x45, 0x71); break;
      case 5: this.flag(FN); this.flag(FV).op(0x46); break;
      case 6: this.flag(FN); this.flag(FV).op(0x46); this.flag(FZ).op(0x45, 0x71); break;
      default: return c.i32(1);
    }
    if (cc & 1) c.op(0x45); return c;
  }
  // flags of a (+|-) b, operands already in locals a,b and result in r
  addFlags(sf, a, b, r, sub) {
    const c = this.c, z = () => sf ? c.i64(0) : c.i32(0);
    c.get(r); z(); this.A(sf, 0x48, 0x53); this.setFlag(FN);
    c.get(r); this.A(sf, 0x45, 0x50); this.setFlag(FZ);
    if (sub) { c.get(a).get(b); this.A(sf, 0x4f, 0x5a); this.setFlag(FC); c.get(a).get(b); this.A(sf, 0x73, 0x85); c.get(a).get(r); this.A(sf, 0x73, 0x85); }
    else { c.get(r).get(a); this.A(sf, 0x49, 0x54); this.setFlag(FC); c.get(a).get(r); this.A(sf, 0x73, 0x85); c.get(b).get(r); this.A(sf, 0x73, 0x85); }
    this.A(sf, 0x71, 0x83); z(); this.A(sf, 0x48, 0x53); this.setFlag(FV);
  }
  // value of a on stack + b on stack -> stack, optionally setting flags
  addsub(sf, sub, setf) {
    const c = this.c; if (!setf) { this.A(sf, sub ? 0x6b : 0x6a, sub ? 0x7d : 0x7c); return; }
    const a = sf ? L0 : T0, b = sf ? L1 : T1, r = sf ? L2 : T2; c.set(b).set(a).get(a).get(b); this.A(sf, sub ? 0x6b : 0x6a, sub ? 0x7d : 0x7c); c.set(r); this.addFlags(sf, a, b, r, sub); c.get(r);
  }
  logicFlags(sf) { const c = this.c, r = sf ? L2 : T2; c.tee(r); sf ? c.i64(0) : c.i32(0); this.A(sf, 0x48, 0x53); this.setFlag(FN); c.get(r); this.A(sf, 0x45, 0x50); this.setFlag(FZ); c.i32(0); this.setFlag(FC); c.i32(0); this.setFlag(FV); c.get(r); }
  setNZCV(v) { const c = this.c; for (const [f, b] of [[FN, 8], [FZ, 4], [FC, 2], [FV, 1]]) { c.i32(v & b ? 1 : 0); this.setFlag(f); } }
  shift(sf, type, amt) { if (!amt) return; this.K(sf, amt); this.A(sf, [0x74, 0x76, 0x75, 0x78][type], [0x86, 0x88, 0x87, 0x8a][type]); }
  extend(m, option, sf, sh) { // register m extended to sf width and shifted
    const c = this.c; this.X(m, 1);
    switch (option) { case 0: c.i64(0xff).op(0x83); break; case 1: c.i64(0xffff).op(0x83); break; case 2: c.i64(0xffffffff).op(0x83); break; case 4: c.op(0xc2); break; case 5: c.op(0xc3); break; case 6: c.op(0xc4); break; }
    if (sh) c.i64(sh).op(0x86); if (!sf) c.op(0xa7);
  }
  // ---- memory: an i32 address is on the stack ----
  addr(n, off) { this.XS(n, 1).op(0xa7); if (off) this.c.i32(off).op(0x6a); this.c.set(EA); }
  // load `size` bytes from EA+off into register t
  ld(size, t, off, fp, signed, sf) {
    const c = this.c; c.get(EA);
    if (fp) { if (size === 16) c.vmem(0, off); else if (size === 8) c.vmem(93, off); else if (size === 4) c.vmem(92, off); else { c.op(0x1a).vconst(0n, 0n).get(EA); c.load(size === 1 ? 0x2d : 0x2f, off).lane(size === 1 ? 23 : 26, 0); } this.setQ(t); return; }
    if (size === 8) c.load(0x29, off); else if (!signed) c.load(size === 4 ? 0x35 : size === 2 ? 0x33 : 0x31, off); else if (sf) c.load(size === 4 ? 0x34 : size === 2 ? 0x32 : 0x30, off); else { c.load(size === 2 ? 0x2e : 0x2c, off).op(0xad); }
    this.setX(t, 1);
  }
  st(size, t, off, fp) {
    const c = this.c; c.get(EA);
    if (fp) { this.Q(t); if (size === 16) c.vmem(11, off); else if (size === 8) c.lane(29, 0).store(0x37, off); else if (size === 4) c.lane(27, 0).store(0x36, off); else if (size === 2) c.lane(25, 0).store(0x3b, off); else c.lane(22, 0).store(0x3a, off); return; }
    this.X(t, 1); c.store(size === 8 ? 0x37 : size === 4 ? 0x3e : size === 2 ? 0x3d : 0x3c, off);
  }
}
export { Unsupported };

// ---- region discovery and control flow ----
const isEnd = w => (w & 0xfc000000) >>> 0 === 0x14000000 || (w & 0xfe1ffc1f) >>> 0 === 0xd61f0000 && (w >>> 21 & 15) !== 1 || (w & 0xffe0001f) >>> 0 === 0xd4200000 || w === 0;
function branchTarget(w, pc) {
  if ((w & 0xfc000000) >>> 0 === 0x14000000) return pc + sext(w & 0x3ffffff, 26) * 4;
  if ((w & 0xff000010) >>> 0 === 0x54000000 || (w & 0x7e000000) >>> 0 === 0x34000000) return pc + sext(w >>> 5 & 0x7ffff, 19) * 4;
  if ((w & 0x7e000000) >>> 0 === 0x36000000) return pc + sext(w >>> 5 & 0x3fff, 14) * 4;
  return -1;
}
const isCall = w => (w & 0xfc000000) >>> 0 === 0x94000000 || (w & 0xfffffc1f) >>> 0 === 0xd63f0000 || (w & 0xffe0001f) >>> 0 === 0xd4000001;

export function translate(u32, pc0, lo, hi, limit = 1500) {
  const insn = new Set(), leaders = new Set([pc0]), work = [pc0]; let count = 0;
  const inside = a => a >= lo && a < hi;
  while (work.length) {
    let pc = work.pop();
    while (inside(pc) && !insn.has(pc) && count < limit) {
      const w = u32[pc >>> 2]; insn.add(pc); count++; const t = branchTarget(w, pc);
      if (t >= 0 && inside(t)) { leaders.add(t); work.push(t); }
      if (isEnd(w)) break;
      if (t >= 0 || isCall(w)) leaders.add(pc + 4);
      pc += 4;
    }
  }
  const starts = [...leaders].filter(a => insn.has(a)).sort((a, b) => a - b), index = new Map(starts.map((a, i) => [a, i])), N = starts.length;
  const R = new Region(u32, lo, hi), c = R.c; R.index = index;
  const exitAt = (i, extra) => N - i + extra, loopAt = (i, extra) => N - 1 - i + extra;
  c.op(0x02, 0x40, 0x03, 0x40); for (let i = 0; i < N; i++) c.op(0x02, 0x40);
  c.get(BI).op(0x0e).u(N - 1); for (let i = 0; i < N - 1; i++) c.u(i); c.u(N - 1);
  for (let i = 0; i < N; i++) {
    c.op(0x0b);
    // goto a guest address; `extra` counts additional blocks opened around the jump
    R.jump = (target, extra = 0) => {
      const j = index.get(target);
      if (j === undefined) { c.i64(target).set(NPC).op(0x0c).u(exitAt(i, extra)); return; }
      if (j > i) { c.op(0x0c).u(j - i - 1 + extra); return; }
      c.get(BUD).i32(1).op(0x6b).tee(BUD).i32(0).op(0x48, 0x04, 0x40).i64(target).set(NPC).op(0x0c).u(exitAt(i, extra + 1)).op(0x0b);
      c.i32(j).set(BI).op(0x0c).u(loopAt(i, extra));
    };
    R.exit = (extra = 0) => c.set(NPC).op(0x0c).u(exitAt(i, extra)); // i64 target on the stack
    let pc = starts[i], done = false;
    for (;;) {
      const w = u32[pc >>> 2];
      try { done = one(R, w, pc); } catch (e) { if (!(e instanceof Unsupported)) throw e; R.trap(pc); done = true; }
      pc += 4; if (done) break;
      if (!insn.has(pc)) { R.jump(pc); break; }
      if (index.has(pc)) { if (index.get(pc) !== i + 1) R.jump(pc); break; }
    }
  }
  c.op(0x0b, 0x0b);
  // prologue and epilogue
  const p = new Code(), load = (l, off) => { p.get(0); if (l >= V && l < V + 32) p.vmem(0, off); else p.load(0x29, off); p.set(l); };
  const off = l => l < 32 ? CTX.X + (l - 1) * 8 : l === SP ? CTX.SP : CTX.V + (l - V) * 16;
  for (const l of R.used) if (l < FN) load(l, off(l));
  if ([FN, FZ, FC, FV].some(f => R.used.has(f))) for (const [f, sh] of [[FN, 31], [FZ, 30], [FC, 29], [FV, 28]]) p.get(0).load(0x28, CTX.NZCV).i32(sh).op(0x76).i32(1).op(0x71).set(f);
  p.get(0).load(0x28, CTX.BLOCK).set(BI).get(0).load(0x28, CTX.BUDGET).set(BUD);
  for (const l of R.written) if (l < FN) { c.get(0).get(l); if (l >= V && l < V + 32) c.vmem(11, off(l)); else c.store(0x37, off(l)); }
  if ([FN, FZ, FC, FV].some(f => R.written.has(f))) c.get(0).get(FN).i32(31).op(0x74).get(FZ).i32(30).op(0x74, 0x72).get(FC).i32(29).op(0x74, 0x72).get(FV).i32(28).op(0x74, 0x72).store(0x36, CTX.NZCV);
  c.get(0).get(NPC).store(0x37, CTX.PC).get(0).get(BUD).store(0x36, CTX.BUDGET);
  const body = p.b.concat(c.b);
  return { bytes: moduleBytes([I32], [], LOCALS, body), entries: starts, count };
}
export const HOST = { TRAP: 0xfff00000, SVC: 0xfff00010 };
Region.prototype.trap = function (pc) { this.c.get(0).i32(pc).store(0x36, CTX.SVC).i64(HOST.TRAP); this.exit(); };

// ---- dispatcher: looks up the region for the current pc and calls it ----
export function dispatcherBytes(lo, size, shadow) {
  const c = new Code();
  c.op(0x03, 0x40);
  c.get(0).load(0x29, CTX.PC).tee(3).i64(lo).op(0x7d).i64(size).op(0x5a, 0x04, 0x40).i32(1).op(0x0f, 0x0b);
  c.get(3).op(0xa7).i32(shadow - lo).op(0x6a).load(0x28).tee(1).op(0x45, 0x04, 0x40).i32(2).op(0x0f, 0x0b);
  c.get(0).get(0).load(0x28, CTX.BUDGET).i32(1).op(0x6b).tee(2).store(0x36, CTX.BUDGET).get(2).i32(0).op(0x48, 0x04, 0x40).i32(3).op(0x0f, 0x0b);
  c.get(0).get(1).i32(16).op(0x76).store(0x36, CTX.BLOCK);
  c.get(0).get(1).i32(0xffff).op(0x71).op(0x11, 1, 0);
  c.op(0x0c, 0, 0x0b, 0x00);
  return moduleBytes([I32], [I32], [[2, I32], [1, I64]], c.b);
}

// ---- one instruction; returns true when it ended the block ----
function one(R, w, pc) {
  const c = R.c, d = w & 31, n = w >>> 5 & 31, m = w >>> 16 & 31, sf = w >>> 31, op0 = w >>> 25 & 15;
  const un = () => { throw new Unsupported(hex(w)); };
  if ((op0 & 14) === 8) return dpImm(R, w, pc, d, n, m, sf, un);
  if ((op0 & 14) === 10) return branch(R, w, pc, d, n, m, sf, un);
  if ((op0 & 5) === 4) { loadStore(R, w, pc, d, n, m, un); return false; }
  if ((op0 & 7) === 5) { dpReg(R, w, d, n, m, sf, un); return false; }
  if ((op0 & 7) === 7) { simdfp(R, w, d, n, m, sf, un); return false; }
  return un();
}

function dpImm(R, w, pc, d, n, m, sf, un) {
  const c = R.c, k = w >>> 23 & 7;
  if (k < 2) { let imm = sext(w >>> 5 & 0x7ffff, 19) * 4 + (w >>> 29 & 3); const v = sf ? Math.floor(pc / 4096) * 4096 + imm * 4096 : pc + imm; c.i64(v); R.setX(d); return false; }
  if (k === 2) { const sub = w >>> 30 & 1, setf = w >>> 29 & 1; let imm = w >>> 10 & 0xfff; if (w & 0x400000) imm *= 4096; R.XS(n, sf); R.K(sf, imm); R.addsub(sf, sub, setf); setf ? R.setX(d, sf) : R.setXS(d, sf); return false; }
  if (k === 4) { const opc = w >>> 29 & 3, v = bitmask(w >>> 22 & 1, w >>> 10 & 63, w >>> 16 & 63); R.X(n, sf); R.K(sf, v); R.A(sf, [0x71, 0x72, 0x73, 0x71][opc], [0x83, 0x84, 0x85, 0x83][opc]); if (opc === 3) { R.logicFlags(sf); R.setX(d, sf); } else R.setXS(d, sf); return false; }
  if (k === 5) {
    const opc = w >>> 29 & 3, sh = BigInt((w >>> 21 & 3) * 16), imm = BigInt(w >>> 5 & 0xffff) << sh;
    if (opc === 0) { c.i64(sf ? ~imm : ~imm & 0xffffffffn); R.setX(d); } else if (opc === 2) { c.i64(imm); R.setX(d); }
    else if (opc === 3) { R.X(d).i64(~(0xffffn << sh)).op(0x83).i64(imm).op(0x84); if (!sf) c.i64(0xffffffff).op(0x83); R.setX(d); } else un();
    return false;
  }
  const immr = w >>> 16 & 63, imms = w >>> 10 & 63, size = sf ? 64 : 32;
  if (k === 6) {
    const opc = w >>> 29 & 3; let width, src, dst; if (imms >= immr) { width = imms - immr + 1; src = immr; dst = 0; } else { width = imms + 1; src = 0; dst = size - immr; }
    const mask = (1n << BigInt(width)) - 1n;
    if (opc === 0) { R.X(n, sf); if (size - src - width) { R.K(sf, size - src - width); R.A(sf, 0x74, 0x86); } if (size - width) { R.K(sf, size - width); R.A(sf, 0x75, 0x87); } R.shift(sf, 0, dst); }
    else { R.X(n, sf); R.shift(sf, 1, src); if (width < size) { R.K(sf, mask); R.A(sf, 0x71, 0x83); } R.shift(sf, 0, dst); if (opc === 1) { R.X(d, sf); R.K(sf, ~(mask << BigInt(dst))); R.A(sf, 0x71, 0x83); R.A(sf, 0x72, 0x84); } }
    R.setX(d, sf); return false;
  }
  if (k === 7) { if (!imms) { R.X(m, sf); } else { R.X(n, sf); R.K(sf, size - imms); R.A(sf, 0x74, 0x86); R.X(m, sf); R.K(sf, imms); R.A(sf, 0x76, 0x88); R.A(sf, 0x72, 0x84); } R.setX(d, sf); return false; }
  return un();
}

function branch(R, w, pc, d, n, m, sf, un) {
  const c = R.c, t = branchTarget(w, pc);
  if ((w & 0x7c000000) >>> 0 === 0x14000000) { // B, BL
    if (w >>> 31) { c.i64(pc + 4); R.setX(30); c.i64(pc + sext(w & 0x3ffffff, 26) * 4); R.exit(); } else R.jump(t); return true;
  }
  if ((w & 0xff000010) >>> 0 === 0x54000000) { if ((w & 14) === 14) { R.jump(t); return true; } R.cond(w & 15); c.op(0x04, 0x40); R.jump(t, 1); c.op(0x0b); return false; }
  if ((w & 0x7e000000) >>> 0 === 0x34000000) { R.X(d, sf); R.A(sf, 0x45, 0x50); if (w & 0x1000000) c.op(0x45); c.op(0x04, 0x40); R.jump(t, 1); c.op(0x0b); return false; }
  if ((w & 0x7e000000) >>> 0 === 0x36000000) { const bit = sf << 5 | w >>> 19 & 31; R.X(d, 1).i64(1n << BigInt(bit)).op(0x83, 0x50); if (!(w & 0x1000000)) { c.op(0x04, 0x40); } else { c.op(0x45, 0x04, 0x40); } R.jump(t, 1); c.op(0x0b); return false; }
  if ((w & 0xfe000000) >>> 0 === 0xd6000000) { // BR, BLR, RET (pointer authentication variants behave the same)
    const opc = w >>> 21 & 15; if (opc > 2) un(); R.X(n); c.set(L0); if (opc === 1) { c.i64(pc + 4); R.setX(30); } c.get(L0); R.exit(); return true;
  }
  if ((w & 0xffe0001f) >>> 0 === 0xd4000001) { c.get(0).i32(pc + 4).store(0x36, CTX.SVC).i64(HOST.SVC); R.exit(); return true; }
  if ((w & 0xffc00000) >>> 0 === 0xd5000000) {
    const L = w >>> 21 & 1, reg = w >>> 5 & 0x7fff; // op0:op1:CRn:CRm:op2
    if ((w & 0xfffff01f) >>> 0 === 0xd503201f || (w & 0xfffff01f) >>> 0 === 0xd503301f) { if ((w & 0xfffff0ff) >>> 0 === 0xd503305f) c.get(0).i32(0).store(0x36, CTX.EXCL); return false; }
    if ((w & 0xffffffe0) >>> 0 === 0xd50b7420) { R.X(d).op(0xa7).i32(-64).op(0x71).i32(0).i32(64).op(0xfc, 0x0b, 0); return false; } // DC ZVA
    if ((w & 0xfff80000) >>> 0 === 0xd5080000) return false; // cache maintenance
    const ctx = { 0x5e82: CTX.TPIDR, 0x5a20: CTX.FPCR, 0x5a21: CTX.FPSR }[reg];
    if (ctx !== undefined) { if (L) { c.get(0).load(0x35, ctx); if (ctx === CTX.TPIDR) c.op(0x1a).get(0).load(0x29, ctx); R.setX(d); } else { c.get(0); R.X(d); if (ctx === CTX.TPIDR) c.store(0x37, ctx); else c.store(0x3e, ctx); } return false; }
    if (reg === 0x5a10) { if (L) { R.flag(FN).i32(31).op(0x74); R.flag(FZ).i32(30).op(0x74, 0x72); R.flag(FC).i32(29).op(0x74, 0x72); R.flag(FV).i32(28).op(0x74, 0x72, 0xad); R.setX(d); } else for (const [f, sh] of [[FN, 31], [FZ, 30], [FC, 29], [FV, 28]]) { R.X(d, 0).i32(sh).op(0x76).i32(1).op(0x71); R.setFlag(f); } return false; }
    if (L) { const v = { 0x5f02: null, 0x5f00: 1000000000, 0x5807: 0x10, 0x5801: 0x80038003, 0x4000: 0x410fd034, 0x4030: 0 }[reg]; if (v === undefined) un(); if (v === null) { c.get(0).load(0x35, CTX.BUDGET).op(0x1a).i64(BigInt(Date.now()) * 1000000n); } else c.i64(v); R.setX(d); return false; }
    return un();
  }
  if ((w & 0xffe0001f) >>> 0 === 0xd4200000 || w === 0) { R.trap(pc); return true; }
  return un();
}

function loadStore(R, w, pc, d, n, m, un) {
  const c = R.c, size = w >>> 30, fp = w >>> 26 & 1, t2 = w >>> 10 & 31;
  if ((w & 0x3f000000) >>> 0 === 0x08000000) { // exclusive, acquire/release, compare and swap
    const o2 = w >>> 23 & 1, L = w >>> 22 & 1, o1 = w >>> 21 & 1, bytes = 1 << size;
    R.addr(n, 0);
    if (o2 && o1) { const x = (s) => R.ld(bytes, s, 0, 0, 0, 0); c.get(EA).load(bytes === 8 ? 0x29 : bytes === 4 ? 0x35 : bytes === 2 ? 0x33 : 0x31).set(L0); R.X(m); if (bytes < 8) c.i64((1n << BigInt(bytes * 8)) - 1n).op(0x83); c.get(L0).op(0x51, 0x04, 0x40); R.st(bytes, d, 0, 0); c.op(0x0b).get(L0); R.setX(m); return; }
    if (o1) { if (size < 2) { // CASP
        const b = size ? 8 : 4; c.get(EA).load(b === 8 ? 0x29 : 0x35).set(L0).get(EA).load(b === 8 ? 0x29 : 0x35, b).set(L1); R.X(m, b === 8); if (b === 4) c.op(0xad); c.get(L0).op(0x51); R.X(m + 1, b === 8); if (b === 4) c.op(0xad); c.get(L1).op(0x51, 0x71, 0x04, 0x40); R.st(b, d, 0, 0); R.st(b, d + 1, b, 0); c.op(0x0b).get(L0); R.setX(m); c.get(L1); R.setX(m + 1); return; }
      const b = 1 << size; if (L) { R.ld(b, d, 0, 0); R.ld(b, t2, b, 0); c.get(0).get(EA).store(0x36, CTX.EXCL); } else { c.get(0).load(0x28, CTX.EXCL).get(EA).op(0x46, 0x04, 0x40); R.st(b, d, 0, 0); R.st(b, t2, b, 0); c.i64(0); R.setX(m); c.op(0x05).i64(1); R.setX(m); c.op(0x0b); } return; }
    if (o2) { L ? R.ld(bytes, d, 0, 0) : R.st(bytes, d, 0, 0); return; }
    if (L) { R.ld(bytes, d, 0, 0); c.get(0).get(EA).store(0x36, CTX.EXCL); }
    else { c.get(0).load(0x28, CTX.EXCL).get(EA).op(0x46, 0x04, 0x40); R.st(bytes, d, 0, 0); c.i64(0); R.setX(m); c.op(0x05).i64(1); R.setX(m); c.op(0x0b); c.get(0).i32(0).store(0x36, CTX.EXCL); }
    return;
  }
  if ((w & 0x3b000000) >>> 0 === 0x18000000) { const a = pc + sext(w >>> 5 & 0x7ffff, 19) * 4; c.i32(a).set(EA); if (fp) R.ld(4 << size, d, 0, 1); else if (size === 3) return; else R.ld(size === 1 ? 8 : 4, d, 0, 0, size === 2, 1); return; }
  if ((w & 0x3a000000) >>> 0 === 0x28000000) { // pairs
    const L = w >>> 22 & 1, mode = w >>> 23 & 3, bytes = fp ? 4 << size : size === 2 ? 8 : 4, off = sext(w >>> 15 & 127, 7) * bytes, signed = !fp && size === 1;
    R.addr(n, mode === 1 ? 0 : off);
    if (L) { if (!fp && d !== 31 && t2 !== 31 || fp) { R.ld(bytes, d, 0, fp, signed, 1); R.ld(bytes, t2, bytes, fp, signed, 1); } else { R.ld(bytes, d, 0, fp, signed, 1); R.ld(bytes, t2, bytes, fp, signed, 1); } }
    else { R.st(bytes, d, 0, fp); R.st(bytes, t2, bytes, fp); }
    if (mode & 1) { c.get(EA); if (mode === 1) c.i32(off).op(0x6a); c.op(0xad); R.setXS(n); }
    return;
  }
  if ((w & 0x3a000000) >>> 0 === 0x38000000) {
    const opc = w >>> 22 & 3; let scale = size; if (fp && opc & 2) scale = 4; const bytes = 1 << scale;
    let wb = 0, post = 0;
    if (w & 0x01000000) R.addr(n, (w >>> 10 & 0xfff) * bytes);
    else if (!(w & 0x200000)) { const imm = sext(w >>> 12 & 511, 9), mode = w >>> 10 & 3; if (mode === 1) { R.addr(n, 0); wb = 1; post = imm; } else { R.addr(n, imm); if (mode === 3) wb = 1; } }
    else if ((w >>> 10 & 3) === 2) { const option = w >>> 13 & 7, sh = w >>> 12 & 1 ? scale : 0; R.XS(n); R.extend(m, option, 1, sh); c.op(0x7c, 0xa7).set(EA); }
    else if ((w >>> 10 & 3) === 0 && !fp) return atomic(R, w, d, n, m, size, un);
    else return un();
    const load = fp ? opc & 1 : opc !== 0;
    if (!fp && size === 3 && opc === 2) return; // prefetch
    if (load) R.ld(bytes, d, 0, fp, !fp && opc >= 2, opc === 2); else R.st(bytes, d, 0, fp);
    if (wb) { c.get(EA); if (post) c.i32(post).op(0x6a); c.op(0xad); R.setXS(n); }
    return;
  }
  if ((w & 0xbf000000) >>> 0 === 0x0c000000) return structMulti(R, w, d, n, m, un);
  if ((w & 0xbf000000) >>> 0 === 0x0d000000) return structSingle(R, w, d, n, m, un);
  return un();
}
function atomic(R, w, d, n, m, size, un) {
  const c = R.c, bytes = 1 << size, o3 = w >>> 15 & 1, opc = w >>> 12 & 7, sh = 64 - bytes * 8;
  if (o3 && opc === 4) { R.addr(n, 0); R.ld(bytes, d, 0, 0); return; } // LDAPR
  R.addr(n, 0); c.get(EA).load(bytes === 8 ? 0x29 : bytes === 4 ? 0x35 : bytes === 2 ? 0x33 : 0x31).set(L0); R.X(m); c.set(L1); c.get(EA);
  if (o3) { if (opc) un(); c.get(L1); }
  else if (opc === 0) c.get(L0).get(L1).op(0x7c);
  else if (opc === 1) c.get(L0).get(L1).i64(-1).op(0x85, 0x83);
  else if (opc === 2) c.get(L0).get(L1).op(0x85);
  else if (opc === 3) c.get(L0).get(L1).op(0x84);
  else { const signed = opc < 6, max = !(opc & 1); c.get(L0).get(L1); for (const l of [L0, L1]) { c.get(l); if (sh) { c.i64(sh).op(0x86); if (signed) c.i64(sh).op(0x87); else c.i64(sh).op(0x88); } } c.op(signed ? max ? 0x55 : 0x53 : max ? 0x56 : 0x54, 0x1b); }
  c.store(bytes === 8 ? 0x37 : bytes === 4 ? 0x3e : bytes === 2 ? 0x3d : 0x3c); c.get(L0); R.setX(d);
}
function structMulti(R, w, d, n, m, un) {
  const c = R.c, Q = w >>> 30 & 1, L = w >>> 22 & 1, post = w >>> 23 & 1, opcode = w >>> 12 & 15, size = w >>> 10 & 3, es = 1 << size, rb = Q ? 16 : 8, lanes = rb / es;
  const [rpt, sel] = { 7: [1, 1], 10: [2, 1], 6: [3, 1], 2: [4, 1], 8: [1, 2], 4: [1, 3], 0: [1, 4] }[opcode] || un();
  R.addr(n, 0);
  if (sel === 1) for (let r = 0; r < rpt; r++) { const t = d + r & 31; if (L) R.ld(rb, t, r * rb, 1); else R.st(rb, t, r * rb, 1); }
  else {
    const ld = [0x2d, 0x2f, 0x28, 0x29][size], st = [0x3a, 0x3b, 0x36, 0x37][size], rl = [23, 26, 28, 30][size], xl = [22, 25, 27, 29][size];
    if (L) for (let r = 0; r < sel; r++) { c.vconst(0n, 0n); R.setQ(d + r & 31); }
    for (let i = 0; i < lanes; i++) for (let r = 0; r < sel; r++) {
      const t = d + r & 31, off = (i * sel + r) * es;
      if (L) { R.Q(t); c.get(EA).load(ld, off).lane(rl, i); R.setQ(t); } else { c.get(EA); R.Q(t); c.lane(xl, i).store(st, off); }
    }
  }
  if (post) { c.get(EA); if (m === 31) c.i32(rpt * sel * rb); else R.X(m, 0); c.op(0x6a, 0xad); R.setXS(n); }
}
function structSingle(R, w, d, n, m, un) {
  const c = R.c, Q = w >>> 30 & 1, L = w >>> 22 & 1, post = w >>> 23 & 1, Rb = w >>> 21 & 1, opcode = w >>> 13 & 7, S = w >>> 12 & 1, size = w >>> 10 & 3;
  const sel = ((opcode & 1) << 1 | Rb) + 1; let scale = opcode >> 1, index, rep = false;
  if (scale === 3) { rep = true; scale = size; } else if (scale === 0) index = Q << 3 | S << 2 | size; else if (scale === 1) index = Q << 2 | S << 1 | size >> 1; else if (size & 1) { scale = 3; index = Q; } else index = Q << 1 | S;
  const es = 1 << scale; R.addr(n, 0);
  for (let r = 0; r < sel; r++) {
    const t = d + r & 31;
    if (rep) { c.get(EA).load([0x2d, 0x2f, 0x28, 0x29][scale], r * es).v([15, 16, 17, 18][scale]); if (!Q) c.i64(0).lane(30, 1); R.setQ(t); }
    else if (L) { R.Q(t); c.get(EA).load([0x2d, 0x2f, 0x28, 0x29][scale], r * es).lane([23, 26, 28, 30][scale], index); R.setQ(t); }
    else { c.get(EA); R.Q(t); c.lane([22, 25, 27, 29][scale], index).store([0x3a, 0x3b, 0x36, 0x37][scale], r * es); }
  }
  if (post) { c.get(EA); if (m === 31) c.i32(sel * es); else R.X(m, 0); c.op(0x6a, 0xad); R.setXS(n); }
}

function dpReg(R, w, d, n, m, sf, un) {
  const c = R.c, imm6 = w >>> 10 & 63;
  if ((w & 0x1f000000) >>> 0 === 0x0a000000) { // logical, shifted register
    const opc = w >>> 29 & 3; R.X(n, sf); R.X(m, sf); R.shift(sf, w >>> 22 & 3, imm6); if (w & 0x200000) { R.K(sf, -1n); R.A(sf, 0x73, 0x85); }
    R.A(sf, [0x71, 0x72, 0x73, 0x71][opc], [0x83, 0x84, 0x85, 0x83][opc]); if (opc === 3) R.logicFlags(sf); R.setX(d, sf); return;
  }
  if ((w & 0x1f000000) >>> 0 === 0x0b000000) {
    const sub = w >>> 30 & 1, setf = w >>> 29 & 1;
    if (w & 0x200000) { R.XS(n, sf); R.extend(m, w >>> 13 & 7, sf, w >>> 10 & 7); R.addsub(sf, sub, setf); setf ? R.setX(d, sf) : R.setXS(d, sf); }
    else { R.X(n, sf); R.X(m, sf); R.shift(sf, w >>> 22 & 3, imm6); R.addsub(sf, sub, setf); R.setX(d, sf); }
    return;
  }
  const g = w >>> 21 & 255;
  if ((w & 0x1f000000) >>> 0 === 0x1b000000) { // three source
    const op31 = w >>> 21 & 7, o0 = w >>> 15 & 1, a = w >>> 10 & 31;
    if (op31 === 0) { R.X(a, sf); R.X(n, sf); R.X(m, sf); R.A(sf, 0x6c, 0x7e); R.A(sf, o0 ? 0x6b : 0x6a, o0 ? 0x7d : 0x7c); R.setX(d, sf); }
    else if (op31 === 1 || op31 === 5) { const ext = op31 === 1 ? 0xac : 0xad; R.X(a); R.X(n, 0).op(ext); R.X(m, 0).op(ext, 0x7e, o0 ? 0x7d : 0x7c); R.setX(d); }
    else { mulh(R, n, m, op31 === 2); R.setX(d); }
    return;
  }
  if (g === 0xd0) { const sub = w >>> 30 & 1, setf = w >>> 29 & 1, a = sf ? L0 : T0, b = sf ? L1 : T1, r = sf ? L2 : T2;
    R.X(n, sf).set(a); R.X(m, sf); if (sub) { R.K(sf, -1n); R.A(sf, 0x73, 0x85); } c.set(b).get(a).get(b); R.A(sf, 0x6a, 0x7c); R.flag(FC); if (sf) c.op(0xad); R.A(sf, 0x6a, 0x7c); c.set(r);
    if (setf) { c.get(r).get(a); R.A(sf, 0x49, 0x54); R.flag(FC).get(r).get(a); R.A(sf, 0x46, 0x51); c.op(0x71, 0x72); c.set(EA);
      c.get(r); sf ? c.i64(0) : c.i32(0); R.A(sf, 0x48, 0x53); R.setFlag(FN); c.get(r); R.A(sf, 0x45, 0x50); R.setFlag(FZ); c.get(a).get(r); R.A(sf, 0x73, 0x85); c.get(b).get(r); R.A(sf, 0x73, 0x85); R.A(sf, 0x71, 0x83); sf ? c.i64(0) : c.i32(0); R.A(sf, 0x48, 0x53); R.setFlag(FV); c.get(EA); R.setFlag(FC); }
    c.get(r); R.setX(d, sf); return; }
  if (g === 0xd2) { const sub = w >>> 30 & 1, a = sf ? L0 : T0, b = sf ? L1 : T1, r = sf ? L2 : T2;
    R.cond(w >>> 12 & 15); c.op(0x04, 0x40); R.X(n, sf).set(a); if (w & 0x800) R.K(sf, m); else R.X(m, sf); c.set(b).get(a).get(b); R.A(sf, sub ? 0x6b : 0x6a, sub ? 0x7d : 0x7c); c.set(r); R.addFlags(sf, a, b, r, sub); c.op(0x05); R.setNZCV(w & 15); c.op(0x0b); return; }
  if (g === 0xd4) { const inv = w >>> 30 & 1, inc = w >>> 10 & 1; R.X(n, sf); R.X(m, sf); if (inv) { R.K(sf, -1n); R.A(sf, 0x73, 0x85); } if (inc) { R.K(sf, 1); R.A(sf, 0x6a, 0x7c); } R.cond(w >>> 12 & 15).op(0x1b); R.setX(d, sf); return; }
  if (g === 0xd6) {
    const opc = w >>> 10 & 63;
    if (w & 0x40000000) { // one source
      if (opc === 4) { R.X(n, sf); R.A(sf, 0x67, 0x79); }
      else if (opc === 5) { R.X(n, sf); R.X(n, sf); R.K(sf, 1); R.A(sf, 0x75, 0x87); R.A(sf, 0x73, 0x85); R.A(sf, 0x67, 0x79); R.K(sf, 1); R.A(sf, 0x6b, 0x7d); }
      else if (opc < 4) {
        const swap = (mask, sh) => { c.set(L0).get(L0).i64(sh).op(0x88).i64(mask).op(0x83).get(L0).i64(mask).op(0x83).i64(sh).op(0x86, 0x84); };
        R.X(n); if (!sf) c.i64(0xffffffff).op(0x83);
        if (opc === 0) { swap(0x5555555555555555n, 1); swap(0x3333333333333333n, 2); swap(0x0f0f0f0f0f0f0f0fn, 4); }
        if (opc === 0 || opc === 1 || opc === 2 || opc === 3) swap(0x00ff00ff00ff00ffn, 8);
        if (opc === 0 || opc === 2 || opc === 3) swap(0x0000ffff0000ffffn, 16);
        if (sf && (opc === 0 || opc === 3)) c.i64(32).op(0x89);
        if (!sf && opc === 0) { /* bytes and halfwords already swapped within 32 bits */ }
        if (!sf) c.op(0xa7);
      } else un();
      R.setX(d, sf); return;
    }
    if (opc === 2 || opc === 3) { const signed = opc === 3, a = sf ? L0 : T0, b = sf ? L1 : T1;
      R.X(n, sf).set(a); R.X(m, sf).set(b); c.get(b); R.A(sf, 0x45, 0x50); c.op(0x04, sf ? I64 : I32); sf ? c.i64(0) : c.i32(0); c.op(0x05);
      if (signed) { c.get(b); R.K(sf, -1n); R.A(sf, 0x46, 0x51); c.op(0x04, sf ? I64 : I32); sf ? c.i64(0) : c.i32(0); c.get(a); R.A(sf, 0x6b, 0x7d); c.op(0x05).get(a).get(b); R.A(sf, 0x6d, 0x7f); c.op(0x0b); }
      else { c.get(a).get(b); R.A(sf, 0x6e, 0x80); }
      c.op(0x0b); R.setX(d, sf); return; }
    if (opc >= 8 && opc < 12) { R.X(n, sf); R.X(m, sf); R.A(sf, [0x74, 0x76, 0x75, 0x78][opc & 3], [0x86, 0x88, 0x87, 0x8a][opc & 3]); R.setX(d, sf); return; }
    if (opc >= 16 && opc < 24) { // CRC32, CRC32C
      const bytes = 1 << (opc & 3), poly = opc & 4 ? 0x82f63b78 : 0xedb88320;
      R.X(n, 0).set(T0); R.X(m, 1).set(L0);
      for (let i = 0; i < bytes; i++) { c.get(T0).get(L0).i64(i * 8).op(0x88, 0xa7).i32(255).op(0x71, 0x73).set(T0); for (let k = 0; k < 8; k++) c.get(T0).i32(1).op(0x76).i32(0).get(T0).i32(1).op(0x71, 0x6b).i32(poly).op(0x71, 0x73).set(T0); }
      c.get(T0); R.setX(d, 0); return; }
  }
  return un();
}
// high 64 bits of a 64x64 bit product
function mulh(R, n, m, signed) {
  const c = R.c, lo = x => { R.X(x).i64(0xffffffff).op(0x83); }, hi = x => { R.X(x).i64(32).op(signed ? 0x87 : 0x88); }, sh = signed ? 0x87 : 0x88;
  lo(n); lo(m); c.op(0x7e).i64(32).op(0x88); hi(n); lo(m); c.op(0x7e, 0x7c).set(L0); // t = ahi*blo + (alo*blo>>32)
  lo(n); hi(m); c.op(0x7e).get(L0).i64(0xffffffff).op(0x83, 0x7c).set(L1);
  hi(n); hi(m); c.op(0x7e).get(L0).i64(32).op(sh, 0x7c).get(L1).i64(32).op(sh, 0x7c);
}

// ---- floating point and Advanced SIMD ----
const LX = { 8: [21, 22, 23], 16: [24, 25, 26], 32: [27, 27, 28], 64: [29, 29, 30] }; // extract signed, extract unsigned, replace
function lanes(R) {
  const c = R.c;
  return {
    get(r, i, es, signed) { R.Q(r); c.lane(LX[es][signed ? 0 : 1], i); },
    // same lane widened to i64
    wide(r, i, es, signed) { R.Q(r); c.lane(LX[es][signed ? 0 : 1], i); if (es < 64) c.op(signed ? 0xac : 0xad); },
    begin() { c.vconst(0n, 0n).set(Q0); },
    put(i, es, v) { c.set(es === 64 ? L2 : T2).get(Q0).get(es === 64 ? L2 : T2).lane(LX[es][2], i).set(Q0); },
    end(d) { c.get(Q0); R.setQ(d); },
  };
}
const clampBits = (c, es, signed, srcSigned) => { // saturate the i64 on the stack to es bits
  const max = signed ? (1n << BigInt(es - 1)) - 1n : (1n << BigInt(es)) - 1n, min = signed ? -(1n << BigInt(es - 1)) : 0n;
  if (srcSigned) c.set(L2).get(L2).i64(max).get(L2).i64(max).op(0x53, 0x1b).set(L2).get(L2).i64(min).get(L2).i64(min).op(0x55, 0x1b);
  else c.set(L2).get(L2).i64(max).get(L2).i64(max).op(0x54, 0x1b);
};
// stack: two f64 terms (the second an exact product of two f32) -> their sum correctly rounded to f32 (round to odd)
function fmaRound(c) {
  c.set(D1).set(D0).get(D0).get(D1).op(0xa0).set(D2); // s
  c.get(D2).get(D0).op(0xa1).set(D3); // b'
  c.get(D0).get(D2).get(D3).op(0xa1, 0xa1).get(D1).get(D3).op(0xa1, 0xa0).set(D3); // error
  c.get(D2).op(0xbd).set(L2).get(D3).f64(0).op(0x62).get(D3).get(D3).op(0x61, 0x71).get(L2).i64(1).op(0x83, 0x50, 0x71, 0x04, 0x40);
  c.get(L2).i64(1).i64(-1).get(D3).f64(0).op(0x64).get(D2).f64(0).op(0x64, 0x46, 0x1b, 0x7c, 0xbf).set(D2).op(0x0b);
  c.get(D2).op(0xb6);
}
function vfpExpand(imm8, dbl) { const s = imm8 >> 7, b = imm8 >> 6 & 1, rest = imm8 & 63; const e = dbl ? 11 : 8, f = dbl ? 52 : 23; const exp = BigInt(b ^ 1) << BigInt(e - 1) | (b ? (1n << BigInt(e - 3)) - 1n : 0n) << 2n | BigInt(rest >> 4); return BigInt(s) << BigInt(e + f) | exp << BigInt(f) | BigInt(rest & 15) << BigInt(f - 4); }
// round the float on the stack according to mode 0 nearest even, 1 +inf, 2 -inf, 3 zero, 4 nearest away
function fround(c, mode, dbl) {
  if (mode === 0) c.op(dbl ? 0x9e : 0x90); else if (mode === 1) c.op(dbl ? 0x9b : 0x8d); else if (mode === 2) c.op(dbl ? 0x9c : 0x8e); else if (mode === 3) c.op(dbl ? 0x9d : 0x8f);
  else { if (!dbl) c.op(0xbb); c.set(D0).get(D0).f64(0.49999999999999994).get(D0).op(0xa6, 0xa0, 0x9d); if (!dbl) c.op(0xb6); }
}
const toIntOp = (c, dbl, sf, unsigned) => c.op(0xfc, (sf ? 4 : 0) + (dbl ? 2 : 0) + (unsigned ? 1 : 0));
const fromIntOp = (c, dbl, sf, unsigned) => c.op((dbl ? 0xb7 : 0xb2) + (sf ? 2 : 0) + (unsigned ? 1 : 0));
const minmaxnm = (c, dbl, isMax) => { // stack: a, b. NaN operands are replaced by the other one
  const a = dbl ? D0 : S0, t = dbl ? L2 : T2, eq = dbl ? 0x61 : 0x5b; c.set(a); // b
  c.op(dbl ? 0xbd : 0xbc).set(t); // a as bits
  const A = () => c.get(t).op(dbl ? 0xbf : 0xbe), B = () => c.get(a);
  A(); B(); A(); A(); c.op(eq, 0x1b); B(); A(); B(); B(); c.op(eq, 0x1b);
  c.op(isMax ? dbl ? 0xa5 : 0x97 : dbl ? 0xa4 : 0x96);
};

function simdfp(R, w, d, n, m, sf, un) {
  const c = R.c, type = w >>> 22 & 3;
  if ((w & 0x5f000000) >>> 0 === 0x1f000000) { // FMADD and friends
    const dbl = type === 1; if (type > 1) un(); const o1 = w >>> 21 & 1, o0 = w >>> 15 & 1, a = w >>> 10 & 31, g = r => { R.F(r, dbl); if (!dbl) c.op(0xbb); };
    g(n); if (o1 !== o0) c.op(0x9a); g(m); c.op(0xa2); c.set(D2); g(a); if (o1) c.op(0x9a); c.get(D2); if (dbl) c.op(0xa0); else fmaRound(c); R.setF(d, dbl); return;
  }
  if ((w & 0x5f000000) >>> 0 === 0x1e000000 && !(w & 0x40000000)) {
    const dbl = type === 1;
    if (!(w & 0x200000)) { // fixed point conversion
      const rmode = w >>> 19 & 3, opc = w >>> 16 & 7, fbits = 64 - (w >>> 10 & 63), k = 2 ** fbits; if (type > 1) un();
      if (rmode === 0 && (opc === 2 || opc === 3)) { R.X(n, sf); fromIntOp(c, dbl, sf, opc === 3); dbl ? c.f64(1 / k).op(0xa2) : c.f32(1 / k).op(0x94); R.setF(d, dbl); }
      else if (rmode === 3 && opc < 2) { R.F(n, dbl); if (!dbl) c.op(0xbb); c.f64(k).op(0xa2); toIntOp(c, 1, sf, opc === 1); R.setX(d, sf); } else un();
      return;
    }
    if (!(w & 0xfc00)) { // conversions between FP and integer
      const rmode = w >>> 19 & 3, opc = w >>> 16 & 7;
      if (opc >= 6) { // FMOV
        if (rmode === 1 && type === 2) { if (opc === 6) { R.Q(n); c.lane(29, 1); R.setX(d); } else { R.Q(d); R.X(n); c.lane(30, 1); R.setQ(d); } return; }
        if (type > 1) un();
        if (opc === 6) { R.Q(n); if (dbl) { c.lane(29, 0); R.setX(d); } else { c.lane(27, 0); R.setX(d, 0); } } else { c.vconst(0n, 0n); if (dbl) { R.X(n); c.lane(30, 0); } else { R.X(n, 0); c.lane(28, 0); } R.setQ(d); }
        return;
      }
      if (type > 1) un();
      if (opc === 2 || opc === 3) { R.X(n, sf); fromIntOp(c, dbl, sf, opc & 1); R.setF(d, dbl); return; }
      R.F(n, dbl); fround(c, opc >= 4 ? 4 : rmode, dbl); toIntOp(c, dbl, sf, opc & 1); R.setX(d, sf); return;
    }
    if ((w & 0x7c00) >>> 0 === 0x4000) { // one source
      const opc = w >>> 15 & 63;
      if (opc === 4 || opc === 5 || opc === 7) {
        if (type === 3) { R.Q(n); c.lane(25, 0); c.set(T0); halfToFloat(c); if (opc === 5) c.op(0xbb); R.setF(d, opc === 5); return; }
        if (opc === 7) un(); R.F(n, dbl); c.op(opc === 5 ? 0xbb : 0xb6); R.setF(d, opc === 5); return;
      }
      if (type > 1) un(); R.F(n, dbl);
      if (opc === 1) c.op(dbl ? 0x99 : 0x8b); else if (opc === 2) c.op(dbl ? 0x9a : 0x8c); else if (opc === 3) c.op(dbl ? 0x9f : 0x91); else if (opc >= 8) fround(c, [0, 1, 2, 3, 4, 0, 0, 0][opc - 8], dbl); else if (opc !== 0) un();
      R.setF(d, dbl); return;
    }
    if (type > 1) { if ((w & 0x1c00) >>> 0 === 0x1000 && type === 3) un(); un(); }
    if ((w & 0x3c00) >>> 0 === 0x2000) { // compare
      const zero = w & 8; R.F(n, dbl); c.set(dbl ? D0 : S0); const a = () => c.get(dbl ? D0 : S0), b = () => zero ? (dbl ? c.f64(0) : c.f32(0)) : R.F(m, dbl);
      fpFlags(R, a, b, dbl); return;
    }
    if ((w & 0x1c00) >>> 0 === 0x1000) { const v = vfpExpand(w >>> 13 & 255, dbl); c.vconst(v, 0n); R.setQ(d); return; }
    const low = w >>> 10 & 3;
    if (low === 1) { R.cond(w >>> 12 & 15).op(0x04, 0x40); R.F(n, dbl); c.set(dbl ? D0 : S0); fpFlags(R, () => c.get(dbl ? D0 : S0), () => R.F(m, dbl), dbl); c.op(0x05); R.setNZCV(w & 15); c.op(0x0b); return; }
    if (low === 3) { R.Q(n); R.Q(m); R.cond(w >>> 12 & 15).op(0x1b); c.vconst(dbl ? M64 : 0xffffffffn, 0n).v(78); R.setQ(d); return; }
    const opc = w >>> 12 & 15; R.F(n, dbl); R.F(m, dbl);
    if (opc === 6 || opc === 7) minmaxnm(c, dbl, opc === 6);
    else c.op((dbl ? [0xa2, 0xa3, 0xa0, 0xa1, 0xa5, 0xa4, 0, 0, 0xa2] : [0x94, 0x95, 0x92, 0x93, 0x97, 0x96, 0, 0, 0x94])[opc] || un());
    if (opc === 8) c.op(dbl ? 0x9a : 0x8c);
    R.setF(d, dbl); return;
  }
  const scalar = (w & 0xc0000000) >>> 0 === 0x40000000 && !!(w & 0x10000000);
  const Q = w >>> 30 & 1, U = w >>> 29 & 1, size = type, L = lanes(R);
  if (w >>> 31 || !((w & 0x1e000000) >>> 0 === 0x0e000000 || (w & 0x1e000000) >>> 0 === 0x1e000000)) un();
  if ((w >>> 28 & 1) && !scalar) un();
  const vend = () => { if (!Q && !scalar) c.i64(0).lane(30, 1); R.setQ(d); };
  if (!(w & 0x01000000)) {
    if (!(w & 0x200000)) {
      if (!(w & 0x8000) && w & 0x400 && !(w & 0x00c00000)) return simdCopy(R, w, d, n, Q, U, scalar, L, un);
      if (!(w & 0x8400) && U && !scalar) { const imm = w >>> 11 & 15; R.Q(n); R.Q(m); if (!Q) { c.v(13); for (let i = 0; i < 16; i++) c.op(i < 8 ? (i + imm < 8 ? i + imm : 16 + i + imm - 8) : 0); } else { c.v(13); for (let i = 0; i < 16; i++) c.op(i + imm); } return vend(); }
      if (!(w & 0x8c00) && !U && !scalar) { // TBL, TBX
        return tbl(R, w, d, n, m, (w >>> 13 & 3) + 1, w >>> 12 & 1, Q);
      }
      if (!(w & 0x8c00 ^ 0x800) && !U && !scalar) { // UZP, TRN, ZIP
        const op = w >>> 12 & 7, es = 1 << size, cnt = (Q ? 16 : 8) / es, part = op >> 2, kind = op & 3;
        R.Q(n); R.Q(m); c.v(13);
        for (let i = 0; i < 16; i++) { const lane = i / es | 0, by = i % es; if (lane >= cnt) { c.op(0); continue; } let src, idx;
          if (kind === 1) { const k = lane * 2 + part; src = k < cnt ? 0 : 1; idx = k % cnt; } else if (kind === 2) { src = lane & 1; idx = (lane & ~1) + part; } else if (kind === 3) { src = lane & 1; idx = (lane >> 1) + part * cnt / 2; } else un();
          c.op(src * 16 + idx * es + by); }
        return vend();
      }
      return un();
    }
    if (w & 0x400) return threeSame(R, w, d, n, m, Q, U, size, scalar, L, un, vend);
    if (!(w & 0xc00)) return threeDiff(R, w, d, n, m, Q, U, size, scalar, L, un);
    const g = w >>> 17 & 31;
    if ((w & 0xc00) >>> 0 === 0x800 && g === 16) return twoMisc(R, w, d, n, Q, U, size, scalar, L, un, vend);
    if ((w & 0xc00) >>> 0 === 0x800 && g === 24) return across(R, w, d, n, Q, U, size, scalar, L, un);
    return un();
  }
  // 0x0f / 0x1f space: modified immediate, shift by immediate, vector by element
  if (w & 0x400) {
    if (!(w & 0x00f80000)) { if (scalar) un(); return modImm(R, w, d, Q, U, un, vend); }
    return shiftImm(R, w, d, n, Q, U, scalar, L, un, vend);
  }
  return byElement(R, w, d, n, Q, U, size, scalar, L, un, vend);
}
function tbl(R, w, d, n, m, len, tbx, Q) {
  const c = R.c;
  if (tbx) R.Q(d); else c.vconst(0n, 0n); c.set(Q1);
  for (let t = 0; t < len; t++) {
    const k = 0x0101010101010101n * BigInt(t * 16);
    R.Q(n + t & 31); R.Q(m); c.vconst(k, k).v(113).v(14); // swizzled (0 when out of range)
    c.get(Q1); R.Q(m); c.vconst(k, k).v(113).vconst(0x1010101010101010n, 0x1010101010101010n).v(38); // index - 16t < 16 unsigned
    c.v(82).set(Q1);
  }
  c.get(Q1); if (!Q) c.i64(0).lane(30, 1); R.setQ(d);
}
function halfToFloat(c) { // T0 holds the half precision bits; leaves an f32
  c.get(T0).i32(0x8000).op(0x71).i32(16).op(0x74);
  c.get(T0).i32(0x7fff).op(0x71).i32(13).op(0x74).i32(0x38000000).op(0x6a); // normal
  c.get(T0).i32(0x3ff).op(0x71, 0xb3).f32(2 ** -24).op(0x94, 0xbc); // subnormal
  c.get(T0).i32(0x7c00).op(0x71).i32(0).op(0x47, 0x1b);
  c.get(T0).i32(0x7fff).op(0x71).i32(13).op(0x74).i32(0x7f800000).op(0x72);
  c.get(T0).i32(0x7c00).op(0x71).i32(0x7c00).op(0x47, 0x1b);
  c.op(0x72, 0xbe);
}
function fpFlags(R, a, b, dbl) {
  const c = R.c, eq = dbl ? 0x61 : 0x5b, lt = dbl ? 0x63 : 0x5d;
  a(); b(); c.op(lt); R.setFlag(FN); a(); b(); c.op(eq); R.setFlag(FZ); a(); b(); c.op(lt, 0x45); R.setFlag(FC); a(); a(); c.op(dbl ? 0x62 : 0x5c); b(); b(); c.op(dbl ? 0x62 : 0x5c, 0x72); R.setFlag(FV);
}
function simdCopy(R, w, d, n, Q, U, scalar, L, un) {
  const c = R.c, imm5 = w >>> 16 & 31, imm4 = w >>> 11 & 15; let s = 0; while (s < 4 && !(imm5 >> s & 1)) s++; if (s > 3) un(); const es = 8 << s, idx = imm5 >> s + 1;
  if (scalar) { if (U || imm4) un(); c.vconst(0n, 0n); L.get(n, idx, es); c.lane(LX[es][2], 0); R.setQ(d); return; }
  if (U) { R.Q(d); L.get(n, imm4 >> s, es); c.lane(LX[es][2], idx); R.setQ(d); return; }
  if (imm4 === 0 || imm4 === 1) { if (imm4) R.X(n, es === 64); else L.get(n, idx, es); c.v(15 + s); if (!Q) c.i64(0).lane(30, 1); R.setQ(d); }
  else if (imm4 === 3) { R.Q(d); R.X(n, es === 64); c.lane(LX[es][2], idx); R.setQ(d); }
  else if (imm4 === 5) { L.get(n, idx, es, true); if (Q && es < 64) { c.op(0xac); R.setX(d); } else R.setX(d, 0); }
  else if (imm4 === 7) { L.get(n, idx, es); R.setX(d, es === 64); }
  else un();
}
function threeSame(R, w, d, n, m, Q, U, size, scalar, L, un, vend) {
  const c = R.c, op = w >>> 11 & 31;
  const es = 8 << size, cnt = scalar ? 1 : (Q ? 128 : 64) / es;
  const vec = (opc, swap) => { if (scalar && es < 64) un(); R.Q(swap ? m : n); R.Q(swap ? n : m); c.v(opc); if (scalar) c.i64(0).lane(30, 1); vend(); };
  if (op === 3) { // logical
    const sel = U << 2 | size; R.Q(n); R.Q(m);
    if (sel === 0) c.v(78); else if (sel === 1) c.v(79); else if (sel === 2) c.v(80); else if (sel === 3) c.v(77).v(80); else if (sel === 4) c.v(81);
    else { c.op(0x1a, 0x1a); if (sel === 5) { R.Q(n); R.Q(m); R.Q(d); } else if (sel === 6) { R.Q(n); R.Q(d); R.Q(m); } else { R.Q(d); R.Q(n); R.Q(m); } c.v(82); }
    return vend();
  }
  if (op >= 24) { // floating point
    const a = size >> 1, dbl = size & 1, fes = dbl ? 64 : 32, k = scalar ? 1 : (Q ? 128 : 64) / fes, key = U << 6 | a << 5 | op;
    const base = dbl ? 0 : 0;
    const fx = dbl ? 33 : 31, frp = dbl ? 34 : 32, F = (r, i) => { R.Q(r); c.lane(fx, i); if (scalar) { } };
    const v4 = { 0b0011010: [228, 244], 0b0111010: [229, 245], 0b1011011: [230, 242], 0b1011111: [231, 243] };
    const simple = { [0 << 6 | 0 << 5 | 26]: [228, 240], [0 << 6 | 1 << 5 | 26]: [229, 241], [1 << 6 | 0 << 5 | 27]: [230, 242], [1 << 6 | 0 << 5 | 31]: [231, 243], [0 << 6 | 0 << 5 | 30]: [232, 244], [0 << 6 | 1 << 5 | 30]: [233, 245] };
    if (key === 30) return vec(dbl ? 245 : 233); if (key === 62) return vec(dbl ? 244 : 232);
    if (key === 26) return vec(dbl ? 240 : 228); if (key === 58) return vec(dbl ? 241 : 229); if (key === 91) return vec(dbl ? 242 : 230); if (key === 95) return vec(dbl ? 243 : 231);
    if (key === 28) return vec(dbl ? 71 : 65); // FCMEQ
    if (key === 92) return vec(dbl ? 76 : 70); // FCMGE
    if (key === 124) return vec(dbl ? 74 : 68); // FCMGT
    L.begin();
    for (let i = 0; i < k; i++) {
      const out = () => { c.set(dbl ? D0 : S0).get(Q0).get(dbl ? D0 : S0).lane(frp, i).set(Q0); };
      const pair = () => { const half = k / 2, src = i < half ? n : m, j = (i % half) * 2; F(src, j); F(src, j + 1); };
      if (key === 25 || key === 57) { F(d, i); if (!dbl) c.op(0xbb); F(n, i); if (!dbl) c.op(0xbb); if (a) c.op(0x9a); F(m, i); if (!dbl) c.op(0xbb); c.op(0xa2); if (dbl) c.op(0xa0); else fmaRound(c); }
      else if (key === 27) { F(n, i); F(m, i); c.op(dbl ? 0xa2 : 0x94); }
      else if (key === 24 || key === 56) { F(n, i); F(m, i); minmaxnm(c, dbl, key === 24); }
      else if (key === 90) { pair(); c.op(dbl ? 0xa0 : 0x92); }
      else if (key === 94 || key === 126) { pair(); c.op(key === 94 ? dbl ? 0xa5 : 0x97 : dbl ? 0xa4 : 0x96); }
      else if (key === 88 || key === 120) { pair(); minmaxnm(c, dbl, key === 88); }
      else if (key === 122) { F(n, i); F(m, i); c.op(dbl ? 0xa1 : 0x93, dbl ? 0x99 : 0x8b); } // FABD
      else if (key === 93 || key === 125) { c.i64(0); F(n, i); c.op(dbl ? 0x99 : 0x8b); F(m, i); c.op(dbl ? 0x99 : 0x8b, key === 93 ? dbl ? 0x66 : 0x60 : dbl ? 0x64 : 0x5e); c.op(0xad, 0x7d); if (!dbl) c.op(0xa7); c.set(dbl ? L2 : T2).get(Q0).get(dbl ? L2 : T2).lane(dbl ? 30 : 28, i).set(Q0); continue; }
      else un();
      out();
    }
    return L.end(d);
  }
  if (op === 16) return vec((U ? [113, 145, 177, 209] : [110, 142, 174, 206])[size]);
  if (op === 19 && !U) { if (size === 1) return vec(149); if (size === 2) return vec(181); }
  if (op === 17) { if (U) return vec([35, 45, 55, 214][size]); }
  if (op === 6) { if (size < 3) return vec((U ? [40, 50, 60] : [39, 49, 59])[size]); return U ? generic() : vec(217); } // CMGT CMHI
  if (op === 7) { if (size < 3) return vec((U ? [44, 54, 64] : [43, 53, 63])[size]); return U ? generic() : vec(219); }
  if (op === 12 && size < 3) return vec((U ? [121, 153, 185] : [120, 152, 184])[size]);
  if (op === 13 && size < 3) return vec((U ? [119, 151, 183] : [118, 150, 182])[size]);
  if (op === 1 && size < 2) return vec((U ? [112, 144] : [111, 143])[size]); // saturating add
  if (op === 5 && size < 2) return vec((U ? [115, 147] : [114, 146])[size]);
  if (op === 2 && U && size < 2) return vec([123, 155][size]); // URHADD
  return generic();
  function generic() {
    const signed = !U, wide = () => { };
    L.begin();
    for (let i = 0; i < cnt; i++) {
      const A = (j = i) => L.wide(n, j, es, signed), B = (j = i) => L.wide(m, j, es, signed);
      const out = () => { if (es === 64) L.put(i, 64); else { c.op(0xa7); L.put(i, es); } };
      if (op === 0 || op === 2 || op === 4) { if (es === 64) un(); A(); B(); c.op(op === 4 ? 0x7d : 0x7c); if (op === 2) c.i64(1).op(0x7c); c.i64(1).op(0x87); }
      else if (op === 1 || op === 5) { if (es === 64) un(); A(); B(); c.op(op === 5 ? 0x7d : 0x7c); clampBits(c, es, signed, true); }
      else if (op === 6 || op === 7) { c.i64(0); A(); B(); c.op(op === 6 ? 0x56 : 0x5a, 0xad, 0x7d); }
      else if (op === 8 || op === 10) { // SSHL, USHL, rounding variants
        const rnd = op === 10; L.wide(m, i, es, true); c.op(0xc2).set(L1); A(); c.set(L0);
        // shift >= 0: left, else right
        c.get(L0).get(L1).op(0x86).i64(0).get(L1).i64(es).op(0x53, 0x1b); // left
        c.get(L0).i64(0).get(L1).op(0x7d).set(L2); c.get(L2).i64(63).get(L2).i64(63).op(0x54, 0x1b).op(signed ? 0x87 : 0x88);
        if (rnd) c.get(L0).get(L2).i64(1).op(0x7d, signed ? 0x87 : 0x88).i64(1).op(0x83, 0x7c);
        if (!signed || rnd) c.i64(0).get(L2).i64(es + (rnd ? 1 : 0)).op(0x54, 0x1b);
        c.get(L1).i64(0).op(0x59, 0x1b);
      }
      else if (op === 14 || op === 15) { A(); B(); c.op(0x7d).set(L0).get(L0).i64(0).get(L0).op(0x7d).get(L0).i64(0).op(0x59, 0x1b); if (op === 15) { L.wide(d, i, es, false); c.op(0x7c); } }
      else if (op === 18) { L.wide(d, i, es); A(); B(); c.op(0x7e, U ? 0x7d : 0x7c); }
      else if (op === 19 && !U) { A(); B(); c.op(0x7e); }
      else if (op === 17 && !U) { c.i64(0); A(); B(); c.op(0x83); c.i64(0).op(0x52, 0xad, 0x7d); }
      else if (op === 16 || op === 17) un();
      else if (op === 20 || op === 21 || op === 23) { const half = cnt / 2, src = i < half ? n : m, j = (i % half) * 2; L.wide(src, j, es, signed); L.wide(src, j + 1, es, signed); if (op === 23) { if (U) un(); c.op(0x7c); } else { L.wide(src, j, es, signed); L.wide(src, j + 1, es, signed); c.op(op === 20 ? (signed ? 0x55 : 0x56) : (signed ? 0x53 : 0x54), 0x1b); } }
      else if (op === 22) { if (es > 32) un(); L.wide(n, i, es, true); L.wide(m, i, es, true); c.op(0x7e).i64(1).op(0x86); if (U) c.i64(1n << BigInt(es - 1)).op(0x7c); c.i64(es).op(0x87); clampBits(c, es, true, true); } // SQ(R)DMULH
      else un();
      out();
    }
    L.end(d);
  }
}
function threeDiff(R, w, d, n, m, Q, U, size, scalar, L, un) {
  const c = R.c, op = w >>> 12 & 15; if (scalar || size === 3 && op !== 14) un();
  const es = 8 << size, wes = es * 2, cnt = 64 / es, base = Q ? cnt : 0, signed = !U;
  if (op === 14) { if (size !== 0) un(); // PMULL 8 bit
    L.begin(); for (let i = 0; i < 8; i++) { L.get(n, base + i, 8); c.set(T0); L.get(m, base + i, 8); c.set(T1); c.i32(0); for (let b = 0; b < 8; b++) c.get(T0).i32(b).op(0x74).i32(0).get(T1).i32(b).op(0x76).i32(1).op(0x71, 0x6b, 0x71, 0x73); L.put(i, 16); } return L.end(d); }
  L.begin();
  for (let i = 0; i < cnt; i++) {
    if (op === 4 || op === 6) { // narrowing high half: ADDHN, SUBHN
      L.wide(n, i, wes); L.wide(m, i, wes); c.op(op === 4 ? 0x7c : 0x7d); if (U) c.i64(1n << BigInt(es - 1)).op(0x7c); c.i64(es).op(0x88, 0xa7); L.put(base + i, es); continue; }
    if (op === 1 || op === 3) L.wide(n, i, wes); else L.wide(n, base + i, es, signed);
    L.wide(m, base + i, es, signed);
    if (op === 0 || op === 1) c.op(0x7c); else if (op === 2 || op === 3) c.op(0x7d);
    else if (op === 5 || op === 7) { c.op(0x7d).set(L0).get(L0).i64(0).get(L0).op(0x7d).get(L0).i64(0).op(0x59, 0x1b); if (op === 5) { L.wide(d, i, wes); c.op(0x7c); } }
    else if (op === 8 || op === 10) { c.op(0x7e).set(L0); L.wide(d, i, wes); c.get(L0).op(op === 8 ? 0x7c : 0x7d); }
    else if (op === 12) c.op(0x7e); else un();
    if (wes < 64) c.op(0xa7); L.put(i, wes);
  }
  if (op === 4 || op === 6) { if (Q) { c.get(Q0); R.Q(d); c.v(13); for (let i = 0; i < 16; i++) c.op(i < 8 ? 16 + i : i); c.set(Q0); } }
  L.end(d);
}
function twoMisc(R, w, d, n, Q, U, size, scalar, L, un, vend) {
  const c = R.c, op = w >>> 12 & 31, es = 8 << size, cnt = scalar ? 1 : (Q ? 128 : 64) / es;
  const v1 = opc => { R.Q(n); c.v(opc); if (scalar) c.i64(0).lane(30, 1); vend(); };
  const each = (k, ws, fn) => { L.begin(); for (let i = 0; i < k; i++) { fn(i); L.put(i, ws); } L.end(d); if (!scalar && !Q) { R.Q(d); c.i64(0).lane(30, 1); R.setQ(d); } };
  if (op >= 22 || size & 2 && op >= 12 && op <= 15) { // floating point group
    const a = size >> 1, dbl = size & 1, fes = dbl ? 64 : 32, k = scalar ? 1 : (Q ? 128 : 64) / fes, key = U << 6 | a << 5 | op;
    const fx = dbl ? 33 : 31, frp = dbl ? 34 : 32, F = i => { R.Q(n); c.lane(fx, i); };
    const feach = (fn) => { L.begin(); for (let i = 0; i < k; i++) { fn(i); c.set(dbl ? D0 : S0).get(Q0).get(dbl ? D0 : S0).lane(frp, i).set(Q0); } c.get(Q0); vend(); };
    const ieach = (fn) => { L.begin(); for (let i = 0; i < k; i++) { fn(i); L.put(i, fes); } c.get(Q0); vend(); };
    if ((op === 22 || op === 23) && !a) { // FCVTN, FCVTL
      if (op === 23) { if (!dbl) un(); L.begin(); for (let i = 0; i < 2; i++) { R.Q(n); c.lane(31, (Q ? 2 : 0) + i).op(0xbb).set(D0).get(Q0).get(D0).lane(34, i).set(Q0); } return L.end(d); }
      if (!dbl) un(); if (Q) R.Q(d); else c.vconst(0n, 0n); c.set(Q0); for (let i = 0; i < 2; i++) { R.Q(n); c.lane(33, i).op(0xb6).set(S0).get(Q0).get(S0).lane(32, (Q ? 2 : 0) + i).set(Q0); } return L.end(d);
    }
    if (op === 12 || op === 13 || op === 14) { if (!a) un(); const cmp = op === 14 ? (dbl ? 0x63 : 0x5d) : (dbl ? (op === 13 ? [0x61, 0x65] : [0x64, 0x66]) : (op === 13 ? [0x5b, 0x5f] : [0x5e, 0x60]))[U]; return ieach(i => { c.i64(0); F(i); dbl ? c.f64(0) : c.f32(0); c.op(cmp, 0xad, 0x7d); if (!dbl) c.op(0xa7); }); }
    if (op === 15) return feach(i => { F(i); c.op(U ? dbl ? 0x9a : 0x8c : dbl ? 0x99 : 0x8b); });
    if (key === 127) return feach(i => { F(i); c.op(dbl ? 0x9f : 0x91); });
    if (op === 24 || op === 25) { const mode = op === 24 ? (U ? 4 : a ? 1 : 0) : (U ? (a ? 0 : 0) : a ? 3 : 2); return feach(i => { F(i); fround(c, mode, dbl); }); }
    if (op === 26 || op === 27) { const mode = op === 26 ? (a ? 1 : 0) : (a ? 3 : 2); return ieach(i => { F(i); fround(c, mode, dbl); toIntOp(c, dbl, dbl, U); }); }
    if (op === 28 && !a) return ieach(i => { F(i); fround(c, 4, dbl); toIntOp(c, dbl, dbl, U); });
    if (op === 29 && !a) return feach(i => { L.get(n, i, fes); fromIntOp(c, dbl, dbl, U); });
    if (op === 29 && a) return feach(i => { dbl ? c.f64(1) : c.f32(1); F(i); c.op(dbl ? 0xa3 : 0x95); });
    return un();
  }
  if (op === 0 || op === 1) { // REV64, REV32, REV16
    const group = op === 1 ? 2 : U ? 4 : 8, eb = 1 << size; R.Q(n); R.Q(n); c.v(13); for (let i = 0; i < 16; i++) { const g = i - i % group, k = i % group; c.op(g + (group - eb - (k - k % eb)) + k % eb); } return vend(); }
  if (op === 5) { if (!U) return v1(98); R.Q(n); if (size === 0) { c.v(77); return vend(); } // NOT; RBIT
    c.op(0x1a); return each(Q ? 16 : 8, 8, i => { L.get(n, i, 8); c.i32(0x0802).op(0x6c).i32(0x22110).op(0x71); L.get(n, i, 8); c.i32(0x8020).op(0x6c).i32(0x88440).op(0x71, 0x72).i32(0x10101).op(0x6c).i32(16).op(0x76); }); }
  if (op === 8 || op === 9 || op === 10) { // compare with zero
    if (op === 10 && U) un();
    return each(cnt, es, i => { c.i64(0); L.wide(n, i, es, true); c.i64(0).op(op === 8 ? (U ? 0x59 : 0x55) : op === 9 ? (U ? 0x57 : 0x51) : 0x53, 0xad, 0x7d); if (es < 64) c.op(0xa7); }); }
  if (op === 11) { if (U) return v1([97, 129, 161, 193][size]); return v1([96, 128, 160, 192][size]); }
  if (op === 2 || op === 6) { const k = cnt / 2; return each(k, es * 2, i => { if (op === 6) L.wide(d, i, es * 2); L.wide(n, i * 2, es, !U); L.wide(n, i * 2 + 1, es, !U); c.op(0x7c); if (op === 6) c.op(0x7c); if (es * 2 < 64) c.op(0xa7); }); }
  if (op === 18 || op === 20) { // XTN, SQXTUN, SQXTN, UQXTN
    const k = scalar ? 1 : 64 / es, base = Q && !scalar ? k : 0; if (es === 64) un();
    L.begin(); for (let i = 0; i < k; i++) { L.wide(n, i, es * 2, !(op === 20 && U)); if (op === 20) clampBits(c, es, !U, !U); else if (U) clampBits(c, es, false, true); c.op(0xa7); L.put(base + i, es); }
    if (base) { c.get(Q0); R.Q(d); c.i64(0).lane(30, 1).v(80).set(Q0); }
    return L.end(d); }
  if (op === 19 && U) { const k = 64 / es, base = Q ? k : 0; return each2(); function each2() { L.begin(); for (let i = 0; i < k; i++) { L.wide(n, base + i, es); c.i64(es).op(0x86); if (es * 2 < 64) c.op(0xa7); L.put(i, es * 2); } L.end(d); } }
  if (op === 4) return each(cnt, es, i => { if (es === 64) un(); if (U) { L.get(n, i, es); c.op(0x67).i32(32 - es).op(0x6b); } else { L.get(n, i, es, true); c.set(T0).get(T0).get(T0).i32(1).op(0x75, 0x73, 0x67).i32(33 - es).op(0x6b); } });
  return un();
}
function across(R, w, d, n, Q, U, size, scalar, L, un) {
  const c = R.c, op = w >>> 12 & 31, es = 8 << size;
  if (scalar) { // scalar pairwise: ADDP, FADDP, FMAXP, FMINP
    const dbl = size & 1;
    if (op === 27 && !U) { c.vconst(0n, 0n); L.get(n, 0, 64); L.get(n, 1, 64); c.op(0x7c).lane(30, 0); R.setQ(d); return; }
    R.F(n, dbl); R.Q(n); c.lane(dbl ? 33 : 31, 1);
    if (op === 13) c.op(dbl ? 0xa0 : 0x92); else if (op === 15 || op === 12) { if (op === 12) minmaxnm(c, dbl, !(size & 2)); else c.op(size & 2 ? dbl ? 0xa4 : 0x96 : dbl ? 0xa5 : 0x97); } else un();
    R.setF(d, dbl); return;
  }
  const cnt = (Q ? 128 : 64) / es;
  if (op === 12 || op === 15) { if (!U || size & 1 || !Q) un(); R.F(n, 0); for (let i = 1; i < 4; i++) { R.Q(n); c.lane(31, i); if (op === 12) minmaxnm(c, false, !(size & 2)); else c.op(size & 2 ? 0x96 : 0x97); } R.setF(d, 0); return; }
  if (es === 64) un();
  const signed = !U, rs = op === 3 ? es * 2 : es;
  L.wide(n, 0, es, signed); c.set(L0);
  for (let i = 1; i < cnt; i++) {
    c.get(L0); L.wide(n, i, es, signed);
    if (op === 27 || op === 3) c.op(0x7c).set(L0);
    else if (op === 10 || op === 26) { c.set(L1).set(L2).get(L2).get(L1).get(L2).get(L1).op(op === 10 ? (signed ? 0x55 : 0x56) : (signed ? 0x53 : 0x54), 0x1b).set(L0); }
    else un();
  }
  c.vconst(0n, 0n).get(L0); if (rs < 64) c.op(0xa7); c.lane(LX[rs][2], 0); R.setQ(d);
}
function modImm(R, w, d, Q, U, un, vend) {
  const c = R.c, cmode = w >>> 12 & 15, imm8 = BigInt((w >>> 16 & 7) << 5 | w >>> 5 & 31), op = U;
  const rep = (v, bits) => { for (let s = bits; s < 64; s *= 2) v |= v << BigInt(s); return v & M64; };
  let v, orr = false;
  if (cmode < 8) { v = rep(imm8 << BigInt((cmode >> 1) * 8), 32); orr = cmode & 1; }
  else if (cmode < 12) { v = rep(imm8 << BigInt((cmode >> 1 & 1) * 8), 16); orr = cmode & 1; }
  else if (cmode < 14) v = rep(cmode & 1 ? imm8 << 16n | 0xffffn : imm8 << 8n | 0xffn, 32);
  else if (cmode === 14) { if (!op) v = rep(imm8, 8); else { v = 0n; for (let i = 0; i < 8; i++) if (imm8 >> BigInt(i) & 1n) v |= 0xffn << BigInt(i * 8); } }
  else { if (op && !Q) un(); v = op ? vfpExpand(Number(imm8), true) : rep(vfpExpand(Number(imm8), false), 32); }
  const inv = op && cmode < 14;
  if (orr) { R.Q(d); c.vconst(v, v).v(inv ? 79 : 80); } else { if (inv) v ^= M64; c.vconst(v, v); }
  vend();
}
function shiftImm(R, w, d, n, Q, U, scalar, L, un, vend) {
  const c = R.c, op = w >>> 11 & 31, immh = w >>> 19 & 15, immhb = w >>> 16 & 127; if (!immh) un();
  const sz = 31 - Math.clz32(immh), es = 8 << sz, right = 2 * es - immhb, left = immhb - es, cnt = scalar ? 1 : (Q ? 128 : 64) / es;
  const each = (k, ws, fn, base = 0) => { L.begin(); for (let i = 0; i < k; i++) { fn(i); if (ws < 64) c.op(0xa7); L.put(base + i, ws); } if (base) { c.get(Q0); R.Q(d); c.i64(0).lane(30, 1).v(80).set(Q0); } c.get(Q0); if (!scalar && !Q && !base && ws === es) c.i64(0).lane(30, 1); R.setQ(d); };
  if (op === 0 || op === 2 || op === 4 || op === 6) { // (S|U)SHR, SRA, RSHR, RSRA
    return each(cnt, es, i => { if (op & 2) L.wide(d, i, es); const s = () => { L.wide(n, i, es, !U); };
      s(); c.i64(Math.min(right, 63)).op(U ? 0x88 : 0x87); if (U && right === 64) c.op(0x1a).i64(0);
      if (op & 4) { s(); c.i64(right - 1).op(U ? 0x88 : 0x87).i64(1).op(0x83, 0x7c); }
      if (op & 2) c.op(0x7c); }); }
  if (op === 10) { if (U) { // SLI
      return each(cnt, es, i => { L.wide(n, i, es); c.i64(left).op(0x86); L.wide(d, i, es); c.i64((1n << BigInt(left)) - 1n).op(0x83, 0x84); }); }
    return each(cnt, es, i => { L.wide(n, i, es); c.i64(left).op(0x86); }); }
  if (op === 8 && U) return each(cnt, es, i => { const mask = right === es ? 0n : ((1n << BigInt(es)) - 1n) >> BigInt(right); L.wide(d, i, es); c.i64(M64 ^ mask).op(0x83); L.wide(n, i, es); right === 64 ? c.op(0x1a).i64(0) : c.i64(right).op(0x88); c.op(0x84); });
  if (op === 20) { const k = 64 / es, base = Q ? k : 0; L.begin(); for (let i = 0; i < k; i++) { L.wide(n, base + i, es, !U); c.i64(left).op(0x86); if (es * 2 < 64) c.op(0xa7); L.put(i, es * 2); } return L.end(d); }
  if (op === 16 || op === 17 || op === 18 || op === 19) { // SHRN, RSHRN, (S|U)Q(R)SHR(U)N
    if (es === 64) un(); const round = op & 1, sat = op >= 18 || U, k = scalar ? 1 : 64 / es, base = Q && !scalar ? k : 0, srcSigned = sat && !(op >= 18 && U), dstSigned = op >= 18 && !U;
    return each(k, es, i => { L.wide(n, i, es * 2, srcSigned); c.i64(right).op(srcSigned ? 0x87 : 0x88); if (round) { L.wide(n, i, es * 2, srcSigned); c.i64(right - 1).op(0x88).i64(1).op(0x83, 0x7c); } if (sat) clampBits(c, es, dstSigned, srcSigned); }, base); }
  if (op === 14 && !U || op === 12 && U || op === 14 && U) return each(cnt, es, i => { if (es === 64) un(); L.wide(n, i, es, !(op === 14 && U)); c.i64(left).op(0x86); clampBits(c, es, op === 14 && !U, op !== 14 || !U); });
  if (op === 28 || op === 31) { // SCVTF/UCVTF and FCVTZ with fraction bits
    if (es < 32) un(); const dbl = es === 64, k = 2 ** right, frp = dbl ? 34 : 32;
    L.begin(); for (let i = 0; i < cnt; i++) {
      if (op === 28) { L.get(n, i, es); fromIntOp(c, dbl, dbl, U); dbl ? c.f64(1 / k).op(0xa2) : c.f32(1 / k).op(0x94); c.set(dbl ? D0 : S0).get(Q0).get(dbl ? D0 : S0).lane(frp, i).set(Q0); }
      else { R.Q(n); c.lane(dbl ? 33 : 31, i); if (!dbl) c.op(0xbb); c.f64(k).op(0xa2); toIntOp(c, 1, dbl, U); L.put(i, es); }
    } c.get(Q0); return vend(); }
  return un();
}
function byElement(R, w, d, n, Q, U, size, scalar, L, un, vend) {
  const c = R.c, op = w >>> 12 & 15, H = w >>> 11 & 1, Lb = w >>> 21 & 1, M = w >>> 20 & 1;
  if (op === 1 || op === 5 || op === 9) { // FMLA, FMLS, FMUL, FMULX
    if (size < 2) un(); const dbl = size === 3, m = w >>> 16 & 31, idx = dbl ? H : H << 1 | Lb, fes = dbl ? 64 : 32, k = scalar ? 1 : (Q ? 128 : 64) / fes, fx = dbl ? 33 : 31;
    const F = (r, i) => { R.Q(r); c.lane(fx, i); if (!dbl && op !== 9) c.op(0xbb); };
    L.begin(); for (let i = 0; i < k; i++) {
      if (op === 9) { F(n, i); F(m, idx); c.op(dbl ? 0xa2 : 0x94); } else { F(d, i); F(n, i); if (op === 5) c.op(0x9a); F(m, idx); c.op(0xa2); if (dbl) c.op(0xa0); else fmaRound(c); }
      c.set(dbl ? D0 : S0).get(Q0).get(dbl ? D0 : S0).lane(dbl ? 34 : 32, i).set(Q0);
    } c.get(Q0); return vend();
  }
  if (size !== 1 && size !== 2 || scalar) un();
  const es = 8 << size, idx = size === 1 ? H << 2 | Lb << 1 | M : H << 1 | Lb, m = size === 1 ? w >>> 16 & 15 : w >>> 16 & 31;
  const long = op === 2 || op === 6 || op === 10, ws = long ? es * 2 : es, k = long ? 64 / es : (Q ? 128 : 64) / es, base = long && Q ? k : 0;
  if (!(long || U && (op === 0 || op === 4) || !U && op === 8)) un();
  L.begin(); for (let i = 0; i < k; i++) {
    L.wide(n, base + i, es, !U); L.wide(m, idx, es, !U); c.op(0x7e);
    if (op === 0 || op === 2) { c.set(L0); L.wide(d, i, ws); c.get(L0).op(0x7c); } else if (op === 4 || op === 6) { c.set(L0); L.wide(d, i, ws); c.get(L0).op(0x7d); }
    if (ws < 64) c.op(0xa7); L.put(i, ws);
  }
  c.get(Q0); if (!long) return vend(); R.setQ(d);
}
