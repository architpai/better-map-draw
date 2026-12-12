import type { BBox, Geometry, LineString, MultiPolygon, Polygon, Position } from 'geojson';
import type { DrawFeature, FeatureUpdates } from '../core/FeatureStore.js';
import { cloneCoords, listHoles, movePolygon, translatePosition, validateHoleRing } from './geometry.js';
import type { CoordPath } from './geometry.js';
import { circleShape, translateCircle } from './resizableShape.js';

type TranslationInput = Pick<DrawFeature, 'geometry' | 'properties'>;
type Translation = FeatureUpdates & { geometry: Geometry };
type Offset = { lng: number; lat: number };
type VertexGeometry = LineString | Polygon | MultiPolygon;
type LineEndpoint = 'start' | 'end';

function translateBox(box: BBox, { lng, lat }: Offset): BBox {
    return box.length === 4
        ? [box[0] + lng, box[1] + lat, box[2] + lng, box[3] + lat]
        : [box[0] + lng, box[1] + lat, box[2], box[3] + lng, box[4] + lat, box[5]];
}

function translateGeometry(geometry: Geometry, offset: Offset): Geometry {
    const { lng, lat } = offset;
    const position = (coordinates: Position) => translatePosition(coordinates, lng, lat);
    const polygon = (rings: Position[][]) => movePolygon(rings, lng, lat);
    const bbox = geometry.bbox ? { bbox: translateBox(geometry.bbox, offset) } : {};

    switch (geometry.type) {
        case 'Point': return { ...geometry, coordinates: position(geometry.coordinates), ...bbox };
        case 'MultiPoint':
        case 'LineString': return { ...geometry, coordinates: geometry.coordinates.map(position), ...bbox };
        case 'MultiLineString':
        case 'Polygon': return { ...geometry, coordinates: polygon(geometry.coordinates), ...bbox };
        case 'MultiPolygon': return { ...geometry, coordinates: geometry.coordinates.map(polygon), ...bbox };
        case 'GeometryCollection': return {
            ...geometry, geometries: geometry.geometries.map(member => translateGeometry(member, offset)), ...bbox
        };
    }
}

function validPosition(position: Position): boolean {
    return Math.abs(position[1]) <= 90 && position.every(Number.isFinite);
}

function validTranslation(geometry: Geometry): boolean {
    const { bbox } = geometry;
    if (bbox && (!bbox.every(Number.isFinite) || Math.abs(bbox[1]) > 90 || Math.abs(bbox[bbox.length / 2 + 1]) > 90))
        return false;
    switch (geometry.type) {
        case 'Point': return validPosition(geometry.coordinates);
        case 'MultiPoint':
        case 'LineString': return geometry.coordinates.every(validPosition);
        case 'MultiLineString':
        case 'Polygon': return geometry.coordinates.every(line => line.every(validPosition));
        case 'MultiPolygon': return geometry.coordinates.every(part => part.every(ring => ring.every(validPosition)));
        case 'GeometryCollection': return geometry.geometries.every(validTranslation);
    }
}

/** A null draft rejects the whole move, including the other members of a selection. */
export function translateFeature(feature: TranslationInput, offset: Offset): Translation | null {
    const { geometry } = feature;
    if (offset.lng === 0 && offset.lat === 0) return { geometry };
    const circle = circleShape(feature);
    const moved = geometry.type === 'Polygon' && circle
        ? translateCircle(geometry, circle, offset.lng, offset.lat)
        : { geometry: translateGeometry(geometry, offset) };
    return moved && validTranslation(moved.geometry) ? moved : null;
}

function vertexRing(geometry: Geometry, { poly, ring }: CoordPath): Position[] | undefined {
    switch (geometry.type) {
        case 'LineString': return geometry.coordinates;
        case 'Polygon': return geometry.coordinates[ring];
        case 'MultiPolygon': return poly === undefined ? undefined : geometry.coordinates[poly]?.[ring];
    }
}

export function vertexPosition(geometry: Geometry, path: CoordPath): Position | undefined {
    const position = vertexRing(geometry, path)?.[path.index];
    return Array.isArray(position) ? position : undefined;
}

function cloneVertexGeometry(geometry: Geometry): VertexGeometry | null {
    switch (geometry.type) {
        case 'LineString': return { type: geometry.type, coordinates: cloneCoords(geometry.coordinates) };
        case 'Polygon': return { type: geometry.type, coordinates: cloneCoords(geometry.coordinates) };
        case 'MultiPolygon': return { type: geometry.type, coordinates: cloneCoords(geometry.coordinates) };
        default: return null;
    }
}

function editVertexRing(
    geometry: Geometry,
    path: CoordPath,
    edit: (ring: Position[], index: number, closed: boolean) => boolean,
): VertexGeometry | null {
    const updated = cloneVertexGeometry(geometry);
    if (!updated) return null;
    const ring = vertexRing(updated, path);
    if (!Array.isArray(ring) || !edit(ring, path.index, updated.type !== 'LineString')) return null;
    return updated;
}

