import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('maplibre-gl');

import { Map } from 'maplibre-gl';
import GPISDraw from '../src/index.js';
import { calculateGeodesicDistance, createCirclePolygon } from '../src/utils/geometry.js';

let map;
let draw;
let canvas;
let zoomEnabled;

beforeEach(() => {
    map = new Map();
    canvas = map.getCanvas();
    document.body.append(canvas);
    let panEnabled = true;
    map.dragPan = {
        isEnabled: () => panEnabled,
        enable: vi.fn(() => { panEnabled = true; }),
        disable: vi.fn(() => { panEnabled = false; }),
    };
    zoomEnabled = true;
    map.doubleClickZoom = {
        isEnabled: () => zoomEnabled,
        enable: vi.fn(() => { zoomEnabled = true; }),
        disable: vi.fn(() => { zoomEnabled = false; }),
    };
    map.project.mockImplementation(([x, y]) => ({ x, y }));
    map.unproject.mockImplementation(([lng, lat]) => ({ lng, lat }));
    draw = new GPISDraw({ selectionBuffer: 3, touchHitBuffer: 16 }).addTo(map);
});

afterEach(() => {
    draw.remove();
    canvas.remove();
});

function mapEvent(type, event) {
    const [, listener] = map.on.mock.calls.findLast(([name]) => name === type);
    listener(event);
}

function finger(x = 100, y = 100, identifier = 7) {
    return { identifier, clientX: x, clientY: y };
}

function touch(type, touches, changedTouches, timeStamp, target = canvas) {
    const originalEvent = new TouchEvent(type, { bubbles: true, cancelable: true, touches, changedTouches });
    if (timeStamp !== undefined) Object.defineProperty(originalEvent, 'timeStamp', { value: timeStamp });
    target.dispatchEvent(originalEvent);
    if (target !== canvas) return;
    const points = (type === 'touchend' ? changedTouches : touches).map(({ clientX: x, clientY: y }) => ({ x, y }));
    const preventDefault = vi.fn();
    mapEvent(type, {
        type, originalEvent, points, lngLats: points.map(({ x, y }) => ({ lng: x, lat: y })),
        preventDefault,
    });
    return preventDefault;
}

function tap(x, y) {
    const contact = finger(x, y);
    touch('touchstart', [contact], [contact]);
    touch('touchend', [], [contact]);
}

function mouse(type, { clientX: x, clientY: y, ...options }, timeStamp) {
    const originalEvent = new MouseEvent(type, { clientX: x, clientY: y, cancelable: true, ...options });
    if (timeStamp !== undefined) Object.defineProperty(originalEvent, 'timeStamp', { value: timeStamp });
    mapEvent(type, { originalEvent, point: { x, y }, lngLat: { lng: x, lat: y }, preventDefault() {} });
    return originalEvent;
}

