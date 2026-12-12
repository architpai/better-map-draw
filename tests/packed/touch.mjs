import assert from 'node:assert/strict';

function tool(page, name) {
    return page.getByRole('group', { name: 'Drawing tools' }).getByRole('button', { name });
}

function lastFeature(page) {
    return page.evaluate(() => window.fixture.primary.getAll().features.at(-1));
}

async function tapPositions(page, positions) {
    for (const [x, y] of positions) await page.touchscreen.tap(x, y);
}

async function checkRapidTaps(page) {
    const zoom = await page.evaluate(() => window.fixture.map.getZoom());
    await tool(page, 'Draw line').tap();
    const done = tool(page, 'Done');
    await page.touchscreen.tap(180, 230);
    assert.equal(await done.isDisabled(), true, 'One touch creates one vertex even when Chromium also fires click');
    await page.touchscreen.tap(198, 230);
    await done.tap();
    await page.waitForFunction(() => !window.fixture.map.isMoving());

    const state = await page.evaluate(() => {
        const { map, primary, touchEnds, clicks } = window.fixture;
        const { geometry } = primary.getAll().features[0];
        return {
            type: geometry.type,
            vertices: geometry.coordinates.map(coordinates => {
                const { x, y } = map.project(coordinates);
                return [x, y];
            }),
            touchEnds,
            clicks,
            zoom: map.getZoom(),
            doubleClickZoom: map.doubleClickZoom.isEnabled(),
        };
    });
    assert.equal(state.type, 'LineString');
    assert.deepEqual(state.vertices.map(point => point.map(Math.round)), [[180, 230], [198, 230]]);
    assert.equal(state.touchEnds.length, 2);
    assert.ok(state.touchEnds[1] - state.touchEnds[0] < 500, 'Taps fall within MapLibre’s double-tap interval');
    assert.ok(state.clicks.some(click => click.touch), 'Chromium emitted a compatibility click');
    assert.equal(state.zoom, zoom);
    assert.equal(state.doubleClickZoom, true);
}

async function checkSnapTaps(page) {
    await tool(page, 'Draw circle').tap();
    await tapPositions(page, [[545, 435], [595, 435]]);
    const circle = await lastFeature(page);
    assert.equal(circle.properties.shapeType, 'circle');
    assert.equal(circle.geometry.coordinates[0].length, 65);

    const host = await page.evaluate(() => {
        const { map, reference } = window.fixture;
        const { x, y } = map.project(reference);
        return [x, y];
    });
    await tool(page, 'Draw line').tap();
    await tapPositions(page, [[host[0] + 8, host[1]], [553, 435]]);
    await tool(page, 'Done').tap();

    const errors = await page.evaluate(() => {
        const { map, primary, reference } = window.fixture;
        const line = primary.getAll().features.at(-1).geometry.coordinates;
        return [
            map.project(line[0]).dist(map.project(reference)),
            map.project(line[1]).dist({ x: 545, y: 435 }),
        ];
    });
    assert.ok(errors[0] < 1, `Tap placed ${errors[0]} CSS pixels from the host point`);
    assert.ok(errors[1] < 1, `Tap placed ${errors[1]} CSS pixels from the circle center`);
}

