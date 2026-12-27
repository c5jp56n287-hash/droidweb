// libEGL, libGLESv1_CM, libGLESv2 and libGLESv3 for native code, on the WebGL contexts of gl.js.
// Contexts and GL object names are the same as on the Java side, so apps may mix android.opengl and native GL.
import { bindHost } from './bind.js';
import { ETC_FORMATS, etcDecode } from './etc.js';

export function installGles(rt) {
  const vm = rt.vm, m = rt.machine;
  const def = (name, sig, fn) => rt.funcs.set(name, bindHost(vm, m, sig, fn));
  const E = () => vm.egl;
  // ---- the context of the calling thread ----
  const state = C => C.n = { eb: new Map(), vao: { at: new Map(), eb: 0, v: null }, vao0: null, vaos: new Map(), q: new Map(), smp: new Map(), sync: new Map(), tf: new Map(), syncId: 0, pub: 0, ppb: 0, unpack: { a: 4, row: 0, h: 0, sp: 0, sr: 0 }, maps: new Map(), ib: null };
  const cur = () => {
    const t = vm.cur, want = t && t.nctx, egl = E();
    if (want) { if (egl.current !== want.c) egl.use(want.s, want.c); }
    else if (want === null) return null;
    const C = egl.current; if (C && !C.n) state(C); return C;
  };
  // gl(name, signature, fn(C, g, ...args)): without a current context a call does nothing, as on a device
  const gl = (name, sig, fn) => def(name, sig, (...a) => { a.pop(); const C = cur(); return C ? fn(C, C.g, ...a) : sig[0] === 'l' ? 0n : 0; });
  const alias = (a, b) => rt.funcs.set(a, rt.funcs.get(b));
  const gl2 = C => typeof WebGL2RenderingContext !== 'undefined' && C.g instanceof WebGL2RenderingContext;
  const obj = (C, k, i) => i ? C[k].get(i) || null : null, add = (C, k, o) => { const i = ++C.id; C[k].set(i, o); if (o) o.jid = i; return i; };
  const need = (C, k, i, make) => { let o = obj(C, k, i); if (!o && i) { o = C.g[make](); o.jid = i; C[k].set(i, o); C.id = Math.max(C.id, i); } return o; };
  const wI = (p, v) => { m.i32[p >>> 2] = v; }, wF = (p, v) => { m.f32[p >>> 2] = v; };
  const num = v => v === true ? 1 : v === false || v === null || v === undefined ? 0 : v.jid !== undefined ? v.jid : v;
  const cstrOut = (s, max, len, out) => { const n = out && max > 0 ? Math.min(m.enc.encode(s).length, max - 1) : 0; if (out && max > 0) m.putStr(out, s, max); if (len) wI(len, n); };
  const strings = new Map(), str = s => { let p = strings.get(s); if (!p) strings.set(s, p = m.str(s)); return p; };
  const gen = (name, k, make) => gl(name, 'v(ip)', (C, g, n, out) => { for (let i = 0; i < n; i++) wI(out + i * 4, add(C, k, g[make]())); });
  const del = (name, k, destroy) => gl(name, 'v(ip)', (C, g, n, at) => { for (let i = 0; i < n; i++) { const id = m.u32[(at >>> 2) + i], o = obj(C, k, id); if (o) { g[destroy](o); C[k].delete(id); } if (k === 'buf') { C.n.eb.delete(id); if (C.ab === id) C.ab = 0; if (C.eb === id) C.eb = 0; for (const a of C.n.vao.at.values()) if (a.buf === id) a.buf = 0; } } });
  const is = (name, k, fn) => gl(name, 'i(i)', (C, g, id) => obj(C, k, id) && g[fn](obj(C, k, id)) ? 1 : 0);

  // ---- plain state ----
  const plain = (names, sig) => { for (const n of names.split(' ')) { const k = n[0].toLowerCase() + n.slice(1); gl('gl' + n, sig, (C, g, ...a) => { g[k](...a); }); } };
  plain('BlendEquation CullFace DepthFunc FrontFace StencilMask GenerateMipmap ClearStencil Clear', 'v(i)');
  plain('BlendEquationSeparate BlendFunc Hint StencilMaskSeparate', 'v(ii)'); plain('StencilFunc StencilOp', 'v(iii)');
  plain('BlendFuncSeparate StencilFuncSeparate StencilOpSeparate Scissor Viewport', 'v(iiii)');
  plain('BlendColor ClearColor', 'v(ffff)'); plain('LineWidth', 'v(f)'); plain('PolygonOffset', 'v(ff)');
  gl('glFinish', 'v()', () => { }); gl('glFlush', 'v()', (C, g) => g.flush());
  gl('glClearDepthf', 'v(f)', (C, g, d) => g.clearDepth(d)); gl('glDepthRangef', 'v(ff)', (C, g, a, b) => g.depthRange(a, b));
  gl('glColorMask', 'v(iiii)', (C, g, r, gr, b, a) => g.colorMask(!!(r & 255), !!(gr & 255), !!(b & 255), !!(a & 255)));
  gl('glDepthMask', 'v(i)', (C, g, f) => g.depthMask(!!(f & 255))); gl('glSampleCoverage', 'v(fi)', (C, g, v, inv) => g.sampleCoverage(v, !!(inv & 255)));
  gl('glReleaseShaderCompiler', 'v()', () => { });
  gl('glActiveTexture', 'v(i)', (C, g, t) => { C.ff.act = t - 0x84c0; g.activeTexture(t); });
  // capabilities of the fixed pipeline are kept by gl.js
  const CAPS = new Set([0x0be2, 0x0b44, 0x0b71, 0x0bd0, 0x8037, 0x809e, 0x80a0, 0x0c11, 0x0b90, 0x8c89, 0x8d69]);
  gl('glEnable', 'v(i)', (C, g, c) => { if (CAPS.has(c)) { if (c !== 0x8d69 || gl2(C)) g.enable(c); } else if (!C.v2) E().G1.glEnable(c); });
  gl('glDisable', 'v(i)', (C, g, c) => { if (CAPS.has(c)) { if (c !== 0x8d69 || gl2(C)) g.disable(c); } else if (!C.v2) E().G1.glDisable(c); });
  gl('glIsEnabled', 'i(i)', (C, g, c) => CAPS.has(c) ? g.isEnabled(c) ? 1 : 0 : !C.v2 && E().G1.glIsEnabled(c) ? 1 : 0);
  gl('glGetError', 'i()', (C, g) => { const e = C.err || g.getError(); C.err = 0; return e; });
  gl('glPixelStorei', 'v(ii)', (C, g, p, v) => {
    const u = C.n.unpack; if (p === 0xcf5) u.a = v; else if (p === 0xcf2) u.row = v; else if (p === 0x806e) u.h = v; else if (p === 0xcf4) u.sp = v; else if (p === 0xcf3) u.sr = v;
    if (p === 0xcf5 || p === 0xd05 || gl2(C) && [0xcf2, 0xcf3, 0xcf4, 0x806d, 0x806e, 0xd02, 0xd03, 0xd04].includes(p)) g.pixelStorei(p, v);
  });

  // ---- queries ----
  const extensions = C => {
    const g = C.g, two = gl2(C), e = ['GL_OES_element_index_uint', 'GL_OES_texture_npot', 'GL_OES_rgb8_rgba8', 'GL_OES_depth24', 'GL_OES_compressed_ETC1_RGB8_texture', 'GL_EXT_texture_format_BGRA8888', 'GL_OES_packed_depth_stencil', 'GL_OES_mapbuffer', 'GL_EXT_discard_framebuffer'];
    const has = n => two || !!g.getExtension(n);
    if (has('OES_standard_derivatives')) e.push('GL_OES_standard_derivatives');
    if (has('OES_vertex_array_object')) e.push('GL_OES_vertex_array_object');
    if (has('WEBGL_depth_texture')) e.push('GL_OES_depth_texture');
    if (has('OES_texture_float')) e.push('GL_OES_texture_float'); if (has('OES_texture_half_float')) e.push('GL_OES_texture_half_float');
    if (g.getExtension('OES_texture_float_linear')) e.push('GL_OES_texture_float_linear');
    if (two && g.getExtension('EXT_color_buffer_float')) e.push('GL_EXT_color_buffer_float', 'GL_EXT_color_buffer_half_float');
    if (g.getExtension('EXT_texture_filter_anisotropic')) e.push('GL_EXT_texture_filter_anisotropic');
    if (two) e.push('GL_EXT_map_buffer_range', 'GL_EXT_blend_minmax', 'GL_EXT_instanced_arrays', 'GL_EXT_draw_instanced');
    return e;
  };
  const version = C => !C.v2 ? 'OpenGL ES-CM 1.1' : (C.ver | 0) >= 3 ? 'OpenGL ES 3.0 DroidWeb' : 'OpenGL ES 2.0 DroidWeb';
  gl('glGetString', 'p(i)', (C, g, n) => n === 0x1f00 ? str('DroidWeb') : n === 0x1f01 ? str('DroidWeb WebGL') : n === 0x1f02 ? str(version(C)) : n === 0x1f03 ? str(extensions(C).join(' ')) : n === 0x8b8c ? str((C.ver | 0) >= 3 ? 'OpenGL ES GLSL ES 3.00' : 'OpenGL ES GLSL ES 1.00') : (C.err = 0x500, 0));
  gl('glGetStringi', 'p(ii)', (C, g, n, i) => { const e = extensions(C)[i]; return n === 0x1f03 && e ? str(e) : (C.err = 0x501, 0); });
  const compressed = () => Object.keys(ETC_FORMATS).map(Number);
  const getv = (C, p) => {
    switch (p) {
      case 0x86a2: return (C.ver | 0) >= 3 ? compressed().length : 1;
      case 0x86a3: return (C.ver | 0) >= 3 ? compressed() : [0x8d64];
      case 0x8df8: case 0x87ff: return [];
      case 0x8df9: case 0x87fe: return 0;
      case 0x8dfa: return 1;
      case 0x821d: return extensions(C).length;
      case 0x821b: return (C.ver | 0) >= 3 ? 3 : 2;
      case 0x821c: return 0;
      case 0x8b8d: return C.prog || 0;
      case 0x8894: return C.ab; case 0x8895: return C.eb;
      case 0x0d31: return 8; case 0x0d32: return 0; case 0x84e2: return 2;
      case 0x0ba6: return C.ff.mv.at(-1); case 0x0ba7: return C.ff.pj.at(-1);
    }
    return C.g.getParameter(p);
  };
  const getAs = (name, write) => gl(name, 'v(ip)', (C, g, p, out) => { const v = getv(C, p); if (v !== null && typeof v === 'object' && v.length !== undefined) for (let i = 0; i < v.length; i++) write(out, i, num(v[i])); else write(out, 0, num(v)); });
  getAs('glGetIntegerv', (p, i, v) => { m.i32[(p >>> 2) + i] = v; });
  getAs('glGetFloatv', (p, i, v) => { m.f32[(p >>> 2) + i] = v; });
  getAs('glGetBooleanv', (p, i, v) => { m.u8[p + i] = v ? 1 : 0; });
  getAs('glGetInteger64v', (p, i, v) => { m.i64[(p >>> 3) + i] = BigInt(Math.trunc(v)); });
  gl('glGetIntegeri_v', 'v(iip)', (C, g, p, i, out) => wI(out, num(g.getIndexedParameter?.(p, i))));
  gl('glGetInteger64i_v', 'v(iip)', (C, g, p, i, out) => { m.i64[out >>> 3] = BigInt(num(g.getIndexedParameter?.(p, i))); });
  gl('glGetShaderPrecisionFormat', 'v(iipp)', (C, g, s, p, range, prec) => { const v = g.getShaderPrecisionFormat(s, p); wI(range, v.rangeMin); wI(range + 4, v.rangeMax); wI(prec, v.precision); });
  gl('glGetInternalformativ', 'v(iiiip)', (C, g, t, f, p, n, out) => { if (!gl2(C) || n < 1) return; if (p === 0x9380) wI(out, (g.getInternalformatParameter(t, f, 0x80a9) || []).length); else { const v = g.getInternalformatParameter(t, f, p) || []; for (let i = 0; i < Math.min(n, v.length); i++) wI(out + i * 4, v[i]); } });

  // ---- shaders and programs ----
  gl('glCreateShader', 'i(i)', (C, g, t) => { const s = g.createShader(t); return s ? add(C, 'sh', s) : 0; });
  gl('glCreateProgram', 'i()', (C, g) => { const p = g.createProgram(); p.L = []; p.LN = {}; return add(C, 'pr', p); });
  const fixSource = (src, fragment) => {
    src = src.replace(/#extension\s+GL_OES_EGL_image_external\w*[^\n]*/g, '').replace(/samplerExternalOES/g, 'sampler2D').replace(/\0+$/, '');
    // Android drivers accept a fragment shader without a default float precision; WebGL does not
    if (fragment && !/\bprecision\s+\w+p\s+float\b/.test(src)) { const lines = src.split('\n'); let at = 0; lines.forEach((l, i) => { if (/^\s*#\s*(version|extension)\b/.test(l)) at = i + 1; }); lines.splice(at, 0, '#ifdef GL_FRAGMENT_PRECISION_HIGH', 'precision highp float;', '#else', 'precision mediump float;', '#endif'); src = lines.join('\n'); }
    return src;
  };
  gl('glShaderSource', 'v(iipp)', (C, g, id, count, list, lengths) => {
    let src = ''; for (let i = 0; i < count; i++) { const p = m.getPtr(list + i * m.psize), n = lengths ? m.i32[(lengths >>> 2) + i] : -1; src += n < 0 ? m.cstr(p) : m.dec.decode(m.u8.slice(p, p + n)); }
    const s = obj(C, 'sh', id); if (!s) { C.err = 0x501; return; } s.src = src; g.shaderSource(s, fixSource(src, g.getShaderParameter(s, 0x8b4f) === 0x8b30));
  });
  gl('glGetShaderSource', 'v(iipp)', (C, g, id, max, len, out) => cstrOut(obj(C, 'sh', id)?.src || '', max, len, out));
  gl('glCompileShader', 'v(i)', (C, g, id) => { const s = obj(C, 'sh', id); g.compileShader(s); if (!g.getShaderParameter(s, 0x8b81)) vm.log('E/GLSL', g.getShaderInfoLog(s)); });
  gl('glShaderBinary', 'v(ipipi)', C => { C.err = 0x500; });
  gl('glAttachShader', 'v(ii)', (C, g, p, s) => g.attachShader(obj(C, 'pr', p), obj(C, 'sh', s))); gl('glDetachShader', 'v(ii)', (C, g, p, s) => g.detachShader(obj(C, 'pr', p), obj(C, 'sh', s)));
  gl('glGetAttachedShaders', 'v(iipp)', (C, g, p, max, count, out) => { const l = (g.getAttachedShaders(obj(C, 'pr', p)) || []).slice(0, max); l.forEach((s, i) => wI(out + i * 4, s.jid)); if (count) wI(count, l.length); });
  gl('glLinkProgram', 'v(i)', (C, g, id) => { const p = obj(C, 'pr', id); p.L = []; p.LN = {}; g.linkProgram(p); if (!g.getProgramParameter(p, 0x8b82)) vm.log('E/GLSL', g.getProgramInfoLog(p)); });
  gl('glValidateProgram', 'v(i)', (C, g, p) => g.validateProgram(obj(C, 'pr', p)));
  gl('glUseProgram', 'v(i)', (C, g, p) => { C.prog = p; g.useProgram(obj(C, 'pr', p)); });
  gl('glDeleteShader', 'v(i)', (C, g, id) => { const o = obj(C, 'sh', id); if (o) g.deleteShader(o); });
  gl('glDeleteProgram', 'v(i)', (C, g, id) => { const o = obj(C, 'pr', id); if (o) g.deleteProgram(o); });
  is('glIsShader', 'sh', 'isShader'); is('glIsProgram', 'pr', 'isProgram');
  const logLen = l => l ? l.length + 1 : 0;
  gl('glGetShaderiv', 'v(iip)', (C, g, id, n, out) => { const s = obj(C, 'sh', id); if (!s) { C.err = 0x501; return; } wI(out, n === 0x8b84 ? logLen(g.getShaderInfoLog(s)) : n === 0x8b88 ? logLen(s.src) : num(g.getShaderParameter(s, n))); });
  gl('glGetProgramiv', 'v(iip)', (C, g, id, n, out) => {
    const p = obj(C, 'pr', id); if (!p) { C.err = 0x501; return; }
    const longest = (count, get) => { let max = 0; for (let i = 0, k = g.getProgramParameter(p, count); i < k; i++) max = Math.max(max, get(i).name.length + 1); return max; };
    wI(out, n === 0x8b84 ? logLen(g.getProgramInfoLog(p)) : n === 0x8b87 ? longest(0x8b86, i => g.getActiveUniform(p, i)) : n === 0x8b8a ? longest(0x8b89, i => g.getActiveAttrib(p, i)) : n === 0x8a35 ? 256 : n === 0x8741 ? 0 : num(g.getProgramParameter(p, n)));
  });
  gl('glGetShaderInfoLog', 'v(iipp)', (C, g, id, max, len, out) => cstrOut(g.getShaderInfoLog(obj(C, 'sh', id)) || '', max, len, out));
  gl('glGetProgramInfoLog', 'v(iipp)', (C, g, id, max, len, out) => cstrOut(g.getProgramInfoLog(obj(C, 'pr', id)) || '', max, len, out));
  for (const [name, get] of [['glGetActiveAttrib', 'getActiveAttrib'], ['glGetActiveUniform', 'getActiveUniform']]) gl(name, 'v(iiipppp)', (C, g, id, i, max, len, size, type, out) => { const v = g[get](obj(C, 'pr', id), i); if (!v) { C.err = 0x501; return; } if (size) wI(size, v.size); if (type) wI(type, v.type); cstrOut(v.name, max, len, out); });
  gl('glBindAttribLocation', 'v(iip)', (C, g, p, i, n) => g.bindAttribLocation(obj(C, 'pr', p), i, m.cstr(n)));
  gl('glGetAttribLocation', 'i(ip)', (C, g, p, n) => g.getAttribLocation(obj(C, 'pr', p), m.cstr(n)));
  gl('glGetUniformLocation', 'i(ip)', (C, g, id, np) => { const p = obj(C, 'pr', id); if (!p) return -1; const n = m.cstr(np); if (n in p.LN) return p.LN[n]; const l = g.getUniformLocation(p, n); return p.LN[n] = l ? p.L.push(l) - 1 : -1; });
  const loc = (C, i) => i < 0 ? null : obj(C, 'pr', C.prog)?.L[i] || null;
  const getUniform = (name, view) => gl(name, 'v(iip)', (C, g, id, l, out) => { const p = obj(C, 'pr', id), u = p?.L[l]; if (!u) { C.err = 0x502; return; } const v = g.getUniform(p, u), a = view(); if (v !== null && typeof v === 'object') for (let i = 0; i < v.length; i++) a[(out >>> 2) + i] = num(v[i]); else a[out >>> 2] = num(v); });
  getUniform('glGetUniformfv', () => m.f32); getUniform('glGetUniformiv', () => m.i32); getUniform('glGetUniformuiv', () => m.u32);
  for (const [T, c, View] of [['f', 'f', Float32Array], ['i', 'i', Int32Array], ['ui', 'i', Uint32Array]]) for (const n of [1, 2, 3, 4]) {
    const f = `uniform${n}${T}`;
    gl(`glUniform${n}${T}`, `v(i${c.repeat(n)})`, (C, g, l, ...a) => { const u = loc(C, l); if (u) g[f](u, ...(T === 'ui' ? a.map(v => v >>> 0) : a)); });
    gl(`glUniform${n}${T}v`, 'v(iip)', (C, g, l, count, p) => { const u = loc(C, l); if (u && count > 0) g[f + 'v'](u, new View(m.memory.buffer, p, count * n)); });
  }
  for (const [name, size] of [['2', 4], ['3', 9], ['4', 16], ['2x3', 6], ['3x2', 6], ['2x4', 8], ['4x2', 8], ['3x4', 12], ['4x3', 12]]) gl(`glUniformMatrix${name}fv`, 'v(iiip)', (C, g, l, count, tr, p) => { const u = loc(C, l); if (u && count > 0) g[`uniformMatrix${name}fv`](u, !!(tr & 255), new Float32Array(m.memory.buffer, p, count * size)); });

  // ---- buffers ----
  gen('glGenBuffers', 'buf', 'createBuffer'); del('glDeleteBuffers', 'buf', 'deleteBuffer'); is('glIsBuffer', 'buf', 'isBuffer');
  // Version of a buffer's data (C.n.eb holds a copy) and of the WebGL object of each use.
  const wrote = (C, t) => { const id = shadow(C, t), b = id && C.buf.get(id); if (!id) return; C.n.vers ||= new Map(); const v = (C.n.vers.get(id) | 0) + 1; C.n.vers.set(id, v); const o = b && (b.el === (t === 0x8893) ? b : b.twin); if (o) o.ver = v; };
  const sync = (C, g, id, t, o) => { const v = C.n.vers?.get(id), d = C.n.eb.get(id); if (!v || !d || (o.ver | 0) >= v) return; g.bufferData(t, d, 0x88e8); o.ver = v; };
  gl('glBindBuffer', 'v(ii)', (C, g, t, id) => {
    let b = need(C, 'buf', id, 'createBuffer');
    // WebGL never lets one buffer be both index and vertex data (GL does, and engines recycle names): a twin per use.
    if (b && (t === 0x8892 || t === 0x8893)) { const el = t === 0x8893; if (b.el === undefined) b.el = el; else if (b.el !== el) { const twin = b.twin || (b.twin = g.createBuffer()); twin.el = el; twin.twin = b; const old = b; C.buf.set(id, b = twin); } }
    if (t === 0x8892) C.ab = id; else if (t === 0x8893) { C.eb = id; C.n.vao.eb = id; } else if (t === 0x88ec) C.n.pub = id; else if (t === 0x88eb) C.n.ppb = id;
    g.bindBuffer(t, b);
    if (b?.twin) sync(C, g, id, t, b);
  });
  // element array buffers are mirrored: client side vertex arrays need the largest index that is drawn
  const shadow = (C, t) => t === 0x8893 ? C.eb : t === 0x8892 ? C.ab : 0;
  gl('glBufferData', 'v(ippi)', (C, g, t, size, p, usage) => { wrote(C, t); if (p) g.bufferData(t, m.u8.subarray(p, p + size), usage); else g.bufferData(t, size, usage); const id = shadow(C, t); if (id) C.n.eb.set(id, p ? m.u8.slice(p, p + size) : new Uint8Array(size)); });
  gl('glBufferSubData', 'v(ippp)', (C, g, t, off, size, p) => { if (!size) return; wrote(C, t); g.bufferSubData(t, off, m.u8.subarray(p, p + size)); const d = C.n.eb.get(shadow(C, t)); if (d && off + size <= d.length) d.set(m.u8.subarray(p, p + size), off); });
  gl('glCopyBufferSubData', 'v(iippp)', (C, g, r, w, ro, wo, n) => g.copyBufferSubData(r, w, ro, wo, n));
  gl('glGetBufferParameteriv', 'v(iip)', (C, g, t, p, out) => wI(out, p === 0x88bc ? (C.n.maps.has(mk(C, t)) ? 1 : 0) : num(g.getBufferParameter(t, p))));
  gl('glGetBufferParameteri64v', 'v(iip)', (C, g, t, p, out) => { m.i64[out >>> 3] = BigInt(num(g.getBufferParameter(t, p))); });
  // A mapping belongs to the buffer, not to the target: engines map vertex and index data through the same one.
  const mk = (C, t) => shadow(C, t) || t;
  const mapRange = (C, g, t, off, len, access) => {
    if (C.n.maps.has(mk(C, t))) { C.err = 0x502; return 0; }
    const p = m.malloc(len || 1); if (!p) { C.err = 0x505; return 0; }
    if (!(access & 0xc)) { if (access & 1 && g.getBufferSubData) g.getBufferSubData(t, off, m.u8.subarray(p, p + len)); else m.u8.fill(0, p, p + len); }
    C.n.maps.set(mk(C, t), { p, off, len, access }); return p;
  };
  const writeBack = (C, g, t, x, off, len) => { if (!len) return; wrote(C, t); const d = m.u8.subarray(x.p + off, x.p + off + len); g.bufferSubData(t, x.off + off, d); const s = C.n.eb.get(shadow(C, t)); if (s && x.off + off + len <= s.length) s.set(d, x.off + off); };
  gl('glMapBufferRange', 'p(ippi)', mapRange);
  gl('glMapBufferOES', 'p(ii)', (C, g, t) => mapRange(C, g, t, 0, g.getBufferParameter(t, 0x8764), 2));
  gl('glFlushMappedBufferRange', 'v(ipp)', (C, g, t, off, len) => { const x = C.n.maps.get(mk(C, t)); if (x) writeBack(C, g, t, x, off, len); });
  gl('glUnmapBuffer', 'i(i)', (C, g, t) => { const x = C.n.maps.get(mk(C, t)); if (!x) { C.err = 0x502; return 0; } if (x.access & 2 && !(x.access & 0x10)) writeBack(C, g, t, x, 0, x.len); C.n.maps.delete(mk(C, t)); m.free(x.p); return 1; });
  alias('glUnmapBufferOES', 'glUnmapBuffer'); alias('glMapBufferRangeEXT', 'glMapBufferRange'); alias('glFlushMappedBufferRangeEXT', 'glFlushMappedBufferRange');
  gl('glGetBufferPointerv', 'v(iip)', (C, g, t, p, out) => m.setPtr(out, C.n.maps.get(mk(C, t))?.p || 0)); alias('glGetBufferPointervOES', 'glGetBufferPointerv');
  gl('glBindBufferBase', 'v(iii)', (C, g, t, i, id) => g.bindBufferBase(t, i, need(C, 'buf', id, 'createBuffer')));
  gl('glBindBufferRange', 'v(iiipp)', (C, g, t, i, id, off, size) => g.bindBufferRange(t, i, need(C, 'buf', id, 'createBuffer'), off, size));

  // ---- vertex attributes and drawing ----
  const TY = { 0x1400: 1, 0x1401: 1, 0x1402: 2, 0x1403: 2, 0x1404: 4, 0x1405: 4, 0x1406: 4, 0x140c: 4, 0x140b: 2, 0x8d61: 2 };
  const attr = (C, i) => { let a = C.n.vao.at.get(i); if (!a) C.n.vao.at.set(i, a = { on: false, buf: 0, ptr: 0, n: 4, ty: 0x1406, nz: false, st: 0, int: false, div: 0, vb: null }); return a; };
  const pointer = (C, g, i, n, ty, nz, st, p, int) => {
    const a = attr(C, i); Object.assign(a, { buf: C.ab, ptr: p, n, ty, nz, st, int });
    if (C.at[i]) C.at[i].ptr = null;
    if (C.ab) { if (int) g.vertexAttribIPointer(i, n, ty, st, p); else g.vertexAttribPointer(i, n, ty === 0x8d61 ? 0x140b : ty, nz, st, p); }
  };
  gl('glVertexAttribPointer', 'v(iiiiip)', (C, g, i, n, ty, nz, st, p) => pointer(C, g, i, n, ty, !!(nz & 255), st, p, false));
  gl('glVertexAttribIPointer', 'v(iiiip)', (C, g, i, n, ty, st, p) => pointer(C, g, i, n, ty, false, st, p, true));
  gl('glEnableVertexAttribArray', 'v(i)', (C, g, i) => { attr(C, i).on = true; if (C.at[i]) C.at[i].on = true; g.enableVertexAttribArray(i); });
  gl('glDisableVertexAttribArray', 'v(i)', (C, g, i) => { attr(C, i).on = false; if (C.at[i]) C.at[i].on = false; g.disableVertexAttribArray(i); });
  for (const n of [1, 2, 3, 4]) { gl(`glVertexAttrib${n}f`, `v(i${'f'.repeat(n)})`, (C, g, ...a) => g[`vertexAttrib${n}f`](...a)); gl(`glVertexAttrib${n}fv`, 'v(ip)', (C, g, i, p) => g[`vertexAttrib${n}fv`](i, new Float32Array(m.memory.buffer, p, n))); }
  gl('glVertexAttribI4i', 'v(iiiii)', (C, g, ...a) => g.vertexAttribI4i(...a)); gl('glVertexAttribI4ui', 'v(iiiii)', (C, g, ...a) => g.vertexAttribI4ui(...a));
  gl('glVertexAttribI4iv', 'v(ip)', (C, g, i, p) => g.vertexAttribI4iv(i, new Int32Array(m.memory.buffer, p, 4))); gl('glVertexAttribI4uiv', 'v(ip)', (C, g, i, p) => g.vertexAttribI4uiv(i, new Uint32Array(m.memory.buffer, p, 4)));
  gl('glGetVertexAttribiv', 'v(iip)', (C, g, i, p, out) => wI(out, p === 0x889f ? attr(C, i).buf : num(g.getVertexAttrib(i, p))));
  gl('glGetVertexAttribfv', 'v(iip)', (C, g, i, p, out) => { const v = g.getVertexAttrib(i, p); if (v !== null && typeof v === 'object' && v.length !== undefined) for (let k = 0; k < v.length; k++) wF(out + k * 4, v[k]); else wF(out, num(v)); });
  gl('glGetVertexAttribPointerv', 'v(iip)', (C, g, i, p, out) => m.setPtr(out, attr(C, i).ptr));
  const divisor = (C, g, i, d) => { attr(C, i).div = d; if (gl2(C)) g.vertexAttribDivisor(i, d); else g.getExtension('ANGLE_instanced_arrays')?.vertexAttribDivisorANGLE(i, d); };
  gl('glVertexAttribDivisor', 'v(ii)', divisor); alias('glVertexAttribDivisorEXT', 'glVertexAttribDivisor');
  const client = C => { for (const a of C.n.vao.at.values()) if (a.on && !a.buf && a.ptr) return true; return false; };
  // copies the client side arrays into buffers, as far as the draw call reads them
  const upload = (C, g, vertices, instances) => {
    for (const [i, a] of C.n.vao.at) {
      if (!a.on || a.buf || !a.ptr) continue;
      const count = a.div ? Math.ceil(instances / a.div) : vertices; if (count <= 0) continue;
      const size = a.ty === 0x8d9f || a.ty === 0x8368 ? 4 : (TY[a.ty] || 4) * a.n, st = a.st || size;
      let d = m.u8.subarray(a.ptr, a.ptr + st * (count - 1) + size), stride = st, ty = a.ty === 0x8d61 ? 0x140b : a.ty;
      if (stride > 255 || stride % (TY[a.ty] || 4)) { const t = new Uint8Array(size * count); for (let k = 0; k < count; k++) t.set(d.subarray(k * st, k * st + size), k * size); d = t; stride = size; }
      if (ty === 0x140c) { const f = new Float32Array(count * a.n), dv = new DataView(d.buffer, d.byteOffset, d.byteLength); for (let k = 0; k < count; k++) for (let c = 0; c < a.n; c++) f[k * a.n + c] = dv.getInt32(k * stride + c * 4, true) / 65536; d = f; stride = 0; ty = 0x1406; }
      a.vb ||= g.createBuffer(); g.bindBuffer(0x8892, a.vb); g.bufferData(0x8892, d, 0x88e0);
      if (a.int) g.vertexAttribIPointer(i, a.n, ty, stride, 0); else g.vertexAttribPointer(i, a.n, ty, a.nz, stride, 0);
    }
    g.bindBuffer(0x8892, obj(C, 'buf', C.ab));
  };
  const instanced = (C, g, name, ...a) => { if (gl2(C)) g[name](...a); else { const x = g.getExtension('ANGLE_instanced_arrays'); if (x) x[name + 'ANGLE'](...a); else C.err = 0x502; } };
  const drawArrays = (C, g, mode, first, count, instances) => {
    if (count <= 0 || instances === 0) return;
    if (client(C)) upload(C, g, first + count, instances ?? 1);
    if (instances === undefined) g.drawArrays(mode, first, count); else instanced(C, g, 'drawArraysInstanced', mode, first, count, instances);
  };
  const IDX = { 0x1401: Uint8Array, 0x1403: Uint16Array, 0x1405: Uint32Array };
  const largest = (b, off, count, T) => { if ((b.byteOffset + off) % T.BYTES_PER_ELEMENT) return 65535; const n = Math.min(count, (b.byteLength - off) / T.BYTES_PER_ELEMENT | 0), a = new T(b.buffer, b.byteOffset + off, n); let max = 0; for (let i = 0; i < n; i++) if (a[i] > max) max = a[i]; return max; };
  const drawElements = (C, g, mode, count, type, p, instances) => {
    if (count <= 0 || instances === 0) return; const T = IDX[type]; if (!T) { C.err = 0x500; return; }
    const local = !C.eb; let off = p;
    if (!local) { const b = C.buf.get(C.eb), o = b && (b.el ? b : b.twin); if (o?.twin) sync(C, g, C.eb, 0x8893, o); }
    if (client(C)) { const data = local ? m.u8 : C.n.eb.get(C.eb); upload(C, g, data ? largest(data, p, count, T) + 1 : 65536, instances ?? 1); }
    if (local) { const x = p % T.BYTES_PER_ELEMENT ? m.u8.slice(p, p + count * T.BYTES_PER_ELEMENT) : new Uint8Array(m.memory.buffer, p, count * T.BYTES_PER_ELEMENT); C.n.ib ||= g.createBuffer(); g.bindBuffer(0x8893, C.n.ib); g.bufferData(0x8893, x, 0x88e0); off = 0; }
    if (instances === undefined) g.drawElements(mode, count, type, off); else instanced(C, g, 'drawElementsInstanced', mode, count, type, off, instances);
    if (local) g.bindBuffer(0x8893, null);
  };
  const fixedArrays = (mode, first, count) => E().G1.glDrawArrays(mode, first, count);
  const fixedElements = (C, mode, count, type, p) => E().G1.glDrawElements(mode, count, type, C.eb ? p : m.u8.subarray(p));
  gl('glDrawArrays', 'v(iii)', (C, g, mode, first, count) => C.v2 ? drawArrays(C, g, mode, first, count) : fixedArrays(mode, first, count));
  gl('glDrawElements', 'v(iiip)', (C, g, mode, count, type, p) => C.v2 ? drawElements(C, g, mode, count, type, p) : fixedElements(C, mode, count, type, p));
  gl('glDrawRangeElements', 'v(iiiiip)', (C, g, mode, a, b, count, type, p) => drawElements(C, g, mode, count, type, p));
  gl('glDrawArraysInstanced', 'v(iiii)', drawArrays);
  gl('glDrawElementsInstanced', 'v(iiipi)', drawElements);
  alias('glDrawArraysInstancedEXT', 'glDrawArraysInstanced'); alias('glDrawElementsInstancedEXT', 'glDrawElementsInstanced');

  // ---- vertex array objects ----
  const vaoExt = C => gl2(C) ? C.g : (x => x && { createVertexArray: () => x.createVertexArrayOES(), bindVertexArray: v => x.bindVertexArrayOES(v), deleteVertexArray: v => x.deleteVertexArrayOES(v) })(C.g.getExtension('OES_vertex_array_object'));
  gl('glGenVertexArrays', 'v(ip)', (C, g, n, out) => { const x = vaoExt(C); for (let i = 0; i < n; i++) { const id = ++C.id; C.n.vaos.set(id, { at: new Map(), eb: 0, v: x?.createVertexArray() }); wI(out + i * 4, id); } });
  gl('glBindVertexArray', 'v(i)', (C, g, id) => { const s = C.n; if (!s.vao0 && !s.vao.v) s.vao0 = s.vao; const next = id ? s.vaos.get(id) : s.vao0; if (!next) { C.err = 0x502; return; } s.vao = next; C.eb = next.eb; vaoExt(C)?.bindVertexArray(next.v); });
  gl('glDeleteVertexArrays', 'v(ip)', (C, g, n, at) => { for (let i = 0; i < n; i++) { const id = m.u32[(at >>> 2) + i], v = C.n.vaos.get(id); if (!v) continue; if (C.n.vao === v) { C.n.vao = C.n.vao0; C.eb = C.n.vao.eb; vaoExt(C)?.bindVertexArray(null); } vaoExt(C)?.deleteVertexArray(v.v); C.n.vaos.delete(id); } });
  gl('glIsVertexArray', 'i(i)', (C, g, id) => C.n.vaos.has(id) ? 1 : 0);
  for (const n of ['glGenVertexArrays', 'glBindVertexArray', 'glDeleteVertexArrays', 'glIsVertexArray']) alias(n + 'OES', n);

  // ---- textures ----
  gen('glGenTextures', 'tex', 'createTexture'); del('glDeleteTextures', 'tex', 'deleteTexture'); is('glIsTexture', 'tex', 'isTexture');
  gl('glBindTexture', 'v(ii)', (C, g, t, id) => { const o = need(C, 'tex', id, 'createTexture'); if (t === 0x0de1 || t === 0x8d65) C.ff.bt[C.ff.act] = id; g.bindTexture(t === 0x8d65 ? 0x0de1 : t, o); });
  const texParam = (C, g, t, p, v) => { if (p === 0x8191 || p === 0x8b9d || p === 0x8d68) return; if (t === 0x8d65) t = 0x0de1; if (p === 0x84fe) { if (g.getExtension('EXT_texture_filter_anisotropic')) g.texParameterf(t, p, v); return; } g.texParameteri(t, p, v); };
  gl('glTexParameteri', 'v(iii)', texParam); gl('glTexParameterf', 'v(iif)', texParam);
  gl('glTexParameteriv', 'v(iip)', (C, g, t, p, at) => { if (p === 0x8b9d) { const q = obj(C, 'tex', C.ff.bt[C.ff.act]); if (q) q.crop = [0, 1, 2, 3].map(i => m.i32[(at >>> 2) + i]); return; } texParam(C, g, t, p, m.i32[at >>> 2]); });
  gl('glTexParameterfv', 'v(iip)', (C, g, t, p, at) => texParam(C, g, t, p, m.f32[at >>> 2]));
  gl('glGetTexParameteriv', 'v(iip)', (C, g, t, p, out) => wI(out, num(g.getTexParameter(t, p)))); gl('glGetTexParameterfv', 'v(iip)', (C, g, t, p, out) => wF(out, num(g.getTexParameter(t, p))));
  const COMPONENTS = { 0x1906: 1, 0x1909: 1, 0x190a: 2, 0x1907: 3, 0x1908: 4, 0x80e1: 4, 0x1903: 1, 0x8227: 2, 0x1902: 1, 0x84f9: 1, 0x8d94: 1, 0x8228: 2, 0x8d98: 3, 0x8d99: 4 };
  const PACKED = { 0x8363: 2, 0x8033: 2, 0x8034: 2, 0x84fa: 4, 0x8368: 4, 0x8c3b: 4, 0x8c3e: 4, 0x8dad: 8 };
  const VIEW = { 0x1400: Int8Array, 0x1401: Uint8Array, 0x1402: Int16Array, 0x1403: Uint16Array, 0x1404: Int32Array, 0x1405: Uint32Array, 0x1406: Float32Array, 0x140b: Uint16Array, 0x8d61: Uint16Array, 0x8363: Uint16Array, 0x8033: Uint16Array, 0x8034: Uint16Array, 0x84fa: Uint32Array, 0x8368: Uint32Array, 0x8c3b: Uint32Array, 0x8c3e: Uint32Array };
  const bytesPerPixel = (f, ty) => PACKED[ty] || (COMPONENTS[f] || 4) * (TY[ty] || 1);
  // the pixels of an upload as the typed view WebGL expects for this type
  const pixels = (C, p, w, h, d, f, ty) => {
    if (C.n.pub) return p; if (!p) return null;
    const T = VIEW[ty] || Uint8Array, u = C.n.unpack, row = Math.ceil((u.row || w) * bytesPerPixel(f, ty) / u.a) * u.a, size = row * ((u.h || h) * (d - 1) + h + u.sr) + u.sp * 8;
    const n = Math.min(size, m.memory.buffer.byteLength - p) / T.BYTES_PER_ELEMENT | 0;
    let v = p % T.BYTES_PER_ELEMENT ? new T(m.u8.slice(p, p + n * T.BYTES_PER_ELEMENT).buffer) : new T(m.memory.buffer, p, n);
    if (f === 0x80e1) { v = v.slice(); for (let i = 0; i + 3 < v.length; i += 4) { const r = v[i]; v[i] = v[i + 2]; v[i + 2] = r; } }
    return v;
  };
  // ES 2.0 passes unsized internal formats; WebGL 2 wants sized ones for float and depth textures
  const formats = (C, internal, f, ty) => {
    if (f === 0x80e1) f = 0x1908; if (internal === 0x80e1) internal = 0x1908; else if (internal === 0x93a1) internal = 0x8058;
    if (gl2(C)) {
      if (ty === 0x8d61) { ty = 0x140b; if (internal === 0x1908) internal = 0x881a; else if (internal === 0x1907) internal = 0x881b; }
      else if (ty === 0x1406) { if (internal === 0x1908) internal = 0x8814; else if (internal === 0x1907) internal = 0x8815; }
      if (internal === 0x1902) internal = ty === 0x1403 ? 0x81a5 : ty === 0x1406 ? 0x8cac : 0x81a6; else if (internal === 0x84f9) internal = 0x88f0;
    } else if (internal !== f && internal !== 0x1908 && internal !== 0x1907) internal = f;
    return [internal, f, ty];
  };
  const bound = C => obj(C, 'tex', C.ff.bt[C.ff.act]);
  const sized = (C, level, w, h) => { const q = bound(C); if (q && !level) { q.w = w; q.h = h; } };
  gl('glTexImage2D', 'v(iiiiiiiip)', (C, g, t, level, internal, w, h, border, f, ty, p) => {
    sized(C, level, w, h); const d = pixels(C, p, w, h, 1, f, ty), [i2, f2, t2] = formats(C, internal, f, ty);
    g.texImage2D(t, level, i2, w, h, border, f2, t2, d);
  });
  gl('glTexSubImage2D', 'v(iiiiiiiip)', (C, g, t, level, x, y, w, h, f, ty, p) => { const d = pixels(C, p, w, h, 1, f, ty), [, f2, t2] = formats(C, f, f, ty); g.texSubImage2D(t, level, x, y, w, h, f2, t2, d); });
  gl('glTexImage3D', 'v(iiiiiiiiip)', (C, g, t, level, internal, w, h, depth, border, f, ty, p) => { const d = pixels(C, p, w, h, depth, f, ty), [i2, f2, t2] = formats(C, internal, f, ty); g.texImage3D(t, level, i2, w, h, depth, border, f2, t2, d); });
  gl('glTexSubImage3D', 'v(iiiiiiiiiip)', (C, g, t, level, x, y, z, w, h, depth, f, ty, p) => { const d = pixels(C, p, w, h, depth, f, ty), [, f2, t2] = formats(C, f, f, ty); g.texSubImage3D(t, level, x, y, z, w, h, depth, f2, t2, d); });
  // ETC: the GPU formats where the browser has them, otherwise decoded to RGB(A)
  const etcTarget = (C, fmt) => {
    const g = C.g;
    if (g.getExtension('WEBGL_compressed_texture_etc')) return { native: fmt === 0x8d64 ? 0x9274 : fmt };
    if (fmt === 0x8d64 && g.getExtension('WEBGL_compressed_texture_etc1')) return { native: fmt };
    const ch = ETC_FORMATS[fmt][2], srgb = fmt === 0x9275 || fmt === 0x9277 || fmt === 0x9279, two = gl2(C);
    if (ch === 4) return { internal: two ? srgb ? 0x8c43 : 0x8058 : 0x1908, format: 0x1908 };
    if (ch === 3) return { internal: two ? srgb ? 0x8c41 : 0x8051 : 0x1907, format: 0x1907 };
    if (ch === 1) return two ? { internal: 0x8229, format: 0x1903 } : { internal: 0x1909, format: 0x1909 };
    return two ? { internal: 0x822b, format: 0x8227 } : { internal: 0x190a, format: 0x190a };
  };
  const tight = (C, fn) => { const g = C.g, u = C.n.unpack; g.pixelStorei(0xcf5, 1); if (gl2(C) && u.row) g.pixelStorei(0xcf2, 0); fn(); g.pixelStorei(0xcf5, u.a); if (gl2(C) && u.row) g.pixelStorei(0xcf2, u.row); };
  gl('glCompressedTexImage2D', 'v(iiiiiiip)', (C, g, t, level, fmt, w, h, border, size, p) => {
    if (!ETC_FORMATS[fmt]) { C.err = 0x500; return; }
    sized(C, level, w, h); const to = etcTarget(C, fmt), src = m.u8.subarray(p, p + size);
    if (to.native) g.compressedTexImage2D(t, level, to.native, w, h, border, src);
    else tight(C, () => g.texImage2D(t, level, to.internal, w, h, border, to.format, 0x1401, p ? etcDecode(src, fmt, w, h) : null));
  });
  gl('glCompressedTexSubImage2D', 'v(iiiiiiiip)', (C, g, t, level, x, y, w, h, fmt, size, p) => {
    if (!ETC_FORMATS[fmt]) { C.err = 0x500; return; }
    const to = etcTarget(C, fmt), src = m.u8.subarray(p, p + size);
    if (to.native) g.compressedTexSubImage2D(t, level, x, y, w, h, to.native, src);
    else tight(C, () => g.texSubImage2D(t, level, x, y, w, h, to.format, 0x1401, etcDecode(src, fmt, w, h)));
  });
  gl('glCompressedTexImage3D', 'v(iiiiiiiip)', C => { C.err = 0x500; }); gl('glCompressedTexSubImage3D', 'v(iiiiiiiiiip)', C => { C.err = 0x500; });
  gl('glCopyTexImage2D', 'v(iiiiiiii)', (C, g, ...a) => g.copyTexImage2D(...a)); gl('glCopyTexSubImage2D', 'v(iiiiiiii)', (C, g, ...a) => g.copyTexSubImage2D(...a));
  gl('glCopyTexSubImage3D', 'v(iiiiiiiii)', (C, g, ...a) => g.copyTexSubImage3D(...a));
  gl('glTexStorage2D', 'v(iiiii)', (C, g, t, levels, fmt, w, h) => { if (ETC_FORMATS[fmt]) { const to = etcTarget(C, fmt); fmt = to.native || to.internal; } sized(C, 0, w, h); g.texStorage2D(t, levels, fmt === 0x93a1 ? 0x8058 : fmt, w, h); });
  gl('glTexStorage3D', 'v(iiiiii)', (C, g, ...a) => g.texStorage3D(...a));
  gl('glReadPixels', 'v(iiiiiip)', (C, g, x, y, w, h, f, ty, p) => {
    if (C.n.ppb) { g.readPixels(x, y, w, h, f, ty, p); return; }
    const T = VIEW[ty] || Uint8Array, bgra = f === 0x80e1, n = w * h * bytesPerPixel(f, ty);
    const v = new T(m.memory.buffer, p, n / T.BYTES_PER_ELEMENT | 0); g.readPixels(x, y, w, h, bgra ? 0x1908 : f, ty, v);
    if (bgra) for (let i = 0; i < n; i += 4) { const r = v[i]; v[i] = v[i + 2]; v[i + 2] = r; }
  });

  // ---- framebuffers and renderbuffers ----
  gen('glGenFramebuffers', 'fb', 'createFramebuffer'); del('glDeleteFramebuffers', 'fb', 'deleteFramebuffer'); is('glIsFramebuffer', 'fb', 'isFramebuffer');
  gen('glGenRenderbuffers', 'rb', 'createRenderbuffer'); del('glDeleteRenderbuffers', 'rb', 'deleteRenderbuffer'); is('glIsRenderbuffer', 'rb', 'isRenderbuffer');
  gl('glBindFramebuffer', 'v(ii)', (C, g, t, id) => g.bindFramebuffer(t, need(C, 'fb', id, 'createFramebuffer')));
  gl('glBindRenderbuffer', 'v(ii)', (C, g, t, id) => g.bindRenderbuffer(t, need(C, 'rb', id, 'createRenderbuffer')));
  const rbFormat = (C, f) => gl2(C) ? f : f === 0x81a6 || f === 0x81a7 ? 0x81a5 : f === 0x88f0 ? 0x84f9 : f === 0x8058 || f === 0x8051 ? 0x8056 : f;
  gl('glRenderbufferStorage', 'v(iiii)', (C, g, t, f, w, h) => g.renderbufferStorage(t, rbFormat(C, f), w, h));
  gl('glRenderbufferStorageMultisample', 'v(iiiii)', (C, g, t, n, f, w, h) => g.renderbufferStorageMultisample(t, n, f, w, h));
  gl('glFramebufferTexture2D', 'v(iiiii)', (C, g, t, a, tt, id, level) => g.framebufferTexture2D(t, a, tt, obj(C, 'tex', id), level));
  gl('glFramebufferTextureLayer', 'v(iiiii)', (C, g, t, a, id, level, layer) => g.framebufferTextureLayer(t, a, obj(C, 'tex', id), level, layer));
  gl('glFramebufferRenderbuffer', 'v(iiii)', (C, g, t, a, kind, id) => g.framebufferRenderbuffer(t, a, kind, obj(C, 'rb', id)));
  gl('glCheckFramebufferStatus', 'i(i)', (C, g, t) => g.checkFramebufferStatus(t));
  gl('glGetRenderbufferParameteriv', 'v(iip)', (C, g, t, p, out) => wI(out, num(g.getRenderbufferParameter(t, p))));
  gl('glGetFramebufferAttachmentParameteriv', 'v(iiip)', (C, g, t, a, p, out) => wI(out, num(g.getFramebufferAttachmentParameter(t, a, p))));
  gl('glBlitFramebuffer', 'v(iiiiiiiiii)', (C, g, ...a) => g.blitFramebuffer(...a));
  gl('glReadBuffer', 'v(i)', (C, g, b) => g.readBuffer(b));
  const list = (n, p) => Array.from(new Uint32Array(m.memory.buffer, p, n));
  gl('glDrawBuffers', 'v(ip)', (C, g, n, p) => { if (gl2(C)) g.drawBuffers(list(n, p)); else g.getExtension('WEBGL_draw_buffers')?.drawBuffersWEBGL(list(n, p)); });
  gl('glInvalidateFramebuffer', 'v(iip)', (C, g, t, n, p) => { if (gl2(C)) g.invalidateFramebuffer(t, list(n, p)); });
  gl('glInvalidateSubFramebuffer', 'v(iipiiii)', () => { }); alias('glDiscardFramebufferEXT', 'glInvalidateFramebuffer');
  for (const [s, T] of [['iv', Int32Array], ['uiv', Uint32Array], ['fv', Float32Array]]) gl('glClearBuffer' + s, 'v(iip)', (C, g, b, i, p) => g['clearBuffer' + s](b, i, new T(m.memory.buffer, p, b === 0x1800 ? 4 : 1)));
  gl('glClearBufferfi', 'v(iifi)', (C, g, b, i, d, s) => g.clearBufferfi(b, i, d, s));

  // ---- ES 3.0 objects: uniform blocks, queries, samplers, sync, transform feedback ----
  gl('glGetUniformBlockIndex', 'i(ip)', (C, g, p, n) => g.getUniformBlockIndex(obj(C, 'pr', p), m.cstr(n)));
  gl('glUniformBlockBinding', 'v(iii)', (C, g, p, i, b) => g.uniformBlockBinding(obj(C, 'pr', p), i, b));
  gl('glGetActiveUniformBlockiv', 'v(iiip)', (C, g, id, i, n, out) => { const p = obj(C, 'pr', id); if (n === 0x8a41) { wI(out, g.getActiveUniformBlockName(p, i).length + 1); return; } const v = g.getActiveUniformBlockParameter(p, i, n); if (v !== null && typeof v === 'object') for (let k = 0; k < v.length; k++) wI(out + k * 4, v[k]); else wI(out, num(v)); });
  gl('glGetActiveUniformBlockName', 'v(iiipp)', (C, g, p, i, max, len, out) => cstrOut(g.getActiveUniformBlockName(obj(C, 'pr', p), i) || '', max, len, out));
  const names = (n, at) => Array.from({ length: n }, (_, i) => m.cstr(m.getPtr(at + i * m.psize)));
  gl('glGetUniformIndices', 'v(iipp)', (C, g, p, n, at, out) => (g.getUniformIndices(obj(C, 'pr', p), names(n, at)) || []).forEach((v, i) => wI(out + i * 4, v)));
  gl('glGetActiveUniformsiv', 'v(iipip)', (C, g, p, n, ids, name, out) => (g.getActiveUniforms(obj(C, 'pr', p), list(n, ids), name) || []).forEach((v, i) => wI(out + i * 4, num(v))));
  gl('glGetFragDataLocation', 'i(ip)', (C, g, p, n) => g.getFragDataLocation(obj(C, 'pr', p), m.cstr(n)));
  gl('glProgramParameteri', 'v(iii)', () => { }); gl('glGetProgramBinary', 'v(iippp)', C => { C.err = 0x502; }); gl('glProgramBinary', 'v(iipi)', C => { C.err = 0x500; });
  const named = (prefix, map, create, destroy) => {
    gl('glGen' + prefix, 'v(ip)', (C, g, n, out) => { for (let i = 0; i < n; i++) { const id = ++C.id; C.n[map].set(id, g[create]()); wI(out + i * 4, id); } });
    gl('glDelete' + prefix, 'v(ip)', (C, g, n, at) => { for (let i = 0; i < n; i++) { const id = m.u32[(at >>> 2) + i], o = C.n[map].get(id); if (o) g[destroy](o); C.n[map].delete(id); } });
  };
  named('Queries', 'q', 'createQuery', 'deleteQuery'); named('Samplers', 'smp', 'createSampler', 'deleteSampler'); named('TransformFeedbacks', 'tf', 'createTransformFeedback', 'deleteTransformFeedback');
  gl('glBeginQuery', 'v(ii)', (C, g, t, id) => g.beginQuery(t, C.n.q.get(id))); gl('glEndQuery', 'v(i)', (C, g, t) => g.endQuery(t));
  gl('glIsQuery', 'i(i)', (C, g, id) => C.n.q.has(id) ? 1 : 0); gl('glGetQueryiv', 'v(iip)', (C, g, t, p, out) => wI(out, num(g.getQuery(t, p))));
  gl('glGetQueryObjectuiv', 'v(iip)', (C, g, id, p, out) => wI(out, p === 0x8867 ? 1 : num(g.getQueryParameter(C.n.q.get(id), p))));
  gl('glBindSampler', 'v(ii)', (C, g, u, id) => g.bindSampler(u, C.n.smp.get(id) || null)); gl('glSamplerParameteri', 'v(iii)', (C, g, id, p, v) => g.samplerParameteri(C.n.smp.get(id), p, v)); gl('glSamplerParameterf', 'v(iif)', (C, g, id, p, v) => g.samplerParameterf(C.n.smp.get(id), p, v));
  gl('glSamplerParameteriv', 'v(iip)', (C, g, id, p, at) => g.samplerParameteri(C.n.smp.get(id), p, m.i32[at >>> 2])); gl('glSamplerParameterfv', 'v(iip)', (C, g, id, p, at) => g.samplerParameterf(C.n.smp.get(id), p, m.f32[at >>> 2]));
  // the drawing is ordered anyway, so a fence is signalled as soon as it is asked for
  gl('glFenceSync', 'p(ii)', C => { const id = ++C.n.syncId; C.n.sync.set(id, 1); return id; }); gl('glIsSync', 'i(p)', (C, g, s) => C.n.sync.has(s) ? 1 : 0);
  gl('glDeleteSync', 'v(p)', (C, g, s) => { C.n.sync.delete(s); }); gl('glClientWaitSync', 'i(pil)', () => 0x911a); gl('glWaitSync', 'v(pil)', () => { });
  gl('glGetSynciv', 'v(piipp)', (C, g, s, p, n, len, out) => { wI(out, p === 0x9114 ? 0x9119 : p === 0x9112 ? 0x9116 : p === 0x9113 ? 0x9117 : 0); if (len) wI(len, 1); });
  gl('glBindTransformFeedback', 'v(ii)', (C, g, t, id) => g.bindTransformFeedback(t, C.n.tf.get(id) || null)); gl('glIsTransformFeedback', 'i(i)', (C, g, id) => C.n.tf.has(id) ? 1 : 0);
  gl('glBeginTransformFeedback', 'v(i)', (C, g, p) => g.beginTransformFeedback(p)); gl('glEndTransformFeedback', 'v()', (C, g) => g.endTransformFeedback()); gl('glPauseTransformFeedback', 'v()', (C, g) => g.pauseTransformFeedback()); gl('glResumeTransformFeedback', 'v()', (C, g) => g.resumeTransformFeedback());
  gl('glTransformFeedbackVaryings', 'v(iipi)', (C, g, p, n, at, mode) => g.transformFeedbackVaryings(obj(C, 'pr', p), names(n, at), mode));
  gl('glGetTransformFeedbackVarying', 'v(iiipppp)', (C, g, p, i, max, len, size, type, out) => { const v = g.getTransformFeedbackVarying(obj(C, 'pr', p), i); if (v) { if (size) wI(size, v.size); if (type) wI(type, v.type); cstrOut(v.name, max, len, out); } });
  gl('glPointSize', 'v(f)', (C, g, v) => { C.ff.pt = v; });

  // ---- OpenGL ES 1.x: the fixed pipeline of gl.js ----
  // letters: i int, f float, a array argument (passed to gl.js as view and offset 0)
  const es1 = (sig, fns) => { for (const n of fns.split(' ')) def(n, 'v(' + sig.replace(/a/g, 'p') + ')', (...a) => { a.pop(); if (!cur()) return; const out = []; a.forEach((v, i) => { if (sig[i] === 'a') out.push(m.u8.subarray(v), 0); else out.push(v); }); E().G1[n](...out); }); };
  es1('i', 'glClientActiveTexture glEnableClientState glDisableClientState glMatrixMode glShadeModel glLogicOp glClearDepthx glPointSizex glLineWidthx');
  es1('', 'glLoadIdentity glPushMatrix glPopMatrix');
  es1('a', 'glLoadMatrixf glMultMatrixf glLoadMatrixx glMultMatrixx');
  es1('fff', 'glTranslatef glScalef glNormal3f'); es1('iii', 'glTranslatex glScalex glNormal3x');
  es1('ffff', 'glRotatef glColor4f'); es1('iiii', 'glRotatex glColor4x glColor4ub glClearColorx');
  es1('ffffff', 'glOrthof glFrustumf'); es1('iiiiii', 'glOrthox glFrustumx');
  es1('iffff', 'glMultiTexCoord4f'); es1('iiiii', 'glMultiTexCoord4x');
  es1('if', 'glAlphaFunc glFogf glLightModelf glPointParameterf'); es1('ii', 'glAlphaFuncx glFogx glLightModelx glDepthRangex glSampleCoveragex glPolygonOffsetx glPointParameterx');
  es1('ia', 'glClipPlanef glClipPlanex glFogfv glFogxv glLightModelfv glLightModelxv glPointParameterfv glPointParameterxv');
  es1('iif', 'glMaterialf glLightf glTexEnvf'); es1('iii', 'glMaterialx glLightx glTexEnvx glTexEnvi glTexParameterx');
  es1('iia', 'glMaterialfv glMaterialxv glLightfv glLightxv glTexEnvfv glTexEnviv glTexEnvxv glTexParameterxv');
  es1('iiiii', 'glDrawTexiOES glDrawTexsOES glDrawTexxOES'); es1('fffff', 'glDrawTexfOES');
  // vertex pointers: an offset into the bound buffer, or client memory
  const src = (C, p) => C.ab ? p : p ? m.u8.subarray(p) : 0;
  for (const n of ['glVertexPointer', 'glColorPointer', 'glTexCoordPointer']) gl(n, 'v(iiip)', (C, g, size, type, stride, p) => E().G1[n](size, type, stride, src(C, p)));
  gl('glNormalPointer', 'v(iip)', (C, g, type, stride, p) => E().G1.glNormalPointer(type, stride, src(C, p)));
  // names of the ES 1.1 extensions that engines ask for by their suffix
  for (const n of ['GenFramebuffers', 'BindFramebuffer', 'DeleteFramebuffers', 'FramebufferTexture2D', 'CheckFramebufferStatus', 'GenRenderbuffers', 'BindRenderbuffer', 'DeleteRenderbuffers', 'RenderbufferStorage', 'FramebufferRenderbuffer', 'Orthof', 'Frustumf', 'ClearDepthf', 'DepthRangef', 'BlendEquation', 'BlendFuncSeparate', 'BlendEquationSeparate', 'GenerateMipmap']) alias(`gl${n}OES`, 'gl' + n);

  installEgl(rt, def, cur, gl2);
}

function installEgl(rt, def, cur, gl2) {
  const vm = rt.vm, m = rt.machine, E = () => vm.egl;
  let error = 0x3000; const fail = (e, r = 0) => { error = e; return r; }, ok = (r = 1) => { error = 0x3000; return r; };
  const strings = new Map(), str = s => { let p = strings.get(s); if (!p) strings.set(s, p = m.str(s)); return p; };
  const contexts = new Map(), surfaces = new Map(); let next = 0x10;
  const config = (r, g, b, a, d, s) => ({ 0x3024: r, 0x3023: g, 0x3022: b, 0x3021: a, 0x3020: r + g + b + a, 0x3025: d, 0x3026: s, 0x302e: a ? 1 : g === 6 ? 4 : 2, 0x3027: 0x3038, 0x3033: 5, 0x3040: 0x45, 0x3042: 0x45, 0x302d: 1, 0x3029: 0, 0x302a: 4096, 0x302b: 4096 * 4096, 0x302c: 4096, 0x3031: 0, 0x3032: 0, 0x3034: 0x3038, 0x303b: 0, 0x303c: 4, 0x303d: 0, 0x303e: 0, 0x303f: 0x308e, 0x3142: 1 });
  const configs = [config(8, 8, 8, 8, 24, 8), config(8, 8, 8, 0, 24, 8), config(5, 6, 5, 0, 24, 8), config(5, 6, 5, 0, 16, 0), config(8, 8, 8, 8, 0, 0), config(8, 8, 8, 8, 16, 0), config(8, 8, 8, 0, 16, 0)];
  configs.forEach((c, i) => { c[0x3028] = i + 1; });
  const attribs = p => { const r = {}; if (p) for (let i = 0; i < 64; i += 2) { const k = m.i32[(p >>> 2) + i]; if (k === 0x3038) break; r[k] = m.i32[(p >>> 2) + i + 1]; } return r; };
  const writeConfigs = (list, out, size, count) => { if (out) { const n = Math.min(size, list.length); for (let i = 0; i < n; i++) m.setPtr(out + i * m.psize, list[i][0x3028]); if (count) m.i32[count >>> 2] = n; } else if (count) m.i32[count >>> 2] = list.length; return ok(); };
  def('eglGetDisplay', 'p(p)', () => ok(1)); def('eglInitialize', 'i(ppp)', (d, major, minor) => { if (major) m.i32[major >>> 2] = 1; if (minor) m.i32[minor >>> 2] = 4; return ok(); });
  def('eglTerminate', 'i(p)', () => ok()); def('eglBindAPI', 'i(i)', a => a === 0x30a0 ? ok() : fail(0x300c)); def('eglQueryAPI', 'i()', () => 0x30a0);
  def('eglGetError', 'i()', () => { const e = error; error = 0x3000; return e; });
  def('eglQueryString', 'p(pi)', (d, n) => str(n === 0x3053 ? 'DroidWeb' : n === 0x3054 ? '1.4 DroidWeb' : n === 0x3055 ? (d ? 'EGL_ANDROID_presentation_time' : '') : n === 0x308d ? 'OpenGL_ES' : ''));
  def('eglGetConfigs', 'i(ppip)', (d, out, size, count) => writeConfigs(configs, out, size, count));
  def('eglChooseConfig', 'i(pppip)', (d, list, out, size, count) => {
    const want = attribs(list), AT_LEAST = [0x3020, 0x3024, 0x3023, 0x3022, 0x3021, 0x3025, 0x3026, 0x3031, 0x3032];
    const fits = configs.filter(c => Object.entries(want).every(([k, v]) => { k = +k; if (v === -1) return true; if (k === 0x3028) return c[k] === v; if (AT_LEAST.includes(k)) return c[k] >= v; if (k === 0x3040 || k === 0x3033 || k === 0x3042) return (c[k] & v) === v; return true; }));
    // closest colour depth first, then the fewest depth and stencil bits beyond the request
    const extra = c => [0x3024, 0x3023, 0x3022, 0x3021].reduce((s, k) => s + (c[k] - Math.max(0, want[k] || 0)) * 100, 0) + c[0x3025] + c[0x3026];
    return writeConfigs(fits.sort((a, b) => extra(a) - extra(b)), out, size, count);
  });
  def('eglGetConfigAttrib', 'i(ppip)', (d, c, k, out) => { const x = configs[c - 1]; if (!x) return fail(0x3005); if (x[k] === undefined) return fail(0x3004); m.i32[out >>> 2] = x[k]; return ok(); });
  const addSurface = s => { const h = next++; surfaces.set(h, s); return ok(h); };
  def('eglCreateWindowSurface', 'p(pppp)', (d, c, win) => {
    const w = rt.windows?.get(win), s = w && E().win(w.surface); if (!s) return fail(0x300b);
    s.window = w; if (w.gw) { s.gw = w.gw; s.gh = w.gh; }
    return addSurface(s);
  });
  def('eglCreatePbufferSurface', 'p(ppp)', (d, c, list) => { const a = attribs(list), w = a[0x3057] || 1, h = a[0x3056] || 1; return addSurface({ w, h, bmp: { w, h } }); });
  def('eglCreatePixmapSurface', 'p(pppp)', () => fail(0x300a));
  def('eglDestroySurface', 'i(pp)', (d, s) => surfaces.delete(s) ? ok() : fail(0x300d));
  def('eglSurfaceAttrib', 'i(ppii)', () => ok());
  def('eglQuerySurface', 'i(ppip)', (d, h, k, out) => {
    const s = surfaces.get(h); if (!s) return fail(0x300d);
    m.i32[out >>> 2] = k === 0x3057 ? s.gw || (s.window ? s.bmp.w : s.w) : k === 0x3056 ? s.gh || (s.window ? s.bmp.h : s.h) : k === 0x3086 ? 0x3084 : k === 0x3093 ? 0x3095 : 0; return ok();
  });
  const addContext = x => { const h = next++; contexts.set(h, x); return ok(h); };
  def('eglCreateContext', 'p(pppp)', (d, c, share, list) => {
    const ver = attribs(list)[0x3098] || 1, other = share ? contexts.get(share) : null;
    if (share && !other) return fail(0x3006);
    // WebGL contexts cannot share objects, so a shared context is the same WebGL context
    let G = other?.c; if (!G) { G = E().mkCtx(); if (!G) return fail(0x3003); }
    if (ver >= 3 && !gl2(G)) return fail(0x3009);
    G.v2 = ver >= 2; G.ver = ver; vm.sys.sv = true;
    return addContext({ c: G, ver });
  });
  def('eglDestroyContext', 'i(pp)', (d, c) => contexts.delete(c) ? ok() : fail(0x3006));
  def('eglQueryContext', 'i(ppip)', (d, c, k, out) => { const x = contexts.get(c); if (!x) return fail(0x3006); m.i32[out >>> 2] = k === 0x3098 ? x.ver : k === 0x3097 ? 0x30a0 : k === 0x3086 ? 0x3084 : 0; return ok(); });
  def('eglMakeCurrent', 'i(pppp)', (d, draw, read, ctx) => {
    const t = vm.cur; if (!ctx) { t.nctx = null; return ok(); }
    const x = contexts.get(ctx), s = draw ? surfaces.get(draw) : null;
    if (!x) return fail(0x3006); if (draw && !s) return fail(0x300d);
    t.nctx = { c: x.c, s, ctx, draw, read }; E().use(s, x.c); return ok();
  });
  const handleOf = (map, test) => { for (const [h, v] of map) if (test(v)) return h; return 0; };
  // a context that Java code made current (GLSurfaceView) gets a handle when native code asks for it
  def('eglGetCurrentContext', 'p()', () => { const t = vm.cur; if (t.nctx) return t.nctx.ctx; if (t.nctx === null) return 0; const C = E().current; if (!C) return 0; return handleOf(contexts, x => x.c === C) || addContext({ c: C, ver: C.v2 ? 2 : 1 }); });
  def('eglGetCurrentSurface', 'p(i)', which => { const t = vm.cur; if (t.nctx) return which === 0x305a ? t.nctx.read : t.nctx.draw; const s = E().current?.s; if (!s || t.nctx === null) return 0; return handleOf(surfaces, x => x === s) || addSurface(s); });
  def('eglGetCurrentDisplay', 'p()', () => vm.cur.nctx || E().current ? 1 : 0);
  def('eglSwapInterval', 'i(pi)', () => ok()); def('eglWaitGL', 'i()', () => ok()); def('eglWaitNative', 'i(i)', () => ok()); def('eglWaitClient', 'i()', () => ok());
  def('eglReleaseThread', 'i()', () => { vm.cur.nctx = undefined; return ok(); });
  def('eglPresentationTimeANDROID', 'i(ppl)', () => ok());
  def('eglSwapBuffers', 'i(pp)', function* (d, h) {
    const s = surfaces.get(h); if (!s) return fail(0x300d);
    const C = cur(); if (!C) return fail(0x3006);
    if (s.window) {
      // a SurfaceView is opaque: whatever alpha the frame has does not let anything shine through
      const g = C.g, fb = g.getParameter(0x8ca6), mask = g.getParameter(0x0c23), cc = g.getParameter(0x0c22), sc = g.isEnabled(0x0c11);
      if (fb) g.bindFramebuffer(0x8d40, null); if (sc) g.disable(0x0c11); g.colorMask(false, false, false, true); g.clearColor(0, 0, 0, 1); g.clear(0x4000);
      g.colorMask(...mask); g.clearColor(...cc); if (sc) g.enable(0x0c11); if (fb) g.bindFramebuffer(0x8d40, fb);
    }
    rt.frames = (rt.frames | 0) + 1;
    yield* E().swap(s); return ok();
  });
  def('eglCopyBuffers', 'i(ppp)', () => fail(0x300a));
  def('eglCreateImageKHR', 'p(ppipp)', () => fail(0x300c)); def('eglDestroyImageKHR', 'i(pp)', () => ok());
  def('eglGetProcAddress', 'p(p)', p => { const n = m.cstr(p), f = /^(gl|egl)[A-Z]/.test(n) && rt.funcs.get(n); return f ? m.import(n, f) : 0; });
}
