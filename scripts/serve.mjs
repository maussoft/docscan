// Serves web/ at http://localhost:8080/docscan/, the way it is at
// maussoft.com/docscan/. Give another port as the first argument.
//
// With --dev there is no service worker: the files always come from the disk,
// so a change shows after a reload. A service worker that an earlier run left
// behind in the browser is removed.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const args = process.argv.slice(2);
const dev = args.includes('--dev');
const port = Number(args.find((a) => /^\d+$/.test(a)) ?? process.env.PORT ?? 8080);
const base = '/docscan/';

const types = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/manifest+json',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
};

// Removes itself and what it kept, see --dev above.
const noWorker = `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil((async () => {
    for (const key of await caches.keys()) await caches.delete(key);
    await self.registration.unregister();
})()));
`;

export const server = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (path === '/' || path === base.slice(0, -1)) {
        res.writeHead(302, { Location: base }).end();
        return;
    }
    if (!path.startsWith(base)) {
        res.writeHead(404).end('Not found');
        return;
    }
    let file = normalize(path.slice(base.length));
    if (file === '.' || file === '') file = 'index.html';
    if (file.startsWith('..')) {
        res.writeHead(403).end('Forbidden');
        return;
    }
    const headers = { 'Content-Type': types[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' };
    if (dev && file === 'sw.js') {
        res.writeHead(200, headers).end(noWorker);
        return;
    }
    try {
        res.writeHead(200, headers).end(await readFile(join(web, file)));
    } catch {
        res.writeHead(404).end('Not found');
    }
});

server.listen(port, 'localhost', () => {
    console.log(`docscan is at http://localhost:${server.address().port}${base}${dev ? ' (no service worker)' : ''}`);
});
