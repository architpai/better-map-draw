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
    draw = attachDraw();
    updates = vi.fn();
    draw.on('draw.update', updates);
});

afterEach(() => draw.remove());

function attachDraw(options = {}) {
    return new GPISDraw({
        sourcePrefix: 'movement',
        snapOptions: { enabled: false },
        measurementOptions: { showAngle: false, showEdgeLength: false },
        ...options,
    }).addTo(map);
}

function point(id) {
    return { type: 'Feature', id, properties: { note: 'pin' }, geometry: { type: 'Point', coordinates: [4, 5, 17] } };
}

function line(id) {
    return { type: 'Feature', id, properties: {}, geometry: { type: 'LineString', coordinates: [[0, 0], [4, 4]] } };
}

function rendered(feature, layer = 'movement-point-point-stroke-inactive') {
    return {
        ...feature,
        properties: { ...feature.properties, id: feature.id },
        layer: { id: layer },
    };
}

function hit(feature) {
    map.queryRenderedFeatures.mockReturnValue([rendered(feature)]);
}

function hitsAt(...hits) {
    map.queryRenderedFeatures.mockImplementation((region, { layers }) => {
        const [[left, top], [right, bottom]] = Array.isArray(region[0]) ? region : [region, region];
        return hits.filter(({ hit: result, at: [x, y] }) =>
            layers.includes(result.layer.id) && left <= x && x <= right && top <= y && y <= bottom
        ).map(({ hit: result }) => result);
    });
}

function mouse(type, x, y, lng = x, lat = y, options = {}) {
    const listener = map.on.mock.calls.findLast(([name]) => name === type)[1];
    const preventDefault = vi.fn();
    listener({
        point: { x, y },
        lngLat: { lng, lat },
        preventDefault,
        originalEvent: new MouseEvent(type, options),
    });
    return preventDefault;
}

function visible() {
    return map.getSource('movement').setData.mock.lastCall[0].features;
}

