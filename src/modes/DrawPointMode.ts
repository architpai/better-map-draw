/**
 * DrawPointMode - Point drawing mode
 * Basic implementation for drawing points
 */

import { BaseMode } from './BaseMode.js';
import { resolveDrawingInput, showDrawingSnap } from './drawingSnap.js';
import type { Feature, Point, Position } from 'geojson';
import type { DrawPointerEvent } from '../core/types.js';

interface DrawPointState extends Record<string, unknown> {
    currentMousePos: Position | null;
}

export class DrawPointMode extends BaseMode<DrawPointState> {
    onSetup(_opts: Record<string, unknown> = {}): DrawPointState {
        this.state = {
            currentMousePos: null
        };

        return this.state;
    }

    onStop(): void {
        showDrawingSnap(this.draw, null);
    }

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
        this.state.currentMousePos = coordinates;
        showDrawingSnap(this.draw, snap);
        this.draw._render();
    }

    onContextMenu(e: DrawPointerEvent): void {
        e.preventDefault();
        this.draw.changeMode('simple_select');
    }

    onKeyDown(e: KeyboardEvent): void {
        if (e.key === 'Escape') {
            e.preventDefault();
            this.draw.changeMode('simple_select');
        }
    }

    toDisplayFeatures(): Array<Feature<Point, Record<string, unknown>>> {
        const features: Array<Feature<Point, Record<string, unknown>>> = [];

        if (this.state.currentMousePos) {
            features.push({
                type: 'Feature',
                id: 'preview-point',
                geometry: {
                    type: 'Point',
                    coordinates: this.state.currentMousePos
                },
                properties: {
                    active: 'true'
                }
            });
        }

        return features;
    }
}
