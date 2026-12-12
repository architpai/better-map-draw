import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Map as MapLibreMap } from 'maplibre-gl';
import GPISDraw from '../src/index.js';
import { createEditSession } from '../src/headless.js';

vi.mock('maplibre-gl');

const ring = (west, south, east, north) => [[west, south], [east, south], [east, north], [west, north], [west, south]];
const feature = (id, type, coordinates, properties = {}) => ({
    type: 'Feature', id, properties, geometry: { type, coordinates },
});
const polygon = (id, coordinates, properties) => feature(id, 'Polygon', coordinates, properties);
const line = (id, coordinates) => feature(id, 'LineString', coordinates, { name: 'Split line' });
const point = id => feature(id, 'Point', [0, 0]);
const collection = (...features) => ({ type: 'FeatureCollection', features });
const uShape = [[0, 0], [8, 0], [8, 8], [6, 8], [6, 2], [2, 2], [2, 8], [0, 8], [0, 0]];

let map;
let draw;

beforeEach(() => {
    map = new MapLibreMap();
    draw = new GPISDraw().addTo(map);
});

afterEach(() => draw.remove());

function seedRedo(id) {
    draw.clearHistory().setFeatureProperty(id, 'redo', true);
    expect(draw.undo()).toBe(true);
}

describe('Split polygon', () => {
    it('splits boundary to boundary in the stored world and publishes both writes in one edit', () => {
        const subject = polygon(0, [ring(181, 10, 189, 18)], { shapeType: 'polygon', metadata: { name: 'parcel' } });
        const splitter = line('0', [[181, 14], [189, 14]]);
        const before = collection(splitter, point('between'), subject, point('gpis-draw-1'));
        draw.add(before);
        draw.clearHistory().select([0, '0']);
        const storedSubject = draw.get(0);
        const storedLine = draw.get('0');
        const events = [];
        const observe = (channel, { type, action, features }) => events.push({
            channel, type, action, features: structuredClone(features),
            stored: structuredClone(draw.getAll()), canUndo: draw.canUndo(),
        });
        const types = ['draw.update', 'draw.create', 'draw.historychange'];
        map.fire.mockImplementation((type, event) => {
            if (types.includes(type)) observe('map', event);
        });
        for (const type of types) draw.on(type, event => observe('editor', event));

        const rightId = draw.splitPolygon(0, '0');
        expect(rightId).toBe('gpis-draw-2');
        const left = polygon(0, [ring(181, 14, 189, 18)], subject.properties);
        const right = polygon(rightId, [ring(181, 10, 189, 14)], subject.properties);
        const after = collection(splitter, before.features[1], left, before.features[3], right);
        expect(draw.getAll()).toEqual(after);
        expect(draw.get(0)).toBe(storedSubject);
        expect(draw.get(0).properties).toBe(subject.properties);
        expect(draw.get(rightId).properties.metadata).not.toBe(subject.properties.metadata);
        expect(draw.get('0')).toBe(storedLine);
        expect(draw.getSelectedIds()).toEqual([0, '0']);
        expect(events).toEqual([
            ['draw.update', 'split_polygon', [left]],
            ['draw.create', undefined, [right]],
            ['draw.historychange', undefined, undefined],
        ].flatMap(([type, action, features]) => ['map', 'editor'].map(channel => ({
            channel, type, action, features, stored: after, canUndo: true,
        }))));

        expect(draw.undo()).toBe(true);
        expect(draw.getAll()).toEqual(before);
        expect(draw.canUndo()).toBe(false);
        expect(draw.redo()).toBe(true);
        expect(draw.getAll()).toEqual(after);
        expect(draw.canRedo()).toBe(false);
    });

    it.each([false, true])('uses the line direction for a diagonal split (reversed: %s)', reversed => {
        const upper = [[0, 2], [6, 5], [6, 6], [0, 6], [0, 2]];
        const lower = [[0, 0], [6, 0], [6, 5], [0, 2], [0, 0]];
        const positions = [[0, 2], [6, 5]];
        draw.add(collection(polygon('', [ring(0, 0, 6, 6)]), line('diagonal', reversed ? positions.reverse() : positions)));

        const id = draw.splitPolygon('', 'diagonal');
        expect(id).not.toBeNull();
        expect(draw.get('').geometry).toEqual({ type: 'Polygon', coordinates: [reversed ? lower : upper] });
        expect(draw.get(id).geometry).toEqual({ type: 'Polygon', coordinates: [reversed ? upper : lower] });
    });

    it('opens a hole at a crossing and preserves a second hole on one side', () => {
        const hole = ring(1, 8, 3, 10);
        const subject = polygon('subject', [ring(0, 0, 12, 12), ring(4, 2, 8, 8), hole]);
        draw.add(collection(subject, line('line', [[0, 5], [12, 5]])));

        const id = draw.splitPolygon('subject', 'line');
        expect(id).not.toBeNull();
        expect(draw.get('subject').geometry.coordinates).toEqual([
            [[0, 5], [4, 5], [4, 8], [8, 8], [8, 5], [12, 5], [12, 12], [0, 12], [0, 5]],
            hole.toReversed(),
        ]);
        expect(draw.get(id).geometry.coordinates).toEqual([
            [[0, 0], [12, 0], [12, 5], [8, 5], [8, 2], [4, 2], [4, 5], [0, 5], [0, 0]],
        ]);
    });

    it('preserves a hole that meets the split at a single vertex', () => {
        const hole = [[4, 4], [6, 6], [2, 6], [4, 4]];
        draw.add(collection(polygon('subject', [ring(0, 0, 8, 8), hole]), line('line', [[0, 4], [8, 4]])));

        const id = draw.splitPolygon('subject', 'line');
        expect(id).not.toBeNull();
        expect(draw.get('subject').geometry.coordinates).toEqual([ring(0, 4, 8, 8), hole.toReversed()]);
        expect(draw.get(id).geometry.coordinates).toEqual([ring(0, 0, 8, 4)]);
    });

    it('keeps an intact part and groups disconnected concave results on the same side', () => {
        const intactPart = [ring(15, 5, 19, 9), ring(16, 6, 18, 8).reverse()];
        const subject = feature(0, 'MultiPolygon', [[uShape], intactPart]);
        draw.add(collection(subject, line('line', [[0, 4], [8, 4]])));

        const id = draw.splitPolygon(0, 'line');
        expect(id).not.toBeNull();
        expect(draw.get(0).geometry).toEqual({
            type: 'MultiPolygon', coordinates: [[ring(0, 4, 2, 8)], [ring(6, 4, 8, 8)], intactPart],
        });
        expect(draw.get(id).geometry).toEqual({
            type: 'Polygon',
            coordinates: [[[0, 0], [8, 0], [8, 4], [6, 4], [6, 2], [2, 2], [2, 4], [0, 4], [0, 0]]],
        });
    });

    it('allows a line to end before an exterior edge on its extension', () => {
        const outer = [[0, 0], [4, 0], [4, 2], [8, 2], [8, 4], [0, 4], [0, 0]];
        draw.add(collection(polygon('subject', [outer]), line('line', [[0, 2], [4, 2]])));

        const id = draw.splitPolygon('subject', 'line');
        expect(id).not.toBeNull();
        expect(draw.get('subject').geometry.coordinates).toEqual([ring(0, 2, 8, 4)]);
        expect(draw.get(id).geometry.coordinates).toEqual([ring(0, 0, 4, 2)]);
    });

    it('splits coordinates smaller than the clipper’s absolute rounding threshold', () => {
        const size = 1e-18;
        draw.add(collection(polygon('tiny', [ring(0, 0, 4 * size, 4 * size)]), line('long', [[-2, -2], [4, 4]])));

        const id = draw.splitPolygon('tiny', 'long');
        expect(id).not.toBeNull();
        expect(draw.get('tiny').geometry.coordinates).toEqual([
            [[0, 0], [4 * size, 4 * size], [0, 4 * size], [0, 0]],
        ]);
        expect(draw.get(id).geometry.coordinates).toEqual([
            [[0, 0], [4 * size, 0], [4 * size, 4 * size], [0, 0]],
        ]);
    });

    it('validates and splits tiny multipart geometry at its own scale', () => {
        const size = 1e-18;
        const untouched = [ring(6 * size, 6 * size, 10 * size, 9 * size)];
        draw.add(collection(
            feature(0, 'MultiPolygon', [[ring(0, 0, 4 * size, 4 * size)], untouched]),
            line('line', [[0, 2 * size], [4 * size, 2 * size]]),
        ));

        const id = draw.splitPolygon(0, 'line');
        expect(id).not.toBeNull();
        expect(draw.get(0).geometry).toEqual({
            type: 'MultiPolygon', coordinates: [[ring(0, 2 * size, 4 * size, 4 * size)], untouched],
        });
        expect(draw.get(id).geometry.coordinates).toEqual([ring(0, 0, 4 * size, 2 * size)]);
    });

    const square = polygon(0, [ring(0, 0, 8, 8)]);
    it.each([
        ['stops inside the area', square, [[0, 4], [6, 4]]],
        ['lies wholly inside the area', square, [[2, 4], [6, 4]]],
        ['runs along an edge', square, [[-1, 0], [9, 0]]],
        ['is tangent to a vertex', square, [[-1, 1], [1, -1]]],
        ['is in another world copy', square, [[360, 4], [368, 4]]],
        ['runs between separate parts', feature(0, 'MultiPolygon', [[ring(0, 0, 8, 2)], [ring(0, 6, 8, 8)]]), [[0, 4], [8, 4]]],
        ['only spans the first crossing', polygon(0, [uShape]), [[0, 4], [2, 4]]],
        ['ends in a hole', polygon(0, [ring(0, 0, 8, 8), ring(2, 2, 6, 6)]), [[0, 4], [4, 4]]],
    ])('preserves the collection, selection, and redo if the line %s', (_, subject, positions) => {
        const before = collection(subject, point('between'), line('0', positions));
        draw.add(before);
        seedRedo(0);
        draw.select(['0', 0]);
        const original = draw.get(0).geometry;
        map.fire.mockClear();

        expect(draw.canSplitSelectedPolygon()).toBe(true);
        expect(draw.splitSelectedPolygon()).toBeNull();
        expect(draw.getAll()).toEqual(before);
        expect(draw.get(0).geometry).toBe(original);
        expect(draw.getSelectedIds()).toEqual(['0', 0]);
        expect(draw.canUndo()).toBe(false);
        expect(draw.canRedo()).toBe(true);
        expect(map.fire).not.toHaveBeenCalled();
    });

    it.each([
        line('', [[0, 4], [4, 4], [8, 4]]),
        line('', [[0, 4, 0], [8, 4, 0]]),
        line('', [[0, 4], [0, 4]]),
        feature('', 'MultiLineString', [[[0, 4], [8, 4]]]),
    ])('rejects ineligible lines', splitter => {
        const before = collection(square, splitter);
        draw.add(before);
        draw.clearHistory().select([0, '']);

        expect(draw.canSplitSelectedPolygon()).toBe(false);
        expect(draw.splitPolygon(0, '')).toBeNull();
        expect(draw.getAll()).toEqual(before);
        expect(draw.canUndo()).toBe(false);
    });

    it('rolls back both writes and the ID counter if the append fails', () => {
        const before = collection(line('', [[0, 4], [8, 4]]), point('between'), square);
        draw.add(before);
        seedRedo(0);
        draw.select(['', 0]);
        const original = draw.get(0).geometry;
        map.fire.mockClear();

        expect(draw.splitPolygon(0, 0)).toBeNull();
        expect(draw.splitPolygon(0, '0')).toBeNull();
        const add = draw.store.add.bind(draw.store);
        const failed = vi.spyOn(draw.store, 'add').mockImplementationOnce(feature => {
            add(feature);
            throw new Error('Failed append');
        });
        expect(draw.splitPolygon(0, '')).toBeNull();
        failed.mockRestore();

        expect(draw.getAll()).toEqual(before);
        expect(draw.get(0).geometry).toBe(original);
        expect(draw.getSelectedIds()).toEqual(['', 0]);
        expect(draw.canRedo()).toBe(true);
        expect(map.fire).not.toHaveBeenCalled();
        expect(draw.splitSelectedPolygon()).toBe('gpis-draw-1');
        expect(draw.getSelectedIds()).toEqual([0, 'gpis-draw-1']);
    });

    it('batches the headless command and replays the same appended ID after a rejected batch', () => {
        const short = line('short', [[0, 4], [4, 4]]);
        const before = collection(line('0', [[0, 4], [8, 4]]), point('between'), square, short);
        const session = createEditSession(before);
        const split = { kind: 'splitPolygon', id: 0, lineId: '0' };
        expect(session.apply([split])).toEqual({ kind: 'committed' });
        const after = session.getAll();
        expect(after.features.map(({ id }) => id)).toEqual(['0', 'between', 0, 'short', 'gpis-draw-1']);
        draw.add(before);
        expect(draw.splitPolygon(0, '0')).toBe('gpis-draw-1');
        expect(after).toEqual(draw.getAll());

        expect(session.undo()).toBe(true);
        expect(session.apply([{ ...split, lineId: 'short' }])).toEqual({ kind: 'unchanged' });
        expect(session.apply([
            split,
            { ...split, lineId: 'missing' },
        ])).toEqual({ kind: 'rejected', commandIndex: 1, reason: 'Both the subject and line IDs must exist.' });
        expect(session.getAll()).toEqual(before);
        expect(session.canUndo()).toBe(false);
        expect(session.redo()).toBe(true);
        expect(session.getAll()).toEqual(after);
    });
});
