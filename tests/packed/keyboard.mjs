import assert from 'node:assert/strict';
import { checkTraceKeyboard } from './trace.mjs';

const keyboardTarget = '.gpis-draw-keyboard-target';

async function pressTool(page, name) {
    await page.getByRole('button', { name, exact: true }).focus();
    await page.keyboard.press('Space');
    assert.equal(await page.locator('.maplibregl-canvas').evaluate(canvas => canvas === document.activeElement), true);
}

async function nativePan(page, key) {
    const before = await page.evaluate(() => window.fixture.map.getCenter().toArray());
    await page.keyboard.press(key);
    await page.waitForFunction(([lng, lat]) => {
        const { map } = window.fixture;
        const center = map.getCenter();
        return !map.isMoving() && Math.hypot(center.lng - lng, center.lat - lat) > 0.0001;
    }, before);
}

async function featureScreenPoint(page, id) {
    return page.evaluate(id => {
        const { map, primary } = window.fixture;
        const { type, coordinates } = primary.get(id).geometry;
        const point = type === 'Point' ? coordinates : type === 'LineString' ? coordinates[0] : coordinates[0][0];
        const { x, y } = map.project(point);
        return { x, y };
    }, id);
}

function assertStep(before, after, dx, dy) {
    assert.ok(Math.hypot(after.x - before.x - dx, after.y - before.y - dy) < 0.02,
        `Expected screen step [${dx}, ${dy}], got [${after.x - before.x}, ${after.y - before.y}]`);
}

async function waitForKeyboardHandle(page, meta) {
    await page.waitForFunction(meta => window.fixture.map.queryRenderedFeatures().some(({ source, properties }) =>
        source === 'primary' && properties.meta === meta && properties.keyboardSelected === true), meta);
}

async function checkKeyboardLine(page) {
    const start = await page.evaluate(() => {
        const { map, reference } = window.fixture;
        map.jumpTo({ center: [reference[0] + 0.0002, reference[1]], padding: { left: 6, right: 0, top: 0, bottom: 0 } });
        return reference;
    });
    const drawLine = page.getByRole('button', { name: 'Draw line' });
    await page.keyboard.press('Tab');
    assert.equal(await page.locator('.maplibregl-canvas').evaluate(canvas => canvas === document.activeElement), true);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    assert.equal(await drawLine.evaluate(button => button === document.activeElement), true);
    await page.keyboard.press('Space');
    assert.equal(await drawLine.getAttribute('aria-pressed'), 'true');
    const target = await page.locator(`${keyboardTarget}:visible`).boundingBox();
    const canvas = await page.locator('.maplibregl-canvas').boundingBox();
    assert.equal(target.x + target.width / 2, canvas.x + canvas.width / 2);
    assert.equal(target.y + target.height / 2, canvas.y + canvas.height / 2);

    await page.keyboard.down('Space');
    await page.keyboard.down('Space');
    await page.keyboard.up('Space');
    assert.equal(await page.getByRole('button', { name: 'Done' }).isDisabled(), true);
    await nativePan(page, 'ArrowRight');
    const end = await page.evaluate(() => {
        const { map } = window.fixture;
        const canvas = map.getCanvas();
        return map.unproject([canvas.clientWidth / 2, canvas.clientHeight / 2]).toArray();
    });
    await page.keyboard.press('Space');
    assert.equal(await page.getByRole('button', { name: 'Done' }).isEnabled(), true);
    await page.keyboard.press('Enter');
    const line = await page.evaluate(() => window.fixture.primary.getAll().features[0]);
    assert.equal(line.geometry.type, 'LineString');
    assert.equal(line.geometry.coordinates.length, 2);
    for (const [index, [lng, lat]] of [start, end].entries()) {
        const [actualLng, actualLat] = line.geometry.coordinates[index];
        assert.ok(Math.hypot(actualLng - lng, actualLat - lat) < 0.000001, `Unexpected line vertex ${index}`);
    }

    const camera = await page.evaluate(() => {
        const { primary, map } = window.fixture;
        primary.clearHistory();
        map.jumpTo({ bearing: 32, pitch: 47 });
        return map.getCenter().toArray();
    });
    await page.keyboard.press(']');
    await waitForKeyboardHandle(page, 'vertex');
    const before = await featureScreenPoint(page, line.id);
    await page.keyboard.down('Shift');
    await page.keyboard.down('ArrowDown');
    await page.keyboard.down('ArrowDown');
    await page.keyboard.up('ArrowDown');
    await page.keyboard.up('Shift');
    const nudged = await featureScreenPoint(page, line.id);
    assertStep(before, nudged, 0, 10);
    assert.deepEqual(await page.evaluate(() => {
        const { map, keyboardUpdates } = window.fixture;
        return { center: map.getCenter().toArray(), pitch: map.getPitch(), keyboardUpdates };
    }), { center: camera, pitch: 47, keyboardUpdates: [{ action: 'change_coordinates', ids: [line.id] }] });

    await page.keyboard.press('Control+z');
    assert.deepEqual(await page.evaluate(() => {
        const { primary } = window.fixture;
        return { geometry: primary.getAll().features[0].geometry, canUndo: primary.canUndo() };
    }), { geometry: line.geometry, canUndo: false });
    await page.keyboard.press('Control+Shift+z');
    assertStep(before, await featureScreenPoint(page, line.id), 0, 10);

    await page.keyboard.press(']');
    await page.keyboard.down('Escape');
    await page.keyboard.down('Escape');
    await page.keyboard.up('Escape');
    assert.deepEqual(await page.evaluate(() => {
        const { primary } = window.fixture;
        return [primary.getMode(), primary.getSelectedIds()];
    }), ['simple_select', [line.id]]);
    await page.keyboard.press('Escape');
    assert.deepEqual(await page.evaluate(() => window.fixture.primary.getSelectedIds()), []);
    await nativePan(page, 'ArrowLeft');

    await pressTool(page, 'Draw line');
    await page.keyboard.press('Space');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => window.fixture.primary.getAll().features.length), 1);
}