/** Replace a vertex's longitude and latitude, preserving its remaining ordinates. */
export function setVertex(geometry: Geometry, path: CoordPath, [lng, lat]: [number, number]): VertexGeometry | null {
    return editVertexRing(geometry, path, (ring, index, closed) => {
        if (!Array.isArray(ring[index])) return false;
        const position = [lng, lat, ...ring[index].slice(2)];
        ring[index] = position;
        const last = ring.length - 1;
        if (closed && index === 0) ring[last] = [...position];
        if (closed && index === last) ring[0] = [...position];
        return true;
    });
}

function isClosedRing(ring: Position[]): boolean {
    const first = ring[0];
    const last = ring[ring.length - 1];
    return ring.length > 1 && first[0] === last[0] && first[1] === last[1];
}

export function matchingVertexPaths(geometry: Geometry, [lng, lat]: Position): CoordPath[] {
    const paths: CoordPath[] = [];
    const collect = (coordinates: Position[], ring: number, poly?: number) => {
        const limit = geometry.type !== 'LineString' && isClosedRing(coordinates)
            ? coordinates.length - 1 : coordinates.length;
        for (let index = 0; index < limit; index++) {
            const position = coordinates[index];
            if (position[0] === lng && position[1] === lat) paths.push({ poly, ring, index });
        }
    };

    switch (geometry.type) {
        case 'LineString': collect(geometry.coordinates, 0); break;
        case 'Polygon': geometry.coordinates.forEach((ring, i) => collect(ring, i)); break;
        case 'MultiPolygon':
            geometry.coordinates.forEach((polygon, poly) => polygon.forEach((ring, i) => collect(ring, i, poly)));
            break;
    }
    return paths;
}

/** Move the matched vertices, including the closing copy of a ring's first vertex. */
export function setSharedVertices(geometry: Geometry, paths: CoordPath[], [lng, lat]: [number, number]): VertexGeometry | null {
    const updated = cloneVertexGeometry(geometry);
    if (!updated) return null;

    for (const path of paths) {
        const ring = vertexRing(updated, path);
        const position = ring?.[path.index];
        if (!ring || !Array.isArray(position)) return null;

        if (path.index === 0 && updated.type !== 'LineString' && isClosedRing(ring)) {
            const last = ring.length - 1;
            ring[last] = [lng, lat, ...ring[last].slice(2)];
        }
        ring[path.index] = [lng, lat, ...position.slice(2)];
    }
    return updated;
}

/** Insert a position after the addressed vertex. The position supplies all its ordinates. */
export function insertVertex(geometry: Geometry, after: CoordPath, position: Position): VertexGeometry | null {
    return editVertexRing(geometry, after, (ring, index, closed) => {
        ring.splice(index + 1, 0, [...position]);
        if (closed) ring[ring.length - 1] = [...ring[0]];
        return true;
    });
}

/** Delete a vertex while keeping at least two line vertices or three ring vertices plus closure. */
export function deleteVertex(geometry: Geometry, path: CoordPath): VertexGeometry | null {
    return editVertexRing(geometry, path, (ring, index, closed) => {
        if (!ring[index] || ring.length <= (closed ? 4 : 2)) return false;
        ring.splice(index, 1);
        if (closed) ring[ring.length - 1] = [...ring[0]];
        return true;
    });
}

/** Added vertices are ordered outward from the chosen endpoint and exclude that endpoint. */
export function extendLine(line: LineString, endpoint: LineEndpoint, added: readonly Position[]): LineString {
    const coordinates = endpoint === 'start'
        ? [...added].reverse().concat(line.coordinates)
        : [...line.coordinates, ...added];
    return { type: 'LineString', coordinates };
}

export function addPolygonHole(
    geometry: Polygon,
    ring: Position[],
): { valid: true; geometry: Polygon } | { valid: false; reason: string } {
    const result = validateHoleRing(ring, geometry.coordinates);
    if (!result.valid) return result;
    return { valid: true, geometry: { ...geometry, coordinates: [...geometry.coordinates, result.ring] } };
}

/** The index is the zero-based position in listHoles(), across all parts. */
export function removeHole(geometry: Geometry, index: number): Polygon | MultiPolygon | null {
    const hole = listHoles(geometry)[index];
    if (!hole) return null;
    const withoutRing = (rings: Position[][]) => rings.filter((_, ring) => ring !== hole.ring);
    if (geometry.type === 'Polygon') {
        return { ...geometry, coordinates: withoutRing(geometry.coordinates) };
    }
    if (geometry.type === 'MultiPolygon') {
        const coordinates = geometry.coordinates.map((rings, part) => part === hole.part ? withoutRing(rings) : rings);
        return { ...geometry, coordinates };
    }
    return null;
}
