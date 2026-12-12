import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const entry = fileURLToPath(new URL('../dist/utils/polygonClipping.js', import.meta.url));
const notices = await readFile(new URL('../THIRD_PARTY_NOTICES.txt', import.meta.url), 'utf8');

await build({
    entryPoints: [entry],
    outfile: entry,
    allowOverwrite: true,
    bundle: true,
    format: 'esm',
    target: 'es2020',
    mainFields: ['module', 'main'],
    banner: { js: `/*!\n${notices.trimEnd()}\n*/` },
});
