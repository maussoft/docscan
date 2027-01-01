// The camera as a webcam: its pictures go to a worker, which looks for paper
// in them and takes a picture when the paper is held still. A phone does not
// use this: there the camera app takes a photo (scan in main.ts).

import type { SightInfo } from '../protocol.js';
import { Client } from './workers.js';

// reason tells why the camera could not be used, in words that help.
function reason(err: unknown): Error {
    const name = err instanceof Error ? err.name : '';
    switch (name) {
        case 'NotAllowedError':
        case 'SecurityError':
            return new Error('docscan may not use the camera.\n\nAllow it in the settings of the browser for this page. You can also import pictures.');
        case 'NotFoundError':
        case 'OverconstrainedError':
            return new Error('No camera was found.\n\nYou can also import pictures.');
        case 'NotReadableError':
        case 'AbortError':
            return new Error('The camera could not be started. Is another program using it?');
    }
    return err instanceof Error ? err : new Error(String(err));
}

export class Camera {
    sight: SightInfo | null = null; // what was seen in the last picture
    started = false;

    private stream: MediaStream | null = null;
    private stopped = false;
    private now = false; // a picture is asked for
    private lock: WakeLockSentinel | null = null;

    // Seen is told what is in every picture that was looked at, failed that
    // the camera stopped by itself.
    constructor(private video: HTMLVideoElement, private worker: Client, private auto: () => boolean,
        private seen: (s: SightInfo) => void, private failed: (err: Error) => void) { }

    // start turns the camera on: the one that was chosen, or else the one at
    // the back of a phone.
    async start(id: string): Promise<void> {
        if (!navigator.mediaDevices?.getUserMedia) {
            throw new Error('This browser gives docscan no camera. It only does so on a secure page (https).\n\nYou can also import pictures.');
        }
        // Of more pixels the pictures are looked at too slowly, and the ones
        // that are collected take too much memory.
        const size = { width: { ideal: 1920 }, height: { ideal: 1080 } };
        const open = (video: MediaTrackConstraints) => navigator.mediaDevices.getUserMedia({ audio: false, video: { ...video, ...size } });
        let stream: MediaStream;
        try {
            stream = await (id ? open({ deviceId: { exact: id } }) : open({ facingMode: { ideal: 'environment' } }));
        } catch (err) {
            // The camera that was chosen may be gone: any other one then.
            const name = err instanceof Error ? err.name : '';
            if (!id || (name !== 'OverconstrainedError' && name !== 'NotFoundError')) throw reason(err);
            try {
                stream = await open({ facingMode: { ideal: 'environment' } });
            } catch (again) {
                throw reason(again);
            }
        }
        if (this.stopped) { // it was turned off before it was on
            stream.getTracks().forEach((t) => t.stop());
            return;
        }
        this.stream = stream;
        stream.getVideoTracks()[0]?.addEventListener('ended', () => {
            if (!this.stopped) this.failed(new Error('The camera is not there any more. Is it connected?'));
        });
        this.video.srcObject = stream;
        try {
            await this.video.play();
            await this.worker.call({ op: 'reset' });
        } catch (err) {
            if (this.stopped) return;
            throw reason(err);
        }
        this.started = true;
        // The screen stays on while the camera is.
        navigator.wakeLock?.request('screen').then((lock) => {
            if (this.stopped) lock.release();
            else this.lock = lock;
        }, () => { /* not now: it is only a help */ });
        this.watch();
    }

    // id is the id of the camera that is on.
    get id(): string {
        return this.stream?.getVideoTracks()[0]?.getSettings().deviceId ?? '';
    }

    // force takes a picture now, with or without paper in it.
    force(): void {
        this.now = true;
    }

    // stop turns the camera off.
    stop(): void {
        this.stopped = true;
        this.stream?.getTracks().forEach((t) => t.stop());
        this.stream = null;
        this.video.srcObject = null;
        this.lock?.release();
        this.lock = null;
    }

    // watch gives the pictures of the camera to the worker, one at a time: the
    // next one is the newest when the one before it has been looked at.
    private async watch(): Promise<void> {
        const video = this.video;
        const next = () => new Promise<void>((done) => {
            if ('requestVideoFrameCallback' in video) video.requestVideoFrameCallback(() => done());
            else requestAnimationFrame(() => done());
        });
        while (!this.stopped) {
            await next();
            if (this.stopped) return;
            if (video.readyState < 2 || video.videoWidth === 0) continue;
            let frame: ImageBitmap;
            try {
                frame = await createImageBitmap(video);
            } catch {
                continue; // no picture yet
            }
            const force = this.now;
            this.now = false;
            try {
                const s = await this.worker.call<SightInfo>({ op: 'look', frame, now: performance.now() + 1, force, auto: this.auto() }, [frame]);
                // A picture that was taken is kept, also when the camera was
                // turned off just after it.
                if (this.stopped && s.frames === null) return;
                this.sight = s;
                this.seen(s);
            } catch (err) {
                if (!this.stopped) this.failed(err instanceof Error ? err : new Error(String(err)));
                return;
            }
        }
    }
}

// cameras lists the cameras of the device. Their names are only known once
// the camera has been used.
export async function cameras(): Promise<MediaDeviceInfo[]> {
    try {
        const all = await navigator.mediaDevices.enumerateDevices();
        return all.filter((d) => d.kind === 'videoinput' && d.deviceId !== '');
    } catch {
        return [];
    }
}