describe('selection buffer', () => {
    it('selects a point and starts a drag from a near miss with the default buffer', () => {
        const feature = point(0);
        draw.add(feature);
        hitsAt({ hit: rendered(feature), at: [45, 55] });

        mouse('click', 40, 50);
        expect(draw.getSelectedIds()).toEqual([0]);

        mouse('mousedown', 40, 50, 4, 5);
        mouse('mousemove', 42, 50, 4.2, 5);
        expect(visible().find(item => item.id === 0).geometry.coordinates).toEqual([4, 5, 17]);
        mouse('mousemove', 60, 80, 6, 8);
        mouse('mouseup', 60, 80, 6, 8);

        expect(draw.get(0).geometry.coordinates).toEqual([6, 8, 17]);
        expect(updates).toHaveBeenCalledOnce();
    });

    it('selects the feature under the pointer ahead of a nearby feature', () => {
        const nearby = point('nearby');
        const exact = point('exact');
        draw.add(nearby);
        draw.add(exact);
        hitsAt({ hit: rendered(nearby), at: [44, 50] }, { hit: rendered(exact), at: [40, 50] });

        mouse('click', 40, 50);

        expect(draw.getSelectedIds()).toEqual(['exact']);
    });

    it.each([
        { configured: 1.5, effective: 1.5 },
        { configured: 0, effective: 0 },
        { configured: -1, effective: 0 },
        { configured: Infinity, effective: 5 },
    ])('uses $effective px per side when configured with $configured', ({ configured, effective }) => {
        draw.remove();
        draw = attachDraw({ selectionBuffer: configured });
        const feature = point('pin');
        draw.add(feature);
        hitsAt({ hit: rendered(feature), at: [45, 50] });

        mouse('click', 45 - effective - 0.25, 50);
        expect(draw.getSelectedIds()).toEqual([]);
        mouse('click', 45 - effective, 50);
        expect(draw.getSelectedIds()).toEqual(['pin']);
    });

    it('moves the line body from a near miss in direct select', () => {
        const feature = line('line');
        const handle = {
            type: 'Feature',
            properties: { meta: 'vertex', parent: feature.id, coord_path: '0.0' },
            geometry: { type: 'Point', coordinates: [0, 0] },
        };
        draw.add(feature);
        draw.changeMode('direct_select', { featureId: feature.id });
        hitsAt(
            { hit: rendered(handle, 'movement-polygon-and-line-vertex-stroke-inactive'), at: [43, 50] },
            { hit: rendered(feature, 'movement-line-active'), at: [44, 50] },
        );

        mouse('mousedown', 40, 50, 2, 2);
        mouse('mousemove', 50, 60, 3, 3);
        mouse('mouseup', 50, 60, 3, 3);

        expect(draw.get(feature.id).geometry.coordinates).toEqual([[1, 1], [5, 5]]);
        expect(updates).toHaveBeenCalledOnce();
        expect(updates).toHaveBeenCalledWith(expect.objectContaining({ action: 'move' }));
    });

    it.each(['simple_select', 'direct_select'])('keeps map panning on an unselected hit in %s', mode => {
        const feature = line('line');
        const neighbor = point('neighbor');
        draw.add(feature);
        draw.add(neighbor);
        draw.changeMode(mode, { featureIds: [feature.id] });
        hitsAt(
            { hit: rendered(feature, 'movement-line-active'), at: [44, 50] },
            { hit: rendered(neighbor), at: [40, 50] },
        );

        mouse('mousedown', 40, 50, 2, 2);
        expect(map.dragPan.isEnabled()).toBe(true);
        mouse('mousemove', 50, 60, 3, 3);
        mouse('mouseup', 50, 60, 3, 3);

        expect(draw.get(feature.id)).toEqual(feature);
        expect(updates).not.toHaveBeenCalled();
    });
});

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
        const feature = line('line');
        draw.add(feature);
        draw.changeMode('direct_select', { featureId: feature.id });
        map.queryRenderedFeatures.mockReturnValue([
            rendered(feature, 'movement-line-active'),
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

describe('group selection and movement', () => {
    it('discards the entire drag when the last move would push a group member past a pole', () => {
        const anchor = point(0);
        const north = line('north');
        north.geometry.coordinates = [[1, 77], [1, 80]];
        draw.add({ type: 'FeatureCollection', features: [anchor, north] });
        draw.select([0, 'north']).clearHistory();
        hit(anchor);
        mouse('mousedown', 40, 50, 4, 5);
        mouse('mousemove', 40, 100, 4, 10);
        expect(visible().find(f => f.id === 'north').geometry.coordinates[1]).toEqual([1, 85]);
        mouse('mousemove', 40, 170, 4, 17);
        expect(visible().find(f => f.id === 'north').geometry).toEqual(north.geometry);
        mouse('mouseup', 40, 170, 4, 17);
        expect(draw.getAll().features).toEqual([anchor, north]);
        expect(draw.canUndo()).toBe(false);
        expect(map.dragPan.isEnabled()).toBe(true);
        expect(updates).not.toHaveBeenCalled();
    });

    it('toggles features with Cmd-click or Ctrl-click and moves the group as one edit', () => {
        const pin = point(0);
        const path = line('line');
        draw.add({ type: 'FeatureCollection', features: [pin, path] });
        draw.clearHistory();

        const toggle = (feature, modifier) => {
            hit(feature);
            for (const event of ['mousedown', 'mouseup', 'click']) {
                mouse(event, 40, 50, 4, 5, { [modifier]: true });
            }
        };
        toggle(pin, 'metaKey');
        toggle(path, 'ctrlKey');
        expect(draw.getSelectedIds()).toEqual([0, 'line']);
        expect(draw.getMode()).toBe('simple_select');
        toggle(pin, 'metaKey');
        expect(draw.getSelectedIds()).toEqual(['line']);
        toggle(pin, 'metaKey');

        mouse('mousedown', 40, 50, 4, 5);
        mouse('mousemove', 60, 70, 6, 7);
        expect(draw.getAll().features).toEqual([pin, path]);
        expect(visible().find(item => item.id === 0).geometry.coordinates).toEqual([6, 7, 17]);
        expect(visible().find(item => item.id === 'line').geometry.coordinates).toEqual([[2, 2], [6, 6]]);
        mouse('mouseup', 60, 70, 6, 7);

        expect(draw.get(0).geometry.coordinates).toEqual([6, 7, 17]);
        expect(draw.get('line').geometry.coordinates).toEqual([[2, 2], [6, 6]]);
        expect(updates).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            action: 'move', features: [draw.get('line'), draw.get(0)]
        }));
        expect(draw.undo()).toBe(true);
        expect(draw.getAll().features).toEqual([pin, path]);
        expect(draw.canUndo()).toBe(false);
    });

    it('box-selects drawn features once per ID, then deletes them as a group', () => {
        const pins = [point(0), point('inside'), point('outside')];
        draw.add({ type: 'FeatureCollection', features: pins });
        draw.clearHistory();
        draw.select('outside');
        const container = document.createElement('div');
        map.getCanvasContainer = () => container;
        hitsAt(
            { hit: rendered(pins[0]), at: [20, 25] },
            { hit: rendered(pins[0]), at: [20, 25] },
            { hit: rendered(pins[1]), at: [50, 50] },
            { hit: rendered(pins[2]), at: [100, 100] },
            { hit: rendered(pins[2], 'host-point-layer'), at: [50, 60] },
        );

        draw.changeMode('box_select');
        const preventDefault = mouse('mousedown', 60, 65);
        expect(preventDefault).toHaveBeenCalledOnce();
        mouse('mousemove', 20, 25);
        expect(container.children).toHaveLength(1);
        mouse('mouseup', 20, 25);
        expect(container.children).toHaveLength(0);
        expect(draw.getMode()).toBe('simple_select');
        mouse('click', 20, 25);
        expect(draw.getSelectedIds()).toEqual([0, 'inside']);
        expect(draw.canUndo()).toBe(false);

        canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete' }));
        expect(draw.getAll().features).toEqual([pins[2]]);
        expect(draw.undo()).toBe(true);
        expect(draw.getAll().features).toEqual(pins);
        expect(draw.canUndo()).toBe(false);
    });

    it.each(['simple_select', 'box_select'])('leaves Shift-drag to MapLibre in %s', mode => {
        const container = document.createElement('div');
        map.getCanvasContainer = () => container;
        const pin = point('pin');
        draw.add(pin);
        draw.select(pin.id);
        hit(pin);
        draw.changeMode(mode);
        const preventDefault = mouse('mousedown', 10, 10, 1, 1, { shiftKey: true });
        mouse('mousemove', 60, 65, 6, 6, { shiftKey: true });
        expect(preventDefault).not.toHaveBeenCalled();
        expect(container.children).toHaveLength(0);
        mouse('mouseup', 60, 65, 6, 6, { shiftKey: true });
        expect(draw.getMode()).toBe(mode);
        expect(draw.getSelectedIds()).toEqual([pin.id]);
    });

    it.each(['Escape', 'detach'])('cleans up the selection box on %s', action => {
        const container = document.createElement('div');
        map.getCanvasContainer = () => container;
        const pin = point('pin');
        draw.add(pin);
        draw.select(pin.id);
        draw.changeMode('box_select');
        mouse('mousedown', 10, 10);
        mouse('mousemove', 60, 65);
        expect(container.children).toHaveLength(1);
        if (action === 'detach') draw.remove();
        else canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        expect(container.children).toHaveLength(0);
        expect(draw.getMode()).toBe('simple_select');
        expect(draw.getSelectedIds()).toEqual([pin.id]);
    });
});

