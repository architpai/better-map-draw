/**
 * DirectSelectMode - Vertex editing mode
 * Allows dragging vertices, adding midpoints, deleting vertices
 */

import { BaseMode, isUnmodifiedPrimaryInput } from './BaseMode.js';
import type { PendingPlacement } from './BaseMode.js';
import { FeatureDrag } from './FeatureDrag.js';
import { GeometryDraft } from './GeometryDraft.js';
import { SharedVertexMove } from './SharedVertexMove.js';
import { featureHits, nearestTouchHandle, queryDrawFeatures } from './featureHits.js';
import { nudgePosition } from '../core/KeyboardInput.js';
import { closestPointOnSegment, parseCoordPath, calculatePolygonAngles, calculateAngleDisplayPosition, calculateEdgeLengths, calculateEdgeDisplayPosition } from '../utils/geometry.js';
import { translateFeature, vertexPosition as positionAtPath } from '../utils/geometryEdits.js';
import logger from '../core/logger.js';
import type { Feature, Point, Position } from 'geojson';
import type { MapGeoJSONFeature } from 'maplibre-gl';
import type { FeatureId } from '../core/FeatureStore.js';
import type { EdgeReference } from '../core/SelectionManager.js';
import type { DrawFeature, DrawPointerEvent, ScreenPoint } from '../core/types.js';

interface EditProperties extends Record<string, unknown> {
    meta?: string;
    parent?: FeatureId;
    featureId?: FeatureId;
    coord_path?: string;
    'coord-path'?: string;
    coordPath?: string;
    active?: string;
    t?: number;
}

type EditMapFeature = Omit<MapGeoJSONFeature, 'properties'> & { properties: EditProperties };
type EditPointFeature = Feature<Point, EditProperties>;
type MeasurementFeature = Feature<Point, EditProperties>;

interface FollowingVertex {
    featureId: FeatureId;
    coordPath: string;
}

interface GuideVertex extends ScreenPoint {
    index: number;
    coordinates: Position;
}

interface AxisGuides {
    featureId: FeatureId;
    ringIndex: number;
    draggedVertexIndex: number;
    cachedScreenVertices: GuideVertex[];
    tolerance: number;
    snapDistance: number;
}

interface DirectSelectState {
    featureId: FeatureId | null;
    coordPath: string | null;
    draggedVertex: EditMapFeature | null;
    isDragging: boolean;
    dragStartPoint: ScreenPoint | null;
    followingVertex: (FollowingVertex & { anchor: DrawPointerEvent['lngLat'] }) | null;
    mouseDownPoint: ScreenPoint | null;
    hoverPoint: EditPointFeature | null;
    lastClickTime: number | null;
    lastClickPoint: ScreenPoint | null;
    moveMode: boolean;
    moveAnchorOffset: { lng: number; lat: number } | null;
    moveOriginalCoords: Position[][] | null;
    angleFeatures: MeasurementFeature[];
    edgeLengthFeatures: MeasurementFeature[];
    _angleFeatureCache: MeasurementFeature[] | null;
    _lastFeatureHash: string | null;
    _edgeLengthFeatureCache: MeasurementFeature[] | null;
    _lastEdgeLengthFeatureHash: string | null;
    _axisGuides: AxisGuides | null;
    draggedVertexMoved: boolean;
}

interface DirectSelectOptions {
    featureId?: FeatureId;
    featureIds?: FeatureId[];
    coordPath?: string;
    enterMoveMode?: boolean;
    moveAnchor?: DrawPointerEvent;
}

interface ClosestEdgePoint {
    point: Position;
    distance: number;
    t?: number;
    ringIndex: number;
    startIndex: number;
    polyIndex?: number;
}

function vertexReference(feature: { properties: EditProperties }): FollowingVertex | null {
    const featureId = feature.properties.parent ?? feature.properties.featureId;
    const coordPath = feature.properties.coord_path ?? feature.properties['coord-path'] ?? feature.properties.coordPath;
    return (typeof featureId === 'string' || typeof featureId === 'number') && typeof coordPath === 'string'
        ? { featureId, coordPath }
        : null;
}

function vertexPosition(geometry: DrawFeature['geometry'], coordPath: string): Position | undefined {
    const path = parseCoordPath(coordPath);
    if (!path || (geometry.type === 'LineString' && path.ring !== 0) ||
        (geometry.type !== 'MultiPolygon' && path.poly !== undefined)) return;
    return positionAtPath(geometry, path);
}

interface GuideOverlayOptions {
    preview?: { lngLat: Position } | null;
    previewAnchors?: Array<{ lngLat: Position; label?: string }>;
}

const debugLog = (...args: unknown[]): void => {
    if (logger.enabled) {
        logger.debug(...args);
    }
};

export class DirectSelectMode extends BaseMode<DirectSelectState> {
    // Edge hit tolerance in pixels (buffer around edges for easier selection)
    static EDGE_HIT_TOLERANCE_PX = 15;
    private dragPanDisabled = false;
    private moveModeSetupTimer: ReturnType<typeof setTimeout> | null = null;
    private readonly featureDrag = new FeatureDrag(this.draw);
    private readonly geometryDraft = new GeometryDraft(this.draw);
    private sharedVertexMove: SharedVertexMove | null = null;
    private touchVertexOffset: ScreenPoint | null = null;

    onSetup(rawOptions: Record<string, unknown> = {}): DirectSelectState {
        const opts = rawOptions as unknown as DirectSelectOptions;
        if (logger.enabled) {
            logger.debug('DirectSelectMode.onSetup called with', opts);
        }
        const featureId = opts.featureId ?? opts.featureIds?.[0] ?? null;
        const coordPath = opts.coordPath || null;
        this.dragPanDisabled = false;

        const state: DirectSelectState = {
            featureId,
            coordPath,
            draggedVertex: null,
            isDragging: false,
            dragStartPoint: null,
            followingVertex: null,
            mouseDownPoint: null,
            hoverPoint: null,            // Temporary point on edge for adding new vertex
            // Double-tap state for move mode
            lastClickTime: null,
            lastClickPoint: null,
            // Move mode state
            moveMode: false,
            moveAnchorOffset: null,      // Offset from anchor point to centroid
            moveOriginalCoords: null,    // Original coordinates for cancellation
            angleFeatures: [],           // Array to store angle display features
            edgeLengthFeatures: [],      // Array to store edge length display features
            // Angle feature caching
            _angleFeatureCache: null,    // Cache for angle features to prevent regeneration
            _lastFeatureHash: null,       // Hash of feature coordinates to detect changes
            // Edge length feature caching
            _edgeLengthFeatureCache: null, // Cache for edge length features to prevent regeneration
            _lastEdgeLengthFeatureHash: null, // Hash of feature coordinates to detect changes
            // Axis guides state
            _axisGuides: null,           // { featureId, draggedVertexIndex, cachedScreenVertices, tolerance }
            draggedVertexMoved: false
        };

        if (featureId !== null) {
            this.draw.select(featureId);
            const vertexPlugin = this.draw._getPlugin('vertex');
            if (vertexPlugin) {
                vertexPlugin.updateFromSelection();
            }

            // Initialize angle features for the selected feature
            const feature = this.draw.get(featureId);
            if (feature && (feature.geometry.type === 'Polygon' || feature.geometry.type === 'MultiPolygon')) {
                state.angleFeatures = this._generateAngleFeatures(feature);
            }
        }

        // If enterMoveMode is true, immediately enter move mode
        if (opts.enterMoveMode && opts.moveAnchor && featureId !== null) {
            const moveAnchor = opts.moveAnchor;
            if (logger.enabled) {
                logger.debug('DirectSelectMode.onSetup: enterMoveMode requested, entering move mode');
            }
            // We need to enter move mode after setup completes
            // Use setTimeout to ensure the mode is fully initialized
            this.moveModeSetupTimer = setTimeout(() => {
                this.moveModeSetupTimer = null;
                this._enterMoveMode(moveAnchor);
            }, 0);
        }

        return state;
    }

    onStop(): void {
        this.featureDrag.cancel();
        if (this.state.followingVertex) this._discardFollowingVertex();
        if (this.moveModeSetupTimer !== null) {
            clearTimeout(this.moveModeSetupTimer);
            this.moveModeSetupTimer = null;
        }

        // A move stays provisional until the placement click confirms it.
        this._exitMoveMode(true);
        this.geometryDraft.cancel();
        this.sharedVertexMove = null;

        // Clear vertex highlighting
        const vertexPlugin = this.draw._getPlugin('vertex');
        if (vertexPlugin) {
            vertexPlugin.clearActiveMoveState();
            vertexPlugin.clearActiveVertexHighlight();
        }

        const snapPlugin = this.draw._getPlugin('snap');
        if (snapPlugin) {
            snapPlugin.clearIndicator();
        }

        // Clear angle and edge length features
        this.state.angleFeatures = [];
        this.state.edgeLengthFeatures = [];
        this.state.hoverPoint = null;

        // Clear axis guides and overlays
        this._clearAxisGuides();
        this._restoreDragPan();

    }

    getFeaturePreviews(): DrawFeature[] {
        if (this.sharedVertexMove) return this.sharedVertexMove.previews;
        const preview = this.geometryDraft.preview;
        return preview ? [preview] : this.featureDrag.previews;
    }

    getPendingPlacement(): PendingPlacement | null {
        const anchor = this.state.followingVertex?.anchor;
        return anchor ? { anchor, step: 'vertex_destination' } : null;
    }

    validateInteraction(): void {
        const vertex = this.state.followingVertex;
        if (!vertex) return;
        const valid = this.sharedVertexMove?.isCurrent ?? Boolean(this.geometryDraft.preview);
        if (!valid || !this.draw.selection.isSelected(vertex.featureId)) {
            this._discardFollowingVertex();
        }
    }

    cancelInteraction(): void {
        if (this.state.followingVertex) return;
        const canceledDrag = this.featureDrag.cancel();
        const canceledDraft = this.geometryDraft.cancel() || this.sharedVertexMove !== null;
        this.sharedVertexMove = null;
        const canceledVertex = this.state.isDragging;
        if (canceledDraft || canceledVertex) {
            this.state.isDragging = false;
            this.state.draggedVertex = null;
            this.state.dragStartPoint = null;
            this.state.draggedVertexMoved = false;
            this.state.moveMode = false;
            this.state.moveAnchorOffset = null;
            this.state.moveOriginalCoords = null;
            this.touchVertexOffset = null;
            this._restoreDragPan();
            this._clearAxisGuides();
            this.draw._getPlugin('vertex')?.clearActiveMoveState();
            this.draw._getPlugin('vertex')?.clearActiveVertexHighlight();
            this.draw._getPlugin('snap')?.clearIndicator();
        }
        if (canceledDrag || canceledDraft || canceledVertex) this.draw._render();
    }

    private _discardFollowingVertex(): void {
        this.geometryDraft.cancel();
        this.sharedVertexMove = null;
        this._clearFollowingVertex();
        this.draw._getPlugin('vertex')?.clearActiveMoveState();
        this.draw._getPlugin('vertex')?.clearActiveVertexHighlight();
    }

    private _clearFollowingVertex(): void {
        this.state.followingVertex = null;
        this.state.mouseDownPoint = null;
        this._clearAxisGuides();
        this.draw._getPlugin('snap')?.clearIndicator();
    }

    private _editingFeature(id: FeatureId): DrawFeature | null {
        const shared = this.sharedVertexMove;
        if (shared) return shared.previewFor(id) ?? this.draw.get(id);
        const preview = this.geometryDraft.preview;
        return preview?.id === id ? preview : this.draw.get(id);
    }

