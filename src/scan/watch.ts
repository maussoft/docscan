import { Bitmap } from './bitmap.js';
import { enough, find, sure } from './detect.js';
import { Homography, Quad, copyQuad, dist, homography, mapAt, unmap, valid, whole } from './geometry.js';

// Frame is a picture that was collected: where the paper is on it, null when
// there is none, and how sharp it is.
export interface Frame {
    bits: Bitmap;
    quad: Quad | null;
    sharp: number;
}

const settleTime = 500;   // still for so many milliseconds: start to collect
const collectTime = 1300; // collect for so long
const lostTime = 400;     // gone for so long: the next sheet
const stillMoves = 0.012; // of the longest side of the picture
const maxFrames = 12;
const maxMemory = 128 << 20; // half of what scan4win takes: this is for a phone too

// Sight is what a Watcher sees.
export interface Sight {
    quad: Quad;
    found: boolean;         // there is paper, at quad
    progress: number;       // how much of the picture is taken, 0 to 1
    taken: boolean;         // this sheet was taken already
    frames: Frame[] | null; // set once there is a picture: merge makes it of them
}

// Watcher looks at the pictures of a camera as the scanner of a phone does. It
// follows the paper, and once that is held still it collects pictures, of
// which merge makes one that is sharper than each of them. Times are in
// milliseconds, and never 0.
export class Watcher {
    auto = true; // take a picture when the paper is held still

    private still: Quad | null = null; // where the paper was when it came to rest
    private since = 0;   // and when that was, 0 when it moves
    private lost = 0;    // since when it moves or is gone
    private done = false; // this sheet was taken: wait for it to go
    private forced = 0;  // when the user asked for a picture
    private frames: Frame[] = [];
    private started = 0; // of the collecting

    // force takes a picture now, with or without paper in it.
    force(now: number): void {
        this.forced = now;
        this.frames = [];
    }

    // look looks at the next picture of the camera. The picture is kept, and
    // must not be changed after it.
    look(b: Bitmap, now: number): Sight {
        const { quad: q, value } = find(b);
        let found = value > enough;
        const s: Sight = { quad: q, found, progress: 0, taken: false, frames: null };
        if (this.forced !== 0) {
            if (this.frames.length === 0) this.started = now;
            this.collect(b, q, found);
            return this.finish(s, now);
        }
        // A camera sees a room, with windows, doors and screens in it. Only
        // what is paper for sure is followed, and once it is, for as long as
        // it may be paper.
        if (found && value <= sure && this.since === 0) {
            found = false;
            s.found = false;
        }

        let moves = !found || this.since === 0 || this.still === null;
        if (!moves) {
            for (let i = 0; i < 4; i++) {
                moves = moves || dist(q[i], this.still![i]) > stillMoves * Math.max(b.w, b.h);
            }
        }
        if (moves) {
            if (this.lost === 0) this.lost = now;
            // A single picture in which the paper is not found, or not well,
            // is not a movement.
            if (now - this.lost < lostTime && this.since !== 0) {
                s.taken = this.done;
                return s;
            }
            if (now - this.lost >= lostTime) this.done = false;
            this.frames = [];
            this.since = 0;
            if (found) {
                this.still = q;
                this.since = now;
            }
            s.taken = this.done;
            return s;
        }
        this.lost = 0;
        s.taken = this.done;
        if (this.done || !this.auto || now - this.since < settleTime) return s;
        if (this.frames.length === 0) this.started = now;
        this.collect(b, q, true);
        return this.finish(s, now);
    }

    // finish tells how far the collecting is, and ends it when there is
    // enough.
    private finish(s: Sight, now: number): Sight {
        s.progress = Math.min((now - this.started) / collectTime, 1);
        if (s.progress < 1 || (this.frames.length < 3 && now - this.started < 3 * collectTime)) return s;
        s.frames = this.frames;
        this.frames = [];
        this.forced = 0;
        this.done = true;
        this.lost = 0;
        if (s.found) {
            this.still = s.quad;
            this.since = now;
        }
        s.taken = true;
        return s;
    }

