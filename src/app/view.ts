// The largest part of the window: the page that is shown, as large as fits,
// the picture that it comes from with the corners of the paper, or what the
// camera sees.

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
        this.root.addEventListener('pointermove', (e) => {
            if (this.dragging) this.move(e);
            else this.cursor(e);
        });
        this.root.addEventListener('pointerup', (e) => {
            if (!this.dragging) return;
            this.move(e);
            this.up();
        });
        this.root.addEventListener('pointercancel', () => this.drop());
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
        const margin = 16;
        const [w, h] = fitIn(this.full.w, this.full.h, this.root.clientWidth - 2 * margin, this.root.clientHeight - 2 * margin);
        this.rect = { x: (this.root.clientWidth - w) / 2, y: (this.root.clientHeight - h) / 2, w, h };
        const s = this.canvas.style;
        s.left = this.rect.x + 'px';
        s.top = this.rect.y + 'px';
        s.width = w + 'px';
        s.height = h + 'px';
        const what = `${p.id}:${corners}`;
        const key = `${what}:${Math.round(w * devicePixelRatio)}x${Math.round(h * devicePixelRatio)}`;
        if (!this.shown.startsWith(what + ':')) this.canvas.hidden = true; // another picture: not this one in its shape
        if (key !== this.wanted) {
            this.wanted = key;
            const size = `${this.full.w}x${this.full.h}`;
            this.host.picture(p.id, Math.round(w * devicePixelRatio), Math.round(h * devicePixelRatio), corners).then((pic) => {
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

    private at(e: PointerEvent): { x: number; y: number } {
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
        }
        this.root.style.cursor = cursor;
    }

    private down(e: PointerEvent): void {
        if (!this.usable() || this.dragging || (e.pointerType === 'mouse' && e.button !== 0)) return;
        const { x, y } = this.at(e);
        switch (this.host.tool()) {
            case 'crop':
                if (!this.inside(x, y)) return;
                this.boxing = true;
                this.boxFrom = this.boxTo = this.onPage(x, y);
                break;
            case 'corners': {
                // A finger is wider than a mouse, and hides what is under it:
                // the corner stays as far from it as it was.
                this.held = this.corner(x, y, e.pointerType === 'mouse' ? 18 : 32);
                if (this.held < 0) return;
                const p = this.corners()[this.held];
                this.grip = { x: p.x - x, y: p.y - y };
                break;
            }
            default:
                return;
        }
        this.root.setPointerCapture(e.pointerId);
        e.preventDefault();
        this.draw();
        this.host.changed();
    }

    private move(e: PointerEvent): void {
        const { x, y } = this.at(e);
        if (this.boxing) {
            this.boxTo = this.onPage(x, y);
        } else {
            const [u, v] = this.on(x + this.grip.x, y + this.grip.y);
            const q = this.quad.slice();
            q[this.held * 2] = u * this.full.w;
            q[this.held * 2 + 1] = v * this.full.h;
            if (validQuad(q)) this.quad = q; // it stays a sheet
        }
        this.draw();
    }

    private up(): void {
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
