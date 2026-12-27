// Software decoder for ETC1, ETC2 and EAC compressed textures, for browsers whose WebGL cannot sample them.
const MOD = [[2, 8, -2, -8], [5, 17, -5, -17], [9, 29, -9, -29], [13, 42, -13, -42], [18, 60, -18, -60], [24, 80, -24, -80], [33, 106, -33, -106], [47, 183, -47, -183]];
const PUNCH = [[0, 8, 0, -8], [0, 17, 0, -17], [0, 29, 0, -29], [0, 42, 0, -42], [0, 60, 0, -60], [0, 80, 0, -80], [0, 106, 0, -106], [0, 183, 0, -183]];
const DIST = [3, 6, 11, 16, 23, 32, 41, 64];
const EAC = [[-3, -6, -9, -15, 2, 5, 8, 14], [-3, -7, -10, -13, 2, 6, 9, 12], [-2, -5, -8, -13, 1, 4, 7, 12], [-2, -4, -6, -13, 1, 3, 5, 12], [-3, -6, -8, -12, 2, 5, 7, 11], [-3, -7, -9, -11, 2, 6, 8, 10], [-4, -7, -8, -11, 3, 6, 7, 10], [-3, -5, -8, -11, 2, 4, 7, 10],
  [-2, -6, -8, -10, 1, 5, 7, 9], [-2, -5, -8, -10, 1, 4, 7, 9], [-2, -4, -8, -10, 1, 3, 7, 9], [-2, -5, -7, -10, 1, 4, 6, 9], [-3, -4, -7, -10, 2, 3, 6, 9], [-1, -2, -3, -10, 0, 1, 2, 9], [-4, -6, -8, -9, 3, 5, 7, 8], [-3, -5, -7, -9, 2, 4, 6, 8]];
const sat = v => v < 0 ? 0 : v > 255 ? 255 : v;
const x4 = v => v << 4 | v, x5 = v => v << 3 | v >> 2, x6 = v => v << 2 | v >> 4, x7 = v => v << 1 | v >> 6, s3 = v => v << 29 >> 29;
const px = new Uint8Array(64); // one block, RGBA, row major

