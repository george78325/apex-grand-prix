// Neon Overtake app helper. Online it always fetches the newest version of the game first, so updates arrive straight away.
// It keeps a copy of the game (and the 3D engine and fonts it loads) so the installed app can still open for solo play offline.
const CACHE = 'neon-overtake-v1';
const SHELL = ['/', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png'];
const ENGINE = 'https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js'; // the 3D engine, saved up front so the app opens offline
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => Promise.all([c.addAll(SHELL),
  fetch(new Request(ENGINE, { mode: 'no-cors' })).then(res => c.put(ENGINE, res)).catch(() => {})])).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const r = e.request; if (r.method !== 'GET') return;
  const u = new URL(r.url);
  if (u.origin !== location.origin) { // 3D engine and fonts from their CDNs: their addresses include a version, so a saved copy is fine
    e.respondWith(caches.match(r, { ignoreVary: true }).then(m => m || fetch(r).then(res => { if (res.ok || res.type === 'opaque') { const cp = res.clone(); caches.open(CACHE).then(c => c.put(r, cp)); } return res; })));
    return;
  }
  if (u.pathname.startsWith('/api/') || u.pathname === '/ws' || u.pathname.startsWith('/admin')) return; // leaderboards and online play always go to the server
  const key = r.mode === 'navigate' ? '/' : r;
  e.respondWith(fetch(r).then(res => { if (res.ok && (r.mode === 'navigate' || SHELL.includes(u.pathname))) { const cp = res.clone(); caches.open(CACHE).then(c => c.put(key, cp)); } return res; })
    .catch(() => caches.match(key).then(m => m || new Response('Offline', { status: 503 }))));
});
