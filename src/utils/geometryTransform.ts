import type { Geometry, Position } from 'geojson';
import type { DrawFeature } from '../core/FeatureStore.js';
import { MAX_MERCATOR_LATITUDE, RADIANS_PER_DEGREE, projectMercatorLatitude, unprojectMercatorLatitude } from './webMercator.js';

export interface GeometryTransform {
    /** Longitude and latitude in degrees, using the same world copy as the stored coordinates. */
    readonly pivot: readonly [longitude: number, latitude: number];
    /** Clockwise degrees in Web Mercator. */
    readonly rotationDegrees: number;
    /** Positive multiplier of projected distances from the pivot. */
    readonly scale: number;
}

function validatePosition(position: readonly number[]): void {
    if (!Array.isArray(position) || position.length < 2)
        throw new Error('Expected a position with longitude and latitude.');
    for (const ordinate of position) {
        if (!Number.isFinite(ordinate)) throw new Error('Use finite position ordinates.');
    }
    if (Math.abs(position[1]) > MAX_MERCATOR_LATITUDE)
        throw new Error('Use latitudes within the Web Mercator limit (±85.051129°).');
}

function mapChanged<T>(items: T[], transform: (item: T) => T): T[] {
    if (!Array.isArray(items)) throw new Error('Expected GeoJSON geometry arrays.');
    const result = Array.from(items, transform);
    return result.some((item, index) => item !== items[index]) ? result : items;
}

function mapGeometry(input: Geometry, position: (value: Position) => Position): Geometry {
    if (!input) throw new Error('Expected a GeoJSON geometry.');
    const { bbox, ...geometry } = input;
    if (geometry.type === 'GeometryCollection') {
        const geometries = mapChanged(geometry.geometries, member => mapGeometry(member, position));
        return geometries === geometry.geometries ? input : { ...geometry, geometries };
    }

    const path = (coordinates: Position[]) => mapChanged(coordinates, position);
    const polygon = (coordinates: Position[][]) => mapChanged(coordinates, path);
    let result: typeof geometry;
    switch (geometry.type) {
        case 'Point': result = { ...geometry, coordinates: position(geometry.coordinates) }; break;
        case 'MultiPoint':
        case 'LineString': result = { ...geometry, coordinates: path(geometry.coordinates) }; break;
        case 'MultiLineString':
        case 'Polygon': result = { ...geometry, coordinates: polygon(geometry.coordinates) }; break;
        case 'MultiPolygon': result = { ...geometry, coordinates: mapChanged(geometry.coordinates, polygon) }; break;
        default: {
            const unsupported: { type: string } = geometry satisfies never;
            throw new Error(`Unsupported GeoJSON geometry type: ${unsupported.type}.`);
        }
    }
    return result.coordinates === geometry.coordinates ? input : result;
}

/** Prepare one projected transform for one or more features. An unchanged geometry keeps its original reference. */
export function createGeometryTransform(transform: GeometryTransform):
    (feature: Pick<DrawFeature, 'geometry' | 'properties'>) => Geometry {
    if (!transform || !Array.isArray(transform.pivot) || transform.pivot.length !== 2)
        throw new Error('Use a [longitude, latitude] pivot.');
    const { pivot, rotationDegrees, scale } = transform;
    validatePosition(pivot);
    if (!Number.isFinite(rotationDegrees)) throw new Error('Use a finite rotation in degrees.');
    if (!Number.isFinite(scale) || scale <= 0) throw new Error('Use a finite, positive scale.');

    const [pivotLongitude, pivotLatitude] = pivot;
    const pivotX = pivotLongitude * RADIANS_PER_DEGREE;
    const pivotY = projectMercatorLatitude(pivotLatitude);
    const angle = rotationDegrees % 360;
    const radians = angle * RADIANS_PER_DEGREE;
    const cos = Math.abs(angle % 180) === 90 ? 0 : Math.cos(radians);
    const sin = angle % 180 === 0 ? 0 : Math.sin(radians);
    const identity = angle === 0 && scale === 1;

    const transformPosition = (position: Position): Position => {
        validatePosition(position);
        const [longitude, latitude] = position;
        if (identity || (longitude === pivotLongitude && latitude === pivotLatitude)) return position;

        const x = longitude * RADIANS_PER_DEGREE;
        const y = projectMercatorLatitude(latitude);
        const east = x - pivotX;
        const north = y - pivotY;
        // In east/north coordinates, a positive angle takes east towards south.
        const nextX = pivotX + scale * (east * cos + north * sin);
        const nextY = pivotY + scale * (north * cos - east * sin);
        const lng = nextX === x ? longitude : nextX / RADIANS_PER_DEGREE;
        if (!Number.isFinite(lng)) throw new Error('The transform would produce a non-finite longitude.');
        if (!Number.isFinite(nextY) || Math.abs(nextY) > Math.PI)
            throw new Error('The transform would exceed the Web Mercator latitude limit (±85.051129°).');

        const lat = nextY === y ? latitude : unprojectMercatorLatitude(nextY);
        return lng === longitude && lat === latitude ? position : [lng, lat, ...position.slice(2)];
    };

    return ({ geometry, properties }) => {
        if (properties.shapeType === 'circle' || properties.shapeType === 'rectangle')
            throw new Error('Numeric transforms require features without circle or rectangle tags.');
        return mapGeometry(geometry, transformPosition);
    };
}
