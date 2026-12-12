import assert from 'node:assert/strict';

function state(page) {
    return page.evaluate(() => {
        const { primary, placementUpdates } = window.fixture;
        return {
            collection: primary.getAll(),
            selection: primary.getSelectedIds().sort(),
            mode: primary.getMode(),
            placement: primary.getActionState().placement,
            canUndo: primary.canUndo(),
            updates: [...placementUpdates],
        };
    });
}

async function waitForEditHandle(page, id, meta) {
    await page.waitForFunction(({ id, meta }) => {
        const { map } = window.fixture;
        return map.loaded() && map.queryRenderedFeatures().some(feature => feature.source === 'primary' &&
            feature.properties.parent === id && feature.properties.meta === meta);
    }, { id, meta });
}

async function verifyUndo(page, original, action) {
    const placed = await state(page);
    assert.equal(placed.placement, undefined);
    assert.equal(placed.canUndo, true);
    assert.deepEqual(placed.updates, [action]);
    assert.equal(await page.evaluate(() => window.fixture.primary.undo()), true);
    const restored = await state(page);
    assert.deepEqual(restored.collection, original);
    assert.equal(restored.canUndo, false);
    assert.equal(await page.evaluate(() => window.fixture.primary.redo()), true);
    assert.deepEqual((await state(page)).collection, placed.collection);
}

async function waitForPan(page, longitude) {
    await page.waitForFunction(longitude => {
        const { map } = window.fixture;
        return !map.isMoving() && Math.abs(map.getCenter().lng - longitude) > 0.001;
    }, longitude);
}

function referenceError(page, coordinate) {
    return page.evaluate(coordinate => {
        const { map, reference } = window.fixture;
        return map.project(coordinate.slice(0, 2)).dist(map.project(reference));
    }, coordinate);
}

