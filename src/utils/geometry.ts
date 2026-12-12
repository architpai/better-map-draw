/**
 * Geometry utility functions
 */
import type { Geometry, LineString, MultiPolygon, Polygon, Position } from 'geojson';

const EARTH_RADIUS_METERS = 6371000;
const CIRCLE_SEGMENTS = 64;

export interface ScreenPoint {
    x: number;
    y: number;
}

interface ProjectionMap {
    project(position: Position): ScreenPoint;
    unproject(point: ScreenPoint): { lng: number; lat: number };
}

export interface CoordinateProjection {
    project(position: [number, number]): ScreenPoint;
    unproject(point: [number, number]): { lng: number; lat: number };
}

export interface CoordPath {
    poly?: number;
    ring: number;
    index: number;
}

export interface AngleInfo {
    value: number;
    type: 'invalid' | 'right' | 'straight' | 'acute' | 'obtuse';
    valid: boolean;
    error?: string;
}

interface PolygonAngleOptions {
    project?: (position: Position) => Position | ScreenPoint;
    projectedRing?: Array<Position | ScreenPoint>;
}

interface AngleDisplayOptions {
    distanceMultiplier?: number;
    minDistanceMultiplier?: number;
    maxDistanceMultiplier?: number;
    minDistance?: number;
    maxDistance?: number;
    minProximity?: number;
}

export type DistanceUnit = 'm' | 'km' | 'cm';

interface EdgeLengthOptions {
    unit?: DistanceUnit;
    includeTotal?: boolean;
}

export interface EdgeLengthInfo {
    index: number;
    startIndex: number;
    endIndex: number;
    startPoint: Position;
    endPoint: Position;
    length: number;
    lengthInMeters: number;
    unit: DistanceUnit;
}

export interface TotalLengthInfo {
    type: 'total';
    length: number;
    lengthInMeters: number;
    unit: DistanceUnit;
    edgeCount: number;
}

interface EdgeDisplayOptions {
    offsetDistance?: number;
    offsetAngle?: number;
    map?: ProjectionMap;
}

/**
 * Calculate the centroid of a polygon
 * @param {Array<Array<number>>} coordinates - Polygon coordinates
 * @returns {Array<number>} - [lng, lat]
 */
export function calculateCentroid(coordinates: Position[][]): Position {
    if (!coordinates || !coordinates.length) return [0, 0];

    const ring = coordinates[0] || coordinates;
    const last = ring[ring.length - 1];
    const count = ring.length > 1 && ring[0][0] === last[0] && ring[0][1] === last[1]
        ? ring.length - 1
        : ring.length;
    let sumLng = 0;
    let sumLat = 0;

    ring.slice(0, count).forEach(coord => {
        sumLng += coord[0];
        sumLat += coord[1];
    });

    return [sumLng / count, sumLat / count];
}

/**
 * Calculate distance between two points in pixels
 * @param {Object} p1 - Point {x, y}
 * @param {Object} p2 - Point {x, y}
 * @returns {number}
 */
export function pixelDistance(p1: ScreenPoint, p2: ScreenPoint): number {
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    return Math.sqrt(dx * dx + dy * dy);
}

/**
 * Calculate distance squared (faster when you don't need exact distance)
 * @param {Object} p1 - Point {x, y}
 * @param {Object} p2 - Point {x, y}
 * @returns {number}
 */
export function pixelDistanceSquared(p1: ScreenPoint, p2: ScreenPoint): number {
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    return dx * dx + dy * dy;
}

/**
 * Deep clone coordinates array
 * @param {Array} coords - Coordinates
 * @returns {Array}
 */
export function cloneCoords<T>(coords: T): T {
    if (!Array.isArray(coords)) return coords;
    return coords.map(item => Array.isArray(item) ? cloneCoords(item) : item) as T;
}

/**
 * Parse coordinate path.
 * - Polygon / LineString (2 parts): "<ring>.<vertex>" -> {ring, index}
 * - MultiPolygon (3 parts): "<poly>.<ring>.<vertex>" -> {poly, ring, index}
 *
 * The 3-part branch is purely additive: `ring`/`index` deliberately shift to the
 * LAST two parts so existing consumers that read `parsed.ring`/`parsed.index`
 * keep receiving ring+vertex unchanged — only the new `poly` field is added (it
 * stays `undefined` for the 2-part form).
 * @param {string} coordPath - Coordinate path (e.g., "0.5" or "1.0.2")
 * @returns {Object|null}
 */
export function parseCoordPath(coordPath: string): CoordPath | null {
    if (!coordPath || typeof coordPath !== 'string') return null;
    const parts = coordPath.split('.').map(p => parseInt(p, 10));
    if (!parts.length || parts.some(v => isNaN(v))) return null;
    // Valid forms: "<ring>.<i>" (Polygon/LineString) or "<poly>.<ring>.<i>" (MultiPolygon). Reject 4+
    // parts (malformed) rather than silently using the first three.
    if (parts.length > 3) return null;
    if (parts.length === 3) {
        return { poly: parts[0], ring: parts[1], index: parts[2] };
    }
    return { ring: parts[0] ?? 0, index: parts[1] ?? 0 };
}

export function translatePosition([lng, lat, ...rest]: Position, dx: number, dy: number): Position {
    return [lng + dx, lat + dy, ...rest];
}

