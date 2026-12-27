// The emulated process: one linear memory, a malloc heap, loaded libraries, translated code and host calls.
//
// ARGUMENT ACCESS FOR HOST FUNCTIONS (libc, JNI, graphics, audio ...) - two ABIs: arm64-v8a and armeabi(-v7a).
// Never assume 8 byte pointers or "floats are in s0..s7"; use:
//   m.is64, m.psize (8 | 4), m.abi          m.getPtr(addr) -> Number, m.setPtr(addr, value)   (pointers, size_t, long)
//   rt.funcs.set(name, bindHost(vm, m, 'r(args)', fn))   (bind.js; libc.js "def" does exactly this)
//       signature letters: p pointer/size_t, i int, L C "long" (fn sees a BigInt on both ABIs), l int64_t,
//       f float, d double, v void. fn(...args, t) returns the result; any number of arguments; generators may block.
//       Do not write your own t.s(n)/t.d(n) decoding: it is wrong for 32 bit (soft float, AAPCS base).
//   t.x(i) / t.xi(i): i-th argument word, valid only if all arguments are int/pointer (arm64: i < 8).
//   t.setX(0, v): int/pointer result (a BigInt is a 64 bit result).  t.call(addr, args): numbers, BigInt, {s:}, {d:}.
import { parseElf, mapElf } from './elf.js';
import { translate, dispatcherBytes, CTX, HOST } from './cpu.js';
import { parseElf32, mapElf32 } from './elf32.js';
import { translate as translate32, dispatcherBytes as dispatcherBytes32, CTX as CTX32 } from './arm32.js';

export const LIB_BASE = 0x100000, LIB_SIZE = 0x3000000;
const SHADOW = LIB_BASE + LIB_SIZE, HEAP = SHADOW + LIB_SIZE, HOSTBASE = 0xf0000000;
export class NativeError extends Error { }

