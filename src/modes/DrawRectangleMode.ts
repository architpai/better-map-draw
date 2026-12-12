/**
 * DrawRectangleMode - Rectangle drawing with constrained geometry
 * Implements rectangle drawing with perpendicular constraints
 * 
 * Behavior:
 * - Click 1: Place vertex 1
 * - Click 2: Place vertex 2 (defines base line)
 * - Click 3: Constrained to line perpendicular to line 1-2 through point 2
 * - Point 4: Automatically calculated to complete rectangle
 */

import { BaseMode } from './BaseMode.js';
import { resolveDrawingInput, showDrawingPreview, showDrawingSnap } from './drawingSnap.js';
import { commitHole } from './commitHole.js';
import { closeRing, isValidDrawRing, calculatePolygonAngles, calculateAngleDisplayPosition, calculateEdgeLengths, calculateEdgeDisplayPosition } from '../utils/geometry.js';
import logger from '../core/logger.js';
import type { Feature, LineString, Point, Polygon, Position } from 'geojson';
import type { FeatureId } from '../core/FeatureStore.js';
import type { DrawFeature, DrawPointerEvent, ScreenPoint, SnapIndicatorFilter, SnapTarget } from '../core/types.js';

interface RectangleVertex {
    screen: ScreenPoint;
    lngLat: Position;
}

type RectanglePreview = Feature<Polygon | LineString | Point, Record<string, unknown>>;
type MeasurementFeature = Feature<Point, Record<string, unknown>>;

interface DrawRectangleState {
    vertices: RectangleVertex[];
    currentMousePos: RectangleVertex | null;
    rectangle: RectanglePreview | null;
    angleFeatures: MeasurementFeature[];
    edgeLengthFeatures: MeasurementFeature[];
    angleTolerance: number;
    featureId?: FeatureId;
}

export class DrawRectangleMode extends BaseMode<DrawRectangleState> {
    private _previewFrame: number | null = null;
    private _onMapMove: (() => void) | null = null;
    private readonly _acceptSnapIndicator: SnapIndicatorFilter = ({ lng, lat }) =>
        this.state.vertices.length !== 2 || this._isOnPerpendicular(this._project([lng, lat]));

    onSetup(opts: Record<string, unknown> = {}): DrawRectangleState {
        const angleTolerance = typeof opts.angleTolerance === 'number' && opts.angleTolerance
            ? opts.angleTolerance
            : 5;
        this.state = {
            vertices: [],           // Clicked vertices [p1, p2, p3]
            currentMousePos: null,  // Live preview position
            rectangle: null,        // Current rectangle geometry
            angleFeatures: [],      // Angle display features
            edgeLengthFeatures: [], // Edge length display features
            angleTolerance, // Tolerance for angle validation (degrees)
            featureId: typeof opts.featureId === 'string' || typeof opts.featureId === 'number'
                ? opts.featureId
                : undefined
        };

        // Recompute preview on map interactions (zoom/pan/rotate)
        this._onMapMove = () => {
            if (this.state && (this.state.vertices.length > 0 || this.state.rectangle)) {
                this._updatePreview(this.state.currentMousePos ? true : false);
                this.draw._render();
            }
        };
        if (this.map && typeof this.map.on === 'function') {
            this.map.on('move', this._onMapMove);
        }

        return this.state;
    }

    onStop(): void {
        this.state.edgeLengthFeatures = [];
        showDrawingSnap(this.draw, null);

        if (this._onMapMove && this.map && typeof this.map.off === 'function') {
            this.map.off('move', this._onMapMove);
            this._onMapMove = null;
        }

        if (this._previewFrame !== null) {
            cancelAnimationFrame(this._previewFrame);
            this._previewFrame = null;
        }
    }

    onMeasurementOptionsChange(): void {
        this._onMeasurementSettingsChange();
    }

