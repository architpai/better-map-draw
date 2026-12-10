import type { Polygon, Position } from 'geojson';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { DrawFeature, ScreenPoint } from '../core/types.js';
import { calculateGeodesicDistance, closeRing, createCirclePolygon, validateHoleRing } from './geometry.js';

export interface CircleShape {
    kind: 'circle';
    center: Position;
    radiusMeters: number;
}

export type ResizableShape = CircleShape | { kind: 'rectangle' };

function centerOfCircle(ring: Position[]): Position {
    const radians = Math.PI / 180;
    let x = 0;
    let y = 0;
    let z = 0;
    for (const [lng, lat] of ring.slice(0, -1)) {
        x += Math.cos(lat * radians) * Math.cos(lng * radians);
        y += Math.cos(lat * radians) * Math.sin(lng * radians);
        z += Math.sin(lat * radians);
    }
    const lng = Math.atan2(y, x) / radians;
    return [lng + 360 * Math.round((ring[0][0] - lng) / 360), Math.atan2(z, Math.hypot(x, y)) / radians];
}

export function resizableShape(feature: DrawFeature | null): ResizableShape | null {
    if (feature?.geometry.type !== 'Polygon') return null;
    const [ring] = feature.geometry.coordinates;
    if (!ring) return null;
    if (feature.properties.shapeType === 'rectangle' && ring.length === 5) return { kind: 'rectangle' };
    if (feature.properties.shapeType !== 'circle' || ring.length !== 65) return null;

    const stored = feature.properties.circleCenter;
    const center = Array.isArray(stored) && stored.length === 2 && stored.every(Number.isFinite)
        ? [stored[0], stored[1]] : centerOfCircle(ring);
    const radiusMeters = calculateGeodesicDistance(center, ring[0]);
    const tolerance = Math.max(0.001, radiusMeters * 0.00001);
    if (!Number.isFinite(radiusMeters) || radiusMeters <= 0 ||
        !ring.every(position => Math.abs(calculateGeodesicDistance(center, position) - radiusMeters) <= tolerance)) {
        return null;
    }
    return { kind: 'circle', center, radiusMeters };
}

export function circleProperties(center: Position, radiusMeters: number) {
    return { shapeType: 'circle', circleCenter: center, circleRadiusMeters: radiusMeters };
}

export function keepHoles(outer: Position[], holes: Position[][]): Polygon | null {
    if (holes.some(ring => !validateHoleRing(ring, [outer]).valid)) return null;
    return { type: 'Polygon', coordinates: [outer, ...holes] };
}

export function translateCircle(geometry: Polygon, circle: CircleShape, dx: number, dy: number) {
    const [lng, lat] = circle.center;
    const center = [lng + dx, lat + dy];
    // One degree along a meridian is the same distance at each latitude.
    const radiusDegrees = circle.radiusMeters / calculateGeodesicDistance([0, 0], [0, 1]);
    const edge = [center[0], center[1] + radiusDegrees];
    const moved = createCirclePolygon(center, edge);
    if (!moved) return null;
    const holes = geometry.coordinates.slice(1).map(ring =>
        ring.map(([x, y, ...rest]) => [x + dx, y + dy, ...rest]));
    const next = keepHoles(moved.coordinates[0], holes);
    return next ? { geometry: next, properties: circleProperties(center, circle.radiusMeters) } : null;
}

export function resizeRectangle(map: MapLibreMap, geometry: Polygon, index: number, target: ScreenPoint): Polygon | null {
    const [outer, ...holes] = geometry.coordinates;
    const opposite = (index + 2) % 4;
    const next = (index + 1) % 4;
    const prev = (index + 3) % 4;
    const project = ([lng, lat]: Position) => map.project([lng, lat]);
    const anchor = project(outer[opposite]);
    const along = project(outer[prev]);
    const across = project(outer[next]);
    const length = Math.hypot(along.x - anchor.x, along.y - anchor.y);
    if (length === 0) return null;

    const ux = (along.x - anchor.x) / length;
    const uy = (along.y - anchor.y) / length;
    const side = Math.sign(-uy * (across.x - anchor.x) + ux * (across.y - anchor.y));
    const vx = -uy * side;
    const vy = ux * side;
    const dx = target.x - anchor.x;
    const dy = target.y - anchor.y;
    const width = dx * ux + dy * uy;
    const height = dx * vx + dy * vy;
    if (width < 1 || height < 1) return null;

    const projectCorner = (i: number, u: number, v: number): Position => {
        const { lng, lat } = map.unproject([anchor.x + u * ux + v * vx, anchor.y + u * uy + v * vy]);
        return [lng, lat, ...outer[i].slice(2)];
    };
    const corners = outer.slice(0, 4);
    corners[prev] = projectCorner(prev, width, 0);
    corners[next] = projectCorner(next, 0, height);
    corners[index] = projectCorner(index, width, height);
    return keepHoles(closeRing(corners), holes);
}
