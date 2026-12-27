// The rest of Bionic and libz that older native code (game engines) imports: zlib deflate, sockets and name lookup
// without a network, processes that cannot be started, wide characters and odds and ends. Installed after libc.js.
import { bindHost } from './bind.js';

const EPERM = 1, ENOENT = 2, EINTR = 4, EBADF = 9, ECHILD = 10, EACCES = 13, EINVAL = 22, ENOSYS = 38, ENOTSOCK = 88, EAFNOSUPPORT = 97, ENETUNREACH = 101, ENOTCONN = 107;

// ---- deflate: LZ77 with the fixed Huffman code (RFC 1951), good enough for save games and network payloads ----
const LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DEXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const reverse = (code, n) => { let r = 0; while (n--) { r = r << 1 | code & 1; code >>>= 1; } return r; };

export class Deflater {
  constructor(level = 6) { this.level = level; this.out = []; this.bits = 0; this.nbits = 0; this.history = new Uint8Array(0); }
  put(v, n) { this.bits |= v << this.nbits; this.nbits += n; while (this.nbits >= 8) { this.out.push(this.bits & 255); this.bits >>>= 8; this.nbits -= 8; } }
  sym(s) { const [code, n] = s < 144 ? [0x30 + s, 8] : s < 256 ? [0x190 + s - 144, 9] : s < 280 ? [s - 256, 7] : [0xc0 + s - 280, 8]; this.put(reverse(code, n), n); }
  align() { if (this.nbits) this.put(0, 8 - this.nbits); }
  stored(data, final) {
    let at = 0;
    do {
      const n = Math.min(65535, data.length - at), last = at + n === data.length;
      this.put(final && last ? 1 : 0, 3); this.align(); this.put(n & 255, 8); this.put(n >> 8, 8); this.put(~n & 255, 8); this.put(~n >> 8 & 255, 8);
      for (let i = 0; i < n; i++) this.out.push(data[at + i]); at += n;
    } while (at < data.length);
  }
  // one block of data; matches may reach into the data of earlier blocks
  block(data, final) {
    if (!this.level) return this.stored(data, final);
    const skip = this.history.length, src = new Uint8Array(skip + data.length); src.set(this.history); src.set(data, skip);
    const head = new Int32Array(32768).fill(-1), prev = new Int32Array(32768), depth = 4 << Math.min(8, this.level >> 0);
    const hash = i => (src[i] << 10 ^ src[i + 1] << 5 ^ src[i + 2]) & 32767, end = src.length;
    const insert = i => { if (i + 2 < end) { const h = hash(i); prev[i & 32767] = head[h]; head[h] = i; } };
    for (let i = 0; i < skip; i++) insert(i);
    this.put(final ? 3 : 2, 3);
    for (let i = skip; i < end;) {
      let best = 0, dist = 0;
      if (i + 2 < end) {
        const max = Math.min(258, end - i);
        for (let j = head[hash(i)], n = depth; j >= 0 && i - j <= 32768 && n--;) {
          if (!best || src[j + best] === src[i + best]) { let k = 0; while (k < max && src[j + k] === src[i + k]) k++; if (k > best) { best = k; dist = i - j; if (k === max) break; } }
          const next = prev[j & 32767]; if (next >= j) break; j = next;
        }
      }
      if (best >= 3) {
        let l = 28; while (LBASE[l] > best) l--; this.sym(257 + l); this.put(best - LBASE[l], LEXT[l]);
        let d = 29; while (DBASE[d] > dist) d--; this.put(reverse(d, 5), 5); this.put(dist - DBASE[d], DEXT[d]);
        while (best--) insert(i++);
      } else { this.sym(src[i]); insert(i++); }
    }
    this.sym(256); this.history = src.slice(Math.max(0, end - 32768));
  }
  take() { const r = Uint8Array.from(this.out); this.out = []; return r; }
}

const CRC = Int32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
const crc32 = (c, d) => { c = ~c; for (let i = 0; i < d.length; i++) c = CRC[(c ^ d[i]) & 255] ^ (c >>> 8); return ~c >>> 0; };
const adler32 = (v, d) => { let a = v & 0xffff, b = v >>> 16; for (let i = 0; i < d.length;) { for (const stop = Math.min(d.length, i + 3800); i < stop; i++) { a += d[i]; b += a; } a %= 65521; b %= 65521; } return (b << 16 | a) >>> 0; };

