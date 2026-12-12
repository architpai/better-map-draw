import { describe, expect, it, vi } from 'vitest';
import { FeatureStore } from '../src/core/FeatureStore.js';
import { SnapPlugin } from '../src/plugins/SnapPlugin.js';
import { parseSnapGrid } from '../src/utils/snapGrid.js';

function feature(id, geometry, properties = {}) {
  return { type: 'Feature', id, geometry, properties };
}

function reference(id, geometry, layer = 'reference', properties = {}) {
  return { ...feature(id, geometry, properties), layer: { id: layer }, source: layer };
}

function setup({ references = [], referenceFeatures = [], layers = ['reference'], configured = ['reference'], draw = {}, options = {} } = {}) {
  const map = {
    project: ([x, y]) => ({ x, y }),
    unproject: ([lng, lat]) => ({ lng, lat }),
    getLayer: id => layers.includes(id) ? { id, source: id } : undefined,
    queryRenderedFeatures: vi.fn((_, query) => references.filter(feature => query.layers.includes(feature.layer.id)))
  };
  const store = new FeatureStore();
  const collection = { type: 'FeatureCollection', features: referenceFeatures };
  const plugin = new SnapPlugin({ getQueryLayers: () => configured, getReferenceFeatures: () => collection, ...options });
  plugin.initialize({
    map, store, renderer: { ownsSource: source => source === 'editor' },
    snapDistance: 12, snapMode: 'normal', snapTargets: 'all', ...draw
  });
  return { map, store, plugin };
}

const line = reference('line', { type: 'LineString', coordinates: [[0, 0], [100, 0]] });
const point = coordinates => ({ type: 'Point', coordinates });
const vertical = x => ({ type: 'LineString', coordinates: [[x, -50], [x, 50]] });

function storedPoint(store, id, coordinates) {
  store.add({ type: 'Feature', id, geometry: point(coordinates), properties: {} });
}

