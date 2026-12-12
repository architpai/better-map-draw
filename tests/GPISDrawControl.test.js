import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('maplibre-gl');

import { Map } from 'maplibre-gl';
import GPISDraw, { GPISDrawControl } from '../src/index.js';

function createMap() {
  const map = new Map();
  const container = document.createElement('div');
  const canvas = map.getCanvas();
  canvas.tabIndex = 0;
  container.append(canvas);
  document.body.append(container);
  map.getContainer.mockReturnValue(container);
  map.addControl.mockImplementation(control => {
    container.append(control.onAdd(map));
    return map;
  });
  map.removeControl.mockImplementation(control => {
    control.onRemove(map);
    return map;
  });
  return map;
}

function button(map, name) {
  return map.getContainer().querySelector(`button[aria-label="${name}"]`);
}

afterEach(() => document.body.replaceChildren());

describe('GPISDrawControl', () => {
  it('activates drawing modes, reflects mode changes, and focuses the map', () => {
    const map = createMap();
    const draw = new GPISDraw();
    const control = new GPISDrawControl(draw);
    map.addControl(control);
    try {
      const tools = [
        ['Draw point', 'draw_point'],
        ['Draw line', 'draw_line_string'],
        ['Draw freehand line', 'draw_freehand_line'],
        ['Trace boundary', 'draw_trace_line'],
        ['Draw polygon', 'draw_polygon'],
        ['Draw rectangle', 'draw_rectangle'],
        ['Draw circle', 'draw_circle'],
        ['Box select', 'box_select'],
        ['Lasso select', 'lasso_select'],
      ];
      for (const [label, mode] of tools) {
        const tool = button(map, label);
        tool.focus();
        tool.click();
        expect(draw.getMode()).toBe(mode);
        expect(tool.getAttribute('aria-pressed')).toBe('true');
        expect(document.activeElement).toBe(map.getCanvas());
      }

      draw.changeMode('draw_point');
      expect(button(map, 'Draw circle').getAttribute('aria-pressed')).toBe('false');
      expect(button(map, 'Draw point').getAttribute('aria-pressed')).toBe('true');
      button(map, 'Draw point').click();
      expect(draw.getMode()).toBe('simple_select');
    } finally {
      map.removeControl(control);
    }
  });

  it('enables Delete when a feature is selected and removes that feature', () => {
    const map = createMap();
    const draw = new GPISDraw();
    draw.add({
      type: 'Feature',
      id: 'point',
      properties: {},
      geometry: { type: 'Point', coordinates: [1, 2] },
    });
    const control = new GPISDrawControl(draw);
    map.addControl(control);
    try {
      const remove = button(map, 'Delete selected features');
      expect(remove.disabled).toBe(true);
      draw.select('point');
      expect(remove.disabled).toBe(false);
      remove.click();
      expect(draw.get('point')).toBeNull();
      expect(remove.disabled).toBe(true);
    } finally {
      map.removeControl(control);
    }
  });

  it('updates Combine polygons as the selection, feature tags, and mode change', () => {
    const map = createMap();
    const draw = new GPISDraw();
    const polygon = (id, x) => ({
      type: 'Feature', id, properties: {},
      geometry: { type: 'Polygon', coordinates: [[[x, 0], [x + 1, 0], [x + 1, 1], [x, 1], [x, 0]]] },
    });
    draw.add({ type: 'FeatureCollection', features: [polygon(0, 0), polygon('0', 3)] });
    const control = new GPISDrawControl(draw);
    map.addControl(control);
    try {
      const combine = button(map, 'Combine polygons');
      expect(combine.disabled).toBe(true);
      draw.select(['0', 0]);
      expect(combine.disabled).toBe(false);

      draw.changeMode('box_select');
      expect(combine.disabled).toBe(true);
      draw.changeMode('simple_select');
      expect(combine.disabled).toBe(false);

      draw.setSingleFeatureMode(true);
      expect(combine.disabled).toBe(true);
      draw.setSingleFeatureMode(false);
      expect(combine.disabled).toBe(false);

      draw.setFeatureProperty('0', 'shapeType', 'rectangle');
      expect(combine.disabled).toBe(true);
      draw.setFeatureProperty('0', 'shapeType', null);
      expect(combine.disabled).toBe(false);

      combine.focus();
      combine.click();
      expect(draw.getAll().features).toMatchObject([{ id: 0, geometry: { type: 'MultiPolygon' } }]);
      expect(combine.disabled).toBe(true);
      expect(document.activeElement).toBe(map.getCanvas());
    } finally {
      map.removeControl(control);
    }
  });

  it('shows the cut order and enables Cut polygon only for two eligible features in Select', () => {
    const map = createMap();
    const draw = new GPISDraw();
    const polygon = (id, size) => ({
      type: 'Feature', id, properties: {},
      geometry: { type: 'Polygon', coordinates: [[[0, 0], [size, 0], [size, size], [0, size], [0, 0]]] },
    });
    draw.add({ type: 'FeatureCollection', features: [polygon('cover', 4), polygon('subject', 2), polygon('third', 1)] });
    const control = new GPISDrawControl(draw);
    map.addControl(control);
    try {
      const cut = button(map, 'Cut polygon');
      expect(cut.disabled).toBe(true);
      draw.select(['subject', 'cover', 'third']);
      expect(cut.disabled).toBe(true);
      draw.select(['subject', 'cover']);
      expect(cut.disabled).toBe(false);
      expect(cut.closest('[role="group"]').querySelector('[role="status"]').textContent).toBe('Cut "subject" using "cover".');

      draw.changeMode('box_select');
      expect(cut.disabled).toBe(true);
      draw.changeMode('simple_select');
      expect(cut.disabled).toBe(false);
      draw.setFeatureProperty('cover', 'shapeType', 'rectangle');
      expect(cut.disabled).toBe(true);
      draw.setFeatureProperty('cover', 'shapeType', 'polygon');
      expect(cut.disabled).toBe(false);

      cut.focus();
      cut.click();
      expect(draw.getAll().features.map(({ id }) => id)).toEqual(['cover', 'third']);
      expect(draw.getSelectedIds()).toEqual(['cover']);
      expect(cut.disabled).toBe(true);
      expect(document.activeElement).toBe(map.getCanvas());
    } finally {
      map.removeControl(control);
    }
  });

  it('enables Split polygon for either selection order and selects both results', () => {
    const map = createMap();
    const draw = new GPISDraw();
    const control = new GPISDrawControl(draw);
    const line = (id, coordinates) => ({
      type: 'Feature', id, properties: {}, geometry: { type: 'LineString', coordinates },
    });
    draw.add({ type: 'FeatureCollection', features: [{
      type: 'Feature', id: 0, properties: {},
      geometry: { type: 'Polygon', coordinates: [[[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]]] },
    }, line('0', [[2, 0], [2, 4]]), line('extra', [[2, 0], [2, 2], [2, 4]])] });
    map.addControl(control);
    try {
      const split = button(map, 'Split polygon');
      expect(split.disabled).toBe(true);
      draw.select([0, '0', 'extra']);
      expect(split.disabled).toBe(true);
      draw.select([0, 'extra']);
      expect(split.disabled).toBe(true);
      draw.select([0, '0']);
      expect(split.disabled).toBe(false);
      draw.select(['0', 0]);
      expect(split.disabled).toBe(false);
      draw.changeMode('box_select');
      expect(split.disabled).toBe(true);
      draw.changeMode('simple_select');
      expect(split.disabled).toBe(false);
      draw.setFeatureProperty(0, 'shapeType', 'rectangle');
      expect(split.disabled).toBe(true);
      draw.setFeatureProperty(0, 'shapeType', 'polygon');
      expect(split.disabled).toBe(false);

      split.focus();
      split.click();
      expect(draw.getAll().features.map(({ id }) => id)).toEqual([0, '0', 'extra', 'gpis-draw-1']);
      expect(draw.getSelectedIds()).toEqual([0, 'gpis-draw-1']);
      expect(split.disabled).toBe(true);
      expect(document.activeElement).toBe(map.getCanvas());
    } finally {
      map.removeControl(control);
    }
  });

  it('rejects an attached editor and leaves its manual attachment active', () => {
    const map = createMap();
    const draw = new GPISDraw({ sourcePrefix: 'editor' }).addTo(map);
    const control = new GPISDrawControl(draw);
    try {
      expect(() => map.addControl(control)).toThrow('requires a detached GPISDraw');
      expect(map.getSource('editor')).toBeDefined();
      expect(button(map, 'Draw point')).toBeNull();
    } finally {
      draw.remove();
    }
  });

  it('removes resources, unsubscribes, and leaves saved features available', () => {
    const map = createMap();
    const draw = new GPISDraw({ sourcePrefix: 'editor' });
    const control = new GPISDrawControl(draw);
    draw.add({
      type: 'Feature',
      id: 'point',
      properties: {},
      geometry: { type: 'Point', coordinates: [1, 2] },
    });
    map.addControl(control);
    const point = button(map, 'Draw point');
    point.click();
    expect(point.getAttribute('aria-pressed')).toBe('true');

    map.removeControl(control);
    expect(point.isConnected).toBe(false);
    expect(map.getSource('editor')).toBeUndefined();
    expect(draw.getAll().features).toMatchObject([{ id: 'point' }]);

    map.addControl(control);
    try {
      draw.changeMode('draw_polygon');
      expect(point.getAttribute('aria-pressed')).toBe('true');
      point.click();
      expect(draw.getMode()).toBe('draw_polygon');
    } finally {
      map.removeControl(control);
    }
  });

  it('leaves a newer manual attachment on the same map active', () => {
    const map = createMap();
    const draw = new GPISDraw({ sourcePrefix: 'editor' });
    const control = new GPISDrawControl(draw);
    map.addControl(control);
    const point = button(map, 'Draw point');

    draw.remove().addTo(map);
    try {
      const source = map.getSource('editor');
      expect(point.disabled).toBe(true);
      point.click();
      expect(draw.getMode()).toBe('simple_select');

      map.removeControl(control);
      expect(point.isConnected).toBe(false);
      expect(map.getSource('editor')).toBe(source);
      draw.changeMode('draw_polygon');
      expect(draw.getMode()).toBe('draw_polygon');
    } finally {
      map.removeControl(control);
      draw.remove();
    }
  });
});

