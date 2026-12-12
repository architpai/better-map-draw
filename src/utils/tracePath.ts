import type { Position } from 'geojson';
import type { ScreenPoint } from '../core/types.js';
import type { TraceDirection } from '../public-types.js';
import { pixelDistanceSquared, type CoordinateProjection } from './geometry.js';
import { closestScreenPointOnSegment, SNAP_EDGE_DISTANCE_WEIGHT } from './snapGeometry.js';
import { MAX_MERCATOR_LATITUDE, projectMercatorLatitude, RADIANS_PER_DEGREE, unprojectMercatorLatitude } from './webMercator.js';

export interface TracePath {
    kind: 'line' | 'ring';
    positions: Position[];
}

export type TraceHit = { effD2: number; index: number } & (
    | { kind: 'vertex' }
    | { kind: 'edge'; point: ScreenPoint }
);

export interface TraceAnchor {
    offset: number;
    position: Position;
}

export type TraceReview =
    | { kind: 'line'; coordinates: Position[] }
    | { kind: 'ring'; routes: Record<TraceDirection, Position[]>; direction: TraceDirection };

function sameXY(a: Position, b: Position): boolean {
    return a[0] === b[0] && a[1] === b[1];
}

export function sameTracePosition(snapshot: Position, current: Position | undefined): boolean {
    return Array.isArray(current) && snapshot.length === current.length &&
        snapshot.every((value, index) => Object.is(value, current[index]));
}

export function closestTraceHit(
    map: CoordinateProjection, point: ScreenPoint, path: TracePath, radiusSq: number, maxEffD2 = Infinity,
): TraceHit | null {
    const { kind, positions } = path;
    if (!Array.isArray(positions) || positions.length < 2) return null;
    for (const position of positions) {
        if (!Array.isArray(position) || position.length < 2 || !Number.isFinite(position[0]) ||
            !Number.isFinite(position[1]) || Math.abs(position[1]) > MAX_MERCATOR_LATITUDE) return null;
    }
    if (kind === 'ring' && (positions.length < 4 || !sameTracePosition(positions[0], positions[positions.length - 1]))) return null;
    if (positions.every(position => sameXY(position, positions[0]))) return null;

    const projected = positions.map(([lng, lat]) => map.project([lng, lat]));
    let best: TraceHit | null = null;
    const vertexCount = positions.length - (kind === 'ring' ? 1 : 0);
    for (let index = 0; index < vertexCount; index++) {
        const effD2 = pixelDistanceSquared(projected[index], point);
        if (effD2 <= radiusSq && effD2 < (best?.effD2 ?? maxEffD2)) best = { kind: 'vertex', effD2, index };
    }
    for (let index = 0; index < positions.length - 1; index++) {
        if (sameXY(positions[index], positions[index + 1])) continue;
        const hit = closestScreenPointOnSegment(point, projected[index], projected[index + 1]);
        if (!hit) continue;
        const distanceSq = pixelDistanceSquared(hit, point);
        const effD2 = distanceSq * SNAP_EDGE_DISTANCE_WEIGHT;
        if (distanceSq <= radiusSq && effD2 < (best?.effD2 ?? maxEffD2)) best = { kind: 'edge', effD2, index, point: hit };
    }
    return best;
}

export function resolveTraceAnchor(map: CoordinateProjection, path: TracePath, hit: TraceHit): TraceAnchor | null {
    const { index } = hit;
    const vertex = (index: number): TraceAnchor => {
        const offset = path.kind === 'ring' && index === path.positions.length - 1 ? 0 : index;
        return { offset, position: [...path.positions[offset]] };
    };
    if (hit.kind === 'vertex') return vertex(index);

    const { lng, lat } = map.unproject([hit.point.x, hit.point.y]);
    const start = path.positions[index];
    const end = path.positions[index + 1];
    const y = projectMercatorLatitude(start[1]);
    const dx = (end[0] - start[0]) * RADIANS_PER_DEGREE;
    const dy = projectMercatorLatitude(end[1]) - y;
    const length = Math.hypot(dx, dy);
    // Screen distance ranks the hit. The unprojected hit supplies its fraction along the Mercator segment.
    const hitX = (lng - start[0]) * RADIANS_PER_DEGREE;
    const hitY = projectMercatorLatitude(lat) - y;
    const fraction = (hitX * (dx / length) + hitY * (dy / length)) / length;
    if (!Number.isFinite(fraction)) return null;
    if (fraction <= 0) return vertex(index);
    if (fraction >= 1) return vertex(index + 1);

    const position = [start[0] + (end[0] - start[0]) * fraction, dy === 0 ? start[1] : unprojectMercatorLatitude(y + dy * fraction)];
    for (let ordinate = 2; ordinate < Math.min(start.length, end.length); ordinate++) {
        position.push(start[ordinate] * (1 - fraction) + end[ordinate] * fraction);
    }
    return { offset: index + fraction, position };
}

function forwardRoute(positions: Position[], start: TraceAnchor, end: TraceAnchor, size: number): Position[] {
    const limit = end.offset < start.offset ? end.offset + size : end.offset;
    const coordinates = [[...start.position]];
    for (let index = Math.floor(start.offset) + 1; index < limit; index++) {
        coordinates.push([...positions[index % size]]);
    }
    coordinates.push([...end.position]);
    return coordinates;
}

function routeLength(coordinates: Position[]): number {
    let length = 0;
    for (let index = 1; index < coordinates.length; index++) {
        const [lng, lat] = coordinates[index];
        const [previousLng, previousLat] = coordinates[index - 1];
        length += Math.hypot((lng - previousLng) * RADIANS_PER_DEGREE,
            projectMercatorLatitude(lat) - projectMercatorLatitude(previousLat));
    }
    return length;
}

export function reviewTrace(path: TracePath, start: TraceAnchor, end: TraceAnchor): TraceReview | null {
    if (start.offset === end.offset || sameXY(start.position, end.position)) return null;
    const { positions } = path;
    if (path.kind === 'line') {
        const coordinates = start.offset < end.offset
            ? forwardRoute(positions, start, end, positions.length)
            : forwardRoute(positions, end, start, positions.length).reverse();
        return { kind: 'line', coordinates };
    }
    const size = positions.length - 1;
    const forward = forwardRoute(positions, start, end, size);
    const reverse = forwardRoute(positions, end, start, size).reverse();
    const forwardLength = routeLength(forward);
    const reverseLength = routeLength(reverse);
    const roundoff = Math.max(forwardLength, reverseLength) * Number.EPSILON * (forward.length + reverse.length);
    return { kind: 'ring', routes: { forward, reverse }, direction: reverseLength + roundoff < forwardLength ? 'reverse' : 'forward' };
}
