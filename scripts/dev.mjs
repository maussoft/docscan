// For working on docscan: compiles the TypeScript again whenever it changes,
// and serves web/ without a service worker. See scripts/serve.mjs.
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
const run = (...args) => spawn(process.execPath, args, { cwd: root, stdio: 'inherit' });

const children = [
    run(tsc, '-p', 'tsconfig.worker.json', '--watch', '--preserveWatchOutput'),
    run(tsc, '-p', 'tsconfig.app.json', '--watch', '--preserveWatchOutput'),
    run(join(root, 'scripts', 'serve.mjs'), '--dev', ...process.argv.slice(2)),
];
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => {
        for (const child of children) child.kill();
        process.exit();
    });
}
