import { Bitmap } from './bitmap.js';
import { Page } from './page.js';

// jpegQuality is the quality of the pages in a PDF file that are not black and
// white.
export const jpegQuality = 0.85;

// JPEG makes a JPEG file of a picture. The browser does that, so it is given
// to what needs it: see the worker.
export type JPEG = (b: Bitmap) => Promise<Uint8Array>;

const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

function join(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
    let size = 0;
    for (const p of parts) size += p.length;
    const out = new Uint8Array(size);
    let at = 0;
    for (const p of parts) {
        out.set(p, at);
        at += p.length;
    }
    return out;
}

// deflate packs data as zlib does, which is what PNG and PDF files hold.
async function deflate(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
    const packed = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate'));
    return new Uint8Array(await new Response(packed).arrayBuffer());
}

const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    crcTable[i] = c;
}

function crc32(data: Uint8Array, crc = 0): number {
    crc = ~crc;
    for (let i = 0; i < data.length; i++) crc = crcTable[(crc ^ data[i]) & 0xFF] ^ (crc >>> 8);
    return ~crc >>> 0;
}

// perMetre is a resolution in pixels per metre.
function perMetre(dpi: number): number {
    return Math.floor(dpi / 0.0254 + 0.5);
}

// bits packs a black and white picture in rows of one bit per pixel.
function bits(b: Bitmap, rowStart: number): Uint8Array<ArrayBuffer> {
    const stride = rowStart + ((b.w + 7) >> 3);
    const out = new Uint8Array(stride * b.h);
    for (let y = 0; y < b.h; y++) {
        const row = y * stride + rowStart, from = y * b.w;
        for (let x = 0; x < b.w; x++) out[row + (x >> 3)] |= (b.pix[from + x] >> 7) << (7 - (x & 7));
    }
    return out;
}

// png makes a PNG file of a page: one bit per pixel when it is black and
// white, with its resolution.
export async function png(p: Page): Promise<Uint8Array<ArrayBuffer>> {
    const b = p.bits();
    const bw = p.look.mode === 'bw';
    const chunk = (name: string, data: Uint8Array): Uint8Array => {
        const out = new Uint8Array(12 + data.length);
        const view = new DataView(out.buffer);
        view.setUint32(0, data.length);
        out.set(ascii(name), 4);
        out.set(data, 8);
        view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
        return out;
    };
    const head = new DataView(new ArrayBuffer(13));
    head.setUint32(0, b.w);
    head.setUint32(4, b.h);
    head.setUint8(8, bw ? 1 : 8);       // bits per colour
    head.setUint8(9, b.n === 3 ? 2 : 0); // red, green and blue, or grey
    const size = new DataView(new ArrayBuffer(9));
    size.setUint32(0, perMetre(p.look.dpi));
    size.setUint32(4, perMetre(p.look.dpi));
    size.setUint8(8, 1); // per metre
    return join([
        Uint8Array.of(0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A),
        chunk('IHDR', new Uint8Array(head.buffer)),
        chunk('pHYs', new Uint8Array(size.buffer)),
        chunk('IDAT', await deflate(bw ? bits(b, 1) : filtered(b))),
        chunk('IEND', new Uint8Array(0)),
    ]);
}

// filtered is the rows of a picture as a PNG file holds them: before every
// row a byte that tells how it is written. A row is written as it is, or as
// what it differs from the pixel at the left, the pixel above, the mean of
// those, or a guess from all three, whichever gives the smallest numbers:
// those pack best.
function filtered(b: Bitmap): Uint8Array<ArrayBuffer> {
    const n = b.n, row = b.w * n, pix = b.pix;
    const out = new Uint8Array((row + 1) * b.h);
    const tries = [new Uint8Array(row), new Uint8Array(row), new Uint8Array(row), new Uint8Array(row), new Uint8Array(row)];
    for (let y = 0; y < b.h; y++) {
        const at = y * row, up = at - row;
        for (let i = 0; i < row; i++) {
            const v = pix[at + i];
            const left = i >= n ? pix[at + i - n] : 0;
            const above = y > 0 ? pix[up + i] : 0;
            const corner = y > 0 && i >= n ? pix[up + i - n] : 0;
            const p = left + above - corner;
            const pa = Math.abs(p - left), pb = Math.abs(p - above), pc = Math.abs(p - corner);
            tries[0][i] = v;
            tries[1][i] = v - left;
            tries[2][i] = v - above;
            tries[3][i] = v - ((left + above) >> 1);
            tries[4][i] = v - (pa <= pb && pa <= pc ? left : pb <= pc ? above : corner);
        }
        let best = 0, least = Infinity;
        for (let f = 0; f < 5; f++) {
            let sum = 0;
            const t = tries[f];
            for (let i = 0; i < row; i++) sum += t[i] < 128 ? t[i] : 256 - t[i];
            if (sum < least) {
                least = sum;
                best = f;
            }
        }
        out[y * (row + 1)] = best;
        out.set(tries[best], y * (row + 1) + 1);
    }
    return out;
}

