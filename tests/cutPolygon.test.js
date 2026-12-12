import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Map as MapLibreMap } from 'maplibre-gl';
import GPISDraw from '../src/index.js';

vi.mock('maplibre-gl');

const ring = (west, south, east, north) => [[west, south], [east, south], [east, north], [west, north], [west, south]];
const polygon = (id, coordinates, properties = {}) => ({
    type: 'Feature', id, properties, geometry: { type: 'Polygon', coordinates },
});
const multiPolygon = (id, coordinates) => ({
    type: 'Feature', id, properties: {}, geometry: { type: 'MultiPolygon', coordinates },
});
const point = id => ({ type: 'Feature', id, properties: {}, geometry: { type: 'Point', coordinates: [0, 0] } });
const collection = (...features) => ({ type: 'FeatureCollection', features });

let map;
let draw;

beforeEach(() => {
    map = new MapLibreMap();
    draw = new GPISDraw().addTo(map);
});

afterEach(() => draw.remove());

function observeEdits() {
    const types = ['draw.update', 'draw.delete', 'draw.create', 'draw.historychange'];
    const events = [];
    const observe = (channel, { type, features, action }) => events.push({
        channel, type, features: structuredClone(features), action,
        stored: structuredClone(draw.getAll()), selected: draw.getSelectedIds(), canUndo: draw.canUndo(),
    });
    map.fire.mockImplementation((type, event) => {
        if (types.includes(type)) observe('map', event);
    });
    for (const type of types) draw.on(type, event => observe('editor', event));
    return events;
}

function expectEditEvents(events, type, feature, action, stored, selected) {
    expect(events).toEqual([
        [type, [feature], action], ['draw.historychange', undefined, undefined],
    ].flatMap(([type, features, action]) => ['map', 'editor'].map(channel => ({
        channel, type, features, action, stored, selected, canUndo: true,
    }))));
}

function seedRedo(id) {
    draw.clearHistory().setFeatureProperty(id, 'name', 'redo');
    expect(draw.undo()).toBe(true);
}

