import { Bitmap } from './bitmap.js';

// Point is a place on a picture, in pixels. The middle of the first pixel is
// at 0.5, 0.5.
export interface Point {
    x: number;
    y: number;
}

export function dist(p: Point, q: Point): number {
    return Math.hypot(p.x - q.x, p.y - q.y);
}

// cross is the cross product of the arrows from a to b and from c to d.
function cross(ax: number, ay: number, bx: number, by: number): number {
    return ax * by - ay * bx;
}

// Quad is a sheet of paper on a picture: its top left, top right, bottom right
// and bottom left corner.
export type Quad = [Point, Point, Point, Point];

export function copyQuad(q: Quad): Quad {
    return [{ x: q[0].x, y: q[0].y }, { x: q[1].x, y: q[1].y }, { x: q[2].x, y: q[2].y }, { x: q[3].x, y: q[3].y }];
}

export function sameQuad(a: Quad, b: Quad): boolean {
    for (let i = 0; i < 4; i++) {
        if (a[i].x !== b[i].x || a[i].y !== b[i].y) return false;
    }
    return true;
}

// whole is all of a picture.
export function whole(b: Bitmap): Quad {
    return [{ x: 0, y: 0 }, { x: b.w, y: 0 }, { x: b.w, y: b.h }, { x: 0, y: b.h }];
}

export function area(q: Quad): number {
    let sum = 0;
    for (let i = 0; i < 4; i++) {
        const p = q[i], n = q[(i + 1) % 4];
        sum += cross(p.x, p.y, n.x, n.y);
    }
    return sum / 2;
}

// valid tells whether the corners make a sheet: no side crosses another and
// there is no dent in it.
export function valid(q: Quad): boolean {
    for (let i = 0; i < 4; i++) {
        const p = q[i], n = q[(i + 1) % 4], m = q[(i + 2) % 4];
        const ax = n.x - p.x, ay = n.y - p.y, bx = m.x - n.x, by = m.y - n.y;
        const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
        if (la < 8 || lb < 8 || cross(ax, ay, bx, by) < 0.2 * la * lb) return false;
    }
    return true;
}

// Homography maps places on a sheet, from 0 to 1 along its sides, to places on
// a picture. A flat thing looks like this through a lens, whatever the angle.
export type Homography = [number, number, number, number, number, number, number, number];

export function homography(q: Quad): Homography {
    const d1x = q[1].x - q[2].x, d1y = q[1].y - q[2].y;
    const d2x = q[3].x - q[2].x, d2y = q[3].y - q[2].y;
    const sx = q[0].x - q[1].x + q[2].x - q[3].x, sy = q[0].y - q[1].y + q[2].y - q[3].y;
    let den = cross(d1x, d1y, d2x, d2y);
    if (den === 0) den = 1e-9;
    const g = cross(sx, sy, d2x, d2y) / den, h = cross(d1x, d1y, sx, sy) / den;
    return [
        q[1].x - q[0].x + g * q[1].x, q[3].x - q[0].x + h * q[3].x, q[0].x,
        q[1].y - q[0].y + g * q[1].y, q[3].y - q[0].y + h * q[3].y, q[0].y,
        g, h,
    ];
}

export function mapAt(m: Homography, u: number, v: number): Point {
    const w = m[6] * u + m[7] * v + 1;
    return { x: (m[0] * u + m[1] * v + m[2]) / w, y: (m[3] * u + m[4] * v + m[5]) / w };
}

// aspect is how much wider than high the sheet really is, of which the corners
// are on a picture of w by h. The far side of a sheet looks shorter, and a
// sheet that is seen at an angle looks less high. How a lens does that gives
// the real shape back: "Whiteboard scanning and image enhancement", Zhang and
// He, 2006.
export function aspect(q: Quad, w: number, h: number): number {
    type Vec = [number, number, number];
    const cross3 = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const m = (p: Point): Vec => [p.x - w / 2, p.y - h / 2, 1];
    const m1 = m(q[0]), m2 = m(q[1]), m3 = m(q[3]), m4 = m(q[2]);
    const k2 = dot(cross3(m1, m4), m3) / dot(cross3(m2, m4), m3);
    const k3 = dot(cross3(m1, m4), m2) / dot(cross3(m3, m4), m2);
    const n2: Vec = [0, 0, 0], n3: Vec = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
        n2[i] = k2 * m2[i] - m1[i];
        n3[i] = k3 * m3[i] - m1[i];
    }
    // The focal length of the lens follows from the corners too, but only
    // when the sheet is at an angle in both directions. Otherwise that of a
    // usual phone or webcam is near enough.
    const long = Math.max(w, h);
    let f2 = -(n2[0] * n3[0] + n2[1] * n3[1]) / (n2[2] * n3[2]);
    if (Math.abs(n2[2]) < 0.04 || Math.abs(n3[2]) < 0.04 || !(f2 > 0.5 * 0.5 * long * long && f2 < 2 * 2 * long * long)) {
        f2 = 0.8 * 0.8 * long * long;
    }
    const r = Math.sqrt(((n2[0] * n2[0] + n2[1] * n2[1]) / f2 + n2[2] * n2[2]) / ((n3[0] * n3[0] + n3[1] * n3[1]) / f2 + n3[2] * n3[2]));
    if (Number.isNaN(r) || r < 0.05 || r > 20) {
        return (dist(q[0], q[1]) + dist(q[3], q[2])) / (dist(q[0], q[3]) + dist(q[1], q[2]));
    }
    return r;
}

// unmap is the other way around: the place on the sheet of a place on the
// picture, as the numbers to work it out with. See unmapAt.
export function unmap(q: Quad): Float64Array {
    const [a, b, c, d, e, f, g, h] = homography(q);
    return Float64Array.of(
        e - f * h, c * h - b, b * f - c * e,
        f * g - d, a - c * g, c * d - a * f,
        d * h - e * g, b * g - a * h, a * e - b * d,
    );
}

export function unmapAt(k: Float64Array, x: number, y: number): [number, number] {
    const w = k[6] * x + k[7] * y + k[8];
    return [(k[0] * x + k[1] * y + k[2]) / w, (k[3] * x + k[4] * y + k[5]) / w];
}
