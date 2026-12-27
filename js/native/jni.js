// JNIEnv and JavaVM for guest code, connected to the Dalvik VM.
import { Args } from './format.js';
import { NativeError } from './machine.js';
import { JArr, D, i2f, f2i, BLOCK } from '../vm.js';

const LOCAL = 0x40000000, GLOBAL = 0x50000000;
const TYPES = ['L', 'Z', 'B', 'C', 'S', 'I', 'J', 'F', 'D', 'V'];
const PRIMS = ['Z', 'B', 'C', 'S', 'I', 'J', 'F', 'D'];
const SIZE = { Z: 1, B: 1, C: 2, S: 2, I: 4, F: 4, J: 8, D: 8 };

export function mutf8(s) {
  const out = []; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c && c < 0x80) out.push(c); else if (c < 0x800) out.push(0xc0 | c >> 6, 0x80 | c & 63); else out.push(0xe0 | c >> 12, 0x80 | c >> 6 & 63, 0x80 | c & 63); }
  return Uint8Array.from(out);
}
function fromMutf8(u8, p, end) {
  let s = ''; while (p < end) { const c = u8[p++]; let x = c; if (c >= 0xf0) { x = (c & 7) << 18 | (u8[p++] & 63) << 12 | (u8[p++] & 63) << 6 | u8[p++] & 63; s += String.fromCodePoint(x); continue; } if (c >= 0xe0) x = (c & 15) << 12 | (u8[p++] & 63) << 6 | u8[p++] & 63; else if (c >= 0xc0) x = (c & 31) << 6 | u8[p++] & 63; s += String.fromCharCode(x); }
  return s;
}

