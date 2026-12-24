/* Corkboard service worker (standalone website only).
 * Network first, so the page and its scripts stay in step after a deploy. The cache is used when the
 * network fails or is slow. Only same-origin GET requests inside this folder are touched: the scanner,
 * Anthropic's API and every POST go to the network as if this file did not exist.
 */
'use strict';

var PREFIX = 'corkboard-';
var CACHE = PREFIX + 'v2';
var TIMEOUT_MS = 3000;
// Set when a page had to be opened from the cache. Its files then come from the cache at once, rather
// than each waiting in turn, which also keeps the page and its scripts from the same saved copy.
var fromCache = false;
var SHELL = ['./', 'index.html', 'styles.css', 'js/byok.js', 'js/photo-check.js', 'js/ai.js', 'js/app.js', 'js/install.js'];
var OPTIONAL = ['fonts/fonts.css', 'fonts/besley-latin.woff2', 'fonts/atkinson-latin.woff2', 'fonts/atkinson-italic-latin.woff2',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png',
  'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png'];

self.addEventListener('install', function (event) {
  event.waitUntil(caches.open(CACHE).then(function (cache) {
    function add(url) { return cache.add(new Request(url, { cache: 'reload' })); }
    return Promise.all(SHELL.map(add).concat(OPTIONAL.map(function (url) {
      return add(url).catch(function () { /* the app works without it */ });
    })));
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (names) {
    // the cache store is shared by the whole origin, so only remove our own old versions
    return Promise.all(names.filter(function (n) { return n.indexOf(PREFIX) === 0 && n !== CACHE; })
      .map(function (n) { return caches.delete(n); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET' || request.url.indexOf(self.registration.scope) !== 0) return;

  var opening = request.mode === 'navigate';
  var key = opening ? request.url.split('?')[0] : request;

  var network = fetch(request, { cache: 'no-cache' }).then(function (response) {
    if (response.status !== 200 || response.type !== 'basic') return { response: response };
    var copy = response.clone();
    var saved = caches.open(CACHE).then(function (cache) { return cache.put(key, copy); })
      .catch(function () { /* storage full or blocked */ });
    return { response: response, saved: saved };
  });
  // keep the worker alive until a slow answer has been stored
  event.waitUntil(network.then(function (r) { return r.saved; }).catch(function () {}));

  if (opening) fromCache = false;

  event.respondWith(new Promise(function (resolve, reject) {
    // answer with the saved copy of a page or file, noting that a page came from the cache
    function useCache(hit) { if (opening) fromCache = true; resolve(hit); }
    function cached() {
      return caches.open(CACHE).then(function (cache) { return cache.match(key); });
    }
    var timer = setTimeout(function () {
      cached().then(function (hit) { if (hit) useCache(hit); });
    }, TIMEOUT_MS);
    if (!opening && fromCache) cached().then(function (hit) { if (hit) resolve(hit); });
    network.then(function (r) {
      clearTimeout(timer);
      if (r.response.status < 500) return resolve(r.response);
      return cached().then(function (hit) { if (hit) useCache(hit); else resolve(r.response); });
    }).catch(function (error) {
      clearTimeout(timer);
      cached().then(function (hit) { if (hit) useCache(hit); else reject(error); }, reject);
    });
  }));
});
