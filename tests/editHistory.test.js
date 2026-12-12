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
    map.project.mockImplementation(p => ({ x: p.lng ?? p[0], y: p.lat ?? p[1] }));
    map.unproject.mockImplementation(p => ({ lng: p.x ?? p[0], lat: p.y ?? p[1] }));
    draw = new GPISDraw({ snapOptions: { enabled: false } }).addTo(map);
    updates = vi.fn();
    draw.on('draw.update', updates);
});

afterEach(() => draw.remove());

describe('edit history', () => {
    it('reserves explicit IDs throughout an import and restores the same IDs on redo', () => {
        const features = [point(undefined), point('gpis-draw-2'), point(undefined), point('gpis-draw-1')];
        const ids = draw.add({ type: 'FeatureCollection', features });
        expect(ids).toEqual(['gpis-draw-3', 'gpis-draw-2', 'gpis-draw-4', 'gpis-draw-1']);
        const imported = features.map((feature, index) => ({ ...feature, id: ids[index] }));
        expect(draw.getAll().features).toEqual(imported);
        expect(draw.undo()).toBe(true);
        expect(draw.getAll().features).toEqual([]);
        expect(draw.redo()).toBe(true);
        expect(draw.getAll().features).toEqual(imported);
    });

    it('restores a batch deletion with original IDs, feature order, and complete save payloads', () => {
        const initial = [point(0), point('0'), point('')];
        draw.add({ type: 'FeatureCollection', features: initial });
        draw.clearHistory().select([0, '0', '']);
        const restored = vi.fn(() => structuredClone(draw.getAll().features));
        const deleted = vi.fn();
        draw.on('draw.create', restored).on('draw.delete', deleted);

        draw.delete(['', 0]);
        expect(deleted).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ features: [initial[2], initial[0]] }));
        deleted.mockClear();
        expect(draw.undo()).toBe(true);
        expect(draw.getAll().features).toEqual(initial);
        expect(draw.getSelectedIds()).toEqual(['0']);
        expect(restored).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ features: [initial[0], initial[2]] }));
        expect(restored.mock.results[0].value).toEqual(initial);
        expect(draw.canUndo()).toBe(false);
        expect(draw.redo()).toBe(true);
        expect(draw.getAll().features).toEqual([initial[1]]);
        expect(deleted).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ features: [initial[0], initial[2]] }));
    });

    it('replays replacements in collection order using the first and final values', () => {
        const initial = [point(0), point('0'), point('')];
        const numeric = { ...initial[0], properties: { name: 'final' } };
        const string = { ...initial[1], geometry: { type: 'Point', coordinates: [1, 2] } };
        draw.add({ type: 'FeatureCollection', features: initial });
        draw.clearHistory();
        const creates = vi.fn();
        const deletes = vi.fn();
        draw.on('draw.create', creates).on('draw.delete', deletes);

        draw.store.edit(() => {
            draw.add(string);
            draw.setFeatureProperty(0, 'name', 'intermediate');
            draw.add(numeric);
        });
        expect(draw.getAll().features).toEqual([numeric, string, initial[2]]);
        expect(draw.undo()).toBe(true);
        expect(draw.getAll().features).toEqual(initial);
        expect(updates).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            action: 'undo', features: [initial[0], initial[1]],
        }));
        expect(draw.canUndo()).toBe(false);
        updates.mockClear();

        expect(draw.redo()).toBe(true);
        expect(draw.getAll().features).toEqual([numeric, string, initial[2]]);
        expect(updates).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            action: 'redo', features: [numeric, string],
        }));
        expect(creates).not.toHaveBeenCalled();
        expect(deletes).not.toHaveBeenCalled();
    });

    it('undoes and redoes collection order changes without reporting feature value changes', () => {
        const initial = [point(0), point('0'), point('')];
        const reordered = [initial[2], initial[1], initial[0]];
        draw.add({ type: 'FeatureCollection', features: initial });
        draw.clearHistory().select('0');
        const creates = vi.fn();
        const deletes = vi.fn();
        draw.on('draw.create', creates).on('draw.delete', deletes);

        draw.store.edit(() => {
            draw.store.delete(0);
            draw.store.delete('0');
            draw.store.add(initial[1]);
            draw.store.add(initial[0]);
        });
        expect(draw.getAll().features).toEqual(reordered);
        expect(draw.undo()).toBe(true);
        expect(draw.getAll().features).toEqual(initial);
        expect(draw.redo()).toBe(true);
        expect(draw.getAll().features).toEqual(reordered);
        expect(draw.getSelectedIds()).toEqual(['0']);
        expect(creates).not.toHaveBeenCalled();
        expect(deletes).not.toHaveBeenCalled();
        expect(updates).not.toHaveBeenCalled();
    });

    it('keeps redo when a group leaves the feature values and order unchanged', () => {
        const initial = [point(0), point('')];
        const future = point('future');
        draw.add({ type: 'FeatureCollection', features: initial });
        draw.clearHistory().add(future);
        expect(draw.undo()).toBe(true);
        const history = vi.fn();
        draw.on('draw.historychange', history);

        draw.store.edit(() => {
            draw.store.update(0, { geometry: { type: 'Point', coordinates: [1, 2] } });
            draw.store.update(0, { geometry: { type: 'Point', coordinates: [0, 0] } });
            draw.store.delete('');
            draw.store.add(initial[1]);
            draw.store.add(point('transient'));
            draw.store.delete('transient');
        });
        expect(draw.getAll().features).toEqual(initial);
        expect(draw.canUndo()).toBe(false);
        expect(draw.canRedo()).toBe(true);
        expect(history).not.toHaveBeenCalled();
        expect(draw.redo()).toBe(true);
        expect(draw.getAll().features).toEqual([...initial, future]);
    });

    it('undoes an entire split, then discards redo after a new edit', () => {
        const original = { ...line(), id: 'gpis-draw-1' };
        const initial = [point(0), original, point('')];
        draw.add({ type: 'FeatureCollection', features: initial });
        draw.clearHistory();
        const ids = draw.splitLineAtPoint(original.id, 2, 0);
        expect(ids).toEqual(['gpis-draw-2', 'gpis-draw-3']);
        const split = [initial[0], initial[2], ...ids.map(id => draw.get(id))];
        expect(draw.getAll().features).toEqual(split);
        expect(draw.undo()).toBe(true);
        expect(draw.getAll().features).toEqual(initial);
        const creates = vi.fn();
        draw.on('draw.create', creates);
        expect(draw.redo()).toBe(true);
        expect(draw.getAll().features).toEqual(split);
        expect(creates).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ features: split.slice(2) }));
        expect(draw.undo()).toBe(true);
        draw.setFeatureProperty(original.id, 'name', 'new name');
        expect(draw.canRedo()).toBe(false);
        expect(draw.undo()).toBe(true);
        expect(draw.getAll().features).toEqual(initial);
    });

    it('rolls back a failed split before publishing anything and reuses its reserved IDs', () => {
        const original = line();
        draw.add(original);
        draw.clearHistory().setFeatureProperty('line', 'name', 'renamed');
        expect(draw.undo()).toBe(true);
        draw.select('line');
        const stored = draw.get('line');
        const add = draw.store.add.bind(draw.store);
        const addSpy = vi.spyOn(draw.store, 'add')
            .mockImplementationOnce(add)
            .mockImplementationOnce(() => { throw new Error('second split write failed'); });
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
        map.fire.mockClear();

        try {
            expect(draw.splitLineAtPoint('line', 1, 0)).toBeNull();
        } finally {
            addSpy.mockRestore();
            warning.mockRestore();
        }

        expect(draw.get('line')).toBe(stored);
        expect(draw.getAll().features).toEqual([original]);
        expect(draw.getSelectedIds()).toEqual(['line']);
        expect(draw.canUndo()).toBe(false);
        expect(draw.canRedo()).toBe(true);
        expect(map.fire).not.toHaveBeenCalled();
        expect(draw.splitLineAtPoint('line', 1, 0)).toEqual(['gpis-draw-1', 'gpis-draw-2']);
        expect(draw.canRedo()).toBe(false);
    });

    it('publishes the complete split in delete-then-create order even when a map listener throws', () => {
        const original = { ...line(), id: 'gpis-draw-1' };
        const other = point('other');
        draw.add({ type: 'FeatureCollection', features: [original, other] });
        draw.clearHistory().select([original.id, other.id]).setSingleFeatureMode(true);
        const observations = [];
        const observe = (channel, { type, features }) => observations.push({
            channel, type, features, stored: draw.getAll().features.map(({ id }) => id),
            selected: draw.getSelectedIds(), single: draw.getSingleFeatureMode(), undo: draw.canUndo(),
        });
        map.fire.mockImplementation((type, event) => {
            if (type === 'draw.delete' || type === 'draw.create') observe('map', event);
            if (type === 'draw.delete') throw new Error('map delete listener failed');
        });
        draw.on('draw.delete', event => observe('editor', event));
        draw.on('draw.create', event => observe('editor', event));
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});

        let ids;
        try {
            ids = draw.splitLineAtPoint(original.id, 1, 0);
        } finally {
            warning.mockRestore();
        }

        expect(ids).toEqual(['gpis-draw-2', 'gpis-draw-3']);
        const halves = ids.map(id => draw.get(id));
        expect(halves.map(({ geometry }) => geometry.coordinates)).toEqual([[[0, 0], [1, 0]], [[1, 0], [2, 0], [4, 0]]]);
        expect(observations).toEqual([
            ['map', 'draw.delete', [original]],
            ['editor', 'draw.delete', [original]],
            ['map', 'draw.create', halves],
            ['editor', 'draw.create', halves],
        ].map(([channel, type, features]) => ({
            channel, type, features, stored: [other.id, ...ids], selected: [other.id], single: true, undo: true,
        })));
    });

    it('preserves selections and emits nothing when the second deletion fails', () => {
        const initial = [line(), point(0), point('other')];
        const ids = draw.add({ type: 'FeatureCollection', features: initial });
        const edge = { featureId: 'line', startIdx: 0, endIdx: 1 };
        draw.clearHistory().select(ids);
        draw.selection.setSelectedEdge(edge);
        map.fire.mockClear();
        const failure = new Error('second delete failed');
        const remove = draw.store.delete.bind(draw.store);
        const deleteSpy = vi.spyOn(draw.store, 'delete')
            .mockImplementationOnce(remove)
            .mockImplementationOnce(() => { throw failure; });

        try {
            expect(() => draw.delete(['line', 0])).toThrow(failure);
        } finally {
            deleteSpy.mockRestore();
        }

        expect(draw.getAll().features).toEqual(initial);
        expect(draw.getSelectedIds()).toEqual(ids);
        expect(draw.selection.getSelectedEdge()).toBe(edge);
        expect(draw.canUndo()).toBe(false);
        expect(map.fire).not.toHaveBeenCalled();
    });

    it.each([0, ''])('deselects only the feature with ID %j', id => {
        draw.select([id, 'other']);
        draw.selection.deselect(id);
        expect(draw.getSelectedIds()).toEqual(['other']);
    });

    it.each([0, ''])('publishes grouped deletion after commit and keeps other selections for ID %j', id => {
        const original = { ...line(), id };
        const initial = [original, point('removed'), point('other')];
        draw.add({ type: 'FeatureCollection', features: initial });
        draw.clearHistory().select([id, 'removed', 'other']);
        draw.selection.setSelectedEdge({ featureId: id, startIdx: 0, endIdx: 1 });
        const visible = [];
        const observe = event => visible.push([event.type, draw.getAll().features, draw.getSelectedIds()]);
        draw.events.on('edge.cleared', observe);
        draw.on('draw.delete', observe);
        draw.delete([id, 'removed']);

        expect(visible).toEqual([
            ['edge.cleared', [initial[2]], ['other']],
            ['draw.delete', [initial[2]], ['other']],
        ]);
    });

    it('publishes each single-feature replacement deletion with the final stored feature visible', () => {
        const original = line();
        const first = point('first');
        const last = point('last');
        draw.setSingleFeatureMode(true).add(original);
        draw.clearHistory().select(original.id);
        draw.selection.setSelectedEdge({ featureId: original.id, startIdx: 0, endIdx: 1 });
        const deletions = vi.fn(() => ({ stored: draw.getAll().features, selected: draw.getSelectedIds(), undo: draw.canUndo() }));
        const creates = vi.fn();
        const renders = vi.fn(() => draw.getAll().features);
        draw.on('draw.delete', deletions).on('draw.create', creates);
        draw.events.on('draw.render', renders);

        expect(draw.add({ type: 'FeatureCollection', features: [first, last] })).toEqual(['first', 'last']);
        expect(deletions.mock.calls.map(([event]) => event.features)).toEqual([[original], [first]]);
        expect(deletions.mock.results.map(({ value }) => value)).toEqual(Array(2).fill({ stored: [last], selected: [], undo: true }));
        expect(draw.selection.getSelectedEdge()).toBeNull();
        expect(renders).toHaveBeenCalled();
        for (const { value } of renders.mock.results) expect(value).toEqual([last]);
        expect(creates).not.toHaveBeenCalled();
        expect(draw.setFeatureProperty(last.id, 'name', 'renamed')).toBe(draw);
        expect(draw.get(last.id).properties.name).toBe('renamed');
        expect(updates).not.toHaveBeenCalled();
    });

    it('keeps the original selected feature when adding a single-feature replacement fails', () => {
        const original = line();
        draw.setSingleFeatureMode(true).add(original);
        draw.clearHistory().select(original.id);
        const failure = new Error('invalid feature');
        const invalid = { ...point('invalid'), get geometry() { throw failure; } };
        map.fire.mockClear();

        expect(() => draw.add({ type: 'FeatureCollection', features: [point('first'), invalid] })).toThrow(failure);

        expect(draw.getAll().features).toEqual([original]);
        expect(draw.getSelectedIds()).toEqual([original.id]);
        expect(draw.canUndo()).toBe(false);
        expect(map.fire).not.toHaveBeenCalled();
    });

    it('discards notifications from nested editor writes when the outer edit fails', () => {
        const original = line();
        draw.add(original);
        draw.clearHistory().select(original.id);
        map.fire.mockClear();
        const failure = new Error('later write failed');

        expect(() => draw.store.edit(() => {
            draw.delete(original.id);
            draw.add(point('temporary'));
            draw.setFeatureProperty('temporary', 'name', 'temporary name');
            throw failure;
        })).toThrow(failure);

        expect(draw.getAll().features).toEqual([original]);
        expect(draw.getSelectedIds()).toEqual([original.id]);
        expect(draw.canUndo()).toBe(false);
        expect(map.fire).not.toHaveBeenCalled();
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
        pointer('mousemove', 2, 4);
        expect(draw.get('line')).toEqual(original);
        key('Escape');
        pointer('mouseup', 2, 4);
        expect(draw.get('line')).toEqual(original);
        expect(draw.canUndo()).toBe(false);
        expect(updates).not.toHaveBeenCalled();
    });
});