describe('Cut polygon', () => {
    it('makes a hole in the first selected feature, using exact IDs and one undo step', () => {
        const outer = ring(179, 0, 189, 10);
        const hole = ring(181, 2, 184, 5);
        const subject = polygon(0, [outer.slice(0, -1).reverse()], { shapeType: 'polygon', name: 'parcel' });
        const cutter = polygon('0', [hole.slice(0, -1)], { name: 'cutter' });
        const before = collection(cutter, point('between'), subject, point('last'));
        draw.add(before);
        draw.clearHistory().select([0, '0']);
        const storedCutter = draw.get('0');
        const storedSubject = draw.get(0);
        const events = observeEdits();

        expect(draw.canCutSelectedPolygons()).toBe(true);
        expect(draw.cutSelectedPolygons()).toBe(true);
        const updated = { ...subject, geometry: { type: 'Polygon', coordinates: [outer, hole.toReversed()] } };
        const after = collection(cutter, before.features[1], updated, before.features[3]);
        expect(draw.getAll()).toEqual(after);
        expect(draw.get(0)).toBe(storedSubject);
        expect(draw.get(0).properties).toBe(subject.properties);
        expect(draw.get('0')).toBe(storedCutter);
        expect(draw.get('0').geometry.coordinates).toBe(cutter.geometry.coordinates);
        expect(subject.geometry.coordinates[0]).toHaveLength(4);
        expectEditEvents(events, 'draw.update', updated, 'cut_polygon', after, [0, '0']);

        expect(draw.undo()).toBe(true);
        expect(draw.getAll()).toEqual(before);
        expect(draw.canUndo()).toBe(false);
        expect(draw.redo()).toBe(true);
        expect(draw.getAll()).toEqual(after);
        expect(draw.canRedo()).toBe(false);
    });

    it('subtracts a MultiPolygon from a MultiPolygon and preserves a hole in a remaining part', () => {
        const hole = ring(1, 1, 2, 2);
        const subject = multiPolygon('subject', [[ring(0, 0, 12, 10), hole], [ring(20, 0, 23, 3)]]);
        const cutter = multiPolygon('cutter', [[ring(4, -1, 6, 11)], [ring(19, -1, 24, 4)]]);
        draw.add(collection(subject, cutter));
        expect(draw.cutPolygon('subject', 'cutter')).toBe(true);
        expect(draw.getAll()).toEqual(collection(multiPolygon('subject', [
            [ring(0, 0, 4, 10), hole.toReversed()], [ring(6, 0, 12, 10)],
        ]), cutter));
    });

    it('cuts a small polygon with nearby nonintersecting edges', () => {
        const size = 1e-7;
        const outer = [[0, 0], [4, 4], [6, 5], [2, 1], [0, 0]].map(([x, y]) => [x * size, y * size]);
        const cutter = polygon('cutter', [ring(2 * size, 0, 3 * size, 6 * size)]);
        draw.add(collection(polygon('subject', [outer]), cutter));

        expect(draw.cutPolygon('subject', 'cutter')).toBe(true);
        expect(draw.get('subject').geometry.type).toBe('MultiPolygon');
        expect(draw.get('subject').geometry.coordinates).toHaveLength(2);
    });

    it('can cut a result with a hole that touches the shell at one vertex', () => {
        const subject = polygon('subject', [ring(0, 0, 10, 10)]);
        const tangent = polygon('tangent', [[[0, 5], [2, 4], [2, 6], [0, 5]]]);
        const interior = polygon('interior', [ring(6, 6, 7, 7)]);
        draw.add(collection(subject, tangent, interior));
        expect(draw.cutPolygon('subject', 'tangent')).toBe(true);
        expect(draw.get('subject').geometry.coordinates).toHaveLength(2);
        expect(draw.cutPolygon('subject', 'interior')).toBe(true);
        expect(draw.get('subject').geometry.coordinates).toHaveLength(3);
    });

    it('removes only a fully covered subject and restores its position on undo', () => {
        const subject = polygon('', [ring(1, 1, 2, 2)], { name: 'removed' });
        const cutter = polygon('cover', [ring(0, 0, 3, 3)]);
        const before = collection(point('first'), subject, point('between'), cutter, point('last'));
        draw.add(before);
        draw.clearHistory().select(['cover', '']);
        const events = observeEdits();

        expect(draw.cutPolygon('', 'cover')).toBe(true);
        const after = collection(...before.features.filter(({ id }) => id !== ''));
        expect(draw.getAll()).toEqual(after);
        expect(draw.getSelectedIds()).toEqual(['cover']);
        expectEditEvents(events, 'draw.delete', subject, undefined, after, ['cover']);
        expect(draw.undo()).toBe(true);
        expect(draw.getAll()).toEqual(before);
        expect(draw.canUndo()).toBe(false);
        expect(draw.redo()).toBe(true);
        expect(draw.getAll()).toEqual(after);
    });

    it.each([
        ['disjoint', ring(15, 0, 18, 3)],
        ['edge-only', ring(10, 2, 13, 5)],
        ['vertex-only', ring(10, 10, 13, 13)],
        ['inside an existing hole', ring(3, 3, 4, 4)],
        ['in a different longitude world copy', ring(360, 0, 370, 10)],
    ])('keeps the original arrays and redo when the cutter is %s', (_, outer) => {
        const subject = polygon(0, [ring(0, 0, 10, 10).reverse(), ring(2, 2, 5, 5)]);
        const cutter = polygon('0', [outer]);
        const before = collection(subject, point('middle'), cutter);
        draw.add(before);
        seedRedo(0);
        draw.select([0, '0']);
        const coordinates = [draw.get(0).geometry.coordinates, draw.get('0').geometry.coordinates];
        map.fire.mockClear();

        expect(draw.cutPolygon(0, '0')).toBe(false);
        expect(draw.get(0).geometry.coordinates).toBe(coordinates[0]);
        expect(draw.get('0').geometry.coordinates).toBe(coordinates[1]);
        expect(draw.getAll()).toEqual(before);
        expect(draw.getSelectedIds()).toEqual([0, '0']);
        expect(draw.canUndo()).toBe(false);
        expect(draw.canRedo()).toBe(true);
        expect(map.fire).not.toHaveBeenCalled();
    });

    it.each([
        ['a point', point('0')],
        ['a circle tag', polygon('0', [ring(0, 0, 2, 2)], { shapeType: 'circle' })],
        ['a rectangle tag', polygon('0', [ring(0, 0, 2, 2)], { shapeType: 'rectangle' })],
        ['an unknown shape tag', polygon('0', [ring(0, 0, 2, 2)], { shapeType: 'other' })],
        ['extra ordinates', polygon('0', [ring(0, 0, 2, 2).map(position => [...position, 4])])],
        ['a crossing shell', polygon('0', [[[0, 0], [3, 4], [0, 4], [4, 0], [0, 0]]])],
        ['a hole outside the shell', polygon('0', [ring(0, 0, 2, 2), ring(3, 3, 4, 4)])],
        ['overlapping holes', polygon('0', [ring(0, 0, 6, 6), ring(1, 1, 4, 4), ring(2, 2, 5, 5)])],
        ['parts sharing an edge', multiPolygon('0', [[ring(0, 0, 2, 2)], [ring(2, 0, 4, 2)]])],
    ])('rejects %s without changing either feature or redo', (_, cutter) => {
        const before = collection(polygon(0, [ring(0, 0, 8, 8)]), point('between'), cutter);
        draw.add(before);
        seedRedo(0);
        draw.select([0, '0']);
        map.fire.mockClear();

        expect(draw.canCutSelectedPolygons()).toBe(false);
        expect(draw.cutPolygon(0, '0')).toBe(false);
        expect(draw.getAll()).toEqual(before);
        expect(draw.getSelectedIds()).toEqual([0, '0']);
        expect(draw.canRedo()).toBe(true);
        expect(map.fire).not.toHaveBeenCalled();
    });

    it('rejects the same ID or a missing exact ID and rolls back a failed write', () => {
        const before = collection(polygon(0, [ring(0, 0, 8, 8)]), polygon('', [ring(1, 1, 2, 2)]));
        draw.add(before);
        seedRedo(0);
        draw.select([0, '']);
        const original = draw.get(0).geometry;
        map.fire.mockClear();

        expect(draw.cutPolygon(0, 0)).toBe(false);
        expect(draw.cutPolygon(0, '0')).toBe(false);
        const update = draw.store.update.bind(draw.store);
        const failed = vi.spyOn(draw.store, 'update').mockImplementationOnce((...args) => {
            update(...args);
            throw new Error('Failed write');
        });
        expect(draw.cutPolygon(0, '')).toBe(false);
        failed.mockRestore();
        expect(draw.get(0).geometry).toBe(original);
        expect(draw.getAll()).toEqual(before);
        expect(draw.getSelectedIds()).toEqual([0, '']);
        expect(draw.canRedo()).toBe(true);
        expect(map.fire).not.toHaveBeenCalled();
    });
});
