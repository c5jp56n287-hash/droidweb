// Resumable inflate with zlib's behaviour: every call turns as much of the input it has into output as fits,
// and takes no more input than it used. Guests seek in their compressed files by these counts.
import { LB, LX, DB, DX, table } from '../zip.js';
const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15], STARVED = {};
let FL, FD;

export class Inflater {
  constructor(bits) {
    this.wrap = bits < 0 ? 0 : bits > 31 ? 3 : bits > 15 ? 2 : 1; // raw, zlib, gzip, either
    this.mode = this.wrap ? 'head' : 'block'; this.b = 0; this.n = 0; this.last = 0; this.len = 0; this.dist = 0;
    this.win = new Uint8Array(32768); this.w = 0; this.rest = new Uint8Array(0);
  }
  // input: the bytes offered; out: the room for output. Returns [zlib code, input used, output written].
  run(input, out) {
    const had = this.rest.length; let src = input;
    if (had) { src = new Uint8Array(had + input.length); src.set(this.rest); src.set(input, had); }
    let p = 0, b = this.b, n = this.n, o = 0, starved = false;
    const win = this.win; let w = this.w;
    const need = k => { while (n < k) { if (p >= src.length) throw STARVED; b |= src[p++] << n; n += 8; } };
    const bits = k => { if (!k) return 0; need(k); const r = b & (1 << k) - 1; b >>>= k; n -= k; return r; };
    const sym = T => { while (n < 15 && p < src.length) { b |= src[p++] << n; n += 8; } const e = T.t[b & T.m], l = e & 15; if (l > n) throw STARVED; if (!l) throw new Error('code'); b >>>= l; n -= l; return e >> 4; };
    const byte = () => bits(8);
    // state at the last point from which decoding can be repeated
    let sp = 0, sb = b, sn = n;
    const mark = () => { sp = p; sb = b; sn = n; };
    let code = 0;
    try {
      while (this.mode !== 'done') {
        mark();
        if (this.mode === 'head') {
          const first = byte(), second = byte();
          if (first === 0x1f && second === 0x8b && this.wrap > 1) {
            byte(); const fl = byte(); for (let i = 0; i < 6; i++) byte();
            if (fl & 4) { let x = byte() | byte() << 8; while (x--) byte(); }
            if (fl & 8) while (byte()); if (fl & 16) while (byte()); if (fl & 2) { byte(); byte(); }
            this.wrap = 2;
          } else { if (this.wrap === 2 || (first & 15) !== 8 || (first << 8 | second) % 31) throw new Error('header'); this.wrap = 1; }
          this.mode = 'block';
        } else if (this.mode === 'block') {
          if (this.last) { this.mode = 'tail'; continue; }
          const last = bits(1), type = bits(2);
          if (type === 0) {
            b >>>= n & 7; n -= n & 7; const len = byte() | byte() << 8; byte(); byte(); this.len = len; this.mode = 'stored';
          } else if (type === 1) {
            this.L = FL ||= table([...Array(288).keys()].map(i => i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)); this.D = FD ||= table(Array(30).fill(5)); this.mode = 'codes';
          } else if (type === 2) {
            const hl = bits(5) + 257, hd = bits(5) + 1, hc = bits(4) + 4, cl = Array(19).fill(0);
            for (let i = 0; i < hc; i++) cl[ORDER[i]] = bits(3);
            const C = table(cl), l = [];
            while (l.length < hl + hd) { const s = sym(C); if (s < 16) l.push(s); else { let v = 0, r; if (s === 16) { v = l[l.length - 1]; r = 3 + bits(2); } else r = s === 17 ? 3 + bits(3) : 11 + bits(7); while (r--) l.push(v); } }
            this.L = table(l.slice(0, hl)); this.D = table(l.slice(hl)); this.mode = 'codes';
          } else throw new Error('block type');
          this.last = last;
        } else if (this.mode === 'stored') {
          while (this.len && o < out.length) {
            let c; if (n >= 8) { c = b & 255; b >>>= 8; n -= 8; } else if (p < src.length) c = src[p++]; else { mark(); throw STARVED; }
            out[o++] = win[w] = c; w = w + 1 & 32767; this.len--;
          }
          if (this.len) break;
          this.mode = 'block';
        } else if (this.mode === 'codes') {
          for (;;) {
            while (this.len && o < out.length) { out[o++] = win[w] = win[w - this.dist & 32767]; w = w + 1 & 32767; this.len--; }
            mark();
            if (this.len) break;
            const s = sym(this.L);
            if (s < 256) { if (o >= out.length) { p = sp; b = sb; n = sn; break; } out[o++] = win[w] = s; w = w + 1 & 32767; }
            else if (s === 256) { this.mode = 'block'; break; }
            else { const len = LB[s - 257] + bits(LX[s - 257]), d = sym(this.D); this.dist = DB[d] + bits(DX[d]); this.len = len; }
          }
          if (this.mode === 'codes') break;
        } else { // tail: the checksum
          b >>>= n & 7; n -= n & 7; for (let i = this.wrap === 2 ? 8 : this.wrap ? 4 : 0; i > 0; i--) byte();
          this.mode = 'done';
        }
      }
    } catch (e) {
      if (e !== STARVED) return [-3, 0, 0];
      p = sp; b = sb; n = sn; starved = true;
    }
    let used;
    if (starved) { this.rest = src.slice(p); used = input.length; }
    else {
      // whole bytes still in the bit buffer were not used: hand them back
      while (n >= 8 && p > 0) { p--; n -= 8; }
      b &= (1 << n) - 1;
      this.rest = p < had ? src.slice(p, had) : new Uint8Array(0); used = Math.max(0, p - had);
    }
    this.b = b; this.n = n; this.w = w;
    code = this.mode === 'done' ? 1 : used || o ? 0 : -5;
    return [code, used, o];
  }
}
