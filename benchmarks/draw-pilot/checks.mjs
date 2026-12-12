import assert from 'node:assert/strict';
import * as busyScenario from './busy.mjs';
import { editors } from './editors.mjs';
import * as smallScenario from './scenario.mjs';

const { camera, seed, seedInterior, tolerancePx, viewport } = smallScenario;
const terraGuidanceKeys = ['selectionPoint', 'midPoint', 'closingPoint', 'snappingPoint', 'coordinatePoint'];

function checkWorkspace(editor, collection, seeds, targetId) {
    assert.equal(collection.type, 'FeatureCollection');
    let { features } = collection;
    if (editor === 'terra') {
        features = features.filter(feature => feature.geometry.type !== 'Point' ||
            !terraGuidanceKeys.some(key => feature.properties?.[key] === true));
    }
    assert.equal(features.length, seeds.length + Number(targetId !== undefined), 'Unexpected workspace feature count');
    const byId = new Map(features.map(feature => [feature.id, feature]));
    assert.equal(byId.size, features.length, 'Duplicate feature IDs');
    const imported = seeds.map(seed => {
        const feature = byId.get(seed.id);
        assert.equal(feature?.type, 'Feature', `Missing seed feature ${seed.id}`);
        assert.equal(feature.properties.fixture, seed.properties.fixture, `Changed fixture property for ${seed.id}`);
        assert.deepEqual(feature.geometry, seed.geometry, `Changed geometry for ${seed.id}`);
        byId.delete(seed.id);
        return feature;
    });
    if (targetId === undefined) return { imported };
    const target = byId.get(targetId);
    assert.equal(target?.type, 'Feature', `Missing drawn feature ${targetId}`);
    return { imported, target };
}

async function checkTriangle(page, feature, expected) {
    assert.equal(feature.geometry.type, 'Polygon');
    assert.equal(feature.geometry.coordinates.length, 1, 'Expected a single exterior ring');
    const [ring] = feature.geometry.coordinates;
    assert.equal(ring.length, 4, 'Expected three vertices and a closing coordinate');
    assert.deepEqual(ring[0], ring.at(-1), 'The ring must close');
    const vertices = ring.slice(0, -1);
    assert.ok(vertices.every(position => position.length === 2 && position.every(Number.isFinite)), 'Expected finite 2D positions');
    const screen = await page.evaluate(positions => positions.map(pilot.project), vertices);
    const indexes = expected.map(([x, y]) => screen.findIndex(([actualX, actualY]) => Math.hypot(actualX - x, actualY - y) <= tolerancePx));
    assert.ok(!indexes.includes(-1) && new Set(indexes).size === 3,
        `Expected vertices at ${JSON.stringify(expected)}, got ${JSON.stringify(screen)}`);
    return indexes.map(index => vertices[index]);
}

async function visiblePolygon(page, point) {
    await page.waitForFunction(point => pilot.loaded() && pilot.hasPolygon(point), point);
}

async function checkFixture(page, url, editor, busy) {
    await page.goto(`${url}/?editor=${editor}`);
    const browser = await page.evaluate(({ editor, busy }) => initializePilot(editor, busy), { editor, busy });
    assert.equal(browser.maplibre, '6.22.0');
    assert.equal(browser.devicePixelRatio, 1);
    assert.deepEqual(browser.canvas, [viewport.width, viewport.height]);
    assert.match(browser.renderer, /SwiftShader/);
    assert.equal(browser.crossOriginIsolated, busy);
    return browser;
}

async function checkRenderedDrawing(page, features) {
    await page.waitForFunction(() => pilot.loaded());
    const rendered = await page.evaluate(() => pilot.renderedFixtures());
    const expected = features.map(feature => feature.properties.fixture).sort();
    const visible = new Set(rendered);
    assert.equal(rendered.length, expected.length,
        `Expected ${expected.length} visible parcel IDs, got ${rendered.length}. Missing examples: ${expected.filter(id => !visible.has(id)).slice(0, 5)}`);
    assert.deepEqual(rendered, expected, 'Wrong parcels rendered');
    return rendered.length;
}

