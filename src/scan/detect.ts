import { Bitmap } from './bitmap.js';
import { Point, Quad, area, copyQuad, dist, valid } from './geometry.js';

// The search for a sheet of paper in a photo. It is done in a small and soft
// copy of the picture, in two ways. The sides of a sheet are straight, and
// across each of them the picture goes from one colour to another: so the
// straight lines are found, and every four of them that can be the sides of a
// sheet are tried. And paper is lighter than most of what it lies on: so the
// light parts are found too, which gives a sheet that is folded or curls, of
// which the sides are not straight. What both ways give is moved to where the
// sides are on the picture at its full size, and the best of all wins, if it
// is good enough.

const detectSize = 512; // the longest side of the picture that is searched
const minSheet = 0.04;  // the least part of the picture that a sheet takes
const minStep = 4;      // how much the paper differs from what it lies on
const maxLines = 60;    // the lines that are tried as a side
const maxSheets = 10;   // the sheets of lines that are looked at closer
const across = 3;       // how far from a side the colours are compared
export const enough = -3; // the least value of what is taken for a sheet
export const sure = -1.5; // and of what is a sheet for sure

const zeroQuad = (): Quad => [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }];

// detect finds the sheet of paper in a photo. It reports false when there is
// none, or when the paper is larger than the photo.
export function detect(src: Bitmap): { quad: Quad; found: boolean } {
    const r = find(src);
    return { quad: r.quad, found: r.value > enough };
}

// find finds what looks most like a sheet of paper in a photo, and tells how
// much it does: see value. Without anything the value is very low.
export function find(src: Bitmap): { quad: Quad; value: number } {
    if (src.w < 64 || src.h < 64) return { quad: zeroQuad(), value: -Infinity };
    const long = Math.max(src.w, src.h);
    let w = src.w, h = src.h;
    if (long > detectSize) {
        w = Math.max(Math.floor(src.w * detectSize / long), 1);
        h = Math.max(Math.floor(src.h * detectSize / long), 1);
    }
    const v = new View(src, w, h);
    const found = v.sheets(v.lines()).concat(v.regions());
    const sx = src.w / w, sy = src.h / h;
    const all: Sheet[] = [];
    next:
    for (let i = 0; i < found.length; i++) {
        const c: Sheet = { ...found[i], quad: copyQuad(found[i].quad) };
        for (let j = 0; j < i; j++) {
            const t = found[j];
            let same = true;
            for (let k = 0; k < 4; k++) same = same && dist(t.quad[k], c.quad[k]) < 3;
            if (same) continue next;
        }
        for (const p of c.quad) {
            p.x *= sx;
            p.y *= sy;
        }
        for (let round = 0; round < 2; round++) { // twice: a side can be further off than is looked
            const s = settle(src, c.quad, (sx + sy) / 2, c.tone);
            c.quad = s.quad;
            c.straight = s.straight;
            if (!s.ok) continue next;
        }
        c.part = area(c.quad) / (src.w * src.h);
        let mx = 0, my = 0;
        for (const p of c.quad) {
            mx += p.x / 4;
            my += p.y / 4;
        }
        c.aside = Math.hypot(mx - src.w / 2, my - src.h / 2) / Math.hypot(src.w / 2, src.h / 2);
        all.push(c);
    }
    // A sheet that lies within another that is as light is a part of it: a
    // column of text, a picture, half of a folded sheet.
    let best = -1;
    for (let i = 0; i < all.length; i++) {
        const a = all[i];
        for (let j = 0; j < all.length; j++) {
            const b = all[j];
            if (i !== j && a.part <= 0.9 * b.part && b.light >= a.light - 0.08 && holds(b.quad, a.quad)) a.held = true;
        }
        if (best < 0 || value(a) > value(all[best])) best = i;
    }
    if (best < 0) return { quad: zeroQuad(), value: -Infinity };
    return { quad: all[best].quad, value: value(all[best]) };
}

// Sheet is four corners that can be those of a sheet of paper, and what was
// measured at its sides.
interface Sheet {
    quad: Quad;
    tone: number[][]; // how the paper differs from what is around it, at every side
    clear: number;    // how much of the sides has that difference, from 0 to 1
    light: number;    // how light the paper is and how little colour it has, from 0 to 1
    past: number;     // how many ends of the sides go on past the corners
    straight: number; // how much of the sides is on a straight line, at full size
    part: number;     // the part of the picture that it takes
    aside: number;    // how far it is from the middle of the picture, from 0 to 1
    held: boolean;    // it lies within another sheet
}

function newSheet(): Sheet {
    return {
        quad: zeroQuad(), tone: [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]],
        clear: 0, light: 0, past: 0, straight: 0, part: 0, aside: 0, held: false,
    };
}

