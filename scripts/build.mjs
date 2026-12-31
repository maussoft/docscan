// Makes web/sw.js of src/sw.js: fills in the files that the service worker
// keeps on the device, which is every file in web/, and a version that is
// another one whenever one of those files is. Run it after the TypeScript
// compiler: see "npm run build".
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(root, 'web');

const files = readdirSync(web, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name).slice(web.length + 1).replaceAll('\\', '/'))
    .filter((f) => f !== 'sw.js' && !f.split('/').some((part) => part.startsWith('.')))
    .sort();

const hash = createHash('sha256');
for (const f of files) hash.update(f).update('\0').update(readFileSync(join(web, f))).update('\0');
const version = hash.digest('hex').slice(0, 12);

// The page is kept under the address of its folder: that is how it is asked for.
const kept = files.map((f) => f === 'index.html' ? './' : './' + f);

const sw = readFileSync(join(root, 'src', 'sw.js'), 'utf8')
    .replace("'__VERSION__'", JSON.stringify(version))
    .replace('__FILES__', JSON.stringify(kept, null, 4));
writeFileSync(join(web, 'sw.js'), sw);
console.log(`web/sw.js: version ${version}, ${files.length} files`);
