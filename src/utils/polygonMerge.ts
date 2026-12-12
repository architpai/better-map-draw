import { isFeatureId } from '../core/FeatureStore.js';
import type { DrawFeature, FeatureId, FeatureStore } from '../core/FeatureStore.js';
import { readAreaPolygon, readPolygonArea, toPolygonGeometry, unionPolygonParts } from './polygonArea.js';

/** Apply a polygon union within the caller's FeatureStore edit. */
export function applyPolygonMerge(store: FeatureStore, ids: readonly FeatureId[]): { survivor: DrawFeature; removed: DrawFeature[] } {
    if (!Array.isArray(ids) || ids.length < 2 || !Array.from(ids).every(isFeatureId))
        throw new Error('Use at least two distinct string or finite number IDs.');
    const requested = new Set(ids);
    if (requested.size !== ids.length) throw new Error('Use at least two distinct string or finite number IDs.');

    const features: DrawFeature[] = store.getAll().features;
    const ordered = features.filter(({ id }) => requested.has(id));
    if (ordered.length !== requested.size) throw new Error('All merge IDs must exist.');
    const [{ id }, ...removed] = ordered;
    const parts = ordered.flatMap(feature => readPolygonArea(feature, 'Merge polygons'));
    const merged = unionPolygonParts(parts).map(readAreaPolygon);
    const geometry = toPolygonGeometry(merged);
    store.update(id, { geometry });
    const survivor = store.get(id);
    if (survivor?.geometry !== geometry) throw new Error('Could not update the surviving polygon.');
    for (const feature of removed) {
        if (!store.delete(feature.id)) throw new Error('Could not remove a merged polygon.');
    }
    return { survivor, removed };
}
