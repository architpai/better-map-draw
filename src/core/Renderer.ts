import logger from './logger.js';
import type { Feature, FeatureCollection, Geometry, LineString, Point } from 'geojson';
import type { GeoJSONSource, LayerSpecification, Map as MapLibreMap, StyleLayer } from 'maplibre-gl';
import type { AxisGuideStyle } from '../public-types.js';
import { cursorPreviewStyles, placementAnchorStyles, snapIndicatorStyles, vertexHighlightStyles } from '../styles/default.js';
import type { DrawStyle } from '../styles/default.js';
import type { PointOverlay } from './types.js';
import type { FeatureId } from './FeatureStore.js';
import type { EdgeReference, SelectionManager } from './SelectionManager.js';

type RenderProperties = Record<string, unknown>;
type RenderFeature = Feature<Geometry, RenderProperties>;
type RenderCollection = FeatureCollection<Geometry, RenderProperties>;

interface DrawSource {
    id: string;
    layers: LayerSpecification[];
    data: RenderCollection;
    current?: GeoJSONSource;
}

function createSource(id: string, prefix: string, styles: DrawStyle[]): DrawSource {
    const layers = styles.map(style => {
        const layerId = style.id.startsWith('gpis-draw-')
            ? `${prefix}${style.id.slice('gpis-draw'.length)}`
            : `${prefix}-${style.id}`;
        return style.type === 'background'
            ? { ...style, id: layerId }
            : { ...style, id: layerId, source: id };
    });
    return { id, layers, data: { type: 'FeatureCollection', features: [] } };
}

function requiresGlyphs(layer: LayerSpecification): boolean {
    return layer.type === 'symbol' && layer.layout?.['text-field'] !== undefined;
}

interface RendererDraw {
    axisGuideStyle?: Partial<AxisGuideStyle>;
    selection: SelectionManager;
    get(id: FeatureId): RenderFeature | null;
}

const DEFAULT_AXIS_GUIDE_STYLE: AxisGuideStyle = {
    color: '#00ffff',
    lineType: 'dashed',
    lineWidth: 2
};

const AXIS_GUIDE_LINE_TYPES = new Set<AxisGuideStyle['lineType']>(['solid', 'dashed', 'dotted']);

function sanitizeAxisGuideStyle(style: Partial<AxisGuideStyle> = {}): AxisGuideStyle {
    const input = typeof style === 'object' && style !== null ? style : {};

    const color = typeof input.color === 'string' && /^#([0-9a-fA-F]{6})$/.test(input.color)
        ? input.color.toLowerCase()
        : DEFAULT_AXIS_GUIDE_STYLE.color;

    const lineType = input.lineType && AXIS_GUIDE_LINE_TYPES.has(input.lineType)
        ? input.lineType
        : DEFAULT_AXIS_GUIDE_STYLE.lineType;

    const width = Number(input.lineWidth);
    const lineWidth = Number.isFinite(width) && width > 0
        ? Math.min(Math.max(width, 0.5), 20)
        : DEFAULT_AXIS_GUIDE_STYLE.lineWidth;

    return {
        color,
        lineType,
        lineWidth
    };
}

/**
 * Renderer for GPISDraw
 * Manages MapLibre GL layers and rendering
 */
export class Renderer {
    private readonly main: DrawSource;
    private readonly overlays: Record<PointOverlay, DrawSource>;
    private readonly sources: DrawSource[];
    private readonly ownedLayers = new Map<string, StyleLayer>();
    private readonly layerVisibility = new Map<string, 'visible' | 'none'>();
    private active = false;
    private reconciling = false;
    private overlayPrimitives: RenderFeature[] = [];
    private lastFeatureCollection: RenderCollection | null = null;
    private axisGuideStyle: AxisGuideStyle;

    constructor(
        private readonly map: MapLibreMap,
        styles: DrawStyle[],
        private readonly sourcePrefix: string,
        private readonly draw: RendererDraw,
        private readonly validateBeforeStyleRestore: () => void,
    ) {
        this.main = createSource(sourcePrefix, sourcePrefix, styles);
        this.overlays = {
            'active-vertex': createSource(`${sourcePrefix}-active-vertex`, sourcePrefix, vertexHighlightStyles),
            'cursor-preview': createSource(`${sourcePrefix}-cursor-preview`, sourcePrefix, cursorPreviewStyles),
            'placement-anchor': createSource(`${sourcePrefix}-placement-anchor`, sourcePrefix, placementAnchorStyles),
            'snap-indicator': createSource(`${sourcePrefix}-snap-indicator`, sourcePrefix, snapIndicatorStyles)
        };
        this.sources = [this.main, ...Object.values(this.overlays)];
        const layerIds = new Set<string>();
        for (const source of this.sources) {
            for (const { id } of source.layers) {
                if (layerIds.has(id)) throw new Error(`Duplicate draw layer ID: ${id}`);
                layerIds.add(id);
            }
        }
        this.axisGuideStyle = sanitizeAxisGuideStyle(draw.axisGuideStyle);
    }

