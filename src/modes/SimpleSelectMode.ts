import { BaseMode } from './BaseMode.js';
import { FeatureDrag } from './FeatureDrag.js';
import { SelectionBox } from './SelectionBox.js';
import { featureHits } from './featureHits.js';
import type { FeatureId } from '../core/FeatureStore.js';
import type { DrawFeature, DrawPointerEvent, ScreenPoint } from '../core/types.js';

interface SimpleSelectOptions extends Record<string, unknown> {
    featureIds?: FeatureId[];
}

interface SimpleSelectState {
    lastClick: { featureId: FeatureId; time: number; point: ScreenPoint } | null;
}

export class SimpleSelectMode extends BaseMode<SimpleSelectState> {
    private readonly featureDrag = new FeatureDrag(this.draw);
    private readonly selectionBox = new SelectionBox(this.draw);
    private suppressBoxClick = false;

    onSetup({ featureIds }: SimpleSelectOptions = {}): SimpleSelectState {
        if (featureIds?.length) this.draw.selection.select(featureIds);
        return { lastClick: null };
    }

    onStop(): void {
        this.featureDrag.cancel();
        this.selectionBox.cancel();
    }

    getFeaturePreviews(): DrawFeature[] {
        return this.featureDrag.previews;
    }

    cancelInteraction(): void {
        this.selectionBox.cancel();
        if (this.featureDrag.cancel()) this.draw._render();
    }

    onClick(event: DrawPointerEvent): void {
        if (this.featureDrag.consumeClick() || this.suppressBoxClick) {
            this.suppressBoxClick = false;
            return;
        }

        const [feature] = featureHits(this.draw, event.point);
        if (!feature) return;
        const { id: featureId, geometry } = feature;
        if (event.originalEvent?.shiftKey) {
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

        this.state.lastClick = { featureId, time: now, point: { ...event.point } };
        this.draw.select(featureId);
        if (geometry.type === 'Polygon' || geometry.type === 'LineString' || geometry.type === 'MultiPolygon') {
            this.draw.changeMode('direct_select', { featureId });
        }
    }

    onDblClick(event: DrawPointerEvent): void {
        event.preventDefault();
        if (event.originalEvent?.shiftKey) return;
        const [feature] = featureHits(this.draw, event.point);
        if (feature?.geometry.type === 'Polygon') {
            this.draw.changeMode('direct_select', { featureId: feature.id, enterMoveMode: true, moveAnchor: event });
        }
    }

    onMouseDown(event: DrawPointerEvent): void {
        this.featureDrag.resetClick();
        this.suppressBoxClick = false;
        if (this.selectionBox.start(event)) return;

        const selected = this.draw.getSelectedIds().filter(id => this.draw.store.has(id));
        if (selected.length && featureHits(this.draw, event.point).some(({ id }) => selected.includes(id))) {
            this.featureDrag.start(selected, event);
        }
    }

    onMouseMove(event: DrawPointerEvent): void {
        if (this.selectionBox.active) this.selectionBox.move(event.point);
        else if (this.featureDrag.move(event)) this.draw._render();
    }

    onMouseUp(event: DrawPointerEvent): void {
        if (this.selectionBox.active) {
            const ids = this.selectionBox.finish(event);
            if (ids) {
                this.suppressBoxClick = true;
                this.state.lastClick = null;
                this.draw.select(ids);
            }
        } else if (this.featureDrag.finish(event)) {
            this.draw._render();
        }
    }

    onContextMenu(event: DrawPointerEvent): void {
        event.preventDefault();
        if (this.featureDrag.active || this.selectionBox.active) this.cancelInteraction();
        else if (this.draw.selection.hasSelection()) this.draw.select([]);
    }

    onKeyDown(event: KeyboardEvent): void {
        if (this.featureDrag.active || this.selectionBox.active) {
            if (event.key === 'Escape') {
                event.preventDefault();
                this.cancelInteraction();
            }
            return;
        }

        const selected = this.draw.getSelectedIds();
        if ((event.key === 'Delete' || event.key === 'Backspace') && selected.length) {
            event.preventDefault();
            this.draw.delete(selected);
        }
    }
}
