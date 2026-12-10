import type { MapGeoJSONFeature } from 'maplibre-gl';
import type { DrawFeature } from '../core/FeatureStore.js';
import type { DrawEngine, ScreenPoint } from '../core/types.js';

export function queryDrawFeatures(draw: DrawEngine, { x, y }: ScreenPoint, buffer = 0): MapGeoJSONFeature[] {
    const layers = draw.renderer.getLayerIds();
    if (layers.length === 0) return [];

    const region: [number, number] | [[number, number], [number, number]] = buffer > 0
        ? [[x - buffer, y - buffer], [x + buffer, y + buffer]]
        : [x, y];
    try {
        return draw.map.queryRenderedFeatures(region, { layers });
    } catch {
        // A style replacement can remove the draw layers during a query.
        return [];
    }
}

function storedFeatures(draw: DrawEngine, hits: MapGeoJSONFeature[]): DrawFeature[] {
    const features: DrawFeature[] = [];
    for (const hit of hits) {
        // The draw source sets properties.id on stored features. Display overlays can have their own GeoJSON IDs.
        const id = hit.properties?.id;
        if (typeof id !== 'string' && typeof id !== 'number') continue;
        const feature = draw.store.get(id);
        if (feature) features.push(feature);
    }
    return features;
}

export function featureHits(draw: DrawEngine, point: ScreenPoint, directHits = queryDrawFeatures(draw, point)): DrawFeature[] {
    const hits = storedFeatures(draw, directHits);
    const buffer = draw.options.selectionBuffer;
    if (hits.length > 0 || buffer === 0) return hits;
    return storedFeatures(draw, queryDrawFeatures(draw, point, buffer));
}
