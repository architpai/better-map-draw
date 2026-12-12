import assert from 'node:assert/strict';

export async function checkEditIntegrity(page) {
    const original = await page.evaluate(() => {
        const { primary } = window.fixture;
        primary.setSnapEnabled(false).setSingleFeatureMode(true);
        primary.add({ type: 'Feature', id: 'original', geometry: { type: 'Point', coordinates: [0, 0] }, properties: {} });
        primary.clearHistory();
        window.fixture.saves = [];
        for (const event of ['draw.create', 'draw.delete', 'draw.update']) {
            primary.on(event, () => window.fixture.saves.push(event));
        }
        return primary.getAll();
    });

    for (const [mode, lastX] of [['draw_polygon', 200], ['draw_rectangle', 400]]) {
        await page.evaluate(mode => { window.fixture.primary.changeMode(mode); }, mode);
        await page.mouse.click(200, 300);
        await page.mouse.click(400, 300);
        await page.mouse.click(lastX, 300);
        if (mode === 'draw_polygon') await page.keyboard.press('Enter');
        const state = await page.evaluate(() => {
            const { primary, saves } = window.fixture;
            return { stored: primary.getAll(), undo: primary.canUndo(), saves };
        });
        assert.deepEqual(state, { stored: original, undo: false, saves: [] }, mode);
    }

    for (const id of [0, '']) {
        await page.evaluate(id => {
            const { primary, map } = window.fixture;
            primary.changeMode('simple_select').deleteAll().setSingleFeatureMode(false);
            const coordinates = [[160, 300], [560, 300]].map(point => map.unproject(point).toArray());
            primary.add({ type: 'Feature', id, geometry: { type: 'LineString', coordinates }, properties: {} });
            primary.changeMode('direct_select', { featureId: id });
        }, id);
        await page.waitForFunction(() => window.fixture.map.loaded());
        await page.mouse.move(260, 300);
        await page.mouse.click(260, 300);
        await page.mouse.move(260, 210);
        await page.mouse.click(260, 210);
        const vertices = await page.evaluate(id => window.fixture.primary.get(id).geometry.coordinates.length, id);
        assert.equal(vertices, 3, `Insert vertex on line ${JSON.stringify(id)}`);
    }
}
