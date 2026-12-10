import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Map as MapLibreMap } from 'maplibre-gl';
import GPISDraw from '../src/index.js';
import { calculateGeodesicDistance, createCirclePolygon } from '../src/utils/geometry.js';

vi.mock('maplibre-gl');

let map;
let draw;

function mouse(type, [lng, lat]) {
    const [, listener] = map.on.mock.calls.findLast(([name]) => name === type);
    listener({ point: { x: lng * 1000, y: lat * 1000 }, lngLat: { lng, lat }, preventDefault() {} });
}

function handle(index) {
    map.queryRenderedFeatures.mockReturnValue([{ properties: { meta: 'resize-handle', handleIndex: index } }]);
}

beforeEach(() => {
    map = new MapLibreMap();
    map.dragPan = { isEnabled: () => true, enable: vi.fn(), disable: vi.fn() };
    map.project.mockImplementation(([lng, lat]) => ({ x: lng * 1000, y: lat * 1000 }));
    map.unproject.mockImplementation(([x, y]) => ({ lng: x / 1000, lat: y / 1000 }));
    draw = new GPISDraw({ measurementOptions: { showAngle: false, showEdgeLength: false } }).addTo(map);
});

afterEach(() => draw.remove());

describe('shape resizing', () => {
    it('resizes an older circle after reload and saves one edit with its radius', () => {
        const center = [1, 45];
        const edge = [1.01, 45];
        const geometry = createCirclePolygon(center, edge);
        const [id] = draw.add({ type: 'Feature', id: 0, geometry, properties: { shapeType: 'circle', name: 'buffer' } });
        draw.clearHistory();
        const preview = vi.fn();
        const updates = vi.fn();
        draw.on('draw.resizepreview', preview);
        draw.on('draw.update', updates);
        expect(draw.canResize(id)).toBe(true);
        draw.changeMode('resize_shape', { featureId: id });
        handle(0);

        const grown = [1.02, 45];
        mouse('mousedown', edge);
        mouse('mousemove', grown);
        expect(draw.get(id).geometry).toEqual(geometry);
        expect(draw.canUndo()).toBe(false);
        const radiusMeters = calculateGeodesicDistance(center, grown);
        expect(preview.mock.lastCall[0].radiusMeters).toBeCloseTo(radiusMeters);
        mouse('mouseup', grown);

        const result = draw.get(id);
        expect(result.properties.circleCenter[0]).toBeCloseTo(center[0]);
        expect(result.properties.circleCenter[1]).toBeCloseTo(center[1]);
        expect(result.properties.circleRadiusMeters).toBeCloseTo(radiusMeters);
        expect(result.properties.name).toBe('buffer');
        expect(updates).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: 'resize', features: [result] }));
        expect(draw.undo()).toBe(true);
        expect(draw.get(id).geometry).toEqual(geometry);
    });

    it('keeps the opposite corner fixed and right angles on a resized rectangle', () => {
        const ring = [[0, 0], [1, 1], [0, 2], [-1, 1], [0, 0]];
        const [id] = draw.add({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties: { shapeType: 'rectangle' } });
        draw.changeMode('resize_shape', { featureId: id });
        handle(0);
        mouse('mousedown', ring[0]);
        mouse('mousemove', [0, -2]);
        mouse('mouseup', [0, -2]);

        const [a, b, c, d, closed] = draw.get(id).geometry.coordinates[0];
        expect(c).toEqual(ring[2]);
        expect(a).toEqual(closed);
        expect(a[1]).toBeCloseTo(-2);
        const dot = (b[0] - a[0]) * (d[0] - a[0]) + (b[1] - a[1]) * (d[1] - a[1]);
        expect(dot).toBeCloseTo(0);
    });

    it('cancels resizing without saving a draft or an undo step', () => {
        const geometry = createCirclePolygon([0, 0], [1, 0]);
        const [id] = draw.add({ type: 'Feature', geometry, properties: { shapeType: 'circle' } });
        draw.clearHistory();
        draw.changeMode('resize_shape', { featureId: id });
        handle(0);
        mouse('mousedown', [1, 0]);
        mouse('mousemove', [2, 0]);
        map.getCanvas().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        mouse('mouseup', [2, 0]);

        expect(draw.get(id).geometry).toEqual(geometry);
        expect(draw.canUndo()).toBe(false);
        expect(map.dragPan.enable).toHaveBeenCalledOnce();
    });
});
