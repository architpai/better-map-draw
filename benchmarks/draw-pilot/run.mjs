import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { arch, availableParallelism, cpus, loadavg, platform, release, tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import * as busyScenario from './busy.mjs';
import { checkEditor, checkMapLibre } from './checks.mjs';
import { editors } from './editors.mjs';
import { memoryMetric, probePageMemory, sampleBrowserRss } from './memory.mjs';
import { camera, clicks, drag, featureCollection, seed, style, tolerancePx, viewport } from './scenario.mjs';

const directory = fileURLToPath(new URL('.', import.meta.url));
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const candidate = readJson(join(directory, 'package-lock.json')).packages['node_modules/better-map-draw'];
const archive = candidate.resolved.slice('file:'.length);
const order = [
    ['gpis', 'terra', 'geoman'],
    ['terra', 'geoman', 'gpis'],
    ['geoman', 'gpis', 'terra'],
    ['geoman', 'terra', 'gpis'],
    ['terra', 'gpis', 'geoman'],
    ['gpis', 'geoman', 'terra'],
];
const memoryRotation = [
    ['maplibre', 'gpis', 'geoman', 'terra'],
    ['gpis', 'terra', 'maplibre', 'geoman'],
    ['terra', 'geoman', 'gpis', 'maplibre'],
    ['geoman', 'maplibre', 'terra', 'gpis'],
];
const memoryOrder = [...memoryRotation, ...memoryRotation.map(round => round.toReversed())];
const launchArgs = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];