describe('touch activation', () => {
    it('uses the release coordinates, skips a matching compatibility click, and accepts a mouse at the same spot', () => {
        draw.changeMode('draw_line_string');
        const start = finger();
        const release = finger(101, 102);
        touch('touchstart', [start], [start], 1000);
        expect(zoomEnabled).toBe(false);
        touch('touchend', [], [release], 1040);
        expect(zoomEnabled).toBe(true);

        mouse('click', release, 1041);
        expect(draw.getActionState().canFinish).toBe(false);

        canvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }));
        mouse('click', release, 1042);
        expect(draw.finish()).toBe(true);
        expect(draw.getAll().features[0].geometry.coordinates).toEqual([[101, 102], [101, 102]]);
    });

    it.each([
        ['movement beyond the threshold, even if it returns', (contact) => {
            const away = finger(110, 110);
            touch('touchmove', [away], [away], 1020);
            touch('touchend', [], [contact], 1040);
        }],
        ['movement at release without a move event', () => touch('touchend', [], [finger(105, 100)], 1040)],
        ['a release from a different contact', () => touch('touchend', [], [finger(100, 100, 8)], 1040)],
        ['a second contact outside the map', (contact) => {
            const other = finger(200, 200, 8);
            touch('touchstart', [contact, other], [other], 1010, document.body);
            touch('touchend', [contact], [other], 1020, document.body);
            touch('touchend', [], [contact], 1030);
        }],
        ['a hold', (contact) => touch('touchend', [], [contact], 1500)],
        ['touchcancel', (contact) => touch('touchcancel', [], [contact], 1040)],
        ['window blur', (contact) => {
            window.dispatchEvent(new Event('blur'));
            touch('touchend', [], [contact], 1040);
        }],
        ['a mode change during contact', (contact) => {
            draw.changeMode('draw_point');
            touch('touchend', [], [contact], 1040);
        }],
    ])('rejects %s without affecting the next tap', (_label, reject) => {
        draw.changeMode('draw_point');
        const contact = finger();
        touch('touchstart', [contact], [contact], 1000);
        reject(contact);
        expect(zoomEnabled).toBe(true);
        expect(draw.getAll().features).toHaveLength(0);
        expect(draw.getMode()).toBe('draw_point');

        tap(101, 102);
        expect(draw.getAll().features[0].geometry.coordinates).toEqual([101, 102]);
    });

    it('ignores a touch-generated context menu and handles a following mouse right click', () => {
        draw.changeMode('draw_line_string');
        tap(80, 80);
        tap(120, 110);
        const contact = finger();
        touch('touchstart', [contact], [contact], 1000);
        const contextmenu = mouse('contextmenu', contact, 1500);
        expect(contextmenu.defaultPrevented).toBe(true);
        expect(draw.getMode()).toBe('draw_line_string');
        expect(draw.getAll().features).toHaveLength(0);
        touch('touchend', [], [contact], 1550);

        canvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }));
        mouse('contextmenu', { ...contact, button: 2 }, 1551);
        expect(draw.getAll().features[0].geometry.coordinates).toEqual([[80, 80], [120, 110]]);
    });

    it.each([true, false])('restores a map with double-click zoom originally enabled = %s on detach', (enabled) => {
        zoomEnabled = enabled;
        const contact = finger();
        draw.changeMode('draw_polygon');
        touch('touchstart', [contact], [contact]);
        draw.remove();

        expect(map.doubleClickZoom.isEnabled()).toBe(enabled);
        expect(map.doubleClickZoom.enable).toHaveBeenCalledTimes(enabled ? 1 : 0);
        for (const [type, handler] of map.on.mock.calls.filter(([type]) => type.startsWith('touch'))) {
            expect(map.off).toHaveBeenCalledWith(type, handler);
        }
    });
});

function hitsAt(...hits) {
    map.queryRenderedFeatures.mockImplementation(region => {
        const [[left, top], [right, bottom]] = Array.isArray(region[0]) ? region : [region, region];
        return hits.filter(({ at: [x, y] }) => left <= x && x <= right && top <= y && y <= bottom)
            .map(({ properties }) => ({ properties }));
    });
}

describe('touch hit buffer', () => {
    it('selects stored features in both selection modes with a separate tolerance', () => {
        draw.add({ type: 'Feature', id: 'line', geometry: { type: 'LineString', coordinates: [[100, 100], [200, 100]] }, properties: {} });
        draw.add({ type: 'Feature', id: 'point', geometry: { type: 'Point', coordinates: [200, 150] }, properties: {} });
        hitsAt({ at: [100, 100], properties: { id: 'line' } }, { at: [200, 150], properties: { id: 'point' } });
        const selections = [];
        draw.on('draw.selectionchange', ({ features }) => selections.push(features.map(({ id }) => id)));

        mouse('click', finger(90, 100));
        expect(draw.getSelectedIds()).toEqual([]);
        tap(90, 100);
        expect(draw.getSelectedIds()).toEqual(['line']);
        expect(draw.getMode()).toBe('direct_select');
        tap(190, 150);
        expect(draw.getSelectedIds()).toEqual(['point']);
        expect(draw.getMode()).toBe('simple_select');
        expect(selections).toEqual([['line'], ['point']]);
    });

    it('chooses the nearer eligible endpoint even when the farther hit is returned first', () => {
        draw.add({ type: 'Feature', id: 'line', geometry: { type: 'LineString', coordinates: [[100, 100], [114, 100]] }, properties: {} });
        hitsAt(
            { at: [114, 100], properties: { meta: 'line-endpoint', endpoint: 'end' } },
            { at: [100, 100], properties: { meta: 'line-endpoint', endpoint: 'start' } },
        );
        draw.changeMode('extend_line', { featureId: 'line' });
        tap(103, 110);
        expect(draw.getActionState().canFinish).toBe(false);
        tap(80, 110);
        expect(draw.finish()).toBe(true);
        expect(draw.get('line').geometry.coordinates).toEqual([[80, 110], [100, 100], [114, 100]]);
    });
});

