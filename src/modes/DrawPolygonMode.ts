import { BaseMode } from './BaseMode.js';
import { resolveDrawingInput, showDrawingPreview, showDrawingSnap } from './drawingSnap.js';
import { closeRing, isValidDrawRing, calculatePolygonAngles, calculateAngleDisplayPosition, calculateEdgeLengths, calculateEdgeDisplayPosition, calculateGeodesicDistance } from '../utils/geometry.js';
import logger from '../core/logger.js';
import type { Feature, LineString, Point, Polygon, Position } from 'geojson';
import type { FeatureId } from '../core/FeatureStore.js';
import type { DrawFeature, DrawPointerEvent } from '../core/types.js';

type PolygonPreview = Feature<Polygon | LineString | Point, Record<string, unknown>>;
type MeasurementFeature = Feature<Point, Record<string, unknown>>;

export interface DrawPolygonState {
    polygon: PolygonPreview | null;
    vertices: Position[];
    currentMousePos: Position | null;
    angleFeatures: MeasurementFeature[];
    edgeLengthFeatures: MeasurementFeature[];
    featureId?: FeatureId;
}

export class DrawPolygonMode extends BaseMode<DrawPolygonState> {
    private _previewFrame: number | null = null;

    onSetup(_opts: Record<string, unknown> = {}): DrawPolygonState {
        this.state = {
            polygon: null,
            vertices: [], // Clicked vertices
            currentMousePos: null, // Live preview position
            angleFeatures: [], // Angle display features
            edgeLengthFeatures: [] // Edge length display features
        };

        return this.state;
    }

    onStop(): void {
        if (this._previewFrame !== null) {
            cancelAnimationFrame(this._previewFrame);
            this._previewFrame = null;
        }

        showDrawingSnap(this.draw, null);
    }

    onMeasurementOptionsChange(): void {
        this._onMeasurementSettingsChange();
    }

    /**
     * Handle measurement settings changes
     * @private
     */
    private _onMeasurementSettingsChange(): void {
        // Re-render when settings change to update display
        if (this.state.vertices.length > 0) {
            this._updatePreview(this.state.currentMousePos ? true : false);
            this.draw._render();
        }
    }


    onClick(e: DrawPointerEvent): void {
        const { coordinates, snap } = resolveDrawingInput(this.draw, e, this.state.featureId);
        const vertices = this.state.vertices;
        const previous = vertices[vertices.length - 1];
        if (previous && previous[0] === coordinates[0] && previous[1] === coordinates[1]) return;
        // The editor closes the ring on finish. A click back on the start is not another vertex.
        if (vertices.length && vertices[0][0] === coordinates[0] && vertices[0][1] === coordinates[1]) return;
        vertices.push(coordinates);
        this.state.currentMousePos = null;
        showDrawingPreview(this.draw, coordinates, snap);
        this._updatePreview();
        this.draw._render();
    }

    onMouseMove(e: DrawPointerEvent): void {
        const { coordinates, snap } = resolveDrawingInput(this.draw, e, this.state.featureId);
        this.state.currentMousePos = coordinates;
        showDrawingPreview(this.draw, coordinates, snap, { replayPreview: () => this.onMouseMove(e) });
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
        if (this.canFinish()) this.finish();
        else this.cancel();
    }

    onKeyDown(e: KeyboardEvent): void {
        const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform);
        const isUndoKey = isMac
            ? (e.metaKey && e.key === 'Backspace')
            : (e.key === 'Delete');

        const isPlainBackspace = e.key === 'Backspace' &&
            !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;

