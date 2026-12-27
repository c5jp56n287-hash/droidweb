// android.app.NativeActivity and the NDK libraries around it: libandroid (looper, input, configuration,
// sensors), libjnigraphics, and pipes / eventfd / poll for the threads that feed a looper.
import { NativeError } from './machine.js';
import { bindHost } from './bind.js';

const FD_BASE = 0x10000; // descriptors of pipes and eventfds, apart from the files of libc
const WAKE = -1, CALLBACK = -2, TIMEOUT = -3, ERROR = -4;

export function installActivity(rt, jni) {
  const vm = rt.vm, m = rt.machine;
  const PS = m.psize, getPtr = a => m.getPtr(a), setPtr = (a, v) => m.setPtr(a, v);
  const set32 = (a, v) => { if (a) m.i32[a >>> 2] = v; };
  const def = (name, sig, fn) => rt.funcs.set(name, bindHost(vm, m, sig, fn));
  const strings = new Map(), cstring = s => strings.get(s) || strings.set(s, m.str(s)).get(s);
  // blocks the current green thread until cond() or the time (ms on vm.now)
  function* block(cond, until) { const t = vm.cur; t.until = until; t.cond = cond; yield 'block'; t.until = Infinity; }

  // ================= pipes, eventfd, poll =================
  const fds = new Map(); let nextFd = FD_BASE;
  const newFd = f => { fds.set(nextFd, f); return nextFd++; };
  const readyBits = fd => { // ALooper bits: 1 input, 2 output, 8 hangup, 16 invalid
    const f = fds.get(fd); if (!f) return fd >= FD_BASE || rt.fds && !rt.fds.has(fd) ? 16 : 3;
    if (f.counter !== undefined) return (f.counter > 0n ? 1 : 0) | 2;
    const p = f.pipe; return f.end === 0 ? (p.data.length ? 1 : 0) | (p.writers ? 0 : 8) : 2 | (p.readers ? 0 : 8);
  };
  const pipe = (out, flags) => {
    const p = { data: [], readers: 1, writers: 1 }, nonblock = !!(flags & 0x800);
    set32(out, newFd({ pipe: p, end: 0, nonblock })); set32(out + 4, newFd({ pipe: p, end: 1, nonblock })); return 0;
  };
  def('pipe', 'i(p)', out => pipe(out, 0)); def('pipe2', 'i(pi)', pipe);
  def('eventfd', 'i(ii)', (value, flags) => newFd({ counter: BigInt(value >>> 0), nonblock: !!(flags & 0x800), semaphore: !!(flags & 1) }));
  const errno = (t, e) => { const x0 = t.x(0); rt.funcs.get('__errno')(t); m.i32[t.x(0) >>> 2] = e; t.setX(0, x0); return -1; };
  function* readOwn(f, buf, n, t) {
    if (f.counter !== undefined) {
      if (f.counter === 0n) { if (f.nonblock) return errno(t, 11); while (f.counter === 0n) yield* block(() => f.counter > 0n, Infinity); }
      const v = f.semaphore ? 1n : f.counter; f.counter -= v; m.dv.setBigUint64(buf, v, true); return 8;
    }
    const p = f.pipe;
    if (!p.data.length) { if (!p.writers) return 0; if (f.nonblock) return errno(t, 11); while (!p.data.length && p.writers) yield* block(() => p.data.length > 0 || !p.writers, Infinity); }
    const k = Math.min(n, p.data.length); m.u8.set(p.data.splice(0, k), buf); return k;
  }
  const writeOwn = (f, buf, n, t) => {
    if (f.counter !== undefined) f.counter += m.dv.getBigUint64(buf, true);
    else { if (!f.pipe.readers) return errno(t, 32); for (let i = 0; i < n; i++) f.pipe.data.push(m.u8[buf + i]); }
    vm.kick(); return n;
  };
  const wrap = (name, fn) => {
    const orig = rt.funcs.get(name);
    rt.funcs.set(name, t => { const fd = t.x(0) | 0; if (fd >= FD_BASE && fds.has(fd)) return fn(fds.get(fd), fd, t); if (orig) return orig(t); t.setX(0, -1); });
  };
  wrap('read', (f, fd, t) => (function* () { t.setX(0, yield* readOwn(f, t.x(1), t.x(2), t)); })());
  wrap('write', (f, fd, t) => { t.setX(0, writeOwn(f, t.x(1), t.x(2), t)); });
  wrap('__read_chk', (f, fd, t) => (function* () { t.setX(0, yield* readOwn(f, t.x(1), t.x(2), t)); })());
  wrap('close', (f, fd, t) => { fds.delete(fd); if (f.pipe) f.end === 0 ? f.pipe.readers-- : f.pipe.writers--; vm.kick(); t.setX(0, 0); });
  wrap('fcntl', (f, fd, t) => { const cmd = t.x(1), arg = t.x(2); if (cmd === 4) f.nonblock = !!(arg & 0x800); t.setX(0, cmd === 3 ? (f.nonblock ? 0x800 : 0) | 2 : 0); });
  def('poll', 'i(ppi)', function* (list, n, timeout) {
    const check = () => {
      let c = 0; for (let i = 0; i < n; i++) {
        const at = list + i * 8, fd = m.i32[at >>> 2], want = m.u16[(at + 4) >>> 1];
        const b = fd < 0 ? 0 : readyBits(fd), r = (b & 1 ? want & 1 : 0) | (b & 2 ? want & 4 : 0) | (b & 8 ? 0x10 : 0) | (b & 16 ? 0x20 : 0); m.u16[(at + 6) >>> 1] = r; if (r) c++;
      }
      return c;
    };
    let c = check(); if (c || !timeout) return c; const until = timeout < 0 ? Infinity : vm.now() + timeout;
    do { yield* block(() => check() > 0, until); c = check(); } while (!c && vm.now() < until); return c;
  });

  // ================= ALooper =================
  const loopers = new Map(), byThread = new WeakMap(), mainKey = {};
  const threadKey = () => vm.cur && vm.cur !== vm.main ? vm.cur : mainKey;
  const newLooper = () => { const h = m.malloc(16); const l = { h, sources: new Map(), woken: false, main: false }; loopers.set(h, l); return l; };
  const looper = prepare => { const k = threadKey(); let l = byThread.get(k); if (!l && prepare) { byThread.set(k, l = newLooper()); l.main = k === mainKey; } return l; };
  const addSource = (l, key, s) => { l.sources.set(key, s); vm.kick(); if (l.main && s.callback) pumpMain(l); };
  const bits = s => s.ready ? s.ready() : readyBits(s.fd) & (s.events | 4 | 8 | 16);
  const anyReady = l => { if (l.woken) return true; for (const s of l.sources.values()) if (bits(s)) return true; return false; };
  // one pass over the sources: returns a result or null
  function* pollPass(l, outFd, outEvents, outData, t) {
    let called = false;
    for (const [key, s] of [...l.sources]) {
      if (!s.callback || l.sources.get(key) !== s) continue; const b = bits(s); if (!b) continue;
      called = true; const r = yield* t.call(s.callback, [s.fd, b, s.data]); if (!r.w && l.sources.get(key) === s) l.sources.delete(key);
    }
    if (called) return CALLBACK;
    for (const [key, s] of l.sources) {
      if (s.callback) continue; const b = bits(s); if (!b) continue;
      set32(outFd, s.fd); set32(outEvents, b); if (outData) setPtr(outData, s.data);
      l.sources.delete(key); l.sources.set(key, s); return s.ident; // to the end: the others get their turn
    }
    if (l.woken) { l.woken = false; return WAKE; }
    return null;
  }
  const poll = all => function* (timeout, outFd, outEvents, outData, t) {
    const l = looper(false); if (!l) return ERROR; const until = timeout < 0 ? Infinity : vm.now() + timeout;
    for (;;) {
      const r = yield* pollPass(l, outFd, outEvents, outData, t);
      if (r !== null && !(all && r === CALLBACK)) return r;
      if (timeout >= 0 && vm.now() >= until) { if (outFd) set32(outFd, 0); if (outEvents) set32(outEvents, 0); if (outData) setPtr(outData, 0); return TIMEOUT; }
      if (r === null) yield* block(() => anyReady(l), until); else yield 'block';
    }
  };
  let pumping = 0;
  const pumpMain = l => {
    pumping ||= setInterval(() => {
      if (vm.dead || ![...l.sources.values()].some(s => s.callback)) { clearInterval(pumping); pumping = 0; return; }
      if (!anyReady(l)) return; vm.cur = vm.main; vm.guard(() => vm.runBlocking(rt.drive(pollPass(l, 0, 0, 0, rt.thread())))); vm.kick();
    }, 16);
  };
  def('ALooper_forThread', 'p()', () => looper(false)?.h || 0); def('ALooper_prepare', 'p(i)', () => looper(true).h);
  def('ALooper_acquire', 'v(p)', () => { }); def('ALooper_release', 'v(p)', () => { });
  def('ALooper_addFd', 'i(piiipp)', (h, fd, ident, events, callback, data) => { const l = loopers.get(h); if (!l || !callback && ident < 0) return -1; addSource(l, fd, { fd, ident: callback ? CALLBACK : ident, events, callback, data }); return 1; });
  def('ALooper_removeFd', 'i(pi)', (h, fd) => loopers.get(h)?.sources.delete(fd) ? 1 : 0);
  def('ALooper_wake', 'v(p)', h => { const l = loopers.get(h); if (l) { l.woken = true; vm.kick(); } });
  def('ALooper_pollOnce', 'i(ippp)', poll(false)); def('ALooper_pollAll', 'i(ippp)', poll(true));

  // ================= input =================
  const queues = new Map(), events = new Map();
  const freeEvent = p => { events.delete(p); m.free(p); };
  const queueReady = q => () => q.events.length ? 1 : 0;
  def('AInputQueue_attachLooper', 'v(ppipp)', (h, lh, ident, callback, data) => { const q = queues.get(h), l = loopers.get(lh); if (!q || !l) return; q.looper?.sources.delete(q); q.looper = l; addSource(l, q, { ready: queueReady(q), fd: -1, ident: callback ? CALLBACK : ident, events: 1, callback, data }); });
  def('AInputQueue_detachLooper', 'v(p)', h => { const q = queues.get(h); if (q?.looper) { q.looper.sources.delete(q); q.looper = null; } });
  def('AInputQueue_hasEvents', 'i(p)', h => queues.get(h)?.events.length ? 1 : 0);
  def('AInputQueue_getEvent', 'i(pp)', (h, out) => { const e = queues.get(h)?.events.shift(); if (!e) return -11; setPtr(out, e.ptr); return 0; });
  def('AInputQueue_preDispatchEvent', 'i(pp)', () => 0);
  def('AInputQueue_finishEvent', 'v(ppi)', (h, ptr, handled) => {
    const q = queues.get(h), e = events.get(ptr); if (!q || !e) return; freeEvent(ptr);
    q.done.push([e.seq, handled ? 1 : 0]); if (!q.timer) q.timer = setTimeout(() => flushDone(q), 0);
  });
  const flushDone = q => { q.timer = 0; for (const [seq, handled] of q.done.splice(0)) if (!vm.dead && q.java) { vm.cur = vm.main; vm.guard(() => vm.call(q.java(), 'finishInputEvent(JZ)V', seq, handled)); } vm.kick(); };
  rt.inputQueue = {
    create: java => { const h = m.malloc(16); queues.set(h, { h, java, events: [], done: [], looper: null, seq: 0 }); return h; },
    dispose: h => { const q = queues.get(h); if (!q) return; q.looper?.sources.delete(q); queues.delete(h); },
    send: (h, e) => { const q = queues.get(h); if (!q) return 0; e.seq = BigInt(++q.seq); e.ptr = m.malloc(16); events.set(e.ptr, e); q.events.push(e); vm.kick(); return e.seq; }
  };
  const E = p => { const e = events.get(p); if (!e) throw new NativeError('AInputEvent: invalid or finished event'); return e; };
  const field = (prefix, sig, table) => { for (const k in table) def(prefix + k, sig, table[k]); };
  field('AInputEvent_get', 'i(p)', { Type: p => E(p).type, DeviceId: p => E(p).device, Source: p => E(p).source });
  field('AKeyEvent_get', 'i(p)', { Action: p => E(p).action, Flags: p => E(p).flags, KeyCode: p => E(p).code, ScanCode: p => E(p).scan, MetaState: p => E(p).meta, RepeatCount: p => E(p).repeat });
  field('AKeyEvent_get', 'l(p)', { DownTime: p => E(p).down, EventTime: p => E(p).time });
  field('AMotionEvent_get', 'i(p)', { Action: p => E(p).action, Flags: p => E(p).flags, MetaState: p => E(p).meta, ButtonState: p => E(p).buttons, EdgeFlags: p => E(p).edge });
  field('AMotionEvent_get', 'l(p)', { DownTime: p => E(p).down, EventTime: p => E(p).time });
  field('AMotionEvent_get', 'f(p)', { XOffset: p => E(p).ox, YOffset: p => E(p).oy, XPrecision: p => E(p).xp, YPrecision: p => E(p).yp });
  def('AMotionEvent_getPointerCount', 'p(p)', p => E(p).ids.length);
  def('AMotionEvent_getPointerId', 'i(pp)', (p, i) => E(p).ids[i] ?? -1);
  def('AMotionEvent_getToolType', 'i(pp)', () => 1);
  // axis order of the pointer coordinates: x, y, pressure, size, touchMajor, touchMinor, toolMajor, toolMinor, orientation
  const sample = (e, i, h) => (h === undefined || h >= e.history.length ? e.coords : e.history[h].coords)[i] || [0, 0, 0, 0, 0, 0, 0, 0, 0];
  const names = ['X', 'Y', 'Pressure', 'Size', 'TouchMajor', 'TouchMinor', 'ToolMajor', 'ToolMinor', 'Orientation'];
  names.forEach((n, a) => {
    const off = e => a === 0 ? e.ox : a === 1 ? e.oy : 0;
    def('AMotionEvent_get' + n, 'f(pp)', (p, i) => { const e = E(p); return sample(e, i)[a] + off(e); });
    def('AMotionEvent_getHistorical' + n, 'f(ppp)', (p, i, h) => { const e = E(p); return sample(e, i, h)[a] + off(e); });
  });
  for (const [n, a] of [['RawX', 0], ['RawY', 1]]) {
    def('AMotionEvent_get' + n, 'f(pp)', (p, i) => sample(E(p), i)[a]);
    def('AMotionEvent_getHistorical' + n, 'f(ppp)', (p, i, h) => sample(E(p), i, h)[a]);
  }
  def('AMotionEvent_getAxisValue', 'f(pip)', (p, a, i) => { const e = E(p); return a > 8 ? 0 : sample(e, i)[a] + (a === 0 ? e.ox : a === 1 ? e.oy : 0); });
  def('AMotionEvent_getHistoricalAxisValue', 'f(pipp)', (p, a, i, h) => { const e = E(p); return a > 8 ? 0 : sample(e, i, h)[a] + (a === 0 ? e.ox : a === 1 ? e.oy : 0); });
  def('AMotionEvent_getHistorySize', 'p(p)', p => E(p).history.length);
  def('AMotionEvent_getHistoricalEventTime', 'l(pp)', (p, h) => E(p).history[h]?.time ?? E(p).time);

  // ================= AConfiguration =================
  const configs = new Map();
  const current = () => rt.configuration || { language: 'de', country: 'DE', orientation: 1, density: 320, screenSize: 2, screenLong: 2, sdk: 23, widthDp: 360, heightDp: 640, smallestDp: 360, night: 1 };
  def('AConfiguration_new', 'p()', () => { const h = m.malloc(16); configs.set(h, {}); return h; });
  def('AConfiguration_delete', 'v(p)', h => { if (configs.delete(h)) m.free(h); });
  def('AConfiguration_fromAssetManager', 'v(pp)', h => { configs.set(h, { ...current() }); });
  def('AConfiguration_copy', 'v(pp)', (d, s) => { configs.set(d, { ...configs.get(s) }); });
  def('AConfiguration_diff', 'i(pp)', () => 0);
  for (const [n, get] of [['Mcc', () => 0], ['Mnc', () => 0], ['Orientation', c => c.orientation], ['Touchscreen', () => 3], ['Density', c => c.density], ['Keyboard', () => 1], ['Navigation', () => 1], ['KeysHidden', () => 1], ['NavHidden', () => 1], ['SdkVersion', c => c.sdk], ['ScreenSize', c => c.screenSize], ['ScreenLong', c => c.screenLong], ['UiModeType', () => 1], ['UiModeNight', c => c.night], ['ScreenWidthDp', c => c.widthDp], ['ScreenHeightDp', c => c.heightDp], ['SmallestScreenWidthDp', c => c.smallestDp], ['LayoutDirection', () => 1]]) {
    def('AConfiguration_get' + n, 'i(p)', h => get({ ...current(), ...configs.get(h) }));
    def('AConfiguration_set' + n, 'v(pi)', () => { });
  }
  const two = (h, out, key) => { const s = ({ ...current(), ...configs.get(h) })[key] || ''; m.u8[out] = s.charCodeAt(0) || 0; m.u8[out + 1] = s.charCodeAt(1) || 0; };
  def('AConfiguration_getLanguage', 'v(pp)', (h, out) => two(h, out, 'language')); def('AConfiguration_getCountry', 'v(pp)', (h, out) => two(h, out, 'country'));

  // ================= sensors: an accelerometer of a phone lying still on a table =================
  let manager = 0, sensor = 0; const sensorQueues = new Map();
  const mgr = () => manager ||= m.malloc(16), acc = () => sensor ||= m.malloc(16);
  def('ASensorManager_getInstance', 'p()', mgr); def('ASensorManager_getInstanceForPackage', 'p(p)', mgr);
  def('ASensorManager_getDefaultSensor', 'p(pi)', (h, type) => type === 1 ? acc() : 0);
  def('ASensorManager_getDefaultSensorEx', 'p(pii)', (h, type) => type === 1 ? acc() : 0);
  let list = 0; def('ASensorManager_getSensorList', 'i(pp)', (h, out) => { if (!list) { list = m.malloc(8); setPtr(list, acc()); } if (out) setPtr(out, list); return 1; });
  def('ASensorManager_createEventQueue', 'p(ppipp)', (h, lh, ident, callback, data) => {
    const l = loopers.get(lh), q = { l, enabled: false, rate: 66667, last: 0, timer: 0 }, p = m.malloc(16); sensorQueues.set(p, q);
    if (l) addSource(l, q, { ready: () => q.enabled && performance.now() - q.last >= q.rate / 1000 ? 1 : 0, fd: -1, ident: callback ? CALLBACK : ident, events: 1, callback, data }); return p;
  });
  // a looper that waits without a time limit has to be woken when the next sample is due
  const tick = q => { clearInterval(q.timer); q.timer = 0; if (q.enabled) q.timer = setInterval(() => { if (vm.dead) return clearInterval(q.timer); vm.kick(); }, Math.max(16, q.rate / 1000)); };
  def('ASensorManager_destroyEventQueue', 'i(pp)', (h, p) => { const q = sensorQueues.get(p); if (q) { q.enabled = false; tick(q); q.l?.sources.delete(q); sensorQueues.delete(p); } return 0; });
  def('ASensorEventQueue_enableSensor', 'i(pp)', p => { const q = sensorQueues.get(p); if (!q) return -22; q.enabled = true; tick(q); return 0; });
  def('ASensorEventQueue_registerSensor', 'i(ppil)', (p, s, usec) => { const q = sensorQueues.get(p); if (!q) return -22; q.enabled = true; q.rate = Math.max(16000, usec || q.rate); tick(q); return 0; });
  def('ASensorEventQueue_disableSensor', 'i(pp)', p => { const q = sensorQueues.get(p); if (q) { q.enabled = false; tick(q); } return 0; });
  def('ASensorEventQueue_setEventRate', 'i(ppi)', (p, s, usec) => { const q = sensorQueues.get(p); if (q) { q.rate = Math.max(16000, usec); tick(q); } return 0; });
  def('ASensorEventQueue_hasEvents', 'i(p)', p => { const q = sensorQueues.get(p); return q?.enabled && performance.now() - q.last >= q.rate / 1000 ? 1 : 0; });
  def('ASensorEventQueue_getEvents', 'p(ppp)', (p, out, count) => {
    const q = sensorQueues.get(p); if (!q?.enabled || !count || performance.now() - q.last < q.rate / 1000) return 0; q.last = performance.now();
    m.u8.fill(0, out, out + 104); m.i32[out >>> 2] = 104; m.i32[(out >>> 2) + 1] = 0; m.i32[(out >>> 2) + 2] = 1; m.dv.setBigInt64(out + 16, BigInt(Math.round((performance.now() + 100000) * 1e6)), true); m.dv.setFloat32(out + 32, 9.81, true); m.u8[out + 36] = 3; return 1;
  });
  field('ASensor_get', 'p(p)', { Name: () => cstring('Beschleunigungssensor'), Vendor: () => cstring('DroidWeb'), StringType: () => cstring('android.sensor.accelerometer') });
  field('ASensor_get', 'i(p)', { Type: () => 1, MinDelay: () => 16000, FifoMaxEventCount: () => 0, FifoReservedEventCount: () => 0, ReportingMode: () => 0, Handle: () => 0 });
  def('ASensor_getResolution', 'f(p)', () => 0.001); def('ASensor_isWakeUpSensor', 'i(p)', () => 0);

  // ================= libjnigraphics =================
  const locked = new Map();
  const bitmap = (t, ref) => { const o = rt.refs.deref(t, ref); return o ? vm.get(o, 'mNativeBitmap') : null; };
  const formats = { 1: [8, 1], 3: [4, 2], 4: [7, 2], 5: [1, 4] }; // Bitmap config -> [ANDROID_BITMAP_FORMAT, bytes per pixel]
  def('AndroidBitmap_getInfo', 'i(ppp)', (env, ref, info, t) => {
    const b = bitmap(t, ref); if (!b) return -1; const [format, bpp] = formats[b.cfg] || formats[5];
    if (info) { const i = info >>> 2; m.u32[i] = b.w; m.u32[i + 1] = b.h; m.u32[i + 2] = b.w * bpp; m.u32[i + 3] = format; m.u32[i + 4] = 0; } return 0;
  });
  def('AndroidBitmap_lockPixels', 'i(ppp)', (env, ref, out, t) => {
    const b = bitmap(t, ref); if (!b) return -1; let l = locked.get(b); if (l) { l.n++; if (out) setPtr(out, l.p); return 0; }
    const [format, bpp] = formats[b.cfg] || formats[5], size = b.w * b.h * bpp, p = m.malloc(size || 1); if (!p) return -3;
    const d = b.x.getImageData(0, 0, b.w, b.h).data;
    if (format === 1) for (let i = 0; i < d.length; i += 4) { const a = d[i + 3]; m.u8[p + i] = d[i] * a / 255 + .5; m.u8[p + i + 1] = d[i + 1] * a / 255 + .5; m.u8[p + i + 2] = d[i + 2] * a / 255 + .5; m.u8[p + i + 3] = a; }
    else if (format === 4) for (let i = 0, k = p >>> 1; i < d.length; i += 4) m.u16[k++] = (d[i] >> 3) << 11 | (d[i + 1] >> 2) << 5 | d[i + 2] >> 3;
    else if (format === 7) for (let i = 0, k = p >>> 1; i < d.length; i += 4) m.u16[k++] = (d[i] >> 4) << 12 | (d[i + 1] >> 4) << 8 | (d[i + 2] >> 4) << 4 | d[i + 3] >> 4;
    else for (let i = 0; i < b.w * b.h; i++) m.u8[p + i] = d[i * 4 + 3];
    locked.set(b, { p, n: 1, format }); if (out) setPtr(out, p); return 0;
  });
  def('AndroidBitmap_unlockPixels', 'i(pp)', (env, ref, t) => {
    const b = bitmap(t, ref), l = b && locked.get(b); if (!l) return -1; if (--l.n) return 0; locked.delete(b);
    const img = b.x.createImageData(b.w, b.h), d = img.data, p = l.p, f = l.format;
    if (f === 1) for (let i = 0; i < d.length; i += 4) { const a = m.u8[p + i + 3], k = a ? 255 / a : 0; d[i] = m.u8[p + i] * k; d[i + 1] = m.u8[p + i + 1] * k; d[i + 2] = m.u8[p + i + 2] * k; d[i + 3] = a; }
    else if (f === 4) for (let i = 0, k = p >>> 1; i < d.length; i += 4) { const c = m.u16[k++]; d[i] = (c >> 11) * 255 / 31; d[i + 1] = (c >> 5 & 63) * 255 / 63; d[i + 2] = (c & 31) * 255 / 31; d[i + 3] = 255; }
    else if (f === 7) for (let i = 0, k = p >>> 1; i < d.length; i += 4) { const c = m.u16[k++]; d[i] = (c >> 12) * 17; d[i + 1] = (c >> 8 & 15) * 17; d[i + 2] = (c >> 4 & 15) * 17; d[i + 3] = (c & 15) * 17; }
    else for (let i = 0; i < b.w * b.h; i++) d[i * 4 + 3] = m.u8[p + i];
    b.x.putImageData(img, 0, 0); b.touch(); m.free(p); vm.kick(); return 0;
  });

  // ================= ANativeActivity =================
  const activities = new Map(); let nextActivity = 1;
  // calls a guest function from the main thread; blocking calls (the glue waits for its thread) are allowed
  const invoke = (addr, args) => {
    if (!addr) return null; const t = rt.thread(), s = t.jni, n = s?.locals.length, saved = s?.gen; if (s) s.gen = false;
    try {
      const r = vm.runBlocking(rt.drive(t.call(addr, args))); const ex = t.jni?.exception; if (ex) { t.jni.exception = null; throw ex; } return r;
    } finally { if (t.jni) { t.jni.locals.length = n || 0; t.jni.gen = saved || false; } }
  };
  const CB = ['onStart', 'onResume', 'onSaveInstanceState', 'onPause', 'onStop', 'onDestroy', 'onWindowFocusChanged', 'onNativeWindowCreated', 'onNativeWindowResized', 'onNativeWindowRedrawNeeded', 'onNativeWindowDestroyed', 'onInputQueueCreated', 'onInputQueueDestroyed', 'onContentRectChanged', 'onConfigurationChanged', 'onLowMemory'];
  const callback = (a, name, ...args) => invoke(getPtr(a.callbacks + CB.indexOf(name) * PS), [a.p, ...args]);
  const byPointer = p => [...activities.values()].find(a => a.p === p);
  rt.activity = {
    create(obj, path, funcName, internal, obb, external, sdk, assets, saved) {
      const file = String(path);
      vm.runBlocking(rt.drive(rt.loadLibrary(file)));
      const lib = rt.find(file), addr = rt.symbol(funcName, lib); if (!addr) { rt.activity.error = `undefined symbol: ${funcName}`; return 0; }
      rt.configuration = readConfiguration(obj);
      const p = m.calloc(10 * PS), callbacks = m.calloc(CB.length * PS), str = s => s === 0 || s == null ? 0 : m.str(String(s));
      [callbacks, jni.javaVm, jni.env, rt.refs.global(obj), str(internal), str(external)].forEach((v, i) => setPtr(p + i * PS, v));
      m.i32[(p + 6 * PS) >>> 2] = sdk; setPtr(p + 8 * PS, assets === 0 || !rt.assetManager ? 0 : rt.assetManager(assets)); setPtr(p + 9 * PS, str(obb));
      const id = nextActivity++, a = { id, p, callbacks, obj, window: 0, queue: 0, width: 0, height: 0 }; activities.set(id, a);
      let state = 0, size = 0; if (saved !== 0 && saved?.d.length) { size = saved.d.length; state = m.malloc(size); m.u8.set(new Uint8Array(saved.d.buffer, saved.d.byteOffset, size), state); }
      invoke(addr, [p, state, size]); if (state) m.free(state);
      return id;
    },
    get: id => activities.get(Number(id)),
    callback,
    surface(a, surface, width, height) {
      const w = surface === 0 || surface == null ? 0 : rt.nativeWindow?.(surface) || 0;
      if (a.window && a.window !== w) { const old = a.window; a.window = 0; callback(a, 'onNativeWindowDestroyed', old); }
      if (!w) return;
      if (!a.window) { a.window = w; a.width = width; a.height = height; callback(a, 'onNativeWindowCreated', w); }
      else if (width && (a.width !== width || a.height !== height)) { const first = !a.width; a.width = width; a.height = height; if (!first) callback(a, 'onNativeWindowResized', w); }
    },
    save(a) {
      const out = m.calloc(8), r = callback(a, 'onSaveInstanceState', out); const n = getPtr(out); m.free(out);
      if (!r || !r.u || !n) return 0; const bytes = vm.bytes(m.u8.slice(r.u, r.u + n)); m.free(r.u); return bytes;
    },
    destroy(a) { callback(a, 'onDestroy'); activities.delete(a.id); }
  };
  const readConfiguration = activity => {
    try {
      const res = vm.virt(activity, 'getResources()Landroid/content/res/Resources;').fn(activity), c = vm.call(res, 'getConfiguration()Landroid/content/res/Configuration;'), dm = vm.call(res, 'getDisplayMetrics()Landroid/util/DisplayMetrics;'), locale = vm.get(c, 'locale'), layout = vm.get(c, 'screenLayout');
      return { language: locale ? vm.call(locale, 'getLanguage()Ljava/lang/String;') : 'de', country: locale ? vm.call(locale, 'getCountry()Ljava/lang/String;') : 'DE', orientation: vm.get(c, 'orientation') || 1, density: vm.get(dm, 'densityDpi'), screenSize: layout & 15, screenLong: (layout >> 4) & 3, sdk: 23, widthDp: vm.get(c, 'screenWidthDp'), heightDp: vm.get(c, 'screenHeightDp'), smallestDp: vm.get(c, 'smallestScreenWidthDp'), night: (vm.get(c, 'uiMode') >> 4) & 3 };
    } catch (e) { return null; }
  };
  // functions that native code calls on its ANativeActivity (from any thread)
  const later = (p, fn) => { const a = byPointer(p); if (a) setTimeout(() => { if (vm.dead) return; vm.cur = vm.main; vm.guard(() => fn(a.obj)); vm.kick(); }, 0); };
  const virt = (o, sig, ...args) => vm.virt(o, sig).fn(o, ...args);
  def('ANativeActivity_finish', 'v(p)', p => later(p, o => virt(o, 'finish()V')));
  def('ANativeActivity_setWindowFormat', 'v(pi)', () => { });
  def('ANativeActivity_setWindowFlags', 'v(pii)', (p, add, remove) => later(p, o => { const w = virt(o, 'getWindow()Landroid/view/Window;'); virt(w, 'setFlags(II)V', add, add | remove); }));
  def('ANativeActivity_showSoftInput', 'v(pi)', () => { }); def('ANativeActivity_hideSoftInput', 'v(pi)', () => { });
}

