// Tries docscan in a real browser, without a window: imports photos, edits a
// page, saves a PDF file, then takes the server away and does it again from
// what the service worker kept, and once more as a phone, with a photo in the
// place of its camera app. See "npm run e2e".
//
// It needs Chromium (or Chrome: set CHROME to its path), ImageMagick and
// pdfinfo, and the fixtures of "npm run fixtures".
//
// With --shots the pictures of the window that it takes on the way, in the
// size of a phone, are kept in test/tmp/shots.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixtures = join(root, 'test', 'fixtures');
const tmp = join(root, 'test', 'tmp');
const downloads = join(tmp, 'downloads');
const shots = join(tmp, 'shots');
const keepShots = process.argv.includes('--shots');

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// ---- what the browser is given: photos ----

rmSync(tmp, { recursive: true, force: true });
mkdirSync(downloads, { recursive: true });
mkdirSync(shots, { recursive: true });

const list = JSON.parse(readFileSync(join(fixtures, 'fixtures.json'), 'utf8'));
const photo = list.Photos.find((p) => p.Name === 'a4-both-ways').Src;
const size = `${photo.W}x${photo.H}`;
const upright = join(tmp, 'upright.jpg');
const sideways = join(tmp, 'sideways.jpg');
execFileSync('convert', ['-size', size, '-depth', '8', 'rgb:' + join(fixtures, photo.file), '-quality', '92', upright]);
// The same photo as a phone stores it when it is held upright: on its side,
// with a note (EXIF) that tells to turn it a quarter to the right.
execFileSync('convert', [upright, '-rotate', '270', '-quality', '92', sideways]);
const turned = readFileSync(sideways);
const note = Buffer.from([0xFF, 0xE1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, // APP1 "Exif"
    0x4D, 0x4D, 0, 42, 0, 0, 0, 8, // TIFF, the first list of tags is at 8
    0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, // one tag: orientation is 6
    0, 0, 0, 0]);
writeFileSync(sideways, Buffer.concat([turned.subarray(0, 2), note, turned.subarray(2)]));
writeFileSync(join(tmp, 'notes.txt'), 'This is not a picture.\n');
// And as a phone with a large sensor takes it: 27 million pixels.
const large = join(tmp, 'large.jpg');
execFileSync('convert', [upright, '-resize', '4500x6000!', '-quality', '90', large]);

// ---- the server and the browser ----

process.argv[2] = '0'; // any port that is free
const { server } = await import('./serve.mjs');
await new Promise((done) => server.listening ? done() : server.once('listening', done));
const url = `http://localhost:${server.address().port}/docscan/`;

