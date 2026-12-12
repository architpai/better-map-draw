import assert from 'node:assert/strict';
import { checkCustomMode } from './customMode.mjs';
import { checkEditIntegrity } from './editIntegrity.mjs';
import { checkFreehandMouse, checkFreehandTouch } from './freehand.mjs';
import { checkKeyboardInput } from './keyboard.mjs';
import { checkLassoMouse, checkLassoTouch } from './lasso.mjs';
import { checkPlacement } from './placement.mjs';
import { checkSharedVertices } from './sharedVertices.mjs';
import { checkTouchInput } from './touch.mjs';
import { checkTraceMouse, checkTraceTouch } from './trace.mjs';

async function waitForRendered(page, sources, background) {
    await page.waitForFunction(({ sources, background }) => {
        const map = window.fixture?.map;
        if (!map?.loaded()) return false;
        if (background && map.getPaintProperty('host-background', 'background-color') !== background) return false;
        const rendered = map.queryRenderedFeatures();
        return sources.every(([source, type]) => rendered.some(feature =>
            feature.source === source && feature.geometry.type === type
        ));
    }, { sources, background });
}

async function removeEditor(page) {
    const state = await page.evaluate(() => {
        const { map, control } = window.fixture;
        const { sources, layers } = map.getStyle();
        const hostSources = Object.keys(sources).filter(id => !id.startsWith('primary'))
            .map(id => [id, map.getSource(id)]);
        const hostLayers = layers.map(layer => layer.id).filter(id => !id.startsWith('primary'))
            .map(id => [id, map.getLayer(id)]);

        map.removeControl(control);
        const after = map.getStyle();
        return {
            sources: Object.keys(after.sources).filter(id => id.startsWith('primary')),
            layers: after.layers.filter(layer => layer.id.startsWith('primary')),
            sourcesPreserved: hostSources.every(([id, resource]) => map.getSource(id) === resource),
            layersPreserved: hostLayers.every(([id, resource]) => map.getLayer(id) === resource),
            scrollZoom: map.scrollZoom.isEnabled(),
            dragPan: map.dragPan.isEnabled(),
            boxZoom: map.boxZoom.isEnabled(),
        };
    });
    assert.deepEqual(state, {
        sources: [], layers: [], sourcesPreserved: true, layersPreserved: true,
        scrollZoom: false, dragPan: true, boxZoom: true,
    });
    assert.equal(await page.getByRole('group', { name: 'Drawing tools' }).count(), 0);
}

async function drag(page, start, end) {
    await page.mouse.move(...start);
    await page.mouse.down();
    await page.mouse.move(...end, { steps: 8 });
    await page.mouse.up();
}

