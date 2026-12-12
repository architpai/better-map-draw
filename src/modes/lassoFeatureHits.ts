import type { Geometry, Position } from 'geojson';
import type { FeatureId } from '../core/FeatureStore.js';
import type { DrawEngine } from '../core/types.js';
import { closeRing, pointInPolygon, segmentsIntersect } from '../utils/geometry.js';
import { queryDrawBoxIds } from './featureHits.js';
import type { ScreenPosition } from './featureHits.js';

type LongitudeRange = [west: number, east: number];

// Account for floating-point roundoff when projecting a vertex onto the loop.
const screenContact = { distanceTolerance: 1e-6 };

function touchesLoop(start: ScreenPosition, end: ScreenPosition, loop: ScreenPosition[]): boolean {
    for (let index = 1; index < loop.length; index++) {
        if (segmentsIntersect(start, end, loop[index - 1], loop[index], screenContact)) return true;
    }
    return false;
}

function lineHitsLoop(path: ScreenPosition[], loop: ScreenPosition[]): boolean {
    if (path.length === 0) return false;
    if (pointInPolygon(path[0], loop)) return true;
    for (let index = 1; index < path.length; index++) {
        if (touchesLoop(path[index - 1], path[index], loop)) return true;
    }
    return false;
}

function visibleLongitudes(map: DrawEngine['map']): LongitudeRange {
    if (!map.getRenderWorldCopies()) return [-180, 180];
    const bounds = map.getBounds();
    return [bounds.getWest(), bounds.getEast()];
}

function hitsWorldCopy(path: Position[], [visibleWest, visibleEast]: LongitudeRange, hit: (offset: number) => boolean): boolean {
    if (path.length === 0) return false;
    let west = Infinity;
    let east = -Infinity;
    for (const [lng] of path) {
        west = Math.min(west, lng);
        east = Math.max(east, lng);
    }

    const first = Math.ceil((visibleWest - east) / 360);
    const last = Math.floor((visibleEast - west) / 360);
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last)) return false;
    for (let world = first; world <= last; world++) {
        if (hit(360 * world)) return true;
    }
    return false;
}

function geometryHitsLoop(
    geometry: Geometry | null, loop: ScreenPosition[], map: DrawEngine['map'], longitudes: LongitudeRange
): boolean {
    if (!geometry) return false;

    function project([lng, lat]: Position, offset: number): ScreenPosition | null {
        const longitude = lng + offset;
        if (!Number.isFinite(longitude) || !Number.isFinite(lat) || Math.abs(lat) > 90) return null;
        const { x, y } = map.project([longitude, lat]);
        return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null;
    }

    function projectPath(path: Position[], offset: number): ScreenPosition[] | null {
        const projected: ScreenPosition[] = [];
        for (const position of path) {
            const point = project(position, offset);
            if (!point) return null;
            projected.push(point);
        }
        return projected;
    }

    function hitPoint(position: Position): boolean {
        return hitsWorldCopy([position], longitudes, offset => {
            const point = project(position, offset);
            return point !== null && (pointInPolygon(point, loop) || touchesLoop(point, point, loop));
        });
    }

    function hitLine(positions: Position[]): boolean {
        return hitsWorldCopy(positions, longitudes, offset => {
            const path = projectPath(positions, offset);
            return path !== null && lineHitsLoop(path, loop);
        });
    }

    function hitPolygon([exterior, ...holes]: Position[][]): boolean {
        return !!exterior && hitsWorldCopy(exterior, longitudes, offset => {
            const shell = projectPath(exterior, offset);
            if (!shell) return false;
            const rings = [closeRing(shell)];
            for (const hole of holes) {
                const rim = projectPath(hole, offset);
                if (!rim) return false;
                rings.push(closeRing(rim));
            }
            if (rings.some(ring => lineHitsLoop(ring, loop))) return true;
            return pointInPolygon(loop[0], rings[0]) && !rings.slice(1).some(ring => pointInPolygon(loop[0], ring));
        });
    }

    switch (geometry.type) {
        case 'Point': return hitPoint(geometry.coordinates);
        case 'MultiPoint': return geometry.coordinates.some(hitPoint);
        case 'LineString': return hitLine(geometry.coordinates);
        case 'MultiLineString': return geometry.coordinates.some(hitLine);
        case 'Polygon': return hitPolygon(geometry.coordinates);
        case 'MultiPolygon': return geometry.coordinates.some(hitPolygon);
        case 'GeometryCollection':
            return geometry.geometries.some(member => geometryHitsLoop(member, loop, map, longitudes));
    }
}

export function lassoFeatureIds(draw: DrawEngine, loop: ScreenPosition[]): FeatureId[] | null {
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const [x, y] of loop) {
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
    }

    const candidates = queryDrawBoxIds(draw, [[left, top], [right, bottom]]);
    if (candidates === null) return null;
    if (candidates.size === 0) return [];

    const result: FeatureId[] = [];
    const longitudes = visibleLongitudes(draw.map);
    for (const { id, geometry } of draw.store.getAll().features) {
        if (candidates.has(id) && geometryHitsLoop(geometry, loop, draw.map, longitudes)) result.push(id);
    }
    return result;
}