/**
 * Move polygon coordinates by an offset
 * @param {Array<Array<number>>} coordinates - Polygon coordinates
 * @param {number} dx - Longitude offset
 * @param {number} dy - Latitude offset
 * @returns {Array<Array<number>>}
 */
export function movePolygon(coordinates: Position[][], dx: number, dy: number): Position[][] {
    if (!coordinates || !coordinates[0]) return coordinates;

    return coordinates.map(ring =>
        ring.map(coord => translatePosition(coord, dx, dy))
    );
}

/**
 * Close a polygon ring (ensure first and last points are identical)
 * @param {Array<Array<number>>} ring - Ring coordinates
 * @returns {Array<Array<number>>}
 */
export function closeRing(ring: [number, number][]): [number, number][];
export function closeRing(ring: Position[]): Position[];
export function closeRing(ring: Position[]): Position[] {
    if (!ring || ring.length < 3) return ring;

    const first = ring[0];
    const last = ring[ring.length - 1];

    // Check if already closed
    if (first[0] === last[0] && first[1] === last[1]) {
        return ring;
    }

    return [...ring, [...first]];
}

/**
 * Check if a point is inside a polygon
 * @param {Array<number>} point - [lng, lat]
 * @param {Array<Array<number>>} ring - Polygon ring
 * @returns {boolean}
 */
export function pointInPolygon(point: Position, ring: Position[]): boolean {
    const [x, y] = point;
    let inside = false;

    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const xi = ring[i][0], yi = ring[i][1];
        const xj = ring[j][0], yj = ring[j][1];

        const intersect = ((yi > y) !== (yj > y)) &&
            (x < (xj - xi) * (y - yi) / (yj - yi) + xi);

        if (intersect) inside = !inside;
    }

    return inside;
}

function pointInSegmentBounds(point: Position, start: Position, end: Position, tolerance: number): boolean {
    return point[0] >= Math.min(start[0], end[0]) - tolerance &&
        point[0] <= Math.max(start[0], end[0]) + tolerance &&
        point[1] >= Math.min(start[1], end[1]) - tolerance &&
        point[1] <= Math.max(start[1], end[1]) + tolerance;
}

function orientation(p: Position, q: Position, r: Position): number {
    return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
}

export function segmentsIntersect(
    a: Position, b: Position, c: Position, d: Position,
    { orientationTolerance = 1e-12, distanceTolerance = 0 } = {}
): boolean {
    const abC = orientation(a, b, c);
    const abD = orientation(a, b, d);
    const cdA = orientation(c, d, a);
    const cdB = orientation(c, d, b);

    if (((abC > 0 && abD < 0) || (abC < 0 && abD > 0)) &&
        ((cdA > 0 && cdB < 0) || (cdA < 0 && cdB > 0))) return true;

    const abTolerance = distanceTolerance ? distanceTolerance * Math.hypot(b[0] - a[0], b[1] - a[1]) : orientationTolerance;
    const cdTolerance = distanceTolerance ? distanceTolerance * Math.hypot(d[0] - c[0], d[1] - c[1]) : orientationTolerance;
    return (Math.abs(abC) <= abTolerance && pointInSegmentBounds(c, a, b, distanceTolerance)) ||
        (Math.abs(abD) <= abTolerance && pointInSegmentBounds(d, a, b, distanceTolerance)) ||
        (Math.abs(cdA) <= cdTolerance && pointInSegmentBounds(a, c, d, distanceTolerance)) ||
        (Math.abs(cdB) <= cdTolerance && pointInSegmentBounds(b, c, d, distanceTolerance));
}

function ringsIntersect(first: Position[], second: Position[]): boolean {
    // A fixed tolerance in square degrees can exceed the area of an entire small hole.
    const geographic = { orientationTolerance: 0 };
    for (let i = 0; i < first.length - 1; i++) {
        for (let j = 0; j < second.length - 1; j++) {
            if (segmentsIntersect(first[i], first[i + 1], second[j], second[j + 1], geographic)) return true;
        }
    }
    return false;
}

export function ringSelfIntersects(ring: Position[], orientationTolerance?: number): boolean {
    const segmentCount = ring.length - 1;
    const tolerance = { orientationTolerance };
    for (let i = 0; i < segmentCount; i++) {
        for (let j = i + 1; j < segmentCount; j++) {
            const adjacent = j === i + 1 || (i === 0 && j === segmentCount - 1);
            if (!adjacent && segmentsIntersect(ring[i], ring[i + 1], ring[j], ring[j + 1], tolerance)) return true;
        }
    }
    return false;
}

export function signedRingArea(ring: Position[]): number {
    // Subtract a local origin before multiplying so small areas survive at large longitudes.
    let twiceArea = 0;
    for (let i = 2; i < ring.length; i++) {
        twiceArea += orientation(ring[0], ring[i - 1], ring[i]);
    }
    return twiceArea / 2;
}

export function rewindRing(ring: Position[], clockwise = false): Position[] {
    const closed = closeRing(ring.map((point) => [...point]));
    const isClockwise = signedRingArea(closed) < 0;
    return isClockwise === clockwise ? closed : [...closed].reverse();
}

