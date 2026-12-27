// Synchronous PNG decoder/encoder with nine-patch support.
import { inflate } from './zip.js';
export function decodePng(u) {
  const dv = new DataView(u.buffer, u.byteOffset, u.length); let p = 8, w, h, bd, ct, il, pal, trns, np = null; const id = []; let n = 0;
  while (p < u.length) { const l = dv.getUint32(p), t = String.fromCharCode(u[p + 4], u[p + 5], u[p + 6], u[p + 7]), d = p + 8; if (t === 'IHDR') { w = dv.getUint32(d); h = dv.getUint32(d + 4); bd = u[d + 8]; ct = u[d + 9]; il = u[d + 12]; } else if (t === 'PLTE') pal = u.subarray(d, d + l); else if (t === 'tRNS') trns = u.subarray(d, d + l); else if (t === 'IDAT') { id.push(u.subarray(d, d + l)); n += l; } else if (t === 'npTc') { np = u.slice(d, d + l); const q = new DataView(np.buffer); for (const o of [4, 8, 12, 16, 20, 24, 28]) q.setInt32(o, q.getInt32(o), true); for (let i = 0; i < np[1] + np[2] + np[3]; i++) if (32 + i * 4 + 4 <= l) q.setInt32(32 + i * 4, q.getInt32(32 + i * 4), true); } else if (t === 'IEND') break; p += l + 12; }
  let z = id[0]; if (id.length > 1) { z = new Uint8Array(n); let o = 0; for (const c of id) { z.set(c, o); o += c.length; } }
  const ch = [1, 0, 3, 1, 2, 0, 4][ct], bpp = Math.max(1, ch * bd >> 3), out = new Uint8ClampedArray(w * h * 4), raw = inflate(z.subarray(2), 0); let rp = 0;
  const pass = (pw, ph, ox, oy, sx, sy) => {
    if (!pw || !ph) return; const st = (pw * ch * bd + 7) >> 3; let prev = new Uint8Array(st);
    for (let y = 0; y < ph; y++) {
      const f = raw[rp++], r = raw.subarray(rp, rp + st); rp += st;
      if (f === 1) for (let i = bpp; i < st; i++) r[i] += r[i - bpp]; else if (f === 2) for (let i = 0; i < st; i++) r[i] += prev[i]; else if (f === 3) for (let i = 0; i < st; i++) r[i] += (i >= bpp ? r[i - bpp] : 0) + prev[i] >> 1; else if (f === 4) for (let i = 0; i < st; i++) { const a = i >= bpp ? r[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0, q = a + b - c, x = Math.abs(q - a), m = Math.abs(q - b), k = Math.abs(q - c); r[i] += x <= m && x <= k ? a : m <= k ? b : c; }
      prev = r; let o = ((oy + y * sy) * w + ox) * 4;
      for (let x = 0; x < pw; x++, o += 4 * sx) {
        if (ct === 6) { const i = x * bpp, s = bd >> 3; out[o] = r[i]; out[o + 1] = r[i + s]; out[o + 2] = r[i + 2 * s]; out[o + 3] = r[i + 3 * s]; } else if (ct === 2) { const i = x * bpp, s = bd >> 3; out[o] = r[i]; out[o + 1] = r[i + s]; out[o + 2] = r[i + 2 * s]; out[o + 3] = trns && bd === 8 && trns[1] === r[i] && trns[3] === r[i + 1] && trns[5] === r[i + 2] ? 0 : 255; } else if (ct === 4) { const i = x * bpp, s = bd >> 3; out[o] = out[o + 1] = out[o + 2] = r[i]; out[o + 3] = r[i + s]; }
        else { let v; if (bd === 8) v = r[x]; else if (bd === 16) v = r[x * 2]; else { const b = x * bd; v = r[b >> 3] >> 8 - bd - (b & 7) & (1 << bd) - 1; } if (ct === 3) { out[o] = pal[v * 3]; out[o + 1] = pal[v * 3 + 1]; out[o + 2] = pal[v * 3 + 2]; out[o + 3] = trns && v < trns.length ? trns[v] : 255; } else { const g = bd < 8 ? v * 255 / ((1 << bd) - 1) : v; out[o] = out[o + 1] = out[o + 2] = g; out[o + 3] = trns && (trns[0] << 8 | trns[1]) === v ? 0 : 255; } }
      }
    }
  };
  if (il) for (const [ox, oy, sx, sy] of [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]]) pass(Math.ceil((w - ox) / sx), Math.ceil((h - oy) / sy), ox, oy, sx, sy); else pass(w, h, 0, 0, 1, 1);
  return { w, h, data: out, np };
}
const CT = Int32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ n >>> 1 : n >>> 1; return n; });
export function encodePng(w, h, rgba) { // stored (uncompressed) deflate blocks: simple and synchronous
  const raw = new Uint8Array((w * 4 + 1) * h); for (let y = 0; y < h; y++) raw.set(rgba.subarray(y * w * 4, (y + 1) * w * 4), y * (w * 4 + 1) + 1); const nb = Math.ceil(raw.length / 65535), z = new Uint8Array(raw.length + nb * 5 + 6); z[0] = 0x78; z[1] = 1; let o = 2; for (let i = 0; i < raw.length; i += 65535) { const n = Math.min(65535, raw.length - i); z[o++] = i + n >= raw.length ? 1 : 0; z[o++] = n; z[o++] = n >> 8; z[o++] = ~n; z[o++] = ~n >> 8; z.set(raw.subarray(i, i + n), o); o += n; } let a = 1, b = 0; for (const v of raw) { a = (a + v) % 65521; b = (b + a) % 65521; } z[o++] = b >> 8; z[o++] = b; z[o++] = a >> 8; z[o++] = a;
  const ck = (t, d) => { const c = new Uint8Array(d.length + 12), v = new DataView(c.buffer); v.setUint32(0, d.length); for (let i = 0; i < 4; i++) c[4 + i] = t.charCodeAt(i); c.set(d, 8); let r = -1; for (let i = 4; i < d.length + 8; i++) r = CT[(r ^ c[i]) & 255] ^ r >>> 8; v.setInt32(d.length + 8, ~r); return c; }; const ih = new Uint8Array(13), v = new DataView(ih.buffer); v.setUint32(0, w); v.setUint32(4, h); ih.set([8, 6, 0, 0, 0], 8); const p = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), ck('IHDR', ih), ck('IDAT', z), ck('IEND', new Uint8Array(0))], out = new Uint8Array(p.reduce((s, x) => s + x.length, 0)); let q = 0; for (const x of p) { out.set(x, q); q += x.length; } return out;
}
