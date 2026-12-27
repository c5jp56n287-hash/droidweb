// android.webkit.WebView: every view gets a sandboxed <iframe> laid over the phone's canvas.
// The iframe has an opaque origin (never allow-same-origin): app content cannot read the emulator's storage or use the
// network tunnel. Everything between page and emulator goes through postMessage with a random per-load token.
// Without a DOM (node tests) the page is shown as plain text.
import { net } from './net.js';

const WK = 'android/webkit/', S = 'Ljava/lang/String;', WV = 'Landroid/webkit/WebView;';
const DOM = typeof document !== 'undefined' && typeof DOMParser !== 'undefined';
const MIME = { html: 'text/html', htm: 'text/html', xhtml: 'application/xhtml+xml', css: 'text/css', js: 'text/javascript', json: 'application/json', txt: 'text/plain', md: 'text/plain', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', ico: 'image/x-icon', bmp: 'image/bmp', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', mp4: 'video/mp4', webm: 'video/webm', xml: 'text/xml' };
const mimeOf = p => MIME[p.slice(p.lastIndexOf('.') + 1).toLowerCase()] || 'application/octet-stream';
const b64 = d => { let s = ''; for (let i = 0; i < d.length; i += 32768) s += String.fromCharCode.apply(null, d.subarray(i, i + 32768)); return btoa(s); };
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const plainText = h => h.replace(/<(script|style|title)[^]*?<\/\1>/gi, '').replace(/<(br|\/p|\/h\d|\/div|\/li|\/tr)[^>]*>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/[ \t\r]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
const decodeBody = (d, type) => { let cs = /charset\s*=\s*["']?([\w.:-]+)/i.exec(type || '')?.[1] || /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i.exec(String.fromCharCode(...d.subarray(0, 2048)))?.[1] || 'utf-8'; try { return new TextDecoder(cs).decode(d); } catch { return new TextDecoder().decode(d); } };
// Android's family names, which pages use in their CSS, mapped to whatever the computer has
const FONTS = ['', '-regular', '-light', '-medium', '-thin', '-condensed', '-black'].map((v, i) => `@font-face{font-family:"sans-serif${v}";src:local("Roboto${['', ' Regular', ' Light', ' Medium', ' Thin', ' Condensed', ' Black'][i]}"),local("Roboto"),local("Segoe UI"),local("Helvetica Neue"),local("Arial"),local("DejaVu Sans"),local("Liberation Sans")}`).join('');
const percent = s => { try { return decodeURIComponent(s); } catch { return s.replace(/(%[0-9a-fA-F]{2})+/g, m => { try { return decodeURIComponent(m); } catch { return m; } }); } };

// ---- runs inside the iframe, before anything of the page (must not use anything from this module) ----
function bridge(cfg) {
  const top = window.parent, post = (t, d) => { try { top.postMessage({ dw: cfg.token, t, d }, '*'); } catch { } };
  const me = document.currentScript; me && me.remove();
  // storage is refused to opaque origins; keep it in the emulator so that pages do not fail
  const store = cfg.store, shim = (data, kind) => ({ getItem: k => Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null, setItem: (k, v) => { data[k] = String(v); kind && post('store', data); }, removeItem: k => { delete data[k]; kind && post('store', data); }, clear: () => { for (const k in data) delete data[k]; kind && post('store', data); }, key: i => Object.keys(data)[i] ?? null, get length() { return Object.keys(data).length; } });
  try { Object.defineProperty(window, 'localStorage', { value: cfg.dom ? shim(store, true) : null, configurable: true }); Object.defineProperty(window, 'sessionStorage', { value: shim({}), configurable: true }); Object.defineProperty(document, 'cookie', { get: () => '', set: () => { }, configurable: true }); } catch { }
  const waiting = new Map(); let seq = 0;
  const plain = a => a === null || ['string', 'number', 'boolean'].includes(typeof a) ? a : null;
  for (const [name, methods] of cfg.ifaces) {
    const o = {};
    for (const [m, returns] of methods) o[m] = (...a) => { if (!returns) return void post('call', { n: name, m, a: a.map(plain) }); const id = ++seq; post('call', { n: name, m, a: a.map(plain), id }); return new Promise((ok, no) => waiting.set(id, [ok, no])); };
    window[name] = o;
  }
  window.alert = m => post('alert', String(m));
  window.confirm = m => { post('confirm', String(m)); return false; };
  window.prompt = () => null;
  for (const k of ['log', 'info', 'warn', 'error']) { const f = console[k].bind(console); console[k] = (...a) => { f(...a); post('console', [k, a.map(String).join(' ')]); }; }
  addEventListener('error', e => e.message && post('console', ['error', e.message + ' (' + e.lineno + ')']));
  addEventListener('message', e => {
    if (e.source !== top || !e.data || e.data.dw !== cfg.token) return; const { t, d } = e.data;
    if (t === 'ret') { const w = waiting.get(d.id); if (w) { waiting.delete(d.id); d.error ? w[1](new Error(d.error)) : w[0](d.v); } }
    else if (t === 'eval') { let v = 'null'; try { v = JSON.stringify((0, eval)(d.code)); } catch (x) { post('console', ['error', String(x)]); } post('result', { id: d.id, v: v === undefined ? 'null' : v }); }
  });
  const size = () => post('scroll', { y: scrollY, h: document.documentElement.offsetHeight });
  addEventListener('scroll', size, { passive: true });
  let title; const sendTitle = () => { if (document.title !== title) post('title', title = document.title); };
  addEventListener('DOMContentLoaded', () => { sendTitle(); new MutationObserver(sendTitle).observe(document.head || document.documentElement, { childList: true, subtree: true, characterData: true }); });
  addEventListener('load', () => { sendTitle(); size(); new ResizeObserver(size).observe(document.documentElement); post('load'); });
  const jump = id => { const e = id && (document.getElementById(id) || document.getElementsByName(id)[0]); if (e) e.scrollIntoView(); else if (!id || id === 'top') scrollTo(0, 0); };
  addEventListener('click', e => {
    const a = !e.defaultPrevented && e.target.closest && e.target.closest('a[href],area[href]'); if (!a) return;
    const raw = a.getAttribute('href').trim(); if (/^javascript:/i.test(raw)) return;
    e.preventDefault(); if (raw[0] === '#') return jump(percent(raw.slice(1)));
    post('nav', typeof a.href === 'string' && a.href ? a.href : raw);
  });
  function percent(s) { try { return decodeURIComponent(s); } catch { return s; } }
  addEventListener('submit', e => {
    if (e.defaultPrevented) return; e.preventDefault(); const f = e.target; let u = f.getAttribute('action') || cfg.url;
    try { const x = new URL(u, document.baseURI); if ((f.method || 'get').toLowerCase() === 'get') x.search = new URLSearchParams(new FormData(f)).toString(); else post('console', ['warn', 'POST-Formulare werden als Aufruf ohne Daten geladen']); u = x.href; } catch { }
    post('nav', u);
  });
  addEventListener('keydown', e => { if (e.key === 'Escape') post('back'); });
  // a mouse does not scroll by dragging in an iframe, a finger on a phone does
  let drag = null;
  addEventListener('pointerdown', e => { drag = e.pointerType === 'mouse' && !e.button && !e.target.closest('input,textarea,select,canvas,[draggable=true]') ? { x: e.clientX, y: e.clientY, on: false, at: e.target } : null; });
  addEventListener('pointermove', e => {
    if (!drag || !(e.buttons & 1)) return; const dx = e.clientX - drag.x, dy = e.clientY - drag.y; if (!drag.on && Math.hypot(dx, dy) < 6) return; drag.on = true; getSelection().removeAllRanges();
    let t = drag.at; while (t && t !== document.body && t !== document.documentElement && !(t.scrollHeight > t.clientHeight && /auto|scroll/.test(getComputedStyle(t).overflowY))) t = t.parentElement;
    (t && t !== document.body && t !== document.documentElement ? t : window).scrollBy(-dx, -dy); drag.x = e.clientX; drag.y = e.clientY;
  });
  addEventListener('click', e => { if (drag && drag.on) { e.preventDefault(); e.stopPropagation(); } drag = null; }, true);
  post('hello');
}

const views = new Set(); let listening = false;
const listen = () => { if (listening) return; listening = true; addEventListener('message', e => { const d = e.data; if (!d || typeof d !== 'object') return; for (const w of views) if (w.f && e.source === w.f.contentWindow) { if (d.dw === w.token) w.message(d.t, d.d); return; } }); };

export function installWebView(vm, sys, { mkImpl, mkSub, apks }) {
  const dp = sys.density / 160, R = (c, t) => vm.register(c, t);
  const later = f => setTimeout(() => { if (vm.dead) return; vm.cur = vm.main; vm.guard(f); vm.kick(); }, 0);
  const pages = new Map(); let pageSeq = 0; const webStore = new Map(); // localStorage per origin, as long as the app runs
  R('droidweb/net/PageFetch', { done: (id, url, type, body, error) => { const f = pages.get(id); pages.delete(id); later(() => f?.(url, type === 0 ? '' : type, body === 0 ? null : new Uint8Array(body.d.buffer, body.d.byteOffset, body.d.length).slice(), error === 0 ? null : error)); } });

  // ---- local files: assets, resources, the app's file system ----
  const readLocal = (w, url) => {
    let u; try { u = new URL(url); } catch { return null; } if (u.protocol !== 'file:') return null; const path = percent(u.pathname);
    let m = /^\/android_asset\/(.+)$/.exec(path); if (m) { for (const a of apks.values()) { const d = a.res.get('assets/' + m[1]); if (d) return d; } return null; }
    m = /^\/android_res\/(\w+)\/([^/]+?)(\.[^./]+)?$/.exec(path); if (m) return vm.guard(() => { const res = vm.call(w.view, 'getResources()Landroid/content/res/Resources;'), ctx = vm.call(w.view, 'getContext()Landroid/content/Context;'), pkg = vm.call(ctx, `getPackageName()${S}`), id = vm.call(res, `getIdentifier(${S}${S}${S})I`, m[2], m[1].replace(/-.*/, ''), pkg); if (!id) return null; const tv = vm.new('android/util/TypedValue'); vm.call(res, 'getValue(ILandroid/util/TypedValue;Z)V', id, tv, 1); const s = vm.get(tv, 'string'); if (s === 0) return null; const n = vm.str(vm.call(s, `toString()${S}`)); for (const a of apks.values()) { const d = a.res.get(n); if (d) return d; } return null; }) || null;
    return vm.fs.data?.(path) || null;
  };
  const dataUrl = (w, url, depth = 0) => { const d = readLocal(w, url); if (!d) return null; let p; try { p = new URL(url).pathname; } catch { return null; } const type = mimeOf(p); if (type === 'text/css' && depth < 4) return 'data:text/css;charset=utf-8,' + encodeURIComponent(css(w, new TextDecoder().decode(d), url, depth + 1)); return `data:${type};base64,${b64(d)}`; };
  const abs = (u, base) => { try { return new URL(u, base).href; } catch { return null; } };
  const local = (w, u, base, depth) => { const a = abs(u.trim(), base); return a && a.startsWith('file:') ? dataUrl(w, a, depth) : null; };
  const css = (w, text, base, depth = 0) => text.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (all, q, u) => { const d = local(w, u, base, depth); return d ? `url("${d}")` : all; }).replace(/@import\s+(['"])([^'"]+)\1/g, (all, q, u) => { const d = local(w, u, base, depth); return d ? `@import url("${d}")` : all; });

  // ---- the document handed to the iframe ----
  const nonce = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), x => x.toString(16).padStart(2, '0')).join('');
  const document_ = (w, e) => {
    const doc = new DOMParser().parseFromString(e.html, 'text/html'), js = w.settings.js, base = e.base && e.base !== 'about:blank' && !e.base.startsWith('data:') ? e.base : '';
    const own = doc.querySelector('base[href]'), from = own ? abs(own.getAttribute('href'), base || 'about:blank') || base : base;
    if (!/^https?:/i.test(from)) { // local page: the sandbox cannot read files, so they travel inside the document
      for (const [sel, at] of [['img[src]', 'src'], ['script[src]', 'src'], ['link[href]', 'href'], ['source[src]', 'src'], ['video[src]', 'src'], ['video[poster]', 'poster'], ['audio[src]', 'src'], ['input[src]', 'src'], ['embed[src]', 'src']])
        for (const el of doc.querySelectorAll(sel)) { if (el.localName === 'link' && !/stylesheet|icon|preload/i.test(el.rel)) continue; const d = local(w, el.getAttribute(at), from || 'about:blank'); if (d) { el.setAttribute(at, d); el.removeAttribute('integrity'); } }
      for (const el of doc.querySelectorAll('style')) el.textContent = css(w, el.textContent, from || 'about:blank');
      for (const el of doc.querySelectorAll('[style*="url("]')) el.setAttribute('style', css(w, el.getAttribute('style'), from || 'about:blank'));
    }
    if (!js) for (const el of doc.querySelectorAll('noscript')) el.replaceWith(...new DOMParser().parseFromString(el.innerHTML, 'text/html').body.childNodes);
    const key = base ? abs('/', base) || base : ''; if (!webStore.has(key)) webStore.set(key, {});
    const n = nonce(); w.token = n; w.storeKey = key;
    const cfg = { token: n, url: e.url, ifaces: js ? [...w.ifaces].map(([name, o]) => [name, [...methodsOf(o)].map(([m, l]) => [m, l.some(x => x.proto.ret !== 'V')])]) : [], store: webStore.get(key), dom: w.settings.dom };
    const head = '<meta charset="utf-8">' + (js ? '' : `<meta http-equiv="Content-Security-Policy" content="script-src 'nonce-${n}' 'unsafe-eval'">`) + (own ? '' : `<base href="${esc(base || 'about:blank')}">`)
      + `<style>${FONTS}:where(html){font-family:Roboto,"Segoe UI",sans-serif;font-size:${w.settings.fontSize}px;color:#000;-webkit-text-size-adjust:${w.settings.zoom}%}:where(body){margin:8px}${w.settings.zoom !== 100 ? `body{zoom:${w.settings.zoom / 100}}` : ''}</style>`
      + `<script nonce="${n}">(${bridge})(${JSON.stringify(cfg).replace(/</g, '\\u003c')})</script>`;
    const t = doc.doctype, html = doc.documentElement.outerHTML;
    return (t ? `<!DOCTYPE ${t.name}${t.publicId ? ` PUBLIC "${t.publicId}"` : ''}${t.systemId ? ` "${t.systemId}"` : ''}>` : '') + html.replace(/<head[^>]*>/i, m => m + head);
  };

  // ---- @JavascriptInterface methods of an object, by name ----
  const methodsOf = o => {
    const r = new Map(), seen = new Set();
    for (let c = o.cls; c && c.def; c = c.sup) for (const m of c.declM) {
      if (seen.has(m.sig)) continue; seen.add(m.sig);
      if (m.name[0] === '<' || !(c.dex.annotations(c.def).methods.get(m.id) || []).some(a => a.type === 'Landroid/webkit/JavascriptInterface;')) continue;
      if (!r.has(m.name)) r.set(m.name, []); r.get(m.name).push(m);
    }
    return r;
  };
  const toJava = (t, v) => t === 'I' || t === 'S' || t === 'B' ? Number(v) | 0 : t === 'Z' ? v ? 1 : 0 : t === 'C' ? String(v).charCodeAt(0) | 0 : t === 'J' ? BigInt(Math.trunc(Number(v) || 0)) : t === 'F' ? vm.rt.f2i(Number(v)) : t === 'D' ? Number(v) : t === S && v !== null && v !== undefined ? String(v) : 0;
  const fromJava = (t, v) => t === 'Z' ? !!v : t === 'F' ? vm.rt.i2f(v) : t === 'J' ? Number(v) : t === 'C' ? String.fromCharCode(v) : t === S ? v === 0 ? null : v : 'IBSD'.includes(t) ? v : null;

  class Web {
    constructor(view, parent) { this.view = view; this.parent = parent; this.client = 0; this.chrome = 0; this.ifaces = new Map(); this.hist = []; this.at = -1; this.title = ''; this.progress = 0; this.scroll = 0; this.height = 0; this.text = ''; this.evals = new Map(); this.queue = []; this.seq = 0; this.evalId = 0; this.settings = { js: false, dom: false, zoom: 100, fontSize: 16, ua: 'Mozilla/5.0 (Linux; Android 6.0.1; DroidWeb) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/44.0 Mobile Safari/537.36' }; this.bgColor = -1; }
    get entry() { return this.hist[this.at]; }
    get url() { return this.pending || this.entry?.url || 0; }
    invalidate() { vm.call(this.view, 'postInvalidate()V'); sys.dirty = true; }
    client_(sig, ...a) { if (this.client !== 0) return vm.call(this.client, sig, this.view, ...a); }
    chrome_(sig, ...a) { if (this.chrome !== 0) return vm.call(this.chrome, sig, this.view, ...a); }
    setProgress(p) { this.progress = p; this.chrome_(`onProgressChanged(${WV}I)V`, p); }
    setTitle(t) { if (t === this.title) return; this.title = t; if (t) this.chrome_(`onReceivedTitle(${WV}${S})V`, t); }
    started(url) { this.client_(`onPageStarted(${WV}${S}Landroid/graphics/Bitmap;)V`, url, 0); this.setProgress(10); }
    finished() { this.loading = false; this.setProgress(100); this.client_(`onPageFinished(${WV}${S})V`, this.url); const q = this.queue.splice(0); for (const f of q) f(); }
    // Android fires the request callback (API 23), whose default forwards to the old four argument one
    error(code, text, url) {
      if (this.client === 0) return;
      const uri = vm.scall('android/net/Uri', `parse(${S})Landroid/net/Uri;`, url);
      const req = mkImpl(WK + 'WebResourceRequest', this.reqH ||= { getUrl: o => o.uri, isForMainFrame: () => true, hasGesture: () => false, getMethod: () => 'GET', getRequestHeaders: () => vm.new('java/util/HashMap') }); req.uri = uri;
      const err = mkSub(WK + 'WebResourceError', { getErrorCode: o => o.code, getDescription: o => o.desc }); err.code = code; err.desc = text;
      vm.call(this.client, `onReceivedError(${WV}Landroid/webkit/WebResourceRequest;Landroid/webkit/WebResourceError;)V`, this.view, req, err);
    }
    push(e) { this.hist.length = this.at + 1; this.hist.push(e); this.at++; }
    // show history entry `at`
    show(announce = true) {
      const e = this.entry; this.loading = true; this.title = ''; this.scroll = 0; this.progress = 0; this.evals.clear(); this.text = plainText(e.html); const seq = ++this.seq; this.invalidate();
      if (DOM) { listen(); this.drop(); const f = this.f = document.createElement('iframe'); f.setAttribute('sandbox', 'allow-scripts allow-forms'); f.setAttribute('allow', ''); f.setAttribute('referrerpolicy', 'no-referrer'); f.title = 'Webseite der App'; f.className = 'dw-web'; f.style.cssText = 'position:absolute;border:0;margin:0;padding:0;visibility:hidden;left:0;top:0;width:360px;height:560px;color-scheme:light'; views.add(this); this.css = ''; f.srcdoc = document_(this, e); (sys.canvas?.parentElement || document.body).insertBefore(f, sys.canvas?.nextSibling || null); }
      if (announce) later(() => { if (seq !== this.seq) return; this.started(e.url); if (!DOM) { this.setTitle(/<title[^>]*>([^<]*)/i.exec(e.html)?.[1].trim() || ''); this.finished(); } });
    }
    drop() { this.f?.remove(); this.f = null; }
    open(url, html, base) { this.pending = null; this.push({ url, html, base }); this.show(); }
    fail(url, code, text) {
      this.pending = null; const seq = ++this.seq; this.push({ url, html: `<title>Webseite nicht verfügbar</title><h2>Webseite nicht verfügbar</h2><p>Die Webseite unter <b>${esc(url)}</b> konnte nicht geladen werden:</p><p>${esc(text)}</p>`, base: '' }); this.show(false);
      later(() => { if (seq + 1 !== this.seq) return; this.started(url); this.error(code, text, url); if (!DOM) this.finished(); });
    }
    load(u) {
      if (/^javascript:/i.test(u)) return this.evaluate(percent(u.slice(11)), 0);
      this.cancel();
      if (/^https?:/i.test(u)) {
        if (net.state !== 'on') return this.fail(u, -2, 'net::ERR_INTERNET_DISCONNECTED (kein Netzwerk im Emulator)');
        const id = ++pageSeq, seq = ++this.seq; this.pending = u; this.loading = true; this.progress = 10;
        pages.set(id, (url, type, body, error) => { if (seq !== this.seq || this.dead) return; if (error !== null) return this.fail(u, -6, error); const t = type.split(';')[0].trim().toLowerCase(); this.open(url, /^image\//.test(t) ? `<img src="${esc(url)}">` : !t || /html|xml/.test(t) ? decodeBody(body, type) : `<pre style="white-space:pre-wrap">${esc(decodeBody(body, type))}</pre>`, url); });
        vm.scall('droidweb/net/PageFetch', `start(${S}I)V`, u, id); return;
      }
      if (/^file:/i.test(u)) { const d = readLocal(this, u); if (!d) return this.fail(u, -14, 'net::ERR_FILE_NOT_FOUND'); const type = mimeOf(u.replace(/[?#].*/, '')); return this.open(u, /^image\//.test(type) ? `<img src="data:${type};base64,${b64(d)}">` : /^text\/plain|json/.test(type) ? `<pre style="white-space:pre-wrap">${esc(decodeBody(d, ''))}</pre>` : decodeBody(d, ''), u); }
      if (/^data:/i.test(u)) { const i = u.indexOf(','), head = u.slice(5, i); return this.data(u.slice(i + 1), head.split(';')[0], /;base64/i.test(head) ? 'base64' : '', '', u); }
      if (u === 'about:blank') return this.open(u, '', '');
      this.fail(u, -10, 'net::ERR_UNKNOWN_URL_SCHEME');
    }
    data(data, type, encoding, base, url) {
      let t = data;
      if (encoding === 'base64') try { t = new TextDecoder().decode(Uint8Array.from(atob(percent(data).replace(/\s/g, '')), c => c.charCodeAt(0))); } catch { t = ''; }
      else if (url !== null) t = percent(data);
      this.cancel(); this.open(url || base || 'about:blank', /^text\/plain/i.test(type) ? `<pre style="white-space:pre-wrap">${esc(t)}</pre>` : t, base);
    }
    cancel() { this.seq++; this.pending = null; this.loading = false; }
    go(n) { const i = this.at + n; if (i < 0 || i >= this.hist.length) return; this.cancel(); this.at = i; this.show(); }
    // a link or form in the page: the app may take over, as in Android
    navigate(u) {
      const http = /^https?:/i.test(this.url);
      if (this.client !== 0) { if (vm.call(this.client, `shouldOverrideUrlLoading(${WV}${S})Z`, this.view, u)) return; }
      else if (!/^(file|data|about):/i.test(u)) { // without a WebViewClient, Android hands links to the browser
        const it = vm.new('android/content/Intent', `(${S}Landroid/net/Uri;)V`, 'android.intent.action.VIEW', vm.scall('android/net/Uri', `parse(${S})Landroid/net/Uri;`, u)); vm.call(it, 'addFlags(I)Landroid/content/Intent;', 0x10000000);
        const ctx = vm.call(this.view, 'getContext()Landroid/content/Context;'); try { vm.call(ctx, 'startActivity(Landroid/content/Intent;)V', it); } catch (e) { vm.log('W/WebView', 'Kein Programm für ' + u); } return;
      }
      if (http && /^file:/i.test(u)) return vm.log('W/chromium', 'Not allowed to load local resource: ' + u);
      this.load(u);
    }
    post(t, d) { this.f?.contentWindow?.postMessage({ dw: this.token, t, d }, '*'); }
    evaluate(code, cb) {
      if (!this.settings.js || !DOM) { if (cb !== 0) later(() => vm.call(cb, 'onReceiveValue(Ljava/lang/Object;)V', 'null')); return; }
      const run = () => { const id = ++this.evalId; this.evals.set(id, cb); this.post('eval', { id, code }); };
      if (this.loading || this.pending || !this.f) this.queue.push(run); else run();
    }
    message(t, d) {
      later(() => {
        if (this.dead) return;
        if (t === 'load') { if (this.loading) this.finished(); }
        else if (t === 'title') this.setTitle(String(d));
        else if (t === 'nav') this.navigate(String(d));
        else if (t === 'scroll') { this.scroll = d.y; if (this.height !== d.h) { this.height = d.h; if (this.wrap && Math.abs(Math.ceil(d.h * dp) - vm.call(this.view, 'getMeasuredHeight()I')) > 1) vm.call(this.view, 'requestLayout()V'); } }
        else if (t === 'store') { const o = webStore.get(this.storeKey); if (o) { for (const k in o) delete o[k]; Object.assign(o, d); } }
        else if (t === 'console') vm.log(`${{ error: 'E', warn: 'W' }[d[0]] || 'I'}/chromium`, String(d[1]));
        else if (t === 'result') { const cb = this.evals.get(d.id); this.evals.delete(d.id); if (cb) vm.call(cb, 'onReceiveValue(Ljava/lang/Object;)V', String(d.v)); }
        else if (t === 'call') this.invoke(d);
        else if (t === 'alert' || t === 'confirm') this.dialog(t, String(d));
        else if (t === 'back') vm.key(4);
      });
    }
    invoke({ n, m, a, id }) {
      const o = this.ifaces.get(n), list = o && methodsOf(o).get(m), jm = list?.find(x => x.proto.params.length === a.length);
      if (!this.settings.js || !jm) return void (id && this.post('ret', { id, error: 'Method not found' }));
      try { const v = vm.virt(o, jm.sig).fn(o, ...jm.proto.params.map((p, i) => toJava(p, a[i]))); if (id) this.post('ret', { id, v: fromJava(jm.proto.ret, v) }); }
      catch (e) { // as on Android the page gets the exception, the app keeps running
        const text = vm.describe(e.cls ? e : vm.toJava(e)); vm.log('W/chromium', `Ausnahme in ${n}.${m}:\n${text}`); if (id) this.post('ret', { id, error: 'Java exception was raised during method invocation' });
      }
    }
    // alert() and confirm(): the sandbox cannot wait for an answer, so confirm() already returned false to the page
    dialog(kind, msg) {
      if (this.chrome === 0) return;
      const rr = mkImpl(WK + 'JsResult$ResultReceiver', this.rrH ||= {}), result = vm.new(WK + 'JsResult', `(L${WK}JsResult$ResultReceiver;)V`, rr);
      if (this.chrome_(`${kind === 'alert' ? 'onJsAlert' : 'onJsConfirm'}(${WV}${S}${S}Landroid/webkit/JsResult;)Z`, this.url, msg, result)) return;
      const B = 'android/app/AlertDialog$Builder', CS = 'Ljava/lang/CharSequence;', b = vm.new(B, '(Landroid/content/Context;)V', vm.call(this.view, 'getContext()Landroid/content/Context;'));
      vm.call(b, `setMessage(${CS})L${B};`, msg); vm.call(b, `setPositiveButton(${CS}Landroid/content/DialogInterface$OnClickListener;)L${B};`, 'OK', 0); vm.call(b, 'show()Landroid/app/AlertDialog;');
    }

    // ---- placement of the iframe over the canvas, once per frame ----
    place(m) {
      const f = this.f, view = this.view, hide = () => { if (this.css !== 'hidden') { this.css = 'hidden'; f.style.visibility = 'hidden'; } };
      const token = vm.call(view, 'getWindowToken()Landroid/os/IBinder;');
      if (token === 0) { hide(); if (this.attached && performance.now() - this.detached > 1500) { this.drop(); this.stale = true; } return; }
      this.attached = true; this.detached = performance.now();
      const order = sys.sorted(), win = order.find(w => w.o === token); const T = vm.now();
      if (!win || m.bg || m.shade || vm.crashed || !win.sf?.drawn || win.act && win.type < 1000 && T - win.t0 < 240 || !vm.call(view, 'isShown()Z') || vm.call(view, 'getWindowVisibility()I') !== 0) return hide();
      const loc = vm.arr('I', [0, 0]); vm.call(view, 'getLocationInWindow([I)V', loc); const rc = this.rc ||= vm.new('android/graphics/Rect'); if (!vm.call(view, 'getGlobalVisibleRect(Landroid/graphics/Rect;)Z', rc)) return hide();
      const W = vm.call(view, 'getWidth()I'), H = vm.call(view, 'getHeight()I'); if (W <= 0 || H <= 0) return hide();
      const [ox, oy] = win.frame, x = ox + loc.d[0], y = oy + loc.d[1]; let area = [[Math.max(x, ox + vm.get(rc, 'left')), Math.max(y, oy + vm.get(rc, 'top')), Math.min(x + W, ox + vm.get(rc, 'right')), Math.min(y + H, oy + vm.get(rc, 'bottom'))]], light = 1, blocked = false;
      const cut = h => { area = area.flatMap(a => { if (h[0] >= a[2] || h[2] <= a[0] || h[1] >= a[3] || h[3] <= a[1]) return [a]; const t = Math.max(a[1], h[1]), b = Math.min(a[3], h[3]); return [[a[0], a[1], a[2], t], [a[0], b, a[2], a[3]], [a[0], t, h[0], b], [h[2], t, a[2], b]].filter(r => r[2] > r[0] && r[3] > r[1]); }); };
      // views of the same window drawn after this one (floating buttons, snackbars, drawers)
      for (const r of this.overlapping(view)) cut([r[0] + ox, r[1] + oy, r[2] + ox, r[3] + oy]);
      for (const o of order.slice(order.indexOf(win) + 1)) { if (!o.sf?.drawn) continue; if (o.flags & 2 && o.dimAmount) { light *= 1 - o.dimAmount; blocked = true; } if (o.type !== 2005) blocked = true; cut(o.frame); }
      if (m.kb.on) cut([0, m.kb.top(m.H), m.W, m.H]);
      if (m.heads && T - m.heads < 4000) cut([16, 60, m.W - 16, 190]);
      if (!area.length) return hide();
      const cv = m.c, s = cv.clientWidth / cv.width, n = v => Math.round(v * 100) / 100;
      const path = area.map(a => `M${n((a[0] - x) / dp)} ${n((a[1] - y) / dp)}H${n((a[2] - x) / dp)}V${n((a[3] - y) / dp)}H${n((a[0] - x) / dp)}Z`).join('');
      const bg = (this.bgColor >>> 24) ? `rgb(${this.bgColor >> 16 & 255},${this.bgColor >> 8 & 255},${this.bgColor & 255})` : 'transparent';
      const css = `position:absolute;border:0;margin:0;padding:0;color-scheme:light;transform-origin:0 0;left:${n(cv.offsetLeft + cv.clientLeft + x * s)}px;top:${n(cv.offsetTop + cv.clientTop + y * s)}px;width:${n(W / dp)}px;height:${n(H / dp)}px;transform:scale(${n(s * dp * 1000) / 1000});clip-path:path('${path}');background:${bg};filter:brightness(${n(light)});pointer-events:${blocked ? 'none' : 'auto'}`;
      if (css !== this.css) { this.css = css; f.style.cssText = css; }
    }
    overlapping(view) {
      const out = [], G = vm.cls('android/view/ViewGroup'), me = vm.arr('I', [0, 0]);
      const add = v => { if (vm.call(v, 'getVisibility()I') !== 0) return; const n = vm.inst(v.cls, G) ? vm.call(v, 'getChildCount()I') : -1; if (n >= 0 && vm.call(v, 'getBackground()Landroid/graphics/drawable/Drawable;') === 0) { for (let i = 0; i < n; i++) add(vm.call(v, 'getChildAt(I)Landroid/view/View;', i)); return; } if (vm.call(v, 'willNotDraw()Z') && n < 0) return; const rc = vm.new('android/graphics/Rect'); if (vm.call(v, 'getGlobalVisibleRect(Landroid/graphics/Rect;)Z', rc)) out.push(['left', 'top', 'right', 'bottom'].map(k => vm.get(rc, k))); };
      for (let v = view, p = vm.call(v, 'getParent()Landroid/view/ViewParent;'); p !== 0 && vm.inst(p.cls, G); v = p, p = vm.call(v, 'getParent()Landroid/view/ViewParent;')) {
        const n = vm.call(p, 'getChildCount()I'); let after = false; for (let i = 0; i < n; i++) { const c = vm.call(p, 'getChildAt(I)Landroid/view/View;', i); if (after) add(c); else if (c === v) after = true; }
      }
      return out;
    }
    destroy() { this.dead = true; this.cancel(); this.drop(); views.delete(this); mine.delete(this); }
  }

  const mine = new Set();
  sys.overlay = m => { for (const w of mine) { if (w.stale && vm.call(w.view, 'getWindowToken()Landroid/os/IBinder;') !== 0) { w.stale = false; w.attached = false; w.show(false); w.loading = false; } if (w.f) vm.guard(() => w.place(m)); } };
  sys.overlayClose = () => { for (const w of [...mine]) w.destroy(); };

  const settings = w => {
    const s = w.settings, o = mkSub(WK + 'WebSettings', sys.webSettings ||= {
      setJavaScriptEnabled: (o, v) => { o.w.settings.js = !!v; }, getJavaScriptEnabled: o => o.w.settings.js, setDomStorageEnabled: (o, v) => { o.w.settings.dom = !!v; }, getDomStorageEnabled: o => o.w.settings.dom,
      setTextZoom: (o, v) => { o.w.settings.zoom = v; }, getTextZoom: o => o.w.settings.zoom, setDefaultFontSize: (o, v) => { o.w.settings.fontSize = v; }, getDefaultFontSize: o => o.w.settings.fontSize,
      setUserAgentString: (o, v) => { if (v !== 0 && v) o.w.settings.ua = v; }, getUserAgentString: o => o.w.settings.ua,
    }); o.w = w; return o;
  };

  const provider = (view, parent) => {
    const w = new Web(view, parent); mine.add(w);
    const sup = (sig, ...a) => vm.call(parent, 'super_' + sig, ...a);
    const vd = mkImpl(WK + 'WebViewProvider$ViewDelegate', {
      // an exact size is taken as is; wrap_content follows the height of the page once it is known
      onMeasure: (o, a, b) => { const size = q => q & 0x3fffffff, mode = b >>> 30; w.wrap = mode !== 1; const want = w.height ? Math.ceil(w.height * dp) : 600; vm.call(view, 'setMeasuredDimension(II)V', a >>> 30 ? size(a) : sys.W, mode === 1 ? size(b) : mode ? Math.min(size(b), want) : want); },
      setLayoutParams: (o, p) => sup('setLayoutParams(Landroid/view/ViewGroup$LayoutParams;)V', p), setFrame: (o, l, t, r, b) => sup('setFrame(IIII)Z', l, t, r, b), dispatchKeyEvent: (o, e) => sup('dispatchKeyEvent(Landroid/view/KeyEvent;)Z', e), requestFocus: (o, d, r) => sup('requestFocus(ILandroid/graphics/Rect;)Z', d, r),
      setBackgroundColor: (o, c) => { w.bgColor = c; w.css = ''; w.invalidate(); },
      onDraw: (o, c) => {
        const k = vm.get(c, 'mNativeCanvasWrapper'), x = k.x, W = vm.call(view, 'getWidth()I'); k.save(); k.tr();
        if (w.bgColor >>> 24) { x.fillStyle = w.bgColor === -1 ? '#fff' : `rgb(${w.bgColor >> 16 & 255},${w.bgColor >> 8 & 255},${w.bgColor & 255})`; x.fillRect(0, 0, W, vm.call(view, 'getHeight()I')); }
        if (!DOM) { x.fillStyle = '#222'; x.font = `400 ${16 * dp}px Roboto, sans-serif`; let y = 24 * dp; for (const l of w.text.split('\n')) { let r = ''; for (const q of l.split(' ')) { if (x.measureText(r + q).width > W - 16 * dp) { x.fillText(r, 8 * dp, y); y += 22 * dp; r = ''; } r += q + ' '; } x.fillText(r, 8 * dp, y); y += 28 * dp; } }
        k.restore();
      },
    });
    const sd = mkImpl(WK + 'WebViewProvider$ScrollDelegate', {}), st = settings(w), str = v => v === 0 ? '' : v;
    return mkImpl(WK + 'WebViewProvider', {
      getViewDelegate: () => vd, getScrollDelegate: () => sd, getSettings: () => st, init: () => vm.call(view, 'setWillNotDraw(Z)V', 0),
      setWebViewClient: (o, c) => { w.client = c; }, setWebChromeClient: (o, c) => { w.chrome = c; },
      loadUrl: (o, u) => w.load(str(u)), postUrl: (o, u) => w.load(str(u)),
      loadData: (o, d, type, enc) => w.data(str(d), str(type), str(enc), '', ''),
      loadDataWithBaseURL: (o, base, d, type, enc, hist) => w.data(str(d), str(type), str(enc), base === 0 || base === 'about:blank' ? '' : base, hist === 0 || hist === 'about:blank' ? null : hist),
      evaluateJavaScript: (o, code, cb) => w.evaluate(str(code), cb),
      addJavascriptInterface: (o, obj, name) => { if (obj !== 0) w.ifaces.set(name, obj); }, removeJavascriptInterface: (o, name) => { w.ifaces.delete(name); },
      getUrl: () => w.url, getOriginalUrl: () => w.url, getTitle: () => w.title || (w.entry ? w.entry.url : 0), getProgress: () => w.progress, getContentHeight: () => w.height | 0, getScale: () => dp,
      canGoBack: () => w.at > 0, canGoForward: () => w.at < w.hist.length - 1, canGoBackOrForward: (o, n) => w.at + n >= 0 && w.at + n < w.hist.length, goBack: () => w.go(-1), goForward: () => w.go(1), goBackOrForward: (o, n) => w.go(n),
      clearHistory: () => { if (w.entry) { w.hist = [w.entry]; w.at = 0; } }, reload: () => { if (w.pending) w.load(w.pending); else if (w.entry) w.go(0); }, stopLoading: () => { w.seq++; w.pending = null; }, destroy: () => w.destroy(),
    });
  };
  R(WK + 'WebViewFactory', { getProvider: () => sys.wvf ||= mkImpl(WK + 'WebViewFactoryProvider', { createWebView: (o, v, p) => provider(v, p), getStatics: () => mkImpl(WK + 'WebViewFactoryProvider$Statics', { getDefaultUserAgent: () => 'DroidWeb', findAddress: () => 0 }), getCookieManager: () => mkSub(WK + 'CookieManager') }) });
}