    // collect keeps a picture when it is one of the sharpest.
    private collect(b: Bitmap, q: Quad, found: boolean): void {
        this.frames.push({ bits: b, quad: found ? q : null, sharp: sharpness(b, q, found) });
        const limit = Math.min(maxFrames, Math.max(Math.floor(maxMemory / Math.max(b.pix.length, 1)), 3));
        if (this.frames.length > limit) {
            this.frames.sort((a, b) => b.sharp - a.sharp);
            this.frames.length = limit;
        }
    }
}

// sharpness is how much a picture changes from pixel to pixel, where the paper
// is. Of pictures of the same thing the sharpest has the most of it.
export function sharpness(b: Bitmap, q: Quad, found: boolean): number {
    let x0 = 1, y0 = 1, x1 = b.w - 1, y1 = b.h - 1;
    if (found) {
        x0 = Math.max(x0, Math.min(q[0].x, q[3].x));
        x1 = Math.min(x1, Math.max(q[1].x, q[2].x));
        y0 = Math.max(y0, Math.min(q[0].y, q[1].y));
        y1 = Math.min(y1, Math.max(q[2].y, q[3].y));
    }
    let sum = 0, count = 0;
    const w = b.w, n = b.n, pix = b.pix;
    const c = n >> 1; // green has the most of the light
    const row = w * n;
    for (let y = Math.trunc(y0), yEnd = Math.trunc(y1); y < yEnd; y += 2) {
        for (let x = Math.trunc(x0), xEnd = Math.trunc(x1); x < xEnd; x += 2) {
            const i = (y * w + x) * n + c;
            const d = 4 * pix[i] - pix[i - n] - pix[i + n] - pix[i - row] - pix[i + row];
            sum += d * d;
            count++;
        }
    }
    return sum / Math.max(count, 1);
}

