import assert from 'node:assert/strict';

const previewSelector = '.gpis-draw-stroke-preview';

function tool(page, name) {
    return page.getByRole('group', { name: 'Drawing tools' }).getByRole('button', { name, exact: true });
}

function readEditor(page) {
    return page.evaluate(() => {
        const { map, primary, created } = window.fixture;
        return {
            mode: primary.getMode(), features: primary.getAll().features, selected: primary.getSelectedIds(),
            canUndo: primary.canUndo(), created, center: map.getCenter().toArray(), zoom: map.getZoom(),
            options: [map.dragPan.isEnabled(), map.touchZoomRotate.isEnabled(), map.doubleClickZoom.isEnabled()],
        };
    });
}

function projectedLine(page, id) {
    return page.evaluate(id => {
        const { map, primary } = window.fixture;
        return primary.get(id).geometry.coordinates.map(position => {
            const { x, y } = map.project(position);
            return [Math.round(x), Math.round(y)];
        });
    }, id);
}

export async function checkFreehandMouse(page) {
    const preview = page.locator(previewSelector);
    const offset = await page.evaluate(() => {
        const { map } = window.fixture;
        map.getContainer().style.inset = '20px 16px 30px 40px';
        map.resize();
        const { left, top } = map.getCanvas().getBoundingClientRect();
        return [left, top];
    });
    assert.deepEqual(offset, [40, 20]);
    const at = ([x, y]) => [x + offset[0], y + offset[1]];
    const start = [180, 230];
    const next = [290, 245];
    const freehand = tool(page, 'Draw freehand line');
    await freehand.click();
    assert.equal(await freehand.getAttribute('aria-pressed'), 'true');
    assert.equal(await tool(page, 'Done').isDisabled(), true);
    assert.equal(await tool(page, 'Cancel').isEnabled(), true);
    assert.equal(await page.locator('.gpis-draw-keyboard-target:visible').count(), 0);
    await page.keyboard.press('Space');
    assert.equal((await readEditor(page)).canUndo, false);
    const beforeArrow = (await readEditor(page)).center[0];
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(lng => {
        const { map } = window.fixture;
        return !map.isMoving() && map.getCenter().lng !== lng;
    }, beforeArrow);

    await page.evaluate(([start, next]) => {
        const { map, primary } = window.fixture;
        for (const [id, point] of [['origin-pin', start], ['next-pin', next]]) {
            primary.add({ type: 'Feature', id, properties: {}, geometry: { type: 'Point', coordinates: map.unproject(point).toArray() } });
        }
        primary.clearHistory();
        window.fixture.freehandClicks = [];
        map.on('click', ({ point }) => window.fixture.freehandClicks.push([point.x, point.y]));
        map.once('mousedown', event => { window.fixture.freehandClaimed = event.defaultPrevented; });
    }, [start, next]);
    await page.waitForFunction(([start, next]) => {
        const { map } = window.fixture;
        return [start, next].every(point => map.queryRenderedFeatures(point).some(feature => feature.source === 'primary'));
    }, [start, next]);

    const before = await readEditor(page);
    await page.mouse.move(...at(start));
    await page.mouse.down();
    assert.equal(await page.evaluate(() => window.fixture.freehandClaimed), true);
    await page.mouse.move(...at([182, 230]));
    assert.equal(await preview.count(), 0);
    await page.mouse.move(...at([183, 230]));
    await preview.waitFor({ state: 'attached' });
    await page.mouse.move(...at([213, 260]));
    await page.waitForFunction(selector => {
        const canvas = document.querySelector(selector);
        return canvas?.getContext('2d').getImageData(195 * 2, 242 * 2, 1, 1).data[3] > 0;
    }, previewSelector);
    const dimensions = await preview.evaluate(canvas => ({
        width: canvas.width / canvas.clientWidth, height: canvas.height / canvas.clientHeight,
        pointerEvents: getComputedStyle(canvas).pointerEvents, dpr: devicePixelRatio,
    }));
    assert.deepEqual(dimensions, { width: 2, height: 2, pointerEvents: 'none', dpr: 2 });
    assert.deepEqual(await readEditor(page), before);

    await page.mouse.move(...at(start));
    await page.mouse.up();
    assert.equal(await preview.count(), 0);
    assert.deepEqual(await page.evaluate(() => window.fixture.freehandClicks), [start], 'MapLibre emits a click at the returned origin');
    const after = await readEditor(page);
    const line = after.features.at(-1);
    assert.equal(line.geometry.type, 'LineString');
    assert.equal(after.mode, 'simple_select');
    assert.deepEqual(after.created, [line.id]);
    assert.deepEqual(after.selected, [line.id]);
    assert.deepEqual(after.center, before.center);
    assert.deepEqual(after.options, before.options);
    assert.deepEqual(await projectedLine(page, line.id), [start, [183, 230], [213, 260], start]);

    await page.mouse.click(...at(next));
    assert.deepEqual((await readEditor(page)).selected, ['next-pin']);
    const history = await page.evaluate(() => {
        const { primary } = window.fixture;
        const undo = primary.undo();
        const restored = primary.getAll().features;
        const more = primary.canUndo();
        const redo = primary.redo();
        return { undo, restored, more, redo, replayed: primary.getAll().features };
    });
    assert.deepEqual(history, { undo: true, restored: before.features, more: false, redo: true, replayed: after.features });
}

