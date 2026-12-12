import { isFeatureId } from '../core/FeatureStore.js';
import type { DrawFeature, FeatureId, FeatureStore } from '../core/FeatureStore.js';
import {
    hasTwoDimensionalBounds, readAreaPolygon, readPolygonArea, readPosition2D, toPolygonGeometry,
} from './polygonArea.js';
import type { Position2D } from './polygonArea.js';
import { intersection } from './polygonClipping.js';
import type { ClippingPolygon } from './polygonClipping.js';

type SplitLine = [Position2D, Position2D];
type Interval = [start: number, end: number];
type PolygonSides = { left: ClippingPolygon[]; right: ClippingPolygon[] };
type PolygonSplitResult = { left: DrawFeature; right: DrawFeature } | null;

function readSplitLine(feature: DrawFeature): SplitLine {
    const { geometry } = feature;
    if (geometry?.type !== 'LineString' || !Array.isArray(geometry.coordinates) || geometry.coordinates.length !== 2)
        throw new Error('Split polygon requires a LineString with exactly two positions.');
    if (!hasTwoDimensionalBounds(geometry.bbox)) throw new Error('Use a two-dimensional line bounding box.');
    const start = readPosition2D(geometry.coordinates[0]);
    const end = readPosition2D(geometry.coordinates[1]);
    if (start[0] === end[0] && start[1] === end[1]) throw new Error('Use distinct line endpoints.');
    return [start, end];
}

export function isPolygonSplitLine(feature: DrawFeature | null): boolean {
    if (!feature || !isFeatureId(feature.id)) return false;
    try {
        readSplitLine(feature);
        return true;
    } catch {
        return false;
    }
}

function seamIntervals(polygons: ClippingPolygon[]): Interval[] {
    const intervals: Interval[] = [];
    for (const polygon of polygons) {
        for (const ring of polygon) {
            for (let index = 1; index < ring.length; index++) {
                const [a, b] = [ring[index - 1], ring[index]];
                if (a[1] === 0 && b[1] === 0) intervals.push([Math.min(a[0], b[0]), Math.max(a[0], b[0])]);
            }
        }
    }
    return intervals.sort(([a], [b]) => a - b);
}

function spansInterior(sides: PolygonSides, start: number, end: number): boolean {
    const left = seamIntervals(sides.left);
    const right = seamIntervals(sides.right);
    const min = Math.min(start, end);
    const max = Math.max(start, end);
    const tolerance = 8 * Number.EPSILON; // Distances here are fractions of the part's width.
    let crosses = false;
    // Only the shared positive-length edges have polygon interior on both sides.
    for (let i = 0, j = 0; i < left.length && j < right.length;) {
        const from = Math.max(left[i][0], right[j][0]);
        const to = Math.min(left[i][1], right[j][1]);
        if (to > from) {
            if (from < min - tolerance || to > max + tolerance) return false;
            crosses = true;
        }
        if (left[i][1] < right[j][1]) i++;
        else j++;
    }
    return crosses;
}

function differenceRoundoff(a: number, b: number, difference: number): number {
    const roundedB = a - difference;
    return (a - (difference + roundedB)) + (roundedB - b);
}

function productRoundoff(a: number, b: number, product: number): number {
    const splitter = 2 ** 27 + 1;
    const aHigh = splitter * a - (splitter * a - a);
    const bHigh = splitter * b - (splitter * b - b);
    const aLow = a - aHigh;
    const bLow = b - bHigh;
    return aLow * bLow - (((product - aHigh * bHigh) - aLow * bHigh) - aHigh * bLow);
}

function lineOffsetAt(origin: Position2D, [start, end]: SplitLine, along: 0 | 1, across: 0 | 1): number {
    const x = origin[along];
    const y = origin[across];
    const ax = start[along] - x, ay = start[across] - y;
    const bx = end[along] - x, by = end[across] - y;
    const first = ay * bx, second = ax * by;
    const determinant = first - second;
    const width = end[along] - start[along];
    if (Math.abs(determinant) > 4 * Number.EPSILON * (Math.abs(first) + Math.abs(second))) return determinant / width;

    // Recover the low terms when the line is much longer than its offset from the part.
    const firstError = productRoundoff(ay, bx, first) +
        ay * differenceRoundoff(end[along], x, bx) + bx * differenceRoundoff(start[across], y, ay);
    const secondError = productRoundoff(ax, by, second) +
        ax * differenceRoundoff(end[across], y, by) + by * differenceRoundoff(start[along], x, ax);
    return (determinant + (firstError - secondError)) / width;
}