// merge makes one picture of pictures of the same thing, larger when there are
// enough of them. A hand is never quite still, so every picture has the paper
// at a slightly other place on the pixels of the camera. Put back on top of
// each other they show more than one of them does, and the noise goes away.
// It returns the picture and where the paper is on it.
export function merge(frames: Frame[]): { bits: Bitmap; quad: Quad; found: boolean } {
    frames = frames.slice().sort((a, b) => b.sharp - a.sharp);
    // The sharpest one that has paper is what the others are put on.
    const ref = frames.find((f) => f.quad !== null) ?? frames[0];
    const found = ref.quad !== null;
    const base = ref.quad !== null ? copyQuad(ref.quad) : whole(ref.bits);
    const layers: { bits: Bitmap; map: Homography; weight: number }[] = [{ bits: ref.bits, map: homography(base), weight: 1 }];
    const to = pyramid(ref.bits);
    for (const f of frames) {
        if (f === ref || f.sharp < 0.55 * ref.sharp || f.bits.w !== ref.bits.w || f.bits.h !== ref.bits.h || f.bits.n !== ref.bits.n) continue;
        const start = found && f.quad !== null ? f.quad : base;
        const q = align(to, pyramid(f.bits), base, start);
        if (q !== null) layers.push({ bits: f.bits, map: homography(q), weight: Math.min(f.sharp / ref.sharp, 1) });
    }
    const src = ref.bits;
    const sw = src.w, sh = src.h, n = src.n;
    let scale = 1;
    if (layers.length >= 5 && Math.max(sw, sh) <= 2200) scale = 2;
    let out = new Bitmap(sw * scale, sh * scale, n);
    const back = unmap(base);
    const ow = out.w, oh = out.h, dst = out.pix;
    const xLast = sw - 1, yLast = sh - 1;
    const sum = new Float64Array(3);
    for (let y = 0; y < oh; y++) {
        const py = (y + 0.5) / scale;
        for (let x = 0; x < ow; x++) {
            const px = (x + 0.5) / scale;
            const k = back[6] * px + back[7] * py + back[8];
            const u = (back[0] * px + back[1] * py + back[2]) / k, v = (back[3] * px + back[4] * py + back[5]) / k;
            let r = 0, g = 0, b = 0, total = 1;
            if (u < -0.02 || v < -0.02 || u > 1.02 || v > 1.02) {
                sum[0] = sum[1] = sum[2] = 0;
                src.sample(px, py, sum); // not on the paper: it is cut off later
                r = sum[0];
                g = sum[1];
                b = sum[2];
            } else {
                total = 0;
                for (let i = 0; i < layers.length; i++) {
                    // What a picture has at a pixel counts for more than
                    // what it has between its pixels, which is only a mean
                    // of them. The colour is that of Bitmap.sample, written
                    // out here: this is where most of the time goes.
                    const layer = layers[i], m = layer.map, pix = layer.bits.pix;
                    const d = m[6] * u + m[7] * v + 1;
                    const ax0 = (m[0] * u + m[1] * v + m[2]) / d, ay0 = (m[3] * u + m[4] * v + m[5]) / d;
                    const dx = Math.abs(ax0 - Math.floor(ax0) - 0.5), dy = Math.abs(ay0 - Math.floor(ay0) - 0.5);
                    const near = (1 - 2 * dx) * (1 - 2 * dy);
                    const weight = layer.weight * (0.05 + near * near);
                    const sx = ax0 - 0.5, sy = ay0 - 0.5;
                    const fx = Math.floor(sx), fy = Math.floor(sy);
                    const x0 = fx < 0 ? 0 : fx > xLast ? xLast : fx;
                    const y0 = fy < 0 ? 0 : fy > yLast ? yLast : fy;
                    const x1 = fx + 1 < 0 ? 0 : fx + 1 > xLast ? xLast : fx + 1;
                    const y1 = fy + 1 < 0 ? 0 : fy + 1 > yLast ? yLast : fy + 1;
                    const ax = sx - fx, ay = sy - fy, bx = 1 - ax, by = 1 - ay;
                    if (n === 1) {
                        r += ((pix[y0 * sw + x0] * bx + pix[y0 * sw + x1] * ax) * by + (pix[y1 * sw + x0] * bx + pix[y1 * sw + x1] * ax) * ay) * weight;
                    } else {
                        const p00 = (y0 * sw + x0) * 3, p10 = (y0 * sw + x1) * 3, p01 = (y1 * sw + x0) * 3, p11 = (y1 * sw + x1) * 3;
                        r += ((pix[p00] * bx + pix[p10] * ax) * by + (pix[p01] * bx + pix[p11] * ax) * ay) * weight;
                        g += ((pix[p00 + 1] * bx + pix[p10 + 1] * ax) * by + (pix[p01 + 1] * bx + pix[p11 + 1] * ax) * ay) * weight;
                        b += ((pix[p00 + 2] * bx + pix[p10 + 2] * ax) * by + (pix[p01 + 2] * bx + pix[p11 + 2] * ax) * ay) * weight;
                    }
                    total += weight;
                }
            }
            const at = (y * ow + x) * n;
            dst[at] = r / total + 0.5;
            if (n === 3) {
                dst[at + 1] = g / total + 0.5;
                dst[at + 2] = b / total + 0.5;
            }
        }
    }
    if (layers.length >= 3) out = sharpen(out, scale);
    for (const p of base) {
        p.x *= scale;
        p.y *= scale;
    }
    return { bits: out, quad: base, found };
}

// sharpen makes the steps in a picture steeper. The mean of many pictures has
// little noise, so there is little of that to make worse.
//
// The mean is that of the pixels at most r away. scan4win adds them up for
// every pixel; here the sums of a row are kept and the rows move along, which
// gives the same.
export function sharpen(b: Bitmap, r: number): Bitmap {
    const w = b.w, h = b.h, n = b.n, pix = b.pix;
    const out = new Bitmap(w, h, n);
    const row = w * n, k = 2 * r + 1;
    const rows = new Int32Array(k * row); // of the rows around this one: every pixel with those next to it
    const sums = new Int32Array(row);     // and all of them together
    const wide = new Int32Array(w);       // how many pixels that is, along a row
    for (let x = 0; x < w; x++) wide[x] = Math.min(x + r, w - 1) - Math.max(x - r, 0) + 1;
    const add = (y: number) => {
        const slot = (y % k) * row, from = y * row;
        for (let c = 0; c < n; c++) {
            let sum = 0;
            for (let x = 0; x <= Math.min(r, w - 1); x++) sum += pix[from + x * n + c];
            for (let x = 0; x < w; x++) {
                rows[slot + x * n + c] = sum;
                if (x + r + 1 < w) sum += pix[from + (x + r + 1) * n + c];
                if (x - r >= 0) sum -= pix[from + (x - r) * n + c];
            }
        }
        for (let i = 0; i < row; i++) sums[i] += rows[slot + i];
    };
    for (let y = 0; y < Math.min(r, h); y++) add(y);
    for (let y = 0; y < h; y++) {
        // The row that goes is taken off first: the row that comes takes
        // its place in rows.
        if (y - r - 1 >= 0) {
            const slot = ((y - r - 1) % k) * row;
            for (let i = 0; i < row; i++) sums[i] -= rows[slot + i];
        }
        if (y + r < h) add(y + r);
        const high = Math.min(y + r, h - 1) - Math.max(y - r, 0) + 1;
        for (let x = 0; x < w; x++) {
            const count = wide[x] * high;
            for (let c = 0; c < n; c++) {
                const i = (y * w + x) * n + c;
                const v = pix[i];
                out.pix[i] = Math.min(Math.max(v + (v - sums[x * n + c] / count) * 2, 0), 255);
            }
        }
    }
    return out;
}