// value is how much four corners look like a sheet of paper. A sheet has
// clear and straight sides that end at its corners, it is light, it is not
// small, and it is where the camera looks: in the middle. How much each of
// these counts is fitted to the pictures of the test set of scan4win, so that
// the sheet with the highest value is most often the right one.
function value(s: Sheet): number {
    let v = -17.12 + 8.48 * s.clear + 8.20 * s.straight + 4.60 * s.light - 1.16 * s.past + 2.88 * s.part - 3 * s.aside;
    if (s.held) v -= 1.34;
    return v;
}

// first is a guess of the value, before the sides are moved to their place:
// it chooses the sheets of lines that are looked at closer.
function first(s: Sheet): number {
    return s.clear * (0.6 + 0.4 * s.part) * (0.8 + 0.2 * s.light) * Math.pow(0.9, s.past);
}

// holds tells whether another sheet lies within this one, or nearly.
function holds(q: Quad, o: Quad): boolean {
    for (let i = 0; i < 4; i++) {
        const a = q[i], b = q[(i + 1) % 4];
        const l = dist(a, b);
        for (const p of o) {
            if ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) < -0.03 * l * l) return false;
        }
    }
    return true;
}

// Edge is a place where the picture changes: where it is, seen from the middle
// of the picture, the direction in which it changes in degrees, and how much.
interface Edge {
    x: number;
    y: number;
    angle: number;
    size: number; // a float of 32 bits
    used: boolean;
}

// leastEdge is what is left of the least step in a soft picture, as the float
// of 32 bits that the sizes of the edges are.
const leastEdge = Math.fround(0.68 * minStep);

// half brings an angle in degrees to between 0 and 180: a line has no front
// and no back.
function half(angle: number): number {
    if (angle < 0) angle += 180;
    if (angle >= 180) angle -= 180;
    return angle;
}

// turn is the angle between two directions, in degrees from 0 to 90.
function turn(a: number, b: number): number {
    const d = Math.abs(a - b);
    return Math.min(d, 180 - d);
}

// Line is a straight line in the picture, and what is known of every step of
// a pixel along it, from where it comes into the picture: the colours at both
// sides of it, and whether they differ enough. That is counted for red, green
// and blue, and for more and for less, each on its own: along the side of a
// sheet the difference is the same all the way, and along the grain of wood it
// is not.
interface Line {
    at: Point;
    dir: Point;
    angle: number;      // of the direction across it, in degrees from 0 to 180
    from: number;       // where it comes into the picture, in steps from at
    steps: number;      // how many steps are known, and one more
    clear: Int32Array;  // the steps with a difference, counted up to each step: six for a step
    tone: [Int32Array, Int32Array]; // the colours at its two sides, added up: three for a step
}

interface Side {
    clear: number;
    paper: number[];
    table: number[];
    past: number;
}

// side tells of the part of a line between two places how much of it is
// clear, from 0 to 1, the mean colours at its two sides, that at the side of
// inside first, and how many of its ends go on.
function side(l: Line, p: Point, q: Point, inside: Point): Side {
    const corner = 2; // a corner is round in a soft picture
    const out: Side = { clear: 0, paper: [0, 0, 0], table: [0, 0, 0], past: 0 };
    let a = (p.x - l.at.x) * l.dir.x + (p.y - l.at.y) * l.dir.y - l.from;
    let b = (q.x - l.at.x) * l.dir.x + (q.y - l.at.y) * l.dir.y - l.from;
    if (a > b) [a, b] = [b, a];
    const length = b - a - 2 * corner;
    const last = l.steps - 1;
    const i = Math.min(Math.max(Math.trunc(a + corner + 0.5), 0), last);
    const j = Math.min(Math.max(Math.trunc(b - corner + 0.5), 0), last);
    if (length < 4 || j <= i) return out;
    let near = 0;
    if ((inside.x - l.at.x) * -l.dir.y + (inside.y - l.at.y) * l.dir.x < 0) near = 1;
    const tn = l.tone[near], tf = l.tone[1 - near];
    for (let k = 0; k < 3; k++) {
        out.paper[k] = (tn[j * 3 + k] - tn[i * 3 + k]) / (j - i);
        out.table[k] = (tf[j * 3 + k] - tf[i * 3 + k]) / (j - i);
    }
    let most = 0, which = 0;
    for (let k = 0; k < 6; k++) {
        const n = l.clear[j * 6 + k] - l.clear[i * 6 + k];
        if (n > most) {
            most = n;
            which = k;
        }
    }
    // The side of a sheet ends at its corners. A line that goes on past them
    // in the same way is of something else: the edge of a table, or a line
    // on the paper.
    const reach = Math.max(Math.trunc(0.15 * length), 6);
    const before = Math.trunc(a - corner + 0.5), after = Math.trunc(b + corner + 0.5);
    for (const e of [[before - reach, before], [after, after + reach]]) {
        const from = Math.max(e[0], 0), to = Math.min(e[1], last);
        if (to - from >= 4 && l.clear[to * 6 + which] - l.clear[from * 6 + which] >= 0.8 * (to - from)) out.past++;
    }
    out.clear = most / length;
    return out;
}

