/**
 * GPISDraw - Custom drawing library for MapLibre GL
 * 
 * Main class that manages drawing, editing, and geometry manipulation
 */

import { EventEmitter } from './core/EventEmitter.js';
import { FeatureStore } from './core/FeatureStore.js';
import { SelectionManager } from './core/SelectionManager.js';
import { Renderer } from './core/Renderer.js';
import { MeasurementOptions } from './core/MeasurementOptions.js';
import { defaultStyles } from './styles/default.js';
import { calculateCentroid, computeEdgeMidpoint, listHoles } from './utils/geometry.js';
import logger, { setDebugEnabled } from './core/logger.js';
import { DrawPolygonMode } from './modes/DrawPolygonMode.js';
import { DrawHoleMode } from './modes/DrawHoleMode.js';
import { DrawLineStringMode } from './modes/DrawLineStringMode.js';
import { DrawRectangleMode } from './modes/DrawRectangleMode.js';
import { DrawCircleMode } from './modes/DrawCircleMode.js';
import { ResizeShapeMode } from './modes/ResizeShapeMode.js';
import { DrawPointMode } from './modes/DrawPointMode.js';
import { SimpleSelectMode } from './modes/SimpleSelectMode.js';
import { DirectSelectMode } from './modes/DirectSelectMode.js';
import { StaticMode } from './modes/StaticMode.js';
import { SnapPlugin } from './plugins/SnapPlugin.js';
import { VertexPlugin } from './plugins/VertexPlugin.js';
import { resizableShape } from './utils/resizableShape.js';
import type { Feature, FeatureCollection, Geometry, Point, Position } from 'geojson';
import type { Map as MapLibreMap, MapMouseEvent } from 'maplibre-gl';
import type { BaseMode } from './modes/BaseMode.js';
import type { DrawPlugin, SnapControl, VertexControl } from './core/types.js';
import type { DrawStyle } from './styles/default.js';
import type { EdgeReference } from './core/SelectionManager.js';
import type {
    AxisGuideStyle,
    DrawModeName,
    DrawModeOptions,
    GPISDrawEventMap,
    GPISDrawOptions,
    GuideOptions,
    LngLat,
    MeasurementSettingsData,
    ScreenPoint,
    SnapMode,
    SnapOptions,
    SnapTarget,
    SnapTargetOptions,
    SnapTargets
} from './public-types.js';
import type { DrawFeature, FeatureId } from './core/FeatureStore.js';

type ModeConstructor = new (draw: GPISDraw) => BaseMode;

interface ResolvedGPISDrawOptions extends GPISDrawOptions {
    [key: string]: unknown;
    displayControlsDefault: boolean;
    keybindings: boolean;
    selectionBuffer: number;
    snapMode: SnapMode;
    snapTargets: SnapTargets;
    snapEnabled: boolean;
    snapDistance: number;
    singleFeatureMode: boolean;
    userProperties: boolean;
    styles: DrawStyle[];
    sourcePrefix: string;
    axisGuidesEnabled: boolean;
    axisGuideTolerance: number;
    axisGuideStyle: AxisGuideStyle;
}

interface DrawHandlers {
    click: (event: MapMouseEvent) => void;
    mousemove: (event: MapMouseEvent) => void;
    mousedown: (event: MapMouseEvent) => void;
    mouseup: (event: MapMouseEvent) => void;
    contextmenu: (event: MapMouseEvent) => void;
    dblclick: (event: MapMouseEvent) => void;
    remove: () => void;
    cancelInteraction: () => void;
    keydown: (event: KeyboardEvent) => void;
    keyup: (event: KeyboardEvent) => void;
}

interface DrawAttachment {
    readonly map: MapLibreMap;
    readonly canvas: HTMLCanvasElement;
    readonly renderer: Renderer;
    detaching: boolean;
}

let nextSourceId = 0;

const DEFAULT_AXIS_GUIDE_STYLE: AxisGuideStyle = {
    color: '#00ffff',
    lineType: 'dashed',
    lineWidth: 2
};

const AXIS_GUIDE_LINE_TYPES = new Set<AxisGuideStyle['lineType']>(['solid', 'dashed', 'dotted']);

function normalizeSnapMode(mode: SnapMode): SnapMode {
    return mode === 'offset' || mode === 'disabled' ? mode : 'normal';
}

function initialSnapMode(options: GPISDrawOptions): SnapMode {
    const group = options.snapOptions;
    if (group?.mode !== undefined) return normalizeSnapMode(group.mode);
    if (group?.enabled !== undefined) return group.enabled ? 'normal' : 'disabled';
    if (options.snapMode !== undefined) return normalizeSnapMode(options.snapMode);
    return options.snapEnabled ? 'normal' : 'disabled';
}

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

export default class GPISDraw {
    readonly events: EventEmitter;
    readonly store: FeatureStore;
    readonly selection: SelectionManager;
    readonly measurements: MeasurementOptions;
    snapEnabled: boolean;
    snapDistance: number;
    snapMode: SnapMode;
    snapTargets: SnapTargets;
    axisGuidesEnabled: boolean;
    axisGuideTolerance: number;
    axisGuideStyle: AxisGuideStyle;

    readonly options: ResolvedGPISDrawOptions;
    private readonly modes = new Map<DrawModeName, ModeConstructor>();
    private readonly plugins = new Map<string, DrawPlugin>();
    private currentMode: BaseMode | null = null;
    private currentModeName: DrawModeName = 'simple_select';
    private readonly handlers: DrawHandlers;
    private attachment: DrawAttachment | null = null;
    private enabled = true;
    private replayingHistory = false;
    private holeMarkers: { featureId: FeatureId; selected: number } | null = null;

