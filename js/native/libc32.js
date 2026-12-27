// What only 32 bit ARM code imports: the __aeabi_* helpers (libc.so and libm.so export libgcc's on ARM), the
// unwinder's index table lookup, setjmp on the ARM register set, old Bionic atomics and tables, system calls.
import { NativeError } from './machine.js';
import { CTX } from './arm32.js';

export function installLibc32(rt, { def, alias, dataSym, funcs }) {
  const m = rt.machine, vm = rt.vm;
  const copy = (d, s, n) => { m.u8.copyWithin(d, s, s + n); };
  for (const x of ['', '4', '8']) {
    def('__aeabi_memcpy' + x, 'v(ppp)', copy); def('__aeabi_memmove' + x, 'v(ppp)', copy);
    def('__aeabi_memset' + x, 'v(ppi)', (d, n, c) => { m.u8.fill(c, d, d + n); });
    def('__aeabi_memclr' + x, 'v(pp)', (d, n) => { m.u8.fill(0, d, d + n); });
  }
  def('__aeabi_atexit', 'i(ppp)', () => 0);

  // integers
  const idiv = (a, b) => b ? a / b | 0 : 0, udiv = (a, b) => b ? (a >>> 0) / (b >>> 0) >>> 0 : 0;
  def('__aeabi_idiv', 'i(ii)', idiv); def('__aeabi_uidiv', 'i(pp)', udiv); def('__divsi3', 'i(ii)', idiv); def('__udivsi3', 'i(pp)', udiv);
  def('__modsi3', 'i(ii)', (a, b) => b ? a % b : a); def('__umodsi3', 'i(pp)', (a, b) => b ? a % b : a);
  funcs.set('__aeabi_idivmod', t => { const a = t.xi(0), b = t.xi(1), q = idiv(a, b); t.setX(0, q); t.setX(1, a - Math.imul(q, b)); });
  funcs.set('__aeabi_uidivmod', t => { const a = t.x(0), b = t.x(1), q = udiv(a, b); t.setX(0, q); t.setX(1, a - Math.imul(q, b)); });
  const ll = (t, i, signed) => signed ? t.ll(i) : BigInt.asUintN(64, t.ll(i));
  for (const [name, signed] of [['__aeabi_ldivmod', true], ['__aeabi_uldivmod', false]]) funcs.set(name, t => {
    const a = ll(t, 0, signed), b = ll(t, 2, signed), q = b ? a / b : 0n; t.setX(0, q); t.setX(2, a - q * b);
  });
  def('__aeabi_lmul', 'l(ll)', (a, b) => a * b); def('__muldi3', 'l(ll)', (a, b) => a * b);
  def('__divdi3', 'l(ll)', (a, b) => b ? a / b : 0n); def('__moddi3', 'l(ll)', (a, b) => b ? a % b : a);
  const u = v => BigInt.asUintN(64, v);
  def('__udivdi3', 'l(ll)', (a, b) => u(b) ? u(a) / u(b) : 0n); def('__umoddi3', 'l(ll)', (a, b) => u(b) ? u(a) % u(b) : u(a));
  def('__aeabi_llsl', 'l(li)', (a, n) => a << BigInt(n & 63)); def('__aeabi_lasr', 'l(li)', (a, n) => a >> BigInt(n & 63)); def('__aeabi_llsr', 'l(li)', (a, n) => u(a) >> BigInt(n & 63));
  alias('__ashldi3', '__aeabi_llsl'); alias('__ashrdi3', '__aeabi_lasr'); alias('__lshrdi3', '__aeabi_llsr');
  def('__aeabi_lcmp', 'i(ll)', (a, b) => a < b ? -1 : a > b ? 1 : 0); def('__aeabi_ulcmp', 'i(ll)', (a, b) => u(a) < u(b) ? -1 : u(a) > u(b) ? 1 : 0);

  // floating point in core registers
  const fr = Math.fround;
  for (const [c, ty, round] of [['f', 'f', fr], ['d', 'd', x => x]]) {
    const bin = `${ty}(${ty}${ty})`;
    def(`__aeabi_${c}add`, bin, (a, b) => round(a + b)); def(`__aeabi_${c}sub`, bin, (a, b) => round(a - b)); def(`__aeabi_${c}rsub`, bin, (a, b) => round(b - a));
    def(`__aeabi_${c}mul`, bin, (a, b) => round(a * b)); def(`__aeabi_${c}div`, bin, (a, b) => round(a / b));
    for (const [n, f] of [['eq', (a, b) => a === b], ['lt', (a, b) => a < b], ['le', (a, b) => a <= b], ['ge', (a, b) => a >= b], ['gt', (a, b) => a > b], ['un', (a, b) => a !== a || b !== b]]) def(`__aeabi_${c}cmp${n}`, `i(${ty}${ty})`, (a, b) => f(a, b) ? 1 : 0);
    const big = x => Number.isFinite(x) ? BigInt(Math.trunc(x)) : x > 0 ? 1n << 70n : x < 0 ? -(1n << 70n) : 0n;
    def(`__aeabi_${c}2iz`, `i(${ty})`, x => x !== x ? 0 : Math.max(-2147483648, Math.min(2147483647, Math.trunc(x))));
    def(`__aeabi_${c}2uiz`, `i(${ty})`, x => x > 0 ? Math.min(4294967295, Math.trunc(x)) : 0);
    def(`__aeabi_${c}2lz`, `l(${ty})`, x => { const v = big(x), max = (1n << 63n) - 1n; return v > max ? max : v < -max - 1n ? -max - 1n : v; });
    def(`__aeabi_${c}2ulz`, `l(${ty})`, x => { const v = big(x), max = (1n << 64n) - 1n; return v > max ? max : v < 0n ? 0n : v; });
    def(`__aeabi_i2${c}`, `${ty}(i)`, x => round(x)); def(`__aeabi_ui2${c}`, `${ty}(p)`, x => round(x));
    def(`__aeabi_l2${c}`, `${ty}(l)`, x => round(Number(x))); def(`__aeabi_ul2${c}`, `${ty}(l)`, x => round(Number(u(x))));
  }
  def('__aeabi_f2d', 'd(f)', x => x); def('__aeabi_d2f', 'f(d)', x => fr(x));

  // ---- exception unwinding: the .ARM.exidx table of the library that holds pc ----
  const findExidx = (pc, pcount) => {
    const l = m.libs.find(l => pc >= l.base && pc < l.base + l.size);
    if (pcount) m.u32[pcount >>> 2] = l?.exidx ? l.exidx.count : 0;
    return l?.exidx ? l.exidx.at : 0;
  };
  def('__gnu_Unwind_Find_exidx', 'p(pp)', findExidx); def('dl_unwind_find_exidx', 'p(pp)', findExidx);

  def('__tls_get_addr', 'p(p)', (p, t) => t.tp + m.libs[m.u32[p >>> 2] - 1].tls.offset + m.u32[(p >>> 2) + 1]);

  // ---- setjmp: r4-r11, sp, lr, d8-d15 ----
  const save = t => { const b = t.x(0) >>> 2, c = t.ctx >>> 2; for (let i = 0; i < 8; i++) m.u32[b + i] = m.u32[c + 4 + i]; m.u32[b + 8] = m.u32[c + 13]; m.u32[b + 9] = m.u32[c + 14]; m.u8.copyWithin((b + 10) * 4, t.ctx + CTX.Q + 64, t.ctx + CTX.Q + 128); t.setX(0, 0); };
  const jump = t => { const b = t.x(0) >>> 2, c = t.ctx >>> 2, v = t.xi(1); for (let i = 0; i < 8; i++) m.u32[c + 4 + i] = m.u32[b + i]; m.u32[c + 13] = m.u32[b + 8]; m.u32[c + 14] = m.u32[b + 9]; m.u8.copyWithin(t.ctx + CTX.Q + 64, (b + 10) * 4, (b + 10) * 4 + 64); t.setX(0, v || 1); t.pc = m.u32[b + 9]; };
  for (const n of ['setjmp', '_setjmp', 'sigsetjmp']) funcs.set(n, save);
  for (const n of ['longjmp', '_longjmp', 'siglongjmp']) funcs.set(n, jump);

  // ---- old Bionic ----
  def('__atomic_cmpxchg', 'i(iip)', (o, n, p) => { if (m.i32[p >>> 2] !== o) return 1; m.i32[p >>> 2] = n; return 0; });
  def('__atomic_swap', 'i(ip)', (n, p) => { const o = m.i32[p >>> 2]; m.i32[p >>> 2] = n; return o; });
  def('__atomic_inc', 'i(p)', p => m.i32[p >>> 2]++); def('__atomic_dec', 'i(p)', p => m.i32[p >>> 2]--);
  for (const [name, f] of [['_tolower_tab_', c => c >= 65 && c <= 90 ? c + 32 : c], ['_toupper_tab_', c => c >= 97 && c <= 122 ? c - 32 : c]]) dataSym(name, 4, p => { const t = m.calloc(514); m.i16[t >>> 1] = -1; for (let c = 0; c < 256; c++) m.i16[(t >>> 1) + 1 + c] = f(c); m.setPtr(p, t); });
  dataSym('__page_size', 4, p => { m.u32[p >>> 2] = 4096; }); dataSym('__page_shift', 4, p => { m.u32[p >>> 2] = 12; });
  def('cacheflush', 'i(ppi)', () => 0);
  // HWCAP: swp half thumb fastmult vfp edsp neon vfpv3 tls vfpv4 idiva idivt
  def('getauxval', 'L(L)', k => BigInt({ 6: 4096, 16: 0x1 | 0x2 | 0x4 | 0x10 | 0x40 | 0x80 | 0x1000 | 0x2000 | 0x8000 | 0x10000 | 0x20000 | 0x40000, 26: 0, 17: 100, 23: 0, 11: 10001, 12: 10001, 13: 10001, 14: 10001 }[Number(k)] || 0));
  // ARM EABI system calls (number in r7)
  m.syscall = t => {
    const n = t.x(7);
    if (n === 224) funcs.get('gettid')(t); else if (n === 20) t.setX(0, 1000); else if (n === 1 || n === 248) throw new NativeError('exit system call'); else t.setX(0, n === 0xf0002 ? 0 : -38);
  };
  funcs.set('syscall', t => { const n = t.x(0); if (n === 224) funcs.get('gettid')(t); else if (n === 20) t.setX(0, 1000); else { t.errnoPtr ||= m.calloc(8); m.i32[t.errnoPtr >>> 2] = 38; t.setX(0, -1); } });
}
