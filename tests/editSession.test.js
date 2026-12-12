// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { createEditSession, drawFeature } from '../src/headless.js';
import { calculateGeodesicDistance } from '../src/utils/geometry.js';

const collection = (...features) => ({ type: 'FeatureCollection', features });
const pin = (id, at = [0, 0]) => drawFeature(id, { kind: 'pin', at });
const line = (id, coordinates, properties = {}) => ({
    type: 'Feature', id, geometry: { type: 'LineString', coordinates }, properties,
});

describe('createEditSession', () => {
    it('protects explicit IDs in both the initial collection and add batches', () => {
        const input = collection(pin(undefined), pin('gpis-draw-1', [1, 1]));
        const expected = collection(pin('gpis-draw-2'), pin('gpis-draw-1', [1, 1]));
        const loaded = createEditSession(input);
        expect(loaded.getAll()).toEqual(expected);
        expect(loaded.canUndo()).toBe(false);
        const session = createEditSession();
        expect(session.apply(input.features.map(feature => ({ kind: 'add', feature })))).toEqual({ kind: 'committed' });
        expect(session.getAll()).toEqual(expected);
        expect(session.undo()).toBe(true);
        expect(session.getAll()).toEqual(collection());
    });

    it('rolls back the batch and preserves redo if a translated vertex would cross a pole', () => {
        const initial = collection(pin('low'), line('high', [[0, 77], [1, 80]]));
        const session = createEditSession(initial);
        session.apply([{ kind: 'delete', id: 'low' }]);
        session.undo();
        const result = session.apply(['low', 'high'].map(id => ({ kind: 'translate', id, offset: { lng: 0, lat: 12 } })));
        expect(result).toMatchObject({ kind: 'rejected', commandIndex: 1, reason: expect.stringContaining('latitude') });
        expect(session.getAll()).toEqual(initial);
        expect(session.canUndo()).toBe(false);
        expect(session.redo()).toBe(true);
    });

    it('rolls back a polygon cut, feature order, and allocated IDs when a later cut fails', () => {
        const square = (id, start, end) => drawFeature(id, {
            kind: 'polygon', points: [[start, start], [end, start], [end, end], [start, end]],
        });
        const subject = square(0, 1, 3);
        const cover = square('0', 0, 4);
        const disjoint = square('', 5, 6);
        const initial = collection(pin('first'), subject, cover, disjoint, pin('last'));
        const anonymous = pin(undefined, [8, 9]);
        const session = createEditSession(initial);
        expect(session.apply([{ kind: 'add', feature: pin('redo') }])).toEqual({ kind: 'committed' });
        expect(session.undo()).toBe(true);

        expect(session.apply([{ kind: 'cutPolygon', id: 0, cutterId: '' }])).toEqual({ kind: 'unchanged' });
        expect(session.apply([
            { kind: 'cutPolygon', id: 0, cutterId: '0' },
            { kind: 'add', feature: anonymous },
            { kind: 'cutPolygon', id: '0', cutterId: 0 },
        ])).toMatchObject({ kind: 'rejected', commandIndex: 2, reason: expect.stringContaining('IDs must exist') });
        expect(session.getAll()).toEqual(initial);
        expect(session.canUndo()).toBe(false);
        expect(session.redo()).toBe(true);
        expect(session.getAll()).toEqual(collection(...initial.features, pin('redo')));

        expect(session.apply([{ kind: 'add', feature: anonymous }])).toEqual({ kind: 'committed' });
        expect(session.getAll().features.at(-1).id).toBe('gpis-draw-1');
    });

    it('commits a mixed batch and replays it with exact IDs, feature order, and altitude', () => {
        const road = line(0, [[2, 0, 20], [6, 0, 60]], { name: 'Road', lane: { width: 3 } });
        const replacement = pin('0', [9, 8]);
        const area = drawFeature('', {
            kind: 'polygon',
            points: [[0, 0], [8, 0], [8, 8], [0, 8]],
            holes: [[[1, 1], [1, 2], [2, 2]]],
        }, { name: 'Area' });
        const initial = collection(road, pin('0'), area, pin('old'));
        const session = createEditSession(initial);

        expect(session.getAll()).toEqual(initial);
        expect(session.canUndo()).toBe(false);
        expect(session.undo()).toBe(false);
        expect(session.apply([
            { kind: 'add', feature: replacement },
            { kind: 'delete', id: 'old' },
            { kind: 'extendLine', id: 0, endpoint: 'start', positions: [[1, 0, 10], [0, 0, 0]] },
            { kind: 'setVertex', id: 0, address: { part: 0, ring: 0, vertex: 2 }, position: [3, 0] },
            { kind: 'insertVertex', id: 0, after: { part: 0, ring: 0, vertex: 2 }, position: [5, 0, 50] },
            { kind: 'deleteVertex', id: 0, address: { part: 0, ring: 0, vertex: 1 } },
            { kind: 'translate', id: 0, offset: { lng: 1, lat: 2 } },
            { kind: 'removeHole', id: '', address: { part: 0, ring: 1 } },
            { kind: 'addHole', id: '', positions: [[4, 4, 1], [5, 4, 2], [5, 5, 3]] },
            { kind: 'splitLine', id: 0, segmentIndex: 1, fraction: 0.5 },
        ])).toEqual({ kind: 'committed' });

        const edited = collection(
            replacement,
            {
                ...area,
                geometry: {
                    type: 'Polygon',
                    coordinates: [area.geometry.coordinates[0], [[4, 4, 1], [5, 5, 3], [5, 4, 2], [4, 4, 1]]],
                },
            },
            line('gpis-draw-1', [[1, 2, 0], [4, 2, 20], [5, 2, 35]], road.properties),
            line('gpis-draw-2', [[5, 2, 35], [6, 2, 50], [7, 2, 60]], road.properties),
        );
        expect(session.getAll()).toEqual(edited);
        expect(session.canUndo()).toBe(true);
        expect(session.canRedo()).toBe(false);
        expect(session.undo()).toBe(true);
        expect(session.getAll()).toEqual(initial);
        expect(session.canUndo()).toBe(false);
        expect(session.canRedo()).toBe(true);
        expect(session.redo()).toBe(true);
        expect(session.getAll()).toEqual(edited);
        expect(session.redo()).toBe(false);
    });

    it('preserves redo and generated IDs through a rejection and a net-zero batch', () => {
        const initial = collection(pin('first'), line('road', [[0, 0], [2, 0]]), pin('last'));
        const session = createEditSession(initial);
        const added = pin('redo');
        expect(session.apply([{ kind: 'add', feature: added }]).kind).toBe('committed');
        expect(session.undo()).toBe(true);

        expect(session.apply([
            { kind: 'delete', id: 'first' },
            { kind: 'splitLine', id: 'road', segmentIndex: 0, fraction: 0.5 },
            { kind: 'add', feature: pin('last', [3, 2]) },
            { kind: 'translate', id: 'road', offset: { lng: 1, lat: 0 } },
        ])).toEqual({ kind: 'rejected', commandIndex: 3, reason: 'Feature ID does not exist.' });
        expect(session.getAll()).toEqual(initial);
        expect(session.canUndo()).toBe(false);
        expect(session.canRedo()).toBe(true);

        const anonymous = pin(undefined, [3, 4]);
        expect(session.apply([])).toEqual({ kind: 'unchanged' });
        expect(session.apply([
            { kind: 'add', feature: anonymous },
            { kind: 'translate', id: 'gpis-draw-1', offset: { lng: 2, lat: 0 } },
            { kind: 'delete', id: 'gpis-draw-1' },
            { kind: 'add', feature: initial.features[2] },
            { kind: 'delete', id: 'missing' },
        ])).toEqual({ kind: 'unchanged' });
        expect(session.getAll()).toEqual(initial);
        expect(session.canUndo()).toBe(false);
        expect(session.redo()).toBe(true);
        expect(session.getAll()).toEqual(collection(...initial.features, added));

        expect(session.apply([{ kind: 'add', feature: anonymous }]).kind).toBe('committed');
        expect(session.getAll().features.at(-1).id).toBe('gpis-draw-1');
    });

    it('records order-only edits and uses fresh split IDs even at an endpoint', () => {
        const road = line('gpis-draw-1', [[0, 0], [2, 0]], { name: 'Road' });
        const point = pin('point');
        const session = createEditSession(collection(road, point));
        expect(session.apply([{ kind: 'delete', id: road.id }, { kind: 'add', feature: road }]).kind)
            .toBe('committed');
        expect(session.getAll()).toEqual(collection(point, road));
        expect(session.undo()).toBe(true);
        expect(session.getAll()).toEqual(collection(road, point));
        expect(session.redo()).toBe(true);
        expect(session.getAll()).toEqual(collection(point, road));

        expect(session.apply([{ kind: 'splitLine', id: road.id, segmentIndex: 0, fraction: 0 }]).kind)
            .toBe('committed');
        expect(session.getAll()).toEqual(collection(
            point,
            line('gpis-draw-2', [[0, 0], [0, 0]], road.properties),
            line('gpis-draw-3', [[0, 0], [2, 0]], road.properties),
        ));
    });

    it('owns the initial collection, command data, and returned snapshots', () => {
        const source = line('road', [[0, 0, 1], [1, 1, 2]], { label: { text: 'Original' } });
        const initial = collection(source);
        const baseline = structuredClone(initial);
        const session = createEditSession(initial);
        source.geometry.coordinates[0][2] = 50;
        source.properties.label.text = 'Overwritten';
        initial.features.length = 0;
        expect(session.getAll()).toEqual(baseline);

        const position = [2, 2, 3];
        const feature = drawFeature('new', { kind: 'pin', at: [4, 5] }, { tags: ['new'] });
        const commands = [
            { kind: 'extendLine', id: 'road', endpoint: 'end', positions: [position] },
            { kind: 'add', feature },
        ];
        expect(session.apply(commands).kind).toBe('committed');
        const edited = session.getAll();
        const expected = structuredClone(edited);
        position[2] = 90;
        feature.geometry.coordinates[0] = 10;
        feature.properties.tags.push('extra');
        commands[0].positions.length = 0;
        commands.length = 0;
        edited.features[0].geometry.coordinates[2][2] = 0;
        edited.features[1].properties.tags.length = 0;
        edited.features.reverse();
        expect(session.getAll()).toEqual(expected);
        expect(session.undo()).toBe(true);
        expect(session.getAll()).toEqual(baseline);
        expect(session.redo()).toBe(true);
        expect(session.getAll()).toEqual(expected);
    });

    it('preserves the radius of a recognized circle and merges its property patch with existing data', () => {
        const circle = drawFeature('circle', { kind: 'circle', center: [20, 10], radiusMeters: 1000 }, {
            name: 'Park', notes: { public: true },
        });
        circle.properties.circleRadiusMeters = 1;
        circle.geometry.coordinates.push([[20, 10, 1], [20, 10.001, 2], [20.001, 10, 3], [20, 10, 1]]);
        const session = createEditSession(collection(circle));

        expect(session.apply([{ kind: 'translate', id: 'circle', offset: { lng: 2, lat: 40 } }]).kind)
            .toBe('committed');
        const [moved] = session.getAll().features;
        expect(moved.properties).toEqual({
            ...circle.properties, circleRadiusMeters: expect.closeTo(1000, 3),
        });
        expect(moved.geometry.coordinates[1]).toEqual([
            [22, 50, 1], [22, 50.001, 2], [22.001, 50, 3], [22, 50, 1],
        ]);
        for (const position of moved.geometry.coordinates[0])
            expect(calculateGeodesicDistance([22, 50], position)).toBeCloseTo(1000, 3);
        expect(session.apply([{ kind: 'translate', id: 'circle', offset: { lng: 0, lat: 40 } }])).toEqual({
            kind: 'rejected', commandIndex: 0, reason: 'Circle could not be translated at this offset.',
        });
        expect(session.getAll().features).toEqual([moved]);
    });

    it('addresses MultiPolygon holes by part and ring and treats the closing position as a set alias', () => {
        const outer = [[0, 0], [8, 0], [8, 8], [0, 8], [0, 0]];
        const hole = [[1, 1], [1, 2], [2, 2], [1, 1]];
        const otherOuter = [[10, 10], [18, 10], [18, 18], [10, 18], [10, 10]];
        const otherHole = [[11, 11, 1], [11, 13, 2], [13, 13, 3], [13, 11, 4], [11, 11, 1]];
        const feature = {
            type: 'Feature', id: 'area', properties: {},
            geometry: { type: 'MultiPolygon', coordinates: [[outer, hole], [otherOuter, otherHole]] },
        };
        const session = createEditSession(collection(feature));
        const closure = { part: 1, ring: 1, vertex: 4 };
        expect(session.apply([{ kind: 'setVertex', id: 'area', address: closure, position: [12, 11] }]).kind)
            .toBe('committed');
        const afterSet = session.getAll();
        expect(afterSet.features[0].geometry.coordinates).toEqual([
            [outer, hole], [otherOuter, [[12, 11, 1], ...otherHole.slice(1, -1), [12, 11, 1]]],
        ]);
        expect(session.apply([{ kind: 'insertVertex', id: 'area', after: closure, position: [11, 11] }]))
            .toMatchObject({ kind: 'rejected', commandIndex: 0 });
        expect(session.getAll()).toEqual(afterSet);
        expect(session.apply([{ kind: 'removeHole', id: 'area', address: { part: 1, ring: 1 } }]).kind)
            .toBe('committed');
        expect(session.getAll().features[0].geometry.coordinates).toEqual([[outer, hole], [otherOuter]]);
    });

    it.each([
        { kind: 'translate', id: 'road', offset: { lng: Infinity, lat: 0 } },
        { kind: 'setVertex', id: 'road', address: { part: 0, ring: 1, vertex: 0 }, position: [1, 1] },
        { kind: 'setVertex', id: 'road', address: { part: 0, ring: 0, vertex: 0.5 }, position: [1, 1] },
        { kind: 'insertVertex', id: 'road', after: { part: 0, ring: 0, vertex: 2 }, position: [1, 1] },
        { kind: 'deleteVertex', id: 'road', address: { part: 0, ring: 0, vertex: 0 } },
        { kind: 'extendLine', id: 'road', endpoint: 'middle', positions: [[1, 1]] },
        { kind: 'extendLine', id: 'road', endpoint: 'end', positions: [[1, 1, NaN]] },
        { kind: 'splitLine', id: 'road', segmentIndex: 0, fraction: -0.1 },
        { kind: 'splitLine', id: 'road', segmentIndex: 1, fraction: 0.5 },
        { kind: 'splitLine', id: 'point', segmentIndex: 0, fraction: 0.5 },
        { kind: 'addHole', id: 'road', positions: [[1, 1], [1, 2], [2, 2]] },
        { kind: 'removeHole', id: 'area', address: { part: 0, ring: 0 } },
        { kind: 'add', feature: { type: 'Feature', id: true, properties: {}, geometry: { type: 'Point', coordinates: [0, 0] } } },
    ])('rejects invalid command $kind on $id without an undo entry', command => {
        const initial = collection(
            line('road', [[0, 0], [2, 0]]),
            pin('point'),
            drawFeature('area', { kind: 'rectangle', bounds: [0, 0, 3, 3] }),
        );
        const session = createEditSession(initial);
        expect(session.apply([command])).toEqual({
            kind: 'rejected', commandIndex: 0, reason: expect.any(String),
        });
        expect(session.getAll()).toEqual(initial);
        expect(session.canUndo()).toBe(false);
    });
});