    constructor(options: GPISDrawOptions = {}) {
        setDebugEnabled(options.debug);

        const snapOptions = options.snapOptions || {};
        const guideOptions = options.guideOptions || {};
        const { selectionBuffer } = options;
        const snapMode = initialSnapMode(options);
        const sanitizedAxisGuideStyle = sanitizeAxisGuideStyle(guideOptions.style || options.axisGuideStyle);
        this.options = {
            ...options,
            displayControlsDefault: options.displayControlsDefault !== false,
            keybindings: options.keybindings !== false,
            selectionBuffer: typeof selectionBuffer === 'number' && Number.isFinite(selectionBuffer)
                ? Math.max(0, selectionBuffer) : 5,
            snapMode,
            snapTargets: snapOptions.targets || options.snapTargets || 'all',
            snapEnabled: snapMode !== 'disabled',
            snapDistance: typeof snapOptions.distance === 'number' && Number.isFinite(snapOptions.distance)
                ? Math.max(1, snapOptions.distance)
                : (typeof options.snapDistance === 'number' && Number.isFinite(options.snapDistance) ? Math.max(1, options.snapDistance) : 12),
            singleFeatureMode: options.singleFeatureMode || false,
            userProperties: options.userProperties !== false,
            styles: options.styles || defaultStyles as DrawStyle[],
            sourcePrefix: options.sourcePrefix || `gpis-draw-${++nextSourceId}`,
            axisGuidesEnabled: guideOptions.enabled ?? options.axisGuidesEnabled ?? false,
            axisGuideTolerance: typeof guideOptions.tolerance === 'number' && Number.isFinite(guideOptions.tolerance)
                ? Math.max(0, guideOptions.tolerance)
                : (typeof options.axisGuideTolerance === 'number' && Number.isFinite(options.axisGuideTolerance) ? Math.max(0, options.axisGuideTolerance) : 8),
            axisGuideStyle: sanitizedAxisGuideStyle
        };
        this.options.axisGuideStyle = sanitizedAxisGuideStyle;

        // Core systems
        this.events = new EventEmitter();
        this.store = new FeatureStore(() => this._notifyHistoryChange());
        this.selection = new SelectionManager(this); // Pass draw instance for event emission
        this.measurements = new MeasurementOptions(options.measurementOptions);

        // Event handlers
        this.handlers = {
            click: this._onClick.bind(this),
            mousemove: this._onMouseMove.bind(this),
            mousedown: this._onMouseDown.bind(this),
            mouseup: this._onMouseUp.bind(this),
            contextmenu: this._onContextMenu.bind(this),
            dblclick: this._onDblClick.bind(this),
            remove: () => { this.remove(); },
            cancelInteraction: this._cancelInteraction.bind(this),
            keydown: this._onKeyDown.bind(this),
            keyup: this._onKeyUp.bind(this)
        };

        // Expose snap settings (for compatibility)
        this.snapEnabled = this.options.snapEnabled;
        this.snapDistance = this.options.snapDistance;
        this.snapMode = this.options.snapMode;
        // Snap targets: which candidates may be snapped to (orthogonal to snapMode).
        const allowedSnapTargets = new Set<SnapTargets>(['all', 'vertices']);
        this.snapTargets = allowedSnapTargets.has(this.options.snapTargets) ? this.options.snapTargets : 'all';

        // Expose axis guide settings
        this.axisGuidesEnabled = this.options.axisGuidesEnabled;
        this.axisGuideTolerance = this.options.axisGuideTolerance;
        this.axisGuideStyle = this.options.axisGuideStyle;

        this._registerDefaultModes();
        this._setupEdgeSelectionEvents();
    }

    /** @internal Available to modes and plugins during an attachment. */
    get map(): MapLibreMap {
        return this._requireAttachment().map;
    }

    /** @internal Available to modes and plugins during an attachment. */
    get renderer(): Renderer {
        return this._requireAttachment().renderer;
    }

    /** @internal Used by the optional MapLibre control to manage its attachment. */
    _getAttachment(): { readonly map: MapLibreMap } | null {
        return this.attachment;
    }

    private _requireAttachment(): DrawAttachment {
        if (!this.attachment) {
            throw new Error('Attach GPISDraw to a map with addTo(map) first');
        }
        return this.attachment;
    }

    /**
     * Add the draw control to the map
     * @param {Object} map - MapLibre map instance
     */
    addTo(map: MapLibreMap): this {
        if (this.attachment) {
            if (this.attachment.map !== map) {
                throw new Error('Remove GPISDraw from its current map before attaching to a different map');
            }
            return this;
        }

        const renderer = new Renderer(map, this.options.styles, this.options.sourcePrefix, this);
        this.attachment = { map, canvas: map.getCanvas(), renderer, detaching: false };
        this.events.setMap(map);
        try {
            this._attachEventListeners();
            renderer.initialize();
            this._initializePlugins();
            this.changeMode('simple_select');
        } catch (error) {
            try {
                this.remove();
            } catch (cleanupError) {
                logger.error('Could not clean up the failed GPISDraw attachment', cleanupError);
            }
            throw error;
        }
        return this;
    }

