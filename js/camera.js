// android.hardware.Camera over getUserMedia, plus a built-in capture screen for ACTION_IMAGE_CAPTURE.
// The browser asks for permission only when an app opens the camera. Opening on a background thread waits for the answer;
// the main thread cannot wait (the answer needs the event loop), so there a refusal arrives through the error callback
// and every later open() fails with "Fail to connect to camera service".
// Like a phone, the "sensor" delivers landscape frames: orientation 90 (back) and 270 (front).
import { Bmp } from './gfx.js';

const media = () => typeof document !== 'undefined' && typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia ? navigator.mediaDevices : null;
let devices = 1, permission = 'prompt', probed = false; // known without asking the person
const probe = () => {
  const md = media(); if (probed || !md) return; probed = true;
  const count = () => md.enumerateDevices().then(l => { devices = l.filter(d => d.kind === 'videoinput').length; }, () => { });
  count(); md.addEventListener?.('devicechange', count);
  navigator.permissions?.query({ name: 'camera' }).then(p => { permission = p.state; p.onchange = () => { permission = p.state; }; }, () => { });
};

const SIZES = ['640x480', '1280x720', '320x240'];
const DEFAULTS = { 'preview-size': '640x480', 'preview-size-values': SIZES.join(), 'preview-format': 'yuv420sp', 'preview-format-values': 'yuv420sp', 'preview-frame-rate': '30', 'preview-frame-rate-values': '30,15', 'preview-fps-range': '15000,30000', 'preview-fps-range-values': '(15000,30000)',
  'picture-size': '640x480', 'picture-size-values': SIZES.join(), 'picture-format': 'jpeg', 'picture-format-values': 'jpeg', 'jpeg-quality': '90', 'jpeg-thumbnail-width': '160', 'jpeg-thumbnail-height': '120', 'jpeg-thumbnail-size-values': '160x120,0x0', 'jpeg-thumbnail-quality': '80',
  'video-size-values': '640x480,1280x720', 'preferred-preview-size-for-video': '640x480', 'video-frame-format': 'yuv420sp', 'focus-mode': 'auto', 'focus-mode-values': 'auto,continuous-picture,continuous-video,infinity', 'whitebalance': 'auto', 'whitebalance-values': 'auto', 'focal-length': '3.5', 'horizontal-view-angle': '60', 'vertical-view-angle': '45',
  'exposure-compensation': '0', 'min-exposure-compensation': '0', 'max-exposure-compensation': '0', 'exposure-compensation-step': '0', 'zoom-supported': 'false', 'max-num-focus-areas': '0', 'max-num-metering-areas': '0', 'max-num-detected-faces-hw': '0' };
const flat = p => Object.entries(p).map(([k, v]) => `${k}=${v}`).join(';'), size = s => s.split('x').map(Number);
const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
const jpeg = (c, q) => Uint8Array.from(atob(c.toDataURL('image/jpeg', q / 100).split(',')[1]), x => x.charCodeAt(0));
// draw src into a w*h target, rotated clockwise by deg (after mirroring it for the front camera)
const rotate = (x, src, w, h, deg, mirror) => { const [dw, dh] = deg % 180 ? [h, w] : [w, h]; x.save(); x.translate(w / 2, h / 2); x.rotate(deg * Math.PI / 180); if (mirror) x.scale(-1, 1); x.drawImage(src, -dw / 2, -dh / 2, dw, dh); x.restore(); };
// the part of the video with the aspect ratio w:h
const crop = (v, w, h) => { const vw = v.videoWidth, vh = v.videoHeight, k = Math.min(vw / w, vh / h); return [(vw - w * k) / 2, (vh - h * k) / 2, w * k, h * k]; };
export function nv21(rgba, w, h, out) {
  for (let y = 0, i = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, i += 4, p++) {
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2]; out[p] = (77 * r + 150 * g + 29 * b) >> 8;
    if (!(x & 1) && !(y & 1)) { const q = w * h + (y >> 1) * w + x; out[q] = ((128 * r - 107 * g - 21 * b) >> 8) + 128; out[q + 1] = ((-43 * r - 85 * g + 128 * b) >> 8) + 128; }
  }
}

const M_ERROR = 1, M_SHUTTER = 2, M_FOCUS = 4, M_PREVIEW = 0x10, M_RAW = 0x80, M_JPEG = 0x100, EACCES = -13, ENODEV = -19;

