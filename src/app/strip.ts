// The small pages: at the left of the page that is shown, or below it on a
// phone. A click shows a page.

import type { DocState, Picture } from '../protocol.js';

export class Strip {
    private root = document.querySelector<HTMLElement>('#strip')!;
    private made = new Map<number, HTMLCanvasElement>(); // the small pictures, by the id of their page

    constructor(private picture: (id: number, w: number, h: number) => Promise<Picture>, private pick: (index: number) => void) { }

    // show shows the pages of the document. A page does not change, so its
    // small picture is made once.
    show(doc: DocState, selected: boolean): void {
        this.root.hidden = doc.pages.length === 0;
        for (const id of this.made.keys()) {
            if (!doc.pages.some((p) => p.id === id)) this.made.delete(id);
        }
        const ratio = Math.min(devicePixelRatio, 2);
        const buttons = doc.pages.map((p, i) => {
            let canvas = this.made.get(p.id);
            if (!canvas) {
                canvas = document.createElement('canvas');
                // The shape of the page, until its picture is there.
                canvas.width = p.w;
                canvas.height = p.h;
                canvas.style.aspectRatio = `${p.w} / ${p.h}`;
                canvas.style.width = p.w >= p.h ? '96px' : `${Math.round(128 * p.w / p.h)}px`;
                this.made.set(p.id, canvas);
                const mine = canvas;
                this.picture(p.id, Math.round(96 * ratio), Math.round(128 * ratio)).then((pic) => {
                    mine.width = pic.w;
                    mine.height = pic.h;
                    mine.style.width = '';
                    mine.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(pic.data), pic.w, pic.h), 0, 0);
                }, () => { /* the page went away while it was on its way */ });
            }
            const button = document.createElement('button');
            button.className = 'thumb';
            button.classList.toggle('on', selected && i === doc.current);
            button.setAttribute('aria-label', `Page ${i + 1}`);
            button.setAttribute('aria-current', String(selected && i === doc.current));
            const number = document.createElement('span');
            number.textContent = String(i + 1);
            button.append(canvas, number);
            button.addEventListener('click', () => this.pick(i));
            return button;
        });
        this.root.replaceChildren(...buttons);
        // The page that is shown, or the one that was just added, is in sight.
        buttons[doc.current]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
}
