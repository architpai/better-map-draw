import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Map as MapLibreMap } from '../__mocks__/maplibre-gl.js';
import GPISDraw from '../src/index.js';
import { calculateGeodesicDistance } from '../src/utils/geometry.js';

const point = coordinates => ({ type: 'Point', coordinates });
const referencePoint = (id, coordinates) => ({ type: 'Feature', id, geometry: point(coordinates), properties: {} });
const collection = (...features) => ({ type: 'FeatureCollection', features });

function makeMap() {
    const map = new MapLibreMap();
    map.project.mockImplementation(value => Array.isArray(value)
        ? { x: value[0], y: value[1] }
        : { x: value.lng, y: value.lat });
    map.unproject.mockImplementation(([lng, lat]) => ({ lng, lat }));
    return map;
}

function setup(geometry, targets = 'all') {
    const map = makeMap();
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

function pointer(map, type, [lng, lat], [x, y] = [lng, lat]) {
    const [, handler] = map.on.mock.calls.find(([event]) => event === type);
    handler({ point: { x, y }, lngLat: { lng, lat }, preventDefault() {} });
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

    it('owns constructor references across attachments and keeps them out of editing state', () => {
        const map = makeMap();
        const reference = referencePoint('app', [10, 20]);
        const referenceFeatures = collection(reference);
        editor = new GPISDraw({ sourcePrefix: 'editor', snapOptions: { enabled: true, distance: 3, referenceFeatures } });
        reference.id = 'changed';
        reference.geometry.coordinates[0] = 50;
        referenceFeatures.features.length = 0;

        editor.addTo(map);
        expect(editor.querySnapTarget([11, 20])?.lngLat).toEqual({ lng: 10, lat: 20 });
        expect(editor.querySnapTarget([11, 20], undefined, { excludeFeatureId: 'app' })).toBeNull();
        expect(editor.get('app')).toBeNull();
        expect(editor.getAll().features).toEqual([]);
        expect(editor.getSelectedIds()).toEqual([]);
        expect(editor.canUndo()).toBe(false);
        expect(rendered(map, 'editor')).toEqual([]);

        editor.remove().addTo(map);
        expect(editor.querySnapTarget([11, 20])?.lngLat).toEqual({ lng: 10, lat: 20 });
    });

    it('sets references before attachment and replaces or clears them with their snap indicator', async () => {
        const map = makeMap();
        editor = new GPISDraw({ sourcePrefix: 'editor' })
            .setSnapOptions({ distance: 3, referenceFeatures: collection(referencePoint('first', [10, 20])) })
            .addTo(map);
        expect(editor.querySnapTarget([11, 20])).toBeNull();
        editor.setSnapOptions({ enabled: true }).changeMode('draw_point');
        pointer(map, 'mousemove', [11, 20]);
        await nextFrame();
        expect(rendered(map, 'editor-snap-indicator')[0].geometry).toEqual(point([10, 20]));

        const replacement = referencePoint('second', [40, 50]);
        editor.setSnapOptions({ referenceFeatures: collection(replacement) });
        replacement.geometry.coordinates[0] = 70;
        await nextFrame();
        expect(rendered(map, 'editor-snap-indicator')).toEqual([]);
        expect(editor.querySnapTarget([11, 20])).toBeNull();
        expect(editor.querySnapTarget([41, 50])?.lngLat).toEqual({ lng: 40, lat: 50 });
        expect(editor.querySnapTarget([71, 50])).toBeNull();

        pointer(map, 'mousemove', [41, 50]);
        editor.setSnapOptions({ referenceFeatures: null });
        await nextFrame();
        expect(rendered(map, 'editor-snap-indicator')).toEqual([]);
        expect(editor.querySnapTarget([41, 50])).toBeNull();
        expect(editor.canUndo()).toBe(false);
    });

    it('owns constructor and replacement grids across attachments and clears only on null', () => {
        const map = makeMap();
        const grid = { origin: [10, 20], spacingMeters: 1_000_000 };
        editor = new GPISDraw({ snapOptions: { enabled: true, distance: 3, grid } });
        grid.origin[0] = 50;
        grid.spacingMeters = 50_000_000;
        editor.addTo(map);

        const first = editor.querySnapTarget([19, 20]);
        expect(first?.type).toBe('grid');
        expect(first.lngLat.lng).toBeCloseTo(18.983152841195215, 12);
        expect(first.lngLat.lat).toBe(20);
        editor.setSnapOptions({ distance: 5, grid: undefined });
        expect(editor.querySnapTarget([19, 20])).toEqual(first);

        const replacement = { origin: [40, 50], spacingMeters: 1_000_000 };
        editor.remove().setSnapOptions({ grid: replacement });
        replacement.origin[1] = 60;
        replacement.spacingMeters = 50_000_000;
        editor.addTo(map).setSnapOptions();
        const next = editor.querySnapTarget([49, 50]);
        expect(next?.type).toBe('grid');
        expect(next.lngLat.lng).toBeCloseTo(48.983152841195215, 12);
        expect(next.lngLat.lat).toBe(50);
        expect(editor.querySnapTarget([19, 20], 1)).toBeNull();
        expect(editor.setSnapOptions({ grid: null })).toBe(editor);
        expect(editor.querySnapTarget([49, 50])).toBeNull();
    });

    it('keeps the previous grid when given invalid spacing or origin values', () => {
        editor = new GPISDraw({ snapOptions: { enabled: true, grid: { spacingMeters: 10, origin: [0, 90] } } })
            .addTo(makeMap());
        expect(editor.querySnapTarget([0, 0])).toBeNull();
        editor.setSnapOptions({ grid: { spacingMeters: 1_000_000, origin: [10, 20] } });
        const initial = editor.querySnapTarget([10, 20]);
        expect(initial).toMatchObject({ type: 'grid', lngLat: { lng: 10, lat: 20 } });

        for (const spacingMeters of [undefined, null, 0, -10, NaN, Infinity, '20']) {
            editor.setSnapOptions({ grid: { spacingMeters } });
            expect(editor.querySnapTarget([10, 20])).toEqual(initial);
        }
        for (const origin of [null, '0,0', [0], [0, 0, 0], [10, '20'], [0, NaN], [Infinity, 0], [Number.MAX_VALUE, 0], [0, -86]]) {
            editor.setSnapOptions({ grid: { spacingMeters: 10, origin } });
            expect(editor.querySnapTarget([10, 20])).toEqual(initial);
        }
    });

    it('refreshes a stationary drawing preview when grid settings change and saves the previewed node', async () => {
        const map = makeMap();
        const position = [10.4, 20.2];
        const indicator = () => rendered(map, 'editor-snap-indicator');
        const cursor = () => rendered(map, 'editor-cursor-preview');
        editor = new GPISDraw({ sourcePrefix: 'editor', snapOptions: { enabled: true, distance: 3 } })
            .addTo(map).changeMode('draw_point');

        pointer(map, 'mousemove', position);
        await nextFrame();
        expect(indicator()).toEqual([]);
        expect(cursor()[0].geometry).toEqual(point(position));

        editor.setSnapOptions({ grid: { spacingMeters: 1_000_000, origin: [10, 20] } });
        await nextFrame();
        expect(indicator()).toMatchObject([{ properties: { label: 'G' }, geometry: point([10, 20]) }]);
        expect(cursor()).toEqual([]);

        editor.setSnapOptions({ mode: 'offset' });
        await nextFrame();
        expect(indicator()).toEqual([]);
        expect(cursor()[0].geometry).toEqual(point(position));

        editor.setSnapOptions({ mode: 'normal', grid: { spacingMeters: 1_000_000, origin: [11, 21] } });
        await nextFrame();
        expect(indicator()).toMatchObject([{ properties: { label: 'G' }, geometry: point([11, 21]) }]);

        editor.setSnapOptions({ grid: null });
        await nextFrame();
        expect(indicator()).toEqual([]);
        expect(cursor()[0].geometry).toEqual(point(position));

        const origin = [10.12345678912345, 20.12345678912345];
        editor.setSnapOptions({ grid: { spacingMeters: 1_000_000, origin } });
        await nextFrame();
        expect(indicator()).toMatchObject([{ properties: { label: 'G' }, geometry: point(origin) }]);
        pointer(map, 'click', position);
        expect(editor.getAll().features.map(({ geometry }) => geometry)).toEqual([point(origin)]);
    });

    it('updates the indicator and saves the exact vertex when nearby targets round to the same coordinates', async () => {
        const first = [0.01234511, 0.02345641];
        const second = [0.01234519, 0.02345641];
        expect(first.map(value => value.toFixed(6))).toEqual(second.map(value => value.toFixed(6)));
        const map = makeMap();
        map.project.mockImplementation(([lng, lat]) => ({ x: lng * 1e8, y: lat * 1e8 }));
        editor = new GPISDraw({
            sourcePrefix: 'editor',
            snapOptions: { enabled: true, distance: 3, referenceFeatures: collection(
                referencePoint('first', first), referencePoint('second', second)
            ) }
        }).addTo(map).changeMode('draw_point');

        const inputs = [first, second].map(([lng, lat]) => {
            const rawPosition = [lng + 1e-8, lat];
            const { x, y } = map.project(rawPosition);
            return [rawPosition, [x, y]];
        });
        for (const [index, input] of inputs.entries()) {
            pointer(map, 'mousemove', ...input);
            await nextFrame();
            expect(rendered(map, 'editor-snap-indicator')[0].geometry).toEqual(point([first, second][index]));
        }
        expect(rendered(map, 'editor-cursor-preview')).toEqual([]);
        expect(editor.getAll().features).toEqual([]);

        pointer(map, 'click', ...inputs[1]);
        expect(editor.getAll().features).toMatchObject([{ geometry: point(second) }]);
    });

    it('previews and saves the unprojected intersection after replacing the app references', async () => {
        const map = makeMap();
        map.project.mockImplementation(([lng, lat]) => ({ x: (lng - 360) * 2 + 100, y: lat * lat / 20 + 80 }));
        map.unproject.mockImplementation(([x, y]) => ({ lng: (x - 100) / 2 + 360, lat: Math.sqrt((y - 80) * 20) }));
        const line = (id, coordinates) => ({ type: 'Feature', id, properties: {}, geometry: { type: 'LineString', coordinates } });
        const references = lng => collection(line('app', [[lng, 0], [lng, 40]]));
        editor = new GPISDraw({
            sourcePrefix: 'editor', snapOptions: { enabled: true, distance: 5, referenceFeatures: references(370) },
        }).addTo(map);
        editor.add(line('stored', [[360, 10], [380, 30]]));
        editor.changeMode('draw_point');

        const screenPoint = [122, 107];
        const { lng, lat } = map.unproject(screenPoint);
        const input = [[lng, lat], screenPoint];
        expect(editor.querySnapTarget(screenPoint)?.type).toBe('edge');
        editor.setSnapOptions({ intersections: true });
        pointer(map, 'mousemove', ...input);
        await nextFrame();
        expect(rendered(map, 'editor-snap-indicator')[0]).toMatchObject({
            properties: { label: 'I' }, geometry: point([370, Math.sqrt(500)]),
        });

        editor.setSnapOptions({ intersections: false });
        await nextFrame();
        expect(rendered(map, 'editor-snap-indicator')[0].properties.label).toBe('E');
        editor.setSnapOptions({ intersections: true });
        pointer(map, 'mousemove', ...input);
        editor.setSnapOptions({ referenceFeatures: references(372) });
        await nextFrame();
        const [preview] = rendered(map, 'editor-snap-indicator');
        expect(preview).toMatchObject({ properties: { label: 'I' }, geometry: point([372, Math.sqrt(580)]) });
        pointer(map, 'click', ...input);
        expect(editor.getAll().features.find(feature => feature.geometry.type === 'Point')?.geometry).toEqual(preview.geometry);
    });

    it.each([
        { drawingCursor: 'cell', expected: 'cell' },
        { drawingCursor: false, expected: 'grab' },
    ])('uses $expected while drawing and restores the map cursor on removal', ({ drawingCursor, expected }) => {
        const map = new MapLibreMap();
        const { style } = map.getCanvas();
        style.setProperty('cursor', 'grab', 'important');
        editor = new GPISDraw({ drawingCursor }).addTo(map).changeMode('draw_point');
        expect(style.cursor).toBe(expected);

        editor.remove();
        expect(style.cursor).toBe('grab');
        expect(style.getPropertyPriority('cursor')).toBe('important');
    });

    it.each(['draw_point', 'draw_line_string', 'draw_polygon', 'draw_rectangle', 'draw_circle'])(
        'shows the first click location in %s with snapping off',
        mode => {
            const { draw, map } = setup(point([10, 10]));
            editor = draw;
            draw.setSnapOptions({ enabled: false }).changeMode(mode);

            pointer(map, 'mousemove', [12, 8]);

            expect(map.getCanvas().style.cursor).toBe('crosshair');
            expect(rendered(map, 'editor-cursor-preview')).toEqual([
                expect.objectContaining({ geometry: point([12, 8]) })
            ]);
            expect(draw.getAll().features).toEqual([]);

            map.getCanvas().dispatchEvent(new FocusEvent('blur'));
            expect(rendered(map, 'editor-cursor-preview')).toEqual([]);
            pointer(map, 'mousemove', [12, 8]);
            map.getCanvas().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
            expect(rendered(map, 'editor-cursor-preview')).toEqual([]);
            expect(map.getCanvas().style.cursor).toBe('');
        }
    );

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
            expect(rendered(map, 'editor-cursor-preview')).toEqual([]);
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
        expect(rendered(map, 'editor-cursor-preview')[0].geometry.coordinates).toEqual([10, 13]);

        pointer(map, 'click', [12, 13]);
        expect(draw.getAll().features[0].geometry).toEqual(draft.geometry);
        expect(rendered(map, 'editor-cursor-preview')).toEqual([]);
    });

    it('clears a refreshed crossing that no longer fits the rectangle corner', async () => {
        const map = makeMap();
        const line = coordinates => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } });
        const references = x => collection(line([[-15, 12], [35, 12]]), line([[x, 5], [x, 30]]));
        editor = new GPISDraw({ sourcePrefix: 'editor', snapOptions: {
            enabled: true, distance: 4, intersections: true, referenceFeatures: references(10),
        } }).addTo(map).changeMode('draw_rectangle');

        pointer(map, 'click', [0, 0]);
        pointer(map, 'click', [10, 0]);
        pointer(map, 'mousemove', [12, 13]);
        await nextFrame();
        expect(rendered(map, 'editor-snap-indicator')[0]).toMatchObject({ properties: { label: 'I' }, geometry: point([10, 12]) });

        editor.setSnapOptions({ referenceFeatures: references(12) });
        await nextFrame();
        expect(rendered(map, 'editor-snap-indicator')).toEqual([]);
        pointer(map, 'click', [12, 13]);
        expect(editor.getAll().features[0].geometry.coordinates[0][2]).toEqual([10, 13]);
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

    it('renders and snaps to the center of a circle without saving a center point', async () => {
        const { draw, map } = setup(point([50, 50]), 'vertices');
        editor = draw;
        draw.setSnapOptions({ enabled: false }).changeMode('draw_circle');
        pointer(map, 'click', [10, 10]);
        pointer(map, 'click', [20, 10]);

        const [circle] = draw.getAll().features;
        expect(draw.getAll().features).toHaveLength(1);
        expect(circle.geometry.type).toBe('Polygon');
        expect(circle.properties).not.toHaveProperty('circleCenter');
        const markers = rendered(map, 'editor').filter(feature => feature.properties.meta === 'circle-center');
        expect(markers).toHaveLength(1);
        const [lng, lat] = markers[0].geometry.coordinates;
        expect(lng).toBeCloseTo(10);
        expect(lat).toBeCloseTo(10);

        draw.setSnapOptions({ enabled: true }).changeMode('draw_point');
        const nearCenter = { x: 11, y: 10 };
        expect(draw.querySnapTarget(nearCenter, 3, { excludeFeatureId: circle.id })).toBeNull();
        pointer(map, 'mousemove', [nearCenter.x, nearCenter.y]);
        await nextFrame();
        expect(rendered(map, 'editor-snap-indicator')[0].geometry).toEqual(point([lng, lat]));

        pointer(map, 'click', [nearCenter.x, nearCenter.y]);
        expect(draw.getAll().features.map(feature => feature.geometry)).toEqual([circle.geometry, point([lng, lat])]);
    });

    it('renders the center of a circular hole and snaps to its center and outline', async () => {
        const { draw, map } = setup(point([50, 50]));
        editor = draw;
        const outer = [[0, 0], [30, 0], [30, 30], [0, 30], [0, 0]];
        const [id] = draw.add({
            type: 'Feature', properties: {},
            geometry: { type: 'Polygon', coordinates: [outer] }
        });
        draw.setSnapOptions({ enabled: false }).changeMode('draw_circle_hole', { featureId: id });
        pointer(map, 'click', [10, 10]);
        pointer(map, 'click', [15, 10]);
        const [polygon] = draw.getAll().features;
        expect(draw.getAll().features).toHaveLength(1);
        expect(polygon.geometry.coordinates[0]).toEqual(outer);
        expect(polygon.geometry.coordinates[1]).toHaveLength(65);
        expect(polygon.properties).toEqual({});

        draw.setSnapOptions({ enabled: true, targets: 'all' }).changeMode('draw_point');
        const nearCenter = [11, 10];
        pointer(map, 'mousemove', nearCenter);
        await nextFrame();
        const [center] = rendered(map, 'editor-snap-indicator');
        expect(center.geometry.coordinates[0]).toBeCloseTo(10);
        expect(center.geometry.coordinates[1]).toBeCloseTo(10);
        const markers = rendered(map, 'editor').filter(feature => feature.properties.meta === 'circle-center');
        expect(markers.map(marker => marker.geometry)).toEqual([center.geometry]);
        expect(draw.querySnapTarget(nearCenter, 3, { excludeFeatureId: id })).toBeNull();

        const [[x1, y1], [x2, y2]] = polygon.geometry.coordinates[1];
        const edge = [(x1 + x2) / 2, (y1 + y2) / 2];
        expect(draw.querySnapTarget(edge, 1)).toMatchObject({ type: 'edge', lngLat: { lng: edge[0], lat: edge[1] } });
        pointer(map, 'click', edge);
        expect(draw.getAll().features.map(feature => feature.geometry)).toEqual([polygon.geometry, point(edge)]);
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
