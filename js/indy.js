// invoke-custom (lambdas, string concatenation), invoke-polymorphic (MethodHandle, VarHandle) and
// const-method-handle/-type for DEX 038/039. Method handles are {kind, cls, name, proto} records.
const BOX = { Z: 'Boolean', B: 'Byte', C: 'Character', S: 'Short', I: 'Integer', J: 'Long', F: 'Float', D: 'Double' };
const UNBOX = { Z: 'booleanValue()Z', B: 'byteValue()B', C: 'charValue()C', S: 'shortValue()S', I: 'intValue()I', J: 'longValue()J', F: 'floatValue()F', D: 'doubleValue()D' };
const isRef = t => t[0] === 'L' || t[0] === '[';
const wide = t => t === 'J' || t === 'D';
const f32 = new Float32Array(1), i32 = new Int32Array(f32.buffer);

function mapItem(dex, type) {
  if (!dex.map) { dex.map = new Map(); let o = dex.u32(52); const n = dex.u32(o); o += 4; for (let i = 0; i < n; i++, o += 12) dex.map.set(dex.u16[o >> 1], [dex.u32(o + 4), dex.u32(o + 8)]); }
  return dex.map.get(type);
}
function handle(dex, i) {
  const [, off] = mapItem(dex, 8), o = off + i * 8, kind = dex.u16[o >> 1], id = dex.u16[(o >> 1) + 2];
  if (kind < 4) { const f = dex.field(id); return { kind, cls: f.cls, name: f.name, type: f.type }; }
  const m = dex.method(id); return { kind, cls: m.cls, name: m.name, proto: m.proto };
}
function callSite(dex, i) {
  const [, off] = mapItem(dex, 7); const save = dex.pos; dex.pos = dex.u32(off + i * 4); const a = dex.encArray(); dex.pos = save;
  const val = v => v.t === 0x16 ? handle(dex, v.v) : v.t === 0x15 ? dex.proto(v.v) : v.t === 0x17 ? dex.str(v.v) : v.t === 0x18 ? { type: dex.type(v.v) } : v.t === 0x1c ? v.v.map(val) : v.v;
  return { boot: handle(dex, a[0].v), name: dex.str(a[1].v), type: dex.proto(a[2].v), args: a.slice(3).map(val) };
}

