import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('maplibre-gl');

import { Map } from 'maplibre-gl';
import GPISDraw, { GPISDrawControl } from '../src/index.js';

function createMap() {
  const map = new Map();
  const container = document.createElement('div');
  const canvas = map.getCanvas();
  canvas.tabIndex = 0;
  container.append(canvas);
  document.body.append(container);
  map.getContainer.mockReturnValue(container);
  map.addControl.mockImplementation(control => {
    container.append(control.onAdd(map));
    return map;
  });
  map.removeControl.mockImplementation(control => {
    control.onRemove(map);
    return map;
  });
  return map;
}

function button(map, name) {
  return map.getContainer().querySelector(`button[aria-label="${name}"]`);
}

afterEach(() => document.body.replaceChildren());

describe('GPISDrawControl', () => {
  it('activates drawing modes, reflects mode changes, and focuses the map', () => {
    const map = createMap();
    const draw = new GPISDraw();
    const control = new GPISDrawControl(draw);
    map.addControl(control);
    try {
      const tools = [
        ['Draw point', 'draw_point'],
        ['Draw line', 'draw_line_string'],
        ['Draw polygon', 'draw_polygon'],
        ['Draw rectangle', 'draw_rectangle'],
        ['Draw circle', 'draw_circle'],
      ];
      for (const [label, mode] of tools) {
        const tool = button(map, label);
        tool.focus();
        tool.click();
        expect(draw.getMode()).toBe(mode);
        expect(tool.getAttribute('aria-pressed')).toBe('true');
        expect(document.activeElement).toBe(map.getCanvas());
      }

      draw.changeMode('draw_point');
      expect(button(map, 'Draw circle').getAttribute('aria-pressed')).toBe('false');
      expect(button(map, 'Draw point').getAttribute('aria-pressed')).toBe('true');
      button(map, 'Draw point').click();
      expect(draw.getMode()).toBe('simple_select');
    } finally {
      map.removeControl(control);
    }
  });

  it('enables Delete when a feature is selected and removes that feature', () => {
    const map = createMap();
    const draw = new GPISDraw();
    draw.add({
      type: 'Feature',
      id: 'point',
      properties: {},
      geometry: { type: 'Point', coordinates: [1, 2] },
    });
    const control = new GPISDrawControl(draw);
    map.addControl(control);
    try {
      const remove = button(map, 'Delete selected features');
      expect(remove.disabled).toBe(true);
      draw.select('point');
      expect(remove.disabled).toBe(false);
      remove.click();
      expect(draw.get('point')).toBeNull();
      expect(remove.disabled).toBe(true);
    } finally {
      map.removeControl(control);
    }
  });

  it('rejects an attached editor and leaves its manual attachment active', () => {
    const map = createMap();
    const draw = new GPISDraw({ sourcePrefix: 'editor' }).addTo(map);
    const control = new GPISDrawControl(draw);
    try {
      expect(() => map.addControl(control)).toThrow('requires a detached GPISDraw');
      expect(map.getSource('editor')).toBeDefined();
      expect(button(map, 'Draw point')).toBeNull();
    } finally {
      draw.remove();
    }
  });

  it('removes resources, unsubscribes, and leaves saved features available', () => {
    const map = createMap();
    const draw = new GPISDraw({ sourcePrefix: 'editor' });
    const control = new GPISDrawControl(draw);
    draw.add({
      type: 'Feature',
      id: 'point',
      properties: {},
      geometry: { type: 'Point', coordinates: [1, 2] },
    });
    map.addControl(control);
    const point = button(map, 'Draw point');
    point.click();
    expect(point.getAttribute('aria-pressed')).toBe('true');

    map.removeControl(control);
    expect(point.isConnected).toBe(false);
    expect(map.getSource('editor')).toBeUndefined();
    expect(draw.getAll().features).toMatchObject([{ id: 'point' }]);

    map.addControl(control);
    try {
      draw.changeMode('draw_polygon');
      expect(point.getAttribute('aria-pressed')).toBe('true');
      point.click();
      expect(draw.getMode()).toBe('draw_polygon');
    } finally {
      map.removeControl(control);
    }
  });

  it('leaves a newer manual attachment on the same map active', () => {
    const map = createMap();
    const draw = new GPISDraw({ sourcePrefix: 'editor' });
    const control = new GPISDrawControl(draw);
    map.addControl(control);
    const point = button(map, 'Draw point');

    draw.remove().addTo(map);
    try {
      const source = map.getSource('editor');
      expect(point.disabled).toBe(true);
      point.click();
      expect(draw.getMode()).toBe('simple_select');

      map.removeControl(control);
      expect(point.isConnected).toBe(false);
      expect(map.getSource('editor')).toBe(source);
      draw.changeMode('draw_polygon');
      expect(draw.getMode()).toBe('draw_polygon');
    } finally {
      map.removeControl(control);
      draw.remove();
    }
  });
});
