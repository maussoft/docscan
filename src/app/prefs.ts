import type { Mode } from '../protocol.js';

// Prefs is everything that is remembered between visits, in localStorage.
export interface Prefs {
    dpi: number;
    mode: Mode;
    paper: string;   // the id of a size, "" to guess it
    format: 'pdf' | 'png'; // of the last file that was saved
}

const key = 'docscan';

export const resolutions = [100, 150, 200, 300, 600];
export const papers: Record<string, string> = { a3: 'A3', a4: 'A4', a5: 'A5', a6: 'A6', letter: 'Letter', legal: 'Legal' };

// first returns the settings of a first visit.
function first(): Prefs {
    return { dpi: 150, mode: 'color', paper: '', format: 'pdf' };
}

// loadPrefs reads the settings; values that make no sense are replaced by
// those of a first visit.
export function loadPrefs(): Prefs {
    const p = first();
    try {
        const kept = JSON.parse(localStorage.getItem(key) ?? '{}');
        if (resolutions.includes(kept.dpi)) p.dpi = kept.dpi;
        if (['color', 'gray', 'bw'].includes(kept.mode)) p.mode = kept.mode;
        if (typeof kept.paper === 'string' && kept.paper in papers) p.paper = kept.paper;
        if (kept.format === 'png') p.format = 'png';
    } catch {
        // no settings, or a browser that keeps none
    }
    return p;
}

export function keepPrefs(p: Prefs): void {
    try {
        localStorage.setItem(key, JSON.stringify(p));
    } catch {
        // a browser that keeps nothing: the settings last as long as the visit
    }
}
