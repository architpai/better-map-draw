import type { Position } from 'geojson';
import type { FeatureId } from '../core/FeatureStore.js';
import type { DrawEngine, DrawPointerEvent, SnapTarget } from '../core/types.js';

export function resolveDrawingInput(draw: DrawEngine, event: DrawPointerEvent, excludeFeatureId?: FeatureId): {
    coordinates: Position;
    snap: SnapTarget | null;
} {
    const snap = draw.snapEnabled
        ? draw.querySnapTarget(event.point, draw.snapDistance, { excludeFeatureId })
        : null;
    const lngLat = snap?.lngLat ?? event.lngLat;
    return { coordinates: [lngLat.lng, lngLat.lat], snap };
}

export function showDrawingSnap(draw: DrawEngine, snap: SnapTarget | null): void {
    const plugin = draw._getPlugin('snap');
    if (snap?.lngLat) plugin?.setIndicator(snap.lngLat, snap.type);
    else plugin?.clearIndicator();
}
