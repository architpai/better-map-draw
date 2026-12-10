import { describe, it, expect, beforeEach } from 'vitest';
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
});
