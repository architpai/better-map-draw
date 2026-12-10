import { describe, it, expect } from 'vitest';
import { defaultStyles } from '../src/styles/default.js';

describe('default styles', () => {
  it('exports an array of style objects', () => {
    expect(Array.isArray(defaultStyles)).toBe(true);
    expect(defaultStyles.length).toBeGreaterThan(0);
  });

  it('each style has an id and type', () => {
    defaultStyles.forEach(style => {
      expect(style).toHaveProperty('id');
      expect(style).toHaveProperty('type');
    });
  });
});
