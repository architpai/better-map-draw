/**
 * VertexPlugin - Vertex manipulation and highlighting
 * Ported from drawCore.js createVertexManager
 */

import { parseCoordPath, closestPointOnSegment } from '../utils/geometry.js';
import { deleteVertex, insertVertex, setVertex, vertexPosition } from '../utils/geometryEdits.js';
import { splitLineAtSegment } from '../utils/lineSplit.js';
import type { SegmentCut } from '../utils/lineSplit.js';
import logger from '../core/logger.js';
import type { Position } from 'geojson';
import type { Map } from 'maplibre-gl';
import type {
    DrawFeature, DrawEngine, DrawPointerEvent, ResolvedVertexPosition, ScreenPoint, SnapTarget, VertexPositionOptions,
} from '../core/types.js';
import type { DrawFeatureInput, FeatureId } from '../core/FeatureStore.js';

interface ActiveMoveInput {
    featureId: FeatureId;
    coordPath: string;
    method?: string | null;
    originalCoords?: unknown[];
    [key: string]: unknown;
}

interface ActiveMoveState extends ActiveMoveInput {
    startTime?: number;
}

interface VertexState {
    activeMove: ActiveMoveState | null;
    suppressVertexDragUntilMouseup: boolean;
    ignoreDrawDeleteDuringSnap: boolean;
    ignoreDrawUpdateDuringSnap: boolean;
    vertexMoveTimeout: ReturnType<typeof setTimeout> | null;
}

interface UpdateVertexOptions {
    activeMoveState?: ActiveMoveState;
    screenPoint?: ScreenPoint;
    isDeactivation?: boolean;
    preview?: DrawFeature;
    anchorLng?: number;
    snap?: false;
}

const ACTIVE_VERTEX_TIMEOUT_MINUTES = 5;

export class VertexPlugin {
    private map!: Map;
    private draw!: DrawEngine;
    private state: VertexState;

    constructor() {
        this.state = {
            activeMove: null,
            suppressVertexDragUntilMouseup: false,
            ignoreDrawDeleteDuringSnap: false,
            ignoreDrawUpdateDuringSnap: false,
            vertexMoveTimeout: null
        };
    }

    initialize(draw: DrawEngine): void {
        this.draw = draw;
        this.map = draw.map;
    }

    setActiveVertexHighlight(lng: number, lat: number): void {
        this.draw.renderer.setPointOverlay('active-vertex', {
            type: 'Feature',
            properties: {},
            geometry: { type: 'Point', coordinates: [lng, lat] }
        });
    }

    clearActiveVertexHighlight(): void {
        this.draw.renderer.setPointOverlay('active-vertex', null);
    }

    /**
     * Set active move state
     * @param {Object} nextState - New state
     * @param {Array} originalCoords - Original coordinates
     */
    setActiveMoveState(nextState: ActiveMoveInput | null, originalCoords: unknown[] | null = null): void {
        if (this.state.vertexMoveTimeout) {
            clearTimeout(this.state.vertexMoveTimeout);
            this.state.vertexMoveTimeout = null;
        }

        if (nextState && originalCoords) {
            this.state.activeMove = {
                ...nextState,
                originalCoords: Array.isArray(originalCoords) ? [...originalCoords] : originalCoords,
                startTime: Date.now()
            };
        } else if (nextState) {
            this.state.activeMove = { ...nextState, startTime: Date.now() };
        } else {
            this.state.activeMove = null;
        }

        if (this.state.activeMove) this.state.suppressVertexDragUntilMouseup = false;
        if (this.state.activeMove && this.state.activeMove.method !== 'keyboard') {
            this.state.vertexMoveTimeout = setTimeout(() => {
                this.setActiveMoveState(null);
                this.clearActiveVertexHighlight();

                // Get snap plugin and clear indicator
                const snapPlugin = this.draw._getPlugin('snap');
                if (snapPlugin) {
                    snapPlugin.clearIndicator();
                }
            }, ACTIVE_VERTEX_TIMEOUT_MINUTES * 60 * 1000);
        }

    }

    /**
     * Clear active move state
     */
    clearActiveMoveState(): void {
        this.setActiveMoveState(null);
    }

