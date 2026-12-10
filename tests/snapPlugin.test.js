import { describe, expect, it, vi } from 'vitest';
import { FeatureStore } from '../src/core/FeatureStore.js';
import { SnapPlugin } from '../src/plugins/SnapPlugin.js';

function reference(id, geometry, layer = 'reference', properties = {}) {
  return { type: 'Feature', id, geometry, properties, layer: { id: layer }, source: layer };
}

function setup({ references = [], layers = ['reference'], configured = ['reference'], draw = {}, options = {} } = {}) {
  const map = {
    project: ([x, y]) => ({ x, y }),
    unproject: ([lng, lat]) => ({ lng, lat }),
    getLayer: id => layers.includes(id) ? { id, source: id } : undefined,
    queryRenderedFeatures: vi.fn((_, query) => references.filter(feature => query.layers.includes(feature.layer.id)))
  };
  const store = new FeatureStore();
  const plugin = new SnapPlugin({ getQueryLayers: () => configured, ...options });
  plugin.initialize({
    map, store, renderer: { ownsSource: source => source === 'editor' },
    snapDistance: 12, snapMode: 'normal', snapTargets: 'all', ...draw
  });
  return { map, store, plugin };
}

const line = reference('line', { type: 'LineString', coordinates: [[0, 0], [100, 0]] });
const point = coordinates => ({ type: 'Point', coordinates });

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
    const { plugin, store, map } = setup();
    storedPoint(store, 'nearby', [0, 0]);
    expect(plugin.findSnapTarget({ x: 0, y: 1 }, 12, { layers: [] })).toBeNull();
    expect(plugin.findSnapTarget({ x: 0, y: 1 }, 12, { layers: ['missing'] })).toBeNull();
    expect(map.queryRenderedFeatures).not.toHaveBeenCalled();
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
