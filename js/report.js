// Help for apps that do not run yet: a text report about an APK (files, native libraries, needed system functions)
// and the APK itself cut into small ZIP files, each a valid archive of untouched APK entries.
import { inflate } from './zip.js';
const td = new TextDecoder(), te = new TextEncoder(), PART = 20e6;
const entries = buf => { const u = new Uint8Array(buf), d = new DataView(buf); let e = u.length - 22; while (d.getUint32(e, true) !== 0x06054b50) e--; const n = d.getUint16(e + 10, true), out = []; let p = d.getUint32(e + 16, true);
  for (let i = 0; i < n; i++) { const g = o => d.getUint32(p + o, true), h = o => d.getUint16(p + o, true), at = g(42), o = at + 30 + d.getUint16(at + 26, true) + d.getUint16(at + 28, true); out.push({ name: td.decode(u.subarray(p + 46, p + 46 + h(28))), m: h(10), crc: g(16), size: g(24), raw: u.subarray(o, o + g(20)) }); p += 46 + h(28) + h(30) + h(32); } return out; };
const data = f => f.m ? inflate(f.raw, f.size) : f.raw;

// ---- native libraries ----
function elf(u) {
  const d = new DataView(u.buffer, u.byteOffset, u.length); if (d.getUint32(0) !== 0x7f454c46) return null; const w = u[4] === 2, W = o => w ? Number(d.getBigUint64(o, true)) : d.getUint32(o, true), mach = d.getUint16(18, true);
  const ph = W(w ? 32 : 28), pe = d.getUint16(w ? 54 : 42, true), pn = d.getUint16(w ? 56 : 44, true), load = []; let dyn = 0; for (let i = 0; i < pn; i++) { const p = ph + i * pe, t = d.getUint32(p, true), off = W(p + (w ? 8 : 4)), va = W(p + (w ? 16 : 8)), fs = W(p + (w ? 32 : 16)); if (t === 1) load.push([va, off, fs]); if (t === 2) dyn = off; }
  const o = v => { const s = load.find(s => v >= s[0] && v < s[0] + s[2]); return s ? v - s[0] + s[1] : 0; }, T = {}, need = []; const z = w ? 8 : 4; for (let p = dyn; dyn && p < u.length; p += 2 * z) { const t = W(p), v = W(p + z); if (!t) break; if (t === 1) need.push(v); else T[t] = v; }
  const st = o(T[5] || 0), sy = o(T[6] || 0), es = w ? 24 : 16, str = a => { let e = st + a; while (u[e]) e++; return td.decode(u.subarray(st + a, e)); }, und = []; const n = T[4] ? d.getUint32(o(T[4]) + 4, true) : Math.max(0, (st - sy) / es | 0);
  for (let i = 1; i < n; i++) { const p = sy + i * es, nm = d.getUint32(p, true), sh = d.getUint16(p + (w ? 6 : 14), true); if (!sh && nm && nm < T[10]) { const s = str(nm); if (/^[\w.$@]+$/.test(s)) und.push(s); } }
  return { mach: { 40: 'ARM 32', 183: 'ARM 64', 3: 'x86', 62: 'x86_64' }[mach] || mach, need: need.map(str), und };
}
export function report(a, crash, logs) {
  const F = entries(a.buf), L = [], abis = [...new Set(F.map(f => /^lib\/([^/]+)\//.exec(f.name)?.[1]).filter(Boolean))], abi = ['arm64-v8a', 'armeabi-v7a', 'armeabi'].find(x => abis.includes(x));
  L.push(`APP-BERICHT ${a.label} (${a.name || a.id})`, `Größe ${(a.buf.byteLength / 1e6).toFixed(1)} MB, ${F.length} Dateien, ABIs: ${abis.join(' ') || 'keine'}`, `Gerät: ${navigator.userAgent}`, '', 'FEHLER', (crash || 'keiner').split('\n').slice(0, 40).join('\n'), '', 'BIBLIOTHEKEN');
  const all = new Map(); let ver = ''; for (const f of F) { const lib = abi && f.name.startsWith(`lib/${abi}/`); if (!lib && !/(globalgamemanagers|mainData|data\.unity3d|global-metadata\.dat)$/.test(f.name)) continue; let u; try { u = data(f); } catch (e) { L.push(f.name + ' ' + e.message); continue; }
    if (!ver && !lib) ver = /(?:20\d\d|[3-6])\.\d+\.\d+[abfp]\d+/.exec(new TextDecoder('latin1').decode(u.subarray(0, 4096)))?.[0] || ''; if (!lib) continue;
    let e; try { e = elf(u); } catch { } if (!e) { L.push(f.name + ' nicht lesbar'); continue; } const i = L.push(`${f.name.split('/').pop()} ${f.size} ${e.mach} braucht ${e.need.join(' ')}, ${e.und.length} Funktionen`); e.und.forEach(s => all.set(s, 1)); }
  L.push(`Unity-Version: ${ver || 'nicht gefunden'}`, '', 'FUNKTIONEN', [...all.keys()].sort().join(' '), '', 'DATEIEN'); const skip = f => /^(res|META-INF|r)\//.test(f.name), G = F.filter(f => !skip(f)); G.sort((x, y) => y.size - x.size); L.push(...G.slice(0, 90).map(f => `${f.name} ${f.size}`)); if (G.length > 90) L.push(`und ${G.length - 90} weitere`);
  L.push('', 'PROTOKOLL', ...logs.slice(-60)); return L.join('\n');
}

// ---- parts ----
let tab; const crc = u => { if (!tab) { tab = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? c >>> 1 ^ 0xedb88320 : c >>> 1; tab[i] = c; } } let c = -1; for (let i = 0; i < u.length; i++) c = c >>> 8 ^ tab[(c ^ u[i]) & 255]; return ~c >>> 0; };
const zip = list => { const out = [], cd = []; let at = 0, cs = 0; for (const f of list) { const n = te.encode(f.name), head = (sig, c) => { const b = new Uint8Array((c ? 46 : 30) + n.length), d = new DataView(b.buffer), k = c ? 2 : 0; d.setUint32(0, sig, true); if (c) d.setUint16(4, 20, true); d.setUint16(4 + k, 20, true); d.setUint16(6 + k, 0x800, true); d.setUint16(8 + k, f.m, true); d.setUint16(12 + k, 33, true); d.setUint32(14 + k, f.crc, true); d.setUint32(18 + k, f.raw.length, true); d.setUint32(22 + k, f.size, true); d.setUint16(26 + k, n.length, true); if (c) d.setUint32(42, at, true); b.set(n, c ? 46 : 30); return b; };
  const l = head(0x04034b50), c = head(0x02014b50, true); out.push(l, f.raw); cd.push(c); cs += c.length; at += l.length + f.raw.length; }
  const e = new Uint8Array(22), d = new DataView(e.buffer); d.setUint32(0, 0x06054b50, true); d.setUint16(8, list.length, true); d.setUint16(10, list.length, true); d.setUint32(12, cs, true); d.setUint32(16, at, true); return new Blob([...out, ...cd, e], { type: 'application/zip' }); };
/** Plans the parts; the first ones hold what matters most (code, manifest), then the game's data. */
export function parts(buf) {
  const rank = f => /^(AndroidManifest\.xml|resources\.arsc|classes\d*\.dex)$/.test(f.name) ? 0 : /^lib\/arm/.test(f.name) ? 1 : /^lib\/|^META-INF\//.test(f.name) ? 9 : /^assets\//.test(f.name) ? 2 : 3, P = []; let cur = [], len = 0; const flush = () => { if (cur.length) P.push({ list: cur, len }); cur = []; len = 0; };
  for (const f of entries(buf).filter(f => rank(f) < 9).sort((a, b) => rank(a) - rank(b))) { if (f.raw.length > PART) { flush(); for (let i = 0, k = 0; i < f.raw.length; i += PART, k++) { const raw = f.raw.subarray(i, i + PART); P.push({ len: raw.length, list: [{ name: `${f.name}.teil${k}-methode${f.m}`, m: 0, size: raw.length, raw, lazy: true }] }); } continue; } if (len + f.raw.length > PART) flush(); cur.push(f); len += f.raw.length + 120; }
  flush(); return P.map(p => ({ len: p.len, blob: () => zip(p.list.map(f => f.lazy ? { ...f, crc: crc(f.raw) } : f)) }));
}
