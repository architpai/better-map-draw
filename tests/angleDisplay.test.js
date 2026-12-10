import { describe, it, expect } from 'vitest';
import {
  calculateInteriorAngle,
  calculatePolygonAngles,
  calculateAngleDisplayPosition,
} from '../src/utils/geometry.js';

const squareRing = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
  [0, 0],
];

// Helper: extract numeric angle - calculateInteriorAngle returns { value, type, valid }
function numAngle(result) {
  return typeof result === 'number' ? result : result.value ?? result.angle;
}

describe('calculateInteriorAngle', () => {
  it('returns 90 degrees at a right-angle corner', () => {
    const result = calculateInteriorAngle([0, 0], [1, 0], [1, 1]);
    expect(numAngle(result)).toBeCloseTo(90, 0);
  });

  it('returns 180 degrees for collinear points', () => {
    const result = calculateInteriorAngle([0, 0], [1, 0], [2, 0]);
    expect(numAngle(result)).toBeCloseTo(180, 0);
  });
});

describe('calculatePolygonAngles', () => {
  it('returns one entry per vertex (4 for a square)', () => {
    const angles = calculatePolygonAngles(squareRing);
    expect(angles.length).toBe(4);
  });

  it('all interior angles of a square are ~90°', () => {
    const angles = calculatePolygonAngles(squareRing);
    angles.forEach(a => {
      expect(numAngle(a)).toBeCloseTo(90, 0);
    });
  });
});

describe('calculateAngleDisplayPosition', () => {
  it('returns a two-element array [lng, lat]', () => {
    const pos = calculateAngleDisplayPosition([0, 0], [1, 0], [1, 1]);
    expect(Array.isArray(pos)).toBe(true);
    expect(pos.length).toBe(2);
  });
});
