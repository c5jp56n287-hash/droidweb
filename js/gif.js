// A small GIF decoder for android.graphics.Movie (synchronous, unlike the browser's ImageDecoder).
// parseGif returns null if the data is not a GIF; frame pixels are decompressed when first drawn.
export function parseGif(u8) {
  if (u8.length < 13 || String.fromCharCode(u8[0], u8[1], u8[2]) !== 'GIF') return null;
  let p = 13;
  const word = i => u8[i] | u8[i + 1] << 8;
  const table = n => { const t = u8.subarray(p, p + 3 * n); p += 3 * n; return t; };
  const blocks = () => { const parts = []; let n = 0; while (p < u8.length && u8[p]) { parts.push(u8.subarray(p + 1, p + 1 + u8[p])); n += parts[parts.length - 1].length; p += u8[p] + 1; } p++; const d = new Uint8Array(n); let at = 0; for (const x of parts) { d.set(x, at); at += x.length; } return d; };
  const gif = { width: word(6), height: word(8), frames: [], duration: 0 };
  const global = u8[10] & 128 ? table(2 << (u8[10] & 7)) : null;
  let delay = 0, disposal = 0, transparent = -1;
  while (p < u8.length) {
    const kind = u8[p++];
    if (kind === 0x21) { // extension
      if (u8[p++] === 0xf9) { const d = blocks(); disposal = d[0] >> 2 & 7; delay = (d[1] | d[2] << 8) * 10; transparent = d[0] & 1 ? d[3] : -1; } else blocks();
    } else if (kind === 0x2c) {
      const x = word(p), y = word(p + 2), w = word(p + 4), h = word(p + 6), flags = u8[p + 8]; p += 9;
      const colors = flags & 128 ? table(2 << (flags & 7)) : global, min = u8[p++], data = blocks();
      gif.frames.push({ x, y, w, h, interlaced: !!(flags & 64), colors, min, data, delay, disposal, transparent, start: gif.duration });
      gif.duration += delay; delay = 0; disposal = 0; transparent = -1;
    } else break;
  }
  return gif.width && gif.height && gif.frames.length ? gif : null;
}

function lzw(min, data, size) {
  const out = new Uint8Array(size), prefix = new Int32Array(4096), suffix = new Uint8Array(4096), stack = new Uint8Array(4097);
  const clear = 1 << min, end = clear + 1;
  let bits = min + 1, next = end + 1, old = -1, first = 0, acc = 0, n = 0, at = 0, o = 0;
  while (o < size) {
    while (n < bits) { if (at >= data.length) return out; acc |= data[at++] << n; n += 8; }
    let code = acc & (1 << bits) - 1; acc >>>= bits; n -= bits;
    if (code === clear) { bits = min + 1; next = end + 1; old = -1; continue; }
    if (code === end || code > next) break;
    if (old < 0) { out[o++] = first = code; old = code; continue; }
    const got = code; let top = 0;
    if (code === next) { stack[top++] = first; code = old; }
    while (code > end && top < 4096) { stack[top++] = suffix[code]; code = prefix[code]; }
    first = code; stack[top++] = code;
    while (top && o < size) out[o++] = stack[--top];
    if (next < 4096) { prefix[next] = old; suffix[next] = first; next++; if (next === 1 << bits && bits < 12) bits++; }
    old = got;
  }
  return out;
}

// Composes the picture shown at time `ms` into the RGBA buffer kept on the gif object.
export function gifFrame(gif, ms) {
  let want = 0;
  while (want + 1 < gif.frames.length && gif.frames[want + 1].start <= ms) want++;
  const W = gif.width, H = gif.height;
  if (!gif.pixels || want < gif.at) { gif.pixels = new Uint8ClampedArray(W * H * 4); gif.at = -1; gif.saved = null; }
  while (gif.at < want) {
    const last = gif.frames[gif.at];
    if (last && last.disposal === 2) for (let y = last.y; y < Math.min(H, last.y + last.h); y++) gif.pixels.fill(0, (y * W + last.x) * 4, (y * W + Math.min(W, last.x + last.w)) * 4);
    else if (last && last.disposal === 3 && gif.saved) gif.pixels.set(gif.saved);
    const f = gif.frames[++gif.at], idx = lzw(f.min, f.data, f.w * f.h);
    gif.saved = f.disposal === 3 ? gif.pixels.slice() : null;
    let row = 0;
    for (const [from, step] of f.interlaced ? [[0, 8], [4, 8], [2, 4], [1, 2]] : [[0, 1]]) for (let y = from; y < f.h; y += step, row++) {
      if (f.y + y >= H) continue;
      for (let x = 0; x < f.w && f.x + x < W; x++) {
        const c = idx[row * f.w + x];
        if (c === f.transparent || !f.colors) continue;
        const d = ((f.y + y) * W + f.x + x) * 4;
        gif.pixels[d] = f.colors[c * 3]; gif.pixels[d + 1] = f.colors[c * 3 + 1]; gif.pixels[d + 2] = f.colors[c * 3 + 2]; gif.pixels[d + 3] = 255;
      }
    }
  }
  return gif.pixels;
}