describe('two-pick selection and movement', () => {
    it('moves the group to a snapped destination without a hover and saves one edit', () => {
        const pin = point(0);
        const path = line('path');
        draw.changeMode('move_features');
        expect(draw.getMode()).toBe('simple_select');
        draw.add({ type: 'FeatureCollection', features: [pin, path] });
        draw.select([0, 'path']).clearHistory();
        draw.setSnapEnabled(true);
        const snap = vi.spyOn(draw, 'querySnapTarget').mockReturnValue({
            lngLat: { lng: 6, lat: 8 }, type: 'vertex',
        });
        const actions = vi.fn();
        draw.on('draw.actionchange', actions);
        hitsAt({ hit: rendered(pin), at: [40, 50] });
        draw.changeMode('move_features');

        mouse('click', 10, 10);
        expect(draw.getActionState().placement).toBeUndefined();
        mouse('click', 40, 50, 4.25, 5.5);
        expect(actions).toHaveBeenLastCalledWith(expect.objectContaining({ placement: 'move_destination' }));
        expect(draw.getAll().features).toEqual([pin, path]);
        expect(draw.canUndo()).toBe(false);
        expect(map.dragPan.isEnabled()).toBe(true);
        expect(snap).not.toHaveBeenCalled();

        mouse('click', 60, 80, 5.75, 7.75);
        expect(snap).toHaveBeenCalledExactlyOnceWith(
            { x: 60, y: 80 }, draw.snapDistance, { excludeFeatureIds: [0, 'path'] }
        );
        expect(draw.get(0).geometry.coordinates).toEqual([5.75, 7.5, 17]);
        expect(draw.get('path').geometry.coordinates).toEqual([[1.75, 2.5], [5.75, 6.5]]);
        expect(draw.getSelectedIds()).toEqual([0, 'path']);
        expect(draw.getMode()).toBe('simple_select');
        expect(updates).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: 'move' }));
        expect(draw.undo()).toBe(true);
        expect(draw.getAll().features).toEqual([pin, path]);
        expect(draw.canUndo()).toBe(false);
    });

    it.each(['Escape', 'Cancel', 'delete', 'mode change', 'detach'])('discards the group move on %s', action => {
        const pin = point(0);
        const path = line('path');
        draw.add({ type: 'FeatureCollection', features: [pin, path] });
        draw.select([0, 'path']).clearHistory();
        hitsAt({ hit: rendered(pin), at: [40, 50] });
        draw.changeMode('move_features');
        mouse('click', 40, 50, 4, 5);
        mouse('mousemove', 80, 80, 8, 8);
        expect(visible().find(feature => feature.id === 'path').geometry.coordinates).toEqual([[4, 3], [8, 7]]);
        expect(draw.get('path')).toEqual(path);

        if (action === 'Escape') canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        if (action === 'Cancel') expect(draw.cancel()).toBe(true);
        if (action === 'delete') draw.delete('path');
        if (action === 'mode change') draw.changeMode('static');
        if (action === 'detach') draw.remove().addTo(map);
        mouse('click', 80, 80, 8, 8);

        expect(draw.getActionState().placement).toBeUndefined();
        expect(draw.get(0)).toEqual(pin);
        expect(visible().find(feature => feature.id === 0).geometry).toEqual(pin.geometry);
        expect(updates).not.toHaveBeenCalled();
        expect(draw.canUndo()).toBe(action === 'delete');
    });

    it('reprojects the first box corner after the camera changes and only selects features', () => {
        const pins = [point('inside'), point('outside')];
        draw.add({ type: 'FeatureCollection', features: pins });
        draw.select('outside').clearHistory().changeMode('box_select');
        let cameraOffset = 0;
        map.project.mockImplementation(({ lng, lat }) => ({ x: lng + cameraOffset, y: lat }));
        hitsAt({ hit: rendered(pins[0]), at: [50, 40] }, { hit: rendered(pins[1]), at: [30, 40] });
        for (const type of ['mousedown', 'mouseup', 'click']) mouse(type, 20, 20);
        expect(draw.getActionState().placement).toBe('box_second_corner');
        expect(draw.getSelectedIds()).toEqual(['outside']);

        cameraOffset = 25;
        const prevented = mouse('mousedown', 60, 60, 35, 60);
        mouse('mouseup', 60, 60, 35, 60);
        mouse('click', 60, 60, 35, 60);
        expect(prevented).not.toHaveBeenCalled();
        expect(draw.getSelectedIds()).toEqual(['inside']);
        expect(draw.getAll().features).toEqual(pins);
        expect(draw.getMode()).toBe('simple_select');
        expect(draw.canUndo()).toBe(false);
        expect(updates).not.toHaveBeenCalled();
    });

    it('places a vertex without a hover and projects axis guides with the current camera', () => {
        const feature = {
            type: 'Feature',
            id: 0,
            properties: {},
            geometry: { type: 'Polygon', coordinates: [[[0, 0, 7], [4, 0], [4, 4], [0, 4], [0, 0, 7]]] },
        };
        const vertex = {
            type: 'Feature',
            properties: { meta: 'vertex', parent: 0, coord_path: '0.0' },
            geometry: { type: 'Point', coordinates: [0, 0] },
        };
        let cameraOffset = 0;
        map.project.mockImplementation(({ lng, lat }) => ({ x: lng * 10 + cameraOffset, y: lat * 10 }));
        map.unproject.mockImplementation(([x, y]) => {
            const lng = (x - cameraOffset) / 10;
            const lat = y / 10;
            return { lng, lat, toArray: () => [lng, lat] };
        });
        draw.add(feature);
        draw.setAxisGuidesEnabled(true);
        draw.clearHistory().changeMode('direct_select', { featureId: 0 });
        hitsAt({ hit: rendered(vertex, 'movement-polygon-and-line-vertex-stroke-inactive'), at: [0, 0] });

        mouse('mousedown', 0, 0);
        mouse('mousemove', 1, 0, 0.1, 0);
        mouse('mouseup', 0, 0);
        mouse('click', 0, 0);
        expect(draw.getActionState().placement).toBe('vertex_destination');
        expect(draw.get(0)).toEqual(feature);
        expect(draw.canUndo()).toBe(false);

        cameraOffset = 30;
        mouse('click', 71, 70, 4.1, 7);
        const { coordinates: [ring] } = draw.get(0).geometry;
        expect(ring[0]).toEqual([4, 7, 7]);
        expect(ring.at(-1)).toEqual(ring[0]);
        expect(updates).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: 'change_coordinates' }));
        expect(draw.undo()).toBe(true);
        expect(draw.get(0)).toEqual(feature);
        expect(draw.canUndo()).toBe(false);
    });

    it.each([
        { mode: 'direct_select', meta: 'vertex', step: 'vertex_destination' },
        { mode: 'resize_shape', meta: 'resize-handle', step: 'resize_destination' },
    ])('clears a picked $meta when its target is deleted', ({ mode, meta, step }) => {
        const feature = {
            type: 'Feature',
            id: 'rectangle',
            properties: { shapeType: 'rectangle' },
            geometry: { type: 'Polygon', coordinates: [[[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]]] },
        };
        draw.add(feature);
        draw.changeMode(mode, { featureId: feature.id });
        map.queryRenderedFeatures.mockReturnValue([{
            properties: { meta, parent: feature.id, coord_path: '0.0', handleIndex: 0 },
        }]);
        mouse('click', 0, 0);
        expect(draw.getActionState().placement).toBe(step);

        draw.delete(feature.id);
        expect(draw.getActionState().placement).toBeUndefined();
        draw.add(feature);
        draw.select(feature.id).clearHistory();
        map.queryRenderedFeatures.mockReturnValue([]);
        mouse('click', 20, 20);

        expect(draw.get(feature.id)).toEqual(feature);
        expect(draw.canUndo()).toBe(false);
        expect(updates).not.toHaveBeenCalled();
    });
});

