import type { Position } from 'geojson';
import type { FeatureId } from '../core/FeatureStore.js';
import type { DrawEngine, DrawPointerEvent, SnapIndicatorOptions, SnapTarget } from '../core/types.js';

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
    draw._getPlugin('snap')?.setTargetIndicator(snap);
}

export function showDrawingPreview(draw: DrawEngine, coordinates: Position, snap: SnapTarget | null, options?: SnapIndicatorOptions): void {
    draw._getPlugin('snap')?.setTargetIndicator(snap, options);
    draw.renderer.setPointOverlay('cursor-preview', snap?.lngLat ? null : {
        type: 'Feature',
        geometry: { type: 'Point', coordinates },
        properties: {}
    });
}
