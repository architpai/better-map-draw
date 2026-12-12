import assert from 'node:assert/strict';

export async function checkSharedVertices(page) {
    const start = [280, 255];
    const destination = [288, 248];
    const { originals, enabledByDefault } = await page.evaluate(start => {
        const { map, primary } = window.fixture;
        const enabledByDefault = primary.options.sharedVertexEditing;
        const coordinatesAt = point => map.unproject(point).toArray();
        const anchor = coordinatesAt(start);
        primary.setSharedVertexEditing(true).setSnapOptions({ mode: 'normal', targets: 'vertices', distance: 12 });
        primary.add({ type: 'FeatureCollection', features: [
            {
                type: 'Feature', id: 'boundary', properties: { name: 'Boundary' },
                geometry: { type: 'Polygon', coordinates: [[
                    [...anchor, 18], coordinatesAt([265, 340]), coordinatesAt([220, 250]), [...anchor, 18],
                ]] },
            },
            {
                type: 'Feature', id: 'line', properties: { name: 'Line' },
                geometry: { type: 'LineString', coordinates: [[...anchor, 27], coordinatesAt([430, 315])] },
            },
        ] });
        primary.changeMode('direct_select', { featureId: 'line' }).clearHistory();
        window.fixture.sharedUpdates = [];
        primary.on('draw.update', ({ action, features }) => {
            window.fixture.sharedUpdates.push({ action, ids: features.map(({ id }) => id), stored: structuredClone(primary.getAll().features) });
        });
        return { originals: primary.getAll().features, enabledByDefault };
    }, start);
    assert.equal(enabledByDefault, false);
    await page.waitForFunction(start => {
        const { map } = window.fixture;
        return map.loaded() && map.queryRenderedFeatures(start).some(({ source, properties }) =>
            source === 'primary' && properties.meta === 'vertex' && properties.parent === 'line' && properties.coord_path === '0.0');
    }, start);

    await page.mouse.move(...start);
    await page.mouse.down();
    await page.mouse.move(...destination);
    await page.waitForFunction(destination => {
        const { map } = window.fixture;
        return map.loaded() && map.queryRenderedFeatures(destination).some(({ source, properties }) =>
            source === 'primary' && properties.meta === 'vertex' && properties.parent === 'line' && properties.coord_path === '0.0');
    }, destination);
    const preview = await page.evaluate(async destination => {
        const { map, primary, sharedUpdates } = window.fixture;
        const { features } = await map.getSource('primary').getData();
        const boundary = features.find(({ id }) => id === 'boundary').geometry;
        const line = features.find(({ id }) => id === 'line').geometry;
        return {
            boundary, line,
            error: map.project(line.coordinates[0].slice(0, 2)).dist({ x: destination[0], y: destination[1] }),
            stored: primary.getAll().features, canUndo: primary.canUndo(), updates: sharedUpdates,
        };
    }, destination);
    assert.ok(preview.error < 1, `Vertex is ${preview.error} CSS pixels from the destination`);
    assert.deepEqual(preview.boundary.coordinates[0][0], [...preview.line.coordinates[0].slice(0, 2), 18]);
    assert.deepEqual(preview.boundary.coordinates[0].at(-1), preview.boundary.coordinates[0][0]);
    assert.equal(preview.line.coordinates[0][2], 27);
    assert.deepEqual(preview.stored, originals);
    assert.equal(preview.canUndo, false);
    assert.deepEqual(preview.updates, []);

    await page.mouse.up();
    const moved = [
        { ...originals[0], geometry: preview.boundary },
        { ...originals[1], geometry: preview.line },
    ];
    const saved = await page.evaluate(() => {
        const { primary, sharedUpdates } = window.fixture;
        return { stored: primary.getAll().features, selected: primary.getSelectedIds(), updates: sharedUpdates };
    });
    assert.deepEqual(saved, {
        stored: moved, selected: ['line'],
        updates: [{ action: 'change_coordinates', ids: ['boundary', 'line'], stored: moved }],
    });

    const history = await page.evaluate(() => {
        const { primary } = window.fixture;
        const undo = primary.undo();
        const undone = structuredClone(primary.getAll().features);
        const canUndo = primary.canUndo();
        const redo = primary.redo();
        return { undo, undone, canUndo, redo, redone: primary.getAll().features, canRedo: primary.canRedo() };
    });
    assert.deepEqual(history, { undo: true, undone: originals, canUndo: false, redo: true, redone: moved, canRedo: false });
}