    private _startSharedVertexMove(ref: FollowingVertex): SharedVertexMove | null {
        if (!this.draw.options.sharedVertexEditing) return null;
        const feature = this.draw.get(ref.featureId);
        const position = feature && vertexPosition(feature.geometry, ref.coordPath);
        return position ? SharedVertexMove.start(this.draw, ref.featureId, position) : null;
    }

    private _commitVertexDraft(): void {
        const shared = this.sharedVertexMove;
        this.sharedVertexMove = null;
        if (shared) shared.commit();
        else this._commitGeometryDraft('change_coordinates');
    }

    private _commitGeometryDraft(action: 'move' | 'change_coordinates', properties?: DrawFeature['properties']): void {
        const feature = this.geometryDraft.commit(properties);
        if (feature) this.draw.events.fire('draw.update', { features: [feature], action });
    }

    onMeasurementOptionsChange(): void {
        this._handleMeasurementSettingsChange();
    }

    onGuideOptionsChange(options: { enabled?: boolean } = {}): void {
        if (!options.enabled) {
            this._clearAxisGuides();
            return;
        }
        if (this.state?.isDragging && this.state.draggedVertex) {
            this._initializeAxisGuides(this.state.draggedVertex);
            return;
        }
        if (this.state?.followingVertex) {
            const { featureId, coordPath } = this.state.followingVertex;
            this._initializeAxisGuidesForCoordPath(featureId, coordPath);
            return;
        }
        const activeMove = this.draw._getPlugin('vertex')?.state?.activeMove;
        if (activeMove?.coordPath) {
            this._initializeAxisGuidesForCoordPath(activeMove.featureId, activeMove.coordPath);
        }
    }

    onClick(e: DrawPointerEvent): void {
        if (this.state.followingVertex) {
            const start = this.state.mouseDownPoint;
            this.state.mouseDownPoint = null;
            if (isUnmodifiedPrimaryInput(e) &&
                (e.pointerType === 'touch' || !start || Math.hypot(e.point.x - start.x, e.point.y - start.y) <= 5)) {
                this._placeFollowingVertex(e);
            }
            return;
        }

        if (e.pointerType === 'touch') {
            const { featureId, isDragging, moveMode } = this.state;
            const feature = featureId === null ? null : this.draw.get(featureId);
            const hit = featureId !== null && feature && !isDragging && !moveMode && !this.featureDrag.active &&
                this.draw.selection.isSelected(featureId) ? this._touchVertexHit(e, featureId, feature.geometry) : null;
            if (hit) this._startFollowingVertex(hit.handle);
            else this.selectAtTap(e.point);
            return;
        }
        if (this.featureDrag.consumeClick()) return;

        if (logger.enabled) {
            logger.debug('DirectSelectMode.onClick at point', e.point);
        }

        // Check for Shift+Click for edge selection
        if (e.originalEvent && e.originalEvent.shiftKey) {
            if (logger.enabled) {
                logger.debug('DirectSelectMode.onClick: Shift+Click detected, checking for edge selection');
            }

            const edgeRef = this._findEdgeAtPoint(e.point, DirectSelectMode.EDGE_HIT_TOLERANCE_PX);
            if (edgeRef) {
                if (logger.enabled) {
                    logger.debug('DirectSelectMode.onClick: Edge found, selecting', edgeRef);
                }
                this.draw.selection.setSelectedEdge(edgeRef);
                this.draw._render();
                return; // Stop further processing
            } else {
                if (logger.enabled) {
                    logger.debug('DirectSelectMode.onClick: No edge found, clearing selection');
                }
                this.draw.selection.clearSelectedEdge();
                this.draw._render();
                // Fall through to normal click handling
            }
        }

        // If user clicks on the hover point, add a new vertex
        if (this.state.hoverPoint) {
            if (logger.enabled) {
                logger.debug('DirectSelectMode.onClick: adding vertex at hover point');
            }
            this._addVertexAtHoverPoint(this.state.hoverPoint, e);
            this.state.hoverPoint = null; // Clear hover point after adding
            return;
        }

        // Handle move mode - click to place polygon
        if (this.state.moveMode) {
            if (logger.enabled) {
                logger.debug('DirectSelectMode.onClick: in move mode, placing polygon');
            }
            this._updateMoveMode(e);
            this._exitMoveMode(false);
            return;
        }

        const features = queryDrawFeatures(this.draw, e.point);
        if (logger.enabled) {
            logger.debug('DirectSelectMode.onClick: feature count', features.length);
        }

        // Check if clicked on a vertex or midpoint
        const vertex = features.find(f =>
            f.properties && (f.properties.meta === 'vertex' || f.properties.meta === 'midpoint')
        );

        if (logger.enabled) {
            logger.debug('DirectSelectMode.onClick: hover vertex meta', vertex ? vertex.properties.meta : 'none');
        }

        if (vertex) {
            if (vertex.properties.meta === 'midpoint') {
                if (logger.enabled) {
                    logger.debug('DirectSelectMode.onClick: adding vertex at midpoint');
                }
                // Add new vertex at midpoint and enter cursor-following mode
                this._addVertexAtMidpoint(vertex, e);
            } else if (vertex.properties.meta === 'vertex') {
                if (logger.enabled) {
                    logger.debug('DirectSelectMode.onClick: entering cursor-following mode for vertex');
                }
                // Enter cursor-following mode for this vertex
                if (isUnmodifiedPrimaryInput(e)) this._startFollowingVertex(vertex);
            }
            return;
        }

        // Check if clicked on a polygon (but not vertex)
        const polygon = features.find(f =>
            f.geometry && f.geometry.type === 'Polygon' &&
            !f.properties?.meta
        );

        if (polygon) {
            // Check for double-tap on polygon to enter move mode
            const now = Date.now();
            const timeSinceLastClick = this.state.lastClickTime ? now - this.state.lastClickTime : Infinity;
            const distanceSinceLastClick = this.state.lastClickPoint ?
                Math.sqrt(
                    Math.pow(e.point.x - this.state.lastClickPoint.x, 2) +
                    Math.pow(e.point.y - this.state.lastClickPoint.y, 2)
                ) : Infinity;

            // Double-tap detected (within 400ms and 20 pixels)
            if (timeSinceLastClick < 400 && distanceSinceLastClick < 20) {
                if (logger.enabled) {
                    logger.debug('DirectSelectMode.onClick: double-tap detected on polygon, entering move mode');
                }
                this._enterMoveMode(e);
                // Reset double-tap tracking
                this.state.lastClickTime = null;
                this.state.lastClickPoint = null;
                return;
            }

            // Update last click tracking
            this.state.lastClickTime = now;
            this.state.lastClickPoint = { x: e.point.x, y: e.point.y };
        }

        if (!polygon) {
            // Clicked outside - but don't deselect (your custom behavior)
            if (logger.enabled) {
                logger.debug('DirectSelectMode.onClick: clicked outside, keeping selection');
            }
            return;
        }
    }

    private selectAtTap(point: ScreenPoint): void {
        this.state.lastClickTime = null;
        this.state.lastClickPoint = null;
        if (this.featureDrag.active || this.state.moveMode || this.state.isDragging) return;

        const [feature] = featureHits(this.draw, point, { buffer: this.draw.options.touchHitBuffer });
        if (!feature) return;
        const { id: featureId, geometry } = feature;
        if (featureId === this.state.featureId) {
            const selected = this.draw.getSelectedIds();
            if (selected.length !== 1 || selected[0] !== featureId) this.draw.select(featureId);
        } else if (geometry.type === 'Polygon' || geometry.type === 'LineString' || geometry.type === 'MultiPolygon') {
            if (this.draw.selection.hasSelectedEdge()) this.draw.selection.clearSelectedEdge();
            this.draw.changeMode('direct_select', { featureId });
        } else {
            this.draw.select(featureId);
            this.draw.changeMode('simple_select');
        }
    }

    onMouseDown(e: DrawPointerEvent): void {
        this.featureDrag.resetClick();
        if (this.state.moveMode || this.featureDrag.active || !isUnmodifiedPrimaryInput(e)) return;

        if (logger.enabled) {
            logger.debug('DirectSelectMode.onMouseDown called at', e.point);
        }

        // If in cursor-following mode, record mousedown for drag detection (to distinguish click from pan)
        if (this.state.followingVertex) {
            if (logger.enabled) {
                logger.debug('DirectSelectMode.onMouseDown: cursor-following active, recording position');
            }
            this.state.mouseDownPoint = e.point;
            return;
        }

        const features = queryDrawFeatures(this.draw, e.point);

        // Check if mousedown on a vertex
        const vertex = features.find(f =>
            f.properties && f.properties.meta === 'vertex'
        );

        if (vertex) {
            this._startVertexDrag(vertex, e);
            return;
        }

        const featureId = this.state.featureId;
        if (featureId !== null && featureHits(this.draw, e.point, { directHits: features }).some(feature => feature.id === featureId)) {
            this.featureDrag.start(featureId, e);
        }
    }

    onTouchStart(e: DrawPointerEvent): (() => boolean) | null {
        const { featureId, isDragging, moveMode, followingVertex } = this.state;
        if (featureId === null || isDragging || moveMode || followingVertex || this.featureDrag.active ||
            !this.draw.selection.isSelected(featureId)) return null;
        const feature = this.draw.get(featureId);
        if (!feature) return null;

        this.state.lastClickTime = null;
        this.state.lastClickPoint = null;
        const { geometry } = feature;
        const hit = this._touchVertexHit(e, featureId, geometry);
        if (hit) {
            this.touchVertexOffset = { x: hit.point.x - e.point.x, y: hit.point.y - e.point.y };
            this._startVertexDrag(hit.handle, e);
            return () => this.state.draggedVertex === hit.handle && this.draw.selection.isSelected(featureId) &&
                this.draw.get(featureId) === feature && feature.geometry === geometry &&
                (this.sharedVertexMove?.isCurrent ?? true);
        }

        const hits = featureHits(this.draw, e.point, { buffer: this.draw.options.touchHitBuffer });
        return hits.some(({ id }) => id === featureId) && this.featureDrag.start(featureId, e)
            ? () => this.featureDrag.hasValidTargets : null;
    }

    private _touchVertexHit(e: DrawPointerEvent, featureId: FeatureId, geometry: DrawFeature['geometry']) {
        return nearestTouchHandle(this.draw, e, handle => {
            if (handle.properties?.meta !== 'vertex') return null;
            const ref = vertexReference(handle);
            const coordinates = ref?.featureId === featureId ? vertexPosition(geometry, ref.coordPath) : undefined;
            return coordinates ? { handle, coordinates } : null;
        });
    }

    private _startVertexDrag(vertex: EditMapFeature, e: DrawPointerEvent): void {
        debugLog('DirectSelectMode: starting vertex drag');
        if (this.map.dragPan.isEnabled()) {
            this.map.dragPan.disable();
            this.dragPanDisabled = true;
        }

        this.state.isDragging = true;
        this.state.draggedVertex = vertex;
        this.state.dragStartPoint = e.point;
        this.state.hoverPoint = null;
        this.state.draggedVertexMoved = false;

        const vertexRef = vertexReference(vertex);
        this.sharedVertexMove = vertexRef && this._startSharedVertexMove(vertexRef);
        if (this.draw.axisGuidesEnabled) this._initializeAxisGuides(vertex);

        if (vertexRef) this.draw._getPlugin('vertex')?.setActiveMoveState({ method: 'drag', ...vertexRef });

        e.preventDefault();
        e.originalEvent?.stopPropagation();
    }