async function checkKeyboardBox(page) {
    await page.evaluate(() => {
        const { map, primary } = window.fixture;
        primary.deleteAll();
        map.jumpTo({ center: [0, 0], bearing: 0, pitch: 0, padding: { left: 0 } });
        for (const [id, point] of [['group-a', [430, 330]], ['group-b', [470, 370]], ['outside', [350, 350]]]) {
            primary.add({ type: 'Feature', id, properties: {}, geometry: { type: 'Point', coordinates: map.unproject(point).toArray() } });
        }
        primary.clearHistory();
        window.fixture.keyboardUpdates.length = 0;
    });
    await page.waitForFunction(() => new Set(window.fixture.map.queryRenderedFeatures()
        .filter(({ source, properties }) => source === 'primary' && properties.id !== undefined)
        .map(({ properties }) => properties.id)).size === 3);
    await pressTool(page, 'Box select');
    await page.keyboard.press('Space');
    assert.equal(await page.evaluate(() => window.fixture.primary.getActionState().placement), 'box_second_corner');
    await nativePan(page, 'ArrowRight');
    await nativePan(page, 'ArrowDown');
    await page.keyboard.press('Space');
    const selected = await page.evaluate(() => window.fixture.primary.getSelectedIds());
    assert.deepEqual([...selected].sort(), ['group-a', 'group-b']);
    assert.equal(await page.evaluate(() => window.fixture.primary.canUndo()), false);
    const before = await featureScreenPoint(page, selected[0]);
    await page.keyboard.press('ArrowLeft');
    assertStep(before, await featureScreenPoint(page, selected[0]), -1, 0);
    const [update] = await page.evaluate(() => window.fixture.keyboardUpdates);
    assert.equal(update.action, 'move');
    assert.deepEqual(update.ids.sort(), ['group-a', 'group-b']);
    await page.keyboard.press('Control+z');
    assertStep(before, await featureScreenPoint(page, selected[0]), 0, 0);
    assert.equal(await page.evaluate(() => window.fixture.primary.canUndo()), false);
}

