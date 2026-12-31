// Tries docscan in a real browser, without a window: imports photos, edits a
// page, saves a PDF file, then takes the server away and does it again from
// what the service worker kept, with a camera that shows a film of a sheet of
// paper. See "npm run e2e".
//
// It needs Chromium (or Chrome: set CHROME to its path), ffmpeg, ImageMagick
// and pdfinfo, and the fixtures of "npm run fixtures".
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

// ---- what the browser is given: photos, and a film for its camera ----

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

const run = list.Watches.find((w) => w.Name === 'camera');
const film = join(tmp, 'camera.y4m');
const frames = Buffer.concat(run.Sights.map((s) => readFileSync(join(fixtures, s.Frame.file))));
execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${run.Sights[0].Frame.W}x${run.Sights[0].Frame.H}`,
    '-r', '100/13', '-i', '-', '-pix_fmt', 'yuv420p', film], { input: frames, maxBuffer: 1 << 30 });

// ---- the server and the browser ----

process.argv[2] = '0'; // any port that is free
const { server } = await import('./serve.mjs');
await new Promise((done) => server.listening ? done() : server.once('listening', done));
const url = `http://localhost:${server.address().port}/docscan/`;

const chrome = process.env.CHROME ?? ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find(existsSync);
assert(chrome, 'no Chromium found: set CHROME to its path');
const browser = spawn(chrome, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${join(tmp, 'profile')}`, '--no-first-run', '--no-default-browser-check',
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${film}`,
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
    }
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
const banner = () => js(`document.querySelector('#banner').hidden ? '' : document.querySelector('#banner span').textContent`);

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
async function saved(name) {
    await click(tool('Save'));
    await until('the dialog to save', `document.querySelector('#save').open`);
    assert.match(await js(`document.querySelector('#save input[name=name]').value`), /^Scan \d{4}-\d\d-\d\d$/);
    await js(`document.querySelector('#save input[name=name]').value = ${JSON.stringify(name)}`);
    await click('#save button[value=save]');
    const file = join(downloads, name + '.pdf');
    for (let i = 0; !existsSync(file); i++) {
        assert(i < 200, `no ${name}.pdf came down, there is: ${readdirSync(downloads)}`);
        await sleep(100);
    }
    await sleep(200); // until it is whole
    return execFileSync('pdfinfo', [file], { encoding: 'utf8' });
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
        assert.match(await js(`document.querySelector('#hint').textContent`), /Scan/);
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
        assert.match(await js(`document.querySelector('#hint').textContent`), /Scan/);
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

    await step('the size of a phone: the buttons that scan are below', async () => {
        await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
        await send('Emulation.setTouchEmulationEnabled', { enabled: true });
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
        await picture('phone-page');
    });

    await step('the camera sees a sheet of paper, and takes the picture by itself', async () => {
        await click(tool('Scan'));
        await until('the camera', `document.querySelector('#video').videoWidth > 0`);
        assert.equal(await js(`document.querySelector('${tool('Take Picture')}') !== null`), true);
        const seen = new Set();
        const from = Date.now();
        const end = from + 40_000;
        while (await pages() < 2) {
            assert(Date.now() < end, `no picture was taken, the camera said: ${[...seen].join(' | ')}`);
            const text = (await banner()).replace(/\d+%/, '%');
            if (!seen.has(text)) {
                seen.add(text);
                if (text.startsWith('Hold still... %')) await picture('phone-camera');
            }
            await sleep(50);
        }
        timings.push(`the camera made a page ${Date.now() - from} ms after it was turned on`);
        assert([...seen].some((t) => t.startsWith('Hold still')), `the camera said: ${[...seen].join(' | ')}`);
        await click('#actions button.primary'); // Done
        await until('the camera off', `document.querySelector('#video').hidden && document.querySelector('#video').srcObject === null`);
        const page = await shown();
        assert(page.w < page.h, 'the page of the camera lies on its side');
        await picture('phone-scanned');
    });

    await step('the camera takes a picture when it is told to', async () => {
        const before = await pages();
        await setting('input[name=auto]');
        assert.equal(await js(`JSON.parse(localStorage.getItem('docscan')).auto`), false);
        await click(tool('Scan'));
        await until('the camera to see paper', `/Tap Take Picture|Press Space/.test(document.querySelector('#banner span').textContent)`, 30_000);
        await click(tool('Take Picture'));
        await until('one more page', `document.querySelectorAll('.thumb').length === ${before + 1}`, 40_000);
        await click('#actions button.primary'); // Done
        await shown();
    });

    await step('and all of it is saved as a PDF file, still without a server', async () => {
        const count = await pages();
        const info = await saved('Offline');
        assert.match(info, new RegExp(`Pages:\\s+${count}\\b`));
        assert.equal(await banner(), 'Saved as Offline.pdf, with the downloads.');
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
