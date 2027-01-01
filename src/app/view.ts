// The largest part of the window: the page that is shown, as large as fits,
// the picture that it comes from with the corners of the paper, or what the
// camera sees. Two fingers, or Ctrl and the wheel of the mouse, make the page
// larger, to see how well it was scanned.

import type { PageInfo, Picture, SightInfo } from '../protocol.js';

export type Tool = 'none' | 'crop' | 'corners';

// Host is what the view asks of the app.
export interface Host {
    page(): PageInfo | null; // the page that is shown, null when there is none or the camera is on
    tool(): Tool;
    live(): boolean;         // the camera is on
    locked(): boolean;       // pages are still to come: the mouse does nothing
    picture(id: number, w: number, h: number, source: boolean): Promise<Picture>;
    crop(x0: number, y0: number, x1: number, y1: number): void;
    changed(): void;         // what is told below the page may be another text now
}

interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
}

const margin = 16;      // around a picture that is as large as fits
const maxCanvas = 12e6; // pixels of the picture that is shown: more is too much for a phone

// fitIn is the largest size of a shape that fits in a room.
function fitIn(w: number, h: number, roomW: number, roomH: number): [number, number] {
    roomW = Math.max(roomW, 1);
    roomH = Math.max(roomH, 1);
    if (w * roomH > h * roomW) return [roomW, Math.max(h * roomW / w, 1)];
    return [Math.max(w * roomH / h, 1), roomH];
}

// validQuad tells whether corners make a sheet: see valid in src/scan.
function validQuad(q: number[]): boolean {
    for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4, k = (i + 2) % 4;
        const ax = q[j * 2] - q[i * 2], ay = q[j * 2 + 1] - q[i * 2 + 1];
        const bx = q[k * 2] - q[j * 2], by = q[k * 2 + 1] - q[j * 2 + 1];
        const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
        if (la < 8 || lb < 8 || ax * by - ay * bx < 0.2 * la * lb) return false;
    }
    return true;
}

export class View {
    private root = document.querySelector<HTMLElement>('#view')!;
    readonly video = document.querySelector<HTMLVideoElement>('#video')!;
    private canvas = document.querySelector<HTMLCanvasElement>('#page')!;
    private overlay = document.querySelector<HTMLCanvasElement>('#overlay')!;
    private hintText = document.querySelector<HTMLElement>('#hint')!;
    private bannerBox = document.querySelector<HTMLElement>('#banner')!;
    private actionBox = document.querySelector<HTMLElement>('#actions')!;

    private shown = '';  // the page that is on the canvas, and in which size
    private wanted = ''; // and the one that was asked for
    private full = { w: 1, h: 1 }; // the size of what is shown, in its own pixels
    private rect: Rect = { x: 0, y: 0, w: 0, h: 0 }; // where it is in the view
    private fit: Rect = { x: 0, y: 0, w: 0, h: 0 };  // and where when it is as large as fits

    private zoom = 1;             // how many times larger than that it is shown
    private pan = { x: 0, y: 0 }; // and how far from the middle of the view
    private zoomOf = '';          // the picture that this is about
    private fingers = new Map<number, { x: number; y: number }>(); // what is down on the view, and where
    private spread = 0;           // how far two fingers are apart, 0 when there are no two
    private middle = { x: 0, y: 0 }; // and the place between them
    private moving = false;       // one finger, or the mouse, moves the picture
    private moved = 0;            // and how far it went
    private tap = { at: 0, x: 0, y: 0 }; // the tap before this one
    private settle = 0;           // the timer of sharpen

    private boxing = false; // a box is being drawn
    private boxFrom = { x: 0, y: 0 }; // in pixels of the page
    private boxTo = { x: 0, y: 0 };

    quad: number[] = [];    // the corners, on the picture that the page comes from
    private quadOf = 0;     // and the page that they are of
    private held = -1;      // the corner that is moved, -1 for none
    private grip = { x: 0, y: 0 }; // from where it is held to where it is

    private sight: SightInfo | null = null;