export class Machine {
  constructor(pages, abi = 'arm64-v8a') {
    this.abi = abi; this.is64 = abi === 'arm64-v8a'; this.psize = this.is64 ? 8 : 4; pages ||= this.is64 ? 8192 : 6144;
    let memory; for (; !memory; pages >>= 1) try { memory = new WebAssembly.Memory({ initial: pages, maximum: pages }); } catch (e) { if (pages < 2048) throw e; }
    this.memory = memory; const buf = memory.buffer; this.size = buf.byteLength;
    this.u8 = new Uint8Array(buf); this.i8 = new Int8Array(buf); this.u16 = new Uint16Array(buf); this.i16 = new Int16Array(buf); this.u32 = new Uint32Array(buf); this.i32 = new Int32Array(buf);
    this.f32 = new Float32Array(buf); this.f64 = new Float64Array(buf); this.i64 = new BigInt64Array(buf); this.u64 = new BigUint64Array(buf); this.dv = new DataView(buf);
    this.table = new WebAssembly.Table({ element: 'anyfunc', initial: 256, maximum: 65535 }); this.nfunc = 1;
    // 32 bit: more room for libraries (games bring tens of megabytes), and a two level table of translated code
    this.libSize = this.is64 ? LIB_SIZE : Math.min(96 << 20, this.size / 3 & ~0xfffff);
    this.shadow = this.is64 ? SHADOW : LIB_BASE + this.libSize; const heap = this.is64 ? HEAP : this.shadow + (1 << 20);
    const disp = new WebAssembly.Instance(new WebAssembly.Module((this.is64 ? dispatcherBytes : dispatcherBytes32)(LIB_BASE, this.libSize, this.shadow)), { env: { m: memory, t: this.table } });
    this.dispatch = disp.exports.f;
    this.libs = []; this.libTop = LIB_BASE; this.hosts = []; this.hostByName = new Map(); this.compiledBytes = 0; this.compileTime = 0; this.instructions = 0; this.tlsSize = 0x200;
    // heap: size classes with free lists
    this.brk = heap; this.free_ = new Map(); this.sizes = new Map();
    this.enc = new TextEncoder(); this.dec = new TextDecoder();
    this.retStub = this.host('(return)', null);
  }
  // ---- pointers, size_t and long of the guest ----
  getPtr(a) { return this.is64 ? Number(this.dv.getBigUint64(a, true)) : this.dv.getUint32(a, true); }
  setPtr(a, v) { if (this.is64) this.dv.setBigUint64(a, BigInt.asUintN(64, BigInt(v)), true); else this.dv.setUint32(a, typeof v === 'bigint' ? Number(BigInt.asUintN(32, v)) : v, true); }
  newThread(stackSize) { return new (this.is64 ? Thread : Thread32)(this, stackSize); }
  // ---- heap ----
  malloc(n, align = 16) {
    n = Math.max(16, n + 15 & ~15); if (n > 4096) n = n + 4095 & ~4095; else if (n > 256) n = 1 << 32 - Math.clz32(n - 1);
    if (align <= 16) { const list = this.free_.get(n); if (list && list.length) { const p = list.pop(); this.sizes.set(p, n); return p; } }
    let p = this.brk; if (align > 16) p = Math.ceil(p / align) * align;
    if (p + n > this.size) return 0;
    this.brk = p + n; this.sizes.set(p, n); return p;
  }
  calloc(n) { const p = this.malloc(n); if (p) this.u8.fill(0, p, p + n); return p; }
  free(p) { if (!p) return; const n = this.sizes.get(p); if (n === undefined) throw new NativeError(`free(): invalid or already freed pointer 0x${p.toString(16)}`); this.sizes.delete(p); let l = this.free_.get(n); if (!l) this.free_.set(n, l = []); l.push(p); }
  realloc(p, n) { if (!p) return this.malloc(n); const old = this.sizes.get(p); if (old === undefined) throw new NativeError('realloc(): invalid pointer'); if (n <= old && n > old >> 1) return p; const q = this.malloc(n); if (!q) return 0; this.u8.copyWithin(q, p, p + Math.min(old, n)); this.free(p); return q; }
  // ---- strings ----
  strlen(p) { const u = this.u8; let e = p; while (u[e]) e++; return e - p; }
  bytes(p, n) { return this.u8.subarray(p, p + n); }
  cstr(p) { if (!p) return null; return this.dec.decode(this.u8.subarray(p, p + this.strlen(p))); }
  // NUL terminated UTF-8 copy of a string in the heap
  str(s) { const b = this.enc.encode(s), p = this.malloc(b.length + 1); this.u8.set(b, p); this.u8[p + b.length] = 0; return p; }
  putStr(p, s, max) { const b = this.enc.encode(s), n = Math.min(b.length, max - 1); if (max > 0) { this.u8.set(b.subarray(0, n), p); this.u8[p + n] = 0; } return b.length; }
  // ---- host functions ----
  // Returns the guest address that, when jumped to, runs fn(thread).
  host(name, fn) { const a = HOSTBASE + this.hosts.length * 16; this.hosts.push({ name, fn }); return a; }
  import(name, fn) { let a = this.hostByName.get(name); if (a === undefined) this.hostByName.set(name, a = this.host(name, fn)); return a; }
  // ---- loading ----
  load(u8, name, resolve) {
    const e = (this.is64 ? parseElf : parseElf32)(u8, name), base = this.libTop;
    if (base + e.size > LIB_BASE + this.libSize) throw new NativeError(`dlopen failed: "${name}" does not fit into the ${this.libSize >> 20} MB reserved for native code`);
    const lib = (this.is64 ? mapElf : mapElf32)(e, this.u8, base); this.libTop = base + (e.size + 0x10fff & ~0xfff);
    if (lib.tls) { const a = Math.max(16, lib.tls.align); lib.tls.offset = Math.ceil(this.tlsSize / a) * a; this.tlsSize = lib.tls.offset + lib.tls.memsz; }
    this.libs.push(lib); return lib;
  }
  relocate(lib, resolve) {
    if (!this.is64) return this.relocate32(lib, resolve);
    const dv = this.dv, tlsdesc = this.import('(tlsdesc)', t => { t.setX(0, this.u32[(t.x(0) >>> 2) + 2]); });
    for (const [off, type, sym, addend] of lib.rela) {
      const at = lib.base + off, s = lib.syms[sym]; let v = 0;
      if (sym && type !== 1028 && type !== 1029 && type !== 1030 && type !== 1031) {
        v = s.shndx && s.bind === 0 ? lib.base + s.value : resolve(s.name, s, lib);
        if (!v && s.shndx) v = lib.base + s.value;
      }
      if (type === 1027) dv.setBigUint64(at, BigInt(lib.base + addend), true);
      else if (type === 257 || type === 1025 || type === 1026) dv.setBigUint64(at, v ? BigInt(v) + BigInt(addend) : 0n, true);
      else if (type === 1028) dv.setBigUint64(at, 1n, true);
      else if (type === 1029) dv.setBigUint64(at, BigInt((sym ? s.value : 0) + addend), true);
      else if (type === 1030 || type === 1031) {
        const def = !sym || s.shndx ? lib : this.libs.find(l => l.exports.has(s.name) && l.tls);
        const off2 = def.tls.offset + (sym ? def === lib ? s.value : def.exports.get(s.name) : 0) + addend;
        if (type === 1030) dv.setBigUint64(at, BigInt(off2), true); else { dv.setBigUint64(at, BigInt(tlsdesc), true); dv.setBigUint64(at + 8, BigInt(off2), true); }
      } else if (type !== 0) throw new NativeError(`dlopen failed: "${lib.name}" uses relocation type ${type}, which is not supported`);
    }
    lib.rela = null;
  }
  shadowSlot(pc) {
    const off = (pc & ~1) - LIB_BASE, dir = (this.shadow >>> 2) + (off >>> 12); let page = this.u32[dir];
    if (!page) { page = this.calloc(8192); if (!page) throw new NativeError('out of native memory'); this.u32[dir] = page; }
    return page + (off & 0xffe) * 2;
  }
  relocate32(lib, resolve) {
    const dv = this.dv, get = a => dv.getUint32(a, true), set = (a, v) => dv.setUint32(a, v >>> 0, true);
    for (const [off, type, sym] of lib.rel) {
      const at = lib.base + off, s = lib.syms[sym]; let v = 0;
      if (sym && type !== 17 && type !== 18 && type !== 19) { // TLS types are resolved below
        v = s.shndx && s.bind === 0 ? lib.base + s.value : resolve(s.name, s, lib);
        if (!v && s.shndx) v = lib.base + s.value;
      }
      if (type === 23) set(at, get(at) + lib.base); // RELATIVE
      else if (type === 21 || type === 22) set(at, v); // GLOB_DAT, JUMP_SLOT
      else if (type === 2) set(at, v + get(at)); // ABS32
      else if (type === 3) set(at, v + get(at) - at); // REL32
      else if (type === 17) set(at, this.libs.indexOf(!sym || s.shndx ? lib : this.libs.find(l => l.exports.has(s.name) && l.tls)) + 1); // module number for __tls_get_addr
      else if (type === 18) set(at, (sym ? s.shndx ? s.value : this.libs.find(l => l.exports.has(s.name) && l.tls).exports.get(s.name) : 0) + get(at));
      else if (type === 19) { const def = !sym || s.shndx ? lib : this.libs.find(l => l.exports.has(s.name) && l.tls); set(at, def.tls.offset + (sym ? def === lib ? s.value : def.exports.get(s.name) : 0) + get(at)); }
      else if (type !== 0) throw new NativeError(`dlopen failed: "${lib.name}" uses relocation type ${type}, which is not supported`);
    }
    lib.rel = null;
  }
  // ---- translated code ----
  compile(pc) {
    const thumb = this.is64 ? 0 : pc & 1, code = (pc - thumb) >>> 0;
    const lib = this.libs.find(l => code >= l.base && code < l.base + l.size);
    const seg = lib && lib.exec.find(s => code >= lib.base + s.vaddr && code < lib.base + s.vaddr + s.memsz);
    if (!seg || !thumb && pc & 3) throw new NativeError(`SIGSEGV: jump to non-executable address 0x${pc.toString(16)}`);
    if (this.nfunc >= 65535) throw new NativeError('too many translated code regions');
    const t0 = performance.now(), lo = lib.base + seg.vaddr, r = this.is64 ? translate(this.u32, pc, lo, lo + seg.memsz) : translate32(this.u32, this.u16, pc, lo, lo + seg.memsz);
    let inst;
    try { inst = new WebAssembly.Instance(new WebAssembly.Module(r.bytes), { env: { m: this.memory, t: this.table } }); }
    catch (e) { throw new NativeError(`translator produced invalid code at ${this.where(pc)}: ${e.message}`); }
    const idx = this.nfunc++; if (idx >= this.table.length) this.table.grow(Math.min(256, 65535 - this.table.length));
    this.table.set(idx, inst.exports.f);
    for (let i = 0; i < r.entries.length; i++) { const at = (this.is64 ? r.entries[i] - LIB_BASE + SHADOW : this.shadowSlot(r.entries[i])) >>> 2; if (!this.u32[at] || r.entries[i] === pc) this.u32[at] = (i << 16 | idx) >>> 0; }
    this.instructions += r.count; this.compiledBytes += r.bytes.length; this.compileTime += performance.now() - t0;
  }
  where(pc) {
    const lib = this.libs.find(l => pc >= l.base && pc < l.base + l.size); if (!lib) return '0x' + pc.toString(16);
    let best = '', at = -1; for (const s of lib.syms) if (s.type === 2 && s.shndx) { const a = lib.base + s.value; if (a <= pc && a > at) { at = a; best = s.name; } }
    return `${lib.name}+0x${(pc - lib.base).toString(16)}${best ? ` (${best}+${pc - at})` : ''}`;
  }
}

