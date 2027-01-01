// The small pages: at the left of the page that is shown, or below it on a
// phone. A click shows a page. A page that is held can be dragged to another
// place: a mouse drags it at once, a finger holds it for a moment first,
// because a finger that moves at once scrolls the pages.

import type { DocState, PageInfo, Picture } from '../protocol.js';

// Host is what the strip asks of the app.
export interface Host {
    picture(id: number, w: number, h: number): Promise<Picture>;
    pick(index: number): void;          // show a page
    move(id: number, to: number): void; // put a page at another place: the app shows the document after it
    locked(): boolean;                  // pages are still to come: they stay where they are
}

const holdTime = 400;   // ms that a finger holds a page before it comes loose
const slip = 8;         // pixels that a finger may move meanwhile, and a mouse before it drags
const edge = 40;        // pixels from an end of the strip where a page that is dragged scrolls it
const settleTime = 140; // ms in which a page that was let go moves to its place, see app.css

// Slot is where a page is along the strip, and how long it is there.
interface Slot {
    at: number;
    size: number;
}

// Press is a mouse or a finger that is down on a page, and does not drag it
// yet.
interface Press {
    pointer: number;
    el: HTMLButtonElement;
    x: number; // where it went down, in the window
    y: number;
    timer: number; // of a finger that holds
}

// Drag is a page that is dragged.
interface Drag {
    pointer: number;
    el: HTMLButtonElement;
    from: number;  // the place that it comes from
    to: number;    // and the one that it is over now
    row: boolean;  // the pages are next to each other, not below each other
    slots: Slot[]; // where the pages were when it came loose
    gap: number;   // and how far they are apart
    grip: number;  // where it is held, along the strip
    at: number;    // where the mouse or the finger is now, along the window
    frame: number; // of the scrolling
}

export class Strip {
    private root = document.querySelector<HTMLElement>('#strip')!;
    private thumbs = new Map<number, HTMLButtonElement>(); // the small pages, by the id of their page
    private ids: number[] = [];         // the pages, in their order
    private press: Press | null = null;
    private drag: Drag | null = null;
    private placed = false;             // a page was let go, and the document was not shown since
    private settle = 0;                 // the timer of a page that moves to its place
    private swallow = false;            // the click that ends a drag is not a click

    constructor(private host: Host) {
        const r = this.root;
        r.addEventListener('pointerdown', (e) => this.down(e));
        r.addEventListener('pointermove', (e) => this.move(e));
        r.addEventListener('pointerup', (e) => this.up(e));
        r.addEventListener('pointercancel', (e) => {
            if (this.press?.pointer === e.pointerId) this.release();
            if (this.drag?.pointer === e.pointerId) this.cancel();
        });
        // A finger that drags a page does not scroll the strip as well.
        r.addEventListener('touchmove', (e) => {
            if (this.drag !== null && e.cancelable) e.preventDefault();
        }, { passive: false });
        // A finger that holds is not a click of the right button.
        r.addEventListener('contextmenu', (e) => e.preventDefault());
        r.addEventListener('click', (e) => {
            if (!this.swallow) return;
            this.swallow = false;
            e.stopPropagation();
            e.preventDefault();
        }, true);
    }

    // show shows the pages of the document. A page does not change, so its
    // small picture is made once.
    show(doc: DocState): void {
        this.reset(); // the pages are where the document has them
        this.root.hidden = doc.pages.length === 0;
        for (const id of [...this.thumbs.keys()]) {
            if (!doc.pages.some((p) => p.id === id)) this.thumbs.delete(id);
        }
        this.ids = doc.pages.map((p) => p.id);
        const buttons = doc.pages.map((p, i) => {
            let button = this.thumbs.get(p.id);
            if (!button) {
                button = this.make(p);
                this.thumbs.set(p.id, button);
            }
            button.classList.toggle('on', i === doc.current);
            button.setAttribute('aria-label', `Page ${i + 1}`);
            button.setAttribute('aria-current', String(i === doc.current));
            button.lastElementChild!.textContent = String(i + 1);
            return button;
        });
        // Only what is not at its place is put there: a page that stays is
        // not touched.
        buttons.forEach((b, i) => {
            if (this.root.children[i] !== b) this.root.insertBefore(b, this.root.children[i] ?? null);
        });
        while (this.root.children.length > buttons.length) this.root.lastElementChild!.remove();
        // The page that is shown, or the one that was just added, is in sight.
        buttons[doc.current]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }

