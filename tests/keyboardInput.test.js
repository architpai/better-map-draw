import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('maplibre-gl');

import { Map } from 'maplibre-gl';
import GPISDraw from '../src/index.js';
import { createCirclePolygon } from '../src/utils/geometry.js';

const point = (id, coordinates) => ({
    type: 'Feature', id, properties: {}, geometry: { type: 'Point', coordinates }
});

const attached = [];

function editor(options = {}) {
    const map = new Map();
    const canvas = map.getCanvas();
    const container = document.createElement('div');
    map.getContainer.mockReturnValue(container);
    canvas.tabIndex = 0;
    Object.defineProperties(canvas, { clientWidth: { value: 800 }, clientHeight: { value: 600 } });
    container.append(canvas);
    document.body.append(container);
    canvas.focus();
    map.project.mockImplementation(position => {
        const [lng, lat] = Array.isArray(position) ? position : [position.lng, position.lat];
        return { x: 400 + lat * 100, y: 300 + lng * 50 };
    });
    map.unproject.mockImplementation(point => {
        const [x, y] = Array.isArray(point) ? point : [point.x, point.y];
        return { lng: (y - 300) / 50, lat: (x - 400) / 100 };
    });
    const draw = new GPISDraw({ sourcePrefix: 'keyboard', snapOptions: { enabled: true }, ...options }).addTo(map);
    const updates = vi.fn();
    draw.on('draw.update', updates);
    attached.push(draw);
    return { draw, map, canvas, container, updates };
}

function key(target, key, options = {}, type = 'keydown') {
    const event = new KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...options });
    target.dispatchEvent(event);
    return event.defaultPrevented;
}

afterEach(() => {
    for (const draw of attached.splice(0)) draw.remove();
    document.body.replaceChildren();
});