export function installIndy(vm) {
  const box = (t, v) => vm.scall('java/lang/' + BOX[t], `valueOf(${t})Ljava/lang/${BOX[t]};`, v);
  const unbox = (t, v) => { if (v === 0) vm.throwNew('java/lang/NullPointerException', 'unboxing null'); const c = v.cls.name; if (t === 'Z') return vm.call(v, UNBOX.Z); if (t === 'C' || c === 'Ljava/lang/Character;') { const x = vm.call(v, 'charValue()C'); return t === 'J' ? BigInt(x) : t === 'D' ? x : t === 'F' ? fl(x) : x; } return vm.call(v, UNBOX[t]); };
  const fl = x => { f32[0] = x; return i32[0]; };
  const num = (t, v) => t === 'F' ? (i32[0] = v, f32[0]) : Number(v);
  // converts a raw VM value between two types (boxing, unboxing, primitive widening)
  const conv = (from, to, v) => {
    if (from === to || to === 'V') return v;
    if (isRef(from)) return isRef(to) ? v : unbox(to, v);
    if (isRef(to)) { const w = /^Ljava\/lang\/(Boolean|Byte|Character|Short|Integer|Long|Float|Double);$/.exec(to); const p = w ? Object.keys(BOX).find(k => BOX[k] === w[1]) : from; return box(p, conv(from, p, v)); }
    if (to === 'J') return BigInt(num(from, v)); if (to === 'F') return fl(num(from, v)); if (to === 'D') return num(from, v); return from === 'J' ? Number(BigInt.asIntN(32, v)) : num(from, v) | 0;
  };
  // handle -> {params (including the receiver), ret, run(args), gen(args)}
  vm.invoker = h => {
    const cls = vm.cls(h.cls), sig = h.kind >= 4 ? h.name + h.proto.desc : '';
    if (h.kind < 4) {
      const st = h.kind < 2, f = vm.findField(cls, h.name + ':' + h.type), put = h.kind === 0 || h.kind === 2;
      const run = a => { if (st) vm.init(f.cls); const box = st ? f.cls.sf : a[0].f; if (put) { box[f.i] = a[st ? 0 : 1]; return 0; } return box[f.i]; };
      return { params: [...(st ? [] : [h.cls]), ...(put ? [h.type] : [])], ret: put ? 'V' : h.type, run, gen: function* (a) { return run(a); } };
    }
    if (h.kind === 6) { // constructor
      const m = cls.methods.get(sig);
      return { params: h.proto.params, ret: h.cls, run: a => { vm.init(cls); const o = vm.alloc(cls); m.fn(o, ...a); return o; }, gen: function* (a) { vm.init(cls); const o = vm.alloc(cls); yield* m.gn(o, ...a); return o; } };
    }
    const st = h.kind === 4; let fixed = null;
    const target = a => { if (fixed) return fixed; if (st || h.kind === 7) { const m = vm.findMethod(cls, sig); if (!m) vm.throwNew('java/lang/NoSuchMethodError', h.cls + sig); if (st) vm.init(m.cls); return fixed = m; } if (a[0] === 0) vm.throwNew('java/lang/NullPointerException', h.name); if (typeof a[0] === 'string') return vm.findMethod(vm.cls('java/lang/String'), sig); return vm.virt(a[0], sig); };
    return { params: st ? h.proto.params : [h.cls, ...h.proto.params], ret: h.proto.ret, run: a => target(a).fn(...a), gen: function* (a) { const m = target(a); return m.nb ? m.fn(...a) : yield* m.gn(...a); } };
  };
  let nLambda = 0;
  const lambda = (site, caller) => {
    const [samType, impl, instType, flags = 0, ...rest] = site.args; const iface = vm.cls(site.type.ret);
    const markers = [], bridges = [];
    if (site.boot.name === 'altMetafactory') { let i = 0; if (flags & 2) { const n = rest[i++]; for (let k = 0; k < n; k++) markers.push(vm.cls(rest[i++].type)); } if (flags & 4) { const n = rest[i++]; for (let k = 0; k < n; k++) bridges.push(rest[i++]); } if (flags & 1) markers.push(vm.cls('java/io/Serializable')); }
    const o = vm.cls('java/lang/Object'), name = `${caller.name.slice(0, -1)}$$Lambda$${++nLambda};`;
    const c = vm.stub(name); c.stub = false; c.flags = 0x1011; c.ifaces = [iface, ...markers]; c.all = new Set([c, o]); for (const i of c.ifaces) for (const x of i.all) c.all.add(x); c.vt = o.vt.slice(); c.vi = Object.create(o.vi); c.methods = new Map();
    const inv = vm.invoker(impl), captured = site.type.params.length;
    for (const p of [samType, ...bridges]) {
      const sig = site.name + p.desc; if (c.methods.has(sig)) continue;
      // types as the caller sees them: the erased signature, refined by the instantiated one for boxing
      const from = p.params.map((t, i) => isRef(t) ? instType.params[i] : t);
      const map = (self, args) => { const a = self.n.slice(); for (let i = 0; i < args.length; i++) a.push(conv(from[i], inv.params[captured + i], args[i])); return a; };
      const out = r => p.ret === 'V' ? 0 : conv(inv.ret === 'V' ? p.ret : inv.ret, p.ret, r);
      const m = { cls: c, name: site.name, proto: p, sig, flags: 1, code: 1, dyn: true, native: false, nb: false, vx: c.vt.length, id: -1, isStatic: false,
        fn: (self, ...args) => out(inv.run(map(self, args))), gn: function* (self, ...args) { return out(yield* inv.gen(map(self, args))); } };
      c.methods.set(sig, m); c.vi[sig] = m.vx; c.vt.push(m);
    }
    if (!captured) { let one = null; return () => one || (one = make([])); }
    return (...a) => make(a);
    function make(a) { const x = vm.alloc(c); x.n = a; return x; }
  };
  const concat = site => {
    const recipe = site.boot.name === 'makeConcatWithConstants' ? site.args[0] : '\u0001'.repeat(site.type.params.length), consts = site.args.slice(1), ts = site.type.params;
    const str = (t, v) => t === 'C' ? String.fromCharCode(v) : t === 'Z' ? (v ? 'true' : 'false') : t === 'F' ? vm.scall('java/lang/String', 'valueOf(F)Ljava/lang/String;', v) : t === 'D' ? vm.scall('java/lang/String', 'valueOf(D)Ljava/lang/String;', v) : isRef(t) ? vm.scall('java/lang/String', 'valueOf(Ljava/lang/Object;)Ljava/lang/String;', v) : String(v);
    return (...a) => { let r = '', i = 0, k = 0; for (const ch of recipe) r += ch === '\u0001' ? str(ts[i], a[i++]) : ch === '\u0002' ? String(consts[k++]) : ch; return r; };
  };
  vm.linkSite = (k) => {
    const s = callSite(k.dex, k.idx), b = s.boot.cls;
    if (b === 'Ljava/lang/invoke/LambdaMetafactory;') return k.f = lambda(s, k.cls);
    if (b === 'Ljava/lang/invoke/StringConcatFactory;') return k.f = concat(s);
    vm.throwNew('java/lang/BootstrapMethodError', 'Bootstrap-Methode ' + b + s.boot.name + ' nicht unterstützt');
  };

  // ---- MethodHandle / VarHandle ----
  const mhObj = (cls, data) => { const o = vm.alloc(vm.cls(cls)); o.n = data; return o; };
  vm.methodHandle = h => mhObj('java/lang/invoke/MethodHandle', vm.invoker(h));
  // called from invoke-polymorphic: recv is the handle, ts/ret the call-site types
  vm.polymorphic = (recv, name, ts, ret, args, gen) => {
    if (recv === 0) vm.throwNew('java/lang/NullPointerException', name);
    if (recv.cls.name === 'Ljava/lang/invoke/VarHandle;') return varAccess(recv.n, name, ts, ret, args);
    const inv = recv.n, a = args.map((v, i) => conv(ts[i], inv.params[i], v)), out = r => ret === 'V' ? 0 : inv.ret === 'V' ? (ret === 'J' ? 0n : 0) : conv(inv.ret, ret, r);
    return gen ? (function* () { return out(yield* inv.gen(a)); })() : out(inv.run(a));
  };
  const varAccess = (v, name, ts, ret, args) => {
    let box, i, t = v.type, n = 0;
    if (v.array) { box = args[0].d; i = args[1]; n = 2; if (i >>> 0 >= box.length) vm.throwNew('java/lang/ArrayIndexOutOfBoundsException', `length=${box.length}; index=${i}`); }
    else if (v.field.flags & 8) { vm.init(v.field.cls); box = v.field.cls.sf; i = v.field.i; }
    else { if (args[0] === 0) vm.throwNew('java/lang/NullPointerException', 'VarHandle'); box = args[0].f; i = v.field.i; n = 1; }
    const arg = k => conv(ts[n + k], t, args[n + k]), old = box[i], out = x => ret === 'V' ? 0 : conv(t, ret, x);
    const eq = (a, b) => a === b;
    const add = (a, b) => t === 'J' ? BigInt.asIntN(64, a + b) : t === 'I' ? a + b | 0 : t === 'F' ? fl(num('F', a) + num('F', b)) : a + b;
    if (name.startsWith('compareAndSet') || name.startsWith('weakCompareAndSet')) { if (!eq(old, arg(0))) return 0; box[i] = arg(1); return 1; }
    if (name.startsWith('compareAndExchange')) { if (eq(old, arg(0))) box[i] = arg(1); return out(old); }
    if (name.startsWith('getAndSet')) { box[i] = arg(0); return out(old); }
    if (name.startsWith('getAndAdd')) { box[i] = add(old, arg(0)); return out(old); }
    if (name.startsWith('getAndBitwiseOr')) { box[i] = old | arg(0); return out(old); }
    if (name.startsWith('getAndBitwiseAnd')) { box[i] = old & arg(0); return out(old); }
    if (name.startsWith('getAndBitwiseXor')) { box[i] = old ^ arg(0); return out(old); }
    if (name.startsWith('set') || name === 'lazySet') { box[i] = arg(0); return 0; }
    return out(old);
  };
  const desc = c => c.prim ? c.prim : c.name;
  const lookupField = (cls, name, type, st) => { const c = cls.n, f = vm.findField(c, name + ':' + desc(type.n)); if (!f || !!(f.flags & 8) !== st) vm.throwNew('java/lang/NoSuchFieldException', name); return f; };
  const handleFor = (cls, name, mt, kind) => { const proto = { ret: desc(vm.get(mt, 'rtype').n), params: vm.get(mt, 'ptypes').d.map(c => desc(c.n)) }; proto.desc = '(' + proto.params.join('') + ')' + proto.ret; if (kind === 6) proto.ret = 'V', proto.desc = '(' + proto.params.join('') + ')V'; return mhObj('java/lang/invoke/MethodHandle', vm.invoker({ kind, cls: cls.n.name, name, proto })); };
  vm.register('java/lang/invoke/MethodHandles$Lookup', {
    findVarHandle: (o, cls, name, type) => { const f = lookupField(cls, name, type, false); return mhObj('java/lang/invoke/VarHandle', { field: f, type: f.type }); },
    findStaticVarHandle: (o, cls, name, type) => { const f = lookupField(cls, name, type, true); return mhObj('java/lang/invoke/VarHandle', { field: f, type: f.type }); },
    findVirtual: (o, cls, name, mt) => handleFor(cls, name, mt, 5), findStatic: (o, cls, name, mt) => handleFor(cls, name, mt, 4), findConstructor: (o, cls, mt) => handleFor(cls, '<init>', mt, 6),
  });
  vm.register('java/lang/invoke/MethodHandles', { arrayElementVarHandle: a => mhObj('java/lang/invoke/VarHandle', { array: true, type: a.n.elem.prim || a.n.elem.name }) });

  // ---- JIT ----
  // Returns the JavaScript for one of the opcodes 0xfa-0xff. e: {p, op, w, regs, dst, k, gen, m}
  vm.indyOp = (e) => {
    const { dex, op, w1, A, k, m, W, at } = e;
    if (op === 0xfe || op === 0xff) { const c = op === 0xfe ? k({ get v() { return this.c || (this.c = vm.methodHandle(handle(dex, w1))); } }) + '.v' : k({ get v() { const p = dex.proto(w1); const cl = t => vm.mirror(vm.cls(t)); return this.c || (this.c = vm.scall('java/lang/invoke/MethodType', 'methodType(Ljava/lang/Class;[Ljava/lang/Class;)Ljava/lang/invoke/MethodType;', cl(p.ret), vm.arr('Ljava/lang/Class;', p.params.map(cl)))); } }) + '.v'; return `v${A}=${c};`; }
    const w2 = W[at + 2], range = op === 0xfb || op === 0xfd;
    const regs = range ? Array.from({ length: A }, (_, i) => w2 + i) : [w2 & 15, w2 >> 4 & 15, w2 >> 8 & 15, w2 >> 12, A & 15].slice(0, A >> 4);
    if (op === 0xfc || op === 0xfd) {
      const s = k({ dex, idx: w1, cls: m.cls, f: null }), types = callSite(dex, w1).type.params; let q = 0;
      const a = types.map(t => { const r = regs[q]; q += wide(t) ? 2 : 1; return t === 'D' ? `D(v${r})` : 'v' + r; });
      return `${e.dst}(${s}.f||vm.linkSite(${s}))(${a});`;
    }
    const r = dex.method(w1), p = dex.proto(W[at + 3]); let q = 1;
    const a = p.params.map(t => { const x = regs[q]; q += wide(t) ? 2 : 1; return t === 'D' ? `D(v${x})` : 'v' + x; });
    const call = `vm.polymorphic(v${regs[0]},${JSON.stringify(r.name)},${JSON.stringify(p.params)},${JSON.stringify(p.ret)},[${a}],${e.gen})`;
    return e.gen ? `t=${call};${e.dst}(typeof t==='object'&&t!==null&&typeof t.next==='function'?yield* t:t);` : `${e.dst}${call};`;
  };
}
