/**
 * VertexPlugin - Vertex manipulation and highlighting
 * Ported from drawCore.js createVertexManager
 */

import { parseCoordPath, cloneCoords, closestPointOnSegment } from '../utils/geometry.js';
import logger from '../core/logger.js';
import type { LineString, MultiPolygon, Polygon, Position } from 'geojson';
import type { Map } from 'maplibre-gl';
import type { DrawFeature, DrawEngine, ScreenPoint, SnapTarget } from '../core/types.js';
import type { FeatureId } from '../core/FeatureStore.js';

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
}

type EditableGeometry = Polygon | MultiPolygon | LineString;

function isEditableGeometry(geometry: DrawFeature['geometry']): geometry is EditableGeometry {
    return geometry.type === 'Polygon' || geometry.type === 'MultiPolygon' || geometry.type === 'LineString';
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

        if (this.state.activeMove) {
            this.state.suppressVertexDragUntilMouseup = false;
            this.state.vertexMoveTimeout = setTimeout(() => {
                this.setActiveMoveState(null);
                this.clearActiveVertexHighlight();

                // Get snap plugin and clear indicator
                const snapPlugin = this.draw._getPlugin('snap');
                if (snapPlugin) {
                    snapPlugin.clearIndicator();
                }

                try {
                    this.map.dragPan.enable();
                } catch (err) {
                    // Ignore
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
            const feature = this.draw.get(featureId);
            if (!feature || !isEditableGeometry(feature.geometry)) return null;
            const geomType = feature.geometry.type;
            const isLine = geomType === 'LineString';
            const isMulti = geomType === 'MultiPolygon';

            const coords = cloneCoords(feature.geometry.coordinates);
            const parsed = parseCoordPath(coordPath);
            if (!parsed) return null;

            const ringIndex = parsed.ring ?? 0;
            const vertexIndex = parsed.index ?? 0;

            // Resolve the rings-container, then the ring. Polygon/LineString are unchanged
            // (rings === coords). MultiPolygon adds a parallel branch: rings is the addressed
            // part's array of rings, so holes (interior rings) keep working per-part.
            if (isMulti && parsed.poly === undefined) return null;
            const rings = isMulti ? coords[parsed.poly as number] : coords;
            // For a LineString the coordinates are a flat [[lng,lat],...] array (synthetic ring 0);
            // for a Polygon/MultiPolygon they are nested rings. `ring` references the array we mutate.
            const ring = (isLine ? coords : (Array.isArray(rings) ? rings[ringIndex] : undefined)) as Position[] | undefined;
            if (!Array.isArray(rings) || !Array.isArray(ring) || !Array.isArray(ring[vertexIndex])) {
                return null;
            }

            const moveState = options.activeMoveState || this.state.activeMove;
            let targetLng = lng;
            let targetLat = lat;
            let snapTarget: SnapTarget | null = null;

            // Try snapping if enabled (honor new snapMode with backward compatibility)
            const snapMode = (this.draw && typeof this.draw.snapMode === 'string')
                ? this.draw.snapMode
                : (this.draw && this.draw.snapEnabled === false ? 'disabled' : 'normal');
            const shouldSnap = !!(
                moveState &&
                this.draw &&
                snapMode !== 'disabled' &&
                this.map &&
                typeof this.map.project === 'function'
            );

            if (shouldSnap) {
                try {
                    const snapPlugin = this.draw._getPlugin('snap');
                    if (snapPlugin) {
                        const snapDistance = typeof this.draw.snapDistance === 'number' && !isNaN(this.draw.snapDistance)
                            ? this.draw.snapDistance
                            : 12;

                        const screenPoint = options.screenPoint &&
                            typeof options.screenPoint.x === 'number' &&
                            typeof options.screenPoint.y === 'number'
                            ? options.screenPoint
                            : this.map.project([lng, lat]);

                        if (screenPoint && typeof screenPoint.x === 'number' && typeof screenPoint.y === 'number') {
                            snapTarget = snapPlugin.findSnapTarget(
                                { x: screenPoint.x, y: screenPoint.y },
                                snapDistance,
                                { excludeFeatureIds: [featureId], snapMode }
                            );
                        }
                    }
                } catch (err) {
                    snapTarget = null;
                }
            }

            // Use snapped position if found
            if (snapTarget && snapTarget.lngLat) {
                targetLng = snapTarget.lngLat.lng;
                targetLat = snapTarget.lngLat.lat;
            }

            // Update vertex
            ring[vertexIndex] = [targetLng, targetLat];

            // Polygon rings are closed — keep first/last in sync. LineStrings are open.
            if (!isLine) {
                const lastIdx = ring.length - 1;
                if (vertexIndex === 0) {
                    ring[lastIdx] = [targetLng, targetLat];
                }
                if (vertexIndex === lastIdx) {
                    ring[0] = [targetLng, targetLat];
                }
            }

            // Update feature geometry directly in the store (avoid delete+add flicker)
            const updatedFeature = {
                type: 'Feature',
                id: featureId,
                properties: feature.properties || {},
                geometry: {
                    type: isMulti ? 'MultiPolygon' : isLine ? 'LineString' : 'Polygon',
                    coordinates: coords
                }
            } as DrawFeature & { id: FeatureId };

            // Directly update in store without firing events
            this.draw.store.features.set(featureId, updatedFeature);

            // Trigger a render to update the display
            this.draw._render();

            // Update snap indicator
            if (snapTarget) {
                const snapPlugin = this.draw._getPlugin('snap');
                if (snapPlugin && snapTarget.lngLat) {
                    snapPlugin.setIndicator(snapTarget.lngLat, snapTarget.type);
                }
            } else if (shouldSnap) {
                const snapPlugin = this.draw._getPlugin('snap');
                if (snapPlugin) {
                    snapPlugin.clearIndicator();
                }
            }

            // Update active move state (feature ID stays the same)
            if (moveState && moveState.featureId === featureId && !options.isDeactivation) {
                this.setActiveMoveState({ ...moveState, featureId });
            }

            return [targetLng, targetLat];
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
    deleteVertex(featureId: FeatureId, coordPath: string): boolean {
        try {
            const feature = this.draw.get(featureId);
            if (!feature || !isEditableGeometry(feature.geometry)) return false;
            const geomType = feature.geometry.type;
            const isLine = geomType === 'LineString';
            const isMulti = geomType === 'MultiPolygon';

            const parsed = parseCoordPath(coordPath);
            if (!parsed) return false;

            const ringIndex = parsed.ring ?? 0;
            const vertexIndex = parsed.index ?? 0;
            const coords = cloneCoords(feature.geometry.coordinates);
            if (isMulti && parsed.poly === undefined) return false;
            const rings = isMulti ? coords[parsed.poly as number] : coords;
            const ring = (isLine ? coords : (Array.isArray(rings) ? rings[ringIndex] : undefined)) as Position[] | undefined;

            if (!Array.isArray(rings) || !Array.isArray(ring)) {
                return false;
            }

            if (isLine) {
                // A LineString must keep at least 2 vertices.
                if (ring.length <= 2) return false;
            } else {
                // A Polygon/MultiPolygon ring needs at least 3 real vertices (4 incl. the
                // closing point). A part's last triangle is preserved — removing a whole part
                // is deferred (v1 scope).
                if (ring.length <= 4) return false;
            }

            // Remove vertex
            ring.splice(vertexIndex, 1);

            // Polygon rings re-close to the first vertex; LineStrings stay open.
            if (!isLine) {
                const first = ring[0];
                ring[ring.length - 1] = [...first];
            }

            // Update feature
            this.draw.delete(featureId);
            const newFeature = {
                type: 'Feature',
                id: featureId,
                properties: feature.properties || {},
                geometry: {
                    type: isMulti ? 'MultiPolygon' : isLine ? 'LineString' : 'Polygon',
                    coordinates: coords
                }
            } as DrawFeature;

            const added = this.draw.add(newFeature);
            const newId = Array.isArray(added) ? added[0] : added;

            try {
                this.draw.changeMode('direct_select', { featureId: newId || featureId });
            } catch (err) {
                // Ignore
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
    insertVertex(featureId: FeatureId, coordPath: string, lng: number, lat: number, _t = 0.5): boolean {
        try {
            const feature = this.draw.get(featureId);
            if (!feature || !isEditableGeometry(feature.geometry)) return false;
            const geomType = feature.geometry.type;
            const isLine = geomType === 'LineString';
            const isMulti = geomType === 'MultiPolygon';

            const parsed = parseCoordPath(coordPath);
            if (!parsed) return false;

            const ringIndex = parsed.ring ?? 0;
            const afterIndex = parsed.index ?? 0;
            const coords = cloneCoords(feature.geometry.coordinates);
            if (isMulti && parsed.poly === undefined) return false;
            const rings = isMulti ? coords[parsed.poly as number] : coords;
            const ring = (isLine ? coords : (Array.isArray(rings) ? rings[ringIndex] : undefined)) as Position[] | undefined;

            if (!Array.isArray(rings) || !Array.isArray(ring)) {
                return false;
            }

            // Insert after the specified index
            const insertIndex = afterIndex + 1;
            ring.splice(insertIndex, 0, [lng, lat]);

            // Polygon rings re-close to the first vertex; LineStrings stay open.
            if (!isLine) {
                const first = ring[0];
                ring[ring.length - 1] = [...first];
            }

            const geometry: DrawFeature['geometry'] = isMulti
                ? { type: 'MultiPolygon', coordinates: coords as Position[][][] }
                : isLine
                    ? { type: 'LineString', coordinates: coords as Position[] }
                    : { type: 'Polygon', coordinates: coords as Position[][] };
            this.draw.store.update(featureId, { geometry });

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
     * Pure geometry: deletes the original feature and adds two new LineStrings sharing the
     * split coordinate. Returns the two new feature ids, or null if not a LineString / no
     * valid split. (Reusable kernel for a future intersection auto-split — call it once per
     * intersection — but this method itself does NO topology analysis.)
     * @param {string} featureId
     * @param {number} lng
     * @param {number} lat
     * @returns {string[]|null}
     */
    splitLineAtPoint(featureId: FeatureId, lng: number, lat: number): FeatureId[] | null {
        try {
            const feature = this.draw.get(featureId);
            if (!feature || feature.geometry?.type !== 'LineString') return null;

            const coords = cloneCoords(feature.geometry.coordinates);
            if (!Array.isArray(coords) || coords.length < 2) return null;
            if (!this.map || typeof this.map.project !== 'function') return null;

            // Find the segment whose closest point to (lng,lat) is nearest in screen space.
            let best: { point: Position; distance: number; segIndex: number } | null = null;
            for (let i = 0; i < coords.length - 1; i++) {
                const c = closestPointOnSegment([lng, lat], coords[i], coords[i + 1], {
                    project: (position) => this.map.project([position[0], position[1]]),
                    unproject: (point) => this.map.unproject([point.x, point.y]),
                });
                if (!best || c.distance < best.distance) {
                    best = { ...c, segIndex: i };
                }
            }
            if (!best) return null;

            const splitPt = best.point;
            const i = best.segIndex;
            const first = [...coords.slice(0, i + 1), splitPt];
            const second = [splitPt, ...coords.slice(i + 1)];
            if (first.length < 2 || second.length < 2) return null;

            const props = feature.properties || {};
            this.draw.delete(featureId);
            const singleFeatureMode = Boolean(this.draw.options?.singleFeatureMode);
            if (this.draw.options) this.draw.options.singleFeatureMode = false;
            let idA: FeatureId;
            let idB: FeatureId;
            try {
                const a = this.draw.add({ type: 'Feature', properties: { ...props }, geometry: { type: 'LineString', coordinates: first } });
                const b = this.draw.add({ type: 'Feature', properties: { ...props }, geometry: { type: 'LineString', coordinates: second } });
                idA = Array.isArray(a) ? a[0] : a;
                idB = Array.isArray(b) ? b[0] : b;
            } finally {
                if (this.draw.options) this.draw.options.singleFeatureMode = singleFeatureMode;
            }

            this.draw.events.fire('draw.create', {
                features: [
                    { type: 'Feature', id: idA, properties: { ...props }, geometry: { type: 'LineString', coordinates: first } },
                    { type: 'Feature', id: idB, properties: { ...props }, geometry: { type: 'LineString', coordinates: second } }
                ]
            });
            this.draw._render();
            return [idA, idB];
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
                    const featureId = props.parent || props.featureId || props['feature-id'] || props.id;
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
