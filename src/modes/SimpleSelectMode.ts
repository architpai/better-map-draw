import { BaseMode } from './BaseMode.js';
import { FeatureDrag } from './FeatureDrag.js';
import { featureHits } from './featureHits.js';
import type { FeatureId } from '../core/FeatureStore.js';
import type { DrawFeature, DrawPointerEvent, ScreenPoint } from '../core/types.js';

interface SimpleSelectOptions extends Record<string, unknown> {
    featureIds?: FeatureId[];
    suppressClick?: boolean;
}

interface SimpleSelectState {
    lastClick: { featureId: FeatureId; time: number; point: ScreenPoint } | null;
    suppressClick: boolean;
}

export class SimpleSelectMode extends BaseMode<SimpleSelectState> {
    private readonly featureDrag = new FeatureDrag(this.draw);

    onSetup({ featureIds, suppressClick = false }: SimpleSelectOptions = {}): SimpleSelectState {
        if (featureIds?.length) this.draw.selection.select(featureIds);
        return { lastClick: null, suppressClick };
    }

    onStop(): void {
        this.featureDrag.cancel();
    }

    getFeaturePreviews(): DrawFeature[] {
        return this.featureDrag.previews;
    }

    cancelInteraction(): void {
        this.cancel();
    }

    canCancel(): boolean {
        return this.featureDrag.active;
    }

    cancel(): boolean {
        if (!this.featureDrag.cancel()) return false;
        this.draw._render();
        return true;
    }

    onClick(event: DrawPointerEvent): void {
        const mouse = event.originalEvent;
        const touch = event.pointerType === 'touch';
        if (touch) {
            if (this.featureDrag.active) return;
            this.state.lastClick = null;
        } else if (this.featureDrag.consumeClick() || this.state.suppressClick || mouse?.shiftKey) return;

        const [feature] = featureHits(this.draw, event.point, { buffer: touch ? this.draw.options.touchHitBuffer : undefined });
        if (!feature) return;
        const { id: featureId, geometry } = feature;
        if (mouse?.metaKey || mouse?.ctrlKey) {
            const selected = new Set(this.draw.getSelectedIds());
            if (!selected.delete(featureId)) selected.add(featureId);
            this.state.lastClick = null;
            this.draw.select([...selected]);
            return;
        }

        const last = this.state.lastClick;
        const now = Date.now();
        if (geometry.type === 'Polygon' && last?.featureId === featureId && now - last.time < 400 &&
            Math.hypot(event.point.x - last.point.x, event.point.y - last.point.y) < 20) {
            this.draw.changeMode('direct_select', { featureId, enterMoveMode: true, moveAnchor: event });
            return;
        }

        if (!touch) this.state.lastClick = { featureId, time: now, point: { ...event.point } };
        const editable = geometry.type === 'Polygon' || geometry.type === 'LineString' || geometry.type === 'MultiPolygon';
        if (!touch || !editable) this.draw.select(featureId);
        if (editable) {
            this.draw.changeMode('direct_select', { featureId });
        }
    }

    onDblClick(event: DrawPointerEvent): void {
        event.preventDefault();
        const mouse = event.originalEvent;
        if (this.state.suppressClick || mouse?.shiftKey || mouse?.metaKey || mouse?.ctrlKey) return;
        const [feature] = featureHits(this.draw, event.point);
        if (feature?.geometry.type === 'Polygon') {
            this.draw.changeMode('direct_select', { featureId: feature.id, enterMoveMode: true, moveAnchor: event });
        }
    }

    onKeyboardPlace(event: DrawPointerEvent): void {
        if (this.featureDrag.active) return;
        const [feature] = featureHits(this.draw, event.point);
        if (feature) {
            this.state.lastClick = null;
            this.draw.select(feature.id);
        }
    }

    onNudge(offset: ScreenPoint): boolean {
        return this.featureDrag.nudge(this.draw.getSelectedIds(), offset);
    }

    onMouseDown(event: DrawPointerEvent): void {
        this.featureDrag.resetClick();
        this.state.suppressClick = false;
        this.startFeatureDrag(event);
    }

    onTouchStart(event: DrawPointerEvent): (() => boolean) | null {
        this.state.lastClick = null;
        return this.startFeatureDrag(event, this.draw.options.touchHitBuffer) ? () => this.featureDrag.hasValidTargets : null;
    }

    private startFeatureDrag(event: DrawPointerEvent, buffer?: number): boolean {
        const selected = this.draw.getSelectedIds().filter(id => this.draw.store.has(id));
        return selected.length > 0 && featureHits(this.draw, event.point, { buffer }).some(({ id }) => selected.includes(id)) &&
            this.featureDrag.start(selected, event);
    }

    onMouseMove(event: DrawPointerEvent): void {
        if (this.featureDrag.move(event)) this.draw._render();
    }

    onMouseUp(event: DrawPointerEvent): void {
        if (this.featureDrag.finish(event)) this.draw._render();
    }

    onContextMenu(event: DrawPointerEvent): void {
        event.preventDefault();
        if (!this.cancel() && this.draw.selection.hasSelection()) this.draw.select([]);
    }

    onKeyDown(event: KeyboardEvent): void {
        if (this.featureDrag.active) return;

        const selected = this.draw.getSelectedIds();
        if ((event.key === 'Delete' || event.key === 'Backspace') && selected.length) {
            event.preventDefault();
            this.draw.delete(selected);
        }
    }
}
