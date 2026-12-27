// Android resource system: string pools, binary XML, resources.arsc, themes and the native half of AssetManager.
export class Strings {
  constructor(u8, o) { this.u8 = u8; this.dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength); this.o = o; const u = k => this.dv.getUint32(o + k, true); this.n = u(8); this.ns = u(12); this.utf8 = !!(u(16) & 256); this.st = o + u(20); this.ss = o + u(24); this.c = new Array(this.n); }
  get(i) {
    if (i < 0 || i >= this.n) return null; let s = this.c[i]; if (s !== undefined) return s; const { u8, dv } = this; let p = this.st + dv.getUint32(this.o + 28 + i * 4, true);
    if (this.utf8) { if (u8[p++] & 128) p++; let n = u8[p++]; if (n & 128) n = (n & 127) << 8 | u8[p++]; s = new TextDecoder().decode(u8.subarray(p, p + n)); } else { let n = dv.getUint16(p, true); p += 2; if (n & 0x8000) { n = (n & 0x7fff) << 16 | dv.getUint16(p, true); p += 2; } s = new TextDecoder('utf-16le').decode(u8.subarray(p, p + n * 2)); } return this.c[i] = s;
  }
  style(i) { if (i >= this.ns) return null; let p = this.ss + this.dv.getUint32(this.o + 28 + this.n * 4 + i * 4, true); const r = []; for (; ;) { const n = this.dv.getInt32(p, true); if (n === -1) break; r.push(n, this.dv.getInt32(p + 4, true), this.dv.getInt32(p + 8, true)); p += 12; } return r.length ? r : null; }
}
// ---- binary XML ----
export class Axml {
  constructor(u8) { u8 = new Uint8Array(u8); this.u8 = u8; const dv = this.dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength); this.map = []; this.first = 0; let p = 8; if (dv.getUint16(0, true) !== 3) throw new Error('kein binäres XML');
    while (p < u8.length) { const t = dv.getUint16(p, true), sz = dv.getUint32(p + 4, true); if (t === 1) this.s = new Strings(u8, p); else if (t === 0x180) for (let i = 8; i < sz; i += 4) this.map.push(dv.getUint32(p + i, true)); else if (t >= 0x100 && t <= 0x17f) { this.first = p; break; } p += sz; } }
}
export class XmlState {
  constructor(x) { this.x = x; this.p = -1; this.t = 0; this.n = 0; }
  next() { const { dv, u8 } = this.x; for (; ;) { if (this.t === 1) return 1; this.p = this.p < 0 ? this.x.first : this.p + dv.getUint32(this.p + 4, true); this.n = 0; if (this.p >= u8.length) return this.t = 1; const t = dv.getUint16(this.p, true), b = this.b = this.p + dv.getUint16(this.p + 2, true); if (t === 0x102) { this.n = dv.getUint16(b + 12, true); this.a = b + dv.getUint16(b + 8, true); this.as = dv.getUint16(b + 10, true); return this.t = 2; } if (t === 0x103) return this.t = 3; if (t === 0x104) return this.t = 4; } }
  i(o) { return this.x.dv.getInt32(o, true); }
  attr(i) { const p = this.a + i * this.as; return { ns: this.i(p), name: this.i(p + 4), raw: this.i(p + 8), type: this.x.u8[p + 15], data: this.i(p + 16) }; }
  aname(i) { return this.i(this.a + i * this.as + 4); }
  ares(i) { return this.x.map[this.aname(i)] | 0; }
  special(o) { return this.x.dv.getUint16(this.b + o, true); }
}
// ---- resources.arsc ----
const NOLOC = 0;
export class Table {
  constructor(u8) {
    this.u8 = u8 = u8.byteOffset & 3 ? u8.slice() : u8; const dv = this.dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength); this.pkgs = new Map(); let p = dv.getUint16(2, true);
    while (p < u8.length) { const t = dv.getUint16(p, true), sz = dv.getUint32(p + 4, true); if (t === 1) this.s = new Strings(u8, p); else if (t === 0x200) this.pkg(p, sz); if (!sz) break; p += sz; }
  }
  pkg(o, size) {
    const { dv } = this, k = { id: dv.getUint32(o + 8, true), types: [], specs: [], name: '' }; for (let i = 0; i < 128; i++) { const c = dv.getUint16(o + 12 + i * 2, true); if (!c) break; k.name += String.fromCharCode(c); }
    k.tn = new Strings(this.u8, o + dv.getUint32(o + 268, true)); k.kn = new Strings(this.u8, o + dv.getUint32(o + 276, true)); let p = o + dv.getUint16(o + 2, true); const end = o + size;
    while (p < end) { const t = dv.getUint16(p, true), sz = dv.getUint32(p + 4, true); if (t === 0x202) k.specs[this.u8[p + 8]] = p; else if (t === 0x201) { const c = p + 20, u = q => dv.getUint16(c + q, true), b = q => this.u8[c + q], z = dv.getUint32(c, true); (k.types[this.u8[p + 8]] ||= []).push({ p, fl: this.u8[p + 9], n: dv.getUint32(p + 12, true), es: p + dv.getUint32(p + 16, true), h: p + dv.getUint16(p + 2, true), cfg: { mcc: u(4), mnc: u(6), lang: b(8) ? (b(8) & 128 ? 'x' + b(8) + b(9) : String.fromCharCode(b(8), b(9))) : '', reg: b(10) ? (b(10) & 128 ? 'x' : String.fromCharCode(b(10), b(11))) : '', ori: b(12), touch: b(13), den: u(14), kb: b(16), nav: b(17), inp: b(18), sdk: u(24), lay: z >= 32 ? b(28) : 0, ui: z >= 32 ? b(29) : 0, sw: z >= 32 ? u(30) : 0, w: z >= 36 ? u(32) : 0, h: z >= 36 ? u(34) : 0, script: z >= 40 ? b(36) : 0, round: z >= 52 ? b(48) & 3 : 0 } }); } if (!sz) break; p += sz; }
    this.pkgs.set(k.id, k);
  }
  eoff(t, e) { const { dv } = this; if (t.fl & 1) { let a = 0, b = t.n - 1; while (a <= b) { const m = a + b >> 1, i = dv.getUint16(t.h + m * 4, true); if (i === e) return t.es + dv.getUint16(t.h + m * 4 + 2, true) * 4; if (i < e) a = m + 1; else b = m - 1; } return -1; } if (e >= t.n) return -1; if (t.fl & 2) { const o = dv.getUint16(t.h + e * 2, true); return o === 65535 ? -1 : t.es + o * 4; } const o = dv.getUint32(t.h + e * 4, true); return o === 0xffffffff ? -1 : t.es + o; }
}
const match = (c, s) => !(c.mcc && c.mcc !== s.mcc || c.mnc && c.mnc !== s.mnc || c.lang && c.lang !== s.lang || c.reg && c.reg !== s.reg || c.script || c.ori && c.ori !== s.ori || c.touch && c.touch !== 3 || c.kb && c.kb !== 1 || c.nav && c.nav !== 1 || c.sdk > s.sdk || (c.lay & 15) > 2 || c.lay & 48 && (c.lay & 48) !== (s.long ? 32 : 16) || (c.lay >> 6) === 2 || c.ui & 15 && (c.ui & 15) !== 1 || c.ui & 48 && (c.ui & 48) !== (s.night ? 32 : 16) || c.sw > s.sw || c.w > s.w || c.h > s.h || c.inp & 3 && (c.inp & 3) !== 1 || c.inp & 12 && (c.inp & 12) !== 4 || c.round === 2);
const better = (a, b, s) => {
  const f = (k) => a[k] !== b[k] && (!a[k] || !b[k]) ? (a[k] ? 1 : -1) : 0; let r;
  if (r = f('mcc') || f('mnc') || f('lang') || f('reg')) return r > 0; if ((a.lay >> 6) !== (b.lay >> 6)) return a.lay >> 6 > b.lay >> 6; if (a.sw !== b.sw) return a.sw > b.sw; if (a.w !== b.w || a.h !== b.h) { const d = c => (c.w ? s.w - c.w : s.w) + (c.h ? s.h - c.h : s.h); if (d(a) !== d(b)) return d(a) < d(b); }
  if ((a.lay & 15) !== (b.lay & 15)) return (a.lay & 15) > (b.lay & 15); if ((a.lay & 48) !== (b.lay & 48)) return (a.lay & 48) > (b.lay & 48); if (a.round !== b.round) return a.round > b.round; if (a.ori !== b.ori) return a.ori > b.ori; if ((a.ui & 15) !== (b.ui & 15)) return (a.ui & 15) > (b.ui & 15); if ((a.ui & 48) !== (b.ui & 48)) return (a.ui & 48) > (b.ui & 48);
  if (a.den !== b.den) { const x = a.den || 160, y = b.den || 160; if (x === y) return !!a.den; if (x === 0xfffe || y === 0xfffe) return x === 0xfffe; const q = s.den; let h = x, l = y, big = true; if (l > h) { h = y; l = x; big = false; } if (q >= h) return big; if (l >= q) return !big; return (2 * l - q) * h > q * q ? !big : big; }
  for (const k of ['touch', 'kb', 'nav']) if (a[k] !== b[k]) return !!a[k]; return a.sdk > b.sdk;
};
export class Assets { // one AssetManager
  constructor() { this.paths = []; this.cfg = { mcc: 0, mnc: 0, lang: 'de', reg: 'DE', ori: 1, den: 320, sdk: 23, sw: 360, w: 360, h: 567, long: true, night: false }; this.cache = new Map(); this.bags = new Map(); }
  add(ap) { const i = this.paths.indexOf(ap); if (i >= 0) return i + 1; this.paths.push(ap); this.cache.clear(); this.bags.clear(); return this.paths.length; }
  setCfg(c) { Object.assign(this.cfg, c); this.cache.clear(); this.bags.clear(); }
  find(id, density = 0) { // -> {tb: table block index, o: entry offset, pkg, cfg}
    id >>>= 0; const key = density ? id + ':' + density : id; let r = this.cache.get(key); if (r !== undefined) return r; r = null; const P = id >>> 24, T = id >> 16 & 255, E = id & 65535; const s = density ? { ...this.cfg, den: density } : this.cfg;
    for (let b = 0; b < this.paths.length; b++) { const t = this.paths[b].table, k = t && t.pkgs.get(P); if (!k) continue; let best = null; for (const y of k.types[T] || []) { if (!match(y.cfg, s)) continue; const o = t.eoff(y, E); if (o < 0) continue; if (!best || better(y.cfg, best.cfg, s)) best = { b, t, o, pkg: k, cfg: y.cfg }; } if (best) { r = best; break; } }
    this.cache.set(key, r); return r;
  }
  value(id, density) { const e = this.find(id, density); if (!e) return null; const { dv, u8 } = e.t, fl = dv.getUint16(e.o + 2, true); if (fl & 8) return { b: e.b, type: fl >> 8, data: dv.getInt32(e.o + 4, true), id, den: e.cfg.den }; if (fl & 1) return { b: e.b, bag: true, type: 0, data: 0, id, den: 0 }; const p = e.o + dv.getUint16(e.o, true); return fix({ b: e.b, type: u8[p + 3], data: dv.getInt32(p + 4, true), id, den: e.cfg.den }); }
  resolve(v, density) { let n = 20; while (v && v.type === 1 && v.data && n--) { const w = this.value(v.data, density); if (!w || w.bag) return w && w.bag ? { ...v, id: v.data } : v; v = w; } return v; }
  bag(id) { // -> Map(attr -> value) in table order, parents merged first
    id >>>= 0; let m = this.bags.get(id); if (m !== undefined) return m; this.bags.set(id, null); const e = this.find(id); if (!e) return null; const { dv, u8 } = e.t; if (!(dv.getUint16(e.o + 2, true) & 1)) return null; const par = dv.getUint32(e.o + 8, true), n = dv.getUint32(e.o + 12, true); m = new Map(par ? this.bag(par) || (/theme/i.test(this.name(id)?.entry) ? this.themeFallback(par) : null) : null); let p = e.o + dv.getUint16(e.o, true);
    for (let i = 0; i < n; i++, p += 12) m.set(dv.getInt32(p, true), fix({ b: e.b, type: u8[p + 7], data: dv.getInt32(p + 8, true), id: 0, den: 0 })); this.bags.set(id, m); return m;
  }
  // a framework theme of a newer Android version (Theme.DeviceDefault.DayNight …) must not leave the app without a theme
  themeFallback(id) { return id >>> 24 === 1 && !this.find(id) ? this.bag(this.ident('Theme.DeviceDefault.Light.DarkActionBar', 'style', 'android')) : null; }
  name(id) { for (const p of this.paths) { const k = p.table && p.table.pkgs.get(id >>> 24); if (!k) continue; const T = id >> 16 & 255, E = id & 65535; for (const y of k.types[T] || []) { const o = p.table.eoff(y, E); if (o >= 0) { const d = p.table.dv, c = d.getUint16(o + 2, true) & 8; return { pkg: k.name, type: k.tn.get(T - 1), entry: k.kn.get(c ? d.getUint16(o, true) : d.getUint32(o + 4, true)) }; } } } return null; }
  ident(name, type, pkg) { let m = /^(?:([^:]+):)?(?:([^/]+)\/)?(.+)$/.exec(name.replace(/^@/, '')); pkg = m[1] || pkg; type = m[2] || type; name = m[3]; for (const p of this.paths) if (p.table) for (const k of p.table.pkgs.values()) { if (k.name !== pkg) continue; const ix = k.ix ||= new Map(); if (!ix.has(type)) { const im = new Map(); ix.set(type, im); k.types.forEach((ys, T) => { if (k.tn.get(T - 1) !== type) return; for (const y of ys) for (let i = 0; i < y.n; i++) { const e = y.fl & 1 ? p.table.dv.getUint16(y.h + i * 4, true) : i, o = p.table.eoff(y, e); if (o >= 0) { const d = p.table.dv, c = d.getUint16(o + 2, true) & 8; im.set(k.kn.get(c ? d.getUint16(o, true) : d.getUint32(o + 4, true)), (k.id << 24 | T << 16 | e) | 0); } } }); } const r = ix.get(type).get(name); if (r) return r; } return 0; }
  open(name, cookie) { if (cookie) { const p = this.paths[cookie - 1]; return p ? p.get(name) : null; } for (let i = this.paths.length - 1; i >= 0; i--) { const d = this.paths[i].get(name); if (d) return d; } return null; }
}
const fix = v => { if (v.type === 7) v.type = 1; else if (v.type === 8) v.type = 2; return v; };

