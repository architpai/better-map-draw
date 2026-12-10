import { pixelDistanceSquared } from '../utils/geometry.js';
import type { Geometry, Position } from 'geojson';
import type { Map, MapGeoJSONFeature } from 'maplibre-gl';
import type { DrawEngine, ScreenPoint } from '../core/types.js';

import type { SnapMode, SnapTargetOptions, SnapTargets } from '../public-types.js';

export interface SnapPluginOptions {
    getQueryLayers?: () => string[] | undefined;
    shouldIncludeFeature?: (feature: MapGeoJSONFeature) => boolean;
    defaultSnapDistance?: number;
}

interface SnapMatch {
    type: 'vertex' | 'edge' | 'offset-vertex' | 'offset-edge';
    effD2: number;
    lngLat: { lng: number; lat: number };
}

export interface SnapResult extends SnapMatch {
    feature?: MapGeoJSONFeature;
}

interface SegmentSnap {
    d2: number;
    lngLat: { lng: number; lat: number };
    proj: ScreenPoint;
    pa: ScreenPoint;
    pb: ScreenPoint;
}

interface PendingIndicator {
    lngLat: { lng: number; lat: number };
    type: string;
}

export class SnapPlugin {
    private readonly options: Required<SnapPluginOptions>;
    private map!: Map;
    private draw!: DrawEngine;
    private _pendingIndicator: PendingIndicator | null = null;
    private _lastIndicatorKey: string | null = null;
    private _indicatorRaf: number | null = null;

    constructor(options: SnapPluginOptions = {}) {
        this.options = {
            getQueryLayers: options.getQueryLayers ?? (() => undefined),
            shouldIncludeFeature: options.shouldIncludeFeature ?? (() => true),
            defaultSnapDistance: options.defaultSnapDistance ?? 12
        };
    }

    initialize(draw: DrawEngine): void {
        this.draw = draw;
        this.map = draw.map;
    }

    setIndicator(lngLat: { lng: number; lat: number } | null, targetType = 'vertex'): void {
        this._pendingIndicator = lngLat ? { lngLat: { ...lngLat }, type: targetType } : null;
        if (this._indicatorRaf !== null) return;

        this._indicatorRaf = requestAnimationFrame(() => {
            this._indicatorRaf = null;
            const pending = this._pendingIndicator;
            const key = pending ? `${pending.type}:${pending.lngLat.lng.toFixed(6)},${pending.lngLat.lat.toFixed(6)}` : 'empty';
            if (key === this._lastIndicatorKey) return;

            if (pending) {
                const label = pending.type.startsWith('offset-')
                    ? (pending.type === 'offset-vertex' ? 'O-V' : 'O-E')
                    : (pending.type === 'vertex' ? 'V' : 'E');
                this.draw.renderer.setPointOverlay('snap-indicator', {
                    type: 'Feature',
                    geometry: { type: 'Point', coordinates: [pending.lngLat.lng, pending.lngLat.lat] },
                    properties: { label }
                });
            } else {
                this.draw.renderer.setPointOverlay('snap-indicator', null);
            }
            this._lastIndicatorKey = key;
        });
    }

    clearIndicator(): void {
        this.setIndicator(null);
    }