    /**
     * Remove the draw control from the map
     */
    remove(): this {
        const attachment = this.attachment;
        if (!attachment || attachment.detaching) return this;
        attachment.detaching = true;
        this.events.setMap(null);
        const mode = this.currentMode;
        this.currentMode = null;
        this.currentModeName = 'simple_select';

        try {
            this._detachEventListeners();
            mode?.onStop();
        } finally {
            for (const plugin of this.plugins.values()) {
                try {
                    plugin.destroy?.();
                } catch (error) {
                    logger.error('Could not clean up a GPISDraw plugin', error);
                }
            }
            this.plugins.clear();
            this.attachment = null;
            attachment.renderer.destroy();
        }
        return this;
    }

    /**
     * Change drawing mode
     * @param {string} modeName - Mode name
     * @param {Object} options - Mode options
     */
    changeMode<M extends DrawModeName>(modeName: M, options: DrawModeOptions[M] = {} as DrawModeOptions[M]): this {
        if (!this.attachment || this.attachment.detaching) return this;

        const ModeClass = this.modes.get(modeName);
        if (!ModeClass) {
            logger.error(`Mode "${modeName}" not found`);
            return this;
        }

        // Clear edge selection when switching away from DirectSelect mode
        if (this.currentModeName === 'direct_select' && modeName !== 'direct_select') {
            this.selection.clearSelectedEdge();
        }

        // Stop current mode
        if (this.currentMode) {
            this.currentMode.onStop();
        }
        this.clearSnapIndicator();

        const previousMode = this.currentModeName;
        this.currentModeName = modeName;
        this.currentMode = new ModeClass(this);
        this.currentMode.state = this.currentMode.onSetup(options);

        // Fire mode change event
        this.events.fire('draw.modechange', {
            mode: modeName,
            previousMode
        });

        // Trigger re-render
        this._render();

        return this;
    }

    /**
     * Get current mode name
     * @returns {string}
     */
    getMode(): DrawModeName {
        return this.currentModeName;
    }

    /**
     * Add a feature
     * @param {Object} feature - GeoJSON feature
     * @returns {Array<string>} - Array of added feature IDs
     */
    add(feature: Feature<Geometry> | FeatureCollection<Geometry>): FeatureId[] {
        const featureOrCollection = feature;
        const features = featureOrCollection.type === 'FeatureCollection'
            ? featureOrCollection.features
            : [featureOrCollection];

        const ids = this.store.edit(() => features.map(f => {
            // Handle single feature mode
            if (this.options.singleFeatureMode && this.store.count() > 0) {
                this.deleteAll();
            }

            const id = this.store.add({ ...f, properties: f.properties ?? {} });
            return id;
        }));

        this._render();

        return ids;
    }

    /**
     * Get a feature by ID
     * @param {string} id - Feature ID
     * @returns {Object|null}
     */
    get(id: FeatureId): DrawFeature | null {
        return this.store.get(id);
    }

    canResize(id: FeatureId): boolean {
        return resizableShape(this.get(id)) !== null;
    }

    /**
     * Get all features
     * @returns {Object} - GeoJSON FeatureCollection
     */
    getAll(): FeatureCollection<Geometry> {
        return this.store.getAll();
    }

    /**
     * Delete a feature
     * @param {string|Array<string>} id - Feature ID or array of IDs
     * @returns {GPISDraw}
     */
    delete(id: FeatureId | FeatureId[]): this {
        const ids = Array.isArray(id) ? id : [id];
        const deletedFeatures: DrawFeature[] = [];

        this.store.edit(() => ids.forEach(featureId => {
            const feature = this.store.get(featureId);
            if (feature) {
                deletedFeatures.push(feature);
                this.store.delete(featureId);
                this.selection.deselect(featureId);

                // Clear edge selection if the deleted feature was the selected edge's feature
                const selectedEdge = this.selection.getSelectedEdge();
                if (selectedEdge && selectedEdge.featureId === featureId) {
                    this.selection.clearSelectedEdge();
                }
            }
        }));

        if (deletedFeatures.length > 0) {
            this.events.fire('draw.delete', {
                features: deletedFeatures
            });
        }

        this._render();
        return this;
    }

    /**
     * Delete all features
     */
    deleteAll(): this {
        const allFeatures = this.store.getAll().features;
        this.store.deleteAll();
        this.selection.clearSelection();

        if (allFeatures.length > 0) {
            this.events.fire('draw.delete', {
                features: allFeatures
            });
        }

        this._render();
        return this;
    }

    canUndo(): boolean {
        return this.store.canUndo();
    }

    canRedo(): boolean {
        return this.store.canRedo();
    }

    undo(): boolean {
        return this._replayHistory('undo');
    }

    redo(): boolean {
        return this._replayHistory('redo');
    }

    clearHistory(): this {
        this.store.clearHistory();
        return this;
    }

    private _notifyHistoryChange(): void {
        this.events.fire('draw.historychange', { canUndo: this.canUndo(), canRedo: this.canRedo() });
    }

    private _replayHistory(action: 'undo' | 'redo'): boolean {
        if (this.replayingHistory) return false;
        this.replayingHistory = true;
        try {
            const edit = this.store.replay(action);
            if (!edit) return false;

            const selectedIds = this.getSelectedIds().filter(id => this.store.has(id));
            this.selection.clearSelection();
            this.selection.clearSelectedEdge();
            this.selection.select(selectedIds);
            if (this.attachment && !this.attachment.detaching && this.getMode() !== 'static') {
                this.changeMode('simple_select', { featureIds: selectedIds });
            }
            this._render();

            const before = new Map(edit.before.map(feature => [feature.id, feature]));
            const deleted = edit.before.filter(feature => !this.store.has(feature.id));
            const created = edit.after.filter(feature => !before.has(feature.id));
            const updated = edit.after.filter(feature => before.has(feature.id) &&
                JSON.stringify(before.get(feature.id)) !== JSON.stringify(feature));
            if (deleted.length) this.events.fire('draw.delete', { features: deleted });
            if (created.length) this.events.fire('draw.create', { features: created });
            if (updated.length) this.events.fire('draw.update', { features: updated, action });
            this.events.fire('draw.selectionchange', { features: this.getSelected() });
            this._notifyHistoryChange();
            return true;
        } finally {
            this.replayingHistory = false;
        }
    }

