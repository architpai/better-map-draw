import type { ScreenPoint } from '../core/types.js';
import { closeRing, isSimpleClosedRing } from '../utils/geometry.js';
import type { ScreenPosition } from './featureHits.js';
import { lassoFeatureIds } from './lassoFeatureHits.js';
import { StrokeMode } from './StrokeMode.js';

export class LassoSelectMode extends StrokeMode {
    protected override readonly closePreview = true;

    protected onStroke(points: readonly ScreenPoint[]): void {
        const loop = closeRing(points.map(({ x, y }): ScreenPosition => [x, y]));
        if (!isSimpleClosedRing(loop)) return;

        const ids = lassoFeatureIds(this.draw, loop);
        if (ids === null) return;
        this.draw.changeMode('simple_select', { suppressClick: true }).select(ids);
    }
}