    /**
     * Find snap target at screen point
     * @param {Object} screenPoint - {x, y}
     * @param {number} maxPx - Max snap distance in pixels
     * @param {Object} options - Additional options
     * @returns {Object|null} - {feature, type, lngLat, effD2}
     */
    findSnapTarget(
        screenPoint: ScreenPoint | [number, number],
        maxPx?: number | string,
        options: SnapTargetOptions = {},
    ): SnapResult | null {
        if (!this.map || !screenPoint) return null;

        const center = Array.isArray(screenPoint)
            ? { x: screenPoint[0], y: screenPoint[1] }
            : screenPoint;

        // Coerce maxPx to a valid number (handles strings from UI) and
        // fall back to the plugin default if it's not a valid number.
        const supplied = typeof maxPx === 'number' && !Number.isNaN(maxPx)
            ? maxPx
            : (typeof maxPx === 'string' && String(maxPx).trim() !== '' && !Number.isNaN(Number(maxPx)) ? Number(maxPx) : undefined);

        // If the caller did not supply a distance, prefer current draw.snapDistance (dynamic) over the plugin's default
        const fallback = (supplied !== undefined)
            ? supplied
            : (this.draw && typeof this.draw.snapDistance === 'number' && !Number.isNaN(this.draw.snapDistance)
                ? this.draw.snapDistance
                : this.options.defaultSnapDistance);

        const maxDist = Math.max(1, Math.round(fallback));
        const requestedMode = options.snapMode ?? this.draw.snapMode;
        const mode: SnapMode = requestedMode === 'offset' || requestedMode === 'disabled' ? requestedMode : 'normal';
        if (mode === 'disabled') return null;
        const snapTargets = (options.snapTargets ?? this.draw.snapTargets) === 'vertices' ? 'vertices' : 'all';

        const excludedIds = new Set(options.excludeFeatureIds);
        if (options.excludeFeatureId !== undefined) excludedIds.add(options.excludeFeatureId);

        let best: SnapResult | null = null;
        const consider = (geometry: Geometry, reference?: MapGeoJSONFeature): void => {
            const match = this._considerGeometry(geometry, center, maxDist, best, mode, snapTargets);
            if (match && match !== best) best = reference ? { ...match, feature: reference } : match;
        };

        if (options.layers === undefined) {
            for (const feature of this.draw.store.features.values()) {
                if (!excludedIds.has(feature.id)) consider(feature.geometry);
            }
        }

        const requestedLayers = options.layers ?? this.options.getQueryLayers() ?? [];
        for (const feature of this._queryReferences(center, maxDist, requestedLayers)) {
            if (feature.id !== undefined && excludedIds.has(feature.id)) continue;
            if (options.shouldIncludeFeature && !options.shouldIncludeFeature(feature)) continue;
            if (this.options.shouldIncludeFeature(feature)) consider(feature.geometry, feature);
        }

        return best;
    }

    private _queryReferences(center: ScreenPoint, distance: number, requestedLayers: string[]): MapGeoJSONFeature[] {
        if (requestedLayers.length === 0) return [];
        const bbox: [[number, number], [number, number]] = [
            [Math.round(center.x - distance), Math.round(center.y - distance)],
            [Math.round(center.x + distance), Math.round(center.y + distance)]
        ];
        try {
            const layers = [...new Set(requestedLayers)].filter(id => {
                const layer = this.map.getLayer(id);
                return layer && (!layer.source || !this.draw.renderer.ownsSource(layer.source));
            });
            return layers.length ? this.map.queryRenderedFeatures(bbox, { layers }) : [];
        } catch {
            // MapLibre may be between styles, while stored features are still available.
            return [];
        }
    }

    private _considerGeometry(
        geom: Geometry,
        px: ScreenPoint,
        maxDist: number,
        currentBest: SnapMatch | null,
        mode: SnapMode,
        snapTargets: SnapTargets,
    ): SnapMatch | null {
        if (!geom) return currentBest;
        const maxDistSq = maxDist * maxDist;
        let best = currentBest;

        // Handle different geometry types. NOTE: a Point feature is inherently a vertex,
        // so it always snaps — `snapTargets: 'vertices'` only suppresses the segment/edge
        // loops in the LineString/Polygon handlers.
        if (geom.type === 'Point') {
            best = this._snapToPoint(geom.coordinates, px, maxDistSq, best, mode, maxDist);
        } else if (geom.type === 'LineString') {
            best = this._snapToLineString(geom.coordinates, px, maxDistSq, best, mode, maxDist, snapTargets);
        } else if (geom.type === 'MultiLineString') {
            (geom.coordinates || []).forEach((line) => {
                best = this._snapToLineString(line, px, maxDistSq, best, mode, maxDist, snapTargets);
            });
        } else if (geom.type === 'Polygon') {
            best = this._snapToPolygon(geom.coordinates, px, maxDistSq, best, mode, maxDist, snapTargets);
        } else if (geom.type === 'MultiPolygon') {
            (geom.coordinates || []).forEach((polygon) => {
                best = this._snapToPolygon(polygon, px, maxDistSq, best, mode, maxDist, snapTargets);
            });
        }

        return best;
    }

