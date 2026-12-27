// libOpenSLES, libaaudio and (failing) libmediandk for native code, on top of the PCM streams of media.js.
// Callbacks run on guest threads of the VM's cooperative scheduler. Buffers are handed to WebAudio ahead of
// time ("lead"), so a game that only yields 20 to 30 times per second still gets continuous sound.
import { Thread, NativeError } from './machine.js';
import { bindHost } from './bind.js';
import { Sink, pcmFloat, audioContext, sampleRate } from '../media.js';

const OK = 0, PARAMETER_INVALID = 2, BUFFER_INSUFFICIENT = 7, CONTENT_UNSUPPORTED = 9, UNSUPPORTED = 12;
const IIDS = ['NULL', 'ENGINE', 'ENGINECAPABILITIES', 'OBJECT', 'PLAY', 'BUFFERQUEUE', 'VOLUME', 'SEEK', 'PLAYBACKRATE', 'PREFETCHSTATUS', 'EFFECTSEND', 'ENVIRONMENTALREVERB', 'PRESETREVERB', 'EQUALIZER', 'BASSBOOST', 'VIRTUALIZER', 'RECORD', 'OUTPUTMIX', 'MUTESOLO', 'PITCH', 'RATEPITCH', 'ANDROIDSIMPLEBUFFERQUEUE', 'ANDROIDEFFECT', 'ANDROIDEFFECTSEND', 'ANDROIDEFFECTCAPABILITIES', 'ANDROIDCONFIGURATION', 'ANDROIDBUFFERQUEUESOURCE', 'ANDROIDACOUSTICECHOCANCELLATION', 'ANDROIDAUTOMATICGAINCONTROL', 'ANDROIDNOISESUPPRESSION', 'METADATAEXTRACTION', 'METADATATRAVERSAL', 'DEVICEVOLUME', 'AUDIODECODERCAPABILITIES', 'AUDIOENCODER', 'AUDIOENCODERCAPABILITIES', 'AUDIOIODEVICECAPABILITIES', 'DYNAMICINTERFACEMANAGEMENT', 'DYNAMICSOURCE', 'MIDIMESSAGE', 'MIDIMUTESOLO', 'MIDITEMPO', 'MIDITIME', 'LED', 'VIBRA', 'THREADSYNC', 'VISUALIZATION', '3DCOMMIT', '3DDOPPLER', '3DGROUPING', '3DLOCATION', '3DMACROSCOPIC', '3DSOURCE'];