async function checkCombinePolygons(page, { touch }) {
    const toolbar = page.getByRole('group', { name: 'Drawing tools' });
    const tool = name => toolbar.getByRole('button', { name, exact: true });
    const activate = name => touch ? tool(name).tap() : tool(name).click();
    const pick = ([x, y]) => touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y);
    const read = () => page.evaluate(() => window.fixture.primary.getAll().features);
    const waitForParts = (left, right) => page.waitForFunction(ids => {
        const { map } = window.fixture;
        return map.loaded() && [[280, 260], [470, 260]].every((point, index) =>
            map.queryRenderedFeatures(point).some(feature => feature.source === 'primary' &&
                feature.layer.type === 'fill' && feature.properties.id === ids[index]));
    }, [left, right]);
    const originals = await page.evaluate(() => {
        const { map, primary } = window.fixture;
        map.jumpTo({ center: [0, 0], zoom: 14 });
        primary.changeMode('simple_select').deleteAll().setSingleFeatureMode(false).setSnapEnabled(false);
        for (const [id, x] of [['left', 240], ['right', 430]]) {
            const ring = [[x, 220], [x, 300], [x + 80, 300], [x + 80, 220], [x, 220]].map(point => {
                const lngLat = map.unproject(point).toArray();
                return id === 'right' ? [...lngLat, 27] : lngLat;
            });
            primary.add({ type: 'Feature', id, properties: { name: id }, geometry: { type: 'Polygon', coordinates: [ring] } });
        }
        primary.clearHistory();
        return primary.getAll().features;
    });

    await waitForParts('left', 'right');
    const combine = tool('Combine polygons');
    assert.equal(await combine.isDisabled(), true);
    await activate('Box select');
    await pick([195, 180]);
    await pick([550, 340]);
    assert.equal(await combine.isEnabled(), true);
    await activate('Combine polygons');

    const combined = [{ ...originals[0], geometry: {
        type: 'MultiPolygon', coordinates: originals.map(feature => feature.geometry.coordinates),
    } }];
    assert.deepEqual(await read(), combined);
    assert.deepEqual(await page.evaluate(() => window.fixture.primary.getSelectedIds()), ['left']);
    assert.equal(await combine.isDisabled(), true);
    await waitForParts('left', 'left');

    assert.equal(await page.evaluate(() => window.fixture.primary.undo()), true);
    assert.deepEqual(await read(), originals);
    assert.equal(await page.evaluate(() => window.fixture.primary.canUndo()), false);
    await waitForParts('left', 'right');
    assert.equal(await page.evaluate(() => window.fixture.primary.redo()), true);
    assert.deepEqual(await read(), combined);
    await waitForParts('left', 'left');

    await pick([470, 260]);
    await page.waitForFunction(() => {
        const { map, primary } = window.fixture;
        return primary.getMode() === 'direct_select' && map.loaded() &&
            map.queryRenderedFeatures([430, 220]).some(feature => feature.source === 'primary' &&
                feature.properties.parent === 'left' && feature.properties.coord_path === '1.0.0');
    });
    await pick([430, 220]);
    await pick([416, 197]);
    const edited = await read();
    assert.deepEqual(edited.map(({ id }) => id), ['left']);
    assert.equal(edited[0].geometry.type, 'MultiPolygon');
    const [left, [right]] = edited[0].geometry.coordinates;
    assert.deepEqual(left, originals[0].geometry.coordinates);
    assert.deepEqual(right.slice(1, -1), originals[1].geometry.coordinates[0].slice(1, -1));
    assert.deepEqual(right[0], right.at(-1));
    assert.equal(right[0][2], 27);
    const error = await page.evaluate(coordinate => window.fixture.map.project(coordinate.slice(0, 2)).dist({ x: 416, y: 197 }), right[0]);
    assert.ok(error < 1, `Second-part vertex is ${error} CSS pixels from its destination`);

    const transformed = await page.evaluate(() => {
        const { map, primary, createEditSession } = window.fixture;
        primary.changeMode('simple_select', { featureIds: ['left'] });
        const session = createEditSession(primary.getAll());
        const transform = { pivot: [0.001, -0.001], rotationDegrees: 37, scale: 1.25 };
        const camera = { bearing: map.getBearing(), pitch: map.getPitch(), zoom: map.getZoom() };
        map.jumpTo({ bearing: 40, pitch: 45, zoom: 13 });
        const committed = primary.transformSelectedFeatures(transform);
        const result = session.apply([{ kind: 'transform', id: 'left', transform }]);
        map.jumpTo(camera);
        return { committed, result, editor: primary.getAll(), headless: session.getAll() };
    });
    assert.equal(transformed.committed, true);
    assert.deepEqual(transformed.result, { kind: 'committed' });
    assert.deepEqual(transformed.editor, transformed.headless);
    assert.notDeepEqual(transformed.editor.features, edited);
}

