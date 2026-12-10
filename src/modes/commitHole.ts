import type { Position } from 'geojson';
import type { FeatureId } from '../core/FeatureStore.js';
import type { DrawEngine } from '../core/types.js';
import { validateHoleRing } from '../utils/geometry.js';

export function commitHole(draw: DrawEngine, featureId: FeatureId | undefined, ring: Position[]): boolean {
    const feature = featureId === undefined ? null : draw.store.get(featureId);
    if (!feature || feature.geometry.type !== 'Polygon') {
        draw.events.fire('draw.error', { code: 'hole_target_missing' });
        return false;
    }

    const result = validateHoleRing(ring, feature.geometry.coordinates);
    if (!result.valid) {
        draw.events.fire('draw.error', { code: result.reason });
        return false;
    }

    draw.store.update(feature.id, {
        geometry: { ...feature.geometry, coordinates: [...feature.geometry.coordinates, result.ring] }
    });
    draw.events.fire('draw.update', { features: [draw.get(feature.id)], action: 'add_hole' });
    return true;
}