    /**
     * Select feature(s) by ID
     * @param {string|Array<string>} ids - Feature ID or array of IDs
     * @returns {GPISDraw}
     */
    select(ids: FeatureId | FeatureId[]): this {
        this.selection.select(ids);
        this._render();

        // Fire selection change event
        this.events.fire('draw.selectionchange', {
            features: this.getSelected()
        });

        return this;
    }

    /**
     * Get selected feature IDs
     * @returns {Array<string>}
     */
    getSelectedIds(): FeatureId[] {
        return this.selection.getSelectedIds();
    }

    /**
     * Get selected features
     * @returns {Array<Object>}
     */
    getSelected(): DrawFeature[] {
        const selectedIds = this.selection.getSelectedIds();
        return selectedIds.map(id => this.store.get(id)).filter((feature): feature is DrawFeature => feature !== null);
    }

    /**
     * Get selected points (vertices)
     * @returns {Object|null}
     */
    getSelectedPoints(): FeatureCollection<Point> | null {
        return this.selection.getSelectedPoints();
    }

    /**
     * Set a feature property
     * @param {string} id - Feature ID
     * @param {string} key - Property key
     * @param {*} value - Property value
     */
    setFeatureProperty(id: FeatureId, key: string, value: unknown): this {
        this.store.setProperty(id, key, value);
        this._render();
        return this;
    }

    /**
     * Set single feature mode
     * @param {boolean} enabled - Enable/disable single feature mode
     * @returns {GPISDraw}
     */
    setSingleFeatureMode(enabled: boolean): this {
        this.options.singleFeatureMode = !!enabled;
        logger.info('GPISDraw: Single feature mode', enabled ? 'enabled' : 'disabled');
        return this;
    }

    /**
     * Get single feature mode status
     * @returns {boolean}
     */
    getSingleFeatureMode(): boolean {
        return !!this.options.singleFeatureMode;
    }

    /**
     * Trash/delete selected features
     */
    trash(): this {
        const selectedIds = this.selection.getSelectedIds();
        if (selectedIds.length > 0) {
            this.delete(selectedIds);
        }
        return this;
    }

    /** Remove one inner ring. `index` is the hole's position in listHoles() (穴 N is index N - 1). */
    removeHole(featureId: FeatureId, index: number): boolean {
        const feature = this.get(featureId);
        const hole = feature ? listHoles(feature.geometry)[index] : undefined;
        if (!feature || !hole) return false;
        const withoutRing = (rings: Position[][]) => rings.filter((_, ring) => ring !== hole.ring);
        const geometry = feature.geometry.type === 'Polygon'
            ? { ...feature.geometry, coordinates: withoutRing(feature.geometry.coordinates) }
            : feature.geometry.type === 'MultiPolygon'
                ? { ...feature.geometry, coordinates: feature.geometry.coordinates.map((rings, part) => part === hole.part ? withoutRing(rings) : rings) }
                : feature.geometry;
        this.store.update(featureId, { geometry });
        const updated = this.get(featureId);
        this.events.fire('draw.update', { features: updated ? [updated] : [], action: 'delete_hole' });
        this._render();
        return true;
    }

    /** Show 穴 N labels on a feature's holes and highlight hole `selected`; null hides them. Display only. */
    setHoleMarkers(featureId: FeatureId | null, selected = 0): this {
        const next = featureId === null ? null : { featureId, selected };
        if (next?.featureId === this.holeMarkers?.featureId && next?.selected === this.holeMarkers?.selected) return this;
        this.holeMarkers = next;
        this._render();
        return this;
    }

    querySnapTarget(point: ScreenPoint | [number, number], distance = this.snapDistance, options: SnapTargetOptions = {}): SnapTarget | null {
        const screenPoint = Array.isArray(point) ? { x: point[0], y: point[1] } : point;
        return this._getPlugin('snap')?.findSnapTarget(screenPoint, distance, options) || null;
    }

    setSnapIndicator(lngLat: LngLat, targetType = 'vertex'): this {
        this._getPlugin('snap')?.setIndicator(lngLat, targetType);
        return this;
    }

    clearSnapIndicator(): this {
        this._getPlugin('snap')?.clearIndicator();
        return this;
    }

    /**
     * Split a LineString feature into two at the point nearest to (lng,lat).
     * Thin pass-through to the vertex plugin so React can call it on the ref.
     * @param {string} featureId
     * @param {number} lng
     * @param {number} lat
     * @returns {string[]|null} the two new feature ids, or null
     */
    splitLineAtPoint(featureId: FeatureId, lng: number, lat: number): FeatureId[] | null {
        const vertex = this._getPlugin('vertex');
        if (!vertex || typeof vertex.splitLineAtPoint !== 'function') return null;
        return this.store.edit(() => vertex.splitLineAtPoint(featureId, lng, lat));
    }

    /**
     * Register a custom mode
     * @param {string} name - Mode name
     * @param {Class} ModeClass - Mode class
     */
    private addMode(name: DrawModeName, ModeClass: ModeConstructor): this {
        this.modes.set(name, ModeClass);
        return this;
    }