describe('SnapPlugin target scoring', () => {
  it('keeps the default snap distance when optional values are undefined', () => {
    const { plugin } = setup({
      references: [reference('point', point([10, 0]))],
      draw: { snapDistance: undefined },
      options: { defaultSnapDistance: undefined }
    });
    expect(plugin.findSnapTarget({ x: 0, y: 0 })?.lngLat).toEqual({ lng: 10, lat: 0 });
  });

  it('snaps to the edge and returns the native MapLibre feature', () => {
    const { plugin } = setup({ references: [line] });
    const target = plugin.findSnapTarget({ x: 50, y: 3 });
    expect(target).toMatchObject({ type: 'edge', lngLat: { lng: 50, lat: 0 } });
    expect(target.feature).toBe(line);
  });

  it('uses the same offset scoring for named reference edges', () => {
    const { plugin } = setup({ references: [line], draw: { snapMode: 'offset' } });
    expect(plugin.findSnapTarget({ x: 50, y: 3 })).toMatchObject({ type: 'offset-edge', lngLat: { lng: 50, lat: 12 } });
  });

  it('chooses vertices when configured and honors per-query target overrides', () => {
    const { plugin } = setup({ references: [line], draw: { snapTargets: 'vertices' } });
    expect(plugin.findSnapTarget({ x: 50, y: 3 })).toBeNull();
    expect(plugin.findSnapTarget({ x: 2, y: 2 })?.type).toBe('vertex');
    expect(plugin.findSnapTarget({ x: 50, y: 3 }, 12, { snapTargets: 'all' })?.type).toBe('edge');
  });

  it('snaps to edges of a MultiLineString', () => {
    const multi = reference('multi', {
      type: 'MultiLineString', coordinates: [[[0, 40], [100, 40]], [[0, 0], [100, 0]]]
    });
    const { plugin } = setup({ references: [multi] });
    expect(plugin.findSnapTarget({ x: 50, y: 3 })).toMatchObject({ type: 'edge', lngLat: { lng: 50, lat: 0 } });
  });

  it('snaps to a polygon hole edge and offsets into the hole', () => {
    const { plugin, store } = setup();
    const outer = [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]];
    const hole = [[30, 30], [30, 70], [70, 70], [70, 30], [30, 30]];
    store.add({
      type: 'Feature', properties: {},
      geometry: { type: 'Polygon', coordinates: [outer, hole] }
    });

    const nearEdge = { x: 50, y: 28 };
    expect(plugin.findSnapTarget(nearEdge)).toMatchObject({ type: 'edge', lngLat: { lng: 50, lat: 30 } });
    expect(plugin.findSnapTarget(nearEdge, 12, { snapMode: 'offset' }))
      .toMatchObject({ type: 'offset-edge', lngLat: { lng: 50, lat: 42 } });
    expect(plugin.findSnapTarget(nearEdge, 12, { snapTargets: 'vertices' })).toBeNull();
  });

  it('snaps to multipart and nested app reference geometries', () => {
    const [lng, lat] = [30.0123456789, 70.123456789];
    const outer = [[0, 0], [100, 0], [100, 60], [0, 60], [0, 0]];
    const hole = [[30, 20], [30, 40], [70, 40], [70, 20], [30, 20]];
    const small = [[-30, 0], [-20, 0], [-20, 10], [-30, 10], [-30, 0]];
    const multipart = feature('multipart', {
      type: 'GeometryCollection', geometries: [
        { type: 'MultiPoint', coordinates: [[0, 70], [lng, lat, 9]] },
        { type: 'GeometryCollection', geometries: [
          { type: 'MultiLineString', coordinates: [[[0, -60], [100, -60]], [[0, -40], [100, -40]]] },
          { type: 'MultiPolygon', coordinates: [[small], [outer, hole]] }
        ] }
      ]
    });
    const { plugin } = setup({ referenceFeatures: [feature('null', null, null), multipart] });

    expect(plugin.findSnapTarget([30, 70], 2, { snapTargets: 'vertices' }))
      .toMatchObject({ type: 'vertex', lngLat: { lng, lat } });
    expect(plugin.findSnapTarget([30, 70], 2, { excludeFeatureId: 'multipart' })).toBeNull();
    expect(plugin.findSnapTarget([50, -38], 5, { snapMode: 'offset' }))
      .toMatchObject({ type: 'offset-edge', lngLat: { lng: 50, lat: -35 } });
    expect(plugin.findSnapTarget([50, 18], 3))
      .toMatchObject({ type: 'edge', lngLat: { lng: 50, lat: 20 } });
    expect(plugin.findSnapTarget([50, 18], 3, { snapTargets: 'vertices' })).toBeNull();
    expect(plugin.findSnapTarget([50, 18], 1)).toBeNull();
  });
});

