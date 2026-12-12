import type { ScreenPoint } from '../core/types.js';

export const SNAP_EDGE_DISTANCE_WEIGHT = 1.15;

export function snapRadius(distance: number): number {
    return Math.max(1, Math.round(distance));
}

export function closestScreenPointOnSegment(point: ScreenPoint, start: ScreenPoint, end: ScreenPoint): ScreenPoint | null {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const lengthSq = dx * dx + dy * dy;
    if (!Number.isFinite(lengthSq) || lengthSq === 0) return null;

    const fraction = Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSq));
    return { x: start.x + fraction * dx, y: start.y + fraction * dy };
}
