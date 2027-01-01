import { Page } from './page.js';

interface State {
    pages: Page[];
    current: number;
}

// Document is the pages that are scanned, with undo.
export class Document {
    private state: State = { pages: [], current: 0 };
    private undone: State[] = []; // what undo brings back, the last change last
    private redone: State[] = [];

    get length(): number {
        return this.state.pages.length;
    }

    get index(): number {
        return this.state.current;
    }

    get pages(): readonly Page[] {
        return this.state.pages;
    }

    // current is the page that is shown, null when there are none.
    get current(): Page | null {
        return this.state.pages[this.state.current] ?? null;
    }

    // select shows another page.
    select(i: number): void {
        this.state.current = Math.max(0, Math.min(i, this.state.pages.length - 1));
    }

    // set changes the document, so that it can be undone.
    private set(pages: Page[], current: number): void {
        const before = this.state;
        this.undone.push(before);
        this.redone = [];
        this.state = { pages, current: 0 };
        this.select(current);
        this.forget(before);
    }

    // forget lets go of the pictures of the pages of another state that are
    // not shown now. A phone has little memory, and they are made again when
    // undo brings them back.
    private forget(other: State): void {
        for (const p of other.pages) {
            if (!this.state.pages.includes(p)) p.forget();
        }
    }

    // add puts a page behind the last one and shows it.
    add(p: Page): void {
        this.set([...this.state.pages, p], this.state.pages.length);
    }

    // replace puts another page in the place of the one that is shown.
    replace(p: Page | null): boolean {
        if (p === null || this.length === 0 || p === this.current) return false;
        const pages = this.state.pages.slice();
        pages[this.state.current] = p;
        this.set(pages, this.state.current);
        return true;
    }

    // delete takes the page that is shown away.
    delete(): boolean {
        if (this.length === 0) return false;
        const pages = this.state.pages.slice();
        pages.splice(this.state.current, 1);
        this.set(pages, this.state.current);
        return true;
    }

    // move moves the page that is shown up or down a number of places: the
    // pages that it passes each move one place the other way. (The reference
    // in Go swaps two pages, which is the same for one place, and it is not
    // asked for more there.)
    move(by: number): boolean {
        const to = this.state.current + by;
        if (this.length === 0 || by === 0 || to < 0 || to >= this.length) return false;
        const pages = this.state.pages.slice();
        pages.splice(to, 0, ...pages.splice(this.state.current, 1)); // the pages between them move one place
        this.set(pages, to);
        return true;
    }

    get canUndo(): boolean {
        return this.undone.length > 0;
    }

    get canRedo(): boolean {
        return this.redone.length > 0;
    }

    // undo takes the last change back, redo does it again.
    undo(): boolean {
        return this.step(this.undone, this.redone);
    }

    redo(): boolean {
        return this.step(this.redone, this.undone);
    }

    private step(from: State[], to: State[]): boolean {
        const next = from.pop();
        if (!next) return false;
        const before = this.state;
        to.push(before);
        this.state = next;
        this.forget(before);
        return true;
    }
}
