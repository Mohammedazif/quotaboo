'use strict';
// Keeps the empty app on the phone, so its icon opens while the computer is off, and connects once it is back.
// No reading, chat or terminal is ever stored: those are answers to POST requests, which pass by here.
const STORE = 'quotaboo-app';
const FILES = ['/', '/theme.js', '/ghost.js', '/voice.js', '/recorder.js', '/app.js', '/style.css', '/logo.png', '/fonts/DMSans-Latin.woff2',
  '/providers/claude.svg', '/providers/codex.png', '/providers/grok.svg', '/providers/antigravity.png'];
addEventListener('install', e => {
  e.waitUntil(caches.open(STORE).then(c => c.addAll(FILES)).then(() => skipWaiting()));
});
// The manifest has a key in it, so it isn't kept. An older version did.
addEventListener('activate', e => { e.waitUntil(caches.open(STORE).then(c => c.delete('/manifest.webmanifest')).then(() => clients.claim())); });
// An alert while the app isn't open. It says what the computer's own alert says.
addEventListener('push', e => {
  let alert = {};
  try { alert = e.data.json(); } catch { /* shown without its text */ }
  e.waitUntil(registration.showNotification(String(alert.title || 'QuotaBoo'), { body: String(alert.body || ''), icon: '/icon-512.png', data: { of: alert.of } }));
});
addEventListener('notificationclick', e => {
  e.notification.close();
  const of = e.notification.data?.of; // the computer it is about. '': the main one
  e.waitUntil(clients.matchAll({ type: 'window' }).then(all => {
    if (!all[0]) return clients.openWindow('/#view=alerts' + (typeof of === 'string' ? '&computer=' + encodeURIComponent(of) : ''));
    all[0].postMessage({ open: 'alerts', of });
    return all[0].focus();
  }));
});
// Away from its own address the app starts from here, and finds the computer another way. Then only the first file waits for that.
let missing = 0;
addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || !FILES.includes(url.pathname)) return;
  // The computer's own copy comes first, so an update shows at once.
  e.respondWith((async () => {
    const store = await caches.open(STORE);
    const kept = Date.now() - missing < 10000 && await store.match(url.pathname);
    if (kept) return kept;
    try {
      const fresh = await fetch(url.pathname, { cache: 'no-store', signal: AbortSignal.timeout(3000) });
      if (!fresh.ok) throw Error('Unavailable');
      await store.put(url.pathname, fresh.clone());
      missing = 0;
      return fresh;
    } catch { missing = Date.now(); return await store.match(url.pathname) || Response.error(); }
  })());
});