const chrome = process.env.CHROME ?? ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find(existsSync);
assert(chrome, 'no Chromium found: set CHROME to its path');
const browser = spawn(chrome, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${join(tmp, 'profile')}`, '--no-first-run', '--no-default-browser-check',
    '--window-size=1280,800', 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsURL = await new Promise((done, failed) => {
    let said = '';
    browser.stderr.on('data', (d) => {
        said += d;
        const m = said.match(/DevTools listening on (ws:\S+)/);
        if (m) done(m[1]);
    });
    browser.on('exit', () => failed(new Error('the browser stopped:\n' + said)));
});

// A small client of the DevTools protocol.
const ws = new WebSocket(wsURL);
await new Promise((done) => ws.addEventListener('open', done));
let last = 0;
const waiting = new Map();
const heard = new Map(); // what a step waits for the browser to tell
const problems = [];
ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id) {
        const w = waiting.get(m.id);
        waiting.delete(m.id);
        if (m.error) w.failed(new Error(`${w.method}: ${m.error.message}`));
        else w.done(m.result);
    } else if (m.method === 'Runtime.exceptionThrown') {
        problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    } else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') {
        problems.push(`${m.params.entry.text} ${m.params.entry.url ?? ''}`);
    } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
        problems.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
    } else if (heard.has(m.method)) {
        const done = heard.get(m.method);
        heard.delete(m.method);
        done(m.params);
    }
});
// told waits until the browser tells something, and gives what it tells.
const told = (method, timeout = 10_000) => new Promise((done, failed) => {
    heard.set(method, done);
    setTimeout(() => failed(new Error(`the browser did not tell ${method}`)), timeout);
});
let session;
const send = (method, params = {}, sessionId = session) => new Promise((done, failed) => {
    const id = ++last;
    waiting.set(id, { done, failed, method });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
});

const { targetId } = await send('Target.createTarget', { url: 'about:blank' }, undefined);
session = (await send('Target.attachToTarget', { targetId, flatten: true }, undefined)).sessionId;
await send('Page.enable');
await send('Runtime.enable');
await send('Log.enable');
await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads }, undefined);

// js runs something in the page and gives what it makes.
async function js(expression) {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
}

// until waits for something to be so in the page.
async function until(what, expression, timeout = 20_000) {
    const end = Date.now() + timeout;
    for (;;) {
        const value = await js(expression).catch(() => undefined); // not while the page is loading
        if (value) return value;
        if (Date.now() > end) throw new Error(`waited too long for: ${what}\n  banner: ${await js(`document.querySelector('#banner span')?.textContent`).catch(() => '?')}`);
        await sleep(100);
    }
}

const click = (selector) => js(`document.querySelector(${JSON.stringify(selector)}).click()`);
const tool = (label) => `#app button.tool[aria-label="${label}"]`;
const pages = () => js(`document.querySelectorAll('.thumb').length`);
// order is the pages as they are in the strip, and thumb is where the middle
// of one of them is in the window.
const order = () => js(`[...document.querySelectorAll('.thumb')].map((b) => b.dataset.id)`);
const thumb = (i) => js(`(() => {
    const r = document.querySelectorAll('.thumb')[${i}].getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
})()`);
// still tells whether the strip shows the pages as the document has them:
// none is dragged, or on its way to its place.
const still = `!document.querySelector('#strip').classList.contains('sorting') && [...document.querySelectorAll('.thumb')].every((b) => b.style.transform === '' && !b.classList.contains('held') && !b.classList.contains('dropped'))`;
const banner = () => js(`document.querySelector('#banner').hidden ? '' : document.querySelector('#banner span').textContent`);

// where tells where the page is in the window, how many pixels the picture of
// it has that is shown, and how many times larger than what fits it is.
const where = () => js(`(() => {
    const c = document.querySelector('#page'), r = c.getBoundingClientRect(), v = document.querySelector('#view').getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height, pixels: c.width, zoom: Number(c.dataset.zoom), real: Number(c.dataset.size.split('x')[0]),
             view: { x: v.left, y: v.top, w: v.width, h: v.height } };
})()`);

// choose gives files to the button that imports pictures.
async function choose(...files) {
    const { root: { nodeId } } = await send('DOM.getDocument');
    const input = await send('DOM.querySelector', { nodeId, selector: '#files' });
    await send('DOM.setFileInputFiles', { nodeId: input.nodeId, files });
}

// shown waits until the page that is selected is on the screen, and gives its
// size and a small grey copy of it. With a page it waits for another one than
// that: a page that was changed is another page.
async function shown(not = { id: '' }) {
    await until('the page to show', `!document.querySelector('#page').hidden && document.querySelector('#banner').hidden && document.querySelector('#page').dataset.id !== '${not.id}'`);
    return js(`(() => {
        const page = document.querySelector('#page');
        const small = document.createElement('canvas');
        small.width = small.height = 24;
        const ctx = small.getContext('2d');
        ctx.drawImage(page, 0, 0, 24, 24);
        const d = ctx.getImageData(0, 0, 24, 24).data;
        const grey = [];
        for (let i = 0; i < d.length; i += 4) grey.push((d[i] + d[i + 1] + d[i + 2]) / 3);
        const [w, h] = page.dataset.size.split('x').map(Number);
        return { w, h, grey, id: page.dataset.id };
    })()`);
}

const apart = (a, b) => a.grey.reduce((sum, v, i) => sum + Math.abs(v - b.grey[i]), 0) / a.grey.length;

// saved saves the document with the dialog, and gives what pdfinfo tells about
// the file that comes down.
// saved saves the pages as a PDF file, and gives what pdfinfo tells about it.
async function saved(name) {
    await click(tool('Save'));
    return (await savedAs(name)).info;
}

// savedAs fills in the dialog to save, which is open or opens now. The name is
// empty there and the one that is proposed shows: without a name that one is
// used.
async function savedAs(name = '') {
    await until('the dialog to save', `document.querySelector('#save').open`);
    const field = `document.querySelector('#save input[name=name]')`;
    assert.equal(await js(`${field}.value`), '');
    const proposed = await js(`${field}.placeholder`);
    assert.notEqual(proposed, '');
    if (name !== '') await js(`${field}.value = ${JSON.stringify(name)}`);
    await picture('save');
    await click('#save button[value=save]');
    const used = name || proposed;
    const file = join(downloads, used + '.pdf');
    for (let i = 0; !existsSync(file); i++) {
        assert(i < 200, `no ${used}.pdf came down, there is: ${readdirSync(downloads)}`);
        await sleep(100);
    }
    await sleep(200); // until it is whole
    return { name: used, info: execFileSync('pdfinfo', [file], { encoding: 'utf8' }) };
}

// setting chooses something in the settings.
async function setting(selector, shot = '') {
    await click(tool('Settings'));
    await until('the settings', `document.querySelector('#settings').open`);
    await js(`(() => {
        const input = document.querySelector('#settings ${selector}');
        input.checked = !input.checked;
        input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    if (shot) await picture(shot);
    await click('#settings button[value=close]');
}

let shot = 0;
async function picture(name) {
    if (!keepShots) return;
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(shots, `${String(++shot).padStart(2, '0')}-${name}.png`), Buffer.from(data, 'base64'));
}

const steps = [];
const timings = [];
async function step(name, f) {
    const from = Date.now();
    try {
        await f();
        steps.push(`ok    ${name} (${Date.now() - from} ms)`);
    } catch (err) {
        steps.push(`FAIL  ${name}\n      ${String(err.stack ?? err).replaceAll('\n', '\n      ')}`);
        throw err;
    }
}

// ---- the checks ----

let failed = false;
try {
    await step('it starts, and the service worker keeps the files', async () => {
        await send('Page.navigate', { url });
        await until('the app', `document.querySelectorAll('#docbar button').length === 5`);
        // A computer has no camera app: pictures are imported, and Scan does
        // not show.
        assert.match(await js(`document.querySelector('#hint').textContent`), /Click Import/);
        assert.deepEqual(await js(`['Scan', 'Import'].map((label) => document.querySelector('#app button.tool[aria-label="' + label + '"]').getBoundingClientRect().width > 0)`), [false, true]);
        await until('the service worker', `navigator.serviceWorker.ready.then(() => navigator.serviceWorker.controller !== null)`);
        const kept = await js(`caches.keys().then(async (keys) => (await (await caches.open(keys[0])).keys()).length)`);
        assert(kept >= 25, `only ${kept} files are kept`);
    });

    await step('it can be installed', async () => {
        const manifest = await send('Page.getAppManifest');
        assert.deepEqual(manifest.errors, []);
        assert.equal(manifest.url, url + 'manifest.json');
        const parsed = JSON.parse(manifest.data);
        assert.equal(new URL(parsed.start_url, manifest.url).href, url);
        assert.equal(new URL(parsed.scope, manifest.url).href, url);
        const { installabilityErrors } = await send('Page.getInstallabilityErrors');
        assert.deepEqual(installabilityErrors, []);
    });

    let first;
    await step('a photo is imported: the paper is cut out of it', async () => {
        await choose(upright);
        await until('a page', `document.querySelectorAll('.thumb').length === 1`);
        first = await shown();
        // A4 at 150 dots per inch.
        assert.deepEqual([first.w, first.h], [1240, 1754]);
    });

    await step('a photo that a phone took on its side is turned upright', async () => {
        await choose(sideways, join(tmp, 'notes.txt'));
        await until('a second page', `document.querySelectorAll('.thumb').length === 2`);
        const second = await shown();
        assert.deepEqual([second.w, second.h], [1240, 1754]);
        assert(apart(first, second) < 4, `the pages are ${apart(first, second)} grey levels apart`);
    });

    await step('a page is turned, and that is undone', async () => {
        await click(tool('Turn Right'));
        await until('the page on its side', `document.querySelector('#page').dataset.size === '1754x1240'`);
        const turned = await shown();
        assert.deepEqual([turned.w, turned.h], [1754, 1240]);
        await click(tool('Undo'));
        await until('the page upright', `document.querySelector('#page').dataset.size === '1240x1754'`);
        assert(apart(first, await shown()) < 4);
    });

    await step('a page is dragged to another place with the mouse, and that is undone', async () => {
        const mouse = (type, x, y) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
        const [a, b] = await order();
        const one = await thumb(0), two = await thumb(1);
        // A click shows a page, and does not move it.
        await mouse('mousePressed', one.x, one.y);
        await mouse('mouseReleased', one.x, one.y);
        await until('the first page', `document.querySelector('#page').dataset.id === '${a}' && !document.querySelector('#page').hidden`);
        assert.deepEqual(await order(), [a, b]);
        // The second page is dragged to above the first one, which makes room.
        await mouse('mousePressed', two.x, two.y);
        for (let y = two.y - 20; y > one.y - 30; y -= 20) await mouse('mouseMoved', two.x, y);
        assert.equal(await js(`document.querySelector('#strip').classList.contains('sorting') && document.querySelectorAll('.thumb')[1].classList.contains('held')`), true);
        assert.match(await js(`document.querySelectorAll('.thumb')[0].style.transform`), /^translateY\(1\d\d(\.\d+)?px\)$/);
        assert.deepEqual(await order(), [a, b]); // not before it is let go
        await picture('drag');
        await mouse('mouseReleased', two.x, one.y - 30);
        await until('the pages in the other order', `document.querySelector('.thumb').dataset.id === '${b}' && ${still}`);
        assert.deepEqual(await order(), [b, a]);
        // The page that was dragged is the one that is shown, as the first.
        await until('the page that was dragged', `document.querySelector('#page').dataset.id === '${b}' && !document.querySelector('#page').hidden`);
        assert.deepEqual(await js(`[document.querySelector('.thumb.on').getAttribute('aria-label'), ...[...document.querySelectorAll('.thumb span')].map((s) => s.textContent)]`), ['Page 1', '1', '2']);
        // A page that is let go where it was stays there.
        const top = await thumb(0);
        await mouse('mousePressed', top.x, top.y);
        await mouse('mouseMoved', top.x, top.y + 20);
        await mouse('mouseMoved', top.x, top.y + 2);
        await mouse('mouseReleased', top.x, top.y + 2);
        await until('the page back at its place', still);
        assert.deepEqual(await order(), [b, a]);
        // Esc gives a drag up.
        await mouse('mousePressed', top.x, top.y);
        await mouse('mouseMoved', top.x, top.y + 60);
        await mouse('mouseMoved', top.x, top.y + 160);
        assert.equal(await js(`document.querySelector('.thumb').classList.contains('held')`), true);
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        assert.equal(await js(still), true);
        await mouse('mouseReleased', top.x, top.y + 160);
        await sleep(300);
        assert.deepEqual(await order(), [b, a]);
        assert.equal(await js(`document.querySelector('.thumb.on').dataset.id`), b);
        // Shift and Page Down move the page as well, and undo takes both back.
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34, modifiers: 8 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34, modifiers: 8 });
        await until('the pages in their first order', `document.querySelector('.thumb').dataset.id === '${a}'`);
        assert.deepEqual(await order(), [a, b]);
        await click(tool('Undo'));
        await until('the key undone', `document.querySelector('.thumb').dataset.id === '${b}'`);
        await click(tool('Undo'));
        await until('the drag undone', `document.querySelector('.thumb').dataset.id === '${a}'`);
        assert.deepEqual(await order(), [a, b]);
        await until('the second page', `document.querySelector('#page').dataset.id === '${b}' && !document.querySelector('#page').hidden`);
    });

    await step('Ctrl and the wheel make the page larger, to its own pixels, and it can be moved', async () => {
        await shown();
        const fits = await where();
        assert.equal(fits.zoom, 1);
        assert(fits.pixels < fits.real, JSON.stringify(fits));
        const x = fits.x + fits.w / 2, y = fits.y + fits.h / 2;
        const mouse = (type, x, y, more = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mousePressed' || type === 'mouseMoved' ? 1 : 0, clickCount: 1, ...more });
        const wheel = (deltaY, modifiers) => send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY, modifiers });
        for (let i = 0; i < 12; i++) await wheel(-100, 2); // with Ctrl
        await until('the page in its own pixels', `document.querySelector('#page').width === ${fits.real}`);
        const large = await where();
        assert(large.zoom >= 4 && large.w >= 4 * fits.w - 1, JSON.stringify(large));
        // It fills the view: no side of it is inside.
        const fills = (p) => p.x <= p.view.x + 17 && p.y <= p.view.y + 17 && p.x + p.w >= p.view.x + p.view.w - 17 && p.y + p.h >= p.view.y + p.view.h - 17;
        assert(fills(large), JSON.stringify(large));
        await picture('zoom');
        // The mouse moves it, and so does the wheel.
        await mouse('mousePressed', x, y);
        await mouse('mouseMoved', x - 60, y - 40);
        await mouse('mouseMoved', x - 120, y - 80);
        await mouse('mouseReleased', x - 120, y - 80);
        const moved = await where();
        assert.deepEqual([Math.round(moved.x - large.x), Math.round(moved.y - large.y)], [-120, -80]);
        await wheel(100, 0);
        const scrolled = await where();
        assert.deepEqual([Math.round(scrolled.x - moved.x), Math.round(scrolled.y - moved.y)], [0, -100]);
        // It cannot be moved out of the view.
        for (let i = 0; i < 80; i++) await wheel(100, 0);
        assert(fills(await where()), JSON.stringify(await where()));
        // Two clicks: as large as fits again, and with no more pixels than that.
        for (let i = 1; i <= 2; i++) {
            await mouse('mousePressed', x, y, { clickCount: i });
            await mouse('mouseReleased', x, y, { clickCount: i });
        }
        await until('the page as large as fits', `document.querySelector('#page').dataset.zoom === '1' && document.querySelector('#page').width === ${fits.pixels}`);
        const again = await where();
        assert.deepEqual([again.x, again.y, again.w, again.h], [fits.x, fits.y, fits.w, fits.h]);
        // And two clicks more make it larger at once.
        for (let i = 1; i <= 2; i++) {
            await mouse('mousePressed', x, y, { clickCount: i });
            await mouse('mouseReleased', x, y, { clickCount: i });
        }
        await until('the page in its own pixels', `Number(document.querySelector('#page').dataset.zoom) >= 2 && document.querySelector('#page').width === ${fits.real}`);
        for (let i = 0; i < 12; i++) await wheel(100, 2);
        await until('the page as large as fits', `document.querySelector('#page').dataset.zoom === '1' && document.querySelector('#page').width === ${fits.pixels}`);
    });

    await step('the settings change the page that is shown, and are kept', async () => {
        const before = await shown();
        await setting('input[value=bw]', 'settings');
        const bw = await shown(before);
        assert(apart(before, bw) > 1, 'the page did not change');
        assert.equal(await js(`JSON.parse(localStorage.getItem('docscan')).mode`), 'bw');
        await setting('input[value=color]');
        assert(apart(before, await shown(bw)) < 1, 'the colours did not come back');
        assert.equal(await js(`JSON.parse(localStorage.getItem('docscan')).mode`), 'color');
    });

    await step('the corners can be shown and dragged', async () => {
        const before = await shown();
        await click(tool('Corners'));
        await until('the photo with the corners', `document.querySelector('#page').dataset.size === '${size}' && !document.querySelector('#page').hidden`);
        await picture('corners');
        // Drag the first corner a little inwards, and apply.
        const at = await js(`(() => {
            const r = document.querySelector('#page').getBoundingClientRect();
            return { x: r.left + ${list.Photos.find((p) => p.Name === 'a4-both-ways').Quad[0].X} / ${photo.W} * r.width,
                     y: r.top + ${list.Photos.find((p) => p.Name === 'a4-both-ways').Quad[0].Y} / ${photo.H} * r.height };
        })()`);
        const mouse = (type, x, y) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
        await mouse('mousePressed', at.x, at.y);
        await mouse('mouseMoved', at.x + 20, at.y + 20);
        await mouse('mouseMoved', at.x + 40, at.y + 40);
        await mouse('mouseReleased', at.x + 40, at.y + 40);
        await picture('corners-dragged');
        await click('#actions button.primary'); // Apply
        await until('the page again', `document.querySelector('#page').dataset.size !== '${size}' && !document.querySelector('#page').hidden`);
        assert(apart(before, await shown(before)) > 0.5, 'the page is the same after its corner was dragged');
        await click(tool('Undo'));
        await until('the corners undone', `!document.querySelector('${tool('Redo')}').disabled`);
    });

    await step('the pages are saved as a PDF file, with the downloads', async () => {
        const info = await saved('First');
        assert.match(info, /Pages:\s+2\b/);
        assert.match(info, /Page size:\s+595\.\d+ x 841\.\d+ pts \(A4\)/);
        assert.match(info, /Producer:\s+docscan/);
    });

    await step('without a server it starts again, from what was kept', async () => {
        server.close();
        server.closeAllConnections();
        await assert.rejects(fetch(url), 'the server is still there');
        // Nothing comes from what the browser itself remembers of the pages it
        // saw: only the service worker can answer.
        await send('Network.enable');
        await send('Network.setCacheDisabled', { cacheDisabled: true });
        await js(`window.before = true`);
        await send('Page.navigate', { url });
        await until('the app', `!window.before && document.querySelectorAll('#docbar button').length === 5`);
        assert.equal(await js(`location.href`), url);
        assert.equal(await pages(), 0);
        assert.equal(await js(`navigator.serviceWorker.controller !== null`), true);
        assert.match(await js(`document.querySelector('#hint').textContent`), /Click Import/);
    });

    await step('and imports a photo there', async () => {
        await choose(upright);
        await until('a page', `document.querySelectorAll('.thumb').length === 1`);
        const again = await shown();
        assert(apart(first, again) < 1, `the page is ${apart(first, again)} grey levels from the one before`);
    });

    await step('a photo of more pixels than are of use is made smaller', async () => {
        const from = Date.now();
        await choose(large);
        await until('a second page', `document.querySelectorAll('.thumb').length === 2`, 60_000);
        const page = await shown();
        assert.deepEqual([page.w, page.h], [1240, 1754]);
        assert(apart(first, page) < 4, `the page is ${apart(first, page)} grey levels from the one of the small photo`);
        timings.push(`a photo of 4500 by 6000 became a page in ${Date.now() - from} ms`);
        await click(tool('Delete'));
        await until('one page', `document.querySelectorAll('.thumb').length === 1`);
    });

    await step('and all of it is saved as a PDF file, still without a server', async () => {
        const count = await pages();
        const info = await saved('Offline');
        assert.match(info, new RegExp(`Pages:\\s+${count}\\b`));
        assert.equal(await banner(), 'Saved as Offline.pdf, with the downloads.');
    });

    await step('a phone: Scan opens its camera app, and the photo becomes a page', async () => {
        await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
        await send('Emulation.setTouchEmulationEnabled', { enabled: true });
        await js(`window.before = true`);
        await send('Page.navigate', { url });
        await until('the app', `!window.before && document.querySelectorAll('#docbar button').length === 5`);
        assert.equal(await js(`matchMedia('(pointer: coarse)').matches && document.documentElement.classList.contains('touch')`), true);
        assert.match(await js(`document.querySelector('#hint').textContent`), /Tap Scan and take a photo/);
        await picture('phone-start');

        // The camera app cannot be here: the browser tells which input asks
        // for a file, and the photo is given to it.
        await send('Page.setInterceptFileChooserDialog', { enabled: true });
        const asked = told('Page.fileChooserOpened');
        await click(tool('Scan'));
        const chooser = await asked;
        const { node } = await send('DOM.describeNode', { backendNodeId: chooser.backendNodeId });
        const attributes = Object.fromEntries(node.attributes.flatMap((v, i, all) => i % 2 === 0 ? [[v, all[i + 1]]] : []));
        assert.equal(attributes.id, 'photo');
        assert.equal(attributes.capture, 'environment');
        assert.equal(chooser.mode, 'selectSingle');
        await send('DOM.setFileInputFiles', { files: [upright], backendNodeId: chooser.backendNodeId });
        await send('Page.setInterceptFileChooserDialog', { enabled: false });
        await until('a page', `document.querySelectorAll('.thumb').length === 1`);
        const page = await shown();
        assert.deepEqual([page.w, page.h], [1240, 1754]);
        // It is the page that Import makes of the same photo.
        await choose(upright);
        await until('a second page', `document.querySelectorAll('.thumb').length === 2`);
        const imported = await shown(page);
        assert(apart(page, imported) < 1, `the page is ${apart(page, imported)} grey levels from the one that was imported`);
        await click(tool('Delete'));
        await until('one page', `document.querySelectorAll('.thumb').length === 1`);
        // Scan shows here, and there is no picture of a camera in the page:
        // that is for the camera app.
        assert.equal(await js(`document.querySelector('${tool('Scan')}').getBoundingClientRect().width > 0`), true);
        assert.equal(await js(`document.querySelector('video') === null && document.querySelector('#actions').hidden`), true);
    });

    await step('the size of a phone: the buttons that scan are below', async () => {
        await shown();
        const where = await js(`(() => {
            const r = (s) => document.querySelector(s).getBoundingClientRect().toJSON();
            return { doc: r('#docbar').top, page: r('#pagebar').bottom, view: r('#view'), strip: r('#strip'), wide: document.documentElement.scrollWidth };
        })()`);
        assert(where.doc > 700 && where.page < 80, JSON.stringify(where));
        assert(where.strip.top > where.view.bottom - 1 && where.strip.height < 100, JSON.stringify(where));
        assert.equal(where.wide, 390);
        // Every button that shows is inside the window.
        const outside = await js(`[...document.querySelectorAll('#app button.tool')].filter((b) => {
            const r = b.getBoundingClientRect();
            return r.width > 0 && (r.left < 0 || r.right > 390.5);
        }).map((b) => b.getAttribute('aria-label'))`);
        assert.deepEqual(outside, []);
        // Undo and redo are for a computer: a phone shows no buttons for them.
        // Nor for moving a page, which is held and dragged there.
        assert.deepEqual(await js(`['Undo', 'Redo', 'Move Up', 'Move Down'].map((l) => document.querySelector('#app button.tool[aria-label="' + l + '"]').getBoundingClientRect().width)`), [0, 0, 0, 0]);
        assert.deepEqual(await js(`[...document.querySelectorAll('#pagebar button.tool')].filter((b) => b.getBoundingClientRect().width > 0).map((b) => b.getAttribute('aria-label'))`), ['Turn Left', 'Turn Right', 'Corners', 'Delete', 'About']);
        await picture('phone-page');
    });

    await step('a phone: Corners shows the paper that was found on the photo', async () => {
        await click(tool('Corners'));
        await until('the photo with the corners', `document.querySelector('#page').dataset.size === '${size}' && !document.querySelector('#page').hidden`);
        assert.deepEqual(await js(`[...document.querySelectorAll('#actions button')].map((b) => b.textContent)`), ['Cancel', 'Apply']);
        assert.equal(await banner(), 'Drag the corners to those of the paper.');
        await picture('phone-corners');
        await click('#actions button:not(.primary)'); // Cancel
        await until('the page again', `document.querySelector('#page').dataset.size !== '${size}' && !document.querySelector('#page').hidden`);
    });

    await step('a phone: a page that is held is dragged to another place, a finger that moves at once scrolls', async () => {
        const touch = (type, points) => send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
        const scrolled = () => js(`document.querySelector('#strip').scrollLeft`);
        // More pages than fit next to each other.
        await choose(upright, upright, upright, upright, upright, upright);
        await until('seven pages', `document.querySelectorAll('.thumb').length === 7 && document.querySelector('#banner').hidden`, 90_000);
        await shown();
        await js(`document.querySelector('#strip').scrollLeft = 0`);
        const before = await order();

        // A tap shows a page.
        const second = await thumb(1);
        await touch('touchStart', [[second.x, second.y]]);
        await touch('touchEnd', []);
        await until('the second page', `document.querySelector('#page').dataset.id === '${before[1]}' && !document.querySelector('#page').hidden`);

        // A finger that moves at once scrolls the pages, and moves none.
        const fourth = await thumb(3);
        await touch('touchStart', [[fourth.x, fourth.y]]);
        for (let d = 15; d <= 150; d += 15) await touch('touchMove', [[fourth.x - d, fourth.y]]);
        await touch('touchEnd', []);
        await until('the pages to scroll', `document.querySelector('#strip').scrollLeft > 40`);
        assert.deepEqual(await order(), before);
        assert.equal(await js(still), true);
        await sleep(600); // until they lie still
        await js(`document.querySelector('#strip').scrollLeft = 0`);

        // A finger that holds the first page takes it loose, and drags it to
        // behind the third one. The pages do not scroll then.
        const one = await thumb(0), three = await thumb(2);
        await touch('touchStart', [[one.x, one.y]]);
        await sleep(600);
        assert.equal(await js(`document.querySelector('.thumb').classList.contains('held')`), true);
        for (let x = one.x + 15; x < three.x + 15; x += 15) await touch('touchMove', [[x, one.y]]);
        await touch('touchMove', [[three.x + 15, one.y]]);
        await picture('phone-drag');
        await touch('touchEnd', []);
        await until('the first page behind the third', `document.querySelectorAll('.thumb')[2].dataset.id === '${before[0]}' && ${still}`);
        assert.deepEqual(await order(), [before[1], before[2], before[0], ...before.slice(3)]);
        assert.equal(await scrolled(), 0);
        await until('the page that was dragged', `document.querySelector('#page').dataset.id === '${before[0]}' && !document.querySelector('#page').hidden`);
        assert.equal(await js(`document.querySelector('.thumb.on').getAttribute('aria-label')`), 'Page 3');

        // Dragged to the end of the strip it scrolls the pages along, and it
        // becomes the last one.
        const third = await thumb(2);
        await touch('touchStart', [[third.x, third.y]]);
        await sleep(600);
        for (let x = third.x + 20; x < 380; x += 20) await touch('touchMove', [[x, third.y]]);
        await touch('touchMove', [[380, third.y]]);
        await until('the pages to scroll along', `document.querySelector('#strip').scrollLeft >= document.querySelector('#strip').scrollWidth - document.querySelector('#strip').clientWidth - 1`);
        await touch('touchMove', [[381, third.y]]);
        await touch('touchEnd', []);
        await until('the page at the end', `document.querySelectorAll('.thumb')[6].dataset.id === '${before[0]}' && ${still}`);
        assert.deepEqual(await order(), [before[1], before[2], ...before.slice(3), before[0]]);

        for (let n = 7; n > 1; n--) {
            await click(tool('Delete'));
            await until('a page less', `document.querySelectorAll('.thumb').length === ${n - 1}`);
        }
    });

    await step('a phone: two fingers make the page larger, one moves it, two taps undo that', async () => {
        await shown();
        const fits = await where();
        assert.equal(fits.zoom, 1);
        const x = Math.round(fits.x + fits.w / 2), y = Math.round(fits.y + fits.h / 2);
        const touch = (type, points) => send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
        await touch('touchStart', [[x - 30, y], [x + 30, y]]);
        for (let d = 40; d <= 120; d += 10) await touch('touchMove', [[x - d, y], [x + d, y]]);
        await touch('touchEnd', []);
        await until('the page in its own pixels', `document.querySelector('#page').width === ${fits.real}`);
        const large = await where();
        assert(Math.abs(large.zoom - 4) < 0.05, JSON.stringify(large)); // the fingers went four times as far apart
        // What was between the fingers is still there: the middle of the page.
        assert(Math.abs(large.x + large.w / 2 - x) < 1 && Math.abs(large.y + large.h / 2 - y) < 1, JSON.stringify(large));
        await picture('phone-zoom');

        await touch('touchStart', [[x, y]]);
        await touch('touchMove', [[x + 30, y + 40]]);
        await touch('touchMove', [[x + 60, y + 80]]);
        await touch('touchEnd', []);
        const moved = await where();
        assert.deepEqual([Math.round(moved.x - large.x), Math.round(moved.y - large.y)], [60, 80]);

        for (let i = 0; i < 2; i++) {
            await touch('touchStart', [[x, y]]);
            await touch('touchEnd', []);
        }
        await until('the page as large as fits', `document.querySelector('#page').dataset.zoom === '1'`);
        const again = await where();
        assert.deepEqual([again.x, again.y, again.w, again.h], [fits.x, fits.y, fits.w, fits.h]);
    });

    await step('a phone: About is the last button above the page, and fills the screen', async () => {
        // It is not in the settings.
        await click(tool('Settings'));
        await until('the settings', `document.querySelector('#settings').open`);
        assert.equal(await js(`[...document.querySelectorAll('#settings button')].some((b) => b.textContent === 'About')`), false);
        await picture('phone-settings');
        await click('#settings button[value=close]');
        await until('the settings closed', `!document.querySelector('#settings').open`);
        // It is at the right end of the bar, with every other button at its left.
        const bar = await js(`(() => {
            const shown = [...document.querySelectorAll('#pagebar button.tool')].map((b) => b.getBoundingClientRect()).filter((r) => r.width > 0);
            const about = document.querySelector('${tool('About')}').getBoundingClientRect();
            return { right: about.right, left: about.left, others: shown.filter((r) => r.left !== about.left).map((r) => r.right), disabled: document.querySelector('${tool('About')}').disabled };
        })()`);
        assert(bar.right > 370 && bar.right <= 390 && bar.others.length === 4 && bar.others.every((r) => r <= bar.left + 0.5) && !bar.disabled, JSON.stringify(bar));
        await click(tool('About'));
        await until('About', `document.querySelector('#help').open`);
        const about = await js(`(() => {
            const r = (s) => document.querySelector(s).getBoundingClientRect().toJSON();
            const logo = document.querySelector('#help img');
            return {
                box: r('#help'), close: r('#help button[value=close]'), logo: r('#help img'), drawn: logo.complete && logo.naturalWidth > 0,
                scan: [...document.querySelectorAll('#help li')].filter((li) => li.offsetParent !== null && li.textContent.startsWith('Scan')).map((li) => li.textContent.replace(/\\s+/g, ' ')),
                keys: [...document.querySelectorAll('#help p')].filter((e) => e.offsetParent !== null && e.textContent.includes('Keys:')).length,
                version: document.querySelector('#version').textContent,
            };
        })()`);
        assert.deepEqual([about.box.left, about.box.top, about.box.width, about.box.height], [0, 0, 390, 844], JSON.stringify(about.box));
        assert(about.close.bottom <= 844 && about.close.bottom > 780, JSON.stringify(about.close));
        assert(about.drawn && about.logo.width >= 48 && about.logo.top >= 0, JSON.stringify(about.logo));
        assert.equal(about.scan.length, 1);
        assert.match(about.scan[0], /^Scan opens the camera\./);
        assert.equal(about.keys, 0);
        assert.match(about.version, /^\d+\.\d+\.\d+$/);
        await picture('phone-about');
        await click('#help button[value=close]');
    });

    await step('New has pages that were not saved saved first, under the name that shows', async () => {
        await click(tool('New'));
        await until('the question', `document.querySelector('#ask').open`);
        assert.deepEqual(await js(`[...document.querySelectorAll('#ask menu button')].map((b) => b.textContent)`), ['Cancel', 'Save']);
        await picture('phone-new');
        await click('#ask button[value=cancel]');
        await until('the question gone', `!document.querySelector('#ask').open`);
        assert.equal(await pages(), 1);

        await click(tool('New'));
        await until('the question', `document.querySelector('#ask').open`);
        await click('#ask button[value=save]');
        await until('the dialog to save', `document.querySelector('#save').open`);
        // A phone would put its keyboard over the dialog: Save has the focus.
        assert.equal(await js(`document.activeElement.value`), 'save');
        const { name, info } = await savedAs();
        assert.match(name, /^Scan \d{4}-\d\d-\d\d$/);
        assert.match(info, /Pages:\s+1\b/);
        await until('a new document', `document.querySelectorAll('.thumb').length === 0`);
        assert.equal(await js(`document.querySelector('${tool('New')}').disabled`), true);
    });

    await step('nothing went wrong on the way', async () => {
        assert.deepEqual(problems, []);
    });
} catch {
    failed = true;
    await picture('failed').catch(() => { });
}

console.log(steps.join('\n'));
if (timings.length > 0) console.log('\n' + timings.join('\n'));
if (problems.length > 0) console.log('\nThe browser said:\n  ' + problems.join('\n  '));
ws.close();
browser.kill();
server.close();
server.closeAllConnections();
await new Promise((done) => browser.once('exit', done));
if (!keepShots) rmSync(tmp, { recursive: true, force: true });
else rmSync(join(tmp, 'profile'), { recursive: true, force: true });
console.log(failed ? '\nFAILED' : `\nAll ${steps.length} steps passed.`);
process.exit(failed ? 1 : 0);
