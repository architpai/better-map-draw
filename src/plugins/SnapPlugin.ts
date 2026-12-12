import { pixelDistanceSquared } from '../utils/geometry.js';
import { circleCenters } from '../utils/resizableShape.js';
import { closestScreenPointOnSegment, SNAP_EDGE_DISTANCE_WEIGHT, snapRadius } from '../utils/snapGeometry.js';
import { nearestGridNode, type SnapGrid } from '../utils/snapGrid.js';
import type { FeatureCollection, Geometry, Position } from 'geojson';
import type { Map, MapGeoJSONFeature, MapSourceDataEvent } from 'maplibre-gl';
import type { DrawEngine, ScreenPoint, SnapIndicatorFilter, SnapIndicatorOptions, SnapTarget } from '../core/types.js';

import type { SnapMode, SnapTargetOptions, SnapTargets } from '../public-types.js';

export interface SnapPluginOptions {
    getQueryLayers?: () => string[] | undefined;
    getReferenceFeatures?: () => FeatureCollection<Geometry | null> | null;
    getIntersectionsEnabled?: () => boolean;
    getGrid?: () => SnapGrid | null;
    shouldIncludeFeature?: (feature: MapGeoJSONFeature) => boolean;
    defaultSnapDistance?: number;
}

interface SnapMatch {
    type: 'vertex' | 'edge' | 'intersection' | 'grid' | 'offset-vertex' | 'offset-edge';
    effD2: number;
    lngLat: { lng: number; lat: number };
}

export interface SnapResult extends SnapMatch {
    feature?: MapGeoJSONFeature;
}

interface ProjectedSegment {
    pa: ScreenPoint;
    pb: ScreenPoint;
}

interface SegmentSnap extends ProjectedSegment {
    d2: number;
    lngLat: { lng: number; lat: number };
    proj: ScreenPoint;
}

interface IntersectionCandidates {
    segments: ProjectedSegment[];
    vertex: SnapResult | null;
}

interface SnapSearch {
    point: ScreenPoint;
    distance: number;
    distanceSq: number;
    mode: 'normal' | 'offset';
    targets: SnapTargets;
    intersections?: IntersectionCandidates;
}

interface PendingIndicator {
    lngLat: { lng: number; lat: number };
    type: string;
}

interface PreviewQuery {
    point: ScreenPoint;
    options: SnapTargetOptions;
    acceptsPosition?: SnapIndicatorFilter;
}

function oppositeSides(a: number, b: number): boolean {
    return (a < 0 && b > 0) || (a > 0 && b < 0);
}

function properIntersection(first: ProjectedSegment, second: ProjectedSegment): ScreenPoint | null {
    const { pa: a, pb: b } = first;
    const { pa: c, pb: d } = second;
    const abx = b.x - a.x, aby = b.y - a.y;
    const cdx = d.x - c.x, cdy = d.y - c.y;
    const sideC = abx * (c.y - a.y) - aby * (c.x - a.x);
    const sideD = abx * (d.y - a.y) - aby * (d.x - a.x);
    if (!oppositeSides(sideC, sideD)) return null;

    const sideA = cdx * (a.y - c.y) - cdy * (a.x - c.x);
    const sideB = cdx * (b.y - c.y) - cdy * (b.x - c.x);
    if (!oppositeSides(sideA, sideB)) return null;

    const t = sideA / (sideA - sideB);
    return { x: a.x + t * abx, y: a.y + t * aby };
}

function closestIntersection(segments: ProjectedSegment[], point: ScreenPoint, radiusSq: number): { point: ScreenPoint; d2: number } | null {
    let best: { point: ScreenPoint; d2: number } | null = null;
    for (let i = 0; i < segments.length; i++) {
        for (let j = i + 1; j < segments.length; j++) {
            const crossing = properIntersection(segments[i], segments[j]);
            if (!crossing) continue;
            const d2 = pixelDistanceSquared(point, crossing);
            if (d2 <= radiusSq && (!best || d2 < best.d2)) best = { point: crossing, d2 };
        }
    }
    return best;
}

