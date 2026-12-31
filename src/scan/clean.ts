import { Bitmap } from './bitmap.js';

// clean makes the paper of a photo white. Light falls on paper unevenly and
// has a colour. How light the paper is, is measured in squares of a quarter of
// an inch, and every pixel is made lighter by as much as the paper around it
// is darker than white.
export function clean(b: Bitmap, dpi: number): void {
    const w = b.w, h = b.h, n = b.n, pix = b.pix;
    const cell = Math.max(Math.floor(dpi / 4), 8);
    const cw = Math.floor((w + cell - 1) / cell), ch = Math.floor((h + cell - 1) / cell);
    const count = new Int32Array(256);
    for (let c = 0; c < n; c++) {
        let paper: Float64Array = new Float64Array(cw * ch);
        for (let cy = 0; cy < ch; cy++) {
            for (let cx = 0; cx < cw; cx++) {
                count.fill(0);
                let total = 0;
                const yEnd = Math.min((cy + 1) * cell, h), xEnd = Math.min((cx + 1) * cell, w);
                for (let y = cy * cell; y < yEnd; y += 2) {
                    for (let x = cx * cell; x < xEnd; x += 2) {
                        count[pix[(y * w + x) * n + c]]++;
                        total++;
                    }
                }
                // The level that a fifth of the square is above.
                let v = 255, above = 0;
                for (; v > 0; v--) {
                    above += count[v];
                    if (above * 5 >= total) break;
                }
                paper[cy * cw + cx] = v;
            }
        }
        const sorted = paper.slice().sort();
        const white = sorted[Math.floor(sorted.length * 3 / 4)];
        // A square with a picture or a black bar in it has no paper to
        // measure. It takes the lightest of what is around it, and paper is
        // never taken to be less than half as light as most of it: what is
        // that dark is printed.
        paper = spread(spread(paper, cw, ch, true), cw, ch, false);
        for (let i = 0; i < paper.length; i++) paper[i] = Math.max(paper[i], white * 0.5, 24);
        // Where a pixel is between the squares, along a row: the same for
        // every row.
        const left = new Int32Array(w), right = new Int32Array(w), part = new Float64Array(w);
        for (let x = 0; x < w; x++) {
            const fx = Math.max((x + 0.5) / cell - 0.5, 0);
            left[x] = Math.min(Math.trunc(fx), cw - 1);
            right[x] = Math.min(left[x] + 1, cw - 1);
            part[x] = fx - left[x];
        }
        for (let y = 0; y < h; y++) {
            const fy = Math.max((y + 0.5) / cell - 0.5, 0);
            const y0 = Math.min(Math.trunc(fy), ch - 1);
            const y1 = Math.min(y0 + 1, ch - 1);
            const ay = fy - y0;
            for (let x = 0; x < w; x++) {
                const x0 = left[x], x1 = right[x], ax = part[x];
                const level = (paper[y0 * cw + x0] * (1 - ax) + paper[y0 * cw + x1] * ax) * (1 - ay) +
                    (paper[y1 * cw + x0] * (1 - ax) + paper[y1 * cw + x1] * ax) * ay;
                const i = (y * w + x) * n + c;
                // A little past white, so the grain of the paper goes too.
                pix[i] = Math.min(pix[i] * 262 / level, 255);
            }
        }
    }
}

// spread makes every square the lightest, or the mean, of the nine around it.
function spread(v: Float64Array, w: number, h: number, lightest: boolean): Float64Array {
    const out = new Float64Array(v.length);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            let most = 0, sum = 0, n = 0;
            for (let sy = Math.max(y - 1, 0); sy <= Math.min(y + 1, h - 1); sy++) {
                for (let sx = Math.max(x - 1, 0); sx <= Math.min(x + 1, w - 1); sx++) {
                    most = Math.max(most, v[sy * w + sx]);
                    sum += v[sy * w + sx];
                    n++;
                }
            }
            out[y * w + x] = lightest ? most : sum / n;
        }
    }
    return out;
}

// blackWhite makes a grey picture black and white. The border between the two
// is between the lightest and the darkest of what is around a pixel, so that
// grey text on a grey background is kept and letters that are not sharp do not
// get fat. Where there is nothing to see, all is what most of it is.
export function blackWhite(g: Bitmap, dpi: number): Bitmap {
    const r = Math.max(Math.floor(dpi / 10), 5);
    const low = nearby(g, r, false), high = nearby(g, r, true);
    const out = new Bitmap(g.w, g.h, 1);
    const pix = g.pix;
    for (let i = 0; i < pix.length; i++) {
        let border = 128;
        const l = low[i], h = high[i];
        if (h - l >= 40) border = l + Math.floor((h - l) * 55 / 100);
        if (pix[i] >= border) out.pix[i] = 255;
    }
    return out;
}

// nearby makes every pixel the lightest, or the darkest, of those at most r
// away: along the rows first, and then along the columns.
//
// scan4win looks at all of them for every pixel. Here a row is cut in parts as
// long as what is looked at, and of every part the lightest up to each pixel
// is kept, from its left and from its right: what is around a pixel is then
// the end of one part and the begin of the next (the method of Van Herk, and
// of Gil and Werman). That gives the same, in far less time.
function nearby(g: Bitmap, r: number, lightest: boolean): Uint8Array {
    const w = g.w, h = g.h;
    const across = new Uint8Array(w * h), out = new Uint8Array(w * h);
    const none = lightest ? 0 : 255; // what is past the sides
    const k = 2 * r + 1;
    const run = (length: number, line: Uint8Array, up: Uint8Array, down: Uint8Array) => {
        const total = length + 2 * r;
        for (let i = 0; i < total; i++) {
            up[i] = i % k === 0 ? line[i] : lightest ? Math.max(up[i - 1], line[i]) : Math.min(up[i - 1], line[i]);
        }
        for (let i = total - 1; i >= 0; i--) {
            down[i] = i % k === k - 1 || i === total - 1 ? line[i] : lightest ? Math.max(down[i + 1], line[i]) : Math.min(down[i + 1], line[i]);
        }
    };
    const long = Math.max(w, h) + 2 * r;
    const line = new Uint8Array(long).fill(none), up = new Uint8Array(long), down = new Uint8Array(long);
    for (let y = 0; y < h; y++) {
        line.set(g.pix.subarray(y * w, (y + 1) * w), r);
        run(w, line, up, down);
        for (let x = 0; x < w; x++) {
            const a = down[x], b = up[x + 2 * r];
            across[y * w + x] = lightest ? Math.max(a, b) : Math.min(a, b);
        }
    }
    line.fill(none);
    for (let x = 0; x < w; x++) {
        for (let y = 0; y < h; y++) line[r + y] = across[y * w + x];
        run(h, line, up, down);
        for (let y = 0; y < h; y++) {
            const a = down[y], b = up[y + 2 * r];
            out[y * w + x] = lightest ? Math.max(a, b) : Math.min(a, b);
        }
    }
    return out;
}

// whiteEdge makes a line of about a millimetre along the sides white.
export function whiteEdge(b: Bitmap): void {
    const w = b.w, h = b.h, n = b.n, pix = b.pix;
    const m = Math.floor(Math.max(w, h) / 250) + 1;
    const row = w * n;
    for (let y = 0; y < h; y++) {
        if (y >= m && y < h - m) {
            const side = Math.min(m, w) * n;
            pix.fill(255, y * row, y * row + side);
            pix.fill(255, (y + 1) * row - side, (y + 1) * row);
            continue;
        }
        pix.fill(255, y * row, (y + 1) * row);
    }
}
