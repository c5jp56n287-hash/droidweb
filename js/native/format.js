// printf and scanf for guest code, including the variable argument conventions of AArch64 and 32 bit ARM.

// Arguments of a variadic call: from the registers/stack of the call itself, or from a va_list.
export class Args {
  // fixed: number of named integer arguments, fixedF: number of named floating point arguments
  static call(t, fixed, fixedF = 0) { if (!t.m.is64) return new Args32(t.m, t, fixed, 0); const a = new Args(t.m); a.t = t; a.gr = fixed; a.vr = fixedF; a.stack = t.spReg; return a; }
  static list(t, p) { const m = t.m; if (!m.is64) return new Args32(m, t, 0, p); const a = new Args(m); a.va = p; a.stack = Number(m.u64[p >> 3]); a.grTop = Number(m.u64[(p >> 3) + 1]); a.vrTop = Number(m.u64[(p >> 3) + 2]); a.grOff = m.i32[(p + 24) >> 2]; a.vrOff = m.i32[(p + 28) >> 2]; return a; }
  constructor(m) { this.m = m; }
  _stack() { const v = this.stack; this.stack += 8; return v >> 3; }
  _int() {
    if (this.va === undefined) return this.gr < 8 ? (this.t.ctx >> 3) + this.gr++ : this._stack();
    if (this.grOff < 0) { const p = this.grTop + this.grOff; this.grOff += 8; return p >> 3; } return this._stack();
  }
  i() { const a = this._int(); return this.m.i32[a * 2]; }
  u() { const a = this._int(); return this.m.u32[a * 2]; }
  l() { const a = this._int(); return this.m.i64[a]; }
  d() {
    const m = this.m;
    if (this.va === undefined) return this.vr < 8 ? this.t.d(this.vr++) : m.f64[this._stack()];
    if (this.vrOff < 0) { const p = this.vrTop + this.vrOff; this.vrOff += 16; return m.f64[p >> 3]; } return m.f64[this._stack()];
  }
}

// 32 bit ARM (AAPCS): a stream of words, r0..r3 then the stack, or the memory a va_list points to; 64 bit values
// are aligned to an even word.
class Args32 extends Args {
  constructor(m, t, fixed, p) { super(m); this.t = t; this.n = fixed; this.p = p; }
  _word() { if (!this.p) return this.t.x(this.n++); const v = this.m.u32[this.p >>> 2]; this.p += 4; return v; }
  _wide() { if (!this.p) this.n = this.n + 1 & ~1; else this.p = this.p + 7 & ~7; const lo = this._word(); return [lo, this._word()]; }
  i() { return this._word() | 0; }
  u() { return this._word(); }
  l() { const [lo, hi] = this._wide(); return BigInt.asIntN(64, BigInt(lo) | BigInt(hi) << 32n); }
  d() { const [lo, hi] = this._wide(); const dv = new DataView(new ArrayBuffer(8)); dv.setUint32(0, lo, true); dv.setUint32(4, hi, true); return dv.getFloat64(0, true); }
}