// A whole zlib (windowBits 8..15), gzip (> 15) or raw (< 0) stream, produced piece by piece.
export class ZStream {
  constructor(level, bits) { this.level = level < 0 ? 6 : level; this.kind = bits < 0 ? 'raw' : bits > 15 ? 'gzip' : 'zlib'; this.d = new Deflater(this.level); this.pending = []; this.npending = 0; this.check = this.kind === 'gzip' ? 0 : 1; this.total = 0; this.started = false; this.done = false; }
  header() {
    if (this.started) return; this.started = true;
    if (this.kind === 'zlib') this.d.out.push(0x78, 0x9c);
    else if (this.kind === 'gzip') this.d.out.push(31, 139, 8, 0, 0, 0, 0, 0, 0, 3);
  }
  // flush: 0 none, 1 partial, 2 sync, 3 full, 4 finish
  push(data, flush) {
    this.header();
    if (data.length) { this.pending.push(data); this.npending += data.length; this.total += data.length; this.check = this.kind === 'gzip' ? crc32(this.check, data) : adler32(this.check, data); }
    if (!flush && this.npending < 65536) return this.d.take();
    const all = new Uint8Array(this.npending); let at = 0; for (const p of this.pending) { all.set(p, at); at += p.length; }
    this.pending = []; this.npending = 0;
    const d = this.d;
    if (flush === 4) {
      d.block(all, true); d.align(); const c = this.check;
      if (this.kind === 'zlib') d.out.push(c >>> 24, c >>> 16 & 255, c >>> 8 & 255, c & 255);
      else if (this.kind === 'gzip') for (const v of [c, this.total]) d.out.push(v & 255, v >>> 8 & 255, v >>> 16 & 255, v >>> 24 & 255);
      this.done = true;
    } else {
      if (all.length) d.block(all, false);
      if (flush) d.stored(new Uint8Array(0), false);
      if (flush === 3) d.history = new Uint8Array(0);
    }
    return d.take();
  }
}

