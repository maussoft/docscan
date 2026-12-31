// Compares the TypeScript of docscan (src/scan, compiled to web/js/scan) with
// the Go code of scan4win that it is a port of (internal/scan), on the photos
// and the results that tools/fixtures made. Go and JavaScript do not round the
// same everywhere, and do not sort the same, so a little is allowed: a corner
// can be a twentieth of a pixel off, and a pixel a level.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { Bitmap } from '../web/js/scan/bitmap.js';
import { detect } from '../web/js/scan/detect.js';
import { Page } from '../web/js/scan/page.js';
import { Watcher, merge } from '../web/js/scan/watch.js';

const dir = new URL('./fixtures/', import.meta.url);
const fixtures = JSON.parse(readFileSync(new URL('fixtures.json', dir), 'utf8'));

const load = (p) => new Bitmap(p.W, p.H, p.N, new Uint8Array(readFileSync(new URL(p.file, dir))));

// far is the largest distance between the corners of two sheets.
function far(mine, theirs) {
    let most = 0;
    for (let i = 0; i < 4; i++) most = Math.max(most, Math.hypot(mine[i].x - theirs[i].X, mine[i].y - theirs[i].Y));
    return most;
}

// differ is the part of the bytes of two pictures that differ by more than a
// number of levels.
function differ(mine, theirs, levels) {
    assert.equal(mine.w, theirs.W, 'width');
    assert.equal(mine.h, theirs.H, 'height');
    assert.equal(mine.n, theirs.N, 'bytes per pixel');
    const want = readFileSync(new URL(theirs.file, dir));
    let n = 0;
    for (let i = 0; i < want.length; i++) {
        if (Math.abs(mine.pix[i] - want[i]) > levels) n++;
    }
    return n / want.length;
}

function samePage(page, want) {
    const l = page.look;
    assert.ok(far(l.quad, want.Quad) < 0.05, `a corner is ${far(l.quad, want.Quad).toFixed(3)} pixels off`);
    assert.equal(l.paper, want.Paper, 'paper');
    assert.ok(Math.abs(l.w - want.W) < 1e-6 && Math.abs(l.h - want.H) < 1e-6, `the size is ${l.w} x ${l.h}, want ${want.W} x ${want.H}`);
    assert.equal(l.dpi, want.DPI);
    assert.equal(l.mode, want.Mode);
    assert.equal(l.clean, want.Clean, 'clean');
    assert.equal(l.edge, want.Edge, 'edge');
    // Black and white is all or nothing: a pixel that is a level off at the
    // border between the two is another colour.
    const part = differ(page.bits(), want.Bits, 1);
    assert.ok(part < (l.mode === 'bw' ? 0.002 : 0.0005), `${(part * 100).toFixed(3)}% of the page differs`);
}

const pages = new Map();

for (const p of fixtures.Photos) {
    test(`photo: ${p.Name}`, () => {
        const src = load(p.Src);
        const d = detect(src);
        assert.equal(d.found, p.Found, 'found');
        if (p.Found) assert.ok(far(d.quad, p.Quad) < 0.05, `a corner is ${far(d.quad, p.Quad).toFixed(3)} pixels off`);
        const page = Page.newPhoto(src, p.DPI, p.Mode, p.Paper);
        samePage(page, p.Page);
        pages.set(p.Name, page);
    });
}

for (const e of fixtures.Edits) {
    test(`edit: ${e.Name}`, () => {
        const page = pages.get(fixtures.EditOf);
        assert.ok(page, 'the photo of the edits was not made');
        const a = e.Args ?? [];
        let made;
        switch (e.Do) {
            case 'turn': made = page.turn(a[0] === 1); break;
            case 'crop': made = page.crop(a[0], a[1], a[2], a[3]); break;
            case 'corners': made = page.setCorners([0, 1, 2, 3].map((i) => ({ x: a[i * 2], y: a[i * 2 + 1] })), e.Text); break;
            case 'paper': made = page.setPaper(e.Text); break;
            case 'dpi': made = page.setDPI(a[0]); break;
            case 'mode': made = page.setMode(e.Text); break;
        }
        samePage(made, e.Page);
    });
}

for (const w of fixtures.Watches) {
    test(`watch: ${w.Name}`, () => {
        const watcher = new Watcher();
        watcher.auto = w.Auto;
        const theirs = new Map(); // what Go saw in every picture
        let pictures = 0;
        w.Sights.forEach((want, i) => {
            if (want.Force) watcher.force(want.Now);
            const frame = load(want.Frame);
            theirs.set(frame, want);
            const s = watcher.look(frame, want.Now);
            assert.equal(s.found, want.Found, `step ${i}: found`);
            assert.equal(s.taken, want.Taken, `step ${i}: taken`);
            assert.ok(Math.abs(s.progress - want.Progress) < 1e-9, `step ${i}: progress ${s.progress}, want ${want.Progress}`);
            if (want.Found) assert.ok(far(s.quad, want.Quad) < 0.05, `step ${i}: a corner is ${far(s.quad, want.Quad).toFixed(3)} pixels off`);
            assert.equal(s.frames !== null, want.Picture !== null, `step ${i}: a picture`);
            if (s.frames === null) return;
            pictures++;
            // With the corners that Go found the picture is the same, byte
            // for byte.
            const same = s.frames.map((f) => ({ ...f, quad: f.quad && theirs.get(f.bits).Quad.map((p) => ({ x: p.X, y: p.Y })) }));
            assert.equal(differ(merge(same).bits, want.Picture.Bits, 0), 0, 'the picture differs');
            // With its own corners, which are a hair off, some pixels are a
            // level off: putting pictures on each other stops when it is
            // near enough, and that is a step earlier or later. Making the
            // picture sharper makes that three levels.
            const m = merge(s.frames);
            assert.equal(m.found, want.Picture.Found, 'paper in the picture');
            assert.ok(far(m.quad, want.Picture.Quad) < 0.05, `a corner of the picture is ${far(m.quad, want.Picture.Quad).toFixed(3)} pixels off`);
            const part = differ(m.bits, want.Picture.Bits, 3);
            assert.ok(part < 0.001, `${(part * 100).toFixed(3)}% of the picture differs`);
        });
        assert.equal(pictures, 1, 'pictures taken');
    });
}