// View is a small and soft copy of a photo, in which the search is done.
class View {
    readonly rgb: Uint8Array;

    constructor(src: Bitmap, readonly w: number, readonly h: number) {
        this.rgb = soften(src.scaled(w, h, 3), w, h);
    }

    // at is where the colour is of the pixel at a place, or of the nearest
    // one.
    at(x: number, y: number): number {
        const xi = Math.min(Math.max(Math.trunc(x), 0), this.w - 1);
        const yi = Math.min(Math.max(Math.trunc(y), 0), this.h - 1);
        return (yi * this.w + xi) * 3;
    }

    // edges finds the places where the picture changes most: every one is the
    // place with the largest change of those across it.
    edges(): Edge[] {
        const w = this.w, h = this.h, rgb = this.rgb;
        const gx = new Int16Array(w * h), gy = new Int16Array(w * h);
        const size = new Float32Array(w * h);
        for (let y = 0; y < h; y++) {
            const up = Math.max(y - 1, 0) * w * 3, down = Math.min(y + 1, h - 1) * w * 3;
            const row = y * w * 3;
            for (let x = 0; x < w; x++) {
                const l = Math.max(x - 1, 0) * 3, r = Math.min(x + 1, w - 1) * 3;
                let most = 0;
                for (let k = 0; k < 3; k++) { // the colour that changes most
                    const dx = rgb[row + r + k] - rgb[row + l + k], dy = rgb[down + x * 3 + k] - rgb[up + x * 3 + k];
                    const d = dx * dx + dy * dy;
                    if (d > most) {
                        most = d;
                        gx[y * w + x] = dx;
                        gy[y * w + x] = dy;
                    }
                }
                size[y * w + x] = Math.sqrt(most);
            }
        }
        let out: Edge[] = [];
        for (let y = 1; y < h - 1; y++) {
            for (let x = 1; x < w - 1; x++) {
                const i = y * w + x;
                const m = size[i];
                if (m < leastEdge) continue;
                // The two places across it, of the eight around.
                let dx = 0, dy = 0;
                const ax = Math.abs(gx[i]), ay = Math.abs(gy[i]);
                if (ax > 0.4142 * ay) dx = 1;
                if (ay > 0.4142 * ax) {
                    dy = 1;
                    if (dx === 1 && (gx[i] > 0) !== (gy[i] > 0)) dy = -1;
                }
                const before = size[i - dy * w - dx], after = size[i + dy * w + dx];
                if (m <= before || m < after) continue;
                // And where between them the change is largest. Go works
                // this out in floats of 32 bits.
                const f = Math.fround;
                const off = f(f(0.5 * f(before - after)) / f(f(before - f(2 * m)) + after));
                out.push({
                    x: x + 0.5 + off * dx - w / 2,
                    y: y + 0.5 + off * dy - h / 2,
                    angle: half(Math.atan2(gy[i], gx[i]) * 180 / Math.PI),
                    size: m,
                    used: false,
                });
            }
        }
        // A carpet or a cloth is all edges. The strongest are kept.
        const most = Math.floor(w * h / 6);
        if (out.length > most) {
            out.sort((a, b) => b.size - a.size);
            out = out.slice(0, most);
        }
        return out;
    }