    /**
     * Register a plugin
     * @param {string} name - Plugin name
     * @param {Object} plugin - Plugin instance
     */
    private addPlugin(name: string, plugin: DrawPlugin): this {
        this.plugins.set(name, plugin);

        // Initialize plugin
        if (plugin.initialize) {
            plugin.initialize(this);
        }

        return this;
    }

    /**
     * Get a plugin
     * @param {string} name - Plugin name
     * @returns {Object|null}
     */
    /** @internal Package modes and plugins use this lookup. */
    _getPlugin(name: 'snap'): SnapControl | null;
    _getPlugin(name: 'vertex'): VertexControl | null;
    _getPlugin(name: string): DrawPlugin | null;
    _getPlugin(name: string): DrawPlugin | null {
        return this.plugins.get(name) || null;
    }

    on<K extends keyof GPISDrawEventMap>(type: K, handler: (event: GPISDrawEventMap[K]) => void): this {
        this.events.on(type, handler);
        return this;
    }

    off<K extends keyof GPISDrawEventMap>(type: K, handler: (event: GPISDrawEventMap[K]) => void): this {
        this.events.off(type, handler);
        return this;
    }

    /**
     * Internal: Render features
     * @private
     */
    _render(): void {
        const attachment = this.attachment;
        if (!attachment || attachment.detaching) return;

        const allFeatures = this.store.getAll().features;
        const selectedIds = new Set(this.selection.getSelectedIds());
        const previews = new Map(this.currentMode?.getFeaturePreviews().map(feature => [feature.id, feature]));

        // Verbose rendering diagnostics are enabled with the constructor's debug option.
        if (logger.enabled) {
            logger.debug('GPISDraw._render: All features:', allFeatures.map(f => f.id));
            logger.debug('GPISDraw._render: Selected IDs:', selectedIds);
            allFeatures.forEach(f => {
                logger.debug('GPISDraw._render: Raw feature:', {
                    type: f.type,
                    id: f.id,
                    hasId: 'id' in f,
                    idType: typeof f.id,
                    geometry: f.geometry?.type,
                    properties: f.properties
                });
            });
        }

        // Enrich features with active state
        const enrichedFeatures = allFeatures.map(feature => {
            const isSelected = feature.id !== undefined && selectedIds.has(feature.id);
            const preview = previews.get(feature.id);
            const activeValue = isSelected ? 'true' : 'false';
            if (logger.enabled) {
                logger.debug(`GPISDraw feature ${feature.id}: isSelected=${isSelected}, active='${activeValue}'`);
            }
            return {
                type: feature.type,
                id: feature.id,  // Explicitly include id
                geometry: preview?.geometry ?? feature.geometry,
                properties: {
                    ...(preview?.properties ?? feature.properties),
                    id: feature.id,  // ALSO store in properties for MapLibre GL compatibility
                    active: activeValue
                }
            };
        });

        if (logger.enabled) {
            logger.debug('GPISDraw._render: Enriched features:', enrichedFeatures.map(f => ({ id: f.id, active: f.properties.active, hasIdProp: 'id' in f })));
        }

        // Add mode-specific display features
        const modeFeatures = this.currentMode ? this.currentMode.toDisplayFeatures() : [];

        attachment.renderer.render({
            type: 'FeatureCollection',
            features: [...enrichedFeatures, ...modeFeatures, ...this._holeMarkerFeatures(previews.get(this.holeMarkers?.featureId))]
        });

        // Fire render event
        this.events.fire('draw.render');
    }

    // No id/parent/coord_path, so select, drag and snap hit-tests ignore these.
    private _holeMarkerFeatures(preview?: Feature<Geometry> | null): Feature<Geometry, Record<string, unknown>>[] {
        const feature = this.holeMarkers ? this.get(this.holeMarkers.featureId) : null;
        if (!feature || !this.holeMarkers) return [];
        const { selected } = this.holeMarkers;
        const geometry = preview && preview.id === feature.id ? preview.geometry : feature.geometry;
        return listHoles(geometry).flatMap(({ coordinates }, index): Feature<Geometry, Record<string, unknown>>[] => [
            ...(index === selected
                ? [{ type: 'Feature' as const, properties: { meta: 'hole-selected' }, geometry: { type: 'LineString' as const, coordinates } }]
                : []),
            {
                type: 'Feature',
                properties: { meta: 'hole-label', label: String(index + 1), selected: index === selected },
                // ponytail: vertex average can fall outside a concave hole; use polylabel if that shows up.
                geometry: { type: 'Point', coordinates: calculateCentroid([coordinates]) }
            }
        ]);
    }

    /**
     * Internal: Register default modes
     * @private
     */
    private _registerDefaultModes(): void {
        this.addMode('draw_polygon', DrawPolygonMode);
        this.addMode('draw_hole', DrawHoleMode);
        this.addMode('draw_line_string', DrawLineStringMode);
        this.addMode('extend_line', DrawLineStringMode);
        this.addMode('draw_rectangle', DrawRectangleMode);
        this.addMode('draw_circle', DrawCircleMode);
        this.addMode('draw_circle_hole', DrawCircleMode);
        this.addMode('resize_shape', ResizeShapeMode);
        this.addMode('draw_point', DrawPointMode);
        this.addMode('simple_select', SimpleSelectMode);
        this.addMode('direct_select', DirectSelectMode);
        this.addMode('static', StaticMode);
    }