async function checkKeyboardRectangle(page) {
    const original = await page.evaluate(() => {
        const { map, primary } = window.fixture;
        primary.deleteAll();
        map.jumpTo({ center: [0, 0], bearing: 0, pitch: 0 });
        const corners = [[396, 282], [404, 282], [404, 318], [396, 318], [396, 282]];
        const geometry = { type: 'Polygon', coordinates: [corners.map(point => map.unproject(point).toArray())] };
        primary.add({ type: 'Feature', id: 'resize', properties: { shapeType: 'rectangle' }, geometry });
        primary.clearHistory();
        window.fixture.keyboardUpdates.length = 0;
        return geometry;
    });
    await page.waitForFunction(() => window.fixture.map.queryRenderedFeatures().some(({ source, properties }) =>
        source === 'primary' && properties.id === 'resize'));

    await page.keyboard.press('Space');
    assert.deepEqual(await page.evaluate(() => window.fixture.primary.getSelectedIds()), ['resize']);
    await page.keyboard.press(']');
    await waitForKeyboardHandle(page, 'resize-handle');
    const before = await featureScreenPoint(page, 'resize');
    await page.keyboard.press('Shift+ArrowRight');
    assert.deepEqual(await page.evaluate(() => {
        const { primary, map, keyboardUpdates } = window.fixture;
        return { geometry: primary.get('resize').geometry, undo: primary.canUndo(), bearing: map.getBearing(), keyboardUpdates };
    }), { geometry: original, undo: false, bearing: 0, keyboardUpdates: [] });
    await page.keyboard.press('ArrowLeft');
    assertStep(before, await featureScreenPoint(page, 'resize'), -1, 0);
    assert.deepEqual(await page.evaluate(() => window.fixture.keyboardUpdates), [{ action: 'resize', ids: ['resize'] }]);
}

async function checkKeyboardCircle(page) {
    await page.evaluate(() => {
        const { map, primary } = window.fixture;
        primary.deleteAll();
        map.jumpTo({ center: [0, 0], bearing: 21, pitch: 35 });
    });
    await pressTool(page, 'Draw circle');
    await page.keyboard.press('Space');
    await nativePan(page, 'ArrowRight');
    await page.keyboard.press('Space');
    const original = await page.evaluate(() => {
        const { primary, keyboardUpdates } = window.fixture;
        primary.clearHistory();
        keyboardUpdates.length = 0;
        return primary.getSelected()[0];
    });
    assert.equal(original.properties.shapeType, 'circle');
    await page.keyboard.press(']');
    await waitForKeyboardHandle(page, 'resize-handle');
    const before = await featureScreenPoint(page, original.id);
    await page.keyboard.press('ArrowDown');
    assertStep(before, await featureScreenPoint(page, original.id), 0, 1);
    assert.deepEqual(await page.evaluate(() => window.fixture.keyboardUpdates), [{ action: 'resize', ids: [original.id] }]);
    await page.keyboard.press('Control+z');
    assert.deepEqual(await page.evaluate(() => {
        const { primary } = window.fixture;
        return { feature: primary.getSelected()[0], canUndo: primary.canUndo() };
    }), { feature: original, canUndo: false });
}

async function checkNativeControls(page) {
    await page.evaluate(() => {
        const { map } = window.fixture;
        const field = document.createElement('input');
        field.type = 'number';
        field.value = '5';
        field.setAttribute('aria-label', 'Number field');
        map.getContainer().append(field);
        field.focus();
    });
    assert.equal(await page.locator(`${keyboardTarget}:visible`).count(), 0);
    await page.keyboard.press('ArrowUp');
    assert.equal(await page.getByRole('spinbutton').inputValue(), '6');
    await page.evaluate(() => {
        const { map, control, secondary } = window.fixture;
        map.removeControl(control);
        secondary.changeMode('draw_point');
        map.getCanvas().focus();
    });
    assert.equal(await page.locator(keyboardTarget).count(), 0);
    await page.keyboard.press('Space');
    assert.equal(await page.evaluate(() => window.fixture.secondary.getAll().features.length), 1);
    await nativePan(page, 'ArrowUp');
}

export async function checkKeyboardInput(page) {
    await page.evaluate(() => {
        const { primary } = window.fixture;
        window.fixture.keyboardUpdates = [];
        primary.on('draw.update', ({ action, features }) => {
            window.fixture.keyboardUpdates.push({ action, ids: features.map(({ id }) => id) });
        });
    });
    await checkKeyboardLine(page);
    await checkKeyboardBox(page);
    await checkKeyboardRectangle(page);
    await checkKeyboardCircle(page);
    await checkTraceKeyboard(page);
    await checkNativeControls(page);
}