// The Java natives of NativeActivity and InputQueue. They are registered at start: an app with a NativeActivity
// may not load any library itself. runtime() creates the native process when first needed.
export function installActivityNatives(vm, runtime) {
  const R = (c, t) => vm.register(c, t), act = id => runtime().activity.get(id);
  const call = name => (o, id, ...args) => { const a = act(id); if (a) runtime().activity.callback(a, name, ...args); };
  R('android/app/NativeActivity', {
    loadNativeCode: (o, path, func, queue, internal, obb, external, sdk, assets, saved) => {
      const rt = runtime();
      try { return BigInt(rt.activity.create(o, path, String(func), internal, obb, external, sdk, assets, saved)); }
      catch (e) { if (!(e instanceof NativeError)) throw e; vm.log('native', e.message); rt.activity.error = e.message; return 0n; }
    },
    getDlError: () => runtime().activity.error || 0,
    unloadNativeCode: (o, id) => { const a = act(id); if (a) runtime().activity.destroy(a); },
    onStartNative: call('onStart'), onResumeNative: call('onResume'), onPauseNative: call('onPause'), onStopNative: call('onStop'),
    onConfigurationChangedNative: call('onConfigurationChanged'), onLowMemoryNative: call('onLowMemory'),
    onSaveInstanceStateNative: (o, id) => { const a = act(id); return a ? runtime().activity.save(a) : 0; },
    onWindowFocusChangedNative: (o, id, focus) => { const a = act(id); if (a) runtime().activity.callback(a, 'onWindowFocusChanged', focus ? 1 : 0); },
    onSurfaceCreatedNative: (o, id, surface) => { const a = act(id); if (a) runtime().activity.surface(a, surface, 0, 0); },
    onSurfaceChangedNative: (o, id, surface, format, w, h) => { const a = act(id); if (a) runtime().activity.surface(a, surface, w, h); },
    onSurfaceRedrawNeededNative: (o, id) => { const a = act(id); if (a?.window) runtime().activity.callback(a, 'onNativeWindowRedrawNeeded', a.window); },
    onSurfaceDestroyedNative: (o, id) => { const a = act(id); if (a) runtime().activity.surface(a, 0, 0, 0); },
    onInputQueueCreatedNative: (o, id, queue) => { const a = act(id); if (a) { a.queue = Number(queue); runtime().activity.callback(a, 'onInputQueueCreated', a.queue); } },
    onInputQueueDestroyedNative: (o, id, queue) => { const a = act(id); if (a) { runtime().activity.callback(a, 'onInputQueueDestroyed', Number(queue)); a.queue = 0; } },
    onContentRectChangedNative: () => { }
  });
  const q = () => runtime().inputQueue;
  R('android/view/InputQueue', {
    nativeInit: wr => BigInt(q().create(() => vm.get(wr, 'referent'))),
    nativeDispose: h => q().dispose(Number(h)),
    nativeSendKeyEvent: (h, ev) => {
      const g = f => vm.get(ev, f);
      return q().send(Number(h), { type: 1, device: g('mDeviceId'), source: g('mSource'), action: g('mAction'), flags: g('mFlags'), code: g('mKeyCode'), scan: g('mScanCode'), meta: g('mMetaState'), repeat: g('mRepeatCount'), down: g('mDownTime') * 1000000n, time: g('mEventTime') * 1000000n }) || 0n;
    },
    nativeSendMotionEvent: (h, ev) => {
      const e = vm.get(ev, 'mNativePtr');
      return q().send(Number(h), { type: 2, device: e.dev, source: e.src, action: e.act, flags: e.fl, meta: e.meta, buttons: e.btn, edge: e.edge, ox: e.ox, oy: e.oy, xp: e.xp, yp: e.yp, down: e.dt, time: e.t, ids: e.ids.slice(), coords: e.c.map(c => c.slice()), history: e.h.map(x => ({ time: x.t, coords: x.c.map(c => c.slice()) })) }) || 0n;
    }
  });
}
