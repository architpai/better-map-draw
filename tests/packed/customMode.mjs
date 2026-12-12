import assert from 'node:assert/strict';

export async function checkCustomMode(page, { touch }) {
    const options = { id: 'app-route', label: 'Survey route' };
    const clicks = [[240, 220], [415, 265]];
    const pick = ([x, y]) => touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y);
    const read = () => page.evaluate(() => {
        const { map, primary, customEvents } = window.fixture;
        return {
            feature: primary.get('app-route'), collection: primary.getAll(), mode: primary.getMode(),
            preview: Boolean(map.getLayer('app-line-preview') || map.getSource('app-line-preview')),
            canUndo: primary.canUndo(), events: customEvents,
        };
    });
    const coordinates = await page.evaluate(({ options, clicks }) => {
        const { map, primary } = window.fixture;
        const events = window.fixture.customEvents = { modes: [], history: [], deleted: [] };
        primary.on('draw.modechange', ({ mode, previousMode }) => events.modes.push([mode, previousMode]));
        primary.on('draw.historychange', ({ canUndo, canRedo }) => events.history.push([canUndo, canRedo]));
        primary.on('draw.delete', ({ features }) => events.deleted.push(...features));
        primary.changeMode('app_line', options);
        return clicks.map(point => map.unproject(point).toArray());
    }, { options, clicks });
    const empty = { type: 'FeatureCollection', features: [] };

    await pick(clicks[0]);
    await page.waitForFunction(point => {
        const { map } = window.fixture;
        return map.loaded() && map.queryRenderedFeatures(point, { layers: ['app-line-preview'] }).length === 1;
    }, clicks[0]);
    const draft = await read();
    assert.deepEqual(draft.collection, empty);
    assert.equal(draft.mode, 'app_line');
    assert.equal(draft.canUndo, false);

    await pick(clicks[1]);
    const feature = {
        type: 'Feature', id: options.id, properties: { label: options.label },
        geometry: { type: 'LineString', coordinates },
    };
    assert.deepEqual(await read(), {
        feature, collection: { type: 'FeatureCollection', features: [feature] }, mode: 'simple_select',
        preview: false, canUndo: true,
        events: { modes: [['app_line', 'simple_select'], ['simple_select', 'app_line']], history: [[true, false]], deleted: [] },
    });

    await page.locator('.maplibregl-canvas').focus();
    await page.keyboard.press('Control+z');
    const undone = await read();
    assert.deepEqual(undone.collection, empty);
    assert.equal(undone.canUndo, false);
    assert.deepEqual(undone.events.history, [[true, false], [false, true]]);
    assert.deepEqual(undone.events.deleted, [feature]);

    await page.evaluate(options => window.fixture.primary.changeMode('app_line', options), options);
    await pick(clicks[0]);
    await page.evaluate(() => {
        const { map, control } = window.fixture;
        map.removeControl(control);
    });
    assert.equal((await read()).preview, false);

    await page.evaluate(({ id, label }) => {
        const { map, control, primary } = window.fixture;
        map.addControl(control);
        primary.changeMode('app_line', { id, label });
    }, options);
    await pick(clicks[1]);
    const reattached = await read();
    assert.deepEqual(reattached.collection, empty);
    assert.equal(reattached.preview, true);
    assert.equal(reattached.mode, 'app_line');
    await page.locator('.maplibregl-canvas').focus();
    await page.keyboard.press('Escape');
    const canceled = await read();
    assert.deepEqual(canceled.collection, empty);
    assert.equal(canceled.preview, false);
    assert.equal(canceled.mode, 'simple_select');
}
