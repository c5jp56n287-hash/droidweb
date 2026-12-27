// ARMv7-A (A32 and Thumb-2, VFP, NEON) to WebAssembly translator. Same scheme as cpu.js: a region of guest code
// becomes one wasm function, guest registers are wasm locals, the context block in linear memory holds them between
// regions. The decoders (arm32-a.js, arm32-t.js, vfp32.js) return instruction descriptions
// { len, cond, u: flags read, w: flags written, run(R), end, to: static branch target, call }.
//
// ADVANCED SIMD (neon32.js): every Advanced SIMD data processing and element/structure load/store instruction is
// passed as its A32 encoding w (0xF2/0xF3/0xF4xxxxxx; T32 0xEF/0xFF/0xF9 are normalised) to neon32(w, e), which emits
// code and returns true, or returns false (the instruction then traps as unsupported). Conditions (IT blocks) are
// wrapped by the caller. VDUP from a core register and VMOV between core registers and D lanes are NOT passed to
// neon32 (vfp32.js has them). `e` (the Region) offers:
//   e.c                       the wasm.js Code being written
//   e.getD(n) / e.setD(n)     push / pop an i64: D0..D31
//   e.getQ(q) / e.setQ(q)     push / pop a v128: q = 0..15 (Qq = D2q (low half), D2q+1). In the context block the
//                             D registers lie in order, D n at CTX.Q + 8*n, but in a region they live in wasm locals.
//   e.getR(n) / e.setR(n)     push / pop an i32: core register 0..14 (15 reads as the PC value). Use these for base
//                             register write-back; guest addresses are linear memory addresses.
//   e.tmp(type, k)            index of scratch local k (0..3) of wasm type I32, I64, V128, F32 or F64
// neon32 must not touch the flags.
//
// GUEST STATE FOR HOST FUNCTIONS (unwinder, setjmp ...): while a host function runs, the registers of the running
// thread t are in memory and may be read and written:
//   r0..r15     m.u32[(t.ctx >>> 2) + n]                 (r13 = sp, r14 = lr; r15 is not maintained)
//   d0..d31     m.u64[((t.ctx + CTX.Q) >>> 3) + n]       NZCV  m.u32[(t.ctx + CTX.NZCV) >>> 2]
// TO RESUME SOMEWHERE ELSE: write the registers, then t.pc = address (bit 0 set for Thumb). Execution continues
// there when the host function returns; if it leaves t.pc alone, it returns to lr as usual.
import { Code, moduleBytes, I32, I64, F32, F64, V128 } from './wasm.js';
import { decodeA32 } from './arm32-a.js';
import { decodeThumb } from './arm32-t.js';

export const CTX = { R: 0, PC: 256, NZCV: 264, BLOCK: 268, BUDGET: 272, SVC: 276, TPIDR: 280, GE: 284, FPSCR: 288, EXCL: 296, QF: 300, Q: 304, SIZE: 816 };
export const HOST = { TRAP: 0xfff00000, SVC: 0xfff00010 };
export const Q0 = 16, FN = 32, FZ = 33, FC = 34, FV = 35, BI = 36, BUD = 37, NPC = 38, T0 = 39, T1 = 40, T2 = 41, T3 = 42, T4 = 43, T5 = 44, T6 = 45, T7 = 46,
  L0 = 47, L1 = 48, L2 = 49, V0 = 50, V1 = 51, S0 = 52, S1 = 53, D0 = 54, D1 = 55, D2 = 56, D3 = 57, EA = 58;
// 59..: the scratch locals of e.tmp()
const LOCALS = [[15, I32], [16, V128], [4, I32], [3, I32], [8, I32], [3, I64], [2, V128], [2, F32], [4, F64], [1, I32], [4, I32], [4, I64], [4, V128], [4, F32], [4, F64]];
const TMP = { [I32]: 59, [I64]: 63, [V128]: 67, [F32]: 71, [F64]: 75 };
export const N = 8, Z = 4, C = 2, Vf = 1, NZCV = 15;
const FLAGS = [[FN, 8, 31], [FZ, 4, 30], [FC, 2, 29], [FV, 1, 28]];
export const condUses = cc => cc >= 14 ? 0 : [Z, C, N, Vf, C | Z, N | Vf, N | Z | Vf][cc >> 1];
export class Unsupported extends Error { }
export const sext = (v, n) => v << (32 - n) >> (32 - n);