export interface HoleRef {
    part: number;
    ring: number;
    coordinates: Position[];
}

/** Inner rings in display order (穴 1, 穴 2, …): a Polygon is part 0, MultiPolygon parts follow in order. */
export function listHoles(geometry: Geometry): HoleRef[] {
    const parts = geometry.type === 'Polygon' ? [geometry.coordinates]
        : geometry.type === 'MultiPolygon' ? geometry.coordinates
        : [];
    return parts.flatMap((rings, part) => rings.slice(1).map((coordinates, i) => ({ part, ring: i + 1, coordinates })));
}

function ringsOverlapOrTouch(first: Position[], second: Position[]): boolean {
    return ringsIntersect(first, second) || pointInPolygon(first[0], second) || pointInPolygon(second[0], first);
}

export function holePlacementError(ring: Position[], outer: Position[], holes: Position[][]): string | null {
    if (ring.slice(0, -1).some(point => !pointInPolygon(point, outer))) return 'hole_outside_polygon';
    if (ringsIntersect(ring, outer)) return 'hole_touches_boundary';
    if (holes.some(existing => ringsOverlapOrTouch(ring, existing))) return 'hole_overlaps_hole';
    return null;
}

/** Validate a new inner ring against an existing Polygon. */
export function validateHoleRing(
    inputRing: Position[],
    polygonCoordinates: Position[][],
): { valid: false; reason: string } | { valid: true; ring: Position[] } {
    const ring = closeRing(inputRing || []);
    const outer = polygonCoordinates?.[0];
    if (!outer || ring.length < 4) return { valid: false, reason: 'hole_too_few_vertices' };
    const area = signedRingArea(ring);
    if (!Number.isFinite(area) || area === 0) return { valid: false, reason: 'hole_invalid' };
    if (ringSelfIntersects(ring, 0)) return { valid: false, reason: 'hole_self_intersects' };
    const reason = holePlacementError(ring, outer, polygonCoordinates.slice(1));
    return reason ? { valid: false, reason } : { valid: true, ring: rewindRing(ring, true) };
}

export function isSimpleClosedRing(ring: Position[], orientationTolerance?: number): boolean {
    if (!Array.isArray(ring) || ring.length < 4) return false;
    for (const position of ring) {
        if (!Array.isArray(position) || position.length < 2) return false;
        for (const value of position) if (!Number.isFinite(value)) return false;
    }

    const first = ring[0];
    const last = ring[ring.length - 1];
    if (first.length !== last.length || first.some((value, index) => value !== last[index])) return false;

    for (let index = 1; index < ring.length; index++) {
        const previous = ring[index - 1];
        const current = ring[index];
        if (previous[0] === current[0] && previous[1] === current[1]) return false;
    }
    const area = signedRingArea(ring);
    return Number.isFinite(area) && area !== 0 && !ringSelfIntersects(ring, orientationTolerance);
}

/** Check completed exterior rings in geographic coordinates, including unwrapped longitudes. */
export function isValidDrawRing(ring: Position[]): boolean {
    return ring.every(([, lat]) => Math.abs(lat) <= 90) && isSimpleClosedRing(ring, 0);
}

/** Copy polygons in order when their rings are valid and their outer rings are disjoint. */
export function combinePolygons(polygons: readonly Polygon[]): MultiPolygon | null {
    if (polygons.length < 2) return null;
    const parts: MultiPolygon['coordinates'] = [];
    for (const { coordinates } of polygons) {
        if (!Array.isArray(coordinates) || coordinates.length === 0) return null;
        const [outer, ...holes] = coordinates;
        if (!isSimpleClosedRing(outer, 0) || parts.some(([other]) => ringsOverlapOrTouch(outer, other))) return null;

        const existingHoles: Position[][] = [];
        for (const hole of holes) {
            if (!isSimpleClosedRing(hole, 0) || holePlacementError(hole, outer, existingHoles)) return null;
            existingHoles.push(hole);
        }
        parts.push(coordinates);
    }
    return { type: 'MultiPolygon', coordinates: cloneCoords(parts) };
}

/**
 * Find closest point on a line segment
 * @param {Array<number>} point - [lng, lat]
 * @param {Array<number>} segmentStart - [lng, lat]
 * @param {Array<number>} segmentEnd - [lng, lat]
 * @param {Object} map - MapLibre map instance for projection
 * @returns {Object} - {point: [lng, lat], distance: number}
 */
export function closestPointOnSegment(
    point: Position,
    segmentStart: Position,
    segmentEnd: Position,
    map: ProjectionMap,
): { point: Position; distance: number; t?: number } {
    // Project to screen coordinates for accurate pixel-based calculation
    const pt = map.project(point);
    const a = map.project(segmentStart);
    const b = map.project(segmentEnd);

    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const wx = pt.x - a.x;
    const wy = pt.y - a.y;

    const segLenSq = vx * vx + vy * vy;
    if (segLenSq === 0) {
        return { point: segmentStart, distance: pixelDistance(pt, a) };
    }

    const t = Math.max(0, Math.min(1, (wx * vx + wy * vy) / segLenSq));
    const projectedPixel = { x: a.x + t * vx, y: a.y + t * vy };
    const projectedGeo = map.unproject(projectedPixel);

    return {
        point: [projectedGeo.lng, projectedGeo.lat],
        distance: pixelDistance(pt, projectedPixel),
        t
    };
}

