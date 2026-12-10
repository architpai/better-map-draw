import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Map as MapLibreMap } from 'maplibre-gl';
import GPISDraw from '../src/index.js';

vi.mock('maplibre-gl');

let map;
let draw;
let updates;

function point(id) {
    return { type: 'Feature', id, properties: { name: String(id) }, geometry: { type: 'Point', coordinates: [0, 0] } };
}

function line() {
    return { ...point('line'), geometry: { type: 'LineString', coordinates: [[0, 0], [2, 0], [4, 0]] } };
}

function pointer(type, x, y) {
    const [, listener] = map.on.mock.calls.findLast(([name]) => name === type);
    listener({ point: { x, y }, lngLat: { lng: x, lat: y }, preventDefault() {} });
}

function key(key, modifiers = {}) {
    map.getCanvas().dispatchEvent(new KeyboardEvent('keydown', { key, ...modifiers }));
}

beforeEach(() => {
    map = new MapLibreMap();
    map.dragPan = { isEnabled: () => true, enable: vi.fn(), disable: vi.fn() };
    map.project.mockImplementation(([x, y]) => ({ x, y }));
    map.unproject.mockImplementation(({ x, y }) => ({ lng: x, lat: y }));
    draw = new GPISDraw({ snapOptions: { enabled: false } }).addTo(map);
    updates = vi.fn();
    draw.on('draw.update', updates);
});

afterEach(() => draw.remove());

describe('edit history', () => {
    it('restores a batch deletion with original IDs, feature order, and complete save payloads', () => {
        const initial = [point(0), point('middle'), point('last')];
        draw.add({ type: 'FeatureCollection', features: initial });
        draw.clearHistory();
        const restored = vi.fn(() => structuredClone(draw.getAll().features));
        draw.on('draw.create', restored);

        draw.delete([0, 'last']);
        expect(draw.undo()).toBe(true);
        expect(draw.getAll().features).toEqual(initial);
        expect(restored).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ features: [initial[0], initial[2]] }));
        expect(restored.mock.results[0].value).toEqual(initial);
        expect(draw.canUndo()).toBe(false);
        expect(draw.redo()).toBe(true);
        expect(draw.getAll().features).toEqual([initial[1]]);
    });

    it('undoes an entire split, then discards redo after a new edit', () => {
        const original = line();
        draw.add(original);
        draw.clearHistory();
        const ids = draw.splitLineAtPoint('line', 2, 0);
        expect(ids).toHaveLength(2);
        expect(draw.undo()).toBe(true);
        expect(draw.getAll().features).toEqual([original]);
        expect(draw.redo()).toBe(true);
        expect(draw.getAll().features.map(feature => feature.id)).toEqual(ids);
        expect(draw.undo()).toBe(true);
        draw.setFeatureProperty('line', 'name', 'new name');
        expect(draw.canRedo()).toBe(false);
        expect(draw.undo()).toBe(true);
        expect(draw.get('line')).toEqual(original);
    });

    it('adds a whole-feature drag as one keyboard undo step', () => {
        const original = point(0);
        draw.add(original);
        draw.clearHistory();
        draw.select(0);
        map.queryRenderedFeatures.mockReturnValue([{ ...original, properties: { id: 0 } }]);
        pointer('mousedown', 0, 0);
        pointer('mousemove', 4, 8);
        pointer('mousemove', 5, 9);
        pointer('mouseup', 5, 9);

        key('z', { ctrlKey: true });
        expect(draw.get(0)).toEqual(original);
        expect(draw.canUndo()).toBe(false);
        expect(updates.mock.lastCall[0].action).toBe('undo');
        key('z', { ctrlKey: true, shiftKey: true });
        expect(draw.get(0).geometry.coordinates).toEqual([5, 9]);
        expect(updates.mock.lastCall[0].action).toBe('redo');
    });

    it('keeps a vertex draft out of history and commits only the final placement', () => {
        const original = line();
        draw.add(original);
        draw.clearHistory();
        draw.changeMode('direct_select', { featureId: 'line' });
        map.queryRenderedFeatures.mockReturnValue([{
            ...point('handle'), properties: { meta: 'midpoint', parent: 'line', coord_path: '0.0' }
        }]);
        pointer('click', 1, 0);
        pointer('mousemove', 1, 1);
        expect(draw.get('line')).toEqual(original);
        expect(draw.canUndo()).toBe(false);
        expect(updates).not.toHaveBeenCalled();
        pointer('click', 1, 2);
        expect(draw.get('line').geometry.coordinates).toEqual([[0, 0], [1, 2], [2, 0], [4, 0]]);
        expect(updates).toHaveBeenCalledOnce();
        expect(draw.undo()).toBe(true);
        expect(draw.get('line')).toEqual(original);
        expect(draw.canUndo()).toBe(false);
    });

    it('drops a canceled vertex drag without changing data or history', () => {
        const original = line();
        draw.add(original);
        draw.clearHistory();
        draw.changeMode('direct_select', { featureId: 'line' });
        map.queryRenderedFeatures.mockReturnValue([{
            ...point('handle'), properties: { meta: 'vertex', parent: 'line', coord_path: '0.1' }
        }]);
        pointer('mousedown', 2, 0);
        pointer('mousemove', 2, 1);
        expect(draw.get('line')).toEqual(original);
        key('Escape');
        pointer('mouseup', 2, 1);
        expect(draw.get('line')).toEqual(original);
        expect(draw.canUndo()).toBe(false);
        expect(updates).not.toHaveBeenCalled();
    });
});