    // make makes the small page of a page.
    private make(p: PageInfo): HTMLButtonElement {
        const ratio = Math.min(devicePixelRatio, 2);
        const canvas = document.createElement('canvas');
        // The shape of the page, until its picture is there.
        canvas.width = p.w;
        canvas.height = p.h;
        canvas.style.aspectRatio = `${p.w} / ${p.h}`;
        canvas.style.width = p.w >= p.h ? '96px' : `${Math.round(128 * p.w / p.h)}px`;
        this.host.picture(p.id, Math.round(96 * ratio), Math.round(128 * ratio)).then((pic) => {
            canvas.width = pic.w;
            canvas.height = pic.h;
            canvas.style.width = '';
            canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(pic.data), pic.w, pic.h), 0, 0);
        }, () => { /* the page went away while it was on its way */ });
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'thumb';
        button.dataset.id = String(p.id);
        button.append(canvas, document.createElement('span'));
        button.addEventListener('click', (e) => {
            // After a click the keys are for the window again, not for the
            // button.
            if (e.detail > 0) button.blur();
            this.host.pick(this.ids.indexOf(p.id));
        });
        return button;
    }

    // ---- dragging a page to another place ----

    get dragging(): boolean {
        return this.drag !== null;
    }

    // cancel gives up the page that is dragged: it goes back.
    cancel(): void {
        if (this.drag === null) return;
        this.swallow = true; // a mouse that lets go after this does not click
        this.reset();
    }

    // reset forgets what was dragged: the pages are where they are in the
    // strip.
    private reset(): void {
        this.release();
        clearTimeout(this.settle);
        this.placed = false;
        if (this.drag !== null) {
            cancelAnimationFrame(this.drag.frame);
            if (this.root.hasPointerCapture(this.drag.pointer)) this.root.releasePointerCapture(this.drag.pointer);
            this.drag = null;
        }
        this.root.classList.remove('sorting');
        for (const el of this.root.children) {
            el.classList.remove('held', 'dropped');
            (el as HTMLElement).style.transform = '';
        }
    }

    // release forgets a mouse or a finger that did not drag.
    private release(): void {
        if (this.press === null) return;
        clearTimeout(this.press.timer);
        this.press = null;
    }

    private down(e: PointerEvent): void {
        this.swallow = false;
        if (this.press !== null || this.drag !== null || this.placed || !e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
        const el = (e.target as Element).closest<HTMLButtonElement>('.thumb');
        if (el === null || this.ids.length < 2 || this.host.locked()) return;
        const holds = e.pointerType !== 'mouse';
        this.press = { pointer: e.pointerId, el, x: e.clientX, y: e.clientY, timer: holds ? setTimeout(() => this.lift(), holdTime) : 0 };
    }

    private move(e: PointerEvent): void {
        const p = this.press;
        if (p !== null && p.pointer === e.pointerId && Math.hypot(e.clientX - p.x, e.clientY - p.y) > slip) {
            // A finger that moves before the page came loose scrolls the
            // pages, a mouse drags the page.
            if (p.timer !== 0) this.release();
            else this.lift();
        }
        const d = this.drag;
        if (d !== null && d.pointer === e.pointerId) {
            d.at = d.row ? e.clientX : e.clientY;
            this.place();
        }
    }

    private up(e: PointerEvent): void {
        if (this.press?.pointer === e.pointerId) this.release(); // a click follows
        if (this.drag?.pointer === e.pointerId) {
            this.swallow = true;
            this.drop();
        }
    }

    // lift takes the page that is pressed loose from the others.
    private lift(): void {
        const p = this.press;
        if (p === null) return;
        this.release();
        const items = [...this.root.children] as HTMLButtonElement[];
        const from = items.indexOf(p.el);
        if (from < 0 || items.length < 2 || this.host.locked()) return;
        const row = getComputedStyle(this.root).flexDirection.startsWith('row');
        const scrolled = row ? this.root.scrollLeft : this.root.scrollTop;
        const slots = items.map((el) => {
            const r = el.getBoundingClientRect();
            return row ? { at: r.left + scrolled, size: r.width } : { at: r.top + scrolled, size: r.height };
        });
        const at = row ? p.x : p.y;
        this.drag = { pointer: p.pointer, el: p.el, from, to: from, row, slots, gap: slots[1].at - slots[0].at - slots[0].size, grip: at + scrolled, at, frame: 0 };
        this.root.classList.add('sorting');
        p.el.classList.add('held');
        try {
            // What the mouse does outside the strip is told here as well.
            this.root.setPointerCapture(p.pointer);
        } catch {
            // it went up meanwhile
        }
        if (p.timer !== 0) navigator.vibrate?.(15);
        this.place();
        this.drag.frame = requestAnimationFrame(this.scroll);
    }

    // place puts the page that is dragged where the mouse or the finger is,
    // and has the others make room for it.
    private place(): void {
        const d = this.drag!;
        const scrolled = d.row ? this.root.scrollLeft : this.root.scrollTop;
        const own = d.slots[d.from], first = d.slots[0], last = d.slots[d.slots.length - 1];
        // It stays among the pages.
        const by = Math.min(Math.max(d.at + scrolled - d.grip, first.at - own.at), last.at + last.size - own.at - own.size);
        // It takes the place of a page once it is over half of it.
        const middle = (s: Slot) => s.at + s.size / 2;
        d.to = d.from;
        for (let i = d.from + 1; i < d.slots.length && own.at + own.size + by > middle(d.slots[i]); i++) d.to = i;
        for (let i = d.from - 1; i >= 0 && own.at + by < middle(d.slots[i]); i--) d.to = i;
        const along = d.row ? 'translateX' : 'translateY';
        const step = own.size + d.gap;
        [...this.root.children].forEach((el, i) => {
            let transform = '';
            if (i === d.from) transform = `${along}(${by}px) scale(1.06)`;
            else if (i > d.from && i <= d.to) transform = `${along}(${-step}px)`;
            else if (i < d.from && i >= d.to) transform = `${along}(${step}px)`;
            (el as HTMLElement).style.transform = transform;
        });
    }

    // scroll scrolls the strip while the page is dragged near an end of it.
    private scroll = (): void => {
        const d = this.drag;
        if (d === null) return;
        const r = this.root.getBoundingClientRect();
        const low = (d.row ? r.left : r.top) + edge, high = (d.row ? r.right : r.bottom) - edge;
        const by = d.at < low ? -Math.min(Math.ceil((low - d.at) / 3), 14) : d.at > high ? Math.min(Math.ceil((d.at - high) / 3), 14) : 0;
        if (by !== 0) {
            const before = d.row ? this.root.scrollLeft : this.root.scrollTop;
            if (d.row) this.root.scrollLeft += by;
            else this.root.scrollTop += by;
            if ((d.row ? this.root.scrollLeft : this.root.scrollTop) !== before) this.place();
        }
        d.frame = requestAnimationFrame(this.scroll);
    };

    // drop lets the page go: it moves to the place that it is over, and then
    // the app is told. The pages stay as they are drawn now until the document
    // is shown again, so that they do not jump back for a moment.
    private drop(): void {
        const d = this.drag!;
        cancelAnimationFrame(d.frame);
        if (this.root.hasPointerCapture(d.pointer)) this.root.releasePointerCapture(d.pointer);
        this.drag = null;
        this.placed = true;
        const own = d.slots[d.from], target = d.slots[d.to];
        const by = d.to > d.from ? target.at + target.size - own.at - own.size : target.at - own.at;
        d.el.classList.replace('held', 'dropped');
        d.el.style.transform = `${d.row ? 'translateX' : 'translateY'}(${by}px)`;
        this.settle = setTimeout(() => {
            if (d.to === d.from) this.reset();
            else this.host.move(this.ids[d.from], d.to);
        }, settleTime);
    }
}