/**
 * Calculate the interior angle at a vertex formed by three points
 * @param {Array<number>} prevPoint - Previous point [x, y]
 * @param {Array<number>} currentPoint - Current point (vertex) [x, y]
 * @param {Array<number>} nextPoint - Next point [x, y]
 * @returns {Object} - Angle information object with value, type, and validity
 */
export function calculateInteriorAngle(prevPoint: Position, currentPoint: Position, nextPoint: Position): AngleInfo {
    // Validate input points
    if (!prevPoint || !currentPoint || !nextPoint ||
        !Array.isArray(prevPoint) || !Array.isArray(currentPoint) || !Array.isArray(nextPoint) ||
        prevPoint.length < 2 || currentPoint.length < 2 || nextPoint.length < 2) {
        return {
            value: 0,
            type: 'invalid',
            valid: false,
            error: 'Invalid input points'
        };
    }

    // Extract coordinates
    const [px, py] = prevPoint;
    const [cx, cy] = currentPoint;
    const [nx, ny] = nextPoint;

    // Create vectors from current point to previous and next points
    const v1 = { x: px - cx, y: py - cy };
    const v2 = { x: nx - cx, y: ny - cy };

    // Calculate magnitudes
    const mag1 = Math.sqrt(v1.x * v1.x + v1.y * v1.y);
    const mag2 = Math.sqrt(v2.x * v2.x + v2.y * v2.y);

    // Handle zero-length vectors (coincident points)
    if (mag1 === 0 || mag2 === 0) {
        return {
            value: 0,
            type: 'invalid',
            valid: false,
            error: 'Coincident points detected'
        };
    }

    // Calculate dot product
    const dotProduct = v1.x * v2.x + v1.y * v2.y;

    // Calculate cosine of the angle
    const cosAngle = dotProduct / (mag1 * mag2);

    // Clamp to handle floating point precision issues
    const clampedCos = Math.max(-1, Math.min(1, cosAngle));

    // Calculate angle in radians and convert to degrees
    const angleRad = Math.acos(clampedCos);
    const angleDeg = angleRad * (180 / Math.PI);

    // Determine angle type
    let angleType: AngleInfo['type'];
    if (Math.abs(angleDeg - 90) < 0.1) {
        angleType = 'right';
    } else if (Math.abs(angleDeg - 180) < 0.1) {
        angleType = 'straight';
    } else if (angleDeg < 90) {
        angleType = 'acute';
    } else {
        angleType = 'obtuse';
    }

    return {
        value: angleDeg,
        type: angleType,
        valid: true
    };
}

/**
 * Calculate all interior angles for a polygon ring
 * @param {Array<Array<number>>} ring - Polygon ring coordinates
 * @param {Object} [options] - Calculation options
 * @param {Function} [options.project] - Function that projects [lng, lat] → [x, y]
 * @param {Array<Array<number>>} [options.projectedRing] - Precomputed projected coordinates matching the ring
 * @returns {Array<Object>} - Array of angle information objects
 */
export function calculatePolygonAngles(
    ring: Position[],
    options: PolygonAngleOptions = {},
): Array<AngleInfo & { index: number; point: Position }> {
    if (!ring || !Array.isArray(ring) || ring.length < 3) {
        return [];
    }

    const { project, projectedRing } = options || {};

    const normalizeProjected = (value: Position | ScreenPoint | undefined, fallback: Position): Position => {
        if (Array.isArray(value) && value.length >= 2) {
            const [x, y] = value;
            if (typeof x === 'number' && typeof y === 'number') {
                return [x, y];
            }
        } else if (value && typeof value === 'object') {
            const projected = value as ScreenPoint;
            const x = projected.x;
            const y = projected.y;
            if (typeof x === 'number' && typeof y === 'number') {
                return [x, y];
            }
        }

        if (Array.isArray(fallback) && fallback.length >= 2) {
            return [fallback[0], fallback[1]];
        }

        return [0, 0];
    };

    const angles: Array<AngleInfo & { index: number; point: Position }> = [];
    const pointCount = ring.length;

    // Handle closed rings (where first and last points are identical)
    const isClosed = ring[0][0] === ring[pointCount - 1][0] &&
        ring[0][1] === ring[pointCount - 1][1];
    const effectiveRing = isClosed ? ring.slice(0, -1) : ring;
    const effectiveCount = effectiveRing.length;

    if (effectiveCount < 3) {
        return [];
    }

    let projectedEffectiveRing: Position[];

    if (Array.isArray(projectedRing)) {
        if (projectedRing.length === pointCount && isClosed) {
            projectedEffectiveRing = projectedRing.slice(0, -1).map((coord, idx) =>
                normalizeProjected(coord, effectiveRing[idx])
            );
        } else if (projectedRing.length === effectiveCount) {
            projectedEffectiveRing = projectedRing.map((coord, idx) =>
                normalizeProjected(coord, effectiveRing[idx])
            );
        } else {
            projectedEffectiveRing = effectiveRing.map((coord, idx) =>
                normalizeProjected(projectedRing[idx], coord)
            );
        }
    } else if (typeof project === 'function') {
        projectedEffectiveRing = effectiveRing.map(coord =>
            normalizeProjected(project(coord), coord)
        );
    } else {
        projectedEffectiveRing = effectiveRing.map(coord => normalizeProjected(coord, coord));
    }

    for (let i = 0; i < effectiveCount; i++) {
        const prevIndex = (i - 1 + effectiveCount) % effectiveCount;
        const nextIndex = (i + 1) % effectiveCount;

        const prevProjected = projectedEffectiveRing[prevIndex];
        const currentProjected = projectedEffectiveRing[i];
        const nextProjected = projectedEffectiveRing[nextIndex];

        if (!prevProjected || !currentProjected || !nextProjected) {
            continue;
        }

        const angleInfo = calculateInteriorAngle(prevProjected, currentProjected, nextProjected);
        angles.push({
            index: i,
            point: effectiveRing[i],
            ...angleInfo
        });
    }

    return angles;
}

