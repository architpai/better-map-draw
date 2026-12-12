import type { LineString, Position } from 'geojson';
import { cloneCoords, closestPointOnSegment, pixelDistance } from './geometry.js';
import type { CoordinateProjection } from './geometry.js';

export type LineCoordinate = [number, number];
export interface LineCut {
  // Position in the original coordinate sequence, independent of click order.
  position: number;
  point: LineCoordinate;
}

export function findLineCut(map: CoordinateProjection, coords: LineCoordinate[], point: LineCoordinate, tolerance: number, snapToVertices = true): LineCut | null {
  if (coords.length < 2) return null;
  const closed = coords[0][0] === coords[coords.length - 1][0] && coords[0][1] === coords[coords.length - 1][1];
  if (snapToVertices) {
    const cursor = map.project(point);
    let vertex: LineCut | null = null;
    let distance = tolerance;
    for (let i = closed ? 0 : 1; i < coords.length - 1; i++) {
      const candidateDistance = pixelDistance(cursor, map.project(coords[i]));
      if (candidateDistance <= distance) {
        vertex = { position: i, point: coords[i] };
        distance = candidateDistance;
      }
    }
    if (vertex) return vertex;
  }
  let best: (LineCut & { distance: number }) | null = null;
  for (let i = 0; i < coords.length - 1; i++) {
    const hit = closestPointOnSegment(point, coords[i], coords[i + 1], {
      project: p => map.project([p[0], p[1]]),
      unproject: p => map.unproject([p.x, p.y]),
    });
    if (hit.t === undefined) continue;
    if (!best || hit.distance < best.distance) {
      const t = hit.t < 1e-9 ? 0 : hit.t > 1 - 1e-9 ? 1 : hit.t;
      best = { position: i + t, point: t === 0 ? coords[i] : t === 1 ? coords[i + 1] : [hit.point[0], hit.point[1]], distance: hit.distance };
    }
  }
  if (!best || best.distance > tolerance) return null;
  if (closed) return { position: best.position === coords.length - 1 ? 0 : best.position, point: best.point };
  if (best.position === 0 || best.position === coords.length - 1) return null;
  // Avoid nearly zero-length endpoint pieces on open roads.
  if (pixelDistance(map.project(best.point), map.project(coords[0])) < 1 ||
      pixelDistance(map.project(best.point), map.project(coords[coords.length - 1])) < 1) return null;
  return { position: best.position, point: best.point };
}

export function splitLineAtCuts(coords: LineCoordinate[], cuts: LineCut[]): LineCoordinate[][] {
  if (coords.length < 2) return [];
  const closed = coords[0][0] === coords[coords.length - 1][0] && coords[0][1] === coords[coords.length - 1][1];
  const ordered = [...cuts].sort((a, b) => a.position - b.position)
    .filter((cut, i, all) => (closed ? cut.position >= 0 : cut.position > 0) && cut.position < coords.length - 1 && (i === 0 || cut.position !== all[i - 1].position));
  const pieces = partitionLine(coords, ordered.filter(cut => cut.position !== 0).map(({ position, point }) => ({
    point,
    end: Math.ceil(position),
    next: Math.floor(position) + 1,
  })));
  // A closed road has no endpoint: join across its coordinate seam, which is not a cut.
  if (closed && ordered.length && ordered[0].position !== 0) {
    const tail = pieces[pieces.length - 1];
    pieces.pop();
    pieces[0] = [...tail, ...pieces[0].slice(1)];
  }
  return pieces;
}

function partitionLine<P extends Position>(
  coords: P[],
  cuts: { point: P; end: number; next: number }[],
): P[][] {
  const pieces: P[][] = [];
  let piece: P[] = [];
  let start = 0;
  for (const { point, end, next } of cuts) {
    pieces.push([...piece, ...coords.slice(start, end), point]);
    piece = [point];
    start = next;
  }
  pieces.push([...piece, ...coords.slice(start)]);
  return pieces;
}

export interface SegmentCut {
  /** Zero-based index of the segment's first vertex. */
  segmentIndex: number;
  fraction: number;
  /** Geographic position from a caller's projection, when available. */
  point?: Position;
}

/**
 * Cut after the segment's start vertex, preserving every original vertex and the line's direction.
 * Without a resolved point, interpolate the ordinates shared by both segment endpoints.
 * Fractions 0 and 1 still produce two pieces. A closed LineString keeps its original endpoints.
 */
export function splitLineAtSegment(
  line: LineString,
  { segmentIndex, fraction, point }: SegmentCut,
): [LineString, LineString] | null {
  const coords = line.coordinates;
  if (!Number.isInteger(segmentIndex) || segmentIndex < 0 || segmentIndex >= coords.length - 1 ||
      !(fraction >= 0 && fraction <= 1)) return null;

  const next = segmentIndex + 1;
  let cut = point;
  if (!cut) {
    const start = coords[segmentIndex];
    const end = coords[next];
    if (fraction === 0) cut = start;
    else if (fraction === 1) cut = end;
    else cut = start.slice(0, end.length).map((value, index) => value + (end[index] - value) * fraction);
  }
  const [first, second] = partitionLine(cloneCoords(coords), [{ point: [...cut], end: next, next }]);
  return [{ type: 'LineString', coordinates: first }, { type: 'LineString', coordinates: second }];
}
