import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('maplibre-gl');

import { Map } from 'maplibre-gl';
import GPISDraw from '../src/index.js';

let map;
let draw;

beforeEach(() => {
  vi.clearAllMocks();
  map = new Map();
  draw = new GPISDraw({ keybindings: false }).addTo(map);
});

afterEach(() => draw.remove());

function pointer(type, lng, lat) {
  const [, listener] = map.on.mock.calls.find(([event]) => event === type);
  listener({ point: { x: lng, y: lat }, lngLat: { lng, lat }, preventDefault() {} });
}

describe('initialization', () => {
  it('creates an instance', () => expect(draw).toBeDefined());
  it('starts in simple_select mode', () => expect(draw.getMode()).toBe('simple_select'));
  it('has a numeric snapDistance', () => expect(typeof draw.snapDistance).toBe('number'));

  it.each([
    [{}, 'disabled'],
    [{ snapEnabled: true }, 'normal'],
    [{ snapMode: 'offset', snapEnabled: false }, 'offset'],
    [{ snapMode: 'offset', snapOptions: { enabled: false } }, 'disabled'],
    [{ snapOptions: { mode: 'offset', enabled: false } }, 'offset'],
  ])('sets the starting snap mode for %j to %s', (options, mode) => {
    const editor = new GPISDraw(options);
    expect(editor.snapMode).toBe(mode);
    expect(editor.snapEnabled).toBe(mode !== 'disabled');
  });
});

describe('plugins', () => {
  it('queries snap targets through the draw instance', () => {
    const snap = draw._getPlugin('snap');
    const findSnapTarget = vi.spyOn(snap, 'findSnapTarget').mockReturnValue(null);

    expect(draw.querySnapTarget({ x: 1, y: 2 }, 8, { snapMode: 'normal' })).toBeNull();
    expect(findSnapTarget).toHaveBeenCalledWith({ x: 1, y: 2 }, 8, { snapMode: 'normal' });
  });

  it('controls the snap indicator through the draw instance', () => {
    const snap = draw._getPlugin('snap');
    const setIndicator = vi.spyOn(snap, 'setIndicator');
    const clearIndicator = vi.spyOn(snap, 'clearIndicator');

    expect(draw.setSnapIndicator({ lng: 135, lat: 35 }, 'edge')).toBe(draw);
    expect(setIndicator).toHaveBeenCalledWith({ lng: 135, lat: 35 }, 'edge');
    expect(draw.clearSnapIndicator()).toBe(draw);
    expect(clearIndicator).toHaveBeenCalled();
  });
});

describe('mode switching', () => {
  it('switches to draw_polygon', () => {
    draw.changeMode('draw_polygon');
    expect(draw.getMode()).toBe('draw_polygon');
  });
  it('switches to simple_select', () => {
    draw.changeMode('simple_select');
    expect(draw.getMode()).toBe('simple_select');
  });
  it('switches to static', () => {
    draw.changeMode('static');
    expect(draw.getMode()).toBe('static');
  });
  it('does not throw on unknown mode', () => {
    expect(() => draw.changeMode('nonexistent')).not.toThrow();
  });
});

describe('geometry creation events', () => {
  it('commits a polygon with the existing draw.create payload', () => {
    const created = vi.fn();
    draw.on('draw.create', created);
    draw.changeMode('draw_polygon');
    for (const [lng, lat] of [[0, 0], [1, 0], [1, 1]]) pointer('click', lng, lat);

    expect(draw.finish()).toBe(true);

    expect(created.mock.calls[0][0].features[0]).toMatchObject({
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] },
    });
  });

  it('commits a line string with the existing draw.create payload', () => {
    const created = vi.fn();
    draw.on('draw.create', created);
    draw.changeMode('draw_line_string');
    pointer('click', 0, 0);
    pointer('click', 1, 1);

    expect(draw.finish()).toBe(true);

    expect(created.mock.calls[0][0].features[0]).toMatchObject({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] },
    });
  });

  it('commits a rectangle with the existing draw.create payload', () => {
    map.project.mockImplementation((value) => Array.isArray(value)
      ? ({ x: value[0], y: value[1] })
      : ({ x: value.lng, y: value.lat }));
    map.unproject.mockImplementation((value) => Array.isArray(value)
      ? ({ lng: value[0], lat: value[1] })
      : ({ lng: value.x, lat: value.y }));
    const created = vi.fn();
    draw.on('draw.create', created);
    draw.changeMode('draw_rectangle');
    draw.currentMode.state.vertices = [
      { screen: { x: 0, y: 0 }, lngLat: [0, 0] },
      { screen: { x: 2, y: 0 }, lngLat: [2, 0] },
      { screen: { x: 2, y: 1 }, lngLat: [2, 1] },
    ];

    draw.currentMode._finishRectangle();

    expect(created.mock.calls[0][0].features[0]).toMatchObject({
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [[[0, 0], [2, 0], [2, 1], [0, 1], [0, 0]]] },
      properties: { shapeType: 'rectangle' },
    });
  });
});

