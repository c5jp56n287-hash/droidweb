// Newest version when online, saved copy when there is no (or only a very slow) network.
const C = 'blabla-2', FILES = ['./', 'style.css', 'font.woff2', 'icons.js', 'cards.js', 'game.js', 'net.js', 'firebase/config.js', 'ui.js', 'manifest.webmanifest', 'icon.png'];
addEventListener('install', e => e.waitUntil(caches.open(C).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => skipWaiting())));
addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n.startsWith('blabla-') && n !== C).map(n => caches.delete(n)))).then(() => clients.claim())));
addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  const key = e.request.mode === 'navigate' ? './' : e.request;
  e.respondWith(caches.open(C).then(async c => {
    const saved = await c.match(key, { ignoreSearch: true });
    const net = fetch(e.request, { cache: 'no-cache' }).then(r => { if (r.ok) c.put(key, r.clone()); return r; });
    if (!saved) return net;
    return Promise.race([net.then(r => r.ok ? r : saved, () => saved), new Promise(r => setTimeout(r, 2500, saved))]);
  }));
});
