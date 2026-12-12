import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Map as MapLibreMap } from 'maplibre-gl';
import GPISDraw from '../src/index.js';
import { createEditSession } from '../src/headless.js';

vi.mock('maplibre-gl');

const feature = (id, geometry, properties = {}) => ({ type: 'Feature', id, geometry, properties });
const point = (id, coordinates, properties) => feature(id, { type: 'Point', coordinates }, properties);
const collection = (...features) => ({ type: 'FeatureCollection', features });
const scaleByTwo = { pivot: [0, 0], rotationDegrees: 0, scale: 2 };

function transformGeometry(geometry, transform) {
    const session = createEditSession(collection(feature('target', geometry)));
    expect(session.apply([{ kind: 'transform', id: 'target', transform }])).toEqual({ kind: 'committed' });
    return session.getAll().features[0].geometry;
}

describe('numeric geometry transforms', () => {
    it('rotates east towards south about the given pivot and doubles projected distances', () => {
        // 1.99959 degrees latitude has the same projected northing as two degrees of easting at the equator.
        const twoDegreesNorth = 1.9995939671188747;
        const geometry = { type: 'LineString', coordinates: [[11, 0, 8], [10, twoDegreesNorth, 9], [10, 0, 10]] };
        const result = transformGeometry(geometry, { pivot: [10, 0], rotationDegrees: 90, scale: 2 });

        expect(result.coordinates).toEqual([
            [10, expect.closeTo(-twoDegreesNorth, 12), 8],
            [expect.closeTo(14, 12), 0, 9],
            [10, 0, 10],
        ]);
    });

    it('keeps MultiPolygon holes with their parts and retains closure, order, and extra ordinates', () => {
        const ring = (x, y, size) => [
            [x, y, 7, 1], [x + size, y, 8, 2], [x + size, y + size, 9, 3], [x, y + size, 10, 4], [x, y, 7, 1],
        ];
        const coordinates = [[ring(0, 0, 8), ring(2, 2, 2).reverse()], [ring(16, 4, 8), ring(18, 6, 2).reverse()]];
        const result = transformGeometry({ type: 'MultiPolygon', bbox: [0, 0, 24, 12], coordinates }, {
            pivot: [0, 0], rotationDegrees: 180, scale: 1,
        });

        expect(result).toEqual({
            type: 'MultiPolygon',
            coordinates: coordinates.map(part => part.map(path => path.map(([lng, lat, ...rest]) =>
                [expect.closeTo(-lng, 12), expect.closeTo(-lat, 12), ...rest]))),
        });
        for (const part of result.coordinates) {
            for (const path of part) expect(path.at(-1)).toEqual(path[0]);
        }
    });

    it.each([[179, 181, 178, 182], [539, 541, 898, 902]])(
        'keeps the ring from longitude %s to %s continuous using the explicit world copy of the pivot',
        (west, east, expectedWest, expectedEast) => {
            const coordinates = [[[west, 0], [east, 0], [east, 1], [west, 1], [west, 0]]];
            const result = transformGeometry({ type: 'Polygon', coordinates }, { ...scaleByTwo, pivot: [180, 0] });
            const [ring] = result.coordinates;

            expect(ring.map(([lng]) => lng)).toEqual(
                [expectedWest, expectedEast, expectedEast, expectedWest, expectedWest].map(lng => expect.closeTo(lng, 11)),
            );
            expect(ring.at(-1)).toEqual(ring[0]);
        },
    );

    it('transforms nested collections and drops bounds only for changed geometries', () => {
        const fixed = { type: 'Point', coordinates: [0, 0], bbox: [0, 0, 0, 0] };
        const result = transformGeometry({
            type: 'GeometryCollection', bbox: [0, 0, 4, 0], geometries: [
                { type: 'MultiPoint', bbox: [1, 0, 2, 0], coordinates: [[1, 0], [2, 0]] },
                { type: 'GeometryCollection', bbox: [0, 0, 4, 0], geometries: [
                    fixed, { type: 'MultiLineString', coordinates: [[[2, 0], [4, 0]]] },
                ] },
            ],
        }, scaleByTwo);

        expect(result).toEqual({ type: 'GeometryCollection', geometries: [
            { type: 'MultiPoint', coordinates: [[2, 0], [4, 0]] },
            { type: 'GeometryCollection', geometries: [
                fixed, { type: 'MultiLineString', coordinates: [[[4, 0], [8, 0]]] },
            ] },
        ] });
    });

    it('accepts points and pivots at the Web Mercator limits', () => {
        const limit = 85.0511287798066;
        const scaled = transformGeometry({ type: 'Point', coordinates: [1, limit] }, {
            ...scaleByTwo, pivot: [0, limit],
        });
        expect(scaled.coordinates).toEqual([2, limit]);
        const rotated = transformGeometry({ type: 'Point', coordinates: [180, 0] }, {
            ...scaleByTwo, rotationDegrees: 90, scale: 1,
        });
        expect(rotated.coordinates).toEqual([0, -limit]);
    });

    it('rolls back a headless batch when a transform rejects and preserves redo on identity', () => {
        const before = collection(point(0, [1, 0]), point('tagged', [2, 0], { shapeType: 'circle' }));
        const session = createEditSession(before);
        const append = { kind: 'add', feature: point('redo', [5, 0]) };
        expect(session.apply([append])).toEqual({ kind: 'committed' });
        expect(session.undo()).toBe(true);

        expect(session.apply([{ kind: 'transform', id: 0, transform: { ...scaleByTwo, rotationDegrees: 360, scale: 1 } }]))
            .toEqual({ kind: 'unchanged' });
        expect(session.apply([
            { kind: 'transform', id: 0, transform: scaleByTwo },
            { kind: 'transform', id: 'tagged', transform: scaleByTwo },
        ])).toMatchObject({ kind: 'rejected', commandIndex: 1 });
        expect(session.getAll()).toEqual(before);
        expect(session.canUndo()).toBe(false);
        expect(session.redo()).toBe(true);
        expect(session.getAll()).toEqual(collection(...before.features, append.feature));
    });
});

