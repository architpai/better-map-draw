import { afterEach, describe, expect, it, vi } from 'vitest';
import { Map } from 'maplibre-gl';
import GPISDraw from '../src/index.js';

vi.mock('maplibre-gl');

const feature = (id, type, coordinates, properties = {}) => ({
    type: 'Feature', id, geometry: { type, coordinates }, properties,
});
const line = (id, coordinates, properties) => feature(id, 'LineString', coordinates, properties);

let draw;

function editor(options = {}) {
    const map = new Map();
    let panEnabled = true;
    map.dragPan = {
        isEnabled: () => panEnabled,
        enable: () => { panEnabled = true; },
        disable: () => { panEnabled = false; },
    };
    map.project.mockImplementation(position => {
        const [x, y] = Array.isArray(position) ? position : [position.lng, position.lat];
        return { x, y };
    });
    map.unproject.mockImplementation(([lng, lat]) => ({ lng, lat, toArray: () => [lng, lat] }));
    draw = new GPISDraw(options).addTo(map);

    return {
        map,
        pointer(type, [x, y]) {
            const [, listener] = map.on.mock.calls.findLast(([event]) => event === type);
            listener({ point: { x, y }, lngLat: { lng: x, lat: y }, preventDefault() {} });
        },
        handle(id, path, meta = 'vertex') {
            draw.changeMode('direct_select', { featureId: id });
            map.queryRenderedFeatures.mockReturnValue([{ properties: { meta, parent: id, coord_path: path } }]);
        },
        rendered() {
            return map.getSource(draw.options.sourcePrefix).setData.mock.lastCall[0].features
                .filter(({ id }) => id !== undefined)
                .map(({ id, geometry }) => [id, geometry.coordinates]);
        },
    };
}

function stored() {
    return draw.getAll().features.map(({ id, geometry }) => [id, geometry.coordinates]);
}

const pair = [
    ['side', [[20, 30, 3], [40, 30, 4]]],
    ['active', [[10, 15], [20, 30, 7], [25, 33]]],
];

function addPair() {
    draw.add({ type: 'FeatureCollection', features: pair.map(([id, coordinates]) => line(id, structuredClone(coordinates))) });
    draw.clearHistory();
}

function seedRedo() {
    draw.add(feature('redo', 'Point', [50, 50]));
    expect(draw.undo()).toBe(true);
    expect(draw.canRedo()).toBe(true);
}

afterEach(() => {
    draw?.remove();
    vi.restoreAllMocks();
});

