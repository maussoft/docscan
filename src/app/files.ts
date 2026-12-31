import type { SavedFile } from '../protocol.js';

// download saves a file on the device: in the folder of the downloads, or
// where the browser asks.
export function download(file: SavedFile): void {
    const url = URL.createObjectURL(file.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    a.hidden = true;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const asFiles = (files: SavedFile[]) => files.map((f) => new File([f.blob], f.name, { type: f.blob.type }));

// canShare tells whether the device can give files to another app.
export function canShare(): boolean {
    try {
        return !!navigator.share && !!navigator.canShare && navigator.canShare({ files: [new File([''], 'Scan.pdf', { type: 'application/pdf' })] });
    } catch {
        return false;
    }
}

// share gives files to another app, which the user chooses. It tells whether
// that was done: "later" means that the browser wants a click first, as it
// does when making the files took long.
export async function share(files: SavedFile[]): Promise<'done' | 'cancelled' | 'later'> {
    try {
        await navigator.share({ files: asFiles(files) });
        return 'done';
    } catch (err) {
        const name = err instanceof Error ? err.name : '';
        if (name === 'AbortError') return 'cancelled';
        if (name === 'NotAllowedError') return 'later';
        throw err;
    }
}

// copyImage puts a PNG picture on the clipboard. The picture can still be on
// its way: a browser only lets this be asked at the click itself.
export async function copyImage(png: Promise<Blob>): Promise<void> {
    if (!navigator.clipboard || typeof ClipboardItem === 'undefined') {
        throw new Error('This browser cannot put pictures on the clipboard.');
    }
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
}