describe('single-feature drawing', () => {
    it.each([
        ['draw_polygon', [[0, 0], [4, 0], [0, 0]]],
        ['draw_rectangle', [[0, 0], [4, 0], [4, 0]]],
        ['draw_rectangle', [[0, 0], [0, 0], [4, 0]]],
    ])('keeps the original until a valid %s is drawn from %j', (mode, points) => {
        draw.setSingleFeatureMode(true).add(point('original'));
        draw.clearHistory();
        const save = vi.fn();
        draw.on('draw.create', save).on('draw.delete', save);
        draw.changeMode(mode);
        for (const p of points) pointer('click', ...p);
        expect(draw.finish()).toBe(false);
        expect(draw.getAll().features).toEqual([point('original')]);
        expect(save).not.toHaveBeenCalled();
        expect(draw.canUndo()).toBe(false);
        pointer('click', 4, 4);
        if (mode === 'draw_polygon') expect(draw.finish()).toBe(true);
        expect(draw.getAll().features[0].geometry.type).toBe('Polygon');
        expect(draw.undo()).toBe(true);
        expect(draw.getAll().features).toEqual([point('original')]);
    });

    it.each([
        [[[0, 0], [1, 1], [2, 2]]],
        [[[0, 0], [4, 4], [0, 5], [4, 0]]],
    ])('rejects an invalid polygon %j before saving', points => {
        draw.changeMode('draw_polygon');
        for (const p of points) pointer('click', ...p);
        expect(draw.finish()).toBe(false);
        expect(draw.getMode()).toBe('draw_polygon');
        expect(draw.canUndo()).toBe(false);
        expect(draw.getAll().features).toEqual([]);
    });
});
