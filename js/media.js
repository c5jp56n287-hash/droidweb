// MediaPlayer, SoundPool, AudioTrack and ToneGenerator through WebAudio / <audio>.
let AC; const ctx = () => { if (!AC) AC = new (globalThis.AudioContext || globalThis.webkitAudioContext)(); if (AC.state !== 'running') AC.resume?.().catch(() => { }); return AC; };
export const unlockAudio = () => { try { ctx(); } catch { } };
export const audioContext = () => { try { return ctx(); } catch { return null; } };
export const sampleRate = () => AC?.sampleRate || 44100;

// A continuous PCM output stream on top of WebAudio, used by AudioTrack, OpenSL ES and AAudio.
// Input is interleaved float; blocks are collected to ~20 ms and scheduled back to back. While the AudioContext
// may not run yet (iPad Safari before the first touch) time passes on the system clock, so producers never stall.
export class Sink {
  constructor(rate, ch) { this.rate = rate; this.ch = Math.max(1, ch); this.live = new Set(); this.pend = []; this.pf = 0; this.total = 0; this.next = 0; this.speed = 1; this.volume = 1; this.played = 0; this.underruns = 0; this.run = null; this.g = null; }
  clock() {
    const c = audioContext(), run = !!c && c.state === 'running';
    if (run !== this.run) { if (this.run !== null) this.next = 0; this.run = run; }
    return run ? c.currentTime : performance.now() / 1000;
  }
  // seconds of sound that are accepted but not yet played
  lead() { const now = this.clock(); return Math.max(0, this.next - now) + this.pf / this.rate / this.speed; }
  push(data) {
    const fr = data.length / this.ch | 0; if (!fr) return;
    this.pend.push(data); this.pf += fr; this.total += fr;
    if (this.pf >= this.rate * .02 || this.next - this.clock() < .04) this.flush(); else this.timer ||= setTimeout(() => this.flush(), 15);
  }
  flush() {
    clearTimeout(this.timer); this.timer = 0; const fr = this.pf; if (!fr) return;
    const pend = this.pend; this.pend = []; this.pf = 0;
    const now = this.clock(), dur = fr / this.rate / this.speed;
    if (this.next < now) { if (this.next && now - this.next < .5) this.underruns++; this.next = now + (this.run ? .02 : 0); }
    if (this.run) try {
      const c = AC, ch = Math.min(8, this.ch), b = c.createBuffer(ch, fr, this.rate);
      for (let k = 0; k < ch; k++) { const q = b.getChannelData(k); let i = 0; for (const d of pend) for (let j = k; j < d.length; j += this.ch) q[i++] = d[j]; }
      const s = c.createBufferSource(); s.buffer = b; s.playbackRate.value = this.speed; s.connect(this.node()); this.live.add(s); s.onended = () => { this.live.delete(s); s.disconnect(); }; s.start(this.next);
    } catch (e) { if (!this.broken) { this.broken = true; console.warn('audio output', e); } }
    this.next += dur;
  }
  node() { if (!this.g) { this.g = AC.createGain(); this.g.gain.value = this.volume; this.g.connect(AC.destination); } return this.g; }
  setVolume(v) { this.volume = Math.max(0, Math.min(4, v)); if (this.g) this.g.gain.value = this.volume; }
  setRate(r) { if (r > 0) this.speed = r / this.rate; }
  // number of frames that have been heard
  position() { const p = Math.round(this.total - this.lead() * this.rate * this.speed); if (p > this.played) this.played = p; return this.played; }
  stop() { clearTimeout(this.timer); this.timer = 0; for (const s of this.live) try { s.stop(); } catch { } this.live.clear(); this.pend = []; this.pf = 0; this.next = 0; }
  reset() { this.stop(); this.total = 0; this.played = 0; }
}
// interleaved float samples from PCM bytes; format: 1 = 8 bit, 2 = 16 bit, 3 = float, 4 = 32 bit, 5 = packed 24 bit
export function pcmFloat(bytes, format) {
  const size = format === 1 ? 1 : format === 2 ? 2 : format === 5 ? 3 : 4, n = bytes.length / size | 0, out = new Float32Array(n), v = new DataView(bytes.buffer, bytes.byteOffset, n * size);
  if (format === 1) for (let i = 0; i < n; i++) out[i] = (v.getUint8(i) - 128) / 128;
  else if (format === 2) for (let i = 0; i < n; i++) out[i] = v.getInt16(i * 2, true) / 32768;
  else if (format === 3) for (let i = 0; i < n; i++) out[i] = v.getFloat32(i * 4, true);
  else if (format === 5) for (let i = 0; i < n; i++) out[i] = ((v.getUint8(i * 3) | v.getUint8(i * 3 + 1) << 8 | v.getInt8(i * 3 + 2) << 16)) / 8388608;
  else for (let i = 0; i < n; i++) out[i] = v.getInt32(i * 4, true) / 2147483648;
  return out;
}
export function installMedia(vm) {
  const R = (c, t) => vm.register(c, t), M = 'android/media/', ev = (c, me, w, a = 0, b = 0) => { if (vm.dead || !me) return; vm.scall(M + c, 'postEventFromNative(Ljava/lang/Object;IIILjava/lang/Object;)V', me.wr, w, a, b, 0); }, P = o => o.n || (o.n = {}), all = vm.sounds = new Set(), num = v => Number(v), fdb = (fd, off, len) => { const d = vm.fdAll(fd); off = num(off); len = num(len); return d.slice(off, len > 0 && len < 2 ** 40 ? off + len : undefined); };
  const load = (o, u8) => { const p = P(o), a = new Audio(URL.createObjectURL(new Blob([u8]))); p.a = a; a.preload = 'auto'; a.loop = !!p.loop; a.volume = p.vol ?? 1; all.add(a); a.onended = () => { if (p.next && p.next.a) p.next.a.play().catch(() => { }); ev('MediaPlayer', p, 2); }; a.onerror = () => { ev('MediaPlayer', p, 100, 1, -1010); }; };
  R(M + 'MediaPlayer', { native_init: () => { }, native_setup: (o, wr) => { o.n = { wr }; vm.set(o, 'mNativeContext', 1n); /* EventHandler drops all events while this is 0 */ }, native_finalize: () => { }, '_setDataSource(Ljava/io/FileDescriptor;JJ)V': (o, fd, a, n) => load(o, fdb(fd, a, n)), getPlaybackParams: o => { const q = vm.new(M + 'PlaybackParams'); vm.call(q, 'setSpeed(F)Landroid/media/PlaybackParams;', vm.rt.f2i(P(o).speed ?? 1)); return q; }, setPlaybackParams: (o, q) => { const p = P(o); try { p.speed = vm.rt.i2f(vm.call(q, 'getSpeed()F')); } catch { p.speed = 1; } if (p.a && p.speed > 0) p.a.playbackRate = p.speed; }, nativeSetDataSource: (o, b, u) => { if (/^https?:/.test(u)) vm.throwNew('java/io/IOException', 'Kein Netzwerk im Emulator: ' + u); const d = vm.fs.data(u.replace(/^file:\/\//, '')); if (!d) vm.throwNew('java/io/IOException', 'setDataSource failed: ' + u); load(o, d); }, _prepare: o => { ev('MediaPlayer', P(o), 1); }, prepareAsync: o => { const p = P(o), a = p.a; let k = false; const f = () => { if (!k) { k = true; ev('MediaPlayer', p, 1); } }; if (!a) return; if (a.readyState >= 1) setTimeout(f, 0); else a.onloadedmetadata = f; }, _start: o => { const p = P(o); p.on = true; p.a?.play().catch(() => { }); }, _pause: o => { P(o).a?.pause(); }, _stop: o => { P(o).a?.pause(); }, isPlaying: o => { const a = P(o).a; return !!a && !a.paused && !a.ended; }, seekTo: (o, ms) => { const p = P(o); if (p.a) p.a.currentTime = ms / 1000; ev('MediaPlayer', p, 4); }, getCurrentPosition: o => (P(o).a?.currentTime || 0) * 1000 | 0, getDuration: o => { const d = P(o).a?.duration; return d && isFinite(d) ? d * 1000 | 0 : 0; }, setNextMediaPlayer: (o, n) => { P(o).next = n === 0 ? null : P(n); }, _release: o => { const a = P(o).a; if (a) { a.pause(); all.delete(a); URL.revokeObjectURL(a.src); } P(o).a = null; }, _reset: o => { const a = P(o).a; if (a) { a.pause(); all.delete(a); } P(o).a = null; }, setLooping: (o, l) => { P(o).loop = !!l; if (P(o).a) P(o).a.loop = !!l; }, isLooping: o => !!P(o).loop, _setVolume: (o, l, r) => { P(o).vol = Math.min(1, Math.max(0, Math.max(vm.rt.i2f(l), vm.rt.i2f(r)))); if (P(o).a) P(o).a.volume = P(o).vol; }, getVideoWidth: () => 0, getVideoHeight: () => 0, setAudioSessionId: () => { }, getAudioSessionId: () => 1, _setAudioStreamType: () => { }, _setVideoSurface: () => { }, native_invoke: () => 0, setParameter: () => true, native_setMetadataFilter: () => 0, native_getMetadata: () => false });
  const pool = (o, id) => P(o).st?.get(id); R(M + 'SoundPool', { native_setup: (o, wr, n) => { o.n = { wr, s: new Map(), st: new Map(), id: 0, max: n }; return 0; }, _load: (o, fd, a, n) => { const p = P(o), id = ++p.id; p.s.set(id, null); const b = fdb(fd, a, n); ctx().decodeAudioData(b.buffer).then(d => { p.s.set(id, d); ev('SoundPool', p, 1, id, 0); vm.kick(); }, () => ev('SoundPool', p, 1, id, 1)); return id; }, unload: (o, i) => P(o).s.delete(i), _play: (o, id, l, r, pr, loop, rate) => { const p = P(o), b = p.s.get(id); if (!b) return 0; const c = ctx(), s = c.createBufferSource(), g = c.createGain(); s.buffer = b; s.loop = loop !== 0; s.playbackRate.value = vm.rt.i2f(rate) || 1; g.gain.value = Math.max(vm.rt.i2f(l), vm.rt.i2f(r)); s.connect(g).connect(c.destination); s.start(); const k = ++p.id; p.st.set(k, { s, g }); s.onended = () => p.st.delete(k); return k; }, pause: (o, i) => { const x = pool(o, i); if (x) x.s.playbackRate.value = 0; }, resume: (o, i) => { const x = pool(o, i); if (x) x.s.playbackRate.value = 1; }, stop: (o, i) => { pool(o, i)?.s.stop(); }, autoPause: () => { }, autoResume: () => { }, setPriority: () => { }, setLoop: (o, i, l) => { const x = pool(o, i); if (x) x.s.loop = l !== 0; }, setRate: (o, i, r) => { const x = pool(o, i); if (x) x.s.playbackRate.value = vm.rt.i2f(r); }, _setVolume: (o, i, l, r) => { const x = pool(o, i); if (x) x.g.gain.value = Math.max(vm.rt.i2f(l), vm.rt.i2f(r)); }, native_release: o => { if (o.n?.st) for (const x of o.n.st.values()) x.s.stop(); } });
  // AudioTrack. Java formats: 2 = 16 bit, 3 = 8 bit, 4 = float. Mode 0 = static, 1 = stream.
  const at = o => o.n, post = (p, what, a = 0) => { if (!vm.dead && p.wr) ev('AudioTrack', p, what, a, 0); };
  const sleepWorker = function* (ms) { if (vm.cur === vm.main || ms <= 0) return; const t = vm.cur; t.until = vm.now() + ms; t.cond = () => false; yield; };
  // samples: Float32Array (interleaved), returns the number of samples taken
  const write = function* (p, samples, blocking, byteOffset) {
    const fr = samples.length / p.ch | 0; if (fr <= 0) return 0;
    if (p.mode === 0) { // static: the data is stored and played by play()
      const at0 = byteOffset / p.bps | 0, k = Math.max(0, Math.min(samples.length, p.data.length - at0)); p.data.set(samples.subarray(0, k), at0); return k;
    }
    const s = p.sink, target = Math.min(.35, Math.max(.12, p.frames / p.rate));
    if (!p.playing) { const room = Math.max(0, p.frames - p.queuedFrames), take = Math.min(fr, room); if (take) { p.queued.push(samples.slice(0, take * p.ch)); p.queuedFrames += take; } return take * p.ch; }
    let take = fr;
    if (!blocking) take = Math.max(0, Math.min(fr, (target - s.lead()) * p.rate | 0));
    if (take) s.push(take === fr ? samples : samples.subarray(0, take * p.ch));
    if (blocking) yield* sleepWorker((s.lead() - target) * 1000);
    return take * p.ch;
  };
  const position = p => {
    if (p.mode === 0) {
      if (!p.playing) return p.head | 0;
      const len = p.data.length / p.ch, x = p.head + (p.sink.clock() - p.t0) * p.rate * p.sink.speed, lp = p.loop;
      if (lp && x >= lp.end) { const n = Math.floor((x - lp.start) / (lp.end - lp.start)); if (lp.count < 0 || n <= lp.count) return lp.start + (x - lp.start) % (lp.end - lp.start) | 0; return Math.min(len, x - lp.count * (lp.end - lp.start)) | 0; }
      return Math.min(len, x) | 0;
    }
    return p.sink.position() | 0;
  };
  // marker and periodic position notifications
  const watch = p => {
    clearInterval(p.timer); p.timer = 0; if (!p.playing || !p.marker && !p.period) return; let last = position(p);
    p.timer = setInterval(() => { if (vm.dead || !p.playing) { clearInterval(p.timer); return; } const x = position(p); if (p.marker && last < p.marker && x >= p.marker) post(p, 3); if (p.period && Math.floor(x / p.period) > Math.floor(last / p.period)) post(p, 4); last = x; vm.kick(); }, 20);
  };
  const stopStatic = p => { if (p.src) { try { p.src.stop(); } catch { } p.src = null; } };
  const halt = (p, keep) => { if (!p.playing) return; const x = position(p); p.playing = false; clearInterval(p.timer); if (p.mode === 0) { stopStatic(p); p.head = keep ? x : 0; } else { p.sink.stop(); if (keep) p.sink.total = p.sink.played = x; else p.sink.reset(); } };
  R(M + 'AudioTrack', {
    native_setup: (o, wr, attr, rate, mask, index, fmt, size, mode, ses) => {
      let ch = 0; for (let m = mask || index; m; m &= m - 1) ch++; ch = Math.max(1, ch); const bps = fmt === 3 ? 1 : fmt === 4 ? 4 : 2;
      o.n = { wr, rate, ch, fmt, bps, mode, sink: new Sink(rate, ch), frames: Math.max(1, size / (ch * bps) | 0), queued: [], queuedFrames: 0, head: 0, data: mode === 0 ? new Float32Array(size / bps | 0) : null, playing: false };
      audioContext(); if (ses !== 0) ses.d[0] = ses.d[0] || 1; return 0;
    },
    native_finalize: () => { }, native_release: o => { const p = at(o); if (p?.sink) { halt(p); p.sink.stop(); p.wr = null; } },
    native_start: o => {
      const p = at(o); if (p.playing) return; p.playing = true;
      if (p.mode === 0) {
        const c = audioContext(); p.t0 = p.sink.clock();
        if (p.sink.run && p.data.length) { const b = c.createBuffer(p.ch, p.data.length / p.ch | 0, p.rate); for (let k = 0; k < p.ch; k++) { const q = b.getChannelData(k); for (let i = 0; i < q.length; i++) q[i] = p.data[i * p.ch + k]; } const s = c.createBufferSource(); s.buffer = b; s.playbackRate.value = p.sink.speed; if (p.loop) { s.loop = true; s.loopStart = p.loop.start / p.rate; s.loopEnd = p.loop.end / p.rate; if (p.loop.count >= 0) s.stop(c.currentTime + (p.loop.count * (p.loop.end - p.loop.start) + b.length - p.head) / p.rate / p.sink.speed); } s.connect(p.sink.node()); s.start(0, p.head / p.rate); p.src = s; }
      } else { for (const d of p.queued.splice(0)) p.sink.push(d); p.queuedFrames = 0; }
      watch(p);
    },
    native_stop: o => { const p = at(o); if (p.mode === 1 && p.playing) { /* a stream plays out what was written */ p.playing = false; p.sink.flush(); clearInterval(p.timer); } else halt(p); },
    native_pause: o => halt(at(o), true),
    native_flush: o => { const p = at(o); if (p.mode === 1 && !p.playing) { p.queued = []; p.queuedFrames = 0; p.sink.reset(); } },
    native_write_byte: function* (o, a, off, n, format, blocking) { const p = at(o); if (n <= 0) return 0; const u = new Uint8Array(a.d.buffer, a.d.byteOffset + off, n), f = p.fmt === 3 ? 1 : p.fmt === 4 ? 3 : 2; return (yield* write(p, pcmFloat(u, f), blocking, off)) * p.bps; },
    native_write_native_bytes: function* (o, buf, pos, n, format, blocking) { const p = at(o); if (n <= 0) return 0; const m = vm.native?.machine; let u;
      if (vm.native && m) { const a = vm.native.bufferAddress?.(buf); if (a) u = m.u8.slice(a + pos, a + pos + n); }
      if (!u) { const arr = vm.call(buf, 'array()[B'); u = new Uint8Array(arr.d.buffer, arr.d.byteOffset + vm.call(buf, 'arrayOffset()I') + pos, n); }
      return (yield* write(p, pcmFloat(u, p.fmt === 3 ? 1 : p.fmt === 4 ? 3 : 2), blocking, 0)) * p.bps; },
    native_write_short: function* (o, a, off, n, format, blocking) { const d = new Float32Array(Math.max(0, n)); for (let i = 0; i < n; i++) d[i] = a.d[off + i] / 32768; return yield* write(at(o), d, blocking, off * 2); },
    native_write_float: function* (o, a, off, n, format, blocking) { return yield* write(at(o), a.fl.slice(off, off + n), blocking, off * 4); },
    native_reload_static: o => { const p = at(o); if (p.playing) return -38; p.head = 0; return 0; }, native_get_native_frame_count: o => at(o).frames, native_get_latency: () => 100,
    native_setVolume: (o, l, r) => { at(o).sink.setVolume(Math.max(vm.rt.i2f(l), vm.rt.i2f(r))); }, native_setAuxEffectSendLevel: () => 0, native_attachAuxEffect: () => 0, native_setOutputDevice: () => true, native_getRoutedDeviceId: () => 0, native_enableDeviceCallback: () => { }, native_disableDeviceCallback: () => { },
    native_set_playback_rate: (o, r) => { at(o).sink.setRate(r); return 0; }, native_get_playback_rate: o => Math.round(at(o).rate * at(o).sink.speed),
    native_get_position: o => position(at(o)), native_set_position: (o, x) => { const p = at(o); if (p.playing) return -38; p.head = x; return 0; },
    native_get_timestamp: () => -12, // ERROR_INVALID_OPERATION: callers then use the playback head position
    native_set_loop: (o, start, end, count) => { at(o).loop = count ? { start, end, count } : null; return 0; },
    native_set_marker_pos: (o, x) => { const p = at(o); p.marker = x; watch(p); return 0; }, native_get_marker_pos: o => at(o).marker | 0,
    native_set_pos_update_period: (o, x) => { const p = at(o); p.period = x; watch(p); return 0; }, native_get_pos_update_period: o => at(o).period | 0,
    native_get_output_sample_rate: () => sampleRate(), native_get_min_buff_size: (rate, ch, fmt) => { const bytes = ch * (fmt === 3 ? 1 : fmt === 4 ? 4 : 2); return Math.max(1024, Math.ceil(rate * .04)) * bytes; } });
  const DTMF = [[941, 1336], [697, 1209], [697, 1336], [697, 1477], [770, 1209], [770, 1336], [770, 1477], [852, 1209], [852, 1336], [852, 1477], [941, 1209], [941, 1477]]; R(M + 'ToneGenerator', { native_setup: (o, s, v) => { o.n = { v: v / 100 }; }, native_finalize: () => { }, release: () => { }, startTone: (o, t, ms) => { const c = ctx(), g = c.createGain(); g.gain.value = .15 * o.n.v; g.connect(c.destination); const f = DTMF[t] || [t === 24 ? 1200 : 400]; const n = ms > 0 ? ms / 1000 : .15; o.n.l = f.map(q => { const s = c.createOscillator(); s.frequency.value = q; s.connect(g); s.start(); s.stop(c.currentTime + n); return s; }); return true; }, stopTone: o => { for (const s of o.n.l || []) try { s.stop(); } catch { } }, getAudioSessionId: () => 1 });
  // Audio effects: settings are kept and reported back, the sound itself is not filtered.
  const EQ = '0bed4300-ddd6-11db-8f34-0002a5d5c51b', PRESETS = ['Normal', 'Classical', 'Dance', 'Flat', 'Folk', 'Heavy Metal', 'Hip Hop', 'Jazz', 'Pop', 'Rock'], FREQ = [60000, 230000, 910000, 3600000, 14000000];
  const view = a => new DataView(a.d.buffer, a.d.byteOffset, a.d.byteLength), answer = (a, size, vals) => { const v = view(a); vals.forEach((x, i) => size === 2 ? v.setInt16(i * 2, x, true) : v.setInt32(i * 4, x, true)); return vals.length * size; };
  R(M + 'audiofx/AudioEffect', { native_init: () => { }, native_finalize: () => { }, native_release: () => { }, native_setup: (o, wr, type, uuid, prio, ses, id, desc) => { o.n = { eq: type.toLowerCase() === EQ, on: false, preset: 0, level: FREQ.map(() => 0), strength: 0 }; id.d[0] = 1; desc.d[0] = vm.new(M + 'audiofx/AudioEffect$Descriptor', '(' + 'Ljava/lang/String;'.repeat(5) + ')V', type, uuid, 'Insert', 'DroidWeb effect', 'DroidWeb'); return 0; }, native_setEnabled: (o, on) => { P(o).on = !!on; return 0; }, native_getEnabled: o => P(o).on, native_hasControl: () => true, native_command: () => 0, native_query_effects: () => vm.arr(`L${M}audiofx/AudioEffect$Descriptor;`, []), native_query_pre_processing: () => vm.arr(`L${M}audiofx/AudioEffect$Descriptor;`, []),
    native_getParameter: (o, psize, param, vsize, value) => { const e = P(o), v = view(param), k = v.getInt32(0, true), a = psize > 4 ? v.getInt32(4, true) : 0; if (!e.eq) return k === 0 ? answer(value, 4, [1]) : answer(value, 2, [e.strength]); if (k === 8) { const n = PRESETS[a] || ''; value.d.fill(0); for (let i = 0; i < n.length; i++) value.d[i] = n.charCodeAt(i); return n.length + 1; } if (k === 3) return answer(value, 4, [FREQ[a] || 0]); if (k === 4) return answer(value, 4, [(FREQ[a] || 0) / 2, (FREQ[a] || 0) * 2]); const s = { 0: [FREQ.length], 1: [-1500, 1500], 2: [e.level[a] || 0], 5: [Math.max(0, FREQ.findIndex(f => a <= f * 2))], 6: [e.preset], 7: [PRESETS.length] }[k]; return s ? answer(value, 2, s) : -4; },
    native_setParameter: (o, psize, param, vsize, value) => { const e = P(o), v = view(param), k = v.getInt32(0, true), a = psize > 4 ? v.getInt32(4, true) : 0, x = vsize >= 2 ? view(value).getInt16(0, true) : 0; if (!e.eq) e.strength = x; else if (k === 2) { e.level[a] = x; e.preset = -1; } else if (k === 6) e.preset = x; return 0; } });
  R(M + 'audiofx/Visualizer', { getCaptureSizeRange: () => vm.arr('I', [128, 1024]), getMaxCaptureRate: () => 20000, native_init: () => { }, native_setup: o => { o.n = { size: 1024, on: false }; return 0; }, native_finalize: () => { }, native_release: () => { }, native_setEnabled: (o, on) => { P(o).on = !!on; return 0; }, native_getEnabled: o => P(o).on, native_getCaptureSize: o => P(o).size, native_setCaptureSize: (o, n) => { P(o).size = n; return 0; }, native_getSamplingRate: () => 44100000, native_setScalingMode: () => 0, native_getScalingMode: () => 0, native_setMeasurementMode: () => 0, native_getMeasurementMode: () => 0, native_setPeriodicCapture: () => 0, native_getWaveForm: (o, b) => { b.d.fill(-128); return 0; }, native_getFft: (o, b) => { b.d.fill(0); return 0; }, native_getPeakRms: () => 0 });
  // Metadata: only what can be read from the bytes without a decoder (WAV length); tags come from content://media.
  const wavMs = d => { if (!d || d.length < 44 || String.fromCharCode(...d.subarray(0, 4)) !== 'RIFF') return null; const v = new DataView(d.buffer, d.byteOffset, d.byteLength), rate = v.getUint32(28, true); return rate ? String(Math.floor((d.length - 44) * 1000 / rate)) : null; };
  R(M + 'MediaMetadataRetriever', { native_init: () => { }, native_setup: o => { o.n = {}; }, native_finalize: () => { }, release: () => { }, '_setDataSource(Landroid/os/IBinder;Ljava/lang/String;[Ljava/lang/String;[Ljava/lang/String;)V': (o, h, path) => { P(o).d = vm.fs.data(String(path).replace(/^file:\/\//, '')); }, 'setDataSource(Ljava/io/FileDescriptor;JJ)V': (o, fd, off, len) => { P(o).d = fdb(fd, off, len); }, extractMetadata: (o, key) => key === 9 ? wavMs(P(o).d) ?? 0 : 0, getEmbeddedPicture: () => 0, _getFrameAtTime: () => 0 });
  R(M + 'AudioSystem', { newAudioSessionId: () => 1, getPrimaryOutputSamplingRate: () => sampleRate(), getPrimaryOutputFrameCount: () => 1024, getOutputLatency: () => 100, native_register_dynamic_policy_callback: () => { }, getParameters: () => '', isStreamActive: () => false, getMasterVolume: () => 1, getStreamVolumeIndex: () => 7 });
}