function addFeature(id, type, coordinates, properties = {}) {
    draw.add({ type: 'Feature', id, geometry: { type, coordinates }, properties });
}

function renderedGeometry(id) {
    return map.getSource(draw.options.sourcePrefix).setData.mock.lastCall[0].features
        .find(feature => feature.id === id)?.geometry;
}

const vertex = (at, path, parent = 'line') => ({ at, properties: { meta: 'vertex', parent, coord_path: path } });

function editLine() {
    const coordinates = [[100, 50, 12], [112, 50], [160, 75]];
    addFeature('line', 'LineString', coordinates);
    draw.changeMode('direct_select', { featureId: 'line' });
    draw.clearHistory();
    hitsAt(
        vertex([112, 50], '0.1'),
        vertex([104, 52], '0.0', 'other-feature'),
        vertex([104, 53], '0.99'),
        vertex([100, 50], '0.0'),
        { at: [104, 53], properties: { id: 'line' } },
    );
    return coordinates;
}

describe('single-finger edits', () => {
    it('claims a selected group within the touch buffer and saves the move as one edit', () => {
        addFeature('a', 'Point', [100, 50]);
        addFeature('b', 'Point', [140, 50]);
        draw.select(['a', 'b']).clearHistory();
        hitsAt({ at: [100, 50], properties: { id: 'a' } });
        const updates = vi.fn();
        draw.on('draw.update', updates);

        const start = finger(88, 50);
        mouse('mousedown', start);
        expect(map.dragPan.isEnabled()).toBe(true);
        expect(touch('touchstart', [start], [start])).toHaveBeenCalledOnce();
        expect(map.dragPan.isEnabled()).toBe(false);
        const move = finger(110, 60);
        touch('touchmove', [move], [move]);
        expect(renderedGeometry('a').coordinates).toEqual([122, 60]);
        expect(draw.get('a').geometry.coordinates).toEqual([100, 50]);
        expect(draw.canUndo()).toBe(false);

        touch('touchend', [], [finger(116, 65)]);
        expect(draw.get('a').geometry.coordinates).toEqual([128, 65]);
        expect(draw.get('b').geometry.coordinates).toEqual([168, 65]);
        expect(map.dragPan.isEnabled()).toBe(true);
        expect(updates).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: 'move' }));
        expect(draw.undo()).toBe(true);
        expect(draw.get('a').geometry.coordinates).toEqual([100, 50]);
        expect(draw.get('b').geometry.coordinates).toEqual([140, 50]);
        expect(draw.undo()).toBe(false);
    });

    it('routes a stationary lift on a selected body through tap selection', () => {
        addFeature('line', 'LineString', [[100, 50], [130, 50]]);
        draw.select('line').clearHistory();
        hitsAt({ at: [100, 50], properties: { id: 'line' } });
        const start = finger(100, 50);
        expect(touch('touchstart', [start], [start], 1000)).toHaveBeenCalledOnce();
        touch('touchend', [], [start], 1040);
        expect(draw.getMode()).toBe('direct_select');
        expect(draw.getSelectedIds()).toEqual(['line']);
        expect(map.dragPan.isEnabled()).toBe(true);
        expect(draw.canUndo()).toBe(false);
    });

    it.each([50, 80])('leaves a press at x=%s to MapLibre even if the contact moves over a selection', x => {
        addFeature('unselected', 'Point', [50, 50]);
        addFeature('selected', 'Point', [120, 50]);
        draw.select('selected').clearHistory();
        hitsAt({ at: [50, 50], properties: { id: 'unselected' } }, { at: [120, 50], properties: { id: 'selected' } });
        const start = finger(x, 50);
        const move = finger(120, 50);
        expect(touch('touchstart', [start], [start])).not.toHaveBeenCalled();
        touch('touchmove', [move], [move]);
        touch('touchend', [], [move]);
        expect(draw.getSelectedIds()).toEqual(['selected']);
        expect(draw.canUndo()).toBe(false);
        expect(map.dragPan.disable).not.toHaveBeenCalled();
    });

    it('drags the nearest eligible vertex ahead of the body and keeps the finger offset', () => {
        const original = editLine();
        const start = finger(104, 53);
        const move = finger(115, 60);
        expect(touch('touchstart', [start], [start])).toHaveBeenCalledOnce();
        touch('touchmove', [move], [move]);
        expect(renderedGeometry('line').coordinates).toEqual([[111, 57, 12], [112, 50], [160, 75]]);
        expect(draw.get('line').geometry.coordinates).toEqual(original);

        touch('touchend', [], [finger(120, 63)]);
        expect(draw.get('line').geometry.coordinates).toEqual([[116, 60, 12], [112, 50], [160, 75]]);
        expect(map.dragPan.isEnabled()).toBe(true);
        expect(draw.undo()).toBe(true);
        expect(draw.get('line').geometry.coordinates).toEqual(original);
        expect(draw.undo()).toBe(false);
    });

    it('uses the visible world copy to choose a vertex and updates its stored coordinates', () => {
        addFeature('line', 'LineString', [[20, 50], [28, 50], [60, 72]]);
        draw.changeMode('direct_select', { featureId: 'line' });
        hitsAt(vertex([388, 50], '0.1'), vertex([380, 50], '0.0'));
        const start = finger(382, 50);
        expect(touch('touchstart', [start], [start])).toHaveBeenCalledOnce();
        touch('touchend', [], [finger(375, 60)]);
        expect(draw.get('line').geometry.coordinates).toEqual([[13, 60], [28, 50], [60, 72]]);
    });

    it('places a tapped vertex in its stored world copy', () => {
        addFeature('line', 'LineString', [[20, 50], [28, 50], [60, 72]]);
        draw.changeMode('direct_select', { featureId: 'line' });
        draw.clearHistory();
        hitsAt(vertex([388, 50], '0.1'), vertex([380, 50], '0.0'));

        tap(382, 50);
        expect(draw.getActionState().placement).toBe('vertex_destination');
        expect(draw.canUndo()).toBe(false);
        tap(375, 60);

        expect(draw.get('line').geometry.coordinates).toEqual([[15, 60], [28, 50], [60, 72]]);
        expect(draw.getActionState().placement).toBeUndefined();
        expect(draw.undo()).toBe(true);
        expect(draw.get('line').geometry.coordinates[0]).toEqual([20, 50]);
        expect(draw.canUndo()).toBe(false);
    });

    it('moves the selected body in direct select when the press misses its vertices', () => {
        editLine();
        hitsAt(
            vertex([112, 50], '0.1'), vertex([160, 75], '0.2'),
            { at: [138, 65], properties: { id: 'line' } },
        );
        const start = finger(138, 65);
        expect(touch('touchstart', [start], [start])).toHaveBeenCalledOnce();
        const move = finger(153, 72);
        touch('touchmove', [move], [move]);
        touch('touchend', [], [move]);
        expect(draw.get('line').geometry.coordinates).toEqual([[115, 57, 12], [127, 57], [175, 82]]);
    });

    it('resizes from the nearest eligible rectangle corner and holds the opposite corner fixed', () => {
        const ring = [[100, 40], [118, 40], [118, 65], [100, 65], [100, 40]];
        addFeature('rect', 'Polygon', [ring], { shapeType: 'rectangle' });
        draw.changeMode('resize_shape', { featureId: 'rect' }).clearHistory();
        hitsAt(
            { at: [118, 40], properties: { meta: 'resize-handle', parent: 'rect', handleIndex: 1 } },
            { at: [106, 43], properties: { meta: 'resize-handle', parent: 'other', handleIndex: 2 } },
            { at: [100, 40], properties: { meta: 'resize-handle', parent: 'rect', handleIndex: 0 } },
        );
        const start = finger(106, 43);
        expect(touch('touchstart', [start], [start])).toHaveBeenCalledOnce();
        const end = finger(93, 27);
        touch('touchmove', [end], [end]);
        expect(draw.get('rect').geometry.coordinates).toEqual([ring]);
        touch('touchend', [], [end]);

        expect(draw.get('rect').geometry.coordinates).toEqual([[[87, 24], [118, 24], [118, 65], [87, 65], [87, 24]]]);
        expect(map.dragPan.isEnabled()).toBe(true);
        expect(draw.undo()).toBe(true);
        expect(draw.get('rect').geometry.coordinates).toEqual([ring]);
        expect(draw.undo()).toBe(false);
    });

    it('saves a circle resize through the same radius preview and undo path', () => {
        const center = [0, 40];
        const original = createCirclePolygon(center, [12, 40]);
        addFeature('circle', 'Polygon', original.coordinates, { shapeType: 'circle' });
        draw.changeMode('resize_shape', { featureId: 'circle' }).clearHistory();
        hitsAt({ at: [12, 40], properties: { meta: 'resize-handle', parent: 'circle', handleIndex: 0 } });
        const resizePreview = vi.fn();
        draw.on('draw.resizepreview', resizePreview);

        const start = finger(10, 44);
        const move = finger(20, 44);
        expect(touch('touchstart', [start], [start])).toHaveBeenCalledOnce();
        touch('touchmove', [move], [move]);
        const radius = calculateGeodesicDistance(center, [22, 40]);
        expect(resizePreview.mock.lastCall[0].radiusMeters).toBeCloseTo(radius);
        expect(draw.get('circle').geometry).toEqual(original);

        touch('touchend', [], [move]);
        expect(draw.get('circle').geometry.coordinates[0][0]).toEqual([22, 40]);
        expect(draw.get('circle').properties.circleRadiusMeters).toBeCloseTo(radius);
        expect(draw.undo()).toBe(true);
        expect(draw.get('circle').geometry).toEqual(original);
        expect(draw.undo()).toBe(false);
    });
});

