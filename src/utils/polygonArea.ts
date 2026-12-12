import type { MultiPolygon, Polygon } from 'geojson';
import { isFeatureId } from '../core/FeatureStore.js';
import type { DrawFeature } from '../core/FeatureStore.js';
import { closeRing, holePlacementError, isSimpleClosedRing } from './geometry.js';
import { difference, union } from './polygonClipping.js';
import type { ClippingPolygon } from './polygonClipping.js';

type AreaGeometry = Polygon | MultiPolygon;
type PolygonAreaFeature = DrawFeature & { geometry: AreaGeometry };
export type Position2D = [number, number];

function isPosition2D(position: unknown): position is Position2D {
    return Array.isArray(position) && position.length === 2 && Number.isFinite(position[0]) &&
        Number.isFinite(position[1]) && Math.abs(position[1]) <= 90;
}

export function readPosition2D(position: unknown): Position2D {
    if (!isPosition2D(position)) {
        throw new Error('Use two finite ordinates per position and a latitude between -90 and 90.');
    }
    return [position[0], position[1]];
}

export function hasTwoDimensionalBounds(bbox: unknown): boolean {
    return bbox === undefined || (Array.isArray(bbox) && bbox.length === 4 && Array.from(bbox).every(Number.isFinite));
}

function readRing(input: unknown): ClippingPolygon[number] {
    if (!Array.isArray(input)) throw new Error('Expected a polygon ring.');
    const ring = closeRing(Array.from(input, readPosition2D));
    if (!isSimpleClosedRing(ring, 0)) throw new Error('Expected a simple polygon ring with nonzero area.');
    return ring;
}

function clippingAxis(positions: Position2D[], axis: 0 | 1) {
    let min = Infinity, max = -Infinity;
    for (const point of positions) {
        min = Math.min(min, point[axis]);
        max = Math.max(max, point[axis]);
    }
    // Nearby coordinates with the same sign can be translated exactly (Sterbenz's lemma).
    const near = min > 0 ? min : max < 0 ? max : 0;
    const origin = Math.max(Math.abs(min), Math.abs(max)) / 2 <= Math.abs(near) ? near : 0;
    let smallest = Infinity;
    for (const point of positions) {
        const distance = Math.abs(point[axis] - origin);
        if (distance > 0) smallest = Math.min(smallest, distance);
    }
    const extent = Math.max(Math.abs(min - origin), Math.abs(max - origin));
    // The clipper snaps values close to zero. Scale by a power of two to preserve
    // the input ordinates, with room for the clipper's intermediate products.
    const exponent = Math.min(-Math.floor(Math.log2(smallest)), 128 - Math.ceil(Math.log2(extent)), 1023);
    const scale = smallest < Number.EPSILON && exponent > 0 ? 2 ** exponent : 1;
    return { origin, scale };
}

function normalizeForClipping(parts: ClippingPolygon[]) {
    const positions = parts.flat(2);
    const x = clippingAxis(positions, 0);
    const y = clippingAxis(positions, 1);
    const local = parts.map(part => part.map(ring => ring.map(([lng, lat]): Position2D => [
        (lng - x.origin) * x.scale, (lat - y.origin) * y.scale,
    ])));
    const restore = ([lng, lat]: Position2D): Position2D => [lng / x.scale + x.origin, lat / y.scale + y.origin];
    return { local, restore };
}

function polygonBounds([outer]: ClippingPolygon) {
    let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
    for (const [lng, lat] of outer) {
        west = Math.min(west, lng);
        south = Math.min(south, lat);
        east = Math.max(east, lng);
        north = Math.max(north, lat);
    }
    return { west, south, east, north };
}