describe('SnapPlugin candidates', () => {
  it('uses committed drawings without asking MapLibre for unconfigured reference layers', () => {
    const { plugin, store, map } = setup({ options: { getQueryLayers: () => undefined } });
    storedPoint(store, 'saved', [20, 20]);
    expect(plugin.findSnapTarget({ x: 21, y: 20 })).toMatchObject({ type: 'vertex', lngLat: { lng: 20, lat: 20 } });
    expect(map.queryRenderedFeatures).not.toHaveBeenCalled();
  });

  it('queries only existing requested layers and skips rendered editor resources', () => {
    const host = reference('host', point([4, 0]));
    const draft = reference('draft', point([0, 0]), 'editor');
    const { plugin, map, store } = setup({ references: [host, draft], layers: ['reference', 'editor'] });
    storedPoint(store, 'nearby', [0, 0]);
    const options = { layers: ['reference', 'missing', 'editor', 'reference'] };
    expect(plugin.findSnapTarget({ x: 0, y: 1 }, 12, options)?.feature).toBe(host);
    expect(map.queryRenderedFeatures).toHaveBeenCalledWith([[-12, -11], [12, 13]], { layers: ['reference'] });
  });

  it('does not broaden an empty or unavailable layer override into other candidates', () => {
    const { plugin, store, map } = setup({ referenceFeatures: [feature('app', point([0, 1]))] });
    storedPoint(store, 'nearby', [0, 0]);
    expect(plugin.findSnapTarget({ x: 0, y: 1 }, 12, { layers: [] })).toBeNull();
    expect(plugin.findSnapTarget({ x: 0, y: 1 }, 12, { layers: ['missing'] })).toBeNull();
    expect(map.queryRenderedFeatures).not.toHaveBeenCalled();
  });

  it('scores all default candidates and keeps the first match on ties', () => {
    const host = reference('host', point([4, 0]));
    const { plugin, store } = setup({ references: [host], referenceFeatures: [feature('app', point([2, 0]))] });
    storedPoint(store, 'saved', [0, 0]);

    expect(plugin.findSnapTarget([1, 0])?.lngLat).toEqual({ lng: 0, lat: 0 });
    const appMatch = plugin.findSnapTarget([3, 0]);
    expect(appMatch?.lngLat).toEqual({ lng: 2, lat: 0 });
    expect(appMatch?.feature).toBeUndefined();
    expect(plugin.findSnapTarget([4, 0])?.feature).toBe(host);
    expect(plugin.findSnapTarget([1, 0], 12, { layers: ['reference'] })?.feature).toBe(host);
  });

  it('excludes the edited feature by ID and checks both reference filters', () => {
    const hidden = reference('hidden', point([0, 0]), 'reference', { hidden: true });
    const excluded = reference('excluded', point([3, 0]));
    const allowed = reference('allowed', point([7, 0]));
    const { plugin, store } = setup({
      references: [hidden, excluded, allowed],
      options: { shouldIncludeFeature: feature => !feature.properties.hidden }
    });
    storedPoint(store, 0, [1, 0]);
    const options = { excludeFeatureId: 0, shouldIncludeFeature: feature => feature.id !== 'excluded' };
    expect(plugin.findSnapTarget({ x: 0, y: 0 }, undefined, options)?.feature).toBe(allowed);
  });

  it('excludes app reference IDs by exact value and calls feature filters for rendered results', () => {
    const host = reference('host', point([8, 0]));
    const configuredFilter = vi.fn(candidate => candidate.layer.id === 'reference');
    const queryFilter = vi.fn(candidate => candidate.layer.id === 'reference');
    const { plugin, store } = setup({
      references: [host],
      referenceFeatures: [feature(0, point([0, 0])), feature('0', point([2, 0])), feature('other', point([1, 0]))],
      options: { shouldIncludeFeature: configuredFilter }
    });
    storedPoint(store, 0, [0, 0]);
    const options = { excludeFeatureId: 0, excludeFeatureIds: ['other'], shouldIncludeFeature: queryFilter };

    expect(plugin.findSnapTarget([0, 0], 12, options)?.lngLat).toEqual({ lng: 2, lat: 0 });
    expect(configuredFilter.mock.calls).toEqual([[host]]);
    expect(queryFilter.mock.calls).toEqual([[host]]);
    expect(plugin.findSnapTarget([0, 0], 12, { ...options, excludeFeatureIds: ['other', '0'] })?.feature).toBe(host);
  });

  it('uses stored geometry while configured reference layers are absent', () => {
    const { plugin, store, map } = setup({ layers: [] });
    storedPoint(store, 'saved', [4, 4]);
    expect(plugin.findSnapTarget({ x: 5, y: 5 })?.lngLat).toEqual({ lng: 4, lat: 4 });
    expect(map.queryRenderedFeatures).not.toHaveBeenCalled();
  });

  it('returns no candidate when snapping is disabled unless the query opts in', () => {
    const { plugin, store, map } = setup({ references: [line], draw: { snapMode: 'disabled' } });
    storedPoint(store, 'saved', [20, 20]);
    expect(plugin.findSnapTarget({ x: 21, y: 20 })).toBeNull();
    expect(map.queryRenderedFeatures).not.toHaveBeenCalled();
    expect(plugin.findSnapTarget({ x: 21, y: 20 }, undefined, { snapMode: 'normal' })?.lngLat).toEqual({ lng: 20, lat: 20 });
  });
});

