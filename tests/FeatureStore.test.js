import { describe, it, expect, beforeEach, vi } from 'vitest';
import { FeatureStore } from '../src/core/FeatureStore.js';

let store;
beforeEach(() => { store = new FeatureStore(); });

const feature = {
  type: 'Feature',
  id: 'f1',
  geometry: { type: 'Polygon', coordinates: [[[0,0],[1,0],[1,1],[0,0]]] },
  properties: {},
};

describe('FeatureStore', () => {
  it('starts empty', () => expect(store.getAll().features.length).toBe(0));

  it('adds and retrieves a feature by id', () => {
    store.add(feature);
    expect(store.get('f1')).toBeDefined();
  });

  it('preserves supplied numeric and empty-string IDs', () => {
    expect(store.add({ ...feature, id: 7 })).toBe(7);
    expect(store.add({ ...feature, id: 0 })).toBe(0);
    expect(store.add({ ...feature, id: '' })).toBe('');
  });

  it('keeps imported features when generating IDs for new features', () => {
    const existingId = store.add({ ...feature, id: 'gpis-draw-1' });
    const newId = store.add({ ...feature, id: undefined });

    expect(newId).not.toBe(existingId);
    expect(store.getIds()).toEqual([existingId, newId]);
  });

  it('deletes a feature', () => {
    store.add(feature);
    store.delete('f1');
    // get() returns null for missing features
    expect(store.get('f1')).toBeNull();
  });

  it('getAll returns all features as a FeatureCollection', () => {
    store.add(feature);
    expect(store.getAll().features.length).toBe(1);
  });

  it('deleteAll removes all features', () => {
    store.add(feature);
    store.deleteAll();
    expect(store.getAll().features.length).toBe(0);
  });

  it('update() merges geometry changes', () => {
    store.add(feature);
    const updatedGeometry = { type: 'Polygon', coordinates: [[[0,0],[2,0],[2,2],[0,0]]] };
    store.update('f1', { geometry: updatedGeometry });
    const result = store.get('f1');
    expect(result.geometry.coordinates[0][1]).toEqual([2, 0]);
  });

  it('update() merges properties without overwriting existing ones', () => {
    store.add({ ...feature, properties: { existing: 'yes' } });
    store.update('f1', { properties: { newKey: 'newValue' } });
    const result = store.get('f1');
    expect(result.properties.newKey).toBe('newValue');
    expect(result.properties.existing).toBe('yes');
  });

  it('update() is a no-op for unknown id', () => {
    expect(() => store.update('nonexistent', { geometry: feature.geometry })).not.toThrow();
  });

  it('setProperty() sets a single property by key', () => {
    store.add(feature);
    store.setProperty('f1', 'myKey', 'myValue');
    expect(store.get('f1').properties.myKey).toBe('myValue');
  });

  it('setProperty() overwrites an existing property', () => {
    store.add({ ...feature, properties: { color: 'red' } });
    store.setProperty('f1', 'color', 'blue');
    expect(store.get('f1').properties.color).toBe('blue');
  });

  it('setProperty() is a no-op for unknown id', () => {
    expect(() => store.setProperty('nonexistent', 'key', 'value')).not.toThrow();
  });

  it('getIds() returns array of feature ids', () => {
    store.add(feature);
    expect(store.getIds()).toContain('f1');
  });

  it('count() returns the number of stored features', () => {
    expect(store.count()).toBe(0);
    store.add(feature);
    expect(store.count()).toBe(1);
  });

  it('has() returns true when feature exists', () => {
    store.add(feature);
    expect(store.has('f1')).toBe(true);
  });

  it('has() returns false when feature does not exist', () => {
    expect(store.has('nonexistent')).toBe(false);
  });

  it('rolls back a group without history even if the caller catches a nested write failure', () => {
    const id = store.add({ ...feature, id: 'gpis-draw-1' });
    store.add({ ...feature, id: 'middle' });
    store.add({ ...feature, id: 'last' });
    const original = store.get(id);
    const { geometry, properties } = original;
    const failure = new Error('write failed');

    expect(() => store.edit(() => {
      store.setProperty(id, 'temporary', true);
      store.delete('middle');
      store.add({ ...feature, id: undefined });
      try {
        store.update(id, {
          geometry: { type: 'Point', coordinates: [2, 3] },
          get properties() { throw failure; },
        });
      } catch (error) {
        expect(error).toBe(failure);
      }
    })).toThrow(failure);

    expect(store.get(id)).toBe(original);
    expect(original.geometry).toBe(geometry);
    expect(original.properties).toBe(properties);
    expect(store.getIds()).toEqual([id, 'middle', 'last']);
    expect(store.add({ ...feature, id: undefined })).toBe('gpis-draw-2');
  });

  it('retains undo and redo when preparing the history entry fails', () => {
    const historyChanged = vi.fn();
    store = new FeatureStore(historyChanged);
    store.add(feature);
    store.add({ ...feature, id: 'middle' });
    store.add({ ...feature, id: 'redo' });
    store.replay('undo');
    historyChanged.mockClear();
    const original = store.get('f1');
    const middle = store.get('middle');
    const { properties } = middle;

    expect(() => store.edit(() => {
      store.add({ ...feature, id: 'temporary' });
      store.delete('f1');
      store.setProperty('middle', 'uncloneable', { callback() {} });
    })).toThrow(expect.objectContaining({ name: 'DataCloneError' }));

    expect(store.get('f1')).toBe(original);
    expect(store.get('middle')).toBe(middle);
    expect(middle.properties).toBe(properties);
    expect(store.getIds()).toEqual(['f1', 'middle']);
    expect(historyChanged).not.toHaveBeenCalled();
    expect(store.canUndo()).toBe(true);
    expect(store.canRedo()).toBe(true);
    store.replay('redo');
    expect(store.getIds()).toEqual(['f1', 'middle', 'redo']);
  });

  it('keeps the last 50 edits', () => {
    store = new FeatureStore(vi.fn());
    store.add(feature);
    store.clearHistory();

    for (let step = 1; step <= 51; step++) store.setProperty('f1', 'step', step);
    for (let step = 50; step >= 1; step--) {
      store.replay('undo');
      expect(store.get('f1').properties.step).toBe(step);
    }
    expect(store.canUndo()).toBe(false);
    expect(store.replay('undo')).toBeNull();
    expect(store.canRedo()).toBe(true);
  });

  it('preserves unrelated references and leaves their data unread during a geometry edit and replay', () => {
    store = new FeatureStore(vi.fn());
    const editedId = 500;
    const readProperty = vi.fn(() => 'untouched');
    const observedProperties = { get label() { return readProperty(); } };
    store.edit(() => {
      for (let id = 0; id < 1000; id++) {
        store.add({
          type: 'Feature', id, geometry: { type: 'Point', coordinates: [id, 0] },
          properties: id === editedId ? {} : observedProperties,
        });
      }
    });
    store.clearHistory();
    expect(readProperty).toHaveBeenCalled();
    readProperty.mockClear();
    const untouched = store.getAll().features.filter(({ id }) => id !== editedId)
      .map(feature => ({ feature, geometry: feature.geometry, properties: feature.properties }));
    const expectUntouched = () => {
      expect(untouched.every(({ feature, geometry, properties }) =>
        store.get(feature.id) === feature && feature.geometry === geometry && feature.properties === properties
      )).toBe(true);
      expect(readProperty).not.toHaveBeenCalled();
    };

    store.update(editedId, { geometry: { type: 'Point', coordinates: [500, 1] } });
    expect(store.get(editedId).geometry.coordinates).toEqual([500, 1]);
    expectUntouched();

    store.replay('undo');
    expect(store.get(editedId).geometry.coordinates).toEqual([500, 0]);
    expectUntouched();

    store.replay('redo');
    expect(store.get(editedId).geometry.coordinates).toEqual([500, 1]);
    expectUntouched();
  });
});