    private _initializePlugins(): void {
        this.addPlugin('snap', new SnapPlugin({
            getQueryLayers: this.options.snapQueryLayers,
            shouldIncludeFeature: this.options.snapFilterFn,
            defaultSnapDistance: this.snapDistance
        }));
        this.addPlugin('vertex', new VertexPlugin());
    }

    /**
     * Internal: Attach event listeners
     * @private
     */
    private _attachEventListeners(): void {
        const { map, canvas } = this._requireAttachment();
        map.on('click', this.handlers.click);
        map.on('mousemove', this.handlers.mousemove);
        map.on('mousedown', this.handlers.mousedown);
        map.on('mouseup', this.handlers.mouseup);
        map.on('mouseout', this.handlers.cancelInteraction);
        map.on('contextmenu', this.handlers.contextmenu);
        map.on('dblclick', this.handlers.dblclick);
        map.on('remove', this.handlers.remove);
        canvas.addEventListener('blur', this.handlers.cancelInteraction);

        if (this.options.keybindings) {
            canvas.addEventListener('keydown', this.handlers.keydown, true);
            canvas.addEventListener('keyup', this.handlers.keyup, true);
        }
    }

    /**
     * Internal: Detach event listeners
     * @private
     */
    private _detachEventListeners(): void {
        const { map, canvas } = this._requireAttachment();
        map.off('click', this.handlers.click);
        map.off('mousemove', this.handlers.mousemove);
        map.off('mousedown', this.handlers.mousedown);
        map.off('mouseup', this.handlers.mouseup);
        map.off('mouseout', this.handlers.cancelInteraction);
        map.off('contextmenu', this.handlers.contextmenu);
        map.off('dblclick', this.handlers.dblclick);
        map.off('remove', this.handlers.remove);
        canvas.removeEventListener('blur', this.handlers.cancelInteraction);

        if (this.options.keybindings) {
            canvas.removeEventListener('keydown', this.handlers.keydown, true);
            canvas.removeEventListener('keyup', this.handlers.keyup, true);
        }
    }

    private _cancelInteraction(): void {
        this.currentMode?.cancelInteraction();
        this.clearSnapIndicator();
    }

    /**
     * Internal: Handle click events
     * @private
     */
    private _onClick(e: MapMouseEvent): void {
        if (!this.enabled || !this.currentMode) return;
        return this.currentMode.onClick(e);
    }

    /**
     * Internal: Handle mouse move events
     * @private
     */
    private _onMouseMove(e: MapMouseEvent): void {
        if (!this.enabled || !this.currentMode) return;
        return this.currentMode.onMouseMove(e);
    }

    /**
     * Internal: Handle mouse down events
     * @private
     */
    private _onMouseDown(e: MapMouseEvent): void {
        if (!this.enabled || !this.currentMode) return;
        return this.currentMode.onMouseDown(e);
    }

    /**
     * Internal: Handle mouse up events
     * @private
     */
    private _onMouseUp(e: MapMouseEvent): void {
        if (!this.enabled || !this.currentMode) return;
        return this.currentMode.onMouseUp(e);
    }

    /**
     * Internal: Handle context menu events
     * @private
     */
    private _onContextMenu(e: MapMouseEvent): void {
        if (!this.enabled || !this.currentMode) return;
        return this.currentMode.onContextMenu(e);
    }

    /**
     * Internal: Handle double-click events
     * @private
     */
    private _onDblClick(e: MapMouseEvent): void {
        if (!this.enabled || !this.currentMode) return;
        return this.currentMode.onDblClick(e);
    }

    /**
     * Internal: Handle key down events
     * @private
     */
    private _onKeyDown(e: KeyboardEvent): void {
        if (!this.enabled || !this.currentMode) return;
        if ((this.currentModeName === 'simple_select' || this.currentModeName === 'direct_select' || this.currentModeName === 'resize_shape') &&
            (e.metaKey || e.ctrlKey) && !e.altKey) {
            const key = e.key.toLowerCase();
            if (key === 'z' || key === 'y') {
                e.preventDefault();
                if (key === 'y' || e.shiftKey) this.redo();
                else this.undo();
                return;
            }
        }
        return this.currentMode.onKeyDown(e);
    }

    /**
     * Internal: Handle key up events
     * @private
     */
    private _onKeyUp(e: KeyboardEvent): void {
        if (!this.enabled || !this.currentMode) return;
        return this.currentMode.onKeyUp(e);
    }

    /**
     * Set up edge selection event listeners
     * @private
     */
    private _setupEdgeSelectionEvents(): void {
        // Listen for edge selection events
        this.events.on('edge.selected', (e) => {
            logger.debug('GPISDraw: edge.selected event', e);
            this._render();
        });

        // Listen for edge cleared events
        this.events.on('edge.cleared', () => {
            logger.debug('GPISDraw: edge.cleared event');
            this._render();
        });
    }

