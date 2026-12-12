import assert from 'node:assert/strict';

const previewSelector = '.gpis-draw-stroke-preview';
const loop = [[150, 200], [410, 200], [410, 350], [150, 350]];
const expectedIds = [0, '0', 'crossing'];

function tool(page, name) {
    return page.getByRole('group', { name: 'Drawing tools' }).getByRole('button', { name, exact: true });
}

function readEditor(page) {
    return page.evaluate(() => {
        const { map, primary, lassoEvents } = window.fixture;
        return {
            mode: primary.getMode(), features: primary.getAll().features, ids: primary.getSelectedIds(), lassoEvents,
            history: [primary.canUndo(), primary.canRedo()],
            handlers: [map.dragPan.isEnabled(), map.touchZoomRotate.isEnabled(), map.doubleClickZoom.isEnabled()],
            center: map.getCenter().toArray(), zoom: map.getZoom(),
        };
    });
}

function waitForCandidates(page) {
    return page.waitForFunction(({ loop, expectedIds }) => {
        const { map } = window.fixture;
        if (!map.loaded()) return false;
        const ids = new Set(map.queryRenderedFeatures([loop[0], loop[2]])
            .filter(({ source }) => source === 'primary')
            .map(({ properties }) => properties.id));
        return expectedIds.every(id => ids.has(id));
    }, { loop, expectedIds });
}

async function armLasso(page, activate) {
    await page.evaluate(start => {
        const { map, primary } = window.fixture;
        map.jumpTo({ center: [0, 0], zoom: 14, bearing: 0, pitch: 0 });
        primary.changeMode('simple_select').deleteAll().setSingleFeatureMode(false);
        for (const [id, point] of [[0, start], ['0', [250, 260]], ['outside', [460, 240]]]) {
            primary.add({ type: 'Feature', id, properties: {}, geometry: { type: 'Point', coordinates: map.unproject(point).toArray() } });
        }
        primary.add({ type: 'Feature', id: 'crossing', properties: {}, geometry: {
            type: 'LineString', coordinates: [[100, 300], [480, 300]].map(point => map.unproject(point).toArray()),
        } });
        primary.select('outside').clearHistory();
        window.fixture.lassoEvents = [];
        primary.on('draw.selectionchange', () => window.fixture.lassoEvents.push({
            mode: primary.getMode(), ids: primary.getSelectedIds(),
        }));
    }, loop[0]);
    await waitForCandidates(page);

    const button = tool(page, 'Lasso select');
    await activate(button);
    assert.equal(await button.getAttribute('aria-pressed'), 'true');
    assert.equal(await tool(page, 'Cancel').isEnabled(), true);
    assert.equal(await tool(page, 'Done').isDisabled(), true);
    assert.equal(await page.locator('.gpis-draw-keyboard-target:visible').count(), 0);
    assert.equal(await page.locator('.maplibregl-canvas').evaluate(canvas => getComputedStyle(canvas).cursor), 'crosshair');
}

function waitForClosingEdge(page) {
    return page.waitForFunction(selector => {
        const canvas = document.querySelector(selector);
        if (!canvas) return false;
        // This point is on the diagonal from the third sampled vertex to the first.
        return canvas.getContext('2d').getImageData(280 * devicePixelRatio, 275 * devicePixelRatio, 1, 1).data[3] > 0;
    }, previewSelector);
}

function assertSelection(after, before, ids) {
    assert.deepEqual(after, {
        ...before, mode: 'simple_select', ids, lassoEvents: [{ mode: 'simple_select', ids }],
    });
}