describe('feature management', () => {
  const polygon = {
    type: 'Feature',
    geometry: {
      type: 'Polygon',
      coordinates: [[[139.6917, 35.6895], [139.6927, 35.6895], [139.6927, 35.6905], [139.6917, 35.6905], [139.6917, 35.6895]]],
    },
    properties: {},
  };

  it('add() returns an id array', () => {
    const ids = draw.add(polygon);
    expect(Array.isArray(ids)).toBe(true);
    expect(typeof ids[0]).toBe('string');
  });

  it('get() retrieves a feature by id', () => {
    const [id] = draw.add(polygon);
    expect(draw.get(id)?.geometry.type).toBe('Polygon');
  });

  it('getAll() returns all added features', () => {
    draw.add(polygon);
    expect(draw.getAll().features.length).toBeGreaterThan(0);
  });

  it('delete() removes a feature', () => {
    const [id] = draw.add(polygon);
    draw.delete(id);
    // store.get() returns null for missing features
    expect(draw.get(id)).toBeNull();
  });

  it('deleteAll() removes all features', () => {
    draw.add(polygon);
    draw.add(polygon);
    draw.deleteAll();
    expect(draw.getAll().features.length).toBe(0);
  });
});

describe('polygon holes', () => {
  const polygon = {
    type: 'Feature',
    geometry: {
      type: 'Polygon',
      coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]],
    },
    properties: {},
  };

  it('adds a valid hole and deletes it', () => {
    const [id] = draw.add(polygon);
    const updates = vi.fn();
    draw.on('draw.update', updates);

    draw.changeMode('draw_hole', { featureId: id });
    for (const [lng, lat] of [[2, 2], [2, 4], [4, 4], [4, 2]]) pointer('click', lng, lat);
    expect(draw.finish()).toBe(true);

    expect(draw.get(id).geometry.coordinates).toHaveLength(2);
    expect(draw.getMode()).toBe('direct_select');
    expect(updates.mock.calls[0][0].action).toBe('add_hole');
    expect(draw.removeHole(id, 0)).toBe(true);
    expect(draw.get(id).geometry.coordinates).toHaveLength(1);
    expect(draw.removeHole(id, 0)).toBe(false);
  });

  const square = (x, y) => [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1], [x, y]];

  it('removes the chosen hole, not the last one', () => {
    const [id] = draw.add({
      ...polygon,
      geometry: { type: 'Polygon', coordinates: [polygon.geometry.coordinates[0], square(1, 1), square(4, 4), square(7, 7)] },
    });

    expect(draw.removeHole(id, 1)).toBe(true);
    expect(draw.get(id).geometry.coordinates.slice(1)).toEqual([square(1, 1), square(7, 7)]);
    expect(draw.removeHole(id, 2)).toBe(false);
  });

  it('numbers MultiPolygon holes across parts and removes only the chosen part ring', () => {
    const [id] = draw.add({
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'MultiPolygon',
        coordinates: [
          [polygon.geometry.coordinates[0], square(1, 1)],
          [[[20, 0], [30, 0], [30, 10], [20, 10], [20, 0]], square(21, 1), square(24, 4)],
        ],
      },
    });

    draw.setHoleMarkers(id, 2);
    const labels = draw._holeMarkerFeatures().filter((f) => f.properties.meta === 'hole-label');
    expect(labels.map((f) => f.properties.label)).toEqual(['1', '2', '3']);
    expect(labels[2].properties.selected).toBe(true);
    expect(labels[2].geometry.coordinates).toEqual([24.5, 4.5]);

    expect(draw.removeHole(id, 1)).toBe(true);
    expect(draw.get(id).geometry.coordinates[0]).toEqual([polygon.geometry.coordinates[0], square(1, 1)]);
    expect(draw.get(id).geometry.coordinates[1].slice(1)).toEqual([square(24, 4)]);
  });

  it('renders numbered hole markers without adding them to the feature store', () => {
    const [id] = draw.add({
      ...polygon,
      geometry: { type: 'Polygon', coordinates: [polygon.geometry.coordinates[0], square(1, 1), square(4, 4)] },
    });

    draw.setHoleMarkers(id, 1);
    const markers = draw._holeMarkerFeatures();
    expect(markers.filter((f) => f.properties.meta === 'hole-label').map((f) => [f.properties.label, f.properties.selected]))
      .toEqual([['1', false], ['2', true]]);
    expect(markers.find((f) => f.properties.meta === 'hole-selected').geometry.coordinates).toEqual(square(4, 4));
    expect(markers.every((f) => f.id === undefined && f.properties.id === undefined)).toBe(true);
    expect(draw.getAll().features).toHaveLength(1);

    draw.setHoleMarkers(null);
    expect(draw._holeMarkerFeatures()).toEqual([]);
  });

  it('adds a rectangle as a hole without replacing the target polygon', () => {
    map.project.mockImplementation((value) => Array.isArray(value)
      ? ({ x: value[0], y: value[1] })
      : ({ x: value.lng, y: value.lat }));
    map.unproject.mockImplementation((value) => Array.isArray(value)
      ? ({ lng: value[0], lat: value[1] })
      : ({ lng: value.x, lat: value.y }));
    const [id] = draw.add(polygon);
    const updates = vi.fn();
    const creates = vi.fn();
    draw.on('draw.update', updates);
    draw.on('draw.create', creates);

    draw.changeMode('draw_rectangle', { featureId: id });
    draw.currentMode.state.vertices = [
      { screen: { x: 2, y: 2 }, lngLat: [2, 2] },
      { screen: { x: 4, y: 2 }, lngLat: [4, 2] },
      { screen: { x: 4, y: 4 }, lngLat: [4, 4] },
    ];
    draw.currentMode._updatePreview();
    expect(draw.currentMode.toDisplayFeatures()[0].properties.holeDraft).toBe(true);
    draw.currentMode._finishRectangle();

    expect(draw.getAll().features).toHaveLength(1);
    expect(draw.get(id).geometry.coordinates).toHaveLength(2);
    expect(draw.getMode()).toBe('direct_select');
    expect(updates.mock.calls[0][0].action).toBe('add_hole');
    expect(creates).not.toHaveBeenCalled();
  });

  it('rejects a hole outside the polygon without changing it', () => {
    const [id] = draw.add(polygon);
    const errors = vi.fn();
    draw.on('draw.error', errors);
    draw.changeMode('draw_hole', { featureId: id });
    for (const [lng, lat] of [[20, 20], [20, 21], [21, 21], [21, 20]]) pointer('click', lng, lat);
    expect(draw.finish()).toBe(false);

    expect(draw.get(id).geometry.coordinates).toHaveLength(1);
    expect(draw.getMode()).toBe('draw_hole');
    expect(errors.mock.calls[0][0].code).toBe('hole_outside_polygon');
  });

  it('previews and adds a circular hole to the existing Polygon', () => {
    const [id] = draw.add(polygon);
    const updates = vi.fn();
    const creates = vi.fn();
    draw.on('draw.update', updates);
    draw.on('draw.create', creates);
    draw.changeMode('draw_circle_hole', { featureId: id });

    pointer('click', 5, 5);
    pointer('mousemove', 6, 5);
    expect(draw.get(id).geometry).toEqual(polygon.geometry);
    pointer('click', 6, 5);

    const feature = draw.get(id);
    const [outer, hole] = feature.geometry.coordinates;
    expect(outer).toEqual(polygon.geometry.coordinates[0]);
    expect(hole).toHaveLength(65);
    expect(hole[0]).toEqual(hole.at(-1));
    expect(draw.getAll().features).toEqual([feature]);
    expect(draw.getMode()).toBe('direct_select');
    expect(updates).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: 'add_hole', features: [feature] }));
    expect(creates).not.toHaveBeenCalled();
  });

  it('rejects a radius that crosses the outer ring or an existing hole and accepts a smaller one', () => {
    const [id] = draw.add({
      ...polygon,
      geometry: { type: 'Polygon', coordinates: [polygon.geometry.coordinates[0], square(7, 4)] },
    });
    const errors = vi.fn();
    draw.on('draw.error', errors);
    draw.changeMode('draw_circle_hole', { featureId: id });

    pointer('click', 5, 5);
    pointer('click', 11, 5);
    pointer('click', 8, 5);
    expect(errors.mock.calls.map(([event]) => event.code)).toEqual(['hole_outside_polygon', 'hole_overlaps_hole']);
    expect(draw.get(id).geometry.coordinates).toHaveLength(2);

    pointer('click', 6, 5);
    expect(draw.get(id).geometry.coordinates).toHaveLength(3);
  });

  it('cancels a circular hole draft and keeps the selected polygon', () => {
    const [id] = draw.add(polygon);
    draw.changeMode('draw_circle_hole', { featureId: id });
    pointer('click', 5, 5);
    pointer('contextmenu', 6, 5);

    expect(draw.get(id).geometry).toEqual(polygon.geometry);
    expect(draw.getSelectedIds()).toEqual([id]);
    expect(draw.getMode()).toBe('direct_select');
  });
});