// pyramid is a picture in grey, and at a half and a quarter of its size.
function pyramid(b: Bitmap): Bitmap[] {
    const p = [b.gray()];
    for (let i = 1; i < 3; i++) {
        const a = p[i - 1];
        const s = new Bitmap(Math.max(a.w >> 1, 1), Math.max(a.h >> 1, 1), 1);
        for (let y = 0; y < s.h; y++) {
            for (let x = 0; x < s.w; x++) {
                const x1 = Math.min(x * 2 + 1, a.w - 1), y1 = Math.min(y * 2 + 1, a.h - 1);
                s.pix[y * s.w + x] = (a.pix[y * 2 * a.w + x * 2] + a.pix[y * 2 * a.w + x1] +
                    a.pix[y1 * a.w + x * 2] + a.pix[y1 * a.w + x1] + 2) >> 2;
            }
        }
        p.push(s);
    }
    return p;
}

// align finds where the sheet that is at base on one picture is on another, to
// a fraction of a pixel, from about where it is. At places all over the sheet
// the two are compared, and moved until they are the same (the method of Lucas
// and Kanade), on the small pictures first. It returns null when it cannot
// tell.
export function align(to: Bitmap[], from: Bitmap[], base: Quad, start: Quad): Quad | null {
    const grid = 7, half = 9;
    const toMap = homography(base);
    const q = copyQuad(start);
    for (let level = to.length - 1; level >= 0; level--) {
        const a = to[level], b = from[level];
        const s = 1 / (1 << level);
        for (let round = 0; round < 2; round++) {
            const fromMap = homography(q);
            const moves: { u: number; v: number; dx: number; dy: number }[] = [];
            for (let gy = 0; gy < grid; gy++) {
                for (let gx = 0; gx < grid; gx++) {
                    const u = (gx + 0.5) / grid, v = (gy + 0.5) / grid;
                    const c = mapAt(toMap, u, v), o = mapAt(fromMap, u, v);
                    const m = slide(a, b, c.x * s, c.y * s, o.x * s, o.y * s, half);
                    if (m !== null) moves.push({ u, v, dx: m[0] / s, dy: m[1] / s });
                }
            }
            if (moves.length < 6) {
                if (level > 0) break; // nothing to see when it is this small
                return null;
            }
            // The middle of all moves first; what is far from it is wrong.
            const xs = Float64Array.from(moves, (m) => m.dx).sort();
            const ys = Float64Array.from(moves, (m) => m.dy).sort();
            const mx = xs[xs.length >> 1], my = ys[ys.length >> 1];
            // Then the moves of the four corners that fit them best: least
            // squares of a + b*u + c*v + d*u*v.
            const m = [new Float64Array(6), new Float64Array(6), new Float64Array(6), new Float64Array(6)];
            let n = 0;
            for (const w of moves) {
                if (Math.hypot(w.dx - mx, w.dy - my) > 3 / s) continue;
                n++;
                const u = w.u - 0.5, v = w.v - 0.5;
                const row = [1, u, v, u * v, w.dx, w.dy];
                for (let i = 0; i < 4; i++) {
                    for (let j = 0; j < 6; j++) m[i][j] += row[i] * row[j];
                }
            }
            if (n < 6) return null;
            for (let i = 1; i < 4; i++) m[i][i] += 0.02; // a few places in a row do not tell all of it
            for (let i = 0; i < 4; i++) {
                for (let r = 0; r < 4; r++) {
                    if (r === i) continue;
                    const k = m[r][i] / m[i][i];
                    for (let j = 0; j < 6; j++) m[r][j] -= k * m[i][j];
                }
            }
            const corners = [[1, -0.5, -0.5, 0.25], [1, 0.5, -0.5, -0.25], [1, 0.5, 0.5, 0.25], [1, -0.5, 0.5, -0.25]];
            for (let i = 0; i < 4; i++) {
                for (let j = 0; j < 4; j++) {
                    q[i].x += m[j][4] / m[j][j] * corners[i][j];
                    q[i].y += m[j][5] / m[j][j] * corners[i][j];
                }
            }
        }
    }
    return valid(q) ? q : null;
}