export function installRes(vm, sysPath, openPath) {
  const R = (c, t) => vm.register(c, t), A = o => o.n, all = []; vm.assets = all;
  const setTV = (tv, v, am) => { vm.set(tv, 'type', v.type); vm.set(tv, 'assetCookie', v.b + 1); vm.set(tv, 'data', v.data); vm.set(tv, 'string', 0); vm.set(tv, 'resourceId', v.id | 0); vm.set(tv, 'changingConfigurations', 0); vm.set(tv, 'density', v.den); return v.b; };
  const themeAttr = (th, id) => { let n = 20, src = null; for (; n--;) { const v = th.m.get(id | 0); if (!v || v.type === 0 && v.data !== 1) return null; if (v.type === 2) { id = v.data; continue; } return v; } return null; };
  const full = (am, th, v, density) => { let n = 10; while (v && n--) { if (v.type === 2) { if (!th) return v; const w = themeAttr(th, v.data); if (!w) return { ...v, type: 0, data: 0, id: 0 }; v = w; } if (v.type === 1) { if (!v.data) return { ...v, type: 0, data: 0, id: 0 }; const r = am.resolve({ ...v, id: v.id }, density); if (r === v || r.type === 1) return r.id ? r : { ...r, id: r.data }; v = r; if (v.type === 2) continue; } return v; } return v; };
  const apply = (am, th, defAttr, defRes, st, attrs, inVals, out, idx) => {
    const bagOf = id => id ? am.bag(id) : null; let def = null, defs = 0;
    if (defAttr && th) { const v = themeAttr(th, defAttr); if (v) { const r = v.type === 1 ? v.data : v.id; def = bagOf(r); } } const dres = bagOf(defRes); let sty = null;
    if (st) { let s = st.special(18 - 0) === undefined ? 0 : 0; const si = st.styleIdx(); if (si >= 0) { const a = st.attr(si); if (a.type === 1) s = a.data; else if (a.type === 2 && th) { const v = themeAttr(th, a.data); if (v) s = v.type === 1 ? v.data : v.id; } } sty = bagOf(s); }
    const xm = new Map(); if (st) for (let i = 0; i < st.n; i++) { const r = st.ares(i); if (r) xm.set(r, i); }
    const o = out.d; let cnt = 0;
    attrs.d.forEach((a, i) => {
      let v = null; if (inVals && inVals.d[i]) v = { b: 0, type: 2, data: inVals.d[i], id: 0, den: 0 };
      const xi = xm.get(a | 0); if (xi !== undefined) { const t = st.attr(xi); v = fix({ b: -2, type: t.type, data: t.data, id: 0, den: 0 }); }
      if (!v) v = sty && sty.get(a) || def && def.get(a) || dres && dres.get(a) || null; if (v) v = full(am, th, v); if ((!v || v.type === 0 && v.data !== 1) && th && !(xi !== undefined)) { const w = th.m.get(a); if (w) v = full(am, th, w) || v; }
      if (v && v.type === 1 && !v.data) v = null; const p = i * 6; if (!v || v.type === 0) { o[p] = 0; o[p + 1] = v ? v.data : 0; o[p + 2] = o[p + 3] = o[p + 4] = o[p + 5] = 0; if (v && v.data === 1) { cnt++; if (idx) idx.d[cnt] = i; } return; }
      o[p] = v.type; o[p + 1] = v.data; o[p + 2] = v.b === -2 ? -1 : v.b + 1; o[p + 3] = v.id | 0; o[p + 4] = 0; o[p + 5] = v.den; cnt++; if (idx) idx.d[cnt] = i;
    }); if (idx) idx.d[0] = cnt; return true;
  };
  XmlState.prototype.styleIdx = function () { return this.t === 2 ? this.x.dv.getUint16(this.b + 18, true) - 1 : -1; };
  const N = x => x === 0 ? null : x; const nfe = n => vm.throwNew('java/io/FileNotFoundException', n); const asset = d => ({ d, p: 0 });
  R('android/content/res/AssetManager', {
    init: o => vm.initAM(o), destroy: () => { }, addAssetPathNative: (o, p) => { const ap = openPath(p); return ap ? A(o).add(ap) : 0; }, addOverlayPathNative: () => 0, isUpToDate: () => true, setLocale: () => { }, getLocales: () => vm.strs(['de-DE', 'en-US']),
    setConfiguration: (o, mcc, mnc, loc, ori, touch, den, kb, kh, nav, w, h, sw, wd, hd, lay, ui, sdk) => { const [l, r] = (loc || 'de-DE').split('-'); A(o).setCfg({ mcc, mnc, lang: l, reg: r || '', ori: ori || 1, den: den || 320, sw: sw || 360, w: wd || 360, h: hd || 567, night: (ui & 48) === 32 }); },
    getStringBlockCount: o => A(o).paths.length, getNativeStringBlock: (o, i) => { const t = A(o).paths[i].table; return t ? t.s : EMPTY; }, getCookieName: (o, c) => A(o).paths[c - 1].path, getAssignedPackageIdentifiers: o => { const s = vm.new('android/util/SparseArray'); for (const p of A(o).paths) if (p.table) for (const k of p.table.pkgs.values()) vm.call(s, 'put(ILjava/lang/Object;)V', k.id, k.name); return s; },
    loadResourceValue: (o, id, den, tv, res) => { const am = A(o); let v = am.value(id, den); if (!v || v.bag) return -1; if (res) v = am.resolve(v, den); return setTV(tv, v); }, loadResourceBagValue: (o, id, bag, tv, res) => { const am = A(o), m = am.bag(id); let v = m && m.get(bag); if (!v) return -1; if (res) v = am.resolve(v); return setTV(tv, v); },
    newTheme: o => ({ am: A(o), m: new Map() }), deleteTheme: () => { }, clearTheme: t => t.m.clear(), copyTheme: (d, s) => { d.m = new Map(s.m); }, applyThemeStyle: (t, id, force) => { const b = t.am.bag(id) || t.am.themeFallback(id >>> 0); if (b) for (const [k, v] of b) { if (v.type === 0 && v.data !== 1) continue; const c = t.m.get(k); if (force || !c || c.type === 0) t.m.set(k, v); } },
    loadThemeAttributeValue: (t, id, tv, res) => { let v = themeAttr(t, id); if (!v) return -1; if (res) v = full(t.am, t, v); if (!v || v.type === 0 && v.data !== 1) return -1; return setTV(tv, v); }, getThemeChangingConfigurations: () => 0, dumpTheme: () => { },
    applyStyle: (t, da, dr, st, at, ov, oi) => apply(t.am, t, da, dr, N(st) || null, at, null, ov, oi === 0 ? null : oi), resolveAttrs: (t, da, dr, iv, at, ov, oi) => apply(t.am, t, da, dr, null, at, N(iv), ov, oi === 0 ? null : oi), retrieveAttributes: (o, st, at, ov, oi) => apply(A(o), null, 0, 0, st, at, null, ov, oi === 0 ? null : oi),
    getArraySize: (o, id) => { const m = A(o).bag(id); return m ? m.size : -1; }, retrieveArray: (o, id, out) => { const am = A(o), m = am.bag(id); let i = 0; if (!m) return 0; for (let v of m.values()) { v = am.resolve(v); if (i * 6 >= out.d.length) break; out.d.set([v.type, v.data, v.b + 1, v.id | 0, 0, v.den], i++ * 6); } return i; }, getArrayStringResource: (o, id) => { const am = A(o), m = am.bag(id); return m ? vm.strs([...m.values()].map(v => { v = am.resolve(v); return v.type === 3 ? am.paths[v.b].table.s.get(v.data) : 0; })) : 0; }, getArrayStringInfo: (o, id) => { const am = A(o), m = am.bag(id); return m ? vm.arr('I', [...m.values()].flatMap(v => { v = am.resolve(v); return v.type === 3 ? [v.b, v.data] : [-1, -1]; })) : 0; }, getArrayIntResource: (o, id) => { const am = A(o), m = am.bag(id); return m ? vm.arr('I', [...m.values()].map(v => am.resolve(v).data)) : 0; }, getStyleAttributes: (o, id) => { const m = A(o).bag(id); return vm.arr('I', m ? [...m.keys()] : []); },
    getResourceName: (o, id) => { const n = A(o).name(id); return n ? `${n.pkg}:${n.type}/${n.entry}` : 0; }, getResourceEntryName: (o, id) => A(o).name(id)?.entry || 0, getResourceTypeName: (o, id) => A(o).name(id)?.type || 0, getResourcePackageName: (o, id) => A(o).name(id)?.pkg || 0, getResourceIdentifier: (o, n, t, p) => A(o).ident(n, t, p),
    openAsset: (o, n) => { const d = A(o).open('assets/' + n.replace(/^\/+/, '').replace(/\/\.?\//g, '/')); return d ? asset(d) : nfe(n); }, openNonAssetNative: (o, c, n) => { const d = A(o).open(n, c); return d ? asset(d) : nfe(n); }, openXmlAssetNative: (o, c, n) => { const am = A(o); const p = c ? am.paths[c - 1] : null; const x = p ? p.xml(n) : am.paths.map(p => p.xml(n)).find(Boolean); return x || nfe(n); }, openAssetFd: (o, n, l) => { const d = A(o).open('assets/' + n); if (!d) nfe(n); l.d[0] = 0n; l.d[1] = BigInt(d.length); return vm.new('android/os/ParcelFileDescriptor', '(Ljava/io/FileDescriptor;)V', vm.openFd(d)); }, openNonAssetFdNative: (o, c, n, l) => { const d = A(o).open(n, c); if (!d) nfe(n); l.d[0] = 0n; l.d[1] = BigInt(d.length); return vm.new('android/os/ParcelFileDescriptor', '(Ljava/io/FileDescriptor;)V', vm.openFd(d)); },
    list: (o, n) => { const pre = 'assets/' + (n ? n.replace(/\/$/, '') + '/' : ''), s = new Set(); for (const p of A(o).paths) for (const f of p.names()) if (f.startsWith(pre)) s.add(f.slice(pre.length).split('/')[0]); return vm.strs([...s].sort()); }, readAssetChar: (o, a) => a.p < a.d.length ? a.d[a.p++] : -1, readAsset: (o, a, b, off, n) => { const r = Math.min(n, a.d.length - a.p); if (r <= 0) return n ? -1 : 0; b.d.set(a.d.subarray(a.p, a.p + r), off); a.p += r; return r; }, seekAsset: (o, a, off, wh) => { a.p = Math.max(0, Math.min(a.d.length, Number(off) + (wh > 0 ? a.d.length : wh === 0 ? a.p : 0))); return BigInt(a.p); }, getAssetLength: (o, a) => BigInt(a.d.length), getAssetRemainingLength: (o, a) => BigInt(a.d.length - a.p), destroyAsset: () => { }, getGlobalAssetCount: () => 0,
  });
  vm.initAM = (o, sys) => { o.n = new Assets(); if (vm.sysCfg) o.n.setCfg(vm.sysCfg); o.n.add(sys); all.push(new WeakRef(o.n)); };
  const EMPTY = { get: () => null, style: () => null, n: 0 };
  R('android/content/res/StringBlock', { nativeCreate: (d, o, n) => new Strings(new Uint8Array(d.d.buffer, o, n), 0), nativeGetSize: s => s.n, nativeGetString: (s, i) => s.get(i), nativeGetStyle: (s, i) => { const r = s.style(i); return r ? vm.arr('I', r) : 0; }, nativeDestroy: () => { } });
  R('android/content/res/XmlBlock', { nativeCreate: (d, o, n) => new Axml(new Uint8Array(d.d.buffer, d.d.byteOffset).slice(o, o + n)), nativeGetStringBlock: x => x.s, nativeCreateParseState: x => new XmlState(x), nativeDestroy: () => { }, nativeDestroyParseState: () => { }, nativeNext: s => s.next(), nativeGetNamespace: s => s.i(s.b), nativeGetName: s => s.t === 2 || s.t === 3 ? s.i(s.b + 4) : -1, nativeGetText: s => s.t === 4 ? s.i(s.b) : -1, nativeGetLineNumber: s => s.p < 0 ? 0 : s.i(s.p + 8), nativeGetAttributeCount: s => s.n, nativeGetAttributeNamespace: (s, i) => s.attr(i).ns, nativeGetAttributeName: (s, i) => s.attr(i).name, nativeGetAttributeResource: (s, i) => s.ares(i), nativeGetAttributeDataType: (s, i) => s.attr(i).type, nativeGetAttributeData: (s, i) => s.attr(i).data, nativeGetAttributeStringValue: (s, i) => s.attr(i).raw,
    nativeGetAttributeIndex: (s, ns, n) => { for (let i = 0; i < s.n; i++) { const a = s.attr(i); if (s.x.s.get(a.name) === n && (ns === 0 || ns === '' ? a.ns === -1 : s.x.s.get(a.ns) === ns)) return i; } return -1; }, nativeGetIdAttribute: s => s.special(14) - 1, nativeGetClassAttribute: s => s.special(16) - 1, nativeGetStyleAttribute: s => { const i = s.styleIdx(); return i < 0 ? 0 : s.attr(i).data; } });
}
