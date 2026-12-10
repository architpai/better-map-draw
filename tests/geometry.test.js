import { describe, it, expect } from 'vitest';
import {
  calculateCentroid,
  calculateGeodesicDistance,
  convertDistanceUnits,
  calculateEdgeLengths,
  calculateEdgeDisplayPosition,
  computeEdgeMidpoint,
  computeScreenAngleOfEdge,
  normalizeAngleRadians,
  shortestRotationDelta,
  rotateGeometryAroundPoint,
} from '../src/utils/geometry.js';

it('calculateCentroid does not count the closing coordinate twice', () => {
  expect(calculateCentroid([[[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]]])).toEqual([2, 2]);
});

const mockMap = {
  project: ([lng, lat]) => ({ x: lng * 100, y: lat * 100 }),
  unproject: ({ x, y }) => ({ lng: x / 100, lat: y / 100 }),
};

const tokyoRing = [
  [139.6917, 35.6895],
  [139.7017, 35.6895],
  [139.7017, 35.6995],
  [139.6917, 35.6995],
  [139.6917, 35.6895],
];

describe('calculateGeodesicDistance', () => {
  it('calculates ~860m between two points 0.01° apart in Tokyo', () => {
    const d = calculateGeodesicDistance(tokyoRing[0], tokyoRing[1]);
    expect(d).toBeGreaterThan(800);
    expect(d).toBeLessThan(950);
  });

  it('returns 0 for identical points', () => {
    const d = calculateGeodesicDistance(tokyoRing[0], tokyoRing[0]);
    expect(d).toBeCloseTo(0, 1);
  });
});

describe('convertDistanceUnits', () => {
  it('converts meters to kilometers', () => {
    expect(convertDistanceUnits(1000, 'm', 'km')).toBeCloseTo(1, 3);
  });

  it('converts meters to centimeters', () => {
    expect(convertDistanceUnits(1, 'm', 'cm')).toBeCloseTo(100, 3);
  });

  it('returns same value when units match', () => {
    expect(convertDistanceUnits(500, 'm', 'm')).toBeCloseTo(500, 3);
  });
});

describe('calculateEdgeLengths', () => {
  it('returns 4 edge entries plus a total for a closed ring', () => {
    const edges = calculateEdgeLengths(tokyoRing, { unit: 'm' });
    const totalEntry = edges.find(e => e.type === 'total');
    const edgeEntries = edges.filter(e => e.type !== 'total');
    expect(totalEntry).toBeDefined();
    expect(edgeEntries.length).toBe(4);
  });

  it('handles an open ring (3 edges)', () => {
    const openRing = tokyoRing.slice(0, -1);
    const edges = calculateEdgeLengths(openRing, { unit: 'm' });
    const edgeEntries = edges.filter(e => e.type !== 'total');
    expect(edgeEntries.length).toBe(3);
  });

  it('calculates lengths in km when unit is km', () => {
    const edges = calculateEdgeLengths(tokyoRing, { unit: 'km' });
    const edgeEntries = edges.filter(e => e.type !== 'total');
    edgeEntries.forEach(e => expect(e.length).toBeLessThan(2));
  });
});

describe('calculateEdgeDisplayPosition', () => {
  it('returns the midpoint between two coordinates as [lng, lat]', () => {
    const [lng, lat] = calculateEdgeDisplayPosition(tokyoRing[0], tokyoRing[1]);
    expect(lng).toBeCloseTo((tokyoRing[0][0] + tokyoRing[1][0]) / 2, 4);
    expect(lat).toBeCloseTo((tokyoRing[0][1] + tokyoRing[1][1]) / 2, 4);
  });

  it('uses map.project when map is provided (returns screen coordinates)', () => {
    const [x, y] = calculateEdgeDisplayPosition(tokyoRing[0], tokyoRing[1], { map: mockMap, offsetDistance: 0 });
    const midLng = (tokyoRing[0][0] + tokyoRing[1][0]) / 2;
    const midLat = (tokyoRing[0][1] + tokyoRing[1][1]) / 2;
    expect(x).toBeCloseTo(midLng * 100, 1);
    expect(y).toBeCloseTo(midLat * 100, 1);
  });
});

describe('computeEdgeMidpoint', () => {
  it('returns the midpoint of two points', () => {
    const [lng, lat] = computeEdgeMidpoint([139.69, 35.68], [139.70, 35.69]);
    expect(lng).toBeCloseTo(139.695, 4);
    expect(lat).toBeCloseTo(35.685, 4);
  });

  it('returns [0,0] for invalid inputs', () => {
    expect(computeEdgeMidpoint(null, null)).toEqual([0, 0]);
  });
});

describe('computeScreenAngleOfEdge', () => {
  it('returns 0 for a horizontal edge', () => {
    const angle = computeScreenAngleOfEdge(mockMap, [0, 0], [1, 0]);
    expect(angle).toBeCloseTo(0, 3);
  });

  it('returns 0 when map is null', () => {
    expect(computeScreenAngleOfEdge(null, [0, 0], [1, 0])).toBe(0);
  });
});

describe('normalizeAngleRadians', () => {
  it('returns angle unchanged when already in [-π, π]', () => {
    expect(normalizeAngleRadians(1)).toBeCloseTo(1, 5);
    expect(normalizeAngleRadians(-1)).toBeCloseTo(-1, 5);
  });

  it('wraps angle > π into [-π, π]', () => {
    expect(normalizeAngleRadians(Math.PI + 0.1)).toBeCloseTo(-(Math.PI - 0.1), 5);
  });

  it('wraps angle < -π into [-π, π]', () => {
    expect(normalizeAngleRadians(-Math.PI - 0.1)).toBeCloseTo(Math.PI - 0.1, 5);
  });
});

describe('shortestRotationDelta', () => {
  it('returns 0 when current equals target', () => {
    expect(shortestRotationDelta(1, 1)).toBeCloseTo(0, 5);
  });

  it('returns positive delta for small positive rotation', () => {
    expect(shortestRotationDelta(0, 0.5)).toBeCloseTo(0.5, 5);
  });

  it('chooses the shorter path when crossing π boundary', () => {
    const delta = shortestRotationDelta(Math.PI - 0.1, -(Math.PI - 0.1));
    expect(Math.abs(delta)).toBeLessThan(Math.PI);
  });
});

describe('rotateGeometryAroundPoint', () => {
  const lineString = {
    type: 'LineString',
    coordinates: [[0, 0], [1, 0]],
  };
  const polygon = {
    type: 'Polygon',
    coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]],
  };

  it('returns original geometry when map is null', () => {
    const result = rotateGeometryAroundPoint(lineString, [0, 0], 0, null);
    expect(result).toBe(lineString);
  });

  it('rotates a LineString geometry with mock map', () => {
    const result = rotateGeometryAroundPoint(lineString, [0, 0], 0, mockMap);
    expect(result.type).toBe('LineString');
    expect(result.coordinates).toHaveLength(2);
  });

  it('rotates a Polygon geometry with mock map', () => {
    const result = rotateGeometryAroundPoint(polygon, [0.5, 0.5], 0, mockMap);
    expect(result.type).toBe('Polygon');
    expect(result.coordinates[0].length).toBeGreaterThanOrEqual(4);
  });

  it('returns original for unsupported geometry type', () => {
    const point = { type: 'Point', coordinates: [0, 0] };
    const result = rotateGeometryAroundPoint(point, [0, 0], 0, mockMap);
    expect(result).toBe(point);
  });
});