/**
 * Calculate optimal position for displaying angle text
 * @param {Array<number>} prevPoint - Previous point [x, y]
 * @param {Array<number>} currentPoint - Current point (vertex) [x, y]
 * @param {Array<number>} nextPoint - Next point [x, y]
 * @param {number|Object} options - Offset distance or options object controlling placement
 * @param {number} [options.distanceMultiplier] - Offset distance as a multiple of the shortest edge
 * @param {number} [options.minDistanceMultiplier]
 * @param {number} [options.maxDistanceMultiplier]
 * @param {number} [options.minDistance]
 * @param {number} [options.maxDistance]
 * @param {number} [options.minProximity]
 * @returns {Array<number>} - Optimal position [x, y] for angle text
 */
export function calculateAngleDisplayPosition(
    prevPoint: Position,
    currentPoint: Position,
    nextPoint: Position,
    options: number | AngleDisplayOptions = {},
): Position {
    // Validate input points
    if (!prevPoint || !currentPoint || !nextPoint ||
        !Array.isArray(prevPoint) || !Array.isArray(currentPoint) || !Array.isArray(nextPoint) ||
        prevPoint.length < 2 || currentPoint.length < 2 || nextPoint.length < 2) {
        return currentPoint || [0, 0];
    }

    // Extract coordinates
    const [px, py] = prevPoint;
    const [cx, cy] = currentPoint;
    const [nx, ny] = nextPoint;

    // Create vectors from current point to previous and next points
    const v1 = { x: px - cx, y: py - cy };
    const v2 = { x: nx - cx, y: ny - cy };

    // Calculate magnitudes
    const mag1 = Math.sqrt(v1.x * v1.x + v1.y * v1.y);
    const mag2 = Math.sqrt(v2.x * v2.x + v2.y * v2.y);

    // Handle zero-length vectors
    if (mag1 === 0 || mag2 === 0) {
        return currentPoint;
    }

    // Normalize vectors
    const norm1 = { x: v1.x / mag1, y: v1.y / mag1 };
    const norm2 = { x: v2.x / mag2, y: v2.y / mag2 };

    const minEdgeLength = Math.min(mag1, mag2);

    // Calculate the bisector vector (average of normalized vectors)
    let bisector = {
        x: norm1.x + norm2.x,
        y: norm1.y + norm2.y
    };

    let bisectorMag = Math.sqrt(bisector.x * bisector.x + bisector.y * bisector.y);

    if (bisectorMag === 0) {
        // Points are collinear or opposite; use perpendicular to one edge
        const perp = { x: -norm1.y, y: norm1.x };
        bisector = perp;
        bisectorMag = Math.sqrt(bisector.x * bisector.x + bisector.y * bisector.y);

        if (bisectorMag === 0) {
            // Degenerate case; fall back to current point
            return currentPoint;
        }
    }

    const normBisector = {
        x: bisector.x / bisectorMag,
        y: bisector.y / bisectorMag
    };

    // Determine offset distance
    let offsetDistance;
    if (typeof options === 'number') {
        // Backward compatibility: treat numeric value as absolute offset in input units
        offsetDistance = options;
    } else {
        const {
            distanceMultiplier = 0.35,
            minDistanceMultiplier = 0.15,
            maxDistanceMultiplier = 0.45,
            minDistance,
            maxDistance
        } = options || {};

        if (minEdgeLength === 0) {
            return currentPoint;
        }

        const minMultiplier = Math.max(0, minDistanceMultiplier);
        const maxMultiplier = Math.max(minMultiplier, maxDistanceMultiplier);
        const clampedMultiplier = Math.min(Math.max(distanceMultiplier, minMultiplier), maxMultiplier);

        let derivedDistance = minEdgeLength * clampedMultiplier;

        if (typeof minDistance === 'number') {
            derivedDistance = Math.max(derivedDistance, minDistance);
        }

        if (typeof maxDistance === 'number') {
            derivedDistance = Math.min(derivedDistance, maxDistance);
        }

        offsetDistance = derivedDistance;
    }

    const position = [
        cx + normBisector.x * offsetDistance,
        cy + normBisector.y * offsetDistance
    ];

    const dx = position[0] - cx;
    const dy = position[1] - cy;

    const proximityThreshold = (typeof options === 'object' && typeof options.minProximity === 'number')
        ? options.minProximity
        : 1e-10;

    if (Math.abs(dx) + Math.abs(dy) <= proximityThreshold) {
        const fallbackVector = Math.abs(norm1.x) > Math.abs(norm1.y)
            ? { x: -norm1.y, y: norm1.x }
            : { x: -norm2.y, y: norm2.x };

        const fallbackMagnitude = Math.sqrt(fallbackVector.x * fallbackVector.x + fallbackVector.y * fallbackVector.y) || 1;
        const normalizedFallback = {
            x: fallbackVector.x / fallbackMagnitude,
            y: fallbackVector.y / fallbackMagnitude
        };

        const fallbackDistance = offsetDistance || (minEdgeLength > 0 ? minEdgeLength * 0.25 : 1);

        return [
            cx + normalizedFallback.x * fallbackDistance,
            cy + normalizedFallback.y * fallbackDistance
        ];
    }

    return position;
}