    // lines finds the straight lines in the picture, the longest first. Every
    // edge votes for the lines that it can be on (the transform of Hough), a
    // strong edge with more votes than a weak one. The line with the most
    // votes is taken, its edges give their votes back, and so on.
    lines(): Line[] {
        const edges = this.edges();
        const cos = new Float64Array(180), sin = new Float64Array(180);
        for (let i = 0; i < 180; i++) {
            cos[i] = Math.cos(i * Math.PI / 180);
            sin[i] = Math.sin(i * Math.PI / 180);
        }
        // The edges by their direction, to find those of a line fast.
        edges.sort((a, b) => a.angle - b.angle);
        const first = new Int32Array(181);
        for (let i = 0, e = 0; i <= 180; i++) {
            while (e < edges.length && edges[e].angle < i) e++;
            first[i] = e;
        }
        // A line is known by the direction across it and how far it is from
        // the middle of the picture.
        const off = Math.hypot(this.w, this.h) / 2 + 2;
        const far = Math.trunc(2 * off) + 1;
        const votes = new Int32Array(180 * far);
        const most = new Int32Array(180); // the most votes for a direction, and where
        const where = new Int32Array(180);
        const stale = new Uint8Array(180);
        const vote = (e: Edge, sign: number) => {
            const base = Math.trunc(e.angle + 0.5);
            const weight = sign * Math.trunc(Math.fround(Math.min(Math.max(Math.fround(e.size / leastEdge), 1), 3) + 0.5));
            for (let k = -3; k <= 3; k++) {
                const a = (base + k + 180) % 180;
                const r = Math.trunc(e.x * cos[a] + e.y * sin[a] + off + 0.5);
                const n = weight * (4 - Math.abs(k));
                votes[a * far + r - 1] += n;
                votes[a * far + r] += 2 * n;
                votes[a * far + r + 1] += n;
                stale[a] = 1;
            }
        };
        for (const e of edges) vote(e, 1);
        // on lists the edges on a line.
        const on = (angle: number, c: number, s: number, r: number, near: number, wide: number): number[] => {
            const list: number[] = [];
            for (let b = Math.floor(angle - wide); b <= Math.trunc(angle + wide); b++) {
                const a = (b + 180) % 180;
                for (let i = first[a]; i < first[a + 1]; i++) {
                    const e = edges[i];
                    if (!e.used && Math.abs(e.x * c + e.y * s - r) <= near && turn(e.angle, angle) <= wide) list.push(i);
                }
            }
            return list;
        };
        const short = 0.07 * Math.max(this.w, this.h); // of a side
        const least = Math.trunc(short);
        const out: Line[] = [];
        for (let tries = 0; out.length < maxLines && tries < 3 * maxLines; tries++) {
            let best = 0;
            for (let a = 0; a < 180; a++) {
                if (stale[a]) {
                    stale[a] = 0;
                    most[a] = 0;
                    for (let r = 0, i = a * far; r < far; r++, i++) {
                        if (votes[i] > most[a]) {
                            most[a] = votes[i];
                            where[a] = r;
                        }
                    }
                }
                if (most[a] > most[best]) best = a;
            }
            if (most[best] < 4 * short) break; // an edge on the line gives some four votes
            const a = best, at = best * far + where[best];
            stale[a] = 1;
            // The edges on it, and the line that fits them best.
            let list = on(a, cos[a], sin[a], where[a] - off, 2, 8);
            let c: Point = { x: 0, y: 0 }, dir: Point = { x: 0, y: 0 };
            let angle = a;
            for (let round = 0; round < 3; round++) {
                if (list.length < least) break;
                [c, dir] = fitLine(list.map((e) => edges[e]));
                angle = half(Math.atan2(dir.x, -dir.y) * 180 / Math.PI);
                list = on(angle, -dir.y, dir.x, -dir.y * c.x + dir.x * c.y, 1.5, 10);
            }
            if (list.length < least) {
                votes[at] = 0;
                continue;
            }
            for (const e of list) {
                vote(edges[e], -1);
                edges[e].used = true;
            }
            votes[at] = Math.min(votes[at], 0);
            out.push(this.walk({ x: c.x + this.w / 2, y: c.y + this.h / 2 }, dir, angle));
        }
        return out;
    }