describe('transform selected features', () => {
    let map;
    let draw;

    beforeEach(() => {
        map = new MapLibreMap();
        draw = new GPISDraw().addTo(map);
    });

    afterEach(() => draw.remove());

    function seedRedo() {
        draw.clearHistory().setFeatureProperty(0, 'label', 'redo');
        expect(draw.undo()).toBe(true);
    }

    it('commits and replays a whole selection in one step with one update after commit', () => {
        const first = feature(0, { type: 'Point', coordinates: [1, 0, 12], bbox: [1, 0, 1, 0] }, { user: { code: 7 } });
        const between = point('between', [10, 10]);
        const second = point('0', [2, 0]);
        const fixed = point('', [0, 0]);
        const before = collection(first, between, second, fixed);
        draw.add(before);
        draw.clearHistory().select(['0', '', 0]);
        map.fire.mockClear();

        const seen = [];
        draw.on('draw.update', ({ action, features }) => seen.push({
            action, ids: features.map(({ id }) => id), all: structuredClone(draw.getAll()), canUndo: draw.canUndo(),
        }));

        const after = collection(point(0, [2, 0, 12], first.properties), between, point('0', [4, 0]), fixed);
        expect(draw.transformSelectedFeatures(scaleByTwo)).toBe(true);
        expect(draw.getAll()).toEqual(after);
        expect(draw.getSelectedIds()).toEqual(['0', '', 0]);
        expect(seen).toEqual([{ action: 'transform', ids: [0, '0'], all: after, canUndo: true }]);
        expect(map.fire.mock.calls.map(([type]) => type).filter(type => type !== 'draw.render'))
            .toEqual(['draw.update', 'draw.historychange']);

        expect(draw.undo()).toBe(true);
        expect(draw.canUndo()).toBe(false);
        expect(draw.getAll()).toEqual(before);
        expect(draw.redo()).toBe(true);
        expect(draw.getAll()).toEqual(after);
        expect(draw.getSelectedIds()).toEqual(['0', '', 0]);
        expect(seen.map(({ action }) => action)).toEqual(['transform', 'undo', 'redo']);
    });

    it('keeps geometry, selection, and redo for full rotations and a point fixed at the pivot', () => {
        draw.add(collection(point(0, [1, 0]), feature('fixed', { type: 'Point', coordinates: [0, 0], bbox: [0, 0, 0, 0] })));
        seedRedo();
        const original = draw.get(0).geometry;
        const fixed = draw.get('fixed').geometry;
        draw.select([0, 'fixed']);
        map.fire.mockClear();

        expect(draw.transformSelectedFeatures({ ...scaleByTwo, rotationDegrees: -720, scale: 1 })).toBe(false);
        expect(draw.get(0).geometry).toBe(original);
        expect(draw.getSelectedIds()).toEqual([0, 'fixed']);
        expect(map.fire).not.toHaveBeenCalled();

        draw.select('fixed');
        map.fire.mockClear();
        expect(draw.transformSelectedFeatures(scaleByTwo)).toBe(false);
        expect(draw.get('fixed').geometry).toBe(fixed);
        expect(draw.getSelectedIds()).toEqual(['fixed']);
        expect(map.fire).not.toHaveBeenCalled();
        expect(draw.canUndo()).toBe(false);
        expect(draw.redo()).toBe(true);
    });

    it.each([
        ['a non-finite angle', { rotationDegrees: NaN }, point('other', [2, 0])],
        ['a non-positive scale', { scale: 0 }, point('other', [2, 0])],
        ['a non-finite scale', { scale: Infinity }, point('other', [2, 0])],
        ['a non-finite pivot', { pivot: [Infinity, 0] }, point('other', [2, 0])],
        ['a pivot outside the latitude limit', { pivot: [0, 86] }, point('other', [2, 0])],
        ['a non-finite ordinate', {}, point('other', [2, 0, NaN])],
        ['an input latitude outside the limit', {}, point('other', [2, 86])],
        ['an output latitude outside the limit', {}, point('other', [2, 80])],
        ['an output longitude overflow', { scale: Number.MAX_VALUE }, point('other', [2, 0])],
        ['a circle tag', {}, point('other', [2, 0], { shapeType: 'circle' })],
        ['a rectangle tag', {}, point('other', [2, 0], { shapeType: 'rectangle' })],
        ['a missing feature', {}, null],
    ])('rejects the selection atomically for %s', (_, options, other) => {
        draw.add(point(0, [1, 0]));
        if (other) draw.add(other);
        seedRedo();
        draw.select(['other', 0]);
        const before = structuredClone(draw.getAll());
        const geometry = draw.get(0).geometry;
        map.fire.mockClear();

        expect(draw.transformSelectedFeatures({ ...scaleByTwo, ...options })).toBe(false);
        expect(draw.getAll()).toEqual(before);
        expect(draw.get(0).geometry).toBe(geometry);
        expect(draw.getSelectedIds()).toEqual(['other', 0]);
        expect(map.fire).not.toHaveBeenCalled();
        expect(draw.canUndo()).toBe(false);
        expect(draw.redo()).toBe(true);
    });

    it('rejects an empty selection or an editing mode outside simple select', () => {
        draw.add(point(0, [1, 0]));
        seedRedo();
        expect(draw.transformSelectedFeatures(scaleByTwo)).toBe(false);
        draw.select(0).changeMode('box_select');
        expect(draw.transformSelectedFeatures(scaleByTwo)).toBe(false);
        expect(draw.get(0).geometry.coordinates).toEqual([1, 0]);
        expect(draw.getSelectedIds()).toEqual([0]);
        expect(draw.redo()).toBe(true);
    });
});
