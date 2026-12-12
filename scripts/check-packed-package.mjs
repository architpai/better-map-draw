import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { transformSync } from 'esbuild';
import { chromium } from 'playwright';
import { checkBrowser } from '../tests/packed/browser.mjs';

const project = resolve(import.meta.dirname, '..');
const fixture = join(project, 'tests/packed/fixture');
const { name, devDependencies } = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8'));
const mapLibreVersions = ['5.6.1', '5.7.0', '5.24.1', '6.0.0', '6.22.0'];
const viteVersion = '8.4.2';
const npmCommand = process.env.npm_execpath ? [process.execPath, process.env.npm_execpath] : ['npm'];

function npm(args, cwd, capture = false) {
    const [command, ...prefix] = npmCommand;
    return execFileSync(command, [...prefix, ...args], {
        cwd,
        encoding: 'utf8',
        stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    });
}

function prepareConsumer({ directory, tarball, version, kind }) {
    const vite = kind === 'vite';
    const esmMapLibre = version.startsWith('6.');
    cpSync(fixture, directory, { recursive: true });
    const modeSource = readFileSync(join(directory, 'customMode.ts'), 'utf8');
    writeFileSync(join(directory, 'customMode.js'), transformSync(modeSource, {
        loader: 'ts', format: 'esm', target: 'es2020',
    }).code);
    writeFileSync(join(directory, 'package.json'), JSON.stringify({
        name: `packed-${kind}-${version}`,
        private: true,
        type: 'module',
        dependencies: { [name]: `file:../${tarball}`, 'maplibre-gl': version },
        devDependencies: { typescript: devDependencies.typescript, ...(vite ? { vite: viteVersion } : {}) },
        scripts: {
            typecheck: 'tsc --noEmit --strict --target es2020 types.ts ' + (
                vite ? '--module esnext --moduleResolution bundler' : '--module nodenext --skipLibCheck'
            ),
            ...(vite ? { build: 'vite build' } : {}),
        },
    }, null, 2));

    let setup = '';
    if (vite) {
        setup = "import 'maplibre-gl/dist/maplibre-gl.css';\n";
        if (esmMapLibre) {
            setup += "import { setWorkerUrl } from 'maplibre-gl';\n"
                + "import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';\n"
                + "setWorkerUrl(workerUrl);\n";
        }
    } else {
        const dist = './node_modules/maplibre-gl/dist';
        const imports = {
            [name]: `./node_modules/${name}/dist/index.js`,
            [`${name}/headless`]: `./node_modules/${name}/dist/headless.js`,
            'maplibre-gl': esmMapLibre ? `${dist}/maplibre-gl.mjs` : './maplibre-global.js',
        };
        const html = readFileSync(join(directory, 'index.html'), 'utf8');
        const classicScript = esmMapLibre ? '' : `<script src="${dist}/maplibre-gl.js"></script>`;
        writeFileSync(join(directory, 'index.html'), html.replace('<!-- Vanilla dependencies -->',
            `<link rel="stylesheet" href="${dist}/maplibre-gl.css">
            ${classicScript}
            <script type="importmap">${JSON.stringify({ imports })}</script>`));
        if (!esmMapLibre) {
            writeFileSync(join(directory, 'maplibre-global.js'), 'export const { Map, getVersion } = globalThis.maplibregl;\n');
        }
    }
    writeFileSync(join(directory, 'maplibre-setup.js'), setup);
}

async function checkServedApp(browser, root, version) {
    const contentTypes = {
        '.html': 'text/html; charset=utf-8',
        '.js': 'text/javascript',
        '.mjs': 'text/javascript',
        '.css': 'text/css',
    };
    const server = createServer(async (request, response) => {
        try {
            const { pathname } = new URL(request.url, 'http://localhost');
            const file = resolve(root, pathname === '/' ? 'index.html' : `.${decodeURIComponent(pathname)}`);
            const contentType = contentTypes[extname(file)];
            if (file.startsWith(root + sep) && contentType) {
                const body = await readFile(file);
                response.writeHead(200, { 'Content-Type': contentType }).end(body);
                return;
            }
        } catch (error) {
            if (error.code !== 'ENOENT') {
                response.writeHead(500).end();
                return;
            }
        }
        response.writeHead(404).end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
        await checkBrowser(browser, `http://127.0.0.1:${server.address().port}`, version);
    } finally {
        await server[Symbol.asyncDispose]();
    }
}

const workspace = mkdtempSync(join(tmpdir(), 'gpis-draw-pack-'));
try {
    const [{ filename, id }] = JSON.parse(npm(['pack', '--json', '--pack-destination', workspace], project, true));
    const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] });
    try {
        console.log(`Checking ${id} with Chromium ${browser.version()}`);
        for (const version of mapLibreVersions) {
            for (const kind of ['vanilla', 'vite']) {
                const label = `${kind} with MapLibre GL JS ${version}`;
                const directory = join(workspace, `${kind}-${version}`);
                console.log(`\n${label}`);
                try {
                    prepareConsumer({ directory, tarball: filename, version, kind });
                    npm(['install', '--no-audit', '--no-fund'], directory);
                    npm(['ls', '--all', 'maplibre-gl'], directory);
                    npm(['run', 'typecheck'], directory);
                    execFileSync(process.execPath, ['headless.mjs'], { cwd: directory, stdio: 'inherit' });
                    if (kind === 'vite') npm(['run', 'build'], directory);
                    await checkServedApp(browser, kind === 'vite' ? join(directory, 'dist') : directory, version);
                    console.log(`PASS ${label}`);
                } catch (error) {
                    throw new Error(`Packed consumer failed for ${label}`, { cause: error });
                }
            }
        }
    } finally {
        await browser.close();
    }
} finally {
    rmSync(workspace, { recursive: true, force: true });
}