    onMouseMove(e: DrawPointerEvent): void {
        if (this.featureDrag.active) {
            const wasMoving = this.featureDrag.moving;
            if (this.featureDrag.move(e)) {
                if (!wasMoving) {
                    this.state.hoverPoint = null;
                    const vertexPlugin = this.draw._getPlugin('vertex');
                    vertexPlugin?.clearActiveMoveState();
                    vertexPlugin?.clearActiveVertexHighlight();
                    if (this.draw.selection.getSelectedEdge()?.featureId === this.state.featureId) {
                        this.draw.selection.clearSelectedEdge();
                    }
                }
                this.draw._render();
            }
            return;
        }

        if (logger.enabled) {
            logger.debug('DirectSelectMode.onMouseMove state', {
                isDragging: this.state.isDragging,
                cursorFollowing: this.state.followingVertex !== null,
                moveMode: this.state.moveMode
            });
        }

        // Handle move mode - polygon follows cursor
        if (this.state.moveMode) {
            this._updateMoveMode(e);
            return;
        }

        // Handle cursor-following mode
        if (this.state.followingVertex) {
            if (logger.enabled) {
                logger.debug('DirectSelectMode.onMouseMove: updating cursor-following vertex');
            }
            this._updateFollowingVertex(e);
            return;
        }

        // Handle drag mode
        if (this.state.isDragging && this.state.draggedVertex) {
            if (logger.enabled) {
                logger.debug('DirectSelectMode.onMouseMove: dragging vertex', e.point);
            }
            // Drag vertex
            this._dragVertex(e);
            return;
        }

        // If not dragging, show hover point or snap preview
        this._updateHoverPoint(e);

        // Show snap preview for hovering if not showing hover point
        const __snapMode = (this.draw && typeof this.draw.snapMode === 'string') ? this.draw.snapMode : (this.draw && this.draw.snapEnabled === false ? 'disabled' : 'normal');
        if (!this.state.hoverPoint && __snapMode !== 'disabled') {
            this._updateSnapPreview(e.point);
        }
    }

    onMouseUp(e: DrawPointerEvent): void {
        if (this.featureDrag.finish(e)) {
            this.draw._render();
            return;
        }

        if (logger.enabled) {
            logger.debug('DirectSelectMode.onMouseUp state', {
                isDragging: this.state.isDragging,
                hasDraggedVertex: !!this.state.draggedVertex
            });
        }

        const sharedDrag = this.state.isDragging && this.sharedVertexMove !== null;
        if (this.state.isDragging && this.state.draggedVertex) {
            if (logger.enabled) {
                logger.debug('DirectSelectMode.onMouseUp: completing drag');
            }
            this._dragVertex(e);
            this._completeDrag();
            if (e.pointerType === 'touch' || sharedDrag) this.draw._getPlugin('snap')?.clearIndicator();
        }

        this._restoreDragPan();

        this.state.isDragging = false;
        this.state.draggedVertex = null;
        this.state.dragStartPoint = null;
        this.touchVertexOffset = null;
        if (sharedDrag) this.draw._render();
    }

    private _restoreDragPan(): void {
        if (!this.dragPanDisabled) return;
        this.map.dragPan.enable();
        this.dragPanDisabled = false;
    }

    onContextMenu(e: DrawPointerEvent): void {
        e.preventDefault();
        if (this.sharedVertexMove) {
            this.cancel();
            return;
        }
        if (this.featureDrag.active) {
            this.cancelInteraction();
            return;
        }

        // If in move mode, cancel and restore original position
        if (this.state.moveMode) {
            if (logger.enabled) {
                logger.debug('DirectSelectMode.onContextMenu: canceling move mode');
            }
            this._exitMoveMode(true); // true = cancel, restore original position
            return;
        }

        // Clear axis guides before switching modes
        this._clearAxisGuides();

        // Right-click exits to simple_select
        if (this.state.featureId !== null) {
            this.draw.changeMode('simple_select', { featureIds: [this.state.featureId] });
        } else {
            this.draw.changeMode('simple_select');
        }
    }

    canCancel(): boolean {
        return true;
    }

    cancel(): boolean {
        if (this.featureDrag.active || (this.sharedVertexMove && this.state.isDragging)) {
            this.cancelInteraction();
        } else if (this.state.followingVertex) {
            this._discardFollowingVertex();
            this.draw._render();
        } else if (this.state.moveMode) {
            this._exitMoveMode(true);
        } else {
            this._clearAxisGuides();
            this.draw.changeMode('simple_select');
        }
        return true;
    }

    private hasPointerEdit(): boolean {
        const { isDragging, followingVertex, moveMode } = this.state;
        return isDragging || followingVertex !== null || moveMode || this.sharedVertexMove !== null ||
            this.featureDrag.active || this.moveModeSetupTimer !== null;
    }

    cycleKeyboardHandle(direction: 1 | -1): string | null {
        const { featureId } = this.state;
        if (featureId === null || this.hasPointerEdit() || !this.draw.selection.isSelected(featureId) ||
            this.draw.getSelectedIds().length !== 1) return null;
        const feature = this.draw.get(featureId);
        const plugin = this.draw._getPlugin('vertex');
        if (!feature || !plugin) return null;
        const vertices = this._generateVertexFeatures(feature);
        if (vertices.length === 0) return null;
        const active = plugin.state.activeMove;
        const currentPath = active?.featureId === featureId ? active.coordPath : this.state.coordPath;
        const current = vertices.findIndex(vertex => vertex.properties.coord_path === currentPath);
        const index = current < 0 ? (direction === 1 ? 0 : vertices.length - 1)
            : (current + direction + vertices.length) % vertices.length;
        const ref = vertexReference(vertices[index]);
        if (!ref) return null;
        this.state.hoverPoint = null;
        plugin.setActiveMoveState({ ...ref, method: 'keyboard' });
        this.draw._getPlugin('snap')?.clearIndicator();
        this.draw._render();
        return `Vertex ${index + 1} of ${vertices.length} selected.`;
    }

    onNudge(offset: ScreenPoint): boolean {
        if (this.hasPointerEdit()) return false;
        const ids = this.draw.getSelectedIds();
        const { featureId, coordPath } = this.state;
        const plugin = this.draw._getPlugin('vertex');
        const active = plugin?.state.activeMove;
        const path = active?.featureId === featureId ? active.coordPath : coordPath;
        if (!path || !plugin || featureId === null || ids.length !== 1 || ids[0] !== featureId) {
            return this.featureDrag.nudge(ids, offset);
        }
        const feature = this.draw.get(featureId);
        const position = feature && vertexPosition(feature.geometry, path);
        if (!position) return false;
        const shared = this.draw.options.sharedVertexEditing ? SharedVertexMove.start(this.draw, featureId, position) : null;
        const destination = nudgePosition(this.map, shared?.anchor ?? position, offset);
        if (destination) {
            const { lng, lat } = destination.lngLat;
            if (shared) {
                if (shared.move([lng, lat])) {
                    this.sharedVertexMove = shared;
                    this.draw._render();
                    if (this.sharedVertexMove === shared) this._commitVertexDraft();
                    this.draw._render();
                }
                return true;
            }
            const preview = this.geometryDraft.start(featureId);
            if (!preview) return true;
            if (plugin.updateVertexPosition(featureId, path, lng, lat, { preview, snap: false })) {
                this._commitGeometryDraft('change_coordinates');
            } else {
                this.geometryDraft.cancel();
            }
            this.draw._render();
        }
        return true;
    }

    onKeyDown(e: KeyboardEvent): void {
        if (this.featureDrag.active) return;

        // Delete key removes selected vertex or feature
        if (e.key === 'Delete' || e.key === 'Backspace') {
            e.preventDefault();

            const vertexPlugin = this.draw._getPlugin('vertex');

            // Check if we're in cursor-following mode (vertex is being moved)
            if (this.state.followingVertex) {
                debugLog('DirectSelectMode.onKeyDown: Delete pressed while following vertex');
                const { featureId, coordPath } = this.state.followingVertex;

                // Exit cursor-following mode first
                this._clearFollowingVertex();
                this.sharedVertexMove = null;

                // Now delete the vertex
                if (vertexPlugin) {
                    const preview = this.geometryDraft.preview ?? undefined;
                    const success = vertexPlugin.deleteVertex(featureId, coordPath, preview);
                    if (preview) {
                        if (success) this._commitGeometryDraft('change_coordinates');
                        else this.geometryDraft.cancel();
                        vertexPlugin.clearActiveMoveState();
                        this.draw._render();
                    }

                    if (!success) {
                        debugLog('DirectSelectMode: Cannot delete vertex - would leave too few vertices (minimum 3 required)');
                    } else {
                        debugLog('DirectSelectMode: Deleted vertex while in cursor-following mode');
                        // Update angle features after deleting vertex
                        this._updateAngleFeatures(featureId);
                    }
                }
                return;
            }

            // Normal deletion when vertex is selected but not following cursor
            if (vertexPlugin && vertexPlugin.state.activeMove) {
                // Delete vertex
                const { featureId, coordPath } = vertexPlugin.state.activeMove;
                const success = vertexPlugin.deleteVertex(featureId, coordPath);

                if (!success) {
                    // Vertex deletion failed (probably would leave too few vertices)
                    // Just ignore the delete request - don't delete the whole feature
                    debugLog('DirectSelectMode: Cannot delete vertex - would leave too few vertices (minimum 3 required)');
                } else {
                    // Update angle features after deleting vertex
                    this._updateAngleFeatures(featureId);
                }
            }
            // If no vertex is selected, do nothing (don't delete the whole feature)
        }
    }

    toDisplayFeatures(): DrawFeature[] {
        if (this.featureDrag.moving) return [];

        debugLog('DirectSelectMode.toDisplayFeatures called');
        debugLog('  state.featureId:', this.state.featureId);

        if (this.state.featureId === null || this.state.featureId === undefined) {
            debugLog('  No featureId, returning empty array');
            return [];
        }

        const feature = this._editingFeature(this.state.featureId);
        debugLog('  Got feature:', feature ? feature.id : 'null');

        if (!feature) {
            debugLog('  Feature not found, returning empty array');
            return [];
        }

        debugLog('  Feature geometry type:', feature.geometry.type);
        if (feature.geometry.type === 'Polygon') {
            debugLog('  Feature coordinates:', feature.geometry.coordinates);
        }

        // Generate angle and edge length features for the selected polygon with caching
        this.state.angleFeatures = this._getCachedAngleFeatures(feature);
        this.state.edgeLengthFeatures = this._getCachedEdgeLengthFeatures(feature);

        // Return the base feature (will already be in store with active=true)
        // PLUS the vertex, midpoint, angle, and edge length features for rendering
        const vertices = this._generateVertexFeatures(feature);
        const active = this.draw._getPlugin('vertex')?.state.activeMove;
        if (active?.method === 'keyboard' && active.featureId === feature.id && this.draw.selection.isSelected(active.featureId)) {
            const chosen = vertices.find(vertex => vertex.properties.coord_path === active.coordPath);
            if (chosen) chosen.properties.keyboardSelected = true;
        }
        const midpoints = this._generateMidpointFeatures(feature);
        const hoverPoint = this.state.hoverPoint ? [this.state.hoverPoint] : [];

        debugLog('  Generated vertices:', vertices.length);
        debugLog('  Generated midpoints:', midpoints.length);
        debugLog('  Generated angles:', this.state.angleFeatures.length);
        debugLog('  Generated edge lengths:', this.state.edgeLengthFeatures.length);

        if (this.state.angleFeatures.length > 0) {
            debugLog('  Angle features details:');
            this.state.angleFeatures.forEach((angle, i) => {
                debugLog(`    Angle ${i}:`, angle.properties);
            });
        }

        if (this.state.edgeLengthFeatures.length > 0) {
            debugLog('  Edge length features details:');
            this.state.edgeLengthFeatures.forEach((edge, i) => {
                debugLog(`    Edge ${i}:`, edge.properties);
            });
        }

        // Important: Return vertices, midpoints, angles, and edge lengths, but NOT the base feature
        // (it's already in the main feature collection with active='true')
        const angleFeatures = this.measurements.isAngleDisplayEnabled() ? this.state.angleFeatures : [];
        const edgeFeatures = this.measurements.isEdgeLengthDisplayEnabled() ? this.state.edgeLengthFeatures : [];

        return [...vertices, ...midpoints, ...angleFeatures, ...edgeFeatures, ...hoverPoint];
    }