// One guest thread: its registers and stack.
export class Thread {
  constructor(m, stackSize = 1 << 20) {
    if (!m.is64 && new.target === Thread) return new Thread32(m, stackSize);
    this.m = m; this.ctx = m.calloc(CTX.SIZE); this.stack = m.malloc(stackSize, 4096); this.stackSize = stackSize;
    if (!this.ctx || !this.stack) throw new NativeError('out of native memory');
    const tp = m.calloc(Math.max(0x1000, m.tlsSize + 0x800)); this.tp = tp; this.tlsDone = 0;
    this.initRegs(tp);
    this.sp = this.stack + stackSize - 64; this.depth = 0;
  }
  initRegs(tp) { const m = this.m; m.i64[(this.ctx + CTX.TPIDR) >> 3] = BigInt(tp); m.i64[(tp + 0x28) >> 3] = 0x5a17c0de9e3779b9n; } // stack guard
  get lr() { return this.x(30); }
  initTls() { const m = this.m; for (; this.tlsDone < m.libs.length; this.tlsDone++) { const t = m.libs[this.tlsDone].tls; if (t) { if (t.offset + t.memsz > m.sizes.get(this.tp)) throw new NativeError('thread local storage of the libraries is too large'); m.u8.copyWithin(this.tp + t.offset, t.image, t.image + t.filesz); } } }
  dispose() { this.m.free(this.ctx); this.m.free(this.stack); this.m.free(this.tp); }
  // registers: x(i) reads the low 32 bits (pointers, int), x64 the whole register
  x(i) { return this.m.u32[(this.ctx >> 2) + i * 2]; }
  xi(i) { return this.m.i32[(this.ctx >> 2) + i * 2]; }
  x64(i) { return this.m.i64[(this.ctx >> 3) + i]; }
  setX(i, v) { const a = (this.ctx >> 3) + i; if (typeof v === 'bigint') this.m.i64[a] = v; else { this.m.u32[a * 2] = v; this.m.u32[a * 2 + 1] = v < 0 ? 0xffffffff : Math.floor(v / 4294967296); } }
  d(i) { return this.m.f64[(this.ctx + CTX.V + i * 16) >> 3]; }
  s(i) { return this.m.f32[(this.ctx + CTX.V + i * 16) >> 2]; }
  setD(i, v) { const a = (this.ctx + CTX.V + i * 16) >> 3; this.m.f64[a] = v; this.m.i64[a + 1] = 0n; }
  setS(i, v) { const a = (this.ctx + CTX.V + i * 16) >> 2; this.m.f32[a] = v; this.m.u32[a + 1] = this.m.u32[a + 2] = this.m.u32[a + 3] = 0; }
  get spReg() { return this.m.u32[(this.ctx + CTX.SP) >> 2]; }
  set spReg(v) { this.m.i64[(this.ctx + CTX.SP) >> 3] = BigInt(v); }
  get pc() { return this.m.u32[(this.ctx + CTX.PC) >> 2]; }
  set pc(v) { this.m.i64[(this.ctx + CTX.PC) >> 3] = BigInt(v); }

