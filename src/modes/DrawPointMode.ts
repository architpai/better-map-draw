/**
 * DrawPointMode - Point drawing mode
 * Basic implementation for drawing points
 */

import { BaseMode } from './BaseMode.js';
import { resolveDrawingInput, showDrawingPreview } from './drawingSnap.js';
import type { Feature, Point } from 'geojson';
import type { DrawPointerEvent } from '../core/types.js';

export class DrawPointMode extends BaseMode {
    onClick(e: DrawPointerEvent): void {
        const { coordinates } = resolveDrawingInput(this.draw, e);

        const feature: Feature<Point, Record<string, unknown>> = {
            type: 'Feature',
            geometry: {
                type: 'Point',
                coordinates
            },
            properties: {}
        };

        const ids = this.draw.add(feature);
        this.draw.events.fire('draw.create', {
            features: [{ ...feature, id: ids[0] }]
        });

        // Switch to simple_select mode
        this.draw.changeMode('simple_select', { featureIds: ids });
    }

    onMouseMove(e: DrawPointerEvent): void {
        const { coordinates, snap } = resolveDrawingInput(this.draw, e);
        showDrawingPreview(this.draw, coordinates, snap, { replayPreview: () => this.onMouseMove(e) });
    }

    onContextMenu(e: DrawPointerEvent): void {
        e.preventDefault();
        this.cancel();
    }

    canCancel(): boolean {
        return true;
    }

    cancel(): boolean {
        this.draw.changeMode('simple_select');
        return true;
    }
}