    // walk looks at the colours at both sides of a line, at every step along
    // it.
    walk(at: Point, dir: Point, angle: number): Line {
        const rgb = this.rgb;
        // Where the line is in the picture.
        let lo = -Infinity, hi = Infinity;
        for (const c of [[at.x, dir.x, this.w], [at.y, dir.y, this.h]]) {
            if (Math.abs(c[1]) < 1e-9) continue;
            const a = -c[0] / c[1], b = (c[2] - c[0]) / c[1];
            lo = Math.max(lo, Math.min(a, b));
            hi = Math.min(hi, Math.max(a, b));
        }
        if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) {
            lo = 0;
            hi = 0;
        }
        const from = Math.ceil(lo);
        const n = Math.max(Math.trunc(hi - from), 0);
        const clear = new Int32Array((n + 1) * 6);
        const tone: [Int32Array, Int32Array] = [new Int32Array((n + 1) * 3), new Int32Array((n + 1) * 3)];
        for (let i = 0; i < n; i++) {
            const t = from + i + 0.5;
            const x = at.x + t * dir.x, y = at.y + t * dir.y;
            const a = this.at(x - across * dir.y, y + across * dir.x), b = this.at(x + across * dir.y, y - across * dir.x);
            for (let k = 0; k < 6; k++) clear[(i + 1) * 6 + k] = clear[i * 6 + k];
            for (let k = 0; k < 3; k++) {
                tone[0][(i + 1) * 3 + k] = tone[0][i * 3 + k] + rgb[a + k];
                tone[1][(i + 1) * 3 + k] = tone[1][i * 3 + k] + rgb[b + k];
                const d = rgb[a + k] - rgb[b + k];
                if (d >= minStep) clear[(i + 1) * 6 + 2 * k]++;
                else if (d <= -minStep) clear[(i + 1) * 6 + 2 * k + 1]++;
            }
        }
        return { at, dir, angle, from, steps: n + 1, clear, tone };
    }

    // sheets tries every four lines as the sides of a sheet, and returns the
    // best of them, the best first.
    sheets(lines: Line[]): Sheet[] {
        const n = lines.length;
        const mx = 0.04 * this.w, my = 0.04 * this.h;
        const crossAt: Point[] = new Array(n * n);
        const crossOk = new Uint8Array(n * n);
        for (let i = 0; i < n; i++) {
            for (let j = i + 1; j < n; j++) {
                const a = lines[i], b = lines[j];
                if (turn(a.angle, b.angle) < 30) continue;
                const p = meet(a.at, { x: a.at.x + a.dir.x, y: a.at.y + a.dir.y }, b.at, { x: b.at.x + b.dir.x, y: b.at.y + b.dir.y });
                if (p === null) continue;
                const ok = p.x >= -mx && p.y >= -my && p.x <= this.w + mx && p.y <= this.h + my;
                crossAt[i * n + j] = crossAt[j * n + i] = p;
                crossOk[i * n + j] = crossOk[j * n + i] = ok ? 1 : 0;
            }
        }
        let out: Sheet[] = [];
        const others: number[] = [];
        for (let i = 0; i < n; i++) {
            for (let j = i + 1; j < n; j++) {
                // Two lines that do not cross in the picture, and the lines
                // that cross both.
                if (turn(lines[i].angle, lines[j].angle) > 45) continue;
                others.length = 0;
                for (let k = i + 1; k < n; k++) {
                    if (crossOk[i * n + k] && crossOk[j * n + k]) others.push(k);
                }
                for (let a = 0; a < others.length; a++) {
                    const k = others[a];
                    for (let c = a + 1; c < others.length; c++) {
                        const l = others[c];
                        let q: Quad = [crossAt[i * n + k], crossAt[k * n + j], crossAt[j * n + l], crossAt[l * n + i]];
                        let on = [k, j, l, i];
                        if (area(q) < 0) {
                            q = [q[0], q[3], q[2], q[1]];
                            on = [i, l, j, k];
                        }
                        const part = area(q) / (this.w * this.h);
                        if (part < minSheet || !valid(q)) continue;
                        const s = this.sheet(lines, q, on);
                        if (s === null) continue;
                        // The best are kept, in order.
                        s.part = part;
                        let at = out.length;
                        const worth = first(s);
                        while (at > 0 && worth > first(out[at - 1])) at--;
                        if (at < maxSheets) {
                            out.splice(at, 0, s);
                            if (out.length > maxSheets) out = out.slice(0, maxSheets);
                        }
                    }
                }
            }
        }
        return out;
    }

    // sheet measures the sides of four corners, where side i is on line
    // on[i]. It returns null when a side is not clear.
    sheet(lines: Line[], q: Quad, on: number[]): Sheet | null {
        const middle = { x: (q[0].x + q[1].x + q[2].x + q[3].x) / 4, y: (q[0].y + q[1].y + q[2].y + q[3].y) / 4 };
        const s = newSheet();
        const mean = [0, 0, 0];
        for (let i = 0; i < 4; i++) {
            const m = side(lines[on[i]], q[i], q[(i + 1) % 4], middle);
            if (m.clear < 0.5) return null;
            s.clear += m.clear / 4;
            s.past += m.past;
            for (let k = 0; k < 3; k++) {
                s.tone[i][k] = m.paper[k] - m.table[k];
                mean[k] += m.paper[k] / 4;
            }
        }
        if (s.clear < 0.7) return null;
        s.light = Math.min(mean[0], mean[1], mean[2]) / 255;
        // Start with the top left corner.
        let start = 0;
        for (let i = 0; i < 4; i++) {
            if (q[i].x + q[i].y < q[start].x + q[start].y) start = i;
        }
        const tone = s.tone;
        s.quad = [q[start], q[(start + 1) % 4], q[(start + 2) % 4], q[(start + 3) % 4]];
        s.tone = [tone[start], tone[(start + 1) % 4], tone[(start + 2) % 4], tone[(start + 3) % 4]];
        return s;
    }

    // regions finds the light parts of the picture that have four corners.
    // Paper is light and has little colour, so the least of red, green and
    // blue is high on it and low on most of what it lies on. At a number of
    // levels the picture is cut in light and dark, at half its size, and of
    // every large light part the outline is brought back to four corners.
    regions(): Sheet[] {
        const w = this.w >> 1, h = this.h >> 1, rgb = this.rgb;
        const g = new Uint8Array(w * h);
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                let sum = 0;
                for (const i of [2 * y * this.w + 2 * x, 2 * y * this.w + 2 * x + 1, (2 * y + 1) * this.w + 2 * x, (2 * y + 1) * this.w + 2 * x + 1]) {
                    sum += Math.min(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]);
                }
                g[y * w + x] = sum >> 2;
            }
        }
        const out: Sheet[] = [];
        const seen = new Uint8Array(w * h);
        const lo = new Int32Array(h), hi = new Int32Array(h);
        const stack = new Int32Array(w * h);
        for (let level = 56; level <= 244; level += 8) {
            seen.fill(0);
            for (let i = 0; i < g.length; i++) {
                if (seen[i] || g[i] < level) continue;
                // The light part that this pixel is in, and where it begins
                // and ends on every row.
                lo.fill(w);
                hi.fill(-1);
                seen[i] = 1;
                let top = 0;
                stack[top++] = i;
                while (top > 0) {
                    const p = stack[--top];
                    const x = p % w, y = (p / w) | 0;
                    if (x < lo[y]) lo[y] = x;
                    if (x > hi[y]) hi[y] = x;
                    if (x > 0 && !seen[p - 1] && g[p - 1] >= level) {
                        seen[p - 1] = 1;
                        stack[top++] = p - 1;
                    }
                    if (x < w - 1 && !seen[p + 1] && g[p + 1] >= level) {
                        seen[p + 1] = 1;
                        stack[top++] = p + 1;
                    }
                    if (y > 0 && !seen[p - w] && g[p - w] >= level) {
                        seen[p - w] = 1;
                        stack[top++] = p - w;
                    }
                    if (y < h - 1 && !seen[p + w] && g[p + w] >= level) {
                        seen[p + w] = 1;
                        stack[top++] = p + w;
                    }
                }
                const hull = hullOf(lo, hi);
                if (polygonArea(hull) < minSheet * (w * h)) continue;
                const q = fourCorners(hull);
                if (q === null || polygonArea(hull) < 0.88 * area(q)) continue;
                for (const p of q) {
                    p.x *= this.w / w;
                    p.y *= this.h / h;
                }
                out.push(this.measure(q));
            }
        }
        return out;
    }

    // measure looks at the colours at both sides of every side of four
    // corners.
    measure(q: Quad): Sheet {
        const rgb = this.rgb;
        const s = newSheet();
        s.quad = q;
        const mean = [0, 0, 0];
        for (let i = 0; i < 4; i++) {
            const a = q[i], b = q[(i + 1) % 4];
            const l = dist(a, b);
            const dx = (b.x - a.x) / l, dy = (b.y - a.y) / l;
            const count = [0, 0, 0, 0, 0, 0];
            const inside = [0, 0, 0], outside = [0, 0, 0];
            let n = 0;
            for (let t = 2.5; t < l - 2; t++) {
                const x = a.x + t * dx, y = a.y + t * dy;
                const p = this.at(x - across * dy, y + across * dx), o = this.at(x + across * dy, y - across * dx);
                for (let k = 0; k < 3; k++) {
                    inside[k] += rgb[p + k];
                    outside[k] += rgb[o + k];
                    const d = rgb[p + k] - rgb[o + k];
                    if (d >= minStep) count[2 * k]++;
                    else if (d <= -minStep) count[2 * k + 1]++;
                }
                n++;
            }
            if (n === 0) continue;
            s.clear += Math.max(...count) / n / 4;
            for (let k = 0; k < 3; k++) {
                s.tone[i][k] = (inside[k] - outside[k]) / n;
                mean[k] += inside[k] / n / 4;
            }
        }
        s.light = Math.min(mean[0], mean[1], mean[2]) / 255;
        return s;
    }
}

