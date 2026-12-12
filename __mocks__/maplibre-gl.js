import { vi } from 'vitest';

function createMockMap() {
  const sources = new globalThis.Map();
  const layers = new globalThis.Map();
  const canvas = document.createElement('canvas');
  return {
    on: vi.fn(),
    off: vi.fn(),
    once: vi.fn(),
    addControl: vi.fn(),
    removeControl: vi.fn(),
    addLayer: vi.fn((layer) => { layers.set(layer.id, layer); }),
    removeLayer: vi.fn((id) => { layers.delete(id); }),
    addSource: vi.fn((id, source) => { sources.set(id, { ...source, setData: vi.fn() }); }),
    removeSource: vi.fn((id) => { sources.delete(id); }),
    getSource: vi.fn((id) => sources.get(id)),
    setLayoutProperty: vi.fn(),
    setPaintProperty: vi.fn(),
    getLayoutProperty: vi.fn(),
    getLayer: vi.fn((id) => layers.get(id)),
    hasImage: vi.fn(() => false),
    loadImage: vi.fn((url, cb) => cb(null, {})),
    addImage: vi.fn(),
    getCenter: vi.fn(() => ({ lng: 139.6917, lat: 35.6895 })),
    getZoom: vi.fn(() => 14),
    getBearing: vi.fn(() => 0),
    getProjection: vi.fn(() => undefined),
    getTerrain: vi.fn(() => null),
    getMinZoom: vi.fn(() => 5),
    getMaxZoom: vi.fn(() => 23.9),
    getCanvas: vi.fn(() => canvas),
    getCanvasContainer: vi.fn(() => canvas),
    getContainer: vi.fn(() => document.createElement('div')),
    flyTo: vi.fn(),
    easeTo: vi.fn(),
    jumpTo: vi.fn(),
    stop: vi.fn(),
    setCenter: vi.fn(),
    setZoom: vi.fn(),
    getBounds: vi.fn(),
    project: vi.fn(() => ({ x: 0, y: 0 })),
    unproject: vi.fn(() => ({ lng: 0, lat: 0 })),
    queryRenderedFeatures: vi.fn(() => []),
    setPadding: vi.fn(),
    resize: vi.fn(),
    remove: vi.fn(),
    fire: vi.fn(),
    isStyleLoaded: vi.fn(() => true),
    getStyle: vi.fn(() => ({ layers: [...layers.values()] })),
    scrollZoom: { setWheelZoomRate: vi.fn() },
    dragRotate: { enable: vi.fn() },
    touchZoomRotate: { enableRotation: vi.fn() },
  };
}

export const Map = vi.fn(() => createMockMap());
export const NavigationControl = vi.fn(() => ({}));
export const ScaleControl = vi.fn(() => ({}));
export const Popup = vi.fn(() => ({
  setLngLat: vi.fn().mockReturnThis(),
  setHTML: vi.fn().mockReturnThis(),
  addTo: vi.fn().mockReturnThis(),
  remove: vi.fn(),
}));
export const LngLat = vi.fn((lng, lat) => ({ lng, lat }));
export const LngLatBounds = vi.fn(() => ({
  extend: vi.fn().mockReturnThis(),
  toArray: vi.fn(() => [[0, 0], [0, 0]]),
  getSouthWest: vi.fn(() => ({ lng: 0, lat: 0 })),
  getNorthEast: vi.fn(() => ({ lng: 0, lat: 0 })),
}));
export const Marker = vi.fn(() => ({
  setLngLat: vi.fn().mockReturnThis(),
  addTo: vi.fn().mockReturnThis(),
  remove: vi.fn(),
}));

export default { Map, NavigationControl, ScaleControl, Popup, LngLat, LngLatBounds, Marker };
