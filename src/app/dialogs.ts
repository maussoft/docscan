// The dialogs: a question, a message, and saving. They are in index.html.

export interface Choice {
    id: string;
    label: string;
    primary?: boolean;
}

function show(dialog: HTMLDialogElement): Promise<string> {
    return new Promise((done) => {
        dialog.returnValue = '';
        const closed = () => {
            // A dialog tells that it was closed a moment after it was: when it
            // is open again by then, that is not about this time.
            if (dialog.open) return;
            dialog.removeEventListener('close', closed);
            done(dialog.returnValue);
        };
        dialog.addEventListener('close', closed);
        dialog.showModal();
    });
}

// ask asks a question, and returns the id of the button that was chosen, ""
// when the question was put aside.
export function ask(text: string, choices: Choice[]): Promise<string> {
    const dialog = document.querySelector<HTMLDialogElement>('#ask')!;
    dialog.querySelector('p')!.textContent = text;
    const menu = dialog.querySelector('menu')!;
    menu.replaceChildren(...choices.map((c) => {
        const b = document.createElement('button');
        b.value = c.id;
        b.textContent = c.label;
        b.classList.toggle('primary', !!c.primary);
        return b;
    }));
    return show(dialog);
}

export async function tell(text: string): Promise<void> {
    await ask(text, [{ id: 'ok', label: 'OK', primary: true }]);
}

// anyOpen tells whether a dialog is open: the keys are for it then.
export function anyOpen(): boolean {
    return document.querySelector('dialog[open]') !== null;
}

export interface SaveChoice {
    name: string;
    format: 'pdf' | 'png';
    share: boolean;
}

// askSave asks under which name and in which format to save, null when that
// was given up. The field is empty and shows the name that is used when
// nothing is typed: there is nothing to take away first, which is hard on a
// phone.
export async function askSave(name: string, format: 'pdf' | 'png', canShare: boolean): Promise<SaveChoice | null> {
    const dialog = document.querySelector<HTMLDialogElement>('#save')!;
    const form = dialog.querySelector('form')!;
    const field = form.elements.namedItem('name') as HTMLInputElement;
    const formats = form.elements.namedItem('format') as RadioNodeList;
    field.value = '';
    field.placeholder = name;
    formats.value = format;
    dialog.querySelector<HTMLElement>('#share')!.hidden = !canShare;
    const shown = show(dialog);
    // With a keyboard a name can be typed at once. A phone would put its
    // keyboard over the dialog: there a name is only typed when the field is
    // tapped.
    if (matchMedia('(pointer: coarse)').matches) dialog.querySelector<HTMLElement>('button[value=save]')!.focus();
    else field.focus();
    const chosen = await shown;
    if (chosen !== 'save' && chosen !== 'share') return null;
    // What cannot be in the name of a file is left out.
    const clean = field.value.replace(/[\\/:*?"<>|\x00-\x1f]/g, '').replace(/\.(pdf|png|zip)$/i, '').trim();
    return { name: clean || name, format: formats.value === 'png' ? 'png' : 'pdf', share: chosen === 'share' };
}