async function checkTouchTools(page) {
    const line = 'touch-extension';
    await page.evaluate(id => {
        const { map, primary } = window.fixture;
        const coordinates = [[270, 145], [290, 145]].map(point => map.unproject(point).toArray());
        primary.setSnapEnabled(false);
        primary.add({ type: 'Feature', id, geometry: { type: 'LineString', coordinates }, properties: {} });
        primary.select([]);
    }, line);
    await page.waitForFunction(id => window.fixture.map.queryRenderedFeatures().some(feature => feature.properties.id === id), line);
    await page.touchscreen.tap(277, 160);
    assert.deepEqual(await page.evaluate(() => window.fixture.primary.getSelectedIds()), [line]);

    await page.evaluate(featureId => window.fixture.primary.changeMode('extend_line', { featureId }), line);
    await page.waitForFunction(() => {
        const endpoints = window.fixture.map.queryRenderedFeatures().filter(feature => feature.properties.meta === 'line-endpoint');
        return new Set(endpoints.map(feature => feature.properties.endpoint)).size === 2;
    });
    await page.touchscreen.tap(276, 159);
    assert.equal(await tool(page, 'Done').isDisabled(), true);
    await page.touchscreen.tap(235, 152);
    await tool(page, 'Done').tap();
    const extension = await page.evaluate(id => {
        const { map, primary } = window.fixture;
        return primary.get(id).geometry.coordinates.map(point => {
            const { x, y } = map.project(point);
            return [Math.round(x), Math.round(y)];
        });
    }, line);
    assert.deepEqual(extension, [[235, 152], [270, 145], [290, 145]], 'The extension starts at the nearer endpoint');

    await tool(page, 'Draw point').tap();
    await page.touchscreen.tap(125, 320);
    assert.equal((await lastFeature(page)).geometry.type, 'Point');

    await tool(page, 'Draw rectangle').tap();
    await tapPositions(page, [[65, 370], [155, 370], [155, 435]]);
    const rectangle = await lastFeature(page);
    assert.equal(rectangle.properties.shapeType, 'rectangle');
    assert.equal(rectangle.geometry.coordinates[0].length, 5);

    await tool(page, 'Draw polygon').tap();
    await tapPositions(page, [[260, 285], [430, 285], [430, 465], [260, 465]]);
    await tool(page, 'Done').tap();
    const { id } = await lastFeature(page);
    await page.evaluate(featureId => window.fixture.primary.changeMode('draw_hole', { featureId }), id);
    await tapPositions(page, [[280, 315], [330, 315], [330, 365]]);
    await tool(page, 'Done').tap();
    await page.evaluate(featureId => window.fixture.primary.changeMode('draw_circle_hole', { featureId }), id);
    await tapPositions(page, [[395, 411], [414, 411]]);
    assert.deepEqual((await lastFeature(page)).geometry.coordinates.map(ring => ring.length), [5, 4, 65]);

    await page.evaluate(featureId => window.fixture.primary.changeMode('draw_hole', { featureId }), id);
    await page.touchscreen.tap(285, 395);
    await tool(page, 'Cancel').tap();
    assert.deepEqual((await lastFeature(page)).geometry.coordinates.map(ring => ring.length), [5, 4, 65]);
    assert.equal(await page.evaluate(() => window.fixture.primary.getMode()), 'direct_select');
}

async function checkGesturesAndMouse(page, version) {
    const client = await page.context().newCDPSession(page);
    const contact = (x, y, id = 0) => ({ x, y, id });
    const send = (type, ...touchPoints) => client.send('Input.dispatchTouchEvent', { type, touchPoints });
    const done = tool(page, 'Done');
    const startLine = () => tool(page, 'Draw line').tap();

    async function hold(x, y) {
        const before = await page.evaluate(() => ({
            contextMenus: window.fixture.contextMenus.length,
            touchEnds: window.fixture.touchEnds.length,
        }));
        await send('touchStart', contact(x, y));
        if (version === '6.22.0') {
            await page.waitForFunction(count => window.fixture.contextMenus.slice(count).some(menu => menu.synthetic), before.contextMenus);
        } else {
            await page.waitForTimeout(600);
        }
        assert.equal(await page.evaluate(() => window.fixture.primary.getMode()), 'draw_line_string', 'A hold does not finish or cancel');
        await send('touchEnd');
        return before.touchEnds;
    }

    await startLine();
    const firstHold = await hold(215, 275);
    await page.mouse.click(215, 275);
    assert.equal(await done.isDisabled(), true, 'The hold creates no vertex');

    const longitude = await page.evaluate(() => window.fixture.map.getCenter().lng);
    await send('touchStart', contact(480, 280));
    await send('touchMove', contact(440, 280));
    await send('touchMove', contact(400, 280));
    await send('touchEnd');
    await page.waitForFunction(before => {
        const { map } = window.fixture;
        return Math.abs(map.getCenter().lng - before) > 0.001 && !map.isMoving();
    }, longitude);
    assert.equal(await done.isDisabled(), true, 'Touch pan does not create a vertex');

    const zoom = await page.evaluate(() => window.fixture.map.getZoom());
    await send('touchStart', contact(330, 300));
    await send('touchStart', contact(330, 300), contact(470, 300, 1));
    await send('touchMove', contact(295, 300), contact(505, 300, 1));
    await send('touchMove', contact(260, 300), contact(540, 300, 1));
    await send('touchEnd');
    await page.waitForFunction(before => window.fixture.map.getZoom() > before && !window.fixture.map.isMoving(), zoom);
    assert.equal(await done.isDisabled(), true, 'Pinch does not create a vertex');

    await page.touchscreen.tap(320, 255);
    assert.equal(await done.isEnabled(), true, 'A touch and a preceding mouse click each created a vertex');
    const secondHold = await hold(340, 255);
    await page.mouse.click(340, 255, { button: 'right' });
    assert.equal(await page.evaluate(() => window.fixture.primary.getMode()), 'simple_select');
    assert.equal((await lastFeature(page)).geometry.coordinates.length, 2);

    const input = await page.evaluate(({ firstHold, secondHold }) => {
        const { map, clicks, touchEnds, contextMenus } = window.fixture;
        const mouseClick = clicks.find(({ x, y, touch }) => x === 215 && y === 275 && !touch);
        const followingMenu = contextMenus.findLast(menu => !menu.synthetic);
        return {
            mouseDelay: mouseClick?.time - touchEnds[firstHold],
            rightClickDelay: followingMenu?.time - touchEnds[secondHold],
            doubleClickZoom: map.doubleClickZoom.isEnabled(),
            dragPan: map.dragPan.isEnabled(),
            touchZoomRotate: map.touchZoomRotate.isEnabled(),
        };
    }, { firstHold, secondHold });
    assert.ok(input.mouseDelay >= 0 && input.mouseDelay < 700, 'A mouse click follows the hold immediately');
    assert.ok(input.rightClickDelay >= 0 && input.rightClickDelay < 700, 'A mouse right click follows the hold immediately');
    assert.equal(input.doubleClickZoom, true);
    assert.equal(input.dragPan, true);
    assert.equal(input.touchZoomRotate, true);
    await client.detach();
}

