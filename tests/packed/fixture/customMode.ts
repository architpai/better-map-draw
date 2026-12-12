import type { GeoJSONSource } from 'maplibre-gl';
import GPISDraw, { type GPISDrawOptions } from 'better-map-draw';

export type AppModes = {
    app_line: { id: string; label: string };
};

const previewId = 'app-line-preview';

export function createDraw(options: GPISDrawOptions): GPISDraw<AppModes> {
    const draw = new GPISDraw<AppModes>({
        ...options,
        modes: {
            app_line({ map, options, onCleanup }) {
                let start: [number, number] | undefined;
                onCleanup(() => {
                    if (map.getLayer(previewId)) map.removeLayer(previewId);
                    if (map.getSource(previewId)) map.removeSource(previewId);
                });
                map.addSource(previewId, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
                map.addLayer({ id: previewId, type: 'circle', source: previewId, paint: { 'circle-radius': 6 } });
                return {
                    onClick({ lngLat }) {
                        const point: [number, number] = [lngLat.lng, lngLat.lat];
                        if (!start) {
                            start = point;
                            map.getSource<GeoJSONSource>(previewId)?.setData({
                                type: 'Point', coordinates: point,
                            });
                            return;
                        }
                        draw.add({
                            type: 'Feature',
                            id: options.id,
                            properties: { label: options.label },
                            geometry: { type: 'LineString', coordinates: [start, point] },
                        });
                        draw.changeMode('simple_select');
                    },
                    onKeyDown(event) {
                        if (event.key === 'Escape') draw.changeMode('simple_select');
                    },
                };
            },
        },
    });
    return draw;
}
