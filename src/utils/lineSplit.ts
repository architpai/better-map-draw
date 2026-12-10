import type { Map } from 'maplibre-gl';
import { closestPointOnSegment, pixelDistance } from './geometry.js';

export type LineCoordinate = [number, number];
export interface LineCut {
  // Position in the original coordinate sequence, independent of click order.
  position: number;
  point: LineCoordinate;
}

export function findLineCut(map: Pick<Map, 'project' | 'unproject'>, coords: LineCoordinate[], point: LineCoordinate, tolerance: number, snapToVertices = true): LineCut | null {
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
      best = { position: i + t, point: t === 0 ? coords[i] : t === 1 ? coords[i + 1] : hit.point as LineCoordinate, distance: hit.distance };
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
  const pieces: LineCoordinate[][] = [];
  let piece = [coords[0]];
  let nextVertex = 1;
  for (const cut of ordered) {
    if (cut.position === 0) continue;
    while (nextVertex < cut.position) piece.push(coords[nextVertex++]);
    piece.push(cut.point);
    pieces.push(piece);
    piece = [cut.point];
    if (nextVertex === cut.position) nextVertex++;
  }
  piece.push(...coords.slice(nextVertex));
  pieces.push(piece);
  // A closed road has no endpoint: join across its coordinate seam, which is not a cut.
  if (closed && ordered.length && ordered[0].position !== 0) {
    const tail = pieces.pop()!;
    pieces[0] = [...tail, ...pieces[0].slice(1)];
  }
  return pieces;
}