    /**
     * Align selected edge to vertical (X-axis)
     */
    /**
     * Align selected edge to be vertical on screen (parallel to Y-axis)
     * Rotates the map bearing so the selected edge appears vertical
     */
    alignSelectedEdgeX(): void {
        // Guard: Check if an edge is selected
        if (!this.attachment || this.attachment.detaching || !this.selection.hasSelectedEdge()) {
            return;
        }

        // Get selected edge reference
        const selectedEdgeRef = this.selection.getSelectedEdge();
        if (!selectedEdgeRef) {
            return;
        }

        // Get the feature
        const feature = this.get(selectedEdgeRef.featureId);
        if (!feature || !feature.geometry) {
            return;
        }

        // Ensure geometry type is supported
        if (feature.geometry.type !== 'Polygon' && feature.geometry.type !== 'LineString') {
            return;
        }

        // Resolve edge endpoints from geometry
        const edgePoints = this._getEdgeEndpoints(feature, selectedEdgeRef);
        if (!edgePoints) {
            return;
        }

        const { start, end } = edgePoints;

        // Calculate screen angle and determine map bearing adjustment
        const screenAngleDeg = this._calculateScreenAngle(start, end);
        const targetAngle = this._findClosestTarget(screenAngleDeg, [90, -90]);
        const bearingAdjustment = this._normalizeBearingDelta(screenAngleDeg - targetAngle);

        // Apply map rotation centered on edge midpoint
        this._applyMapRotation(start, end, bearingAdjustment);

        // Emit event for tracking
        this.events.fire('edge.alignedX', {
            featureId: selectedEdgeRef.featureId,
            edgeRef: selectedEdgeRef,
            screenAngle: screenAngleDeg,
            targetAngle: targetAngle,
            bearingAdjustment: bearingAdjustment,
            newBearing: this.map.getBearing()
        });
    }

    /**
     * Align selected edge to be horizontal on screen (parallel to X-axis)
     * Rotates the map bearing so the selected edge appears horizontal
     */
    alignSelectedEdgeY(): void {
        // Guard: Check if an edge is selected
        if (!this.attachment || this.attachment.detaching || !this.selection.hasSelectedEdge()) {
            return;
        }

        // Get selected edge reference
        const selectedEdgeRef = this.selection.getSelectedEdge();
        if (!selectedEdgeRef) {
            return;
        }

        // Get the feature
        const feature = this.get(selectedEdgeRef.featureId);
        if (!feature || !feature.geometry) {
            return;
        }

        // Ensure geometry type is supported
        if (feature.geometry.type !== 'Polygon' && feature.geometry.type !== 'LineString') {
            return;
        }

        // Resolve edge endpoints from geometry
        const edgePoints = this._getEdgeEndpoints(feature, selectedEdgeRef);
        if (!edgePoints) {
            return;
        }

        const { start, end } = edgePoints;

        // Calculate screen angle and determine map bearing adjustment
        const screenAngleDeg = this._calculateScreenAngle(start, end);
        const targetAngle = this._findClosestTarget(screenAngleDeg, [0, 180]);
        const bearingAdjustment = this._normalizeBearingDelta(screenAngleDeg - targetAngle);

        // Apply map rotation centered on edge midpoint
        this._applyMapRotation(start, end, bearingAdjustment);

        // Emit event for tracking
        this.events.fire('edge.alignedY', {
            featureId: selectedEdgeRef.featureId,
            edgeRef: selectedEdgeRef,
            screenAngle: screenAngleDeg,
            targetAngle: targetAngle,
            bearingAdjustment: bearingAdjustment,
            newBearing: this.map.getBearing()
        });
    }

    /**
     * Extract edge endpoint coordinates from feature geometry
     * @private
     * @param {Object} feature - GeoJSON feature
     * @param {Object} edgeRef - Edge reference with featureId, ringIndex, startIdx, endIdx
     * @returns {Object|null} Object with start and end LngLat arrays, or null if invalid
     */
    private _getEdgeEndpoints(feature: DrawFeature, edgeRef: EdgeReference): { start: Position; end: Position } | null {
        let start: Position | undefined;
        let end: Position | undefined;

        if (feature.geometry.type === 'Polygon') {
            const ring = feature.geometry.coordinates[edgeRef.ringIndex || 0];
            if (!ring) return null;
            start = ring[edgeRef.startIdx];
            end = ring[edgeRef.endIdx];
        } else if (feature.geometry.type === 'LineString') {
            const coords = feature.geometry.coordinates;
            start = coords[edgeRef.startIdx];
            end = coords[edgeRef.endIdx];
        }

        if (!start || !end) return null;

        return { start, end };
    }

    /**
     * Calculate the angle of an edge in screen coordinates
     * @private
     * @param {Array} startLngLat - Start point [lng, lat]
     * @param {Array} endLngLat - End point [lng, lat]
     * @returns {number} Angle in degrees (0° = right, 90° = down, -90° = up, ±180° = left)
     */
    private _calculateScreenAngle(startLngLat: Position, endLngLat: Position): number {
        // Project geographic coordinates to screen pixel coordinates
        const pointA = this.map.project([startLngLat[0], startLngLat[1]]);
        const pointB = this.map.project([endLngLat[0], endLngLat[1]]);

        // Calculate angle using atan2(dy, dx)
        const dx = pointB.x - pointA.x;
        const dy = pointB.y - pointA.y;
        const angleRad = Math.atan2(dy, dx);

        // Convert to degrees
        return angleRad * 180 / Math.PI;
    }

    /**
     * Find the closest target angle from a list of candidates
     * @private
     * @param {number} currentAngle - Current angle in degrees
     * @param {Array<number>} targets - Array of target angles in degrees
     * @returns {number} The closest target angle
     */
    private _findClosestTarget(currentAngle: number, targets: number[]): number {
        let closestTarget = targets[0];
        let minDelta = Math.abs(currentAngle - closestTarget);

        for (let i = 1; i < targets.length; i++) {
            let delta = Math.abs(currentAngle - targets[i]);
            // Handle angle wrap-around (e.g., -170° is closer to 180° than 0°)
            if (delta > 180) delta = 360 - delta;

            if (delta < minDelta) {
                minDelta = delta;
                closestTarget = targets[i];
            }
        }

        return closestTarget;
    }