export function installCamera(vm, sys, { deliver }) {
  const R = (c, t) => vm.register(c, t), C = 'android/hardware/Camera', open = new Set(), textures = new Set();
  let refused = false, shot = null; probe();
  const count = () => media() ? Math.min(2, devices) : 0;
  const stop = s => s?.getTracks().forEach(t => t.stop());
  const stream = front => media().getUserMedia({ video: { facingMode: front ? 'user' : 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
  const video = s => { const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.srcObject = s; v.play().catch(() => { }); return v; };
  const post = (cam, what, arg1 = 0, obj = 0) => { if (vm.dead || cam.closed) return; vm.cur = vm.main; vm.guard(() => vm.scall(C, 'postEventFromNative(Ljava/lang/Object;IIILjava/lang/Object;)V', cam.ref, what, arg1, 0, obj)); vm.kick(); };

  const connect = (cam, done) => stream(cam.front).then(s => {
    permission = 'granted'; if (cam.closed || vm.dead) stop(s); else { cam.stream = s; cam.video = video(s); } done(0);
  }, e => { if (e.name === 'NotAllowedError' || e.name === 'SecurityError') refused = true; vm.log('E/CameraService', `Kamera nicht verfügbar: ${e.name} ${e.message}`); done(EACCES); });
  const setup = (o, ref, id) => {
    if (id < 0 || id >= count()) return count() ? ENODEV : EACCES;
    if (refused || permission === 'denied' || [...open].some(c => c.id === id)) return EACCES;
    const cam = o.n = { ref, id, front: id === 1, params: { ...DEFAULTS }, buffers: [], orientation: null, o }; open.add(cam); return 0;
  };
  const release = cam => { if (!cam || cam.closed) return; cam.closed = true; stopPreview(cam); stop(cam.stream); if (cam.video) cam.video.srcObject = null; open.delete(cam); };

  // ---- preview ----
  const frame = cam => { // current sensor image at the preview size
    const v = cam.video; if (!v || v.readyState < 2 || !v.videoWidth) return null; const [w, h] = size(cam.params['preview-size']);
    let c = cam.sensor; if (!c || c.width !== w || c.height !== h) c = cam.sensor = canvas(w, h); const x = c.getContext('2d', { willReadFrequently: true }), dir = cam.front ? 1 : -1;
    x.save(); x.translate(w / 2, h / 2); x.rotate(dir * Math.PI / 2); x.drawImage(v, ...crop(v, h, w), -h / 2, -w / 2, h, w); x.restore(); return c;
  };
  const tick = cam => {
    if (vm.dead) return release(cam); if (!cam.previewing || vm.crashed) return; const c = frame(cam); if (!c) return; const deg = cam.orientation ?? 90;
    if (cam.surface) { // SurfaceView / SurfaceHolder
      const sf = vm.get(cam.surface, 'mNativeObject'); if (sf?.bmp) { rotate(sf.bmp.x, c, sf.bmp.w, sf.bmp.h, deg, cam.front); sf.bmp.touch(); sf.drawn = true; sys.dirty = true; sys.hooks.frame?.(); }
    }
    if (cam.texture) { // SurfaceTexture, shown by a TextureView
      const t = cam.texture.cam ||= {}; t.src = c; t.deg = deg; t.mirror = cam.front; if (t.view) { vm.cur = vm.main; vm.guard(() => vm.call(t.view, 'invalidate()V')); }
    }
    const now = performance.now();
    if (cam.callback && now - (cam.sent || 0) > 60) {
      const [w, h] = [c.width, c.height], len = w * h * 3 / 2; let a = 0;
      if (cam.manual) { const i = cam.buffers.findIndex(b => b.d.length >= len); if (i >= 0) a = cam.buffers.splice(i, 1)[0]; } else { a = vm.arr('B', new Int8Array(len)); cam.callback = false; /* Java asks again for the next one */ }
      if (a !== 0) { cam.sent = now; nv21(c.getContext('2d').getImageData(0, 0, w, h).data, w, h, a.d); post(cam, M_PREVIEW, 0, a); }
    }
  };
  const startPreview = cam => { cam.previewing = true; cam.timer ||= setInterval(() => tick(cam), 50); };
  const stopPreview = cam => { cam.previewing = false; clearInterval(cam.timer); cam.timer = 0; };
  const takePicture = (cam, msg) => {
    let tries = 0; const go = () => {
      if (cam.closed) return; const c = frame(cam); if (!c) { if (++tries < 100 && !refused) return void setTimeout(go, 100); return post(cam, M_ERROR, 1); }
      stopPreview(cam); const rot = +(cam.params.rotation || 0), w = rot % 180 ? c.height : c.width, h = rot % 180 ? c.width : c.height, out = canvas(w, h);
      // the picture has its own size; the frame is scaled to it
      const [pw, ph] = size(cam.params['picture-size']), [tw, th] = rot % 180 ? [ph, pw] : [pw, ph]; rotate(out.getContext('2d'), c, w, h, rot, false); const big = canvas(tw, th); big.getContext('2d').drawImage(out, 0, 0, tw, th);
      if (msg & M_SHUTTER) post(cam, M_SHUTTER); if (msg & M_RAW) post(cam, M_RAW, 0, 0); if (msg & M_JPEG) { const data = jpeg(big, +cam.params['jpeg-quality'] || 90); vm.predecode(data).then(() => { if (!vm.dead) post(cam, M_JPEG, 0, vm.bytes(data)); }); } // apps decode it at once
    }; setTimeout(go, 0);
  };

  const N = o => o.n || vm.throwNew('java/lang/RuntimeException', 'Method called after release()');
  R(C, {
    getNumberOfCameras: () => count(),
    _getCameraInfo: (id, info) => { if (id < 0 || id >= count()) vm.throwNew('java/lang/RuntimeException', 'Fail to get camera info'); vm.set(info, 'facing', id); vm.set(info, 'orientation', id ? 270 : 90); vm.set(info, 'canDisableShutterSound', 1); },
    native_setup: {
      f: (o, ref, id) => { const r = setup(o, ref, id); if (r === 0) { const cam = o.n; connect(cam, e => { if (e) { post(cam, M_ERROR, 100); release(cam); } }); } return r; },
      g: function* (o, ref, id) { const r = setup(o, ref, id); if (r !== 0) return r; const cam = o.n, t = vm.cur; let result = null; connect(cam, e => { result = e; vm.kick(); }); t.cond = () => result !== null; yield; if (result) { release(cam); o.n = null; } return result; },
    },
    native_release: o => { release(o.n); o.n = null; }, lock: () => { }, unlock: () => { }, reconnect: () => { },
    setPreviewSurface: (o, s) => { const cam = N(o); cam.surface = s === 0 ? null : s; },
    setPreviewTexture: (o, t) => { const cam = N(o); cam.texture = t === 0 ? null : t; if (t !== 0) textures.add(t); },
    setPreviewCallbackSurface: () => { },
    startPreview: o => startPreview(N(o)), _stopPreview: o => stopPreview(N(o)), previewEnabled: o => !!N(o).previewing,
    setHasPreviewCallback: (o, installed, manual) => { const cam = N(o); cam.callback = !!installed; cam.manual = !!manual; if (!installed) cam.buffers = []; },
    _addCallbackBuffer: (o, a, type) => { if (a !== 0 && type === M_PREVIEW) N(o).buffers.push(a); },
    native_autoFocus: o => { const cam = N(o); setTimeout(() => post(cam, M_FOCUS, 1), 150); }, native_cancelAutoFocus: () => { }, enableFocusMoveCallback: () => { },
    native_takePicture: (o, msg) => takePicture(N(o), msg),
    native_getParameters: o => flat(N(o).params),
    native_setParameters: (o, s) => {
      const cam = N(o), p = Object.fromEntries(String(s).split(';').filter(Boolean).map(e => { const i = e.indexOf('='); return [e.slice(0, i), e.slice(i + 1)]; }));
      for (const k of ['preview-size', 'picture-size']) if (p[k] && !SIZES.includes(p[k])) vm.throwNew('java/lang/RuntimeException', 'setParameters failed');
      cam.params = { ...DEFAULTS, ...p };
    },
    setDisplayOrientation: (o, deg) => { N(o).orientation = deg; }, startSmoothZoom: () => { }, stopSmoothZoom: () => { }, _enableShutterSound: () => true, _startFaceDetection: () => { }, _stopFaceDetection: () => { },
  });

  // ---- TextureView: without hardware rendering it never gets a SurfaceTexture; give it one for the camera preview ----
  if (media()) R('android/view/TextureView', {
    'draw(Landroid/graphics/Canvas;)V': (view, c) => {
      let st = vm.get(view, 'mSurface');
      if (st === 0) {
        st = vm.new('android/graphics/SurfaceTexture', '(I)V', 0); vm.set(view, 'mSurface', st);
        setTimeout(() => { if (vm.dead) return; vm.cur = vm.main; vm.guard(() => { const l = vm.get(view, 'mListener'); if (l !== 0) vm.call(l, 'onSurfaceTextureAvailable(Landroid/graphics/SurfaceTexture;II)V', st, vm.call(view, 'getWidth()I'), vm.call(view, 'getHeight()I')); }); vm.kick(); }, 0);
      }
      const t = st.cam ||= {}; t.view = view; if (!t.src) return;
      const k = vm.get(c, 'mNativeCanvasWrapper'), w = vm.call(view, 'getWidth()I'), h = vm.call(view, 'getHeight()I'); k.save(); k.tr(); rotate(k.x, t.src, w, h, t.deg, t.mirror); k.restore();
    },
  });

  // ---- ACTION_IMAGE_CAPTURE ----
  const CAPTURE = 'android.media.action.IMAGE_CAPTURE';
  const closeShot = () => { if (!shot) return; stop(shot.stream); shot.el.remove(); shot = null; };
  const capture = (it, resultTo, who, code) => {
    if (vm.str(vm.call(it, 'getAction()Ljava/lang/String;') || '') !== CAPTURE || !count() || shot) return false;
    const out = vm.call(it, 'getParcelableExtra(Ljava/lang/String;)Landroid/os/Parcelable;', 'output');
    const el = document.createElement('div'), view = document.createElement('video'), bar = document.createElement('div'), cv = sys.canvas; view.muted = true; view.playsInline = true;
    el.className = 'dw-capture'; el.style.cssText = `position:absolute;left:${cv.offsetLeft}px;top:${cv.offsetTop}px;width:${cv.offsetWidth}px;height:${cv.offsetHeight}px;background:#000;display:flex;flex-direction:column;z-index:1`;
    view.style.cssText = 'flex:1;min-height:0;width:100%;object-fit:contain'; bar.style.cssText = 'display:flex;justify-content:space-around;padding:12px';
    const button = (text, f) => { const b = document.createElement('button'); b.textContent = text; b.style.cssText = 'font:500 16px Roboto,sans-serif;padding:12px 20px;border:0;border-radius:4px;background:#fff;color:#212121;cursor:pointer'; b.onclick = f; bar.append(b); return b; };
    const me = shot = { el, stream: null };
    const finish = (result, data) => { if (shot !== me) return; closeShot(); if (vm.dead) return; vm.cur = vm.main; vm.guard(() => deliver(resultTo, who, code, result, data)); vm.kick(); };
    button('Abbrechen', () => finish(0, 0));
    const snap = button('Aufnehmen', () => {
      if (!view.videoWidth) return; const c = canvas(view.videoWidth, view.videoHeight); c.getContext('2d').drawImage(view, 0, 0); vm.cur = vm.main;
      vm.guard(() => {
        if (out !== 0) { // full picture into the app's file or content URI
          const app = vm.scall('android/app/ActivityThread', 'currentApplication()Landroid/app/Application;'), os = vm.call(vm.call(app, 'getContentResolver()Landroid/content/ContentResolver;'), 'openOutputStream(Landroid/net/Uri;)Ljava/io/OutputStream;', out);
          const bytes = jpeg(c, 90); vm.call(os, 'write([B)V', vm.bytes(bytes)); vm.call(os, 'close()V'); vm.predecode(bytes).then(() => finish(-1, 0));
        } else { // no target: a thumbnail in the result, as camera apps do
          const k = 320 / Math.max(c.width, c.height), bmp = new Bmp(Math.round(c.width * k), Math.round(c.height * k), 5); bmp.x.drawImage(c, 0, 0, bmp.w, bmp.h);
          const data = vm.new('android/content/Intent', '()V'); vm.call(data, 'putExtra(Ljava/lang/String;Landroid/os/Parcelable;)Landroid/content/Intent;', 'data', vm.mkBitmap(bmp, false)); finish(-1, data);
        }
      });
    }); snap.disabled = true; view.onloadeddata = () => { snap.disabled = false; };
    el.append(view, bar); (cv.parentElement || document.body).insertBefore(el, cv.nextSibling);
    if (refused || permission === 'denied') setTimeout(() => finish(0, 0), 0);
    else stream(false).then(s => { if (shot !== me) return stop(s); me.stream = s; view.srcObject = s; view.play().catch(() => { }); }, e => { if (e.name === 'NotAllowedError') refused = true; vm.log('E/CameraService', `Kamera nicht verfügbar: ${e.name} ${e.message}`); finish(0, 0); });
    return true;
  };

  vm.cameraClose = () => { for (const c of [...open]) release(c); closeShot(); };
  return { capture, available: () => count() > 0, feature: f => count() > (f === 'android.hardware.camera.front' ? 1 : 0), CAPTURE };
}
