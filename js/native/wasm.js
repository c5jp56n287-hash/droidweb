// Minimal WebAssembly binary writer used by the AArch64 translator.
export const I32 = 0x7f, I64 = 0x7e, F32 = 0x7d, F64 = 0x7c, V128 = 0x7b;
export class Code {
  constructor() { this.b = []; }
  op(...a) { for (let i = 0; i < a.length; i++) this.b.push(a[i]); return this; }
  u(v) { do { let x = v & 0x7f; v >>>= 7; if (v) x |= 0x80; this.b.push(x); } while (v); return this; }
  s(v) { for (;;) { const x = v & 0x7f; v >>= 7; if (v === 0 && !(x & 0x40) || v === -1 && x & 0x40) { this.b.push(x); return this; } this.b.push(x | 0x80); } }
  i32(v) { this.b.push(0x41); return this.s(v | 0); }
  i64(v) { v = BigInt.asIntN(64, BigInt(v)); this.b.push(0x42); for (;;) { const x = Number(v & 0x7fn); v >>= 7n; if (v === 0n && !(x & 0x40) || v === -1n && x & 0x40) { this.b.push(x); return this; } this.b.push(x | 0x80); } }
  f32(v) { this.b.push(0x43, ...new Uint8Array(new Float32Array([v]).buffer)); return this; }
  f64(v) { this.b.push(0x44, ...new Uint8Array(new Float64Array([v]).buffer)); return this; }
  get(i) { this.b.push(0x20); return this.u(i); }
  set(i) { this.b.push(0x21); return this.u(i); }
  tee(i) { this.b.push(0x22); return this.u(i); }
  load(op, off = 0) { this.b.push(op, 0); return this.u(off); }
  store(op, off = 0) { this.b.push(op, 0); return this.u(off); }
  v(n) { this.b.push(0xfd); return this.u(n); }
  lane(n, i) { this.v(n); this.b.push(i); return this; }
  vmem(n, off = 0) { this.v(n); this.b.push(0); return this.u(off); }
  vconst(lo, hi) { this.v(12); for (let x of [lo, hi]) for (let i = 0; i < 8; i++) { this.b.push(Number(x & 0xffn)); x >>= 8n; } return this; }
}
const str = s => [s.length, ...[...s].map(c => c.charCodeAt(0))];
const leb = v => { const c = new Code(); c.u(v); return c.b; };
// A module with one function: imports env.m (memory) and env.t (funcref table), exports "f".
export function moduleBytes(params, results, locals, body) {
  const out = [0, 97, 115, 109, 1, 0, 0, 0], sec = (id, data) => { out.push(id); for (const x of leb(data.length)) out.push(x); for (let i = 0; i < data.length; i++) out.push(data[i]); };
  sec(1, [2, 0x60, params.length, ...params, results.length, ...results, 0x60, 1, I32, 0]);
  sec(2, [2, ...str('env'), ...str('m'), 2, 0, 1, ...str('env'), ...str('t'), 1, 0x70, 0, 1]);
  sec(3, [1, 0]);
  sec(7, [1, ...str('f'), 0, 0]);
  const fn = [...leb(locals.length)]; for (const [n, t] of locals) fn.push(...leb(n), t);
  const size = fn.length + body.length + 1, code = [1, ...leb(size), ...fn]; for (let i = 0; i < body.length; i++) code.push(body[i]); code.push(0x0b);
  sec(10, code);
  return new Uint8Array(out);
}