    /**
     * Drag vertex to new position
     * @param {Object} e - Map event
     * @private
     */
    private _dragVertex(e: DrawPointerEvent): void {
        const { draggedVertex: vertex, dragStartPoint: start, draggedVertexMoved: moved } = this.state;
        if (!vertex || !start || (!moved && Math.hypot(e.point.x - start.x, e.point.y - start.y) < 3)) return;

        const ref = vertexReference(vertex);
        if (!ref || !this.draw._getPlugin('vertex')) return;
        if (!this.sharedVertexMove && !this.geometryDraft.start(ref.featureId)) return;

        this.state.draggedVertexMoved = true;

        const offset = e.pointerType === 'touch' ? this.touchVertexOffset : null;
        if (offset) {
            const point = { x: e.point.x + offset.x, y: e.point.y + offset.y };
            e = { ...e, point, lngLat: this.map.unproject([point.x, point.y]) };
        }

        this._updateVertexDraft(ref, e);
    }

    private _updateVertexDraft({ featureId, coordPath }: FollowingVertex, e: DrawPointerEvent): void {
        const plugin = this.draw._getPlugin('vertex');
        const shared = this.sharedVertexMove;
        const preview = this.geometryDraft.preview;
        if (!plugin || (!shared && !preview)) return;

        // Handle axis guides and snapping
        let finalLngLat = e.lngLat;
        let finalScreenPoint = e.point;
        if (this.state._axisGuides) {
            const snapResult = this._applyAxisGuideSnapping(e);
            finalLngLat = snapResult.lngLat;
            finalScreenPoint = snapResult.screenPoint;
        }

        if (shared) {
            const { position, snapTarget } = plugin.resolveVertexPosition(finalLngLat, {
                screenPoint: finalScreenPoint,
                anchorLng: shared.anchor[0],
                excludeFeatureIds: shared.ids,
            });
            const valid = shared.move(position);
            if (valid && (snapTarget?.lngLat || snapTarget === null)) {
                this.draw._getPlugin('snap')?.setTargetIndicator(snapTarget);
            }
            this.draw._render();
            return;
        }

        if (!preview) return;
        plugin.updateVertexPosition(
            featureId,
            coordPath,
            finalLngLat.lng,
            finalLngLat.lat,
            { screenPoint: finalScreenPoint, preview, anchorLng: this.state.followingVertex?.anchor.lng }
        );

        // Update angle and edge length features after vertex movement
        this._updateAngleFeatures(featureId);
        this._updateEdgeLengthFeatures(featureId);
    }

    private _handleMeasurementSettingsChange(): void {
        this.state._angleFeatureCache = null;
        this.state._lastFeatureHash = null;
        this.state._edgeLengthFeatureCache = null;
        this.state._lastEdgeLengthFeatureHash = null;

        if (!this.measurements.isAngleDisplayEnabled()) {
            this.state.angleFeatures = [];
        }

        if (!this.measurements.isEdgeLengthDisplayEnabled()) {
            this.state.edgeLengthFeatures = [];
        }

        if (this.state.featureId !== null) {
            if (this.measurements.isAngleDisplayEnabled()) {
                this._updateAngleFeatures(this.state.featureId);
            }

            if (this.measurements.isEdgeLengthDisplayEnabled()) {
                this._updateEdgeLengthFeatures(this.state.featureId);
            }
        }

        this.draw._render();
    }

    /**
     * Complete vertex drag
     * @private
     */
    private _completeDrag(): void {
        const clearGuides = this.state.draggedVertexMoved || this.sharedVertexMove !== null;
        this._commitVertexDraft();
        if (clearGuides) this._clearAxisGuides();
        this.state.draggedVertexMoved = false;
    }

    /**
     * Start cursor-following mode for a vertex
     * @param {Object} vertex - Vertex feature
     * @private
     */
    private _startFollowingVertex(vertex: EditMapFeature): void {
        const vertexRef = vertexReference(vertex);
        if (!vertexRef || !this.draw.selection.isSelected(vertexRef.featureId)) return;
        const source = this.draw.get(vertexRef.featureId);
        const coordinates = source && vertexPosition(source.geometry, vertexRef.coordPath);
        if (!coordinates) return;
        this.sharedVertexMove = this.draw.options.sharedVertexEditing
            ? SharedVertexMove.start(this.draw, vertexRef.featureId, coordinates) : null;
        if (!this.sharedVertexMove && !this.geometryDraft.start(vertexRef.featureId)) return;
        this._followVertex(vertexRef, coordinates);
        this.draw._render();
    }

    private _followVertex(vertexRef: FollowingVertex, [lng, lat]: Position): void {
        this.state.followingVertex = { ...vertexRef, anchor: { lng, lat } };
        this.state.hoverPoint = null;
        this.state.lastClickTime = null;
        this.state.lastClickPoint = null;
        this.draw._getPlugin('vertex')?.setActiveMoveState({ ...vertexRef, method: 'click' });
        if (this.draw.axisGuidesEnabled) this._initializeAxisGuidesForCoordPath(vertexRef.featureId, vertexRef.coordPath);
    }

    /**
     * Update vertex position while following cursor
     * @param {Object} e - Map event
     * @private
     */
    private _updateFollowingVertex(e: DrawPointerEvent): void {
        const vertex = this.state.followingVertex;
        if (vertex) this._updateVertexDraft(vertex, e);
    }

    /**
     * Place the following vertex at current cursor position
     * @param {Object} e - Map event
     * @private
     */
    private _placeFollowingVertex(e: DrawPointerEvent): void {
        debugLog('DirectSelectMode._placeFollowingVertex called');

        // Final update to place at click position
        this._updateFollowingVertex(e);

        const placedVertex = this.state.followingVertex;
        if (!placedVertex) return;
        this._clearFollowingVertex();
        const { featureId, coordPath } = placedVertex;
        this.draw._getPlugin('vertex')?.setActiveMoveState({ featureId, coordPath, method: 'click' });

        this._commitVertexDraft();
        this.draw._render();

        debugLog('DirectSelectMode._placeFollowingVertex: Vertex placed, keeping vertex selected for potential deletion');
    }

    /**
     * Add vertex at midpoint
     * @param {Object} midpoint - Midpoint feature
     * @param {Object} e - Map event
     * @private
     */
    private _addVertexAtMidpoint(midpoint: EditMapFeature, e: DrawPointerEvent): void {
        const ref = vertexReference(midpoint);
        if (ref) this._insertFollowingVertex(ref, [e.lngLat.lng, e.lngLat.lat]);
    }

    private _addVertexAtHoverPoint(hoverPoint: EditPointFeature, _e: DrawPointerEvent): void {
        const ref = vertexReference(hoverPoint);
        if (ref) this._insertFollowingVertex(ref, hoverPoint.geometry.coordinates, hoverPoint.properties.t);
    }

    private _insertFollowingVertex({ featureId, coordPath }: FollowingVertex, [lng, lat]: Position, t?: number): void {
        const vertexPlugin = this.draw._getPlugin('vertex');
        const parsed = parseCoordPath(coordPath);
        if (!vertexPlugin || !parsed) return;
        const preview = this.geometryDraft.start(featureId);
        if (!preview) return;
        if (!vertexPlugin.insertVertex(featureId, coordPath, lng, lat, t, preview)) {
            this.geometryDraft.cancel();
            return;
        }

        const newPath = parsed.poly === undefined
            ? `${parsed.ring}.${parsed.index + 1}`
            : `${parsed.poly}.${parsed.ring}.${parsed.index + 1}`;
        const coordinates = vertexPosition(preview.geometry, newPath);
        if (!coordinates) {
            this.geometryDraft.cancel();
            return;
        }
        this._followVertex({ featureId, coordPath: newPath }, coordinates);
        this._updateAngleFeatures(featureId);
        this._updateEdgeLengthFeatures(featureId);
        this.draw._render();
    }

    /**
     * Update hover point preview on the edge of the polygon
     * @param {Object} e - Map event
     * @private
     */
    private _updateHoverPoint(e: DrawPointerEvent): void {
        // Do not show hover point if cursor is near an existing vertex or midpoint
        const featuresAtPoint = queryDrawFeatures(this.draw, e.point, 5);
        const interactivePoint = featuresAtPoint.find(f =>
            f.properties && (f.properties.meta === 'vertex' || f.properties.meta === 'midpoint')
        );

        if (interactivePoint) {
            if (this.state.hoverPoint) {
                this.state.hoverPoint = null;
                this.draw._render();
            }
            return;
        }

        if (this.state.featureId === null) return;

        const feature = this.draw.get(this.state.featureId);
        const geometry = feature?.geometry;
        const projection = {
            project: (position: Position) => this.map.project([position[0], position[1]]),
            unproject: (point: ScreenPoint) => this.map.unproject([point.x, point.y])
        };

        // MultiPolygon: parallel branch building a 3-part "<poly>.<ring>.<start>" hover
        // path so add-at-edge works on any part. Returns before the Polygon/LineString
        // build/loop below so that code stays byte-identical.
        if (geometry?.type === 'MultiPolygon') {
            let mpClosest: (ClosestEdgePoint & { polyIndex: number }) | null = null;
            const mpHoverThreshold = 15; // pixels
            geometry.coordinates.forEach((polygon, polyIndex) => {
                polygon.forEach((ring, ringIndex) => {
                    for (let i = 0; i < ring.length - 1; i++) {
                        const result = closestPointOnSegment([e.lngLat.lng, e.lngLat.lat], ring[i], ring[i + 1], projection);
                        if (result.distance < (mpClosest?.distance ?? Infinity)) {
                            mpClosest = { ...result, polyIndex, ringIndex, startIndex: i };
                        }
                    }
                });
            });

            const closestPoint = mpClosest as (ClosestEdgePoint & { polyIndex: number }) | null;
            if (closestPoint && closestPoint.distance < mpHoverThreshold) {
                this.state.hoverPoint = {
                    type: 'Feature',
                    properties: {
                        meta: 'hover-point',
                        parent: feature?.id,
                        featureId: feature?.id,
                        coord_path: `${closestPoint.polyIndex}.${closestPoint.ringIndex}.${closestPoint.startIndex}`,
                        t: closestPoint.t
                    },
                    geometry: {
                        type: 'Point',
                        coordinates: closestPoint.point
                    }
                };
            } else {
                this.state.hoverPoint = null;
            }

            this.draw._render();
            return;
        }

        if (!feature || (geometry?.type !== 'Polygon' && geometry?.type !== 'LineString')) {
            if (this.state.hoverPoint) {
                this.state.hoverPoint = null;
                this.draw._render();
            }
            return;
        }
        const isLine = geometry.type === 'LineString';

        const coords: Position[][] = isLine ? [geometry.coordinates] : geometry.coordinates;
        let closest: ClosestEdgePoint | null = null;
        const hoverThreshold = 15; // pixels

        coords.forEach((ring, ringIndex) => {
            for (let i = 0; i < ring.length - 1; i++) {
                const start = ring[i];
                const end = ring[i + 1];
                const result = closestPointOnSegment([e.lngLat.lng, e.lngLat.lat], start, end, projection);

                if (result.distance < (closest?.distance ?? Infinity)) {
                    closest = {
                        ...result,
                        ringIndex,
                        startIndex: i
                    };
                }
            }
        });

        const closestPoint = closest as ClosestEdgePoint | null;
        if (closestPoint && closestPoint.distance < hoverThreshold) {
            this.state.hoverPoint = {
                type: 'Feature',
                properties: {
                    meta: 'hover-point',
                    parent: feature.id,
                    featureId: feature.id,
                    coord_path: `${closestPoint.ringIndex}.${closestPoint.startIndex}`,
                    t: closestPoint.t
                },
                geometry: {
                    type: 'Point',
                    coordinates: closestPoint.point
                }
            };
        } else {
            this.state.hoverPoint = null;
        }

        this.draw._render();
    }

