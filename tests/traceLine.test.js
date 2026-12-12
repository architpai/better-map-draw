import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('maplibre-gl');

import { Map as MapLibreMap } from 'maplibre-gl';
import GPISDraw from '../src/index.js';
import { projectMercatorLatitude, RADIANS_PER_DEGREE, unprojectMercatorLatitude } from '../src/utils/webMercator.js';

const collection = (...features) => ({ type: 'FeatureCollection', features });
const feature = (type, coordinates, id) => ({
  type: 'Feature', ...(id === undefined ? {} : { id }), properties: {}, geometry: { type, coordinates },
});
const line = (coordinates, id) => feature('LineString', coordinates, id);
const ring = [[0, 0, 4], [2, 0, 5], [2, 2, 6], [0, 2, 7], [0, 0, 4]];
const attached = [];

function editor(options = {}) {
  const map = new MapLibreMap();
  const canvas = map.getCanvas();
  const container = document.createElement('div');
  canvas.tabIndex = 0;
  container.append(canvas);
  document.body.append(container);
  map.getContainer.mockReturnValue(container);
  map.project.mockImplementation(([lng, lat]) => ({ x: lng * 100, y: -projectMercatorLatitude(lat) / RADIANS_PER_DEGREE * 100 }));
  map.unproject.mockImplementation(([x, y]) => ({ lng: x / 100, lat: unprojectMercatorLatitude(-y / 100 * RADIANS_PER_DEGREE) }));
  const listeners = new Map();
  map.on.mockImplementation((type, listener) => {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(listener);
  });
  map.off.mockImplementation((type, listener) => listeners.get(type)?.delete(listener));
  const emit = (type, event = { type }) => {
    for (const listener of [...(listeners.get(type) ?? [])]) listener(event);
  };
  const pointer = (type, position) => emit(type, {
    point: map.project(position), lngLat: { lng: 0, lat: 0 }, preventDefault() {},
  });
  const draw = new GPISDraw({ sourcePrefix: 'trace-test', ...options }).addTo(map).changeMode('draw_trace_line');
  const errors = vi.fn();
  draw.on('draw.error', errors);
  attached.push(draw);
  return {
    draw, map, canvas, errors, emit,
    pick: position => pointer('click', position),
    hover: position => pointer('mousemove', position),
    preview: () => {
      const source = map.getSource('trace-test');
      return (source.setData.mock.lastCall?.[0] ?? source.data).features
        .find(({ properties }) => properties.meta === 'trace-preview')?.geometry.coordinates;
    },
    reloadStyle: () => {
      for (const id of ['trace-test', 'trace-test-placement-anchor']) map.removeSource(id);
      emit('styledata');
    },
  };
}

afterEach(() => {
  for (const draw of attached.splice(0)) draw.remove();
  document.body.replaceChildren();
});