    onClick(e: DrawPointerEvent): void {
        if (this.state.vertices.length >= 3) return;
        const { vertex, snap } = this._prepareInputPoint(e);
        const previous = this._vertexScreen(this.state.vertices.length - 1);
        // Projecting a repeated click back to the screen can introduce subpixel roundoff.
        if (previous && Math.hypot(previous.x - vertex.screen.x, previous.y - vertex.screen.y) < 1e-6) return;
        this.state.vertices.push(vertex);
        this.state.currentMousePos = null;
        showDrawingPreview(this.draw, vertex.lngLat, snap, { acceptsPosition: this._acceptSnapIndicator });
        if (this.state.vertices.length === 3) this._finishRectangle();
        this._updatePreview();
        this.draw._render();
    }

    onMouseMove(e: DrawPointerEvent): void {
        const { vertex, snap } = this._prepareInputPoint(e);
        this.state.currentMousePos = vertex;
        showDrawingPreview(this.draw, vertex.lngLat, snap, { replayPreview: () => this.onMouseMove(e) });
        if (this.state.vertices.length === 0) return;

        if (this._previewFrame === null) {
            this._previewFrame = requestAnimationFrame(() => {
                this._updatePreview(true);
                this.draw._render();
                this._previewFrame = null;
            });
        }
    }

    onContextMenu(e: DrawPointerEvent): void {
        e.preventDefault();

        // Right-click behavior:
        // - 3 points: Finish rectangle (keep it)
        // - 1-2 points: Cancel drawing (delete preview)
        if (this.state.vertices.length >= 3) {
            this._finishRectangle();
        } else {
            this.cancel();
        }
    }

    onKeyDown(e: KeyboardEvent): void {
        const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform);
        const isUndoKey = isMac
            ? (e.metaKey && e.key === 'Backspace')
            : (e.key === 'Delete');

        const isPlainBackspace = e.key === 'Backspace' &&
            !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;

        // Block plain backspace from finishing rectangle
        if (isPlainBackspace) {
            e.preventDefault();
            e.stopPropagation();
            return;
        }

        // Handle undo
        if (isUndoKey && this.state.vertices.length > 0) {
            e.preventDefault();
            e.stopPropagation();
            this._undoVertex();
        }

