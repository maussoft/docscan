import { Bitmap } from './bitmap.js';
import { blackWhite, clean, whiteEdge } from './clean.js';
import { detect } from './detect.js';
import { Quad, aspect, dist, homography, mapAt, valid, whole } from './geometry.js';
import { fit, guess, paperOf } from './paper.js';

// Mode is what the colours of a page are.
export type Mode = 'color' | 'gray' | 'bw';

// modes lists the modes, in the order of the menu.
export const modes: Mode[] = ['color', 'gray', 'bw'];

// resolutions lists the dots per inch, in the order of the menu.
export const resolutions = [100, 150, 200, 300, 600];

// Look is how a page is made of the picture that it comes from.
export interface Look {
    quad: Quad;     // where the page is on the picture
    w: number;      // its size in inches
    h: number;
    paper: string;  // the id of its paper, "" for another size
    dpi: number;
    mode: Mode;
    clean: boolean; // take the light and the shadows off the paper
    edge: boolean;  // make the edge white, where a line of the table can show
}

let lastId = 0;

// Page is a page of a document. It does not change: what is done with a page
// makes another page of the same picture, so nothing gets worse by it, and the
// page that was there is what undo brings back.
export class Page {
    readonly id = ++lastId; // to tell pages apart, here and in the window
    private out: Bitmap | null = null;

    constructor(readonly src: Bitmap, readonly look: Look) { }

    // newPhoto makes a page of a photo: of the paper in it, or of all of it
    // when no paper is found. Paper is the id of its size, or "" to guess
    // that.
    static newPhoto(src: Bitmap, dpi: number, mode: Mode, paper: string): Page {
        const d = detect(src);
        const look: Look = { quad: d.found ? d.quad : whole(src), w: 0, h: 0, paper: '', dpi, mode, clean: d.found, edge: d.found };
        size(src, look, paper);
        return new Page(src, look);
    }

    // newPicture makes a page of a picture that merge made, of which it is
    // known where the paper is.
    static newPicture(src: Bitmap, quad: Quad, found: boolean, dpi: number, mode: Mode, paper: string): Page {
        if (!found) return Page.newPhoto(src, dpi, mode, paper);
        const look: Look = { quad, w: 0, h: 0, paper: '', dpi, mode, clean: true, edge: true };
        size(src, look, paper);
        return new Page(src, look);
    }

    // bits returns the page as it is shown and saved. It is made the first
    // time.
    bits(): Bitmap {
        this.out ??= render(this.src, this.look);
        return this.out;
    }

    // width and height are the size of the page in pixels.
    get width(): number {
        return Math.max(Math.round(this.look.w * this.look.dpi), 1);
    }

    get height(): number {
        return Math.max(Math.round(this.look.h * this.look.dpi), 1);
    }

    // forget lets go of the page as it is shown: it is made again when it is
    // asked for. A page that only undo can bring back is kept like this.
    forget(): void {
        this.out = null;
    }

    // turn turns the page a quarter to the right, or to the left.
    turn(right: boolean): Page {
        const q = this.look.quad;
        return new Page(this.src, {
            ...this.look, w: this.look.h, h: this.look.w,
            quad: right ? [q[3], q[0], q[1], q[2]] : [q[1], q[2], q[3], q[0]],
        });
    }

    // crop keeps a part of the page, in its pixels.
    crop(x0: number, y0: number, x1: number, y1: number): Page {
        const w = this.width, h = this.height;
        x0 = Math.max(x0, 0);
        y0 = Math.max(y0, 0);
        x1 = Math.min(x1, w);
        y1 = Math.min(y1, h);
        if (x0 >= x1 || y0 >= y1 || (x0 === 0 && y0 === 0 && x1 === w && y1 === h)) return this;
        const m = homography(this.look.quad);
        const at = (x: number, y: number) => mapAt(m, x / w, y / h);
        return new Page(this.src, {
            ...this.look,
            quad: [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)],
            w: (x1 - x0) / this.look.dpi, h: (y1 - y0) / this.look.dpi,
            paper: '', edge: false,
        });
    }

    // setMode gives the page other colours.
    setMode(mode: Mode): Page {
        return mode === this.look.mode ? this : new Page(this.src, { ...this.look, mode });
    }

    // setDPI gives the page another resolution.
    setDPI(dpi: number): Page {
        return dpi === this.look.dpi ? this : new Page(this.src, { ...this.look, dpi });
    }

    // setPaper gives the page another size, or with "" the size that it seems
    // to have.
    setPaper(id: string): Page {
        const look = { ...this.look };
        size(this.src, look, id);
        if (look.paper === this.look.paper && look.w === this.look.w && look.h === this.look.h) return this;
        return new Page(this.src, look);
    }

    // setCorners tells where the paper is on the photo.
    setCorners(q: Quad, paper: string): Page {
        if (!valid(q)) return this;
        const look: Look = { ...this.look, quad: q, clean: true, edge: true };
        size(this.src, look, paper);
        return new Page(this.src, look);
    }
}

