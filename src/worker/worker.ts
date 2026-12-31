// The worker: everything that takes long runs here, so that the window keeps
// answering. The window starts two of these. One has the document: it finds
// the paper in pictures, makes the pages and the files. The other watches the
// camera, so that it goes on doing so while a page is made.

import type { Answer, Call, DocState, FrameData, PageInfo, Picture, Request, Saved, Settings, SightInfo } from '../protocol.js';
import { Bitmap, maxPixels } from '../scan/bitmap.js';
import { Document } from '../scan/document.js';
import { JPEG, jpegQuality, pdf, png, zip } from '../scan/encode.js';
import { Quad } from '../scan/geometry.js';
import { Page } from '../scan/page.js';
import { Frame, Watcher, merge } from '../scan/watch.js';

declare const self: DedicatedWorkerGlobalScope;

let doc = new Document();
let watcher = new Watcher();

const flat = (q: Quad): number[] => q.flatMap((p) => [p.x, p.y]);
const quadOf = (n: number[]): Quad => [{ x: n[0], y: n[1] }, { x: n[2], y: n[3] }, { x: n[4], y: n[5] }, { x: n[6], y: n[7] }];

// read makes a bitmap of a picture that the browser has read, in a size.
// What is transparent in it becomes white.
function read(image: ImageBitmap, w: number, h: number): Bitmap {
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, w, h);
    image.close();
    return Bitmap.fromRGBA(ctx.getImageData(0, 0, w, h).data, w, h);
}

// decode reads a picture file. The browser turns a photo upright that was
// taken with the camera on its side, and a photo that is larger than is of
// use is made smaller.
async function decode(file: Blob): Promise<Bitmap> {
    let image: ImageBitmap;
    try {
        image = await createImageBitmap(file);
    } catch {
        throw new Error('This is not a picture that the browser can read.');
    }
    let w = image.width, h = image.height;
    if (w * h > maxPixels) {
        const scale = Math.sqrt(maxPixels / (w * h));
        w = Math.max(Math.floor(w * scale), 1);
        h = Math.max(Math.floor(h * scale), 1);
    }
    return read(image, w, h);
}

// jpeg makes a JPEG file of a picture, with the canvas of the browser.
const jpeg: JPEG = async (b) => {
    const canvas = new OffscreenCanvas(b.w, b.h);
    const pixels = new ImageData(new Uint8ClampedArray(b.scaled(b.w, b.h, 4).buffer as ArrayBuffer), b.w, b.h);
    canvas.getContext('2d')!.putImageData(pixels, 0, 0);
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: jpegQuality });
    return new Uint8Array(await blob.arrayBuffer());
};

function info(p: Page): PageInfo {
    const l = p.look;
    return {
        id: p.id, w: p.width, h: p.height, inchW: l.w, inchH: l.h, dpi: l.dpi, mode: l.mode, paper: l.paper,
        srcW: p.src.w, srcH: p.src.h, quad: flat(l.quad),
    };
}

function state(): DocState {
    return { pages: doc.pages.map(info), current: doc.index, canUndo: doc.canUndo, canRedo: doc.canRedo };
}

// add puts a page behind the others. It is made here and now, so that showing
// it takes no time.
function add(p: Page): DocState {
    p.bits();
    doc.add(p);
    return state();
}

// edit puts something else in the place of the page that is shown.
function edit(change: (p: Page) => Page): DocState {
    const p = doc.current;
    if (p !== null) {
        const next = change(p);
        if (next !== p) {
            next.bits();
            doc.replace(next);
        }
    }
    return state();
}

// view is a page, or the picture that it comes from, as large as fits in a
// room and not larger than it is.
function view(id: number, roomW: number, roomH: number, source: boolean): Picture {
    const p = doc.pages.find((p) => p.id === id);
    if (!p) throw new Error('The page is not there any more.');
    const b = source ? p.src : p.bits();
    let w = b.w, h = b.h;
    if (w > roomW || h > roomH) {
        const scale = Math.min(roomW / w, roomH / h);
        w = Math.max(Math.floor(w * scale), 1);
        h = Math.max(Math.floor(h * scale), 1);
    }
    return { data: b.scaled(w, h, 4).buffer as ArrayBuffer, w, h };
}

// pngNames are the files for the pages: the name that was given, or that name
// with a number when there are more.
function pngNames(name: string, pages: number): string[] {
    if (pages === 1) return [name + '.png'];
    const digits = Math.max(String(pages).length, 2);
    return Array.from({ length: pages }, (_, i) => `${name}-${String(i + 1).padStart(digits, '0')}.png`);
}