describe('SnapPlugin intersections', () => {
  const options = { getIntersectionsEnabled: () => true };
  const crossed = reference('crossed', vertical(50));

  it('chooses the closest crossing over a nearer edge projection', () => {
    const { plugin } = setup({ references: [line, reference('further', vertical(56)), crossed], options });
    expect(plugin.findSnapTarget([52, 1])).toEqual({ type: 'intersection', lngLat: { lng: 50, lat: 0 }, effD2: 5 });
  });

  it.each([
    ['a closer', [53, 3]],
    ['an equidistant', [50, 2]],
  ])('prefers %s vertex even when an ordinary edge would win', (_, coordinates) => {
    const vertex = reference('vertex', point(coordinates));
    const references = [line, crossed, vertex];
    const { plugin } = setup({ references, options });
    expect(setup({ references }).plugin.findSnapTarget([53, 1])?.feature).toBe(line);
    const match = plugin.findSnapTarget([53, 1]);
    expect(match).toMatchObject({ type: 'vertex', lngLat: { lng: coordinates[0], lat: coordinates[1] } });
    expect(match.feature).toBe(vertex);
  });

  it.each([
    ['collinear overlap', [[0, 0], [100, 0]], [[20, 0], [80, 0]], [53, 1], 'edge'],
    ['shared endpoint', [[0, 0], [50, 0]], [[50, 0], [50, 50]], [50, 0], 'vertex'],
    ['T junction', [[0, 0], [100, 0]], [[50, 0], [50, 50]], [50, 0], 'edge'],
    ['degenerate segment', [[0, 0], [100, 0]], [[50, 0], [50, 0]], [50, 0], 'edge'],
    ['nonfinite segment', [[0, 0], [100, 0]], [[50, -50], [50, Infinity]], [53, 1], 'edge'],
    ['crossing beyond a segment', [[0, 0], [100, 0]], [[50, 3], [50, 50]], [55, 5], 'edge'],
  ])('keeps ordinary snapping for a %s', (_, first, second, pointer, type) => {
    const references = [first, second].map((coordinates, id) => reference(id, { type: 'LineString', coordinates }));
    const { plugin } = setup({ references, options });
    const ordinary = setup({ references }).plugin.findSnapTarget(pointer, 6);
    expect(ordinary?.type).toBe(type);
    expect(plugin.findSnapTarget(pointer, 6)).toEqual(ordinary);
  });

  it('requires the crossing itself to be inside or on the radius', () => {
    const { plugin } = setup({ references: [line, crossed], options });
    expect(plugin.findSnapTarget([53, 4], 4)?.type).toBe('edge');
    expect(plugin.findSnapTarget([53, 4], 5)).toEqual({ type: 'intersection', lngLat: { lng: 50, lat: 0 }, effD2: 25 });
  });

  it('keeps normal edge, vertex-only, and offset results when crossings are inactive', () => {
    const references = [line, crossed];
    const { plugin } = setup({ references, options });
    expect(setup({ references }).plugin.findSnapTarget([53, 1])?.type).toBe('edge');
    expect(plugin.findSnapTarget([53, 1], 12, { snapTargets: 'vertices' })).toBeNull();
    expect(plugin.findSnapTarget([53, 1], 12, { snapMode: 'offset' })).toMatchObject({
      type: 'offset-edge', lngLat: { lng: 53, lat: 12 }, feature: line,
    });
    expect(plugin.findSnapTarget([53, 1], 12, { snapMode: 'disabled' })).toBeNull();
  });

  it('finds crossings between a stored polygon hole, multipart app references, and rendered lines', () => {
    const stored = feature('stored', { type: 'Polygon', coordinates: [
      [[-20, -90], [120, -90], [120, 90], [-20, 90], [-20, -90]],
      [[0, 0], [0, 30], [100, 30], [100, 0], [0, 0]],
    ] });
    const app = feature('app', { type: 'GeometryCollection', geometries: [
      { type: 'MultiLineString', coordinates: [vertical(50).coordinates, vertical(-50).coordinates] },
    ] });
    const rendered = reference('rendered', { type: 'LineString', coordinates: [[0, 10], [100, -10]] });
    const { plugin, store } = setup({ references: [rendered], referenceFeatures: [app], options });
    store.add(stored);
    for (const excludeFeatureId of ['stored', 'app', 'rendered']) {
      expect(plugin.findSnapTarget([53, 1], 12, { excludeFeatureId })).toEqual({
        type: 'intersection', lngLat: { lng: 50, lat: 0 }, effD2: 10,
      });
    }
  });

  it('honors exact IDs, both rendered filters, and rendered-only layer overrides', () => {
    const host = reference('host-horizontal', line.geometry, 'host');
    const allowed = reference('allowed', vertical(60));
    const { plugin, store } = setup({
      references: [host, allowed, reference('hidden', vertical(54), 'reference', { hidden: true }),
        reference('omit', vertical(53)), reference('draft', vertical(52), 'editor')],
      referenceFeatures: [feature('0', vertical(50))],
      configured: ['host', 'reference', 'editor'],
      layers: ['host', 'reference', 'editor'],
      options: { ...options, shouldIncludeFeature: candidate => !candidate.properties.hidden },
    });
    store.add(feature(0, line.geometry));

    const filter = { shouldIncludeFeature: candidate => candidate.id !== 'omit' };
    expect(plugin.findSnapTarget([53, 1], 12, filter)).toMatchObject({ type: 'intersection', lngLat: { lng: 50, lat: 0 } });
    expect(plugin.findSnapTarget([53, 1], 12, { ...filter, excludeFeatureId: '0', excludeFeatureIds: ['host-horizontal'] }))
      .toMatchObject({ type: 'intersection', lngLat: { lng: 60, lat: 0 } });
    expect(plugin.findSnapTarget([53, 1], 12, { ...filter, excludeFeatureId: 0, excludeFeatureIds: ['host-horizontal'] }))
      .toMatchObject({ type: 'edge', lngLat: { lng: 50, lat: 1 } });
    expect(plugin.findSnapTarget([53, 1], 12, { ...filter, layers: ['host', 'reference', 'editor', 'missing'] }))
      .toMatchObject({ type: 'intersection', lngLat: { lng: 60, lat: 0 } });
    expect(plugin.findSnapTarget([53, 1], 12, { ...filter, layers: ['reference'] })?.feature).toBe(allowed);
    expect(plugin.findSnapTarget([53, 1], 12, { layers: [] })).toBeNull();
    expect(plugin.findSnapTarget([53, 1], 12, { layers: ['missing'] })).toBeNull();
  });
});