    constructor(private host: Host) {
        new ResizeObserver(() => this.refresh()).observe(this.root);
        this.video.addEventListener('resize', () => this.draw());
        this.root.addEventListener('pointerdown', (e) => this.down(e));
        this.root.addEventListener('pointermove', (e) => this.move(e));
        this.root.addEventListener('pointerup', (e) => this.up(e));
        this.root.addEventListener('pointercancel', (e) => {
            this.fingers.delete(e.pointerId);
            this.spread = 0;
            this.moving = false;
            this.drop();
            this.sharpen();
        });
        this.root.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
        this.root.addEventListener('contextmenu', (e) => e.preventDefault());
        matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => this.draw());
    }

    // refresh shows the document, the corners or the camera as they are now.
    refresh(): void {
        const p = this.host.page();
        const corners = this.host.tool() === 'corners';
        this.video.hidden = !this.host.live();
        if (!this.host.live()) this.sight = null;
        if (p === null) {
            this.canvas.hidden = true;
            this.shown = this.wanted = '';
            this.quadOf = 0;
            this.drop();
            this.draw();
            return;
        }
        if (corners && this.quadOf !== p.id) {
            this.quad = p.quad.slice();
            this.quadOf = p.id;
        }
        if (!corners) this.quadOf = 0;
        this.full = corners ? { w: p.srcW, h: p.srcH } : { w: p.w, h: p.h };
        const what = `${p.id}:${corners}`;
        if (what !== this.zoomOf) { // another picture: as large as fits again
            this.zoomOf = what;
            this.zoom = 1;
            this.pan = { x: 0, y: 0 };
        }
        const [w, h] = fitIn(this.full.w, this.full.h, this.root.clientWidth - 2 * margin, this.root.clientHeight - 2 * margin);
        this.fit = { x: (this.root.clientWidth - w) / 2, y: (this.root.clientHeight - h) / 2, w, h };
        this.place();
        // The picture is asked for in the pixels of the screen that it covers,
        // but not in more than it has, or than can be held.
        let pw = Math.round(this.rect.w * devicePixelRatio), ph = Math.round(this.rect.h * devicePixelRatio);
        const most = Math.min(this.full.w / pw, this.full.h / ph, Math.sqrt(maxCanvas / (pw * ph)));
        if (most < 1) {
            pw = Math.max(Math.round(pw * most), 1);
            ph = Math.max(Math.round(ph * most), 1);
        }
        const key = `${what}:${pw}x${ph}`;
        if (!this.shown.startsWith(what + ':')) this.canvas.hidden = true; // another picture: not this one in its shape
        if (key !== this.wanted) {
            this.wanted = key;
            const size = `${this.full.w}x${this.full.h}`;
            this.host.picture(p.id, pw, ph, corners).then((pic) => {
                if (this.wanted !== key) return; // something else is shown by now
                this.canvas.width = pic.w;
                this.canvas.height = pic.h;
                this.canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(pic.data), pic.w, pic.h), 0, 0);
                this.canvas.hidden = false;
                this.canvas.dataset.size = size; // of what it shows, not of the canvas
                this.canvas.dataset.id = String(p.id);
                this.shown = key;
                this.draw(); // the corners are on it
            }, () => { /* the page went away while it was on its way */ });
        }
        this.draw();
    }

    // place puts the picture where it belongs: as large as fits, or larger
    // than that and moved. It never leaves the view: a side of it that is
    // longer than the view reaches both ends of it.
    private place(): void {
        const roomW = this.root.clientWidth, roomH = this.root.clientHeight;
        this.zoom = Math.min(Math.max(this.zoom, 1), this.largest());
        const w = this.fit.w * this.zoom, h = this.fit.h * this.zoom;
        const free = { x: w > roomW - 2 * margin ? (w - roomW) / 2 + margin : 0, y: h > roomH - 2 * margin ? (h - roomH) / 2 + margin : 0 };
        this.pan.x = Math.min(Math.max(this.pan.x, -free.x), free.x);
        this.pan.y = Math.min(Math.max(this.pan.y, -free.y), free.y);
        this.rect = { x: (roomW - w) / 2 + this.pan.x, y: (roomH - h) / 2 + this.pan.y, w, h };
        const s = this.canvas.style;
        s.left = this.rect.x + 'px';
        s.top = this.rect.y + 'px';
        s.width = w + 'px';
        s.height = h + 'px';
        this.canvas.dataset.zoom = String(Math.round(this.zoom * 100) / 100);
    }

    // largest is how many times larger than what fits the picture can be
    // shown: until each of its pixels is two wide.
    private largest(): number {
        return Math.max(4, 2 * this.full.w / Math.max(this.fit.w, 1));
    }

    // zoomAt makes the picture so many times larger than what fits, and keeps
    // what is at a place in the view at that place.
    private zoomAt(x: number, y: number, zoom: number): void {
        const u = (x - this.rect.x) / this.rect.w, v = (y - this.rect.y) / this.rect.h;
        this.zoom = Math.min(Math.max(zoom, 1), this.largest());
        const w = this.fit.w * this.zoom, h = this.fit.h * this.zoom;
        this.pan = { x: x - u * w - (this.root.clientWidth - w) / 2, y: y - v * h - (this.root.clientHeight - h) / 2 };
        this.place();
        this.draw();
    }

    // sharpen asks for the picture in the size that it has now, once the
    // fingers are done with it: until then the one that is there is stretched.
    private sharpen(): void {
        clearTimeout(this.settle);
        this.settle = setTimeout(() => this.refresh(), 120);
    }

    // see shows where the paper is in what the camera sees.
    see(s: SightInfo | null): void {
        this.sight = s;
        this.draw();
    }

    // hint tells what to do when there are no pages.
    hint(text: string): void {
        this.hintText.textContent = text;
        this.hintText.hidden = text === '';
    }

    // banner shows a text at the bottom, with how far something is.
    banner(text: string, progress = 0): void {
        this.bannerBox.hidden = text === '';
        this.bannerBox.querySelector('span')!.textContent = text;
        this.bannerBox.querySelector('i')!.style.width = progress > 0 && progress < 1 ? `calc(${progress} * (100% - 16px))` : '0';
    }

    // actions shows the buttons for what is being done, at the top right.
    actions(buttons: { label: string; primary?: boolean; run: () => void }[]): void {
        this.actionBox.hidden = buttons.length === 0;
        this.actionBox.replaceChildren(...buttons.map((b) => {
            const button = document.createElement('button');
            button.textContent = b.label;
            button.classList.toggle('primary', !!b.primary);
            button.addEventListener('click', b.run);
            button.addEventListener('pointerdown', (e) => e.stopPropagation());
            return button;
        }));
    }

    get dragging(): boolean {
        return this.boxing || this.held >= 0;
    }

    get drawingBox(): boolean {
        return this.boxing;
    }

    // drop gives up what is being done with the mouse.
    drop(): void {
        if (!this.dragging) return;
        this.boxing = false;
        this.held = -1;
        this.draw();
        this.host.changed();
    }

    // ---- the mouse, or a finger ----

    private at(e: MouseEvent): { x: number; y: number } {
        const r = this.root.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top };
    }

    // on is the place on the picture of a place in the view, from 0 to 1 and
    // not outside it.
    private on(x: number, y: number): [number, number] {
        const r = this.rect;
        return [Math.min(Math.max((x - r.x) / r.w, 0), 1), Math.min(Math.max((y - r.y) / r.h, 0), 1)];
    }

    // onPage is the pixel of the page that is nearest to a place in the view.
    private onPage(x: number, y: number): { x: number; y: number } {
        const [u, v] = this.on(x, y);
        return { x: Math.floor(u * this.full.w + 0.5), y: Math.floor(v * this.full.h + 0.5) };
    }

    private inside(x: number, y: number): boolean {
        const r = this.rect;
        return x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h;
    }

    // corners are the corners of the paper in the view.
    private corners(): { x: number; y: number }[] {
        const r = this.rect;
        return [0, 1, 2, 3].map((i) => ({ x: r.x + this.quad[i * 2] * r.w / this.full.w, y: r.y + this.quad[i * 2 + 1] * r.h / this.full.h }));
    }

    // corner is the corner that is under the mouse or the finger, -1 for
    // none.
    private corner(x: number, y: number, near: number): number {
        let best = -1;
        near *= near;
        this.corners().forEach((p, i) => {
            const d = (p.x - x) * (p.x - x) + (p.y - y) * (p.y - y);
            if (d <= near) {
                best = i;
                near = d;
            }
        });
        return best;
    }

    private usable(): boolean {
        return !this.canvas.hidden && this.host.page() !== null && !this.host.locked();
    }

    private cursor(e: PointerEvent): void {
        const { x, y } = this.at(e);
        let cursor = '';
        if (this.usable()) {
            if (this.host.tool() === 'crop' && this.inside(x, y)) cursor = 'crosshair';
            if (this.host.tool() === 'corners' && this.corner(x, y, 18) >= 0) cursor = 'grab';
            if (this.host.tool() === 'none' && this.zoom > 1) cursor = 'grab';
        }
        this.root.style.cursor = cursor;
    }

    private down(e: PointerEvent): void {
        if (!this.usable() || (e.pointerType === 'mouse' && e.button !== 0)) return;
        const { x, y } = this.at(e);
        this.fingers.set(e.pointerId, { x, y });
        this.root.setPointerCapture(e.pointerId);
        e.preventDefault();
        if (this.fingers.size > 1) {
            // Two fingers stretch and move the picture, whatever the first
            // one was doing. More fingers than two do nothing.
            if (this.fingers.size === 2) {
                this.drop();
                this.moving = false;
                this.pinch();
            }
            return;
        }
        switch (this.host.tool()) {
            case 'crop':
                if (!this.inside(x, y)) break;
                this.boxing = true;
                this.boxFrom = this.boxTo = this.onPage(x, y);
                break;
            case 'corners': {
                // A finger is wider than a mouse, and hides what is under it:
                // the corner stays as far from it as it was.
                this.held = this.corner(x, y, e.pointerType === 'mouse' ? 18 : 32);
                if (this.held < 0) break;
                const p = this.corners()[this.held];
                this.grip = { x: p.x - x, y: p.y - y };
                break;
            }
        }
        if (this.dragging) {
            this.draw();
            this.host.changed();
            return;
        }
        // Where there is nothing to drag the picture itself is moved, which
        // shows when it is larger than the view.
        this.moving = true;
        this.moved = 0;
    }

    // pinch begins with two fingers where they are now.
    private pinch(): void {
        const [a, b] = [...this.fingers.values()];
        this.spread = Math.max(Math.hypot(a.x - b.x, a.y - b.y), 1);
        this.middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    }

    private move(e: PointerEvent): void {
        const { x, y } = this.at(e);
        const was = this.fingers.get(e.pointerId);
        if (was === undefined) { // nothing is held: the mouse only passes
            this.cursor(e);
            return;
        }
        this.fingers.set(e.pointerId, { x, y });
        if (this.spread > 0) {
            // Larger or smaller by how far the fingers went apart, about the
            // place between them, and along with that place.
            const from = this.spread, at = this.middle;
            this.pinch();
            this.zoomAt(at.x, at.y, this.zoom * this.spread / from);
            this.pan.x += this.middle.x - at.x;
            this.pan.y += this.middle.y - at.y;
            this.place();
        } else if (this.boxing) {
            this.boxTo = this.onPage(x, y);
        } else if (this.held >= 0) {
            const [u, v] = this.on(x + this.grip.x, y + this.grip.y);
            const q = this.quad.slice();
            q[this.held * 2] = u * this.full.w;
            q[this.held * 2 + 1] = v * this.full.h;
            if (validQuad(q)) this.quad = q; // it stays a sheet
        } else if (this.moving) {
            this.moved += Math.hypot(x - was.x, y - was.y);
            this.pan.x += x - was.x;
            this.pan.y += y - was.y;
            this.place();
        }
        this.draw();
    }

    private up(e: PointerEvent): void {
        if (!this.fingers.has(e.pointerId)) return;
        this.move(e);
        this.fingers.delete(e.pointerId);
        if (this.spread > 0) {
            // With one finger left the picture is moved on by it.
            if (this.fingers.size >= 2) {
                this.pinch();
                return;
            }
            this.spread = 0;
            this.moving = this.fingers.size === 1;
            this.moved = Infinity; // this was not a tap
            this.sharpen();
        } else if (this.dragging) {
            this.finish();
        } else if (this.moving) {
            this.moving = false;
            if (this.moved < 8) this.tapped(this.at(e));
            this.sharpen();
        }
    }

    // tapped is told of a tap, or a click. Two of them at one place make the
    // page so large that its pixels are those of the screen, or as large as
    // fits again.
    private tapped(p: { x: number; y: number }): void {
        const now = performance.now();
        const twice = now - this.tap.at < 400 && Math.hypot(p.x - this.tap.x, p.y - this.tap.y) < 30;
        this.tap = twice ? { at: 0, x: 0, y: 0 } : { at: now, x: p.x, y: p.y };
        if (!twice || this.host.tool() !== 'none') return;
        if (this.zoom > 1.01) {
            this.zoom = 1;
            this.place();
            this.draw();
        } else {
            this.zoomAt(p.x, p.y, Math.max(2, this.full.w / Math.max(this.fit.w, 1)));
        }
    }

    // wheel is the wheel of the mouse: with Ctrl it makes the picture larger
    // or smaller, as two fingers on a touchpad do, and else it moves a picture
    // that is larger than the view.
    private wheel(e: WheelEvent): void {
        if (!this.usable()) return;
        const { x, y } = this.at(e);
        const lines = e.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? 1 : 16;
        if (e.ctrlKey || e.metaKey) {
            // A step of a wheel is a hundred, a touchpad tells of less at a time.
            this.zoomAt(x, y, this.zoom * Math.exp(-Math.min(Math.max(e.deltaY * lines, -30), 30) * 0.01));
        } else if (this.zoom > 1) {
            this.pan.x -= e.deltaX * lines;
            this.pan.y -= e.deltaY * lines;
            this.place();
            this.draw();
        } else {
            return;
        }
        e.preventDefault();
        this.sharpen();
    }

    // finish ends the drawing of a box, or the moving of a corner.
    private finish(): void {
        const boxing = this.boxing;
        const x0 = Math.min(this.boxFrom.x, this.boxTo.x), x1 = Math.max(this.boxFrom.x, this.boxTo.x);
        const y0 = Math.min(this.boxFrom.y, this.boxTo.y), y1 = Math.max(this.boxFrom.y, this.boxTo.y);
        const least = Math.max(this.full.w / this.rect.w, 1) * 4;
        this.drop();
        // A box that is no more than a click is a slip of the hand.
        if (boxing && x1 - x0 >= least && y1 - y0 >= least) this.host.crop(x0, y0, x1, y1);
    }

    // ---- what is drawn over the page or the camera ----

    private draw(): void {
        const w = this.root.clientWidth, h = this.root.clientHeight;
        const ratio = devicePixelRatio;
        if (this.overlay.width !== Math.round(w * ratio) || this.overlay.height !== Math.round(h * ratio)) {
            this.overlay.width = Math.round(w * ratio);
            this.overlay.height = Math.round(h * ratio);
        }
        const ctx = this.overlay.getContext('2d')!;
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        ctx.clearRect(0, 0, w, h);
        const colour = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
        const outline = (pts: { x: number; y: number }[], width: number, stroke: string) => {
            ctx.beginPath();
            pts.forEach((p, i) => i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y));
            ctx.closePath();
            ctx.lineWidth = width;
            ctx.lineJoin = 'round';
            ctx.strokeStyle = stroke;
            ctx.stroke();
        };
        if (this.host.live()) {
            // The paper that the camera sees: the video is as large as fits.
            const s = this.sight;
            if (s === null || !s.found) return;
            const [vw, vh] = fitIn(s.w, s.h, w, h);
            const x = (w - vw) / 2, y = (h - vh) / 2;
            const pts = [0, 1, 2, 3].map((i) => ({ x: x + s.quad[i * 2] / s.w * vw, y: y + s.quad[i * 2 + 1] / s.h * vh }));
            outline(pts, 4, colour(s.progress > 0 || s.taken ? '--taken' : '--found'));
            return;
        }
        if (this.canvas.hidden || this.host.page() === null) return;
        const r = this.rect;
        if (this.boxing) {
            const x0 = Math.min(this.boxFrom.x, this.boxTo.x) * r.w / this.full.w, x1 = Math.max(this.boxFrom.x, this.boxTo.x) * r.w / this.full.w;
            const y0 = Math.min(this.boxFrom.y, this.boxTo.y) * r.h / this.full.h, y1 = Math.max(this.boxFrom.y, this.boxTo.y) * r.h / this.full.h;
            if (x1 > x0 && y1 > y0) {
                // What is cut off is paler.
                ctx.fillStyle = 'rgba(255, 255, 255, 0.4)';
                ctx.fillRect(r.x, r.y, r.w, r.h);
                ctx.clearRect(r.x + x0, r.y + y0, x1 - x0, y1 - y0);
                ctx.lineWidth = 1;
                ctx.strokeStyle = colour('--box');
                ctx.strokeRect(r.x + x0 + 0.5, r.y + y0 + 0.5, x1 - x0 - 1, y1 - y0 - 1);
            }
        }
        if (this.host.tool() === 'corners' && this.quadOf !== 0) {
            const pts = this.corners();
            outline(pts, 2, colour('--box'));
            for (const p of pts) {
                ctx.beginPath();
                ctx.arc(p.x, p.y, 7, 0, 2 * Math.PI);
                ctx.fillStyle = '#fff';
                ctx.fill();
                ctx.lineWidth = 2;
                ctx.strokeStyle = colour('--box');
                ctx.stroke();
            }
        }
    }
}