    /**
     * Update snap preview
     * @param {Object} point - Screen point
     * @private
     */
    private _updateSnapPreview(point: ScreenPoint): void {
        const snapPlugin = this.draw._getPlugin('snap');
        if (!snapPlugin) return;

        const excludeIds = new Set<FeatureId>();
        if (this.state.featureId !== null) {
            excludeIds.add(this.state.featureId);
        }
        if (this.state.followingVertex) {
            excludeIds.add(this.state.followingVertex.featureId);
        }

        const __snapMode = (this.draw && typeof this.draw.snapMode === 'string') ? this.draw.snapMode : (this.draw && this.draw.snapEnabled === false ? 'disabled' : 'normal');
        const options = {
            ...(excludeIds.size ? { excludeFeatureIds: Array.from(excludeIds) } : {}),
            snapMode: __snapMode
        };

        const target = snapPlugin.findSnapTarget(point, this.draw.snapDistance || 12, options);

        snapPlugin.setTargetIndicator(target);
    }

    /**
     * Generate vertex features for rendering
     * @param {Object} feature - Parent feature
     * @returns {Array}
     * @private
     */
    private _generateVertexFeatures(feature: DrawFeature): EditPointFeature[] {
        const geomType = feature.geometry.type;

        // MultiPolygon: parallel branch emitting 3-part "<poly>.<ring>.<vertex>" paths.
        // Returns before the existing Polygon/LineString block so that code stays untouched.
        if (geomType === 'MultiPolygon') {
            const mpVertices: EditPointFeature[] = [];
            feature.geometry.coordinates.forEach((polygon, polyIndex) => {
                polygon.forEach((ring, ringIndex) => {
                    ring.forEach((coord, vertexIndex) => {
                        // Rings repeat the first vertex at the end — skip that duplicate.
                        if (vertexIndex === ring.length - 1) return;
                        mpVertices.push({
                            type: 'Feature',
                            properties: {
                                meta: 'vertex',
                                parent: feature.id,
                                featureId: feature.id,
                                coord_path: `${polyIndex}.${ringIndex}.${vertexIndex}`,
                                active: 'false'
                            },
                            geometry: {
                                type: 'Point',
                                coordinates: coord
                            }
                        });
                    });
                });
            });
            return mpVertices;
        }

        if (geomType !== 'Polygon' && geomType !== 'LineString') return [];
        const geometry = feature.geometry;
        const isLine = geometry.type === 'LineString';

        const vertices: EditPointFeature[] = [];
        // A LineString's coordinates are flat; treat them as one synthetic ring so the
        // coord_path stays "<ring>.<index>" ("0.i") and downstream parsing is unchanged.
        const coords: Position[][] = isLine ? [geometry.coordinates] : geometry.coordinates;

        coords.forEach((ring, ringIndex) => {
            ring.forEach((coord, vertexIndex) => {
                // Polygon rings repeat the first vertex at the end — skip that duplicate.
                if (!isLine && vertexIndex === ring.length - 1) return;

                vertices.push({
                    type: 'Feature',
                    properties: {
                        meta: 'vertex',
                        parent: feature.id,
                        featureId: feature.id,
                        coord_path: `${ringIndex}.${vertexIndex}`,
                        active: 'false'
                    },
                    geometry: {
                        type: 'Point',
                        coordinates: coord
                    }
                });
            });
        });

        return vertices;
    }

    /**
     * Generate midpoint features for rendering
     * @param {Object} feature - Parent feature
     * @returns {Array}
     * @private
     */
    private _generateMidpointFeatures(feature: DrawFeature): EditPointFeature[] {
        const geomType = feature.geometry.type;

        // MultiPolygon: parallel branch emitting 3-part "<poly>.<ring>.<i>" paths.
        // Returns before the existing Polygon/LineString block so that code stays untouched.
        if (geomType === 'MultiPolygon') {
            const mpMidpoints: EditPointFeature[] = [];
            feature.geometry.coordinates.forEach((polygon, polyIndex) => {
                polygon.forEach((ring, ringIndex) => {
                    for (let i = 0; i < ring.length - 1; i++) {
                        const a = ring[i];
                        const b = ring[i + 1];
                        const midpoint: Position = [
                            (a[0] + b[0]) / 2,
                            (a[1] + b[1]) / 2
                        ];
                        mpMidpoints.push({
                            type: 'Feature',
                            properties: {
                                meta: 'midpoint',
                                parent: feature.id,
                                featureId: feature.id,
                                coord_path: `${polyIndex}.${ringIndex}.${i}`,
                                active: 'false'
                            },
                            geometry: {
                                type: 'Point',
                                coordinates: midpoint
                            }
                        });
                    }
                });
            });
            return mpMidpoints;
        }

        if (geomType !== 'Polygon' && geomType !== 'LineString') return [];
        const geometry = feature.geometry;
        const isLine = geometry.type === 'LineString';

        const midpoints: EditPointFeature[] = [];
        const coords: Position[][] = isLine ? [geometry.coordinates] : geometry.coordinates;

        coords.forEach((ring, ringIndex) => {
            for (let i = 0; i < ring.length - 1; i++) {
                const a = ring[i];
                const b = ring[i + 1];
                const midpoint: Position = [
                    (a[0] + b[0]) / 2,
                    (a[1] + b[1]) / 2
                ];

                midpoints.push({
                    type: 'Feature',
                    properties: {
                        meta: 'midpoint',
                        parent: feature.id,
                        featureId: feature.id,
                        coord_path: `${ringIndex}.${i}`,
                        active: 'false'
                    },
                    geometry: {
                        type: 'Point',
                        coordinates: midpoint
                    }
                });
            }
        });

        return midpoints;
    }

    /**
     * Enter move mode for the selected polygon
     * @param {Object} e - Map event with point and lngLat
     * @private
     */
    private _enterMoveMode(e: DrawPointerEvent): void {
        const { featureId } = this.state;
        if (featureId === null) return;
        const feature = this.draw.get(featureId);
        if (!feature || feature.geometry.type !== 'Polygon') return;
        const preview = this.geometryDraft.start(featureId);
        if (!preview) return;

        if (!this.measurements.isAngleDisplayEnabled()) {
            this.state.angleFeatures = [];
            this.state._angleFeatureCache = [];
            this.state._lastFeatureHash = null;
        }
        this.state.moveOriginalCoords = feature.geometry.coordinates;
        this.state.hoverPoint = null;
        this.state.moveAnchorOffset = { ...e.lngLat };
        this.state.moveMode = true;
        preview.properties = { ...feature.properties, moveMode: true };
        this.draw._getPlugin('vertex')?.clearActiveMoveState();
        this.draw._getPlugin('vertex')?.clearActiveVertexHighlight();
        this.draw._render();
    }

    private _updateMoveMode(e: DrawPointerEvent): void {
        const { featureId, moveAnchorOffset: anchor, moveOriginalCoords: rings } = this.state;
        const preview = this.geometryDraft.preview;
        if (featureId === null || !anchor || !rings || !preview || preview.geometry.type !== 'Polygon') return;

        const dx = e.lngLat.lng - anchor.lng;
        const dy = e.lngLat.lat - anchor.lat;
        const original = this.draw.get(featureId);
        if (!original) return;
        const moved = translateFeature(original, { lng: dx, lat: dy });
        // Never commit a previous valid preview when the destination is out of range.
        preview.geometry = moved?.geometry ?? original.geometry;
        preview.properties = { ...original.properties, ...moved?.properties, moveMode: true };
        this._updateAngleFeatures(featureId);
        this._updateEdgeLengthFeatures(featureId);
        this.draw._render();
    }

    private _exitMoveMode(cancel: boolean): void {
        const { featureId } = this.state;
        if (!this.state.moveMode || featureId === null) return;

        this.state.moveMode = false;
        this.state.moveAnchorOffset = null;
        this.state.moveOriginalCoords = null;
        if (cancel) this.geometryDraft.cancel();
        else {
            const { shapeType, circleRadiusMeters } = this.geometryDraft.preview?.properties ?? {};
            this._commitGeometryDraft('move', shapeType === 'circle' && typeof circleRadiusMeters === 'number'
                ? { circleRadiusMeters } : undefined);
        }

        this._updateAngleFeatures(featureId);
        this._updateEdgeLengthFeatures(featureId);
        this.draw._getPlugin('vertex')?.updateFromSelection();
        this.draw._render();
    }

