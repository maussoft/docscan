// docscan: scans paper with the camera of a phone or a computer. This is the
// window: the buttons, the pages and the dialogs. The work is done by two
// workers, see src/worker.

import type { DocState, Mode, PageInfo, Picture, Request, Saved, Settings, SightInfo } from '../protocol.js';
import { Camera, cameras } from './camera.js';
import { anyOpen, ask, askSave, tell } from './dialogs.js';
import { canShare, copyImage, download, share } from './files.js';
import { Icon, icon } from './icons.js';
import { keepPrefs, loadPrefs } from './prefs.js';
import { Strip } from './strip.js';
import { version } from './version.js';
import { Tool, View } from './view.js';
import { Client } from './workers.js';

const $ = <T extends HTMLElement>(what: string) => document.querySelector<T>(what)!;

const docs = new Client('document'); // has the document, and makes the pages and the files
const eyes = new Client('camera');   // looks for paper in what the camera sees

const prefs = loadPrefs();
let doc: DocState = { pages: [], current: 0, canUndo: false, canRedo: false };
let tool: Tool = 'none';
let camera: Camera | null = null; // set while the camera is on
let making = 0;      // the pages that are being made of pictures of the camera
let working = 0;     // what was asked of the document and is not done yet
let slow = false;    // and it takes long enough to say so
let job: { text: string; cancelled: boolean } | null = null; // pictures are imported, or files are made
let dirty = false;   // there are pages that were not saved
let name = '';       // the name that the document was saved under
let note = '';       // something that is told for a moment
let noteTimer = 0;

// A browser that is too old has not got what the workers need.
const tooOld = typeof OffscreenCanvas === 'undefined' || typeof CompressionStream === 'undefined' || typeof createImageBitmap === 'undefined';

// On a phone things are tapped, and there is no keyboard.
const touch = matchMedia('(pointer: coarse)').matches;
// What is only for a webcam, or only for the camera app of a phone, shows by
// this (see app.css).
document.documentElement.classList.toggle('touch', touch);

const settings = (): Settings => ({ dpi: prefs.dpi, mode: prefs.mode, paper: prefs.paper });

// page is the page that is shown, null when there is none or when the camera
// is shown.
function page(): PageInfo | null {
    return camera !== null ? null : doc.pages[doc.current] ?? null;
}

const view = new View({
    page,
    tool: () => tool,
    live: () => camera !== null,
    locked: () => job !== null,
    picture: (id, w, h, source) => docs.call<Picture>({ op: 'view', page: id, w, h, source }),
    crop: (x0, y0, x1, y1) => change({ op: 'crop', x0, y0, x1, y1 }),
    changed: () => update(),
});

const strip = new Strip(
    (id, w, h) => docs.call<Picture>({ op: 'view', page: id, w, h, source: false }),
    (index) => selectPage(index),
);

// ---- the buttons ----

interface Command {
    icon: Icon;
    phoneIcon?: Icon;   // another picture where the pages are next to each other
    label: string;
    tip: string;
    run: () => void;
    allowed: () => boolean;
    on?: () => boolean; // it shows as being on
    desk?: boolean;     // not on a phone
}

