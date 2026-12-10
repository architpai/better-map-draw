import { DrawPolygonMode } from './DrawPolygonMode.js';
import { closeRing, validateHoleRing } from '../utils/geometry.js';
import type { FeatureId } from '../core/FeatureStore.js';

export class DrawHoleMode extends DrawPolygonMode {
    onSetup(opts: Record<string, unknown> = {}) {
        const state = super.onSetup(opts);
        const featureId = opts.featureId;
        state.featureId = typeof featureId === 'string' || typeof featureId === 'number'
            ? featureId
            : undefined;
        return state;
    }

    protected _updatePreview(includeMouse = false): void {
        super._updatePreview(includeMouse);
        if (this.state.polygon) this.state.polygon.properties.holeDraft = true;
    }

    protected _finishPolygon(): void {
        if (this.state.vertices.length < 3) return;
        const targetId = this.state.featureId;
        const feature = targetId === undefined ? null : this.draw.get(targetId);
        if (!feature || feature.id === undefined || feature.geometry.type !== 'Polygon') {
            this.draw.events.fire('draw.error', { code: 'hole_target_missing' });
            return;
        }

        const result = validateHoleRing(closeRing(this.state.vertices), feature.geometry.coordinates);
        if (!result.valid) {
            this.draw.events.fire('draw.error', { code: result.reason });
            return;
        }

        this.draw.store.update(feature.id, {
            geometry: {
                ...feature.geometry,
                coordinates: [...feature.geometry.coordinates, result.ring]
            }
        });
        const updated = this.draw.get(feature.id);
        this.draw.events.fire('draw.update', { features: [updated], action: 'add_hole' });
        this.draw.changeMode('direct_select', { featureId: feature.id });
    }

    protected _cancelDrawing(): void {
        const featureId: FeatureId | undefined = this.state.featureId;
        this.state.vertices = [];
        this.state.polygon = null;
        this.state.currentMousePos = null;
        this.state.angleFeatures = [];
        this.state.edgeLengthFeatures = [];
        this.draw.changeMode('direct_select', featureId === undefined ? {} : { featureId });
    }
}