describe('direct editing with exact feature IDs', () => {
    beforeEach(() => {
        map.project.mockImplementation(p => ({ x: (p.lng ?? p[0]) * 100, y: (p.lat ?? p[1]) * 100 }));
        map.unproject.mockImplementation(p => ({ lng: (p.x ?? p[0]) / 100, lat: (p.y ?? p[1]) / 100 }));
    });

    it.each([0, '', 1, '1'])('inserts a vertex on the edge of %j', id => {
        draw.add(line(id));
        draw.changeMode('direct_select', { featureId: id });
        mouse('mousemove', 100, 100, 1, 1);
        mouse('click', 100, 100, 1, 1);
        mouse('click', 100, 150, 1, 1.5);
        expect(draw.get(id).geometry.coordinates).toEqual([[0, 0], [1, 1.5], [4, 4]]);
    });

    it('aligns the edge belonging to the numeric ID even when its string equivalent is present', () => {
        const route = (id, y) => ({ ...line(id), geometry: { type: 'LineString', coordinates: [[0, y], [4, y]] } });
        draw.add({ type: 'FeatureCollection', features: [route(7, 0), route('7', 10)] });
        draw.changeMode('direct_select', { featureId: 7 });
        mouse('click', 100, 0, 1, 0, { shiftKey: true });
        draw.alignSelectedEdgeX();
        expect(map.easeTo).toHaveBeenCalledWith(expect.objectContaining({ center: [2, 0] }));
    });
});
