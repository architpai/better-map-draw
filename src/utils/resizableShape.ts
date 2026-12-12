import type { Polygon, Position } from 'geojson';
import type { DrawFeature } from '../core/FeatureStore.js';
import { calculateGeodesicDistance, closeRing, createCirclePolygon, listHoles, movePolygon, validateHoleRing } from './geometry.js';
import type { CoordinateProjection, ScreenPoint } from './geometry.js';

type ShapeFeature = Pick<DrawFeature, 'geometry' | 'properties'>;

export interface CircleShape {
    kind: 'circle';
    center: Position;
    radiusMeters: number;
}

export type ResizableShape = CircleShape | { kind: 'rectangle' };

const circlesByRing = new WeakMap<Position[], CircleShape | null>();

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

export function circleShape(feature: ShapeFeature | null): CircleShape | null {
    if (feature?.geometry.type !== 'Polygon' || feature.properties.shapeType !== 'circle') return null;
    return circleFromRing(feature.geometry.coordinates[0]);
}

export function* circleCenters(feature: ShapeFeature): IterableIterator<Position> {
    const circle = circleShape(feature);
    if (circle) yield circle.center;
    for (const { coordinates } of listHoles(feature.geometry)) {
        const hole = circleFromRing(coordinates);
        if (hole) yield hole.center;
    }
}

function circleFromRing(ring: Position[] | undefined): CircleShape | null {
    if (ring?.length !== 65) return null;
    const cached = circlesByRing.get(ring);
    if (cached !== undefined) return cached;

    const center = centerOfCircle(ring);
    const radiusMeters = calculateGeodesicDistance(center, ring[0]);
    const tolerance = Math.max(0.001, radiusMeters * 0.00001);
    const circle: CircleShape | null = Number.isFinite(radiusMeters) && radiusMeters > 0 &&
        ring.every(position => Math.abs(calculateGeodesicDistance(center, position) - radiusMeters) <= tolerance)
        ? { kind: 'circle', center, radiusMeters } : null;
    circlesByRing.set(ring, circle);
    return circle;
}

export function resizableShape(feature: ShapeFeature | null): ResizableShape | null {
    if (feature?.geometry.type === 'Polygon' && feature.properties.shapeType === 'rectangle' &&
        feature.geometry.coordinates[0]?.length === 5) return { kind: 'rectangle' };
    return circleShape(feature);
}

export function circleProperties(radiusMeters: number) {
    return { shapeType: 'circle', circleRadiusMeters: radiusMeters };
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
    const holes = movePolygon(geometry.coordinates.slice(1), dx, dy);
    const next = keepHoles(moved.coordinates[0], holes);
    return next ? { geometry: next, properties: circleProperties(circle.radiusMeters) } : null;
}

export function resizeRectangle(map: CoordinateProjection, geometry: Polygon, index: number, target: ScreenPoint): Polygon | null {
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