    resolveVertexPosition(
        { lng, lat }: DrawPointerEvent['lngLat'],
        { screenPoint, excludeFeatureIds, anchorLng, snap }: VertexPositionOptions,
    ): ResolvedVertexPosition {
        const snapMode = typeof this.draw.snapMode === 'string'
            ? this.draw.snapMode : (this.draw.snapEnabled === false ? 'disabled' : 'normal');
        let snapTarget: SnapTarget | null | undefined;

        if (snap !== false && snapMode !== 'disabled' && typeof this.map?.project === 'function') {
            snapTarget = null;
            try {
                const snapPlugin = this.draw._getPlugin('snap');
                if (snapPlugin) {
                    const distance = typeof this.draw.snapDistance === 'number' && !isNaN(this.draw.snapDistance)
                        ? this.draw.snapDistance : 12;
                    const point = screenPoint && typeof screenPoint.x === 'number' && typeof screenPoint.y === 'number'
                        ? screenPoint : this.map.project([lng, lat]);
                    if (point && typeof point.x === 'number' && typeof point.y === 'number') {
                        snapTarget = snapPlugin.findSnapTarget({ x: point.x, y: point.y }, distance, { excludeFeatureIds, snapMode }) ?? null;
                    }
                }
            } catch {
                snapTarget = null;
            }
        }

        const target = snapTarget?.lngLat ?? { lng, lat };
        const targetLng = anchorLng === undefined ? target.lng : target.lng + 360 * Math.round((anchorLng - target.lng) / 360);
        return { position: [targetLng, target.lat], snapTarget };
    }

    /**
     * Update vertex position
     * @param {string} featureId - Feature ID
     * @param {string} coordPath - Coordinate path (e.g., "0.5")
     * @param {number} lng - New longitude
     * @param {number} lat - New latitude
     * @param {Object} options - Additional options
     * @returns {Array|null} - New coordinates or null
     */
    updateVertexPosition(
        featureId: FeatureId,
        coordPath: string,
        lng: number,
        lat: number,
        options: UpdateVertexOptions = {},
    ): Position | null {
        try {
            const feature = options.preview ?? this.draw.get(featureId);
            const path = parseCoordPath(coordPath);
            const original = feature?.geometry;
            if (!original || !path || !vertexPosition(original, path)) return null;

            const moveState = options.activeMoveState || this.state.activeMove;
            const { position, snapTarget } = this.resolveVertexPosition({ lng, lat }, {
                excludeFeatureIds: [featureId],
                screenPoint: options.screenPoint,
                anchorLng: options.anchorLng,
                snap: moveState || options.anchorLng !== undefined ? options.snap : false,
            });

            const geometry = setVertex(original, path, position);
            if (!geometry) return null;
            if (options.preview) options.preview.geometry = geometry;
            else this.draw.store.update(featureId, { geometry });

            // Trigger a render to update the display
            this.draw._render();

            // Update snap indicator
            if (snapTarget?.lngLat || snapTarget === null) {
                this.draw._getPlugin('snap')?.setTargetIndicator(snapTarget);
            }

            // Update active move state (feature ID stays the same)
            if (moveState && moveState.featureId === featureId && !options.isDeactivation) {
                this.setActiveMoveState({ ...moveState, featureId });
            }

            return position;
        } catch (err) {
            logger.warn('VertexPlugin: failed to update vertex position', err);
            return null;
        }
    }

    /**
     * Delete a vertex
     * @param {string} featureId - Feature ID
     * @param {string} coordPath - Coordinate path
     * @returns {boolean} - Success
     */
    deleteVertex(featureId: FeatureId, coordPath: string, preview?: DrawFeature): boolean {
        try {
            const feature = preview ?? this.draw.get(featureId);
            const path = parseCoordPath(coordPath);
            const geometry = feature && path && deleteVertex(feature.geometry, path);
            if (!geometry) return false;
            if (preview) {
                preview.geometry = geometry;
            } else {
                this.draw.store.update(featureId, { geometry });
                this.draw.events.fire('draw.update', { features: [this.draw.get(featureId)], action: 'change_coordinates' });
                this.draw.changeMode('direct_select', { featureId });
            }

            return true;
        } catch (error) {
            logger.warn('VertexPlugin: failed to delete vertex', error);
            return false;
        }
    }