// grey is the grey at a place on a grey picture, between the four pixels that
// are nearest to it: Bitmap.sample for one colour.
function grey(m: Bitmap, px: number, py: number): number {
    const w = m.w, h = m.h, pix = m.pix;
    const x = px - 0.5, y = py - 0.5;
    const fx = Math.floor(x), fy = Math.floor(y);
    const x0 = fx < 0 ? 0 : fx > w - 1 ? w - 1 : fx;
    const y0 = fy < 0 ? 0 : fy > h - 1 ? h - 1 : fy;
    const x1 = fx + 1 < 0 ? 0 : fx + 1 > w - 1 ? w - 1 : fx + 1;
    const y1 = fy + 1 < 0 ? 0 : fy + 1 > h - 1 ? h - 1 : fy + 1;
    const ax = x - fx, ay = y - fy;
    const top = pix[y0 * w + x0] * (1 - ax) + pix[y0 * w + x1] * ax;
    const low = pix[y1 * w + x0] * (1 - ax) + pix[y1 * w + x1] * ax;
    return top * (1 - ay) + low * ay;
}

// slide finds how far what is around c on a is from o on b, null when there is
// too little to see or when it does not come to rest.
function slide(a: Bitmap, b: Bitmap, cx: number, cy: number, ox: number, oy: number, half: number): [number, number] | null {
    const edge = half + 2;
    const inside = (m: Bitmap, x: number, y: number) => x >= edge && y >= edge && x < m.w - edge && y < m.h - edge;
    if (!inside(a, cx, cy) || !inside(b, ox, oy)) return null;
    const n = 2 * half + 1, count = n * n;
    const val = new Float64Array(count), gx = new Float64Array(count), gy = new Float64Array(count);
    let xx = 0, xy = 0, yy = 0;
    for (let i = 0; i < count; i++) {
        const x = cx + (i % n - half), y = cy + (Math.floor(i / n) - half);
        val[i] = grey(a, x, y);
        gx[i] = (grey(a, x + 1, y) - grey(a, x - 1, y)) / 2;
        gy[i] = (grey(a, x, y + 1) - grey(a, x, y - 1)) / 2;
        xx += gx[i] * gx[i];
        xy += gx[i] * gy[i];
        yy += gy[i] * gy[i];
    }
    // Only where there is something to see in both directions.
    const least = (xx + yy - Math.sqrt((xx - yy) * (xx - yy) + 4 * xy * xy)) / 2;
    if (least < 20 * count) return null;
    const det = xx * yy - xy * xy;
    const diff = new Float64Array(count);
    let dx = 0, dy = 0;
    for (let round = 0; round < 12; round++) {
        if (!inside(b, ox + dx, oy + dy) || Math.hypot(dx, dy) > half) return null;
        let ex = 0, ey = 0, mean = 0;
        for (let i = 0; i < count; i++) {
            diff[i] = val[i] - grey(b, ox + dx + (i % n - half), oy + dy + (Math.floor(i / n) - half));
            mean += diff[i] / count; // the light changes a little
        }
        for (let i = 0; i < count; i++) {
            ex += (diff[i] - mean) * gx[i];
            ey += (diff[i] - mean) * gy[i];
        }
        const sx = (yy * ex - xy * ey) / det, sy = (xx * ey - xy * ex) / det;
        dx += sx;
        dy += sy;
        if (Math.hypot(sx, sy) < 0.01) return [dx, dy];
    }
    return null;
}