describe('shared vertex editing', () => {
    it('renders all linked drafts before making one ordered, undoable edit', () => {
        const { pointer, handle, rendered } = editor({ sharedVertexEditing: true });
        addPair();
        handle('active', '0.1');
        const updates = vi.fn(() => structuredClone(stored()));
        const edit = vi.spyOn(draw.store, 'edit');
        draw.on('draw.update', updates);

        pointer('mousedown', [20, 30]);
        pointer('mousemove', [26, 38]);
        expect(stored()).toEqual(pair);
        expect(rendered()).toEqual([
            ['side', [[26, 38, 3], [40, 30, 4]]],
            ['active', [[10, 15], [26, 38, 7], [25, 33]]],
        ]);
        expect(draw.canUndo()).toBe(false);
        expect(updates).not.toHaveBeenCalled();
        expect(edit).not.toHaveBeenCalled();

        pointer('mouseup', [28, 41]);
        const moved = [
            ['side', [[28, 41, 3], [40, 30, 4]]],
            ['active', [[10, 15], [28, 41, 7], [25, 33]]],
        ];
        expect(stored()).toEqual(moved);
        expect(draw.getSelectedIds()).toEqual(['active']);
        expect(edit).toHaveBeenCalledOnce();
        expect(updates).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            action: 'change_coordinates', features: [draw.get('side'), draw.get('active')],
        }));
        expect(updates.mock.results[0].value).toEqual(moved);

        expect(draw.undo()).toBe(true);
        expect(stored()).toEqual(pair);
        expect(draw.undo()).toBe(false);
        expect(draw.redo()).toBe(true);
        expect(stored()).toEqual(moved);
        expect(draw.redo()).toBe(false);
    });

    it('defaults off and uses the setter for subsequent two-pick moves', () => {
        const { pointer, handle, rendered } = editor();
        addPair();
        handle('active', '0.1');
        expect(draw.options.sharedVertexEditing).toBe(false);
        pointer('click', [20, 30]);
        pointer('click', [21, 32]);
        expect(draw.get('side').geometry.coordinates).toEqual(pair[0][1]);
        expect(draw.get('active').geometry.coordinates[1]).toEqual([21, 32, 7]);

        expect(draw.undo()).toBe(true);
        handle('active', '0.1');
        expect(draw.setSharedVertexEditing(true)).toBe(draw);
        pointer('click', [20, 30]);
        expect(draw.getActionState().placement).toBe('vertex_destination');
        pointer('mousemove', [27, 31]);
        expect(stored()).toEqual(pair);
        expect(rendered()[0][1][0]).toEqual([27, 31, 3]);
        pointer('click', [28, 34]);
        expect(draw.get('side').geometry.coordinates[0]).toEqual([28, 34, 3]);
        expect(draw.get('active').geometry.coordinates[1]).toEqual([28, 34, 7]);
        expect(draw.getActionState().placement).toBeUndefined();
    });

    it('matches exact XY across rings, parts, and distinct IDs in the stored world', () => {
        const { pointer, handle } = editor({ sharedVertexEditing: true });
        const closed = [[20, 30, 6, 17], [25, 30, 8], [25, 35, 9], [20, 30, 6, 17]];
        const shell = [[10, 20], [35, 20], [35, 50], [10, 50], [10, 20]];
        const hole = [[20, 30, 10], [21, 32, 11], [22, 30, 12], [20, 30, 10]];
        const otherPart = [[20, 30, 14], [18, 29], [18, 30], [20, 30, 14]];
        const shape = [[[20, 30], [24, 30], [24, 33], [20, 33], [20, 30]]];
        const exclusions = [
            line('near', [[20 + 1e-9, 30], [15, 32]]),
            line('world', [[380, 30], [383, 33]]),
            feature('point', 'Point', [20, 30]),
            feature('rect', 'Polygon', shape, { shapeType: 'rectangle' }),
            feature('circle', 'Polygon', shape, { shapeType: 'circle' }),
        ];
        const originals = [
            line('0', [[20, 30, 3], [22, 31], [20, 30, 4]], { road: 'west' }),
            feature('multi', 'MultiPolygon', [[shell, hole], [otherPart]]),
            feature(0, 'Polygon', [closed], { name: 'east' }),
            ...exclusions,
        ];
        draw.add({ type: 'FeatureCollection', features: originals });
        handle(0, '0.3');
        const updates = vi.fn();
        draw.on('draw.update', updates);

        // Pick the closing coordinate in a rendered world copy 360 degrees east.
        pointer('mousedown', [380, 30]);
        pointer('mouseup', [381, 34]);
        expect(draw.get('0')).toEqual(line('0', [[21, 34, 3], [22, 31], [21, 34, 4]], { road: 'west' }));
        expect(draw.get(0)).toEqual(feature(0, 'Polygon', [
            [[21, 34, 6, 17], closed[1], closed[2], [21, 34, 6, 17]],
        ], { name: 'east' }));
        expect(draw.get('multi').geometry.coordinates).toEqual([
            [shell, [[21, 34, 10], hole[1], hole[2], [21, 34, 10]]],
            [[[21, 34, 14], otherPart[1], otherPart[2], [21, 34, 14]]],
        ]);
        expect(exclusions.map(({ id }) => draw.get(id))).toEqual(exclusions);
        expect(draw.getSelectedIds()).toEqual([0]);
        expect(updates).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            action: 'change_coordinates', features: [draw.get('0'), draw.get('multi'), draw.get(0)],
        }));
    });

    it('runs axis guides before one snap query and excludes all participants by exact ID', () => {
        const { pointer, handle, rendered } = editor({
            sharedVertexEditing: true,
            guideOptions: { enabled: true, tolerance: 6 },
            snapOptions: { enabled: true, targets: 'vertices', distance: 6 },
        });
        const ring = [[20, 30], [42, 35], [60, 50], [20, 30], [10, 45], [20, 30]];
        draw.add({ type: 'FeatureCollection', features: [
            feature(0, 'Polygon', [ring]),
            line('side', [[20, 30], [25, 35], [45, 31]]),
            feature('0', 'Point', [26, 36]),
        ] });
        handle(0, '0.0');
        const snap = vi.spyOn(draw._getPlugin('snap'), 'findSnapTarget');
        pointer('mousedown', [20, 30]);
        pointer('mousemove', [25, 33]);

        expect(snap).toHaveBeenCalledExactlyOnceWith({ x: 25, y: 35 }, 6, {
            excludeFeatureIds: [0, 'side'], snapMode: 'normal',
        });
        expect(rendered()).toEqual([
            [0, [[[26, 36], ring[1], ring[2], [26, 36], ring[4], [26, 36]]]],
            ['side', [[26, 36], [25, 35], [45, 31]]],
            ['0', [26, 36]],
        ]);
        expect(draw.get(0).geometry.coordinates).toEqual([ring]);
        expect(draw.get('side').geometry.coordinates[0]).toEqual([20, 30]);
    });

    it('keeps a reference path at its original coordinates', () => {
        const reference = line('reference', [[20, 30], [44, 31]]);
        const { pointer, handle } = editor({
            sharedVertexEditing: true,
            snapOptions: { referenceFeatures: { type: 'FeatureCollection', features: [reference] } },
        });
        addPair();
        handle('active', '0.1');
        pointer('click', [20, 30]);
        pointer('click', [27, 39]);
        expect(draw.get('side').geometry.coordinates[0]).toEqual([27, 39, 3]);
        expect(draw.get('reference')).toBeNull();

        draw.setSnapEnabled(true);
        expect(draw.querySnapTarget({ x: 20, y: 30 }, 1)).toEqual(expect.objectContaining({
            type: 'vertex', lngLat: { lng: 20, lat: 30 },
        }));
        expect(reference.geometry.coordinates).toEqual([[20, 30], [44, 31]]);
    });

    it('freezes the participating addresses on press and retains live properties', () => {
        const { pointer, handle } = editor({ sharedVertexEditing: true });
        addPair();
        handle('active', '0.1');
        pointer('mousedown', [20, 30]);
        draw.setSharedVertexEditing(false);
        draw.add(line('new', [[20, 30], [19, 35]]));
        pointer('mousemove', [26, 32]);
        draw.setFeatureProperty('side', 'label', 'renamed');
        draw.setFeatureProperty('active', 'label', 'active name');
        draw.clearHistory();

        pointer('mouseup', [28, 34]);
        expect(draw.get('new').geometry.coordinates[0]).toEqual([20, 30]);
        expect(draw.get('side')).toEqual(line('side', [[28, 34, 3], [40, 30, 4]], { label: 'renamed' }));
        expect(draw.get('active')).toEqual(line('active', [[10, 15], [28, 34, 7], [25, 33]], { label: 'active name' }));
        expect(draw.undo()).toBe(true);
        expect(draw.get('side')).toEqual(line('side', pair[0][1], { label: 'renamed' }));
        expect(draw.get('active')).toEqual(line('active', pair[1][1], { label: 'active name' }));
        expect(draw.canUndo()).toBe(false);
    });

    it('keeps inserting and deleting vertices local to the selected feature', () => {
        const { pointer, handle, map } = editor({ sharedVertexEditing: true });
        addPair();
        handle('active', '0.0', 'midpoint');
        pointer('click', [20, 30]);
        pointer('click', [28, 34]);
        expect(draw.get('active').geometry.coordinates).toEqual([[10, 15], [28, 34], [20, 30, 7], [25, 33]]);
        expect(draw.get('side').geometry.coordinates).toEqual(pair[0][1]);

        handle('active', '0.2');
        pointer('click', [20, 30]);
        pointer('mousemove', [28, 34]);
        map.getCanvas().dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete' }));
        expect(draw.get('active').geometry.coordinates).toEqual([[10, 15], [28, 34], [25, 33]]);
        expect(draw.get('side').geometry.coordinates).toEqual(pair[0][1]);
    });

    it.each(['cancel', 'no-op'])('keeps selection and redo after a linked %s', outcome => {
        const { pointer, handle, rendered } = editor({ sharedVertexEditing: true });
        addPair();
        seedRedo();
        handle('active', '0.1');
        const updates = vi.fn();
        draw.on('draw.update', updates);
        pointer('mousedown', [20, 30]);
        pointer('mousemove', [28, 34]);
        if (outcome === 'cancel') {
            expect(draw.cancel()).toBe(true);
            pointer('mouseup', [28, 34]);
        } else {
            pointer('mouseup', [20, 30]);
        }
        expect(rendered()).toEqual(pair);
        expect(stored()).toEqual(pair);
        expect(draw.getSelectedIds()).toEqual(['active']);
        expect(draw.canUndo()).toBe(false);
        expect(draw.canRedo()).toBe(true);
        expect(updates).not.toHaveBeenCalled();
    });

    it.each(['source replacement', 'geometry replacement', 'in-place mutation'])('rejects %s after the last preview', change => {
        const { pointer, handle, rendered } = editor({ sharedVertexEditing: true });
        addPair();
        seedRedo();
        handle('active', '0.1');
        const updates = vi.fn();
        draw.on('draw.update', updates);
        pointer('mousedown', [20, 30]);
        pointer('mousemove', [26, 38]);
        const mutate = () => {
            draw.off('draw.render', mutate);
            const side = draw.get('side');
            if (change === 'source replacement') draw.store.features.set('side', structuredClone(side));
            else if (change === 'geometry replacement') side.geometry = structuredClone(side.geometry);
            else side.geometry.coordinates[1][2] = 99;
        };
        draw.on('draw.render', mutate);
        pointer('mouseup', [28, 41]);

        const expected = structuredClone(pair);
        if (change === 'in-place mutation') expected[0][1][1][2] = 99;
        expect(stored()).toEqual(expected);
        expect(rendered()).toEqual(expected);
        expect(draw.getSelectedIds()).toEqual(['active']);
        expect(draw.canUndo()).toBe(false);
        expect(draw.canRedo()).toBe(true);
        expect(updates).not.toHaveBeenCalled();
    });

    it.each(['throwing', 'skipped'])('rolls back a %s second write', failure => {
        const { pointer, handle, rendered } = editor({ sharedVertexEditing: true });
        addPair();
        seedRedo();
        handle('active', '0.1');
        const updates = vi.fn();
        draw.on('draw.update', updates);
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const update = draw.store.update.bind(draw.store);
        const first = draw.get('side');
        const original = first.geometry;
        let firstWriteApplied = false;
        const write = vi.spyOn(draw.store, 'update').mockImplementation((id, changes) => {
            if (id === 'side') return update(id, changes);
            firstWriteApplied = first.geometry !== original;
            if (failure === 'throwing') throw new Error('second write failed');
        });
        pointer('click', [20, 30]);
        pointer('mousemove', [26, 38]);
        pointer('click', [28, 41]);

        expect(write.mock.calls.map(([id]) => id)).toEqual(['side', 'active']);
        expect(firstWriteApplied).toBe(true);
        expect(draw.get('side')).toBe(first);
        expect(first.geometry).toBe(original);
        expect(stored()).toEqual(pair);
        expect(rendered()).toEqual(pair);
        expect(draw.getSelectedIds()).toEqual(['active']);
        expect(draw.getActionState().placement).toBeUndefined();
        expect(draw.canUndo()).toBe(false);
        expect(draw.canRedo()).toBe(true);
        expect(updates).not.toHaveBeenCalled();
    });
});