async function checkMapState(page) {
    assert.deepEqual(await page.evaluate(() => pilot.camera()), camera, 'Map camera moved during the interaction');
    assert.deepEqual(await page.evaluate(() => pilot.mapErrors), []);
}

async function workflow(page, url, editor, { preflight, busy, captureMemory }) {
    const { clicks, drag, drawnInterior, editedInterior, renderProbe } = busy ? busyScenario : smallScenario;
    const seeds = busy ? busyScenario.createBusyDrawing() : [seed];
    const browser = await checkFixture(page, url, editor, busy);
    if (busy) await checkRenderedDrawing(page, seeds);
    else await visiblePolygon(page, await page.evaluate(point => pilot.project(point), seedInterior));
    const initial = checkWorkspace(editor, await page.evaluate(() => pilot.read()), seeds);
    assert.equal(await page.evaluate(point => pilot.hasPolygon(point), drawnInterior), false, 'Draw area already occupied');

    await page.evaluate(async () => {
        await pilot.startDrawing();
        pilot.focusCanvas();
    });
    for (const [index, point] of clicks.entries()) {
        await page.mouse.click(...point);
        if (editor === 'geoman') await page.waitForFunction(count => pilot.draftCount() === count, index + 1);
    }
    assert.deepEqual(await page.evaluate(() => pilot.createdIds), [], 'Polygon committed before the finish input');

    let unsupported;
    if (editors[editor].finish === 'Enter') {
        await page.keyboard.press('Enter');
    } else {
        if (preflight) {
            await page.keyboard.press('Enter');
            const probe = await page.evaluate(async () => ({
                api: await pilot.finishDraft(),
                draftCount: pilot.draftCount(),
                created: pilot.createdIds.length,
            }));
            assert.deepEqual(probe, { api: { ok: false, reason: 'unsupported_shape' }, draftCount: 3, created: 0 });
            unsupported = { nativePolygonEnter: 'draft remained open', finishApi: probe.api.reason };
        }
        await page.mouse.click(...clicks[0]);
    }

    await page.waitForFunction(() => pilot.createdIds.length > 0);
    await visiblePolygon(page, drawnInterior);
    const [targetId] = await page.evaluate(() => pilot.createdIds);
    assert.ok(typeof targetId === 'string' || typeof targetId === 'number', 'Missing native create feature ID');
    const { target: created, imported: importedAfterCreate } = checkWorkspace(editor, await page.evaluate(() => pilot.read()), seeds, targetId);
    const before = await checkTriangle(page, created, clicks);
    if (busy) assert.deepEqual(importedAfterCreate, initial.imported, 'Creation changed imported parcels');
    assert.equal(await page.evaluate(point => pilot.hasPolygon(point), editedInterior), false, 'Edit probe already covered');
    if (busy) {
        assert.equal(await page.evaluate(point => pilot.hasPolygon(point), renderProbe), false, 'Final-move render probe already covered');
    }

    await page.evaluate(id => pilot.startEditing(id), targetId);
    const start = clicks[drag.vertexIndex];
    await page.waitForFunction(point => pilot.hasVertex(point), start);
    await page.mouse.move(...start);
    await page.evaluate(() => pilot.startDragObservation());
    await page.mouse.down();
    await page.mouse.move(...drag.destination, { steps: drag.steps });
    const render = busy ? await page.evaluate(() => pilot.waitForFinalRender()) : undefined;
    await page.mouse.up();

    await page.waitForFunction(() => pilot.edits.length > 0);
    const { createdIds, edits } = await page.evaluate(() => ({ createdIds: pilot.createdIds, edits: pilot.edits }));
    assert.deepEqual(createdIds, [targetId], 'Expected exactly one native create event');
    assert.deepEqual(edits.map(edit => edit.id), [targetId], 'Expected one completed edit of the drawn feature');
    const sample = edits[0];
    assert.equal(sample.moves, drag.steps, 'Unexpected number of trusted drag moves');
    const renderMarkers = render ? [render.renderedAtMs, render.queryFinishedAtMs] : [];
    const markers = [sample.down, sample.endpoint, ...renderMarkers, sample.up, sample.event, sample.inspected];
    assert.ok(markers.every((time, index) => Number.isFinite(time) && (index === 0 || time >= markers[index - 1])),
        'Expected the trusted drag, qualifying render, and native edit completion in order');
    const moved = clicks.with(drag.vertexIndex, drag.destination);
    const { target: edited, imported: importedAfterEdit } = checkWorkspace(editor, sample.snapshot, seeds, targetId);
    const after = await checkTriangle(page, edited, moved);
    assert.deepEqual(after.filter((_, i) => i !== drag.vertexIndex), before.filter((_, i) => i !== drag.vertexIndex),
        'Only the dragged vertex may move');
    await visiblePolygon(page, editedInterior);
    const { target: persisted, imported: persistedImports } = checkWorkspace(editor, await page.evaluate(() => pilot.read()), seeds, targetId);
    assert.deepEqual(persisted.geometry, edited.geometry, 'The settled edit must match the snapshot from the completion event');
    if (busy) {
        assert.deepEqual(importedAfterEdit, initial.imported, 'The completed edit changed imported parcels');
        assert.deepEqual(persistedImports, initial.imported, 'Imported parcels changed after the edit settled');
        await visiblePolygon(page, renderProbe);
        await checkRenderedDrawing(page, seeds);
        const eventCounts = await page.evaluate(() => [pilot.createdIds.length, pilot.edits.length]);
        assert.deepEqual(eventCounts, [1, 1], 'Unexpected additional native create or edit events');
    }
    await checkMapState(page);

    const memory = captureMemory ? await captureMemory(page) : undefined;
    return {
        browser, unsupported, created, edited, memory,
        latency: {
            ...(render
                ? { dragEndpointToRenderMs: render.renderedAtMs - sample.endpoint }
                : { dragEndpointToGeoJsonMs: sample.inspected - sample.endpoint }),
            pointerReleaseToGeoJsonMs: sample.inspected - sample.up,
        },
        render: render && {
            ...render,
            finalMoveAtMs: sample.endpoint,
            pointerReleaseAtMs: sample.up,
            nativeEditAtMs: sample.event,
            geoJsonReadAtMs: sample.inspected,
            renderQueries: sample.renderQueries,
            renderQueryTotalMs: sample.renderQueryMs,
        },
    };
}

