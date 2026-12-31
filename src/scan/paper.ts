import { Bitmap } from './bitmap.js';
import { Quad, aspect } from './geometry.js';
import { render } from './page.js';

// Paper is a size of paper, upright and in inches.
export interface Paper {
    id: string;
    name: string;
    w: number;
    h: number;
}

// papers lists the sizes of paper that are known, in the order of the menu.
export const papers: Paper[] = [
    { id: 'a3', name: 'A3', w: 297 / 25.4, h: 420 / 25.4 },
    { id: 'a4', name: 'A4', w: 210 / 25.4, h: 297 / 25.4 },
    { id: 'a5', name: 'A5', w: 148 / 25.4, h: 210 / 25.4 },
    { id: 'a6', name: 'A6', w: 105 / 25.4, h: 148 / 25.4 },
    { id: 'letter', name: 'Letter', w: 8.5, h: 11 },
    { id: 'legal', name: 'Legal', w: 8.5, h: 14 },
];

// paperOf returns the paper with an id, and undefined for an id that has none.
export function paperOf(id: string): Paper | undefined {
    return papers.find((p) => p.id === id);
}

// fit returns the size of the paper for a page, on its side for one that is
// wider than high.
export function fit(p: Paper, wide: boolean): [number, number] {
    return wide ? [p.h, p.w] : [p.w, p.h];
}

// ratioSlack is how far the shape of a sheet can be from that of a size of
// paper, as a logarithm: 7 percent.
const ratioSlack = 0.07;

// The height of the letters of usual text in millimetres, and where it is too
// high or too low for the size of paper: the sizes A3 to A6 have the same
// shape, and only what is on them tells them apart.
const textHeight = 2.0;
const textSmall = 1.45; // on A4: it is A3
const textLarge = 2.6;  // on A4: it is A5
const textHuge = 3.5;   // on A4: it is A6

// guess tells the size of a sheet on a picture: the id of its paper, or "" for
// none that is known, and its width and height in inches.
export function guess(src: Bitmap, q: Quad): { id: string; w: number; h: number } {
    const r = aspect(q, src.w, src.h);
    const wide = r > 1;
    const shape = Math.max(r, 1 / r);
    let nearest = '', off = ratioSlack;
    for (const p of papers) {
        // A4 stands for all that have its shape.
        if (p.id === 'a3' || p.id === 'a5' || p.id === 'a6') continue;
        const d = Math.abs(Math.log(shape / (p.h / p.w)));
        if (d < off) {
            nearest = p.id;
            off = d;
        }
    }
    if (nearest !== '' && nearest !== 'a4') {
        const [w, h] = fit(paperOf(nearest)!, wide);
        return { id: nearest, w, h };
    }

    // As large as it can be on A4, to measure the letters.
    const a4 = paperOf('a4')!;
    const long = Math.min(a4.h, a4.w * shape);
    const size = (long: number): [number, number] => wide ? [long, long / shape] : [long / shape, long];
    let [w, h] = size(long);
    const letters = letterHeight(src, q, w, h);
    if (nearest === '') { // a receipt, a card, a cut sheet
        if (letters > 0) [w, h] = size(Math.min(Math.max(long * textHeight / letters, 2), 17));
        return { id: '', w, h };
    }
    let id = 'a4';
    if (letters === 0) id = 'a4';
    else if (letters < textSmall) id = 'a3';
    else if (letters > textHuge) id = 'a6';
    else if (letters > textLarge) id = 'a5';
    [w, h] = fit(paperOf(id)!, wide);
    return { id, w, h };
}

// letterHeight is how high most letters on a sheet are, in millimetres, if the
// sheet is of a size in inches. It is 0 when there is too little text to tell.
function letterHeight(src: Bitmap, q: Quad, w: number, h: number): number {
    const dpi = 200;
    const b = render(src, { quad: q, w, h, paper: '', dpi, mode: 'bw', clean: true, edge: false });
    const bw = b.w, bh = b.h, pix = b.pix;
    const heights: number[] = [];
    const stack = new Int32Array(pix.length);
    for (let i = 0; i < pix.length; i++) {
        if (pix[i] !== 0) continue;
        // What is black here and hangs together: a letter, if it has the
        // size and the shape of one.
        let x0 = bw, y0 = bh, x1 = 0, y1 = 0, n = 0;
        pix[i] = 255;
        let top = 0;
        stack[top++] = i;
        while (top > 0) {
            const p = stack[--top];
            const x = p % bw, y = (p / bw) | 0;
            if (x < x0) x0 = x;
            if (y < y0) y0 = y;
            if (x > x1) x1 = x;
            if (y > y1) y1 = y;
            n++;
            const syEnd = Math.min(y + 1, bh - 1), sxEnd = Math.min(x + 1, bw - 1);
            for (let sy = Math.max(y - 1, 0); sy <= syEnd; sy++) {
                for (let sx = Math.max(x - 1, 0); sx <= sxEnd; sx++) {
                    const s = sy * bw + sx;
                    if (pix[s] === 0) {
                        pix[s] = 255;
                        stack[top++] = s;
                    }
                }
            }
        }
        const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
        if (ch >= 6 && ch <= 60 && cw * 5 >= ch && cw <= 2 * ch && n * 6 >= cw * ch) heights.push(ch);
    }
    if (heights.length < 60) return 0;
    heights.sort((a, b) => a - b);
    return heights[heights.length >> 1] * 25.4 / dpi;
}
