import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Map } from 'maplibre-gl';
import GPISDraw from '../src/index.js';

vi.mock('maplibre-gl');

let map;
let canvas;
let draw;
let updates;

beforeEach(() => {
    map = new Map();
    canvas = document.createElement('canvas');
    map.getCanvas = () => canvas;
    let panning = true;
    map.dragPan = {
        isEnabled: () => panning,
        disable: () => { panning = false; },
        enable: () => { panning = true; },
    };
    draw = new GPISDraw({
        sourcePrefix: 'movement',
        snapOptions: { enabled: false },
        measurementOptions: { showAngle: false, showEdgeLength: false },
    }).addTo(map);
    updates = vi.fn();
    draw.on('draw.update', updates);
});

afterEach(() => draw.remove());

function point(id) {
    return { type: 'Feature', id, properties: { note: 'pin' }, geometry: { type: 'Point', coordinates: [4, 5, 17] } };
}

function hit(feature) {
    map.queryRenderedFeatures.mockReturnValue([{
        ...feature,
        properties: { ...feature.properties, id: feature.id },
        layer: { id: 'movement-feature' },
    }]);
}

function mouse(type, x, y, lng = x, lat = y, options = {}) {
    const listener = map.on.mock.calls.find(([name]) => name === type)[1];
    listener({
        point: { x, y },
        lngLat: { lng, lat },
        preventDefault: vi.fn(),
        originalEvent: new MouseEvent(type, options),
    });
}

function visible() {
    return map.getSource('movement').setData.mock.lastCall[0].features;
}

describe('whole-feature drag', () => {
    it('shows a draft point and commits one update with its ID, properties, and altitude', () => {
        const feature = point(0);
        draw.add(feature);
        draw.select(0);
        hit(feature);

        mouse('mousedown', 40, 50, 4, 5);
        mouse('mousemove', 60, 80, 6, 8);

        expect(map.dragPan.isEnabled()).toBe(false);
        expect(draw.getAll().features).toEqual([feature]);
        expect(visible().find(item => item.id === 0).geometry.coordinates).toEqual([6, 8, 17]);
        expect(updates).not.toHaveBeenCalled();

        mouse('mouseup', 60, 80, 6, 8);
        mouse('mouseup', 60, 80, 6, 8);

        const moved = { ...feature, geometry: { type: 'Point', coordinates: [6, 8, 17] } };
        expect(draw.getAll().features).toEqual([moved]);
        expect(draw.getSelectedIds()).toEqual([0]);
        expect(updates).toHaveBeenCalledOnce();
        expect(updates).toHaveBeenCalledWith(expect.objectContaining({ action: 'move', features: [moved] }));
        expect(map.dragPan.isEnabled()).toBe(true);
    });

    it('moves every part and hole of a MultiPolygon from direct select', () => {
        const feature = {
            type: 'Feature',
            id: 'area',
            properties: { name: 'site' },
            geometry: {
                type: 'MultiPolygon',
                coordinates: [
                    [
                        [[0, 0, 10], [4, 0, 11], [4, 4, 12], [0, 4, 13], [0, 0, 10]],
                        [[1, 1, 14], [1, 2, 15], [2, 1, 16], [1, 1, 14]],
                    ],
                    [[[6, 1, 17], [7, 1, 18], [7, 2, 19], [6, 1, 17]]],
                ],
            },
        };
        const expected = [
            [
                [[2, -3, 10], [6, -3, 11], [6, 1, 12], [2, 1, 13], [2, -3, 10]],
                [[3, -2, 14], [3, -1, 15], [4, -2, 16], [3, -2, 14]],
            ],
            [[[8, -2, 17], [9, -2, 18], [9, -1, 19], [8, -2, 17]]],
        ];
        draw.add(feature);
        draw.changeMode('direct_select', { featureId: feature.id });
        hit(feature);

        mouse('mousedown', 30, 30, 3, 3);
        mouse('mousemove', 50, 0, 5, 0);

        expect(draw.getAll().features).toEqual([feature]);
        expect(visible().find(item => item.id === feature.id).geometry.coordinates).toEqual(expected);
        expect(visible().some(item => item.properties.meta === 'vertex')).toBe(false);

        mouse('mouseup', 50, 0, 5, 0);

        expect(draw.get(feature.id)).toEqual({ ...feature, geometry: { type: 'MultiPolygon', coordinates: expected } });
        expect(updates).toHaveBeenCalledOnce();
        expect(visible().some(item => item.properties.meta === 'vertex')).toBe(true);
    });

    it.each(['Escape', 'mode switch', 'mouseout'])('discards a draft after %s', cancellation => {
        const feature = point('pin');
        draw.add(feature);
        draw.select(feature.id);
        hit(feature);
        const panWasEnabled = cancellation !== 'Escape';
        if (!panWasEnabled) map.dragPan.disable();

        mouse('mousedown', 40, 50, 4, 5);
        mouse('mousemove', 70, 70, 7, 7);
        if (cancellation === 'Escape') {
            canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        } else if (cancellation === 'mode switch') {
            draw.changeMode('static');
        } else {
            mouse('mouseout', 70, 70, 7, 7);
        }
        mouse('mouseup', 70, 70, 7, 7);

        expect(updates).not.toHaveBeenCalled();
        expect(draw.getAll().features).toEqual([feature]);
        expect(visible().find(item => item.id === feature.id).geometry.coordinates).toEqual([4, 5, 17]);
        expect(map.dragPan.isEnabled()).toBe(panWasEnabled);
    });

    it('uses the grabbed coordinate as the snap anchor and excludes the moved feature', () => {
        const feature = point('pin');
        draw.add(feature);
        draw.select(feature.id);
        hit(feature);
        draw.setSnapOptions({ enabled: true });
        const target = vi.spyOn(draw, 'querySnapTarget').mockReturnValue({
            lngLat: { lng: 6, lat: 7.5 }, type: 'vertex',
        });

        mouse('mousedown', 43, 55, 4.25, 5.5);
        mouse('mousemove', 55, 70, 5.5, 7);
        mouse('mouseup', 55, 70, 5.5, 7);

        expect(target).toHaveBeenCalledWith({ x: 55, y: 70 }, draw.snapDistance, { excludeFeatureId: 'pin' });
        expect(draw.get('pin').geometry.coordinates).toEqual([5.75, 7, 17]);
    });

    it('keeps vertex dragging ahead of whole-feature dragging', () => {
        const feature = {
            type: 'Feature',
            id: 'line',
            properties: {},
            geometry: { type: 'LineString', coordinates: [[0, 0], [4, 4]] },
        };
        draw.add(feature);
        draw.changeMode('direct_select', { featureId: feature.id });
        map.queryRenderedFeatures.mockReturnValue([
            feature,
            { ...point('handle'), properties: { meta: 'vertex', parent: feature.id, coord_path: '0.0' } },
        ]);

        mouse('mousedown', 0, 0);
        mouse('mousemove', 10, 10, 1, 1);
        mouse('mouseup', 10, 10, 1, 1);

        expect(draw.get(feature.id).geometry.coordinates).toEqual([[1, 1], [4, 4]]);
        expect(updates).toHaveBeenCalledOnce();
        expect(updates).toHaveBeenCalledWith(expect.objectContaining({ action: 'change_coordinates' }));
    });
});
