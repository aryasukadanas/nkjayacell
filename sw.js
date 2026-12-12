const CACHE_NAME = 'kuotakilat-v6';
const assets = [
  './',
  './index.html',
  './admin-app.html',
  './admin-printer.html',
  './admin-app.webmanifest',
  './admin-app-192.png',
  './admin-app-512.png',
  './site-access.js?v=20261212-site-access',
  './script.js',
  './icon.png'
];

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(
    caches.open(CACHE_NAME).then(cache => {
      return cache.addAll(assets);
    })
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(names => Promise.all(
      names.filter(name => name !== CACHE_NAME).map(name => caches.delete(name))
    )).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const requestUrl = new URL(e.request.url);
  if (requestUrl.hostname === 'docs.google.com' || requestUrl.searchParams.get('action') === 'siteAccess') return;

  e.respondWith(
    fetch(e.request).then(response => {
      const copy = response.clone();
      caches.open(CACHE_NAME).then(cache => cache.put(e.request, copy));
      return response;
    }).catch(() => caches.match(e.request))
  );
});