        // A failed final placement can still be retried with Enter.
        if (e.key === 'Enter' && this.state.vertices.length >= 3) {
            e.preventDefault();
            this._finishRectangle();
        }
    }

    toDisplayFeatures(): DrawFeature[] {
        const features: DrawFeature[] = [];

        // Add rectangle feature if it exists
        if (this.state.rectangle) {
            features.push({
                ...this.state.rectangle,
                properties: {
                    ...this.state.rectangle.properties,
                    active: 'true'
                }
            });
        }

        // Add angle display features
        if (this.state.angleFeatures && this.state.angleFeatures.length > 0) {
            features.push(...this.state.angleFeatures);
        }

        // Add edge length display features
        if (
            this.measurements.isEdgeLengthDisplayEnabled() &&
            this.state.edgeLengthFeatures &&
            this.state.edgeLengthFeatures.length > 0
        ) {
            features.push(...this.state.edgeLengthFeatures);
        }

        return features;
    }

    /**
     * Update preview rectangle
     * @param {boolean} includeMouse - Include mouse position in preview
     * @private
     */
    private _updatePreview(includeMouse = false): void {
        const vertices = this.state.vertices;

        if (!vertices.length) {
            this.state.rectangle = null;
            this.state.angleFeatures = [];
            this.state.edgeLengthFeatures = [];
            return;
        }

        // Recompute screen positions from canonical lngLat each frame
        let previewPoints: RectangleVertex[] = vertices.map(vertex => ({
            screen: this._project(vertex.lngLat),
            lngLat: vertex.lngLat
        }));

        if (includeMouse && this.state.currentMousePos) {
            const mousePoint = this.state.currentMousePos;
            const mouseScreen = this._project(mousePoint.lngLat);

            if (vertices.length === 1) {
                // Show line from vertex 1 to mouse (recompute mouse screen from lngLat when available)
                previewPoints.push({
                    screen: { ...mouseScreen },
                    lngLat: mousePoint.lngLat
                });
            } else if (vertices.length === 2) {
                // Show full rectangle preview with constrained third point
                const p1s = this._vertexScreen(0);
                const p2s = this._vertexScreen(1);
                const constrainedPoint = this._constrainThirdPoint(mouseScreen);
                const rectanglePoints = this._calculateRectanglePoints(
                    p1s,
                    p2s,
                    constrainedPoint
                ).map((screenPt) => ({
                    screen: screenPt,
                    lngLat: this._screenToLngLat(screenPt)
                }));
                previewPoints = rectanglePoints;
            }
        } else if (vertices.length === 3) {
            // Recompute rectangle from first three vertices using current projection
            const p1s = this._vertexScreen(0);
            const p2s = this._vertexScreen(1);
            const p3s = this._vertexScreen(2);
            const rectanglePoints = this._calculateRectanglePoints(
                p1s,
                p2s,
                p3s
            ).map((screenPt) => ({
                screen: screenPt,
                lngLat: this._screenToLngLat(screenPt)
            }));
            previewPoints = rectanglePoints;
        }

        if (previewPoints.length >= 3) {
            const ringCoords = previewPoints
                .map(pt => pt.lngLat);

            if (ringCoords.length >= 3) {
                const ring = closeRing(ringCoords);
                this.state.rectangle = {
                    type: 'Feature',
                    id: 'preview-rectangle',
                    geometry: {
                        type: 'Polygon',
                        coordinates: [ring]
                    },
                    properties: { holeDraft: this.state.featureId !== undefined }
                };

                // Generate angle features for rectangles with 3+ vertices
                this.state.angleFeatures = this.measurements.isAngleDisplayEnabled()
                    ? this._generateAngleFeatures(ringCoords)
                    : [];

                // Generate edge length features when enabled
                this.state.edgeLengthFeatures = this.measurements.isEdgeLengthDisplayEnabled()
                    ? this._generateEdgeLengthFeatures(ring)
                    : [];
            } else {
                this.state.rectangle = null;
                this.state.angleFeatures = [];
                this.state.edgeLengthFeatures = [];
            }
        } else if (previewPoints.length === 2) {
            const lineCoords = previewPoints
                .map(pt => pt.lngLat);

            if (lineCoords.length === 2) {
                this.state.rectangle = {
                    type: 'Feature',
                    id: 'preview-rectangle',
                    geometry: { type: 'LineString', coordinates: lineCoords },
                    properties: { holeDraft: this.state.featureId !== undefined }
                };
            } else {
                this.state.rectangle = null;
            }
            this.state.angleFeatures = [];
            this.state.edgeLengthFeatures = [];
        } else if (previewPoints.length === 1) {
            const pointCoord = previewPoints[0].lngLat;
            if (pointCoord) {
                this.state.rectangle = {
                    type: 'Feature',
                    id: 'preview-rectangle',
                    geometry: { type: 'Point', coordinates: pointCoord },
                    properties: { holeDraft: this.state.featureId !== undefined }
                };
            } else {
                this.state.rectangle = null;
            }
            this.state.angleFeatures = [];
            this.state.edgeLengthFeatures = [];
        } else {
            this.state.angleFeatures = [];
            this.state.edgeLengthFeatures = [];
        }
    }

    /**
     * Constrain third point to perpendicular line through point 2
     * @param {Object} mouseScreenPoint - {x, y} of mouse position in screen space
     * @returns {Object} - Constrained point {x, y}
     * @private
     */
    private _constrainThirdPoint(mouseScreenPoint: ScreenPoint): ScreenPoint {
        if (this.state.vertices.length < 2) return mouseScreenPoint;

        const p1 = this._vertexScreen(0);
        const p2 = this._vertexScreen(1);
        if (!p1 || !p2) return mouseScreenPoint;

        // Calculate vector from p1 to p2 in screen space
        const dx = p2.x - p1.x;
        const dy = p2.y - p1.y;

        // Calculate perpendicular vector
        const perpDx = -dy;
        const perpDy = dx;

        // Calculate line through p2 perpendicular to p1-p2
        const mouseVector = {
            x: mouseScreenPoint.x - p2.x,
            y: mouseScreenPoint.y - p2.y
        };
        const dotProduct = mouseVector.x * perpDx + mouseVector.y * perpDy;
        const perpLengthSq = perpDx * perpDx + perpDy * perpDy;

        if (perpLengthSq === 0) return { ...p2 }; // Degenerate case

        const t = dotProduct / perpLengthSq;

        // Calculate constrained point in screen space
        return {
            x: p2.x + t * perpDx,
            y: p2.y + t * perpDy
        };
    }

    /**
     * Calculate all four points of the rectangle
     * @param {Object} p1 - Vertex 1 {x, y}
     * @param {Object} p2 - Vertex 2 {x, y}
     * @param {Object} p3 - Vertex 3 {x, y}
     * @returns {Array<Object>} - Rectangle points in screen space [{x,y}, ...]
     * @private
     */
    private _calculateRectanglePoints(p1: ScreenPoint | null, p2: ScreenPoint | null, p3: ScreenPoint | null): ScreenPoint[] {
        if (!p1 || !p2 || !p3) return [];

        const vertex1 = { x: p1.x, y: p1.y };
        const vertex2 = { x: p2.x, y: p2.y };
        const vertex3 = { x: p3.x, y: p3.y };
        const vertex4 = {
            x: vertex1.x + (vertex3.x - vertex2.x),
            y: vertex1.y + (vertex3.y - vertex2.y)
        };

        return [vertex1, vertex2, vertex3, vertex4];
    }

    /**
     * Undo last vertex
     * @private
     */
    private _undoVertex(): void {
        if (this.state.vertices.length === 0) return;

        // Don't allow undoing below 1 vertex (need at least 1 to continue drawing)
        if (this.state.vertices.length === 1) {
            return;
        }

        this.state.vertices.pop();

        // Update preview
        this._updatePreview(this.state.currentMousePos ? true : false);
        this.draw._render();
    }

    /**
     * Finish rectangle drawing
     * @private
     */
    private _finishRectangle(): void {
        if (this.state.vertices.length < 3) return;

        const p1s = this._vertexScreen(0);
        const p2s = this._vertexScreen(1);
        const p3s = this._vertexScreen(2);
        const rectangleScreenPoints = this._calculateRectanglePoints(p1s, p2s, p3s);
        if (!rectangleScreenPoints.length) return;

        const rectangleLngLat = rectangleScreenPoints
            .map(screenPt => this._screenToLngLat(screenPt));

        if (rectangleLngLat.length < 3) return;

        const ring = closeRing(rectangleLngLat);

        if (this.state.featureId !== undefined) {
            const featureId = this.state.featureId;
            if (commitHole(this.draw, featureId, ring)) {
                this._clearDrawing();
                this.draw.changeMode('direct_select', { featureId });
            } else this.state.vertices.pop();
            return;
        }

        if (!isValidDrawRing(ring)) {
            this.state.vertices.pop();
            return;
        }

        const feature: Feature<Polygon, Record<string, unknown>> = {
            type: 'Feature',
            geometry: {
                type: 'Polygon',
                coordinates: [ring]
            },
            properties: {
                shapeType: 'rectangle' // Mark as rectangle for potential special handling
            }
        };

        // Clean up preview
        this.state.rectangle = null;
        this.state.angleFeatures = [];
        this.state.edgeLengthFeatures = [];

        // Add feature
        const ids = this.draw.add(feature);
        if (logger.enabled) {
            logger.debug('DrawRectangleMode: rectangle added', ids);
        }

        // Fire create event
        this.draw.events.fire('draw.create', {
            features: [{ ...feature, id: ids[0] }]
        });

        // Switch to edit mode
        const singleFeatureMode = this.draw.options.singleFeatureMode;
        if (singleFeatureMode) {
            if (logger.enabled) {
                logger.debug('DrawRectangleMode: single feature mode, switching to direct_select');
            }
            this.draw.changeMode('direct_select', { featureId: ids[0] });
        } else {
            if (logger.enabled) {
                logger.debug('DrawRectangleMode: switching to simple_select', ids);
            }
            this.draw.changeMode('simple_select', { featureIds: ids });
        }
    }

    canCancel(): boolean {
        return true;
    }

    cancel(): boolean {
        const featureId = this.state.featureId;
        this._clearDrawing();
        this.draw._render();
        if (featureId === undefined) this.draw.changeMode('simple_select');
        else this.draw.changeMode('direct_select', { featureId });
        return true;
    }

    private _clearDrawing(): void {
        this.state.vertices = [];
        this.state.rectangle = null;
        this.state.currentMousePos = null;
        this.state.angleFeatures = [];
        this.state.edgeLengthFeatures = [];
    }

    private _prepareInputPoint(e: DrawPointerEvent): { vertex: RectangleVertex; snap: SnapTarget | null } {
        const { coordinates, snap } = resolveDrawingInput(this.draw, e, this.state.featureId);
        const raw = { x: e.point.x, y: e.point.y };
        const screen = snap?.lngLat ? this._project(coordinates) : raw;

        if (this.state.vertices.length !== 2) {
            return { vertex: { lngLat: coordinates, screen }, snap };
        }

        const constrained = this._constrainThirdPoint(screen);
        if (snap?.lngLat && this._isOnPerpendicular(screen, constrained)) {
            return { vertex: { lngLat: coordinates, screen: constrained }, snap };
        }
        // The third point has to stay on the perpendicular through the second vertex.
        const perpendicular = snap?.lngLat ? this._constrainThirdPoint(raw) : constrained;
        const lngLat = this._screenToLngLat(perpendicular);
        return { vertex: { lngLat, screen: perpendicular }, snap: null };
    }

    private _isOnPerpendicular(point: ScreenPoint, constrained = this._constrainThirdPoint(point)): boolean {
        return Math.hypot(constrained.x - point.x, constrained.y - point.y) < 1e-6;
    }

    /**
     * Convert screen point to lng/lat array
     * @param {Object} screenPoint - {x, y}
     * @returns {Array<number>} - [lng, lat]
     * @private
     */
    private _screenToLngLat(screenPoint: ScreenPoint): Position {
        const lngLat = this.map.unproject([screenPoint.x, screenPoint.y]);
        return [lngLat.lng, lngLat.lat];
    }

    /**
     * Project lngLat array [lng, lat] to screen point {x, y}
     * @param {Array<number>} lngLat
     * @returns {{x:number,y:number}|null}
     * @private
     */
    private _project(lngLat: Position): ScreenPoint {
        const projected = this.map.project([lngLat[0], lngLat[1]]);
        return { x: projected.x, y: projected.y };
    }

    /**
     * Get current screen coordinates for stored vertex by index
     * Uses canonical lngLat and current map transform
     * @param {number} index
     * @returns {{x:number,y:number}|null}
     * @private
     */
    private _vertexScreen(index: number): ScreenPoint | null {
        const v = this.state.vertices[index];
        if (!v || !v.lngLat) return null;
        return this._project(v.lngLat);
    }

    /**
     * Generate angle display features for rectangle vertices
     * @param {Array<Array<number>>} ringCoords - Ring coordinates
     * @returns {Array<Object>} - Array of angle display features
     * @private
     */
    private _generateAngleFeatures(ringCoords: Position[]): MeasurementFeature[] {
        if (!this.measurements.isAngleDisplayEnabled()) {
            return [];
        }

        if (!ringCoords || ringCoords.length < 3) {
            return [];
        }

        const angleFeatures: MeasurementFeature[] = [];
        const tolerance = this.state.angleTolerance || 5;

        // Calculate angles for each vertex
        const mapInstance = this.map;
        let screenRing: Position[] | null = null;

        if (mapInstance && typeof mapInstance.project === 'function') {
            screenRing = ringCoords.map(coord => {
                const projected = mapInstance.project({ lng: coord[0], lat: coord[1] });
                return [projected.x, projected.y];
            });
        }

        const angleOptions = screenRing ? { projectedRing: screenRing } : undefined;
        const angles = calculatePolygonAngles(ringCoords, angleOptions);

        // Create a feature for each angle
        angles.forEach((angleInfo, index) => {
            const { value, valid, point } = angleInfo;

            // For rectangles, validate that angles are approximately 90°
            const isValid = valid && Math.abs(value - 90) <= tolerance;

            // Calculate display position for the angle text
            const prevIndex = (index - 1 + angles.length) % angles.length;
            const nextIndex = (index + 1) % angles.length;
            const prevPoint = angles[prevIndex].point;
            const nextPoint = angles[nextIndex].point;

            let displayPosition: Position;

            if (screenRing && mapInstance && typeof mapInstance.unproject === 'function') {
                const prevScreen = screenRing[prevIndex];
                const currentScreen = screenRing[index];
                const nextScreen = screenRing[nextIndex];

                const displayPositionScreen = calculateAngleDisplayPosition(
                    prevScreen,
                    currentScreen,
                    nextScreen,
                    10 // Offset distance in pixels (use screen units)
                );

                const displayLngLat = mapInstance.unproject([displayPositionScreen[0], displayPositionScreen[1]]);
                displayPosition = [displayLngLat.lng, displayLngLat.lat];
            } else {
                displayPosition = calculateAngleDisplayPosition(
                    prevPoint,
                    point,
                    nextPoint,
                    10
                );
            }

            // Create angle display feature
            const angleFeature: MeasurementFeature = {
                type: 'Feature',
                id: `angle-${index}`,
                geometry: {
                    type: 'Point',
                    coordinates: displayPosition
                },
                properties: {
                    meta: 'angle',
                    angle: Math.round(value * 10) / 10, // Round to 1 decimal place
                    valid: isValid, // Use 'valid' to match the style layer
                    isValid: isValid, // Keep for backward compatibility
                    position: displayPosition,
                    vertexIndex: index,
                    vertexPosition: point
                }
            };

            angleFeatures.push(angleFeature);
        });

        return angleFeatures;
    }

    private _onMeasurementSettingsChange(): void {
        if (this.state.vertices.length > 0 || this.state.rectangle) {
            this._updatePreview(this.state.currentMousePos ? true : false);
        } else {
            this.state.angleFeatures = [];
            if (!this.measurements.isEdgeLengthDisplayEnabled()) {
                this.state.edgeLengthFeatures = [];
            }
        }

        this.draw._render();
    }

    /**
     * Generate edge length display features for a rectangle ring
     * @param {Array<Array<number>>} ring - Closed polygon ring coordinates
     * @returns {Array<Object>} Edge length display features
     * @private
     */
    private _generateEdgeLengthFeatures(ring: Position[]): MeasurementFeature[] {
        if (!ring || ring.length < 4) {
            return [];
        }

        const currentUnit = this.measurements.getEdgeLengthUnit();
        const edgeLengths = calculateEdgeLengths(ring, { unit: currentUnit, includeTotal: false });

        if (!edgeLengths || edgeLengths.length === 0) {
            return [];
        }

        const mapInstance = this.map;
        const features: MeasurementFeature[] = [];

        edgeLengths.forEach((edgeInfo) => {
            if ('type' in edgeInfo) return;
            const startPoint = ring[edgeInfo.startIndex];
            const endPoint = ring[edgeInfo.endIndex];

            if (!startPoint || !endPoint) {
                return;
            }

            let displayPosition: Position;

            if (mapInstance && typeof mapInstance.project === 'function' && typeof mapInstance.unproject === 'function') {
                const displayScreen = calculateEdgeDisplayPosition(startPoint, endPoint, {
                    offsetDistance: 0,
                    offsetAngle: 90,
                    map: {
                        project: position => mapInstance.project([position[0], position[1]]),
                        unproject: point => mapInstance.unproject([point.x, point.y])
                    }
                });

                const displayLngLat = mapInstance.unproject([displayScreen[0], displayScreen[1]]);
                displayPosition = [displayLngLat.lng, displayLngLat.lat];
            } else {
                displayPosition = calculateEdgeDisplayPosition(startPoint, endPoint, {
                    offsetDistance: 0,
                    offsetAngle: 90
                });
            }

            features.push({
                type: 'Feature',
                id: `edge-length-rectangle-${edgeInfo.index}`,
                geometry: {
                    type: 'Point',
                    coordinates: displayPosition
                },
                properties: {
                    meta: 'edge-length',
                    length: Math.round(edgeInfo.length * 10) / 10,
                    lengthInMeters: edgeInfo.lengthInMeters,
                    unit: edgeInfo.unit,
                    edgeIndex: edgeInfo.index,
                    startIndex: edgeInfo.startIndex,
                    endIndex: edgeInfo.endIndex,
                    startPoint,
                    endPoint
                }
            });
        });

        return features;
    }
}