const pad = (s, w, left, zero) => s.length >= w ? s : left ? s + ' '.repeat(w - s.length) : zero ? (/^[+\- ]?(0[xX])?/.exec(s)[0]) + '0'.repeat(w - s.length) + s.slice(/^[+\- ]?(0[xX])?/.exec(s)[0].length) : ' '.repeat(w - s.length) + s;
function fixed(x, p) { if (Math.abs(x) < 1e21) return x.toFixed(Math.min(p, 100)); return BigInt(x).toString() + (p ? '.' + '0'.repeat(p) : ''); }
const expo = (x, p) => x.toExponential(Math.min(p, 100)).replace(/e([+-])(\d)$/, 'e$10$2');
export function fmtFloat(x, conv, prec, alt) {
  const up = conv < 'a', c = conv.toLowerCase(); let s;
  if (!Number.isFinite(x)) s = Number.isNaN(x) ? 'nan' : x < 0 ? '-inf' : 'inf';
  else if (c === 'f') s = fixed(x, prec < 0 ? 6 : prec);
  else if (c === 'e') s = expo(x, prec < 0 ? 6 : prec);
  else if (c === 'a') s = (x < 0 ? '-' : '') + '0x' + Math.abs(x).toString(16) + 'p+0';
  else {
    const P = prec < 0 ? 6 : prec || 1, X = x === 0 ? 0 : +x.toExponential(Math.min(P - 1, 100)).split('e')[1];
    s = P > X && X >= -4 ? fixed(x, P - 1 - X) : expo(x, P - 1);
    if (!alt) s = s.replace(/(\.\d*?)0+(?=e|$)/, '$1').replace(/\.(?=e|$)/, '');
  }
  if (Object.is(x, -0) && s[0] !== '-') s = '-' + s;
  return up ? s.toUpperCase() : s;
}
// Format string at guest address f. Returns the bytes of the result.
export function printf(m, f, args) {
  const u = m.u8, out = []; const put = b => { for (let i = 0; i < b.length; i++) out.push(b[i]); };
  for (let p = f; u[p];) {
    let c = u[p++]; if (c !== 37) { out.push(c); continue; }
    let left = false, plus = false, space = false, alt = false, zero = false, width = 0, prec = -1, long = 0;
    for (; ; p++) { c = u[p]; if (c === 45) left = true; else if (c === 43) plus = true; else if (c === 32) space = true; else if (c === 35) alt = true; else if (c === 48) zero = true; else break; }
    const num = () => { if (u[p] === 42) { p++; return args.i(); } let n = 0; while (u[p] >= 48 && u[p] <= 57) n = n * 10 + u[p++] - 48; return n; };
    width = num(); if (width < 0) { left = true; width = -width; } if (u[p] === 46) { p++; prec = num(); }
    for (; ; p++) { c = u[p]; if (c === 106 || c === 113) long += m.is64 ? 1 : 2; else if (c === 108 || c === 122 || c === 116) long++; else if (c === 76) long = 3; else if (c === 104) long--; else break; }
    const conv = String.fromCharCode(u[p++]); let s;
    if (conv === '%') s = '%';
    else if (conv === 'd' || conv === 'i' || conv === 'u' || conv === 'x' || conv === 'X' || conv === 'o') {
      const wide = long > (m.is64 ? 0 : 1); let v = wide ? args.l() : BigInt(args.i()); const signed = conv === 'd' || conv === 'i', bits = wide ? 64 : long === -1 ? 16 : long <= -2 ? 8 : 32;
      v = signed ? BigInt.asIntN(bits, v) : BigInt.asUintN(bits, v);
      const neg = v < 0n; s = (neg ? -v : v).toString(conv === 'o' ? 8 : conv === 'x' || conv === 'X' ? 16 : 10); if (conv === 'X') s = s.toUpperCase();
      if (prec >= 0) { zero = false; s = prec === 0 && v === 0n ? '' : s.padStart(prec, '0'); }
      if (alt && v !== 0n) s = (conv === 'x' ? '0x' : conv === 'X' ? '0X' : conv === 'o' && s[0] !== '0' ? '0' : '') + s;
      if (neg) s = '-' + s; else if (signed && plus) s = '+' + s; else if (signed && space) s = ' ' + s;
    } else if ('fFeEgGaA'.includes(conv)) { const x = args.d(); s = fmtFloat(x, conv, prec, alt); if (x >= 0 && !Object.is(x, -0)) s = plus ? '+' + s : space ? ' ' + s : s; if (!Number.isFinite(x)) zero = false; }
    else if (conv === 'c') { const b = [args.i() & 255]; while (!left && b.length < width) b.unshift(32); while (left && b.length < width) b.push(32); put(b); continue; }
    else if (conv === 's') {
      const a = args.u(); let b;
      if (long > 0 && a) { let w = ''; for (let q = a >> 2; m.u32[q]; q++) w += String.fromCodePoint(m.u32[q]); b = m.enc.encode(w); }
      else if (!a) b = m.enc.encode('(null)'); else { let e = a; const max = prec < 0 ? Infinity : a + prec; while (e < max && u[e]) e++; b = u.subarray(a, e); }
      if (prec >= 0 && b.length > prec) b = b.subarray(0, prec);
      for (let i = b.length; !left && i < width; i++) out.push(32); put(b); for (let i = b.length; left && i < width; i++) out.push(32); continue;
    } else if (conv === 'p') { const v = args.u(); s = '0x' + v.toString(16); }
    else if (conv === 'n') { m.i32[args.u() >> 2] = out.length; continue; }
    else s = '%' + conv;
    put(m.enc.encode(pad(s, width, left, zero)));
  }
  return Uint8Array.from(out);
}
// sscanf: returns the number of assigned items (-1 for input failure before the first).
export function scanf(m, text, f, args) {
  const fmt = m.cstr(f); let p = 0, done = 0, any = false; const space = () => { while (/\s/.test(text[p] || '')) p++; };
  for (let i = 0; i < fmt.length; i++) {
    let c = fmt[i];
    if (/\s/.test(c)) { space(); continue; }
    if (c !== '%' || fmt[i + 1] === '%') { if (c === '%') i++; if (text[p] !== fmt[i]) break; p++; continue; }
    c = fmt[++i]; let skip = false, width = 0, long = 0; if (c === '*') { skip = true; c = fmt[++i]; }
    while (c >= '0' && c <= '9') { width = width * 10 + +c; c = fmt[++i]; }
    while ('hlLzjt'.includes(c)) { long += c === 'h' ? -1 : 1; c = fmt[++i]; }
    if (c !== 'c' && c !== '[' && c !== 'n') space();
    if (c === 'n') { if (!skip) m.i32[args.u() >> 2] = p; continue; }
    if (p >= text.length) return any ? done : -1;
    const rest = text.slice(p, width ? p + width : undefined); let match;
    if (c === 'c') { match = rest.slice(0, width || 1); if (!skip) m.u8.set(m.enc.encode(match), args.u()); }
    else if (c === 's') { match = /^\S+/.exec(rest)?.[0]; if (!match) break; if (!skip) m.putStr(args.u(), match, 1e9); }
    else if (c === '[') {
      let j = i + 1, neg = false; if (fmt[j] === '^') { neg = true; j++; } const e = fmt.indexOf(']', j + 1), set = fmt.slice(j, e); i = e;
      match = new RegExp(`^[${neg ? '^' : ''}${set.replace(/[\\\]^]/g, '\\$&')}]+`).exec(rest)?.[0]; if (!match) break; if (!skip) m.putStr(args.u(), match, 1e9);
    } else if ('fFeEgG'.includes(c)) { match = /^[+-]?((\d+\.?\d*|\.\d+)([eE][+-]?\d+)?|inf|nan)/i.exec(rest)?.[0]; if (!match) break; if (!skip) { const a = args.u(), v = Number(match.replace(/inf/i, 'Infinity')); if (long > 0) m.dv.setFloat64(a, v, true); else m.dv.setFloat32(a, v, true); } }
    else {
      const re = c === 'x' || c === 'X' || c === 'p' ? /^[+-]?(0[xX])?[0-9a-fA-F]+/ : c === 'o' ? /^[+-]?[0-7]+/ : c === 'i' ? /^[+-]?(0[xX][0-9a-fA-F]+|0[0-7]*|\d+)/ : /^[+-]?\d+/; match = re.exec(rest)?.[0]; if (!match) break;
      if (!skip) { const neg = match[0] === '-'; let d = match.replace(/^[+-]/, ''); if (/^0[0-7]+$/.test(d) && c === 'i' || c === 'o') d = '0o' + d; else if (c === 'x' || c === 'X' || c === 'p') d = '0x' + d.replace(/^0[xX]/, ''); let v = BigInt(d); if (neg) v = -v; const a = args.u(); if (long > (m.is64 ? 0 : 1)) m.dv.setBigInt64(a, v, true); else if (long === -1) m.dv.setInt16(a, Number(BigInt.asIntN(16, v)), true); else if (long < -1) m.dv.setInt8(a, Number(BigInt.asIntN(8, v))); else m.dv.setInt32(a, Number(BigInt.asIntN(32, v)), true); }
    }
    p += match.length; any = true; if (!skip) done++;
  }
  return done;
}