    /**
     * Normalize bearing delta to [-180, 180] range
     * @private
     * @param {number} delta - Bearing delta in degrees
     * @returns {number} Normalized delta in range [-180, 180]
     */
    private _normalizeBearingDelta(delta: number): number {
        let normalized = delta;
        if (normalized > 180) normalized -= 360;
        if (normalized < -180) normalized += 360;
        return normalized;
    }

    /**
     * Apply map rotation with smooth animation
     * @private
     * @param {Array} startLngLat - Start point of edge [lng, lat]
     * @param {Array} endLngLat - End point of edge [lng, lat]
     * @param {number} bearingAdjustment - Degrees to rotate map bearing
     */
    private _applyMapRotation(startLngLat: Position, endLngLat: Position, bearingAdjustment: number): void {
        const currentBearing = this.map.getBearing();
        const newBearing = currentBearing + bearingAdjustment;
        const centerPoint = computeEdgeMidpoint(startLngLat, endLngLat);

        this.map.easeTo({
            bearing: newBearing,
            center: [centerPoint[0], centerPoint[1]],
            duration: 500
        });
    }

    /**
     * Set axis guides enabled state
     * @param {boolean} enabled - Enable/disable axis guides
     * @returns {GPISDraw}
     */
    setAxisGuidesEnabled(enabled: boolean): this {
        return this.setGuideOptions({ enabled });
    }

    /**
     * Set axis guide tolerance
     * @param {number} tolerance - Tolerance in pixels
     * @returns {GPISDraw}
     */
    setAxisGuideTolerance(tolerance: number): this {
        return this.setGuideOptions({ tolerance });
    }

    /**
     * Set axis guide style (color, line type, width)
     * @param {Object} style - Partial style overrides
     * @returns {Object} - Sanitized axis guide style
     */
    setAxisGuideStyle(style: Partial<AxisGuideStyle> = {}): AxisGuideStyle {
        this.setGuideOptions({ style });
        return this.axisGuideStyle;
    }

    /** Update axis guides as one configuration group. */
    setGuideOptions(options: GuideOptions = {}): this {
        if (options.enabled !== undefined) {
            this.options.axisGuidesEnabled = !!options.enabled;
            this.axisGuidesEnabled = this.options.axisGuidesEnabled;
        }
        if (typeof options.tolerance === 'number' && Number.isFinite(options.tolerance)) {
            this.options.axisGuideTolerance = Math.max(0, options.tolerance);
            this.axisGuideTolerance = this.options.axisGuideTolerance;
        }
        if (options.style !== undefined) {
            this.axisGuideStyle = sanitizeAxisGuideStyle({ ...this.axisGuideStyle, ...options.style });
            this.options.axisGuideStyle = this.axisGuideStyle;
            this.attachment?.renderer.setAxisGuideStyle(this.axisGuideStyle);
        }
        this.currentMode?.onGuideOptionsChange?.({
            enabled: this.axisGuidesEnabled,
            tolerance: this.axisGuideTolerance,
            style: this.axisGuideStyle
        });
        return this;
    }

    /** Update measurement display options and refresh the active mode. */
    setMeasurementOptions(options: Partial<MeasurementSettingsData> = {}): this {
        this.measurements.update(options);
        this.currentMode?.onMeasurementOptionsChange?.(this.measurements.getSettings());
        this._render();
        return this;
    }

    /**
     * Set snap mode ('normal' | 'offset' | 'disabled')
     * Also keeps snapEnabled in sync for backward compatibility.
     * @param {string} mode
     * @returns {GPISDraw}
     */
    setSnapMode(mode: SnapMode): this {
        this.snapMode = this.options.snapMode = normalizeSnapMode(mode);
        this.snapEnabled = this.options.snapEnabled = this.snapMode !== 'disabled';
        if (!this.snapEnabled) this.clearSnapIndicator();
        logger.debug('GPISDraw: Snap mode set to', this.snapMode, 'snapEnabled:', this.snapEnabled);
        return this;
    }

    /**
     * Set snap targets ('all' | 'vertices') — the target-source axis, orthogonal to
     * snapMode. 'vertices' = vertex-only (suppress segment/edge snapping).
     * @param {string} targets
     * @returns {GPISDraw}
     */
    setSnapTargets(targets: SnapTargets): this {
        const allowed = new Set<SnapTargets>(['all', 'vertices']);
        const next: SnapTargets = typeof targets === 'string' ? targets : 'all';
        this.snapTargets = allowed.has(next) ? next : 'all';
        logger.debug('GPISDraw: Snap targets set to', this.snapTargets);
        return this;
    }

    /**
     * Backward-compat: set legacy snapEnabled flag.
     * Maps to snapMode automatically.
     * @param {boolean} enabled
     * @returns {GPISDraw}
     */
    setSnapEnabled(enabled: boolean): this {
        if (!enabled) return this.setSnapMode('disabled');
        return this.setSnapMode(this.snapMode === 'disabled' ? 'normal' : this.snapMode);
    }

    /** Update snapping as one configuration group. */
    setSnapOptions(options: SnapOptions = {}): this {
        if (options.mode !== undefined) this.setSnapMode(options.mode);
        else if (options.enabled !== undefined) this.setSnapEnabled(options.enabled);
        if (options.targets !== undefined) this.setSnapTargets(options.targets);
        if (typeof options.distance === 'number' && Number.isFinite(options.distance)) this.snapDistance = Math.max(1, options.distance);
        return this;
    }
}