        // Block plain backspace from finishing polygon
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
    }

    toDisplayFeatures(): DrawFeature[] {
        const features: DrawFeature[] = [];

        // Add the polygon/line/point preview
        if (this.state.polygon) {
            features.push({
                ...this.state.polygon,
                properties: {
                    ...this.state.polygon.properties,
                    active: 'true'
                }
            });
        }

        // Add angle display features
        if (this.state.angleFeatures && this.state.angleFeatures.length > 0) {
            if (logger.enabled) {
                logger.debug('DrawPolygonMode.toDisplayFeatures: Adding', this.state.angleFeatures.length, 'angle features');
                this.state.angleFeatures.forEach((angle, i) => {
                    logger.debug(`  Angle ${i}:`, angle.properties);
                });
            }
            features.push(...this.state.angleFeatures);
        } else {
            if (logger.enabled) {
                logger.debug('DrawPolygonMode.toDisplayFeatures: No angle features to display');
            }
        }

        // Add edge length display features
        if (this.state.edgeLengthFeatures && this.state.edgeLengthFeatures.length > 0) {
            if (logger.enabled) {
                logger.debug('DrawPolygonMode.toDisplayFeatures: Adding', this.state.edgeLengthFeatures.length, 'edge length features');
                this.state.edgeLengthFeatures.forEach((edge, i) => {
                    logger.debug(`  Edge ${i}:`, edge.properties);
                });
            }
            features.push(...this.state.edgeLengthFeatures);
        } else {
            if (logger.enabled) {
                logger.debug('DrawPolygonMode.toDisplayFeatures: No edge length features to display');
            }
        }

        return features;
    }

    /**
     * Update preview polygon
     * @param {boolean} includeMouse - Include mouse position in preview
     * @private
     */
    protected _updatePreview(includeMouse = false): void {
        const vertices = this.state.vertices;

        if (vertices.length === 0) {
            this.state.polygon = null;
            this.state.angleFeatures = [];
            this.state.edgeLengthFeatures = [];
            return;
        }

        let coords = [...vertices];

        // Add mouse position for live preview
        if (includeMouse && this.state.currentMousePos && vertices.length >= 1) {
            coords.push(this.state.currentMousePos);
        }

        // Create geometry based on point count
        if (coords.length >= 3) {
            // Create polygon
            const ring = closeRing(coords);
            this.state.polygon = {
                type: 'Feature',
                id: 'preview-polygon',
                geometry: {
                    type: 'Polygon',
                    coordinates: [ring]
                },
                properties: {}
            };

            // Calculate and generate angle features only if enabled
            this.state.angleFeatures = this.measurements.isAngleDisplayEnabled()
                ? this._generateAngleFeatures(ring)
                : [];

            // Calculate and generate edge length features only if enabled
            this.state.edgeLengthFeatures = this.measurements.isEdgeLengthDisplayEnabled()
                ? this._generateEdgeLengthFeatures(ring)
                : [];
        } else if (coords.length === 2) {
            // Show line for 2 points
            this.state.polygon = {
                type: 'Feature',
                id: 'preview-polygon',
                geometry: {
                    type: 'LineString',
                    coordinates: coords
                },
                properties: {}
            };

            // No angle display for two-point lines
            this.state.angleFeatures = [];

            if (this.measurements.isEdgeLengthDisplayEnabled()) {
                const startPoint = coords[0];
                const endPoint = coords[1];

                if (Array.isArray(startPoint) && Array.isArray(endPoint)) {
                    const mapInstance = this.map;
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

                    const lengthInMeters = calculateGeodesicDistance(startPoint, endPoint);
                    const unit = this.measurements.getEdgeLengthUnit();
                    const lengthInUnit = this.measurements.convertLength(lengthInMeters, unit);

                    this.state.edgeLengthFeatures = [{
                        type: 'Feature',
                        id: 'edge-length-preview-line',
                        geometry: {
                            type: 'Point',
                            coordinates: displayPosition
                        },
                        properties: {
                            meta: 'edge-length',
                            length: Math.round(lengthInUnit * 10) / 10,
                            lengthInMeters,
                            unit,
                            edgeIndex: 0,
                            startIndex: 0,
                            endIndex: 1,
                            startPoint,
                            endPoint
                        }
                    }];
                } else {
                    this.state.edgeLengthFeatures = [];
                }
            } else {
                this.state.edgeLengthFeatures = [];
            }
        } else if (coords.length === 1) {
            // Show point for 1 point
            this.state.polygon = {
                type: 'Feature',
                id: 'preview-polygon',
                geometry: {
                    type: 'Point',
                    coordinates: coords[0]
                },
                properties: {}
            };

            // Clear angle and edge length features for points
            this.state.angleFeatures = [];
            this.state.edgeLengthFeatures = [];
        }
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

    canFinish(): boolean {
        return this.state.vertices.length >= 3;
    }

    canCancel(): boolean {
        return true;
    }

    finish(): boolean {
        if (!this.canFinish()) return false;

        // Create final polygon
        const ring = closeRing(this.state.vertices);
        if (!isValidDrawRing(ring)) return false;
        const feature: Feature<Polygon, Record<string, unknown>> = {
            type: 'Feature',
            geometry: {
                type: 'Polygon',
                coordinates: [ring]
            },
            properties: {}
        };

        // Clean up preview
        this.state.polygon = null;
        this.state.angleFeatures = [];
        this.state.edgeLengthFeatures = [];

        // Add feature
        const ids = this.draw.add(feature);
        if (logger.enabled) {
            logger.debug('DrawPolygonMode: feature added', ids);
        }

        // Fire create event
        this.draw.events.fire('draw.create', {
            features: [{ ...feature, id: ids[0] }]
        });

        // Switch to edit mode
        // In single feature mode, go directly to direct_select for immediate editing
        // Otherwise, go to simple_select and user needs to click to edit
        const singleFeatureMode = this.draw.options.singleFeatureMode;
        if (singleFeatureMode) {
            if (logger.enabled) {
                logger.debug('DrawPolygonMode: single feature mode, switching to direct_select');
            }
            this.draw.changeMode('direct_select', { featureId: ids[0] });
        } else {
            if (logger.enabled) {
                logger.debug('DrawPolygonMode: switching to simple_select', ids);
            }
            this.draw.changeMode('simple_select', { featureIds: ids });
        }
        if (logger.enabled) {
            logger.debug('DrawPolygonMode: current mode', this.draw.getMode());
        }
        return true;
    }

    cancel(): boolean {
        this.state.vertices = [];
        this.state.polygon = null;
        this.state.currentMousePos = null;
        this.state.angleFeatures = [];
        this.state.edgeLengthFeatures = [];

        this.draw._render();

        // Exit drawing mode
        this.draw.changeMode('simple_select');
        return true;
    }

    /**
     * Generate angle display features for a polygon ring
     * @param {Array<Array<number>>} ring - Polygon ring coordinates
     * @returns {Array<Object>} - Array of angle display features
     * @private
     */
    private _generateAngleFeatures(ring: Position[]): MeasurementFeature[] {
        if (logger.enabled) {
            logger.debug('DrawPolygonMode._generateAngleFeatures called with ring length:', ring ? ring.length : 'null');
        }

        if (!ring || ring.length < 3) {
            if (logger.enabled) {
                logger.debug('DrawPolygonMode._generateAngleFeatures: Ring too short, returning empty array');
            }
            return [];
        }

        const angleFeatures: MeasurementFeature[] = [];

        // Handle closed rings properly by ensuring we work with the effective ring
        const pointCount = ring.length;
        const isClosed = ring[0][0] === ring[pointCount - 1][0] &&
            ring[0][1] === ring[pointCount - 1][1];

        // Use the effective ring (without duplicate closing point) for angle calculation
        const effectiveRing = isClosed ? ring.slice(0, -1) : ring;
        const effectiveCount = effectiveRing.length;

        if (logger.enabled) {
            logger.debug('DrawPolygonMode._generateAngleFeatures: Ring is closed:', isClosed, 'effective count:', effectiveCount);
        }

        const mapInstance = this.map;
        let screenRing: Position[] | null = null;

        if (mapInstance && typeof mapInstance.project === 'function') {
            screenRing = effectiveRing.map(coord => {
                const projected = mapInstance.project({ lng: coord[0], lat: coord[1] });
                return [projected.x, projected.y];
            });
        }

        // Calculate angles using the effective ring (projecting to screen when possible)
        const angleOptions = screenRing ? { projectedRing: screenRing } : undefined;
        const angles = calculatePolygonAngles(effectiveRing, angleOptions);

        if (logger.enabled) {
            logger.debug('DrawPolygonMode._generateAngleFeatures: Calculated', angles.length, 'angles');
            angles.forEach((angle, i) => {
                logger.debug(`  Angle ${i}:`, { index: angle.index, value: angle.value, type: angle.type, valid: angle.valid });
            });
        }

        angles.forEach((angleInfo) => {
            if (!angleInfo.valid) {
                if (logger.enabled) {
                    logger.debug(`  Skipping invalid angle at index ${angleInfo.index}`);
                }
                return; // Skip invalid angles
            }

            // Get the three points that form this angle from the effective ring
            const prevIndex = (angleInfo.index - 1 + effectiveCount) % effectiveCount;
            const nextIndex = (angleInfo.index + 1) % effectiveCount;

            const prevPoint = effectiveRing[prevIndex];
            const currentPoint = effectiveRing[angleInfo.index];
            const nextPoint = effectiveRing[nextIndex];

            let displayPosition;

            if (screenRing && mapInstance && typeof mapInstance.unproject === 'function') {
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

                const displayLngLat = mapInstance.unproject([displayScreen[0], displayScreen[1]]);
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

            // Create angle display feature with unique ID
            const angleFeature: MeasurementFeature = {
                type: 'Feature',
                id: `angle-${angleInfo.index}`,
                geometry: {
                    type: 'Point',
                    coordinates: displayPosition
                },
                properties: {
                    meta: 'angle',
                    angle: Math.round(angleInfo.value * 10) / 10, // Round to 1 decimal place
                    angleType: angleInfo.type,
                    isValid: angleInfo.valid,
                    vertexIndex: angleInfo.index,
                    vertexPosition: currentPoint
                }
            };

            angleFeatures.push(angleFeature);

            if (logger.enabled) {
                logger.debug(`  Created angle feature ${angleInfo.index}:`, angleFeature.properties);
            }
        });

        if (logger.enabled) {
            logger.debug('DrawPolygonMode._generateAngleFeatures: Returning', angleFeatures.length, 'angle features');
        }

        return angleFeatures;
    }

    /**
     * Generate edge length display features for a polygon ring
     * @param {Array<Array<number>>} ring - Polygon ring coordinates
     * @returns {Array<Object>} - Array of edge length display features
     * @private
     */
    private _generateEdgeLengthFeatures(ring: Position[]): MeasurementFeature[] {
        if (logger.enabled) {
            logger.debug('DrawPolygonMode._generateEdgeLengthFeatures called with ring length:', ring ? ring.length : 'null');
        }

        if (!ring || ring.length < 2) {
            if (logger.enabled) {
                logger.debug('DrawPolygonMode._generateEdgeLengthFeatures: Ring too short, returning empty array');
            }
            return [];
        }

        const edgeLengthFeatures: MeasurementFeature[] = [];

        // Handle closed rings properly by ensuring we work with the effective ring
        const pointCount = ring.length;
        const isClosed = ring[0][0] === ring[pointCount - 1][0] &&
            ring[0][1] === ring[pointCount - 1][1];

        // Use the effective ring (without duplicate closing point) for edge calculation
        const effectiveRing = isClosed ? ring.slice(0, -1) : ring;
        const effectiveCount = effectiveRing.length;

        if (logger.enabled) {
            logger.debug('DrawPolygonMode._generateEdgeLengthFeatures: Ring is closed:', isClosed, 'effective count:', effectiveCount);
        }

        // Calculate edge lengths using the effective ring and current unit setting
        const currentUnit = this.measurements.getEdgeLengthUnit();
        const edgeLengths = calculateEdgeLengths(ring, { unit: currentUnit, includeTotal: false });

        if (logger.enabled) {
            logger.debug('DrawPolygonMode._generateEdgeLengthFeatures: Calculated', edgeLengths.length, 'edge lengths');
            edgeLengths.forEach((edge, i) => {
                if ('type' in edge) return;
                logger.debug(`  Edge ${i}:`, { index: edge.index, length: edge.length, unit: edge.unit });
            });
        }

        edgeLengths.forEach((edgeInfo) => {
            if ('type' in edgeInfo) return;
            // Get the start and end points for this edge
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

            // Create edge length display feature with unique ID
            const edgeLengthFeature: MeasurementFeature = {
                type: 'Feature',
                id: `edge-length-${edgeInfo.index}`,
                geometry: {
                    type: 'Point',
                    coordinates: displayPosition
                },
                properties: {
                    meta: 'edge-length',
                    length: Math.round(edgeInfo.length * 10) / 10, // Round to 1 decimal place
                    lengthInMeters: edgeInfo.lengthInMeters,
                    unit: edgeInfo.unit,
                    edgeIndex: edgeInfo.index,
                    startIndex: edgeInfo.startIndex,
                    endIndex: edgeInfo.endIndex,
                    startPoint: startPoint,
                    endPoint: endPoint
                }
            };

            edgeLengthFeatures.push(edgeLengthFeature);

            if (logger.enabled) {
                logger.debug(`  Created edge length feature ${edgeInfo.index}:`, edgeLengthFeature.properties);
            }
        });

        if (logger.enabled) {
            logger.debug('DrawPolygonMode._generateEdgeLengthFeatures: Returning', edgeLengthFeatures.length, 'edge length features');
        }

        return edgeLengthFeatures;
    }
}
