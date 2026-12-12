import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Map as MapLibreMap } from 'maplibre-gl';
import GPISDraw from '../src/index.js';

vi.mock('maplibre-gl');

const square = (x, y, size = 2) => [[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]];
const polygon = (id, coordinates, properties = {}) => ({
    type: 'Feature', id, properties, geometry: { type: 'Polygon', coordinates },
});
const point = id => ({ type: 'Feature', id, properties: {}, geometry: { type: 'Point', coordinates: [1, 1] } });
const collection = features => ({ type: 'FeatureCollection', features });

let map;
let draw;

beforeEach(() => {
    map = new MapLibreMap();
    draw = new GPISDraw().addTo(map);
});

afterEach(() => draw.remove());

function seedRedo() {
    draw.clearHistory().setFeatureProperty(0, 'name', 'rename');
    expect(draw.undo()).toBe(true);
}

function expectRejected(eligible) {
    const before = structuredClone(draw.getAll());
    const selected = draw.getSelectedIds();
    map.fire.mockClear();

    expect(draw.canCombineSelectedPolygons()).toBe(eligible);
    expect(draw.combineSelectedPolygons()).toBeNull();
    expect(draw.getAll()).toEqual(before);
    expect(draw.getSelectedIds()).toEqual(selected);
    expect(draw.canUndo()).toBe(false);
    expect(draw.canRedo()).toBe(true);
    expect(map.fire).not.toHaveBeenCalled();
}

describe('combine selected polygons', () => {
    it('keeps the earliest feature and copies parts in collection order, with one undo entry', () => {
        const shell = square(0, 0, 10).reverse();
        const hole = [[1, 1, 6], [3, 1, 7], [3, 3, 8], [1, 3, 9], [1, 1, 6]];
        const survivor = polygon(0, [shell, hole, square(5, 5)], { name: 'kept', details: { code: 5 } });
        survivor.geometry.bbox = [0, 0, 10, 10];
        const second = polygon('0', [square(15, 0)], { name: 'second', note: 'removed' });
        const third = polygon('third', [square(20, 0)], { name: 'third' });
        const originals = collection([point('before'), survivor, point('between'), second, third, point('after')]);
        const before = structuredClone(originals);
        draw.add(originals);
        draw.clearHistory().select(['third', '0', 0]);

        const events = [];
        const types = ['draw.delete', 'draw.update', 'draw.create', 'draw.historychange'];
        const observe = (channel, { type, features, action }) => events.push({
            channel, type, features: structuredClone(features), action,
            stored: structuredClone(draw.getAll()), selected: draw.getSelectedIds(), undo: draw.canUndo(),
        });
        map.fire.mockImplementation((type, event) => {
            if (types.includes(type)) observe('map', event);
        });
        for (const type of types) draw.on(type, event => observe('editor', event));

        expect(draw.canCombineSelectedPolygons()).toBe(true);
        expect(draw.combineSelectedPolygons()).toBe(0);
        const combined = {
            ...before.features[1],
            geometry: {
                type: 'MultiPolygon', coordinates: [1, 3, 4].map(index => before.features[index].geometry.coordinates),
            },
        };
        const after = collection([before.features[0], combined, before.features[2], before.features[5]]);
        expect(draw.getAll()).toEqual(after);
        expect(draw.getSelectedIds()).toEqual([0]);
        expect(draw.canCombineSelectedPolygons()).toBe(false);
        expect(draw.get(0).geometry.coordinates[1]).not.toBe(second.geometry.coordinates);
        expect(events).toEqual([
            ['draw.delete', [before.features[3], before.features[4]], undefined],
            ['draw.update', [combined], 'combine_polygons'],
            ['draw.historychange', undefined, undefined],
        ].flatMap(([type, features, action]) => ['map', 'editor'].map(channel => ({
            channel, type, features, action, stored: after, selected: [0], undo: true,
        }))));

        expect(draw.undo()).toBe(true);
        expect(draw.getAll()).toEqual(before);
        expect(draw.canUndo()).toBe(false);
        expect(draw.redo()).toBe(true);
        expect(draw.getAll()).toEqual(after);
        expect(draw.getSelectedIds()).toEqual([0]);
    });

    it('rolls back the survivor update and the first removal if the second removal fails', () => {
        draw.add(collection([point('before'), polygon(0, [square(0, 0)]), point('between'),
            polygon('0', [square(4, 0)]), polygon('third', [square(8, 0)]), point('after')]));
        seedRedo();
        draw.select(['third', '0', 0]);
        const edge = { featureId: '0', startIdx: 0, endIdx: 1 };
        draw.selection.setSelectedEdge(edge);
        const remove = draw.store.delete.bind(draw.store);
        const deletion = vi.spyOn(draw.store, 'delete').mockImplementationOnce(remove).mockReturnValueOnce(false);
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});

        try {
            expectRejected(true);
            expect(deletion.mock.calls).toEqual([['0'], ['third']]);
            expect(draw.selection.getSelectedEdge()).toBe(edge);
        } finally {
            deletion.mockRestore();
            warning.mockRestore();
        }
        expect(draw.redo()).toBe(true);
        expect(draw.get(0).properties.name).toBe('rename');
    });

    it.each([
        ['a point', point('other')],
        ['a MultiPolygon', { ...polygon('other', []), geometry: { type: 'MultiPolygon', coordinates: [[square(8, 0)]] } }],
        ['a circle tag', polygon('other', [square(8, 0)], { shapeType: 'circle' })],
        ['a rectangle tag', polygon('other', [square(8, 0)], { shapeType: 'rectangle' })],
        ['a missing ID', null],
    ])('rejects the entire selection when it includes %s', (_, other) => {
        draw.add(collection([polygon(0, [square(0, 0)]), polygon('0', [square(4, 0)])]));
        if (other) draw.add(other);
        seedRedo();
        draw.select([0, '0', 'other']);
        expectRejected(false);
    });

    it.each([
        ['one feature', () => draw.select(0)],
        ['single-feature mode', () => draw.setSingleFeatureMode(true)],
        ['box select mode', () => draw.changeMode('box_select')],
    ])('rejects combining in %s', (_, setState) => {
        draw.add(collection([polygon(0, [square(0, 0)]), polygon('0', [square(4, 0)])]));
        seedRedo();
        draw.select(['0', 0]);
        setState();
        expectRejected(false);
    });

    it.each([
        ['crossing shells', [square(8, 8, 4)]],
        ['shells sharing an edge', [square(10, 2)]],
        ['shells sharing a vertex', [square(10, 10)]],
        ['a shell inside another part’s hole', [square(2, 2, 1)]],
        ['an open shell', [square(15, 0).slice(0, -1)]],
        ['different ordinates at a ring closure', [square(15, 0), [[15.2, 0.2, 3], [16.5, 0.2, 4], [16.5, 1, 5], [15.2, 0.2, 6]]]],
        ['a self-intersecting shell', [[[15, 0], [19, 3], [15, 3], [18, 0], [15, 0]]]],
        ['a degenerate shell', [[[15, 0], [16, 0], [17, 0], [15, 0]]]],
        ['a hole outside its shell', [square(15, 0), square(18, 0, 1)]],
        ['a hole touching its shell', [square(15, 0, 10), square(15, 2)]],
        ['overlapping holes', [square(15, 0, 10), square(16, 1), square(17, 2)]],
    ])('rejects %s when the command validates the geometry', (_, rings) => {
        draw.add(collection([polygon(0, [square(0, 0, 10), square(1, 1, 4)]), polygon('0', rings)]));
        seedRedo();
        draw.select(['0', 0]);
        expectRejected(true);
    });
});