async function checkCutPolygon(page) {
    const toolbar = page.getByRole('group', { name: 'Drawing tools' });
    const cut = toolbar.getByRole('button', { name: 'Cut polygon', exact: true });
    const renderedAtCenter = ids => page.waitForFunction(expected => {
        const { map } = window.fixture;
        const ids = map.queryRenderedFeatures(map.project([0, 0])).filter(feature =>
            feature.source === 'primary' && feature.layer.type === 'fill').map(feature => feature.properties.id);
        return map.loaded() && JSON.stringify([...new Set(ids)].sort()) === JSON.stringify(expected);
    }, ids);

    const original = await page.evaluate(() => {
        const { map, primary } = window.fixture;
        map.jumpTo({ center: [0, 0], zoom: 14 });
        primary.changeMode('simple_select').deleteAll();
        const square = (id, size) => ({
            type: 'Feature', id, properties: { name: id },
            geometry: { type: 'Polygon', coordinates: [[
                [-size, -size], [size, -size], [size, size], [-size, size], [-size, -size],
            ]] },
        });
        const initial = { type: 'FeatureCollection', features: [square('cutter', 0.002), square('subject', 0.006)] };
        primary.add(initial);
        primary.clearHistory().select('subject');
        return initial;
    });
    await renderedAtCenter(['cutter', 'subject']);
    assert.equal(await cut.isDisabled(), true);
    await page.evaluate(() => window.fixture.primary.select(['subject', 'cutter']));
    assert.equal(await cut.isEnabled(), true);
    assert.equal(await toolbar.getByRole('status').textContent(), 'Cut "subject" using "cutter".');
    await cut.click();
    await renderedAtCenter(['cutter']);

    const expected = { ...original, features: [original.features[0], {
        ...original.features[1], geometry: {
            type: 'Polygon', coordinates: [original.features[1].geometry.coordinates[0],
                original.features[0].geometry.coordinates[0].toReversed()],
        },
    }] };
    assert.deepEqual(await page.evaluate(() => window.fixture.primary.getAll()), expected);
    assert.equal(await page.evaluate(() => window.fixture.primary.undo()), true);
    assert.deepEqual(await page.evaluate(() => window.fixture.primary.getAll()), original);
    assert.equal(await page.evaluate(() => window.fixture.primary.canUndo()), false);
    assert.equal(await page.evaluate(() => window.fixture.primary.redo()), true);
    assert.deepEqual(await page.evaluate(() => window.fixture.primary.getAll()), expected);
}

async function checkSplitPolygon(page) {
    const toolbar = page.getByRole('group', { name: 'Drawing tools' });
    const split = toolbar.getByRole('button', { name: 'Split polygon', exact: true });
    const original = await page.evaluate(() => {
        const { map, primary } = window.fixture;
        map.jumpTo({ center: [0, 0], zoom: 14 });
        primary.changeMode('simple_select').deleteAll();
        const initial = { type: 'FeatureCollection', features: [{
            type: 'Feature', id: 'survey-line', properties: {},
            geometry: { type: 'LineString', coordinates: [[-0.006, 0], [0.006, 0]] },
        }, {
            type: 'Feature', id: 'parcel', properties: { name: 'original' },
            geometry: { type: 'Polygon', coordinates: [[
                [-0.006, -0.006], [0.006, -0.006], [0.006, 0.006], [-0.006, 0.006], [-0.006, -0.006],
            ]] },
        }] };
        primary.add(initial);
        primary.clearHistory().select('survey-line');
        return initial;
    });
    assert.equal(await split.isDisabled(), true);
    await page.evaluate(() => window.fixture.primary.select(['survey-line', 'parcel']));
    assert.equal(await split.isEnabled(), true);
    await split.click();

    const state = await page.evaluate(() => {
        const { primary } = window.fixture;
        return { data: primary.getAll(), selected: primary.getSelectedIds() };
    });
    const [, , right] = state.data.features;
    assert.match(right.id, /^gpis-draw-/);
    assert.deepEqual(state.selected, ['parcel', right.id]);
    assert.equal(await split.isDisabled(), true);
    assert.deepEqual(state.data.features, [original.features[0], {
        ...original.features[1],
        geometry: { type: 'Polygon', coordinates: [[
            [-0.006, 0], [0.006, 0], [0.006, 0.006], [-0.006, 0.006], [-0.006, 0],
        ]] },
    }, {
        ...original.features[1], id: right.id,
        geometry: { type: 'Polygon', coordinates: [[
            [-0.006, -0.006], [0.006, -0.006], [0.006, 0], [-0.006, 0], [-0.006, -0.006],
        ]] },
    }]);
    await page.waitForFunction(([leftId, rightId]) => {
        const { map } = window.fixture;
        return map.loaded() && [[0.003, leftId], [-0.003, rightId]].every(([latitude, id]) =>
            map.queryRenderedFeatures(map.project([0, latitude])).some(feature =>
                feature.source === 'primary' && feature.layer.type === 'fill' && feature.properties.id === id));
    }, state.selected);
    assert.equal(await page.evaluate(() => window.fixture.primary.undo()), true);
    assert.deepEqual(await page.evaluate(() => window.fixture.primary.getAll()), original);
    assert.equal(await page.evaluate(() => window.fixture.primary.canUndo()), false);
    assert.equal(await page.evaluate(() => window.fixture.primary.redo()), true);
    assert.deepEqual(await page.evaluate(() => window.fixture.primary.getAll()), state.data);
}