export class Region {
  constructor() { this.c = new Code(); this.used = new Set(); this.written = new Set(); this.addr = 0; this.thumb = false; this.need = NZCV; this.depth = 0; }
  use(i, w) { this.used.add(i); if (w) this.written.add(i); return i; }
  get pcv() { return (this.thumb ? this.addr + 4 : this.addr + 8) >>> 0; }
  r(n) { if (n > 15) throw new Unsupported('register'); const c = this.c; if (n === 15) c.i32(this.pcv); else c.get(this.use(n + 1)); return c; }
  // literal and ADR base
  rAligned(n) { if (n === 15) this.c.i32(this.pcv & ~3); else this.r(n); return this.c; }
  set(n) { if (n > 15) throw new Unsupported('register'); if (n === 15) { this.aluPC(); return this.c; } return this.c.set(this.use(n + 1, true)); }
  // ALU write to the PC: interworking in ARM state, a plain branch in Thumb state
  aluPC() { if (this.thumb) this.c.i32(1).op(0x72); this.exit(); }
  // loads and BX: bit 0 selects the state
  setI(n) { if (n > 15) throw new Unsupported('register'); if (n === 15) { this.exit(); return this.c; } return this.c.set(this.use(n + 1, true)); }
  flag(f) { return this.c.get(this.use(f)); }
  setFlag(f) { return this.c.set(this.use(f, true)); }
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
  // N and Z from the i32 on the stack, which stays there
  nz() {
    const c = this.c; if (!(this.need & (N | Z))) return;
    c.set(T7); if (this.need & N) { c.get(T7).i32(31).op(0x76); this.setFlag(FN); } if (this.need & Z) { c.get(T7).op(0x45); this.setFlag(FZ); } c.get(T7);
  }
  trap(pc) { this.c.get(0).i32(pc).store(0x36, CTX.SVC).i32(HOST.TRAP); this.exit(); }
  // register file: Qq lives in one v128 local
  q(n) { return this.c.get(this.use(Q0 + n)); }
  setq(n) { return this.c.set(this.use(Q0 + n, true)); }
  getQ(q) { return this.q(q); }
  setQ(q) { return this.setq(q); }
  getD(n) { return this.q(n >> 1).lane(29, n & 1); }
  setD(n) { this.c.set(L2); this.q(n >> 1).get(L2).lane(30, n & 1); return this.setq(n >> 1); }
  getR(n) { return this.r(n); }
  setR(n) { return this.set(n); }
  tmp(type, k) { return TMP[type] + k; }
}

