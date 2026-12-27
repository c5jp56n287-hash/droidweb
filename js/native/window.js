// The parts of libandroid that show pictures and read the APK: ANativeWindow (on android.view.Surface) and AAssetManager.
import { bindHost } from './bind.js';

export function installWindow(rt) {
  const vm = rt.vm, m = rt.machine;
  const def = (name, sig, fn) => rt.funcs.set(name, bindHost(vm, m, sig, fn));
  const nn = x => typeof x === 'object' && x ? x : null;

  // ---- ANativeWindow ----
  const windows = rt.windows = new Map(), bySurface = new WeakMap(); // guest address -> {surface, gw, gh, format}
  rt.nativeWindow = surface => {
    let w = bySurface.get(surface);
    if (!w) { w = { addr: m.calloc(16), surface, gw: 0, gh: 0, format: 1, buffer: 0, size: 0, locked: null }; bySurface.set(surface, w); windows.set(w.addr, w); }
    return w.addr;
  };
  const native = w => w && nn(vm.get(w.surface, 'mNativeObject'));
  const width = w => { const n = native(w); return w.gw || (n ? n.bmp.w : 0); }, height = w => { const n = native(w); return w.gh || (n ? n.bmp.h : 0); };
  def('ANativeWindow_fromSurface', 'p(pp)', (env, handle, t) => { const s = rt.refs.deref(t, handle); return s && nn(vm.get(s, 'mNativeObject')) ? rt.nativeWindow(s) : 0; });
  def('ANativeWindow_acquire', 'v(p)', () => { }); def('ANativeWindow_release', 'v(p)', () => { });
  def('ANativeWindow_getWidth', 'i(p)', p => { const w = windows.get(p); return w ? width(w) : -22; });
  def('ANativeWindow_getHeight', 'i(p)', p => { const w = windows.get(p); return w ? height(w) : -22; });
  def('ANativeWindow_getFormat', 'i(p)', p => windows.get(p)?.format ?? -22);
  def('ANativeWindow_setBuffersGeometry', 'i(piii)', (p, gw, gh, format) => { const w = windows.get(p); if (!w || gw < 0 || gh < 0 || !gw !== !gh) return -22; w.gw = gw; w.gh = gh; if (format) w.format = format; return 0; });
  // ANativeWindow_Buffer { int32 width, height, stride, format; void* bits; uint32 reserved[6]; }
  def('ANativeWindow_lock', 'i(ppp)', (p, out, rect) => {
    const w = windows.get(p), n = native(w); if (!n || w.locked) return -22;
    const W = width(w), H = height(w), bpp = w.format === 4 ? 2 : 4, size = W * H * bpp;
    if (w.size !== size) { m.free(w.buffer); w.buffer = m.calloc(size); w.size = w.buffer ? size : 0; if (!w.buffer) return -12; }
    w.locked = { W, H };
    m.i32.set([W, H, W, w.format], out >>> 2); m.setPtr(out + 16, w.buffer); m.u8.fill(0, out + 16 + m.psize, out + 16 + m.psize + 24);
    if (rect) m.i32.set([0, 0, W, H], rect >>> 2); // the whole buffer has to be drawn again
    return 0;
  });
  let scratch = null;
  def('ANativeWindow_unlockAndPost', 'i(p)', p => {
    const w = windows.get(p), n = native(w); if (!w?.locked) return -22;
    const { W, H } = w.locked; w.locked = null; if (!n) return -19;
    const img = new ImageData(W, H), d = img.data;
    if (w.format === 4) for (let i = 0, q = w.buffer >>> 1; i < d.length; i += 4, q++) { const v = m.u16[q]; d[i] = (v >> 11) * 255 / 31; d[i + 1] = (v >> 5 & 63) * 255 / 63; d[i + 2] = (v & 31) * 255 / 31; d[i + 3] = 255; }
    else { d.set(m.u8.subarray(w.buffer, w.buffer + d.length)); for (let i = 3; i < d.length; i += 4) d[i] = 255; }
    const b = n.bmp;
    if (W === b.w && H === b.h) b.x.putImageData(img, 0, 0);
    else { if (!scratch || scratch.width !== W || scratch.height !== H) scratch = new OffscreenCanvas(W, H); scratch.getContext('2d').putImageData(img, 0, 0); b.x.save(); b.x.setTransform(1, 0, 0, 1, 0, 0); b.x.globalCompositeOperation = 'copy'; b.x.drawImage(scratch, 0, 0, b.w, b.h); b.x.restore(); }
    b.touch(); n.drawn = true; rt.frames = (rt.frames | 0) + 1; vm.present?.();
    return 0;
  });

  // ---- AAssetManager ----
  const managers = new Map(), assets = new Map(), dirs = new Map(); let nextFd = 0x8000;
  rt.assetManager = obj => { for (const [p, o] of managers) if (o === obj) return p; const p = m.calloc(8); managers.set(p, obj); return p; };
  def('AAssetManager_fromJava', 'p(pp)', (env, handle, t) => { const o = rt.refs.deref(t, handle); return o ? rt.assetManager(o) : 0; });
  def('AAssetManager_open', 'p(ppi)', (mgr, name) => {
    const am = managers.get(mgr); if (!am) return 0;
    const path = 'assets/' + m.cstr(name).replace(/^\/+/, ''), d = am.n.open(path); if (!d) return 0;
    const p = m.calloc(8); assets.set(p, { d, pos: 0, path, buffer: 0 }); return p;
  });
  const A = p => assets.get(p);
  def('AAsset_read', 'i(ppp)', (p, out, n) => { const a = A(p); if (!a) return -1; const k = Math.max(0, Math.min(n, a.d.length - a.pos)); m.u8.set(a.d.subarray(a.pos, a.pos + k), out); a.pos += k; return k; });
  const seek = (p, off, whence) => { const a = A(p); if (!a) return -1n; const to = Number(off) + (whence === 1 ? a.pos : whence === 2 ? a.d.length : 0); if (to < 0 || to > a.d.length) return -1n; a.pos = to; return BigInt(to); };
  def('AAsset_seek', 'L(pLi)', seek); def('AAsset_seek64', 'l(pli)', seek);
  def('AAsset_getLength', 'L(p)', p => BigInt(A(p).d.length)); def('AAsset_getLength64', 'l(p)', p => BigInt(A(p).d.length));
  def('AAsset_getRemainingLength', 'L(p)', p => BigInt(A(p).d.length - A(p).pos)); def('AAsset_getRemainingLength64', 'l(p)', p => BigInt(A(p).d.length - A(p).pos));
  def('AAsset_getBuffer', 'p(p)', p => { const a = A(p); if (!a) return 0; if (!a.buffer) { a.buffer = m.malloc(a.d.length || 1); if (!a.buffer) return 0; m.u8.set(a.d, a.buffer); } return a.buffer; });
  def('AAsset_isAllocated', 'i(p)', p => A(p)?.buffer ? 1 : 0);
  def('AAsset_close', 'v(p)', p => { const a = A(p); if (!a) return; if (a.buffer) m.free(a.buffer); assets.delete(p); m.free(p); });
  // only assets stored without compression have a descriptor; it covers just the asset, from offset 0
  const descriptor = (p, start, length, set) => { const a = A(p); if (!a || vm.appZip?.files.get(a.path)?.m !== 0) return -1; const fd = nextFd++; rt.fds.set(fd, { node: { d: a.d, len: a.d.length, t: 0 }, pos: 0, flags: 0 }); set(start, 0); set(length, a.d.length); return fd; };
  def('AAsset_openFileDescriptor', 'i(ppp)', (p, s, l) => descriptor(p, s, l, (at, v) => m.setPtr(at, v)));
  def('AAsset_openFileDescriptor64', 'i(ppp)', (p, s, l) => descriptor(p, s, l, (at, v) => { m.i64[at >>> 3] = BigInt(v); }));
  def('AAssetManager_openDir', 'p(pp)', (mgr, name) => {
    const am = managers.get(mgr); if (!am) return 0; const dir = m.cstr(name).replace(/^\/+|\/+$/g, ''), pre = 'assets/' + (dir ? dir + '/' : ''), found = new Set();
    for (const path of am.n.paths) for (const f of path.names()) if (f.startsWith(pre) && !f.slice(pre.length).includes('/') && f.length > pre.length) found.add(f.slice(pre.length));
    const p = m.calloc(8); dirs.set(p, { list: [...found].sort(), i: 0, name: 0 }); return p;
  });
  def('AAssetDir_getNextFileName', 'p(p)', p => { const x = dirs.get(p); if (!x || x.i >= x.list.length) return 0; m.free(x.name); return x.name = m.str(x.list[x.i++]); });
  def('AAssetDir_rewind', 'v(p)', p => { const x = dirs.get(p); if (x) x.i = 0; });
  def('AAssetDir_close', 'v(p)', p => { const x = dirs.get(p); if (!x) return; m.free(x.name); dirs.delete(p); m.free(p); });
}
