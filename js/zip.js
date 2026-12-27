// ZIP reader and synchronous inflate (needed because Java code expects results immediately).
export const LB = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258], LX = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
export const DB = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577], DX = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
export const table = len => { let max = 0; for (const l of len) if (l > max) max = l; const t = new Uint16Array(1 << max), n = new Uint16Array(17), nx = new Uint16Array(17); for (const l of len) if (l) n[l]++; let c = 0; for (let i = 1; i < 17; i++) { nx[i] = c; c = c + n[i] << 1; } len.forEach((l, s) => { if (!l) return; let k = nx[l]++, r = 0; for (let i = 0; i < l; i++) { r = r << 1 | k & 1; k >>= 1; } for (let i = r; i < t.length; i += 1 << l) t[i] = s << 4 | l; }); return { t, m: (1 << max) - 1 }; };
let FL, FD;
export function inflate(src, hint = 0) {
  let out = new Uint8Array(hint || src.length * 4 + 1024), o = 0, p = 0, b = 0, n = 0, last;
  const need = k => { while (n < k) { b |= (src[p++] | 0) << n; n += 8; } }, bits = k => { if (!k) return 0; need(k); const r = b & (1 << k) - 1; b >>>= k; n -= k; return r; }, grow = k => { if (o + k > out.length) { const d = new Uint8Array(Math.max(out.length * 2, o + k)); d.set(out); out = d; } };
  const sym = T => { while (n < 15) { b |= (src[p++] | 0) << n; n += 8; } const e = T.t[b & T.m]; b >>>= e & 15; n -= e & 15; return e >> 4; };
  do {
    last = bits(1); const ty = bits(2);
    if (ty === 0) { b = 0; const back = n >> 3; p -= back; n = 0; const l = src[p] | src[p + 1] << 8; p += 4; grow(l); out.set(src.subarray(p, p + l), o); o += l; p += l; continue; }
    if (ty === 3) throw new Error('inflate: Blocktyp');
    let L, Dd; if (ty === 1) { FL ||= table([...Array(288).keys()].map(i => i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)); FD ||= table(Array(30).fill(5)); L = FL; Dd = FD; }
    else { const hl = bits(5) + 257, hd = bits(5) + 1, hc = bits(4) + 4, cl = Array(19).fill(0); for (let i = 0; i < hc; i++) cl[[16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15][i]] = bits(3); const C = table(cl), l = []; while (l.length < hl + hd) { const s = sym(C); if (s < 16) l.push(s); else { let v = 0, r; if (s === 16) { v = l[l.length - 1]; r = 3 + bits(2); } else r = s === 17 ? 3 + bits(3) : 11 + bits(7); while (r--) l.push(v); } } L = table(l.slice(0, hl)); Dd = table(l.slice(hl)); }
    for (;;) { const s = sym(L); if (s < 256) { if (o >= out.length) grow(1); out[o++] = s; } else if (s === 256) break; else { const len = LB[s - 257] + bits(LX[s - 257]), d = sym(Dd), dist = DB[d] + bits(DX[d]); grow(len); for (let i = 0; i < len; i++, o++) out[o] = out[o - dist]; } if (p > src.length + 8) throw new Error('inflate: Daten unvollständig'); }
  } while (!last);
  inflate.used = p - (n >> 3); return out.subarray(0, o);
}
export function readZip(buf) {
  const u8 = new Uint8Array(buf), dv = new DataView(buf); let e = u8.length - 22; while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--; if (e < 0) throw new Error('Das ist keine gültige APK (ZIP-Verzeichnis fehlt)');
  const n = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true); const td = new TextDecoder(), files = new Map();
  for (let i = 0; i < n; i++) { const m = dv.getUint16(p + 10, true), cs = dv.getUint32(p + 20, true), us = dv.getUint32(p + 24, true), nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lo = dv.getUint32(p + 42, true); const name = td.decode(u8.subarray(p + 46, p + 46 + nl)); const st = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true); files.set(name, { m, raw: u8.subarray(st, st + cs), size: us }); p += 46 + nl + xl + cl; }
  return { files, get(name) { const f = files.get(name); if (!f) return null; if (!f.data) f.data = f.m === 0 ? f.raw : inflate(f.raw, f.size); return f.data; }, has: n => files.has(n), names: () => [...files.keys()] };
}
