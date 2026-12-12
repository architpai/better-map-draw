import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('maplibre-gl');

import { Map as MapLibreMap } from 'maplibre-gl';
import GPISDraw from '../src/index.js';

const mode = 'lasso_select';
const preview = '.gpis-draw-stroke-preview';
const rectangle = [[70, 60], [110, 60], [110, 100], [70, 100]];
let draw, map, canvas, host, listeners, selected, modes, frames;

beforeEach(() => {
    map = new MapLibreMap();
    listeners = new Map();
    map.on.mockImplementation((type, listener) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(listener);
    });
    map.off.mockImplementation((type, listener) => listeners.get(type)?.delete(listener));
    map.getRenderWorldCopies = vi.fn(() => false);
    map.project.mockImplementation(([lng, lat]) => ({ x: lng + 150, y: lat * 2 + 125 }));
    // Screen geometry never needs the inverse projection.
    map.unproject.mockImplementation(() => { throw new Error('Unexpected unproject'); });
    map.doubleClickZoom = { isEnabled: () => true, enable: vi.fn(), disable: vi.fn() };

    canvas = map.getCanvas();
    canvas.tabIndex = 0;
    Object.defineProperties(canvas, { clientWidth: { value: 400 }, clientHeight: { value: 250 } });
    host = document.createElement('div');
    host.append(canvas);
    document.body.append(host);
    map.getContainer.mockReturnValue(host);
    map.getCanvasContainer.mockReturnValue(host);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);

    frames = new Map();
    let nextFrame = 0;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
        frames.set(++nextFrame, callback);
        return nextFrame;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => frames.delete(id));
    draw = new GPISDraw({ sourcePrefix: 'lasso-test' }).addTo(map);
    selected = vi.fn(() => expect(draw.getMode()).toBe('simple_select'));
    modes = vi.fn();
});

afterEach(() => {
    draw.remove();
    host.remove();
    vi.restoreAllMocks();
});

function emit(type, event = { type }) {
    for (const listener of [...(listeners.get(type) ?? [])]) listener(event);
}

function paintFrame() {
    for (const [id, callback] of [...frames]) {
        if (frames.delete(id)) callback();
    }
}

function mouse(type, [x, y], options = {}) {
    const preventDefault = vi.fn();
    emit(type, { point: { x, y }, lngLat: { lng: 0, lat: 0 }, originalEvent: new MouseEvent(type, options), preventDefault });
    return preventDefault;
}

function stroke(points) {
    mouse('mousedown', points[0]);
    for (const point of points.slice(1, -1)) mouse('mousemove', point);
    mouse('mouseup', points.at(-1));
}

function key(key) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    canvas.dispatchEvent(event);
    return event.defaultPrevented;
}

const position = ([x, y]) => [x - 150, (y - 125) / 2];
const feature = (id, type, coordinates) => ({ type: 'Feature', id, geometry: { type, coordinates }, properties: {} });
const point = (id, screenPoint) => feature(id, 'Point', position(screenPoint));
const line = (id, points) => feature(id, 'LineString', points.map(position));
const ring = (left, top, right, bottom) => [[left, top], [right, top], [right, bottom], [left, bottom], [left, top]];
const polygon = (id, ...rings) => feature(id, 'Polygon', rings.map(ring => ring.map(position)));
const hit = id => ({ properties: { id }, geometry: { type: 'Point', coordinates: [123, 0] } });

function arm(features, candidates = features.map(({ id }) => hit(id))) {
    draw.add({ type: 'FeatureCollection', features });
    draw.changeMode(mode).on('draw.selectionchange', selected).on('draw.modechange', modes);
    map.queryRenderedFeatures.mockReturnValue(candidates);
}