const commands: Record<string, Command> = {
    scan: { icon: 'scan', label: 'Scan', tip: touch ? 'Take a photo of a sheet of paper' : 'Turn the camera on (Space)', run: scan, allowed: () => job === null && !tooOld },
    import: { icon: 'import', label: 'Import', tip: 'Add pictures of paper (Ctrl+O)', run: () => $<HTMLInputElement>('#files').click(), allowed: () => job === null && !tooOld },
    settings: { icon: 'settings', label: 'Settings', tip: 'Colours, resolution and paper size', run: openSettings, allowed: () => true },
    new: { icon: 'new', label: 'New', tip: 'Begin a new document', run: newDocument, allowed: () => job === null && making === 0 && (doc.pages.length > 0 || doc.canUndo) },
    save: { icon: 'save', label: 'Save', tip: 'Save the pages as PDF or PNG (Ctrl+S)', run: () => { save(); }, allowed: () => job === null && making === 0 && doc.pages.length > 0 },
    copy: { icon: 'copy', label: 'Copy', tip: 'Copy the page (Ctrl+C)', run: copy, allowed: () => job === null && page() !== null, desk: true },
    turnLeft: { icon: 'turnLeft', label: 'Turn Left', tip: 'Turn the page to the left (L)', run: () => change({ op: 'turn', right: false }), allowed: () => job === null && page() !== null },
    turnRight: { icon: 'turnRight', label: 'Turn Right', tip: 'Turn the page to the right (R)', run: () => change({ op: 'turn', right: true }), allowed: () => job === null && page() !== null },
    crop: { icon: 'crop', label: 'Crop', tip: 'Cut the sides off the page', run: () => setTool('crop'), allowed: () => job === null && page() !== null, on: () => tool === 'crop' },
    corners: { icon: 'corners', label: 'Corners', tip: 'Show where the paper is on the picture', run: () => tool === 'corners' ? applyCorners() : setTool('corners'), allowed: () => job === null && page() !== null, on: () => tool === 'corners' },
    moveUp: { icon: 'up', phoneIcon: 'left', label: 'Move Up', tip: 'Move the page up (Shift+Page Up)', run: () => change({ op: 'move', by: -1 }), allowed: () => job === null && page() !== null && doc.current > 0 },
    moveDown: { icon: 'down', phoneIcon: 'right', label: 'Move Down', tip: 'Move the page down (Shift+Page Down)', run: () => change({ op: 'move', by: 1 }), allowed: () => job === null && page() !== null && doc.current < doc.pages.length - 1 },
    delete: { icon: 'delete', label: 'Delete', tip: 'Delete the page (Del)', run: () => change({ op: 'delete' }), allowed: () => job === null && page() !== null },
    undo: { icon: 'undo', label: 'Undo', tip: 'Undo (Ctrl+Z)', run: () => change({ op: 'undo' }), allowed: () => job === null && doc.canUndo, desk: true },
    redo: { icon: 'redo', label: 'Redo', tip: 'Redo (Ctrl+Y)', run: () => change({ op: 'redo' }), allowed: () => job === null && doc.canRedo, desk: true },
    help: { icon: 'info', label: 'About', tip: 'About docscan (F1)', run: () => $<HTMLDialogElement>('#help').showModal(), allowed: () => true, desk: true },
};

const buttons = new Map<string, HTMLButtonElement>();

// run does what a button or a key is for, when that can be done now.
function run(id: string): void {
    const c = commands[id];
    if (c.allowed()) c.run();
}

// fill puts buttons in a bar. The ones in the bar of the document have their
// name next to them, "|" is a line between two groups.
function fill(bar: HTMLElement, ids: string[], labels: boolean): void {
    for (const id of ids) {
        if (id === '|' || id === '-') {
            const sep = document.createElement('span');
            sep.className = id === '|' ? 'sep' : 'gap';
            bar.append(sep);
            continue;
        }
        const c = commands[id];
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'tool';
        b.classList.toggle('main', id === 'scan');
        b.classList.toggle('desk', !!c.desk);
        b.title = c.tip;
        b.setAttribute('aria-label', c.label);
        const picture = icon(c.icon);
        b.append(picture);
        if (c.phoneIcon) {
            picture.classList.add('desk');
            const other = icon(c.phoneIcon);
            other.classList.add('phone');
            b.append(other);
        }
        if (labels) {
            const text = document.createElement('span');
            text.textContent = c.label;
            b.append(text);
        }
        b.addEventListener('click', (e) => {
            // After a click the keys are for the window again, not for the
            // button: Space scans.
            if (e.detail > 0) b.blur();
            run(id);
        });
        buttons.set(id, b);
        bar.append(b);
    }
}

fill($('#docbar'), ['scan', 'import', 'settings', 'new', 'save'], true);
fill($('#pagebar'), ['|', 'copy', '|', 'turnLeft', 'turnRight', 'crop', 'corners', '|', 'moveUp', 'moveDown', 'delete', '|', 'undo', 'redo', '-', 'help'], false);

// ---- what shows ----

// liveText tells what to do while the camera is on.
function liveText(c: Camera): [string, number] {
    const s = c.sight;
    if (!c.started || s === null) return ['Starting the camera...', 0];
    if (s.progress > 0 && s.frames === null && !s.taken) return [`Hold still... ${Math.floor(s.progress * 100)}%`, s.progress];
    if (making > 0) return ['Making the page...', 0];
    if (s.taken) return ['Done. Put the next sheet under the camera, or press Esc to stop.', 0];
    if (!s.found) return ['Put a sheet of paper under the camera, on something of another colour.', 0];
    if (!prefs.auto) return ['Press Space to take the picture.', 0];
    return ['Hold still...', 0];
}

