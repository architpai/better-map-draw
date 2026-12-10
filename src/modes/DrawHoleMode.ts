import { DrawPolygonMode } from './DrawPolygonMode.js';
import { commitHole } from './commitHole.js';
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
        const featureId = this.state.featureId;
        if (commitHole(this.draw, featureId, this.state.vertices)) {
            this.draw.changeMode('direct_select', { featureId });
        }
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
