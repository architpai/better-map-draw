// @vitest-environment node

import { describe, expect, it } from 'vitest';
import {
    addPolygonHole, deleteVertex, extendLine, insertVertex, removeHole, setVertex, translateFeature,
} from '../src/utils/geometryEdits.js';
import { calculateGeodesicDistance, createCircleFromRadius } from '../src/utils/geometry.js';
import { splitLineAtSegment } from '../src/utils/lineSplit.js';

describe('geometry edits without a map', () => {
    it('validates translated positions in every member and permits the latitude boundary', () => {
        const feature = {
            properties: {},
            geometry: {
                type: 'GeometryCollection',
                geometries: [
                    { type: 'Point', coordinates: [180, 10] },
                    { type: 'MultiPolygon', coordinates: [[[[1, -80], [1, -81], [2, -80], [1, -80]]]] },
                ],
            },
        };
        expect(translateFeature(feature, { lng: 1, lat: -10 })).toBeNull();
        const moved = translateFeature(feature, { lng: 1, lat: -9 });
        expect(moved.geometry.geometries[0].coordinates).toEqual([181, 1]);
        expect(moved.geometry.geometries[1].coordinates[0][0][1]).toEqual([2, -90]);
        const max = { geometry: { type: 'Point', coordinates: [Number.MAX_VALUE, 0] }, properties: {} };
        expect(translateFeature(max, { lng: Number.MAX_VALUE, lat: 0 })).toBeNull();
    });

    it('translates nested geometries and their bounds while keeping altitude', () => {
        const geometry = {
            type: 'GeometryCollection',
            bbox: [1, 2, 7, 3, 4, 9],
            geometries: [
                { type: 'Point', coordinates: [1, 2, 7], bbox: [1, 2, 1, 2] },
                { type: 'LineString', coordinates: [[1, 2, 8], [3, 4, 9]] },
            ],
        };
        const original = structuredClone(geometry);

        expect(translateFeature({ geometry, properties: {} }, { lng: 5, lat: -1 })).toEqual({
            geometry: {
                type: 'GeometryCollection',
                bbox: [6, 1, 7, 8, 3, 9],
                geometries: [
                    { type: 'Point', coordinates: [6, 1, 7], bbox: [6, 1, 6, 1] },
                    { type: 'LineString', coordinates: [[6, 1, 8], [8, 3, 9]] },
                ],
            },
        });
        expect(geometry).toEqual(original);
    });

    it('regenerates a translated circle at its radius and moves its hole with altitude', () => {
        const geometry = createCircleFromRadius([20, 10], 1000);
        const hole = [[20, 10, 1], [20, 10.001, 2], [20.001, 10, 3], [20, 10, 1]];
        geometry.coordinates.push(hole);
        const original = structuredClone(geometry);

        const moved = translateFeature({ geometry, properties: { shapeType: 'circle', label: 'Park' } }, { lng: 2, lat: 40 });

        expect(moved.properties).toEqual({ shapeType: 'circle', circleRadiusMeters: expect.closeTo(1000, 3) });
        expect(moved.geometry.coordinates[1]).toEqual([
            [22, 50, 1], [22, 50.001, 2], [22.001, 50, 3], [22, 50, 1],
        ]);
        for (const position of moved.geometry.coordinates[0]) {
            expect(calculateGeodesicDistance([22, 50], position)).toBeCloseTo(1000, 3);
        }
        expect(geometry).toEqual(original);
    });

    it('edits a 3D hole by part and ring and keeps the closing position in sync', () => {
        const shell = [[0, 0], [8, 0], [8, 8], [0, 8], [0, 0]];
        const hole = [[1, 1, 1], [1, 3, 2], [3, 3, 3], [3, 1, 4], [1, 1, 1]];
        const neighbor = [[[10, 10], [11, 10], [11, 11], [10, 10]]];
        const geometry = { type: 'MultiPolygon', coordinates: [[shell, hole], neighbor] };
        const original = structuredClone(geometry);

        const moved = setVertex(geometry, { poly: 0, ring: 1, index: 4 }, [2, 1]);
        const movedHole = [[2, 1, 1], [1, 3, 2], [3, 3, 3], [3, 1, 4], [2, 1, 1]];
        expect(moved.coordinates).toEqual([[shell, movedHole], neighbor]);
        const inserted = insertVertex(moved, { poly: 0, ring: 1, index: 3 }, [2.5, 1, 9]);
        expect(inserted.coordinates[0][1]).toEqual([
            [2, 1, 1], [1, 3, 2], [3, 3, 3], [3, 1, 4], [2.5, 1, 9], [2, 1, 1],
        ]);
        expect(deleteVertex(inserted, { poly: 0, ring: 1, index: 4 })).toEqual(moved);
        expect(geometry).toEqual(original);
    });

    it('prepends several vertices from the start without reversing the original line', () => {
        const line = { type: 'LineString', coordinates: [[2, 0, 20], [3, 0, 30]] };
        const added = [[1, 0, 10], [0, 0, 0]];

        expect(extendLine(line, 'start', added).coordinates).toEqual([
            [0, 0, 0], [1, 0, 10], [2, 0, 20], [3, 0, 30],
        ]);
        expect(added).toEqual([[1, 0, 10], [0, 0, 0]]);
    });

    it('closes and winds an added 3D hole after the existing ones', () => {
        const shell = [[0, 0], [8, 0], [8, 8], [0, 8], [0, 0]];
        const hole = [[1, 1], [1, 2], [2, 2], [1, 1]];
        const original = { type: 'Polygon', bbox: [0, 0, 8, 8], coordinates: [shell, hole] };
        const added = [[4, 4, 1], [5, 4, 2], [5, 5, 3]];
        const result = addPolygonHole(original, added);

        expect(result).toEqual({
            valid: true,
            geometry: { ...original, coordinates: [shell, hole, [[4, 4, 1], [5, 5, 3], [5, 4, 2], [4, 4, 1]]] },
        });
        expect(removeHole(result.geometry, 1)).toEqual(original);
        expect(addPolygonHole(result.geometry, added)).toEqual({ valid: false, reason: 'hole_overlaps_hole' });
    });

    it('splits using an explicit segment and fraction, interpolating only shared ordinates', () => {
        const line = { type: 'LineString', coordinates: [[0, 0, 10], [4, 2, 18], [6, 2]] };
        const coordinatesAt = cut => splitLineAtSegment(line, cut)?.map(piece => piece.coordinates);

        expect(coordinatesAt({ segmentIndex: 0, fraction: 0.25 })).toEqual([
            [[0, 0, 10], [1, 0.5, 12]], [[1, 0.5, 12], [4, 2, 18], [6, 2]],
        ]);
        expect(coordinatesAt({ segmentIndex: 1, fraction: 0.5 })).toEqual([
            [[0, 0, 10], [4, 2, 18], [5, 2]], [[5, 2], [6, 2]],
        ]);
        expect(coordinatesAt({ segmentIndex: 1, fraction: 0 })).toEqual([
            [[0, 0, 10], [4, 2, 18], [4, 2, 18]], [[4, 2, 18], [6, 2]],
        ]);
        expect(splitLineAtSegment(line, { segmentIndex: 2, fraction: 0.5 })).toBeNull();
        expect(splitLineAtSegment(line, { segmentIndex: 0, fraction: NaN })).toBeNull();
    });
});
