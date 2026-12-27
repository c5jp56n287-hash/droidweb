// Dalvik virtual machine: class linking, a JIT that turns Dalvik bytecode into JavaScript, green threads.
//
// Value model:  int/bool/char...: int32 number · float: its raw int32 bits · long: BigInt · double: number
//               null: the number 0 · String: JS string · other objects: JObj / JArr
// const-wide always yields a BigInt; double consumers convert it with D().
import { Dex } from './dex.js';
import { installIndy } from './indy.js';

export class JObj { constructor(cls, f) { this.cls = cls; this.f = f; this.n = null; this.mon = null; this.h = 0; } }
export class JArr { constructor(cls, d) { this.cls = cls; this.d = d; this.mon = null; this.h = 0; } }
const fb = new Float32Array(1), ib = new Int32Array(fb.buffer), db = new Float64Array(1), lb = new BigInt64Array(db.buffer);
export const i2f = x => { ib[0] = x; return fb[0]; };
export const f2i = x => { fb[0] = x; return ib[0]; };
export const D = x => typeof x === 'number' ? x : (lb[0] = x, db[0]);
export const d2l = x => { db[0] = x; return lb[0]; };
const toI = x => x !== x ? 0 : x >= 2147483647 ? 2147483647 : x <= -2147483648 ? -2147483648 : x | 0;
const toL = x => x !== x ? 0n : x >= 9223372036854775807 ? 9223372036854775807n : x <= -9223372036854775808 ? -9223372036854775808n : BigInt(Math.trunc(x));
const PRIM = { Z: 'boolean', B: 'byte', C: 'char', S: 'short', I: 'int', J: 'long', F: 'float', D: 'double', V: 'void' };
const ARR = { Z: Int8Array, B: Int8Array, C: Uint16Array, S: Int16Array, I: Int32Array, J: BigInt64Array, D: Float64Array };
export const BLOCK = { block: true }; // sentinel: main looper has nothing to do
export const dflt = t => t === 'J' ? 0n : 0;

