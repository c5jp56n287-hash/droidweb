// Sockets for the emulator: the Posix socket calls of libcore on top of the WebSocket tunnel of serve.mjs.
// Without the tunnel (another static server, --offline, Node tests) everything behaves as a device without network.
// Blocking calls yield in worker threads; on the main thread they raise NetworkOnMainThreadException.

const ERRNO = { EPERM: 1, EIO: 5, EBADF: 9, EAGAIN: 11, EACCES: 13, EINVAL: 22, ENOSYS: 38, EPIPE: 32, EADDRINUSE: 98, ENETUNREACH: 101, ECONNRESET: 104, ENOTCONN: 107, ETIMEDOUT: 110, ECONNREFUSED: 111, EHOSTUNREACH: 113, EINPROGRESS: 115 };
export const NET_CONSTANTS = {
  ...ERRNO, SOL_SOCKET: 1, SO_REUSEADDR: 2, SO_ERROR: 4, SO_BROADCAST: 6, SO_SNDBUF: 7, SO_RCVBUF: 8, SO_KEEPALIVE: 9, SO_OOBINLINE: 10, SO_LINGER: 13, SO_RCVTIMEO: 20, SO_SNDTIMEO: 21, SO_BINDTODEVICE: 25,
  IPPROTO_IP: 0, IPPROTO_ICMP: 1, IPPROTO_TCP: 6, IPPROTO_UDP: 17, IPPROTO_IPV6: 41, IPPROTO_ICMPV6: 58, IP_TOS: 1, IP_MULTICAST_IF: 32, IP_MULTICAST_TTL: 33, IP_MULTICAST_LOOP: 34, IPV6_MULTICAST_IF: 17, IPV6_MULTICAST_HOPS: 18, IPV6_MULTICAST_LOOP: 19, IPV6_TCLASS: 67, TCP_NODELAY: 1,
  SHUT_RD: 0, SHUT_WR: 1, SHUT_RDWR: 2, POLLPRI: 2, POLLERR: 8, POLLHUP: 16, POLLNVAL: 32, MSG_OOB: 1, MSG_PEEK: 2, FIONREAD: 0x541b,
  EAI_AGAIN: 2, EAI_FAIL: 4, EAI_NONAME: 8, AI_PASSIVE: 1, AI_CANONNAME: 2, AI_NUMERICHOST: 4, AI_ADDRCONFIG: 1024, NI_NUMERICHOST: 2, NI_NAMEREQD: 4,
};