export function installLibcMore(rt) {
  const m = rt.machine, vm = rt.vm, funcs = rt.funcs, W = m.is64, P = m.psize;
  const def = (name, sig, fn) => { if (!funcs.has(name)) funcs.set(name, bindHost(vm, m, sig, fn)); };
  const data = (name, size, init) => { if (rt.data.has(name)) return; const p = m.calloc(size); rt.data.set(name, p); init?.(p); };
  const errno = (t, e, r = -1) => { m.i32[(t.errnoPtr ||= m.calloc(8)) >>> 2] = e; return r; };
  const S = p => m.cstr(p), fds = rt.fds;
  const path = p => { const s = S(p); return s[0] === '/' ? s : (rt.cwd || '/').replace(/\/$/, '') + '/' + s; };
  const putLong = (a, v) => m.setPtr(a, typeof v === 'bigint' ? v : Math.trunc(v));
  // calls another host function with int/pointer arguments and returns its int result
  const host = function* (t, name, ...args) { const keep = args.map((_, i) => t.x(i)); args.forEach((a, i) => t.setX(i, a)); const r = funcs.get(name)(t); if (r && r.next) yield* r; const v = t.xi(0); keep.forEach((a, i) => t.setX(i, a)); return v; };
  const hostNow = (t, name, ...args) => { const g = host(t, name, ...args); const r = g.next(); if (!r.done) throw new Error(`${name} blocked`); return r.value; };
  function* pause(ms) { const v = vm.cur; if (!v) return; const until = vm.now() + ms; v.cond = () => false; v.until = until; yield 'block'; v.cond = null; v.until = Infinity; }

  // ---- memory and strings ----
  def('memmem', 'p(pppp)', (h, hn, n, nn) => { if (!nn) return h; const u = m.u8; for (let i = h; i + nn <= h + hn; i++) { let k = 0; while (k < nn && u[i + k] === u[n + k]) k++; if (k === nn) return i; } return 0; });
  def('strsep', 'p(pp)', (sp, delim) => { const s = m.getPtr(sp); if (!s) return 0; const set = new Set(m.bytes(delim, m.strlen(delim))), u = m.u8; let e = s; while (u[e] && !set.has(u[e])) e++; if (u[e]) { u[e] = 0; m.setPtr(sp, e + 1); } else m.setPtr(sp, 0); return s; });
  def('strxfrm', 'p(ppp)', (d, s, n) => { const l = m.strlen(s); if (l < n) m.u8.copyWithin(d, s, s + l + 1); return l; });
  if (W) { def('div', 'l(ii)', (a, b) => b ? BigInt.asUintN(32, BigInt(a / b | 0)) | BigInt(a % b) << 32n : 0n); }
  else { def('div', 'v(pii)', (r, a, b) => { m.i32[r >>> 2] = b ? a / b : 0; m.i32[(r >>> 2) + 1] = b ? a % b : 0; }); alias32('ldiv', 'div'); }
  function alias32(a, b) { if (!funcs.has(a)) funcs.set(a, funcs.get(b)); }
  data('data_start', 8);

  // ---- wide characters (wchar_t is 4 bytes, multibyte text is UTF-8) ----
  const wlen = p => { let n = 0; while (m.u32[(p >>> 2) + n]) n++; return n; };
  const wstr = p => { let s = ''; for (let i = 0; i < wlen(p); i++) s += String.fromCodePoint(Math.min(0x10ffff, m.u32[(p >>> 2) + i])); return s; };
  const wput = (d, s, max) => { const c = [...s]; if (c.length >= max) return 0; c.forEach((x, i) => { m.u32[(d >>> 2) + i] = x.codePointAt(0); }); m.u32[(d >>> 2) + c.length] = 0; return c.length; };
  def('wcscpy', 'p(pp)', (d, s) => { m.u8.copyWithin(d, s, s + (wlen(s) + 1) * 4); return d; });
  def('wcsncpy', 'p(ppp)', (d, s, n) => { const l = Math.min(wlen(s), n); m.u8.copyWithin(d, s, s + l * 4); m.u8.fill(0, d + l * 4, d + n * 4); return d; });
  def('wcscoll', 'i(pp)', (a, b) => { for (let i = 0; ; i++) { const x = m.i32[(a >>> 2) + i], y = m.i32[(b >>> 2) + i]; if (x !== y) return x < y ? -1 : 1; if (!x) return 0; } });
  def('wcsxfrm', 'p(ppp)', (d, s, n) => { const l = wlen(s); if (l < n) m.u8.copyWithin(d, s, s + (l + 1) * 4); return l; });
  for (const [name, sig] of [['wcstol', 'L(ppi)'], ['wcstoul', 'L(ppi)']]) def(name, sig, (s, end, base, t) => {
    const txt = wstr(s).replace(/[^\x00-\x7f][^]*$/, ''), buf = m.str(txt), endp = m.calloc(8), r = name === 'wcstol' ? 'strtol' : 'strtoul';
    try { const v = hostNow(t, r, buf, endp, base); if (end) m.setPtr(end, s + (m.getPtr(endp) - buf) * 4); return BigInt(v); } finally { m.free(buf); m.free(endp); }
  });
  def('wcsftime', 'p(pppp)', (dst, max, fmt, tm, t) => {
    const f = m.str(wstr(fmt)), out = m.calloc(1024);
    try { const n = hostNow(t, 'strftime', out, 1024, f, tm); return n ? wput(dst, m.cstr(out), max) : 0; } finally { m.free(f); m.free(out); }
  });
  // wctype_t: index into this list (0: unknown class)
  const CLASSES = ['', 'alnum', 'alpha', 'blank', 'cntrl', 'digit', 'graph', 'lower', 'print', 'punct', 'space', 'upper', 'xdigit'];
  const TESTS = [null, /[\p{L}0-9]/u, /\p{L}/u, /[ \t]/, /\p{Cc}/u, /[0-9]/, /[^\p{C}\p{Z}]/u, /\p{Ll}/u, /[^\p{C}]/u, /[\p{P}\p{S}]/u, /\s/, /\p{Lu}/u, /[0-9A-Fa-f]/];
  def('wctype', 'L(p)', p => BigInt(Math.max(0, CLASSES.indexOf(S(p)))));
  def('iswctype', 'i(ii)', (c, k) => c > 0 && c < 0x110000 && TESTS[k]?.test(String.fromCodePoint(c)) ? 1 : 0);
  alias32('wctype_l', 'wctype'); alias32('iswctype_l', 'iswctype'); alias32('wcscoll_l', 'wcscoll'); alias32('wcsxfrm_l', 'wcsxfrm'); alias32('strxfrm_l', 'strxfrm'); alias32('strcoll_l', 'strcoll');
  def('getwc', 'i(p)', (fp, t) => {
    const c = hostNow(t, 'getc', fp); if (c < 0xc0) return c;
    let n = c >= 0xf0 ? 3 : c >= 0xe0 ? 2 : 1, v = c & (0x3f >> n); while (n--) { const d = hostNow(t, 'getc', fp); if (d < 0) return -1; v = v << 6 | d & 63; } return v;
  });
  alias32('fgetwc', 'getwc');
  def('ungetwc', 'i(ip)', (c, fp, t) => { if (c < 0) return -1; const b = m.enc.encode(String.fromCodePoint(c)); for (let i = b.length; i--;) hostNow(t, 'ungetc', b[i], fp); return c; });
  def('putwc', 'i(ip)', (c, fp, t) => { for (const b of m.enc.encode(String.fromCodePoint(c >>> 0 > 0x10ffff ? 0xfffd : c))) hostNow(t, 'fputc', b, fp); return c; });
  alias32('fputwc', 'putwc');

  // ---- threads ----
  def('pthread_attr_getdetachstate', 'i(pp)', (a, p) => { m.i32[p >>> 2] = m.u32[a >>> 2] & 1; return 0; });
  def('pthread_getcpuclockid', 'i(pp)', (h, p) => { m.i32[p >>> 2] = 3; return 0; }); // CLOCK_THREAD_CPUTIME_ID
  // struct __pthread_cleanup_t { prev, routine, arg }; routine and argument are also kept here, the stack is reused on exit
  def('__pthread_cleanup_push', 'v(ppp)', (c, fn, arg, t) => { const list = t.cleanup ||= []; m.setPtr(c, list.length ? list[list.length - 1].c : 0); m.setPtr(c + P, fn); m.setPtr(c + 2 * P, arg); list.push({ c, fn, arg }); });
  def('__pthread_cleanup_pop', 'v(pi)', function* (c, run, t) { const list = t.cleanup || [], i = list.findLastIndex(x => x.c === c); if (i < 0) return; const [x] = list.splice(i); if (run) yield* t.call(x.fn, [x.arg]); });
  const threadExit = rt.threadExit;
  rt.threadExit = function* (t) { for (const x of (t.cleanup || []).splice(0).reverse()) yield* t.call(x.fn, [x.arg]); yield* threadExit(t); };
  def('sigsuspend', 'i(p)', function* (set, t) { yield* pause(100); return errno(t, EINTR); });
  def('__google_potentially_blocking_region_begin', 'v()', () => { }); def('__google_potentially_blocking_region_end', 'v()', () => { });

  // ---- processes: there is no second process ----
  def('execl', 'i(p)', (p, t) => errno(t, EACCES)); def('execlp', 'i(p)', (p, t) => errno(t, EACCES)); def('execle', 'i(p)', (p, t) => errno(t, EACCES)); def('execve', 'i(ppp)', (a, b, c, t) => errno(t, EACCES)); def('execvp', 'i(pp)', (a, b, t) => errno(t, EACCES));
  def('vfork', 'i()', t => errno(t, ENOSYS));
  def('popen', 'p(pp)', (c, mode, t) => errno(t, ENOSYS, 0)); def('pclose', 'i(p)', (p, t) => errno(t, ECHILD));
  def('waitpid', 'i(ipi)', (p, s, o, t) => errno(t, ECHILD)); def('wait', 'i(p)', (s, t) => errno(t, ECHILD));
  def('ptrace', 'L(ipLL)', (r, pid, a, d, t) => BigInt(errno(t, EPERM)));
  const ticks = () => Math.floor(performance.now() / 10);
  def('times', 'L(p)', p => { if (p) { putLong(p, ticks()); putLong(p + P, 0); putLong(p + 2 * P, 0); putLong(p + 3 * P, 0); } return BigInt(ticks()); });

  // ---- files ----
  def('dup2', 'i(ii)', (a, b, t) => { const f = fds.get(a); if (!f || b < 0) return errno(t, EBADF); if (a !== b) fds.set(b, f); return b; });
  def('flock', 'i(ii)', (fd, op, t) => fds.has(fd) ? 0 : errno(t, EBADF));
  def('writev', 'p(ipi)', function* (fd, iov, n, t) { let total = 0; for (let i = 0; i < n; i++) { const base = m.getPtr(iov + i * 2 * P), len = m.getPtr(iov + i * 2 * P + P); if (!len) continue; const r = yield* host(t, 'write', fd, base, len); if (r < 0) return total ? total : -1; total += r; } return total; });
  def('readv', 'p(ipi)', function* (fd, iov, n, t) { let total = 0; for (let i = 0; i < n; i++) { const base = m.getPtr(iov + i * 2 * P), len = m.getPtr(iov + i * 2 * P + P); if (!len) continue; const r = yield* host(t, 'read', fd, base, len); if (r < 0) return total ? total : -1; total += r; if (r < len) break; } return total; });
  def('utime', 'i(pp)', (p, times, t) => { const node = vm.fs.get(path(p)); if (!node) return errno(t, ENOENT); node.t = times ? m.getPtr(times + P) * 1000 : Date.now(); vm.fs.onChange?.(vm.fs.key); return 0; });
  def('truncate', 'i(pL)', (p, n, t) => { const node = vm.fs.get(path(p)); if (!node || node.dir) return errno(t, ENOENT); const len = Number(n); if (len < 0) return errno(t, EINVAL); if (len > node.d.length) { const d = new Uint8Array(len); d.set(node.d.subarray(0, node.len)); node.d = d; } else if (len > node.len) node.d.fill(0, node.len, len); node.len = len; node.t = Date.now(); vm.fs.onChange?.(vm.fs.key); return 0; });
  def('readdir_r', 'i(ppp)', (dir, entry, result, t) => { const e = hostNow(t, 'readdir', dir) >>> 0; if (e) m.u8.copyWithin(entry, e, e + 280); m.setPtr(result, e ? entry : 0); return 0; });
  // struct statfs: 32 bit ARM has 32 bit type/bsize and packed 64 bit counts (84 bytes), LP64 has 64 bit fields
  def('statfs', 'i(pp)', (p, b, t) => {
    if (!vm.fs.get(path(p))) return errno(t, ENOENT);
    m.u8.fill(0, b, b + (W ? 120 : 84)); const u32 = (o, v) => m.dv.setUint32(b + o, v, true), counts = [262144n, 196608n, 196608n, 65536n, 60000n];
    if (W) { m.dv.setBigUint64(b, 0xef53n, true); m.dv.setBigUint64(b + 8, 4096n, true); counts.forEach((v, i) => m.dv.setBigUint64(b + 16 + 8 * i, v, true)); u32(64, 255); u32(72, 4096); }
    else { u32(0, 0xef53); u32(4, 4096); counts.forEach((v, i) => m.dv.setBigUint64(b + 8 + 8 * i, v, true)); u32(56, 255); u32(60, 4096); }
    return 0;
  });
  def('select', 'i(ipppp)', function* (n, rd, wr, ex, tv, t) {
    let ready = 0; n = Math.min(Math.max(n, 0), 1024);
    for (const [set, isEx] of [[rd, 0], [wr, 0], [ex, 1]]) if (set) for (let fd = 0; fd < n; fd++) {
      const w = (set >>> 2) + (fd >> 5), bit = 1 << (fd & 31); if (!(m.u32[w] & bit)) continue;
      const f = fds.get(fd); if (!f) return errno(t, EBADF);
      // a socket becomes ready only after its connection failed
      if (!isEx && (!f.sock || f.err)) ready++; else m.u32[w] &= ~bit;
    }
    if (!ready) yield* pause(tv ? m.getPtr(tv) * 1000 + m.getPtr(tv + P) / 1000 : 100);
    return ready;
  });

  // ---- sockets: they can be made, but nothing is reachable ----
  let nextSock = 600;
  const sock = (t, fd) => { const f = fds.get(fd); if (!f) return errno(t, EBADF, null); if (!f.sock) return errno(t, ENOTSOCK, null); return f; };
  const fails = e => (fd, t) => { if (sock(t, fd)) errno(t, e); return -1; };
  def('socket', 'i(iii)', (family, type, proto, t) => { if (family !== 2 && family !== 10 && family !== 1) return errno(t, EAFNOSUPPORT); while (fds.has(nextSock)) nextSock++; fds.set(nextSock, { sock: true, family, pos: 0, err: 0, node: { dev: 'null', d: new Uint8Array(0), len: 0 } }); return nextSock++; });
  def('connect', 'i(ipi)', (fd, a, n, t) => { const f = sock(t, fd); if (f) { f.err = ENETUNREACH; errno(t, ENETUNREACH); } return -1; });
  def('bind', 'i(ipi)', fails(EACCES)); def('listen', 'i(ii)', (fd, n, t) => { if (sock(t, fd)) errno(t, EINVAL); return -1; });
  def('accept', 'i(ipp)', (fd, a, n, t) => { if (sock(t, fd)) errno(t, EINVAL); return -1; });
  const notConn = (fd, t) => { if (sock(t, fd)) errno(t, ENOTCONN); return -1; };
  def('send', 'p(ippi)', (fd, b, n, fl, t) => notConn(fd, t)); def('recv', 'p(ippi)', (fd, b, n, fl, t) => notConn(fd, t));
  def('sendmsg', 'p(ipi)', (fd, msg, fl, t) => notConn(fd, t)); def('recvmsg', 'p(ipi)', (fd, msg, fl, t) => notConn(fd, t));
  def('recvfrom', 'p(ippipp)', (fd, b, n, fl, a, al, t) => notConn(fd, t));
  def('sendto', 'p(ippipi)', (fd, b, n, fl, a, al, t) => { if (sock(t, fd)) errno(t, ENETUNREACH); return -1; });
  def('shutdown', 'i(ii)', (fd, how, t) => notConn(fd, t));
  def('sendfile', 'p(iipp)', (o, i, off, n, t) => errno(t, EINVAL));
  def('getpeername', 'i(ipp)', (fd, a, n, t) => notConn(fd, t));
  def('getsockname', 'i(ipp)', (fd, a, n, t) => { const f = sock(t, fd); if (!f) return -1; const len = Math.min(m.u32[n >>> 2], f.family === 10 ? 28 : 16); m.u8.fill(0, a, a + len); m.u16[a >>> 1] = f.family; m.u32[n >>> 2] = len; return 0; });
  def('setsockopt', 'i(iiipi)', (fd, l, o, v, n, t) => sock(t, fd) ? 0 : -1);
  def('getsockopt', 'i(iiipp)', (fd, level, opt, v, n, t) => { const f = sock(t, fd); if (!f) return -1; if (v && m.u32[n >>> 2] >= 4) { m.i32[v >>> 2] = level === 1 && opt === 4 ? f.err : 0; m.u32[n >>> 2] = 4; if (level === 1 && opt === 4) f.err = 0; } return 0; });

  // ---- addresses and names ----
  const ipv4 = s => { const p = s.split('.'); if (p.length > 4 || !p.every(x => /^(0x[0-9a-f]+|\d+)$/i.test(x))) return null; const v = p.map(x => /^0[0-7]+$/.test(x) ? parseInt(x, 8) : Number(x)); const last = v.pop(); if (v.some(x => x > 255) || last >= 2 ** (8 * (4 - v.length))) return null; let n = last; v.forEach((x, i) => { n += x * 2 ** (24 - 8 * i); }); return [n >>> 24, n >>> 16 & 255, n >>> 8 & 255, n & 255]; };
  const ipv6 = s => {
    const halves = s.split('::'); if (halves.length > 2) return null;
    const words = h => { if (!h) return []; const r = []; for (const g of h.split(':')) { if (g.includes('.')) { const a = ipv4(g); if (!a) return [NaN]; r.push(a[0] << 8 | a[1], a[2] << 8 | a[3]); } else r.push(/^[0-9a-f]{1,4}$/i.test(g) ? parseInt(g, 16) : NaN); } return r; };
    const a = words(halves[0]), b = halves.length === 2 ? words(halves[1]) : [];
    if (halves.length === 2 ? a.length + b.length > 7 : a.length !== 8) return null;
    const all = [...a, ...Array(8 - a.length - b.length).fill(0), ...b]; return all.some(Number.isNaN) ? null : all.flatMap(w => [w >> 8, w & 255]);
  };
  const text = (family, a) => {
    const b = m.u8.subarray(a, a + (family === 2 ? 4 : 16)); if (family === 2) return b.join('.');
    const w = Array.from({ length: 8 }, (_, i) => b[2 * i] << 8 | b[2 * i + 1]); let at = -1, len = 1;
    for (let i = 0; i < 8; i++) { let j = i; while (j < 8 && !w[j]) j++; if (j - i > len) { at = i; len = j - i; } }
    const h = x => x.map(v => v.toString(16)).join(':'); return at < 0 ? h(w) : h(w.slice(0, at)) + '::' + h(w.slice(at + len));
  };
  def('inet_addr', 'i(p)', p => { const a = ipv4(S(p).trim()); return a ? a[0] | a[1] << 8 | a[2] << 16 | a[3] << 24 : -1; });
  def('inet_aton', 'i(pp)', (p, r) => { const a = ipv4(S(p).trim()); if (!a) return 0; if (r) m.u8.set(a, r); return 1; });
  let ntoa = 0; def('inet_ntoa', 'p(i)', v => { ntoa ||= m.calloc(16); m.putStr(ntoa, [v & 255, v >>> 8 & 255, v >>> 16 & 255, v >>> 24].join('.'), 16); return ntoa; });
  def('inet_pton', 'i(ipp)', (family, s, r, t) => { if (family !== 2 && family !== 10) return errno(t, EAFNOSUPPORT); const a = (family === 2 ? (x => /^\d+\.\d+\.\d+\.\d+$/.test(x) ? ipv4(x) : null) : ipv6)(S(s)); if (!a) return 0; m.u8.set(a, r); return 1; });
  def('inet_ntop', 'p(ippp)', (family, a, d, n, t) => { if (family !== 2 && family !== 10) return errno(t, EAFNOSUPPORT, 0); const s = text(family, a); if (s.length >= n) return errno(t, 28, 0); m.putStr(d, s, n); return d; });
  def('gethostname', 'i(pp)', (p, n, t) => { if (n <= 9) return errno(t, 36); m.putStr(p, 'localhost', n); return 0; });
  def('gethostbyname', 'p(p)', () => 0); def('gethostbyaddr', 'p(ppi)', () => 0);
  // struct addrinfo (Bionic): flags, family, socktype, protocol, addrlen, canonname, addr, next
  const AI = W ? { canon: 24, addr: 32, next: 40, size: 48 } : { canon: 20, addr: 24, next: 28, size: 32 };
  def('getaddrinfo', 'i(pppp)', (node, service, hints, res) => {
    m.setPtr(res, 0);
    const name = node ? S(node) : null, hflags = hints ? m.i32[hints >>> 2] : 0, want = hints ? m.i32[(hints >>> 2) + 1] : 0, type = hints && m.i32[(hints >>> 2) + 2] || 1;
    const port = service ? Number(S(service)) : 0; if (!Number.isInteger(port)) return 9; // EAI_SERVICE
    let family = 2, addr = name === null ? (hflags & 1 ? [0, 0, 0, 0] : [127, 0, 0, 1]) : ipv4(name) || (name === 'localhost' ? [127, 0, 0, 1] : null);
    if (!addr && name !== null) { addr = ipv6(name); family = 10; }
    if (!addr) return hflags & 4 ? 8 : 7; // EAI_NONAME for AI_NUMERICHOST, else EAI_NODATA: there is no network
    if (want && want !== family) return 5; // EAI_FAMILY
    const size = family === 2 ? 16 : 28, ai = m.calloc(AI.size), sa = m.calloc(size);
    m.i32[(ai >>> 2) + 1] = family; m.i32[(ai >>> 2) + 2] = type; m.i32[(ai >>> 2) + 3] = type === 2 ? 17 : 6; m.u32[(ai >>> 2) + 4] = size; m.setPtr(ai + AI.addr, sa);
    m.u16[sa >>> 1] = family; m.u8[sa + 2] = port >> 8; m.u8[sa + 3] = port & 255; m.u8.set(addr, sa + (family === 2 ? 4 : 8)); m.setPtr(res, ai); return 0;
  });
  def('freeaddrinfo', 'v(p)', p => { while (p) { const next = m.getPtr(p + AI.next); m.free(m.getPtr(p + AI.addr)); m.free(p); p = next; } });
  const gai = new Map(); def('gai_strerror', 'p(i)', e => gai.get(e) || gai.set(e, m.str({ 5: 'ai_family not supported', 7: 'No address associated with hostname', 8: 'hostname nor servname provided, or not known', 9: 'servname not supported for ai_socktype' }[e] || 'Name or service not known')).get(e));
  def('getnameinfo', 'i(pippipi)', (sa, salen, host_, hn, serv, sn, flags) => { const family = m.u16[sa >>> 1]; if (family !== 2 && family !== 10) return 5; if (host_ && hn) { if (flags & 8) return 8; m.putStr(host_, text(family, sa + (family === 2 ? 4 : 8)), hn); } if (serv && sn) m.putStr(serv, String(m.u8[sa + 2] << 8 | m.u8[sa + 3]), sn); return 0; });

  // ---- zlib deflate ----
  // z_stream: next_in, avail_in, total_in, next_out, avail_out, total_out, msg, state, ..., data_type, adler
  const Z = W ? { in: 0, nin: 8, tin: 16, out: 24, nout: 32, tout: 40, state: 56, adler: 96 } : { in: 0, nin: 4, tin: 8, out: 12, nout: 16, tout: 20, state: 28, adler: 48 };
  const streams = new Map();
  const init = (z, level, bits) => { streams.set(z, { level, bits, z: new ZStream(level, bits), queue: new Uint8Array(0), at: 0, flushed: -1 }); m.setPtr(z + Z.tin, 0); m.setPtr(z + Z.tout, 0); m.setPtr(z + Z.state, 1); m.setPtr(z + Z.adler, bits > 15 ? 0 : 1); return 0; };
  def('deflateInit_', 'i(pipi)', (z, level) => init(z, level, 15));
  def('deflateInit2_', 'i(piiiiipi)', (z, level, method, bits) => method === 8 ? init(z, level, bits) : -2);
  def('deflateReset', 'i(p)', z => { const s = streams.get(z); return s ? init(z, s.level, s.bits) : -2; });
  def('deflateEnd', 'i(p)', z => streams.delete(z) ? 0 : -2);
  def('deflateBound', 'L(pL)', (z, n) => BigInt(Number(n) + (Number(n) >> 3) + 64));
  def('deflate', 'i(pi)', (z, flush) => {
    const s = streams.get(z); if (!s || flush < 0 || flush > 5) return -2;
    const nin = m.u32[(z + Z.nin) >>> 2], at = m.getPtr(z + Z.in);
    let progress = false;
    if (!s.z.done && (nin || flush && s.flushed !== flush)) {
      const chunk = s.z.push(m.u8.slice(at, at + nin), flush === 5 ? 2 : flush);
      m.setPtr(z + Z.in, at + nin); m.u32[(z + Z.nin) >>> 2] = 0; m.setPtr(z + Z.tin, m.getPtr(z + Z.tin) + nin); m.setPtr(z + Z.adler, s.z.check);
      const rest = s.queue.subarray(s.at), q = new Uint8Array(rest.length + chunk.length); q.set(rest); q.set(chunk, rest.length); s.queue = q; s.at = 0;
      s.flushed = flush; progress = true;
    }
    const k = Math.min(m.u32[(z + Z.nout) >>> 2], s.queue.length - s.at), dst = m.getPtr(z + Z.out);
    m.u8.set(s.queue.subarray(s.at, s.at + k), dst); s.at += k;
    m.setPtr(z + Z.out, dst + k); m.u32[(z + Z.nout) >>> 2] -= k; m.setPtr(z + Z.tout, m.getPtr(z + Z.tout) + k);
    if (s.z.done && s.at >= s.queue.length) return 1; // Z_STREAM_END
    return k || progress ? 0 : -5; // Z_BUF_ERROR
  });
  const compress = (dst, dlen, src, slen, level) => { const s = new ZStream(level, 15), r = s.push(m.u8.slice(src, src + Number(slen)), 4); if (r.length > m.getPtr(dlen)) return -5; m.u8.set(r, dst); m.setPtr(dlen, r.length); return 0; };
  def('compress', 'i(pppL)', (d, dl, s, sl) => compress(d, dl, s, sl, 6)); def('compress2', 'i(pppLi)', (d, dl, s, sl, level) => compress(d, dl, s, sl, level));
  def('compressBound', 'L(L)', n => n + (n >> 3n) + 64n);
}