function pointer(map, type, [lng, lat]) {
  const [, handler] = map.on.mock.calls.findLast(([name]) => name === type);
  handler({ point: { x: lng, y: lat }, lngLat: { lng, lat }, preventDefault() {} });
}

function key(map, key, modifiers = {}) {
  const event = new KeyboardEvent('keydown', { key, cancelable: true, ...modifiers });
  map.getCanvas().dispatchEvent(event);
  return event.defaultPrevented;
}

const parent = {
  type: 'Feature',
  id: 'parent',
  geometry: { type: 'Polygon', coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]] },
  properties: {},
};

describe('Drawing actions', () => {
  let unmount;

  function mount(options) {
    const map = createMap();
    map.project.mockImplementation(value => Array.isArray(value)
      ? { x: value[0], y: value[1] }
      : { x: value.lng, y: value.lat });
    map.unproject.mockImplementation(([lng, lat]) => ({ lng, lat }));
    const draw = new GPISDraw(options);
    const control = new GPISDrawControl(draw);
    map.addControl(control);
    unmount = () => map.removeControl(control);
    return { map, draw, done: button(map, 'Done'), cancel: button(map, 'Cancel') };
  }

  afterEach(() => {
    unmount?.();
    unmount = undefined;
  });

  it('notifies when the polygon readiness changes, including after vertex undo and detach', () => {
    const { map, draw, done, cancel } = mount();
    const changed = vi.fn();
    draw.on('draw.actionchange', changed);
    expect(done.disabled).toBe(true);
    expect(cancel.disabled).toBe(true);

    draw.changeMode('draw_polygon');
    expect(cancel.disabled).toBe(false);
    pointer(map, 'click', [1, 1]);
    pointer(map, 'click', [5, 1]);
    pointer(map, 'mousemove', [5, 5]);
    expect(done.disabled).toBe(true);
    expect(key(map, 'Enter')).toBe(false);
    expect(draw.finish()).toBe(false);
    expect(draw.canUndo()).toBe(false);

    pointer(map, 'click', [5, 5]);
    pointer(map, 'click', [1, 5]);
    expect(done.disabled).toBe(false);
    const undoVertex = () => /Mac|iPhone|iPad|iPod/i.test(navigator.platform)
      ? key(map, 'Backspace', { metaKey: true })
      : key(map, 'Delete');
    expect(undoVertex()).toBe(true);
    expect(done.disabled).toBe(false);
    expect(undoVertex()).toBe(true);
    expect(done.disabled).toBe(true);
    pointer(map, 'click', [5, 5]);
    expect(done.disabled).toBe(false);

    draw.remove();
    expect(done.disabled).toBe(true);
    expect(cancel.disabled).toBe(true);
    expect(draw.finish()).toBe(false);
    expect(draw.cancel()).toBe(false);
    expect(draw.getActionState()).toEqual({ canFinish: false, canCancel: false });
    const event = (canFinish, canCancel, target = map) => ({ type: 'draw.actionchange', canFinish, canCancel, target });
    expect(changed.mock.calls.flat()).toEqual([
      event(false, true), event(true, true), event(false, true), event(true, true), event(false, false, null),
    ]);
    expect(map.fire).toHaveBeenCalledWith('draw.actionchange', event(true, true));
  });

  it.each([
    {
      path: 'the API', keybindings: false,
      finish: ({ draw }) => expect(draw.finish()).toBe(true),
      discard: ({ draw }) => expect(draw.cancel()).toBe(true),
    },
    {
      path: 'Enter and Escape', keybindings: true,
      finish: ({ map }) => expect(key(map, 'Enter')).toBe(true),
      discard: ({ map }) => expect(key(map, 'Escape')).toBe(true),
    },
    {
      path: 'Done and Cancel', keybindings: false,
      finish: ({ done }) => done.click(),
      discard: ({ cancel }) => cancel.click(),
    },
  ])('finishes a line and cancels a hole through $path', ({ keybindings, finish, discard }) => {
    const editor = mount({ keybindings });
    const { map, draw, done, cancel } = editor;
    const history = vi.fn();
    draw.on('draw.historychange', history);
    draw.changeMode('draw_line_string');
    pointer(map, 'click', [1, 1]);
    expect(done.disabled).toBe(true);
    pointer(map, 'click', [5, 1]);
    expect(draw.getActionState()).toEqual({ canFinish: true, canCancel: true });
    if (!keybindings) {
      expect(key(map, 'Enter')).toBe(false);
      expect(key(map, 'Escape')).toBe(false);
      expect(draw.getMode()).toBe('draw_line_string');
    }
    finish(editor);
    expect(draw.getMode()).toBe('simple_select');
    expect(draw.getAll().features).toMatchObject([
      { geometry: { type: 'LineString', coordinates: [[1, 1], [5, 1]] } },
    ]);
    expect(done.disabled).toBe(true);
    expect(cancel.disabled).toBe(true);
    expect(history).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ canUndo: true, canRedo: false }));
    expect(draw.undo()).toBe(true);
    expect(draw.getAll().features).toEqual([]);
    expect(draw.canUndo()).toBe(false);

    const [featureId] = draw.add(parent);
    draw.clearHistory();
    history.mockClear();
    draw.changeMode('draw_hole', { featureId });
    for (const point of [[1, 1], [5, 1], [5, 5]]) pointer(map, 'click', point);
    discard(editor);
    expect(draw.getMode()).toBe('direct_select');
    expect(draw.getSelectedIds()).toEqual([featureId]);
    expect(draw.getAll().features).toEqual([parent]);
    expect(history).not.toHaveBeenCalled();
  });

  it('requires one newly placed vertex to finish an extension', () => {
    const { map, draw, done } = mount();
    const line = { ...parent, id: 'line', geometry: { type: 'LineString', coordinates: [[1, 1], [5, 1]] } };
    const [featureId] = draw.add(line);
    draw.clearHistory();
    draw.changeMode('extend_line', { featureId });
    expect(done.disabled).toBe(true);
    map.queryRenderedFeatures.mockReturnValue([{ properties: { meta: 'line-endpoint', endpoint: 'end' } }]);
    pointer(map, 'click', [5, 1]);
    pointer(map, 'click', [5, 1]);
    pointer(map, 'mousemove', [7, 3]);
    expect(done.disabled).toBe(true);

    pointer(map, 'click', [7, 3]);
    expect(done.disabled).toBe(false);
    key(map, 'Delete');
    expect(done.disabled).toBe(true);
    pointer(map, 'click', [7, 3]);
    done.click();
    expect(draw.get(featureId).geometry.coordinates).toEqual([[1, 1], [5, 1], [7, 3]]);
    expect(draw.undo()).toBe(true);
    expect(draw.get(featureId)).toEqual(line);
    expect(draw.canUndo()).toBe(false);
  });

  it('reports invalid holes on every finish path and preserves redo', () => {
    const { map, draw, done } = mount();
    const [featureId] = draw.add(parent);
    draw.clearHistory().setFeatureProperty(featureId, 'name', 'planned');
    expect(draw.undo()).toBe(true);
    const history = vi.fn();
    const errors = vi.fn();
    draw.on('draw.historychange', history).on('draw.error', errors);
    draw.changeMode('draw_hole', { featureId });
    pointer(map, 'click', [11, 11]);
    pointer(map, 'click', [13, 11]);
    expect(done.disabled).toBe(true);
    pointer(map, 'click', [11, 13]);
    expect(done.disabled).toBe(false);
    expect(draw.finish()).toBe(false);
    expect(key(map, 'Enter')).toBe(true);
    done.click();
    pointer(map, 'contextmenu', [11, 13]);
    expect(errors.mock.calls.flat().map(({ code }) => code)).toEqual(Array(4).fill('hole_outside_polygon'));
    expect(done.disabled).toBe(false);
    expect(draw.getMode()).toBe('draw_hole');
    expect(draw.getAll().features).toEqual([parent]);

    draw.changeMode('draw_hole', { featureId });
    pointer(map, 'click', [1, 1]);
    pointer(map, 'contextmenu', [1, 1]);
    expect(draw.getMode()).toBe('direct_select');
    expect(draw.getSelectedIds()).toEqual([featureId]);
    expect(errors).toHaveBeenCalledTimes(4);
    expect(draw.canRedo()).toBe(true);
    expect(draw.canUndo()).toBe(false);
    expect(history).not.toHaveBeenCalled();
  });

  it.each([
    ['draw_point', [[1, 1]], 'Point'],
    ['draw_rectangle', [[1, 1], [5, 1], [5, 5]], 'Polygon'],
    ['draw_circle', [[4, 4], [5, 4]], 'Polygon'],
    ['draw_circle_hole', [[4, 4], [5, 4]], 'Polygon'],
  ])('commits %s on the last placement with Done disabled', (mode, points, type) => {
    const { map, draw, done, cancel } = mount();
    const inParent = mode === 'draw_circle_hole';
    if (inParent) draw.add(parent);
    draw.clearHistory().changeMode(mode, inParent ? { featureId: parent.id } : {});
    for (const point of points.slice(0, -1)) pointer(map, 'click', point);
    pointer(map, 'mousemove', points.at(-1));
    expect(done.disabled).toBe(true);
    expect(cancel.disabled).toBe(false);
    expect(draw.finish()).toBe(false);
    expect(key(map, 'Enter')).toBe(false);
    expect(draw.canUndo()).toBe(false);

    pointer(map, 'click', points.at(-1));
    const [feature] = draw.getAll().features;
    expect(feature.geometry.type).toBe(type);
    if (inParent) expect(feature.geometry.coordinates).toHaveLength(2);
    expect(draw.undo()).toBe(true);
    expect(draw.getAll().features).toEqual(inParent ? [parent] : []);
    expect(draw.canUndo()).toBe(false);
  });

  it('offers Cancel during a selection drag and resets it when the drag ends', () => {
    const { map, draw, cancel } = mount();
    const feature = { ...parent, id: 'point', geometry: { type: 'Point', coordinates: [1, 1] } };
    map.dragPan = { isEnabled: () => true, enable: vi.fn(), disable: vi.fn() };
    draw.add(feature);
    draw.clearHistory().select(feature.id);
    map.queryRenderedFeatures.mockReturnValue([{ properties: { id: feature.id } }]);
    expect(draw.cancel()).toBe(false);
    expect(cancel.disabled).toBe(true);

    pointer(map, 'mousedown', [1, 1]);
    expect(cancel.disabled).toBe(false);
    pointer(map, 'mousemove', [8, 8]);
    expect(draw.cancel()).toBe(true);
    pointer(map, 'mouseup', [8, 8]);
    expect(cancel.disabled).toBe(true);
    expect(draw.get(feature.id)).toEqual(feature);
    expect(draw.getSelectedIds()).toEqual([feature.id]);
    expect(draw.canUndo()).toBe(false);
    expect(map.dragPan.enable).toHaveBeenCalledOnce();

    pointer(map, 'mousedown', [1, 1]);
    expect(cancel.disabled).toBe(false);
    map.getCanvas().dispatchEvent(new FocusEvent('blur'));
    expect(cancel.disabled).toBe(true);
    expect(draw.canUndo()).toBe(false);
  });
});
