import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('maplibre-gl');

import { Map as MapLibreMap } from 'maplibre-gl';
import GPISDraw from '../src/index.js';

const previewSelector = '.gpis-draw-stroke-preview';
const mode = 'draw_freehand_line';
let map, draw, host, canvas, canvasContainer, context, frames, listeners;

beforeEach(() => {
    map = new MapLibreMap();
    listeners = new Map();
    map.on.mockImplementation((type, handler) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(handler);
    });
    map.off.mockImplementation((type, handler) => listeners.get(type)?.delete(handler));
    map.unproject.mockImplementation(([lng, lat]) => ({ lng, lat }));
    map.dragPan = { isEnabled: () => false, enable: vi.fn(), disable: vi.fn() };
    map.touchZoomRotate = { isEnabled: () => true, enable: vi.fn(), disable: vi.fn() };
    map.doubleClickZoom = { isEnabled: () => true, enable: vi.fn(), disable: vi.fn() };

    canvas = map.getCanvas();
    canvas.tabIndex = 0;
    Object.defineProperties(canvas, { clientWidth: { value: 400 }, clientHeight: { value: 250 } });
    canvasContainer = document.createElement('div');
    host = document.createElement('div');
    canvasContainer.append(canvas);
    host.append(canvasContainer);
    document.body.append(host);
    map.getContainer.mockReturnValue(host);
    map.getCanvasContainer.mockReturnValue(canvasContainer);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function () {
        context = {
            canvas: this, scale: vi.fn(), clearRect: vi.fn(), beginPath: vi.fn(),
            moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(),
        };
        return context;
    });

    frames = new Map();
    let nextFrame = 0;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
        frames.set(++nextFrame, callback);
        return nextFrame;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => frames.delete(id));
    draw = new GPISDraw({ sourcePrefix: 'freehand-test' }).addTo(map).changeMode(mode);
    paintFrame();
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
    for (const [id, paint] of [...frames]) {
        if (frames.delete(id)) paint();
    }
}

function mouse(type, [x, y], options = {}) {
    const originalEvent = new MouseEvent(type, { clientX: x + 50, clientY: y + 60, ...options });
    const preventDefault = vi.fn();
    emit(type, { originalEvent, point: { x, y }, lngLat: { lng: 0, lat: 0 }, preventDefault });
    return preventDefault;
}

function finger(x, y, identifier = 7) {
    return { identifier, clientX: x + 50, clientY: y + 60 };
}

function touch(type, touches, changedTouches = touches) {
    const originalEvent = new TouchEvent(type, { bubbles: true, cancelable: true, touches, changedTouches });
    canvas.dispatchEvent(originalEvent);
    const points = (type === 'touchend' ? changedTouches : touches)
        .map(({ clientX, clientY }) => ({ x: clientX - 50, y: clientY - 60 }));
    const preventDefault = vi.fn();
    emit(type, { type, originalEvent, points, lngLats: points.map(() => ({ lng: 0, lat: 0 })), preventDefault });
    return preventDefault;
}

function moveStroke() {
    mouse('mousedown', [20, 30]);
    mouse('mousemove', [23, 30]);
    expect(canvasContainer.querySelector(previewSelector)).toBeTruthy();
}

function addPoint(id, coordinates) {
    draw.add({ type: 'Feature', id, properties: { id }, geometry: { type: 'Point', coordinates } });
}

function keyDown(key) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    canvas.dispatchEvent(event);
    return event.defaultPrevented;
}

