/**
 * SimpleSelectMode - Feature selection and basic manipulation
 * Includes move-only mode activation via double-click
 */

import { BaseMode } from './BaseMode.js';
import { FeatureDrag } from './FeatureDrag.js';
import { featureHits } from './featureHits.js';
import { calculateCentroid, movePolygon } from '../utils/geometry.js';
import logger from '../core/logger.js';
import type { FeatureId } from '../core/FeatureStore.js';
import type { DrawFeature, DrawPointerEvent, ScreenPoint } from '../core/types.js';

interface SimpleSelectOptions extends Record<string, unknown> {
    featureIds?: FeatureId[];
}

interface SimpleSelectState extends Record<string, unknown> {
    selectedFeatureIds: FeatureId[];
    moveOnlyMode: boolean;
    moveOnlyFeatureId: FeatureId | null;
    cursorFollowing: boolean;
    cursorOffset: { lng: number; lat: number } | null;
    dragStartPoint: ScreenPoint | null;
    isDragging: boolean;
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
            moveOnlyMode: false,
            moveOnlyFeatureId: null,
            cursorFollowing: false,
            cursorOffset: null,
            dragStartPoint: null,
            isDragging: false,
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
        this._exitMoveOnlyMode();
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
        this.draw.selection.select(featureId);
        this.state.selectedFeatureIds = [featureId];
        this.draw.events.fire('draw.selectionchange', { features: [feature] });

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
            this._enterMoveOnlyMode(feature.id, e.point);
        }
    }

    onMouseMove(e: DrawPointerEvent): void {
        if (this.featureDrag.active) {
            if (this.featureDrag.move(e)) this.draw._render();
            return;
        }
        if (!this.state.cursorFollowing) return;

        // Update polygon position to follow cursor
        this._updateCursorFollowing(e.point);
    }

    onMouseDown(e: DrawPointerEvent): void {
        this.featureDrag.resetClick();
        if (this.state.cursorFollowing) {
            this.state.dragStartPoint = e.point;
            return;
        }

        if (!this.draw.selection.hasSelection()) return;
        for (const { id } of featureHits(this.draw, e.point)) {
            if (this.draw.selection.isSelected(id) && this.featureDrag.start(id, e)) return;
        }
    }

    onMouseUp(e: DrawPointerEvent): void {
        if (this.featureDrag.finish(e)) this.draw._render();
        this.state.dragStartPoint = null;
    }

    onContextMenu(e: DrawPointerEvent): void {
        e.preventDefault();
        if (this.featureDrag.active) {
            this.cancelInteraction();
            return;
        }

        if (this.state.moveOnlyMode) {
            // Exit move-only mode and enter direct select
            const featureId = this.state.moveOnlyFeatureId;
            this._exitMoveOnlyMode();

            if (featureId) {
                this.draw.changeMode('direct_select', { featureId });
            }
        } else if (this.state.selectedFeatureIds.length > 0) {
            // Right-click on selected feature deselects
            this.draw.selection.clearSelection();
            this.state.selectedFeatureIds = [];

            this.draw.events.fire('draw.selectionchange', {
                features: []
            });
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

        // Escape exits move-only mode
        if (e.key === 'Escape' && this.state.moveOnlyMode) {
            e.preventDefault();
            this._exitMoveOnlyMode();
        }
    }

    toDisplayFeatures(): DrawFeature[] {
        // No special display features needed
        return [];
    }

    /**
     * Enter move-only mode
     * @param {string} featureId - Feature to move
     * @param {Object} point - Initial point {x, y}
     * @private
     */
    _enterMoveOnlyMode(featureId: FeatureId, point: ScreenPoint): void {
        const feature = this.draw.get(featureId);
        if (!feature || feature.geometry.type !== 'Polygon') return;

        // Set move-only property
        this.draw.setFeatureProperty(featureId, 'moveOnly', true);

        // Calculate offset from cursor to centroid
        const centroid = calculateCentroid(feature.geometry.coordinates);
        const cursorLngLat = this.map.unproject([point.x, point.y]);

        this.state.moveOnlyMode = true;
        this.state.moveOnlyFeatureId = featureId;
        this.state.cursorFollowing = true;
        this.state.cursorOffset = {
            lng: centroid[0] - cursorLngLat.lng,
            lat: centroid[1] - cursorLngLat.lat
        };

        // Hide vertex handles
        this._hideVertexHandles();

        // Enable panning
        try {
            this.map.dragPan.enable();
        } catch (err) {
            // Ignore
        }
    }

    /**
     * Exit move-only mode
     * @private
     */
    _exitMoveOnlyMode(): void {
        if (!this.state.moveOnlyMode) return;

        const featureId = this.state.moveOnlyFeatureId;

        if (featureId) {
            // Clear move-only property
            this.draw.setFeatureProperty(featureId, 'moveOnly', false);
        }

        this.state.moveOnlyMode = false;
        this.state.moveOnlyFeatureId = null;
        this.state.cursorFollowing = false;
        this.state.cursorOffset = null;

        // Show vertex handles
        this._showVertexHandles();
    }

    /**
     * Update cursor following
     * @param {Object} point - Screen point {x, y}
     * @private
     */
    _updateCursorFollowing(point: ScreenPoint): void {
        if (!this.state.cursorFollowing || !this.state.moveOnlyFeatureId) return;

        const featureId = this.state.moveOnlyFeatureId;
        const feature = this.draw.get(featureId);
        if (!feature || feature.geometry.type !== 'Polygon') return;

        const cursorLngLat = this.map.unproject([point.x, point.y]);

        // Calculate new centroid position
        const offset = this.state.cursorOffset;
        if (!offset) return;
        const newCentroid = [
            cursorLngLat.lng + offset.lng,
            cursorLngLat.lat + offset.lat
        ];

        // Calculate current centroid
        const currentCentroid = calculateCentroid(feature.geometry.coordinates);

        // Calculate offset
        const dx = newCentroid[0] - currentCentroid[0];
        const dy = newCentroid[1] - currentCentroid[1];

        // Move polygon
        const newCoords = movePolygon(feature.geometry.coordinates, dx, dy);

        // Update feature
        this.draw.store.update(featureId, {
            geometry: { type: 'Polygon', coordinates: newCoords }
        });

        this.draw._render();
    }

    /**
     * Hide vertex handles
     * @private
     */
    _hideVertexHandles(): void {
        const layerIds = this._getVertexLayerIds();
        layerIds.forEach(id => {
            this.draw.renderer.setLayerVisibility(id, false);
        });
    }

    /**
     * Show vertex handles
     * @private
     */
    _showVertexHandles(): void {
        const layerIds = this._getVertexLayerIds();
        layerIds.forEach(id => {
            this.draw.renderer.setLayerVisibility(id, true);
        });
    }

    /**
     * Get vertex layer IDs
     * @returns {Array<string>}
     * @private
     */
    _getVertexLayerIds(): string[] {
        const allLayerIds = this.draw.renderer.getLayerIds();
        return allLayerIds.filter(id => {
            const lower = id.toLowerCase();
            return lower.includes('vertex') || lower.includes('midpoint');
        });
    }
}
