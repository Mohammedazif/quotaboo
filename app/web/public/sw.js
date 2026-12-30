'use strict';
// Keeps the empty app on the phone, so its icon opens while the laptop is off, and connects once it is back.
// No reading, chat or terminal is ever stored: those are answers to POST requests, which pass by here.
const STORE = 'quotaboo-app';
const FILES = ['/', '/app.js', '/style.css', '/logo.png', '/fonts/DMSans-Latin.woff2', '/manifest.webmanifest',
  '/providers/claude.svg', '/providers/codex.png', '/providers/grok.svg', '/providers/antigravity.png'];
addEventListener('install', e => {
  e.waitUntil(caches.open(STORE).then(c => c.addAll(FILES)).then(() => skipWaiting()));
});
addEventListener('activate', e => { e.waitUntil(clients.claim()); });
addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || !FILES.includes(url.pathname)) return;
  // The laptop's own copy comes first, so an update shows at once.
  e.respondWith((async () => {
    const store = await caches.open(STORE);
    try {
      const fresh = await fetch(url.pathname, { cache: 'no-store', signal: AbortSignal.timeout(3000) });
      if (!fresh.ok) throw Error('Unavailable');
      await store.put(url.pathname, fresh.clone());
      return fresh;
    } catch { return await store.match(url.pathname) || Response.error(); }
  })());
});
