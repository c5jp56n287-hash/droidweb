// DEX file parser. Everything is decoded lazily; only the class index is built up front.
const td = new TextDecoder('utf-8');
export class Dex {
  constructor(buf, name) {
    this.name = name;
    this.u8 = new Uint8Array(buf); this.dv = new DataView(buf);
    if (buf.byteLength & 1) throw new Error('odd dex size');
    this.u16 = new Uint16Array(buf);
    const u = o => this.dv.getUint32(o, true);
    if (u(0) !== 0x0a786564) throw new Error('Keine DEX-Datei');
    this.version = String.fromCharCode(...this.u8.subarray(4, 7));
    [this.nStr, this.oStr, this.nType, this.oType, this.nProto, this.oProto, this.nField, this.oField, this.nMeth, this.oMeth, this.nClass, this.oClass]
      = Array.from({ length: 12 }, (_, i) => u(56 + i * 4));
    this.S = new Array(this.nStr); this.P = new Array(this.nProto);
    this.classes = new Map();
    for (let i = 0; i < this.nClass; i++) this.classes.set(this.type(u(this.oClass + i * 32)), this.oClass + i * 32);
    this.rM = []; this.rF = []; this.rC = []; // resolution caches, used by the VM
  }
  u32(o) { return this.dv.getUint32(o, true); }
  uleb() { let r = 0, s = 0, b; do { b = this.u8[this.pos++]; r |= (b & 127) << s; s += 7; } while (b & 128); return r >>> 0; }
  sleb() { let r = 0, s = 0, b; do { b = this.u8[this.pos++]; r |= (b & 127) << s; s += 7; } while (b & 128); if (s < 32 && (b & 64)) r |= -1 << s; return r | 0; }
  str(i) {
    let s = this.S[i]; if (s !== undefined) return s;
    const save = this.pos; this.pos = this.u32(this.oStr + i * 4); const n = this.uleb(); const u8 = this.u8; let p = this.pos, e = p, ascii = true;
    while (u8[e]) { if (u8[e] > 127) ascii = false; e++; }
    if (ascii) s = td.decode(u8.subarray(p, e));
    else {
      const a = [];
      while (p < e) { const b = u8[p++]; if (b < 128) a.push(b); else if ((b & 0xe0) === 0xc0) a.push((b & 31) << 6 | u8[p++] & 63); else { a.push((b & 15) << 12 | (u8[p] & 63) << 6 | u8[p + 1] & 63); p += 2; } }
      s = ''; for (let k = 0; k < a.length; k += 8192) s += String.fromCharCode(...a.slice(k, k + 8192));
    }
    this.pos = save; return this.S[i] = s;
  }
  type(i) { return this.str(this.u32(this.oType + i * 4)); }
  typeList(o) { if (!o) return []; const n = this.u32(o), r = []; for (let i = 0; i < n; i++) r.push(this.type(this.u16[(o + 4 >> 1) + i])); return r; }
  proto(i) {
    if (this.P[i]) return this.P[i];
    const o = this.oProto + i * 12; const ret = this.type(this.u32(o + 4)), params = this.typeList(this.u32(o + 8));
    return this.P[i] = { ret, params, desc: '(' + params.join('') + ')' + ret };
  }
  field(i) { const o = this.oField + i * 8; return { cls: this.type(this.u16[o >> 1]), type: this.type(this.u16[(o >> 1) + 1]), name: this.str(this.u32(o + 4)) }; }
  method(i) { const o = this.oMeth + i * 8; return { cls: this.type(this.u16[o >> 1]), proto: this.proto(this.u16[(o >> 1) + 1]), name: this.str(this.u32(o + 4)) }; }
  classDef(o) {
    const u = k => this.u32(o + k * 4);
    const d = { flags: u(1), sup: u(2) === 0xffffffff ? null : this.type(u(2)), ifaces: this.typeList(u(3)), src: u(4) === 0xffffffff ? null : this.str(u(4)), annOff: u(5), sfields: [], ifields: [], direct: [], virt: [], statics: [] };
    if (u(6)) {
      this.pos = u(6); const n = [this.uleb(), this.uleb(), this.uleb(), this.uleb()];
      ['sfields', 'ifields'].forEach((k, j) => { let id = 0; for (let i = 0; i < n[j]; i++) { id += this.uleb(); d[k].push({ id, flags: this.uleb() }); } });
      ['direct', 'virt'].forEach((k, j) => { let id = 0; for (let i = 0; i < n[j + 2]; i++) { id += this.uleb(); d[k].push({ id, flags: this.uleb(), code: this.uleb() }); } });
    }
    if (u(7)) { this.pos = u(7); d.statics = this.encArray(); }
    return d;
  }
  encArray() { const n = this.uleb(), r = []; for (let i = 0; i < n; i++) r.push(this.encValue()); return r; }
  // -> {t: kind, v: raw}
  encValue() {
    const h = this.u8[this.pos++], t = h & 31, a = h >> 5; const rd = () => { let r = 0n; for (let i = 0; i <= a; i++) r |= BigInt(this.u8[this.pos++]) << BigInt(8 * i); return r; };
    const sx = r => BigInt.asIntN(64, BigInt.asIntN(8 * (a + 1), r));
    switch (t) {
      case 0: case 2: case 4: return { t, v: Number(sx(rd())) };
      case 3: return { t, v: Number(rd()) };
      case 6: return { t, v: sx(rd()) };
      case 0x10: { const r = rd() << BigInt(8 * (3 - a)); return { t, v: Number(BigInt.asIntN(32, r)) }; }
      case 0x11: { const r = rd() << BigInt(8 * (7 - a)); return { t, v: BigInt.asIntN(64, r) }; }
      case 0x1c: return { t, v: this.encArray() };
      case 0x1d: return { t, v: this.encAnn() };
      case 0x1e: return { t, v: 0 };
      case 0x1f: return { t, v: a };
      default: return { t, v: Number(rd()) };
    }
  }
  encAnn() { const type = this.type(this.uleb()), n = this.uleb(), e = {}; for (let i = 0; i < n; i++) { const k = this.str(this.uleb()); e[k] = this.encValue(); } return { type, e }; }
  annSet(o) { const r = []; if (!o) return r; const n = this.u32(o); for (let i = 0; i < n; i++) { this.pos = this.u32(o + 4 + i * 4); const vis = this.u8[this.pos++]; const a = this.encAnn(); a.vis = vis; r.push(a); } return r; }
  annotations(def) { // {cls:[], fields:Map(id->[]), methods:Map, params}
    if (def.ann) return def.ann; const r = { cls: [], fields: new Map(), methods: new Map(), params: new Map() }; const o = def.annOff;
    if (o) {
      r.cls = this.annSet(this.u32(o)); const nf = this.u32(o + 4), nm = this.u32(o + 8); let p = o + 16;
      for (let i = 0; i < nf; i++, p += 8) r.fields.set(this.u32(p), this.annSet(this.u32(p + 4)));
      for (let i = 0; i < nm; i++, p += 8) r.methods.set(this.u32(p), this.annSet(this.u32(p + 4)));
      const np = this.u32(o + 12); // parameter annotations: a list with one annotation set per parameter
      for (let i = 0; i < np; i++, p += 8) { const l = this.u32(p + 4); r.params.set(this.u32(p), Array.from({ length: this.u32(l) }, (_, k) => this.annSet(this.u32(l + 4 + k * 4)))); }
    }
    return def.ann = r;
  }
  code(o) {
    const w = o >> 1, u16 = this.u16; const c = { regs: u16[w], ins: u16[w + 1], tries: [], dbg: this.u32(o + 8), n: this.u32(o + 12), base: w + 8 }; const nt = u16[w + 3];
    if (nt) {
      let t = o + 16 + c.n * 2; if (c.n & 1) t += 2; const hb = t + nt * 8;
      for (let i = 0; i < nt; i++, t += 8) {
        const start = this.u32(t), end = start + u16[(t >> 1) + 2]; this.pos = hb + u16[(t >> 1) + 3];
        let n = this.sleb(); const all = n <= 0; n = Math.abs(n); const h = [];
        for (let k = 0; k < n; k++) h.push([this.uleb(), this.uleb()]);
        if (all) h.push([-1, this.uleb()]);
        c.tries.push({ start, end, h });
      }
    }
    return c;
  }
}