async function checkMergePolygons(page) {
    const toolbar = page.getByRole('group', { name: 'Drawing tools' });
    const merge = toolbar.getByRole('button', { name: 'Merge polygons', exact: true });
    const before = await page.evaluate(() => {
        const { map, primary } = window.fixture;
        map.jumpTo({ center: [0, 0], zoom: 14 });
        primary.changeMode('simple_select').deleteAll().setSingleFeatureMode(false);
        const polygon = (id, west, east) => ({
            type: 'Feature', id, properties: { name: id }, geometry: { type: 'Polygon', coordinates: [[
                [west, -0.004], [east, -0.004], [east, 0.004], [west, 0.004], [west, -0.004],
            ]] },
        });
        const initial = { type: 'FeatureCollection', features: [polygon('west', -0.006, 0.002), polygon('east', -0.002, 0.006)] };
        primary.add(initial);
        primary.clearHistory().select('east');
        return initial;
    });
    assert.equal(await merge.isDisabled(), true);
    await page.evaluate(() => window.fixture.primary.select(['east', 'west']).setSingleFeatureMode(true));
    assert.equal(await merge.isDisabled(), true);
    await page.evaluate(() => window.fixture.primary.setSingleFeatureMode(false));
    assert.equal(await merge.isEnabled(), true);
    await merge.click();

    const after = await page.evaluate(() => {
        const { map, primary } = window.fixture;
        return { data: primary.getAll(), selected: primary.getSelectedIds(), focused: document.activeElement === map.getCanvas() };
    });
    assert.deepEqual(after, {
        data: { type: 'FeatureCollection', features: [{ ...before.features[0], geometry: { type: 'Polygon', coordinates: [[
            [-0.006, -0.004], [0.006, -0.004], [0.006, 0.004], [-0.006, 0.004], [-0.006, -0.004],
        ]] } }] },
        selected: ['west'], focused: true,
    });
    assert.equal(await merge.isDisabled(), true);
    await page.waitForFunction(() => {
        const { map } = window.fixture;
        return map.loaded() && map.queryRenderedFeatures(map.project([0.005, 0])).some(feature =>
            feature.source === 'primary' && feature.layer.type === 'fill' && feature.properties.id === 'west');
    });
    assert.equal(await page.evaluate(() => window.fixture.primary.undo()), true);
    assert.deepEqual(await page.evaluate(() => window.fixture.primary.getAll()), before);
    assert.equal(await page.evaluate(() => window.fixture.primary.canUndo()), false);
    assert.equal(await page.evaluate(() => window.fixture.primary.redo()), true);
    assert.deepEqual(await page.evaluate(() => window.fixture.primary.getAll()), after.data);
}

