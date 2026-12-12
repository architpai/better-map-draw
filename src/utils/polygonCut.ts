import { isFeatureId } from '../core/FeatureStore.js';
import type { DrawFeature, FeatureId, FeatureStore } from '../core/FeatureStore.js';
import { readAreaPolygon, readPolygonArea, toPolygonGeometry } from './polygonArea.js';
import { difference, intersection } from './polygonClipping.js';

type PolygonCutResult =
    | { kind: 'unchanged' }
    | { kind: 'updated' | 'removed'; feature: DrawFeature };

/** Apply a polygon cut within the caller's FeatureStore edit. */
export function applyPolygonCut(store: FeatureStore, subjectId: FeatureId, cutterId: FeatureId): PolygonCutResult {
    if (!isFeatureId(subjectId) || !isFeatureId(cutterId) || subjectId === cutterId)
        throw new Error('Use distinct string or finite number IDs for the subject and cutter.');
    const subject = store.get(subjectId);
    const cutter = store.get(cutterId);
    if (!subject || !cutter) throw new Error('Both the subject and cutter IDs must exist.');
    const subjectPolygons = readPolygonArea(subject, 'Cut polygon');
    const cutterPolygons = readPolygonArea(cutter, 'Cut polygon');

    // Intersection reports only polygonal area. Difference alone could reorder or
    // simplify the subject's coordinates even when the features only touch.
    if (!intersection(subjectPolygons, cutterPolygons).length) return { kind: 'unchanged' };
    const remaining = difference(subjectPolygons, cutterPolygons).map(readAreaPolygon);
    if (!remaining.length) {
        if (!store.delete(subjectId)) throw new Error('Could not remove the cut subject.');
        return { kind: 'removed', feature: subject };
    }

    store.update(subjectId, { geometry: toPolygonGeometry(remaining) });
    return { kind: 'updated', feature: subject };
}
