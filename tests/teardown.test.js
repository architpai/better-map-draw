import { describe, it, expect } from 'vitest';
import GPISDraw from '../src/index.js';

function makeFakeMap() {
  const layers = new Map();
  const sources = new Map();
  const handlers = new Map();
  const canvas = document.createElement('canvas');
  const base = {
    __layers: layers,
    __sources: sources,
    isStyleLoaded: () => true,
    on: (ev, fn) => { (handlers.get(ev) ?? handlers.set(ev, []).get(ev)).push(fn); },
    once: () => {},
    off: (ev, fn) => {
      const arr = handlers.get(ev);
      if (!arr) return;
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    },
    fire: (ev, ...args) => { (handlers.get(ev) ?? []).slice().forEach((fn) => fn(...args)); },
    __handlerCount: (ev) => (handlers.get(ev) ?? []).length,
    addSource: (id, def) => {
      sources.set(id, {
        ...def,
        setData(data) { this.data = data; },
      });
    },
    removeSource: (id) => { sources.delete(id); },
    getSource: (id) => sources.get(id),
    addLayer: (layer) => { layers.set(layer.id, layer); },
    removeLayer: (id) => { layers.delete(id); },
    moveLayer: () => {},
    getLayer: (id) => layers.get(id),
    setFilter: () => {},
    setLayoutProperty: () => {},
    getLayoutProperty: () => 'visible',
    setPaintProperty: () => {},
    getStyle: () => ({ layers: [...layers.values()] }),
    getCanvas: () => canvas,
    getContainer: () => ({ querySelector: () => null, classList: { add() {}, remove() {} } }),
    project: (lngLat) => ({ x: lngLat.lng ?? lngLat[0], y: lngLat.lat ?? lngLat[1] }),
    unproject: (p) => ({ lng: Array.isArray(p) ? p[0] : p.x, lat: Array.isArray(p) ? p[1] : p.y }),
    getZoom: () => 18,
    triggerRepaint: () => {},
    dragPan: { enable() {}, disable() {} },
    doubleClickZoom: { enable() {}, disable() {} },
  };
  // No-op fallback for any other method the engine calls during init/teardown.
  return new Proxy(base, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return () => {};
    },
  });
}

function mountAndRemove(map, sourcePrefix) {
  const draw = new GPISDraw({ sourcePrefix }).addTo(map);
  const layersAfterMount = map.__layers.size;
  draw.remove();
  return layersAfterMount;
}