async function checkSplit(page) {
    const result = await page.evaluate(() => {
        const { map, primary } = window.fixture;
        primary.changeMode('simple_select').deleteAll().setSingleFeatureMode(true);
        const original = {
            type: 'Feature', id: 'split-original', properties: { name: 'original' },
            geometry: { type: 'LineString', coordinates: [[-0.004, 0], [0.004, 0]] },
        };
        primary.add(original);
        primary.clearHistory().select(original.id);

        const events = [];
        const observe = (channel, { type, features }) => events.push({
            channel, type, features: features.map(({ id }) => id),
            stored: primary.getAll().features.map(({ id }) => id), selected: primary.getSelectedIds(),
        });
        const onEditorEvent = event => observe('editor', event);
        map.once('draw.delete', event => {
            observe('map', event);
            throw new Error('Packed split map listener failed');
        });
        map.once('draw.create', event => observe('map', event));
        primary.on('draw.delete', onEditorEvent).on('draw.create', onEditorEvent);
        const ids = primary.splitLineAtPoint(original.id, 0, 0);
        primary.off('draw.delete', onEditorEvent).off('draw.create', onEditorEvent);

        return { ids, events, features: primary.getAll().features, single: primary.getSingleFeatureMode() };
    });
    assert.equal(result.ids?.length, 2);
    assert.equal(result.single, true);
    assert.deepEqual(result.features.map(({ id }) => id), result.ids);
    const [first, second] = result.features.map(({ geometry }) => geometry.coordinates);
    assert.deepEqual(first[1], second[0]);
    assert.ok(Math.abs(first[1][0]) < 0.000001);
    assert.deepEqual(result.events, [
        ['map', 'draw.delete', ['split-original']],
        ['editor', 'draw.delete', ['split-original']],
        ['map', 'draw.create', result.ids],
        ['editor', 'draw.create', result.ids],
    ].map(([channel, type, features]) => ({ channel, type, features, stored: result.ids, selected: [] })));
}

const hostAndSecondary = [['host-reference', 'Point'], ['secondary', 'Point']];

async function checkReferenceFeatures(page) {
    const coordinates = [0.0043210123456, -0.00123456789];
    const background = '#1a2926';
    const position = await page.evaluate(({ coordinates, background }) => {
        const { map, primary, makeStyle } = window.fixture;
        primary.changeMode('simple_select').deleteAll().clearHistory().setSnapOptions({
            mode: 'normal',
            targets: 'vertices',
            distance: 12,
            referenceFeatures: {
                type: 'FeatureCollection', features: [{
                    type: 'Feature', id: 'app-reference', properties: null,
                    geometry: { type: 'Point', coordinates },
                }],
            },
        });
        const style = makeStyle(background);
        map.setStyle({ ...style, sources: {}, layers: style.layers.filter(layer => layer.type === 'background') }, { diff: false });
        map.jumpTo({ center: [0, 0], zoom: 14 });
        const { x, y } = map.project(coordinates);
        return [x + 7, y + 1];
    }, { coordinates, background });

    await waitForRendered(page, [['secondary', 'Point']], background);
    assert.deepEqual(await page.evaluate(position => {
        const { map, primary } = window.fixture;
        const match = primary.querySnapTarget(position);
        return {
            hasHostLayer: Boolean(map.getLayer('host-point')),
            match: match?.lngLat,
            hasMapLibreFeature: Boolean(match?.feature),
            layerOnly: primary.querySnapTarget(position, undefined, { layers: ['host-point'] }),
            features: primary.getAll().features,
            canUndo: primary.canUndo(),
        };
    }, position), {
        hasHostLayer: false, match: { lng: coordinates[0], lat: coordinates[1] }, hasMapLibreFeature: false,
        layerOnly: null, features: [], canUndo: false,
    });

    await page.getByRole('button', { name: 'Draw point', exact: true }).click();
    await page.mouse.move(...position);
    await waitForRendered(page, [['primary-snap-indicator', 'Point']]);
    const preview = await page.evaluate(async () => {
        const data = await window.fixture.map.getSource('primary-snap-indicator').getData();
        return data.features[0].geometry.coordinates;
    });
    assert.deepEqual(preview, coordinates);
    await page.mouse.click(...position);
    assert.deepEqual(await page.evaluate(() => window.fixture.primary.getAll().features.map(({ geometry }) => geometry)),
        [{ type: 'Point', coordinates: preview }]);
}

async function waitForSnapIndicator(page, label, longitude) {
    await page.waitForFunction(({ label, longitude }) => {
        const { map } = window.fixture;
        return map.queryRenderedFeatures({ layers: ['primary-snap-indicator-layer'] }).some(feature =>
            feature.geometry.type === 'Point' && feature.properties.label === label &&
            (longitude === undefined || Math.abs(feature.geometry.coordinates[0] - longitude) < 0.00002));
    }, { label, longitude });
    return page.evaluate(async () => {
        const data = await window.fixture.map.getSource('primary-snap-indicator').getData();
        return data.features[0].geometry;
    });
}