describe('Trace boundary', () => {
  it.each([false, true])('traces one MultiLineString member in either pick order (reverse=%s)', reverse => {
    const { draw, pick, preview } = editor();
    const positions = [[0, 0, 7], [1, 2, 8], [2, 2, 9]];
    const other = [[1, 4], [2, 4]];
    draw.add(feature('MultiLineString', [other, positions], 'route'));
    const expected = reverse ? [...positions].reverse() : positions;

    pick(expected[0]);
    expect(draw.getActionState()).toEqual({ canFinish: false, canCancel: true, placement: 'trace_end' });
    pick(other[0]);
    pick(expected[0]);
    expect(draw.getActionState().placement).toBe('trace_end');
    pick(expected[2]);
    expect(draw.getActionState()).toEqual({ canFinish: true, canCancel: true });
    expect(preview()).toEqual(expected);
    expect(draw.reverseTrace()).toBe(false);
    expect(draw.finish()).toBe(true);
    expect(draw.getAll().features.at(-1).geometry.coordinates).toEqual(expected);
  });

  it('derives edge anchors and shared ordinates in Mercator from the activation point', () => {
    const { draw, map, pick, hover, preview } = editor();
    // Perspective changes the relationship between the screen and Mercator fractions.
    map.project.mockImplementation(([lng, lat]) => {
      const y = projectMercatorLatitude(lat);
      const perspective = 1 + y * 0.8;
      return { x: lng * RADIANS_PER_DEGREE * 600 / perspective, y: y * 600 / perspective };
    });
    map.unproject.mockImplementation(([x, y]) => {
      const perspective = 1 / (1 - y * 0.8 / 600);
      return { lng: x * perspective / 600 / RADIANS_PER_DEGREE, lat: unprojectMercatorLatitude(y * perspective / 600) };
    });
    const coordinates = [[0, 35, 10, 300, 7], [30, 55, 50, 200], [60, 75, 90]];
    const first = [7.5, unprojectMercatorLatitude(0.75 * projectMercatorLatitude(35) + 0.25 * projectMercatorLatitude(55))];
    const second = [45, unprojectMercatorLatitude(0.5 * (projectMercatorLatitude(55) + projectMercatorLatitude(75)))];
    draw.add(line(coordinates, 'elevation'));

    pick(first);
    hover(coordinates[2]);
    pick(second);
    const reviewed = preview();
    expect(reviewed).toHaveLength(3);
    expect(reviewed[0]).toHaveLength(4);
    [...first, 20, 275].forEach((value, index) => expect(reviewed[0][index]).toBeCloseTo(value, 10));
    expect(reviewed[1]).toEqual(coordinates[1]);
    expect(reviewed[2]).toHaveLength(3);
    [...second, 70].forEach((value, index) => expect(reviewed[2][index]).toBeCloseTo(value, 10));

    hover(coordinates[0]);
    pick(coordinates[2]);
    expect(preview()).toEqual(reviewed);
    expect(draw.finish()).toBe(true);
    expect(draw.getAll().features.at(-1).geometry.coordinates).toEqual(reviewed);
  });

  it('keeps edge anchors on the supplied longitude world at the dateline', () => {
    const { draw, pick, preview } = editor();
    draw.add(line([[179, 5, 2], [180, 5, 4], [181, 5, 6]], 'dateline'));
    pick([179.5, 5]);
    pick([-179.5, 5]);
    expect(draw.getActionState().placement).toBe('trace_end');
    pick([180.5, 5]);
    expect(preview()).toEqual([[179.5, 5, 3], [180, 5, 4], [180.5, 5, 5]]);
  });

  it('keeps forward order on ring ties and emits changes for Other route', () => {
    const { draw, pick, preview } = editor();
    const actions = vi.fn();
    draw.on('draw.actionchange', actions);
    draw.add(feature('Polygon', [ring], 'shell'));
    pick(ring[0]);
    pick(ring[2]);
    expect(preview()).toEqual(ring.slice(0, 3));
    expect(draw.getActionState()).toEqual({ canFinish: true, canCancel: true, traceDirection: 'forward' });
    actions.mockClear();

    expect(draw.reverseTrace()).toBe(true);
    expect(preview()).toEqual([ring[0], ring[3], ring[2]]);
    expect(actions).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ canFinish: true, traceDirection: 'reverse' }));
    expect(draw.reverseTrace()).toBe(true);
    expect(draw.getActionState().traceDirection).toBe('forward');
    expect(preview()).toEqual(ring.slice(0, 3));
  });

  it('locks a single MultiPolygon hole and chooses its shorter Mercator arc', () => {
    const { draw, pick, preview } = editor();
    const hole = [[0, 60, 2], [2, 64, 6], [4, 60, 12], [2, 56, 8], [0, 60, 2]];
    const shell = [[-1, 55], [5, 55], [5, 65], [-1, 65], [-1, 55]];
    draw.add(feature('MultiPolygon', [[ring], [shell, hole]], 'polygons'));
    pick(hole[0]);
    pick(shell[1]);
    expect(draw.getActionState().placement).toBe('trace_end');
    pick(hole[2]);
    expect(draw.getActionState().traceDirection).toBe('reverse');
    expect(preview()).toEqual([hole[0], hole[3], hole[2]]);
  });

  it('counts the closing segment once when an anchor is on it', () => {
    const { draw, pick, preview } = editor();
    const halfLat = unprojectMercatorLatitude(projectMercatorLatitude(2) / 2);
    draw.add(feature('Polygon', [ring], 'shell'));
    pick([0, halfLat]);
    pick(ring[1]);
    expect(draw.getActionState().traceDirection).toBe('forward');
    expect(preview()[0][0]).toBe(0);
    expect(preview()[0][1]).toBeCloseTo(halfLat, 12);
    expect(preview()[0][2]).toBeCloseTo(5.5, 12);
    expect(preview().slice(1)).toEqual([ring[0], ring[1]]);
    draw.reverseTrace();
    expect(preview().slice(1)).toEqual([ring[3], ring[2], ring[1]]);
  });

  it('skips degenerate paths and coincident picks while retaining intervening source ordinates', () => {
    const { draw, pick, preview } = editor();
    draw.add(line([[0, 0, 99], [0, 0, 100]], 'degenerate'));
    pick([0, 0]);
    expect(draw.getActionState().placement).toBeUndefined();

    const source = [[0, 0, 1], [1, 0, 2], [1, 0, 3], [2, 0, 4]];
    draw.add(line(source, 'source'));
    pick(source[0]);
    pick(source[0]);
    expect(draw.getActionState().placement).toBe('trace_end');
    pick(source[3]);
    expect(preview()).toEqual(source);
  });

  it('uses the snap radius and vertex ranking with stored paths ahead of app references on ties', () => {
    const reference = line([[0, 0, 9], [1, 0, 10]], 'tied');
    const { draw, pick, preview, errors } = editor({
      snapOptions: { mode: 'offset', targets: 'vertices', distance: 4, referenceFeatures: collection(reference) },
    });
    draw.add(line([[0, 0, 1], [1, 0, 2]], 'stored'));
    pick([0, 0.05]);
    expect(draw.getActionState().placement).toBeUndefined();
    draw.setSnapOptions({ distance: 12 });
    pick([0.03, 0.08]);
    draw.setSnapOptions({ referenceFeatures: null });
    pick([0.5, 0.01]);
    expect(preview()).toEqual([[0, 0, 1], [0.5, 0, 1.5]]);
    expect(errors).not.toHaveBeenCalled();
  });

  it('ignores fragment queries, grid nodes, and other paths at crossings', () => {
    const { draw, map, pick, preview } = editor({
      snapQueryLayers: () => ['fragment'],
      snapOptions: { enabled: true, intersections: true, grid: { spacingMeters: 100 } },
    });
    map.addLayer({ id: 'fragment', type: 'line', source: 'host' });
    map.queryRenderedFeatures.mockReturnValue([line([[0, -1], [0, 1]])]);
    pick([0, 0]);
    expect(draw.getActionState().placement).toBeUndefined();
    draw.add(collection(line([[0, 0], [1, 0]], 'horizontal'), line([[0.5, -1], [0.5, 1]], 'crossing')));
    pick([0, 0]);
    pick([0.54, 0.01]);
    expect(preview()).toEqual([[0, 0], [0.54, 0]]);
    expect(map.queryRenderedFeatures).not.toHaveBeenCalled();
  });

  it.each([undefined, 'duplicate'])('locks an app feature slot at ID %s and uses the owned snapshot', id => {
    const other = line([[0, 0, 1], [2, 0, 2]], id);
    const target = line([[0, 2, 3], [2, 2, 4]], id);
    const references = collection(other, target);
    const { draw, pick, preview } = editor({ snapOptions: { referenceFeatures: references } });
    target.geometry.coordinates[0][2] = 99;

    pick([0, 2]);
    references.features.reverse();
    pick([2, 0]);
    expect(draw.getActionState().placement).toBe('trace_end');
    pick([2, 2]);
    expect(preview()).toEqual([[0, 2, 3], [2, 2, 4]]);
  });

  it.each(['replace', 'clear'])('invalidates a locked app snapshot on %s', operation => {
    const references = collection(line([[0, 0], [1, 0]]));
    const { draw, pick, preview, errors } = editor({ snapOptions: { referenceFeatures: references } });
    pick([0, 0]);
    pick([1, 0]);
    expect(preview()).toBeDefined();
    draw.setSnapOptions({ referenceFeatures: operation === 'replace' ? references : null });
    expect(preview()).toBeUndefined();
    expect(draw.getMode()).toBe('simple_select');
    expect(draw.finish()).toBe(false);
    expect(errors).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'trace_source_changed' }));
    expect(draw.canUndo()).toBe(false);
  });

  it('locks a stored feature by typed ID and feature identity even when the geometry object is reused', () => {
    const { draw, pick, errors } = editor();
    const coordinates = [[0, 0], [1, 0]];
    draw.add(collection(line(coordinates, 1), line(coordinates, '1')));
    pick([0, 0]);
    draw.add(draw.get('1'));
    expect(draw.getActionState().placement).toBe('trace_end');
    draw.add(draw.get(1));
    expect(draw.getActionState().placement).toBeUndefined();
    expect(errors).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'trace_source_changed' }));
  });

  it('rejects a deleted source before rendering its old review', () => {
    const { draw, pick, preview, errors } = editor();
    draw.add(line([[0, 0], [1, 0]], 'source'));
    pick([0, 0]);
    pick([1, 0]);
    draw.delete('source');
    expect(preview()).toBeUndefined();
    expect(draw.finish()).toBe(false);
    expect(errors).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'trace_source_changed' }));
  });

  it.each(['activation', 'finish', 'style'])('checks in-place source edits before %s', boundary => {
    const { draw, pick, preview, errors, reloadStyle } = editor();
    draw.add(line([[0, 0, 1], [1, 0, 2], [2, 0, 3]], 'source'));
    draw.clearHistory();
    pick([0, 0]);
    if (boundary !== 'activation') pick([2, 0]);
    draw.get('source').geometry.coordinates[1][2] = 5;
    if (boundary === 'activation') pick([2, 0]);
    else if (boundary === 'style') reloadStyle();
    else expect(draw.finish()).toBe(false);

    expect(preview()).toBeUndefined();
    expect(draw.getMode()).toBe('simple_select');
    expect(draw.finish()).toBe(false);
    expect(errors).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'trace_source_changed' }));
    expect(draw.canUndo()).toBe(false);
  });

  it('detects replacing a geometry or moving a ring to another slot', () => {
    const { draw, pick, errors } = editor();
    const offsetRing = ring.map(([x, y, z]) => [x + 4, y, z]);
    draw.add(feature('MultiPolygon', [[ring], [offsetRing]], 'source'));
    pick([4, 0]);
    draw.get('source').geometry.coordinates.reverse();
    pick([6, 0]);
    expect(errors).toHaveBeenCalledTimes(1);

    draw.changeMode('draw_trace_line');
    pick([4, 0]);
    draw.store.update('source', { geometry: { ...draw.get('source').geometry } });
    expect(draw.finish()).toBe(false);
    expect(errors).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])('commits one undoable line (singleFeatureMode=%s)', singleFeatureMode => {
    const { draw, pick, errors, preview } = editor({ singleFeatureMode });
    draw.add(feature('Polygon', [ring], 'source'));
    draw.clearHistory();
    const before = structuredClone(draw.getAll());
    const create = vi.fn(() => draw.finish());
    draw.on('draw.create', create);
    pick(ring[0]);
    pick(ring[2]);
    draw.reverseTrace();
    const reviewed = preview();
    expect(draw.canUndo()).toBe(false);
    expect(draw.finish()).toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveReturnedWith(false);
    expect(errors).not.toHaveBeenCalled();
    const after = draw.getAll();
    expect(after.features).toHaveLength(singleFeatureMode ? 1 : 2);
    expect(after.features.at(-1).geometry.coordinates).toEqual(reviewed);
    expect(draw.getMode()).toBe(singleFeatureMode ? 'direct_select' : 'simple_select');
    expect(draw.undo()).toBe(true);
    expect(draw.getAll()).toEqual(before);
    expect(draw.canUndo()).toBe(false);
    expect(draw.redo()).toBe(true);
    expect(draw.getAll()).toEqual(after);
  });

  it.each(['Cancel', 'Escape', 'mode change', 'detach'])('discards review on %s', action => {
    const { draw, map, canvas, pick, errors } = editor();
    draw.add(line([[0, 0], [1, 0]], 'source'));
    draw.clearHistory();
    pick([0, 0]);
    pick([1, 0]);
    if (action === 'Cancel') expect(draw.cancel()).toBe(true);
    if (action === 'Escape') {
      canvas.focus();
      canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    }
    if (action === 'mode change') draw.changeMode('draw_point');
    if (action === 'detach') draw.remove().addTo(map);
    expect(draw.finish()).toBe(false);
    expect(draw.getAll().features.map(({ id }) => id)).toEqual(['source']);
    expect(draw.canUndo()).toBe(false);
    expect(errors).not.toHaveBeenCalled();
  });

  it('accepts anchors while the map uses flat Mercator', () => {
    const { draw, map, pick } = editor();
    draw.add(line([[0, 0], [1, 0]], 'source'));
    map.getProjection.mockReturnValue({ type: 'globe' });
    pick([0, 0]);
    expect(draw.getActionState().placement).toBeUndefined();
    map.getProjection.mockReturnValue({ type: 'mercator' });
    map.getTerrain.mockReturnValue({ source: 'terrain' });
    pick([0, 0]);
    expect(draw.getActionState().placement).toBeUndefined();
    map.getTerrain.mockReturnValue(null);
    pick([0, 0]);
    expect(draw.getActionState().placement).toBe('trace_end');
  });
});