    initialize(): void {
        if (this.active) return;
        this.active = true;
        this.map.on('styledata', this.onStyleData);
        try {
            this.reconcileStyle();
        } catch (error) {
            this.destroy();
            throw error;
        }
    }

    private readonly onStyleData = (): void => {
        try {
            this.reconcileStyle();
        } catch (error) {
            logger.warn('Could not restore draw layers', error);
        }
    };

    private reconcileStyle(): void {
        if (!this.active || this.reconciling) return;
        this.reconciling = true;
        try {
            this.validateBeforeStyleRestore();
            if (!this.active) return;
            // isStyleLoaded() waits for tiles too. A parsed style can accept layers while tiles load.
            const style = this.map.getStyle();
            if (!style) return;

            for (const source of this.sources) {
                const current = this.map.getSource(source.id);
                if (current && current !== source.current) {
                    throw new Error(`Draw source ID is already in use: ${source.id}`);
                }
                for (const layer of source.layers) {
                    if (!style.glyphs && requiresGlyphs(layer)) continue;
                    const current = this.map.getLayer(layer.id);
                    if (current && current !== this.ownedLayers.get(layer.id)) {
                        throw new Error(`Draw layer ID is already in use: ${layer.id}`);
                    }
                }
            }

            for (const source of this.sources) {
                if (!this.map.getSource(source.id)) {
                    this.map.addSource(source.id, { type: 'geojson', data: source.data });
                    source.current = this.map.getSource<GeoJSONSource>(source.id);
                }
                for (const layer of source.layers) {
                    if (!style.glyphs && requiresGlyphs(layer)) {
                        if (this.ownsLayer(layer.id)) this.map.removeLayer(layer.id);
                        this.ownedLayers.delete(layer.id);
                    } else if (!this.map.getLayer(layer.id)) {
                        const visibility = this.layerVisibility.get(layer.id);
                        const specification = visibility
                            ? { ...layer, layout: { ...layer.layout, visibility } }
                            : layer;
                        this.map.addLayer(specification);
                        const added = this.map.getLayer(layer.id);
                        if (added) {
                            this.ownedLayers.set(layer.id, added);
                            this.applyAxisGuideStyle(added);
                        }
                    }
                }
            }
        } finally {
            this.reconciling = false;
        }
    }

    setOverlayPrimitives(primitives: RenderFeature[] = []): void {
        this.overlayPrimitives = primitives;
        if (this.lastFeatureCollection) this.render(this.lastFeatureCollection);
    }

    setPointOverlay(name: PointOverlay, feature: Feature<Point, RenderProperties> | null): void {
        const source = this.overlays[name];
        if (!feature && source.data.features.length === 0) return;
        this.setData(source, { type: 'FeatureCollection', features: feature ? [feature] : [] });
    }

    setAxisGuideStyle(style: Partial<AxisGuideStyle> = {}): void {
        this.axisGuideStyle = sanitizeAxisGuideStyle({ ...this.axisGuideStyle, ...style });
        for (const id of [`${this.sourcePrefix}-axis-guide-x`, `${this.sourcePrefix}-axis-guide-y`]) {
            const layer = this.ownedLayers.get(id);
            if (layer && this.ownsLayer(id)) this.applyAxisGuideStyle(layer);
        }
    }

    render(featureCollection: RenderCollection): void {
        this.lastFeatureCollection = featureCollection;
        const features = featureCollection.features.map(feature => ({
            ...feature,
            properties: {
                ...feature.properties,
                active: feature.properties.active || 'false',
                mode: feature.properties.mode || 'normal'
            }
        }));
        const selectedEdge = this._generateSelectedEdgeFeature();
        this.setData(this.main, {
            type: 'FeatureCollection',
            features: [...features, ...(selectedEdge ? [selectedEdge] : []), ...this.overlayPrimitives]
        });
    }

    private setData(source: DrawSource, data: RenderCollection): void {
        source.data = data;
        if (!this.active || !source.current) return;
        try {
            if (this.map.getSource(source.id) === source.current) source.current.setData(data);
        } catch (error) {
            if (this.map.getStyle()) logger.warn(`Could not update draw source ${source.id}`, error);
        }
    }

    private ownsLayer(id: string): boolean {
        const owned = this.ownedLayers.get(id);
        if (!owned) return false;
        try {
            return this.map.getLayer(id) === owned;
        } catch {
            // MapLibre's layer lookup requires a style, which can be removed from a live map.
            return false;
        }
    }

    getLayerIds({ requireAll = false } = {}): string[] {
        const style = requireAll ? this.map.getStyle() : undefined;
        if (requireAll && !style) return [];
        const layers = style && !style.glyphs ? this.main.layers.filter(layer => !requiresGlyphs(layer)) : this.main.layers;
        const ids = layers.filter(layer => this.ownsLayer(layer.id)).map(layer => layer.id);
        return requireAll && ids.length !== layers.length ? [] : ids;
    }