describe('freehand line', () => {
    it('samples map-relative CSS pixels and paints once without editing the map source', () => {
        addPoint('existing', [20, 30]);
        draw.clearHistory();
        paintFrame();
        const original = draw.getAll();
        const setData = map.getSource('freehand-test').setData;
        setData.mockClear();
        const created = vi.fn(() => expect(canvasContainer.querySelector(previewSelector)).toBeNull());
        draw.on('draw.create', created);

        expect(mouse('mousedown', [20, 30])).toHaveBeenCalledOnce();
        mouse('mousemove', [22, 32]);
        expect(canvasContainer.querySelector(previewSelector)).toBeNull();
        mouse('mousemove', [23, 30]);
        mouse('mousemove', [24, 32]);
        mouse('mousemove', [26, 30]);
        mouse('mousemove', [30, 34]);
        expect(canvasContainer.querySelector(previewSelector).style.pointerEvents).toBe('none');
        expect(frames.size).toBe(1);
        expect(context.stroke).not.toHaveBeenCalled();
        expect(created).not.toHaveBeenCalled();
        expect(draw.getAll()).toEqual(original);
        expect(draw.canUndo()).toBe(false);
        expect(setData).not.toHaveBeenCalled();
        expect(map.unproject).not.toHaveBeenCalled();

        paintFrame();
        expect(context.moveTo).toHaveBeenCalledWith(20, 30);
        expect(context.lineTo.mock.calls).toEqual([[23, 30], [26, 30], [30, 34]]);
        expect(context.stroke).toHaveBeenCalledOnce();

        mouse('mouseup', [31, 34]);
        expect(created).toHaveBeenCalledOnce();
        const [line] = created.mock.calls[0][0].features;
        expect(line.geometry).toEqual({ type: 'LineString', coordinates: [[20, 30], [23, 30], [26, 30], [30, 34], [31, 34]] });
        expect(draw.getSelectedIds()).toEqual([line.id]);
        expect(draw.getMode()).toBe('simple_select');
        expect(draw.undo()).toBe(true);
        expect(draw.getAll()).toEqual(original);
        expect(draw.undo()).toBe(false);
        expect(draw.redo()).toBe(true);
        expect(draw.get(line.id)).toEqual(line);
    });

    it.each(['mouse', 'touch'])('commits %s release-only movement at 3 px and ignores shorter presses', input => {
        const down = () => input === 'mouse' ? mouse('mousedown', [20, 30]) : touch('touchstart', [finger(20, 30)]);
        const up = x => input === 'mouse' ? mouse('mouseup', [x, 30]) : touch('touchend', [], [finger(x, 30)]);
        expect(down()).toHaveBeenCalledOnce();
        up(22);
        expect(draw.getMode()).toBe(mode);
        expect(draw.canUndo()).toBe(false);
        expect(down()).toHaveBeenCalledOnce();
        up(23);
        expect(draw.getAll().features[0].geometry.coordinates).toEqual([[20, 30], [23, 30]]);
    });

    it('leaves modified and nonprimary presses to the map', () => {
        for (const options of [{ button: 1 }, { button: 2 }, { shiftKey: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }]) {
            expect(mouse('mousedown', [20, 30], options)).not.toHaveBeenCalled();
            mouse('mousemove', [24, 30]);
            mouse('mouseup', [24, 30], options);
        }
        expect(draw.getMode()).toBe(mode);
        expect(draw.canUndo()).toBe(false);
        expect(frames.size).toBe(0);
    });

    it('unwraps successive positions across the dateline in the current world copy', () => {
        const longitudes = new Map([[20, 539], [23, -179], [26, -20], [29, 130], [30, -175]]);
        map.unproject.mockImplementation(([x, lat]) => ({ lng: longitudes.get(x), lat }));
        moveStroke();
        mouse('mousemove', [26, 30]);
        mouse('mousemove', [29, 30]);
        mouse('mouseup', [30, 30]);
        expect(draw.getAll().features[0].geometry.coordinates).toEqual([[539, 30], [541, 30], [700, 30], [850, 30], [905, 30]]);
    });

    it.each([['nonfinite longitude', { lng: NaN, lat: 30 }], ['nonfinite latitude', { lng: 25, lat: Infinity }],
        ['same position in another world copy', { lng: 380, lat: 30 }]])('discards a stroke with %s', (_name, end) => {
        map.unproject.mockImplementationOnce(() => ({ lng: 20, lat: 30 })).mockImplementationOnce(() => end);
        moveStroke();
        mouse('mouseup', [23, 30]);
        expect(draw.getMode()).toBe(mode);
        expect(draw.getAll().features).toEqual([]);
        expect(draw.canUndo()).toBe(false);
        expect(canvasContainer.querySelector(previewSelector)).toBeNull();
    });

    it.each([false, true])('suppresses the origin click and accepts the next press, single-feature mode %s', singleFeature => {
        draw.setSingleFeatureMode(singleFeature);
        moveStroke();
        mouse('mouseup', [20, 30]);
        const [line] = draw.getAll().features;
        expect(line.geometry.coordinates).toEqual([[20, 30], [23, 30], [20, 30]]);
        expect(draw.getMode()).toBe(singleFeature ? 'direct_select' : 'simple_select');
        map.queryRenderedFeatures.mockClear();
        mouse('click', [20, 30]);
        expect(map.queryRenderedFeatures).not.toHaveBeenCalled();
        mouse('mousedown', [20, 30]);
        mouse('mouseup', [20, 30]);
        map.queryRenderedFeatures.mockClear();
        mouse('click', [20, 30]);
        expect(map.queryRenderedFeatures).toHaveBeenCalled();
    });

    it('replaces the complete previous collection in one undo entry in single-feature mode', () => {
        addPoint(0, [20, 30]);
        addPoint('0', [40, 30]);
        const original = draw.getAll();
        draw.setSingleFeatureMode(true).clearHistory();
        moveStroke();
        mouse('mouseup', [26, 30]);
        const replacement = draw.getAll();
        expect(replacement.features).toHaveLength(1);
        expect(draw.getSelectedIds()).toEqual([replacement.features[0].id]);
        expect(draw.getMode()).toBe('direct_select');
        expect(draw.undo()).toBe(true);
        expect(draw.getAll()).toEqual(original);
        expect(draw.undo()).toBe(false);
        expect(draw.redo()).toBe(true);
        expect(draw.getAll()).toEqual(replacement);
    });

    it('keeps a canceled stroke armed and leaves Space and arrow keys available', () => {
        canvas.focus();
        const target = host.querySelector('.gpis-draw-keyboard-target');
        expect(target.hidden).toBe(true);
        expect(canvas.style.cursor).toBe('crosshair');
        expect(keyDown(' ')).toBe(false);
        expect(keyDown('ArrowLeft')).toBe(false);
        moveStroke();
        expect(keyDown('Escape')).toBe(true);
        expect(draw.getMode()).toBe(mode);
        expect(canvasContainer.querySelector(previewSelector)).toBeNull();
        expect(frames.size).toBe(0);
        mouse('mouseup', [30, 30]);
        expect(draw.getAll().features).toEqual([]);
        expect(draw.cancel()).toBe(true);
        expect(draw.getMode()).toBe('simple_select');
        draw.changeMode('draw_line_string');
        expect(target.hidden).toBe(false);
        expect(keyDown(' ')).toBe(true);
    });

    it.each([
        ['pointer exit', () => mouse('mouseout', [405, 30])],
        ['canvas blur', () => canvas.dispatchEvent(new Event('blur'))],
        ['window blur', () => window.dispatchEvent(new Event('blur'))],
        ['page hide', () => window.dispatchEvent(new Event('pagehide'))],
        ['document hidden', () => {
            const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
            document.dispatchEvent(new Event('visibilitychange'));
            hidden.mockRestore();
        }],
        ['camera move', () => emit('move')],
        ['map resize', () => emit('resize')],
        ['mode change', () => draw.changeMode('draw_point')],
        ['detach', () => draw.remove()],
    ])('discards the preview and ignores the stale mouse release after %s', (_name, interrupt) => {
        moveStroke();
        const [strokeFrame] = frames.keys();
        interrupt();
        expect(canvasContainer.querySelector(previewSelector)).toBeNull();
        expect(frames.has(strokeFrame)).toBe(false);
        mouse('mousemove', [26, 30]);
        mouse('mouseup', [26, 30]);
        mouse('click', [26, 30]);
        expect(draw.getAll().features).toEqual([]);
        expect(draw.canUndo()).toBe(false);
    });

    it('hands a second touch to the map before any edit and accepts a fresh stroke', () => {
        const start = finger(20, 30);
        const moved = finger(29, 33);
        const second = finger(120, 40, 8);
        expect(touch('touchstart', [start])).toHaveBeenCalledOnce();
        touch('touchmove', [moved]);
        expect(canvasContainer.querySelector(previewSelector)).toBeTruthy();

        map.on('touchstart', ({ originalEvent }) => {
            if (originalEvent.touches.length > 1) expect(canvasContainer.querySelector(previewSelector)).toBeNull();
        });
        expect(touch('touchstart', [moved, second], [second])).not.toHaveBeenCalled();
        touch('touchend', [moved], [second]);
        touch('touchmove', [finger(33, 36)]);
        touch('touchend', [], [finger(35, 36)]);
        expect(draw.getMode()).toBe(mode);
        expect(draw.getAll().features).toEqual([]);
        expect(draw.canUndo()).toBe(false);
        for (const handler of [map.dragPan, map.touchZoomRotate, map.doubleClickZoom]) {
            expect(handler.enable).not.toHaveBeenCalled();
            expect(handler.disable).not.toHaveBeenCalled();
        }

        expect(touch('touchstart', [start])).toHaveBeenCalledOnce();
        touch('touchmove', [moved]);
        touch('touchend', [], [finger(30, 33)]);
        expect(draw.getAll().features[0].geometry.coordinates).toEqual([[20, 30], [29, 33], [30, 33]]);
    });

    it.each([
        ['touch cancel', () => touch('touchcancel', [], [finger(5, 30)])],
        ['Cancel', () => expect(draw.cancel()).toBe(true)],
        ['camera move', () => emit('move')],
        ['touch exits by less than 3 px before dragging', () => touch('touchmove', [finger(-1, 30)]), false],
    ])('ignores stale touch events after %s', (_name, interrupt, move = true) => {
        expect(touch('touchstart', [finger(1, 30)])).toHaveBeenCalledOnce();
        if (move) touch('touchmove', [finger(5, 30)]);
        const [strokeFrame] = frames.keys();
        interrupt();
        expect(canvasContainer.querySelector(previewSelector)).toBeNull();
        expect(frames.has(strokeFrame)).toBe(false);
        touch('touchmove', [finger(10, 30)]);
        touch('touchend', [], [finger(12, 30)]);
        expect(draw.getMode()).toBe(mode);
        expect(draw.canUndo()).toBe(false);

        mouse('mousedown', [20, 30]);
        mouse('mouseup', [23, 30]);
        expect(draw.getAll().features).toHaveLength(1);
    });
});