async function save(format: 'pdf' | 'png', name: string): Promise<Saved> {
    const now = new Date();
    if (format === 'pdf') {
        const data = await pdf(doc.pages, now, jpeg);
        return { files: [{ name: name + '.pdf', blob: new Blob([data], { type: 'application/pdf' }) }], bundle: null };
    }
    const names = pngNames(name, doc.length);
    const files: { name: string; data: Uint8Array<ArrayBuffer> }[] = [];
    for (let i = 0; i < doc.length; i++) files.push({ name: names[i], data: await png(doc.pages[i]) });
    return {
        files: files.map((f) => ({ name: f.name, blob: new Blob([f.data], { type: 'image/png' }) })),
        bundle: files.length > 1 ? { name: name + '.zip', blob: new Blob([zip(files, now)], { type: 'application/zip' }) } : null,
    };
}

// look looks at a picture of the camera. The pictures that a page is to be
// made of go to the window, which gives them to the worker of the document.
function look(image: ImageBitmap, now: number, force: boolean, auto: boolean, give: Transferable[]): SightInfo {
    const b = read(image, image.width, image.height);
    watcher.auto = auto;
    if (force) watcher.force(now);
    const s = watcher.look(b, now);
    let frames: FrameData[] | null = null;
    if (s.frames !== null) {
        frames = s.frames.map((f) => ({
            data: f.bits.pix.buffer as ArrayBuffer, w: f.bits.w, h: f.bits.h, n: f.bits.n,
            quad: f.quad && flat(f.quad), sharp: f.sharp,
        }));
        for (const f of frames) give.push(f.data);
    }
    return { w: b.w, h: b.h, quad: flat(s.quad), found: s.found, progress: s.progress, taken: s.taken, frames };
}

// picture makes a page of pictures that the camera collected.
function picture(frames: FrameData[], s: Settings): DocState {
    const list: Frame[] = frames.map((f) => ({
        bits: new Bitmap(f.w, f.h, f.n, new Uint8Array(f.data)), quad: f.quad && quadOf(f.quad), sharp: f.sharp,
    }));
    const m = merge(list);
    return add(Page.newPicture(m.bits, m.quad, m.found, s.dpi, s.mode, s.paper));
}

// handle does what is asked. What it gives away with the answer, instead of a
// copy of it, is put in give.
async function handle(r: Request, give: Transferable[]): Promise<unknown> {
    switch (r.op) {
        case 'import':
            return add(Page.newPhoto(await decode(r.file), r.settings.dpi, r.settings.mode, r.settings.paper));
        case 'picture':
            return picture(r.frames, r.settings);
        case 'turn':
            return edit((p) => p.turn(r.right));
        case 'crop':
            return edit((p) => p.crop(r.x0, r.y0, r.x1, r.y1));
        case 'corners':
            return edit((p) => p.setCorners(quadOf(r.quad), r.paper));
        case 'mode':
            return edit((p) => p.setMode(r.mode));
        case 'dpi':
            return edit((p) => p.setDPI(r.dpi));
        case 'paper':
            return edit((p) => p.setPaper(r.paper));
        case 'select':
            doc.select(r.index);
            return state();
        case 'delete':
            doc.delete();
            return state();
        case 'move':
            doc.move(r.by);
            return state();
        case 'undo':
            doc.undo();
            return state();
        case 'redo':
            doc.redo();
            return state();
        case 'new':
            doc = new Document();
            return state();
        case 'state':
            return state();
        case 'view': {
            const v = view(r.page, r.w, r.h, r.source);
            give.push(v.data);
            return v;
        }
        case 'save':
            return save(r.format, r.name);
        case 'png': {
            const p = doc.pages.find((p) => p.id === r.page);
            if (!p) throw new Error('The page is not there any more.');
            return new Blob([await png(p)], { type: 'image/png' });
        }
        case 'look':
            return look(r.frame, r.now, r.force, r.auto, give);
        case 'reset':
            watcher = new Watcher();
            return null;
    }
}

// One thing at a time, in the order in which it was asked.
let busy: Promise<void> = Promise.resolve();

self.onmessage = (e: MessageEvent<Call>) => {
    const { id, request } = e.data;
    busy = busy.then(async () => {
        const give: Transferable[] = [];
        let answer: Answer;
        try {
            answer = { id, result: await handle(request, give) };
        } catch (err) {
            answer = { id, error: err instanceof Error ? err.message : String(err) };
        }
        self.postMessage(answer, give);
    });
};
