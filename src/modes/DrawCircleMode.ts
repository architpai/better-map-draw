import type { Polygon, Position } from 'geojson';
import type { FeatureId } from '../core/FeatureStore.js';
import type { DrawFeature, DrawPointerEvent } from '../core/types.js';
import { calculateGeodesicDistance, createCirclePolygon } from '../utils/geometry.js';
import { circleProperties } from '../utils/resizableShape.js';
import { BaseMode } from './BaseMode.js';
import { commitHole } from './commitHole.js';
import { resolveDrawingInput, showDrawingSnap } from './drawingSnap.js';

type CircleState =
    | { stage: 'center' }
    | { stage: 'edge'; center: Position; preview: Polygon | null };

export class DrawCircleMode extends BaseMode<CircleState> {
    private holeTarget: { featureId: FeatureId | undefined } | null = null;

    onSetup(options: Record<string, unknown> = {}): CircleState {
        const { featureId } = options;
        if (this.draw.getMode() === 'draw_circle_hole') {
            this.holeTarget = {
                featureId: typeof featureId === 'string' || typeof featureId === 'number' ? featureId : undefined
            };
        }
        return { stage: 'center' };
    }

    onStop(): void {
        showDrawingSnap(this.draw, null);
    }

    onClick(event: DrawPointerEvent): void {
        const { coordinates, snap } = resolveDrawingInput(this.draw, event, this.holeTarget?.featureId);
        showDrawingSnap(this.draw, snap);

        if (this.state.stage === 'center') {
            this.state = { stage: 'edge', center: coordinates, preview: null };
            this.draw._render();
            return;
        }

        const { center } = this.state;
        const geometry = createCirclePolygon(center, coordinates);
        if (!geometry) {
            if (this.holeTarget) this.draw.events.fire('draw.error', { code: 'hole_invalid' });
            this.state.preview = null;
            this.draw._render();
            return;
        }

        if (this.holeTarget) {
            const { featureId } = this.holeTarget;
            if (commitHole(this.draw, featureId, geometry.coordinates[0])) {
                this.draw.changeMode('direct_select', { featureId });
            }
            return;
        }

        this.state = { stage: 'center' };
        const feature: DrawFeature = {
            type: 'Feature',
            geometry,
            properties: circleProperties(center, calculateGeodesicDistance(center, geometry.coordinates[0][0]))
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
        const { coordinates, snap } = resolveDrawingInput(this.draw, event, this.holeTarget?.featureId);
        showDrawingSnap(this.draw, snap);
        if (this.state.stage === 'edge') {
            this.state.preview = createCirclePolygon(this.state.center, coordinates);
            this.draw._render();
        }
    }

    onContextMenu(event: DrawPointerEvent): void {
        event.preventDefault();
        this.cancelDrawing();
    }

    onKeyDown(event: KeyboardEvent): void {
        if (event.key === 'Escape') {
            event.preventDefault();
            this.cancelDrawing();
        }
    }

    private cancelDrawing(): void {
        const featureId = this.holeTarget?.featureId;
        if (featureId !== undefined && this.draw.get(featureId)) {
            this.draw.changeMode('direct_select', { featureId });
        } else {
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
                properties: this.holeTarget ? { holeDraft: true } : { active: 'true', shapeType: 'circle' }
            });
        }
        return features;
    }
}
