// @vitest-environment node
import { expect, it } from 'vitest';
import { drawFeature } from '../src/headless.js';

it('distinguishes a tiny interior hole from one touching a sloped edge', () => {
    // Power-of-two offsets keep the midpoint on the edge exactly representable.
    const d = 2 ** -20;
    const point = (x, y) => [145 + x * d, 65 + y * d];
    const points = [point(1, 0), point(0, 1), point(-1, 0), point(0, -1)];
    const draw = corner => drawFeature('parcel', {
        kind: 'polygon',
        points,
        holes: [[corner, point(-0.125, 0.125), point(0.125, 0.125), point(0.125, -0.125)]]
    });

    expect(draw(point(-0.125, -0.125)).geometry.coordinates).toHaveLength(2);
    expect(() => draw(point(-0.5, -0.5))).toThrow(/hole_touches_boundary/);
});