describe('canvas keyboard input', () => {
    it('nudges a group in screen direction with one event and one history entry per press', () => {
        const { draw, canvas, container, updates } = editor();
        const cameraKeys = vi.fn();
        container.addEventListener('keydown', cameraKeys);
        draw.add(point('a', [0, 0, 7]));
        draw.add(point('b', [2, 1]));
        draw.select(['a', 'b']).clearHistory();
        const snap = vi.spyOn(draw._getPlugin('snap'), 'findSnapTarget');

        expect(key(canvas, 'ArrowRight')).toBe(true);
        expect(key(canvas, 'ArrowRight', { repeat: true })).toBe(true);
        expect(draw.get('a').geometry.coordinates).toEqual([0, 0.01, 7]);
        expect(draw.get('b').geometry.coordinates).toEqual([2, 1.01]);
        expect(updates).toHaveBeenCalledTimes(1);
        expect(updates).toHaveBeenCalledWith(expect.objectContaining({ action: 'move', features: [draw.get('a'), draw.get('b')] }));
        expect(cameraKeys).not.toHaveBeenCalled();

        expect(key(canvas, 'ArrowUp', { shiftKey: true })).toBe(true);
        expect(draw.get('a').geometry.coordinates).toEqual([-0.2, 0.01, 7]);
        expect(updates).toHaveBeenCalledTimes(2);
        expect(snap).not.toHaveBeenCalled();
        expect(draw.undo()).toBe(true);
        expect(draw.get('a').geometry.coordinates).toEqual([0, 0.01, 7]);
        expect(draw.undo()).toBe(true);
        expect(draw.get('a').geometry.coordinates).toEqual([0, 0, 7]);
        expect(draw.canUndo()).toBe(false);

        expect(key(canvas, 'Escape')).toBe(true);
        expect(draw.getSelectedIds()).toEqual([]);
        expect(key(canvas, 'ArrowRight', { repeat: true })).toBe(true);
        key(canvas, 'ArrowRight', {}, 'keyup');
        expect(key(canvas, 'ArrowRight')).toBe(false);
        expect(key(canvas, 'ArrowRight', { repeat: true })).toBe(false);
        expect(cameraKeys).toHaveBeenCalledTimes(2);
    });

    it('nudges shared vertices once per press in screen pixels without snapping', () => {
        const { draw, map, canvas, updates } = editor({ sharedVertexEditing: true, guideOptions: { enabled: true } });
        const line = { type: 'LineString', coordinates: [[0, 0, 5], [2, 1]] };
        const polygon = { type: 'Polygon', coordinates: [[[0, 0, 2], [1, 0], [1, 1], [0, 0, 2]]] };
        draw.add({ type: 'Feature', id: 'line', properties: {}, geometry: line });
        draw.add({ type: 'Feature', id: 'polygon', properties: {}, geometry: polygon });
        draw.select('polygon').clearHistory();
        const snap = vi.spyOn(draw._getPlugin('snap'), 'findSnapTarget');

        expect(key(canvas, ']')).toBe(true);
        const frames = [];
        draw.on('draw.render', () => {
            const features = map.getSource(draw.options.sourcePrefix).setData.mock.lastCall[0].features;
            frames.push({
                preview: features.filter(({ id }) => id !== undefined).map(({ geometry }) => geometry),
                stored: draw.getAll().features.map(({ geometry }) => geometry),
            });
        });
        expect(key(canvas, 'ArrowLeft')).toBe(true);
        expect(key(canvas, 'ArrowLeft', { repeat: true })).toBe(true);
        expect(draw.get('line').geometry.coordinates).toEqual([[0, -0.01, 5], [2, 1]]);
        expect(draw.get('polygon').geometry.coordinates[0]).toEqual([[0, -0.01, 2], [1, 0], [1, 1], [0, -0.01, 2]]);
        expect(frames[0]).toEqual({ preview: [draw.get('line').geometry, draw.get('polygon').geometry], stored: [line, polygon] });
        expect(updates).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            action: 'change_coordinates', features: [draw.get('line'), draw.get('polygon')],
        }));

        expect(key(canvas, 'ArrowDown', { shiftKey: true })).toBe(true);
        expect(draw.get('line').geometry.coordinates[0]).toEqual([0.2, -0.01, 5]);
        expect(draw.get('polygon').geometry.coordinates[0][0]).toEqual([0.2, -0.01, 2]);
        expect(draw.getSelectedIds()).toEqual(['polygon']);
        expect(snap).not.toHaveBeenCalled();

        expect(draw.undo()).toBe(true);
        expect(draw.get('line').geometry.coordinates[0]).toEqual([0, -0.01, 5]);
        expect(draw.get('polygon').geometry.coordinates[0][0]).toEqual([0, -0.01, 2]);
        expect(draw.undo()).toBe(true);
        expect(draw.get('line').geometry).toEqual(line);
        expect(draw.get('polygon').geometry).toEqual(polygon);
        expect(draw.canUndo()).toBe(false);
    });

    it('cycles polygon vertices and keeps the closing vertex in sync without snapping', () => {
        const { draw, canvas, container, updates } = editor({ guideOptions: { enabled: true } });
        const geometry = { type: 'Polygon', coordinates: [[[0, 0, 2], [1, 0], [1, 1], [0, 0, 2]]] };
        draw.add({ type: 'Feature', id: 'polygon', properties: {}, geometry });
        draw.select('polygon').clearHistory();
        const snap = vi.spyOn(draw._getPlugin('snap'), 'findSnapTarget');

        expect(key(canvas, '[')).toBe(true);
        expect(container.querySelector('[role="status"]').textContent).toBe('Vertex 3 of 3 selected.');
        expect(key(canvas, ']')).toBe(true);
        expect(key(canvas, ']', { repeat: true })).toBe(true);
        expect(container.querySelector('[role="status"]').textContent).toBe('Vertex 1 of 3 selected.');
        expect(draw.getMode()).toBe('direct_select');
        expect(key(canvas, 'ArrowLeft')).toBe(true);
        expect(draw.get('polygon').geometry.coordinates[0]).toEqual([[0, -0.01, 2], [1, 0], [1, 1], [0, -0.01, 2]]);
        expect(updates).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            action: 'change_coordinates', features: [draw.get('polygon')]
        }));
        expect(snap).not.toHaveBeenCalled();

        expect(key(canvas, 'Escape')).toBe(true);
        expect(key(canvas, 'Escape', { repeat: true })).toBe(true);
        expect(draw.getMode()).toBe('simple_select');
        expect(container.querySelector('[role="status"]').textContent).toBe('');
        expect(draw.getSelectedIds()).toEqual(['polygon']);
        expect(key(canvas, 'Escape')).toBe(true);
        expect(key(canvas, 'ArrowLeft')).toBe(false);
        expect(draw.undo()).toBe(true);
        expect(draw.get('polygon').geometry).toEqual(geometry);
        expect(draw.canUndo()).toBe(false);
    });

    it('nudges a circle edge and saves the new radius as one edit', () => {
        const { draw, canvas, updates } = editor({ sharedVertexEditing: true });
        const geometry = createCirclePolygon([0, 0], [0, 0.5]);
        const line = { type: 'LineString', coordinates: [geometry.coordinates[0][0], [2, 1]] };
        draw.add({ type: 'Feature', id: 'line', properties: {}, geometry: line });
        draw.add({ type: 'Feature', id: 'circle', properties: { shapeType: 'circle' }, geometry });
        draw.select('circle').clearHistory();
        const snap = vi.spyOn(draw._getPlugin('snap'), 'findSnapTarget');

        expect(key(canvas, ']')).toBe(true);
        expect(draw.getMode()).toBe('resize_shape');
        expect(key(canvas, 'ArrowDown')).toBe(true);
        const resized = draw.get('circle');
        expect(resized.geometry.coordinates[0][0][0]).toBeCloseTo(0.02, 8);
        expect(resized.geometry.coordinates[0][0][1]).toBeCloseTo(0.5, 8);
        expect(resized.properties.circleRadiusMeters).toBeGreaterThan(55_000);
        expect(draw.get('line').geometry).toEqual(line);
        expect(updates).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: 'resize', features: [resized] }));
        expect(snap).not.toHaveBeenCalled();
        expect(draw.undo()).toBe(true);
        expect(draw.get('circle').geometry).toEqual(geometry);
        expect(draw.canUndo()).toBe(false);
    });

    it('consumes a rectangle resize that would cross the opposite corner without recording it', () => {
        const { draw, canvas, updates } = editor();
        const geometry = { type: 'Polygon', coordinates: [[[0, 0], [0.1, 0], [0.1, 0.03], [0, 0.03], [0, 0]]] };
        draw.add({ type: 'Feature', id: 'rectangle', properties: { shapeType: 'rectangle' }, geometry });
        draw.select('rectangle').clearHistory();
        expect(key(canvas, ']')).toBe(true);
        expect(key(canvas, 'ArrowRight', { shiftKey: true })).toBe(true);
        expect(key(canvas, 'ArrowRight', { shiftKey: true, repeat: true })).toBe(true);
        expect(draw.get('rectangle').geometry).toEqual(geometry);
        expect(draw.canUndo()).toBe(false);
        expect(updates).not.toHaveBeenCalled();
        expect(key(canvas, 'ArrowLeft')).toBe(true);
        const ring = draw.get('rectangle').geometry.coordinates[0];
        expect(ring[0]).toEqual([0, -0.01]);
        expect(ring[2]).toEqual([0.1, 0.03]);
        expect(updates).toHaveBeenCalledTimes(1);
        expect(draw.undo()).toBe(true);
        expect(draw.canUndo()).toBe(false);
    });

    it('uses the canvas center and the normal snap, finish, and cancel paths for placements', () => {
        const { draw, map, canvas, container } = editor();
        const target = container.querySelector('.gpis-draw-keyboard-target');
        expect(target.hidden).toBe(false);
        const snap = vi.spyOn(draw._getPlugin('snap'), 'findSnapTarget')
            .mockReturnValueOnce({ lngLat: { lng: 0.04, lat: -0.02 }, type: 'vertex' });
        draw.changeMode('draw_line_string');

        expect(key(canvas, ' ')).toBe(true);
        expect(map.unproject).toHaveBeenLastCalledWith([400, 300]);
        expect(snap).toHaveBeenCalledWith({ x: 400, y: 300 }, expect.any(Number), expect.any(Object));
        expect(key(canvas, ' ', { repeat: true })).toBe(true);
        expect(draw.getActionState().canFinish).toBe(false);
        expect(key(canvas, 'ArrowDown')).toBe(false);
        expect(key(canvas, ' ')).toBe(true);
        expect(key(canvas, 'Enter')).toBe(true);
        expect(draw.getAll().features[0].geometry.coordinates).toEqual([[0.04, -0.02], [0, 0]]);

        draw.changeMode('box_select');
        expect(key(canvas, ' ')).toBe(true);
        expect(draw.getActionState().placement).toBe('box_second_corner');
        expect(key(canvas, 'Escape')).toBe(true);
        expect(draw.getMode()).toBe('simple_select');
        canvas.blur();
        expect(target.hidden).toBe(true);
        draw.remove();
        expect(target.isConnected).toBe(false);
    });

    it('leaves native form keys and modified arrow keys alone', () => {
        const { draw, canvas, container, updates } = editor();
        draw.add(point('a', [0, 0]));
        draw.select('a');
        const field = document.createElement('input');
        container.append(field);
        field.focus();
        expect(key(field, 'ArrowRight')).toBe(false);
        expect(key(field, ' ')).toBe(false);
        expect(key(field, 'Backspace')).toBe(false);
        canvas.focus();
        for (const modifier of ['altKey', 'ctrlKey', 'metaKey']) {
            expect(key(canvas, 'ArrowRight', { [modifier]: true })).toBe(false);
        }
        expect(draw.getSelectedIds()).toEqual(['a']);
        expect(updates).not.toHaveBeenCalled();
    });

    it('disables canvas shortcuts and the center target with keybindings false', () => {
        const { draw, canvas, container, updates } = editor({ keybindings: false });
        draw.add(point('a', [0, 0]));
        draw.select('a').clearHistory();
        expect(key(canvas, 'ArrowUp')).toBe(false);
        expect(key(canvas, 'Escape')).toBe(false);
        expect(draw.getSelectedIds()).toEqual(['a']);
        draw.changeMode('draw_point');
        expect(key(canvas, ' ')).toBe(false);
        expect(draw.getMode()).toBe('draw_point');
        expect(draw.getAll().features).toHaveLength(1);
        expect(container.querySelector('.gpis-draw-keyboard-target')).toBeNull();
        expect(updates).not.toHaveBeenCalled();
        expect(draw.canUndo()).toBe(false);
    });
});
