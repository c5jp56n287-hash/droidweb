// The parts of Bionic (libc, libm, libdl, liblog, libz, libstdc++) that native code imports, written in JS.
// Signatures: "result(arguments)" with p unsigned pointer/size, i int, l 64 bit, f float, d double, v void.
import { Args, printf, scanf } from './format.js';
import { Thread, NativeError } from './machine.js';
import { bindHost } from './bind.js';
import { installLibc32 } from './libc32.js';
import { inflate } from '../zip.js';
import { Inflater } from './zstream.js';

const E = { EPERM: 1, ENOENT: 2, EINTR: 4, EIO: 5, EBADF: 9, EAGAIN: 11, ENOMEM: 12, EACCES: 13, EBUSY: 16, EEXIST: 17, ENOTDIR: 20, EISDIR: 21, EINVAL: 22, ENOSYS: 38, ENOTEMPTY: 39, ERANGE: 34, EDEADLK: 35, ETIMEDOUT: 110 };

export function installLibc(rt) {
  const m = rt.machine, vm = rt.vm, fs = vm.fs, funcs = rt.funcs, data = rt.data;
  const W = m.is64; // LP64 or ILP32 guest: pointers, size_t and long
  const def = (name, sig, fn) => { funcs.set(name, bindHost(vm, m, sig, fn)); };
  const defs = (sig, table) => { for (const k in table) def(k, sig, table[k]); };
  const alias = (a, b) => funcs.set(a, funcs.get(b));
  const variadic = (name, fixed, fn) => funcs.set(name, t => { const a = Args.call(t, fixed); t.setX(0, fn(t, a, ...Array.from({ length: fixed }, (_, i) => t.x(i)))); });
  const vlist = (name, fixed, fn) => funcs.set(name, t => t.setX(0, fn(t, Args.list(t, t.x(fixed)), ...Array.from({ length: fixed }, (_, i) => t.x(i)))));
  const u8 = () => m.u8, S = p => m.cstr(p), dv = m.dv;
  const dataSym = (name, size, init) => { const p = m.calloc(size); data.set(name, p); init?.(p); return p; };
  const errnoOf = t => t.errnoPtr ||= m.calloc(8);
  const fail = (t, e, r = -1) => { m.i32[errnoOf(t) >> 2] = E[e]; return r; };
  def('__errno', 'p()', errnoOf);

  // ---- memory and strings ----
  const copy = (d, s, n) => { m.u8.copyWithin(d, s, s + n); return d; };
  defs('p(ppp)', { memcpy: copy, memmove: copy, __memcpy_chk: copy, __memmove_chk: copy, memset: (d, c, n) => { m.u8.fill(c, d, d + n); return d; }, __memset_chk: (d, c, n) => { m.u8.fill(c, d, d + n); return d; }, memchr: (s, c, n) => { const i = m.u8.subarray(s, s + n).indexOf(c & 255); return i < 0 ? 0 : s + i; }, memrchr: (s, c, n) => { const i = m.u8.subarray(s, s + n).lastIndexOf(c & 255); return i < 0 ? 0 : s + i; }, mempcpy: (d, s, n) => copy(d, s, n) + n });
  def('__aeabi_memcpy', 'v(ppp)', copy);
  def('bzero', 'v(pp)', (d, n) => { m.u8.fill(0, d, d + n); });
  const cmp = (a, b, n, fold, str) => { const u = m.u8; for (let i = 0; i < n; i++) { let x = u[a + i], y = u[b + i]; if (fold) { if (x - 65 >>> 0 < 26) x += 32; if (y - 65 >>> 0 < 26) y += 32; } if (x !== y) return x - y; if (str && !x) break; } return 0; };
  defs('i(ppp)', { memcmp: (a, b, n) => cmp(a, b, n), strncmp: (a, b, n) => cmp(a, b, n, false, true), strncasecmp: (a, b, n) => cmp(a, b, n, true, true) });
  def('bcmp', 'i(ppp)', (a, b, n) => cmp(a, b, n));
  defs('i(pp)', { strcmp: (a, b) => cmp(a, b, Infinity, false, true), strcoll: (a, b) => cmp(a, b, Infinity, false, true), strcasecmp: (a, b) => cmp(a, b, Infinity, true, true) });
  const len = p => m.strlen(p), find = (s, c) => { const u = m.u8; for (; ; s++) { if (u[s] === (c & 255)) return s; if (!u[s]) return 0; } };
  const rfind = (s, c) => { const i = m.u8.subarray(s, s + len(s) + 1).lastIndexOf(c & 255); return i < 0 ? 0 : s + i; };
  const strcpy = (d, s) => copy(d, s, len(s) + 1), strncpy = (d, s, n) => { const l = Math.min(len(s), n); copy(d, s, l); m.u8.fill(0, d + l, d + n); return d; };
  defs('p(p)', { strlen: len, strdup: s => { const n = len(s) + 1, p = m.malloc(n); return copy(p, s, n); } });
  def('__strlen_chk', 'p(p)', len);
  defs('p(pp)', { strcpy, stpcpy: (d, s) => { const n = len(s); copy(d, s, n + 1); return d + n; }, strcat: (d, s) => { strcpy(d + len(d), s); return d; }, strchr: find, strrchr: rfind, __strchr_chk: find, __strrchr_chk: rfind,
    strstr: (h, n) => { const l = len(n); if (!l) return h; for (let p = h; u8()[p]; p++) if (!cmp(p, n, l, false, true)) return p; return 0; },
    strcasestr: (h, n) => { const l = len(n); if (!l) return h; for (let p = h; u8()[p]; p++) if (!cmp(p, n, l, true, true)) return p; return 0; },
    strpbrk: (s, set) => { const c = new Set(m.bytes(set, len(set))); for (; u8()[s]; s++) if (c.has(u8()[s])) return s; return 0; },
    strspn: (s, set) => { const c = new Set(m.bytes(set, len(set))); let n = 0; while (u8()[s + n] && c.has(u8()[s + n])) n++; return n; },
    strcspn: (s, set) => { const c = new Set(m.bytes(set, len(set))); let n = 0; while (u8()[s + n] && !c.has(u8()[s + n])) n++; return n; } });
  def('__strcpy_chk', 'p(pp)', strcpy);
  defs('p(ppp)', { strncpy, __strncpy_chk: strncpy, __strncpy_chk2: strncpy, strncat: (d, s, n) => { const l = Math.min(len(s), n), e = d + len(d); copy(e, s, l); u8()[e + l] = 0; return d; }, strlcpy: (d, s, n) => { if (n) { const l = Math.min(len(s), n - 1); copy(d, s, l); u8()[d + l] = 0; } return len(s); }, strlcat: (d, s, n) => { const a = len(d), b = len(s); if (a < n) { const l = Math.min(b, n - a - 1); copy(d + a, s, l); u8()[d + a + l] = 0; } return a + b; },
    strtok_r: (s, delim, save) => { const set = new Set(m.bytes(delim, len(delim))), u = u8(); if (!s) s = m.getPtr(save); if (!s) return 0; while (u[s] && set.has(u[s])) s++; if (!u[s]) { m.setPtr(save, 0); return 0; } let e = s; while (u[e] && !set.has(u[e])) e++; m.setPtr(save, u[e] ? e + 1 : 0); u[e] = 0; return s; } });
  def('__strcat_chk', 'p(pp)', (d, s) => { strcpy(d + len(d), s); return d; });
  def('__strncat_chk', 'p(ppp)', (d, s, n) => { const l = Math.min(len(s), n), e = d + len(d); copy(e, s, l); u8()[e + l] = 0; return d; });
  const strtokSave = dataSym('(strtok)', 8); def('strtok', 'p(pp)', (s, d, t) => { t.setX(2, strtokSave); funcs.get('strtok_r')(t); return t.x(0); });
  def('strnlen', 'p(pp)', (s, n) => { let i = 0; while (i < n && u8()[s + i]) i++; return i; });
  def('strndup', 'p(pp)', (s, n) => { let i = 0; while (i < n && u8()[s + i]) i++; const p = m.malloc(i + 1); copy(p, s, i); u8()[p + i] = 0; return p; });
  const errText = { 1: 'Operation not permitted', 2: 'No such file or directory', 5: 'I/O error', 9: 'Bad file descriptor', 12: 'Out of memory', 13: 'Permission denied', 17: 'File exists', 22: 'Invalid argument', 28: 'No space left on device' };
  const errStrings = new Map(); const strerror = e => errStrings.get(e) || errStrings.set(e, m.str(errText[e] || 'Error ' + e)).get(e);
  def('strerror', 'p(i)', strerror); def('strerror_r', 'i(ipp)', (e, p, n) => { m.putStr(p, errText[e] || 'Error ' + e, n); return 0; });

  // ---- character classes ----
  const is = re => c => c >= 0 && c < 128 && re.test(String.fromCharCode(c)) ? 1 : 0;
  defs('i(i)', { isalpha: is(/[A-Za-z]/), isdigit: is(/\d/), isalnum: is(/[A-Za-z0-9]/), isxdigit: is(/[0-9A-Fa-f]/), isspace: is(/[ \t\n\v\f\r]/), isupper: is(/[A-Z]/), islower: is(/[a-z]/), ispunct: is(/[!-/:-@[-`{-~]/), isprint: is(/[ -~]/), isgraph: is(/[!-~]/), iscntrl: is(/[\x00-\x1f\x7f]/), isblank: is(/[ \t]/), isascii: c => c >>> 0 < 128 ? 1 : 0, toupper: c => c >= 97 && c <= 122 ? c - 32 : c, tolower: c => c >= 65 && c <= 90 ? c + 32 : c });
  for (const n of ['isalpha', 'isdigit', 'isalnum', 'isxdigit', 'isspace', 'isupper', 'islower', 'ispunct', 'isprint', 'isgraph', 'iscntrl', 'isblank', 'toupper', 'tolower']) alias(n + '_l', n);
  const wis = re => c => c > 0 && c < 0x110000 && re.test(String.fromCodePoint(c)) ? 1 : 0;
  const wide = { iswalpha: wis(/\p{L}/u), iswdigit: wis(/[0-9]/), iswalnum: wis(/[\p{L}0-9]/u), iswspace: wis(/\s/), iswupper: wis(/\p{Lu}/u), iswlower: wis(/\p{Ll}/u), iswpunct: wis(/[\p{P}\p{S}]/u), iswprint: wis(/[^\p{C}]/u), iswcntrl: wis(/\p{Cc}/u), iswblank: wis(/[ \t]/), iswxdigit: wis(/[0-9A-Fa-f]/), towupper: c => c < 0 ? c : String.fromCodePoint(c).toUpperCase().codePointAt(0), towlower: c => c < 0 ? c : String.fromCodePoint(c).toLowerCase().codePointAt(0) };
  defs('i(i)', wide); for (const n in wide) alias(n + '_l', n);
  dataSym('_ctype_', 8, p => { const t = m.calloc(257); for (let c = 0; c < 128; c++) { const s = String.fromCharCode(c); m.u8[t + 1 + c] = (/[A-Z]/.test(s) ? 1 : 0) | (/[a-z]/.test(s) ? 2 : 0) | (/\d/.test(s) ? 4 : 0) | (/[ \t\n\v\f\r]/.test(s) ? 8 : 0) | (/[!-/:-@[-`{-~]/.test(s) ? 16 : 0) | (/[\x00-\x1f\x7f]/.test(s) ? 32 : 0) | (/[0-9A-Fa-f]/.test(s) ? 64 : 0) | (c === 32 ? 128 : 0); } m.setPtr(p, t); });
  def('__ctype_get_mb_cur_max', 'p()', () => 4);

  // ---- heap ----
  const oom = (t, p) => p || fail(t, 'ENOMEM', 0);
  def('malloc', 'p(p)', (n, t) => oom(t, m.malloc(n))); def('free', 'v(p)', p => m.free(p));
  def('calloc', 'p(pp)', (a, b, t) => oom(t, m.calloc(a * b))); def('realloc', 'p(pp)', (p, n, t) => oom(t, m.realloc(p, n)));
  def('memalign', 'p(pp)', (a, n) => m.malloc(n, a)); def('aligned_alloc', 'p(pp)', (a, n) => m.malloc(n, a));
  def('posix_memalign', 'i(ppp)', (r, a, n) => { const p = m.malloc(n, a); if (!p) return 12; m.setPtr(r, p); return 0; });
  def('malloc_usable_size', 'p(p)', p => m.sizes.get(p) || 0);
  // operator new / delete of libstdc++
  for (const n of ['_Znwm', '_Znam', '_ZnwmRKSt9nothrow_t', '_ZnamRKSt9nothrow_t', '_Znwj', '_Znaj', '_ZnwjRKSt9nothrow_t', '_ZnajRKSt9nothrow_t']) def(n, 'p(p)', s => m.malloc(s));
  for (const n of ['_ZdlPv', '_ZdaPv', '_ZdlPvm', '_ZdaPvm', '_ZdlPvj', '_ZdaPvj', '_ZdlPvRKSt9nothrow_t', '_ZdaPvRKSt9nothrow_t']) def(n, 'v(p)', p => m.free(p));

  // ---- numbers ----
  const parseInteger = (s, end, base) => {
    const u = m.u8; let p = s; while (/[ \t\n\v\f\r]/.test(String.fromCharCode(u[p]))) p++; let neg = false; if (u[p] === 43 || u[p] === 45) neg = u[p++] === 45;
    if ((base === 0 || base === 16) && u[p] === 48 && (u[p + 1] | 32) === 120) { p += 2; base = 16; } else if (base === 0) base = u[p] === 48 ? 8 : 10;
    let v = 0n, any = false; const B = BigInt(base);
    for (; ; p++) { const c = u[p]; const d = c >= 48 && c <= 57 ? c - 48 : (c | 32) >= 97 && (c | 32) <= 122 ? (c | 32) - 87 : 99; if (d >= base) break; v = v * B + BigInt(d); any = true; if (v > 1n << 70n) v = 1n << 70n; }
    if (end) m.setPtr(end, any ? p : s); return neg ? -v : v;
  };
  const range = (v, t, min, max) => v > max ? fail(t, 'ERANGE', max) : v < min ? fail(t, 'ERANGE', min) : v;
  const urange = (v, t, bits) => { const max = (1n << BigInt(bits)) - 1n; return v > max || v < -max ? fail(t, 'ERANGE', -1n) : BigInt.asIntN(64, BigInt.asUintN(bits, v)); };
  const LB = W ? 64 : 32, LMAX = (1n << BigInt(LB - 1)) - 1n;
  for (const n of ['strtol', 'strtol_l']) def(n, 'L(ppi)', (s, e, b, t) => range(parseInteger(s, e, b), t, -LMAX - 1n, LMAX));
  for (const n of ['strtoll', 'strtoimax', 'strtoll_l', 'strtoq']) def(n, 'l(ppi)', (s, e, b, t) => range(parseInteger(s, e, b), t, -0x8000000000000000n, 0x7fffffffffffffffn));
  for (const n of ['strtoul', 'strtoul_l']) def(n, 'L(ppi)', (s, e, b, t) => urange(parseInteger(s, e, b), t, LB));
  for (const n of ['strtoull', 'strtoumax', 'strtoull_l']) def(n, 'l(ppi)', (s, e, b, t) => urange(parseInteger(s, e, b), t, 64));
  def('atoi', 'i(p)', s => Number(BigInt.asIntN(32, parseInteger(s, 0, 10)))); def('atol', 'L(p)', s => BigInt.asIntN(64, parseInteger(s, 0, 10))); def('atoll', 'l(p)', s => BigInt.asIntN(64, parseInteger(s, 0, 10)));
  const parseFloatAt = (s, end) => {
    let p = s; while (/[ \t\n\v\f\r]/.test(String.fromCharCode(u8()[p]))) p++; let q = p; while (/[0-9A-Za-z+\-.]/.test(String.fromCharCode(u8()[q]))) q++;
    const txt = m.dec.decode(m.bytes(p, q - p)), r = /^[+-]?(0[xX][0-9a-fA-F]+(\.[0-9a-fA-F]*)?([pP][+-]?\d+)?|infinity|inf|nan|(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?)/i.exec(txt);
    if (end) m.setPtr(end, r ? p + r[0].length : s); if (!r) return 0;
    const sign = r[0][0] === '-' ? -1 : 1, x = r[0].replace(/^[+-]/, '').toLowerCase();
    if (x.startsWith('0x')) { const [mant, ex = '0'] = x.slice(2).split('p'), [a, b = ''] = mant.split('.'); return sign * (parseInt(a + b, 16) / 16 ** b.length) * 2 ** +ex; }
    return sign * (x.startsWith('inf') ? Infinity : x === 'nan' ? NaN : Number(x));
  };
  def('strtod', 'd(pp)', parseFloatAt); alias('strtod_l', 'strtod'); def('strtof', 'f(pp)', parseFloatAt); alias('strtof_l', 'strtof');
  def('atof', 'd(p)', s => parseFloatAt(s, 0));
  def('abs', 'i(i)', x => Math.abs(x) | 0); def('labs', 'L(L)', x => x < 0n ? -x : x); def('llabs', 'l(l)', x => x < 0n ? -x : x);
  let seed = 1n; const rand = () => { seed = (seed * 6364136223846793005n + 1n) & 0xffffffffffffffffn; return Number(seed >> 33n); };
  def('rand', 'i()', rand); alias('random', 'rand'); alias('lrand48', 'rand'); def('srand', 'v(p)', s => { seed = BigInt(s); }); alias('srandom', 'srand'); alias('srand48', 'srand');
  def('rand_r', 'i(p)', p => { const x = Math.imul(m.u32[p >> 2], 1103515245) + 12345 >>> 0; m.u32[p >> 2] = x; return x >>> 1; });
  def('drand48', 'd()', () => Math.random()); def('arc4random', 'i()', () => Math.random() * 4294967296 | 0);
  def('arc4random_buf', 'v(pp)', (p, n) => { for (let i = 0; i < n; i += 65536) crypto.getRandomValues(m.u8.subarray(p + i, p + Math.min(n, i + 65536))); });
  def('arc4random_uniform', 'i(p)', n => Math.floor(Math.random() * n));
  def('qsort', 'v(pppp)', function* (base, n, size, cmpf, t) {
    const tmp = m.u8.slice(base, base + n * size), scratch = m.malloc(n * size); m.u8.set(tmp, scratch);
    const order = [...Array(n).keys()].sort((a, b) => t.callSync(cmpf, [scratch + a * size, scratch + b * size]).w);
    for (let i = 0; i < n; i++) m.u8.copyWithin(base + i * size, scratch + order[i] * size, scratch + order[i] * size + size); m.free(scratch);
  });
  def('bsearch', 'p(ppppp)', function* (key, base, n, size, cmpf, t) { let lo = 0, hi = n; while (lo < hi) { const mid = lo + hi >> 1, r = t.callSync(cmpf, [key, base + mid * size]).w; if (!r) return base + mid * size; if (r < 0) hi = mid; else lo = mid + 1; } return 0; });

  // ---- math ----
  const M1 = { sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan, sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh, asinh: Math.asinh, acosh: Math.acosh, atanh: Math.atanh, exp: Math.exp, expm1: Math.expm1, log: Math.log, log10: Math.log10, log2: Math.log2, log1p: Math.log1p, sqrt: Math.sqrt, cbrt: Math.cbrt, ceil: Math.ceil, floor: Math.floor, trunc: Math.trunc, fabs: Math.abs, exp2: x => 2 ** x,
    round: x => x < 0 ? -Math.floor(-x + 0.49999999999999994) : Math.floor(x + 0.49999999999999994), rint: x => { const r = Math.round(x); return Math.abs(x % 1) === 0.5 && r % 2 ? r - 1 : r; }, logb: x => Math.floor(Math.log2(Math.abs(x))), erf: x => { const t = 1 / (1 + 0.5 * Math.abs(x)), y = 1 - t * Math.exp(-x * x - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))))); return x >= 0 ? y : -y; } };
  M1.nearbyint = M1.rint; M1.erfc = x => 1 - M1.erf(x);
  M1.lgamma = x => { if (x < 0.5) return Math.log(Math.abs(Math.PI / Math.sin(Math.PI * x))) - M1.lgamma(1 - x); x--; const g = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7]; let a = g[0]; for (let i = 1; i < 9; i++) a += g[i] / (x + i); const w = x + 7.5; return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(w) - w + Math.log(a); };
  M1.tgamma = x => x < 0.5 ? Math.PI / (Math.sin(Math.PI * x) * M1.tgamma(1 - x)) : Math.exp(M1.lgamma(x));
  const fmod = (a, b) => a % b, copysign = (a, b) => (b < 0 || Object.is(b, -0)) ? -Math.abs(a) : Math.abs(a);
  const M2 = { atan2: Math.atan2, pow: Math.pow, fmod, hypot: Math.hypot, copysign, fdim: (a, b) => a > b ? a - b : a <= b ? 0 : NaN, fmax: (a, b) => a !== a ? b : b !== b ? a : Math.max(a, b), fmin: (a, b) => a !== a ? b : b !== b ? a : Math.min(a, b), remainder: (a, b) => { const q = a / b; return a - b * M1.rint(q); } };
  for (const k in M1) { def(k, 'd(d)', M1[k]); def(k + 'f', 'f(f)', M1[k]); }
  for (const k in M2) { def(k, 'd(dd)', M2[k]); def(k + 'f', 'f(ff)', M2[k]); }
  def('ldexp', 'd(di)', (x, e) => e > 1023 ? x * 2 ** 1023 * 2 ** (e - 1023) : e < -1022 ? x * 2 ** -1022 * 2 ** (e + 1022) : x * 2 ** e); alias('scalbn', 'ldexp'); alias('scalbln', 'ldexp');
  def('ldexpf', 'f(fi)', (x, e) => x * 2 ** e); alias('scalbnf', 'ldexpf');
  const frexp = x => { if (!x || !Number.isFinite(x)) return [x, 0]; let e = Math.floor(Math.log2(Math.abs(x))) + 1, f = x / 2 ** e; while (Math.abs(f) >= 1) { f /= 2; e++; } while (Math.abs(f) < 0.5) { f *= 2; e--; } return [f, e]; };
  def('frexp', 'd(dp)', (x, p) => { const [f, e] = frexp(x); m.i32[p >> 2] = e; return f; }); def('frexpf', 'f(fp)', (x, p) => { const [f, e] = frexp(x); m.i32[p >> 2] = e; return f; });
  def('modf', 'd(dp)', (x, p) => { const i = Math.trunc(x); dv.setFloat64(p, i, true); return Number.isFinite(x) ? x - i : 0; }); def('modff', 'f(fp)', (x, p) => { const i = Math.trunc(x); dv.setFloat32(p, i, true); return Number.isFinite(x) ? x - i : 0; });
  def('ilogb', 'i(d)', x => frexp(x)[1] - 1); def('ilogbf', 'i(f)', x => frexp(x)[1] - 1);
  def('sincos', 'v(dpp)', (x, s, c) => { dv.setFloat64(s, Math.sin(x), true); dv.setFloat64(c, Math.cos(x), true); }); def('sincosf', 'v(fpp)', (x, s, c) => { dv.setFloat32(s, Math.sin(x), true); dv.setFloat32(c, Math.cos(x), true); });
  for (const [n, r] of [['lrint', 'L'], ['llrint', 'l']]) { def(n, r + '(d)', x => BigInt(M1.rint(x) || 0)); def(n + 'f', r + '(f)', x => BigInt(M1.rint(x) || 0)); }
  for (const [n, r] of [['lround', 'L'], ['llround', 'l']]) { def(n, r + '(d)', x => BigInt(M1.round(x) || 0)); def(n + 'f', r + '(f)', x => BigInt(M1.round(x) || 0)); }
  def('nan', 'd(p)', () => NaN); def('nanf', 'f(p)', () => NaN);
  def('nextafter', 'd(dd)', (a, b) => { if (a === b) return b; if (a !== a || b !== b) return NaN; if (a === 0) return b > 0 ? 5e-324 : -5e-324; const f = new Float64Array([a]), i = new BigInt64Array(f.buffer); i[0] += (b > a) === (a > 0) ? 1n : -1n; return f[0]; });
  def('nextafterf', 'f(ff)', (a, b) => { if (a === b) return b; if (a !== a || b !== b) return NaN; if (a === 0) return b > 0 ? 1.4e-45 : -1.4e-45; const f = new Float32Array([a]), i = new Int32Array(f.buffer); i[0] += (b > a) === (a > 0) ? 1 : -1; return f[0]; });
  defs('i(d)', { __fpclassifyd: x => x !== x ? 2 : !Number.isFinite(x) ? 1 : x === 0 ? 4 : Math.abs(x) < 2.2250738585072014e-308 ? 8 : 16, __isinf: x => x === Infinity || x === -Infinity ? 1 : 0, __isnan: x => x !== x ? 1 : 0, __isfinite: x => Number.isFinite(x) ? 1 : 0, __signbit: x => x < 0 || Object.is(x, -0) ? 1 : 0, isinf: x => x === Infinity || x === -Infinity ? 1 : 0, isnan: x => x !== x ? 1 : 0, isfinite: x => Number.isFinite(x) ? 1 : 0 });
  defs('i(f)', { __fpclassifyf: x => x !== x ? 2 : !Number.isFinite(x) ? 1 : x === 0 ? 4 : Math.abs(x) < 1.17549435e-38 ? 8 : 16, __isinff: x => x === Infinity || x === -Infinity ? 1 : 0, __isnanf: x => x !== x ? 1 : 0, __isfinitef: x => Number.isFinite(x) ? 1 : 0, __signbitf: x => x < 0 || Object.is(x, -0) ? 1 : 0 });
  def('fesetround', 'i(i)', () => 0); def('fegetround', 'i()', () => 0); def('feclearexcept', 'i(i)', () => 0); def('fetestexcept', 'i(i)', () => 0);

  // ---- formatted output, logging ----
  const sprintf = (dst, max, bytes) => { if (max > 0) { const n = Math.min(bytes.length, max - 1); m.u8.set(bytes.subarray(0, n), dst); m.u8[dst + n] = 0; } return bytes.length; };
  variadic('sprintf', 2, (t, a, d, f) => sprintf(d, Infinity, printf(m, f, a))); vlist('vsprintf', 2, (t, a, d, f) => sprintf(d, Infinity, printf(m, f, a)));
  variadic('__sprintf_chk', 4, (t, a, d, fl, sz, f) => sprintf(d, Infinity, printf(m, f, a))); vlist('__vsprintf_chk', 4, (t, a, d, fl, sz, f) => sprintf(d, Infinity, printf(m, f, a)));
  variadic('snprintf', 3, (t, a, d, n, f) => sprintf(d, n, printf(m, f, a))); vlist('vsnprintf', 3, (t, a, d, n, f) => sprintf(d, n, printf(m, f, a)));
  variadic('__snprintf_chk', 5, (t, a, d, n, fl, sz, f) => sprintf(d, n, printf(m, f, a))); vlist('__vsnprintf_chk', 5, (t, a, d, n, fl, sz, f) => sprintf(d, n, printf(m, f, a)));
  const asprintf = (r, b) => { const p = m.malloc(b.length + 1); m.u8.set(b, p); m.u8[p + b.length] = 0; m.setPtr(r, p); return b.length; };
  variadic('asprintf', 2, (t, a, r, f) => asprintf(r, printf(m, f, a))); vlist('vasprintf', 2, (t, a, r, f) => asprintf(r, printf(m, f, a)));
  variadic('sscanf', 2, (t, a, s, f) => scanf(m, S(s), f, a)); vlist('vsscanf', 2, (t, a, s, f) => scanf(m, S(s), f, a));
  const LV = ['', '', 'V', 'D', 'I', 'W', 'E', 'F'];
  const log = (prio, tag, msg) => { rt.lastLog = msg; vm.log(`${LV[prio] || 'I'}/${tag ? S(tag) : 'native'}`, msg.replace(/\n$/, '')); return 1; };
  def('__android_log_write', 'i(ipp)', (p, tag, s) => log(p, tag, S(s) || ''));
  variadic('__android_log_print', 3, (t, a, p, tag, f) => log(p, tag, m.dec.decode(printf(m, f, a))));
  vlist('__android_log_vprint', 3, (t, a, p, tag, f) => log(p, tag, m.dec.decode(printf(m, f, a))));
  variadic('__android_log_assert', 3, (t, a, c, tag, f) => { throw new NativeError(`assertion failed: ${f ? m.dec.decode(printf(m, f, a)) : S(c)}`); });
  def('__android_log_is_loggable', 'i(ipi)', () => 1);

  // ---- files: FILE* and descriptors over the virtual file system ----
  const fds = new Map(); let nextFd = 100; rt.fds = fds;
  const out = { 1: '', 2: '' }, emit = (fd, s) => { out[fd] += s; let i; while ((i = out[fd].indexOf('\n')) >= 0) { vm.log(fd === 1 ? 'stdout' : 'stderr', out[fd].slice(0, i)); out[fd] = out[fd].slice(i + 1); } };
  for (const i of [0, 1, 2]) fds.set(i, { std: i, pos: 0 });
  const cwd = () => rt.cwd || '/';
  const path = p => { const s = S(p); return s[0] === '/' ? s : cwd().replace(/\/$/, '') + '/' + s; };
  const sysFile = name => { if (name === '/proc/meminfo') return 'MemTotal: 2048000 kB\nMemFree: 1024000 kB\nMemAvailable: 1024000 kB\n'; if (name === '/proc/cpuinfo' && !W) return [0].map(i => `processor\t: ${i}\nmodel name\t: ARMv7 Processor rev 4 (v7l)\nFeatures\t: swp half thumb fastmult vfp edsp neon vfpv3 tls vfpv4 idiva idivt\n`).join('\n') + 'CPU implementer\t: 0x41\nCPU architecture: 7\n'; if (name === '/proc/cpuinfo') return [0].map(i => `processor\t: ${i}\nFeatures\t: fp asimd crc32\n`).join('\n') + 'CPU architecture: 8\n'; if (name === '/proc/self/cmdline') return (vm.appPackage || 'app') + '\0'; if (name === '/proc/self/maps') return ''; if (/\/sys\/devices\/system\/cpu\/(present|possible|online)$/.test(name)) return '0\n'; return null; };
  const open = (name, flags, t) => { // flags: 0x40 create, 0x80 exclusive, 0x200 truncate, 0x400 append
    const virt = sysFile(name); if (virt !== null) return { node: { d: m.enc.encode(virt), len: m.enc.encode(virt).length }, pos: 0, flags };
    let node = fs.get(name);
    if (!node) { if (!(flags & 0x40)) return fail(t, 'ENOENT', null); const dir = fs.get(name.slice(0, name.lastIndexOf('/')) || '/'); if (!dir || !dir.dir) return fail(t, 'ENOENT', null); node = fs.write(name, new Uint8Array(0)); }
    else if (flags & 0x40 && flags & 0x80) return fail(t, 'EEXIST', null);
    if (node.dir && flags & 3) return fail(t, 'EISDIR', null);
    if (flags & 0x200 && !node.dir) node.len = 0;
    return { node, pos: 0, flags, name };
  };
  const read = (f, p, n) => { if (f.std !== undefined) return 0; const e = f.node; if (e.dev) { if (e.dev === 'null') return 0; if (e.dev === 'zero') m.u8.fill(0, p, p + n); else for (let i = 0; i < n; i += 65536) crypto.getRandomValues(m.u8.subarray(p + i, p + Math.min(n, i + 65536))); return n; } const k = Math.max(0, Math.min(n, e.len - f.pos)); m.u8.set(e.d.subarray(f.pos, f.pos + k), p); f.pos += k; return k; };
  const write = (f, p, n) => {
    if (f.std !== undefined) { emit(f.std || 1, m.dec.decode(m.u8.slice(p, p + n))); return n; }
    const e = f.node; if (e.dev) return n; const at = f.flags & 0x400 ? e.len : f.pos;
    if (at + n > e.d.length) { const d = new Uint8Array(Math.max(at + n, e.d.length * 2, 256)); d.set(e.d.subarray(0, e.len)); e.d = d; }
    if (at > e.len) e.d.fill(0, e.len, at); e.d.set(m.u8.subarray(p, p + n), at); f.pos = at + n; e.len = Math.max(e.len, at + n); e.t = Date.now(); fs.onChange?.(f.name); return n;
  };
  const seek = (f, off, wh) => { const p = off + (wh === 1 ? f.pos : wh === 2 ? f.node.len : 0); if (p < 0) return -1; f.pos = p; return p; };
  const newFd = f => { const n = nextFd++; fds.set(n, f); return n; };
  const fdOf = (n, t) => fds.get(n) || fail(t, 'EBADF', null);
  const openFd = (name, flags, t) => { const f = open(name, flags, t); return f ? newFd(f) : -1; };
  variadic('open', 2, (t, a, p, flags) => openFd(path(p), flags, t)); alias('open64', 'open');
  def('__open_2', 'i(pi)', (p, f, t) => openFd(path(p), f, t));
  variadic('openat', 3, (t, a, d, p, flags) => openFd(path(p), flags, t));
  def('creat', 'i(pi)', (p, mode, t) => openFd(path(p), 0x241, t));
  def('close', 'i(i)', (n, t) => fds.delete(n) ? 0 : fail(t, 'EBADF'));
  def('read', 'p(ipp)', (n, p, len2, t) => { const f = fdOf(n, t); return f ? read(f, p, len2) : -1; }); def('__read_chk', 'p(ippp)', (n, p, len2, sz, t) => { const f = fdOf(n, t); return f ? read(f, p, len2) : -1; });
  def('write', 'p(ipp)', (n, p, len2, t) => { const f = fdOf(n, t); return f ? write(f, p, len2) : -1; });
  def('pread', 'p(ippL)', (n, p, len2, off, t) => { const f = fdOf(n, t); if (!f) return -1; const save = f.pos; f.pos = Number(off); const r = read(f, p, len2); f.pos = save; return r; }); def('pread64', 'p(ippl)', (n, p, len2, off, t) => { const f = fdOf(n, t); if (!f) return -1; const save = f.pos; f.pos = Number(off); const r = read(f, p, len2); f.pos = save; return r; });
  def('pwrite', 'p(ippL)', (n, p, len2, off, t) => { const f = fdOf(n, t); if (!f) return -1; const save = f.pos; f.pos = Number(off); const r = write(f, p, len2); f.pos = save; return r; }); def('pwrite64', 'p(ippl)', (n, p, len2, off, t) => { const f = fdOf(n, t); if (!f) return -1; const save = f.pos; f.pos = Number(off); const r = write(f, p, len2); f.pos = save; return r; });
  for (const [n2, sg] of [['lseek', 'L(iLi)'], ['lseek64', 'l(ili)']]) def(n2, sg, (n, off, wh, t) => { const f = fdOf(n, t); return f ? BigInt(seek(f, Number(off), wh)) : -1n; });
  const stat32 = (p, node) => { m.u8.fill(0, p, p + 104); m.u32[(p + 16) >> 2] = node.dir ? 0o40771 : 0o100660; m.u32[(p + 20) >> 2] = 1; m.u32[(p + 24) >> 2] = m.u32[(p + 28) >> 2] = 10001; m.u32[(p + 48) >> 2] = node.len | 0; m.u32[(p + 56) >> 2] = 4096; m.u32[(p + 64) >> 2] = ((node.len | 0) + 511) / 512 | 0; for (const o of [72, 80, 88]) m.u32[(p + o) >> 2] = node.t / 1000 | 0; return 0; };
  const stat = (p, node) => { if (!W) return stat32(p, node); m.u8.fill(0, p, p + 128); m.u32[(p + 16) >> 2] = node.dir ? 0o40771 : 0o100660; m.u32[(p + 20) >> 2] = 1; m.u32[(p + 24) >> 2] = m.u32[(p + 28) >> 2] = 10001; m.i64[(p + 48) >> 3] = BigInt(node.len | 0); m.u32[(p + 56) >> 2] = 4096; m.i64[(p + 64) >> 3] = BigInt(((node.len | 0) + 511) / 512 | 0); for (const o of [72, 88, 104]) m.i64[(p + o) >> 3] = BigInt(node.t / 1000 | 0); return 0; };
  for (const n of ['stat', 'lstat', 'stat64', 'lstat64']) def(n, 'i(pp)', (p, b, t) => { const node = fs.get(path(p)); return node ? stat(b, node) : fail(t, 'ENOENT'); });
  for (const n of ['fstat', 'fstat64']) def(n, 'i(ip)', (fd, b, t) => { const f = fdOf(fd, t); return f ? stat(b, f.node || { len: 0, t: 0 }) : -1; });
  def('access', 'i(pi)', (p, mode, t) => fs.get(path(p)) ? 0 : fail(t, 'ENOENT'));
  def('mkdir', 'i(pi)', (p, mode, t) => { const s = path(p); if (fs.get(s)) return fail(t, 'EEXIST'); if (!fs.get(s.replace(/\/+$/, '').replace(/\/[^/]*$/, '') || '/')) return fail(t, 'ENOENT'); fs.mkdirs(s); return 0; });
  const remove = (p, t) => { const s = path(p), node = fs.get(s); if (!node) return fail(t, 'ENOENT'); const key = fs.key; if (node.dir && fs.list(s).length) return fail(t, 'ENOTEMPTY'); fs.n.delete(key); fs.onChange?.(key); return 0; };
  defs('i(p)', { unlink: remove, rmdir: remove, remove });
  def('rename', 'i(pp)', (a, b, t) => { const node = fs.get(path(a)); if (!node) return fail(t, 'ENOENT'); const from = fs.key; fs.get(path(b)); const to = fs.key; if (node.dir) for (const [k, v] of [...fs.n]) if (k.startsWith(from + '/')) { fs.n.delete(k); fs.n.set(to + k.slice(from.length), v); } fs.n.delete(from); fs.n.set(to, node); fs.onChange?.(from); fs.onChange?.(to); return 0; });
  def('chdir', 'i(p)', p => { rt.cwd = path(p); return 0; }); def('getcwd', 'p(pp)', (b, n) => { if (!b) b = m.malloc(n || 4096); m.putStr(b, cwd(), n || 4096); return b; });
  def('chmod', 'i(pi)', () => 0); def('fchmod', 'i(ii)', () => 0); def('fsync', 'i(i)', () => 0); def('fdatasync', 'i(i)', () => 0); def('umask', 'i(i)', () => 0o22); def('isatty', 'i(i)', () => 0);
  const truncate = (fd, n, t) => { const f = fdOf(fd, t); if (!f) return -1; const len2 = Number(n), e = f.node; if (len2 > e.d.length) { const d = new Uint8Array(len2); d.set(e.d.subarray(0, e.len)); e.d = d; } else if (len2 > e.len) e.d.fill(0, e.len, len2); e.len = len2; return 0; }; def('ftruncate', 'i(iL)', truncate); def('ftruncate64', 'i(il)', truncate);
  variadic('fcntl', 2, () => 0); variadic('ioctl', 2, (t) => fail(t, 'EINVAL'));
  def('dup', 'i(i)', (n, t) => { const f = fdOf(n, t); return f ? newFd(f) : -1; });
  def('realpath', 'p(pp)', (p, r, t) => { const node = fs.get(path(p)); if (!node) return fail(t, 'ENOENT', 0); if (!r) r = m.malloc(4096); m.putStr(r, fs.key, 4096); return r; });
  def('readlink', 'p(ppp)', (p, b, n, t) => fail(t, 'EINVAL'));
  const mmapAt = ((addr, n, prot, flags, fd, off, t) => { const p = m.malloc(n || 1, 4096); if (!p) return fail(t, 'ENOMEM'); m.u8.fill(0, p, p + n); if (!(flags & 0x20)) { const f = fdOf(fd, t); if (!f) return -1; m.u8.set(f.node.d.subarray(Number(off), Math.min(f.node.len, Number(off) + n)), p); } return p; }); def('mmap', 'p(ppiiiL)', mmapAt); def('mmap64', 'p(ppiiil)', mmapAt);
  def('munmap', 'i(pp)', p => { if (m.sizes.has(p)) m.free(p); return 0; }); def('mprotect', 'i(ppi)', () => 0); def('madvise', 'i(ppi)', () => 0); def('msync', 'i(ppi)', () => 0); def('mlock', 'i(pp)', () => 0);
  // directories
  const dirs = new Map();
  def('opendir', 'p(p)', (p, t) => { const s = path(p), list = fs.list(s); if (!list) return fail(t, 'ENOENT', 0); const d = m.calloc(280); dirs.set(d, { list: ['.', '..', ...list], i: 0, path: s }); return d; });
  def('readdir', 'p(p)', d => { const x = dirs.get(d); if (!x || x.i >= x.list.length) return 0; const name = x.list[x.i++], node = name[0] === '.' && name.length < 3 ? { dir: true } : fs.get(x.path + '/' + name); m.i64[d >> 3] = BigInt(x.i); m.i64[(d + 8) >> 3] = BigInt(x.i); m.u16[(d + 16) >> 1] = 280; m.u8[d + 18] = node?.dir ? 4 : 8; m.putStr(d + 19, name, 256); return d; });
  def('closedir', 'i(p)', d => { dirs.delete(d); m.free(d); return 0; });
  def('rewinddir', 'v(p)', d => { const x = dirs.get(d); if (x) x.i = 0; });

  // stdio
  const files = new Map();
  const newFile = f => { const p = m.calloc(160); files.set(p, f); f.unget = []; return p; };
  const FILE = W ? 152 : 84, sF = dataSym('__sF', FILE * 3); for (let i = 0; i < 3; i++) files.set(sF + i * FILE, { std: i, unget: [] });
  for (const [i, n] of [[0, 'stdin'], [1, 'stdout'], [2, 'stderr']]) dataSym(n, 8, p => { m.setPtr(p, sF + i * FILE); });
  const F = p => { const f = files.get(p); if (!f) throw new NativeError('invalid FILE pointer'); return f; };
  const fopen = (p, mode, t) => { const s = S(mode), plus = s.includes('+'); const flags = s[0] === 'r' ? plus ? 2 : 0 : (plus ? 2 : 1) | 0x40 | (s[0] === 'w' ? 0x200 : 0x400) | (s.includes('x') ? 0x80 : 0); const f = open(path(p), flags, t); return f ? newFile(f) : 0; };
  def('fopen', 'p(pp)', fopen); alias('fopen64', 'fopen');
  def('fdopen', 'p(ip)', (fd, mode, t) => { const f = fdOf(fd, t); if (!f) return 0; const p = newFile(f); f.fd = fd; return p; });
  def('fclose', 'i(p)', p => { const f = F(p); files.delete(p); if (f.fd !== undefined) fds.delete(f.fd); if (p < sF || p >= sF + 3 * FILE) m.free(p); return 0; });
  const fread = (p, size, n, fp) => { const f = F(fp); let want = size * n, got = 0; while (got < want && f.unget.length) m.u8[p + got++] = f.unget.pop(); const k = read(f, p + got, want - got); got += k; if (got < want) f.eof = true; return size ? Math.floor(got / size) : 0; };
  def('fread', 'p(pppp)', fread); def('__fread_chk', 'p(ppppp)', (p, s, n, fp) => fread(p, s, n, fp));
  def('fwrite', 'p(pppp)', (p, size, n, fp) => { write(F(fp), p, size * n); return n; }); def('__fwrite_chk', 'p(ppppp)', (p, size, n, fp) => { write(F(fp), p, size * n); return n; });
  const getc = fp => { const f = F(fp); if (f.unget.length) return f.unget.pop(); if (f.std !== undefined || f.pos >= f.node.len) { f.eof = true; return -1; } return f.node.d[f.pos++]; };
  def('getc', 'i(p)', getc); alias('fgetc', 'getc'); alias('getc_unlocked', 'getc'); def('ungetc', 'i(ip)', (c, fp) => { if (c >= 0) { F(fp).unget.push(c); F(fp).eof = false; } return c; });
  def('fgets', 'p(pip)', (p, n, fp) => { let i = 0; while (i < n - 1) { const c = getc(fp); if (c < 0) break; m.u8[p + i++] = c; if (c === 10) break; } if (!i) return 0; m.u8[p + i] = 0; return p; });
  def('__fgets_chk', 'p(pipp)', (p, n, fp, sz, t) => { t.setX(0, p); t.setX(1, n); t.setX(2, fp); funcs.get('fgets')(t); return t.x(0); });
  const fputBytes = (fp, b) => { const p = m.malloc(b.length || 1); m.u8.set(b, p); write(F(fp), p, b.length); m.free(p); return b.length; };
  def('fputs', 'i(pp)', (s, fp) => { write(F(fp), s, len(s)); return 1; }); def('fputc', 'i(ip)', (c, fp) => { fputBytes(fp, [c & 255]); return c & 255; }); alias('putc', 'fputc');
  def('puts', 'i(p)', s => { emit(1, S(s) + '\n'); return 1; }); def('putchar', 'i(i)', c => { emit(1, String.fromCharCode(c & 255)); return c; }); def('getchar', 'i()', () => -1);
  variadic('printf', 1, (t, a, f) => { const b = printf(m, f, a); emit(1, m.dec.decode(b)); return b.length; }); vlist('vprintf', 1, (t, a, f) => { const b = printf(m, f, a); emit(1, m.dec.decode(b)); return b.length; });
  variadic('__printf_chk', 2, (t, a, fl, f) => { const b = printf(m, f, a); emit(1, m.dec.decode(b)); return b.length; });
  variadic('fprintf', 2, (t, a, fp, f) => fputBytes(fp, printf(m, f, a))); vlist('vfprintf', 2, (t, a, fp, f) => fputBytes(fp, printf(m, f, a)));
  variadic('__fprintf_chk', 3, (t, a, fp, fl, f) => fputBytes(fp, printf(m, f, a))); vlist('__vfprintf_chk', 3, (t, a, fp, fl, f) => fputBytes(fp, printf(m, f, a)));
  variadic('fscanf', 2, (t, a, fp, f) => { const F_ = F(fp); const rest = F_.std !== undefined ? '' : m.dec.decode(F_.node.d.subarray(F_.pos, F_.node.len)); const before = rest.indexOf('\n'); const text = before < 0 ? rest : rest.slice(0, before + 1); F_.pos += m.enc.encode(text).length; return scanf(m, text, f, a); });
  def('perror', 'v(p)', (s, t) => emit(2, `${s ? S(s) + ': ' : ''}${errText[m.i32[errnoOf(t) >> 2]] || 'Error'}\n`));
  def('fflush', 'i(p)', () => 0); const fseek = (fp, off, wh) => { const f = F(fp); f.unget.length = 0; f.eof = false; return seek(f, Number(off), wh) < 0 ? -1 : 0; }; def('fseek', 'i(pLi)', fseek); def('fseeko', 'i(pLi)', fseek); def('fseeko64', 'i(pli)', fseek);
  const ftell = fp => { const f = F(fp); return BigInt(f.pos - f.unget.length); }; def('ftell', 'L(p)', ftell); def('ftello', 'L(p)', ftell); def('ftello64', 'l(p)', ftell);
  def('rewind', 'v(p)', fp => { const f = F(fp); f.pos = 0; f.eof = false; f.unget.length = 0; }); def('feof', 'i(p)', fp => F(fp).eof ? 1 : 0); def('ferror', 'i(p)', () => 0); def('clearerr', 'v(p)', fp => { F(fp).eof = false; });
  def('fileno', 'i(p)', fp => { const f = F(fp); if (f.std !== undefined) return f.std; return f.fd ??= newFd(f); });
  def('fgetpos', 'i(pp)', (fp, p) => { if (W) m.i64[p >> 3] = BigInt(F(fp).pos); else m.i32[p >> 2] = F(fp).pos; return 0; }); def('fsetpos', 'i(pp)', (fp, p) => { F(fp).pos = W ? Number(m.i64[p >> 3]) : m.i32[p >> 2]; return 0; });
  def('setvbuf', 'i(ppip)', () => 0); def('setbuf', 'v(pp)', () => { }); def('flockfile', 'v(p)', () => { }); def('funlockfile', 'v(p)', () => { }); def('tmpfile', 'p()', () => newFile({ node: { d: new Uint8Array(0), len: 0 }, pos: 0, flags: 2 }));

  // ---- time ----
  const t0 = performance.now(), mono = () => performance.now() - t0 + 100000;
  const getLong = a => W ? Number(m.i64[a >> 3]) : m.i32[a >> 2];
  const putLong = (a, v) => { if (W) m.i64[a >> 3] = BigInt(v); else m.i32[a >> 2] = Number(v); };
  const putTime = (p, ms, sub) => { putLong(p, Math.floor(ms / 1000)); putLong(p + m.psize, Math.floor((ms % 1000) * sub)); };
  const readTs = ts => getLong(ts) * 1000 + getLong(ts + m.psize) / 1e6;
  def('time', 'L(p)', p => { const s = BigInt(Math.floor(Date.now() / 1000)); if (p) putLong(p, s); return s; });
  def('gettimeofday', 'i(pp)', tv => { if (tv) putTime(tv, performance.timeOrigin + performance.now(), 1000); return 0; });
  def('clock_gettime', 'i(ip)', (id, p) => { putTime(p, id === 0 || id === 5 ? performance.timeOrigin + performance.now() : mono(), 1e6); return 0; });
  def('clock_getres', 'i(ip)', (id, p) => { if (p) { putLong(p, 0); putLong(p + m.psize, 1000); } return 0; });
  def('clock', 'L()', () => BigInt(Math.floor(mono() * 1000)));
  const tm = m.calloc(64), fillTm = (p, sec, utc) => { const d = new Date(Number(sec) * 1000), g = k => d['get' + (utc ? 'UTC' : '') + k](); const y = g('FullYear'); const v = [g('Seconds'), g('Minutes'), g('Hours'), g('Date'), g('Month'), y - 1900, g('Day'), Math.floor((Date.UTC(y, g('Month'), g('Date')) - Date.UTC(y, 0, 1)) / 864e5), 0]; v.forEach((x, i) => { m.i32[(p >> 2) + i] = x; }); putLong(p + (W ? 40 : 36), utc ? 0 : -d.getTimezoneOffset() * 60); m.setPtr(p + (W ? 48 : 40), rt.tzName ||= m.str('UTC')); return p; };
  def('localtime', 'p(p)', p => fillTm(tm, getLong(p), false)); def('gmtime', 'p(p)', p => fillTm(tm, getLong(p), true));
  def('localtime_r', 'p(pp)', (p, r) => fillTm(r, getLong(p), false)); def('gmtime_r', 'p(pp)', (p, r) => fillTm(r, getLong(p), true));
  const readTm = p => [0, 1, 2, 3, 4, 5].map(i => m.i32[(p >> 2) + i]);
  def('mktime', 'L(p)', p => { const [s, mi, h, d, mo, y] = readTm(p); const t = Math.floor(new Date(y + 1900, mo, d, h, mi, s).getTime() / 1000); fillTm(p, t, false); return BigInt(t); });
  def('timegm', 'L(p)', p => { const [s, mi, h, d, mo, y] = readTm(p); return BigInt(Math.floor(Date.UTC(y + 1900, mo, d, h, mi, s) / 1000)); });
  def('difftime', 'd(LL)', (a, b) => Number(a - b));
  def('strftime', 'p(pppp)', (dst, max, f, p) => {
    const [S_, M, H, d, mo, y] = readTm(p), wd = m.i32[(p >> 2) + 6], yd = m.i32[(p >> 2) + 7], two = x => String(x).padStart(2, '0'), days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'], months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const one = c => ({ Y: y + 1900, y: two(y % 100), m: two(mo + 1), d: two(d), e: String(d).padStart(2), H: two(H), I: two((H % 12) || 12), M: two(M), S: two(S_), j: String(yd + 1).padStart(3, '0'), a: days[wd]?.slice(0, 3), A: days[wd], b: months[mo]?.slice(0, 3), h: months[mo]?.slice(0, 3), B: months[mo], p: H < 12 ? 'AM' : 'PM', '%': '%', n: '\n', t: '\t', Z: 'UTC', z: '+0000' })[c] ?? (c === 'F' ? `${one('Y')}-${one('m')}-${one('d')}` : c === 'T' ? `${one('H')}:${one('M')}:${one('S')}` : c === 'D' ? `${one('m')}/${one('d')}/${one('y')}` : c === 'R' ? `${one('H')}:${one('M')}` : c === 'x' ? one('D') : c === 'X' ? one('T') : c === 'c' ? `${one('a')} ${one('b')} ${one('e')} ${one('T')} ${one('Y')}` : '%' + c);
    const s = S(f).replace(/%[EO]?(.)/g, (_, c) => one(c)), b = m.enc.encode(s); if (b.length >= max) return 0; m.u8.set(b, dst); m.u8[dst + b.length] = 0; return b.length;
  });
  dataSym('timezone', 8); dataSym('daylight', 4); dataSym('tzname', 16); def('tzset', 'v()', () => { });

  // ---- threads and synchronisation (green threads of the virtual machine) ----
  const threads = new Map(); // pthread_t -> record
  const self = t => t.tp;
  function* block(cond, until = Infinity) { const v = vm.cur; v.cond = cond; v.until = until; yield 'block'; v.cond = null; v.until = Infinity; }
  def('pthread_self', 'p()', self); alias('thrd_current', 'pthread_self'); def('pthread_equal', 'i(pp)', (a, b) => a === b ? 1 : 0);
  const tids = new Map(); const tid = t => tids.get(t.main || t) || tids.set(t.main || t, 1000 + tids.size).get(t.main || t); rt.tid = tid;
  def('gettid', 'i()', tid); def('getpid', 'i()', () => 1000); def('getppid', 'i()', () => 1); def('getuid', 'i()', () => 10001); alias('geteuid', 'getuid'); alias('getgid', 'getuid'); alias('getegid', 'getuid');
  def('pthread_create', 'i(pppp)', (ref, attr, start, arg, t) => {
    let th; try { th = m.newThread(1 << 19); } catch (e) { vm.log('native', e.message); return 11; }
    const rec = { th, done: false, ret: 0n, detached: attr ? (m.u32[attr >> 2] & 1) !== 0 : false }; threads.set(th.tp, rec); tid(th);
    m.setPtr(ref, th.tp);
    rt.spawn(th, (function* () { try { const r = yield* th.call(start, [arg]); rec.ret = r.x; } catch (e) { if (e !== rec) throw e; } yield* rt.threadExit(th); rec.done = true; if (rec.detached) { threads.delete(th.tp); th.dispose(); } })(), `native-${tid(th)}`);
    return 0;
  });
  def('pthread_exit', 'v(L)', (v, t) => { const rec = threads.get(t.tp); if (!rec) throw new NativeError('pthread_exit on a thread not created by native code is not supported'); rec.ret = v; throw rec; });
  def('pthread_join', 'i(pp)', function* (h, ret) { const rec = threads.get(h); if (!rec) return 3; while (!rec.done) yield* block(() => rec.done); if (ret) m.setPtr(ret, rec.ret); threads.delete(h); rec.th.dispose(); return 0; });
  def('pthread_detach', 'i(p)', h => { const rec = threads.get(h); if (rec) { rec.detached = true; if (rec.done) { threads.delete(h); rec.th.dispose(); } } return 0; });
  def('sched_yield', 'i()', function* () { yield 'block'; return 0; }); def('pthread_yield', 'i()', () => 0);
  // pthread_attr_t: flags, stack base, stack size, ... (64 bit: 0, 8, 16; 32 bit: 0, 4, 8)
  const ATTR = W ? 56 : 24, BASE = m.psize, SSIZE = 2 * m.psize;
  def('pthread_attr_init', 'i(p)', a => { m.u8.fill(0, a, a + ATTR); m.setPtr(a + SSIZE, 1 << 20); return 0; }); def('pthread_attr_destroy', 'i(p)', () => 0);
  def('pthread_attr_setdetachstate', 'i(pi)', (a, s) => { m.u32[a >> 2] = s; return 0; }); def('pthread_attr_setstacksize', 'i(pp)', (a, s) => { m.setPtr(a + SSIZE, s); return 0; }); def('pthread_attr_getstacksize', 'i(pp)', (a, p) => { m.setPtr(p, m.getPtr(a + SSIZE)); return 0; });
  def('pthread_getattr_np', 'i(pp)', (h, a, t) => { const th = threads.get(h)?.th || t; m.u8.fill(0, a, a + ATTR); m.setPtr(a + BASE, th.stack); m.setPtr(a + SSIZE, th.stackSize); return 0; });
  def('pthread_attr_getstack', 'i(ppp)', (a, base, size) => { m.setPtr(base, m.getPtr(a + BASE)); m.setPtr(size, m.getPtr(a + SSIZE)); return 0; });
  defs('i(pp)', { pthread_attr_setschedparam: () => 0, pthread_attr_setschedpolicy: () => 0, pthread_attr_setguardsize: () => 0, pthread_setname_np: () => 0 });
  def('pthread_setschedparam', 'i(pip)', () => 0); def('pthread_getschedparam', 'i(ppp)', () => 0); def('setpriority', 'i(iii)', () => 0); def('getpriority', 'i(ii)', () => 0); def('sched_getaffinity', 'i(ipp)', (p, n, set) => { m.setPtr(set, 15); return 0; }); def('sched_setaffinity', 'i(ipp)', () => 0); def('sched_get_priority_max', 'i(i)', () => 0); def('sched_get_priority_min', 'i(i)', () => 0); def('sched_getcpu', 'i()', () => 0);
  const mutexes = new Map(); const mutex = p => { let x = mutexes.get(p); if (!x) mutexes.set(p, x = { owner: 0, n: 0 }); return x; };
  const type = p => m.u32[p >> 2] >> 14 & 3;
  const tryLock = (p, me) => { const x = mutex(p); if (!x.owner) { x.owner = me; x.n = 1; return 0; } if (x.owner === me) { if (type(p) === 1) { x.n++; return 0; } if (type(p) === 2) return E.EDEADLK; } return E.EBUSY; };
  function* lock(p, me) { for (;;) { const r = tryLock(p, me); if (r !== E.EBUSY) return r; const x = mutex(p); yield* block(() => !x.owner); } }
  const unlock = p => { const x = mutex(p); if (x.n && --x.n === 0) x.owner = 0; return 0; };
  def('pthread_mutex_init', 'i(pp)', (p, a) => { m.u8.fill(0, p, p + (W ? 40 : 4)); if (a) m.u32[p >> 2] = (m.u32[a >> 2] & 3) << 14; mutexes.delete(p); return 0; });
  def('pthread_mutex_destroy', 'i(p)', p => { mutexes.delete(p); return 0; });
  def('pthread_mutex_lock', 'i(p)', function* (p, t) { return yield* lock(p, t.tp); }); def('pthread_mutex_trylock', 'i(p)', (p, t) => tryLock(p, t.tp)); def('pthread_mutex_unlock', 'i(p)', unlock);
  def('pthread_mutex_timedlock', 'i(pp)', function* (p, ts, t) { return yield* lock(p, t.tp); });
  def('pthread_mutexattr_init', 'i(p)', a => { m.u32[a >> 2] = 0; return 0; }); def('pthread_mutexattr_destroy', 'i(p)', () => 0); def('pthread_mutexattr_settype', 'i(pi)', (a, k) => { m.u32[a >> 2] = k; return 0; }); def('pthread_mutexattr_setpshared', 'i(pi)', () => 0);
  // Fast path without a generator for the uncontended case.
  { const slow = funcs.get('pthread_mutex_lock'); funcs.set('pthread_mutex_lock', t => tryLock(t.x(0), t.tp) === 0 ? t.setX(0, 0) : slow(t)); }
  const conds = new Map(); const waiters = p => { let x = conds.get(p); if (!x) conds.set(p, x = []); return x; };
  const absolute = (ts, clockMono) => vm.now() + Math.max(0, readTs(ts) - (clockMono ? mono() : Date.now()));
  function* wait(c, mtx, t, until) {
    const x = mutex(mtx), n = x.n, w = { woken: false }; waiters(c).push(w); x.owner = 0; x.n = 0;
    while (!w.woken && vm.now() < until) yield* block(() => w.woken, until);
    const i = waiters(c).indexOf(w); if (i >= 0) waiters(c).splice(i, 1);
    yield* lock(mtx, t.tp); x.n = n; return w.woken ? 0 : E.ETIMEDOUT;
  }
  def('pthread_cond_init', 'i(pp)', (p, a) => { conds.delete(p); m.u32[p >> 2] = a ? m.u32[a >> 2] : 0; return 0; }); def('pthread_cond_destroy', 'i(p)', p => { conds.delete(p); return 0; });
  def('pthread_condattr_init', 'i(p)', a => { m.u32[a >> 2] = 0; return 0; }); def('pthread_condattr_destroy', 'i(p)', () => 0); def('pthread_condattr_setclock', 'i(pi)', (a, c) => { m.u32[a >> 2] = c; return 0; });
  def('pthread_cond_signal', 'i(p)', p => { const w = waiters(p).shift(); if (w) { w.woken = true; vm.kick(); } return 0; });
  def('pthread_cond_broadcast', 'i(p)', p => { for (const w of waiters(p).splice(0)) w.woken = true; vm.kick(); return 0; });
  def('pthread_cond_wait', 'i(pp)', function* (c, mtx, t) { return yield* wait(c, mtx, t, Infinity); });
  def('pthread_cond_timedwait', 'i(ppp)', function* (c, mtx, ts, t) { return yield* wait(c, mtx, t, absolute(ts, m.u32[c >> 2] === 1)); });
  def('pthread_cond_timedwait_monotonic_np', 'i(ppp)', function* (c, mtx, ts, t) { return yield* wait(c, mtx, t, absolute(ts, true)); });
  def('pthread_cond_timedwait_relative_np', 'i(ppp)', function* (c, mtx, ts, t) { return yield* wait(c, mtx, t, vm.now() + readTs(ts)); });
  const rw = new Map(); const rwl = p => { let x = rw.get(p); if (!x) rw.set(p, x = { writer: 0, readers: 0 }); return x; };
  def('pthread_rwlock_init', 'i(pp)', p => { rw.delete(p); return 0; }); def('pthread_rwlock_destroy', 'i(p)', p => { rw.delete(p); return 0; });
  def('pthread_rwlock_rdlock', 'i(p)', function* (p) { const x = rwl(p); while (x.writer) yield* block(() => !x.writer); x.readers++; return 0; });
  def('pthread_rwlock_wrlock', 'i(p)', function* (p, t) { const x = rwl(p); while (x.writer || x.readers) yield* block(() => !x.writer && !x.readers); x.writer = t.tp; return 0; });
  def('pthread_rwlock_tryrdlock', 'i(p)', p => { const x = rwl(p); if (x.writer) return 16; x.readers++; return 0; }); def('pthread_rwlock_trywrlock', 'i(p)', (p, t) => { const x = rwl(p); if (x.writer || x.readers) return 16; x.writer = t.tp; return 0; });
  def('pthread_rwlock_unlock', 'i(p)', p => { const x = rwl(p); if (x.writer) x.writer = 0; else if (x.readers) x.readers--; return 0; });
  def('pthread_spin_init', 'i(pi)', () => 0); alias('pthread_spin_lock', 'pthread_mutex_lock'); alias('pthread_spin_unlock', 'pthread_mutex_unlock');
  def('pthread_once', 'i(pp)', function* (ctl, fn, t) { for (;;) { const s = m.u32[ctl >> 2]; if (s === 2) return 0; if (s === 0) break; yield* block(() => m.u32[ctl >> 2] !== 1); } m.u32[ctl >> 2] = 1; yield* t.call(fn, []); m.u32[ctl >> 2] = 2; return 0; });
  { const slow = funcs.get('pthread_once'); funcs.set('pthread_once', t => m.u32[t.x(0) >> 2] === 2 ? t.setX(0, 0) : slow(t)); }
  const keys = []; const specific = t => t.specific ||= new Map();
  def('pthread_key_create', 'i(pp)', (p, dtor) => { keys.push({ dtor }); m.u32[p >> 2] = keys.length; return 0; }); def('pthread_key_delete', 'i(i)', k => { keys[k - 1] = null; return 0; });
  def('pthread_setspecific', 'i(iL)', (k, v, t) => { if (!keys[k - 1]) return 22; specific(t).set(k, v); return 0; }); def('pthread_getspecific', 'L(i)', (k, t) => specific(t).get(k) || 0n);
  const atexitThread = t => t.atexit ||= [];
  def('__cxa_thread_atexit_impl', 'i(ppp)', (fn, obj, dso, t) => { atexitThread(t).push([fn, obj]); return 0; });
  rt.threadExit = function* (t) {
    for (const [fn, obj] of (t.atexit || []).splice(0).reverse()) yield* t.call(fn, [obj]);
    for (let round = 0; round < 4 && t.specific?.size; round++) for (const [k, v] of [...t.specific]) { t.specific.delete(k); const d = keys[k - 1]?.dtor; if (d && v) yield* t.call(d, [W ? v : Number(v)]); }
  };
  const sems = new Map(); const sem = p => { let x = sems.get(p); if (!x) sems.set(p, x = { n: m.i32[p >> 2] }); return x; };
  def('sem_init', 'i(pii)', (p, sh, v) => { m.i32[p >> 2] = v; sems.set(p, { n: v }); return 0; }); def('sem_destroy', 'i(p)', p => { sems.delete(p); return 0; });
  def('sem_post', 'i(p)', p => { sem(p).n++; vm.kick(); return 0; });
  def('sem_wait', 'i(p)', function* (p) { const x = sem(p); while (x.n <= 0) yield* block(() => x.n > 0); x.n--; return 0; });
  def('sem_trywait', 'i(p)', (p, t) => { const x = sem(p); if (x.n <= 0) return fail(t, 'EAGAIN'); x.n--; return 0; });
  def('sem_timedwait', 'i(pp)', function* (p, ts, t) { const x = sem(p), until = absolute(ts, false); while (x.n <= 0 && vm.now() < until) yield* block(() => x.n > 0, until); if (x.n <= 0) return fail(t, 'ETIMEDOUT'); x.n--; return 0; });
  def('sem_getvalue', 'i(pp)', (p, r) => { m.i32[r >> 2] = sem(p).n; return 0; });
  function* sleep(ms) { const until = vm.now() + ms; do { yield* block(() => false, until); } while (vm.now() < until); return 0; }
  def('usleep', 'i(p)', function* (us) { return yield* sleep(us / 1000); }); def('sleep', 'i(p)', function* (s) { return yield* sleep(s * 1000); });
  def('nanosleep', 'i(pp)', function* (ts) { return yield* sleep(readTs(ts)); });
  def('clock_nanosleep', 'i(iipp)', function* (id, flags, ts) { let ms = readTs(ts); if (flags & 1) ms -= id === 0 ? Date.now() : mono(); return yield* sleep(Math.max(0, ms)); });
  def('poll', 'i(ppi)', function* (p, n, timeout) { if (timeout > 0) yield* sleep(timeout); return 0; });

  // ---- setjmp and longjmp: callee saved registers, stack pointer and return address ----
  const save = t => { const b = t.x(0) >> 3, c = t.ctx >> 3; for (let i = 0; i < 12; i++) m.i64[b + i] = m.i64[c + 19 + i]; m.i64[b + 12] = m.i64[c + 31]; for (let i = 0; i < 8; i++) m.i64[b + 13 + i] = m.i64[((t.ctx + 304) >> 3) + (8 + i) * 2]; t.setX(0, 0); };
  for (const n of ['setjmp', '_setjmp', 'sigsetjmp']) funcs.set(n, save);
  const jump = t => { const b = t.x(0) >> 3, c = t.ctx >> 3, v = t.xi(1); for (let i = 0; i < 12; i++) m.i64[c + 19 + i] = m.i64[b + i]; m.i64[c + 31] = m.i64[b + 12]; for (let i = 0; i < 8; i++) m.i64[((t.ctx + 304) >> 3) + (8 + i) * 2] = m.i64[b + 13 + i]; t.setX(0, v || 1); t.pc = t.x(30); };
  for (const n of ['longjmp', '_longjmp', 'siglongjmp']) funcs.set(n, jump);

  // ---- process ----
  def('abort', 'v()', () => { throw new NativeError('SIGABRT: abort() called' + (rt.lastLog ? `\n${rt.lastLog}` : '')); });
  def('__stack_chk_fail', 'v()', () => { throw new NativeError('SIGABRT: stack corruption detected'); });
  def('__assert2', 'v(pipp)', (f, line, fn, e) => { throw new NativeError(`assertion failed: ${S(f)}:${line}: ${S(fn)}: ${S(e)}`); });
  def('__assert', 'v(pip)', (f, line, e) => { throw new NativeError(`assertion failed: ${S(f)}:${line}: ${S(e)}`); });
  def('__fortify_chk_fail', 'v(pi)', s => { throw new NativeError('SIGABRT: ' + S(s)); });
  def('__cxa_pure_virtual', 'v()', () => { throw new NativeError('SIGABRT: pure virtual method called'); });
  def('exit', 'v(i)', c => { vm.hooks.exit?.(c); throw new NativeError(`exit(${c}) called by native code`); }); alias('_exit', 'exit');
  def('raise', 'i(i)', s => { throw new NativeError(`raise(${s})`); }); def('kill', 'i(ii)', (p, s) => { throw new NativeError(`kill(${p}, ${s})`); }); def('tgkill', 'i(iii)', (a, b, s) => { throw new NativeError(`tgkill: signal ${s}`); });
  def('__cxa_atexit', 'i(ppp)', () => 0); def('__cxa_finalize', 'v(p)', () => { }); def('atexit', 'i(p)', () => 0); def('__register_atfork', 'i(pppp)', () => 0); def('pthread_atfork', 'i(ppp)', () => 0);
  def('sigaction', 'i(ipp)', () => 0); def('signal', 'p(ip)', () => 0); def('bsd_signal', 'p(ip)', () => 0); def('sigemptyset', 'i(p)', p => { m.setPtr(p, 0); return 0; }); def('sigfillset', 'i(p)', p => { m.setPtr(p, -1n); return 0; }); def('sigaddset', 'i(pi)', () => 0); def('sigdelset', 'i(pi)', () => 0); def('pthread_sigmask', 'i(ipp)', () => 0); def('sigprocmask', 'i(ipp)', () => 0); def('sigaltstack', 'i(pp)', () => 0);
  def('fork', 'i()', t => fail(t, 'ENOSYS')); def('system', 'i(p)', () => -1); def('execv', 'i(pp)', t => -1);
  const env = new Map(Object.entries({ PATH: '/sbin:/system/bin', HOME: '/data', ANDROID_ROOT: '/system', ANDROID_DATA: '/data', EXTERNAL_STORAGE: '/sdcard', TMPDIR: '/data/local/tmp' })), envPtr = new Map();
  def('getenv', 'p(p)', n => { const k = S(n); if (!env.has(k)) return 0; return envPtr.get(k) || envPtr.set(k, m.str(env.get(k))).get(k); });
  def('setenv', 'i(ppi)', (n, v, over) => { const k = S(n); if (over || !env.has(k)) { env.set(k, S(v)); envPtr.delete(k); } return 0; }); def('unsetenv', 'i(p)', n => { env.delete(S(n)); envPtr.delete(S(n)); return 0; });
  dataSym('environ', 16);
  def('getauxval', 'L(L)', k => BigInt({ 6: 4096, 16: 3 | 0x80, 26: 0, 17: 100, 23: 0, 11: 10001, 12: 10001, 13: 10001, 14: 10001 }[Number(k)] || 0)); // HWCAP: fp, asimd, crc32
  def('sysconf', 'L(i)', k => BigInt({ 0x27: 4096, 0x28: 4096, 0x60: 4, 0x61: 4, 0x62: 524288, 0x63: 262144, 6: 100, 0x4a: 1024 }[k] ?? -1)); def('getpagesize', 'i()', () => 4096);
  def('uname', 'i(p)', p => { m.u8.fill(0, p, p + 390); ['Linux', 'localhost', '3.10.0', '#1 SMP', W ? 'aarch64' : 'armv7l', 'localdomain'].forEach((s, i) => m.putStr(p + i * 65, s, 65)); return 0; });
  def('sysinfo', 'i(p)', p => { if (W) { m.u8.fill(0, p, p + 112); m.u64[(p + 32) >> 3] = 2n << 30n; m.u64[(p + 40) >> 3] = 1n << 30n; m.u32[(p + 104) >> 2] = 1; } else { m.u8.fill(0, p, p + 64); m.u32[(p + 16) >> 2] = 2 ** 31; m.u32[(p + 20) >> 2] = 2 ** 30; m.u32[(p + 52) >> 2] = 1; } return 0; });
  def('getrlimit', 'i(ip)', (r, p) => { m.setPtr(p, 8 << 20); m.setPtr(p + m.psize, 8 << 20); return 0; }); def('getrusage', 'i(ip)', (w, p) => { m.u8.fill(0, p, p + (W ? 144 : 72)); return 0; }); def('prctl', 'i(ipppp)', () => 0);
  def('getpwuid', 'p(i)', () => 0);
  variadic('syscall', 1, (t, a, n) => n === 178 ? tid(t) : n === 172 ? 1000 : fail(t, 'ENOSYS'));
  m.syscall = t => { const n = t.x(8); if (n === 178) t.setX(0, tid(t)); else if (n === 93 || n === 94) throw new NativeError('exit system call'); else t.setX(0, -38); };
  const prop = name => String(vm.getProp?.(name) ?? "");
  def('__system_property_get', 'i(pp)', (n, v) => { const s = prop(S(n)).slice(0, 91); m.putStr(v, s, 92); return s.length; });
  def('__system_property_find', 'p(p)', () => 0); def('__system_property_read', 'i(ppp)', () => 0);
  // locale
  const locale = m.str('C'), loc = m.calloc(16);
  def('setlocale', 'p(ip)', () => locale); def('newlocale', 'p(ipp)', () => loc); def('uselocale', 'p(p)', () => loc); def('freelocale', 'v(p)', () => { }); def('duplocale', 'p(p)', () => loc);
  const lconv = m.calloc(128); { const dot = m.str('.'), empty = m.str(''); m.setPtr(lconv, dot); for (let i = 1; i < 10; i++) m.setPtr(lconv + i * m.psize, empty); m.u8.fill(127, lconv + 10 * m.psize, lconv + 10 * m.psize + 16); }
  def('localeconv', 'p()', () => lconv);
  // wide characters (wchar_t is 4 bytes)
  const wlen = p => { let n = 0; while (m.u32[(p >> 2) + n]) n++; return n; };
  def('wcslen', 'p(p)', wlen);
  def('wmemcpy', 'p(ppp)', (d, s, n) => copy(d, s, n * 4)); def('wmemmove', 'p(ppp)', (d, s, n) => copy(d, s, n * 4)); def('wmemset', 'p(pip)', (d, c, n) => { m.u32.fill(c, d >> 2, (d >> 2) + n); return d; });
  def('wmemcmp', 'i(ppp)', (a, b, n) => { for (let i = 0; i < n; i++) { const x = m.i32[(a >> 2) + i], y = m.i32[(b >> 2) + i]; if (x !== y) return x < y ? -1 : 1; } return 0; });
  def('wmemchr', 'p(pip)', (s, c, n) => { for (let i = 0; i < n; i++) if (m.i32[(s >> 2) + i] === c) return s + i * 4; return 0; });
  def('wcscmp', 'i(pp)', (a, b) => { for (let i = 0; ; i++) { const x = m.i32[(a >> 2) + i], y = m.i32[(b >> 2) + i]; if (x !== y) return x < y ? -1 : 1; if (!x) return 0; } });
  const utf8Len = c => c >= 0xf0 ? 4 : c >= 0xe0 ? 3 : c >= 0xc0 ? 2 : 1;
  const mbrtowc = (pwc, s, n) => { if (!s) return 0; if (!n) return -2; const c = m.u8[s], l = utf8Len(c); if (c >= 0x80 && c < 0xc0) return -1; if (l > n) return -2; const cp = l === 1 ? c : m.dec.decode(m.u8.slice(s, s + l)).codePointAt(0); if (pwc) m.u32[pwc >> 2] = cp; return cp ? l : 0; };
  def('mbrtowc', 'p(pppp)', mbrtowc); def('mbtowc', 'i(ppp)', mbrtowc); def('mbrlen', 'p(ppp)', (s, n) => mbrtowc(0, s, n)); def('mblen', 'i(pp)', (s, n) => mbrtowc(0, s, n));
  const wcrtomb = (s, wc) => { if (!s) return 1; const b = m.enc.encode(String.fromCodePoint(wc >>> 0 > 0x10ffff ? 0xfffd : wc)); m.u8.set(b, s); return b.length; };
  def('wcrtomb', 'p(pip)', wcrtomb); def('wctomb', 'i(pi)', wcrtomb); def('wctob', 'i(i)', c => c >>> 0 < 128 ? c : -1); def('btowc', 'i(i)', c => c >>> 0 < 128 ? c : -1);
  def('mbsrtowcs', 'p(pppp)', (dst, src, n) => { const sp = m.getPtr(src), s = [...S(sp)]; if (!dst) return s.length; const k = Math.min(n, s.length); for (let i = 0; i < k; i++) m.u32[(dst >> 2) + i] = s[i].codePointAt(0); if (k < n) { m.u32[(dst >> 2) + k] = 0; m.setPtr(src, 0); } return k; });
  def('wcsrtombs', 'p(pppp)', (dst, src, n) => { const sp = m.getPtr(src); let s = ''; for (let i = 0; i < wlen(sp); i++) s += String.fromCodePoint(m.u32[(sp >> 2) + i]); const b = m.enc.encode(s); if (!dst) return b.length; const k = Math.min(n, b.length); m.u8.set(b.subarray(0, k), dst); if (k < n) { m.u8[dst + k] = 0; m.setPtr(src, 0); } return k; });

  // ---- dynamic linking ----
  let dlError = null; const dlErrorStr = m.calloc(512);
  def('dlopen', 'p(pi)', function* (p) { if (!p) return 0x7fffffff; try { return yield* rt.dlopen(S(p)); } catch (e) { if (!(e instanceof NativeError)) throw e; dlError = e.message; return 0; } });
  def('dlsym', 'p(pp)', (h, n) => { const name = S(n), a = rt.symbol(name, rt.handle(h)); if (!a) dlError = `undefined symbol: ${name}`; return a; });
  def('dlclose', 'i(p)', () => 0); def('dlerror', 'p()', () => { if (dlError === null) return 0; m.putStr(dlErrorStr, dlError, 512); dlError = null; return dlErrorStr; });
  def('dladdr', 'i(pp)', (a, info) => { const l = m.libs.find(l => a >= l.base && a < l.base + l.size); if (!l) return 0; l.namePtr ||= m.str(l.path || l.name); let best = null; for (const s of l.syms) if (s.shndx && l.base + s.value <= a && (!best || s.value > best.value)) best = s; [l.namePtr, l.base, best ? best.namePtr ||= m.str(best.name) : 0, best ? l.base + best.value : 0].forEach((v, i) => m.setPtr(info + i * m.psize, v)); return 1; });
  def('dl_iterate_phdr', 'i(pp)', function* (cb, arg, t) {
    const info = m.calloc(64);
    try { for (const l of [...m.libs]) { l.namePtr ||= m.str(l.path || l.name); const P = m.psize; m.setPtr(info, l.base); m.setPtr(info + P, l.namePtr); m.setPtr(info + 2 * P, l.phdr); m.u16[(info + 3 * P) >> 1] = l.phn; const r = (yield* t.call(cb, [info, W ? 64 : 16, arg])).w; if (r) return r; } return 0; }
    finally { m.free(info); }
  });
  def('android_set_abort_message', 'v(p)', s => { rt.lastLog = S(s); });

  // names that only libraries built against glibc use (the sample app is built that way)
  def('__getauxval', 'l(l)', k => BigInt(k === 16n ? 0x83 : 0)); def('__isoc23_strtoul', 'l(ppi)', (s, e, b) => BigInt.asIntN(64, parseInteger(s, e, b))); def('__isoc23_strtol', 'l(ppi)', (s, e, b) => parseInteger(s, e, b)); alias('__pthread_key_create', 'pthread_key_create'); alias('secure_getenv', 'getenv');
  def('_dl_find_object', 'i(pp)', (a, r) => { const l = m.libs.find(l => a >= l.base && a < l.base + l.size); if (!l?.eh) return -1; m.u8.fill(0, r, r + 96); m.u64[(r >> 3) + 1] = BigInt(l.base); m.u64[(r >> 3) + 2] = BigInt(l.base + l.size); m.u64[(r >> 3) + 4] = BigInt(l.base + l.eh.vaddr); return 0; });
  if (!W) installLibc32(rt, { def, alias, dataSym, fail, funcs, read, write, F });
  dataSym('__stack_chk_guard', 8, p => { m.setPtr(p, 0x5a17c0de9e3779b9n); });

  // ---- zlib ----
  const crcTable = Int32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
  const crc32 = (c, p, n) => { if (!p) return 0; c = ~c; for (let i = 0; i < n; i++) c = crcTable[(c ^ m.u8[p + i]) & 255] ^ (c >>> 8); return ~c >>> 0; };
  def('crc32', 'L(Lpp)', (c, p, n) => BigInt(crc32(Number(c), p, n)));
  def('adler32', 'L(Lpp)', (c, p, n) => { if (!p) return 1n; let a = Number(c) & 0xffff, b = Number(c) >>> 16 & 0xffff; for (let i = 0; i < n; i++) { a = (a + m.u8[p + i]) % 65521; b = (b + a) % 65521; } return BigInt((b << 16 | a) >>> 0); });
  // inflate: resumable, with zlib's counts (zstream.js)
  const streams = new Map();
  // z_stream: next_in, avail_in, total_in, next_out, avail_out, total_out, msg, state
  const Z = W ? { in: 0, nin: 8, tin: 16, out: 24, nout: 32, tout: 40, state: 56 } : { in: 0, nin: 4, tin: 8, out: 12, nout: 16, tout: 20, state: 28 };
  const strm = z => ({ nextIn: () => m.getPtr(z + Z.in), availIn: () => m.u32[(z + Z.nin) >> 2], nextOut: () => m.getPtr(z + Z.out), availOut: () => m.u32[(z + Z.nout) >> 2] });
  const bump = (a, n) => m.setPtr(a, m.getPtr(a) + n);
  const inflateInit = (z, bits) => { streams.set(z, { bits, inf: new Inflater(bits) }); m.setPtr(z + Z.tin, 0); m.setPtr(z + Z.tout, 0); m.setPtr(z + Z.state, 1); return 0; };
  def('inflateInit_', 'i(ppi)', z => inflateInit(z, 15)); def('inflateInit2_', 'i(pipi)', (z, bits) => inflateInit(z, bits));
  def('inflateReset', 'i(p)', z => { const s = streams.get(z); return s ? inflateInit(z, s.bits) : -2; }); def('inflateEnd', 'i(p)', z => streams.delete(z) ? 0 : -2);
  def('inflate', 'i(pi)', z => {
    const s = streams.get(z); if (!s) return -2; const io = strm(z);
    const n = io.availIn(), at = io.nextIn(), dst = io.nextOut();
    const [code, used, k] = s.inf.run(m.u8.subarray(at, at + n), m.u8.subarray(dst, dst + io.availOut()));
    m.setPtr(z + Z.in, at + used); m.u32[(z + Z.nin) >> 2] = n - used; bump(z + Z.tin, used);
    m.setPtr(z + Z.out, dst + k); m.u32[(z + Z.nout) >> 2] -= k; bump(z + Z.tout, k);
    return code;
  });
  def('uncompress', 'i(pppL)', (dst, dlen, src, slen) => { let out2; try { out2 = inflate(m.u8.slice(src + 2, src + Number(slen))); } catch { return -3; } const cap = m.getPtr(dlen); if (out2.length > cap) return -5; m.u8.set(out2, dst); m.setPtr(dlen, out2.length); return 0; });
}
