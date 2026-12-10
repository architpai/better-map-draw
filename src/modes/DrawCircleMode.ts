import type { Polygon, Position } from 'geojson';
import type { DrawFeature, DrawPointerEvent } from '../core/types.js';
import { createCirclePolygon } from '../utils/geometry.js';
import { BaseMode } from './BaseMode.js';
import { resolveDrawingInput, showDrawingSnap } from './drawingSnap.js';

type CircleState =
    | { stage: 'center' }
    | { stage: 'edge'; center: Position; preview: Polygon | null };

export class DrawCircleMode extends BaseMode<CircleState> {
    onSetup(): CircleState {
        return { stage: 'center' };
    }

    onStop(): void {
        showDrawingSnap(this.draw, null);
    }

    onClick(event: DrawPointerEvent): void {
        const { coordinates, snap } = resolveDrawingInput(this.draw, event);
        showDrawingSnap(this.draw, snap);

        if (this.state.stage === 'center') {
            this.state = { stage: 'edge', center: coordinates, preview: null };
            this.draw._render();
            return;
        }

        const geometry = createCirclePolygon(this.state.center, coordinates);
        if (!geometry) {
            this.state.preview = null;
            this.draw._render();
            return;
        }

        this.state = { stage: 'center' };
        const feature: DrawFeature = {
            type: 'Feature',
            geometry,
            properties: { shapeType: 'circle' }
        };
        const ids = this.draw.add(feature);
        this.draw.events.fire('draw.create', { features: [{ ...feature, id: ids[0] }] });

        if (this.draw.options.singleFeatureMode) {
            this.draw.changeMode('direct_select', { featureId: ids[0] });
        } else {
            this.draw.changeMode('simple_select', { featureIds: ids });
        }
    }

    onMouseMove(event: DrawPointerEvent): void {
        const { coordinates, snap } = resolveDrawingInput(this.draw, event);
        showDrawingSnap(this.draw, snap);
        if (this.state.stage === 'edge') {
            this.state.preview = createCirclePolygon(this.state.center, coordinates);
            this.draw._render();
        }
    }

    onContextMenu(event: DrawPointerEvent): void {
        event.preventDefault();
        this.draw.changeMode('simple_select');
    }

    onKeyDown(event: KeyboardEvent): void {
        if (event.key === 'Escape') {
            event.preventDefault();
            this.draw.changeMode('simple_select');
        }
    }

    toDisplayFeatures(): DrawFeature[] {
        if (this.state.stage === 'center') return [];

        const features: DrawFeature[] = [{
            type: 'Feature',
            geometry: { type: 'Point', coordinates: this.state.center },
            properties: { active: 'true' }
        }];
        if (this.state.preview) {
            features.push({
                type: 'Feature',
                geometry: this.state.preview,
                properties: { active: 'true', shapeType: 'circle' }
            });
        }
        return features;
    }
}
