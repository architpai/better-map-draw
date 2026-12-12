import type { Feature, LineString, Point, Polygon, Position } from 'geojson';
import type { FeatureId } from './core/FeatureStore.js';
import { createCircleFromRadius, isValidDrawRing, rewindRing, validateHoleRing } from './utils/geometry.js';

export { createEditSession } from './editSession.js';
export type { EditCommand, EditResult, EditSession, VertexAddress } from './editSession.js';
export type { GeometryTransform } from './utils/geometryTransform.js';

export type LngLat = [longitude: number, latitude: number];
export type DrawShape =
    | { kind: 'pin'; at: LngLat }
    | { kind: 'line'; points: LngLat[] }
    | { kind: 'polygon'; points: LngLat[]; holes?: LngLat[][] }
    | { kind: 'rectangle'; bounds: [west: number, south: number, east: number, north: number] }
    | { kind: 'circle'; center: LngLat; radiusMeters: number };

function coordinate([lng, lat]: LngLat): LngLat {
    if (!Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lat) > 90)
        throw new Error('Use finite longitude and latitude in degrees, with latitude between -90 and 90.');
    return [lng, lat];
}

function path(points: LngLat[], startLongitude?: number): Position[] {
    const result: Position[] = [];
    let previous = startLongitude;
    for (const p of points) {
        const [lng, lat] = coordinate(p);
        const x = previous === undefined ? lng : lng + 360 * Math.round((previous - lng) / 360);
        if (previous !== x || result[result.length - 1]?.[1] !== lat) result.push([x, lat]);
        previous = x;
    }
    return result;
}

/** Construct a completed, ID-addressable Better Map Draw feature without attaching a map. */
export function drawFeature(id: FeatureId, shape: DrawShape, properties: Record<string, unknown> = {}):
    Feature<Point | LineString | Polygon, Record<string, unknown>> & { id: FeatureId } {
    let geometry: Point | LineString | Polygon;
    const metadata: Record<string, unknown> = { ...properties, shapeType: shape.kind };
    switch (shape.kind) {
        case 'pin':
            geometry = { type: 'Point', coordinates: coordinate(shape.at) };
            break;
        case 'line': {
            const line = path(shape.points);
            if (line.length < 2) throw new Error('A line needs two distinct positions.');
            geometry = { type: 'LineString', coordinates: line };
            break;
        }
        case 'polygon': {
            const outer = rewindRing(path(shape.points));
            if (!isValidDrawRing(outer))
                throw new Error('Draw a polygon with at least three distinct vertices and a simple outer ring.');
            const rings = [outer];
            for (const hole of shape.holes ?? []) {
                const checked = validateHoleRing(path(hole, outer[0][0]), rings);
                if (!checked.valid) throw new Error('Invalid polygon hole: ' + checked.reason);
                rings.push(checked.ring);
            }
            geometry = { type: 'Polygon', coordinates: rings };
            break;
        }
        case 'rectangle': {
            const [w, s, e, n] = shape.bounds;
            coordinate([w, s]);
            coordinate([e, n]);
            if (!(e > w && e - w <= 360 && n > s))
                throw new Error('Use west, south, east, north with positive width and height. Unwrap east across the date line.');
            geometry = { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] };
            break;
        }
        case 'circle': {
            const circle = createCircleFromRadius(coordinate(shape.center), shape.radiusMeters);
            if (!circle) throw new Error('Use a positive circle radius in metres whose edge does not reach a pole.');
            geometry = circle;
            metadata.circleRadiusMeters = shape.radiusMeters;
            break;
        }
    }
    return { type: 'Feature', id, geometry, properties: metadata };
}