let lastActions = '';

// update shows what can be done now: the buttons, and what is told below the
// page.
function update(): void {
    for (const [id, b] of buttons) {
        const c = commands[id];
        b.disabled = !c.allowed();
        if (c.on) {
            b.classList.toggle('on', c.on());
            b.setAttribute('aria-pressed', String(c.on()));
        }
    }
    const scanButton = buttons.get('scan')!;
    const label = camera !== null ? 'Take Picture' : 'Scan';
    if (scanButton.lastElementChild!.textContent !== label) {
        scanButton.lastElementChild!.textContent = label;
        scanButton.setAttribute('aria-label', label);
        scanButton.title = camera !== null ? 'Take a picture now (Space)' : commands.scan.tip;
        scanButton.replaceChild(icon(camera !== null ? 'camera' : 'scan'), scanButton.firstElementChild!);
    }

    let text = '', progress = 0;
    let actions: { id: string; label: string; primary?: boolean; run: () => void }[] = [];
    if (job !== null) {
        text = job.text;
        if (!job.cancelled && job.text.startsWith('Importing')) actions = [{ id: 'cancel', label: 'Cancel', run: cancel }];
    } else if (camera !== null) {
        [text, progress] = liveText(camera);
        actions = [{ id: 'picture', label: 'Take Picture', run: scan }, { id: 'done', label: 'Done', primary: true, run: turnOff }];
    } else if (tool === 'corners') {
        text = touch ? 'Drag the corners to those of the paper.' : 'Drag the corners to those of the paper. Enter applies, Esc cancels.';
        actions = [{ id: 'cancel', label: 'Cancel', run: cancel }, { id: 'apply', label: 'Apply', primary: true, run: applyCorners }];
    } else if (tool === 'crop') {
        text = touch ? 'Drag a box around what is to stay.' : 'Drag a box around what is to stay. Esc cancels.';
        actions = [{ id: 'cancel', label: 'Cancel', run: cancel }];
    } else if (making > 0) {
        text = 'Making the page...';
    } else if (slow) {
        text = 'Working...';
    } else if (note !== '') {
        text = note;
    }
    view.banner(text, progress);
    // The buttons are only made again when they are other ones: a click on
    // one that is replaced meanwhile is lost.
    const key = actions.map((a) => a.id).join();
    if (key !== lastActions) {
        lastActions = key;
        view.actions(actions);
    }

    let hint = '';
    if (tooOld) {
        hint = 'This browser is too old for docscan.\n\nIt works in Chrome, Edge, Firefox and Safari of the last years.';
    } else if (doc.pages.length === 0 && camera === null && job === null) {
        hint = touch
            ? 'Tap Scan and take a photo of a sheet of paper.\n\nOr import photos: the paper is cut out of them.'
            : 'Click Scan and put a sheet of paper under the camera.\n\nOr drop pictures here: the paper is cut out of them.';
    }
    view.hint(hint);
}

// show shows the document as it is now.
function show(): void {
    strip.show(doc, camera === null);
    view.refresh();
    update();
}

// flash tells something for a moment.
function flash(text: string): void {
    note = text;
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => {
        note = '';
        update();
    }, 2500);
    update();
}

function warn(what: string, err: unknown): Promise<void> {
    const why = err instanceof Error ? err.message : String(err);
    return tell(what === '' ? why : `${what}\n\n${why}`);
}

// ---- the document ----

// changed shows the document after a change.
function changed(state: DocState): void {
    doc = state;
    dirty = doc.pages.length > 0;
    tool = 'none';
    show();
}

// asked asks something of the document, and says so when it takes long.
async function asked<T>(request: Request, give: Transferable[] = []): Promise<T> {
    working++;
    const timer = setTimeout(() => {
        slow = true;
        update();
    }, 400);
    try {
        return await docs.call<T>(request, give);
    } finally {
        clearTimeout(timer);
        if (--working === 0) slow = false;
        update();
    }
}