describe('lasso selection', () => {
    it('closes the sampled loop, excludes a concave notch, and selects stored points on the boundary', () => {
        const shape = [[25, 25], [140, 25], [140, 115], [100, 115], [100, 55], [60, 55], [60, 115], [25, 115]];
        const features = [
            point('inside', [115, 90]), point('notch', [80, 90]), point('closing-edge', [25, 75]),
            point('corner', [140, 115]), point('unrendered', [130, 90]),
        ];
        map.addLayer({ id: 'unrelated', type: 'circle', source: 'host' });
        arm(features, [hit('corner'), hit('notch'), hit('closing-edge'), hit('inside'), { id: 'unrendered', properties: {} }]);
        stroke(shape);

        expect(draw.getSelectedIds()).toEqual(['inside', 'closing-edge', 'corner']);
        expect(draw.getAll().features).toEqual(features);
        expect(draw.getMode()).toBe('simple_select');
        expect(modes).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ mode: 'simple_select', previousMode: mode }));
        expect(selected).toHaveBeenCalledOnce();
        expect(map.queryRenderedFeatures).toHaveBeenCalledOnce();
        const [[box, { layers }]] = map.queryRenderedFeatures.mock.calls;
        expect(box).toEqual([[25, 25], [140, 115]]);
        expect(layers).toEqual(map.getStyle().layers.filter(({ source }) => source === 'lasso-test').map(({ id }) => id));
        expect(map.unproject).not.toHaveBeenCalled();
        mouse('click', shape.at(-1));
        expect(selected).toHaveBeenCalledOnce();
    });

    it('includes crossing, tangent, and collinear lines', () => {
        arm([
            line('crosses', [[25, 75], [140, 75]]),
            line('touches', [[50, 70], [70, 75], [50, 80]]),
            line('along-edge', [[50, 100], [140, 100]]),
            line('inside', [[80, 70], [90, 75]]),
            line('close-miss', [[50, 100.01], [140, 100.01]]),
        ]);
        stroke(rectangle);
        expect(draw.getSelectedIds()).toEqual(['crosses', 'touches', 'along-edge', 'inside']);
    });

    it('includes polygon containment either way and contact with the outer ring or hole rim', () => {
        const outer = ring(35, 30, 170, 130);
        arm([
            polygon('inside', ring(75, 65, 85, 75)),
            polygon('contains-loop', outer, ring(130, 50, 150, 100)),
            polygon('outer-rim', ring(35, 67, 70, 82)),
            polygon('crosses', ring(35, 65, 140, 75)),
            polygon('hole-miss', outer, ring(65, 55, 115, 105)),
            polygon('hole-rim', outer, ring(70, 55, 115, 105)),
            polygon('hole-inside', outer, ring(75, 65, 85, 75)),
        ]);
        stroke(rectangle);
        expect(draw.getSelectedIds()).toEqual(['inside', 'contains-loop', 'outer-rim', 'crosses', 'hole-rim', 'hole-inside']);
    });

    it('deduplicates rendered hits with exact IDs across multipart members', () => {
        const multiPoint = feature(0, 'MultiPoint', [[50, 50], [80, 85]].map(position));
        const multiLine = feature('0', 'MultiLineString', [
            [[50, 80], [60, 85]], [[50, 90], [130, 90]],
        ].map(line => line.map(position)));
        const multiPolygon = feature('area', 'MultiPolygon', [
            [ring(40, 40, 130, 110), ring(65, 55, 115, 105)],
            [ring(75, 70, 90, 85)],
        ].map(part => part.map(ring => ring.map(position))));
        const collection = {
            type: 'Feature', id: 'collection', properties: {},
            geometry: { type: 'GeometryCollection', geometries: [point('member', [80, 90]).geometry] },
        };
        arm([multiPoint, multiLine, multiPolygon, collection, point('1', [80, 90])],
            ['area', 1, '0', 'collection', 'area', 0, '0', 0].map(hit));
        stroke(rectangle);
        expect(draw.getSelectedIds()).toEqual([0, '0', 'area', 'collection']);
        expect(selected).toHaveBeenCalledOnce();
    });

    it('uses one longitude offset per connected part, including its holes', () => {
        map.getRenderWorldCopies.mockReturnValue(true);
        map.getBounds.mockReturnValue({ getWest: () => 480, getEast: () => 880 });
        map.project.mockImplementation(([lng, lat]) => ({ x: lng - 480, y: lat }));
        const loop = [[55, 20], [105, 20], [105, 80], [55, 80]];
        const shell = ring(160, 0, 240, 90);
        const originals = [
            feature('pin', 'Point', [-175, 60, 12]),
            feature('line', 'LineString', [[170, 50], [235, 50]]),
            feature('gap', 'LineString', [[-115, 65], [105, 65]]),
            feature('hole-miss', 'Polygon', [shell, ring(168, 10, 230, 85)]),
            feature('hole-rim', 'Polygon', [shell, ring(175, 10, 230, 85)]),
            feature('multi', 'MultiPolygon', [[ring(5, 35, 20, 50)], [ring(-175, 35, -155, 50)]]),
        ];
        const before = structuredClone(originals);
        arm(originals);
        stroke(loop);
        expect(draw.getSelectedIds()).toEqual(['pin', 'line', 'hole-rim', 'multi']);
        expect(map.project).toHaveBeenCalledWith([545, 60]);
        expect(map.project).toHaveBeenCalledWith([520, 0]);
        expect(map.project).toHaveBeenCalledWith([528, 10]);
        expect(draw.getAll().features).toEqual(before);
    });

    it('tests multiple visible world copies and honors the renderWorldCopies setting', () => {
        const mercatorScale = 140 / 360;
        map.getBounds.mockReturnValue({ getWest: () => -180 / mercatorScale, getEast: () => 220 / mercatorScale });
        map.project.mockImplementation(([lng, lat]) => ({ x: lng * mercatorScale + 180, y: lat }));
        const loop = [[25, 25], [350, 25], [350, 85], [250, 85], [250, 50], [120, 50], [120, 85], [25, 85]];
        arm([feature('wrapped-pin', 'Point', [0, 70])]);
        stroke(loop);
        expect(draw.getSelectedIds()).toEqual([]);

        map.getRenderWorldCopies.mockReturnValue(true);
        draw.changeMode(mode);
        stroke(loop);
        expect(draw.getSelectedIds()).toEqual(['wrapped-pin']);
    });

    it('clears selection for a valid empty query and preserves undo and redo', () => {
        const original = point('selected', [170, 120]);
        draw.add(original);
        draw.clearHistory();
        draw.setFeatureProperty('selected', 'edit', 'first');
        draw.setFeatureProperty('selected', 'edit', 'second');
        expect(draw.undo()).toBe(true);
        draw.select('selected').changeMode(mode).on('draw.selectionchange', selected);
        const before = structuredClone(draw.getAll());

        stroke(rectangle);
        expect(draw.getSelectedIds()).toEqual([]);
        expect(draw.getAll()).toEqual(before);
        expect(selected).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ features: [] }));
        expect(draw.canUndo()).toBe(true);
        expect(draw.canRedo()).toBe(true);
        expect(draw.redo()).toBe(true);
        expect(draw.get('selected').properties.edit).toBe('second');
        expect(draw.undo()).toBe(true);
        expect(draw.undo()).toBe(true);
        expect(draw.get('selected')).toEqual(original);
        expect(draw.canUndo()).toBe(false);
    });

    it.each([
        ['short press', [[20, 20], [22, 20]]],
        ['two positions', [[20, 20], [40, 20]]],
        ['zero area', [[20, 20], [40, 20], [60, 20]]],
        ['self-crossing', [[20, 20], [80, 80], [20, 65], [66, 20]]],
        ['self-touching', [[20, 20], [80, 20], [60, 40], [80, 20], [95, 60], [20, 68]]],
    ])('leaves the tool and selection ready after a %s stroke', (_name, points) => {
        const original = point('selected', [170, 120]);
        draw.add(original);
        draw.select('selected').clearHistory().changeMode(mode).on('draw.selectionchange', selected);
        stroke(points);
        expect(draw.getMode()).toBe(mode);
        expect(draw.getSelectedIds()).toEqual(['selected']);
        expect(draw.getAll().features).toEqual([original]);
        expect(draw.canUndo()).toBe(false);
        expect(selected).not.toHaveBeenCalled();
        expect(map.queryRenderedFeatures).not.toHaveBeenCalled();
    });

    it.each(['exception', 'one missing layer', 'all layers missing'])('keeps the selection on query failure from %s', failure => {
        const original = point('selected', [170, 120]);
        draw.add(original);
        draw.select('selected').clearHistory().changeMode(mode).on('draw.selectionchange', selected);
        if (failure === 'exception') {
            map.queryRenderedFeatures.mockImplementation(() => { throw new Error('Style query failed'); });
        } else {
            const layers = map.getStyle().layers.filter(({ source }) => source === 'lasso-test');
            for (const { id } of failure === 'one missing layer' ? layers.slice(0, 1) : layers) map.removeLayer(id);
        }
        stroke(rectangle);
        expect(draw.getMode()).toBe(mode);
        expect(draw.getSelectedIds()).toEqual(['selected']);
        expect(draw.getAll().features).toEqual([original]);
        expect(draw.canUndo()).toBe(false);
        expect(selected).not.toHaveBeenCalled();
        expect(map.queryRenderedFeatures).toHaveBeenCalledTimes(failure === 'exception' ? 1 : 0);
    });

    it('continues to clear Box select on a failed rendered query', () => {
        draw.add(point('selected', [170, 120]));
        draw.select('selected').changeMode('box_select');
        map.queryRenderedFeatures.mockImplementation(() => { throw new Error('Style query failed'); });
        stroke([[70, 60], [110, 100]]);
        expect(draw.getMode()).toBe('simple_select');
        expect(draw.getSelectedIds()).toEqual([]);
    });

    it('closes the preview and leaves the selection intact on Escape and camera changes', () => {
        const context = {
            scale: vi.fn(), clearRect: vi.fn(), beginPath: vi.fn(),
            moveTo: vi.fn(), lineTo: vi.fn(), closePath: vi.fn(), stroke: vi.fn(),
        };
        vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(function () {
            context.canvas = this;
            return context;
        });
        const original = point('selected', [170, 120]);
        draw.add(original);
        draw.select('selected').clearHistory().changeMode(mode).on('draw.selectionchange', selected);
        canvas.focus();
        expect(canvas.style.cursor).toBe('crosshair');
        expect(host.querySelector('.gpis-draw-keyboard-target').hidden).toBe(true);
        expect(key(' ')).toBe(false);
        expect(key('ArrowRight')).toBe(false);
        expect(draw.getActionState()).toEqual({ canFinish: false, canCancel: true });

        for (const interrupt of [() => expect(key('Escape')).toBe(true), () => emit('move')]) {
            mouse('mousedown', rectangle[0]);
            mouse('mousemove', [72, 60]);
            expect(host.querySelector(preview)).toBeNull();
            mouse('mousemove', rectangle[1]);
            mouse('mousemove', rectangle[2]);
            paintFrame();
            expect(context.lineTo).toHaveBeenLastCalledWith(...rectangle[2]);
            expect(context.closePath).toHaveBeenCalled();
            expect(host.querySelector(preview)).not.toBeNull();
            interrupt();
            expect(host.querySelector(preview)).toBeNull();
            mouse('mouseup', rectangle[3]);
            mouse('click', rectangle[3]);
            expect(draw.getMode()).toBe(mode);
            expect(draw.getSelectedIds()).toEqual(['selected']);
        }
        expect(draw.getAll().features).toEqual([original]);
        expect(draw.canUndo()).toBe(false);
        expect(map.queryRenderedFeatures).not.toHaveBeenCalled();
        expect(selected).not.toHaveBeenCalled();
        expect(draw.cancel()).toBe(true);
        expect(draw.getMode()).toBe('simple_select');
    });
});