async function checkIntersectionSnap(page) {
    const position = await page.evaluate(() => {
        const { map, primary } = window.fixture;
        const line = (coordinates, properties = {}) => ({
            type: 'Feature', geometry: { type: 'LineString', coordinates }, properties,
        });
        primary.changeMode('simple_select').deleteAll().clearHistory().setSnapOptions({
            mode: 'normal', targets: 'all', distance: 12, intersections: true,
            referenceFeatures: { type: 'FeatureCollection', features: [line([[-0.004, 0.002], [0.008, 0.002]])] },
        });
        map.addSource('host-crossing', {
            type: 'geojson', data: { type: 'FeatureCollection', features: [
                line([[0.002, -0.004], [0.002, 0.008]], { visible: true }),
                line([[0.00224, -0.004], [0.00224, 0.008]], { visible: false }),
            ] },
        });
        map.addLayer({ id: 'host-crossing-line', type: 'line', source: 'host-crossing', filter: ['==', ['get', 'visible'], true] });
        const { x, y } = map.project([0.002, 0.002]);
        return [x + 6, y + 3];
    });
    await waitForRendered(page, [['host-crossing', 'LineString']]);

    const drawPoint = page.getByRole('button', { name: 'Draw point', exact: true });
    const saved = () => page.evaluate(() => window.fixture.primary.getAll().features.map(({ geometry }) => geometry));

    await drawPoint.click();
    await page.mouse.move(...position);
    const crossing = await waitForSnapIndicator(page, 'I', 0.002);
    assert.ok(Math.abs(crossing.coordinates[1] - 0.002) < 1e-8);
    await page.mouse.click(...position);
    assert.deepEqual(await saved(), [crossing]);

    await page.evaluate(() => { window.fixture.primary.deleteAll(); });
    await drawPoint.click();
    await page.mouse.move(...position);
    await waitForSnapIndicator(page, 'I', 0.002);
    await page.evaluate(() => {
        window.fixture.map.getSource('host-crossing').setData({
            type: 'Feature', properties: { visible: true },
            geometry: { type: 'LineString', coordinates: [[0.00215, -0.004], [0.00215, 0.008]] },
        });
    });
    await waitForSnapIndicator(page, 'I', 0.00215);
    await page.evaluate(() => { window.fixture.map.removeLayer('host-crossing-line'); });
    const edge = await waitForSnapIndicator(page, 'E');
    assert.ok(Math.abs(edge.coordinates[1] - 0.002) < 1e-8);
    await page.mouse.click(...position);
    assert.deepEqual(await saved(), [edge]);
}

async function checkGridSnap(page) {
    const origin = [0.00625, 0.0041];
    const background = '#273c3a';
    const position = await page.evaluate(({ background, origin }) => {
        const { map, makeStyle, primary } = window.fixture;
        primary.changeMode('simple_select').deleteAll().clearHistory().setSnapOptions({
            mode: 'normal', targets: 'vertices', distance: 12, intersections: false, referenceFeatures: null,
            grid: { spacingMeters: 100, origin },
        });
        map.setStyle(makeStyle(background), { diff: false });
        map.jumpTo({ center: [0, 0], zoom: 14 });
        const { x, y } = map.project(origin);
        return [x + 2, y + 1];
    }, { background, origin });
    await waitForRendered(page, hostAndSecondary, background);

    await page.getByRole('button', { name: 'Draw point', exact: true }).click();
    await page.mouse.move(...position);
    await waitForSnapIndicator(page, 'V', 0.006);

    await page.evaluate(() => {
        window.fixture.map.getSource('host-reference').setData({
            type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [0.002, -0.004] },
        });
    });
    const preview = await waitForSnapIndicator(page, 'G');
    assert.deepEqual(preview, { type: 'Point', coordinates: origin });
    assert.deepEqual(await page.evaluate(position => {
        const { primary } = window.fixture;
        const match = primary.querySnapTarget(position);
        return {
            type: match?.type, lngLat: match?.lngLat,
            layerOnly: primary.querySnapTarget(position, undefined, { layers: ['host-point'] }),
        };
    }, position), { type: 'grid', lngLat: { lng: origin[0], lat: origin[1] }, layerOnly: null });

    await page.mouse.click(...position);
    assert.deepEqual(await page.evaluate(() => window.fixture.primary.getAll().features.map(({ geometry }) => geometry)),
        [preview]);
}

