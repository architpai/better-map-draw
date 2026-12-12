import { describe, expect, it, vi } from 'vitest';
import GPISDraw from '../src/index.js';

// The MapLibre bundle creates a worker URL at import time. This test exercises
// its event API without starting a worker.
window.URL.createObjectURL = () => 'blob:test-maplibre-worker';
const { Evented } = await import('maplibre-gl');
delete window.URL.createObjectURL;

const blank = { version: 8, sources: {}, layers: [] };
const emptyCollection = { type: 'FeatureCollection', features: [] };
const withGlyphs = { ...blank, glyphs: 'https://example.test/glyphs/{fontstack}/{range}.pbf' };

// Keep MapLibre's event delivery and model the resource identity and readiness
// of its styles without requiring a WebGL context in the package test suite.
class StyleMap extends Evented {
    layers = new Map();
    sources = new Map();
    container = document.createElement('div');
    canvas = document.createElement('canvas');
    style;

    setStyle(style) {
        this.style = style;
        this.layers.clear();
        this.sources.clear();
        if (!style) return;
        for (const [id, source] of Object.entries(style.sources)) this.addSource(id, source);
        for (const layer of style.layers) this.addLayer(layer);
        this.fire('styledata', { dataType: 'style' });
    }

    getStyle() {
        if (!this.style) return undefined;
        return { ...this.style, layers: [...this.layers.values()] };
    }

    // Tiles can still be loading while the style accepts resources.
    isStyleLoaded() { return false; }
    getContainer() { return this.container; }
    getCanvas() { return this.canvas; }
    getSource(id) { return this.sources.get(id); }
    getLayer(id) { return this.layers.get(id); }
    queryRenderedFeatures() { return []; }

    addSource(id, specification) {
        if (!this.style || this.sources.has(id)) throw new Error(`Cannot add source ${id}`);
        const source = {
            ...specification,
            setData(data) { this.data = data; }
        };
        this.sources.set(id, source);
    }

    addLayer(layer) {
        if (!this.style || this.layers.has(layer.id)) throw new Error(`Cannot add layer ${layer.id}`);
        if (layer.layout?.['text-field'] && !this.style.glyphs) throw new Error('Text requires glyphs');
        this.layers.set(layer.id, structuredClone(layer));
    }

    removeLayer(id) { this.layers.delete(id); }
    removeSource(id) { this.sources.delete(id); }

    setPaintProperty(id, property, value) {
        const layer = this.getLayer(id);
        layer.paint[property] = value;
    }
}

function point(id, coordinates) {
    return { type: 'Feature', id, properties: {}, geometry: { type: 'Point', coordinates } };
}

function nextFrame() {
    return new Promise(resolve => requestAnimationFrame(resolve));
}