export function installAudio(rt) {
  const vm = rt.vm, m = rt.machine;
  const PS = m.psize, getPtr = a => m.getPtr(a), setPtr = (a, v) => m.setPtr(a, v);
  const set32 = (a, v) => { if (a) m.u32[a >>> 2] = v; };
  const host = (name, sig, fn) => m.host(name, bindHost(vm, m, sig, fn));
  const def = (name, sig, fn) => rt.funcs.set(name, bindHost(vm, m, sig, fn));

  // A guest thread that serves one stream. step() returns a generator to run, or the time in ms to wait.
  const serve = (name, obj, step) => {
    if (obj.thread) { vm.kick(); return; }
    const th = new Thread(m, 1 << 18); obj.thread = th;
    rt.spawn(th, (function* () {
      try {
        while (!obj.dead && !vm.dead) {
          const r = step(th);
          if (typeof r === 'number') { const t = vm.cur; t.until = vm.now() + r; t.cond = () => obj.dead || obj.wake; yield; obj.wake = false; }
          else { yield* r; yield 'block'; } // let the other threads of the app run between two callbacks
        }
      } catch (e) { if (!(e instanceof NativeError)) throw e; vm.log('native', `${name}: ${e.message}`); }
      obj.thread = null; th.dispose();
    })(), name);
  };
  const wake = o => { o.wake = true; vm.kick(); };
  // How far sound is scheduled ahead: grows when the stream ran dry.
  const target = o => { if (o.sink.underruns > o.seen) { o.seen = o.sink.underruns; o.ahead = Math.min(.3, o.ahead + .03); } return o.ahead; };

  // ================= OpenSL ES =================
  const iidName = new Map();
  IIDS.forEach((n, i) => {
    const uuid = m.calloc(16), cell = m.calloc(8); m.u32[uuid >>> 2] = 0x8d97c260 + i; m.u32[(uuid >>> 2) + 1] = 0x11dbddd4; m.u32[(uuid >>> 2) + 2] = 0x02008f95 ^ i; m.u32[(uuid >>> 2) + 3] = 0x1bc9a5d5;
    setPtr(cell, uuid); iidName.set(uuid, n); rt.data.set('SL_IID_' + n, cell);
  });
  const itfs = new Map(); // interface pointer -> object
  const vtables = {};
  const self = h => { const o = itfs.get(h); if (!o) throw new NativeError('OpenSL ES: call on an invalid or destroyed interface'); return o; };
  // methods: [signature without the leading self, function(obj, ...args, itf, thread)] or null (unsupported)
  const vtable = (name, methods) => {
    const p = m.malloc(methods.length * PS);
    methods.forEach(([sig, fn], i) => setPtr(p + i * PS, host(`SL${name}#${i}`, `i(p${sig})`, (...a) => { const h = a[0], o = self(h); return fn(o, ...a.slice(1, -1), h, a[a.length - 1]) | 0; })));
    vtables[name] = p;
  };
  const stub = (sig = '', r = UNSUPPORTED) => [sig, () => r], done = (sig = '') => [sig, () => OK];
  const getter = value => ['p', (o, out) => { set32(out, value(o)); return OK; }];
  const itf = (o, name) => {
    let h = o.itfs.get(name); if (h) return h;
    h = m.calloc(2 * PS); setPtr(h, vtables[name]); o.itfs.set(name, h); itfs.set(h, o); return h;
  };
  const object = (kind, extra) => ({ kind, state: 1, itfs: new Map(), dead: false, ...extra });
  const give = (out, o) => { setPtr(out, itf(o, 'OBJECT')); return OK; };
  const destroy = o => {
    o.dead = true; stopPlayback(o); o.sink?.stop();
    for (const h of o.itfs.values()) { itfs.delete(h); setPtr(h, 0); }
    o.itfs.clear(); wake(o);
  };
  const supported = {
    engine: ['OBJECT', 'ENGINE', 'ENGINECAPABILITIES', 'ANDROIDCONFIGURATION'],
    mix: ['OBJECT', 'VOLUME', 'ENVIRONMENTALREVERB', 'PRESETREVERB', 'EQUALIZER', 'BASSBOOST', 'VIRTUALIZER', 'OUTPUTMIX'],
    player: ['OBJECT', 'PLAY', 'BUFFERQUEUE', 'ANDROIDSIMPLEBUFFERQUEUE', 'VOLUME', 'SEEK', 'PLAYBACKRATE', 'PREFETCHSTATUS', 'EFFECTSEND', 'MUTESOLO', 'ANDROIDCONFIGURATION']
  };
  vtable('OBJECT', [
    ['i', o => { o.state = 2; return o.failed || OK; }], ['i', o => { o.state = 2; return OK; }], getter(o => o.state),
    ['pp', (o, iid, out) => {
      let name = iidName.get(iid); if (name === 'ANDROIDSIMPLEBUFFERQUEUE' && !o.queue || name === 'BUFFERQUEUE' && !o.queue) name = null;
      if (!name || !supported[o.kind]?.includes(name) || name === 'ENGINECAPABILITIES' || name === 'OUTPUTMIX') { setPtr(out, 0); return UNSUPPORTED; }
      const v = name === 'ANDROIDSIMPLEBUFFERQUEUE' ? 'BUFFERQUEUE' : name === 'PRESETREVERB' || name === 'EQUALIZER' || name === 'BASSBOOST' || name === 'VIRTUALIZER' ? 'ENVIRONMENTALREVERB' : name;
      setPtr(out, itf(o, v)); return OK;
    }],
    done('pp'), ['', () => OK], ['', destroy], done('ii'), ['pp', (o, a, b) => { set32(a, 0); set32(b, 0); return OK; }], done('ipi')]);

  vtable('ENGINE', [
    stub('pi'), stub('pi'),
    ['pppipp', (o, out, src, snk, n, ids, req) => createPlayer(out, src, snk)],
    ['pppipp', (o, out) => { setPtr(out, 0); return UNSUPPORTED; }], // recording is not available
    stub('ppppppipp'), stub('pipp'), stub('pipp'),
    ['pipp', (o, out) => give(out, object('mix'))],
    stub('pppipp'), stub('pppipp'), stub('pp'), stub('pip'), stub('pp'), stub('ppp'), stub('pp')]);

  // ---- audio player ----
  const readSource = src => {
    const locator = getPtr(src), format = getPtr(src + PS), type = m.u32[locator >>> 2];
    if (type === 6 || type === 0x800007bd) {
      const r = { queue: true, buffers: Math.max(1, m.u32[(locator >>> 2) + 1]) }; if (!format) return null;
      const f = format >>> 2, kind = m.u32[f]; if (kind !== 2 && kind !== 4) return null;
      r.channels = m.u32[f + 1]; r.rate = Math.round(m.u32[f + 2] / 1000); const bits = m.u32[f + 3], container = m.u32[f + 4] || bits, repr = kind === 4 ? m.u32[f + 7] : 0;
      r.format = repr === 3 ? 3 : container === 8 ? 1 : container === 16 ? 2 : container === 24 ? 5 : 4;
      if (!(r.channels >= 1 && r.channels <= 8) || r.rate < 3000 || r.rate > 192000) return null;
      r.bytesPerFrame = r.channels * container / 8; return r;
    }
    if (type === 1) { // URI
      const uri = m.cstr(getPtr(locator + PS)) || '', path = uri.replace(/^file:\/\//, '');
      return { bytes: vm.fs.data(path) || null };
    }
    if (type === 0x800007bc) { // file descriptor with offset and length
      const fd = m.i32[(locator >>> 2) + 1], off = Number(m.i64[(locator + 8) >>> 3]), len = Number(m.i64[(locator + 16) >>> 3]);
      const f = rt.fds?.get(fd), d = f?.node ? f.node.d.subarray(0, f.node.len ?? f.node.d.length) : null;
      return { bytes: d ? d.subarray(off, len > 0 && len < d.length ? off + len : undefined) : null };
    }
    return null;
  };
  const createPlayer = (out, src, snk) => {
    setPtr(out, 0); const s = src && readSource(src); if (!s) { const l = src && getPtr(src), f = src && getPtr(src + PS); vm.log('native', `OpenSL ES: unsupported source, locator ${l ? m.u32[l >>> 2].toString(16) : 0} format ${f ? m.u32[f >>> 2] : 0}`); return CONTENT_UNSUPPORTED; }
    const o = object('player', { play: 1, queue: s.queue ? [] : null, playIndex: 0, ahead: .12, seen: 0, level: 0, mute: false, loop: false, events: 0, frames: 0, offset: 0 });
    if (s.queue) { Object.assign(o, { format: s.format, rate: s.rate, channels: s.channels, buffers: s.buffers, bytesPerFrame: s.bytesPerFrame }); o.sink = new Sink(s.rate, s.channels); }
    else {
      if (!s.bytes) { o.failed = CONTENT_UNSUPPORTED; } else {
        const c = audioContext(), copy = s.bytes.slice();
        c?.decodeAudioData(copy.buffer).then(b => { o.audio = b; if (!o.dead && o.play === 3) startFile(o); vm.kick(); }, () => vm.log('native', 'OpenSL ES: the audio file cannot be decoded'));
      }
    }
    return give(out, o);
  };
  const volume = o => o.mute ? 0 : Math.pow(10, o.level / 2000);
  const applyVolume = o => { o.sink?.setVolume(volume(o)); if (o.gain) o.gain.gain.value = volume(o); };
  // ---- files (URI and descriptor players) ----
  const filePosition = o => {
    if (!o.src) return o.offset; const d = o.audio.duration, x = o.offset + (audioContext().currentTime - o.startedAt) * (o.speed || 1);
    return o.loop ? x % d : Math.min(d, x);
  };
  const startFile = o => {
    const c = audioContext(); if (!c || !o.audio || o.src) return;
    const s = c.createBufferSource(), g = c.createGain(); s.buffer = o.audio; s.loop = o.loop; s.playbackRate.value = o.speed || 1; g.gain.value = volume(o); s.connect(g).connect(c.destination);
    s.onended = () => { if (o.src !== s) return; o.src = null; o.offset = 0; o.ended = true; serveEvents(o); }; s.start(0, o.offset % o.audio.duration); o.src = s; o.gain = g; o.startedAt = c.currentTime;
  };
  function stopPlayback(o) { if (o.src) { o.offset = filePosition(o); const s = o.src; o.src = null; try { s.stop(); } catch { } } }
  const serveEvents = o => {
    if (!o.playCallback || !(o.events & 1)) return;
    o.atEnd = true; o.ended = false;
    if (!o.thread) servePlayer(o); else wake(o);
  };
  const positionMs = o => Math.round((o.queue ? o.sink.position() / o.rate : filePosition(o)) * 1000);
  // ---- buffer queue ----
  const servePlayer = o => serve('OpenSL ES', o, th => {
    if (o.atEnd) { o.atEnd = false; return th.call(o.playCallback, [o.itfs.get('PLAY'), o.playContext, 1]); }
    if (o.play !== 3 || !o.queue?.length) return o.play === 3 && o.queue ? 20 : 500;
    const ahead = target(o), lead = o.sink.lead(); if (lead >= ahead) return Math.max(2, (lead - ahead) * 1000);
    const b = o.queue.shift(); o.playIndex++;
    o.sink.push(pcmFloat(m.u8.slice(b.ptr, b.ptr + b.size - b.size % o.bytesPerFrame), o.format));
    if (!o.callback) { if (!o.queue.length) o.sink.flush(); return 0; }
    return th.call(o.callback, [o.callbackItf, o.context]);
  });
  vtable('PLAY', [
    ['i', (o, state) => {
      if (state < 1 || state > 3) return PARAMETER_INVALID; const was = o.play; o.play = state;
      if (o.queue) {
        if (state !== 3 && was === 3) { const p = o.sink.position(); o.sink.stop(); o.sink.total = o.sink.played = p; }
        if (state === 1) o.sink.reset();
        if (state === 3) { audioContext(); servePlayer(o); }
      } else { if (state === 3) startFile(o); else stopPlayback(o); if (state === 1) o.offset = 0; }
      wake(o); return OK;
    }],
    getter(o => o.play), getter(o => o.audio ? o.audio.duration * 1000 | 0 : -1), getter(positionMs),
    ['pp', (o, cb, context) => { o.playCallback = cb; o.playContext = context; return OK; }],
    ['i', (o, mask) => { o.events = mask; return OK; }], getter(o => o.events), done('i'), done(), getter(() => 0), done('i'), getter(() => 1000)]);
  vtable('BUFFERQUEUE', [
    ['pi', (o, ptr, size) => {
      if (!ptr || size <= 0) return PARAMETER_INVALID; if (o.queue.length >= o.buffers) return BUFFER_INSUFFICIENT;
      o.queue.push({ ptr, size }); if (o.play === 3) wake(o); return OK;
    }],
    ['', o => { o.queue.length = 0; const p = o.sink.position(); o.sink.stop(); o.sink.total = o.sink.played = p; return OK; }],
    ['p', (o, out) => { set32(out, o.queue.length); set32(out + 4, o.playIndex); return OK; }],
    ['pp', (o, cb, context, h) => { o.callback = cb; o.context = context; o.callbackItf = h; return OK; }]]);
  vtable('VOLUME', [
    ['i', (o, level) => { o.level = level << 16 >> 16; applyVolume(o); return OK; }],
    ['p', (o, out) => { m.i16[out >>> 1] = o.level || 0; return OK; }], ['p', (o, out) => { m.i16[out >>> 1] = 0; return OK; }],
    ['i', (o, mute) => { o.mute = !!(mute & 255); applyVolume(o); return OK; }], ['p', (o, out) => { m.u8[out] = o.mute ? 1 : 0; return OK; }],
    done('i'), ['p', (o, out) => { m.u8[out] = 0; return OK; }], done('i'), ['p', (o, out) => { m.i16[out >>> 1] = 0; return OK; }]]);
  vtable('SEEK', [
    ['ii', (o, ms) => { if (o.queue) return UNSUPPORTED; const on = !!o.src; stopPlayback(o); o.offset = (ms >>> 0) / 1000; if (on) startFile(o); return OK; }],
    ['iii', (o, on) => { o.loop = !!(on & 255); if (o.src) o.src.loop = o.loop; return OK; }],
    ['ppp', (o, on, start, end) => { m.u8[on] = o.loop ? 1 : 0; set32(start, 0); set32(end, -1); return OK; }]]);
  vtable('PLAYBACKRATE', [
    ['i', (o, rate) => { const r = (rate << 16 >> 16) / 1000; if (!(r > 0)) return PARAMETER_INVALID; o.speed = r; if (o.sink) o.sink.speed = r; if (o.src) o.src.playbackRate.value = r; return OK; }],
    ['p', (o, out) => { m.i16[out >>> 1] = Math.round((o.speed || 1) * 1000); return OK; }], done('i'), getter(() => 0), ['ip', (o, r, out) => { set32(out, 0); return OK; }],
    ['ipppp', (o, i, min, max, step, caps) => { if (i) return PARAMETER_INVALID; m.i16[min >>> 1] = 500; m.i16[max >>> 1] = 2000; m.i16[step >>> 1] = 0; set32(caps, 0); return OK; }]]);
  vtable('PREFETCHSTATUS', [getter(o => o.queue || o.audio ? 2 : 1), ['p', (o, out) => { m.i16[out >>> 1] = 1000; return OK; }], done('pp'), done('i'), getter(() => 0), done('i'), ['p', (o, out) => { m.i16[out >>> 1] = 100; return OK; }]]);
  vtable('ANDROIDCONFIGURATION', [done('ppi'), ['ppp', (o, key, size, value) => { set32(size, 4); set32(value, 0); return OK; }], stub('ip'), stub('i')]);
  vtable('EFFECTSEND', [done('pii'), done('pp'), done('i'), getter(() => 0), done('pi'), getter(() => 0)]);
  vtable('MUTESOLO', [done('ii'), ['ip', (o, c, out) => { m.u8[out] = 0; return OK; }], done('ii'), ['ip', (o, c, out) => { m.u8[out] = 0; return OK; }], ['p', (o, out) => { m.u8[out] = o.channels || 2; return OK; }]]);
  // reverb and equalizer settings are accepted, the sound is not filtered
  vtable('ENVIRONMENTALREVERB', Array.from({ length: 32 }, () => stub('', OK)));

  def('slCreateEngine', 'i(pipipp)', out => give(out, object('engine')));
  def('slQueryNumSupportedEngineInterfaces', 'i(p)', out => { set32(out, 2); return OK; });
  def('slQuerySupportedEngineInterfaces', 'i(ip)', () => UNSUPPORTED);

  // ================= AAudio =================
  const builders = new Map(), streams = new Map(), text = new Map();
  const cstring = s => text.get(s) || text.set(s, m.str(s)).get(s);
  const ERR_ILLEGAL = -898, ERR_UNAVAILABLE = -889;
  const S = h => streams.get(h), B = h => builders.get(h);
  def('AAudio_createStreamBuilder', 'i(p)', out => { const h = m.malloc(16); builders.set(h, { rate: 0, channels: 2, format: 0, direction: 0, capacity: 0, perFrames: 0, sharing: 1, performance: 10, device: 0 }); setPtr(out, h); return 0; });
  for (const [name, key] of [['DeviceId', 'device'], ['SampleRate', 'rate'], ['ChannelCount', 'channels'], ['SamplesPerFrame', 'channels'], ['Format', 'format'], ['SharingMode', 'sharing'], ['Direction', 'direction'], ['BufferCapacityInFrames', 'capacity'], ['PerformanceMode', 'performance'], ['FramesPerDataCallback', 'perFrames'], ['Usage', 'usage'], ['ContentType', 'content'], ['InputPreset', 'preset'], ['SessionId', 'session']])
    def('AAudioStreamBuilder_set' + name, 'v(pi)', (h, v) => { B(h)[key] = v; });
  def('AAudioStreamBuilder_setDataCallback', 'v(ppp)', (h, cb, user) => { Object.assign(B(h), { callback: cb, user }); });
  def('AAudioStreamBuilder_setErrorCallback', 'v(ppp)', () => { });
  def('AAudioStreamBuilder_delete', 'i(p)', h => { builders.delete(h); m.free(h); return 0; });
  def('AAudioStreamBuilder_openStream', 'i(pp)', (h, out) => {
    const b = B(h); setPtr(out, 0); if (b.direction !== 0) return ERR_UNAVAILABLE; // no recording
    const o = { ...b, rate: b.rate || sampleRate(), channels: b.channels || 2, format: b.format || 1, state: 2, dead: false, ahead: .12, seen: 0, framesWritten: 0 };
    o.burst = o.perFrames || Math.round(o.rate / 100); o.size = o.capacity || Math.round(o.rate * .2); o.sink = new Sink(o.rate, o.channels); o.handle = m.malloc(16); streams.set(o.handle, o); setPtr(out, o.handle); audioContext(); return 0;
  });
  const serveStream = o => serve('AAudio', o, th => {
    if (o.state !== 4 || !o.callback) return 500;
    const ahead = target(o), lead = o.sink.lead(); if (lead >= ahead) return Math.max(2, (lead - ahead) * 1000);
    const bytes = o.burst * o.channels * (o.format === 2 ? 4 : 2); o.buffer ||= m.calloc(bytes);
    return (function* () {
      const r = yield* th.call(o.callback, [o.handle, o.user, o.buffer, o.burst]);
      if (o.dead) return; o.sink.push(pcmFloat(m.u8.slice(o.buffer, o.buffer + bytes), o.format === 2 ? 3 : 2)); o.framesWritten += o.burst;
      if (r.w === 1) { o.state = 10; o.sink.flush(); }
    })();
  });
  const setState = (h, state) => { const o = S(h); if (!o) return ERR_ILLEGAL; o.state = state; if (state === 4) { if (o.callback) serveStream(o); } else if (state !== 10) { const p = o.sink.position(); o.sink.stop(); o.sink.total = o.sink.played = p; } else o.sink.flush(); wake(o); return 0; };
  def('AAudioStream_requestStart', 'i(p)', h => setState(h, 4)); def('AAudioStream_requestPause', 'i(p)', h => setState(h, 6)); def('AAudioStream_requestFlush', 'i(p)', h => setState(h, 8)); def('AAudioStream_requestStop', 'i(p)', h => setState(h, 10));
  def('AAudioStream_close', 'i(p)', h => { const o = S(h); if (!o) return ERR_ILLEGAL; o.dead = true; o.sink.stop(); streams.delete(h); wake(o); return 0; });
  function* sleepFor(ms) { const t = vm.cur; t.until = vm.now() + ms; t.cond = () => false; yield; }
  def('AAudioStream_write', 'i(ppil)', function* (h, buf, frames, timeoutNs) {
    const o = S(h); if (!o) return ERR_ILLEGAL;
    let lead = o.sink.lead(), room = Math.floor((o.ahead - lead) * o.rate);
    if (room < frames && timeoutNs > 0n && vm.cur !== vm.main) { yield* sleepFor(Math.min(Number(timeoutNs) / 1e6, (frames - room) / o.rate * 1000)); room = Math.floor((o.ahead - o.sink.lead()) * o.rate); }
    const n = timeoutNs > 0n ? frames : Math.max(0, Math.min(frames, room)), bytes = n * o.channels * (o.format === 2 ? 4 : 2);
    if (n) { o.sink.push(pcmFloat(m.u8.slice(buf, buf + bytes), o.format === 2 ? 3 : 2)); o.framesWritten += n; }
    return n;
  });
  def('AAudioStream_read', 'i(ppil)', () => ERR_UNAVAILABLE);
  def('AAudioStream_waitForStateChange', 'i(pipl)', (h, state, out) => { const o = S(h); if (!o) return ERR_ILLEGAL; set32(out, o.state); return 0; });
  for (const [name, fn] of [['getState', o => o.state], ['getSampleRate', o => o.rate], ['getChannelCount', o => o.channels], ['getSamplesPerFrame', o => o.channels], ['getFormat', o => o.format], ['getFramesPerBurst', o => o.burst], ['getFramesPerDataCallback', o => o.perFrames], ['getBufferSizeInFrames', o => o.size], ['getBufferCapacityInFrames', o => Math.max(o.size, o.capacity)], ['getXRunCount', o => o.sink.underruns], ['getDeviceId', o => o.device || 1], ['getSharingMode', o => o.sharing], ['getDirection', o => o.direction], ['getPerformanceMode', o => o.performance], ['getSessionId', () => -1]])
    def('AAudioStream_' + name, 'i(p)', h => S(h) ? fn(S(h)) : ERR_ILLEGAL);
  def('AAudioStream_setBufferSizeInFrames', 'i(pi)', (h, n) => { const o = S(h); if (!o) return ERR_ILLEGAL; return o.size = Math.max(o.burst, Math.min(n, Math.round(o.rate / 2))); });
  def('AAudioStream_getFramesWritten', 'l(p)', h => BigInt(S(h)?.framesWritten || 0));
  def('AAudioStream_getFramesRead', 'l(p)', h => BigInt(S(h)?.sink.position() || 0));
  def('AAudioStream_getTimestamp', 'i(pipp)', (h, clock, frame, time) => { const o = S(h); if (!o || o.state !== 4) return ERR_ILLEGAL; m.i64[frame >>> 3] = BigInt(o.sink.position()); m.i64[time >>> 3] = BigInt(Math.round((clock === 1 ? performance.now() + 100000 : Date.now()) * 1e6)); return 0; });
  def('AAudio_convertResultToText', 'p(i)', r => cstring('AAUDIO_RESULT_' + r)); def('AAudio_convertStreamStateToText', 'p(i)', r => cstring('AAUDIO_STREAM_STATE_' + r));

  // ================= libmediandk: there is no native codec, creation fails =================
  for (const n of ['AMediaCodec_createDecoderByType', 'AMediaCodec_createEncoderByType', 'AMediaCodec_createCodecByName', 'AMediaExtractor_new', 'AMediaFormat_new', 'AMediaMuxer_new', 'AMediaDrm_createByUUID', 'AMediaCrypto_new']) def(n, 'p()', () => 0);
  for (const n of ['AMediaCodec_delete', 'AMediaExtractor_delete', 'AMediaFormat_delete', 'AMediaMuxer_delete']) def(n, 'i(p)', () => 0);
  for (const n of ['AMediaExtractor_setDataSource', 'AMediaExtractor_setDataSourceFd', 'AMediaCodec_configure', 'AMediaCodec_start']) def(n, 'i(p)', () => -10000);
}
