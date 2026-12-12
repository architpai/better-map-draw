import assert from 'node:assert/strict';

function tool(page, name) {
    return page.getByRole('group', { name: 'Drawing tools' }).getByRole('button', { name, exact: true });
}

function actionState(page) {
    return page.evaluate(() => window.fixture.primary.getActionState());
}

function project(page, position) {
    return page.evaluate(([lng, lat]) => {
        const { x, y } = window.fixture.map.project([lng, lat]);
        return [x, y];
    }, position);
}

async function preview(page) {
    await page.waitForFunction(() => {
        const { map } = window.fixture;
        return map.loaded() && map.queryRenderedFeatures().some(({ layer }) => layer.id === 'primary-trace-preview');
    });
    return page.evaluate(async () => {
        const data = await window.fixture.map.getSource('primary').getData();
        return data.features.find(({ properties }) => properties.meta === 'trace-preview').geometry.coordinates;
    });
}

function savedRoutes(page) {
    return page.evaluate(() => window.fixture.primary.getAll().features.map(({ geometry }) => geometry.coordinates));
}

export async function checkTraceMouse(page, drag) {
    const ring = await page.evaluate(() => {
        const { map, primary } = window.fixture;
        map.jumpTo({ center: [0, 0], zoom: 14, bearing: 0, pitch: 0 });
        const positions = [[230, 175], [510, 175], [510, 390], [230, 390]]
            .map((point, index) => [...map.unproject(point).toArray(), index + 1]);
        positions.push([...positions[0]]);
        const feature = { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [positions] } };
        primary.changeMode('simple_select').deleteAll().clearHistory().setSnapOptions({
            enabled: false, referenceFeatures: { type: 'FeatureCollection', features: [feature] },
        });
        map.addSource('trace-host', { type: 'geojson', data: feature });
        map.addLayer({ id: 'trace-host-ring', source: 'trace-host', type: 'line' });
        return positions;
    });
    const otherRoute = tool(page, 'Other route');
    await tool(page, 'Trace boundary').click();
    assert.equal(await otherRoute.isHidden(), true);
    const [startX, startY] = await project(page, ring[0]);
    await page.mouse.click(startX - 3, startY - 3);
    assert.equal((await actionState(page)).placement, 'trace_end');
    await page.waitForFunction(() => window.fixture.map.queryRenderedFeatures()
        .some(({ source }) => source === 'primary-placement-anchor'));

    const center = await page.evaluate(() => window.fixture.map.getCenter().lng);
    await drag(page, [400, 460], [445, 465]);
    await page.waitForFunction(lng => {
        const { map } = window.fixture;
        return !map.isMoving() && Math.abs(map.getCenter().lng - lng) > 0.001;
    }, center);
    assert.equal((await actionState(page)).placement, 'trace_end');
    const [endX, endY] = await project(page, ring[2]);
    await page.mouse.click(endX + 3, endY + 3);
    assert.equal((await actionState(page)).traceDirection, 'forward');
    assert.deepEqual(await preview(page), ring.slice(0, 3));
    assert.equal(await otherRoute.isVisible(), true);
    assert.deepEqual(await savedRoutes(page), []);

    await otherRoute.click();
    assert.equal((await actionState(page)).traceDirection, 'reverse');
    const reviewed = [ring[0], ring[3], ring[2]];
    assert.deepEqual(await preview(page), reviewed);
    await page.mouse.move(...await project(page, ring[1]));
    assert.deepEqual(await preview(page), reviewed);

    await page.evaluate(() => {
        const { map, makeStyle } = window.fixture;
        window.fixture.oldTraceSource = map.getSource('primary');
        map.setStyle(makeStyle('#243633'), { diff: false });
    });
    await page.waitForFunction(() => {
        const { map, oldTraceSource } = window.fixture;
        const source = map.getSource('primary');
        return source && source !== oldTraceSource && !map.getLayer('trace-host-ring');
    });
    assert.deepEqual(await preview(page), reviewed);
    await tool(page, 'Done').click();
    assert.deepEqual(await savedRoutes(page), [reviewed]);
    assert.equal(await otherRoute.isHidden(), true);
    assert.equal(await page.evaluate(() => window.fixture.primary.undo()), true);
    assert.deepEqual(await savedRoutes(page), []);
    assert.equal(await page.evaluate(() => window.fixture.primary.redo()), true);
    assert.deepEqual(await savedRoutes(page), [reviewed]);
}