    ownsSource(id: string): boolean {
        const owned = this.sources.find(source => source.id === id)?.current;
        return owned !== undefined && this.map.getSource(id) === owned;
    }

    setLayerVisibility(layerId: string, visible: boolean): void {
        const visibility = visible ? 'visible' : 'none';
        this.layerVisibility.set(layerId, visibility);
        if (this.ownsLayer(layerId)) this.map.setLayoutProperty(layerId, 'visibility', visibility);
    }

    destroy(): void {
        if (!this.active) return;
        this.active = false;
        this.map.off('styledata', this.onStyleData);

        if (this.map.getStyle()) {
            for (const id of this.ownedLayers.keys()) {
                if (this.ownsLayer(id)) this.map.removeLayer(id);
            }
            const usedSources = new Set(this.map.getStyle().layers.flatMap(layer => 'source' in layer ? [layer.source] : []));
            for (const source of this.sources) {
                if (source.current && this.map.getSource(source.id) === source.current && !usedSources.has(source.id)) {
                    this.map.removeSource(source.id);
                }
            }
        }

        this.ownedLayers.clear();
        this.layerVisibility.clear();
        for (const source of this.sources) {
            source.current = undefined;
            source.data = { type: 'FeatureCollection', features: [] };
        }
        this.overlayPrimitives = [];
        this.lastFeatureCollection = null;
    }

    private applyAxisGuideStyle(layer: StyleLayer): void {
        if (layer.type !== 'line' || (layer.id !== `${this.sourcePrefix}-axis-guide-x` && layer.id !== `${this.sourcePrefix}-axis-guide-y`)) return;
        const { color, lineWidth, lineType } = this.axisGuideStyle;
        this.map.setPaintProperty(layer.id, 'line-color', color);
        this.map.setPaintProperty(layer.id, 'line-width', lineWidth);
        this.map.setPaintProperty(layer.id, 'line-dasharray', this._getDashArray(lineType));
    }

    private _getDashArray(lineType: AxisGuideStyle['lineType']): number[] {
        switch (lineType) {
            case 'solid':
                return [1, 0.0001];
            case 'dotted':
                return [1, 3];
            case 'dashed':
            default:
                return [5, 5];
        }
    }

    /**
     * Generate a feature for the selected edge
     * @returns {Object|null} - LineString feature with meta='selected-edge' or null
     * @private
     */
    private _generateSelectedEdgeFeature(): Feature<LineString, RenderProperties> | null {
        const selectedEdgeRef: EdgeReference | null = this.draw.selection.getSelectedEdge();
        if (!selectedEdgeRef) {
            return null;
        }

        logger.debug('Renderer._generateSelectedEdgeFeature: Generating feature for', selectedEdgeRef);

        // Get the feature from the draw instance
        const feature = this.draw.get(selectedEdgeRef.featureId);
        if (!feature) {
            logger.warn('Renderer._generateSelectedEdgeFeature: Feature not found', selectedEdgeRef.featureId);
            return null;
        }

        // Extract edge coordinates based on geometry type
        let startCoord, endCoord;

        if (feature.geometry.type === 'Polygon') {
            const coords = feature.geometry.coordinates;
            const ringIndex = selectedEdgeRef.ringIndex ?? 0;
            if (!coords || !coords[ringIndex]) {
                logger.warn('Renderer._generateSelectedEdgeFeature: Invalid ring index', selectedEdgeRef.ringIndex);
                return null;
            }

            const ring = coords[ringIndex];
            startCoord = ring[selectedEdgeRef.startIdx];
            endCoord = ring[selectedEdgeRef.endIdx];
        } else if (feature.geometry.type === 'LineString') {
            const coords = feature.geometry.coordinates;
            if (!coords) {
                logger.warn('Renderer._generateSelectedEdgeFeature: No coordinates in LineString');
                return null;
            }

            startCoord = coords[selectedEdgeRef.startIdx];
            endCoord = coords[selectedEdgeRef.endIdx];
        } else {
            logger.warn('Renderer._generateSelectedEdgeFeature: Unsupported geometry type', feature.geometry.type);
            return null;
        }

        if (!startCoord || !endCoord) {
            logger.warn('Renderer._generateSelectedEdgeFeature: Invalid edge coordinates', { startCoord, endCoord });
            return null;
        }

        // Create LineString feature for the selected edge
        return {
            type: 'Feature',
            id: `selected-edge-${selectedEdgeRef.featureId}-${selectedEdgeRef.startIdx}-${selectedEdgeRef.endIdx}`,
            geometry: {
                type: 'LineString',
                coordinates: [startCoord, endCoord]
            },
            properties: {
                meta: 'selected-edge',
                featureId: selectedEdgeRef.featureId,
                ringIndex: selectedEdgeRef.ringIndex,
                startIdx: selectedEdgeRef.startIdx,
                endIdx: selectedEdgeRef.endIdx
            }
        };
    }
}