function installDependencies(workspace, tarball) {
    const bytes = readFileSync(tarball);
    const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
    assert.equal(integrity, candidate.integrity, 'Release tarball does not match the pilot lockfile');
    writeFileSync(join(workspace, archive), bytes);
    for (const file of ['package.json', 'package-lock.json', 'browser.mjs', 'editors.mjs', 'scenario.mjs', 'busy.mjs']) {
        copyFileSync(join(directory, file), join(workspace, file));
    }
    const stdio = ['ignore', 2, 2];
    execFileSync('npm', ['ci', '--include=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: workspace, stdio });
    execFileSync(process.execPath, [join(workspace, 'node_modules/playwright/cli.js'), 'install', 'chromium', '--only-shell'], {
        cwd: workspace, stdio,
    });
    return createHash('sha256').update(bytes).digest('hex');
}

function installedVersions(workspace) {
    const lock = readJson(join(workspace, 'package-lock.json'));
    return Object.fromEntries(Object.keys(lock.packages[''].devDependencies).map(name => {
        const path = `node_modules/${name}`;
        const { version } = readJson(join(workspace, path, 'package.json'));
        assert.equal(version, lock.packages[path].version, `Unexpected installed version of ${name}`);
        return [name, version];
    }));
}

async function serveFixture(workspace, esbuild, busy) {
    const outdir = join(workspace, 'site');
    const { outputFiles } = await esbuild.build({
        entryPoints: [join(workspace, 'browser.mjs')],
        absWorkingDir: workspace,
        outdir,
        write: false,
        bundle: true,
        minify: true,
        splitting: true,
        format: 'esm',
        target: 'chrome160',
        define: { 'process.env.NODE_ENV': '"production"' },
    });
    const files = new Map(outputFiles.map(file => [`/${relative(outdir, file.path)}`, [file.contents, 'text/javascript']]));
    const maplibre = join(workspace, 'node_modules/maplibre-gl/dist');
    const geoman = join(workspace, 'node_modules/@geoman-io/maplibre-geoman-free/dist');
    for (const [name, path, type] of [
        ['maplibre-gl-worker.mjs', maplibre, 'text/javascript'],
        ['maplibre-gl-shared.mjs', maplibre, 'text/javascript'],
        ['maplibre-gl.css', maplibre, 'text/css'],
        ['maplibre-geoman.css', geoman, 'text/css'],
    ]) {
        files.set(`/${name}`, [readFileSync(join(path, name)), type]);
    }

    const isolation = busy ? {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
    } : {};
    const server = createServer((request, response) => {
        const url = new URL(request.url, 'http://127.0.0.1');
        if (url.pathname === '/') {
            const geomanCss = url.searchParams.get('editor') === 'geoman' ? '<link rel="stylesheet" href="/maplibre-geoman.css">' : '';
            response.writeHead(200, { ...isolation, 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html>
                <html lang="en"><meta charset="utf-8"><title>Draw pilot</title>
                <link rel="icon" href="data:,"><link rel="stylesheet" href="/maplibre-gl.css">${geomanCss}
                <style>body { margin: 0; } #map { position: fixed; inset: 0; }</style>
                <div id="map"></div><script type="module" src="/browser.js"></script></html>`);
        } else if (files.has(url.pathname)) {
            const [bytes, type] = files.get(url.pathname);
            response.writeHead(200, { ...isolation, 'Content-Type': type }).end(bytes);
        } else {
            response.writeHead(404).end();
        }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return server;
}

function summarize(values) {
    const samples = values.toSorted((a, b) => a - b);
    const middle = Math.floor(samples.length / 2);
    const median = samples.length % 2 ? samples[middle] : (samples[middle - 1] + samples[middle]) / 2;
    return { samples: samples.length, median, min: samples[0], max: samples.at(-1) };
}

async function runComparison(runTrial, { timings, memory, smoke, rounds }) {
    const cases = memory ? { maplibre: {}, ...editors } : editors;
    let browserFixture;
    async function attempt(editor, round) {
        try {
            const result = await runTrial(editor, round === 0);
            browserFixture ??= result.browser;
            assert.deepEqual(result.browser, browserFixture, 'Browser fixture differed between trials');
            console.error(`PASS ${editor} ${round === 0 ? 'preflight' : `round ${round}`}`);
            return {
                editor, round, status: 'passed',
                ...(round === 0 ? { created: result.created, edited: result.edited, unsupported: result.unsupported } : {}),
                ...(result.visiblePolygons ? { visiblePolygons: result.visiblePolygons } : {}),
                ...(memory ? { memory: result.memory } : {}),
                ...(timings && round > 0 ? { latency: result.latency } : {}),
                ...((timings || smoke) && !memory && result.render ? { render: result.render } : {}),
            };
        } catch (error) {
            console.error(`FAIL ${editor} ${round === 0 ? 'preflight' : `round ${round}`}\n${error.message}`);
            return { editor, round, status: 'failed', error: error.message };
        }
    }

    const loadBeforePreflight = loadavg();
    const preflight = [];
    for (const editor of Object.keys(cases)) preflight.push(await attempt(editor, 0));

    const loadBeforeTrials = loadavg();
    const trials = [];
    if (preflight.every(result => result.status === 'passed')) {
        for (const [index, round] of rounds.entries()) {
            for (const editor of round) trials.push(await attempt(editor, index + 1));
        }
    }
    const failed = [...preflight, ...trials].filter(result => result.status === 'failed').length;
    const baseline = new Map(trials.filter(trial => trial.editor === 'maplibre' && trial.status === 'passed')
        .map(trial => [trial.round, trial.memory.rssKiB]));
    const summary = Object.fromEntries(Object.keys(cases).map(editor => {
        const group = trials.filter(result => result.editor === editor);
        const passed = group.filter(result => result.status === 'passed').length;
        let metrics;
        if (failed === 0 && group.length > 0) {
            if (timings) {
                metrics = { latency: Object.fromEntries(Object.keys(group[0].latency)
                    .map(metric => [metric, summarize(group.map(trial => trial.latency[metric]))])) };
            } else if (memory) {
                metrics = {
                    memory: {
                        rssKiB: summarize(group.map(trial => trial.memory.rssKiB)),
                        ...(editor === 'maplibre' ? {} : {
                            aboveMapLibreRssKiB: summarize(group.map(trial => trial.memory.rssKiB - baseline.get(trial.round))),
                        }),
                    },
                };
            }
        }
        return [editor, {
            ...cases[editor],
            preflight: preflight.find(result => result.editor === editor).status,
            attempted: group.length,
            passed,
            failed: group.length - passed,
            ...metrics,
        }];
    }));

    return { browserFixture, loadBeforePreflight, loadBeforeTrials, loadAfterTrials: loadavg(), preflight, trials, summary, failed };
}

async function main() {
    const { values: { tarball, timings, memory, smoke, workload, help } } = parseArgs({
        options: {
            tarball: { type: 'string' }, timings: { type: 'boolean' }, memory: { type: 'boolean' },
            smoke: { type: 'boolean' }, workload: { type: 'string', default: 'two-polygon' }, help: { type: 'boolean' },
        },
    });
    if (help) {
        console.log('Usage: node benchmarks/draw-pilot/run.mjs --tarball /path/to/better-map-draw-0.1.0-beta.1.tgz [--workload busy] [--timings | --memory] [--smoke]');
        return;
    }
    assert.ok(tarball, 'Pass the release candidate path with --tarball');
    assert.ok(['two-polygon', 'busy'].includes(workload), `Unknown workload ${workload}`);
    const busy = workload === 'busy';
    assert.ok(busy || !(memory || smoke), '--memory and --smoke require --workload busy');
    assert.ok(!(timings && (memory || smoke)), '--timings runs the full latency comparison by itself');
    const rounds = smoke ? [] : memory ? memoryOrder : order;
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'gpis-draw-pilot-')));
    try {
        const sha256 = installDependencies(workspace, tarball);
        const require = createRequire(join(workspace, 'package.json'));
        const { chromium } = require('playwright');
        const versions = installedVersions(workspace);
        const { browsers } = readJson(join(workspace, 'node_modules/playwright-core/browsers.json'));
        const { revision, browserVersion } = browsers.find(browser => browser.name === 'chromium-headless-shell');
        const server = await serveFixture(workspace, require('esbuild'), busy);
        try {
            const url = `http://127.0.0.1:${server.address().port}`;
            const options = { timings, memory, smoke, rounds };
            async function inBrowser(run) {
                const browser = await chromium.launch({ headless: true, args: launchArgs });
                try {
                    assert.equal(browser.version(), browserVersion);
                    return await run(browser);
                } finally {
                    await browser.close();
                }
            }
            const probe = memory ? await inBrowser(browser => checkMapLibre(browser, url, probePageMemory)) : undefined;
            const result = memory
                ? await runComparison((editor, preflight) => inBrowser(browser => {
                    const captureMemory = page => sampleBrowserRss(browser, page);
                    if (editor === 'maplibre') return checkMapLibre(browser, url, captureMemory);
                    return checkEditor(browser, url, editor, { preflight, busy, captureMemory });
                }), options)
                : await inBrowser(browser => runComparison((editor, preflight) => checkEditor(browser, url, editor, { preflight, busy }), options));
            const fixture = {
                viewport, camera, style, tolerancePx,
                ...(busy ? describeBusyDrawing() : { seed, clicks, drag }),
            };
            console.log(JSON.stringify({
                mode: memory ? 'memory' : timings ? 'timings' : 'correctness',
                ...(busy ? { workload, smoke: Boolean(smoke) } : {}),
                release: { tarball: resolve(tarball), sha256 },
                versions,
                chromium: { version: browserVersion, revision, headless: true, launchArgs },
                host: { platform: platform(), release: release(), arch: arch(), cpu: cpus()[0]?.model, cores: availableParallelism(), node: process.version },
                fixture,
                order: rounds,
                ...(memory ? { memoryMetric, isolatedPageMemoryProbe: probe.memory } : {}),
                ...result,
            }, null, 2));
            if (result.failed) process.exitCode = 1;
        } finally {
            await server[Symbol.asyncDispose]();
        }
    } finally {
        rmSync(workspace, { recursive: true, force: true });
    }
}

function describeBusyDrawing() {
    const features = busyScenario.createBusyDrawing();
    const vertices = features.reduce((sum, feature) => sum + feature.geometry.coordinates[0].length - 1, 0);
    return {
        importedPolygons: features.length,
        importedVertices: vertices,
        finalPolygons: features.length + 1,
        finalVertices: vertices + busyScenario.clicks.length,
        importSha256: createHash('sha256').update(JSON.stringify(featureCollection(features))).digest('hex'),
        clicks: busyScenario.clicks,
        drag: busyScenario.drag,
        drawnInterior: busyScenario.drawnInterior,
        editedInterior: busyScenario.editedInterior,
        renderProbe: busyScenario.renderProbe,
    };
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
