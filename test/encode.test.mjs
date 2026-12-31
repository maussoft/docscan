// Tests the files that docscan makes: PNG, PDF and ZIP. They are read back
// here, with what Node has.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync, crc32 } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Bitmap } from '../web/js/scan/bitmap.js';
import { Page } from '../web/js/scan/page.js';
import { whole } from '../web/js/scan/geometry.js';
import { png, pdf, zip, jpegColours } from '../web/js/scan/encode.js';

// page makes a page of 2 by 1.5 inches with a picture in it that is all of
// the page, so that its pixels are known.
function page(n, mode, dpi = 100) {
    const b = new Bitmap(2 * dpi, 1.5 * dpi, n);
    for (let i = 0; i < b.pix.length; i++) b.pix[i] = (i * 7 + (i >> 5) * 13) & 0xFF;
    return new Page(b, { quad: whole(b), w: 2, h: 1.5, paper: '', dpi, mode, clean: false, edge: false });
}

// readPNG reads a PNG file back: its chunks, and its rows without what they
// were written as.
function readPNG(data) {
    assert.deepEqual([...data.subarray(0, 8)], [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const chunks = {};
    for (let at = 8; at < data.length;) {
        const size = view.getUint32(at);
        const name = String.fromCharCode(...data.subarray(at + 4, at + 8));
        assert.equal(view.getUint32(at + 8 + size), crc32(data.subarray(at + 4, at + 8 + size)), `checksum of ${name}`);
        chunks[name] = data.subarray(at + 8, at + 8 + size);
        at += 12 + size;
    }
    const head = new DataView(chunks.IHDR.buffer, chunks.IHDR.byteOffset);
    const w = head.getUint32(0), h = head.getUint32(4), depth = head.getUint8(8), colour = head.getUint8(9);
    const n = colour === 2 ? 3 : 1;
    const row = depth === 1 ? (w + 7) >> 3 : w * n;
    const raw = inflateSync(chunks.IDAT);
    assert.equal(raw.length, (row + 1) * h);
    const pix = new Uint8Array(row * h);
    for (let y = 0; y < h; y++) {
        const filter = raw[y * (row + 1)];
        for (let i = 0; i < row; i++) {
            const left = i >= n ? pix[y * row + i - n] : 0;
            const above = y > 0 ? pix[(y - 1) * row + i] : 0;
            const corner = y > 0 && i >= n ? pix[(y - 1) * row + i - n] : 0;
            const p = left + above - corner;
            const pa = Math.abs(p - left), pb = Math.abs(p - above), pc = Math.abs(p - corner);
            const guess = [0, left, above, (left + above) >> 1, pa <= pb && pa <= pc ? left : pb <= pc ? above : corner][filter];
            pix[y * row + i] = raw[y * (row + 1) + 1 + i] + guess;
        }
    }
    const size = new DataView(chunks.pHYs.buffer, chunks.pHYs.byteOffset);
    return { w, h, depth, colour, pix, perMetre: size.getUint32(0), unit: size.getUint8(8) };
}

test('png: colour, grey and black and white', async () => {
    for (const [n, mode] of [[3, 'color'], [1, 'color'], [3, 'gray'], [3, 'bw']]) {
        const p = page(n, mode, 150);
        const b = p.bits();
        const read = readPNG(await png(p));
        assert.equal(read.w, 300);
        assert.equal(read.h, 225);
        assert.equal(read.perMetre, 5906, 'resolution'); // 150 dots per inch
        assert.equal(read.unit, 1);
        if (mode === 'bw') {
            assert.equal(read.depth, 1);
            assert.equal(read.colour, 0);
            for (let y = 0; y < b.h; y++) {
                for (let x = 0; x < b.w; x++) {
                    const bit = read.pix[y * ((b.w + 7) >> 3) + (x >> 3)] >> (7 - (x & 7)) & 1;
                    assert.equal(bit, b.pix[y * b.w + x] >> 7, `pixel ${x}, ${y}`);
                }
            }
            continue;
        }
        assert.equal(read.depth, 8);
        assert.equal(read.colour, b.n === 3 ? 2 : 0);
        assert.deepEqual(read.pix, b.pix);
    }
});

// A JPEG file that is not one: only what tells the size and the colours.
const fakeJPEG = (colours) => async (b) => Uint8Array.of(0xFF, 0xD8, 0xFF, 0xE0, 0, 4, 1, 2, 0xFF, 0xC0, 0, 11, 8, b.h >> 8, b.h & 255, b.w >> 8, b.w & 255, colours, 0xFF, 0xD9);

test('pdf: the objects are where the list says', async () => {
    const pages = [page(3, 'color'), page(3, 'bw'), page(1, 'gray', 150)];
    const data = await pdf(pages, new Date(Date.UTC(2026, 11, 31, 21, 3, 4)), fakeJPEG(3));
    const text = Buffer.from(data).toString('latin1');
    assert.ok(text.startsWith('%PDF-1.4\n'));
    assert.ok(text.endsWith('%%EOF\n'));
    assert.ok(text.includes('/CreationDate (D:20261231210304Z)'));
    assert.ok(text.includes('/Count 3 /Kids [ 4 0 R 7 0 R 10 0 R ]'));
    const start = Number(/startxref\n(\d+)\n/.exec(text)[1]);
    assert.ok(text.startsWith('xref\n0 13\n', start));
    const list = text.slice(start).split('\n').slice(3, 15);
    list.forEach((line, i) => {
        assert.ok(text.startsWith(`${i + 1} 0 obj\n`, Number(line.slice(0, 10))), `object ${i + 1}`);
    });
    // The pages have the size of the paper, in points.
    assert.ok(text.includes('/MediaBox [0 0 144.000 108.000]'));
    // The black and white page is kept exactly.
    const b = pages[1].bits();
    const at = text.indexOf('/Width 200 /Height 150 /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /FlateDecode /Length ');
    assert.ok(at > 0);
    const size = Number(/\/Length (\d+)/.exec(text.slice(at))[1]);
    const from = text.indexOf('stream\n', at) + 7;
    const rows = inflateSync(data.subarray(from, from + size));
    assert.equal(rows.length, 25 * 150);
    for (let y = 0; y < b.h; y++) {
        for (let x = 0; x < b.w; x++) {
            assert.equal(rows[y * 25 + (x >> 3)] >> (7 - (x & 7)) & 1, b.pix[y * b.w + x] >> 7);
        }
    }
});

test('pdf: the colours are those of the JPEG file', async () => {
    assert.equal(jpegColours(await fakeJPEG(1)(new Bitmap(3, 2, 1))), 1);
    assert.equal(jpegColours(await fakeJPEG(3)(new Bitmap(3, 2, 3))), 3);
    const grey = Buffer.from(await pdf([page(1, 'gray')], new Date(), fakeJPEG(1))).toString('latin1');
    assert.ok(grey.includes('/ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /DCTDecode'));
    const colour = Buffer.from(await pdf([page(1, 'gray')], new Date(), fakeJPEG(3))).toString('latin1');
    assert.ok(colour.includes('/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode'));
});

test('zip: unzip reads it', async (t) => {
    const files = [
        { name: 'Scan-01.png', data: await png(page(3, 'color')) },
        { name: 'Scan-02.png', data: await png(page(3, 'bw')) },
    ];
    const data = zip(files, new Date(2026, 11, 31, 21, 3, 4));
    const dir = mkdtempSync(join(tmpdir(), 'docscan-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, 'scan.zip'), data);
    let listed;
    try {
        execFileSync('unzip', ['-tq', join(dir, 'scan.zip')]);
        listed = execFileSync('unzip', ['-Z1', join(dir, 'scan.zip')], { encoding: 'utf8' });
    } catch (err) {
        if (err.code === 'ENOENT') return t.skip('unzip is not installed');
        throw err;
    }
    assert.deepEqual(listed.trim().split('\n'), ['Scan-01.png', 'Scan-02.png']);
    assert.deepEqual(new Uint8Array(execFileSync('unzip', ['-p', join(dir, 'scan.zip'), 'Scan-02.png'])), files[1].data);
});