  // Runs guest code until it returns to the return stub. A generator: it yields when the thread blocks
  // or has used up its time slice (yield value 'slice').
  *run() {
    const m = this.m, ctx = this.ctx, budget = (ctx + CTX.BUDGET) >> 2, ret = m.retStub;
    m.i32[budget] = 100000;
    for (;;) {
      let why;
      try { why = m.dispatch(ctx); }
      catch (e) { if (e instanceof WebAssembly.RuntimeError) throw new NativeError(`SIGSEGV in ${m.where(this.pc)}: ${e.message}`); throw e; }
      if (why === 2) { m.compile(this.pc); continue; }
      if (why === 3) { m.i32[budget] = 100000; yield 'slice'; continue; }
      const pc = this.pc;
      if (pc === ret) return;
      if (pc >= HOSTBASE && pc < HOSTBASE + m.hosts.length * 16) {
        const h = m.hosts[(pc - HOSTBASE) >>> 4], lr = this.lr;
        const r = h.fn(this);
        if (r && r.next) yield* r;
        if (this.pc === pc) this.pc = lr; // longjmp and friends set their own target
        continue;
      }
      if (pc === HOST.SVC) { this.pc = m.u32[(ctx + CTX.SVC) >> 2]; const r = m.syscall?.(this); if (r && r.next) yield* r; continue; }
      if (pc === HOST.TRAP && !m.is64) { const at = m.u32[(ctx + CTX.SVC) >> 2], a = at >>> 1, w = m.u16[a] >= 0xe800 || at & 2 ? m.u16[a].toString(16).padStart(4, '0') + ' ' + m.u16[a + 1].toString(16).padStart(4, '0') : m.u32[at >>> 2].toString(16).padStart(8, '0'); throw new NativeError(`SIGILL: instruction ${w} at ${m.where(at)} is not supported (or abort)`); }
      if (pc === HOST.TRAP) { const at = m.u32[(ctx + CTX.SVC) >> 2], w = m.u32[at >>> 2]; throw new NativeError((w & 0xffe0001f) === 0xd4200000 >>> 0 || w === 0 ? `SIGTRAP in ${m.where(at)} (abort)` : `SIGILL: instruction 0x${w.toString(16).padStart(8, '0')} at ${m.where(at)} is not supported`); }
      throw new NativeError(`SIGSEGV: jump to 0x${pc.toString(16)}`);
    }
  }
  // Calls a guest function: integer/pointer arguments in x0..x7 and on the stack, floats as {s:}/{d:}.
  *call(addr, args = []) {
    this.initTls();
    const m = this.m, saved = this.depth ? m.u8.slice(this.ctx, this.ctx + CTX.SIZE) : null;
    let sp = (saved ? this.spReg - 512 : this.sp) & ~15, ni = 0, nf = 0; const stack = [];
    for (const a of args) {
      if (a !== null && typeof a === 'object') { if (nf < 8) a.d !== undefined ? this.setD(nf++, a.d) : this.setS(nf++, a.s); else stack.push(a.d !== undefined ? m.f64 : m.f32, a.d ?? a.s); }
      else if (ni < 8) this.setX(ni++, a); else stack.push(m.i64, typeof a === 'bigint' ? a : BigInt(Math.trunc(a)));
    }
    sp = sp - (stack.length * 4 + 16) & ~15;
    for (let i = 0; i < stack.length; i += 2) { const view = stack[i]; view[(sp + i * 4) / view.BYTES_PER_ELEMENT] = stack[i + 1]; }
    this.spReg = sp; this.setX(29, 0); this.setX(30, m.retStub); this.pc = addr; this.depth++;
    try { yield* this.run(); const r = { x: this.x64(0), w: this.xi(0), u: this.x(0), s: this.s(0), d: this.d(0) }; return r; }
    finally { this.depth--; if (saved) m.u8.set(saved, this.ctx); }
  }
  // Synchronous call for code that cannot block (tests, static constructors, callbacks of qsort).
  callSync(addr, args) { const g = this.call(addr, args); for (let n = 0; ; n++) { const r = g.next(); if (r.done) return r.value; if (r.value !== 'slice') throw new NativeError('native code tried to block inside a context that cannot wait'); if (n > 200000) throw new NativeError('native code does not return (endless loop?)'); } }
}