describe('touch edit cancellation', () => {
    it.each([false, true])('returns a vertex press to MapLibre when a second contact lands, moved=%s', moved => {
        const original = editLine();
        const first = finger(100, 50);
        const position = moved ? finger(96, 60) : first;
        const second = finger(180, 85, 8);
        touch('touchstart', [first], [first]);
        expect(map.dragPan.isEnabled()).toBe(false);
        if (moved) touch('touchmove', [position], [position]);

        // A contact off the map still reaches the document before MapLibre's listeners.
        touch('touchstart', [position, second], [second], undefined, document.body);
        expect(map.dragPan.isEnabled()).toBe(true);
        expect(renderedGeometry('line').coordinates).toEqual(original);
        touch('touchend', [position], [second], undefined, document.body);
        const later = finger(90, 70);
        touch('touchmove', [later], [later]);
        touch('touchend', [], [later]);
        expect(draw.get('line').geometry.coordinates).toEqual(original);
        expect(draw.canUndo()).toBe(false);
    });

    it.each([
        ['touchcancel', moved => touch('touchcancel', [], [moved])],
        ['canvas blur', () => canvas.dispatchEvent(new Event('blur'))],
        ['window blur', () => window.dispatchEvent(new Event('blur'))],
        ['pagehide', () => window.dispatchEvent(new Event('pagehide'))],
        ['document hidden', () => {
            const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
            document.dispatchEvent(new Event('visibilitychange'));
            hidden.mockRestore();
        }],
        ['mode change', () => draw.changeMode('simple_select')],
        ['detach', () => draw.remove()],
        ['deselect', () => draw.select([])],
        ['Cancel', () => expect(draw.cancel()).toBe(true)],
    ])('discards a moved vertex on %s', (_name, interrupt) => {
        const original = editLine();
        const start = finger(100, 50);
        const move = finger(96, 60);
        touch('touchstart', [start], [start]);
        touch('touchmove', [move], [move]);
        expect(renderedGeometry('line').coordinates).not.toEqual(original);

        interrupt(move);
        expect(map.dragPan.isEnabled()).toBe(true);
        touch('touchend', [], [move]);
        expect(draw.get('line').geometry.coordinates).toEqual(original);
        expect(draw.canUndo()).toBe(false);
    });

    it('releases a vertex press synchronously when its target is replaced before moving', () => {
        editLine();
        const start = finger(100, 50);
        touch('touchstart', [start], [start]);
        const replacement = [[80, 30], [81, 31]];
        addFeature('line', 'LineString', replacement);
        expect(map.dragPan.isEnabled()).toBe(true);
        const end = finger(120, 44);
        touch('touchmove', [end], [end]);
        touch('touchend', [], [end]);
        expect(draw.get('line').geometry.coordinates).toEqual(replacement);
    });

    it('keeps an initially disabled dragPan disabled after a vertex cancellation', () => {
        editLine();
        map.dragPan.disable();
        const start = finger(100, 50);
        expect(touch('touchstart', [start], [start])).toHaveBeenCalledOnce();
        touch('touchcancel', [], [start]);
        expect(map.dragPan.isEnabled()).toBe(false);
        expect(map.dragPan.enable).not.toHaveBeenCalled();
    });

    it('restores desktop dragPan on blur before a pressed vertex creates a draft', () => {
        const original = editLine();
        hitsAt(vertex([100, 50], '0.0'));
        mouse('mousedown', finger(100, 50));
        expect(map.dragPan.isEnabled()).toBe(false);
        canvas.dispatchEvent(new Event('blur'));
        expect(map.dragPan.isEnabled()).toBe(true);
        mouse('mouseup', finger(120, 50));
        expect(draw.get('line').geometry.coordinates).toEqual(original);
        expect(draw.canUndo()).toBe(false);
    });
});