// change changes the document: the page that is shown, or which pages there
// are.
async function change(request: Request): Promise<void> {
    try {
        changed(await asked<DocState>(request));
    } catch (err) {
        warn('That could not be done.', err);
    }
}

async function selectPage(index: number): Promise<void> {
    if (index < 0 || index >= doc.pages.length || job !== null) return;
    stopCamera();
    tool = 'none';
    doc = await docs.call<DocState>({ op: 'select', index });
    show();
}

async function newDocument(): Promise<void> {
    turnOff();
    if (!await confirmSave()) return;
    doc = await docs.call<DocState>({ op: 'new' });
    dirty = false;
    name = '';
    tool = 'none';
    show();
}

// confirmSave has pages that were not saved saved first. It tells whether
// they can go: they are never thrown away here, only page by page with Delete.
async function confirmSave(): Promise<boolean> {
    if (!dirty) return true;
    const answer = await ask('The pages were not saved. Save them first?', [
        { id: 'cancel', label: 'Cancel' },
        { id: 'save', label: 'Save', primary: true },
    ]);
    return answer === 'save' && await save();
}

function setTool(t: Tool): void {
    tool = tool === t ? 'none' : t;
    view.refresh();
    update();
}

// applyCorners makes the page of what is between the corners.
function applyCorners(): void {
    if (tool !== 'corners') return;
    view.drop();
    const p = page();
    if (p === null || p.quad.every((n, i) => n === view.quad[i])) {
        setTool('none');
        return;
    }
    change({ op: 'corners', quad: view.quad.slice(), paper: prefs.paper });
}

// cancel gives up what is being done, one thing at a time.
function cancel(): void {
    if (job !== null) {
        job.cancelled = true;
        update();
    } else if (view.dragging) {
        view.drop();
    } else if (tool !== 'none') {
        setTool('none');
    } else {
        turnOff();
    }
}

// ---- the camera ----

// scan scans a sheet of paper. A phone or a tablet takes a photo of it with
// its own camera app, which has more pixels than what it gives a browser to
// show, and focuses by itself. Elsewhere the camera is a webcam: it is turned
// on and watched, and once it is on scan takes a picture now.
function scan(): void {
    if (touch) {
        $<HTMLInputElement>('#photo').click();
        return;
    }
    if (camera !== null) {
        camera.force();
        return;
    }
    tool = 'none';
    const c: Camera = new Camera(view.video, eyes, () => prefs.auto, (s) => seen(c, s), (err) => {
        if (camera !== c) return;
        turnOff();
        warn('', err);
    });
    camera = c;
    show();
    c.start(prefs.camera).then(() => {
        if (camera === c) update();
    }, (err) => {
        if (camera !== c) return;
        turnOff();
        warn('', err);
    });
}

// seen is told what is in a picture of the camera. Of the pictures that were
// collected a page is made, while the camera goes on looking.
function seen(c: Camera, s: SightInfo): void {
    if (s.frames !== null) {
        making++;
        navigator.vibrate?.(60);
        docs.call<DocState>({ op: 'picture', frames: s.frames, settings: settings() }, s.frames.map((f) => f.data)).then((state) => {
            making--;
            changed(state);
        }, (err) => {
            making--;
            update();
            warn('The page could not be made.', err);
        });
    }
    if (camera !== c) return;
    view.see(s);
    update();
}

function stopCamera(): void {
    if (camera === null) return;
    camera.stop();
    camera = null;
    view.see(null);
}

// turnOff turns the camera off, when it is on, and shows the page again.
function turnOff(): void {
    if (camera === null) return;
    stopCamera();
    show();
}

// ---- pictures that were taken before ----

const isPicture = (f: File) => f.type.startsWith('image/') || /\.(jpe?g|jfif|png|webp|gif|bmp|avif|heic|heif)$/i.test(f.name);

async function importFiles(files: File[]): Promise<void> {
    if (job !== null || files.length === 0 || tooOld) return;
    const pictures = files.filter(isPicture);
    if (pictures.length === 0) {
        tell('Only pictures can be imported: JPEG or PNG files.');
        return;
    }
    stopCamera();
    tool = 'none';
    const mine = job = { text: '', cancelled: false };
    const failed: string[] = [];
    for (let i = 0; i < pictures.length && !mine.cancelled; i++) {
        mine.text = pictures.length === 1 ? 'Importing the picture...' : `Importing picture ${i + 1} of ${pictures.length}...`;
        show();
        try {
            changed(await docs.call<DocState>({ op: 'import', file: pictures[i], settings: settings() }));
        } catch (err) {
            failed.push(`Cannot import ${pictures[i].name}.\n${err instanceof Error ? err.message : err}`);
        }
    }
    job = null;
    show();
    if (failed.length > 0) tell(failed.join('\n\n'));
}

