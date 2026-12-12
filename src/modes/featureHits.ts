import type { MapGeoJSONFeature } from 'maplibre-gl';
import type { Position } from 'geojson';
import type { DrawFeature, FeatureId } from '../core/FeatureStore.js';
import type { DrawEngine, DrawPointerEvent, ScreenPoint } from '../core/types.js';

export type ScreenPosition = [number, number];
type ScreenBox = [ScreenPosition, ScreenPosition];
type ScreenRegion = ScreenPosition | ScreenBox;

function queryDrawRegion(draw: DrawEngine, region: ScreenRegion, requireAll = false): MapGeoJSONFeature[] | null {
    try {
        const layers = draw.renderer.getLayerIds({ requireAll });
        return layers.length ? draw.map.queryRenderedFeatures(region, { layers }) : null;
    } catch {
        // A style replacement can remove the draw layers during a query.
        return null;
    }
}

export function queryDrawFeatures(draw: DrawEngine, { x, y }: ScreenPoint, buffer = 0): MapGeoJSONFeature[] {
    return queryDrawRegion(draw, buffer > 0 ? [[x - buffer, y - buffer], [x + buffer, y + buffer]] : [x, y]) ?? [];
}

export function nearestTouchHandle<Handle>(
    draw: DrawEngine,
    { point, lngLat }: DrawPointerEvent,
    getHandle: (hit: MapGeoJSONFeature) => { handle: Handle; coordinates: Position } | null
): { handle: Handle; point: ScreenPoint } | null {
    let nearest: { handle: Handle; point: ScreenPoint } | null = null;
    let nearestDistance = Infinity;
    for (const hit of queryDrawFeatures(draw, point, draw.options.touchHitBuffer)) {
        const candidate = getHandle(hit);
        if (!candidate) continue;
        const [lng, lat] = candidate.coordinates;
        const worldOffset = 360 * Math.round((lngLat.lng - lng) / 360);
        const projected = draw.map.project([lng + worldOffset, lat]);
        const distance = Math.hypot(point.x - projected.x, point.y - projected.y);
        if (distance < nearestDistance) {
            // The edit stays in the stored geometry's world copy.
            const anchor = worldOffset === 0 ? projected : draw.map.project([lng, lat]);
            nearest = { handle: candidate.handle, point: anchor };
            nearestDistance = distance;
        }
    }
    return nearest;
}

export function boxFeatureHits(draw: DrawEngine, start: ScreenPoint, end: ScreenPoint): DrawFeature[] {
    return storedFeatures(draw, queryDrawRegion(draw, [
        [Math.min(start.x, end.x), Math.min(start.y, end.y)],
        [Math.max(start.x, end.x), Math.max(start.y, end.y)]
    ]) ?? []);
}

export function queryDrawBoxIds(draw: DrawEngine, box: ScreenBox): Set<FeatureId> | null {
    const hits = queryDrawRegion(draw, box, true);
    if (!hits) return null;
    const ids = new Set<FeatureId>();
    for (const hit of hits) {
        const id = sourceFeatureId(hit);
        if (id !== undefined) ids.add(id);
    }
    return ids;
}

function sourceFeatureId(hit: MapGeoJSONFeature): FeatureId | undefined {
    // The draw source sets properties.id on stored features. Display overlays can have their own GeoJSON IDs.
    const id: unknown = hit.properties?.id;
    return typeof id === 'string' || typeof id === 'number' ? id : undefined;
}

function storedFeatures(draw: DrawEngine, hits: MapGeoJSONFeature[]): DrawFeature[] {
    const features: DrawFeature[] = [];
    for (const hit of hits) {
        const id = sourceFeatureId(hit);
        if (id === undefined) continue;
        const feature = draw.store.get(id);
        if (feature) features.push(feature);
    }
    return features;
}

export function featureHits(draw: DrawEngine, point: ScreenPoint, {
    directHits = queryDrawFeatures(draw, point),
    buffer = draw.options.selectionBuffer
}: { directHits?: MapGeoJSONFeature[]; buffer?: number } = {}): DrawFeature[] {
    const hits = storedFeatures(draw, directHits);
    if (hits.length > 0 || buffer === 0) return hits;
    return storedFeatures(draw, queryDrawFeatures(draw, point, buffer));
}
