import type { LngLat } from '../public-types.js';
import { MAX_MERCATOR_LATITUDE, RADIANS_PER_DEGREE, projectMercatorLatitude, unprojectMercatorLatitude } from './webMercator.js';

const MERCATOR_RADIUS = 6378137;
const METRES_PER_DEGREE = MERCATOR_RADIUS * RADIANS_PER_DEGREE;
const MAX_NORTHING = MERCATOR_RADIUS * Math.PI;

export interface SnapGrid {
    readonly spacingMeters: number;
    readonly origin: Readonly<LngLat>;
    readonly originX: number;
    readonly originY: number;
}

/** Undefined means the input leaves the current grid alone. */
export function parseSnapGrid(input: unknown): SnapGrid | null | undefined {
    if (input === null) return null;
    if (typeof input !== 'object' || Array.isArray(input) || !('spacingMeters' in input)) return;
    const { spacingMeters } = input;
    if (typeof spacingMeters !== 'number' || !Number.isFinite(spacingMeters) || spacingMeters <= 0) return;

    const coordinates = 'origin' in input && input.origin !== undefined ? input.origin : [0, 0];
    if (!Array.isArray(coordinates) || coordinates.length !== 2) return;
    const [lng, lat] = coordinates;
    if (typeof lng !== 'number' || typeof lat !== 'number' || !(Math.abs(lat) <= MAX_MERCATOR_LATITUDE)) return;
    const originX = lng * METRES_PER_DEGREE;
    if (!Number.isFinite(originX)) return;

    return { spacingMeters, origin: { lng, lat }, originX, originY: projectMercatorLatitude(lat) * MERCATOR_RADIUS };
}

function nearestOffset(distance: number, spacing: number): number {
    // The remainder also works when distance / spacing would overflow.
    const remainder = distance % spacing;
    const towardOrigin = distance - remainder;
    const otherDistance = spacing - Math.abs(remainder);
    if (remainder >= otherDistance) return towardOrigin + spacing;
    if (-remainder > otherDistance) return towardOrigin - spacing;
    return towardOrigin;
}

export function nearestGridNode(pointer: LngLat, { spacingMeters, origin, originX, originY }: SnapGrid): LngLat | null {
    if (!Number.isFinite(pointer.lng) || !Number.isFinite(pointer.lat) || Math.abs(pointer.lat) > MAX_MERCATOR_LATITUDE) return null;

    const east = nearestOffset(pointer.lng * METRES_PER_DEGREE - originX, spacingMeters);
    const north = nearestOffset(projectMercatorLatitude(pointer.lat) * MERCATOR_RADIUS - originY, spacingMeters);
    const y = originY + north;
    if (!(Math.abs(y) <= MAX_NORTHING)) return null;
    const lng = east === 0 ? origin.lng : (originX + east) / METRES_PER_DEGREE;
    if (!Number.isFinite(lng)) return null;

    return { lng, lat: north === 0 ? origin.lat : unprojectMercatorLatitude(y / MERCATOR_RADIUS) };
}