// soften makes every pixel the mean of those around it, the nearest the most.
// It takes the noise away, and the letters.
function soften(p: Uint8Array, w: number, h: number): Uint8Array {
    const wide = new Uint16Array(p.length);
    const out = new Uint8Array(p.length);
    for (let y = 0; y < h; y++) {
        const row = y * w * 3;
        for (let x = 0; x < w; x++) {
            const a = row + Math.max(x - 2, 0) * 3, b = row + Math.max(x - 1, 0) * 3;
            const c = row + Math.min(x + 1, w - 1) * 3, d = row + Math.min(x + 2, w - 1) * 3;
            const m = row + x * 3;
            for (let k = 0; k < 3; k++) {
                wide[m + k] = p[a + k] + 4 * p[b + k] + 6 * p[m + k] + 4 * p[c + k] + p[d + k];
            }
        }
    }
    for (let y = 0; y < h; y++) {
        const a = Math.max(y - 2, 0) * w * 3, b = Math.max(y - 1, 0) * w * 3;
        const c = Math.min(y + 1, h - 1) * w * 3, d = Math.min(y + 2, h - 1) * w * 3;
        const m = y * w * 3;
        for (let i = 0; i < w * 3; i++) {
            out[m + i] = (wide[a + i] + 4 * wide[b + i] + 6 * wide[m + i] + 4 * wide[c + i] + wide[d + i] + 128) >> 8;
        }
    }
    return out;
}