async function checkTouchEditing(page) {
    const client = await page.context().newCDPSession(page);
    const send = (type, first, second) => client.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: [first, second].filter(Boolean).map(([x, y], id) => ({ x, y, id })),
    });
    const cases = [
        {
            id: 'pin', mode: 'simple_select', action: 'move', start: [170, 185], end: [207, 215],
            expected: [222, 215],
        },
        {
            id: 'line', mode: 'direct_select', meta: 'vertex', action: 'change_coordinates',
            start: [327, 217], end: [305, 188], expected: [[298, 181], [370, 210], [420, 250]],
        },
        {
            id: 'rectangle', mode: 'resize_shape', meta: 'resize-handle', action: 'resize',
            start: [503, 322], end: [470, 288], expected: [[477, 281], [600, 281], [600, 385], [477, 385], [477, 281]],
        },
    ];

    await page.evaluate(() => {
        const fixture = window.fixture;
        const { map, primary } = fixture;
        primary.changeMode('simple_select').deleteAll();
        primary.setSnapEnabled(false);
        map.jumpTo({ center: [0, 0], zoom: 14 });
        const coordinates = point => map.unproject(point).toArray();
        const add = (id, type, coordinates, properties = {}) => primary.add({
            type: 'Feature', id, geometry: { type, coordinates }, properties,
        });
        add('pin', 'Point', coordinates([185, 185]));
        add('line', 'LineString', [[320, 210], [370, 210], [420, 250]].map(coordinates));
        const corners = [[510, 315], [600, 315], [600, 385], [510, 385], [510, 315]];
        add('rectangle', 'Polygon', [corners.map(coordinates)], { shapeType: 'rectangle' });
        fixture.editUpdates = [];
        fixture.editStarts = [];
        primary.on('draw.update', ({ action }) => fixture.editUpdates.push(action));
        map.on('touchstart', event => fixture.editStarts.push({
            claimed: event.defaultPrevented, dragPan: map.dragPan.isEnabled(),
        }));
    });

    async function prepare({ id, mode, meta }) {
        await page.evaluate(({ id, mode }) => {
            const { primary, editUpdates } = window.fixture;
            primary.changeMode(mode, mode === 'simple_select' ? { featureIds: [id] } : { featureId: id });
            primary.clearHistory();
            editUpdates.length = 0;
        }, { id, mode });
        await page.waitForFunction(({ id, meta }) => {
            const { map } = window.fixture;
            return map.loaded() && map.queryRenderedFeatures().some(({ properties }) =>
                meta ? properties.meta === meta && properties.parent === id : properties.id === id);
        }, { id, meta });
        return readState(id);
    }

    function readState(id) {
        return page.evaluate(async id => {
            const { map, primary, editUpdates, editStarts } = window.fixture;
            const stored = primary.get(id).geometry;
            const data = await map.getSource('primary').getData();
            const preview = data.features.find(feature => feature.id === id).geometry;
            const project = coordinate => {
                const { x, y } = map.project(coordinate);
                return [Math.round(x), Math.round(y)];
            };
            let pixels;
            if (stored.type === 'Point') pixels = project(stored.coordinates);
            else if (stored.type === 'LineString') pixels = stored.coordinates.map(project);
            else pixels = stored.coordinates[0].map(project);
            return {
                stored, preview, pixels, editUpdates, start: editStarts.at(-1), canUndo: primary.canUndo(),
                dragPan: map.dragPan.isEnabled(), zoom: map.getZoom(), center: map.getCenter().toArray(),
            };
        }, id);
    }

    try {
        for (const edit of cases) {
            const { id, action, start, end, expected } = edit;
            const before = await prepare(edit);
            await send('touchStart', start);
            assert.deepEqual((await readState(id)).start, { claimed: true, dragPan: false });
            await send('touchMove', end);
            const during = await readState(id);
            assert.notDeepEqual(during.preview, before.stored, `${action} draws a preview while the finger is down`);
            assert.deepEqual(during.stored, before.stored);
            assert.deepEqual(during.editUpdates, []);
            assert.equal(during.canUndo, false);

            await send('touchEnd');
            const after = await readState(id);
            assert.deepEqual(after.pixels, expected, `${action} commits at the release position`);
            assert.deepEqual(after.editUpdates, [action]);
            assert.deepEqual(after.center, before.center);
            assert.equal(after.zoom, before.zoom);
            assert.equal(after.dragPan, true);
            const undo = await page.evaluate(id => {
                const { primary } = window.fixture;
                return { first: primary.undo(), stored: primary.get(id).geometry, second: primary.undo() };
            }, id);
            assert.deepEqual(undo, { first: true, stored: before.stored, second: false });
        }

        const vertex = cases[1];
        for (const moved of [false, true]) {
            const before = await prepare(vertex);
            await send('touchStart', vertex.start);
            assert.deepEqual((await readState(vertex.id)).start, { claimed: true, dragPan: false });
            if (moved) {
                await send('touchMove', vertex.end);
                assert.notDeepEqual((await readState(vertex.id)).preview, before.stored);
            }
            await send('touchCancel');
            const after = await readState(vertex.id);
            assert.deepEqual(after.stored, before.stored);
            assert.deepEqual(after.preview, before.stored);
            assert.deepEqual(after.editUpdates, []);
            assert.equal(after.canUndo, false);
            assert.equal(after.dragPan, true);
        }

        const before = await prepare(vertex);
        await send('touchStart', vertex.start);
        await send('touchMove', vertex.end);
        assert.notDeepEqual((await readState(vertex.id)).preview, before.stored);
        await send('touchStart', vertex.end, [475, 188]);
        const handoff = await readState(vertex.id);
        assert.deepEqual(handoff.start, { claimed: false, dragPan: true }, 'MapLibre gets the second contact with panning restored');
        assert.deepEqual(handoff.preview, before.stored);
        await send('touchMove', [270, 188], [510, 188]);
        await send('touchMove', [235, 188], [545, 188]);
        await send('touchEnd');
        await page.waitForFunction(zoom => {
            const { map } = window.fixture;
            return map.getZoom() > zoom && !map.isMoving();
        }, before.zoom);
        const after = await readState(vertex.id);
        assert.deepEqual(after.stored, before.stored);
        assert.deepEqual(after.editUpdates, []);
        assert.equal(after.canUndo, false);
    } finally {
        await client.detach();
    }
}

export async function checkTouchInput(page, version) {
    await page.evaluate(() => {
        const fixture = window.fixture;
        fixture.touchEnds = [];
        fixture.clicks = [];
        fixture.contextMenus = [];
        fixture.map.on('touchend', ({ originalEvent }) => fixture.touchEnds.push(originalEvent.timeStamp));
        fixture.map.on('click', ({ originalEvent }) => fixture.clicks.push({
            time: originalEvent.timeStamp, x: originalEvent.clientX, y: originalEvent.clientY,
            touch: originalEvent.pointerType === 'touch' || originalEvent.sourceCapabilities?.firesTouchEvents === true,
        }));
        fixture.map.on('contextmenu', ({ originalEvent }) => fixture.contextMenus.push({
            time: originalEvent.timeStamp, synthetic: !originalEvent.isTrusted && originalEvent.target === null,
        }));
    });
    await checkRapidTaps(page);
    await checkSnapTaps(page);
    await checkTouchTools(page);
    await checkGesturesAndMouse(page, version);
    await checkTouchEditing(page);
}
