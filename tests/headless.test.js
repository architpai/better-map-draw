// @vitest-environment node
import { expect, it } from 'vitest';
import { drawFeature } from '../src/headless.js';
import { calculateGeodesicDistance, signedRingArea } from '../src/utils/geometry.js';

it('creates finished marks from coordinates without a map or DOM', () => {
    const at = [179.999, 35];
    expect(drawFeature('here', { kind: 'pin', at }, { name: 'Meet' })).toMatchObject({
        id: 'here', properties: { name: 'Meet' }, geometry: { type: 'Point', coordinates: at }
    });
    const line = drawFeature('crossing', { kind: 'line', points: [at, [-179, 36]] });
    expect(line.geometry.coordinates).toEqual([at, [181, 36]]);
    const rectangle = drawFeature(0, { kind: 'rectangle', bounds: [179, 34, 181, 36] });
    expect(rectangle.geometry.coordinates[0]).toEqual([[179,34],[181,34],[181,36],[179,36],[179,34]]);
    const circle = drawFeature('radius', { kind: 'circle', center: at, radiusMeters: 250 });
    expect(circle.geometry.coordinates[0]).toHaveLength(65);
    expect(circle.properties.circleRadiusMeters).toBe(250);
    for (const p of circle.geometry.coordinates[0]) expect(calculateGeodesicDistance(at, p)).toBeCloseTo(250, 3);
});

it('closes polygon rings and checks exclusions and degenerate drawings', () => {
    const points = [[0,0],[4,0],[4,4],[0,4]];
    const hole = [[1,1],[2,1],[2,2]];
    const { geometry } = drawFeature('area', { kind: 'polygon', points, holes: [hole] });
    expect(geometry.coordinates[0][0]).toEqual(geometry.coordinates[0].at(-1));
    expect(signedRingArea(geometry.coordinates[1])).toBeLessThan(0);
    expect(() => drawFeature('bad', { kind: 'polygon', points, holes:[[[8,8],[9,8],[8,9]]] })).toThrow(/hole/);
    expect(() => drawFeature('bad', { kind: 'line', points: [[0,0],[0,0]] })).toThrow(/distinct/);
    expect(() => drawFeature('bad', { kind: 'polygon', points: [[0,0],[4,4],[0,5],[4,0]] })).toThrow(/simple/);
});