    /**
     * Snap to point
     * @private
     */
    private _snapToPoint(
        coordinates: Position,
        px: ScreenPoint,
        maxDistSq: number,
        currentBest: SnapMatch | null,
        mode: SnapMode = 'normal',
        offsetPx = 0,
    ): SnapMatch | null {
        const projected = this._project(coordinates);
        const d2 = pixelDistanceSquared(px, projected);

        if (d2 <= maxDistSq) {
            if (!currentBest || d2 < currentBest.effD2) {
                if (mode === 'offset') {
                    const dx = px.x - projected.x;
                    const dy = px.y - projected.y;
                    const len = Math.hypot(dx, dy) || 1;
                    const offDist = Math.sqrt(maxDistSq) || offsetPx || 0;
                    const off = { x: projected.x + (dx / len) * offDist, y: projected.y + (dy / len) * offDist };
                    const offLngLat = this.map.unproject([off.x, off.y]);
                    return {
                        type: 'offset-vertex',
                        effD2: d2,
                        lngLat: { lng: offLngLat.lng, lat: offLngLat.lat }
                    };
                }
                return {
                    type: 'vertex',
                    effD2: d2,
                    lngLat: { lng: coordinates[0], lat: coordinates[1] }
                };
            }
        }

        return currentBest;
    }

    /**
     * Snap to line string
     * @private
     */
    private _snapToLineString(
        coordinates: Position[],
        px: ScreenPoint,
        maxDistSq: number,
        currentBest: SnapMatch | null,
        mode: SnapMode = 'normal',
        offsetPx = 0,
        snapTargets: SnapTargets = 'all',
    ): SnapMatch | null {
        let best = currentBest;
        const offDist = Math.sqrt(maxDistSq) || offsetPx || 0;

        // Snap to vertices
        for (let i = 0; i < coordinates.length; i++) {
            const coord = coordinates[i];
            const projected = this._project(coord);
            const d2 = pixelDistanceSquared(px, projected);

            if (d2 <= maxDistSq) {
                if (!best || d2 < best.effD2) {
                    if (mode === 'offset') {
                        const dx = px.x - projected.x;
                        const dy = px.y - projected.y;
                        const len = Math.hypot(dx, dy) || 1;
                        const off = { x: projected.x + (dx / len) * offDist, y: projected.y + (dy / len) * offDist };
                        const offLngLat = this.map.unproject([off.x, off.y]);
                        best = {
                            type: 'offset-vertex',
                            effD2: d2,
                            lngLat: { lng: offLngLat.lng, lat: offLngLat.lat }
                        };
                    } else {
                        best = {
                            type: 'vertex',
                            effD2: d2,
                            lngLat: { lng: coord[0], lat: coord[1] }
                        };
                    }
                }
            }
        }

        // Snap to edges — suppressed under vertex-only (snapTargets === 'vertices').
        for (let i = 0; snapTargets !== 'vertices' && i < coordinates.length - 1; i++) {
            const a = coordinates[i];
            const b = coordinates[i + 1];
            const edgeSnap = this._snapToSegment(a, b, px, maxDistSq);

            if (edgeSnap) {
                // Apply penalty to edges (prefer vertices)
                const eff = edgeSnap.d2 * 1.15;
                if (!best || eff < best.effD2) {
                    if (mode === 'offset') {
                        const pa = edgeSnap.pa;
                        const pb = edgeSnap.pb;
                        const proj = edgeSnap.proj;
                        const vx = pb.x - pa.x;
                        const vy = pb.y - pa.y;
                        // Perpendicular vector
                        const pxv = -vy;
                        const pyv = vx;
                        const plen = Math.hypot(pxv, pyv) || 1;
                        // Choose side closer to the cursor
                        const dot = (pxv * (px.x - proj.x)) + (pyv * (px.y - proj.y));
                        const sign = dot >= 0 ? 1 : -1;
                        const off = { x: proj.x + sign * (pxv / plen) * offDist, y: proj.y + sign * (pyv / plen) * offDist };
                        const offLngLat = this.map.unproject([off.x, off.y]);
                        best = {
                            type: 'offset-edge',
                            effD2: eff,
                            lngLat: { lng: offLngLat.lng, lat: offLngLat.lat }
                        };
                    } else {
                        best = {
                            type: 'edge',
                            effD2: eff,
                            lngLat: edgeSnap.lngLat
                        };
                    }
                }
            }
        }

        return best;
    }