/**
 * Calculate the geodesic distance between two geographic points using the Haversine formula
 * @param {Array<number>} point1 - First point [lng, lat] in degrees
 * @param {Array<number>} point2 - Second point [lng, lat] in degrees
 * @returns {number} - Distance in meters
 */
export function calculateGeodesicDistance(point1: Position, point2: Position): number {
    if (!point1 || !point2 || !Array.isArray(point1) || !Array.isArray(point2) ||
        point1.length < 2 || point2.length < 2) {
        return 0;
    }

    const [lng1, lat1] = point1;
    const [lng2, lat2] = point2;

    // Convert degrees to radians
    const φ1 = lat1 * Math.PI / 180;
    const φ2 = lat2 * Math.PI / 180;
    const Δφ = (lat2 - lat1) * Math.PI / 180;
    const Δλ = (lng2 - lng1) * Math.PI / 180;

    // Haversine formula
    const a = Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
        Math.cos(φ1) * Math.cos(φ2) *
        Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

    return EARTH_RADIUS_METERS * c;
}

export function createCirclePolygon(center: Position, edge: Position): Polygon | null {
    const radians = Math.PI / 180;
    const centerLatitude = center[1] * radians;
    // Keep the clicked edge in the same world copy as the center.
    const edgeLongitude = edge[0] + 360 * Math.round((center[0] - edge[0]) / 360);
    const rimPoint = [edgeLongitude, edge[1]];
    const angularRadius = calculateGeodesicDistance(center, rimPoint) / EARTH_RADIUS_METERS;
    // A pole-crossing circle cannot use this single-ring representation.
    if (!Number.isFinite(angularRadius) || angularRadius <= 0 ||
        angularRadius >= Math.PI / 2 - Math.abs(centerLatitude)) {
        return null;
    }

    const edgeLatitude = edge[1] * radians;
    const longitudeDifference = (edgeLongitude - center[0]) * radians;
    const sinCenter = Math.sin(centerLatitude);
    const cosCenter = Math.cos(centerLatitude);
    const bearing = Math.atan2(
        Math.sin(longitudeDifference) * Math.cos(edgeLatitude),
        cosCenter * Math.sin(edgeLatitude) - sinCenter * Math.cos(edgeLatitude) * Math.cos(longitudeDifference)
    );
    const cosRadius = Math.cos(angularRadius);
    const sinRadius = Math.sin(angularRadius);
    const ring = [rimPoint];

    for (let segment = 1; segment < CIRCLE_SEGMENTS; segment++) {
        const direction = bearing - segment * 2 * Math.PI / CIRCLE_SEGMENTS;
        const sinLatitude = sinCenter * cosRadius + cosCenter * sinRadius * Math.cos(direction);
        const latitude = Math.asin(Math.max(-1, Math.min(1, sinLatitude)));
        const longitudeOffset = Math.atan2(
            Math.sin(direction) * sinRadius * cosCenter,
            cosRadius - sinCenter * Math.sin(latitude)
        );
        ring.push([center[0] + longitudeOffset / radians, latitude / radians]);
    }

    return { type: 'Polygon', coordinates: [closeRing(ring)] };
}

export function createCircleFromRadius(center: Position, radiusMeters: number): Polygon | null {
    const latitudeSpan = radiusMeters / EARTH_RADIUS_METERS * 180 / Math.PI;
    if (!(latitudeSpan > 0 && latitudeSpan < 90 - Math.abs(center[1]))) return null;
    return createCirclePolygon(center, [center[0], center[1] + latitudeSpan]);
}

/**
 * Convert distance between different units
 * @param {number} distance - Distance value
 * @param {string} fromUnit - Source unit ('m', 'km', 'cm')
 * @param {string} toUnit - Target unit ('m', 'km', 'cm')
 * @returns {number} - Converted distance
 */
export function convertDistanceUnits(distance: number, fromUnit: DistanceUnit, toUnit: DistanceUnit): number {
    if (typeof distance !== 'number' || isNaN(distance)) {
        return 0;
    }

    // Convert to meters first
    let distanceInMeters;
    switch (fromUnit.toLowerCase()) {
        case 'km':
            distanceInMeters = distance * 1000;
            break;
        case 'cm':
            distanceInMeters = distance / 100;
            break;
        case 'm':
        default:
            distanceInMeters = distance;
            break;
    }

    // Convert from meters to target unit
    switch (toUnit.toLowerCase()) {
        case 'km':
            return distanceInMeters / 1000;
        case 'cm':
            return distanceInMeters * 100;
        case 'm':
        default:
            return distanceInMeters;
    }
}

