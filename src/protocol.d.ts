// What the window and its workers tell each other. The window asks, with a
// number, and a worker answers with that number and a result or an error.

export type Mode = 'color' | 'gray' | 'bw';

// Settings is how pages are made: of what is scanned from now on.
export interface Settings {
    dpi: number;
    mode: Mode;
    paper: string; // the id of a size, "" to guess it
}

// PageInfo is what the window knows of a page.
export interface PageInfo {
    id: number;
    w: number;       // its size in pixels
    h: number;
    inchW: number;   // and in inches
    inchH: number;
    dpi: number;
    mode: Mode;
    paper: string;   // the id of its paper, "" for another size
    srcW: number;    // the size of the picture that it comes from
    srcH: number;
    quad: number[];  // where it is on that picture: x and y of four corners
}

// DocState is the document as it is after something was asked.
export interface DocState {
    pages: PageInfo[];
    current: number;
    canUndo: boolean;
    canRedo: boolean;
}

// Picture is a picture as a canvas takes it: four bytes per pixel.
export interface Picture {
    data: ArrayBuffer;
    w: number;
    h: number;
}

// FrameData is a picture of the camera that was collected, on its way from
// the worker that watches the camera to the worker that makes the pages.
export interface FrameData {
    data: ArrayBuffer;
    w: number;
    h: number;
    n: number;
    quad: number[] | null;
    sharp: number;
}

// SightInfo is what is seen in a picture of the camera.
export interface SightInfo {
    w: number;       // the size of the picture
    h: number;
    quad: number[];  // where the paper is on it
    found: boolean;
    progress: number;
    taken: boolean;
    frames: FrameData[] | null; // set once there is a picture to make a page of
}

export interface SavedFile {
    name: string;
    blob: Blob;
}

// Saved is the document as files: a PDF file, or a PNG file for every page.
// With more than one file there is a ZIP file of them as well.
export interface Saved {
    files: SavedFile[];
    bundle: SavedFile | null;
}

export type Request =
    // the worker of the document
    | { op: 'import'; file: Blob; settings: Settings }
    | { op: 'picture'; frames: FrameData[]; settings: Settings }
    | { op: 'turn'; right: boolean }
    | { op: 'crop'; x0: number; y0: number; x1: number; y1: number }
    | { op: 'corners'; quad: number[]; paper: string }
    | { op: 'mode'; mode: Mode }
    | { op: 'dpi'; dpi: number }
    | { op: 'paper'; paper: string }
    | { op: 'select'; index: number }
    | { op: 'delete' }
    | { op: 'move'; by: number }
    | { op: 'undo' }
    | { op: 'redo' }
    | { op: 'new' }
    | { op: 'state' }
    | { op: 'view'; page: number; w: number; h: number; source: boolean }
    | { op: 'save'; format: 'pdf' | 'png'; name: string }
    | { op: 'png'; page: number }
    // the worker of the camera
    | { op: 'look'; frame: ImageBitmap; now: number; force: boolean; auto: boolean }
    | { op: 'reset' };

export interface Call {
    id: number;
    request: Request;
}

export interface Answer {
    id: number;
    result?: unknown;
    error?: string;
}