// ---- is there a tunnel? Only the page served by serve.mjs on localhost can have one. ----
export const net = { state: 'off', lan: false };
if (typeof location !== 'undefined' && /^https?:$/.test(location.protocol) && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) {
  net.state = 'probing';
  fetch('/_net/status', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(j => { net.lan = !!j?.lan; net.state = j?.net ? 'on' : 'off'; }).catch(() => { net.state = 'off'; });
}
const tunnel = () => { const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/_net`); ws.binaryType = 'arraybuffer'; return ws; };

// ---- addresses ----
const ip4 = s => { const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s); if (!m) return null; const b = m.slice(1).map(Number); return b.every(x => x < 256) ? b : null; };
const ip6 = s => {
  s = s.replace(/^\[|\]$/g, '').split('%')[0]; if (!s.includes(':')) return null; const t = /(\d+\.\d+\.\d+\.\d+)$/.exec(s); if (t) { const q = ip4(t[1]); if (!q) return null; s = s.slice(0, t.index) + (q[0] << 8 | q[1]).toString(16) + ':' + (q[2] << 8 | q[3]).toString(16); }
  const [a, b, c] = s.split('::'); if (c !== undefined) return null; const h = a ? a.split(':') : [], u = b ? b.split(':') : [], n = 8 - h.length - u.length; if (b === undefined ? n !== 0 : n < 1) return null;
  const w = [...h, ...Array(b === undefined ? 0 : n).fill('0'), ...u]; if (!w.every(x => /^[0-9a-f]{1,4}$/i.test(x))) return null; return w.flatMap(x => [parseInt(x, 16) >> 8, parseInt(x, 16) & 255]);
};
const bytesOf = s => ip4(s) || ip6(s);
const textOf = b => { const u = Array.from(b, x => x & 255); if (u.length === 4) return u.join('.'); const w = []; for (let i = 0; i < 16; i += 2) w.push((u[i] << 8 | u[i + 1]).toString(16)); return w.join(':'); };

export function installNet(vm, { P, fds, mkfd, err }) {
  const live = new Set(); vm.netClose = () => { for (const s of [...live]) s.close(); };
  const utf = new TextEncoder(), isMain = () => vm.cur === vm.main;
  const sockOf = o => o === 0 ? null : fds.get(vm.get(o, 'descriptor'))?.sock || null;
  const fail = (fn, code) => err(fn, code in ERRNO ? code : 'EIO');
  const onMain = () => { if (isMain()) vm.throwNew('android/os/NetworkOnMainThreadException', undefined); vm.log('[Netz] Blockierender Netzwerkaufruf an dieser Stelle nicht möglich (Reflection oder statischer Initialisierer).'); err('io', 'EIO'); };
  // Parks the current green thread until cond() holds; false after `ms` (0 = no limit).
  const wait = function* (cond, ms) { const t = vm.cur, end = ms > 0 ? vm.now() + ms : Infinity; while (!cond()) { if (vm.now() >= end) return false; t.cond = cond; t.until = end; yield; } t.until = Infinity; return true; };
  const jaddr = (ip, name) => vm.scall('java/net/InetAddress', 'getByAddress(Ljava/lang/String;[B)Ljava/net/InetAddress;', name || 0, vm.arr('B', Int8Array.from(bytesOf(ip) || [0, 0, 0, 0])));
  const jsock = (ip, port) => vm.new('java/net/InetSocketAddress', '(Ljava/net/InetAddress;I)V', jaddr(ip), port);
  const addrOf = a => { const ip = textOf(vm.get(a, 'ipaddress').d); let name = vm.get(a, 'hostName'); if (name && bytesOf(name)) name = 0; return { ip, host: name || null }; };
  const gai = () => { throw vm.new('android/system/GaiException', '(Ljava/lang/String;I)V', 'android_getaddrinfo', 7); };

  class Sock {
    constructor(stream) { Object.assign(this, { stream, ws: null, state: 'new', rx: [], rxLen: 0, eof: false, error: 0, soError: 0, fl: 2, rcvTimeo: 0, sndTimeo: 0, opts: new Map(), linger: null, local: ['0.0.0.0', 0], peer: null, unacked: 0, control: null, rd: false, wr: false }); live.add(this); }
    open(host, ip, port, timeout) {
      this.state = 'connecting'; this.peer = [ip, port];
      const ws = this.ws = tunnel();
      ws.onopen = () => ws.send(JSON.stringify({ op: 'connect', host, ip, port, timeout }));
      ws.onmessage = e => {
        if (vm.dead) return this.close();
        if (typeof e.data !== 'string') { this.rx.push(new Uint8Array(e.data)); this.rxLen += e.data.byteLength; }
        else {
          const m = JSON.parse(e.data);
          if (m.t === 'open') { this.state = 'open'; if (m.local) this.local = [m.local.replace(/^::ffff:/, ''), m.lport]; }
          else if (m.t === 'eof') this.eof = true;
          else if (m.t === 'tls') this.control = m;
          else if (m.t === 'error') { if (m.code === 'EACCES') vm.log('[Netz] ' + m.msg); this.failed(m.code, m.msg); }
        }
        vm.kick();
      };
      ws.onclose = () => { if (this.state === 'connecting') this.failed('ENETUNREACH', 'Tunnel geschlossen'); else if (this.state === 'open') { if (!this.eof && !this.error) this.eof = true; this.wr = true; } vm.kick(); };
    }
    failed(code, msg) {
      if (this.upgrading) this.control = { t: 'tlserror', code, msg };
      const c = ERRNO[code] ? code : code === 'ENOTFOUND' ? 'EHOSTUNREACH' : this.state === 'connecting' ? 'EIO' : 'ECONNRESET';
      this.code = c; if (this.state === 'connecting') { this.state = 'failed'; this.soError = ERRNO[c]; } else this.error = ERRNO[c];
    }
    get readable() { return this.rxLen > 0 || this.eof || this.rd || !!this.error || this.state === 'closed' || this.state === 'failed'; }
    get writable() { return this.state !== 'connecting' && (this.state !== 'open' || this.ws.bufferedAmount < 1 << 20); }
    take(dst, off, n, peek) {
      let done = 0, i = 0;
      while (done < n && i < this.rx.length) { const c = this.rx[i], k = Math.min(n - done, c.length); dst.set(c.subarray(0, k), off + done); done += k; if (peek) i++; else if (k === c.length) this.rx.shift(); else this.rx[0] = c.subarray(k); }
      if (!peek) { this.rxLen -= done; this.unacked += done; if (this.unacked >= 1 << 18 && this.ws?.readyState === 1) { this.ws.send(JSON.stringify({ op: 'ack', n: this.unacked })); this.unacked = 0; } }
      return done;
    }
    send(o) { if (this.ws?.readyState === 1) this.ws.send(o); }
    close() { if (this.state === 'closed') return; this.state = 'closed'; live.delete(this); this.rx = []; this.rxLen = 0; if (this.ws) { this.ws.onmessage = this.ws.onclose = this.ws.onopen = null; this.ws.close(); } }
  }

  const u8 = (b, off) => { if (b.d) return [new Uint8Array(b.d.buffer, b.d.byteOffset, b.d.byteLength), off]; const a = vm.call(b, 'array()Ljava/lang/Object;'); return [new Uint8Array(a.d.buffer, a.d.byteOffset, a.d.byteLength), off + vm.call(b, 'arrayOffset()I')]; };
  const connected = s => { if (s.state === 'closed') err('io', 'EBADF'); if (s.state !== 'open') err('io', s.state === 'failed' ? 'ECONNRESET' : 'ENOTCONN'); };

  // ---- blocking operations (generators) ----
  const connect = function* (s, a, port, block) {
    if (a.cls.name === 'Ljava/net/InetSocketAddress;') { port = vm.get(a, 'port'); a = vm.get(a, 'addr'); }
    if (s.state === 'open') return; if (s.state !== 'new') err('connect', 'EINVAL'); if (!s.stream) err('connect', 'ENETUNREACH');
    const { ip, host } = addrOf(a);
    if (block && net.state === 'probing') yield* wait(() => net.state !== 'probing', 5000);
    if (net.state !== 'on') err('connect', 'ENETUNREACH');
    s.open(host, ip, port, s.sndTimeo);
    if (s.fl & 2048) err('connect', 'EINPROGRESS');
    if (!block) onMain();
    if (!(yield* wait(() => s.state !== 'connecting', s.sndTimeo || 35000))) { s.failed('ETIMEDOUT'); s.ws.close(); }
    if (s.state === 'closed') err('connect', 'EBADF'); if (s.state === 'failed') { s.soError = 0; fail('connect', s.code); }
  };
  const recv = function* (s, buf, off, n, flags, block) {
    if (s.state === 'closed') err('recvfrom', 'EBADF'); if (s.state === 'new') err('recvfrom', 'ENOTCONN');
    if (n === 0) return 0;
    if (!s.readable) { if (s.fl & 2048) err('recvfrom', 'EAGAIN'); if (!block) onMain(); if (!(yield* wait(() => s.readable, s.rcvTimeo))) err('recvfrom', 'EAGAIN'); }
    if (s.state === 'closed') err('recvfrom', 'EBADF');
    if (s.rxLen) { const [d, o] = u8(buf, off); return s.take(d, o, n, flags & 2); }
    if (s.error || s.state === 'failed') fail('recvfrom', s.code);
    return 0;
  };
  const sendData = function* (s, buf, off, n, block) {
    connected(s); if (s.wr || s.error || s.ws.readyState !== 1) err('sendto', 'EPIPE');
    if (!s.writable) { if (s.fl & 2048) err('sendto', 'EAGAIN'); if (!block) onMain(); if (!(yield* wait(() => s.writable, s.sndTimeo))) err('sendto', 'EAGAIN'); if (s.state !== 'open') err('sendto', 'EPIPE'); }
    const [d, o] = u8(buf, off); for (let i = 0; i < n; i += 65536) s.ws.send(d.slice(o + i, o + Math.min(n, i + 65536))); return n;
  };
  // Runs a socket generator without blocking (main thread): it may only finish at once.
  const now = g => { const r = g.next(); if (!r.done) onMain(); return r.value; };
  const hybrid = (name, pick) => { // pick(args, block) returns a generator for sockets, or null for files
    const orig = P[name];
    P[name] = { f: (...a) => { const g = pick(a, false); return g ? now(g) : orig(...a); }, g: function* (...a) { const g = pick(a, true); return g ? yield* g : orig(...a); } };
  };
  hybrid('connect', ([, o, a, port], block) => { const s = sockOf(o); if (!s) err('connect', 'EBADF'); return connect(s, a, port, block); });
  hybrid('recvfromBytes', ([, o, b, off, n, flags], block) => { const s = sockOf(o); if (!s) err('recvfrom', 'EBADF'); return recv(s, b, off, n, flags, block); });
  hybrid('sendtoBytes', ([, o, b, off, n, , a], block) => { const s = sockOf(o); if (!s) err('sendto', 'EBADF'); if (!s.stream) err('sendto', 'ENETUNREACH'); return sendData(s, b, off, n, block); });
  // pipe2: two descriptors sharing a byte queue (NIO selectors wake themselves up through one)
  const entry = o => fds.get(vm.get(o, 'descriptor'));
  P.pipe2 = (t, flags) => { const pipe = { q: [] }, end = out => mkfd({ pipe, out, f: { len: 0 }, p: 0, fl: flags & 2048 }); return vm.arr('Ljava/io/FileDescriptor;', [end(false), end(true)]); };
  const pipeRead = function* (e, buf, off, n, block) { if (!e.pipe.q.length) { if (e.fl & 2048) err('read', 'EAGAIN'); if (!block) onMain(); yield* wait(() => e.pipe.q.length > 0, 0); } const [d, at] = u8(buf, off), c = Math.min(n, e.pipe.q.length); d.set(e.pipe.q.splice(0, c), at); return c; };
  const pipeWrite = function* (e, buf, off, n) { const [d, at] = u8(buf, off); if (e.pipe.q.length < 65536) for (let i = 0; i < n; i++) e.pipe.q.push(d[at + i]); return n; };
  hybrid('readBytes', ([, o, b, off, n], block) => { const s = sockOf(o), e = entry(o); return s ? recv(s, b, off, n, 0, block) : e?.pipe ? pipeRead(e, b, off, n, block) : null; });
  hybrid('writeBytes', ([, o, b, off, n], block) => { const s = sockOf(o), e = entry(o); return s ? sendData(s, b, off, n, block) : e?.pipe ? pipeWrite(e, b, off, n) : null; });

  const poll = function* (list, ms, block) {
    const fdsIn = list.d.filter(p => p !== 0 && vm.get(p, 'fd') !== 0);
    if (!fdsIn.some(p => sockOf(vm.get(p, 'fd')) || entry(vm.get(p, 'fd'))?.pipe)) return 0; // files only: behave as before
    const check = () => { let n = 0; for (const p of fdsIn) { const s = sockOf(vm.get(p, 'fd')), want = vm.get(p, 'events'); let r = 0; const e = !s && entry(vm.get(p, 'fd')); if (e?.pipe) r = e.out ? want & 4 : e.pipe.q.length ? want & 1 : 0; else if (!s) r = want & 5; else { if (s.state !== 'new' && s.readable) r |= want & 1; if (s.writable) r |= want & 4; if (s.error || s.state === 'failed') r |= 8; if (s.state === 'closed') r |= 32; } vm.set(p, 'revents', r); if (r) n++; } return n; };
    if (!check() && ms !== 0) { if (!block) onMain(); yield* wait(() => check() > 0, ms < 0 ? 0 : ms); }
    return check();
  };
  P.poll = { f: (t, list, ms) => now(poll(list, ms, false)), g: function* (t, list, ms) { return yield* poll(list, ms, true); } };

  // ---- everything that never blocks ----
  const wrap = (name, fn) => { const orig = P[name]; P[name] = (t, o, ...a) => { const s = sockOf(o); return s ? fn(s, ...a, o) : orig ? orig(t, o, ...a) : err(name, 'EBADF'); }; };
  P.socket = (t, domain, type) => { const o = mkfd({ sock: new Sock((type & 15) === 1), f: { len: 0 }, p: 0, fl: 2 }); return o; };
  { const close = P.close; P.close = (t, o) => { const e = fds.get(vm.get(o, 'descriptor')); if (e?.sock && ![...fds].some(([k, v]) => v === e && k !== vm.get(o, 'descriptor'))) e.sock.close(); return close(t, o); }; }
  wrap('fcntlVoid', s => s.fl); wrap('fcntlInt', (s, cmd, v) => { if (cmd === 4) s.fl = v; return 0; });
  for (const name of ['fcntlVoid', 'fcntlInt']) { const orig = P[name]; P[name] = (t, o, cmd, v) => { const e = entry(o); if (!e?.pipe) return orig(t, o, cmd, v); if (name === 'fcntlVoid') return e.fl; if (cmd === 4) e.fl = v; return 0; }; }
  wrap('ioctlInt', (s, cmd, m) => { vm.set(m, 'value', s.rxLen); return 0; });
  wrap('bind', () => { }); wrap('listen', () => err('listen', 'EACCES')); wrap('accept', () => err('accept', 'EINVAL'));
  wrap('shutdown', (s, how) => { connected(s); if (how !== 1) s.rd = true; if (how !== 0 && !s.wr) { s.wr = true; s.send(JSON.stringify({ op: 'end' })); } });
  const key = (l, n) => l + ':' + n;
  wrap('setsockoptInt', (s, l, n, v) => { s.opts.set(key(l, n), v); }); wrap('setsockoptByte', (s, l, n, v) => { s.opts.set(key(l, n), v); });
  wrap('setsockoptIpMreqn', () => { }); wrap('setsockoptGroupReq', () => { });
  wrap('setsockoptTimeval', (s, l, n, tv) => { const ms = Number(vm.get(tv, 'tv_sec')) * 1000 + Number(vm.get(tv, 'tv_usec')) / 1000; if (n === 20) s.rcvTimeo = ms; else if (n === 21) s.sndTimeo = ms; });
  wrap('getsockoptTimeval', (s, l, n) => { const ms = n === 20 ? s.rcvTimeo : s.sndTimeo; return vm.new('android/system/StructTimeval', '(JJ)V', BigInt(Math.floor(ms / 1000)), BigInt(Math.round(ms % 1000 * 1000))); });
  wrap('setsockoptLinger', (s, l, n, v) => { s.linger = v; }); wrap('getsockoptLinger', s => s.linger || vm.new('android/system/StructLinger', '(II)V', 0, 0));
  wrap('getsockoptInt', (s, l, n) => { if (l === 1 && n === 4) { const e = s.soError; s.soError = 0; return e; } return s.opts.get(key(l, n)) ?? (l === 1 && (n === 7 || n === 8) ? 65536 : 0); });
  wrap('getsockoptByte', (s, l, n) => s.opts.get(key(l, n)) ?? 0);
  wrap('getsockname', s => { if (s.state === 'closed') err('getsockname', 'EBADF'); return jsock(s.local[0], s.local[1]); });
  wrap('getpeername', s => { connected(s); return jsock(...s.peer); });

  // ---- names ----
  const literal = h => { if (h === 'localhost' || h === 'ip6-localhost') return '127.0.0.1'; const s = h.replace(/^\[|\]$/g, ''); return bytesOf(s) ? s : null; };
  const addresses = list => vm.arr('Ljava/net/InetAddress;', list);
  const resolve = function* (host, flags, block) {
    const lit = flags & 4 && !bytesOf(host.replace(/^\[|\]$/g, '')) ? null : literal(host); if (lit) return addresses([jaddr(lit, host === lit ? 0 : host)]);
    if (flags & 4) gai();
    if (block && net.state === 'probing') yield* wait(() => net.state !== 'probing', 5000);
    if (net.state !== 'on' || host.length > 253) gai();
    if (!block) onMain();
    const r = { done: false, list: null }, ws = tunnel();
    ws.onopen = () => ws.send(JSON.stringify({ op: 'resolve', host }));
    ws.onmessage = e => { const m = JSON.parse(e.data); if (m.t === 'addr') r.list = m.list; r.done = true; vm.kick(); }; ws.onclose = () => { r.done = true; vm.kick(); };
    yield* wait(() => r.done, 15000); ws.close();
    if (!r.list?.length) gai();
    return addresses(r.list.map(a => jaddr(a.address, host)));
  };
  P.android_getaddrinfo = {
    f: (t, host, hints) => now(resolve(host, vm.get(hints, 'ai_flags'), false)),
    g: function* (t, host, hints) { return yield* resolve(host, vm.get(hints, 'ai_flags'), true); },
  };
  P.getnameinfo = (t, a) => addrOf(a).ip;
  P.inet_pton = (t, family, s) => { const b = family === 2 ? ip4(s) : ip6(s); return b ? vm.scall('java/net/InetAddress', 'getByAddress(Ljava/lang/String;[B)Ljava/net/InetAddress;', 0, vm.arr('B', Int8Array.from(b))) : 0; };

  // ---- TLS on an open connection: done by the server (Node), which verifies chain and host name ----
  const sslError = (code, msg) => {
    const e = vm.mk('javax/net/ssl/SSLHandshakeException', msg);
    if (/CERT|SIGNED|ISSUER|ALTNAME|SELF_SIGNED/.test(code || '')) vm.call(e, 'initCause(Ljava/lang/Throwable;)Ljava/lang/Throwable;', vm.mk('java/security/cert/CertificateException', `${code}: ${msg}`));
    throw e;
  };
  const upgrade = function* (o, host, alpn, ms, block) {
    const s = sockOf(o); if (!s || s.state !== 'open') vm.throwNew('java/net/SocketException', 'Socket closed');
    if (s.rxLen) vm.throwNew('javax/net/ssl/SSLException', 'Unverschlüsselte Daten vor dem TLS-Handshake');
    if (!block) onMain();
    s.control = null; s.upgrading = true; s.send(JSON.stringify({ op: 'tls', host, alpn: alpn === 0 ? [] : [...alpn.d] }));
    const ok = yield* wait(() => !!s.control || s.state === 'closed' || !!s.error || s.eof, ms || 30000);
    s.upgrading = false;
    if (s.state === 'closed') vm.throwNew('java/net/SocketException', 'Socket closed');
    if (!ok) { s.close(); vm.throwNew('java/net/SocketTimeoutException', 'SSL handshake timed out'); }
    const c = s.control; if (!c || c.t !== 'tls') sslError(c?.code, c?.msg || 'Verbindung während des TLS-Handshakes geschlossen');
    const bytes = u => vm.arr('B', new Int8Array(u.buffer, u.byteOffset, u.byteLength));
    return vm.arr('[B', [c.protocol, c.cipher, c.alpn].map(x => bytes(utf.encode(x || ''))).concat(c.chain.map(x => bytes(Uint8Array.from(atob(x), ch => ch.charCodeAt(0))))));
  };
  vm.register('droidweb/net/Tls', { upgrade: { f: (o, host, alpn, ms) => now(upgrade(o, host, alpn, ms, false)), g: function* (o, host, alpn, ms) { return yield* upgrade(o, host, alpn, ms, true); } } });
  vm.register('java/io/FileDescriptor', { isSocket: fd => !!fds.get(fd)?.sock });
}