/**
 * Calculate edge lengths for a polygon ring
 * @param {Array<Array<number>>} ring - Polygon ring coordinates [lng, lat]
 * @param {Object} [options] - Calculation options
 * @param {string} [options.unit='m'] - Unit for distance ('m', 'km', 'cm')
 * @param {boolean} [options.includeTotal=true] - Whether to include total perimeter
 * @returns {Array<Object>} - Array of edge information objects
 */
export function calculateEdgeLengths(
    ring: Position[],
    options: EdgeLengthOptions = {},
): Array<EdgeLengthInfo | TotalLengthInfo> {
    if (!ring || !Array.isArray(ring) || ring.length < 2) {
        return [];
    }

    const { unit = 'm', includeTotal = true } = options || {};

    const edges: Array<EdgeLengthInfo | TotalLengthInfo> = [];
    let totalLength = 0;

    // Handle closed rings (where first and last points are identical)
    const isClosed = ring.length > 2 &&
        ring[0][0] === ring[ring.length - 1][0] &&
        ring[0][1] === ring[ring.length - 1][1];
    const effectiveRing = isClosed ? ring.slice(0, -1) : ring;

    for (let i = 0; i < effectiveRing.length; i++) {
        const startIndex = i;
        const endIndex = (i + 1) % effectiveRing.length;

        // Skip the last edge for open rings
        if (!isClosed && endIndex === 0) {
            break;
        }

        const startPoint = effectiveRing[startIndex];
        const endPoint = effectiveRing[endIndex];

        if (!startPoint || !endPoint) {
            continue;
        }

        const distanceInMeters = calculateGeodesicDistance(startPoint, endPoint);
        const distanceInUnit = convertDistanceUnits(distanceInMeters, 'm', unit);

        edges.push({
            index: i,
            startIndex,
            endIndex,
            startPoint,
            endPoint,
            length: distanceInUnit,
            lengthInMeters: distanceInMeters,
            unit
        });

        totalLength += distanceInMeters;
    }

    if (includeTotal && edges.length > 0) {
        const totalInUnit = convertDistanceUnits(totalLength, 'm', unit);
        edges.push({
            type: 'total',
            length: totalInUnit,
            lengthInMeters: totalLength,
            unit,
            edgeCount: edges.length
        });
    }

    return edges;
}

/**
 * Calculate optimal position for displaying edge length text
 * @param {Array<number>} startPoint - Edge start point [lng, lat]
 * @param {Array<number>} endPoint - Edge end point [lng, lat]
 * @param {Object} [options] - Position options
 * @param {number} [options.offsetDistance=0] - Offset distance from the edge midpoint. Interpreted as pixels when a map instance is supplied, otherwise degrees.
 * @param {number} [options.offsetAngle=90] - Offset angle in degrees (90 = perpendicular to edge)
 * @param {Object} [options.map] - MapLibre map instance for more accurate positioning
 * @returns {Array<number>} - Optimal position. Returns screen coordinates when a map instance is supplied, otherwise lng/lat.
 */
export function calculateEdgeDisplayPosition(
    startPoint: Position,
    endPoint: Position,
    options: EdgeDisplayOptions = {},
): Position {
    if (!startPoint || !endPoint || !Array.isArray(startPoint) || !Array.isArray(endPoint) ||
        startPoint.length < 2 || endPoint.length < 2) {
        return startPoint || [0, 0];
    }

    const { offsetDistance = 0, offsetAngle = 90, map } = options || {};

    // Calculate edge midpoint
    const midLng = (startPoint[0] + endPoint[0]) / 2;
    const midLat = (startPoint[1] + endPoint[1]) / 2;

    // Calculate edge angle
    const edgeAngle = Math.atan2(endPoint[1] - startPoint[1], endPoint[0] - startPoint[0]);

    // Calculate offset angle (perpendicular to edge by default)
    const offsetRad = edgeAngle + (offsetAngle * Math.PI) / 180;

    const hasMap = map && typeof map.project === 'function' && typeof map.unproject === 'function';

    if (hasMap) {
        // Interpret offsetDistance as pixels when a map instance is supplied.
        const midPoint = map.project([midLng, midLat]);
        const offsetInPixels = typeof offsetDistance === 'number' ? offsetDistance : 0;
        const offsetX = Math.cos(offsetRad) * offsetInPixels;
        const offsetY = Math.sin(offsetRad) * offsetInPixels;

        return [midPoint.x + offsetX, midPoint.y + offsetY];
    }

    // Fallback: apply a simple geographic offset (in degrees).
    const offsetLng = Math.cos(offsetRad) * (typeof offsetDistance === 'number' ? offsetDistance : 0);
    const offsetLat = Math.sin(offsetRad) * (typeof offsetDistance === 'number' ? offsetDistance : 0);

    return [midLng + offsetLng, midLat + offsetLat];
}

/**
 * Compute the midpoint of an edge
 * @param {Array<number>} aLngLat - First point [lng, lat]
 * @param {Array<number>} bLngLat - Second point [lng, lat]
 * @returns {Array<number>} - Midpoint [lng, lat]
 */