export async function checkFreehandTouch(page) {
    const preview = page.locator(previewSelector);
    await page.evaluate(selector => {
        const { map, primary, created } = window.fixture;
        map.jumpTo({ center: [0, 0], zoom: 14, bearing: 0, pitch: 0 });
        primary.changeMode('simple_select').deleteAll().setSingleFeatureMode(false).clearHistory();
        created.length = 0;
        window.fixture.freehandStarts = [];
        map.on('touchstart', event => window.fixture.freehandStarts.push({
            claimed: event.defaultPrevented, preview: Boolean(document.querySelector(selector)),
            options: [map.dragPan.isEnabled(), map.touchZoomRotate.isEnabled(), map.doubleClickZoom.isEnabled()],
        }));
    }, previewSelector);
    await tool(page, 'Draw freehand line').tap();
    await page.touchscreen.tap(190, 245);
    const before = await readEditor(page);
    assert.equal(before.mode, 'draw_freehand_line');
    assert.equal(before.canUndo, false);
    assert.deepEqual(before.features, []);

    const client = await page.context().newCDPSession(page);
    const send = (type, ...points) => client.send('Input.dispatchTouchEvent', {
        type, touchPoints: points.map(([x, y], id) => ({ x, y, id })),
    });
    try {
        await send('touchStart', [330, 300]);
        await send('touchMove', [345, 307]);
        await preview.waitFor({ state: 'attached' });
        assert.deepEqual(await readEditor(page), before);
        await send('touchStart', [345, 307], [475, 307]);
        assert.equal(await preview.count(), 0);
        const starts = await page.evaluate(() => window.fixture.freehandStarts.slice(-2));
        assert.deepEqual(starts, [
            { claimed: true, preview: false, options: before.options },
            { claimed: false, preview: false, options: before.options },
        ]);
        assert.deepEqual(await readEditor(page), before);
        await send('touchMove', [310, 307], [510, 307]);
        await send('touchMove', [275, 307], [545, 307]);
        await send('touchEnd');
        await page.waitForFunction(zoom => {
            const { map } = window.fixture;
            return map.getZoom() > zoom && !map.isMoving();
        }, before.zoom);
        const afterPinch = await readEditor(page);
        assert.deepEqual(afterPinch.features, []);
        assert.deepEqual(afterPinch.created, []);
        assert.equal(afterPinch.canUndo, false);
        assert.equal(afterPinch.mode, before.mode);
        assert.deepEqual(afterPinch.options, before.options);

        await send('touchStart', [330, 260]);
        await send('touchMove', [350, 280]);
        await send('touchMove', [370, 265]);
        await send('touchEnd');
        const after = await readEditor(page);
        const [line] = after.features;
        assert.equal(await preview.count(), 0);
        assert.equal(line.geometry.type, 'LineString');
        assert.deepEqual(after.created, [line.id]);
        assert.deepEqual(after.selected, [line.id]);
        assert.equal(after.mode, 'simple_select');
        assert.equal(after.zoom, afterPinch.zoom);
        assert.deepEqual(after.center, afterPinch.center);
        assert.deepEqual(after.options, before.options);
        assert.deepEqual(await projectedLine(page, line.id), [[330, 260], [350, 280], [370, 265]]);
    } finally {
        await client.detach();
    }
}