// size gives a page its size: that of a paper, or a guess.
function size(src: Bitmap, look: Look, id: string): void {
    const paper = paperOf(id);
    if (paper) {
        look.paper = id;
        [look.w, look.h] = fit(paper, aspect(look.quad, src.w, src.h) > 1);
        return;
    }
    const g = guess(src, look.quad);
    look.paper = g.id;
    look.w = g.w;
    look.h = g.h;
}

// render makes a page of the picture that it comes from.
export function render(src: Bitmap, l: Look): Bitmap {
    const w = Math.max(Math.round(l.w * l.dpi), 1);
    const h = Math.max(Math.round(l.h * l.dpi), 1);
    let out = new Bitmap(w, h, src.n);
    const [m0, m1, m2, m3, m4, m5, m6, m7] = homography(l.quad);
    // How many pixels of the picture go in one of the page. When it is more
    // than one, the mean is taken of as many places, or thin lines would be
    // broken.
    const q = l.quad;
    let dense = Math.max(dist(q[0], q[1]), dist(q[3], q[2])) / w;
    dense = Math.max(dense, Math.max(dist(q[0], q[3]), dist(q[1], q[2])) / h);
    const n = Math.min(Math.max(Math.ceil(dense - 0.05), 1), 8);
    const count = n * n;
    const sw = src.w, sh = src.h, sn = src.n, pix = src.pix, dst = out.pix;
    const xLast = sw - 1, yLast = sh - 1;
    // The same as Bitmap.sample, written out here: this is where most of the
    // time goes.
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            let r = 0, g = 0, b = 0;
            for (let j = 0; j < n; j++) {
                const v = (y + (j + 0.5) / n) / h;
                for (let i = 0; i < n; i++) {
                    const u = (x + (i + 0.5) / n) / w;
                    const k = m6 * u + m7 * v + 1;
                    const px = (m0 * u + m1 * v + m2) / k - 0.5, py = (m3 * u + m4 * v + m5) / k - 0.5;
                    const fx = Math.floor(px), fy = Math.floor(py);
                    const x0 = fx < 0 ? 0 : fx > xLast ? xLast : fx;
                    const y0 = fy < 0 ? 0 : fy > yLast ? yLast : fy;
                    const x1 = fx + 1 < 0 ? 0 : fx + 1 > xLast ? xLast : fx + 1;
                    const y1 = fy + 1 < 0 ? 0 : fy + 1 > yLast ? yLast : fy + 1;
                    const ax = px - fx, ay = py - fy, bx = 1 - ax, by = 1 - ay;
                    if (sn === 1) {
                        r += (pix[y0 * sw + x0] * bx + pix[y0 * sw + x1] * ax) * by + (pix[y1 * sw + x0] * bx + pix[y1 * sw + x1] * ax) * ay;
                        continue;
                    }
                    const p00 = (y0 * sw + x0) * 3, p10 = (y0 * sw + x1) * 3, p01 = (y1 * sw + x0) * 3, p11 = (y1 * sw + x1) * 3;
                    r += (pix[p00] * bx + pix[p10] * ax) * by + (pix[p01] * bx + pix[p11] * ax) * ay;
                    g += (pix[p00 + 1] * bx + pix[p10 + 1] * ax) * by + (pix[p01 + 1] * bx + pix[p11 + 1] * ax) * ay;
                    b += (pix[p00 + 2] * bx + pix[p10 + 2] * ax) * by + (pix[p01 + 2] * bx + pix[p11 + 2] * ax) * ay;
                }
            }
            if (sn === 1) {
                dst[y * w + x] = r / count + 0.5;
                continue;
            }
            const d = (y * w + x) * 3;
            dst[d] = r / count + 0.5;
            dst[d + 1] = g / count + 0.5;
            dst[d + 2] = b / count + 0.5;
        }
    }
    if (l.clean) clean(out, l.dpi);
    if (l.edge) whiteEdge(out);
    if (l.mode !== 'color') out = out.gray();
    if (l.mode === 'bw') out = blackWhite(out, l.dpi);
    return out;
}