export class SnapPlugin {
    private readonly options: Required<SnapPluginOptions>;
    private map!: Map;
    private draw!: DrawEngine;
    private _pendingIndicator: PendingIndicator | null = null;
    private _lastIndicatorKey: string | null = null;
    private _indicatorRaf: number | null = null;
    private _previewQueries?: WeakMap<SnapTarget, PreviewQuery>;
    private _indicatorPreview?: PreviewQuery | (() => void);
    private _listeningForChanges = false;
    private _needsRefresh = false;

    constructor(options: SnapPluginOptions = {}) {
        this.options = {
            getQueryLayers: options.getQueryLayers ?? (() => undefined),
            getReferenceFeatures: options.getReferenceFeatures ?? (() => null),
            getIntersectionsEnabled: options.getIntersectionsEnabled ?? (() => false),
            getGrid: options.getGrid ?? (() => null),
            shouldIncludeFeature: options.shouldIncludeFeature ?? (() => true),
            defaultSnapDistance: options.defaultSnapDistance ?? 12
        };
    }

    initialize(draw: DrawEngine): void {
        this.draw = draw;
        this.map = draw.map;
    }

    setIndicator(lngLat: { lng: number; lat: number } | null, targetType = 'vertex'): void {
        this._updateIndicator(lngLat, targetType);
    }

    setTargetIndicator(target: SnapTarget | null, { acceptsPosition, replayPreview }: SnapIndicatorOptions = {}): void {
        const query = !replayPreview && target ? this._previewQueries?.get(target) : undefined;
        const preview = replayPreview ?? (query && acceptsPosition ? { ...query, acceptsPosition } : query);
        this._updateIndicator(target?.lngLat ?? null, target?.type, preview);
    }

    private _updateIndicator(lngLat: { lng: number; lat: number } | null, type = 'vertex', preview?: PreviewQuery | (() => void)): void {
        this._trackIndicatorPreview(preview);
        this._pendingIndicator = lngLat ? { lngLat: { ...lngLat }, type } : null;
        this._scheduleIndicator();
    }

    readonly refreshIndicator = (): boolean => {
        if (!this._indicatorPreview) return false;
        this._needsRefresh = true;
        this._scheduleIndicator();
        return true;
    };

    private readonly _onSourceData = ({ sourceId }: MapSourceDataEvent): void => {
        const preview = this._indicatorPreview;
        if (!preview || this.draw.renderer.ownsSource(sourceId)) return;
        const layers = (typeof preview === 'function' ? undefined : preview.options.layers) ?? this.options.getQueryLayers() ?? [];
        try {
            if (layers.some(id => this.map.getLayer(id)?.source === sourceId)) this.refreshIndicator();
        } catch {
            // The style may be between replacements. Style data will trigger a refresh.
        }
    };

    private _trackIndicatorPreview(preview?: PreviewQuery | (() => void)): void {
        this._indicatorPreview = preview;
        this._needsRefresh = false;
        this._syncIndicatorListeners();
    }

    private _syncIndicatorListeners(): void {
        const listen = Boolean(this._indicatorPreview) && this.draw.snapMode === 'normal' &&
            (this.options.getGrid() !== null || (this.options.getIntersectionsEnabled() && this.draw.snapTargets === 'all'));
        if (listen === this._listeningForChanges) return;
        this._listeningForChanges = listen;
        if (listen) {
            this.map.on('styledata', this.refreshIndicator);
            this.map.on('sourcedata', this._onSourceData);
        } else {
            this.map.off('styledata', this.refreshIndicator);
            this.map.off('sourcedata', this._onSourceData);
        }
    }