    /**
     * Generate angle display features for a polygon
     * @param {Object} feature - Polygon feature
     * @returns {Array} - Array of angle features
     * @private
     */
    private _generateAngleFeatures(feature: DrawFeature): MeasurementFeature[] {
        debugLog('DirectSelectMode._generateAngleFeatures called');
        debugLog('  Feature type:', feature ? feature.geometry.type : 'null');

        if (!this.measurements.isAngleDisplayEnabled()) {
            debugLog('  Angle display disabled, returning empty array');
            return [];
        }

        // MultiPolygon: parallel branch emitting 3-part "<poly>.<ring>.<vertex>" coord paths.
        // Mirrors the Polygon per-ring angle logic below, wrapped in an outer per-part loop
        // (calculatePolygonAngles is ring-level and unchanged). Returns before the Polygon
        // block so that code stays byte-identical.
        if (feature && feature.geometry.type === 'MultiPolygon') {
            const mpAngleFeatures: MeasurementFeature[] = [];
            feature.geometry.coordinates.forEach((polygon, polyIndex) => {
                polygon.forEach((ring, ringIndex) => {
                    // Skip if ring has fewer than 3 vertices (can't form angles)
                    if (!ring || ring.length < 3) return;

                    const pointCount = ring.length;
                    const isClosed = ring[0][0] === ring[pointCount - 1][0] &&
                        ring[0][1] === ring[pointCount - 1][1];
                    const effectiveRing = isClosed ? ring.slice(0, -1) : ring;

                    if (effectiveRing.length < 3) return;

                    let screenRing: Position[] | null = null;
                    if (this.map && typeof this.map.project === 'function') {
                        screenRing = effectiveRing.map(coord => {
                            const projected = this.map.project({ lng: coord[0], lat: coord[1] });
                            return [projected.x, projected.y];
                        });
                    }

                    const angleOptions = screenRing ? { projectedRing: screenRing } : undefined;
                    const angles = calculatePolygonAngles(effectiveRing, angleOptions);

                    angles.forEach(angleInfo => {
                        if (!angleInfo.valid) return;

                        const effectiveLength = effectiveRing.length;
                        const prevIndex = (angleInfo.index - 1 + effectiveLength) % effectiveLength;
                        const nextIndex = (angleInfo.index + 1) % effectiveLength;
                        const prevPoint = effectiveRing[prevIndex];
                        const currentPoint = effectiveRing[angleInfo.index];
                        const nextPoint = effectiveRing[nextIndex];

                        let displayPosition: Position;

                        if (screenRing && this.map && typeof this.map.unproject === 'function') {
                            const prevScreen = screenRing[prevIndex];
                            const currentScreen = screenRing[angleInfo.index];
                            const nextScreen = screenRing[nextIndex];

                            const displayScreen = calculateAngleDisplayPosition(
                                prevScreen,
                                currentScreen,
                                nextScreen,
                                {
                                    distanceMultiplier: 0.18,
                                    minDistanceMultiplier: 0.1,
                                    maxDistanceMultiplier: 0.26,
                                    minProximity: 1e-8
                                }
                            );

                            const displayLngLat = this.map.unproject([displayScreen[0], displayScreen[1]]);
                            displayPosition = [displayLngLat.lng, displayLngLat.lat];
                        } else {
                            displayPosition = calculateAngleDisplayPosition(
                                prevPoint,
                                currentPoint,
                                nextPoint,
                                {
                                    distanceMultiplier: 0.18,
                                    minDistanceMultiplier: 0.1,
                                    maxDistanceMultiplier: 0.26,
                                    minProximity: 1e-8
                                }
                            );
                        }

                        mpAngleFeatures.push({
                            type: 'Feature',
                            properties: {
                                meta: 'angle',
                                parent: feature.id,
                                featureId: feature.id,
                                polyIndex: polyIndex,
                                ringIndex: ringIndex,
                                vertexIndex: angleInfo.index,
                                coord_path: `${polyIndex}.${ringIndex}.${angleInfo.index}`,
                                angle: Math.round(angleInfo.value * 10) / 10, // Round to 1 decimal place
                                angleType: angleInfo.type,
                                isValid: angleInfo.valid,
                                position: displayPosition,
                                vertexPosition: currentPoint
                            },
                            geometry: {
                                type: 'Point',
                                coordinates: displayPosition
                            }
                        });
                    });
                });
            });
            debugLog('DirectSelectMode._generateAngleFeatures: Returning', mpAngleFeatures.length, 'MultiPolygon angle features');
            return mpAngleFeatures;
        }

        if (!feature || feature.geometry.type !== 'Polygon') {
            debugLog('  Not a polygon or no feature, returning empty array');
            return [];
        }

        const angleFeatures: MeasurementFeature[] = [];
        const coords = feature.geometry.coordinates;

        debugLog('  Processing', coords.length, 'ring(s)');
        coords.forEach((ring, ringIndex) => {
            debugLog(`  Ring ${ringIndex} has ${ring.length} points`);

            // Skip if ring has fewer than 3 vertices (can't form angles)
            if (!ring || ring.length < 3) {
                debugLog(`  Ring ${ringIndex} has fewer than 3 points, skipping`);
                return;
            }

            const pointCount = ring.length;
            const isClosed = ring[0][0] === ring[pointCount - 1][0] &&
                ring[0][1] === ring[pointCount - 1][1];
            const effectiveRing = isClosed ? ring.slice(0, -1) : ring;

            if (effectiveRing.length < 3) {
                debugLog(`  Ring ${ringIndex} effective vertex count < 3, skipping`);
                return;
            }

            // Calculate angles for this ring
            let screenRing: Position[] | null = null;
            if (this.map && typeof this.map.project === 'function') {
                screenRing = effectiveRing.map(coord => {
                    const projected = this.map.project({ lng: coord[0], lat: coord[1] });
                    return [projected.x, projected.y];
                });
            }

            const angleOptions = screenRing ? { projectedRing: screenRing } : undefined;
            const angles = calculatePolygonAngles(effectiveRing, angleOptions);
            debugLog(`  Ring ${ringIndex}: calculated ${angles.length} angles`);

            angles.forEach(angleInfo => {
                debugLog(`    Angle ${angleInfo.index}:`, { value: angleInfo.value, type: angleInfo.type, valid: angleInfo.valid });

                if (!angleInfo.valid) {
                    debugLog(`    Skipping invalid angle at index ${angleInfo.index}`);
                    return;
                }

                // Get the three points that form this angle
                const effectiveLength = effectiveRing.length;
                const prevIndex = (angleInfo.index - 1 + effectiveLength) % effectiveLength;
                const nextIndex = (angleInfo.index + 1) % effectiveLength;
                const prevPoint = effectiveRing[prevIndex];
                const currentPoint = effectiveRing[angleInfo.index];
                const nextPoint = effectiveRing[nextIndex];

                let displayPosition: Position;

                if (screenRing && this.map && typeof this.map.unproject === 'function') {
                    const prevScreen = screenRing[prevIndex];
                    const currentScreen = screenRing[angleInfo.index];
                    const nextScreen = screenRing[nextIndex];

                    const displayScreen = calculateAngleDisplayPosition(
                        prevScreen,
                        currentScreen,
                        nextScreen,
                        {
                            distanceMultiplier: 0.18,
                            minDistanceMultiplier: 0.1,
                            maxDistanceMultiplier: 0.26,
                            minProximity: 1e-8
                        }
                    );

                    const displayLngLat = this.map.unproject([displayScreen[0], displayScreen[1]]);
                    displayPosition = [displayLngLat.lng, displayLngLat.lat];
                } else {
                    displayPosition = calculateAngleDisplayPosition(
                        prevPoint,
                        currentPoint,
                        nextPoint,
                        {
                            distanceMultiplier: 0.18,
                            minDistanceMultiplier: 0.1,
                            maxDistanceMultiplier: 0.26,
                            minProximity: 1e-8
                        }
                    );
                }

                // Create angle feature
                const angleFeature: MeasurementFeature = {
                    type: 'Feature',
                    properties: {
                        meta: 'angle',
                        parent: feature.id,
                        featureId: feature.id,
                        ringIndex: ringIndex,
                        vertexIndex: angleInfo.index,
                        coord_path: `${ringIndex}.${angleInfo.index}`,
                        angle: Math.round(angleInfo.value * 10) / 10, // Round to 1 decimal place
                        angleType: angleInfo.type,
                        isValid: angleInfo.valid,
                        position: displayPosition,
                        vertexPosition: currentPoint
                    },
                    geometry: {
                        type: 'Point',
                        coordinates: displayPosition
                    }
                };

                angleFeatures.push(angleFeature);
                debugLog(`    Created angle feature for vertex ${angleInfo.index}:`, angleFeature.properties);
            });
        });

        debugLog('DirectSelectMode._generateAngleFeatures: Returning', angleFeatures.length, 'angle features');
        return angleFeatures;
    }

    /**
     * Get cached angle features for a feature, generating them if needed
     * @param {Object} feature - Polygon feature
     * @returns {Array} - Array of angle features
     * @private
     */
    private _getCachedAngleFeatures(feature: DrawFeature): MeasurementFeature[] {
        if (!feature || (feature.geometry.type !== 'Polygon' && feature.geometry.type !== 'MultiPolygon')) {
            return [];
        }

        if (!this.measurements.isAngleDisplayEnabled()) {
            this.state._angleFeatureCache = [];
            this.state._lastFeatureHash = null;
            return [];
        }

        // Create a hash of the feature coordinates to detect changes
        const featureHash = JSON.stringify(feature.geometry.coordinates);

        // Check if we have cached features and the feature hasn't changed
        if (this.state._angleFeatureCache && this.state._lastFeatureHash === featureHash) {
            debugLog('DirectSelectMode._getCachedAngleFeatures: Using cached angle features');
            return this.state._angleFeatureCache;
        }

        // Generate new angle features and cache them
        debugLog('DirectSelectMode._getCachedAngleFeatures: Generating new angle features');
        const angleFeatures = this._generateAngleFeatures(feature);

        // Update cache
        this.state._angleFeatureCache = angleFeatures;
        this.state._lastFeatureHash = featureHash;

        return angleFeatures;
    }

    /**
     * Update angle features for a feature
     * @param {string} featureId - ID of the feature to update
     * @private
     */
    private _updateAngleFeatures(featureId: FeatureId): void {
        if (featureId !== this.state.featureId) return;

        const feature = this._editingFeature(featureId);
        if (!feature || (feature.geometry.type !== 'Polygon' && feature.geometry.type !== 'MultiPolygon')) return;

        // Clear the cache to force regeneration
        this.state._angleFeatureCache = null;
        this.state._lastFeatureHash = null;

        // Regenerate angle features
        this.state.angleFeatures = this._generateAngleFeatures(feature);

        // Update cache with new features
        this.state._angleFeatureCache = this.state.angleFeatures;
        this.state._lastFeatureHash = JSON.stringify(feature.geometry.coordinates);

        // Trigger re-render to show updated angles
        this.draw._render();
    }