// ---- region discovery and control flow ----
export function translate(mem32, mem16, pc0, lo, hi, limit = 1200) {
  const thumb = pc0 & 1, start = (pc0 & ~1) >>> 0, insns = new Map(), leaders = new Set([start]), work = [start]; let count = 0;
  const inside = a => a >= lo && a < hi;
  const decode = a => {
    try { return thumb ? decodeThumb(mem16, a, insns) : decodeA32(mem32[a >>> 2] >>> 0, a); }
    catch (e) { if (!(e instanceof Unsupported)) throw e; return { len: thumb ? (mem16[a >>> 1] >= 0xe800 ? 4 : 2) : 4, cond: 14, u: NZCV, w: 0, end: true, run: R => R.trap(a) }; }
  };
  while (work.length) {
    let pc = work.pop();
    while (inside(pc) && (count < limit || insns.get(pc)?.pending)) {
      let x = insns.get(pc);
      if (x && !x.pending) break;
      if (!x) x = decode(pc);
      delete x.pending; insns.set(pc, x); count++;
      if (x.to !== undefined && !x.call && (x.to & 1) === thumb) { const t = (x.to & ~1) >>> 0; if (inside(t)) { leaders.add(t); work.push(t); } }
      if (x.end && x.cond >= 14 && !x.call) break;
      if (x.to !== undefined || x.end || x.call) leaders.add(pc + x.len);
      pc += x.len;
    }
  }
  const starts = [...leaders].filter(a => insns.has(a) && !insns.get(a).pending).sort((a, b) => a - b), index = new Map(starts.map((a, i) => [a, i])), n = starts.length;
  // instructions of every block, and which flags are read later (the rest need not be computed)
  const blocks = starts.map(a => { const list = []; let pc = a; for (;;) { const x = insns.get(pc); list.push([pc, x]); pc += x.len; if (x.end && x.cond >= 14) break; if (index.has(pc) || !insns.has(pc) || insns.get(pc).pending) break; } return list; });
  for (const list of blocks) {
    let live = NZCV;
    for (let i = list.length; i--;) { const x = list[i][1]; if (x.to !== undefined || x.end || x.call) live = NZCV; x.need = live & x.w; if (x.cond >= 14) live &= ~x.w; live |= x.u | condUses(x.cond); }
  }
  const R = new Region(), c = R.c; R.thumb = !!thumb;
  c.op(0x02, 0x40, 0x03, 0x40); for (let i = 0; i < n; i++) c.op(0x02, 0x40);
  c.get(BI).op(0x0e).u(n - 1); for (let i = 0; i < n - 1; i++) c.u(i); c.u(n - 1);
  for (let i = 0; i < n; i++) {
    c.op(0x0b);
    const exitAt = extra => n - i + extra, loopAt = extra => n - 1 - i + extra;
    // the guest address is on the stack
    R.exit = () => c.set(NPC).op(0x0c).u(exitAt(R.depth));
    // goto a guest address in the same state
    R.jump = target => {
      const j = (target & 1) === thumb ? index.get((target & ~1) >>> 0) : undefined, extra = R.depth;
      if (j === undefined) { c.i32(target).set(NPC).op(0x0c).u(exitAt(extra)); return; }
      if (j > i) { c.op(0x0c).u(j - i - 1 + extra); return; }
      c.get(BUD).i32(1).op(0x6b).tee(BUD).i32(0).op(0x48, 0x04, 0x40).i32(target).set(NPC).op(0x0c).u(exitAt(extra + 1)).op(0x0b);
      c.i32(j).set(BI).op(0x0c).u(loopAt(extra));
    };
    const list = blocks[i]; let pc = 0, last;
    for (const [at, x] of list) {
      R.addr = at; R.need = x.need; R.depth = 0; pc = at + x.len; last = x;
      const mark = c.b.length, cond = x.cond < 14;
      try {
        if (cond) { R.cond(x.cond).op(0x04, 0x40); R.depth = 1; }
        x.run(R);
        if (cond) { R.depth = 0; c.op(0x0b); }
      } catch (e) { if (!(e instanceof Unsupported)) throw e; c.b.length = mark; R.depth = 0; R.trap(at); }
    }
    R.depth = 0;
    if (!(last.end && last.cond >= 14)) R.jump((pc | thumb) >>> 0);
  }
  c.op(0x0b, 0x0b);
  // prologue and epilogue
  const p = new Code(), off = l => l < Q0 ? CTX.R + (l - 1) * 4 : CTX.Q + (l - Q0) * 16;
  for (const l of R.used) if (l < FN) { p.get(0); if (l >= Q0) p.vmem(0, off(l)); else p.load(0x28, off(l)); p.set(l); }
  if (FLAGS.some(f => R.used.has(f[0]) || R.written.has(f[0]))) for (const [f, , sh] of FLAGS) p.get(0).load(0x28, CTX.NZCV).i32(sh).op(0x76).i32(1).op(0x71).set(f);
  p.get(0).load(0x28, CTX.BLOCK).set(BI).get(0).load(0x28, CTX.BUDGET).set(BUD);
  for (const l of R.written) if (l < FN) { c.get(0).get(l); if (l >= Q0) c.vmem(11, off(l)); else c.store(0x36, off(l)); }
  if (FLAGS.some(f => R.written.has(f[0]))) c.get(0).get(FN).i32(31).op(0x74).get(FZ).i32(30).op(0x74, 0x72).get(FC).i32(29).op(0x74, 0x72).get(FV).i32(28).op(0x74, 0x72).store(0x36, CTX.NZCV);
  c.get(0).get(NPC).store(0x36, CTX.PC).get(0).get(BUD).store(0x36, CTX.BUDGET);
  const body = p.b.concat(c.b);
  return { bytes: moduleBytes([I32], [], LOCALS, body), entries: starts.map(a => (a | thumb) >>> 0), count };
}

// Looks up the region for the current pc and calls it. `shadow` is a first level table with one pointer per 4 KB of
// library space to a block of 2048 entries (one u32 per halfword), allocated when code of that page is translated.
export function dispatcherBytes(lo, size, shadow) {
  const c = new Code();
  c.op(0x03, 0x40);
  c.get(0).load(0x28, CTX.PC).i32(lo).op(0x6b).tee(1).i32(size).op(0x4f, 0x04, 0x40).i32(1).op(0x0f, 0x0b);
  c.get(1).i32(12).op(0x76).i32(2).op(0x74).i32(shadow).op(0x6a).load(0x28).tee(2).op(0x45, 0x04, 0x40).i32(2).op(0x0f, 0x0b);
  c.get(2).get(1).i32(0xffe).op(0x71).i32(1).op(0x74).op(0x6a).load(0x28).tee(1).op(0x45, 0x04, 0x40).i32(2).op(0x0f, 0x0b);
  c.get(0).get(0).load(0x28, CTX.BUDGET).i32(1).op(0x6b).tee(2).store(0x36, CTX.BUDGET).get(2).i32(0).op(0x48, 0x04, 0x40).i32(3).op(0x0f, 0x0b);
  c.get(0).get(1).i32(16).op(0x76).store(0x36, CTX.BLOCK);
  c.get(0).get(1).i32(0xffff).op(0x71).op(0x11, 1, 0);
  c.op(0x0c, 0, 0x0b, 0x00);
  return moduleBytes([I32], [I32], [[2, I32]], c.b);
}