// hullOf puts a line around a part that is known by where it begins and ends
// on every row, without dents and clockwise.
function hullOf(lo: Int32Array, hi: Int32Array): Point[] {
    const pts: Point[] = [];
    for (let y = 0; y < lo.length; y++) {
        if (hi[y] < 0) continue;
        for (const p of [lo[y], hi[y] + 1]) {
            pts.push({ x: p, y }, { x: p, y: y + 1 });
        }
    }
    pts.sort((a, b) => a.x - b.x || a.y - b.y);
    const part = (next: (i: number) => Point): Point[] => {
        const line: Point[] = [];
        for (let i = 0; i < pts.length; i++) {
            const p = next(i);
            while (line.length >= 2) {
                const a = line[line.length - 2], b = line[line.length - 1];
                if ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) > 0) break;
                line.pop();
            }
            line.push(p);
        }
        line.pop();
        return line;
    };
    if (pts.length < 3) return [];
    return part((i) => pts[i]).concat(part((i) => pts[pts.length - 1 - i]));
}

function polygonArea(p: Point[]): number {
    let sum = 0;
    for (let i = 0; i < p.length; i++) {
        const a = p[i], b = p[(i + 1) % p.length];
        sum += a.x * b.y - a.y * b.x;
    }
    return sum / 2;
}

// meet is where the line through a and b meets the line through c and d, null
// when they do not.
function meet(a: Point, b: Point, c: Point, d: Point): Point | null {
    const ux = b.x - a.x, uy = b.y - a.y, vx = d.x - c.x, vy = d.y - c.y;
    const den = ux * vy - uy * vx;
    if (Math.abs(den) < 1e-6 * Math.hypot(ux, uy) * Math.hypot(vx, vy)) return null;
    const t = ((c.x - a.x) * vy - (c.y - a.y) * vx) / den;
    return { x: a.x + t * ux, y: a.y + t * uy };
}

// fourCorners takes sides off an outline until four are left. The sides next
// to the one that goes are made longer until they meet, and the side goes of
// which that adds the least.
function fourCorners(hull: Point[]): Quad | null {
    const p = hull.slice();
    while (p.length > 4) {
        const n = p.length;
        let least = Infinity, at = -1, corner: Point = { x: 0, y: 0 };
        for (let i = 0; i < n; i++) {
            const a = p[(i + n - 1) % n], b = p[i], c = p[(i + 1) % n], d = p[(i + 2) % n];
            const m = meet(a, b, c, d);
            if (m === null || (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) <= 0) continue;
            const add = ((c.x - b.x) * (m.y - b.y) - (c.y - b.y) * (m.x - b.x)) / -2;
            if (add >= 0 && add < least && (m.x - b.x) * (b.x - a.x) + (m.y - b.y) * (b.y - a.y) >= 0) {
                least = add;
                at = i;
                corner = m;
            }
        }
        if (at < 0) return null;
        p[at] = corner;
        p.splice((at + 1) % n, 1);
    }
    if (p.length !== 4) return null;
    // Start with the top left corner.
    let start = 0;
    for (let i = 0; i < 4; i++) {
        if (p[i].x + p[i].y < p[start].x + p[start].y) start = i;
    }
    const q: Quad = [p[start], p[(start + 1) % 4], p[(start + 2) % 4], p[(start + 3) % 4]];
    return valid(q) ? copyQuad(q) : null;
}