    /**
     * Generate edge length display features for a polygon
     * @param {Object} feature - Polygon feature
     * @returns {Array} - Array of edge length features
     * @private
     */
    private _generateEdgeLengthFeatures(feature: DrawFeature): MeasurementFeature[] {
        debugLog('DirectSelectMode._generateEdgeLengthFeatures called');
        debugLog('  Feature type:', feature ? feature.geometry.type : 'null');

        // MultiPolygon: parallel branch emitting 3-part "<poly>.<ring>.<edge>" coord paths.
        // Mirrors the Polygon per-ring edge logic below, wrapped in an outer per-part loop
        // (calculateEdgeLengths is ring-level and unchanged). Returns before the Polygon
        // block so that code stays byte-identical.
        if (feature && feature.geometry.type === 'MultiPolygon') {
            const mpEdgeLengthFeatures: MeasurementFeature[] = [];
            feature.geometry.coordinates.forEach((polygon, polyIndex) => {
                polygon.forEach((ring, ringIndex) => {
                    // Skip if ring has fewer than 2 vertices (can't form edges)
                    if (!ring || ring.length < 2) return;

                    const pointCount = ring.length;
                    const isClosed = ring.length > 2 &&
                        ring[0][0] === ring[pointCount - 1][0] &&
                        ring[0][1] === ring[pointCount - 1][1];
                    const effectiveRing = isClosed ? ring.slice(0, -1) : ring;

                    if (effectiveRing.length < 2) return;

                    // Calculate edge lengths for this ring using current unit setting
                    const currentUnit = this.measurements.getEdgeLengthUnit();
                    const edgeLengths = calculateEdgeLengths(ring, { unit: currentUnit, includeTotal: false });

                    edgeLengths.forEach(edgeInfo => {
                        if ('type' in edgeInfo) return;
                        const startPoint = effectiveRing[edgeInfo.startIndex];
                        const endPoint = effectiveRing[edgeInfo.endIndex];

                        let displayPosition: Position;

                        if (this.map && typeof this.map.project === 'function' && typeof this.map.unproject === 'function') {
                            const displayScreen = calculateEdgeDisplayPosition(
                                startPoint,
                                endPoint,
                                {
                                    offsetDistance: 0.5,
                                    offsetAngle: 90,
                                    map: {
                                        project: position => this.map.project([position[0], position[1]]),
                                        unproject: point => this.map.unproject([point.x, point.y])
                                    }
                                }
                            );

                            const displayLngLat = this.map.unproject([displayScreen[0], displayScreen[1]]);
                            displayPosition = [displayLngLat.lng, displayLngLat.lat];
                        } else {
                            displayPosition = calculateEdgeDisplayPosition(
                                startPoint,
                                endPoint,
                                {
                                    offsetDistance: 0.5,
                                    offsetAngle: 90
                                }
                            );
                        }

                        mpEdgeLengthFeatures.push({
                            type: 'Feature',
                            properties: {
                                meta: 'edge-length',
                                parent: feature.id,
                                featureId: feature.id,
                                polyIndex: polyIndex,
                                ringIndex: ringIndex,
                                edgeIndex: edgeInfo.index,
                                startIndex: edgeInfo.startIndex,
                                endIndex: edgeInfo.endIndex,
                                length: Math.round(edgeInfo.length * 10) / 10, // Round to 1 decimal place
                                lengthInMeters: edgeInfo.lengthInMeters,
                                unit: edgeInfo.unit,
                                position: displayPosition,
                                startPoint: startPoint,
                                endPoint: endPoint
                            },
                            geometry: {
                                type: 'Point',
                                coordinates: displayPosition
                            }
                        });
                    });
                });
            });
            debugLog('DirectSelectMode._generateEdgeLengthFeatures: Returning', mpEdgeLengthFeatures.length, 'MultiPolygon edge length features');
            return mpEdgeLengthFeatures;
        }

        if (!feature || feature.geometry.type !== 'Polygon') {
            debugLog('  Not a polygon or no feature, returning empty array');
            return [];
        }

        const edgeLengthFeatures: MeasurementFeature[] = [];
        const coords = feature.geometry.coordinates;

        debugLog('  Processing', coords.length, 'ring(s)');
        coords.forEach((ring, ringIndex) => {
            debugLog(`  Ring ${ringIndex} has ${ring.length} points`);

            // Skip if ring has fewer than 2 vertices (can't form edges)
            if (!ring || ring.length < 2) {
                debugLog(`  Ring ${ringIndex} has fewer than 2 points, skipping`);
                return;
            }

            const pointCount = ring.length;
            const isClosed = ring.length > 2 &&
                ring[0][0] === ring[pointCount - 1][0] &&
                ring[0][1] === ring[pointCount - 1][1];
            const effectiveRing = isClosed ? ring.slice(0, -1) : ring;

            if (effectiveRing.length < 2) {
                debugLog(`  Ring ${ringIndex} effective vertex count < 2, skipping`);
                return;
            }

            // Calculate edge lengths for this ring using current unit setting
            const currentUnit = this.measurements.getEdgeLengthUnit();
            const edgeLengths = calculateEdgeLengths(ring, { unit: currentUnit, includeTotal: false });
            debugLog(`  Ring ${ringIndex}: calculated ${edgeLengths.length} edge lengths`);

            edgeLengths.forEach(edgeInfo => {
                if ('type' in edgeInfo) return;
                debugLog(`    Edge ${edgeInfo.index}:`, { length: edgeInfo.length, unit: edgeInfo.unit });

                // Get start and end points for this edge
                const startPoint = effectiveRing[edgeInfo.startIndex];
                const endPoint = effectiveRing[edgeInfo.endIndex];

                let displayPosition: Position;

                if (this.map && typeof this.map.project === 'function' && typeof this.map.unproject === 'function') {
                    // Use map projection for more accurate positioning
                    const displayScreen = calculateEdgeDisplayPosition(
                        startPoint,
                        endPoint,
                        {
                            offsetDistance: 0.5,
                            offsetAngle: 90,
                            map: {
                                project: position => this.map.project([position[0], position[1]]),
                                unproject: point => this.map.unproject([point.x, point.y])
                            }
                        }
                    );

                    const displayLngLat = this.map.unproject([displayScreen[0], displayScreen[1]]);
                    displayPosition = [displayLngLat.lng, displayLngLat.lat];
                } else {
                    // Simple geographic positioning
                    displayPosition = calculateEdgeDisplayPosition(
                        startPoint,
                        endPoint,
                        {
                            offsetDistance: 0.5,
                            offsetAngle: 90
                        }
                    );
                }

                // Create edge length feature
                const edgeLengthFeature: MeasurementFeature = {
                    type: 'Feature',
                    properties: {
                        meta: 'edge-length',
                        parent: feature.id,
                        featureId: feature.id,
                        ringIndex: ringIndex,
                        edgeIndex: edgeInfo.index,
                        startIndex: edgeInfo.startIndex,
                        endIndex: edgeInfo.endIndex,
                        length: Math.round(edgeInfo.length * 10) / 10, // Round to 1 decimal place
                        lengthInMeters: edgeInfo.lengthInMeters,
                        unit: edgeInfo.unit,
                        position: displayPosition,
                        startPoint: startPoint,
                        endPoint: endPoint
                    },
                    geometry: {
                        type: 'Point',
                        coordinates: displayPosition
                    }
                };

                edgeLengthFeatures.push(edgeLengthFeature);
                debugLog(`    Created edge length feature for edge ${edgeInfo.index}:`, edgeLengthFeature.properties);
            });
        });

        debugLog('DirectSelectMode._generateEdgeLengthFeatures: Returning', edgeLengthFeatures.length, 'edge length features');
        return edgeLengthFeatures;
    }

    /**
     * Get cached edge length features for a feature, generating them if needed
     * @param {Object} feature - Polygon feature
     * @returns {Array} - Array of edge length features
     * @private
     */
    private _getCachedEdgeLengthFeatures(feature: DrawFeature): MeasurementFeature[] {
        if (!feature || (feature.geometry.type !== 'Polygon' && feature.geometry.type !== 'MultiPolygon')) {
            return [];
        }

        // Create a hash of the feature coordinates to detect changes
        const featureHash = JSON.stringify(feature.geometry.coordinates);

        // Check if we have cached features and the feature hasn't changed
        if (this.state._edgeLengthFeatureCache && this.state._lastEdgeLengthFeatureHash === featureHash) {
            debugLog('DirectSelectMode._getCachedEdgeLengthFeatures: Using cached edge length features');
            return this.state._edgeLengthFeatureCache;
        }

        // Generate new edge length features and cache them
        debugLog('DirectSelectMode._getCachedEdgeLengthFeatures: Generating new edge length features');
        const edgeLengthFeatures = this._generateEdgeLengthFeatures(feature);

        // Update cache
        this.state._edgeLengthFeatureCache = edgeLengthFeatures;
        this.state._lastEdgeLengthFeatureHash = featureHash;

        return edgeLengthFeatures;
    }

    /**
     * Update edge length features for a feature
     * @param {string} featureId - ID of the feature to update
     * @private
     */
    private _updateEdgeLengthFeatures(featureId: FeatureId): void {
        if (featureId !== this.state.featureId) return;

        const feature = this._editingFeature(featureId);
        if (!feature || (feature.geometry.type !== 'Polygon' && feature.geometry.type !== 'MultiPolygon')) return;

        // Clear the cache to force regeneration
        this.state._edgeLengthFeatureCache = null;
        this.state._lastEdgeLengthFeatureHash = null;

        // Regenerate edge length features
        this.state.edgeLengthFeatures = this._generateEdgeLengthFeatures(feature);

        // Update cache with new features
        this.state._edgeLengthFeatureCache = this.state.edgeLengthFeatures;
        this.state._lastEdgeLengthFeatureHash = JSON.stringify(feature.geometry.coordinates);

        // Trigger re-render to show updated edge lengths
        this.draw._render();
    }

    /**
     * Find edge at a screen point
     * @param {Object} point - Screen point {x, y}
     * @param {number} tolerancePx - Tolerance in pixels
     * @returns {Object|null} - Edge reference { featureId, ringIndex, startIdx, endIdx } or null
     * @private
     */
    private _findEdgeAtPoint(point: ScreenPoint, tolerancePx: number): EdgeReference | null {
        let closestEdge: EdgeReference | null = null;
        let closestDistance = Infinity;

        const visitedFeatureIds = new Set<FeatureId>();

        const considerSegment = (
            featureId: FeatureId,
            ringIndex: number | null,
            startIdx: number,
            endIdx: number,
            start: Position,
            end: Position,
        ): void => {
            if (!start || !end || start.length < 2 || end.length < 2) {
                return;
            }

            const startScreen = this.map.project({ lng: start[0], lat: start[1] });
            const endScreen = this.map.project({ lng: end[0], lat: end[1] });
            const result = this._distanceToSegment(point, startScreen, endScreen);

            if (result.distance <= tolerancePx && result.distance < closestDistance) {
                closestDistance = result.distance;
                closestEdge = {
                    featureId,
                    ringIndex,
                    startIdx,
                    endIdx
                };
            }
        };

        const evaluateFeature = (featureId: FeatureId): void => {
            if (visitedFeatureIds.has(featureId)) return;
            visitedFeatureIds.add(featureId);
            const feature = this.draw.get(featureId);
            if (!feature?.geometry) return;
            const { geometry } = feature;
            if (geometry.type === 'Polygon') {
                const rings = geometry.coordinates || [];
                for (let ringIndex = 0; ringIndex < rings.length; ringIndex++) {
                    const ring = rings[ringIndex];
                    if (!Array.isArray(ring) || ring.length < 2) continue;
                    for (let i = 0; i < ring.length - 1; i++) {
                        considerSegment(featureId, ringIndex, i, i + 1, ring[i], ring[i + 1]);
                    }
                }
            } else if (geometry.type === 'LineString') {
                const coords = geometry.coordinates || [];
                if (coords.length < 2) return;
                for (let i = 0; i < coords.length - 1; i++) {
                    considerSegment(featureId, null, i, i + 1, coords[i], coords[i + 1]);
                }
            }
        };

        if (this.state.featureId !== null) evaluateFeature(this.state.featureId);
        for (const id of this.draw.getSelectedIds()) evaluateFeature(id);

        // Rendered edges may be clipped or simplified. Use the stored coordinates and exact ID.
        if (!closestEdge) {
            for (const feature of featureHits(this.draw, point, { buffer: 0 })) evaluateFeature(feature.id);
        }

        if (logger.enabled) {
            logger.debug('DirectSelectMode._findEdgeAtPoint: Closest edge', closestEdge, 'distance', closestDistance);
        }

        return closestEdge;
    }

    /**
     * Calculate distance from point to line segment
     * @param {Object} point - Point {x, y}
     * @param {Object} segStart - Segment start {x, y}
     * @param {Object} segEnd - Segment end {x, y}
     * @returns {Object} - { distance, t } where t is parameter along segment
     * @private
     */
    private _distanceToSegment(point: ScreenPoint, segStart: ScreenPoint, segEnd: ScreenPoint): { distance: number; t: number } {
        const dx = segEnd.x - segStart.x;
        const dy = segEnd.y - segStart.y;
        const lengthSquared = dx * dx + dy * dy;

        if (lengthSquared === 0) {
            // Segment is a point
            const dist = Math.sqrt(
                Math.pow(point.x - segStart.x, 2) +
                Math.pow(point.y - segStart.y, 2)
            );
            return { distance: dist, t: 0 };
        }

        // Calculate parameter t of closest point on segment
        let t = ((point.x - segStart.x) * dx + (point.y - segStart.y) * dy) / lengthSquared;
        t = Math.max(0, Math.min(1, t)); // Clamp to segment

        // Calculate closest point on segment
        const closestX = segStart.x + t * dx;
        const closestY = segStart.y + t * dy;

        // Calculate distance
        const distance = Math.sqrt(
            Math.pow(point.x - closestX, 2) +
            Math.pow(point.y - closestY, 2)
        );

        return { distance, t };
    }