export async function checkTraceKeyboard(page) {
    const route = [[-0.004, 0, 2], [0, 0.003, 4], [0.004, 0, 6]];
    await page.evaluate(route => {
        const { map, primary } = window.fixture;
        primary.changeMode('simple_select').deleteAll();
        primary.add({ type: 'Feature', id: 'trace-keyboard', properties: {}, geometry: { type: 'LineString', coordinates: route } });
        primary.clearHistory();
        map.jumpTo({ center: route[0].slice(0, 2), zoom: 14, bearing: 15, pitch: 30 });
        window.fixture.traceErrors = [];
        primary.on('draw.error', ({ code }) => window.fixture.traceErrors.push(code));
    }, route);
    const placeWithSpace = async () => {
        await tool(page, 'Trace boundary').focus();
        await page.keyboard.press('Space');
        await page.keyboard.press('Space');
        assert.equal((await actionState(page)).placement, 'trace_end');
        await page.evaluate(center => window.fixture.map.jumpTo({ center }), route[2].slice(0, 2));
        await page.keyboard.press('Space');
        assert.equal((await actionState(page)).canFinish, true);
    };
    await placeWithSpace();
    assert.deepEqual(await preview(page), route);
    await page.keyboard.press('Enter');
    assert.deepEqual(await savedRoutes(page), [route, route]);

    await page.evaluate(center => {
        const { map, primary } = window.fixture;
        primary.undo();
        map.jumpTo({ center });
    }, route[0].slice(0, 2));
    await placeWithSpace();
    await page.evaluate(() => { window.fixture.primary.get('trace-keyboard').geometry.coordinates[1][2] = 12; });
    await page.keyboard.press('Enter');
    assert.deepEqual(await page.evaluate(() => {
        const { primary, traceErrors } = window.fixture;
        return { mode: primary.getMode(), errors: traceErrors, count: primary.getAll().features.length };
    }), { mode: 'simple_select', errors: ['trace_source_changed'], count: 1 });
}

export async function checkTraceTouch(page) {
    const route = await page.evaluate(() => {
        const { map, primary } = window.fixture;
        map.jumpTo({ center: [0, 0], zoom: 14, pitch: 0, bearing: 0 });
        const coordinates = [[290, 220], [370, 290], [460, 220]]
            .map((point, index) => [...map.unproject(point).toArray(), index + 1]);
        primary.changeMode('simple_select').deleteAll();
        primary.add({ type: 'Feature', id: 'trace-touch', properties: {}, geometry: { type: 'LineString', coordinates } });
        primary.setSnapOptions({ referenceFeatures: null }).clearHistory();
        return coordinates;
    });
    await tool(page, 'Trace boundary').tap();
    const [startX, startY] = await project(page, route[0]);
    await page.touchscreen.tap(startX - 3, startY - 3);
    assert.equal((await actionState(page)).placement, 'trace_end');

    const before = await page.evaluate(() => window.fixture.map.getZoom());
    const client = await page.context().newCDPSession(page);
    const send = (type, ...points) => client.send('Input.dispatchTouchEvent', {
        type, touchPoints: points.map(([x, y], id) => ({ x, y, id })),
    });
    try {
        await send('touchStart', [350, 360]);
        await send('touchStart', [350, 360], [450, 360]);
        await send('touchMove', [335, 360], [465, 360]);
        await send('touchMove', [320, 360], [480, 360]);
        await send('touchEnd');
        await page.waitForFunction(zoom => {
            const { map } = window.fixture;
            return !map.isMoving() && Math.abs(map.getZoom() - zoom) > 0.05;
        }, before);
    } finally {
        await client.detach();
    }
    assert.equal((await actionState(page)).placement, 'trace_end');
    const [endX, endY] = await project(page, route[2]);
    await page.touchscreen.tap(endX + 3, endY - 3);
    assert.deepEqual(await preview(page), route);
    await tool(page, 'Done').tap();
    assert.deepEqual(await savedRoutes(page), [route, route]);
}