describe('snap controls', () => {
  it('updates snap settings as one option group', () => {
    draw.setSnapOptions({ mode: 'offset', targets: 'vertices', distance: 20 });
    expect(draw.snapMode).toBe('offset');
    expect(draw.snapEnabled).toBe(true);
    expect(draw.snapTargets).toBe('vertices');
    expect(draw.snapDistance).toBe(20);
  });

  it('setSnapMode normal sets snapMode and snapEnabled=true', () => {
    draw.setSnapMode('normal');
    expect(draw.snapMode).toBe('normal');
    expect(draw.snapEnabled).toBe(true);
  });

  it('setSnapMode offset sets snapMode to offset', () => {
    draw.setSnapMode('offset');
    expect(draw.snapMode).toBe('offset');
    expect(draw.snapEnabled).toBe(true);
  });

  it('setSnapMode disabled sets snapMode and snapEnabled=false', () => {
    draw.setSnapMode('disabled');
    expect(draw.snapMode).toBe('disabled');
    expect(draw.snapEnabled).toBe(false);
  });

  it('setSnapMode with invalid value falls back to normal', () => {
    draw.setSnapMode('invalid');
    expect(draw.snapMode).toBe('normal');
  });

  it('setSnapEnabled(false) sets snapMode to disabled', () => {
    draw.setSnapEnabled(false);
    expect(draw.snapEnabled).toBe(false);
    expect(draw.snapMode).toBe('disabled');
  });

  it('setSnapEnabled(true) restores snapMode to normal when previously disabled', () => {
    draw.setSnapMode('disabled');
    draw.setSnapEnabled(true);
    expect(draw.snapEnabled).toBe(true);
    expect(draw.snapMode).toBe('normal');
  });

  it('setSnapEnabled(true) preserves offset snapMode', () => {
    draw.setSnapMode('offset');
    draw.setSnapEnabled(true);
    expect(draw.snapMode).toBe('offset');
  });
});

