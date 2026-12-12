import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { VertexPlugin } from '../src/plugins/VertexPlugin.js';
import { DirectSelectMode } from '../src/modes/DirectSelectMode.js';
import { FeatureStore } from '../src/core/FeatureStore.js';
import { parseCoordPath } from '../src/utils/geometry.js';

afterEach(() => vi.useRealTimers());

// Unit-test the additive MultiPolygon branches of the VertexPlugin geometry mutators
// directly against a fake draw/map, mirroring lineEdit.test.js. These prove the new
// three-part coord-path ("poly.ring.vertex") resolves the right part/ring/vertex, that
// edits never touch sibling parts, that holes (interior rings) still work per-part, and
// — critically — that geometry.type stays 'MultiPolygon' after every op (the silent
// Polygon-fallback corruption the change plan warns about).

function makeFakeDraw({ singleFeatureMode = false } = {}) {
  const features = new Map();
  let idc = 1;
  const fire = [];
  const fakeMap = {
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

// Two-part MultiPolygon. Part 0 has an outer ring (ring 0) AND an interior ring / hole
// (ring 1). Part 1 has a single outer ring. Each ring is closed (first === last).
function multiPolygonFeature(id) {
  return {
    type: 'Feature',
    id,
    properties: { addr_id: 'A1' },
    geometry: {
      type: 'MultiPolygon',
      coordinates: [
        // Part 0
        [
          [[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]],      // ring 0 — outer
          [[1, 1], [2, 1], [2, 2], [1, 2], [1, 1]],      // ring 1 — hole
        ],
        // Part 1
        [
          [[10, 10], [14, 10], [14, 14], [10, 14], [10, 10]], // ring 0 — outer
        ],
      ],
    },
  };
}

describe('VertexPlugin — MultiPolygon editing', () => {
  let plugin, draw, features;
  beforeEach(() => {
    const f = makeFakeDraw();
    draw = f.draw; features = f.features;
    plugin = new VertexPlugin();
    plugin.initialize(draw);
    features.set('M', multiPolygonFeature('M'));
  });

  it('updateVertexPosition moves a vertex in the addressed part only, leaving siblings untouched', () => {
    const before1 = JSON.parse(JSON.stringify(features.get('M').geometry.coordinates[1]));
    const beforeHole = JSON.parse(JSON.stringify(features.get('M').geometry.coordinates[0][1]));

    plugin.updateVertexPosition('M', '0.0.1', 5, 5);

    const geom = features.get('M').geometry;
    expect(geom.type).toBe('MultiPolygon');
    // part 0 outer ring 0, vertex 1 moved
    expect(geom.coordinates[0][0][1]).toEqual([5, 5]);
    // the hole (ring 1 of part 0) is untouched
    expect(geom.coordinates[0][1]).toEqual(beforeHole);
    // part 1 is untouched
    expect(geom.coordinates[1]).toEqual(before1);
  });

  it('updateVertexPosition re-closes the ring when the first vertex is moved (first === last)', () => {
    plugin.updateVertexPosition('M', '1.0.0', 9, 9);
    const ring = features.get('M').geometry.coordinates[1][0];
    expect(features.get('M').geometry.type).toBe('MultiPolygon');
    expect(ring[0]).toEqual([9, 9]);
    expect(ring[ring.length - 1]).toEqual([9, 9]); // closing vertex mirrored
  });

  it('updateVertexPosition edits the interior ring (hole) of a part without touching its outer ring', () => {
    const beforeOuter = JSON.parse(JSON.stringify(features.get('M').geometry.coordinates[0][0]));

    plugin.updateVertexPosition('M', '0.1.0', 3, 3); // hole = ring 1 of part 0, vertex 0

    const part0 = features.get('M').geometry.coordinates[0];
    expect(features.get('M').geometry.type).toBe('MultiPolygon');
    expect(part0[1][0]).toEqual([3, 3]);
    expect(part0[1][part0[1].length - 1]).toEqual([3, 3]); // hole re-closes
    expect(part0[0]).toEqual(beforeOuter);                 // outer ring untouched
  });

  it('insertVertex adds a vertex to the addressed ring only and keeps it closed', () => {
    const part1Before = JSON.parse(JSON.stringify(features.get('M').geometry.coordinates[1]));
    const deleteFeature = vi.spyOn(draw, 'delete');
    const addFeature = vi.spyOn(draw, 'add');

    const ok = plugin.insertVertex('M', '0.0.1', 4, 2); // after vertex 1 of part 0 outer
    expect(ok).toBe(true);
    expect(deleteFeature).not.toHaveBeenCalled();
    expect(addFeature).not.toHaveBeenCalled();

    const geom = features.get('M').geometry;
    expect(geom.type).toBe('MultiPolygon');
    const ring = geom.coordinates[0][0];
    expect(ring).toHaveLength(6);          // was 5
    expect(ring[2]).toEqual([4, 2]);       // inserted after index 1
    expect(ring[0]).toEqual(ring[ring.length - 1]); // still closed
    expect(geom.coordinates[1]).toEqual(part1Before); // sibling part untouched
  });

  it('deleteVertex removes a vertex from the addressed ring only, keeps it closed, and guards the min', () => {
    const part0Before = JSON.parse(JSON.stringify(features.get('M').geometry.coordinates[0]));

    expect(plugin.deleteVertex('M', '1.0.1')).toBe(true);

    const geom = features.get('M').geometry;
    expect(geom.type).toBe('MultiPolygon');
    const ring = geom.coordinates[1][0];
    expect(ring).toHaveLength(4);                    // was 5
    expect(ring[0]).toEqual(ring[ring.length - 1]);  // still closed
    expect(geom.coordinates[0]).toEqual(part0Before); // sibling part untouched

    // ring is now a triangle (4 incl. closing) — a further delete is blocked
    expect(plugin.deleteVertex('M', '1.0.1')).toBe(false);
    expect(features.get('M').geometry.coordinates[1][0]).toHaveLength(4);
    expect(features.get('M').geometry.type).toBe('MultiPolygon');
  });
});

describe('DirectSelectMode — MultiPolygon vertex/midpoint generation', () => {
  // The generators only read the feature argument (no map/draw access), so a minimal
  // draw stub suffices. These lock in the section-3 path emission that the direct
  // VertexPlugin tests do not exercise.
  const mode = new DirectSelectMode({ map: null });
  const mpFeature = multiPolygonFeature('M');
  // Outer-only single Polygon, to prove the existing 2-part path is unchanged.
  const polyFeature = {
    type: 'Feature',
    id: 'P',
    properties: {},
    geometry: { type: 'Polygon', coordinates: [[[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]]] },
  };

  it('_generateVertexFeatures emits 3-part poly.ring.vertex paths for every part and ring (holes included)', () => {
    const verts = mode._generateVertexFeatures(mpFeature);
    // 3 rings (part0 outer, part0 hole, part1 outer), each 4 real vertices after skipping the closing dup
    expect(verts).toHaveLength(12);
    const paths = verts.map((v) => v.properties.coord_path);
    expect(paths.every((p) => p.split('.').length === 3)).toBe(true);
    expect(paths).toContain('0.0.1'); // part 0 outer
    expect(paths).toContain('0.1.0'); // part 0 hole
    expect(paths).toContain('1.0.3'); // part 1 outer
    expect(verts.every((v) => v.properties.meta === 'vertex')).toBe(true);
  });

  it('_generateMidpointFeatures emits 3-part poly.ring.i paths for every ring', () => {
    const mids = mode._generateMidpointFeatures(mpFeature);
    expect(mids).toHaveLength(12); // 4 segments per ring * 3 rings
    const paths = mids.map((m) => m.properties.coord_path);
    expect(paths.every((p) => p.split('.').length === 3)).toBe(true);
    expect(paths).toContain('1.0.0');
    expect(mids.every((m) => m.properties.meta === 'midpoint')).toBe(true);
  });

  it('still emits 2-part ring.vertex paths for a plain Polygon (regression)', () => {
    const verts = mode._generateVertexFeatures(polyFeature);
    expect(verts).toHaveLength(4);
    expect(verts.every((v) => v.properties.coord_path.split('.').length === 2)).toBe(true);
    expect(verts.map((v) => v.properties.coord_path)).toEqual(['0.0', '0.1', '0.2', '0.3']);
  });
});

describe('DirectSelectMode — setup and move mode', () => {
  function polygonFeature(id = 'P') {
    return {
      type: 'Feature',
      id,
      properties: {},
      geometry: { type: 'Polygon', coordinates: [[[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]]] },
    };
  }

  function makeMode() {
    const feature = polygonFeature();
    const draw = {
      map: { dragPan: { enable: vi.fn() } },
      measurements: {
        isAngleDisplayEnabled: () => true,
        isEdgeLengthDisplayEnabled: () => true,
        getEdgeLengthUnit: () => 'm',
      },
      get: () => feature,
      select: () => draw,
      setFeatureProperty: vi.fn(() => draw),
      store: {
        update: vi.fn((_id, update) => {
          feature.geometry = update.geometry;
        }),
      },
      events: { fire: vi.fn() },
      renderer: { setOverlayPrimitives: vi.fn() },
      _getPlugin: () => null,
      _render: vi.fn(),
    };
    return { draw, feature, mode: new DirectSelectMode(draw) };
  }

  it('returns initial angle features in the setup state', () => {
    const { mode } = makeMode();

    expect(mode.onSetup({ featureId: 'P' }).angleFeatures).toHaveLength(4);
  });

  it('enters polygon move mode when angle display is disabled', () => {
    const { draw, mode } = makeMode();
    mode.state = mode.onSetup({ featureId: 'P' });
    draw.measurements.isAngleDisplayEnabled = () => false;

    mode._enterMoveMode({
      point: { x: 100, y: 200 },
      lngLat: { lng: 1, lat: 2 },
      preventDefault: () => {},
    });

    expect(mode.state.moveMode).toBe(true);
    expect(mode.state.moveAnchorOffset).toEqual({ lng: 1, lat: 2 });
    expect(mode.state.moveOriginalCoords).toEqual(draw.get().geometry.coordinates);
    expect(mode.state.angleFeatures).toEqual([]);
  });

  it('does not enable drag panning without an active vertex drag', () => {
    const { draw, mode } = makeMode();
    draw.map = mode.map = { dragPan: { enable: vi.fn(), disable: vi.fn(), isEnabled: () => false } };
    mode.state = mode.onSetup({ featureId: 'P' });

    mode.onMouseUp({ point: { x: 0, y: 0 }, lngLat: { lng: 0, lat: 0 }, preventDefault: () => {} });

    expect(draw.map.dragPan.enable).not.toHaveBeenCalled();
  });

  it('does not commit the last preview if the final click puts the polygon past a pole', () => {
    const { draw, feature, mode } = makeMode();
    const original = structuredClone(feature);
    mode.state = mode.onSetup({ featureId: 'P' });
    mode._enterMoveMode({ lngLat: { lng: 0, lat: 0 } });
    mode._updateMoveMode({ lngLat: { lng: 0, lat: 5 } });
    expect(mode.getFeaturePreviews()[0].geometry).not.toEqual(original.geometry);
    mode.onClick({ lngLat: { lng: 0, lat: 89 } });
    expect(feature).toEqual(original);
    expect(draw.store.update).not.toHaveBeenCalled();
    expect(draw.events.fire).not.toHaveBeenCalledWith('draw.update', expect.anything());
  });

  it('restores an uncommitted polygon move when the mode stops', () => {
    const { draw, feature, mode } = makeMode();
    const originalCoordinates = structuredClone(feature.geometry.coordinates);
    mode.state = mode.onSetup({ featureId: 'P' });
    mode._enterMoveMode({
      point: { x: 100, y: 200 },
      lngLat: { lng: 1, lat: 2 },
      preventDefault: () => {},
    });
    mode._updateMoveMode({
      point: { x: 110, y: 210 },
      lngLat: { lng: 2, lat: 3 },
      preventDefault: () => {},
    });

    expect(feature.geometry.coordinates).toEqual(originalCoordinates);
    expect(mode.getFeaturePreviews()[0].geometry.coordinates).not.toEqual(originalCoordinates);

    mode.onStop();

    expect(feature.geometry.coordinates).toEqual(originalCoordinates);
    expect(mode.getFeaturePreviews()).toEqual([]);
    expect(draw.events.fire).not.toHaveBeenCalledWith('draw.update', expect.anything());
  });

  it('does not enter move mode after it stops during delayed setup', () => {
    vi.useFakeTimers();
    const { draw, mode } = makeMode();
    mode.state = mode.onSetup({
      featureId: 'P',
      enterMoveMode: true,
      moveAnchor: {
        point: { x: 100, y: 200 },
        lngLat: { lng: 1, lat: 2 },
        preventDefault: () => {},
      },
    });

    mode.onStop();
    vi.runAllTimers();

    expect(draw.setFeatureProperty).not.toHaveBeenCalledWith('P', 'moveMode', true);
  });
});

describe('DirectSelectMode — MultiPolygon measurement overlays (Cluster A)', () => {
  // Angle/edge-length generators read this.map for projection but tolerate a null map
  // (geographic fallback), so a map-less mode suffices to assert path/shape parity.
  const mode = new DirectSelectMode({ map: null });
  const mpFeature = multiPolygonFeature('M');
  const polyFeature = {
    type: 'Feature',
    id: 'P',
    properties: {},
    geometry: { type: 'Polygon', coordinates: [[[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]]] },
  };

  it('_generateAngleFeatures emits 3-part poly.ring.vertex paths for every part and ring (holes included)', () => {
    const angles = mode._generateAngleFeatures(mpFeature);
    // 3 rings (part0 outer square, part0 hole square, part1 outer square), 4 valid angles each
    expect(angles).toHaveLength(12);
    expect(angles.every((a) => a.properties.meta === 'angle')).toBe(true);
    expect(angles.every((a) => a.properties.coord_path.split('.').length === 3)).toBe(true);
    const paths = angles.map((a) => a.properties.coord_path);
    expect(paths).toContain('0.0.0'); // part 0 outer
    expect(paths).toContain('0.1.0'); // part 0 hole
    expect(paths).toContain('1.0.0'); // part 1 outer
    // polyIndex is carried on the feature so consumers can resolve the part
    expect(angles.some((a) => a.properties.polyIndex === 1)).toBe(true);
  });

  it('_generateEdgeLengthFeatures addresses every part/ring via polyIndex (edges carry no coord_path, matching the Polygon convention)', () => {
    const edges = mode._generateEdgeLengthFeatures(mpFeature);
    expect(edges).toHaveLength(12); // 4 edges per ring * 3 rings
    expect(edges.every((e) => e.properties.meta === 'edge-length')).toBe(true);
    // Edge-length features identify their edge by polyIndex/ringIndex/edgeIndex (the new
    // polyIndex is the additive part of the MP branch); they intentionally have no coord_path.
    expect(edges.every((e) => typeof e.properties.polyIndex === 'number')).toBe(true);
    expect(edges.every((e) => typeof e.properties.ringIndex === 'number')).toBe(true);
    const refs = edges.map((e) => `${e.properties.polyIndex}.${e.properties.ringIndex}`);
    expect(refs).toContain('0.0'); // part 0 outer
    expect(refs).toContain('0.1'); // part 0 hole
    expect(refs).toContain('1.0'); // part 1 outer
    expect(edges.some((e) => e.properties.polyIndex === 1)).toBe(true);
  });

  it('measurement generators keep the Polygon shape unchanged (regression: 2-part angle path, no polyIndex)', () => {
    const angles = mode._generateAngleFeatures(polyFeature);
    expect(angles).toHaveLength(4);
    expect(angles.every((a) => a.properties.coord_path.split('.').length === 2)).toBe(true);
    expect(angles.every((a) => a.properties.polyIndex === undefined)).toBe(true);

    const edges = mode._generateEdgeLengthFeatures(polyFeature);
    expect(edges).toHaveLength(4);
    // Polygon edge features carry ringIndex but no polyIndex and no coord_path — unchanged.
    expect(edges.every((e) => e.properties.polyIndex === undefined)).toBe(true);
    expect(edges.every((e) => e.properties.ringIndex === 0)).toBe(true);
    expect(edges.every((e) => e.properties.coord_path === undefined)).toBe(true);
  });

  it('toDisplayFeatures surfaces MultiPolygon angle + edge-length overlays through the render path', () => {
    // The leaf generators being MP-aware is necessary but not sufficient — assert the
    // emission site (toDisplayFeatures) actually invokes them for a MultiPolygon so the
    // overlays reach the renderer (the advisor's render-path gap).
    const renderMode = new DirectSelectMode({
      map: null,
      get: (id) => (id === 'M' ? mpFeature : null),
      _getPlugin: () => null,
    });
    renderMode.state = { featureId: 'M', hoverPoint: null };

    const display = renderMode.toDisplayFeatures();
    const angleEntries = display.filter((f) => f.properties.meta === 'angle');
    const edgeEntries = display.filter((f) => f.properties.meta === 'edge-length');

    expect(angleEntries).toHaveLength(12);
    expect(edgeEntries).toHaveLength(12);
    expect(angleEntries.every((a) => a.properties.coord_path.split('.').length === 3)).toBe(true);
    expect(edgeEntries.every((e) => typeof e.properties.polyIndex === 'number')).toBe(true);
    // Vertices + midpoints still present for the MultiPolygon (the existing path).
    expect(display.filter((f) => f.properties.meta === 'vertex')).toHaveLength(12);
    expect(display.filter((f) => f.properties.meta === 'midpoint')).toHaveLength(12);
  });
});

describe('FeatureStore — MultiPolygon load/round-trip', () => {
  it('add() stores a MultiPolygon verbatim and getAll() reads it back unmangled', () => {
    const store = new FeatureStore();
    const geom = multiPolygonFeature('M').geometry;
    store.add({ type: 'Feature', id: 'M', properties: {}, geometry: geom });

    const read = store.getAll().features[0];
    expect(read.geometry.type).toBe('MultiPolygon');
    expect(read.geometry.coordinates).toEqual(geom.coordinates); // no normalization/rewrap
    expect(store.get('M').geometry.type).toBe('MultiPolygon');
  });
});

describe('DirectSelectMode — MultiPolygon axis guides (G)', () => {
  it('arms axis guides for a MultiPolygon vertex (resolves part/ring; no Polygon-only early return)', () => {
    const { draw, features } = makeFakeDraw();
    // _initializeAxisGuides calls map.project({lng,lat}) (real maplibre accepts the object form);
    // the shared fake only handled [lng,lat], so accept both here.
    draw.map.project = (p) => (Array.isArray(p) ? { x: p[0], y: p[1] } : { x: p.lng, y: p.lat });
    const mode = new DirectSelectMode(draw);
    mode.state = {}; // _initializeAxisGuides sets state._axisGuides; give it an object to write to
    features.set('M', multiPolygonFeature('M'));
    // Drag vertex 0 of part 1, ring 0 — the bug was a Polygon-only early return + 2-part parse, which
    // never armed guides for a MultiPolygon. (Wrapped path swallows the overlay draw; _axisGuides is
    // set before that, so its presence proves the part/ring resolution ran.)
    mode._initializeAxisGuidesForCoordPath('M', '1.0.0');
    expect(mode.state._axisGuides).toBeTruthy();
    expect(mode.state._axisGuides.featureId).toBe('M');
    // part 1 ring 0 = 5 coords (4 unique + closing dup); excluding the dragged vertex 0 → 3 cached.
    expect(mode.state._axisGuides.cachedScreenVertices).toHaveLength(3);
  });

  it('does not arm guides for a malformed/unknown feature', () => {
    const { draw } = makeFakeDraw();
    const mode = new DirectSelectMode(draw);
    mode.state = {};
    mode._initializeAxisGuidesForCoordPath('nope', '0.0.0');
    expect(mode.state._axisGuides).toBeFalsy();
  });
});

describe('parseCoordPath', () => {
  it('parses a 3-part MultiPolygon path into poly/ring/index', () => {
    expect(parseCoordPath('1.0.2')).toEqual({ poly: 1, ring: 0, index: 2 });
  });

  it('parses a 2-part Polygon/LineString path with poly undefined (unchanged)', () => {
    const parsed = parseCoordPath('0.5');
    expect(parsed).toEqual({ ring: 0, index: 5 });
    expect(parsed.poly).toBeUndefined();
  });

  it('rejects non-numeric paths', () => {
    expect(parseCoordPath('a.b.c')).toBeNull();
    expect(parseCoordPath('')).toBeNull();
  });

  it('rejects malformed 4+ part paths (F) instead of silently using the first three', () => {
    expect(parseCoordPath('0.1.2.3')).toBeNull();
    expect(parseCoordPath('1.2.3.4.5')).toBeNull();
  });
});