describe('SnapPlugin grid fallback', () => {
  const grid = parseSnapGrid({ spacingMeters: 2_000_000 });
  const options = { getGrid: () => grid };
  const origin = { type: 'grid', lngLat: { lng: 0, lat: 0 }, effD2: 0 };

  it('measures the radius after projecting the chosen node into viewport pixels', () => {
    const { plugin, map } = setup({ options });
    let zoomScale = 1;
    map.project = ([lng, lat]) => ({ x: 4 + lng * 3 * zoomScale, y: 9 + lat * 0.5 * zoomScale });
    map.unproject = ([x, y]) => ({ lng: (x - 4) / (3 * zoomScale), lat: (y - 9) / (0.5 * zoomScale) });

    expect(plugin.findSnapTarget([7, 13], 5)).toEqual({ ...origin, effD2: 25 });
    expect(plugin.findSnapTarget([7, 13], 4)).toBeNull();
    zoomScale = 2;
    expect(plugin.findSnapTarget([10, 17], 5)).toBeNull();
  });

  it('prefers qualifying stored, app, rendered, edge, and intersection snaps over a closer grid node', () => {
    const app = feature('app', point([2, 0]));
    const host = reference('host', point([3, 0]));
    const edge = reference('edge', { type: 'LineString', coordinates: [[-80, 3], [80, 3]] });
    const crossing = reference('crossing', vertical(4));
    const { plugin, store } = setup({
      options: { ...options, getIntersectionsEnabled: () => true },
      referenceFeatures: [app], references: [host, edge, crossing],
    });
    storedPoint(store, 'stored', [1, 0]);

    const match = (...excludeFeatureIds) => plugin.findSnapTarget([0, 0], 5, { excludeFeatureIds });
    expect(match()?.lngLat).toEqual({ lng: 1, lat: 0 });
    expect(match('stored')?.lngLat).toEqual({ lng: 2, lat: 0 });
    expect(match('stored', 'app')?.feature).toBe(host);
    expect(match('stored', 'app', 'host')).toMatchObject({ type: 'intersection', lngLat: { lng: 4, lat: 3 } });
    expect(match('stored', 'app', 'host', 'crossing')).toMatchObject({ type: 'edge', lngLat: { lng: 0, lat: 3 } });
    expect(match('stored', 'app', 'host', 'crossing', 'edge')).toEqual(origin);
    expect(plugin.findSnapTarget([0, 0], 5, {
      excludeFeatureIds: ['stored', 'app', 'host'], snapTargets: 'vertices',
    })).toEqual(origin);
  });

  it('scopes grid fallback to normal mode and default layer selection', () => {
    const host = reference('host', point([3, 0]));
    const { plugin } = setup({ options, references: [host], draw: { snapTargets: 'vertices' } });
    expect(plugin.findSnapTarget([0, 0], 1)).toEqual(origin);
    expect(plugin.findSnapTarget([0, 0], 1, { snapMode: 'disabled' })).toBeNull();
    expect(plugin.findSnapTarget([0, 0], 1, { snapMode: 'offset' })).toBeNull();
    expect(plugin.findSnapTarget([0, 0], 5, { snapMode: 'offset' })?.type).toBe('offset-vertex');
    expect(plugin.findSnapTarget([0, 0], 5, { layers: ['reference'] })?.feature).toBe(host);
    expect(plugin.findSnapTarget([0, 0], 5, { layers: ['reference'], shouldIncludeFeature: () => false })).toBeNull();
    expect(plugin.findSnapTarget([0, 0], 5, { layers: [] })).toBeNull();
    expect(plugin.findSnapTarget([0, 0], 5, { layers: ['missing'] })).toBeNull();
  });

  it('skips invalid screen points, invalid unprojections, and invalid projected nodes', () => {
    const { plugin, map } = setup({ options });
    map.unproject = vi.fn();
    expect(plugin.findSnapTarget([Infinity, 0])).toBeNull();
    expect(map.unproject).not.toHaveBeenCalled();

    for (const result of [undefined, { lng: NaN, lat: 0 }, { lng: 0, lat: 86 }, { lng: Number.MAX_VALUE, lat: 0 }]) {
      map.unproject.mockReturnValue(result);
      expect(plugin.findSnapTarget([0, 0])).toBeNull();
    }
    map.unproject.mockReturnValue({ lng: 0, lat: 0 });
    map.project = () => ({ x: Infinity, y: 0 });
    expect(plugin.findSnapTarget([0, 0], Infinity)).toBeNull();
  });
});