describe('grouped display configuration', () => {
  it('updates guide settings and notifies the active mode', () => {
    const onGuideOptionsChange = vi.fn();
    draw.currentMode.onGuideOptionsChange = onGuideOptionsChange;

    draw.setGuideOptions({
      enabled: true,
      tolerance: 10,
      style: { color: '#123456', lineType: 'dotted', lineWidth: 3 },
    });

    expect(draw.axisGuidesEnabled).toBe(true);
    expect(draw.axisGuideTolerance).toBe(10);
    expect(draw.axisGuideStyle).toEqual({ color: '#123456', lineType: 'dotted', lineWidth: 3 });
    expect(onGuideOptionsChange).toHaveBeenCalledOnce();
  });

  it('updates measurement settings and notifies the active mode', () => {
    const onMeasurementOptionsChange = vi.fn();
    draw.currentMode.onMeasurementOptionsChange = onMeasurementOptionsChange;

    draw.setMeasurementOptions({ showAngle: false, showEdgeLength: true, edgeLengthUnit: 'km' });

    expect(draw.measurements.getSettings()).toEqual({
      showAngle: false,
      showEdgeLength: true,
      edgeLengthUnit: 'km',
    });
    expect(onMeasurementOptionsChange).toHaveBeenCalledOnce();
  });
});