describe('GPISDraw attachment and cleanup', () => {
  it('exposes the core modes and mode-change event from the package entry point', () => {
    const map = makeFakeMap();
    const modeChanges = [];

    const draw = new GPISDraw();
    draw.on('draw.modechange', (event) => modeChanges.push(event));
    draw.addTo(map);
    const [featureId] = draw.add({
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'Polygon',
        coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]],
      },
    });

    expect(draw.getMode()).toBe('simple_select');
    const modes = [
      ['draw_polygon'],
      ['draw_rectangle'],
      ['draw_line_string'],
      ['direct_select', { featureId }],
      ['draw_hole', { featureId }],
      ['static'],
      ['draw_point'],
      ['simple_select'],
    ];

    for (const [mode, options] of modes) {
      draw.changeMode(mode, options);
      expect(draw.getMode()).toBe(mode);
    }

    expect(modeChanges.at(-1)).toMatchObject({
      mode: 'simple_select',
      previousMode: 'draw_point',
    });

    draw.remove();
  });

  it('removes every layer and source it added', () => {
    const map = makeFakeMap();
    const added = mountAndRemove(map, 'example-editor');
    expect(added).toBeGreaterThan(0);            // it really added layers
    expect(map.__layers.size).toBe(0);           // ...and removed them all
    expect(map.__sources.size).toBe(0);
  });

  it('does not accumulate layers across repeated mount/unmount cycles', () => {
    const map = makeFakeMap();
    for (let i = 0; i < 3; i++) {
      mountAndRemove(map, 'example-editor');
      expect(map.__layers.size).toBe(0);
      expect(map.__sources.size).toBe(0);
    }
  });

  it('keeps layers removed when MapLibre later reloads its style', () => {
    const map = makeFakeMap();
    mountAndRemove(map, 'example-editor');
    expect(map.__layers.size).toBe(0);
    expect(map.__handlerCount('styledata')).toBe(0);
    map.fire('styledata');
    expect(map.__layers.size).toBe(0);
    expect(map.__sources.size).toBe(0);
  });

  it('reinitializes plugins when the same instance is added again', () => {
    const map = makeFakeMap();
    const draw = new GPISDraw();

    draw.addTo(map);
    draw.remove();
    draw.addTo(map);

    expect(map.__handlerCount('styledata')).toBe(1);
    expect(map.__layers.size).toBeGreaterThan(0);
    draw.remove();
    expect(map.__handlerCount('styledata')).toBe(0);
  });

  it('keeps input and resources attached to one map at a time', () => {
    const map = makeFakeMap();
    const otherMap = makeFakeMap();
    const draw = new GPISDraw().addTo(map);

    expect(draw.addTo(map)).toBe(draw);
    expect(map.__handlerCount('click')).toBe(1);
    expect(() => draw.addTo(otherMap)).toThrow('current map');
    expect(otherMap.__sources.size).toBe(0);

    draw.remove().remove();
    expect(map.__handlerCount('click')).toBe(0);
    expect(map.__sources.size).toBe(0);
  });

  it('renders detached edits on reattachment and retains subscriptions', () => {
    const map = makeFakeMap();
    const otherMap = makeFakeMap();
    const modes = [];
    const draw = new GPISDraw({ sourcePrefix: 'example-editor' });
    draw.on('draw.modechange', ({ target }) => modes.push(target));
    const point = { type: 'Point', coordinates: [10, 20] };
    const [id] = draw.add({ type: 'Feature', properties: {}, geometry: point });

    draw.addTo(map);
    expect(map.getSource('example-editor').data.features).toMatchObject([{ id, geometry: point }]);
    draw.remove();
    draw.setFeatureProperty(id, 'updated', true);
    draw.select(id);
    expect(map.__sources.size).toBe(0);

    draw.addTo(otherMap);
    expect(otherMap.getSource('example-editor').data.features).toMatchObject([
      { id, geometry: point, properties: { updated: true, active: 'true' } },
    ]);
    expect(modes).toHaveLength(2);
    expect(modes[0]).toBe(map);
    expect(modes[1]).toBe(otherMap);
    draw.remove();
  });

  it('releases input and map events when MapLibre removes the map', () => {
    const map = makeFakeMap();
    const events = [];
    const draw = new GPISDraw().addTo(map);
    draw.on('draw.delete', ({ target }) => events.push(target));

    map.fire('remove');
    const [id] = draw.add({
      type: 'Feature',
      properties: {},
      geometry: { type: 'Point', coordinates: [10, 20] },
    });
    draw.delete(id);

    expect(map.__handlerCount('click')).toBe(0);
    expect(map.__handlerCount('remove')).toBe(0);
    expect(map.__handlerCount('styledata')).toBe(0);
    expect(map.__sources.size).toBe(0);
    expect(events).toEqual([null]);
    expect(draw.remove()).toBe(draw);
  });
});

describe('GPISDraw map input', () => {
  it('handles shortcuts on the attached canvas', () => {
    const map = makeFakeMap();
    const otherMap = makeFakeMap();
    const draw = new GPISDraw().addTo(map).changeMode('draw_point');
    const otherDraw = new GPISDraw().addTo(otherMap).changeMode('draw_point');
    const escape = () => new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    try {
      document.body.dispatchEvent(escape());
      expect(draw.getMode()).toBe('draw_point');
      expect(otherDraw.getMode()).toBe('draw_point');

      map.getCanvas().dispatchEvent(escape());
      expect(draw.getMode()).toBe('simple_select');
      expect(otherDraw.getMode()).toBe('draw_point');
    } finally {
      draw.remove();
      otherDraw.remove();
    }
  });

  it.each([
    ['a mode change', (draw) => draw.changeMode('draw_point')],
    ['disabling snapping', (draw) => draw.setSnapEnabled(false)],
    ['canvas blur', (_draw, map) => map.getCanvas().dispatchEvent(new FocusEvent('blur'))],
    ['the pointer leaving the map', (_draw, map) => map.fire('mouseout')],
  ])('clears snap feedback on %s', async (_event, clear) => {
    const map = makeFakeMap();
    const draw = new GPISDraw({ sourcePrefix: 'editor', snapOptions: { enabled: true } }).addTo(map);
    const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
    try {
      draw.setSnapIndicator({ lng: 10, lat: 20 });
      await nextFrame();
      const indicator = map.getSource('editor-snap-indicator');
      expect(indicator.data.features).toHaveLength(1);

      clear(draw, map);
      await nextFrame();
      expect(indicator.data.features).toEqual([]);
    } finally {
      draw.remove();
    }
  });
});

// A mode switch mounts the engine on a map that loaded long ago. isStyleLoaded()
// is false while tiles load; 'load' does not fire again, so a wait never ends.
describe('GPISDraw on a busy map', () => {
  it('creates its source and renders an added feature while tiles load', () => {
    const map = makeFakeMap();
    map.isStyleLoaded = () => false;
    const draw = new GPISDraw({ sourcePrefix: 'example-editor' }).addTo(map);
    draw.add({
      type: 'Feature',
      properties: {},
      geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] },
    });

    expect(map.getSource('example-editor').data.features.some((f) => f.geometry.type === 'Polygon')).toBe(true);
    draw.remove();
  });
});

