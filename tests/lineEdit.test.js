import { describe, it, expect, beforeEach } from 'vitest';
import { VertexPlugin } from '../src/plugins/VertexPlugin.js';

// Unit-test the VertexPlugin geometry mutators directly against a fake draw/map,
// focusing on the new LineString branches (flat coords, no ring closure, min 2)
// and splitLineAtPoint. The engine is excluded from coverage; these guard the
// most intricate hand-written geometry logic regardless.

function makeFakeDraw({ singleFeatureMode = false } = {}) {
  const features = new Map();
  let idc = 1;
  const fire = [];
  const fakeMap = {
    // simple linear projection so closestPointOnSegment works deterministically
    project: ([lng, lat]) => ({ x: lng * 100, y: lat * 100 }),
    unproject: ({ x, y }) => ({ lng: x / 100, lat: y / 100 }),
    getSource: () => null,
    addSource: () => {},
    getLayer: () => null,
    addLayer: () => {},
  };
  const draw = {
    map: fakeMap,
    options: { singleFeatureMode },
    store: {
      features,
      update: (id, update) => features.set(id, { ...features.get(id), ...update }),
    },
    get: (id) => features.get(id) || null,
    add: (f) => {
      if (draw.options.singleFeatureMode && features.size > 0) features.clear();
      const id = f.id || `id${idc++}`;
      features.set(id, { ...f, id });
      return [id];
    },
    delete: (id) => { features.delete(id); },
    _render: () => {},
    changeMode: () => {},
    _getPlugin: () => null,
    events: { fire: (type, data) => fire.push({ type, data }) },
    snapMode: 'disabled',
    snapEnabled: false,
  };
  return { draw, features, fire };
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
    const lines = [...features.values()].filter((f) => f.geometry.type === 'LineString');
    expect(lines).toHaveLength(2);
    // every produced half is a valid (>=2 point) LineString
    expect(lines.every((l) => l.geometry.coordinates.length >= 2)).toBe(true);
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