describe('single feature mode', () => {
  it('getSingleFeatureMode returns false by default', () => {
    expect(draw.getSingleFeatureMode()).toBe(false);
  });

  it('setSingleFeatureMode enables single feature mode', () => {
    draw.setSingleFeatureMode(true);
    expect(draw.getSingleFeatureMode()).toBe(true);
  });

  it('setSingleFeatureMode disables single feature mode', () => {
    draw.setSingleFeatureMode(true);
    draw.setSingleFeatureMode(false);
    expect(draw.getSingleFeatureMode()).toBe(false);
  });
});

describe('trash', () => {
  const polygon = {
    type: 'Feature',
    geometry: {
      type: 'Polygon',
      coordinates: [[[139.6917, 35.6895], [139.6927, 35.6895], [139.6927, 35.6905], [139.6917, 35.6905], [139.6917, 35.6895]]],
    },
    properties: {},
  };

  it('trash deletes selected features', () => {
    const [id] = draw.add(polygon);
    draw.select(id);
    draw.trash();
    expect(draw.get(id)).toBeNull();
  });

  it('trash is a no-op when nothing is selected', () => {
    draw.add(polygon);
    expect(() => draw.trash()).not.toThrow();
  });
});

describe('events', () => {
  const polygon = {
    type: 'Feature',
    geometry: {
      type: 'Polygon',
      coordinates: [[[139.6917, 35.6895], [139.6927, 35.6895], [139.6927, 35.6905], [139.6917, 35.6905], [139.6917, 35.6895]]],
    },
    properties: {},
  };

  it('fires draw.delete when a feature is deleted', () => {
    const cb = vi.fn();
    draw.on('draw.delete', cb);
    const [id] = draw.add(polygon);
    draw.delete(id);
    expect(cb).toHaveBeenCalledOnce();
    expect(cb.mock.calls[0][0]).toMatchObject({ type: 'draw.delete' });
  });

  it('fires draw.delete when deleteAll() removes features', () => {
    const cb = vi.fn();
    draw.on('draw.delete', cb);
    draw.add(polygon);
    draw.deleteAll();
    expect(cb).toHaveBeenCalledOnce();
  });

  it('does not fire draw.delete when deleting a non-existent feature', () => {
    const cb = vi.fn();
    draw.on('draw.delete', cb);
    draw.delete('does-not-exist');
    expect(cb).not.toHaveBeenCalled();
  });

  it('fires draw.modechange when mode changes', () => {
    const cb = vi.fn();
    draw.on('draw.modechange', cb);
    draw.changeMode('draw_polygon');
    expect(cb).toHaveBeenCalledOnce();
    expect(cb.mock.calls[0][0]).toMatchObject({ type: 'draw.modechange', mode: 'draw_polygon' });
  });

  it('fires draw.selectionchange when select() is called', () => {
    const cb = vi.fn();
    draw.on('draw.selectionchange', cb);
    const [id] = draw.add(polygon);
    draw.select(id);
    expect(cb).toHaveBeenCalledOnce();
    expect(cb.mock.calls[0][0]).toMatchObject({ type: 'draw.selectionchange' });
  });
});
