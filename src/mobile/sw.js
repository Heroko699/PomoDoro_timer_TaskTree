const CACHE = 'pomodoro-pocket-v1';
const SHELL = ['/mobile/', '/mobile/index.html', '/mobile/app.js', '/mobile/styles.css', '/mobile/manifest.webmanifest', '/mobile/icon.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  if (new URL(event.request.url).pathname.startsWith('/v1/')) return;
  event.respondWith(caches.match(event.request).then((cached) => cached || fetch(event.request)));
});
