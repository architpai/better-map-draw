import { describe, expect, it } from 'vitest';
import { nearestGridNode, parseSnapGrid } from '../src/utils/snapGrid.js';

describe('Web Mercator snap grid', () => {
    it('rounds each projected axis to the nearest multiple of the spacing', () => {
        const grid = parseSnapGrid({ spacingMeters: 1_000_000 });
        const node = nearestGridNode({ lng: 9.5, lat: 60 }, grid);
        expect(node.lng).toBeCloseTo(8.983152841195215, 12);
        expect(node.lat).toBeCloseTo(58.155242094659734, 12);

        const southwest = nearestGridNode({ lng: -9.5, lat: -60 }, grid);
        expect(southwest).toEqual({ lng: -node.lng, lat: -node.lat });
    });

    it('uses a continuous longitude lattice through the antimeridian and other world copies', () => {
        const grid = parseSnapGrid({ spacingMeters: 1_000_000 });
        const west = nearestGridNode({ lng: 179.9, lat: 0 }, grid);
        const east = nearestGridNode({ lng: 180.1, lat: 0 }, grid);
        const nextWorld = nearestGridNode({ lng: 539.9, lat: 0 }, grid);
        expect(west.lng).toBeCloseTo(179.6630568239043, 12);
        expect(east).toEqual(west);
        expect(nextWorld.lng).toBeCloseTo(538.9891704717129, 12);
    });

    it('preserves the explicit origin values on either axis', () => {
        const origin = [371.12345678912345, 66.12345678912345];
        const grid = parseSnapGrid({ spacingMeters: 1_000_000, origin });
        const [lng, lat] = origin;
        expect(nearestGridNode({ lng: lng + 0.5, lat: lat - 0.5 }, grid)).toEqual({ lng, lat });
        const east = nearestGridNode({ lng: lng + 8, lat }, grid);
        expect(east.lng).toBeCloseTo(lng + 8.983152841195215, 12);
        expect(east.lat).toBe(lat);
    });

    it.each([1, -1])('accepts the latitude limit and skips a pointer or node beyond it (%s)', sign => {
        const limit = 85.0511287798066 * sign;
        const grid = parseSnapGrid({ spacingMeters: 6378137 * Math.PI });
        const originGrid = parseSnapGrid({ spacingMeters: 50, origin: [0, limit] });
        expect(nearestGridNode({ lng: 0, lat: limit }, grid)).toEqual({ lng: 0, lat: limit });
        expect(nearestGridNode({ lng: 0, lat: limit }, originGrid)).toEqual({ lng: 0, lat: limit });
        expect(nearestGridNode({ lng: 0, lat: limit + sign * 1e-6 }, grid)).toBeNull();
        expect(nearestGridNode({ lng: 0, lat: 84 * sign }, parseSnapGrid({ spacingMeters: 21_000_000 }))).toBeNull();
    });

    it('handles finite positive spacings smaller than the coordinate precision', () => {
        const grid = parseSnapGrid({ spacingMeters: Number.MIN_VALUE });
        const node = nearestGridNode({ lng: 170, lat: 65 }, grid);
        expect(node.lng).toBeCloseTo(170, 12);
        expect(node.lat).toBeCloseTo(65, 12);
    });
});