    /**
     * Snap to polygon
     * @private
     */
    private _snapToPolygon(
        coordinates: Position[][],
        px: ScreenPoint,
        maxDistSq: number,
        currentBest: SnapMatch | null,
        mode: SnapMode = 'normal',
        offsetPx = 0,
        snapTargets: SnapTargets = 'all',
    ): SnapMatch | null {
        let best = currentBest;
        const rings = coordinates || [];
        const outer = rings[0] || [];
        const offDist = Math.sqrt(maxDistSq) || offsetPx || 0;
        const vertexCount = Math.max(0, outer.length - 1);
        const projectedOuter = outer.map((coord) => this._project(coord));
        const centroid = this._computeProjectedCentroid(projectedOuter, vertexCount);

        // Snap to vertices
        for (let i = 0; i < outer.length - 1; i++) {
            const coord = outer[i];
            const projected = projectedOuter[i];
            const d2 = pixelDistanceSquared(px, projected);

            if (d2 <= maxDistSq) {
                if (!best || d2 < best.effD2) {
                    if (mode === 'offset') {
                        // Build two outward offset candidates (one per adjacent edge) based on ring orientation
                        const prevIdx = (i - 1 + outer.length - 1) % (outer.length - 1);
                        const nextIdx = (i + 1) % (outer.length - 1);
                        const pPrev = projectedOuter[prevIdx];
                        const pNext = projectedOuter[nextIdx];

                        // Edge1 normal (ensure it points away from centroid)
                        let t1x = projected.x - pPrev.x;
                        let t1y = projected.y - pPrev.y;
                        let t1len = Math.hypot(t1x, t1y) || 1;
                        t1x /= t1len; t1y /= t1len;
                        let n1x = -t1y;
                        let n1y = t1x;
                        if (((n1x * (centroid.x - projected.x)) + (n1y * (centroid.y - projected.y))) > 0) {
                            n1x = -n1x; n1y = -n1y;
                        }
                        const n1Len = Math.hypot(n1x, n1y) || 1;
                        n1x /= n1Len; n1y /= n1Len;

                        // Edge2 normal
                        let t2x = pNext.x - projected.x;
                        let t2y = pNext.y - projected.y;
                        let t2len = Math.hypot(t2x, t2y) || 1;
                        t2x /= t2len; t2y /= t2len;
                        let n2x = -t2y;
                        let n2y = t2x;
                        if (((n2x * (centroid.x - projected.x)) + (n2y * (centroid.y - projected.y))) > 0) {
                            n2x = -n2x; n2y = -n2y;
                        }
                        const n2Len = Math.hypot(n2x, n2y) || 1;
                        n2x /= n2Len; n2y /= n2Len;

                        const candidates = [
                            { x: projected.x + n1x * offDist, y: projected.y + n1y * offDist },
                            { x: projected.x + n2x * offDist, y: projected.y + n2y * offDist }
                        ];

                        for (const candidate of candidates) {
                            const candD2 = pixelDistanceSquared(px, candidate);
                            if (!best || candD2 < best.effD2) {
                                const offLngLat = this.map.unproject([candidate.x, candidate.y]);
                                best = {
                                    type: 'offset-vertex',
                                    effD2: candD2,
                                    lngLat: { lng: offLngLat.lng, lat: offLngLat.lat }
                                };
                            }
                        }
                    } else {
                        best = {
                            type: 'vertex',
                            effD2: d2,
                            lngLat: { lng: coord[0], lat: coord[1] }
                        };
                    }
                }
            }
        }

        // Snap to edges — suppressed under vertex-only (snapTargets === 'vertices').
        for (let i = 0; snapTargets !== 'vertices' && i < outer.length - 1; i++) {
            const a = outer[i];
            const b = outer[i + 1];
            const edgeSnap = this._snapToSegment(a, b, px, maxDistSq);

            if (edgeSnap) {
                const eff = edgeSnap.d2 * 1.15;
                if (!best || eff < best.effD2) {
                    if (mode === 'offset') {
                        const pa = edgeSnap.pa;
                        const pb = edgeSnap.pb;
                        const proj = edgeSnap.proj;
                        const vx = pb.x - pa.x;
                        const vy = pb.y - pa.y;
                        const pxv = -vy;
                        const pyv = vx;
                        const plen = Math.hypot(pxv, pyv) || 1;
                        let nx = pxv / plen;
                        let ny = pyv / plen;
                        if (((nx * (centroid.x - proj.x)) + (ny * (centroid.y - proj.y))) > 0) {
                            nx = -nx; ny = -ny;
                        }
                        const off = { x: proj.x + nx * offDist, y: proj.y + ny * offDist };
                        const offLngLat = this.map.unproject([off.x, off.y]);
                        best = {
                            type: 'offset-edge',
                            effD2: eff,
                            lngLat: { lng: offLngLat.lng, lat: offLngLat.lat }
                        };
                    } else {
                        best = {
                            type: 'edge',
                            effD2: eff,
                            lngLat: edgeSnap.lngLat
                        };
                    }
                }
            }
        }

        return best;
    }

