// Makes the PNG icons in web/img of web/img/logo.svg, with Inkscape: the ones
// that a phone shows for the installed app. Run it when the logo changes.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const img = join(dirname(fileURLToPath(import.meta.url)), '..', 'web', 'img');
const logo = readFileSync(join(img, 'logo.svg'), 'utf8');
const inner = logo.slice(logo.indexOf('>', logo.indexOf('<svg')) + 1, logo.lastIndexOf('</svg>'));
const temp = mkdtempSync(join(tmpdir(), 'docscan-icons-'));

// icon draws the logo at a part of the size of the picture, in the middle, on
// a colour or on nothing.
function icon(name, size, part, background) {
    const move = 128 * (1 - part);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="${size}" height="${size}">
${background ? `<rect width="256" height="256" fill="${background}"/>` : ''}
<g transform="translate(${move} ${move}) scale(${part})">${inner}</g>
</svg>`;
    const file = join(temp, name + '.svg');
    writeFileSync(file, svg);
    execFileSync('inkscape', [file, '--export-type=png', `--export-filename=${join(img, name + '.png')}`, `--export-width=${size}`, `--export-height=${size}`], { stdio: ['ignore', 'ignore', 'inherit'] });
    console.log(`web/img/${name}.png`);
}

icon('icon-192', 192, 1, '');
icon('icon-512', 512, 1, '');
// A phone cuts a circle or another shape out of this one: the logo stays inside it.
icon('icon-maskable-512', 512, 0.62, '#f3f3f3');
// An iPhone shows black where there is nothing.
icon('apple-touch-icon', 180, 0.78, '#f3f3f3');
rmSync(temp, { recursive: true });
