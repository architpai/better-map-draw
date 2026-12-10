import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Map as MapLibreMap } from '../__mocks__/maplibre-gl.js';
import GPISDraw from '../src/index.js';

const point = coordinates => ({ type: 'Point', coordinates });

function setup(geometry, targets = 'all') {
    const map = new MapLibreMap();
    map.project.mockImplementation(value => Array.isArray(value)
        ? { x: value[0], y: value[1] }
        : { x: value.lng, y: value.lat });
    map.unproject.mockImplementation(([lng, lat]) => ({ lng, lat }));
    map.addLayer({ id: 'reference', source: 'host' });
    map.queryRenderedFeatures.mockImplementation((_, options) => options.layers.includes('reference')
        ? [{ id: 'target', geometry, layer: { id: 'reference' }, source: 'host' }]
        : []);
    const draw = new GPISDraw({
        sourcePrefix: 'editor',
        snapOptions: { enabled: true, distance: 3, targets },
        snapQueryLayers: () => ['reference']
    }).addTo(map);
    return { draw, map };
}

function pointer(map, type, [lng, lat]) {
    const [, handler] = map.on.mock.calls.find(([event]) => event === type);
    handler({ point: { x: lng, y: lat }, lngLat: { lng, lat }, preventDefault() {} });
}

function rendered(map, id) {
    const source = map.getSource(id);
    return (source.setData.mock.calls.at(-1)?.[0] ?? source.data).features;
}

const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));

describe('Drawing with snapping', () => {
    let editor;
    beforeEach(() => { editor = null; });
    afterEach(() => editor?.remove());

    it.each(['draw_point', 'draw_line_string', 'draw_polygon', 'draw_rectangle', 'draw_hole'])(
        'shows feedback before the first click in %s and places the same point',
        async mode => {
            const { draw, map } = setup(point([10, 10]));
            editor = draw;
            const useHole = mode === 'draw_hole';
            if (useHole) {
                draw.add({
                    type: 'Feature', id: 'outer', properties: {},
                    geometry: { type: 'Polygon', coordinates: [[[0, 0], [50, 0], [50, 50], [0, 50], [0, 0]]] }
                });
            }
            draw.changeMode(mode, useHole ? { featureId: 'outer' } : undefined);
            pointer(map, 'mousemove', [11, 10]);
            await nextFrame();
            expect(rendered(map, 'editor-snap-indicator')[0].geometry.coordinates).toEqual([10, 10]);
            expect(draw.getAll().features).toHaveLength(useHole ? 1 : 0);

            pointer(map, 'click', [11, 10]);
            if (mode !== 'draw_point') pointer(map, 'click', [20, 10]);
            if (mode === 'draw_polygon' || mode === 'draw_rectangle' || useHole) pointer(map, 'click', [20, 20]);
            if (mode !== 'draw_point' && mode !== 'draw_rectangle') pointer(map, 'contextmenu', [20, 20]);

            const geometry = draw.getAll().features[0].geometry;
            const placed = geometry.type === 'Point' ? geometry.coordinates
                : geometry.type === 'LineString' ? geometry.coordinates[0]
                    : geometry.coordinates[useHole ? 1 : 0][0];
            expect(placed).toEqual([10, 10]);
        }
    );

    it('honors vertex-only snapping when placing a line near a reference edge', async () => {
        const { draw, map } = setup({ type: 'LineString', coordinates: [[0, 0], [100, 0]] }, 'vertices');
        editor = draw;
        draw.changeMode('draw_line_string');
        pointer(map, 'mousemove', [50, 1]);
        await nextFrame();
        expect(rendered(map, 'editor-snap-indicator')).toEqual([]);

        pointer(map, 'click', [50, 1]);
        pointer(map, 'click', [60, 1]);
        pointer(map, 'contextmenu', [60, 1]);
        expect(draw.getAll().features[0].geometry.coordinates).toEqual([[50, 1], [60, 1]]);
    });

    it('uses the same perpendicular third corner in the rectangle preview and commit', async () => {
        const { draw, map } = setup(point([12, 12]));
        editor = draw;
        draw.changeMode('draw_rectangle');
        pointer(map, 'click', [0, 0]);
        pointer(map, 'click', [10, 0]);
        pointer(map, 'mousemove', [12, 13]);
        await nextFrame();

        expect(rendered(map, 'editor-snap-indicator')).toEqual([]);
        const draft = rendered(map, 'editor').find(feature => feature.geometry.type === 'Polygon');
        expect(draft.geometry.coordinates[0][2]).toEqual([10, 13]);

        pointer(map, 'click', [12, 13]);
        expect(draw.getAll().features[0].geometry).toEqual(draft.geometry);
    });
});