describe('MapLibre style lifecycle', () => {
    it('restores the latest drawing, selection, and overlays after style replacement', async () => {
        const map = new StyleMap();
        map.setStyle(blank);
        const draw = new GPISDraw({ sourcePrefix: 'editor' }).addTo(map);
        try {
            draw.add(point('first', [4, 5]));
            draw.select('first');
            draw.changeMode('box_select');
            map.fire('click', { point: { x: 40, y: 50 }, lngLat: { lng: 4, lat: 5 } });
            draw.setSnapIndicator({ lng: 1, lat: 2 });
            draw._getPlugin('vertex').setActiveVertexHighlight(4, 5);
            await nextFrame();

            const oldSource = map.getSource('editor');
            expect(map.getLayer('editor-snap-indicator-layer')).toBeDefined();
            expect(map.getLayer('editor-snap-label')).toBeUndefined();
            expect(map.getLayer('editor-angle-display')).toBeUndefined();

            map.setStyle(null);
            draw.add(point('second', [6, 7]));
            draw.setSnapIndicator({ lng: 8, lat: 9 }, 'edge');
            await nextFrame();

            map.setStyle(withGlyphs);
            expect(map.getSource('editor')).not.toBe(oldSource);
            expect(map.getSource('editor').data.features).toEqual([
                expect.objectContaining({ id: 'first', properties: expect.objectContaining({ active: 'true' }) }),
                expect.objectContaining({ id: 'second', properties: expect.objectContaining({ active: 'false' }) })
            ]);
            expect(map.getSource('editor-snap-indicator').data.features[0]).toMatchObject({
                properties: { label: 'E' },
                geometry: { coordinates: [8, 9] }
            });
            expect(map.getSource('editor-active-vertex').data.features[0].geometry.coordinates).toEqual([4, 5]);
            expect(map.getLayer('editor-snap-label')).toBeDefined();
            expect(map.getLayer('editor-angle-display')).toBeDefined();

            map.fire('styledata', { dataType: 'style' });
            expect(map.getLayer('editor-cursor-preview-layer')).toBeDefined();
            expect(map.getSource('editor-placement-anchor').data.features[0].geometry.coordinates).toEqual([4, 5]);
            expect(map.sources.size).toBe(5);
            expect(draw.getSelectedIds()).toEqual(['first']);
        } finally {
            draw.remove();
        }
    });

    it('keeps app snap references through a style replacement that drops a rendered reference layer', () => {
        const map = new StyleMap();
        map.project = ([x, y]) => ({ x, y });
        const host = point('host', [10, 20]);
        map.setStyle({
            ...blank,
            sources: { host: { type: 'geojson', data: host } },
            layers: [{ id: 'host-point', type: 'circle', source: 'host' }]
        });
        const rendered = { ...host, source: 'host', layer: map.getLayer('host-point') };
        const query = vi.spyOn(map, 'queryRenderedFeatures').mockReturnValue([rendered]);
        const draw = new GPISDraw({
            snapQueryLayers: () => ['host-point'],
            snapOptions: { enabled: true, referenceFeatures: { type: 'FeatureCollection', features: [point('app', [40, 50])] } }
        }).addTo(map);
        try {
            expect(draw.querySnapTarget([11, 20])?.feature).toBe(rendered);
            query.mockClear();
            map.setStyle(null);
            expect(draw.querySnapTarget([41, 50])?.lngLat).toEqual({ lng: 40, lat: 50 });
            map.setStyle(blank);
            expect(draw.querySnapTarget([41, 50])?.lngLat).toEqual({ lng: 40, lat: 50 });
            expect(draw.querySnapTarget([11, 20])).toBeNull();
            expect(query).not.toHaveBeenCalled();
        } finally {
            draw.remove();
        }
    });

    it('replaces the crossing indicator after a style drops one of its layers and commits the new preview', async () => {
        const map = new StyleMap();
        map.project = ([x, y]) => ({ x, y });
        map.unproject = ([lng, lat]) => ({ lng, lat });
        const line = (id, coordinates) => ({ type: 'Feature', id, properties: {}, geometry: { type: 'LineString', coordinates } });
        const host = line('host', [[50, -50], [50, 50]]);
        map.setStyle({
            ...blank,
            sources: { host: { type: 'geojson', data: host } },
            layers: [{ id: 'host-line', type: 'line', source: 'host' }],
        });
        const rendered = { ...host, source: 'host', layer: map.getLayer('host-line') };
        vi.spyOn(map, 'queryRenderedFeatures').mockReturnValue([rendered]);
        const draw = new GPISDraw({
            sourcePrefix: 'editor', snapQueryLayers: () => ['host-line'],
            snapOptions: { enabled: true, intersections: true, referenceFeatures: {
                type: 'FeatureCollection', features: [line('app', [[0, 0], [100, 0]])],
            } },
        }).addTo(map).changeMode('draw_point');

        try {
            const pointer = { point: { x: 53, y: 1 }, lngLat: { lng: 53, lat: 1 } };
            const indicator = () => map.getSource('editor-snap-indicator').data.features[0];
            map.fire('mousemove', pointer);
            await nextFrame();
            expect(indicator()).toMatchObject({ properties: { label: 'I' }, geometry: { coordinates: [50, 0] } });

            map.setStyle(blank);
            await nextFrame();
            const preview = indicator();
            expect(preview).toMatchObject({ properties: { label: 'E' }, geometry: { coordinates: [53, 0] } });
            map.fire('click', pointer);
            expect(draw.getAll().features[0].geometry).toEqual(preview.geometry);
        } finally {
            draw.remove();
        }
    });

    it('refreshes grid fallback after host source and style changes without moving the pointer', async () => {
        const map = new StyleMap();
        map.project = ([x, y]) => ({ x, y });
        map.unproject = ([lng, lat]) => ({ lng, lat });
        const host = point('host', [11, 21]);
        const hostStyle = {
            ...blank,
            sources: { host: { type: 'geojson', data: host } },
            layers: [{ id: 'host-point', type: 'circle', source: 'host' }],
        };
        map.setStyle(hostStyle);
        vi.spyOn(map, 'queryRenderedFeatures').mockImplementation(() => [map.getSource('host').data]);
        const origin = [10, 20];
        const gridPoint = { type: 'Point', coordinates: origin };
        const draw = new GPISDraw({
            sourcePrefix: 'editor', snapQueryLayers: () => ['host-point'],
            snapOptions: { enabled: true, targets: 'vertices', grid: { spacingMeters: 1_000_000, origin } },
        }).addTo(map).changeMode('draw_point');

        try {
            const pointer = { point: { x: 10, y: 20 }, lngLat: { lng: 10, lat: 20 } };
            const indicator = () => map.getSource('editor-snap-indicator').data.features[0];
            map.fire('mousemove', pointer);
            await nextFrame();
            expect(indicator()).toMatchObject({ properties: { label: 'V' }, geometry: host.geometry });

            map.getSource('host').setData(point('host', [40, 50]));
            map.fire('sourcedata', { sourceId: 'host', sourceDataType: 'content' });
            await nextFrame();
            expect(indicator()).toMatchObject({ properties: { label: 'G' }, geometry: gridPoint });

            map.setStyle(hostStyle);
            await nextFrame();
            expect(indicator()).toMatchObject({ properties: { label: 'V' }, geometry: host.geometry });

            map.setStyle(blank);
            await nextFrame();
            const preview = indicator();
            expect(preview).toMatchObject({ properties: { label: 'G' }, geometry: gridPoint });
            map.fire('click', pointer);
            expect(draw.getAll().features[0].geometry).toEqual(preview.geometry);
        } finally {
            draw.remove();
        }
        expect(map.listens('styledata')).toBeFalsy();
        expect(map.listens('sourcedata')).toBeFalsy();
    });

    it('keeps separate instance resources and host layers when removing one editor', () => {
        const map = new StyleMap();
        const hostStyle = { ...blank, layers: [{ id: 'host-background', type: 'background' }] };
        map.setStyle(hostStyle);
        const styles = [{ id: 'point', type: 'circle' }];
        const first = new GPISDraw({ styles }).addTo(map);
        const firstSources = [...map.sources.keys()];
        const second = new GPISDraw({ styles }).addTo(map);
        try {
            const secondSources = [...map.sources.keys()].filter(id => !firstSources.includes(id));
            expect(secondSources).toHaveLength(5);
            expect([...map.layers.keys()].filter(id => id.endsWith('-point'))).toHaveLength(2);

            first.remove();
            map.setStyle(hostStyle);
            expect([...map.sources.keys()]).toEqual(secondSources);
            expect([...map.layers.keys()].filter(id => id.endsWith('-point'))).toHaveLength(1);
            expect(map.getLayer('host-background')).toBeDefined();
        } finally {
            first.remove();
            second.remove();
        }
    });

    it('cancels pending style and indicator work on removal and renders stored data on reattach', async () => {
        const map = new StyleMap();
        const draw = new GPISDraw({ sourcePrefix: 'editor' }).addTo(map);
        draw.add(point('stored', [5, 6]));
        draw.setSnapIndicator({ lng: 5, lat: 6 });
        draw.remove();

        map.setStyle(blank);
        await nextFrame();
        expect(map.sources.size).toBe(0);
        expect(map.layers.size).toBe(0);
        expect(map.listens('styledata')).toBeFalsy();

        draw.addTo(map);
        try {
            expect(map.getSource('editor').data.features).toMatchObject([{ id: 'stored' }]);
            expect(map.getSource('editor-snap-indicator').data.features).toEqual([]);
        } finally {
            draw.remove();
        }
    });

    it('rejects occupied resource IDs without adopting or removing host resources', () => {
        const map = new StyleMap();
        map.setStyle({ ...blank, sources: { editor: { type: 'geojson', data: emptyCollection } } });
        const host = map.getSource('editor');
        const draw = new GPISDraw({ sourcePrefix: 'editor' });

        expect(() => draw.addTo(map)).toThrow('Draw source ID is already in use: editor');
        expect(map.getSource('editor')).toBe(host);
        expect(map.sources.size).toBe(1);
        expect(map.listens('styledata')).toBeFalsy();
    });

    it('leaves resources that replace editor IDs in a new style intact', () => {
        const map = new StyleMap();
        map.setStyle(blank);
        const draw = new GPISDraw({ sourcePrefix: 'editor' }).addTo(map);
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            map.setStyle({
                ...blank,
                sources: { editor: { type: 'geojson', data: emptyCollection } },
                layers: [{ id: 'editor-point-point-stroke-inactive', type: 'circle', source: 'editor' }]
            });
            const hostLayer = map.getLayer('editor-point-point-stroke-inactive');
            const hostSource = map.getSource('editor');
            draw.add(point('new', [1, 2]));
            draw.remove();
            expect(map.getLayer('editor-point-point-stroke-inactive')).toBe(hostLayer);
            expect(map.getSource('editor')).toBe(hostSource);
            expect(hostSource.data).toEqual(emptyCollection);
        } finally {
            draw.remove();
            warning.mockRestore();
        }
    });
});