    /**
     * Initialize axis guides for vertex dragging
     * @param {Object} vertex - The vertex being dragged
     * @private
     */
    private _initializeAxisGuides(vertex: EditMapFeature | EditPointFeature): void {
        const vertexRef = vertexReference(vertex);
        if (!vertexRef) return;
        const { featureId, coordPath } = vertexRef;

        const shared = this.sharedVertexMove;
        const feature = shared ? this.draw.get(featureId) : this._editingFeature(featureId);
        if (!feature || (feature.geometry.type !== 'Polygon' && feature.geometry.type !== 'MultiPolygon')) return;
        const geometry = feature.geometry;

        // parseCoordPath handles both "<ring>.<i>" (Polygon) and "<poly>.<ring>.<i>" (MultiPolygon), so
        // axis-guide snapping works on a MultiPolygon vertex drag too (previously this early-returned for
        // non-Polygon and used a 2-part split — guides silently never armed for MultiPolygon).
        const parsed = parseCoordPath(coordPath);
        if (!parsed) return;
        const ringIndex = parsed.ring;
        const vertexIndex = parsed.index;

        // Get all vertices of the selected ring (excluding the dragged one). For a MultiPolygon the
        // rings live under coordinates[poly]; for a Polygon they are coordinates directly.
        if (geometry.type === 'MultiPolygon' && parsed.poly === undefined) return;
        const rings = geometry.type === 'MultiPolygon'
            ? geometry.coordinates[parsed.poly as number]
            : geometry.coordinates;
        const ring = Array.isArray(rings) ? rings[ringIndex] : undefined;
        if (!ring) return;

        const cachedScreenVertices: GuideVertex[] = [];
        for (let i = 0; i < ring.length - 1; i++) { // Exclude closing duplicate
            if (i !== vertexIndex && !shared?.matchesPosition(ring[i])) {
                const screenPoint = this.map.project({ lng: ring[i][0], lat: ring[i][1] });
                cachedScreenVertices.push({ x: screenPoint.x, y: screenPoint.y, index: i, coordinates: ring[i] });
            }
        }

        const snapDistance = Number.isFinite(this.draw.snapDistance)
            ? this.draw.snapDistance
            : this.draw.axisGuideTolerance;
        const tolerance = Math.max(this.draw.axisGuideTolerance, snapDistance);

        this.state._axisGuides = {
            featureId,
            ringIndex,
            draggedVertexIndex: vertexIndex,
            cachedScreenVertices,
            tolerance,
            snapDistance
        };

        // Initialize overlay guides at the starting position
        const startScreenPos = this.map.project({
            lng: ring[vertexIndex][0],
            lat: ring[vertexIndex][1]
        });
        logger.debug('DirectSelectMode._initializeAxisGuides: Initializing overlays at start position', startScreenPos);
        this._updateAxisGuideOverlays(startScreenPos.x, startScreenPos.y, { preview: null });
    }

    /**
     * Initialize axis guides from a featureId/coordPath pair (for newly inserted vertices)
     * @param {string} featureId
     * @param {string} coordPath
     * @private
     */
    private _initializeAxisGuidesForCoordPath(featureId: FeatureId, coordPath: string): void {
        try {
            if (!coordPath) return;
            const feature = this._editingFeature(featureId);
            if (!feature || (feature.geometry.type !== 'Polygon' && feature.geometry.type !== 'MultiPolygon')) return;
            const geometry = feature.geometry;

            // parseCoordPath handles both "<ring>.<i>" (Polygon) and "<poly>.<ring>.<i>" (MultiPolygon),
            // so axis-guide snapping works for MultiPolygon vertices too (this previously early-returned
            // for non-Polygon and used a 2-part split that mis-read a MultiPolygon path).
            const parsed = parseCoordPath(coordPath);
            if (!parsed) return;
            if (geometry.type === 'MultiPolygon' && parsed.poly === undefined) return;
            const rings = geometry.type === 'MultiPolygon'
                ? geometry.coordinates[parsed.poly as number]
                : geometry.coordinates;
            const ring = Array.isArray(rings) ? rings[parsed.ring] : undefined;
            const vertexIndex = parsed.index;
            if (!ring || !Array.isArray(ring[vertexIndex])) return;

            const pseudoVertex: EditPointFeature = {
                type: 'Feature',
                properties: {
                    meta: 'vertex',
                    parent: featureId,
                    featureId: featureId,
                    coord_path: coordPath
                },
                geometry: {
                    type: 'Point',
                    coordinates: ring[vertexIndex]
                }
            };

            this._initializeAxisGuides(pseudoVertex);
        } catch (err) {
            // ignore
        }
    }

    /**
     * Apply axis guide snapping during drag
     * @param {Object} e - Map event
     * @returns {Object} - Snapped lngLat coordinates
     * @private
     */
    private _applyAxisGuideSnapping(e: DrawPointerEvent): { lngLat: { lng: number; lat: number }; screenPoint: ScreenPoint } {
        if (!this.state._axisGuides) {
            return {
                lngLat: e.lngLat,
                screenPoint: { x: e.point.x, y: e.point.y }
            };
        }

        // If axis guides were toggled off during edit, stop snapping and clear overlays
        if (!this.draw.axisGuidesEnabled) {
            this._clearAxisGuides();
            return {
                lngLat: e.lngLat,
                screenPoint: { x: e.point.x, y: e.point.y }
            };
        }

        const guides = this.state._axisGuides;
        const currentScreen = e.point;

        // Find closest vertex for snapping
        let closestHorizontal: GuideVertex | null = null;
        let closestVertical: GuideVertex | null = null;
        let minHDist = guides.tolerance;
        let minVDist = guides.tolerance;
        const snapDistancePx = Number.isFinite(guides.snapDistance) ? guides.snapDistance : guides.tolerance;
        let vertexSnapTarget: (GuideVertex & { distance: number }) | null = null;

        const anchorLng = this.sharedVertexMove?.anchor[0] ?? this.state.followingVertex?.anchor.lng;
        const worldOffset = anchorLng !== undefined ? 360 * Math.round((e.lngLat.lng - anchorLng) / 360) : 0;
        for (const cached of guides.cachedScreenVertices) {
            const [lng, lat] = cached.coordinates;
            const vertex = anchorLng !== undefined ? { ...cached, ...this.map.project({ lng: lng + worldOffset, lat }) } : cached;
            const dx = Math.abs(vertex.x - currentScreen.x);
            const dy = Math.abs(vertex.y - currentScreen.y);

            if (dx <= guides.tolerance && dx < minHDist) {
                minHDist = dx;
                closestHorizontal = vertex;
            }

            if (dy <= guides.tolerance && dy < minVDist) {
                minVDist = dy;
                closestVertical = vertex;
            }

            if (dx <= snapDistancePx && dy <= snapDistancePx) {
                const dist = Math.sqrt(dx * dx + dy * dy);
                if (!vertexSnapTarget || dist < vertexSnapTarget.distance) {
                    vertexSnapTarget = { ...vertex, distance: dist };
                }
            }
        }

        // Determine snap coordinates. Prefer snapping to both axes when available.
        let snappedX = currentScreen.x;
        let snappedY = currentScreen.y;
        let snapped = false;

        if (vertexSnapTarget) {
            snappedX = vertexSnapTarget.x;
            snappedY = vertexSnapTarget.y;
            snapped = true;
        } else {
            if (closestHorizontal) {
                snappedX = closestHorizontal.x;
                snapped = true;
            }

            if (closestVertical) {
                snappedY = closestVertical.y;
                snapped = true;
            }

            // If neither axis is within tolerance, fall back to the nearer single axis (if any)
            if (!snapped) {
                if (minHDist < minVDist && closestHorizontal) {
                    snappedX = closestHorizontal.x;
                    snapped = true;
                } else if (closestVertical) {
                    snappedY = closestVertical.y;
                    snapped = true;
                }
            }
        }

        // Update overlay guides
        logger.debug('DirectSelectMode._applyAxisGuideSnapping: Updating overlays to', { x: snappedX, y: snappedY });
        const snappedLngLat = this.map.unproject([snappedX, snappedY]);

        // Build preview anchors at the actual reference vertices being snapped to
        const previewAnchors: Array<{ lngLat: Position; label: string }> = [];
        try {
            const feature = this.draw.get(guides.featureId);
            if (feature && feature.geometry && feature.geometry.type === 'Polygon') {
                const ring = Array.isArray(feature.geometry.coordinates) ? feature.geometry.coordinates[guides.ringIndex] : null;
                if (Array.isArray(ring)) {
                    if (vertexSnapTarget && Number.isInteger(vertexSnapTarget.index) && Array.isArray(ring[vertexSnapTarget.index])) {
                        // Snapping directly to a vertex - mark that vertex
                        const coord = ring[vertexSnapTarget.index];
                        previewAnchors.push({ lngLat: [coord[0], coord[1]], label: 'A' });
                    } else {
                        // Axis alignment to nearest vertices - mark those anchors
                        if (closestHorizontal && Number.isInteger(closestHorizontal.index) && Array.isArray(ring[closestHorizontal.index])) {
                            const coordH = ring[closestHorizontal.index];
                            previewAnchors.push({ lngLat: [coordH[0], coordH[1]], label: 'A' });
                        }
                        if (closestVertical && Number.isInteger(closestVertical.index) && Array.isArray(ring[closestVertical.index])) {
                            const coordV = ring[closestVertical.index];
                            previewAnchors.push({ lngLat: [coordV[0], coordV[1]], label: 'A' });
                        }
                    }
                }
            }
        } catch (err) {
            // ignore preview anchor errors
        }

        this._updateAxisGuideOverlays(snappedX, snappedY, { previewAnchors });

        // Convert back to lngLat
        return {
            lngLat: snappedLngLat,
            screenPoint: { x: snappedX, y: snappedY }
        };
    }

    /**
     * Update axis guide overlay lines
     * @param {number} x - Screen X coordinate
     * @param {number} y - Screen Y coordinate
     * @private
     */
    private _updateAxisGuideOverlays(x: number, y: number, options: GuideOverlayOptions = {}): void {
        // Respect live axis guides enabled state; if disabled, clear overlays and abort
        if (!this.draw.axisGuidesEnabled) {
            this.draw.renderer.setOverlayPrimitives([]);
            return;
        }
        const viewport = this.map.getCanvas();
        const width = viewport.width;
        const height = viewport.height;

        const overlays: DrawFeature[] = [
            // Horizontal guide
            {
                type: 'Feature',
                properties: { meta: 'axis-guide-x' },
                geometry: {
                    type: 'LineString',
                    coordinates: [
                        this.map.unproject([0, y]).toArray(),
                        this.map.unproject([width, y]).toArray()
                    ]
                }
            },
            // Vertical guide
            {
                type: 'Feature',
                properties: { meta: 'axis-guide-y' },
                geometry: {
                    type: 'LineString',
                    coordinates: [
                        this.map.unproject([x, 0]).toArray(),
                        this.map.unproject([x, height]).toArray()
                    ]
                }
            }
        ];

        if (options) {
            if (Array.isArray(options.previewAnchors) && options.previewAnchors.length > 0) {
                options.previewAnchors.forEach((anchor) => {
                    if (anchor && Array.isArray(anchor.lngLat)) {
                        overlays.push({
                            type: 'Feature',
                            properties: { meta: 'axis-guide-preview', label: 'A' },
                            geometry: {
                                type: 'Point',
                                coordinates: anchor.lngLat
                            }
                        });
                    }
                });
            } else if (options.preview && Array.isArray(options.preview.lngLat)) {
                overlays.push({
                    type: 'Feature',
                    properties: { meta: 'axis-guide-preview', label: 'A' },
                    geometry: {
                        type: 'Point',
                        coordinates: options.preview.lngLat
                    }
                });
            }
        }

        logger.debug('DirectSelectMode._updateAxisGuideOverlays: Setting overlay primitives', overlays.length, 'overlays');
        this.draw.renderer.setOverlayPrimitives(overlays);
    }

    private _clearAxisGuides(): void {
        if (this.state && this.state._axisGuides) {
            this.state._axisGuides = null;
            this.draw.renderer.setOverlayPrimitives([]);
        }
    }
}