    /**
     * Snap to line segment
     * @private
     */
    private _snapToSegment(a: Position, b: Position, px: ScreenPoint, maxDistSq: number): SegmentSnap | null {
        if (!Array.isArray(a) || !Array.isArray(b)) return null;

        const pa = this._project(a);
        const pb = this._project(b);

        const vx = pb.x - pa.x;
        const vy = pb.y - pa.y;
        const wx = px.x - pa.x;
        const wy = px.y - pa.y;

        const segLen2 = vx * vx + vy * vy;
        if (segLen2 === 0) return null;

        // Project point onto segment: use dot product (wx*vx + wy*vy)
        const t = Math.max(0, Math.min(1, (wx * vx + wy * vy) / segLen2));
        const proj = { x: pa.x + t * vx, y: pa.y + t * vy };
        const d2 = pixelDistanceSquared(px, proj);

        if (d2 <= maxDistSq) {
            const lngLat = this.map.unproject([proj.x, proj.y]);
            return {
                d2,
                lngLat: { lng: lngLat.lng, lat: lngLat.lat },
                proj,
                pa,
                pb
            };
        }

        return null;
    }

    private _computeProjectedCentroid(projected: ScreenPoint[], vertexCount: number): ScreenPoint {
        if (!projected || vertexCount < 3) {
            const fallback = projected && projected[0] ? projected[0] : { x: 0, y: 0 };
            return { x: fallback.x, y: fallback.y };
        }
        let area = 0;
        let cx = 0;
        let cy = 0;
        for (let i = 0; i < vertexCount; i++) {
            const p1 = projected[i];
            const p2 = projected[(i + 1) % vertexCount];
            const cross = (p1.x * p2.y) - (p2.x * p1.y);
            area += cross;
            cx += (p1.x + p2.x) * cross;
            cy += (p1.y + p2.y) * cross;
        }
        area *= 0.5;
        if (Math.abs(area) < 1e-10) {
            // Degenerate polygon: fallback to simple average
            let avgX = 0, avgY = 0;
            for (let i = 0; i < vertexCount; i++) {
                avgX += projected[i].x;
                avgY += projected[i].y;
            }
            return { x: avgX / vertexCount, y: avgY / vertexCount };
        }
        cx /= (6 * area);
        cy /= (6 * area);
        return { x: cx, y: cy };
    }

    /**
     * Clean up plugin
     */
    private _project(position: Position): ScreenPoint {
        return this.map.project([position[0], position[1]]);
    }

    destroy(): void {
        if (this._indicatorRaf !== null) cancelAnimationFrame(this._indicatorRaf);
        this._indicatorRaf = null;
        this._pendingIndicator = null;
        this._lastIndicatorKey = null;
    }
}