export function computeEdgeMidpoint(aLngLat: Position, bLngLat: Position): Position {
    if (!aLngLat || !bLngLat || !Array.isArray(aLngLat) || !Array.isArray(bLngLat)) {
        return [0, 0];
    }

    return [
        (aLngLat[0] + bLngLat[0]) / 2,
        (aLngLat[1] + bLngLat[1]) / 2
    ];
}

/**
 * Compute the screen angle of an edge in radians
 * @param {Object} map - MapLibre map instance
 * @param {Array<number>} aLngLat - First point [lng, lat]
 * @param {Array<number>} bLngLat - Second point [lng, lat]
 * @returns {number} - Angle in radians relative to screen X-axis
 */
export function computeScreenAngleOfEdge(map: ProjectionMap, aLngLat: Position, bLngLat: Position): number {
    if (!map || !map.project || !map.unproject || !aLngLat || !bLngLat) {
        return 0;
    }

    const pa = map.project(aLngLat);
    const pb = map.project(bLngLat);

    return Math.atan2(pb.y - pa.y, pb.x - pa.x);
}

/**
 * Normalize an angle to [-Math.PI, Math.PI]
 * @param {number} angle - Angle in radians
 * @returns {number} - Normalized angle
 */
export function normalizeAngleRadians(angle: number): number {
    while (angle > Math.PI) {
        angle -= 2 * Math.PI;
    }
    while (angle < -Math.PI) {
        angle += 2 * Math.PI;
    }
    return angle;
}

/**
 * Calculate the shortest rotation delta from current to target angle
 * @param {number} current - Current angle in radians
 * @param {number} target - Target angle in radians
 * @returns {number} - Delta in radians with minimum magnitude
 */
export function shortestRotationDelta(current: number, target: number): number {
    const normalizedCurrent = normalizeAngleRadians(current);
    const normalizedTarget = normalizeAngleRadians(target);

    let delta = normalizedTarget - normalizedCurrent;

    // Choose the shortest path
    if (delta > Math.PI) {
        delta -= 2 * Math.PI;
    } else if (delta < -Math.PI) {
        delta += 2 * Math.PI;
    }

    return delta;
}

/**
 * Rotate geometry around a pivot point
 * @param {Object} geometry - GeoJSON geometry (Polygon or LineString)
 * @param {Array<number>} pivotLngLat - Pivot point [lng, lat]
 * @param {number} angleRadians - Rotation angle in radians
 * @param {Object} map - MapLibre map instance
 * @returns {Object} - New rotated geometry
 */
export function rotateGeometryAroundPoint<T extends Polygon | LineString>(
    geometry: T,
    pivotLngLat: Position,
    angleRadians: number,
    map: ProjectionMap,
): T {
    if (!geometry || !pivotLngLat || !map || !map.project || !map.unproject) {
        return geometry;
    }

    const geometryType = geometry.type;
    if (geometryType !== 'Polygon' && geometryType !== 'LineString') {
        return geometry;
    }

    // Get pivot screen coordinates
    const pivotScreen = map.project(pivotLngLat);

    // Precompute trigonometric values
    const cos = Math.cos(angleRadians);
    const sin = Math.sin(angleRadians);

    let rotatedCoordinates: Position[] | Position[][];

    if (geometryType === 'LineString') {
        rotatedCoordinates = rotateCoordinates(geometry.coordinates, pivotScreen, cos, sin, map);
    } else {
        rotatedCoordinates = geometry.coordinates.map(ring => {
            const rotatedRing = rotateCoordinates(ring, pivotScreen, cos, sin, map);
            // Ensure ring closure by setting last coordinate equal to first
            if (rotatedRing.length > 0) {
                const first = rotatedRing[0];
                const last = rotatedRing[rotatedRing.length - 1];
                if (first[0] !== last[0] || first[1] !== last[1]) {
                    rotatedRing.push([...first]);
                }
            }
            return rotatedRing;
        });
    }

    return {
        type: geometryType,
        coordinates: rotatedCoordinates
    } as T;
}

/**
 * Helper function to rotate an array of coordinates
 * @param {Array<Array<number>>} coordinates - Array of [lng, lat] coordinates
 * @param {Object} pivotScreen - Pivot point in screen coordinates {x, y}
 * @param {number} cos - Cosine of rotation angle
 * @param {number} sin - Sine of rotation angle
 * @param {Object} map - MapLibre map instance
 * @returns {Array<Array<number>>} - Rotated coordinates
 */
function rotateCoordinates(
    coordinates: Position[],
    pivotScreen: ScreenPoint,
    cos: number,
    sin: number,
    map: ProjectionMap,
): Position[] {
    return coordinates.map(coord => {
        // Project to screen coordinates
        const screen = map.project(coord);

        // Translate so pivot is origin
        const dx = screen.x - pivotScreen.x;
        const dy = screen.y - pivotScreen.y;

        // Rotate
        const xr = dx * cos - dy * sin;
        const yr = dx * sin + dy * cos;

        // Translate back and unproject
        const rotatedScreen = {
            x: xr + pivotScreen.x,
            y: yr + pivotScreen.y
        };

        const rotatedGeo = map.unproject(rotatedScreen);
        return [rotatedGeo.lng, rotatedGeo.lat];
    });
}
