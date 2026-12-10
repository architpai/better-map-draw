/**
 * SimpleSelectMode - Feature selection and basic manipulation
 * Includes move-only mode activation via double-click
 */

import { BaseMode } from './BaseMode.js';
import { FeatureDrag } from './FeatureDrag.js';
import { featureHits } from './featureHits.js';
import logger from '../core/logger.js';
import type { FeatureId } from '../core/FeatureStore.js';
import type { DrawFeature, DrawPointerEvent, ScreenPoint } from '../core/types.js';

interface SimpleSelectOptions extends Record<string, unknown> {
    featureIds?: FeatureId[];
}

interface SimpleSelectState extends Record<string, unknown> {
    selectedFeatureIds: FeatureId[];
    lastClickTime: number | null;
    lastClickPoint: ScreenPoint | null;
}

export class SimpleSelectMode extends BaseMode<SimpleSelectState> {
    private readonly featureDrag = new FeatureDrag(this.draw);

    onSetup(opts: SimpleSelectOptions = {}): SimpleSelectState {
        if (logger.enabled) {
            logger.debug('SimpleSelectMode.onSetup called with opts', opts);
        }

        this.state = {
            selectedFeatureIds: opts.featureIds || [],
            // Double-tap state for move mode
            lastClickTime: null,
            lastClickPoint: null
        };

        // Select initial features
        if (this.state.selectedFeatureIds.length > 0) {
            if (logger.enabled) {
                logger.debug('SimpleSelectMode: selecting features', this.state.selectedFeatureIds);
            }
            this.draw.selection.select(this.state.selectedFeatureIds);
        }

        if (logger.enabled) {
            logger.debug('SimpleSelectMode: setup complete', this.state);
        }
        return this.state;
    }

    onStop(): void {
        this.featureDrag.cancel();
    }

    getFeaturePreview(): DrawFeature | null {
        return this.featureDrag.preview;
    }

    cancelInteraction(): void {
        if (this.featureDrag.cancel()) this.draw._render();
    }

    onClick(e: DrawPointerEvent): void {
        if (this.featureDrag.consumeClick()) return;

        if (logger.enabled) {
            logger.debug('SimpleSelectMode.onClick at point', e.point);
        }
        const [feature] = featureHits(this.draw, e.point);
        if (!feature) {
            if (logger.enabled) {
                logger.debug('SimpleSelectMode.onClick: no draw features, keeping selection');
            }
            return;
        }

        const { id: featureId, geometry } = feature;
        const now = Date.now();
        const timeSinceLastClick = this.state.lastClickTime ? now - this.state.lastClickTime : Infinity;
        const distanceSinceLastClick = this.state.lastClickPoint
            ? Math.hypot(e.point.x - this.state.lastClickPoint.x, e.point.y - this.state.lastClickPoint.y)
            : Infinity;

        if (timeSinceLastClick < 400 && distanceSinceLastClick < 20 && geometry.type === 'Polygon') {
            if (logger.enabled) {
                logger.debug('SimpleSelectMode.onClick: double-tap detected, entering direct_select move mode');
            }
            this.draw.changeMode('direct_select', { featureId, enterMoveMode: true, moveAnchor: e });
            this.state.lastClickTime = null;
            this.state.lastClickPoint = null;
            return;
        }

        this.state.lastClickTime = now;
        this.state.lastClickPoint = { x: e.point.x, y: e.point.y };
        this.draw.select(featureId);
        this.state.selectedFeatureIds = [featureId];

        if (geometry.type === 'Polygon' || geometry.type === 'LineString' || geometry.type === 'MultiPolygon') {
            if (logger.enabled) {
                logger.debug('SimpleSelectMode.onClick: switching to direct_select', geometry.type, featureId);
            }
            this.draw.changeMode('direct_select', { featureId });
        }
    }

    onDblClick(e: DrawPointerEvent): void {
        e.preventDefault();

        const [feature] = featureHits(this.draw, e.point);
        if (feature?.geometry.type === 'Polygon') {
            this.draw.changeMode('direct_select', { featureId: feature.id, enterMoveMode: true, moveAnchor: e });
        }
    }

    onMouseMove(e: DrawPointerEvent): void {
        if (this.featureDrag.move(e)) this.draw._render();
    }

    onMouseDown(e: DrawPointerEvent): void {
        this.featureDrag.resetClick();
        if (!this.draw.selection.hasSelection()) return;
        for (const { id } of featureHits(this.draw, e.point)) {
            if (this.draw.selection.isSelected(id) && this.featureDrag.start(id, e)) return;
        }
    }

    onMouseUp(e: DrawPointerEvent): void {
        if (this.featureDrag.finish(e)) this.draw._render();
    }

    onContextMenu(e: DrawPointerEvent): void {
        e.preventDefault();
        if (this.featureDrag.active) {
            this.cancelInteraction();
            return;
        }

        if (this.draw.selection.hasSelection()) {
            this.state.selectedFeatureIds = [];
            this.draw.select([]);
        }
    }

    onKeyDown(e: KeyboardEvent): void {
        if (this.featureDrag.active) {
            if (e.key === 'Escape') {
                e.preventDefault();
                this.cancelInteraction();
            }
            return;
        }

        // Delete/Backspace removes selected feature
        if ((e.key === 'Delete' || e.key === 'Backspace') &&
            this.state.selectedFeatureIds.length > 0) {
            e.preventDefault();
            this.draw.delete(this.state.selectedFeatureIds);
            this.state.selectedFeatureIds = [];
        }
    }
}
