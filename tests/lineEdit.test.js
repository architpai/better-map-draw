import { describe, it, expect, beforeEach } from 'vitest';
import { FeatureStore } from '../src/core/FeatureStore.js';
import { SelectionManager } from '../src/core/SelectionManager.js';
import { VertexPlugin } from '../src/plugins/VertexPlugin.js';

// Unit-test the VertexPlugin geometry mutators directly against a fake draw/map,
// focusing on the new LineString branches (flat coords, no ring closure, min 2)
// and splitLineAtPoint. The engine is excluded from coverage; these guard the
// most intricate hand-written geometry logic regardless.

function makeFakeDraw({ singleFeatureMode = false } = {}) {
  const store = new FeatureStore();
  const fire = [];
  const fakeMap = {
    // simple linear projection so closestPointOnSegment works deterministically
    project: ([lng, lat]) => ({ x: lng * 100, y: lat * 100 }),
    unproject: ([x, y]) => ({ lng: x / 100, lat: y / 100 }),
    getSource: () => null,
    addSource: () => {},
    getLayer: () => null,
    addLayer: () => {},
  };
  const draw = {
    map: fakeMap,
    options: { singleFeatureMode },
    store,
    selection: new SelectionManager(),
    get: (id) => store.get(id),
    _render: () => {},
    changeMode: () => {},
    _getPlugin: () => null,
    events: { fire: (type, data) => fire.push({ type, data }) },
    snapMode: 'disabled',
    snapEnabled: false,
  };
  return { draw, features: store.features, fire };
}

function lineFeature(id, coords) {
  return { type: 'Feature', id, properties: { gsi_id: 'K1' }, geometry: { type: 'LineString', coordinates: coords } };
}

describe('VertexPlugin — LineString editing', () => {
  let plugin, draw, features;
  beforeEach(() => {
    const f = makeFakeDraw();
    draw = f.draw; features = f.features;
    plugin = new VertexPlugin();
    plugin.initialize(draw);
    features.set('L', lineFeature('L', [[0, 0], [1, 1], [2, 2]]));
  });

  it('updateVertexPosition moves one vertex without touching the endpoints (no ring closure)', () => {
    plugin.updateVertexPosition('L', '0.1', 5, 5);
    const c = features.get('L').geometry.coordinates;
    expect(features.get('L').geometry.type).toBe('LineString');
    expect(c[0]).toEqual([0, 0]);
    expect(c[1]).toEqual([5, 5]);
    expect(c[2]).toEqual([2, 2]); // last vertex is NOT mirrored to the first
  });

  it('insertVertex splices into the flat array (stays open)', () => {
    const ok = plugin.insertVertex('L', '0.0', 9, 9);
    expect(ok).toBe(true);
    const c = features.get('L').geometry.coordinates;
    expect(c).toHaveLength(4);
    expect(c[1]).toEqual([9, 9]);
  });

  it('deleteVertex removes a vertex but refuses to drop below 2', () => {
    expect(plugin.deleteVertex('L', '0.1')).toBe(true);
    expect(features.get('L').geometry.coordinates).toHaveLength(2);
    // now only 2 left → further delete is blocked
    expect(plugin.deleteVertex('L', '0.1')).toBe(false);
    expect(features.get('L').geometry.coordinates).toHaveLength(2);
  });

  it('splitLineAtPoint splits into two LineStrings sharing the split point', () => {
    const ids = plugin.splitLineAtPoint('L', 1, 1);
    expect(Array.isArray(ids)).toBe(true);
    expect(ids).toHaveLength(2);
    expect(features.has('L')).toBe(false); // original removed
    expect(ids.map(id => features.get(id).geometry.coordinates)).toEqual([
      [[0, 0], [1, 1]], [[1, 1], [1, 1], [2, 2]],
    ]);
  });

  it('uses the unprojected cut on a closed 3D line with numeric ID zero', () => {
    const start = [0, 0, 10];
    const next = [2, 2, 20];
    const corner = [4, 2, 30];
    const original = lineFeature(0, [start, next, corner, start]);
    const other = lineFeature('0', [[0, 0], [1, 0]]);
    features.set(original.id, original);
    features.set(other.id, other);
    draw.map.project = ([lng, lat]) => ({ x: lng, y: lat ** 2 });
    draw.map.unproject = ([x, y]) => ({ lng: x, lat: Math.sqrt(y) });

    const cut = [0.5, 1];
    const ids = plugin.splitLineAtPoint(0, ...cut);

    expect(ids.map(id => features.get(id))).toEqual([
      lineFeature(ids[0], [start, cut]),
      lineFeature(ids[1], [cut, next, corner, start]),
    ]);
    expect(features.has(0)).toBe(false);
    expect(features.get('0')).toEqual(other);
  });

  it('splitLineAtPoint preserves both halves while restoring singleFeatureMode', () => {
    const f = makeFakeDraw({ singleFeatureMode: true });
    const singleModeDraw = f.draw;
    const singleModePlugin = new VertexPlugin();
    singleModePlugin.initialize(singleModeDraw);
    f.features.set('L', lineFeature('L', [[0, 0], [1, 1], [2, 2]]));

    const ids = singleModePlugin.splitLineAtPoint('L', 1, 1);
    expect(ids).toHaveLength(2);
    expect(singleModeDraw.options.singleFeatureMode).toBe(true);
    expect([...f.features.values()].filter((l) => l.geometry.type === 'LineString')).toHaveLength(2);
  });

  it('splitLineAtPoint returns null for a non-LineString', () => {
    features.set('P', { type: 'Feature', id: 'P', properties: {}, geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] } });
    expect(plugin.splitLineAtPoint('P', 0.5, 0.5)).toBeNull();
  });

  it('updateVertexPosition still closes a Polygon ring (regression guard)', () => {
    features.set('Q', { type: 'Feature', id: 'Q', properties: {}, geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] } });
    plugin.updateVertexPosition('Q', '0.0', 9, 9);
    const ring = features.get('Q').geometry.coordinates[0];
    expect(ring[0]).toEqual([9, 9]);
    expect(ring[ring.length - 1]).toEqual([9, 9]); // closing vertex mirrored
  });
});
