import type { FeatureId } from '../core/FeatureStore.js';
import type { DrawFeature, DrawPointerEvent } from '../core/types.js';
import { BaseMode, isUnmodifiedPrimaryInput } from './BaseMode.js';
import type { PendingPlacement } from './BaseMode.js';
import { FeatureDrag } from './FeatureDrag.js';
import { featureHits } from './featureHits.js';

export class MoveFeaturesMode extends BaseMode<{ ids: FeatureId[] }> {
    private readonly featureDrag = new FeatureDrag(this.draw);

    onSetup(): { ids: FeatureId[] } {
        return { ids: this.selectedIds() };
    }

    getPendingPlacement(): PendingPlacement | null {
        const anchor = this.featureDrag.placementAnchor;
        return anchor ? { anchor, step: 'move_destination' } : null;
    }

    getFeaturePreviews(): DrawFeature[] {
        return this.featureDrag.previews;
    }

    validateInteraction(): void {
        const { ids } = this.state;
        if (this.selectedIds().length !== ids.length ||
            ids.some(id => !this.draw.store.has(id) || !this.draw.selection.isSelected(id)) ||
            (this.featureDrag.active && !this.featureDrag.hasValidTargets)) {
            this.cancel();
        }
    }

    onClick(event: DrawPointerEvent): void {
        if (!isUnmodifiedPrimaryInput(event)) return;
        if (this.featureDrag.active) {
            this.featureDrag.finish(event);
            if (this.draw.getMode() === 'move_features') this.draw.changeMode('simple_select', { suppressClick: true });
            return;
        }

        const { ids } = this.state;
        const buffer = event.pointerType === 'touch' ? this.draw.options.touchHitBuffer : undefined;
        if (featureHits(this.draw, event.point, { buffer }).some(({ id }) => ids.includes(id)) &&
            this.featureDrag.start(ids, event, 'placement')) this.draw._render();
    }

    onMouseMove(event: DrawPointerEvent): void {
        if (this.featureDrag.move(event)) this.draw._render();
    }

    onContextMenu(event: DrawPointerEvent): void {
        event.preventDefault();
        this.cancel();
    }

    canCancel(): boolean {
        return true;
    }

    cancel(): boolean {
        this.draw.changeMode('simple_select');
        return true;
    }

    onStop(): void {
        this.featureDrag.cancel();
    }

    private selectedIds(): FeatureId[] {
        return this.draw.getSelectedIds().filter(id => this.draw.store.has(id));
    }
}
