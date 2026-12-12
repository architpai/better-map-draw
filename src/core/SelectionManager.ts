import logger from './logger.js';
import type { FeatureCollection, Point } from 'geojson';
import type { FeatureId } from './FeatureStore.js';

export interface EdgeReference {
    featureId: FeatureId;
    ringIndex?: number | null;
    startIdx: number;
    endIdx: number;
}

interface SelectionEventEmitter {
    fire(type: string, data?: Record<string, unknown>): void;
}

interface SelectionDraw {
    events?: SelectionEventEmitter;
}

/**
 * Selection manager for tracking selected features and vertices
 */
export class SelectionManager {
    private selectedFeatureIds = new Set<FeatureId>();
    private selectedPoints: FeatureCollection<Point> | null = null;
    private selectedEdgeRef: EdgeReference | null = null;
    private draw: SelectionDraw | null;

    constructor(draw: SelectionDraw | null = null) {
        this.draw = draw; // Reference to draw instance for event emission
    }

    /**
     * Select feature(s)
     * @param {string|Array<string>} ids - Feature ID or array of IDs
     */
    select(ids: FeatureId | FeatureId[]): void {
        const idArray = Array.isArray(ids) ? ids : [ids];
        this.selectedFeatureIds.clear();
        idArray.forEach(id => this.selectedFeatureIds.add(id));
        logger.debug('SelectionManager.select: selected IDs', Array.from(this.selectedFeatureIds));
    }

    /**
     * Add to selection
     * @param {string|Array<string>} ids - Feature ID or array of IDs
     */
    addToSelection(ids: FeatureId | FeatureId[]): void {
        const idArray = Array.isArray(ids) ? ids : [ids];
        idArray.forEach(id => this.selectedFeatureIds.add(id));
    }

    /**
     * Deselect feature(s)
     * @param {string|Array<string>} ids - Feature ID or array of IDs
     */
    deselect(ids?: FeatureId | FeatureId[] | null): void {
        if (ids == null) {
            this.clearSelection();
            return;
        }

        const idArray = Array.isArray(ids) ? ids : [ids];
        idArray.forEach(id => this.selectedFeatureIds.delete(id));
        if (this.selectedEdgeRef && idArray.includes(this.selectedEdgeRef.featureId)) this.clearSelectedEdge();
    }

    /**
     * Clear all selections
     */
    clearSelection(): void {
        this.selectedFeatureIds.clear();
        this.selectedPoints = null;
    }

    /**
     * Get selected feature IDs
     * @returns {Array<string>}
     */
    getSelectedIds(): FeatureId[] {
        return Array.from(this.selectedFeatureIds);
    }

    /**
     * Check if a feature is selected
     * @param {string} id - Feature ID
     * @returns {boolean}
     */
    isSelected(id: FeatureId): boolean {
        return this.selectedFeatureIds.has(id);
    }

    /**
     * Set selected points (for vertex selection)
     * @param {Object} points - GeoJSON FeatureCollection of selected points
     */
    setSelectedPoints(points: FeatureCollection<Point> | null): void {
        this.selectedPoints = points;
    }

    /**
     * Get selected points
     * @returns {Object|null}
     */
    getSelectedPoints(): FeatureCollection<Point> | null {
        return this.selectedPoints;
    }

    /**
     * Check if any feature is selected
     * @returns {boolean}
     */
    hasSelection(): boolean {
        return this.selectedFeatureIds.size > 0;
    }

    /**
     * Set selected edge
     * @param {Object|null} edgeRef - Edge reference { featureId, ringIndex, startIdx, endIdx } or null
     */
    setSelectedEdge(edgeRef: EdgeReference | null): void {
        // Validate edgeRef shape
        if (edgeRef !== null && (edgeRef.featureId == null ||
            typeof edgeRef.startIdx !== 'number' ||
            typeof edgeRef.endIdx !== 'number')) {
            logger.error('SelectionManager.setSelectedEdge: Invalid edgeRef shape', edgeRef);
            return;
        }

        this.selectedEdgeRef = edgeRef;

        if (edgeRef) {
            logger.debug('SelectionManager.setSelectedEdge: Selected edge', edgeRef);
            // Emit edge.selected event
            if (this.draw && this.draw.events) {
                this.draw.events.fire('edge.selected', { edgeRef });
            }
        } else {
            logger.debug('SelectionManager.setSelectedEdge: Cleared edge selection');
            // Emit edge.cleared event
            if (this.draw && this.draw.events) {
                this.draw.events.fire('edge.cleared');
            }
        }
    }

    /**
     * Clear selected edge
     */
    clearSelectedEdge(): void {
        this.setSelectedEdge(null);
    }

    /**
     * Get selected edge reference
     * @returns {Object|null}
     */
    getSelectedEdge(): EdgeReference | null {
        return this.selectedEdgeRef;
    }

    /**
     * Check if an edge is selected
     * @returns {boolean}
     */
    hasSelectedEdge(): boolean {
        return this.selectedEdgeRef !== null;
    }
}
