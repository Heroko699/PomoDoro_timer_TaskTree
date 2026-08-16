// Bump whenever the companion shell contract changes so installed phones do
// not keep an app.js that speaks an obsolete authentication flow.
const CACHE = 'pomodoro-pocket-v2';
const SHELL = ['/mobile/', '/mobile/index.html', '/mobile/app.js', '/mobile/styles.css', '/mobile/manifest.webmanifest', '/mobile/icon.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith('pomodoro-pocket-') && key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  if (new URL(event.request.url).pathname.startsWith('/v1/')) return;
  event.respondWith(caches.open(CACHE).then((cache) => cache.match(event.request)).then((cached) => cached || fetch(event.request)));
});
