import type { Feature, LineString, Position } from 'geojson';
import type { DrawEngine, DrawProperties } from '../core/types.js';

export function commitLine(draw: DrawEngine, coordinates: Position[]): void {
    const feature: Feature<LineString, DrawProperties> = {
        type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates }
    };
    const ids = draw.add(feature);
    draw.events.fire('draw.create', { features: [{ ...feature, id: ids[0] }] });
    if (draw.options.singleFeatureMode) draw.changeMode('direct_select', { featureId: ids[0] });
    else draw.changeMode('simple_select', { featureIds: ids });
}