async function withFixturePage(browser, url, busy, check) {
    const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
    const errors = [];
    let timer;
    try {
        await context.route('**/*', route => {
            if (new URL(route.request().url()).origin === url) return route.continue();
            errors.push(`Unexpected request: ${route.request().url()}`);
            return route.abort();
        });
        const page = await context.newPage();
        page.setDefaultTimeout(busy ? 12000 : 5000);
        page.on('pageerror', error => errors.push(error.message));
        page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
        page.on('response', response => {
            if (response.status() >= 400) errors.push(`${response.status()} ${new URL(response.url()).pathname}`);
        });
        const timeoutSeconds = busy ? 45 : 20;
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`Trial exceeded ${timeoutSeconds} seconds`)), timeoutSeconds * 1000);
        });
        const result = await Promise.race([check(page), timeout]);
        assert.deepEqual(errors, []);
        return result;
    } catch (error) {
        throw new Error([error.stack ?? error.message, ...errors].join('\n'), { cause: error });
    } finally {
        clearTimeout(timer);
        await context.close();
    }
}

export function checkEditor(browser, url, editor, { preflight, busy = false, captureMemory }) {
    return withFixturePage(browser, url, busy, page => workflow(page, url, editor, { preflight, busy, captureMemory }));
}

export function checkMapLibre(browser, url, captureMemory) {
    return withFixturePage(browser, url, true, async page => {
        const viewport = await checkFixture(page, url, 'maplibre', true);
        const visiblePolygons = await checkRenderedDrawing(page, busyScenario.createMapLibreBaseline());
        await visiblePolygon(page, busyScenario.renderProbe);
        await checkMapState(page);
        const memory = await captureMemory(page);
        return { browser: viewport, visiblePolygons, memory };
    });
}