// pdf makes a PDF file of pages. Every page is one picture that fills it, and
// has the size of the paper. Black and white pages are kept exactly, others
// are JPEG pictures in the file.
export async function pdf(pages: readonly Page[], now: Date, jpeg: JPEG): Promise<Uint8Array<ArrayBuffer>> {
    const parts: Uint8Array[] = [];
    const offsets: number[] = [];
    let length = 0;
    const write = (data: Uint8Array | string) => {
        const bytes = typeof data === 'string' ? ascii(data) : data;
        parts.push(bytes);
        length += bytes.length;
    };
    const object = (...content: (Uint8Array | string)[]) => {
        offsets.push(length);
        write(`${offsets.length} 0 obj\n`);
        content.forEach(write);
        write('\nendobj\n');
    };
    // The bytes after the first line tell programs that this is not text.
    write('%PDF-1.4\n%');
    write(Uint8Array.of(0xE2, 0xE3, 0xCF, 0xD3, 0x0A));
    object('<< /Type /Catalog /Pages 2 0 R >>');
    // A page is three objects, from number 4 on: the page, what is drawn on
    // it and its picture.
    const kids = pages.map((_, i) => `${4 + i * 3} 0 R `).join('');
    object(`<< /Type /Pages /Count ${pages.length} /Kids [ ${kids}] >>`);
    const date = now.toISOString().replace(/[-:T]/g, '').slice(0, 14);
    object(`<< /Producer (docscan) /CreationDate (D:${date}Z) >>`);
    for (let i = 0; i < pages.length; i++) {
        const p = pages[i], b = p.bits();
        const w = (b.w / p.look.dpi * 72).toFixed(3), h = (b.h / p.look.dpi * 72).toFixed(3);
        const draw = `q ${w} 0 0 ${h} 0 0 cm /Im Do Q`;
        const n = 4 + i * 3;
        object(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Contents ${n + 1} 0 R /Resources << /XObject << /Im ${n + 2} 0 R >> >> >>`);
        object(`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
        const picture = await pdfPicture(p, jpeg);
        object(`<< /Type /XObject /Subtype /Image /Width ${b.w} /Height ${b.h} ${picture.filter} /Length ${picture.data.length} >>\nstream\n`,
            picture.data, '\nendstream');
    }
    const start = length;
    write(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`);
    for (const at of offsets) write(`${String(at).padStart(10, '0')} 00000 n \n`);
    write(`trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${start}\n%%EOF\n`);
    return join(parts);
}

// pdfPicture packs the picture of a page, and tells how in the words of PDF.
async function pdfPicture(p: Page, jpeg: JPEG): Promise<{ data: Uint8Array; filter: string }> {
    const b = p.bits();
    if (p.look.mode === 'bw') {
        return { data: await deflate(bits(b, 0)), filter: '/ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /FlateDecode' };
    }
    const data = await jpeg(b);
    const space = jpegColours(data) === 1 ? '/DeviceGray' : '/DeviceRGB';
    return { data, filter: `/ColorSpace ${space} /BitsPerComponent 8 /Filter /DCTDecode` };
}

// jpegColours reads from a JPEG file how many colours a pixel has in it: 1 for
// grey and 3 for colour. A browser makes a file with 3 of a grey picture too.
export function jpegColours(data: Uint8Array): number {
    // The segments before the picture itself: a marker (FF and a byte), a
    // length that counts itself, and the data. The size of the picture and
    // its colours are in a segment that begins with C0 to CF.
    for (let i = 2; i + 9 < data.length && data[i] === 0xFF;) {
        const marker = data[i + 1];
        if (marker === 0xFF) { // a fill byte
            i++;
            continue;
        }
        if (marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) return data[i + 9];
        i += 2 + (data[i + 2] << 8 | data[i + 3]);
    }
    return 3;
}

// zip puts files in one ZIP file, as they are: PNG files are packed already.
export function zip(files: { name: string; data: Uint8Array }[], now: Date): Uint8Array<ArrayBuffer> {
    const time = now.getHours() << 11 | now.getMinutes() << 5 | now.getSeconds() >> 1;
    const day = Math.max(now.getFullYear() - 1980, 0) << 9 | (now.getMonth() + 1) << 5 | now.getDate();
    const parts: Uint8Array[] = [], list: Uint8Array[] = [];
    let at = 0;
    for (const f of files) {
        const name = new TextEncoder().encode(f.name);
        // What is told of a file: before the file itself, and once more in
        // the list at the end.
        const told = new DataView(new ArrayBuffer(26));
        told.setUint16(0, 20, true);     // the version that is needed to read it
        told.setUint16(2, 0x0800, true); // the name is UTF-8
        told.setUint16(4, 0, true);      // not packed
        told.setUint16(6, time, true);
        told.setUint16(8, day, true);
        told.setUint32(10, crc32(f.data), true);
        told.setUint32(14, f.data.length, true);
        told.setUint32(18, f.data.length, true);
        told.setUint16(22, name.length, true);
        const head = new Uint8Array(told.buffer);
        const where = new DataView(new ArrayBuffer(14));
        where.setUint32(10, at, true); // where the file begins
        parts.push(Uint8Array.of(0x50, 0x4B, 3, 4), head, name, f.data);
        list.push(Uint8Array.of(0x50, 0x4B, 1, 2, 20, 0), head, new Uint8Array(where.buffer), name);
        at += 4 + head.length + name.length + f.data.length;
    }
    const all = join(list);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054B50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, all.length, true);
    end.setUint32(16, at, true);
    return join([...parts, all, new Uint8Array(end.buffer)]);
}
