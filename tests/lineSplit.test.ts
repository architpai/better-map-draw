import { describe, expect, it } from 'vitest';
import type { Map } from 'maplibre-gl';
import { findLineCut, splitLineAtCuts, type LineCoordinate } from '../src/utils/lineSplit.js';

const coords: LineCoordinate[] = [[0, 0], [1, 0], [2, 0]];
const map = {
  project: ([x, y]: number[]) => ({ x: x * 100, y: y * 100 }),
  unproject: ([x, y]: number[]) => ({ lng: x / 100, lat: y / 100 }),
} as Pick<Map, 'project' | 'unproject'>;

describe('road split geometry', () => {
  it('rejects incomplete lines', () => {
    expect(findLineCut(map, [], [0, 0], 10)).toBeNull();
    expect(splitLineAtCuts([], [])).toEqual([]);
    expect(splitLineAtCuts([[0, 0]], [])).toEqual([]);
  });

  it('keeps the line intact without cuts and splits at one existing vertex without duplicate coordinates', () => {
    expect(splitLineAtCuts(coords, [])).toEqual([coords]);
    expect(splitLineAtCuts(coords, [{ position: 1, point: [1, 0] }])).toEqual([[[0, 0], [1, 0]], [[1, 0], [2, 0]]]);
  });

  it('orders cuts along the road and keeps multiple cuts on the same segment', () => {
    expect(splitLineAtCuts(coords, [
      { position: 1.5, point: [1.5, 0] }, { position: 0.75, point: [0.75, 0] }, { position: 0.25, point: [0.25, 0] },
    ])).toEqual([
      [[0, 0], [0.25, 0]], [[0.25, 0], [0.75, 0]], [[0.75, 0], [1, 0], [1.5, 0]], [[1.5, 0], [2, 0]],
    ]);
  });

  it('projects a near click onto the line and rejects distant or endpoint clicks', () => {
    expect(findLineCut(map, coords, [0.5, 0.05], 10)).toEqual({ position: 0.5, point: [0.5, 0] });
    expect(findLineCut(map, coords, [0.5, 1], 10)).toBeNull();
    expect(findLineCut(map, coords, [0, 0], 10)).toBeNull();
    expect(findLineCut(map, coords, [2, 0], 10)).toBeNull();
  });

  it('snaps near interior vertices before segment interiors', () => {
    expect(findLineCut(map, coords, [1.05, 0.02], 10)).toEqual({ position: 1, point: [1, 0] });
    expect(findLineCut(map, coords, [1.05, 0.02], 10, false)).toEqual({ position: 1.05, point: [1.05, 0] });
  });

  it('splits a closed road only at selected cuts, without an extra piece at the coordinate seam', () => {
    const loop: LineCoordinate[] = [[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]];
    expect(splitLineAtCuts(loop, [
      { position: 0.5, point: [1, 0] }, { position: 2.5, point: [1, 2] },
    ])).toEqual([
      [[1, 2], [0, 2], [0, 0], [1, 0]],
      [[1, 0], [2, 0], [2, 2], [1, 2]],
    ]);
    const seam = findLineCut(map, loop, [0, 0], 10)!;
    expect(seam).toEqual({ position: 0, point: [0, 0] });
    expect(splitLineAtCuts(loop, [seam, { position: 2, point: [2, 2] }])).toEqual([
      [[0, 0], [2, 0], [2, 2]], [[2, 2], [0, 2], [0, 0]],
    ]);
    expect(splitLineAtCuts(loop, [{ position: 1, point: [2, 0] }])).toEqual([
      [[2, 0], [2, 2], [0, 2], [0, 0], [2, 0]],
    ]);
  });

  it('deduplicates vertex cuts and supports closed LineStrings', () => {
    const closed: LineCoordinate[] = [[0, 0], [1, 0], [1, 1], [0, 0]];
    const cut = findLineCut(map, closed, [1, 0], 10)!;
    expect(splitLineAtCuts(closed, [cut, cut])).toEqual([[[1, 0], [1, 1], [0, 0], [1, 0]]]);
  });
});