    private _scheduleIndicator(): void {
        if (this._indicatorRaf !== null) return;

        this._indicatorRaf = requestAnimationFrame(() => {
            const preview = this._indicatorPreview;
            try {
                if (this._needsRefresh && preview) {
                    this._needsRefresh = false;
                    if (typeof preview === 'function') {
                        preview();
                    } else {
                        const { point, options, acceptsPosition } = preview;
                        // Keep the pointer and candidate filters, and apply the editor's current settings.
                        const match = this.findSnapTarget(point, undefined, { ...options, snapMode: undefined, snapTargets: undefined });
                        this._pendingIndicator = match && (!acceptsPosition || acceptsPosition(match.lngLat))
                            ? { lngLat: match.lngLat, type: match.type }
                            : null;
                    }
                    this._syncIndicatorListeners();
                }
            } finally {
                this._indicatorRaf = null;
            }
            const pending = this._pendingIndicator;
            const key = pending ? `${pending.type}:${pending.lngLat.lng},${pending.lngLat.lat}` : 'empty';
            if (key === this._lastIndicatorKey) return;

            if (pending) {
                const label = pending.type === 'grid' ? 'G' : pending.type === 'intersection' ? 'I' : pending.type.startsWith('offset-')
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
        if (!Number.isFinite(center.x) || !Number.isFinite(center.y)) return null;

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

        const maxDist = snapRadius(fallback);
        const requestedMode = options.snapMode ?? this.draw.snapMode;
        const mode: SnapMode = requestedMode === 'offset' || requestedMode === 'disabled' ? requestedMode : 'normal';
        if (mode === 'disabled') return null;
        const snapTargets = (options.snapTargets ?? this.draw.snapTargets) === 'vertices' ? 'vertices' : 'all';
        const intersections: IntersectionCandidates | undefined = mode === 'normal' && snapTargets === 'all' && this.options.getIntersectionsEnabled()
            ? { segments: [], vertex: null }
            : undefined;
        const search: SnapSearch = { point: center, distance: maxDist, distanceSq: maxDist * maxDist, mode, targets: snapTargets, intersections };

        const excludedIds = new Set(options.excludeFeatureIds);
        if (options.excludeFeatureId !== undefined) excludedIds.add(options.excludeFeatureId);

        let best: SnapResult | null = null;
        const consider = (geometry: Geometry | null, reference?: MapGeoJSONFeature): void => {
            const priorVertex = intersections?.vertex;
            const match = this._considerGeometry(geometry, search, best);
            if (match && match !== best) best = reference ? { ...match, feature: reference } : match;
            if (reference && intersections?.vertex && intersections.vertex !== priorVertex) {
                intersections.vertex = { ...intersections.vertex, feature: reference };
            }
        };

        if (options.layers === undefined) {
            for (const feature of this.draw.store.features.values()) {
                if (excludedIds.has(feature.id)) continue;
                consider(feature.geometry);
                for (const coordinates of circleCenters(feature)) consider({ type: 'Point', coordinates });
            }
            const references = this.options.getReferenceFeatures();
            if (references) {
                for (const feature of references.features) {
                    if (feature.id !== undefined && excludedIds.has(feature.id)) continue;
                    consider(feature.geometry);
                }
            }
        }

        const requestedLayers = options.layers ?? this.options.getQueryLayers() ?? [];
        for (const feature of this._queryRenderedReferences(center, maxDist, requestedLayers)) {
            if (feature.id !== undefined && excludedIds.has(feature.id)) continue;
            if (options.shouldIncludeFeature && !options.shouldIncludeFeature(feature)) continue;
            if (this.options.shouldIncludeFeature(feature)) consider(feature.geometry, feature);
        }

        if (intersections) {
            const crossing = closestIntersection(intersections.segments, center, search.distanceSq);
            if (crossing) {
                const vertex = intersections.vertex;
                if (vertex && vertex.effD2 <= crossing.d2) {
                    best = vertex;
                } else {
                    const { lng, lat } = this.map.unproject([crossing.point.x, crossing.point.y]);
                    best = { type: 'intersection', lngLat: { lng, lat }, effD2: crossing.d2 };
                }
            }
        }
        const grid = mode === 'normal' && options.layers === undefined ? this.options.getGrid() : null;
        if (!best && grid) best = this._snapToGrid(search, grid);
        // The preview can replay the query without adding state to the public result.
        if (best && (intersections || grid)) (this._previewQueries ??= new WeakMap()).set(best, { point: { ...center }, options });
        return best;
    }

    private _snapToGrid({ point, distanceSq }: SnapSearch, grid: SnapGrid): SnapMatch | null {
        try {
            const pointer = this.map.unproject([point.x, point.y]);
            const lngLat = pointer && nearestGridNode(pointer, grid);
            if (!lngLat) return null;
            const projected = this.map.project([lngLat.lng, lngLat.lat]);
            const effD2 = pixelDistanceSquared(point, projected);
            return Number.isFinite(effD2) && effD2 <= distanceSq ? { type: 'grid', lngLat, effD2 } : null;
        } catch {
            // The screen point can fall outside the map's projectable area.
            return null;
        }
    }

    private _queryRenderedReferences(center: ScreenPoint, distance: number, requestedLayers: string[]): MapGeoJSONFeature[] {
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
        geom: Geometry | null,
        search: SnapSearch,
        currentBest: SnapMatch | null,
    ): SnapMatch | null {
        if (!geom) return currentBest;
        let best = currentBest;

        switch (geom.type) {
            case 'Point':
                return this._snapToVertex(geom.coordinates, this._project(geom.coordinates), search, best);
            case 'MultiPoint':
                for (const coordinates of geom.coordinates) {
                    best = this._snapToVertex(coordinates, this._project(coordinates), search, best);
                }
                break;
            case 'LineString':
                return this._snapToLineString(geom.coordinates, search, best);
            case 'MultiLineString':
                for (const line of geom.coordinates ?? []) {
                    best = this._snapToLineString(line, search, best);
                }
                break;
            case 'Polygon':
                return this._snapToPolygon(geom.coordinates, search, best);
            case 'MultiPolygon':
                for (const polygon of geom.coordinates ?? []) {
                    best = this._snapToPolygon(polygon, search, best);
                }
                break;
            case 'GeometryCollection':
                for (const geometry of geom.geometries) {
                    best = this._considerGeometry(geometry, search, best);
                }
                break;
            default:
                geom satisfies never;
        }

        return best;
    }

    /**
     * Snap to point
     * @private
     */
    private _snapToVertex(
        coordinates: Position,
        projected: ScreenPoint,
        { point: px, distance, distanceSq, mode, intersections }: SnapSearch,
        currentBest: SnapMatch | null,
    ): SnapMatch | null {
        const d2 = pixelDistanceSquared(px, projected);
        if (!(d2 <= distanceSq)) return currentBest;

        const improvesBest = !currentBest || d2 < currentBest.effD2;
        if (mode === 'offset') {
            if (!improvesBest) return currentBest;
            const dx = px.x - projected.x;
            const dy = px.y - projected.y;
            const len = Math.hypot(dx, dy) || 1;
            const { lng, lat } = this.map.unproject([
                projected.x + (dx / len) * distance,
                projected.y + (dy / len) * distance
            ]);
            return { type: 'offset-vertex', effD2: d2, lngLat: { lng, lat } };
        }

        const improvesVertex = intersections && (!intersections.vertex || d2 < intersections.vertex.effD2);
        if (!improvesBest && !improvesVertex) return currentBest;
        const vertex: SnapMatch = { type: 'vertex', effD2: d2, lngLat: { lng: coordinates[0], lat: coordinates[1] } };
        if (intersections && improvesVertex) intersections.vertex = vertex;
        return improvesBest ? vertex : currentBest;
    }

    /**
     * Snap to line string
     * @private
     */
    private _snapToLineString(
        coordinates: Position[],
        search: SnapSearch,
        currentBest: SnapMatch | null,
    ): SnapMatch | null {
        let best = currentBest;
        const { point: px, distance: offDist, mode, targets, intersections } = search;
        const projectedLine = intersections ? coordinates.map(coord => this._project(coord)) : undefined;

        // Snap to vertices
        for (let i = 0; i < coordinates.length; i++) {
            const coord = coordinates[i];
            best = this._snapToVertex(coord, projectedLine?.[i] ?? this._project(coord), search, best);
        }

        // Snap to edges — suppressed under vertex-only (snapTargets === 'vertices').
        for (let i = 0; targets !== 'vertices' && i < coordinates.length - 1; i++) {
            const a = coordinates[i];
            const b = coordinates[i + 1];
            if (!Array.isArray(a) || !Array.isArray(b)) continue;
            const edgeSnap = this._snapToSegment(
                projectedLine?.[i] ?? this._project(a), projectedLine?.[i + 1] ?? this._project(b), search
            );

            if (edgeSnap) {
                // Apply penalty to edges (prefer vertices)
                const eff = edgeSnap.d2 * SNAP_EDGE_DISTANCE_WEIGHT;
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
        search: SnapSearch,
        currentBest: SnapMatch | null,
    ): SnapMatch | null {
        const offDist = search.distance;
        let best = currentBest;
        for (const [index, ring] of (coordinates ?? []).entries()) {
            // Offset away from the filled polygon, into the hole for an inner ring.
            best = this._snapToRing(ring, search, best, index === 0 ? offDist : -offDist);
        }
        return best;
    }

    private _snapToRing(
        ring: Position[],
        search: SnapSearch,
        currentBest: SnapMatch | null,
        offDist: number,
    ): SnapMatch | null {
        const { point: px, distanceSq: maxDistSq, mode, targets } = search;
        let best = currentBest;
        const vertexCount = ring.length - 1;
        if (vertexCount < 1) return best;
        const projectedRing = ring.map(coord => this._project(coord));
        const centroid = mode === 'offset' ? this._computeProjectedCentroid(projectedRing, vertexCount) : null;

        // Snap to vertices
        for (let i = 0; i < vertexCount; i++) {
            const coord = ring[i];
            const projected = projectedRing[i];
            if (!centroid) {
                best = this._snapToVertex(coord, projected, search, best);
                continue;
            }
            const d2 = pixelDistanceSquared(px, projected);

            if (!(d2 <= maxDistSq && (!best || d2 < best.effD2))) continue;

            // Build an offset candidate from each adjacent edge.
            const prevIdx = (i - 1 + vertexCount) % vertexCount;
            const nextIdx = (i + 1) % vertexCount;
            const pPrev = projectedRing[prevIdx];
            const pNext = projectedRing[nextIdx];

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
        }

        // Snap to edges — suppressed under vertex-only (snapTargets === 'vertices').
        for (let i = 0; targets !== 'vertices' && i < vertexCount; i++) {
            if (!Array.isArray(ring[i]) || !Array.isArray(ring[i + 1])) continue;
            const edgeSnap = this._snapToSegment(projectedRing[i], projectedRing[i + 1], search);

            if (edgeSnap) {
                const eff = edgeSnap.d2 * SNAP_EDGE_DISTANCE_WEIGHT;
                if (!best || eff < best.effD2) {
                    if (centroid) {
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
    private _snapToSegment(pa: ScreenPoint, pb: ScreenPoint, search: SnapSearch): SegmentSnap | null {
        const { point: px, distanceSq, intersections } = search;
        const proj = closestScreenPointOnSegment(px, pa, pb);
        if (!proj) return null;
        const d2 = pixelDistanceSquared(px, proj);

        if (d2 <= distanceSq) {
            // A crossing inside the radius requires both finite segments to come within it.
            if (intersections && Number.isFinite(d2)) {
                intersections.segments.push({ pa, pb });
            }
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
        this._trackIndicatorPreview();
        if (this._indicatorRaf !== null) cancelAnimationFrame(this._indicatorRaf);
        this._indicatorRaf = null;
        this._pendingIndicator = null;
        this._lastIndicatorKey = null;
        this._previewQueries = undefined;
    }
}