export function installJni(rt) {
  const vm = rt.vm, m = rt.machine;
  const globals = [], freeGlobals = [], methods = [null], fields = [null], methodIds = new Map(), fieldIds = new Map(), pinned = new FinalizationRegistry(p => m.free(p));
  const state = t => t.jni ||= { locals: [], frame: 0, marks: [], exception: null, gen: false };
  const deref = (t, h) => {
    if (!h) return 0; const kind = h >>> 28, i = h & 0xfffffff, v = kind === 4 ? state(t).locals[i] : kind === 5 ? globals[i] : undefined;
    if (v === undefined) throw new NativeError(`JNI: invalid reference 0x${h.toString(16)}`); return v;
  };
  const local = (t, o) => { if (o === 0 || o === null || o === undefined) return 0; const l = state(t).locals; l.push(o); return LOCAL + l.length - 1; };
  const global = o => { if (!o) return 0; const i = freeGlobals.length ? freeGlobals.pop() : globals.length; globals[i] = o; return GLOBAL + i; };
  const classOf = o => typeof o === 'string' ? vm.cls('java/lang/String') : o.cls;
  const cls = (t, h) => { const o = deref(t, h); if (!o || !o.n) throw new NativeError('JNI: jclass expected'); return o.n; };
  const throwIn = (t, name, msg) => { state(t).exception = vm.mk(name, msg); };
  const guard = (t, fn) => { try { return fn(); } catch (e) { if (e === BLOCK || e instanceof NativeError) throw e; state(t).exception = vm.toJava(e); return 0; } };
  // primitive arrays used by native code move into the guest memory, so both sides share one copy
  const pin = a => {
    if (a.d.buffer === m.memory.buffer) return a.d.byteOffset;
    if (Array.isArray(a.d)) throw new NativeError('JNI: primitive array expected');
    const p = m.malloc(a.d.byteLength || 1); if (!p) throw new NativeError('out of native memory');
    const d = new a.d.constructor(m.memory.buffer, p, a.d.length); d.set(a.d); a.d = d; if (a.fl) a.fl = new Float32Array(m.memory.buffer, p, d.length); pinned.register(a, p); return p;
  };
  rt.pin = pin;
  // address of the first element of a java.nio buffer
  const address = o => {
    const has = f => vm.hasField(o.cls, f);
    if (has('backingArray')) { const a = vm.get(o, 'backingArray'); return pin(a) + vm.get(o, 'arrayOffset') * SIZE[a.cls.elem.name]; }
    if (has('byteBuffer')) return address(vm.get(o, 'byteBuffer'));
    if (has('block')) {
      const b = vm.get(o, 'block'), a = vm.get(b, 'address'), off = vm.get(o, 'offset'); if (a instanceof JArr) return pin(a) + off;
      // a mapped file: native code gets a copy of it (writes of native code do not reach the file)
      if (a?.b) { if (!a.guest) { a.guest = m.malloc(a.b.length || 1); m.u8.set(a.b, a.guest); } return a.guest + off; }
      return 0;
    }
    if (has('address')) return Number(vm.get(o, 'address'));
    return 0;
  };
  rt.bufferAddress = address;
  rt.refs = { deref, local, global }; // jobject handles for the NDK functions of other modules

  // ---- calling Java ----
  const readArgs = (params, src) => params.map(p => {
    const c = p[0];
    if (src.array !== undefined) { const at = src.array; src.array += 8; const i = m.i32[at >> 2]; return c === 'J' ? m.i64[at >> 3] : c === 'D' ? m.f64[at >> 3] : c === 'F' ? i : c === 'L' || c === '[' ? deref(src.t, i >>> 0) : c === 'Z' ? i & 1 : c === 'B' ? i << 24 >> 24 : c === 'C' ? i & 0xffff : c === 'S' ? i << 16 >> 16 : i; }
    const a = src.args; if (c === 'J') return a.l(); if (c === 'D') return a.d(); if (c === 'F') return f2i(Math.fround(a.d())); if (c === 'L' || c === '[') return deref(src.t, a.u());
    const i = a.i(); return c === 'Z' ? i & 1 : c === 'B' ? i << 24 >> 24 : c === 'C' ? i & 0xffff : c === 'S' ? i << 16 >> 16 : i;
  });
  // store a Java value of type c as the return value of a host call
  const ret = (t, c, r) => {
    if (c === 'L' || c === '[') t.setX(0, local(t, r)); else if (c === 'J') t.setX(0, BigInt(r || 0)); else if (c === 'F') t.setS(0, i2f(r)); else if (c === 'D') t.setD(0, D(r || 0)); else if (c !== 'V') t.setX(0, +r | 0);
  };
  function* invoke(t, meth, obj, a, kind) {
    const s = state(t);
    try {
      if (meth.isStatic) vm.init(meth.cls); else if (obj === 0) vm.throwNew('java/lang/NullPointerException', meth.name);
      let fn = meth; if (kind === 0 && !meth.isStatic && meth.vx >= 0) fn = vm.virt(obj, meth.sig); else if (kind === 0 && !meth.isStatic && meth.cls.isIface()) fn = vm.virt(obj, meth.sig);
      const all = meth.isStatic ? a : [obj, ...a];
      return s.gen ? yield* fn.gn(...all) : fn.fn(...all);
    } catch (e) { if (e === BLOCK || e instanceof NativeError) throw e; s.exception = vm.toJava(e); return 0; }
  }
  const newObject = function* (t, c, meth, a) {
    let o = 0;
    try {
      vm.init(c);
      if (c.name === 'Ljava/lang/String;') return local(t, vm.newString(meth.proto.desc, a));
      o = vm.alloc(c);
    } catch (e) { if (e instanceof NativeError) throw e; state(t).exception = vm.toJava(e); return 0; }
    yield* invoke(t, meth, o, a, 1); return state(t).exception ? 0 : local(t, o);
  };

  const table = new Array(233).fill(null);
  // sig: result and argument letters as in libc; the first guest argument (env) is implicit.
  const set = (i, name, fn) => { table[i] = m.host('JNIEnv.' + name, fn); };
  const P = t => t.x(1), Q = t => t.x(2), R = t => t.x(3);
  const R0 = (t, v) => t.setX(0, v);
  set(4, 'GetVersion', t => R0(t, 0x10006));
  set(5, 'DefineClass', t => { throwIn(t, 'java/lang/UnsupportedOperationException', 'DefineClass'); R0(t, 0); });
  set(6, 'FindClass', t => {
    const n = m.cstr(P(t)), d = n[0] === '[' || n[n.length - 1] === ';' ? n : 'L' + n + ';';
    R0(t, guard(t, () => { const c = vm.tryClass(d); if (!c) vm.throwNew('java/lang/NoClassDefFoundError', n); return local(t, vm.mirror(c)); }));
  });
  // a reflected Method or Constructor keeps its JMethod in the field 'method'
  set(7, 'FromReflectedMethod', t => { const o = deref(t, P(t)), h = vm.get(o, 'method'); R0(t, h ? mid(h) : 0); });
  set(10, 'GetSuperclass', t => { const c = cls(t, P(t)); R0(t, c.sup && !c.isIface() ? local(t, vm.mirror(c.sup)) : 0); });
  set(11, 'IsAssignableFrom', t => R0(t, vm.inst(cls(t, P(t)), cls(t, Q(t))) ? 1 : 0));
  set(13, 'Throw', t => { state(t).exception = deref(t, P(t)); R0(t, 0); });
  set(14, 'ThrowNew', function* (t) {
    const c = cls(t, P(t)), msg = Q(t) ? m.cstr(Q(t)) : 0; vm.init(c); const meth = c.methods.get('<init>(Ljava/lang/String;)V') || c.methods.get('<init>()V');
    const o = vm.alloc(c); yield* invoke(t, meth, o, meth.proto.params.length ? [msg] : [], 1); state(t).exception ||= o; R0(t, 0);
  });
  set(15, 'ExceptionOccurred', t => R0(t, state(t).exception ? local(t, state(t).exception) : 0));
  set(16, 'ExceptionDescribe', t => { const e = state(t).exception; if (e) vm.log('JNI', vm.describe(e)); });
  set(17, 'ExceptionClear', t => { state(t).exception = null; });
  set(18, 'FatalError', t => { throw new NativeError('JNI FatalError: ' + m.cstr(P(t))); });
  set(19, 'PushLocalFrame', t => { const s = state(t); s.marks.push([s.locals.length, s.frame]); s.frame = s.locals.length; R0(t, 0); });
  set(20, 'PopLocalFrame', t => { const s = state(t), keep = deref(t, P(t)), [len, frame] = s.marks.pop() || [s.frame, s.frame]; s.locals.length = len; s.frame = frame; R0(t, local(t, keep)); });
  set(21, 'NewGlobalRef', t => R0(t, global(deref(t, P(t)))));
  const dropGlobal = t => { const h = P(t); if (h >>> 28 === 5) { const i = h & 0xfffffff; if (globals[i] !== undefined) { globals[i] = undefined; freeGlobals.push(i); } } };
  set(22, 'DeleteGlobalRef', dropGlobal);
  set(23, 'DeleteLocalRef', t => { const h = P(t); if (h >>> 28 === 4) { const s = state(t), l = s.locals; l[h & 0xfffffff] = undefined; while (l.length > s.frame && l[l.length - 1] === undefined) l.pop(); } });
  set(24, 'IsSameObject', t => R0(t, deref(t, P(t)) === deref(t, Q(t)) ? 1 : 0));
  set(25, 'NewLocalRef', t => R0(t, local(t, deref(t, P(t)))));
  set(26, 'EnsureLocalCapacity', t => R0(t, 0));
  set(27, 'AllocObject', t => R0(t, guard(t, () => { const c = cls(t, P(t)); vm.init(c); return local(t, vm.alloc(c)); })));
  const method = i => methods[i] || (() => { throw new NativeError('JNI: invalid jmethodID'); })();
  // the argument source of the three calling forms: variadic, va_list, jvalue array
  const source = (t, form, fixed) => form === 0 ? { t, args: Args.call(t, fixed) } : form === 1 ? { t, args: Args.list(t, t.x(fixed)) } : { t, array: t.x(fixed) };
  ['', 'V', 'A'].forEach((suffix, form) => {
    set(28 + form, 'NewObject' + suffix, function* (t) { const c = cls(t, P(t)), meth = method(Q(t)); R0(t, yield* newObject(t, c, meth, readArgs(meth.proto.params, source(t, form, 3)))); });
    TYPES.forEach((type, k) => {
      set(34 + k * 3 + form, `Call${type}Method${suffix}`, function* (t) { const obj = deref(t, P(t)), meth = method(Q(t)); const r = yield* invoke(t, meth, obj, readArgs(meth.proto.params, source(t, form, 3)), 0); ret(t, type, r); });
      set(64 + k * 3 + form, `CallNonvirtual${type}Method${suffix}`, function* (t) { const obj = deref(t, P(t)), meth = method(R(t)); const r = yield* invoke(t, meth, obj, readArgs(meth.proto.params, source(t, form, 4)), 1); ret(t, type, r); });
      set(114 + k * 3 + form, `CallStatic${type}Method${suffix}`, function* (t) { const meth = method(Q(t)); const r = yield* invoke(t, meth, 0, readArgs(meth.proto.params, source(t, form, 3)), 2); ret(t, type, r); });
    });
  });
  set(31, 'GetObjectClass', t => R0(t, local(t, vm.mirror(classOf(deref(t, P(t)))))));
  set(32, 'IsInstanceOf', t => { const o = deref(t, P(t)); R0(t, o === 0 || vm.inst(classOf(o), cls(t, Q(t))) ? 1 : 0); });
  const mid = meth => { let i = methodIds.get(meth); if (!i) { methodIds.set(meth, i = methods.length); methods.push(meth); } return i; };
  const getMethod = stat => t => R0(t, guard(t, () => {
    const c = cls(t, P(t)), name = m.cstr(Q(t)), sig = m.cstr(R(t)); vm.init(c);
    const meth = name === '<init>' ? c.methods.get(name + sig) : vm.findMethod(c, name + sig);
    if (!meth || meth.isStatic !== stat) vm.throwNew('java/lang/NoSuchMethodError', `no ${stat ? 'static' : 'non-static'} method "${c.dot}.${name}${sig}"`);
    return mid(meth);
  }));
  set(33, 'GetMethodID', getMethod(false)); set(113, 'GetStaticMethodID', getMethod(true));
  const getField = stat => t => R0(t, guard(t, () => {
    const c = cls(t, P(t)), name = m.cstr(Q(t)), sig = m.cstr(R(t)); vm.init(c);
    const f = vm.findField(c, name + ':' + sig); if (!f || !!(f.flags & 8) !== stat) vm.throwNew('java/lang/NoSuchFieldError', `no "${sig}" field "${name}" in class "${c.dot}"`);
    let i = fieldIds.get(f); if (!i) { fieldIds.set(f, i = fields.length); fields.push(f); } return i;
  }));
  set(94, 'GetFieldID', getField(false)); set(144, 'GetStaticFieldID', getField(true));
  const field = i => fields[i] || (() => { throw new NativeError('JNI: invalid jfieldID'); })();
  const target = (t, f, stat) => { if (stat) { vm.init(f.cls); return f.cls.sf; } const o = deref(t, P(t)); if (!o) throw new NativeError(`JNI: field ${f.name} of a null object`); return o.f; };
  // (env, obj, fieldID, value): 64 bit values are the 4th argument register on arm64, an aligned word pair on ARM
  const fromGuest = (t, type) => type === 'L' ? deref(t, R(t)) : type === 'J' ? m.is64 ? t.x64(3) : t.ll(4) : type === 'F' ? m.is64 ? f2i(t.s(0)) : t.xi(3) : type === 'D' ? m.is64 ? t.d(0) : t.dw(4) : type === 'Z' ? t.x(3) & 1 : type === 'B' ? t.xi(3) << 24 >> 24 : type === 'C' ? t.x(3) & 0xffff : type === 'S' ? t.xi(3) << 16 >> 16 : t.xi(3);
  TYPES.slice(0, 9).forEach((type, k) => {
    for (const [stat, g, s] of [[false, 95, 104], [true, 145, 154]]) {
      set(g + k, `Get${stat ? 'Static' : ''}${type}Field`, t => { const f = field(Q(t)); ret(t, type, target(t, f, stat)[f.i]); });
      set(s + k, `Set${stat ? 'Static' : ''}${type}Field`, t => { const f = field(Q(t)); target(t, f, stat)[f.i] = fromGuest(t, type); });
    }
  });

  // ---- strings ----
  const chars = (t, h) => { const s = deref(t, h); if (typeof s !== 'string') throw new NativeError('JNI: jstring expected'); return s; };
  const utf16 = s => { const p = m.malloc(s.length * 2 + 2); for (let i = 0; i <= s.length; i++) m.u16[(p >> 1) + i] = s.charCodeAt(i) || 0; return p; };
  set(163, 'NewString', t => { let s = ''; const p = P(t) >> 1, n = t.xi(2); for (let i = 0; i < n; i++) s += String.fromCharCode(m.u16[p + i]); R0(t, local(t, s)); });
  set(164, 'GetStringLength', t => R0(t, chars(t, P(t)).length));
  set(167, 'NewStringUTF', t => { const p = P(t); R0(t, p ? local(t, fromMutf8(m.u8, p, p + m.strlen(p))) : 0); });
  set(168, 'GetStringUTFLength', t => R0(t, mutf8(chars(t, P(t))).length));
  set(169, 'GetStringUTFChars', t => { const b = mutf8(chars(t, P(t))), p = m.malloc(b.length + 1); m.u8.set(b, p); m.u8[p + b.length] = 0; if (Q(t)) m.u8[Q(t)] = 1; R0(t, p); });
  const release = t => m.free(Q(t));
  set(170, 'ReleaseStringUTFChars', release);
  for (const [g, r] of [[165, 166], [224, 225]]) { set(g, 'GetStringChars', t => { const p = utf16(chars(t, P(t))); if (Q(t)) m.u8[Q(t)] = 1; R0(t, p); }); set(r, 'ReleaseStringChars', release); }
  const region = (t, len, start, n) => { if (start < 0 || n < 0 || start + n > len) { throwIn(t, 'java/lang/StringIndexOutOfBoundsException', `length=${len}; regionStart=${start}; regionLength=${n}`); return false; } return true; };
  set(220, 'GetStringRegion', t => { const s = chars(t, P(t)), a = t.xi(2), n = t.xi(3), p = t.x(4) >> 1; if (region(t, s.length, a, n)) for (let i = 0; i < n; i++) m.u16[p + i] = s.charCodeAt(a + i); });
  set(221, 'GetStringUTFRegion', t => { const s = chars(t, P(t)), a = t.xi(2), n = t.xi(3), p = t.x(4); if (region(t, s.length, a, n)) { const b = mutf8(s.substr(a, n)); m.u8.set(b, p); m.u8[p + b.length] = 0; } });

  // ---- arrays ----
  const arr = (t, h) => { const a = deref(t, h); if (!(a instanceof JArr)) throw new NativeError('JNI: array expected'); return a; };
  set(171, 'GetArrayLength', t => R0(t, arr(t, P(t)).d.length));
  set(172, 'NewObjectArray', t => R0(t, guard(t, () => { const n = t.xi(1), c = cls(t, Q(t)), init = deref(t, R(t)); const a = vm.newArr(vm.cls('[' + c.name), n); if (init) a.d.fill(init); return local(t, a); })));
  const bounds = (t, a, i) => { if (i < 0 || i >= a.d.length) { throwIn(t, 'java/lang/ArrayIndexOutOfBoundsException', `length=${a.d.length}; index=${i}`); return false; } return true; };
  set(173, 'GetObjectArrayElement', t => { const a = arr(t, P(t)), i = t.xi(2); R0(t, bounds(t, a, i) ? local(t, a.d[i]) : 0); });
  set(174, 'SetObjectArrayElement', t => { const a = arr(t, P(t)), i = t.xi(2), v = deref(t, R(t)); if (!bounds(t, a, i)) return; if (v !== 0 && !vm.inst(classOf(v), a.cls.elem)) return throwIn(t, 'java/lang/ArrayStoreException', classOf(v).dot); a.d[i] = v; });
  PRIMS.forEach((type, k) => {
    set(175 + k, `New${type}Array`, t => R0(t, guard(t, () => local(t, vm.newArr(vm.cls('[' + type), t.xi(1))))));
    set(183 + k, `Get${type}ArrayElements`, t => { const a = arr(t, P(t)); if (Q(t)) m.u8[Q(t)] = 0; R0(t, pin(a)); });
    set(191 + k, `Release${type}ArrayElements`, () => { });
    const copy = (t, store) => { const a = arr(t, P(t)), start = t.xi(2), n = t.xi(3), buf = t.x(4), size = SIZE[type]; if (start < 0 || n < 0 || start + n > a.d.length) return throwIn(t, 'java/lang/ArrayIndexOutOfBoundsException', `${type} array of length ${a.d.length}, region ${start}+${n}`); const bytes = new Uint8Array(a.d.buffer, a.d.byteOffset + start * size, n * size); if (store) bytes.set(m.u8.subarray(buf, buf + n * size)); else m.u8.set(bytes, buf); };
    set(199 + k, `Get${type}ArrayRegion`, t => copy(t, false)); set(207 + k, `Set${type}ArrayRegion`, t => copy(t, true));
  });
  set(222, 'GetPrimitiveArrayCritical', t => { const a = arr(t, P(t)); if (Q(t)) m.u8[Q(t)] = 0; R0(t, pin(a)); });
  set(223, 'ReleasePrimitiveArrayCritical', () => { });

  set(215, 'RegisterNatives', t => R0(t, guard(t, () => {
    const c = cls(t, P(t)), list = Q(t), n = t.xi(3);
    for (let i = 0; i < n; i++) {
      const at = list + i * 3 * m.psize, name = m.cstr(m.getPtr(at)), sig = m.cstr(m.getPtr(at + m.psize)).replace(/^!/, ''), fnp = m.getPtr(at + 2 * m.psize);
      const meth = c.methods.get(name + sig); if (!meth || !(meth.flags & 0x100)) { vm.throwNew('java/lang/NoSuchMethodError', `no native method "${c.dot}.${name}${sig}"`); }
      rt.bind(meth, fnp);
    }
    return 0;
  }) === 0 && !state(t).exception ? 0 : -1));
  set(216, 'UnregisterNatives', t => R0(t, 0));
  set(217, 'MonitorEnter', function* (t) { const o = deref(t, P(t)); if (!vm.monTry(o)) yield* vm.monWait(o); R0(t, 0); });
  set(218, 'MonitorExit', t => { vm.monExit(deref(t, P(t))); R0(t, 0); });
  set(226, 'NewWeakGlobalRef', t => R0(t, global(deref(t, P(t))))); set(227, 'DeleteWeakGlobalRef', dropGlobal);
  set(228, 'ExceptionCheck', t => R0(t, state(t).exception ? 1 : 0));
  set(229, 'NewDirectByteBuffer', t => R0(t, guard(t, () => { const p = P(t), n = Number(m.is64 ? t.x64(2) : t.ll(2)); const a = new JArr(vm.cls('[B'), new Int8Array(m.memory.buffer, p, n)); return local(t, vm.scall('java/nio/ByteBuffer', 'wrap([B)Ljava/nio/ByteBuffer;', a)); })));
  set(230, 'GetDirectBufferAddress', t => R0(t, guard(t, () => { const o = deref(t, P(t)); return o ? address(o) : 0; })));
  set(231, 'GetDirectBufferCapacity', t => t.setX(0, BigInt(guard(t, () => vm.get(deref(t, P(t)), 'capacity')))));
  set(232, 'GetObjectRefType', t => R0(t, ({ 4: 1, 5: 2 })[P(t) >>> 28] || 0));

  // ---- the tables ----
  const PS = m.psize, envTable = m.calloc(233 * PS), env = m.calloc(8);
  for (let i = 4; i < 233; i++) m.setPtr(envTable + i * PS, table[i] || m.host('JNIEnv#' + i, () => { throw new NativeError(`JNI function ${i} is not implemented`); }));
  m.setPtr(env, envTable);
  const vmTable = m.calloc(64), javaVm = m.calloc(8);
  set(0, 'GetJavaVM', () => { }); // placeholder slot, not part of the env table
  set(219, 'GetJavaVM', t => { m.setPtr(P(t), javaVm); R0(t, 0); }); m.setPtr(envTable + 219 * PS, table[219]);
  const attach = t => { m.setPtr(P(t), env); R0(t, 0); };
  for (const [i, fn] of [[3, t => R0(t, 0)], [4, attach], [5, t => R0(t, 0)], [6, attach], [7, attach]]) m.setPtr(vmTable + i * PS, m.host('JavaVM#' + i, fn));
  m.setPtr(javaVm, vmTable);

  // ---- Java calling a native method ----
  const toArgs = (t, meth, values) => {
    let i = 0; const out = [env, local(t, meth.isStatic ? vm.mirror(meth.cls) : values[i++])];
    for (const p of meth.proto.params) { const v = values[i++], c = p[0]; out.push(c === 'L' || c === '[' ? local(t, v) : c === 'J' ? BigInt(v) : c === 'F' ? { s: i2f(v) } : c === 'D' ? { d: D(v) } : v | 0); }
    return out;
  };
  function* callNative(t, meth, fnp, values, gen) {
    const s = state(t), saved = [s.frame, s.gen, s.marks.length], n = s.locals.length; s.frame = n; s.gen = gen;
    try {
      const r = yield* t.call(fnp, toArgs(t, meth, values));
      const ex = s.exception; if (ex) { s.exception = null; throw ex; }
      const c = meth.proto.ret[0];
      return c === 'V' ? undefined : c === 'L' || c === '[' ? deref(t, r.u) : c === 'J' ? r.x : c === 'F' ? f2i(r.s) : c === 'D' ? r.d : c === 'Z' ? r.u & 255 ? 1 : 0 : c === 'B' ? r.w << 24 >> 24 : c === 'C' ? r.u & 0xffff : c === 'S' ? r.w << 16 >> 16 : r.w;
    } finally { s.locals.length = n; [s.frame, s.gen] = saved; s.marks.length = saved[2]; }
  }
  return { env, javaVm, callNative };
}