export async function checkPlacement(page, { touch, drag }) {
    const toolbar = page.getByRole('group', { name: 'Drawing tools' });
    const useTool = name => {
        const button = toolbar.getByRole('button', { name, exact: true });
        return touch ? button.tap() : button.click();
    };
    const pick = ([x, y]) => touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y);
    const status = toolbar.getByRole('status');
    const client = touch ? await page.context().newCDPSession(page) : null;
    const touchEvent = (type, ...points) => client.send('Input.dispatchTouchEvent', {
        type, touchPoints: points.map(([x, y], id) => ({ x, y, id })),
    });
    const resetCamera = () => page.evaluate(() => window.fixture.map.jumpTo({ center: [0, 0], zoom: 14 }));
    const clearEdits = () => page.evaluate(() => {
        const { primary, placementUpdates } = window.fixture;
        primary.clearHistory();
        placementUpdates.length = 0;
    });

    try {
        await page.evaluate(() => {
            const { map, primary } = window.fixture;
            map.jumpTo({ center: [0, 0], zoom: 14 });
            primary.changeMode('simple_select').deleteAll();
            primary.setSnapEnabled(true);
            const coordinates = point => map.unproject(point).toArray();
            const add = (id, type, coordinates) => primary.add({ type: 'Feature', id, geometry: { type, coordinates }, properties: {} });
            add('pin', 'Point', [...coordinates([260, 220]), 9]);
            add('line', 'LineString', [[370, 240], [410, 260], [440, 275]].map(coordinates));
            add('outside', 'Point', coordinates([175, 270]));
            primary.clearHistory();
            window.fixture.placementUpdates = [];
            primary.on('draw.update', ({ action }) => window.fixture.placementUpdates.push(action));
        });
        const move = toolbar.getByRole('button', { name: 'Move', exact: true });
        assert.equal(await move.isDisabled(), true);
        await page.evaluate(() => window.fixture.primary.select('outside'));
        const initial = (await state(page)).collection;

        await useTool('Box select');
        await pick([200, 160]);
        assert.match(await status.textContent(), /opposite corner/);
        await useTool('Cancel');
        assert.deepEqual((await state(page)).selection, ['outside']);
        assert.equal((await state(page)).placement, undefined);
        await useTool('Box select');
        await pick([200, 160]);
        await page.waitForFunction(() => window.fixture.map.queryRenderedFeatures().some(feature =>
            feature.source === 'primary-placement-anchor'));
        const longitude = await page.evaluate(() => window.fixture.map.getCenter().lng);
        if (touch) {
            await touchEvent('touchStart', [490, 350]);
            await touchEvent('touchMove', [440, 350]);
            await touchEvent('touchMove', [395, 350]);
            await touchEvent('touchEnd');
        } else {
            await drag(page, [490, 350], [395, 350]);
        }
        await waitForPan(page, longitude);
        assert.equal((await state(page)).placement, 'box_second_corner');
        if (!touch) {
            const zoom = await page.evaluate(() => window.fixture.map.getZoom());
            await page.keyboard.down('Shift');
            await drag(page, [170, 105], [670, 500]);
            await page.keyboard.up('Shift');
            await page.waitForFunction(zoom => !window.fixture.map.isMoving() && window.fixture.map.getZoom() > zoom, zoom);
            assert.equal((await state(page)).placement, 'box_second_corner');
        }
        // In this camera the pin falls to the left of the first corner's original pixel.
        await page.evaluate(() => window.fixture.map.jumpTo({ center: [0.004, 0], zoom: 14 }));
        await page.waitForFunction(() => window.fixture.map.loaded());
        await pick([400, 300]);
        assert.deepEqual(await state(page), {
            collection: initial, selection: ['line', 'pin'], mode: 'simple_select',
            placement: undefined, canUndo: false, updates: [],
        });

        await resetCamera();
        await page.waitForFunction(() => window.fixture.map.loaded());
        assert.equal(await move.isEnabled(), true);
        await useTool('Move');
        await pick([260, 220]);
        assert.match(await status.textContent(), /destination/);
        assert.equal((await state(page)).placement, 'move_destination');
        assert.deepEqual((await state(page)).collection, initial);
        if (touch) {
            const zoom = await page.evaluate(() => window.fixture.map.getZoom());
            await touchEvent('touchStart', [260, 220]);
            await touchEvent('touchStart', [260, 220], [520, 220]);
            await touchEvent('touchMove', [245, 220], [535, 220]);
            await touchEvent('touchMove', [220, 220], [560, 220]);
            await touchEvent('touchEnd');
            await page.waitForFunction(zoom => !window.fixture.map.isMoving() && window.fixture.map.getZoom() > zoom, zoom);
        }
        await page.evaluate(() => window.fixture.map.jumpTo({ center: [0.002, 0], zoom: 14.15 }));
        await page.waitForFunction(() => window.fixture.map.loaded());
        assert.equal((await state(page)).placement, 'move_destination');
        assert.deepEqual((await state(page)).updates, []);
        const nearReference = () => page.evaluate(() => {
            const { map, reference } = window.fixture;
            const { x, y } = map.project(reference);
            return [x + 7, y];
        });
        await pick(await nearReference());
        const moved = await state(page);
        assert.equal(moved.mode, 'simple_select');
        assert.deepEqual(moved.selection, ['line', 'pin']);
        const pin = moved.collection.features.find(feature => feature.id === 'pin').geometry.coordinates;
        const moveError = await referenceError(page, pin);
        assert.ok(moveError < 1, `Move places its anchor ${moveError} CSS pixels from the host point`);
        assert.equal(pin[2], 9);
        const originalPin = initial.features.find(feature => feature.id === 'pin').geometry.coordinates;
        const originalLine = initial.features.find(feature => feature.id === 'line').geometry.coordinates;
        const movedLine = moved.collection.features.find(feature => feature.id === 'line').geometry.coordinates;
        assert.ok(movedLine.every(([lng, lat], index) =>
            Math.abs(lng - originalLine[index][0] - (pin[0] - originalPin[0])) < 1e-12 &&
            Math.abs(lat - originalLine[index][1] - (pin[1] - originalPin[1])) < 1e-12), 'The group moves by one offset');
        await verifyUndo(page, initial, 'move');
        await page.evaluate(() => window.fixture.primary.undo());

        await resetCamera();
        await page.evaluate(() => window.fixture.primary.changeMode('direct_select', { featureId: 'line' }));
        await clearEdits();
        await waitForEditHandle(page, 'line', 'vertex');
        await pick(touch ? [375, 244] : [370, 240]);
        assert.match(await status.textContent(), /place the vertex/);
        if (!touch) await page.mouse.move(430, 300);
        await useTool('Cancel');
        assert.equal((await state(page)).mode, 'direct_select');
        assert.equal((await state(page)).placement, undefined);
        assert.deepEqual((await state(page)).collection, initial);
        await waitForEditHandle(page, 'line', 'vertex');
        await pick([370, 240]);
        await page.evaluate(() => window.fixture.map.jumpTo({ center: [0.001, -0.001] }));
        await pick(await nearReference());
        const placedLine = (await state(page)).collection.features.find(feature => feature.id === 'line').geometry.coordinates;
        const vertexError = await referenceError(page, placedLine[0]);
        assert.ok(vertexError < 1, `Vertex placement is ${vertexError} CSS pixels from the host point`);
        assert.deepEqual(placedLine.slice(1), originalLine.slice(1));
        await verifyUndo(page, initial, 'change_coordinates');

        await resetCamera();
        await page.evaluate(() => {
            const { primary, map } = window.fixture;
            const coordinates = point => map.unproject(point).toArray();
            const ring = [[510, 365], [620, 365], [620, 460], [510, 460], [510, 365]].map(coordinates);
            primary.add({ type: 'Feature', id: 'rectangle', geometry: { type: 'Polygon', coordinates: [ring] },
                properties: { shapeType: 'rectangle' } });
            primary.add({ type: 'Feature', id: 'resize-snap', geometry: { type: 'Point', coordinates: coordinates([450, 335]) },
                properties: {} });
            primary.changeMode('resize_shape', { featureId: 'rectangle' });
        });
        await clearEdits();
        await waitForEditHandle(page, 'rectangle', 'resize-handle');
        const beforeRectangle = (await state(page)).collection;
        await pick([510, 365]);
        assert.match(await status.textContent(), /place the handle/);
        await page.keyboard.press('Escape');
        assert.equal((await state(page)).placement, undefined);
        assert.deepEqual((await state(page)).collection, beforeRectangle);
        await pick(touch ? [505, 369] : [510, 365]);
        await pick([456, 335]);
        const rectangle = await page.evaluate(() => {
            const { map, primary } = window.fixture;
            return primary.get('rectangle').geometry.coordinates[0].map(coordinate => {
                const { x, y } = map.project(coordinate);
                return [Math.round(x), Math.round(y)];
            });
        });
        assert.deepEqual(rectangle, [[450, 335], [620, 335], [620, 460], [450, 460], [450, 335]]);
        await verifyUndo(page, beforeRectangle, 'resize');

        await page.evaluate(() => window.fixture.primary.setSnapEnabled(false));
        await useTool('Draw circle');
        await pick([260, 465]);
        await pick([305, 465]);
        const circle = await page.evaluate(() => {
            const { primary, map } = window.fixture;
            const feature = primary.getAll().features.at(-1);
            primary.changeMode('resize_shape', { featureId: feature.id });
            const { x, y } = map.project(feature.geometry.coordinates[0][0]);
            return { id: feature.id, handle: [x, y], radius: feature.properties.circleRadiusMeters };
        });
        await clearEdits();
        await waitForEditHandle(page, circle.id, 'resize-handle');
        const beforeCircle = (await state(page)).collection;
        await pick(circle.handle);
        assert.equal((await state(page)).placement, 'resize_destination');
        await pick([350, 465]);
        const radius = await page.evaluate(id => window.fixture.primary.get(id).properties.circleRadiusMeters, circle.id);
        assert.ok(Math.abs(radius / circle.radius - 2) < 0.01, 'Circle resize doubles the radius');
        await verifyUndo(page, beforeCircle, 'resize');
    } finally {
        await client?.detach();
    }
}