/** Union parts in local coordinate frames so distant parts do not affect each other's precision. */
export function unionPolygonParts(parts: ClippingPolygon[]): ClippingPolygon[] {
    const bounds = parts.map(polygonBounds);
    const remaining = new Set(bounds.keys());
    const merged: ClippingPolygon[] = [];
    for (const start of remaining) {
        remaining.delete(start);
        const connected = [start];
        for (let index = 0; index < connected.length; index++) {
            const { west, south, east, north } = bounds[connected[index]];
            for (const candidate of remaining) {
                const other = bounds[candidate];
                if (east < other.west || west > other.east || north < other.south || south > other.north) continue;
                remaining.delete(candidate);
                connected.push(candidate);
            }
        }
        if (connected.length === 1) {
            merged.push(parts[start]);
            continue;
        }
        const { local, restore } = normalizeForClipping(connected.sort((a, b) => a - b).map(index => parts[index]));
        const result = union(local);
        if (!result.length) throw new Error('The polygon union produced no area.');
        for (const part of result) merged.push(part.map(ring => ring.map(restore)));
    }
    return merged;
}

export function readAreaPolygon(input: unknown): ClippingPolygon {
    if (!Array.isArray(input) || !input.length) throw new Error('Expected a polygon with an outer ring.');
    const rings = Array.from(input, readRing);
    const [outer, ...holes] = rings;
    if (holes.some((hole, index) => holePlacementError(hole, outer, holes.slice(0, index)))) {
        // A valid hole may meet another ring at a point. Check that each hole is inside
        // the shell and that subtraction leaves one polygon with all the holes intact.
        const { local: [[scaledOuter, ...scaledHoles]] } = normalizeForClipping([rings]);
        const shell = [[scaledOuter]];
        const holePolygons = scaledHoles.map(hole => [[hole]]);
        const normalized = difference(shell, ...holePolygons);
        if (normalized.length !== 1 || normalized[0].length !== rings.length ||
            holePolygons.some(hole => difference(hole, shell).length)) {
            throw new Error('Use holes contained within their outer ring with disjoint interiors.');
        }
    }
    return rings;
}

function hasOrdinaryAreaGeometry(feature: DrawFeature | null): feature is PolygonAreaFeature {
    if (!feature) return false;
    const type = feature.geometry?.type;
    return (type === 'Polygon' || type === 'MultiPolygon') &&
        (feature.properties.shapeType == null || feature.properties.shapeType === 'polygon');
}

function polygonParts(geometry: AreaGeometry): Polygon['coordinates'][] {
    return geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
}

/** Check positions and shape tags without running ring or part topology checks. */
export function isPolygonAreaCandidate(feature: DrawFeature | null): boolean {
    if (!hasOrdinaryAreaGeometry(feature) || !isFeatureId(feature.id) || !hasTwoDimensionalBounds(feature.geometry.bbox))
        return false;
    const parts = polygonParts(feature.geometry);
    return Array.isArray(parts) && parts.length > 0 && parts.every(part =>
        Array.isArray(part) && part.length > 0 && part.every(ring =>
            Array.isArray(ring) && ring.length >= 3 && ring.every(isPosition2D)
        )
    );
}

export function readPolygonArea(feature: DrawFeature, operation: string): ClippingPolygon[] {
    if (!hasOrdinaryAreaGeometry(feature)) {
        throw new Error(`${operation} requires ordinary Polygon or MultiPolygon features.`);
    }
    const { geometry } = feature;
    if (!hasTwoDimensionalBounds(geometry.bbox)) throw new Error('Use a two-dimensional polygon bounding box.');
    const parts = polygonParts(geometry);
    if (!Array.isArray(parts) || !parts.length) throw new Error('Expected at least one polygon part.');
    const polygons = Array.from(parts, readAreaPolygon);
    if (polygons.length > 1 && unionPolygonParts(polygons).length !== polygons.length)
        throw new Error('Use polygon parts with disjoint interiors and no shared edges.');
    return polygons;
}

export function isPolygonArea(feature: DrawFeature | null): boolean {
    if (!feature || !isFeatureId(feature.id)) return false;
    try {
        readPolygonArea(feature, 'Polygon editing');
        return true;
    } catch {
        return false;
    }
}

export function toPolygonGeometry(parts: ClippingPolygon[]): AreaGeometry {
    return parts.length === 1
        ? { type: 'Polygon', coordinates: parts[0] }
        : { type: 'MultiPolygon', coordinates: parts };
}
