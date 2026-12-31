import type { Answer, Call, Request } from '../protocol.js';

// Client asks a worker to do things, and gives the answers back.
export class Client {
    private worker: Worker;
    private last = 0;
    private waiting = new Map<number, { done: (result: unknown) => void; failed: (err: Error) => void }>();

    constructor(name: string) {
        this.worker = new Worker(new URL('../worker/worker.js', import.meta.url), { type: 'module', name });
        this.worker.onmessage = (e: MessageEvent<Answer>) => {
            const asked = this.waiting.get(e.data.id);
            if (!asked) return;
            this.waiting.delete(e.data.id);
            if (e.data.error !== undefined) asked.failed(new Error(e.data.error));
            else asked.done(e.data.result);
        };
        // The worker itself failed: it could not be loaded, or it has no
        // memory left. Nothing that was asked gets an answer.
        this.worker.onerror = (e) => {
            e.preventDefault();
            const err = new Error(e.message || 'A part of docscan could not be started.');
            for (const asked of this.waiting.values()) asked.failed(err);
            this.waiting.clear();
        };
    }

    // call asks for something. What is in give is given away to the worker,
    // instead of a copy of it.
    call<T>(request: Request, give: Transferable[] = []): Promise<T> {
        return new Promise<T>((done, failed) => {
            const id = ++this.last;
            this.waiting.set(id, { done: done as (result: unknown) => void, failed });
            const call: Call = { id, request };
            this.worker.postMessage(call, give);
        });
    }
}