    /**
     * Insert a new vertex at a midpoint or a specific position on an edge
     * @param {string} featureId - Feature ID
     * @param {string} coordPath - Coordinate path (e.g., "0.2" means after vertex 2 in ring 0)
     * @param {number} lng - Longitude
     * @param {number} lat - Latitude
     * @param {number} [t=0.5] - Position along the segment (0 to 1), defaults to midpoint
     * @returns {boolean} Success
     */
    insertVertex(featureId: FeatureId, coordPath: string, lng: number, lat: number, _t = 0.5, preview?: DrawFeature): boolean {
        try {
            const feature = preview ?? this.draw.get(featureId);
            const path = parseCoordPath(coordPath);
            const geometry = feature && path && insertVertex(feature.geometry, path, [lng, lat]);
            if (!geometry) return false;
            if (preview) preview.geometry = geometry;
            else this.draw.store.update(featureId, { geometry });

            // Don't change mode - let the caller handle it
            // The mode might want to enter cursor-following or other special states

            return true;
        } catch (error) {
            logger.warn('VertexPlugin: failed to insert vertex', error);
            return false;
        }
    }

    /**
     * Split a LineString feature into two at the point on the line nearest to (lng,lat).
     * Both new LineStrings share the split coordinate and replace the original in one edit.
     * Returns the two new feature IDs or null if the split fails.
     * @param {string} featureId
     * @param {number} lng
     * @param {number} lat
     * @returns {string[]|null}
     */
    splitLineAtPoint(featureId: FeatureId, lng: number, lat: number): FeatureId[] | null {
        try {
            const feature = this.draw.get(featureId);
            if (!feature || feature.geometry?.type !== 'LineString') return null;

            const coords = feature.geometry.coordinates;
            if (!Array.isArray(coords) || coords.length < 2) return null;
            if (!this.map || typeof this.map.project !== 'function') return null;

            // Find the segment whose closest point to (lng,lat) is nearest in screen space.
            let best: (SegmentCut & { distance: number }) | null = null;
            for (let i = 0; i < coords.length - 1; i++) {
                const c = closestPointOnSegment([lng, lat], coords[i], coords[i + 1], {
                    project: (position) => this.map.project([position[0], position[1]]),
                    unproject: (point) => this.map.unproject([point.x, point.y]),
                });
                if (!best || c.distance < best.distance) {
                    best = { point: c.point, distance: c.distance, segmentIndex: i, fraction: c.t ?? 0 };
                }
            }
            const pieces = best && splitLineAtSegment(feature.geometry, best);
            if (!pieces) return null;

            const { ids } = this.draw.store.edit(() => {
                const features = pieces.map(geometry => {
                    const half = {
                        type: 'Feature', properties: { ...feature.properties }, geometry
                    } satisfies DrawFeatureInput;
                    const id = this.draw.store.add(half);
                    return { ...half, id, properties: { ...half.properties }, geometry: { ...half.geometry } };
                });
                if (!this.draw.store.delete(featureId)) throw new Error('Line to split is missing');
                return { ids: features.map(({ id }) => id), features };
            }, ({ features }) => {
                this.draw.selection.deselect(featureId);
                this.draw.events.fire('draw.delete', { features: [feature] });
                this.draw.events.fire('draw.create', { features });
                this.draw._render();
            });
            return ids;
        } catch (error) {
            logger.warn('VertexPlugin: failed to split line', error);
            return null;
        }
    }

    /**
     * Update from selection (for vertex highlighting)
     */
    updateFromSelection(): void {
        const selectedState = (() => {
            try {
                const selected = this.draw.getSelectedIds ? this.draw.getSelectedIds() : [];
                if (!selected || !selected.length) return null;

                const points = this.draw.getSelectedPoints ? this.draw.getSelectedPoints() : null;
                if (points && points.features && points.features.length) {
                    const feature = points.features[0];
                    const props = feature.properties || {};
                    const featureId = props.parent ?? props.featureId ?? props['feature-id'] ?? props.id;
                    const coordPath = props.coord_path || props['coord-path'];

                    if ((typeof featureId === 'string' || typeof featureId === 'number') && typeof coordPath === 'string') {
                        return { featureId, coordPath };
                    }
                }

                return null;
            } catch (err) {
                return null;
            }
        })();

        if (selectedState) {
            this.setActiveMoveState({
                featureId: selectedState.featureId,
                coordPath: selectedState.coordPath,
                method: 'click'
            });
        } else {
            this.clearActiveMoveState();
            this.clearActiveVertexHighlight();

            const snapPlugin = this.draw._getPlugin('snap');
            if (snapPlugin) {
                snapPlugin.clearIndicator();
            }
        }
    }

    /**
     * Get current state
     * @returns {Object}
     */
    getState(): VertexState {
        return this.state;
    }

    /**
     * Clean up plugin
     */
    destroy(): void {
        if (this.state.vertexMoveTimeout) clearTimeout(this.state.vertexMoveTimeout);
        this.state.vertexMoveTimeout = null;
    }
}
