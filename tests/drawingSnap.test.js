import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Map as MapLibreMap } from '../__mocks__/maplibre-gl.js';
import GPISDraw from '../src/index.js';
import { calculateGeodesicDistance } from '../src/utils/geometry.js';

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

    it.each(['start', 'end'])('continues the %s of a line as a single snapped edit', endpoint => {
        const { draw, map } = setup(point([20, 11]), 'vertices');
        editor = draw;
        const original = {
            type: 'Feature', id: 0, properties: { name: 'path' },
            geometry: { type: 'LineString', coordinates: [[10, 0, 7], [30, 0, 8]] }
        };
        draw.add(original);
        draw.clearHistory();
        const updates = [];
        draw.on('draw.update', event => updates.push(event.action));

        if (endpoint === 'start') {
            draw.changeMode('extend_line', { featureId: 0, endpoint });
        } else {
            draw.changeMode('extend_line', { featureId: 0 });
            const queryReference = map.queryRenderedFeatures.getMockImplementation();
            map.queryRenderedFeatures.mockImplementation((region, options) => options.layers.includes('reference')
                ? queryReference(region, options)
                : [{ properties: { meta: 'line-endpoint', endpoint: 'end' } }]);
            pointer(map, 'click', [30, 0]);
        }
        pointer(map, 'mousemove', [21, 11]);
        pointer(map, 'click', [21, 11]);
        expect(draw.get(0)).toEqual(original);
        expect(draw.canUndo()).toBe(false);
        pointer(map, 'contextmenu', [21, 11]);

        const added = [20, 11];
        expect(draw.getAll().features).toEqual([{
            ...original,
            geometry: {
                type: 'LineString',
                coordinates: endpoint === 'start'
                    ? [added, ...original.geometry.coordinates]
                    : [...original.geometry.coordinates, added]
            }
        }]);
        expect(updates).toEqual(['change_coordinates']);
        expect(draw.undo()).toBe(true);
        expect(draw.get(0)).toEqual(original);
        expect(draw.canUndo()).toBe(false);
    });

    it('leaves a line intact when the user cancels an extension', () => {
        const { draw, map } = setup(point([0, 0]));
        editor = draw;
        const geometry = { type: 'LineString', coordinates: [[10, 0], [30, 0]] };
        const [id] = draw.add({ type: 'Feature', geometry, properties: {} });
        draw.clearHistory();
        draw.changeMode('extend_line', { featureId: id, endpoint: 'end' });
        pointer(map, 'click', [40, 0]);
        map.getCanvas().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        expect(draw.get(id).geometry).toEqual(geometry);
        expect(draw.canUndo()).toBe(false);
    });

    it('previews both snapped circle clicks and commits one polygon at the previewed radius', async () => {
        const center = [10, 10];
        const edge = [20, 10];
        const { draw, map } = setup({ type: 'LineString', coordinates: [center, edge] }, 'vertices');
        editor = draw;
        const created = [];
        draw.on('draw.create', ({ features }) => created.push(...features));
        draw.changeMode('draw_circle');

        pointer(map, 'mousemove', [11, 10]);
        await nextFrame();
        expect(rendered(map, 'editor-snap-indicator')[0].geometry.coordinates).toEqual(center);
        pointer(map, 'click', [11, 10]);
        expect(rendered(map, 'editor').find(feature => feature.geometry.type === 'Point').geometry.coordinates)
            .toEqual(center);

        pointer(map, 'mousemove', [21, 10]);
        await nextFrame();
        expect(rendered(map, 'editor-snap-indicator')[0].geometry.coordinates).toEqual(edge);
        const draft = rendered(map, 'editor').find(feature => feature.geometry.type === 'Polygon');
        expect(draw.getAll().features).toHaveLength(0);

        const [ring] = draft.geometry.coordinates;
        const expectedRadius = calculateGeodesicDistance(center, edge);
        expect(ring).toHaveLength(65);
        expect(ring[0]).toEqual(edge);
        expect(ring.at(-1)).toEqual(edge);
        for (const coordinate of ring) {
            expect(calculateGeodesicDistance(center, coordinate)).toBeCloseTo(expectedRadius);
        }

        pointer(map, 'click', [21, 10]);
        const [circle] = draw.getAll().features;
        expect(circle.geometry).toEqual(draft.geometry);
        expect(circle.properties.shapeType).toBe('circle');
        expect(created).toEqual([circle]);
        expect(draw.getSelectedIds()).toEqual([circle.id]);
        expect(draw.getMode()).toBe('simple_select');
    });

    it('draws a narrow ring across the antimeridian at high latitude', () => {
        const { draw, map } = setup(point([0, 0]));
        editor = draw;
        draw.setSnapOptions({ enabled: false }).changeMode('draw_circle');
        const center = [179.99, 80];
        const edge = [-179.98, 80];
        pointer(map, 'click', center);
        pointer(map, 'click', edge);

        const [circle] = draw.getAll().features;
        const [ring] = circle.geometry.coordinates;
        const longitudes = ring.map(([lng]) => lng);
        expect(Math.max(...longitudes) - Math.min(...longitudes)).toBeLessThan(0.1);
        for (const coordinate of ring) {
            expect(calculateGeodesicDistance(center, coordinate))
                .toBeCloseTo(calculateGeodesicDistance(center, edge));
        }
    });

    it.each([
        { name: 'zero', center: [0, 0], invalidEdge: [0, 0], previewEdge: [1, 0] },
        { name: 'pole-crossing', center: [0, 80], invalidEdge: [0, 60], previewEdge: [1, 80] }
    ])('rejects a $name radius and discards the circle preview on Escape', ({ center, invalidEdge, previewEdge }) => {
        const { draw, map } = setup(point([0, 0]));
        editor = draw;
        draw.setSnapOptions({ enabled: false }).changeMode('draw_circle');
        pointer(map, 'click', center);
        pointer(map, 'click', invalidEdge);
        expect(draw.getMode()).toBe('draw_circle');
        expect(draw.getAll().features).toHaveLength(0);

        pointer(map, 'mousemove', previewEdge);
        expect(rendered(map, 'editor').some(feature => feature.geometry.type === 'Polygon')).toBe(true);
        map.getCanvas().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        expect(draw.getMode()).toBe('simple_select');
        expect(draw.getAll().features).toHaveLength(0);
        expect(rendered(map, 'editor')).toEqual([]);
    });
});
