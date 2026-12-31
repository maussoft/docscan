// The service worker that lets docscan work without a connection, also when it
// is installed as an app. It keeps every file of docscan on the device, and
// answers from what it kept, so docscan starts as fast with a bad connection as
// with a good one.
//
// This file is made by scripts/build.mjs, which fills in the version (it is
// another one whenever a file is another one) and the files. A browser that
// sees another service worker keeps all files again, next to the ones it has,
// and uses them from then on: never half of the old docscan and half of the new.
const VERSION = '__VERSION__';
const FILES = __FILES__;

const CACHE = 'docscan-' + VERSION;
const ROOT = new URL('./', self.location.href).pathname;

self.addEventListener('install', (event) => {
    event.waitUntil((async () => {
        const cache = await caches.open(CACHE);
        // From the server, not from what the browser remembers of an older docscan.
        await cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' })));
        await self.skipWaiting();
    })());
});

self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
        for (const key of await caches.keys()) {
            if (key.startsWith('docscan-') && key !== CACHE) await caches.delete(key);
        }
        await self.clients.claim();
    })());
});

self.addEventListener('fetch', (event) => {
    const request = event.request;
    const url = new URL(request.url);
    if (request.method !== 'GET' || url.origin !== self.location.origin || !url.pathname.startsWith(ROOT)) return;
    event.respondWith((async () => {
        const cache = await caches.open(CACHE);
        const kept = await cache.match(request, { ignoreSearch: true });
        if (kept) return kept;
        // docscan is one page: any other address in it gets that page.
        if (request.mode === 'navigate') {
            const page = await cache.match('./');
            if (page) return page;
        }
        return fetch(request);
    })());
});