describe('shared vertices on touch', () => {
    const side = [[100, 50, 21], [135, 40]];

    function editSharedLine() {
        const original = editLine();
        addFeature('side', 'LineString', side);
        draw.setSharedVertexEditing(true).clearHistory();
        return original;
    }

    it('keeps the finger offset and commits both vertex drafts on lift', () => {
        const original = editSharedLine();
        const updates = vi.fn();
        draw.on('draw.update', updates);
        const start = finger(104, 53);
        const move = finger(115, 60);
        touch('touchstart', [start], [start]);
        touch('touchmove', [move], [move]);
        expect(renderedGeometry('line').coordinates[0]).toEqual([111, 57, 12]);
        expect(renderedGeometry('side').coordinates[0]).toEqual([111, 57, 21]);
        expect(draw.get('line').geometry.coordinates).toEqual(original);
        expect(draw.get('side').geometry.coordinates).toEqual(side);

        touch('touchend', [], [finger(120, 63)]);
        expect(draw.get('line').geometry.coordinates[0]).toEqual([116, 60, 12]);
        expect(draw.get('side').geometry.coordinates[0]).toEqual([116, 60, 21]);
        expect(updates).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            action: 'change_coordinates', features: [draw.get('line'), draw.get('side')],
        }));
        expect(draw.undo()).toBe(true);
        expect(draw.get('line').geometry.coordinates).toEqual(original);
        expect(draw.get('side').geometry.coordinates).toEqual(side);
        expect(draw.canUndo()).toBe(false);
    });

    it('keeps both vertex addresses when the user pinches between taps', () => {
        const original = editSharedLine();
        tap(100, 50);
        expect(draw.getActionState().placement).toBe('vertex_destination');
        const first = finger(140, 50);
        const second = finger(180, 85, 8);
        touch('touchstart', [first], [first]);
        touch('touchstart', [first, second], [second]);
        touch('touchend', [first], [second]);
        touch('touchend', [], [first]);
        expect(draw.getActionState().placement).toBe('vertex_destination');
        expect(draw.get('line').geometry.coordinates).toEqual(original);
        expect(draw.get('side').geometry.coordinates).toEqual(side);
        expect(draw.getSelectedIds()).toEqual(['line']);
        expect(draw.canUndo()).toBe(false);

        tap(125, 68);
        expect(draw.getActionState().placement).toBeUndefined();
        expect(draw.get('line').geometry.coordinates[0]).toEqual([125, 68, 12]);
        expect(draw.get('side').geometry.coordinates[0]).toEqual([125, 68, 21]);
    });

    it('drops all linked drag drafts when a second finger lands', () => {
        const original = editSharedLine();
        addFeature('redo', 'Point', [200, 20]);
        expect(draw.undo()).toBe(true);
        draw.changeMode('direct_select', { featureId: 'line' });
        const updates = vi.fn();
        draw.on('draw.update', updates);
        const start = finger(100, 50);
        const move = finger(96, 60);
        const second = finger(180, 85, 8);
        touch('touchstart', [start], [start]);
        touch('touchmove', [move], [move]);
        expect(renderedGeometry('side').coordinates[0]).toEqual([96, 60, 21]);

        touch('touchstart', [move, second], [second], undefined, document.body);
        expect(map.dragPan.isEnabled()).toBe(true);
        expect(renderedGeometry('line').coordinates).toEqual(original);
        expect(renderedGeometry('side').coordinates).toEqual(side);
        touch('touchend', [move], [second], undefined, document.body);
        touch('touchend', [], [move]);
        expect(draw.get('line').geometry.coordinates).toEqual(original);
        expect(draw.get('side').geometry.coordinates).toEqual(side);
        expect(draw.getSelectedIds()).toEqual(['line']);
        expect(draw.canUndo()).toBe(false);
        expect(draw.canRedo()).toBe(true);
        expect(updates).not.toHaveBeenCalled();
    });
});