async function withFixture(browser, url, options, check) {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 }, ...options });
    page.setDefaultTimeout(15_000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
        if (message.type() === 'error') errors.push(message.text());
    });
    page.on('requestfailed', request => errors.push(`${request.url()} ${request.failure()?.errorText}`));

    try {
        await page.goto(url);
        await waitForRendered(page, hostAndSecondary);
        await check(page);
        assert.deepEqual(errors, []);
    } catch (error) {
        if (errors.length) throw new Error(errors.join('\n'), { cause: error });
        throw error;
    } finally {
        await page.close();
    }
}

export async function checkBrowser(browser, url, version) {
    await withFixture(browser, url, {}, checkEditIntegrity);
    await withFixture(browser, url, {}, async page => {
        const toolbar = page.getByRole('group', { name: 'Drawing tools' });
        const drawLine = toolbar.getByRole('button', { name: 'Draw line' });
        const done = toolbar.getByRole('button', { name: 'Done' });
        const cancel = toolbar.getByRole('button', { name: 'Cancel' });
        assert.equal(await done.isDisabled(), true);
        assert.equal(await cancel.isDisabled(), true);
        assert.equal(await page.evaluate(() => window.fixture.version), version);
        const { start, target } = await page.evaluate(() => {
            const { map, reference } = window.fixture;
            map.getCanvas().style.cursor = 'grab';
            map.once('click', ({ lngLat }) => { window.fixture.firstClick = lngLat.toArray(); });
            return {
                start: map.project([-0.010, -0.006]),
                target: map.project(reference),
            };
        });

        await drawLine.click();
        assert.equal(await page.evaluate(() => window.fixture.map.getCanvas().style.cursor), 'crosshair');
        await page.mouse.click(start.x, start.y);
        await page.mouse.move(target.x + 8, target.y);
        const draft = [...hostAndSecondary, ['primary', 'LineString'], ['primary-snap-indicator', 'Point']];
        await waitForRendered(page, draft);
        assert.equal(await page.evaluate(() => window.fixture.primary.getAll().features.length), 0);

        const replacementBackground = '#23312f';
        await page.evaluate(background => {
            const { map, makeStyle } = window.fixture;
            window.fixture.previousSource = map.getSource('primary');
            map.setStyle(makeStyle(background), { diff: false });
        }, replacementBackground);
        await waitForRendered(page, draft, replacementBackground);
        assert.deepEqual(await page.evaluate(() => {
            const { map, primary, previousSource } = window.fixture;
            return {
                newSource: map.getSource('primary') !== previousSource,
                mode: primary.getMode(),
            };
        }), { newSource: true, mode: 'draw_line_string' });

        await page.mouse.click(target.x + 8, target.y);
        assert.equal(await done.isEnabled(), true);
        await page.keyboard.press('Enter');
        const line = await page.evaluate(() => {
            const { primary, map, firstClick, reference } = window.fixture;
            const [feature] = primary.getAll().features;
            return {
                id: feature.id,
                geometry: feature.geometry,
                firstClick,
                snapError: map.project(feature.geometry.coordinates[1]).dist(map.project(reference)),
                cursor: map.getCanvas().style.cursor,
            };
        });
        assert.equal(line.geometry.type, 'LineString');
        assert.equal(line.geometry.coordinates.length, 2);
        assert.deepEqual(line.geometry.coordinates[0], line.firstClick, 'The draft start survives the style change');
        assert.ok(line.snapError < 1, `Committed endpoint is ${line.snapError} CSS pixels from the host point`);
        assert.equal(line.cursor, 'grab');

        const committed = [...hostAndSecondary, ['primary', 'LineString']];
        for (let cycle = 0; cycle < 2; cycle++) {
            await removeEditor(page);
            await page.evaluate(() => {
                const { map, control } = window.fixture;
                map.addControl(control);
            });
            await waitForRendered(page, committed);
        }

        await page.getByRole('button', { name: 'Draw circle' }).click();
        await page.mouse.click(480, 450);
        await page.mouse.move(515, 450);
        await page.mouse.click(515, 450);
        const { circle, created, secondary } = await page.evaluate(() => {
            const { primary, secondary, created } = window.fixture;
            return {
                circle: primary.getAll().features.find(feature => feature.properties.shapeType === 'circle'),
                created,
                secondary: secondary.getAll().features.map(feature => feature.id),
            };
        });
        assert.equal(circle.geometry.type, 'Polygon');
        assert.equal(circle.geometry.coordinates[0].length, 65);
        assert.deepEqual(created, [line.id, circle.id]);
        assert.deepEqual(secondary, ['secondary']);

        await drawLine.click();
        assert.equal(await cancel.isEnabled(), true);
        await page.mouse.click(180, 360);
        assert.equal(await done.isDisabled(), true);
        await page.mouse.click(240, 360);
        assert.equal(await done.isEnabled(), true);
        await done.click();
        const withFinishedLine = await page.evaluate(() => window.fixture.primary.getAll());
        assert.deepEqual(withFinishedLine.features.map(({ geometry }) => geometry.type), ['LineString', 'Polygon', 'LineString']);
        assert.equal(withFinishedLine.features.at(-1).geometry.coordinates.length, 2);
        assert.equal(await done.isDisabled(), true);
        assert.equal(await cancel.isDisabled(), true);

        await drawLine.click();
        await page.mouse.click(180, 420);
        await page.mouse.click(240, 420);
        assert.equal(await done.isEnabled(), true);
        await cancel.click();
        const afterCancel = await page.evaluate(() => {
            const { primary, map } = window.fixture;
            return { collection: primary.getAll(), mode: primary.getMode(), focused: document.activeElement === map.getCanvas() };
        });
        assert.deepEqual(afterCancel, { collection: withFinishedLine, mode: 'simple_select', focused: true });
        assert.equal(await done.isDisabled(), true);
        assert.equal(await cancel.isDisabled(), true);

        await page.getByRole('button', { name: 'Box select' }).click();
        const zoom = await page.evaluate(() => window.fixture.map.getZoom());
        await page.keyboard.down('Shift');
        await drag(page, [140, 100], [665, 520]);
        await page.keyboard.up('Shift');
        await page.waitForFunction(before => {
            const { map } = window.fixture;
            return map.getZoom() > before && !map.isMoving();
        }, zoom);
        assert.equal(await page.evaluate(() => window.fixture.primary.getMode()), 'box_select');

        await checkPlacement(page, { touch: false, drag });
        await checkCombinePolygons(page, { touch: false });
        await checkCutPolygon(page);
        await checkSplitPolygon(page);
        await checkMergePolygons(page);
        await checkSplit(page);
        await checkReferenceFeatures(page);
        await checkIntersectionSnap(page);
        await checkGridSnap(page);
        await checkTraceMouse(page, drag);
        await removeEditor(page);
        await waitForRendered(page, [['secondary', 'Point']]);
        const longitude = await page.evaluate(() => window.fixture.map.getCenter().lng);
        await drag(page, [630, 495], [560, 495]);
        await page.waitForFunction(before => {
            const { map } = window.fixture;
            return Math.abs(map.getCenter().lng - before) > 0.0001 && !map.isMoving();
        }, longitude);
    });
    await withFixture(browser, url, { deviceScaleFactor: 2 }, checkKeyboardInput);
    await withFixture(browser, url, {}, checkSharedVertices);
    await withFixture(browser, url, { deviceScaleFactor: 2 }, checkFreehandMouse);
    await withFixture(browser, url, { deviceScaleFactor: 2 }, checkLassoMouse);
    await withFixture(browser, url, {}, page => checkCustomMode(page, { touch: false }));
    await withFixture(browser, url, { hasTouch: true, isMobile: true }, page => checkCustomMode(page, { touch: true }));
    await withFixture(browser, url, { hasTouch: true, isMobile: true }, async page => {
        await checkTouchInput(page, version);
        await checkPlacement(page, { touch: true, drag });
        await checkCombinePolygons(page, { touch: true });
        await checkFreehandTouch(page);
        await checkLassoTouch(page);
        await checkTraceTouch(page);
    });
}
