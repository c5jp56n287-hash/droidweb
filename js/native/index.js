// System.loadLibrary and native methods: the native process of the running app (arm64-v8a or armeabi(-v7a), abi.js).
// Nothing here is set up until an app loads its first library or calls a native method of its own.
import { Machine, Thread, NativeError } from './machine.js';
import { installLibc } from './libc.js';
import { installSignals } from './signals.js';
import { installLibcMore } from './libc-more.js';
import { installJni } from './jni.js';
import { installAudio } from './audio.js';
import { installActivity, installActivityNatives } from './activity.js';
import { installGles } from './gles.js';
import { installEngine } from './engine.js';
import { installWindow } from './window.js';

import { ABIS, libAbis, libDir } from './abi.js';
const SYSTEM = new Set(['c', 'm', 'dl', 'log', 'z', 'stdc++', 'android', 'jnigraphics', 'EGL', 'GLESv1_CM', 'GLESv2', 'GLESv3', 'OpenSLES', 'aaudio', 'OpenMAXAL', 'mediandk', 'camera2ndk', 'nativewindow', 'sync', 'vulkan', 'neuralnetworks', 'binder_ndk']);
const stem = name => /^(?:.*\/)?(?:lib)?([^/]*?)(?:\.so)?$/.exec(name)[1];
const mangle = s => s.replace(/_|;|\[|[^A-Za-z0-9/]/g, c => c === '_' ? '_1' : c === ';' ? '_2' : c === '[' ? '_3' : '_0' + c.charCodeAt(0).toString(16).padStart(4, '0')).replace(/\//g, '_');

export function installNative(vm) {
  let rt = null;
  const link = msg => vm.throwNew('java/lang/UnsatisfiedLinkError', msg);
  const runtime = () => rt && rt.abi === abiOf() ? rt : rt = create(vm);
  const abiOf = () => vm.abi || 'arm64-v8a';
  installActivityNatives(vm, runtime);

  vm.loadNative = (name, isPath) => {
    const file = isPath ? name : `lib${name}.so`, short = stem(file);
    if (SYSTEM.has(short) && (!isPath || name.startsWith('/system/'))) return 0;
    const found = (rt && rt.find(file)) || vm.appZip?.has(`lib/${abiOf()}/${file.replace(/^.*\//, '')}`) || isPath && vm.fs.data(name);
    if (!found) {
      const have = libAbis(vm.appZip);
      link(have.length && !have.some(a => ABIS.includes(a)) ? `dlopen failed: "${file}" gibt es in dieser App nur für ${have.join(', ')}; dieses Gerät führt nur ARM-Code aus (${ABIS.join(', ')})` : `dlopen failed: library "${file}" not found`);
    }
    const r = runtime();
    try { vm.runBlocking(r.drive(r.loadLibrary(file))); }
    catch (e) { if (e instanceof NativeError) { vm.log('native', e.message); link(e.message); } throw e; }
    return 0;
  };
  // First call of a native method that has no JavaScript implementation: find the Java_* symbol.
  vm.jniLink = meth => {
    const cls = meth.cls.name.slice(1, -1), short = `Java_${mangle(cls)}_${mangle(meth.name)}`, long = `${short}__${mangle(meth.sig.slice(meth.name.length + 1, meth.sig.indexOf(')')))}`;
    const addr = rt && (rt.symbol(long) || rt.symbol(short));
    if (!addr) link(`No implementation found for ${meth.cls.dot}.${meth.sig} (tried ${short} and ${long})`);
    rt.bind(meth, addr);
  };
}

function create(vm) {
  const abi = vm.abi || 'arm64-v8a', machine = new Machine(0, abi);
  const rt = { vm, abi, machine, funcs: new Map(), data: new Map(), cwd: '/', loaded: new Map(), threads: new Map(), missing: new Set() };
  machine.onSlice = null;
  installLibc(rt); installLibcMore(rt); installSignals(rt); const jni = installJni(rt); installGles(rt); installWindow(rt); installAudio(rt); installActivity(rt, jni); installEngine(rt);
  // guest thread of the current green thread
  rt.thread = () => { const key = vm.cur || rt; let t = rt.threads.get(key); if (!t) { t = new Thread(machine, 1 << 20); rt.threads.set(key, t); } return t; };
  rt.spawn = (th, gen, name) => { const v = vm.spawn(gen, null, name); rt.threads.set(v, th); v.onDone = () => rt.threads.delete(v); };
  // On the main thread the time slices of long running code let the other threads continue.
  rt.drive = function* (gen) {
    const main = !vm.cur?.gen;
    for (let r = gen.next(); ;) {
      if (r.done) return r.value;
      if (r.value === 'slice' && main) { vm.runThreads(2); r = gen.next(); continue; }
      let sent, thrown = false; try { sent = yield r.value; } catch (e) { thrown = true; sent = e; }
      r = thrown ? gen.throw(sent) : gen.next(sent);
    }
  };
  rt.symbol = (name, lib) => {
    if (lib) { const seen = [lib]; for (let i = 0; i < seen.length; i++) { const a = seen[i].exports.get(name); if (a !== undefined) return a; for (const n of seen[i].needed) { const d = rt.find(n); if (d && !seen.includes(d)) seen.push(d); } } }
    for (const l of machine.libs) { const a = l.exports.get(name); if (a !== undefined) return a; }
    const d = rt.data.get(name); if (d !== undefined) return d; const f = rt.funcs.get(name); return f ? machine.import(name, f) : 0;
  };
  rt.find = name => rt.loaded.get(name.replace(/^.*\//, ''));
  rt.handle = h => h >= 0x100 && h < 0x100 + machine.libs.length ? machine.libs[h - 0x100] : null;
  const resolve = (name, sym, lib) => {
    const a = rt.symbol(name); if (a || sym.bind === 2) return a;
    rt.missing.add(name);
    if (sym.type === 1) { vm.log('native', `data symbol "${name}" needed by ${lib.name} is missing`); const p = machine.calloc(1024); rt.data.set(name, p); return p; }
    return machine.import(name, () => { throw new NativeError(`native function "${name}" is not implemented (needed by ${lib.name})`); });
  };
  const bytes = file => {
    const base = file.replace(/^.*\//, ''), packed = vm.appZip?.get(`lib/${abi}/${base}`);
    return packed || (file[0] === '/' && vm.fs.data(file)) || null;
  };
  // Maps a library and everything it needs; returns the new ones, dependencies first.
  const map = (file, added, wantedBy) => {
    const base = file.replace(/^.*\//, ''); let lib = rt.loaded.get(base); if (lib) return lib;
    const u8 = bytes(file);
    if (!u8) { if (SYSTEM.has(stem(base))) return null; throw new NativeError(`dlopen failed: library "${base}" not found${wantedBy ? ` (needed by ${wantedBy})` : ''}`); }
    lib = machine.load(u8, base); lib.path = `/data/app/${vm.appPackage || 'app'}/lib/${libDir(abi)}/${base}`; rt.loaded.set(base, lib); if (lib.soname !== base) rt.loaded.set(lib.soname, lib);
    for (const n of lib.needed) map(n, added, base);
    added.push(lib); return lib;
  };
  rt.dlopen = function* (name) {
    if (SYSTEM.has(stem(name)) && !bytes(name)) return 0x7fffffff;
    const added = [], lib = map(name, added);
    // as Bionic: the loaded library and what it needs (breadth first) come before libraries loaded earlier, so that
    // each keeps its own statically linked unwinder and C++ runtime
    const group = lib ? [lib] : [];
    for (let i = 0; i < group.length; i++) for (const n of group[i].needed) { const d = rt.find(n); if (d && !group.includes(d)) group.push(d); }
    const local = (name, sym, from) => { for (const g of group) { const a = g.exports.get(name); if (a !== undefined) return a; } return resolve(name, sym, from); };
    for (const l of added) machine.relocate(l, local);
    if (rt.missing.size) { vm.log('native', `missing imports (they fail only when called): ${[...rt.missing].join(', ')}`); rt.missing.clear(); }
    const t = rt.thread();
    for (const l of added) { if (l.init) yield* t.call(l.init, []); for (const at of l.initArray) { const fn = machine.getPtr(at); if (fn && fn !== 0xffffffff) yield* t.call(fn, []); } }
    return 0x100 + machine.libs.indexOf(lib);
  };
  const onLoad = new Set();
  rt.loadLibrary = function* (file) {
    const t0 = performance.now(), h = yield* rt.dlopen(file), lib = rt.handle(h);
    if (!lib || onLoad.has(lib)) return; onLoad.add(lib);
    const fn = lib.exports.get('JNI_OnLoad');
    if (fn) {
      const t = rt.thread(), s = t.jni ||= { locals: [], frame: 0, marks: [], exception: null, gen: false }, n = s.locals.length, saved = s.gen; s.gen = !!vm.cur?.gen;
      try { const r = yield* t.call(fn, [jni.javaVm, 0]); const ex = s.exception; if (ex) { s.exception = null; throw ex; } if (r.w < 0x10001 || r.w > 0x10006) throw new NativeError(`JNI_ERR returned from JNI_OnLoad in "${lib.name}"`); }
      finally { s.locals.length = n; s.gen = saved; }
    }
    vm.log('native', `${lib.name} geladen (${(lib.size / 1024).toFixed(0)} KB, ${(performance.now() - t0).toFixed(0)} ms)`);
  };
  rt.bind = (meth, fnp) => {
    meth.native = true; meth.nb = false;
    const fatal = e => { if (e instanceof NativeError) { vm.log('native', e.message); throw new Error('Absturz im nativen Code: ' + e.message); } throw e; };
    meth.fn = (...values) => { try { return vm.runBlocking(rt.drive(jni.callNative(rt.thread(), meth, fnp, values, false))); } catch (e) { return fatal(e); } };
    meth.gn = function* (...values) { try { return yield* jni.callNative(rt.thread(), meth, fnp, values, true); } catch (e) { return fatal(e); } };
  };
  vm.native = rt;
  return rt;
}
