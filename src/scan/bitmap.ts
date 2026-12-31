// What docscan does with pictures: pages that are cut out of what a camera or a
// picture file gave, the search for the paper in a photo, the guess of its
// size, and the PDF and PNG files. It has no user interface and runs in a web
// worker, and in Node for the tests.
//
// This is scan4win's internal/scan in TypeScript, file by file. What a scanner
// needs (BMP files, a page with a resolution of its own) is left out. The
// tests in test/ compare it with the Go code, which is in internal/scan.

// maxPixels is the largest picture that is kept. A larger photo is made
// smaller when it is read: a phone has little memory, and a page needs no
// more.
export const maxPixels = 12_600_000;

// Bitmap is a picture of one byte per pixel (grey) or three (red, green and
// blue), without room between the rows.
export class Bitmap {
    readonly pix: Uint8Array;

    constructor(readonly w: number, readonly h: number, readonly n: number, pix?: Uint8Array) {
        this.pix = pix ?? new Uint8Array(w * h * n);
    }

    // fromRGBA makes a picture of what a canvas holds: four bytes per pixel.
    // It is grey when all of it is, as a grey JPEG file is.
    static fromRGBA(data: Uint8ClampedArray | Uint8Array, w: number, h: number): Bitmap {
        const count = w * h;
        let grey = true;
        for (let i = 0, p = 0; i < count; i++, p += 4) {
            if (data[p] !== data[p + 1] || data[p] !== data[p + 2]) {
                grey = false;
                break;
            }
        }
        if (grey) {
            const b = new Bitmap(w, h, 1);
            for (let i = 0, p = 0; i < count; i++, p += 4) b.pix[i] = data[p];
            return b;
        }
        const b = new Bitmap(w, h, 3);
        const pix = b.pix;
        for (let i = 0, p = 0, d = 0; i < count; i++, p += 4, d += 3) {
            pix[d] = data[p];
            pix[d + 1] = data[p + 1];
            pix[d + 2] = data[p + 2];
        }
        return b;
    }

    // gray returns the picture in shades of grey.
    gray(): Bitmap {
        if (this.n === 1) return this;
        const g = new Bitmap(this.w, this.h, 1);
        const pix = this.pix, out = g.pix;
        for (let i = 0, p = 0; i < out.length; i++, p += 3) {
            out[i] = ((299 * pix[p] + 587 * pix[p + 1] + 114 * pix[p + 2] + 500) / 1000) | 0;
        }
        return g;
    }

    // scaled returns the picture in a size, with three bytes per pixel or
    // with four, as a canvas takes it. A pixel of a smaller picture is the
    // mean of the pixels it covers.
    scaled(w: number, h: number, channels: 3 | 4): Uint8Array {
        w = Math.max(w, 1);
        h = Math.max(h, 1);
        const out = new Uint8Array(w * h * channels);
        const bw = this.w, bh = this.h, n = this.n, pix = this.pix;
        const from = new Int32Array(w), to = new Int32Array(w);
        for (let x = 0; x < w; x++) {
            from[x] = Math.floor(x * bw / w);
            to[x] = Math.max(Math.floor((x + 1) * bw / w), from[x] + 1);
        }
        let d = 0;
        for (let y = 0; y < h; y++) {
            const y0 = Math.floor(y * bh / h);
            const y1 = Math.max(Math.floor((y + 1) * bh / h), y0 + 1);
            for (let x = 0; x < w; x++) {
                const x0 = from[x], x1 = to[x];
                const count = (y1 - y0) * (x1 - x0), half = count >> 1;
                let r = 0, g = 0, b = 0;
                if (n === 1) {
                    for (let sy = y0; sy < y1; sy++) {
                        for (let i = sy * bw + x0, end = sy * bw + x1; i < end; i++) r += pix[i];
                    }
                    r = ((r + half) / count) | 0;
                    g = r;
                    b = r;
                } else {
                    for (let sy = y0; sy < y1; sy++) {
                        for (let i = (sy * bw + x0) * 3, end = (sy * bw + x1) * 3; i < end; i += 3) {
                            r += pix[i];
                            g += pix[i + 1];
                            b += pix[i + 2];
                        }
                    }
                    r = ((r + half) / count) | 0;
                    g = ((g + half) / count) | 0;
                    b = ((b + half) / count) | 0;
                }
                out[d] = r;
                out[d + 1] = g;
                out[d + 2] = b;
                if (channels === 4) out[d + 3] = 0xFF;
                d += channels;
            }
        }
        return out;
    }

    // sample adds the colour at a place on the picture, between the four
    // pixels that are nearest to it.
    sample(px: number, py: number, sum: Float64Array | number[]): void {
        const w = this.w, h = this.h, n = this.n, pix = this.pix;
        const x = px - 0.5, y = py - 0.5;
        const fx = Math.floor(x), fy = Math.floor(y);
        const x0 = fx < 0 ? 0 : fx > w - 1 ? w - 1 : fx;
        const y0 = fy < 0 ? 0 : fy > h - 1 ? h - 1 : fy;
        const x1 = fx + 1 < 0 ? 0 : fx + 1 > w - 1 ? w - 1 : fx + 1;
        const y1 = fy + 1 < 0 ? 0 : fy + 1 > h - 1 ? h - 1 : fy + 1;
        const ax = x - fx, ay = y - fy;
        const p00 = (y0 * w + x0) * n, p10 = (y0 * w + x1) * n;
        const p01 = (y1 * w + x0) * n, p11 = (y1 * w + x1) * n;
        for (let c = 0; c < n; c++) {
            const top = pix[p00 + c] * (1 - ax) + pix[p10 + c] * ax;
            const low = pix[p01 + c] * (1 - ax) + pix[p11 + c] * ax;
            sum[c] += top * (1 - ay) + low * ay;
        }
    }
}