export async function checkLassoMouse(page) {
    const preview = page.locator(previewSelector);
    await armLasso(page, button => button.click());
    const before = await readEditor(page);
    await page.evaluate(() => {
        const { map } = window.fixture;
        window.fixture.lassoClicks = [];
        map.on('click', ({ point }) => window.fixture.lassoClicks.push([point.x, point.y]));
        map.once('mousedown', event => { window.fixture.lassoClaimed = event.defaultPrevented; });
    });

    await page.mouse.move(...loop[0]);
    await page.mouse.down();
    assert.equal(await page.evaluate(() => window.fixture.lassoClaimed), true);
    await page.mouse.move(...loop[1]);
    await page.mouse.move(...loop[2]);
    await waitForClosingEdge(page);
    assert.deepEqual(await readEditor(page), before);

    await page.mouse.move(...loop[3]);
    await page.mouse.move(...loop[0]);
    await page.mouse.up();
    assert.equal(await preview.count(), 0);
    assert.deepEqual(await page.evaluate(() => window.fixture.lassoClicks), [loop[0]]);
    assertSelection(await readEditor(page), before, expectedIds);

    const copy = await page.evaluate(() => {
        const { map, primary, lassoEvents } = window.fixture;
        map.jumpTo({ center: [0, 0], zoom: 0 });
        primary.deleteAll();
        primary.add({ type: 'Feature', id: 'world-copy', properties: {}, geometry: { type: 'Point', coordinates: [160, 0] } });
        primary.clearHistory();
        lassoEvents.length = 0;
        const { x, y } = map.project([-200, 0]);
        return [Math.round(x), Math.round(y)];
    });
    await page.waitForFunction(point => {
        const { map } = window.fixture;
        return map.loaded() && map.queryRenderedFeatures(point)
            .some(({ source, properties }) => source === 'primary' && properties.id === 'world-copy');
    }, copy);
    await tool(page, 'Lasso select').click();
    const beforeCopy = await readEditor(page);
    const [x, y] = copy;
    await page.mouse.move(x - 20, y - 20);
    await page.mouse.down();
    await page.mouse.move(x + 20, y - 20);
    await page.mouse.move(x + 20, y + 20);
    await page.mouse.move(x - 20, y + 20);
    await page.mouse.up();
    assertSelection(await readEditor(page), beforeCopy, ['world-copy']);
}

export async function checkLassoTouch(page) {
    const preview = page.locator(previewSelector);
    await armLasso(page, button => button.tap());
    const before = await readEditor(page);
    await page.evaluate(selector => {
        const { map } = window.fixture;
        window.fixture.lassoStarts = [];
        map.on('touchstart', event => window.fixture.lassoStarts.push({
            claimed: event.defaultPrevented, preview: Boolean(document.querySelector(selector)),
        }));
    }, previewSelector);

    const client = await page.context().newCDPSession(page);
    const send = (type, ...points) => client.send('Input.dispatchTouchEvent', {
        type, touchPoints: points.map(([x, y], id) => ({ x, y, id })),
    });
    try {
        await send('touchStart', [255, 230]);
        await send('touchMove', [270, 245]);
        await preview.waitFor({ state: 'attached' });
        await send('touchStart', [270, 245], [420, 245]);
        assert.equal(await preview.count(), 0);
        assert.deepEqual(await page.evaluate(() => window.fixture.lassoStarts), [
            { claimed: true, preview: false }, { claimed: false, preview: false },
        ]);
        assert.deepEqual(await readEditor(page), before);
        await send('touchMove', [240, 245], [450, 245]);
        await send('touchMove', [215, 245], [475, 245]);
        await send('touchEnd');
        await page.waitForFunction(zoom => {
            const { map } = window.fixture;
            return map.getZoom() > zoom && !map.isMoving();
        }, before.zoom);
        const afterPinch = await readEditor(page);
        assert.deepEqual(afterPinch, { ...before, zoom: afterPinch.zoom, center: afterPinch.center });

        await page.evaluate(({ center, zoom }) => window.fixture.map.jumpTo({ center, zoom, bearing: 0, pitch: 0 }), before);
        await waitForCandidates(page);
        const beforeLoop = await readEditor(page);
        await send('touchStart', loop[0]);
        await send('touchMove', loop[1]);
        await send('touchMove', loop[2]);
        await waitForClosingEdge(page);
        await send('touchMove', loop[3]);
        await send('touchEnd');
        assert.equal(await preview.count(), 0);
        assertSelection(await readEditor(page), beforeLoop, expectedIds);
    } finally {
        await client.detach();
    }
}