// ---- files ----

// today is the date of today, as in the name of a file.
function today(): string {
    const d = new Date();
    const two = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

// save saves the document on the device, or gives it to another app. It tells
// whether that was done.
async function save(): Promise<boolean> {
    if (!commands.save.allowed()) return false;
    turnOff();
    $('#png-label').textContent = doc.pages.length > 1 ? 'PNG, a picture of every page, in a ZIP file' : 'PNG, a picture of the page';
    const choice = await askSave(name || `Scan ${today()}`, prefs.format, canShare());
    if (choice === null) return false;
    prefs.format = choice.format;
    keepPrefs(prefs);
    job = { text: choice.format === 'pdf' ? 'Making the PDF file...' : 'Making the PNG files...', cancelled: false };
    update();
    let saved: Saved;
    try {
        saved = await docs.call<Saved>({ op: 'save', format: choice.format, name: choice.name });
    } catch (err) {
        job = null;
        update();
        await warn('The pages could not be saved.', err);
        return false;
    }
    job = null;
    update();
    try {
        if (choice.share) {
            let done = await share(saved.files);
            if (done === 'later') {
                // Making the files took long: the browser wants a new tap.
                if (await ask('The files are ready.', [{ id: 'cancel', label: 'Cancel' }, { id: 'share', label: 'Share', primary: true }]) !== 'share') return false;
                done = await share(saved.files);
            }
            if (done !== 'done') return false;
        } else {
            download(saved.bundle ?? saved.files[0]);
            flash(`Saved as ${(saved.bundle ?? saved.files[0]).name}, with the downloads.`);
        }
    } catch (err) {
        await warn('The pages could not be saved.', err);
        return false;
    }
    name = choice.name;
    dirty = false;
    return true;
}

async function copy(): Promise<void> {
    const p = page();
    if (p === null) return;
    try {
        await copyImage(docs.call<Blob>({ op: 'png', page: p.id }));
        flash('The page is on the clipboard.');
    } catch (err) {
        warn('The page could not be copied.', err);
    }
}

// ---- the settings ----

const settingsForm = $<HTMLFormElement>('#settings form');
const field = <T extends Element | RadioNodeList>(n: string) => settingsForm.elements.namedItem(n) as T;

function openSettings(): void {
    field<RadioNodeList>('mode').value = prefs.mode;
    field<HTMLSelectElement>('dpi').value = String(prefs.dpi);
    field<HTMLSelectElement>('paper').value = prefs.paper;
    field<HTMLInputElement>('auto').checked = prefs.auto;
    if (!touch) listCameras();
    $<HTMLDialogElement>('#settings').showModal();
}

// listCameras lets a camera be chosen when there is more than one.
async function listCameras(): Promise<void> {
    const list = await cameras();
    const select = field<HTMLSelectElement>('camera');
    $('#camera-row').hidden = list.length < 2;
    const first = new Option('Automatic', '');
    select.replaceChildren(first, ...list.map((d, i) => new Option(d.label || `Camera ${i + 1}`, d.deviceId)));
    select.value = list.some((d) => d.deviceId === prefs.camera) ? prefs.camera : '';
}

settingsForm.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement | HTMLSelectElement;
    // The settings are for what is scanned from now on, and the same is done
    // to the page that is shown.
    const also = (request: Request) => {
        if (page() !== null && job === null) change(request);
    };
    switch (t.name) {
        case 'mode':
            prefs.mode = t.value as Mode;
            also({ op: 'mode', mode: prefs.mode });
            break;
        case 'dpi':
            prefs.dpi = Number(t.value);
            also({ op: 'dpi', dpi: prefs.dpi });
            break;
        case 'paper':
            prefs.paper = t.value;
            also({ op: 'paper', paper: prefs.paper });
            break;
        case 'auto':
            prefs.auto = (t as HTMLInputElement).checked;
            break;
        case 'camera':
            prefs.camera = t.value;
            if (camera !== null) { // the other camera, from now
                stopCamera();
                scan();
            }
            break;
    }
    keepPrefs(prefs);
    update();
});