class JClass {
  constructor(name) { this.name = name; this.s = 0; this.sup = null; this.ifaces = []; this.flags = 1; this.sf = []; this.tmpl = []; this.fields = new Map(); this.methods = new Map(); this.vt = []; this.vi = Object.create(null); this.im = new Map(); this.all = new Set([this]); this.elem = null; this.prim = null; this.dex = null; this.def = null; this.mirror = null; this.declF = []; this.declM = []; }
  get dot() { return this.prim ? PRIM[this.prim] : this.name[0] === '[' ? this.name.replace(/\//g, '.') : this.name.slice(1, -1).replace(/\//g, '.'); }
  isIface() { return (this.flags & 0x200) !== 0; }
}
class JMethod {
  constructor(cls, name, proto, flags) { this.cls = cls; this.name = name; this.proto = proto; this.sig = name + proto.desc; this.flags = flags; this.code = 0; this.id = -1; this.vx = -1; this.nb = false; this.fn = null; this.gn = null; }
  get isStatic() { return (this.flags & 8) !== 0; }
}

export class VM {
  constructor() {
    this.dexes = []; this.classes = new Map(); this.natives = Object.create(null); this.missing = new Map();
    this.threads = []; this.cur = null; this.quantum = 0; this.log = (...a) => console.log(...a); this.compiled = 0; this.strMon = new Map(); this.hash = 1; this.jsErr = null; this.hooks = {};
    const vm = this;
    for (const p of Object.keys(PRIM)) { const c = new JClass(p); c.prim = p; c.s = 2; c.flags = 0x411; this.classes.set(p, c); }
    this.rt = { vm, JObj, JArr, D, i2f, f2i, toI, toL, I: c => vm.init(c), F: (ic, t) => vm.icMiss(ic, t), E: e => vm.toJava(e), H: (hs, p, e) => vm.findHandler(hs, p, e), CK: (v, c) => vm.cast(v, c), IO: (v, c) => v !== 0 && vm.inst(v.cls, c) ? 1 : 0,
      AE: (a, i) => vm.throwNew('java/lang/ArrayIndexOutOfBoundsException', `length=${a.d.length}; index=${i}`), DZ: () => vm.throwNew('java/lang/ArithmeticException', 'divide by zero'),
      NA: (c, n) => vm.newArr(c, n), ME: o => vm.monEnter(o), MX: o => vm.monExit(o), MT: o => vm.monTry(o), NP: () => vm.throwNew('java/lang/NullPointerException', 'null'), T: (c, m) => vm.throwNew(c, m), FA: (a, d) => vm.fillArr(a, d), MO: (o) => { throw o === 0 ? vm.mk('java/lang/NullPointerException', 'throw null') : o; } };
    installIndy(this);
  }
  // the compatibility layer (classes5.dex, marked by droidweb.Compat) is searched first: it replaces some Android 6 classes
  addDex(buf, name) { const d = new Dex(buf, name); if (d.classes.has('Ldroidweb/Compat;')) this.dexes.unshift(d); else this.dexes.push(d); return d; }
  register(cls, table) { const n = this.natives['L' + cls + ';'] ||= Object.create(null); Object.assign(n, table); }

  // ---- classes ----
  tryClass(name) {
    let c = this.classes.get(name); if (c !== undefined) return c;
    if (name[0] === '[') {
      const e = this.tryClass(name.slice(1)); if (!e) return null;
      c = new JClass(name); c.elem = e; c.s = 2; c.flags = 0x411; const o = this.cls('java/lang/Object'); c.sup = o; c.vt = o.vt; c.vi = o.vi; c.all = new Set([c, o]);
      for (const i of ['Ljava/lang/Cloneable;', 'Ljava/io/Serializable;']) { const k = this.tryClass(i); c.ifaces.push(k); c.all.add(k); }
      c.A = ARR[e.name] || null; this.classes.set(name, c); return c;
    }
    for (const dex of this.dexes) { const off = dex.classes.get(name); if (off !== undefined) return this.link(name, dex, off); }
    this.classes.set(name, null); return null;
  }
  cls(n) { if (n[n.length - 1] !== ';' && n[0] !== '[' && n.length > 1) n = 'L' + n + ';'; const c = this.tryClass(n); if (!c) this.throwNew('java/lang/NoClassDefFoundError', n); return c; }
  link(name, dex, off) {
    const def = dex.classDef(off), c = new JClass(name); c.dex = dex; c.def = def; c.flags = def.flags; c.src = def.src;
    if (def.sup) {
      const s = c.sup = this.cls(def.sup); c.tmpl = s.tmpl.slice(); c.vt = s.isIface() ? [] : s.vt.slice(); c.vi = Object.create(s.vi); for (const x of s.all) c.all.add(x);
    }
    this.classes.set(name, c);
    for (const i of def.ifaces) { const k = this.tryClass(i); if (!k) { this.log('Interface fehlt:', i, 'für', name); continue; } c.ifaces.push(k); for (const x of k.all) c.all.add(x); }
    def.sfields.forEach((f, i) => {
      const r = dex.field(f.id), s = def.statics[i]; let v = dflt(r.type);
      if (s) { v = s.v; if (s.t === 0x17) v = dex.str(s.v); else if (s.t === 0x18) v = 0; else if (s.t === 0x11) { lb[0] = v; v = db[0]; } }
      const fd = { cls: c, name: r.name, type: r.type, flags: f.flags, i: c.sf.length, id: f.id }; c.fields.set(r.name + ':' + r.type, fd); c.declF.push(fd); c.sf.push(v);
      if (s && s.t === 0x18) (c.lateTypes ||= []).push([fd.i, dex.type(s.v)]);
    });
    for (const f of def.ifields) { const r = dex.field(f.id), fd = { cls: c, name: r.name, type: r.type, flags: f.flags, i: c.tmpl.length, id: f.id }; c.fields.set(r.name + ':' + r.type, fd); c.declF.push(fd); c.tmpl.push(dflt(r.type)); }
    const nat = this.natives[name], nn = new Set(); if (nat) for (const k of ['direct', 'virt']) for (const m of def[k]) if (m.flags & 0x100) nn.add(dex.method(m.id).name);
    for (const k of ['direct', 'virt']) for (const m of def[k]) {
      const r = dex.method(m.id), jm = new JMethod(c, r.name, r.proto, m.flags); jm.id = m.id; jm.code = m.code; jm.dex = dex; c.methods.set(jm.sig, jm); c.declM.push(jm);
      if (k === 'virt') { const o = c.vi[jm.sig]; if (o !== undefined && c.sup && !c.isIface()) jm.vx = o; else { jm.vx = c.vt.length; c.vi[jm.sig] = jm.vx; } c.vt[jm.vx] = jm; }
      this.prep(jm, nat, nn);
    }
    const ex = this.extra?.[name]; // methods the platform expects but the class file lacks: 'name(sig)ret' -> [flags, fn]
    if (ex) for (const sg in ex) { const i = sg.indexOf('('), j = sg.indexOf(')'); const jm = new JMethod(c, sg.slice(0, i), { params: sg.slice(i + 1, j).match(/\[*(?:L[^;]+;|.)/g) || [], ret: sg.slice(j + 1), desc: sg.slice(i) }, ex[sg][0]); jm.dyn = true; c.methods.set(sg, jm); if (!(jm.flags & 8)) { jm.vx = c.vt.length; c.vi[sg] = jm.vx; c.vt.push(jm); } this.bindNative(jm, ex[sg][1]); }
    this.patch(c);
    return c;
  }
  // Members that newer Android versions add to an existing class: droidweb/patch/<name> in the compatibility dex.
  // Its static method x(Target, args) becomes the instance method x(args), S_x(args) becomes the static method x(args),
  // I_init(Target, args) becomes a constructor, fields become fields of the target.
  // Members the target already declares are kept.
  patch(c) {
    const pn = 'Ldroidweb/patch/' + c.name.slice(1); if (c.name === 'Ljava/lang/Object;' || c.name.startsWith('Ldroidweb/') || !this.dexes[0].classes.has(pn)) return;
    const p = this.tryClass(pn), vm = this;
    for (const [key, f] of p.fields) { if (c.fields.has(key)) continue; const fd = f.flags & 8 ? f : { cls: c, name: f.name, type: f.type, flags: f.flags, i: c.tmpl.push(dflt(f.type)) - 1, id: -1 }; c.fields.set(key, fd); c.declF.push(fd); }
    for (const src of p.declM) {
      if (!(src.flags & 8) || src.name[0] === '<' || src.name.startsWith('lambda$') || src.name.startsWith('access$')) continue;
      const st = src.name.startsWith('S_'), name = src.name === 'I_init' ? '<init>' : st ? src.name.slice(2) : src.name, ps = st ? src.proto.params : src.proto.params.slice(1);
      if (!st && src.proto.params[0] !== c.name) continue;
      const proto = { params: ps, ret: src.proto.ret, desc: '(' + ps.join('') + ')' + src.proto.ret }, sig = name + proto.desc; if (c.methods.has(sig)) continue;
      const jm = new JMethod(c, name, proto, st ? 9 : 1); jm.code = 1; jm.dyn = true; jm.nb = src.nb;
      jm.fn = (...a) => { vm.init(p); return src.fn(...a); }; jm.gn = function* (...a) { vm.init(p); return yield* src.gn(...a); };
      c.methods.set(sig, jm); c.declM.push(jm);
      if (!st && name !== '<init>') { const o = c.vi[sig]; jm.vx = o !== undefined && !c.isIface() ? o : c.vt.length; c.vi[sig] = jm.vx; c.vt[jm.vx] = jm; }
    }
  }
  prep(m, nat, nn) {
    // A name-only entry means the native overload if there is one, otherwise it replaces the Java method.
    const n = nat && (nat[m.sig] || (m.flags & 0x100 || !nn.has(m.name) ? nat[m.name] : 0));
    if (n && n.wrap) { const o = new JMethod(m.cls, m.name, m.proto, m.flags); o.dex = m.dex; o.code = m.code; o.nosync = true; o.fn = (...a) => { this.compile(o, false); return o.fn(...a); }; return this.bindNative(m, n.wrap((...a) => o.fn(...a))); }
    if (n && n.f) { this.bindNative(m, n.g); const g = m.gn; this.bindNative(m, n.f); m.gn = g; m.nb = false; return; } // different behaviour on main and worker threads
    if (n) return this.bindNative(m, n);
    if (m.flags & 0x100 && m.dex.name !== 'boot' && this.jniLink) return this.jniStub(m); // the app's own native method
    if (m.flags & 0x100) return this.bindNative(m, (...a) => { const k = m.cls.name.slice(1, -1) + '.' + m.sig; if (!this.missing.has(k)) { this.missing.set(k, 0); this.log('[native fehlt]', k); } this.missing.set(k, this.missing.get(k) + 1); return 0; });
    if (!m.code) { m.fn = () => this.throwNew('java/lang/AbstractMethodError', m.cls.dot + '.' + m.sig); m.nb = true; m.gn = function* () { return m.fn(); }; return; }
    const vm = this;
    m.fn = function (...a) { vm.compile(m, false); return m.fn(...a); };
    m.gn = function (...a) { vm.compile(m, true); return m.gn(...a); };
  }
  // Looks up the Java_* symbol at the first call: the library is usually loaded after the class was linked.
  jniStub(m) { const vm = this; m.native = true; m.nb = false; m.fn = (...a) => { vm.jniLink(m); return m.fn(...a); }; m.gn = function* (...a) { vm.jniLink(m); return yield* m.gn(...a); }; }
  // Native implementations get floats as numbers and may return JS booleans/undefined; this adapts them.
  bindNative(m, n) {
    const ps = m.proto.params, r = m.proto.ret, off = m.isStatic ? 0 : 1, args = [...Array(ps.length + off).keys()].map(i => 'a' + i);
    const conv = args.map((a, i) => i >= off && ps[i - off] === 'F' ? `i2f(${a})` : a).join(',');
    const rc = x => r === 'V' ? x : r === 'F' ? `f2i(${x})` : r === 'J' ? `L(${x})` : r === 'D' ? `+${x}` : 'ZBCSI'.includes(r) ? `(${x})|0` : `N(${x})`;
    const L = x => typeof x === 'bigint' || typeof x === 'object' && x ? x : BigInt(Math.trunc(x || 0)), N = x => x === undefined || x === null || x === false ? 0 : x;
    const g = n.constructor.name === 'GeneratorFunction'; m.native = true; m.js = n;
    if (g) {
      m.gn = this.fun(['n', 'i2f', 'f2i', 'L', 'N'], `return function*(${args}){const r=yield* n(${conv});return ${rc('r')}}`)(n, i2f, f2i, L, N);
      m.fn = (...a) => this.runBlocking(m.gn(...a));
    } else {
      m.nb = true;
      m.fn = this.fun(['n', 'i2f', 'f2i', 'L', 'N'], `return function N_${m.cls.name.replace(/\W/g, '_')}_${m.name.replace(/\W/g, '')}(${args}){return ${rc(`n(${conv})`)}}`)(n, i2f, f2i, L, N);
      m.gn = function* (...a) { return m.fn(...a); };
    }
  }
  fun(params, body) {
    if (!this.noEval) try { return new Function(...params, body); } catch (e) { if (typeof document === 'undefined' || e instanceof SyntaxError) throw e; this.noEval = true; }
    const s = document.createElement('script'); s.textContent = `globalThis.__jit=function(${params}){${body}}`; document.head.appendChild(s); s.remove(); const f = globalThis.__jit; globalThis.__jit = null; if (!f) throw new Error('JIT blockiert (CSP)'); return f;
  }
  init(c) {
    if (c.s) return; c.s = 1;
    if (c.sup) this.init(c.sup);
    if (c.lateTypes) for (const [i, t] of c.lateTypes) c.sf[i] = this.mirror(this.cls(t));
    const n = this.natives[c.name]; if (n && n['<preinit>']) n['<preinit>'](c);
    const m = c.methods.get('<clinit>()V'); if (m) { try { m.fn(); } catch (e) { const x = this.toJava(e); this.log('[clinit-Fehler]', c.dot, this.describe(x)); throw x; } }
    c.s = 2;
  }
  inst(c, t) {
    if (c === t || c.all.has(t)) return true;
    if (c.elem && t.elem) { if (t.elem.prim || c.elem.prim) return false; return this.inst(c.elem, t.elem); }
    return false;
  }
  cast(v, c) { if (v !== 0 && v.cls !== c && !this.inst(v.cls, c)) this.throwNew('java/lang/ClassCastException', `${v.cls.dot} cannot be cast to ${c.dot}`); }
  mirror(c) { return c.mirror || (c.mirror = Object.assign(this.alloc(this.cls('java/lang/Class')), { n: c })); }
  alloc(c) { return new JObj(c, c.tmpl.slice()); }
  // resolution
  findMethod(c, sig) { for (let k = c; k; k = k.sup) { const m = k.methods.get(sig); if (m) return m; } for (let k = c; k; k = k.sup) for (const i of k.all) if (i.isIface()) { const m = i.methods.get(sig); if (m) return m; } return null; }
  findField(c, key) { for (let k = c; k; k = k.sup) { const f = k.fields.get(key); if (f) return f; for (const i of k.all) { const g = i.fields.get(key); if (g && g.flags & 8) return g; } } return null; }
  icMiss(ic, t) {
    if (t === undefined) this.throwNew('java/lang/NullPointerException', `Attempt to invoke interface method '${ic.k}' on a null object reference`);
    let m = t.im.get(ic.k);
    if (!m) { const i = t.vi[ic.k]; m = i !== undefined ? t.vt[i] : null; if (!m || (!m.code && !m.native && !m.dyn)) { let b = null; for (const x of t.all) { const q = x.isIface() && x.methods.get(ic.k); if (q && (q.code || q.native) && (!b || x.all.has(b.cls))) b = q; } m = b || m; } if (!m) this.throwNew('java/lang/AbstractMethodError', t.dot + '.' + ic.k); t.im.set(ic.k, m); }
    ic.c = t; ic.m = m; return m;
  }
  virt(o, sig) { const c = o.cls; const i = c.vi[sig]; if (i === undefined) { const m = this.findMethod(c, sig); if (m) return m; } if (i !== undefined) { const m = c.vt[i]; if (m.code || m.native) return m; } return this.icMiss({ k: sig, c: null, m: null }, c); }

  // ---- calling from JS ---- (floats must already be raw bits)
  call(o, sig, ...a) { return this.virt(o, sig).fn(o, ...a); }
  scall(cls, sig, ...a) { const c = this.cls(cls); this.init(c); const m = this.findMethod(c, sig); if (!m) throw new Error('scall ' + cls + '.' + sig); return m.fn(...a); }
  new(cls, sig = '()V', ...a) { const c = this.cls(cls); this.init(c); if (c.name === 'Ljava/lang/String;') return this.newString(sig, a); const o = this.alloc(c), m = c.methods.get('<init>' + sig); if (!m) throw new Error('new ' + cls + sig); m.fn(o, ...a); return o; }
  get(o, name) { const f = this.fieldBy(o.cls, name); return o.f[f.i]; }
  set(o, name, v) { o.f[this.fieldBy(o.cls, name).i] = v; }
  sget(cls, name) { const c = this.cls(cls); this.init(c); const f = this.fieldBy(c, name); return f.cls.sf[f.i]; }
  sset(cls, name, v) { const c = this.cls(cls); this.init(c); const f = this.fieldBy(c, name); f.cls.sf[f.i] = v; }
  fieldBy(c, name) { const mc = c.fc ||= new Map(); let f = mc.get(name); if (f) return f; for (let k = c; k; k = k.sup) for (const x of k.declF) if (x.name === name) { mc.set(name, x); return x; } throw new Error('Feld fehlt ' + c.name + '.' + name); }
  hasField(c, name) { try { return !!this.fieldBy(c, name); } catch { return false; } }

  // ---- arrays ----
  newArr(c, n) { if (n < 0) this.throwNew('java/lang/NegativeArraySizeException', '' + n); const e = c.elem.name; if (e === 'F') { const f = new Float32Array(n); const a = new JArr(c, new Int32Array(f.buffer)); a.fl = f; return a; } if (c.A) return new JArr(c, new c.A(n)); return new JArr(c, new Array(n).fill(0)); }
  arr(type, d) { const c = this.cls('[' + type); if (type === 'F') { const f = Float32Array.from(d); const a = new JArr(c, new Int32Array(f.buffer)); a.fl = f; return a; } return new JArr(c, c.A && !(d instanceof c.A) ? c.A.from(d) : d); }
  strs(a) { return this.arr('Ljava/lang/String;', a); }
  multi(c, dims, k = 0) { const a = this.newArr(c, dims[k]); if (k + 1 < dims.length) for (let i = 0; i < dims[k]; i++) a.d[i] = this.multi(c.elem, dims, k + 1); return a; }
  fillArr(a, bytes) { const d = a.d; new Uint8Array(d.buffer, d.byteOffset, d.byteLength).set(bytes.subarray(0, d.byteLength)); }

  // ---- exceptions ----
  mk(cls, msg) { const c = this.tryClass('L' + cls + ';'); if (!c) throw new Error(cls + ': ' + msg); this.init(c); const o = this.alloc(c); let m = c.methods.get('<init>(Ljava/lang/String;)V'); if (m) m.fn(o, msg === undefined ? 0 : msg); else { m = c.methods.get('<init>()V'); m && m.fn(o); this.set(o, 'detailMessage', msg || 0); } return o; }
  throwNew(cls, msg) { throw this.mk(cls, msg); }
  toJava(e) {
    if (e instanceof JObj || e === BLOCK) return e;
    this.jsErr = e;
    if (e instanceof RangeError && /call stack/.test(e.message)) { const o = this.mk('java/lang/StackOverflowError', 'stack size exceeded'); return o; }
    if (this.debug) this.log('[js]', e.stack);
    if (e instanceof TypeError) { const u = /undefined \(reading '(\w+)'\)/.exec(e.message); const o = this.mk('java/lang/NullPointerException', u ? u[1] === 'length' ? 'Attempt to get length of null array' : /^\d+$/.test(u[1]) ? 'Attempt to access a field or element of a null object reference' : 'Attempt to invoke virtual method on a null object reference' : e.message); o.js = e; return o; }
    const o = this.mk('java/lang/InternalError', String(e && e.message || e)); o.js = e; return o;
  }
  findHandler(hs, p, e) { if (e === BLOCK) return -1; for (const h of hs) if (p >= h.s && p < h.e) for (const [t, a] of h.h) if (t === null || e.cls === t || e.cls.all.has(t)) return a; return -1; }
  describe(x) {
    if (!(x instanceof JObj)) return String(x && x.stack || x); let s = '';
    for (let i = 0; x && i < 6; i++) { let m; try { m = this.get(x, 'detailMessage'); } catch { } s += (i ? '\nCaused by: ' : '') + x.cls.dot + (m ? ': ' + m : '') + '\n' + this.frames(x).slice(0, 25).map(f => '    at ' + f.c + '.' + f.m).join('\n') + (x.js ? '\n  JS: ' + x.js.stack.split('\n').slice(0, 5).join('\n  ') : ''); let c = 0; try { c = this.get(x, 'cause'); if (!c && this.hasField(x.cls, 'target')) c = this.get(x, 'target'); } catch { } if (c === x) break; x = c; }
    return s;
  }
  frames(x) { const r = []; for (const l of (x.js && x.js.stack || x.stack || '').split('\n')) { const m = /(?:at |^|\.)J_([\w$]+)\$\$(\w+)/.exec(l); if (m && !(r.length === 0 && /^(init_|fillInStackTrace)$/.test(m[2]))) r.push({ c: m[1].replace(/_/g, '.'), m: m[2] }); } return r; }

  // ---- monitors & green threads ----
  monOf(o) { if (typeof o === 'string') { let m = this.strMon.get(o); if (!m) this.strMon.set(o, m = { t: null, c: 0, w: [] }); return m; } if (o === 0) this.throwNew('java/lang/NullPointerException', 'monitor'); return o.mon || (o.mon = { t: null, c: 0, w: [] }); }
  monTry(o) { const m = this.monOf(o); if (m.t === null || m.t === this.cur) { m.t = this.cur; m.c++; return true; } return false; }
  monEnter(o) { if (!this.monTry(o)) this.runBlocking(this.monWait(o)); }
  *monWait(o) { const m = this.monOf(o); while (!this.monTry(o)) { this.cur.cond = () => m.t === null; yield; } }
  monExit(o) { const m = this.monOf(o); if (m.t === this.cur && --m.c === 0) m.t = null; }
  *waitOn(o, ms) {
    const m = this.monOf(o), t = this.cur, c = m.c; if (m.t !== t) this.throwNew('java/lang/IllegalMonitorStateException', 'object not locked by thread before wait()');
    if (t.intr) { t.intr = false; this.throwNew('java/lang/InterruptedException', ''); }
    const w = { n: false }; m.w.push(w); m.t = null; m.c = 0;
    t.until = ms > 0 ? this.now() + ms : Infinity; t.cond = () => w.n || t.intr; yield; t.until = Infinity;
    const i = m.w.indexOf(w); if (i >= 0) m.w.splice(i, 1);
    while (m.t !== null && m.t !== t) { t.cond = () => m.t === null; yield; } m.t = t; m.c = c;
    if (t.intr && !w.n) { t.intr = false; this.throwNew('java/lang/InterruptedException', ''); }
  }
  notify(o, all) { const m = this.monOf(o); while (m.w.length) { m.w.shift().n = true; if (!all) break; } this.kick(); }
  now() { return performance.now() + 100000; }
  spawn(gen, jt, name) { const t = { gen, jt, name, cond: null, until: Infinity, intr: false, done: false, permit: false }; this.threads.push(t); this.kick(); return t; }
  ready(t, now) { return t.cond === null || t.cond() || now >= t.until; }
  step(t, ms) {
    const save = this.cur, sq = this.deadline; this.cur = t; t.cond = null; t.until = Infinity; t.running = true; this.deadline = this.now() + ms; this.quantum = 2000;
    try { if (t.gen.next().done) t.done = true; } catch (e) { t.done = true; const x = this.toJava(e); this.log(`[Thread ${t.name}] unbehandelte Ausnahme\n` + this.describe(x)); this.hooks.uncaught?.(t, x); }
    finally { this.cur = save; this.deadline = sq; t.running = false; if (t.done) { this.threads.splice(this.threads.indexOf(t), 1); t.onDone?.(); } }
  }
  tick() { if (--this.quantum > 0) return false; this.quantum = 2000; return this.now() > this.deadline; }
  // Runs background threads for up to `ms`; returns ms until the next one needs attention.
  runThreads(ms) {
    const end = this.now() + ms; let any = true;
    while (any && this.now() < end) { any = false; for (const t of [...this.threads]) if (!t.done && !t.running && this.ready(t, this.now())) { any = true; this.step(t, 4); if (this.now() >= end) break; } }
    if (any) return 0; let w = Infinity; const n = this.now(); for (const t of this.threads) if (t.until < Infinity) w = Math.min(w, t.until - n); return Math.max(0, w);
  }
  // The main thread has to block: keep other threads running until the condition holds.
  runBlocking(gen) {
    const t = this.cur; let guard = this.now() + 20000;
    for (;;) {
      const r = gen.next(); if (r.done) return r.value; const { cond, until } = t; if (until < Infinity) guard = Math.max(guard, until + 5000);
      while (!(cond === null || cond()) && this.now() < until) { this.runThreads(4); if (this.now() > guard) { t.cond = null; this.throwNew('java/lang/IllegalStateException', 'Deadlock: Hauptthread blockiert länger als 20 s'); } }
      t.cond = null; t.until = Infinity;
    }
  }
  kick() { this.hooks.kick?.(); }

  // ---- JIT ----
  compile(m, gen) {
    this.compiled++;
    const { dex } = m, code = dex.code(m.code), W = dex.u16, B = code.base, N = code.n, K = [], kn = new Map();
    const k = o => { let i = kn.get(o); if (i === undefined) { i = K.length; K.push(o); kn.set(o, i); } return 'K' + i; };
    const Y = gen ? 'yield* ' : '';
    const s8 = x => x << 24 >> 24, s16 = x => x << 16 >> 16, i32 = p => W[B + p] | W[B + p + 1] << 16;
    // instruction starts, leaders
    const lead = new Set(), ops = []; let back = false;
    for (let p = 0; p < N;) { const w = W[B + p], op = w & 255; if (op === 0 && w) { p += w === 0x100 ? W[B + p + 1] * 2 + 4 : w === 0x200 ? W[B + p + 1] * 4 + 2 : ((W[B + p + 1] * i32(p + 2) + 1) >> 1) + 4; continue; } ops.push(p); const L = LEN[op]; const br = t => { lead.add(t); if (t <= p) back = true; };
      if (op === 0x28) br(p + s8(w >> 8)); else if (op === 0x29) br(p + s16(W[B + p + 1])); else if (op === 0x2a) br(p + i32(p + 1)); else if (op >= 0x32 && op <= 0x3d) { br(p + s16(W[B + p + 1])); }
      else if (op === 0x2b || op === 0x2c) { const q = p + i32(p + 1), n = W[B + q + 1]; for (let i = 0; i < n; i++) br(p + i32(q + (op === 0x2b ? 4 : 2 + n * 2) + i * 2)); }
      p += L; }
    const hs = code.tries.map(t => ({ s: t.start, e: t.end, h: t.h.map(([ty, a]) => { lead.add(a); return [ty < 0 ? null : this.tryClass(dex.type(ty)) || { name: 'x' }, a]; }) }));
    const T = hs.length > 0; if (T) for (const t of code.tries) { lead.add(t.start); lead.add(t.end); }
    const sw = lead.size > 0; const o = []; const jmp = (p, t) => (gen && t <= p ? `if(vm.tick())yield;` : '') + `p=${t};continue L;`;
    const rc = i => dex.rC[i] !== undefined ? dex.rC[i] : dex.rC[i] = this.tryClass(dex.type(i));
    const noCls = i => `T('java/lang/NoClassDefFoundError',${JSON.stringify(dex.type(i))});`;
    const ini = c => c.s === 2 || c === m.cls || m.cls.all.has(c) && !c.isIface() ? '' : `${k(c)}.s||I(${k(c)});`;
    const fld = (i, st) => { let f = dex.rF[i]; if (f === undefined) { const r = dex.field(i), c = this.tryClass(r.cls); f = dex.rF[i] = c && this.findField(c, r.name + ':' + r.type) || null; } return f; };
    const noF = i => { const r = dex.field(i); return `T('java/lang/NoSuchFieldError',${JSON.stringify(r.cls + r.name)});`; };
    const INLINE = { 'Ljava/lang/Integer;rotateLeft(II)I': (x, n) => `${x}<<${n}|${x}>>>-${n}`, 'Ljava/lang/Integer;rotateRight(II)I': (x, n) => `${x}>>>${n}|${x}<<-${n}`, 'Ljava/lang/Math;min(II)I': (x, y) => `Math.min(${x},${y})`, 'Ljava/lang/Math;max(II)I': (x, y) => `Math.max(${x},${y})`, 'Ljava/lang/Math;abs(I)I': x => `Math.abs(${x})|0` };
    const invoke = (p, op, regs) => {
      const i = W[B + p + 1], r = dex.method(i), ps = r.proto.params, st = op === 0x71 || op === 0x77, kind = op >= 0x74 ? op - 0x74 : op - 0x6e; // 0 virtual 1 super 2 direct 3 static 4 iface
      let a = [], q = 0; if (!st) a.push('v' + regs[q++]); for (const t of ps) { a.push(t === 'D' ? `D(v${regs[q]})` : 'v' + regs[q]); q += t === 'J' || t === 'D' ? 2 : 1; }
      const nx = p + 3; const nop = W[B + nx] & 255; let dst = ''; if (nx < N && nop >= 0x0a && nop <= 0x0c) { dst = `v${W[B + nx] >> 8}=`; if (lead.has(nx)) dst = 'r=' + dst; }
      else if (nx < N && lead.has(nx)) dst = 'r=';
      const c = this.tryClass(r.cls), sig = r.name + r.proto.desc; if (!c) return `T('java/lang/NoClassDefFoundError',${JSON.stringify(r.cls)});`;
      // Tiny static helpers of the boot class path that are hot in hashing and drawing loops: inline them.
      if (st && INLINE[r.cls + r.name + r.proto.desc]) return dst + INLINE[r.cls + r.name + r.proto.desc](...a) + ';';
      if (r.cls === 'Ljava/lang/String;' && r.name === '<init>') { let o = ''; for (let i = 0; i < code.regs; i++) if (i !== regs[0]) o += `if(v${i}===x)v${i}=t;`; return `x=v${regs[0]};t=vm.newString(${JSON.stringify(r.proto.desc)},[${a.slice(1)}]);if(x!==0&&x.cls===SC&&typeof x==='object'){${o}}v${regs[0]}=t;x=0;`.replace('SC', k(c)); }
      let t, pre = '';
      if (kind === 1) { let s = m.cls.sup, x = null; if (c.isIface()) x = c.methods.get(sig); else { const vi = s.vi[sig]; x = vi !== undefined ? s.vt[vi] : this.findMethod(s, sig); } t = x && (x.code || x.native ? x : this.findMethod(s, sig)); }
      else if (kind === 2) t = c.methods.get(sig) || this.findMethod(c, sig);
      else if (kind === 3) { t = this.findMethod(c, sig); if (t) pre = ini(t.cls); }
      else if (kind === 0 && !c.isIface()) { const vi = c.vi[sig]; if (vi !== undefined) { const x = c.vt[vi]; if ((x.flags | c.flags) & 0x10 && (x.code || x.native)) { t = x; } else return dst + this.site(`${a[0]}.cls.vt[${vi}]`, a, Y) + ';'; } else { const x = this.findMethod(c, sig); if (x && !x.cls.isIface()) t = x; else if (!x) t = null; else return dst + this.site(`(t=${a[0]}.cls,(c=${k({ c: null, m: null, k: sig })}).c===t?c.m:F(c,t))`, a, Y) + ';'; } }
      else return dst + this.site(`(t=${a[0]}.cls,(c=${k({ c: null, m: null, k: sig, z: p })}).c===t?c.m:F(c,t))`, a, Y) + ';';
      if (!t) return `T('java/lang/NoSuchMethodError',${JSON.stringify(r.cls + sig)});`;
      if (kind !== 3 && t.native) pre = `if(${a[0]}===0)NP();`;
      return pre + dst + (gen && !t.nb ? `yield* ${k(t)}.gn(${a})` : `${k(t)}.fn(${a})`) + ';';
    };
    const L64 = 'BigInt.asIntN(64,';
    const bin = (op, a, b) => { // op 0..0x1f relative to 0x90
      const F = `f2i(i2f(${a})`, Fb = `i2f(${b}))`, x = `D(${a})`, y = `D(${b})`;
      switch (op) {
        case 0: return `${a}+${b}|0`; case 1: return `${a}-${b}|0`; case 2: return `Math.imul(${a},${b})`; case 3: return `(${b}===0?DZ():${a}/${b}|0)`; case 4: return `(${b}===0?DZ():${a}%${b}|0)`; case 5: return `${a}&${b}`; case 6: return `${a}|${b}`; case 7: return `${a}^${b}`; case 8: return `${a}<<${b}`; case 9: return `${a}>>${b}`; case 10: return `${a}>>>${b}|0`;
        case 11: return `${L64}${a}+${b})`; case 12: return `${L64}${a}-${b})`; case 13: return `${L64}${a}*${b})`; case 14: return `(${b}===0n?DZ():${L64}${a}/${b}))`; case 15: return `(${b}===0n?DZ():${a}%${b})`; case 16: return `${a}&${b}`; case 17: return `${a}|${b}`; case 18: return `${a}^${b}`; case 19: return `${L64}${a}<<BigInt(${b}&63))`; case 20: return `${a}>>BigInt(${b}&63)`; case 21: return `${L64}BigInt.asUintN(64,${a})>>BigInt(${b}&63))`;
        case 22: return F + '+' + Fb; case 23: return F + '-' + Fb; case 24: return F + '*' + Fb; case 25: return F + '/' + Fb; case 26: return F + '%' + Fb;
        case 27: return x + '+' + y; case 28: return x + '-' + y; case 29: return x + '*' + y; case 30: return x + '/' + y; case 31: return x + '%' + y;
      }
    };
    const CMP = ['===', '!==', '<', '>=', '>', '<=']; const sync = m.flags & 0x20 && !m.nosync;
    for (let z = 0; z < ops.length; z++) {
      const p = ops[z], w = W[B + p], op = w & 255, A = w >> 8, a4 = A & 15, b4 = A >> 4, w1 = W[B + p + 1], w2 = W[B + p + 2];
      if (sw && lead.has(p)) o.push(`case ${p}:${T ? `p=${p};` : ''}`);
      let s;
      if (op >= 0x90 && op <= 0xaf) s = `v${A}=${bin(op - 0x90, 'v' + (w1 & 255), 'v' + (w1 >> 8))};`;
      else if (op >= 0xb0 && op <= 0xcf) s = `v${a4}=${bin(op - 0xb0, 'v' + a4, 'v' + b4)};`;
      else if (op >= 0xd0 && op <= 0xd7) { const c = `(${s16(w1)})`; s = `v${a4}=${op === 0xd1 ? `${c}-v${b4}|0` : bin([0, 1, 2, 3, 4, 5, 6, 7][op - 0xd0], 'v' + b4, c)};`; }
      else if (op >= 0xd8 && op <= 0xe2) { const c = `(${s8(w1 >> 8)})`, b = 'v' + (w1 & 255); s = `v${A}=${op === 0xd9 ? `${c}-${b}|0` : bin(op - 0xd8, b, c)};`; }
      else if (op >= 0x44 && op <= 0x4a) { const x = 'v' + (w1 & 255), y = 'v' + (w1 >> 8); s = `if((t=${x}.d[${y}])===undefined)AE(${x},${y});v${A}=t;`; }
      else if (op >= 0x4b && op <= 0x51) { const x = 'v' + (w1 & 255), y = 'v' + (w1 >> 8); s = `if(${y}>>>0>=(t=${x}.d).length)AE(${x},${y});t[${y}]=${op === 0x4c ? `t instanceof Float64Array?D(v${A}):v${A}` : 'v' + A};`; }
      else if (op >= 0x52 && op <= 0x58) { const f = fld(w1); s = f ? `v${a4}=v${b4}.f[${f.i}];` : noF(w1); }
      else if (op >= 0x59 && op <= 0x5f) { const f = fld(w1); s = f ? `v${b4}.f[${f.i}]=${f.type === 'D' ? `D(v${a4})` : 'v' + a4};` : noF(w1); }
      else if (op >= 0x60 && op <= 0x66) { const f = fld(w1); s = f ? `${ini(f.cls)}v${A}=${k(f.cls)}.sf[${f.i}];` : noF(w1); }
      else if (op >= 0x67 && op <= 0x6d) { const f = fld(w1); s = f ? `${ini(f.cls)}${k(f.cls)}.sf[${f.i}]=${f.type === 'D' ? `D(v${A})` : 'v' + A};` : noF(w1); }
      else if (op >= 0x6e && op <= 0x72) { const n = b4, rg = [w2 & 15, w2 >> 4 & 15, w2 >> 8 & 15, w2 >> 12, a4].slice(0, n); s = invoke(p, op, rg); }
      else if (op >= 0x74 && op <= 0x78) s = invoke(p, op, Array.from({ length: A }, (_, i) => w2 + i));
      else if (op >= 0x32 && op <= 0x37) s = `if(v${a4}${CMP[op - 0x32]}v${b4}){${jmp(p, p + s16(w1))}}`;
      else if (op >= 0x38 && op <= 0x3d) s = `if(v${A}${CMP[op - 0x38]}0){${jmp(p, p + s16(w1))}}`;
      else if (op >= 0xfa) { const nx = p + LEN[op], nop = W[B + nx] & 255; const dst = nx < N && nop >= 0x0a && nop <= 0x0c ? `${lead.has(nx) ? 'r=' : ''}v${W[B + nx] >> 8}=` : nx < N && lead.has(nx) ? 'r=' : ''; s = this.indyOp({ dex, op, A, w1, W, at: B + p, m, k, gen, dst }); }
      else switch (op) {
        case 0: s = ''; break;
        case 1: case 4: case 7: s = `v${a4}=v${b4};`; break;
        case 2: case 5: case 8: s = `v${A}=v${w1};`; break;
        case 3: case 6: case 9: s = `v${w1}=v${w2};`; break;
        case 0x0a: case 0x0b: case 0x0c: s = lead.has(p) ? `v${A}=r;` : (ops[z - 1] !== undefined && (W[B + ops[z - 1]] & 255) >= 0x6e ? '' : `v${A}=r;`); break;
        case 0x0d: s = `v${A}=x;`; break;
        case 0x0e: s = 'return 0;'; break;
        case 0x0f: case 0x11: s = `return v${A};`; break;
        case 0x10: s = m.proto.ret === 'D' ? `return D(v${A});` : `return v${A};`; break;
        case 0x12: s = `v${a4}=${b4 << 28 >> 28};`; break;
        case 0x13: s = `v${A}=${s16(w1)};`; break;
        case 0x14: s = `v${A}=${i32(p + 1)};`; break;
        case 0x15: s = `v${A}=${w1 << 16};`; break;
        case 0x16: s = `v${A}=${s16(w1)}n;`; break;
        case 0x17: s = `v${A}=${i32(p + 1)}n;`; break;
        case 0x18: s = `v${A}=${BigInt.asIntN(64, BigInt(i32(p + 1) >>> 0) | BigInt(i32(p + 3)) << 32n)}n;`; break;
        case 0x19: s = `v${A}=${BigInt.asIntN(64, BigInt(w1) << 48n)}n;`; break;
        case 0x1a: case 0x1b: s = `v${A}=${JSON.stringify(dex.str(op === 0x1a ? w1 : i32(p + 1))).replace(/<\//g, '<\\/')};`; break;
        case 0x1c: { let c = rc(w1); if (!c && this.isBoot({ dex })) c = this.stub(dex.type(w1)); s = c ? `v${A}=${k(this.mirror(c))};` : noCls(w1); break; }
        case 0x1d: s = gen ? `if(!MT(v${A}))yield* vm.monWait(v${A});` : `ME(v${A});`; break;
        case 0x1e: s = `MX(v${A});`; break;
        case 0x1f: { const c = rc(w1); s = c ? `if(v${A}!==0&&v${A}.cls!==${k(c)})CK(v${A},${k(c)});` : `if(v${A}!==0)` + noCls(w1); break; }
        case 0x20: { const c = rc(w1); s = c ? `v${a4}=IO(v${b4},${k(c)});` : `v${a4}=0;`; break; }
        case 0x21: s = `v${a4}=v${b4}.d.length;`; break;
        case 0x22: { const c = rc(w1); s = c ? `${ini(c)}v${A}=new JObj(${k(c)},${k(c)}.tmpl.slice());` : noCls(w1); break; }
        case 0x23: { const c = rc(w1); s = c ? `v${a4}=NA(${k(c)},v${b4});` : noCls(w1); break; }
        case 0x24: case 0x25: { const c = rc(w1), rg = op === 0x24 ? [w2 & 15, w2 >> 4 & 15, w2 >> 8 & 15, w2 >> 12, a4].slice(0, b4) : Array.from({ length: A }, (_, i) => w2 + i); s = `r=vm.arrBits(${k(c)},[${rg.map(x => 'v' + x)}]);`; if ((W[B + p + 3] & 255) === 0x0c) s += `v${W[B + p + 3] >> 8}=r;`; break; }
        case 0x26: { const q = p + i32(p + 1), n = W[B + q + 1] * i32(q + 2); s = `FA(v${A},${k(dex.u8.subarray((B + q + 4) * 2, (B + q + 4) * 2 + n))});`; break; }
        case 0x27: s = `MO(v${A});`; break;
        case 0x28: s = jmp(p, p + s8(A)); break;
        case 0x29: s = jmp(p, p + s16(w1)); break;
        case 0x2a: s = jmp(p, p + i32(p + 1)); break;
        case 0x2b: case 0x2c: { const q = p + i32(p + 1), n = W[B + q + 1]; s = `switch(v${A}){`; for (let i = 0; i < n; i++) s += `case ${op === 0x2b ? i32(q + 2) + i | 0 : i32(q + 2 + i * 2)}:${jmp(p, p + i32(q + (op === 0x2b ? 4 : 2 + n * 2) + i * 2))}`; s += '}'; break; }
        case 0x2d: case 0x2e: case 0x2f: case 0x30: case 0x31: { const x = 'v' + (w1 & 255), y = 'v' + (w1 >> 8); const nan = op & 1 ? -1 : 1; if (op === 0x31) s = `v${A}=${x}<${y}?-1:${x}===${y}?0:1;`; else { const f = op < 0x2f ? 'i2f' : 'D'; s = `t=${f}(${x});c=${f}(${y});v${A}=${nan > 0 ? 't<c?-1:t==c?0:1' : 't>c?1:t==c?0:-1'};`; } break; }
        case 0x7b: s = `v${a4}=-v${b4}|0;`; break; case 0x7c: s = `v${a4}=~v${b4};`; break;
        case 0x7d: s = `v${a4}=${L64}-v${b4});`; break; case 0x7e: s = `v${a4}=~v${b4};`; break;
        case 0x7f: s = `v${a4}=f2i(-i2f(v${b4}));`; break; case 0x80: s = `v${a4}=-D(v${b4});`; break;
        case 0x81: s = `v${a4}=BigInt(v${b4});`; break; case 0x82: s = `v${a4}=f2i(v${b4});`; break; case 0x83: s = `v${a4}=v${b4};`; break;
        case 0x84: s = `v${a4}=Number(BigInt.asIntN(32,v${b4}));`; break; case 0x85: s = `v${a4}=f2i(Number(v${b4}));`; break; case 0x86: s = `v${a4}=Number(v${b4});`; break;
        case 0x87: s = `v${a4}=toI(i2f(v${b4}));`; break; case 0x88: s = `v${a4}=toL(i2f(v${b4}));`; break; case 0x89: s = `v${a4}=i2f(v${b4});`; break;
        case 0x8a: s = `v${a4}=toI(D(v${b4}));`; break; case 0x8b: s = `v${a4}=toL(D(v${b4}));`; break; case 0x8c: s = `v${a4}=f2i(D(v${b4}));`; break;
        case 0x8d: s = `v${a4}=v${b4}<<24>>24;`; break; case 0x8e: s = `v${a4}=v${b4}&65535;`; break; case 0x8f: s = `v${a4}=v${b4}<<16>>16;`; break;
        default: s = `T('java/lang/VerifyError','Opcode 0x${op.toString(16)} nicht unterstützt');`;
      }
      o.push(s);
    }
    // parameters
    const params = []; let q = code.regs - code.ins; if (!m.isStatic) params.push('v' + q++); for (const t of m.proto.params) { params.push('v' + q); q += t === 'J' || t === 'D' ? 2 : 1; }
    const locals = []; for (let i = 0; i < code.regs; i++) if (!params.includes('v' + i)) locals.push(`v${i}=0`);
    let body = o.join('\n');
    if (sw) { if (!lead.has(0)) body = 'case 0:' + body; body = `switch(p){${body}}`; if (T) body = `try{${body}}catch(e){x=E(e);p=H(HS,p,x);if(p<0)throw x;}`; body = `L:for(;;){${body}}`; }
    const lock = m.isStatic ? k(this.mirrorLazy(m.cls)) : 'mo';
    if (sync) body = `${m.isStatic ? '' : `const mo=${params[0]};`}${gen ? `if(!MT(${lock}))yield* vm.monWait(${lock});` : `ME(${lock});`}try{${body}}finally{MX(${lock});}`;
    const nm = `J_${m.cls.name.slice(1, -1).replace(/[/\-]/g, '_')}$$${m.name.replace(/[<>]/g, '_').replace(/\W/g, '_').replace(/^_init_$/, 'init_')}`.replace(/[^\w$]/g, '_');
    const src = `const {JObj,JArr,D,i2f,f2i,toI,toL,I,F,E,H,CK,IO,AE,DZ,NA,ME,MX,MT,NP,T,FA,MO,vm}=R;const [${K.map((_, i) => 'K' + i)}]=K;return function${gen ? '*' : ''} ${nm}(${params}){let ${['t', 'c', 'r=0', 'x=0', 'p=0', ...locals]};${body}}`;
    let f; try { f = this.fun(['R', 'K', 'HS'], src)(this.rt, K, hs); } catch (e) { this.log('JIT-Fehler', m.cls.name, m.sig, e.message, src.slice(0, 3000)); throw e; }
    if (gen) m.gn = f; else m.fn = f;
  }
  site(target, a, Y) { return Y ? `((t=${target}).nb?t.fn(${a}):yield* t.gn(${a}))` : `${target}.fn(${a})`; }
  stub(n) { let c = this.classes.get(n); if (c) return c; const o = this.cls('java/lang/Object'); c = new JClass(n); Object.assign(c, { s: 2, sup: o, vt: o.vt, vi: o.vi, all: new Set([c, o]), stub: true }); this.classes.set(n, c); return c; }
  mirrorLazy(c) { return this.mirror(c); }
  arrBits(c, v) { const a = this.newArr(c, v.length); for (let i = 0; i < v.length; i++) a.d[i] = v[i]; return a; }
}
// instruction lengths in code units
const LEN = (() => { const l = new Uint8Array(256).fill(1); const s = (a, b, n) => { for (let i = a; i <= b; i++) l[i] = n; };
  for (const [a, b, n] of [[2, 2, 2], [3, 3, 3], [5, 5, 2], [6, 6, 3], [8, 8, 2], [9, 9, 3], [0x13, 0x13, 2], [0x14, 0x14, 3], [0x15, 0x16, 2], [0x17, 0x17, 3], [0x18, 0x18, 5], [0x19, 0x1a, 2], [0x1b, 0x1b, 3], [0x1c, 0x1c, 2], [0x1f, 0x20, 2], [0x22, 0x23, 2], [0x24, 0x26, 3], [0x29, 0x29, 2], [0x2a, 0x2c, 3], [0x2d, 0x3d, 2], [0x44, 0x6d, 2], [0x6e, 0x72, 3], [0x74, 0x78, 3], [0x90, 0xaf, 2], [0xd0, 0xe2, 2], [0xfa, 0xfb, 4], [0xfc, 0xfd, 3], [0xfe, 0xff, 2]]) s(a, b, n); return l; })();