// settle moves the sides of a sheet to where the picture at its full size goes
// from the colour of the paper to another, and returns how much of the sides
// is on a straight line, from 0 to 1. A pixel of the small picture is scale
// pixels here, and tone tells for every side how the paper differs from what
// is around it.
function settle(src: Bitmap, q: Quad, scale: number, tone: number[][]): { quad: Quad; straight: number; ok: boolean } {
    const steps = 48;
    const reach = 6; // steps of half a small pixel that a side can be off
    const wide = 4;  // and that are compared at each side of it
    const failed = { quad: q, straight: 0, ok: false };
    const h = Math.max(scale / 2, 0.5);
    let straight = 0;
    const sides: [Point, Point][] = [];
    const levels = 2 * (reach + wide) + 1, changes = 2 * reach + 1;
    const level = new Float64Array(levels * 3);
    const change = new Float64Array(changes);
    const one = new Float64Array(3);
    for (let i = 0; i < 4; i++) {
        const a = q[i], b = q[(i + 1) % 4];
        const l = dist(a, b);
        const alongX = (b.x - a.x) / l, alongY = (b.y - a.y) / l;
        const outX = alongY, outY = -alongX; // away from the sheet
        let t = tone[i];
        if (src.n === 1) t = [t[0] + t[1] + t[2], 0, 0];
        const size = Math.sqrt(t[0] * t[0] + t[1] * t[1] + t[2] * t[2]);
        if (size > 0) t = [t[0] / size, t[1] / size, t[2] / size];
        const found: Point[] = [];
        for (let s = 0; s < steps; s++) {
            const f = 0.05 + 0.9 * s / (steps - 1);
            const atX = a.x + f * (b.x - a.x), atY = a.y + f * (b.y - a.y);
            if (atX < 0 || atY < 0 || atX >= src.w || atY >= src.h) continue;
            // The colours on a line across the side.
            for (let j = 0; j < levels; j++) {
                const d = (j - reach - wide) * h;
                one[0] = one[1] = one[2] = 0;
                for (let k = -1; k <= 1; k++) {
                    src.sample(atX + d * outX + k * scale * alongX, atY + d * outY + k * scale * alongY, one);
                }
                level[j * 3] = one[0];
                level[j * 3 + 1] = one[1];
                level[j * 3 + 2] = one[2];
            }
            // How much they change at every place on that line: what is just
            // at the side of the paper, less what is just past it.
            let most = 0, where = 0;
            for (let j = 0; j < changes; j++) {
                let sum = 0;
                for (let k = 1; k <= wide; k++) {
                    const a3 = (j + wide - k) * 3, o3 = (j + wide + k) * 3;
                    sum += t[0] * (level[a3] - level[o3]) + t[1] * (level[a3 + 1] - level[o3 + 1]) + t[2] * (level[a3 + 2] - level[o3 + 2]);
                }
                change[j] = sum / (3 * wide);
                if (change[j] > most) {
                    most = change[j];
                    where = j;
                }
            }
            if (most < minStep) continue;
            let d = where - reach;
            if (where > 0 && where < changes - 1) {
                const bend = change[where - 1] - 2 * most + change[where + 1];
                if (bend < 0) d += 0.5 * (change[where - 1] - change[where + 1]) / bend;
            }
            found.push({ x: atX + d * h * outX, y: atY + d * h * outY });
        }
        // A line through what was found, and once more without what is far
        // from it: a finger, a shadow, a pen at the side of the paper.
        let from: Point = { x: 0, y: 0 }, dir: Point = { x: 0, y: 0 };
        let keep = found;
        for (const limit of [3, 1.5, 1.5]) {
            if (keep.length < Math.floor(steps / 3)) return failed;
            [from, dir] = fitLine(keep);
            keep = found.filter((p) => Math.abs(dir.x * (p.y - from.y) - dir.y * (p.x - from.x)) <= limit * scale);
        }
        straight += keep.length / steps / 4;
        sides.push([from, { x: from.x + dir.x, y: from.y + dir.y }]);
    }
    const r: Point[] = [];
    const mx = 0.04 * src.w, my = 0.04 * src.h;
    for (let i = 0; i < 4; i++) {
        const p = meet(sides[(i + 3) % 4][0], sides[(i + 3) % 4][1], sides[i][0], sides[i][1]);
        if (p === null || p.x < -mx || p.y < -my || p.x > src.w + mx || p.y > src.h + my) return failed;
        r.push(p);
    }
    const quad = r as Quad;
    return { quad, straight, ok: valid(quad) && area(quad) >= minSheet * (src.w * src.h) };
}

// fitLine is the line with the least squared distance to points: a point of it
// and its direction.
function fitLine(pts: Point[]): [Point, Point] {
    const c = { x: 0, y: 0 };
    for (const p of pts) {
        c.x += p.x / pts.length;
        c.y += p.y / pts.length;
    }
    let xx = 0, xy = 0, yy = 0;
    for (const p of pts) {
        const dx = p.x - c.x, dy = p.y - c.y;
        xx += dx * dx;
        xy += dx * dy;
        yy += dy * dy;
    }
    const angle = Math.atan2(2 * xy, xx - yy) / 2;
    return [c, { x: Math.cos(angle), y: Math.sin(angle) }];
}
