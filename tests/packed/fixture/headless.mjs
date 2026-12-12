import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';

const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
        assert.ok(!/^(maplibre-gl|polygon-clipping|robust-predicates|splaytree)(?:\/|$)/.test(specifier),
            `Unexpected runtime package import ${specifier}`);
        return nextResolve(specifier, context);
    },
});
try {
    const { default: GPISDraw } = await import('better-map-draw');
    const { createEditSession, drawFeature } = await import('better-map-draw/headless');
    const pin = drawFeature('packed-pin', { kind: 'pin', at: [139.75, 35.68] }, { name: 'Packed pin' });
    assert.deepEqual(pin, {
        type: 'Feature',
        id: 'packed-pin',
        geometry: { type: 'Point', coordinates: [139.75, 35.68] },
        properties: { name: 'Packed pin', shapeType: 'pin' },
    });
    const draw = new GPISDraw();
    draw.add(pin);
    assert.deepEqual(draw.getAll(), { type: 'FeatureCollection', features: [pin] });

    const initial = { type: 'FeatureCollection', features: [pin] };
    const session = createEditSession(initial);
    const road = drawFeature('packed-road', { kind: 'line', points: [[139.75, 35.68], [139.77, 35.69]] });
    assert.equal(session.canUndo(), false);
    assert.deepEqual(session.apply([
        { kind: 'add', feature: road },
        { kind: 'translate', id: pin.id, offset: { lng: 0, lat: 1 } },
    ]), { kind: 'committed' });
    const edited = {
        type: 'FeatureCollection',
        features: [{ ...pin, geometry: { type: 'Point', coordinates: [139.75, 36.68] } }, road],
    };
    assert.deepEqual(session.getAll(), edited);
    const rejected = session.apply([
        { kind: 'delete', id: pin.id },
        { kind: 'splitLine', id: road.id, segmentIndex: 1, fraction: 0.5 },
    ]);
    assert.equal(rejected.kind, 'rejected');
    assert.equal(rejected.commandIndex, 1);
    assert.match(rejected.reason, /segment index/);
    assert.deepEqual(session.getAll(), edited);
    assert.equal(session.undo(), true);
    assert.deepEqual(session.getAll(), initial);
    assert.equal(session.redo(), true);
    assert.deepEqual(session.getAll(), edited);

    const square = (id, west, east) => drawFeature(id, {
        kind: 'polygon', points: [[west, west], [east, west], [east, east], [west, east]],
    });
    const subject = square(0, 0, 6);
    const cutter = square('0', 2, 4);
    const cover = square('', -1, 7);
    const polygons = { type: 'FeatureCollection', features: [cutter, subject, cover] };
    const polygonSession = createEditSession(polygons);
    const cut = { kind: 'cutPolygon', id: 0, cutterId: '0' };
    assert.deepEqual(polygonSession.apply([cut]), { kind: 'committed' });
    const remainder = polygonSession.getAll();
    assert.deepEqual(remainder.features, [cutter, {
        ...subject,
        geometry: { type: 'Polygon', coordinates: [subject.geometry.coordinates[0], cutter.geometry.coordinates[0].toReversed()] },
    }, cover]);
    draw.deleteAll().add(polygons);
    draw.clearHistory();
    assert.equal(draw.cutPolygon(0, '0'), true);
    assert.deepEqual(draw.getAll(), remainder);

    assert.equal(polygonSession.undo(), true);
    assert.equal(polygonSession.canUndo(), false);
    const failedCut = polygonSession.apply([{ ...cut, cutterId: '' }, cut]);
    assert.equal(failedCut.kind, 'rejected');
    assert.equal(failedCut.commandIndex, 1);
    assert.deepEqual(polygonSession.getAll(), polygons);
    assert.equal(polygonSession.redo(), true);
    assert.deepEqual(polygonSession.getAll(), remainder);

    const line = drawFeature('0', { kind: 'line', points: [[0, 3], [6, 3]] });
    const splitInput = { type: 'FeatureCollection', features: [line, subject] };
    const splitSession = createEditSession(splitInput);
    assert.deepEqual(splitSession.apply([{ kind: 'splitPolygon', id: 0, lineId: '0' }]), { kind: 'committed' });
    const splitOutput = {
        ...splitInput,
        features: [line, {
            ...subject,
            geometry: { type: 'Polygon', coordinates: [[[0, 3], [6, 3], [6, 6], [0, 6], [0, 3]]] },
        }, {
            ...subject, id: 'gpis-draw-1',
            geometry: { type: 'Polygon', coordinates: [[[0, 0], [6, 0], [6, 3], [0, 3], [0, 0]]] },
        }],
    };
    assert.deepEqual(splitSession.getAll(), splitOutput);
    draw.deleteAll().add(splitInput);
    assert.equal(draw.splitPolygon(0, '0'), 'gpis-draw-1');
    assert.deepEqual(draw.getAll(), splitOutput);
    assert.equal(splitSession.undo(), true);
    assert.deepEqual(splitSession.getAll(), splitInput);
    assert.equal(splitSession.redo(), true);
    assert.deepEqual(splitSession.getAll(), splitOutput);

    const overlapping = square('0', 4, 8);
    const beforeMerge = { type: 'FeatureCollection', features: [pin, subject, overlapping] };
    const mergeSession = createEditSession(beforeMerge);
    const merge = { kind: 'mergePolygons', ids: ['0', 0] };
    const merged = { type: 'FeatureCollection', features: [pin, {
        ...subject,
        geometry: { type: 'Polygon', coordinates: [[[0, 0], [6, 0], [6, 4], [8, 4], [8, 8], [4, 8], [4, 6], [0, 6], [0, 0]]] },
    }] };
    assert.deepEqual(mergeSession.apply([merge]), { kind: 'committed' });
    assert.deepEqual(mergeSession.getAll(), merged);
    assert.equal(mergeSession.undo(), true);
    assert.deepEqual(mergeSession.getAll(), beforeMerge);
    assert.equal(mergeSession.redo(), true);
    assert.deepEqual(mergeSession.getAll(), merged);

    draw.deleteAll().add(beforeMerge);
    draw.clearHistory();
    assert.equal(draw.mergePolygons(merge.ids), 0);
    assert.deepEqual(draw.getAll(), merged);
    assert.equal(draw.undo(), true);
    assert.deepEqual(draw.getAll(), beforeMerge);
    assert.equal(draw.canUndo(), false);

    const noticesPath = new URL('../THIRD_PARTY_NOTICES.txt', import.meta.resolve('better-map-draw'));
    const notices = await readFile(noticesPath, 'utf8');
    for (const name of ['polygon-clipping', 'robust-predicates', 'splaytree']) {
        assert.ok(notices.includes(`\n\n${name}\n\n`) || notices.startsWith(`${name}\n\n`));
    }
} finally {
    hooks.deregister();
}