function paint(colors, lo, punch) {
  for (let x = 0; x < 4; x++) for (let y = 0; y < 4; y++) {
    const k = x * 4 + y, i = (lo >>> k + 16 & 1) << 1 | lo >>> k & 1, o = (y * 4 + x) * 4;
    if (punch && i === 2) { px[o] = px[o + 1] = px[o + 2] = px[o + 3] = 0; continue; }
    const c = colors[i]; px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2]; px[o + 3] = 255;
  }
}
// The colour part (8 bytes at q). `alpha1`: the punch through format, where the diff bit means "opaque".
function colour(a, q, alpha1) {
  const hi = (a[q] << 24 | a[q + 1] << 16 | a[q + 2] << 8 | a[q + 3]) >>> 0, lo = (a[q + 4] << 24 | a[q + 5] << 16 | a[q + 6] << 8 | a[q + 7]) >>> 0;
  const diff = hi >>> 1 & 1, flip = hi & 1, punch = alpha1 && !diff;
  let b0, b1;
  if (!diff && !alpha1) {
    b0 = [x4(hi >>> 28), x4(hi >>> 20 & 15), x4(hi >>> 12 & 15)];
    b1 = [x4(hi >>> 24 & 15), x4(hi >>> 16 & 15), x4(hi >>> 8 & 15)];
  } else {
    const r = hi >>> 27, g = hi >>> 19 & 31, b = hi >>> 11 & 31, r2 = r + s3(hi >>> 24 & 7), g2 = g + s3(hi >>> 16 & 7), bb2 = b + s3(hi >>> 8 & 7);
    if (r2 < 0 || r2 > 31) { // T mode
      const c1 = [x4((hi >>> 27 & 3) << 2 | hi >>> 24 & 3), x4(hi >>> 20 & 15), x4(hi >>> 16 & 15)], c2 = [x4(hi >>> 12 & 15), x4(hi >>> 8 & 15), x4(hi >>> 4 & 15)], d = DIST[(hi >>> 2 & 3) << 1 | hi & 1];
      paint([c1, c2.map(v => sat(v + d)), c2, c2.map(v => sat(v - d))], lo, punch); return;
    }
    if (g2 < 0 || g2 > 31) { // H mode
      const R1 = hi >>> 27 & 15, G1 = (hi >>> 24 & 7) << 1 | hi >>> 20 & 1, B1 = (hi >>> 19 & 1) << 3 | hi >>> 15 & 7, R2 = hi >>> 11 & 15, G2 = hi >>> 7 & 15, B2 = hi >>> 3 & 15;
      const d = DIST[(hi >>> 2 & 1) << 2 | (hi & 1) << 1 | ((R1 << 8 | G1 << 4 | B1) >= (R2 << 8 | G2 << 4 | B2) ? 1 : 0)], c1 = [x4(R1), x4(G1), x4(B1)], c2 = [x4(R2), x4(G2), x4(B2)];
      paint([c1.map(v => sat(v + d)), c1.map(v => sat(v - d)), c2.map(v => sat(v + d)), c2.map(v => sat(v - d))], lo, punch); return;
    }
    if (bb2 < 0 || bb2 > 31) { // planar
      const RO = x6(hi >>> 25 & 63), GO = x7((hi >>> 24 & 1) << 6 | hi >>> 17 & 63), BO = x6((hi >>> 16 & 1) << 5 | (hi >>> 11 & 3) << 3 | hi >>> 7 & 7);
      const RH = x6((hi >>> 2 & 31) << 1 | hi & 1), GH = x7(lo >>> 25), BH = x6(lo >>> 19 & 63), RV = x6(lo >>> 13 & 63), GV = x7(lo >>> 6 & 127), BV = x6(lo & 63);
      for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) { const o = (y * 4 + x) * 4; px[o] = sat(x * (RH - RO) + y * (RV - RO) + 4 * RO + 2 >> 2); px[o + 1] = sat(x * (GH - GO) + y * (GV - GO) + 4 * GO + 2 >> 2); px[o + 2] = sat(x * (BH - BO) + y * (BV - BO) + 4 * BO + 2 >> 2); px[o + 3] = 255; }
      return;
    }
    b0 = [x5(r), x5(g), x5(b)]; b1 = [x5(r2), x5(g2), x5(bb2)];
  }
  const t0 = (punch ? PUNCH : MOD)[hi >>> 5 & 7], t1 = (punch ? PUNCH : MOD)[hi >>> 2 & 7];
  for (let x = 0; x < 4; x++) for (let y = 0; y < 4; y++) {
    const k = x * 4 + y, i = (lo >>> k + 16 & 1) << 1 | lo >>> k & 1, second = (flip ? y : x) > 1, o = (y * 4 + x) * 4;
    if (punch && i === 2) { px[o] = px[o + 1] = px[o + 2] = px[o + 3] = 0; continue; }
    const m = (second ? t1 : t0)[i], c = second ? b1 : b0;
    px[o] = sat(c[0] + m); px[o + 1] = sat(c[1] + m); px[o + 2] = sat(c[2] + m); px[o + 3] = 255;
  }
}
// One EAC channel (8 bytes at q) into px[channel]. eleven: the R11 formats (reduced to 8 bits here).
function eac(a, q, ch, eleven, signed) {
  const base = signed ? a[q] << 24 >> 24 : a[q], mul = a[q + 1] >> 4, tab = EAC[a[q + 1] & 15];
  let bits = 0n; for (let i = 2; i < 8; i++) bits = bits << 8n | BigInt(a[q + i]);
  const hi = Number(bits >> 24n), lo = Number(bits & 0xffffffn);
  for (let k = 0; k < 16; k++) {
    const i = (k < 8 ? hi >>> 21 - k * 3 : lo >>> 21 - (k - 8) * 3) & 7, x = k >> 2, y = k & 3;
    let v;
    if (!eleven) v = sat(base + tab[i] * mul);
    else if (!signed) v = Math.max(0, Math.min(2047, base * 8 + 4 + tab[i] * (mul ? mul * 8 : 1))) >> 3;
    else v = (Math.max(-1023, Math.min(1023, Math.max(-127, base) * 8 + tab[i] * (mul ? mul * 8 : 1))) >> 3) + 128;
    px[(y * 4 + x) * 4 + ch] = v;
  }
}

// GL format -> [bytes per block, decoder, output channels]
export const ETC_FORMATS = {
  0x8d64: [8, (a, q) => colour(a, q, false), 3], // ETC1
  0x9274: [8, (a, q) => colour(a, q, false), 3], 0x9275: [8, (a, q) => colour(a, q, false), 3], // RGB8, SRGB8
  0x9276: [8, (a, q) => colour(a, q, true), 4], 0x9277: [8, (a, q) => colour(a, q, true), 4], // punch through alpha
  0x9278: [16, (a, q) => { colour(a, q + 8, false); eac(a, q, 3); }, 4], 0x9279: [16, (a, q) => { colour(a, q + 8, false); eac(a, q, 3); }, 4], // RGBA8
  0x9270: [8, (a, q) => eac(a, q, 0, true), 1], 0x9271: [8, (a, q) => eac(a, q, 0, true, true), 1], // R11
  0x9272: [16, (a, q) => { eac(a, q, 0, true); eac(a, q + 8, 1, true); }, 2], 0x9273: [16, (a, q) => { eac(a, q, 0, true, true); eac(a, q + 8, 1, true, true); }, 2], // RG11
};
export const etcSize = (fmt, w, h) => (w + 3 >> 2) * (h + 3 >> 2) * ETC_FORMATS[fmt][0];
// Decodes a w x h image starting at src[0]; returns tightly packed pixels with `channels` bytes each.
export function etcDecode(src, fmt, w, h) {
  const [bytes, block, ch] = ETC_FORMATS[fmt], out = new Uint8Array(w * h * ch); let q = 0;
  for (let by = 0; by < h; by += 4) for (let bx = 0; bx < w; bx += 4, q += bytes) {
    if (q + bytes > src.length) return out;
    block(src, q);
    for (let y = 0; y < 4 && by + y < h; y++) for (let x = 0; x < 4 && bx + x < w; x++) { const o = ((by + y) * w + bx + x) * ch, s = (y * 4 + x) * 4; for (let c = 0; c < ch; c++) out[o + c] = px[s + c]; }
  }
  return out;
}
