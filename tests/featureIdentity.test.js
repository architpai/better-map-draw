// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { createEditSession, drawFeature } from '../src/headless.js';

const line = (id, start, end) => ({
    type: 'Feature', id, geometry: { type: 'LineString', coordinates: [[start, 0], [end, 0]] }, properties: {},
});
const initial = { type: 'FeatureCollection', features: [line(0, 0, 2)] };
const split = { kind: 'splitLine', id: 0, segmentIndex: 0, fraction: 0.5 };
const add = { kind: 'add', feature: drawFeature('gpis-draw-1', { kind: 'pin', at: [4, 5] }) };

describe('generated IDs in mixed edit batches', () => {
    it('keeps both split pieces when a later add claims the first generated ID', () => {
        const session = createEditSession(initial);
        expect(session.apply([split, add])).toEqual({ kind: 'committed' });
        const expected = [line('gpis-draw-2', 0, 1), line('gpis-draw-3', 1, 2), add.feature];
        expect(session.getAll().features).toEqual(expected);
        expect(session.undo()).toBe(true);
        expect(session.getAll()).toEqual(initial);
        expect(session.redo()).toBe(true);
        expect(session.getAll().features).toEqual(expected);
    });

    it('releases reserved and generated IDs when a batch is rejected', () => {
        const session = createEditSession(initial);
        expect(session.apply([split, add, split])).toMatchObject({ kind: 'rejected', commandIndex: 2 });
        expect(session.getAll()).toEqual(initial);
        expect(session.canUndo()).toBe(false);
        expect(session.apply([split])).toEqual({ kind: 'committed' });
        expect(session.getAll().features).toEqual([line('gpis-draw-1', 0, 1), line('gpis-draw-2', 1, 2)]);
    });
});