// A guest thread of a 32 bit ARM process. Arguments are words: r0..r3, then the stack.
export const scratch = new DataView(new ArrayBuffer(8));
class Thread32 extends Thread {
  initRegs(tp) { this.m.u32[(this.ctx + CTX32.TPIDR) >> 2] = tp; }
  get lr() { return this.m.u32[(this.ctx >> 2) + 14]; }
  // address of argument word i
  at(i) { return i < 4 ? (this.ctx >> 2) + i : (this.spReg >>> 2) + i - 4; }
  x(i) { return this.m.u32[this.at(i)]; }
  xi(i) { return this.m.i32[this.at(i)]; }
  fw(i) { return this.m.f32[this.at(i)]; }
  ll(i) { return BigInt.asIntN(64, BigInt(this.x(i)) | BigInt(this.x(i + 1)) << 32n); }
  dw(i) { const dv = scratch; dv.setUint32(0, this.x(i), true); dv.setUint32(4, this.x(i + 1), true); return dv.getFloat64(0, true); }
  x64(i) { return this.ll(i * 2); }
  setX(i, v) { const a = (this.ctx >> 2) + i; if (typeof v === 'bigint') { this.m.u32[a] = Number(v & 0xffffffffn); this.m.u32[a + 1] = Number(v >> 32n & 0xffffffffn); } else this.m.u32[a] = v; }
  // results of floating point type come in core registers (soft float ABI)
  s() { return this.m.f32[this.ctx >> 2]; }
  d() { return this.m.dv.getFloat64(this.ctx, true); }
  setS(i, v) { this.m.f32[this.ctx >> 2] = v; }
  setD(i, v) { this.m.dv.setFloat64(this.ctx, v, true); }
  get spReg() { return this.m.u32[(this.ctx >> 2) + 13]; }
  set spReg(v) { this.m.u32[(this.ctx >> 2) + 13] = v; }
  get pc() { return this.m.u32[(this.ctx + CTX32.PC) >> 2]; }
  set pc(v) { this.m.u32[(this.ctx + CTX32.PC) >> 2] = v; }
  *call(addr, args = []) {
    this.initTls();
    const m = this.m, saved = this.depth ? m.u8.slice(this.ctx, this.ctx + CTX32.SIZE) : null, words = [], dv = m.dv;
    const wide = (lo, hi) => { if (words.length & 1) words.push(0); words.push(lo, hi); };
    for (const a of args) {
      if (typeof a === 'bigint') wide(Number(a & 0xffffffffn), Number(a >> 32n & 0xffffffffn));
      else if (a !== null && typeof a === 'object') {
        if (a.d !== undefined) { const f = new Uint32Array(new Float64Array([a.d]).buffer); wide(f[0], f[1]); }
        else words.push(new Uint32Array(new Float32Array([a.s]).buffer)[0]);
      } else words.push(a >>> 0);
    }
    let sp = (saved ? this.spReg - 512 : this.sp) & ~7;
    sp = sp - Math.max(0, words.length - 4) * 4 & ~7;
    words.forEach((w, i) => { if (i < 4) this.setX(i, w >>> 0); else dv.setUint32(sp + (i - 4) * 4, w, true); });
    this.spReg = sp; this.setX(11, 0); this.setX(14, m.retStub); this.pc = addr; this.depth++;
    try { yield* this.run(); const r = { x: this.ll(0), w: this.xi(0), u: this.x(0), s: this.s(), d: this.d() }; return r; }
    finally { this.depth--; if (saved) m.u8.set(saved, this.ctx); }
  }
}
