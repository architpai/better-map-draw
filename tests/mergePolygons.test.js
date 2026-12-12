import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Map as MapLibreMap } from 'maplibre-gl';
import GPISDraw from '../src/index.js';
import { createEditSession } from '../src/headless.js';
import { signedRingArea } from '../src/utils/geometry.js';

vi.mock('maplibre-gl');

const ring = (west, south, east, north) => [[west, south], [east, south], [east, north], [west, north], [west, south]];
const feature = (id, type, coordinates, properties = {}) => ({
    type: 'Feature', id, properties, geometry: { type, coordinates },
});
const polygon = (id, coordinates, properties) => feature(id, 'Polygon', coordinates, properties);
const rectangle = (id, west, south, east, north) => polygon(id, [ring(west, south, east, north)]);
const point = id => feature(id, 'Point', [0, 0]);
const collection = (...features) => ({ type: 'FeatureCollection', features });

let draw;
let map;

beforeEach(() => {
    map = new MapLibreMap();
    draw = new GPISDraw().addTo(map);
});

afterEach(() => draw.remove());

function seedRedo() {
    draw.clearHistory().setFeatureProperty(0, 'redo', true);
    expect(draw.undo()).toBe(true);
}

describe('Merge polygons', () => {
    it('dissolves overlaps and shared edges in the stored world with ordered events and one undo step', () => {
        const first = polygon(0, [ring(179, 10, 183, 14)], { shapeType: 'polygon', metadata: { name: 'kept' } });
        const second = polygon('0', [ring(181, 10, 185, 14)], { name: 'removed' });
        const third = rectangle('third', 185, 10, 189, 14);
        const before = collection(point('before'), first, point('between'), second, third, point('after'));
        draw.add(before);
        draw.clearHistory().select(['third', '0', 0]);
        draw.selection.setSelectedEdge({ featureId: 0, startIdx: 0, endIdx: 1 });
        const stored = draw.get(0);

        const observed = [];
        const types = ['draw.delete', 'draw.update', 'draw.create', 'draw.historychange'];
        const observe = (channel, { type, action, features }) => observed.push({
            channel, type, action, features: structuredClone(features), data: structuredClone(draw.getAll()),
            ids: draw.getSelectedIds(), edge: draw.selection.getSelectedEdge(), canUndo: draw.canUndo(),
        });
        map.fire.mockImplementation((type, event) => {
            if (types.includes(type)) observe('map', event);
        });
        for (const type of types) draw.on(type, event => observe('editor', event));

        expect(draw.mergeSelectedPolygons()).toBe(0);
        const survivor = polygon(0, [ring(179, 10, 189, 14)], first.properties);
        const after = collection(before.features[0], survivor, before.features[2], before.features[5]);
        expect(draw.getAll()).toEqual(after);
        expect(draw.get(0)).toBe(stored);
        expect(draw.get(0).properties).toBe(first.properties);
        expect(draw.getSelectedIds()).toEqual([0]);
        expect(observed).toEqual([
            ['draw.delete', undefined, [second, third]],
            ['draw.update', 'merge_polygons', [survivor]],
            ['draw.historychange', undefined, undefined],
        ].flatMap(([type, action, features]) => ['map', 'editor'].map(channel => ({
            channel, type, action, features, data: after, ids: [0], edge: null, canUndo: true,
        }))));

        expect(draw.undo()).toBe(true);
        expect(draw.getAll()).toEqual(before);
        expect(draw.canUndo()).toBe(false);
        expect(draw.redo()).toBe(true);
        expect(draw.getAll()).toEqual(after);
        expect(draw.getSelectedIds()).toEqual([0]);
        expect(draw.canRedo()).toBe(false);
    });

    it('keeps point-touching and disjoint areas as separate parts and preserves unrelated selection', () => {
        const inputs = [rectangle(0, 0, 0, 4, 4), rectangle('0', 4, 4, 8, 8), rectangle('island', 12, 0, 14, 2)];
        draw.add(collection(...inputs, point('marker')));
        draw.select(['marker', '0']);
        draw.selection.setSelectedEdge({ featureId: '0', startIdx: 0, endIdx: 1 });

        expect(draw.mergePolygons(Object.freeze(['island', '0', 0]))).toBe(0);
        expect(draw.get(0).geometry).toEqual({ type: 'MultiPolygon', coordinates: inputs.map(f => f.geometry.coordinates) });
        expect(draw.getSelectedIds()).toEqual(['marker']);
        expect(draw.selection.getSelectedEdge()).toBeNull();
    });

    it('fills fully covered holes and keeps the uncovered areas of other holes', () => {
        const outer = ring(0, 0, 12, 8);
        const preserved = ring(9, 1, 11, 4).reverse();
        draw.add(collection(polygon('', [outer, ring(1, 1, 5, 4), ring(6, 1, 8, 4), preserved]),
            rectangle('fill', 3, 1, 8, 4)));

        expect(draw.mergePolygons(['fill', ''])).toBe('');
        expect(draw.get('').geometry).toEqual({ type: 'Polygon', coordinates: [outer, ring(1, 1, 3, 4).reverse(), preserved] });
    });

    it('merges parts from two MultiPolygons into a single Polygon', () => {
        draw.add(collection(
            feature(0, 'MultiPolygon', [[ring(0, 0, 2, 2)], [ring(4, 0, 6, 2)]]),
            feature('0', 'MultiPolygon', [[ring(1, 0, 5, 2)], [ring(6, 0, 8, 2)]]),
        ));

        expect(draw.mergePolygons([0, '0'])).toBe(0);
        expect(draw.get(0).geometry).toEqual({ type: 'Polygon', coordinates: [ring(0, 0, 8, 2)] });
    });

    it('preserves tiny geometry and calculates an edge intersection below the clipper rounding threshold', () => {
        const size = 1e-18;
        draw.add(collection(rectangle(0, 0, 0, 4 * size, 2 * size),
            polygon('0', [[[size, 0], [5 * size, 0], [5 * size, 4 * size], [size, 0]]])));

        expect(draw.mergePolygons([0, '0'])).toBe(0);
        const { type, coordinates: [merged] } = draw.get(0).geometry;
        expect(type).toBe('Polygon');
        expect(merged).toHaveLength(6);
        expect(merged[3][0] / size).toBeCloseTo(3);
        expect(merged[3][1]).toBe(2 * size);
        const expected = 12 * size * size;
        expect(Math.abs(signedRingArea(merged) - expected)).toBeLessThan(16 * Number.EPSILON * expected);
    });

    it('retains one-ulp-wide adjacent parts alongside a distant part', () => {
        const x = 181, y = 45;
        const width = 2 ** -45, height = 2 ** -47;
        const distant = [ring(10, 5, 30, 20)];
        draw.add(collection(
            feature(0, 'MultiPolygon', [distant, [ring(x, y, x + width, y + height)]]),
            rectangle('0', x + width, y, x + 2 * width, y + height),
        ));

        expect(draw.mergePolygons(['0', 0])).toBe(0);
        expect(draw.get(0).geometry).toEqual({
            type: 'MultiPolygon', coordinates: [distant, [ring(x, y, x + 2 * width, y + height)]],
        });
    });

    it.each([[[0]], [[0, 0]], [[0, '0', 0]], [['missing', 0]], [[NaN, 0]], [[0, , '0']]])(
        'rejects invalid ID lists without changing selection, collection, or redo (%j)', ids => {
            const before = collection(rectangle(0, 0, 0, 4, 4), rectangle('0', 2, 0, 6, 4));
            draw.add(before);
            seedRedo();
            draw.select(['0', 0]);
            map.fire.mockClear();

            expect(draw.mergePolygons(ids)).toBeNull();
            expect(draw.getAll()).toEqual(before);
            expect(draw.getSelectedIds()).toEqual(['0', 0]);
            expect(draw.canUndo()).toBe(false);
            expect(draw.canRedo()).toBe(true);
            expect(map.fire).not.toHaveBeenCalled();
        },
    );

    it.each([
        ['a point', point('0'), false],
        ['a circle', polygon('0', [ring(2, 2, 6, 6)], { shapeType: 'circle' }), false],
        ['a rectangle tag', polygon('0', [ring(2, 2, 6, 6)], { shapeType: 'rectangle' }), false],
        ['three ordinates', polygon('0', [ring(2, 2, 6, 6).map(p => [...p, 1])]), false],
        ['an invalid ring', polygon('0', [[[2, 2], [6, 4], [2, 4], [5, 2], [2, 2]]]), true],
        ['a hole outside the shell', polygon('0', [ring(2, 2, 6, 6), ring(7, 7, 9, 9)]), true],
        ['multipart inputs sharing an edge', feature('0', 'MultiPolygon', [[ring(2, 2, 4, 4)], [ring(4, 2, 6, 4)]]), true],
    ])('rejects %s before changing the collection', (_, other, eligible) => {
        const before = collection(rectangle(0, 0, 0, 4, 4), other);
        draw.add(before);
        seedRedo();
        draw.select([0, '0']);
        map.fire.mockClear();

        expect(draw.canMergeSelectedPolygons()).toBe(eligible);
        expect(draw.mergePolygons([0, '0'])).toBeNull();
        expect(draw.getAll()).toEqual(before);
        expect(draw.getSelectedIds()).toEqual([0, '0']);
        expect(draw.canRedo()).toBe(true);
        expect(map.fire).not.toHaveBeenCalled();
    });

    it('rolls back changed geometry and removed features if a later removal fails', () => {
        const before = collection(point('before'), rectangle(0, 0, 0, 4, 4), rectangle('0', 2, 0, 6, 4),
            point('between'), rectangle('third', 6, 0, 8, 4), point('after'));
        draw.add(before);
        seedRedo();
        draw.select(['third', '0', 0]);
        const edge = { featureId: '0', startIdx: 0, endIdx: 1 };
        draw.selection.setSelectedEdge(edge);
        const geometry = draw.get(0).geometry;
        const remove = draw.store.delete.bind(draw.store);
        const failure = vi.spyOn(draw.store, 'delete').mockImplementationOnce(remove).mockReturnValueOnce(false);
        map.fire.mockClear();

        try {
            expect(draw.mergeSelectedPolygons()).toBeNull();
            expect(failure.mock.calls).toEqual([['0'], ['third']]);
        } finally {
            failure.mockRestore();
        }
        expect(draw.getAll()).toEqual(before);
        expect(draw.get(0).geometry).toBe(geometry);
        expect(draw.getSelectedIds()).toEqual(['third', '0', 0]);
        expect(draw.selection.getSelectedEdge()).toBe(edge);
        expect(draw.canUndo()).toBe(false);
        expect(draw.canRedo()).toBe(true);
        expect(map.fire).not.toHaveBeenCalled();
        expect(draw.redo()).toBe(true);
        expect(draw.get(0).properties.redo).toBe(true);
    });

    it('batches a headless merge with other commands and rolls back a later rejection', () => {
        const before = collection(point('before'), rectangle('0', 0, 0, 4, 4), point('between'), rectangle(0, 2, 0, 6, 4));
        const session = createEditSession(before);
        const merge = { kind: 'mergePolygons', ids: [0, '0'] };
        const translate = { kind: 'translate', id: '0', offset: { lng: 1, lat: 0 } };
        expect(session.apply([merge, translate])).toEqual({ kind: 'committed' });
        const after = collection(before.features[0], rectangle('0', 1, 0, 7, 4), before.features[2]);
        expect(session.getAll()).toEqual(after);
        expect(session.undo()).toBe(true);
        expect(session.getAll()).toEqual(before);
        expect(session.canUndo()).toBe(false);

        expect(session.apply([{ ...merge, ids: ['0', 0] }, translate, merge])).toEqual({
            kind: 'rejected', commandIndex: 2, reason: 'All merge IDs must exist.',
        });
        expect(session.getAll()).toEqual(before);
        expect(session.canUndo()).toBe(false);
        expect(session.redo()).toBe(true);
        expect(session.getAll()).toEqual(after);
        expect(session.canRedo()).toBe(false);
    });
});