$('#about').addEventListener('click', () => {
    $<HTMLDialogElement>('#settings').close();
    $<HTMLDialogElement>('#help').showModal();
});
$('#version').textContent = version;

// ---- installing ----

interface InstallEvent extends Event {
    prompt(): Promise<unknown>;
}

let installer: InstallEvent | null = null;

addEventListener('beforeinstallprompt', (e) => {
    installer = e as InstallEvent;
    $('#install').hidden = false;
});
addEventListener('appinstalled', () => {
    installer = null;
    $('#install').hidden = true;
});
$('#install').addEventListener('click', () => {
    installer?.prompt();
    installer = null;
    $('#install').hidden = true;
});

// An iPhone has no button for it: it is in the menu of the browser.
const standalone = matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
const apple = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
$('#install-note').hidden = !apple || standalone;

// ---- pictures that are dropped, pasted or chosen ----

// #files are pictures that were chosen, #photo is the one that the camera app
// of a phone just took.
for (const id of ['#files', '#photo']) {
    $<HTMLInputElement>(id).addEventListener('change', (e) => {
        const input = e.target as HTMLInputElement;
        importFiles([...input.files ?? []]);
        input.value = ''; // the same file can be chosen again
    });
}

addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = job === null && !anyOpen() ? 'copy' : 'none';
});
addEventListener('drop', (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    if (!anyOpen()) importFiles([...e.dataTransfer.files]);
});
addEventListener('paste', (e) => {
    const files = [...e.clipboardData?.files ?? []];
    if (files.length === 0 || anyOpen()) return;
    e.preventDefault();
    importFiles(files);
});

// ---- the keys ----

addEventListener('keydown', (e) => {
    if (anyOpen()) return; // the keys are for the dialog
    const ctrl = e.ctrlKey || e.metaKey;
    const onButton = e.target instanceof HTMLButtonElement;
    let id = '';
    switch (e.key) {
        case ' ':
            if (onButton) return; // Space presses the button
            id = 'scan';
            break;
        case 'Escape':
            e.preventDefault();
            cancel();
            return;
        case 'Enter':
            if (onButton || tool !== 'corners') return;
            e.preventDefault();
            applyCorners();
            return;
        case 'F1':
            id = 'help';
            break;
        case 'Delete':
            id = 'delete';
            break;
        case 'PageUp':
        case 'PageDown': {
            e.preventDefault();
            const by = e.key === 'PageUp' ? -1 : 1;
            if (e.shiftKey || ctrl) run(by < 0 ? 'moveUp' : 'moveDown');
            else if (page() !== null) selectPage(doc.current + by);
            return;
        }
        default:
            if (e.altKey) return;
            switch ((ctrl ? 'Ctrl+' : '') + e.key.toLowerCase()) {
                case 'l': id = 'turnLeft'; break;
                case 'r': id = 'turnRight'; break;
                case 'Ctrl+s': id = 'save'; break;
                case 'Ctrl+o':
                case 'Ctrl+i': id = 'import'; break;
                case 'Ctrl+z': id = e.shiftKey ? 'redo' : 'undo'; break;
                case 'Ctrl+y': id = 'redo'; break;
                case 'Ctrl+c': id = 'copy'; break;
                default: return;
            }
    }
    e.preventDefault();
    run(id);
});

// ---- leaving ----

addEventListener('beforeunload', (e) => {
    if (dirty) e.preventDefault(); // the browser asks whether the pages can go
});

// A camera that nobody looks at is turned off.
document.addEventListener('visibilitychange', () => {
    if (document.hidden) turnOff();
});

// ---- working without a connection ----

// The service worker keeps the files of docscan on the device. When there is a
// newer docscan it is used from the next visit, or now when nothing was
// scanned yet.
if ('serviceWorker' in navigator) {
    const before = navigator.serviceWorker.controller !== null;
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!before || reloaded || doc.pages.length > 0 || doc.canUndo || camera !== null || job !== null || anyOpen()) return;
        reloaded = true;
        location.reload();
    });
    navigator.serviceWorker.register('./sw.js').catch(() => {
        // Not kept then: docscan works, but only with a connection.
    });
}

show();