function splitPart(polygon: ClippingPolygon, [first, last]: SplitLine): PolygonSides | null {
    const dx = last[0] - first[0];
    const dy = last[1] - first[1];
    const along = Math.abs(dx) >= Math.abs(dy) ? 0 : 1;
    const across = along === 0 ? 1 : 0;
    const slope = along === 0 ? dy / dx : dx / dy;
    const orientation = along === 0 ? 1 : -1;
    const forward = first[along] < last[along];
    const [start, end] = forward ? [first, last] : [last, first];
    const sidesInLineOrder = (positive: ClippingPolygon[], negative: ClippingPolygon[]): PolygonSides =>
        forward ? { left: positive, right: negative } : { left: negative, right: positive };
    const origin = polygon[0][0];
    const lineOffset = slope === 0 ? start[across] - origin[across] : lineOffsetAt(origin, [start, end], along, across);

    // Shear around the dominant line axis so the common clipping edge is y = 0.
    // Normalize each part before clipping to keep small distances above the clipper's rounding threshold.
    let minX = Infinity, maxX = -Infinity, minY = 0, maxY = 0;
    const local = polygon.map(ring => ring.map(original => {
        const x = original[along];
        const offset = original[across] - origin[across];
        const onLine = (x - origin[along]) * slope;
        const difference = offset - (onLine + lineOffset);
        const error = 4 * Number.EPSILON * (Math.abs(offset) + Math.abs(onLine) + Math.abs(lineOffset));
        const y = Math.abs(difference) <= error ? 0 : difference * orientation;
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
        return { x, y, original };
    }));
    if (minY === 0) return sidesInLineOrder([polygon], []);
    if (maxY === 0) return sidesInLineOrder([], [polygon]);

    const width = maxX - minX;
    const height = Math.max(-minY, maxY);
    const normalizeX = (x: number) => (x - minX) / width;
    const key = ([x, y]: Position2D) => `${x},${y}`;
    const originals = new Map<string, Position2D>();
    const projected = local.map(ring => ring.map(({ x, y, original }): Position2D => {
        const point: Position2D = [normalizeX(x), y / height];
        originals.set(key(point), original);
        return point;
    }));
    const clip = (south: number, north: number) => intersection([projected], [[
        [[-1, south], [2, south], [2, north], [-1, north], [-1, south]],
    ]]);
    const sides = sidesInLineOrder(clip(0, 2), clip(-2, 0));
    if (!spansInterior(sides, normalizeX(start[along]), normalizeX(end[along]))) return null;

    const restore = (point: Position2D): Position2D => {
        const original = originals.get(key(point));
        if (original) return original;
        const x = minX + point[0] * width;
        const y = origin[across] + ((x - origin[along]) * slope + lineOffset + point[1] * height * orientation);
        return along === 0 ? [x, y] : [y, x];
    };
    const restoreParts = (parts: ClippingPolygon[]) => parts.map(part => readAreaPolygon(part.map(ring => ring.map(restore))));
    return { left: restoreParts(sides.left), right: restoreParts(sides.right) };
}

/** Apply a polygon split within the caller's FeatureStore edit. */
export function applyPolygonSplit(store: FeatureStore, subjectId: FeatureId, lineId: FeatureId): PolygonSplitResult {
    if (!isFeatureId(subjectId) || !isFeatureId(lineId) || subjectId === lineId)
        throw new Error('Use distinct string or finite number IDs for the subject and line.');
    const subject = store.get(subjectId);
    const line = store.get(lineId);
    if (!subject || !line) throw new Error('Both the subject and line IDs must exist.');
    const polygons = readPolygonArea(subject, 'Split polygon');
    const segment = readSplitLine(line);
    const left: ClippingPolygon[] = [];
    const right: ClippingPolygon[] = [];
    let crosses = false;
    for (const polygon of polygons) {
        const sides = splitPart(polygon, segment);
        if (!sides) return null;
        left.push(...sides.left);
        right.push(...sides.right);
        if (sides.left.length && sides.right.length) crosses = true;
    }
    if (!crosses) return null;

    const leftGeometry = toPolygonGeometry(left);
    const rightGeometry = toPolygonGeometry(right);
    store.update(subjectId, { geometry: leftGeometry });
    const updated = store.get(subjectId);
    if (updated?.geometry !== leftGeometry) throw new Error('Could not update the split subject.');
    const id = store.add({ type: 'Feature', geometry: rightGeometry, properties: structuredClone(subject.properties) });
    const created = store.get(id);
    if (created?.geometry !== rightGeometry) throw new Error('Could not add the second side.');
    return { left: updated, right: created };
}
