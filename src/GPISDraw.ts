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
import { KeyboardInput, arrowOffsets } from './core/KeyboardInput.js';
import { TouchInput } from './core/TouchInput.js';
import { defaultStyles } from './styles/default.js';
import { calculateCentroid, combinePolygons, computeEdgeMidpoint, listHoles } from './utils/geometry.js';
import { removeHole } from './utils/geometryEdits.js';
import { createGeometryTransform } from './utils/geometryTransform.js';
import { parseSnapGrid, type SnapGrid } from './utils/snapGrid.js';
import { isPolygonArea, isPolygonAreaCandidate } from './utils/polygonArea.js';
import { applyPolygonCut } from './utils/polygonCut.js';
import { applyPolygonMerge } from './utils/polygonMerge.js';
import { applyPolygonSplit, isPolygonSplitLine } from './utils/polygonSplit.js';
import logger, { setDebugEnabled } from './core/logger.js';
import { DrawPolygonMode } from './modes/DrawPolygonMode.js';
import { DrawHoleMode } from './modes/DrawHoleMode.js';
import { DrawLineStringMode } from './modes/DrawLineStringMode.js';
import { DrawFreehandLineMode } from './modes/DrawFreehandLineMode.js';
import { DrawTraceLineMode } from './modes/DrawTraceLineMode.js';
import { DrawRectangleMode } from './modes/DrawRectangleMode.js';
import { DrawCircleMode } from './modes/DrawCircleMode.js';
import { ResizeShapeMode } from './modes/ResizeShapeMode.js';
import { DrawPointMode } from './modes/DrawPointMode.js';
import { SimpleSelectMode } from './modes/SimpleSelectMode.js';
import { BoxSelectMode } from './modes/BoxSelectMode.js';
import { LassoSelectMode } from './modes/LassoSelectMode.js';
import { MoveFeaturesMode } from './modes/MoveFeaturesMode.js';
import { DirectSelectMode } from './modes/DirectSelectMode.js';
import { StaticMode } from './modes/StaticMode.js';
import { CustomMode } from './modes/CustomMode.js';
import { SnapPlugin } from './plugins/SnapPlugin.js';
import { VertexPlugin } from './plugins/VertexPlugin.js';
import { circleCenters, resizableShape } from './utils/resizableShape.js';
import type { Feature, FeatureCollection, Geometry, Point, Polygon, Position } from 'geojson';
import type { Map as MapLibreMap, MapMouseEvent, MapTouchEvent } from 'maplibre-gl';
import type { BaseMode } from './modes/BaseMode.js';
import type { DrawEngine, DrawPlugin, DrawPointerEvent, SnapControl, VertexControl } from './core/types.js';
import type { DrawStyle } from './styles/default.js';
import type { EdgeReference } from './core/SelectionManager.js';
import type { GeometryTransform } from './utils/geometryTransform.js';
import type {
    AxisGuideStyle,
    CustomModeContext,
    DrawActionState,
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
import type { DrawFeature, DrawProperties, FeatureId } from './core/FeatureStore.js';

type ModeConstructor = new (draw: DrawEngine) => BaseMode;
type CustomModeName<Options extends object> = Exclude<Extract<keyof Options, string>, DrawModeName>;
type CustomModeArguments<Options extends object> = {
    [Name in CustomModeName<Options>]: undefined extends Options[Name]
        ? [modeName: Name, options?: Options[Name]]
        : [modeName: Name, options: Options[Name]];
}[CustomModeName<Options>];
type PolygonFeature = DrawFeature & { geometry: Polygon };

function isOrdinaryPolygon(feature: DrawFeature | null): feature is PolygonFeature {
    return feature?.geometry?.type === 'Polygon' && feature.properties.shapeType !== 'circle' &&
        feature.properties.shapeType !== 'rectangle';
}

interface ResolvedGPISDrawOptions extends GPISDrawOptions {
    [key: string]: unknown;
    displayControlsDefault: boolean;
    keybindings: boolean;
    selectionBuffer: number;
    touchHitBuffer: number;
    snapMode: SnapMode;
    snapTargets: SnapTargets;
    snapEnabled: boolean;
    snapDistance: number;
    singleFeatureMode: boolean;
    sharedVertexEditing: boolean;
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
    mouseout: (event: MapMouseEvent) => void;
    contextmenu: (event: MapMouseEvent) => void;
    dblclick: (event: MapMouseEvent) => void;
    touchstart: (event: MapTouchEvent) => void;
    touchmove: (event: MapTouchEvent) => void;
    touchend: (event: MapTouchEvent) => void;
    touchcancel: (event: MapTouchEvent) => void;
    remove: () => void;
    canvasFocus: () => void;
    canvasBlur: () => void;
    keydown: (event: KeyboardEvent) => void;
    keyup: (event: KeyboardEvent) => void;
}

interface DrawAttachment {
    readonly map: MapLibreMap;
    readonly canvas: HTMLCanvasElement;
    readonly renderer: Renderer;
    readonly touch: TouchInput;
    readonly keyboard: KeyboardInput | null;
    placementAnchor: LngLat | null;
    cursor: { previous: string; priority: string; applied: string } | null;
    suppressMouseClick: boolean;
    detaching: boolean;
}

let nextSourceId = 0;

const DEFAULT_AXIS_GUIDE_STYLE: AxisGuideStyle = {
    color: '#00ffff',
    lineType: 'dashed',
    lineWidth: 2
};

const AXIS_GUIDE_LINE_TYPES = new Set<AxisGuideStyle['lineType']>(['solid', 'dashed', 'dotted']);

function usesDrawingCursor(name: string, mode: BaseMode): boolean {
    return !(mode instanceof CustomMode) && (name.startsWith('draw_') || name === 'extend_line' ||
        name === 'move_features' || name === 'box_select' || name === 'lasso_select');
}

function isPlacementMode(name: string, mode: BaseMode): boolean {
    return name !== 'draw_freehand_line' && name !== 'lasso_select' &&
        (name !== 'draw_trace_line' || !mode.canFinish()) && usesDrawingCursor(name, mode);
}

function isBuiltInModeOptions(options: unknown): options is Record<string, unknown> {
    return typeof options === 'object' && options !== null;
}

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

export default class GPISDraw<CustomOptions extends object = object> {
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
    private readonly modes = new Map<string, () => BaseMode>();
    private readonly plugins = new Map<string, DrawPlugin>();
    private currentMode: BaseMode | null = null;
    private currentModeName: DrawModeName<CustomOptions> = 'simple_select';
    private lastActionState: DrawActionState = { canFinish: false, canCancel: false };
    private placementClick = false;
    private readonly handlers: DrawHandlers;
    private attachment: DrawAttachment | null = null;
    private snapReferenceFeatures: FeatureCollection<Geometry | null> | null;
    private snapIntersections: boolean;
    private snapGrid: SnapGrid | null;
    private enabled = true;
    private replayingHistory = false;
    private holeMarkers: { featureId: FeatureId; selected: number } | null = null;

    constructor(...[input]: keyof CustomOptions extends never
        ? [options?: GPISDrawOptions<CustomOptions>]
        : [options: GPISDrawOptions<CustomOptions>]
    ) {
        const { modes, ...options }: Omit<GPISDrawOptions, 'modes'> & { modes?: object } = input ?? {};
        setDebugEnabled(options.debug);

        const { referenceFeatures, grid, ...snapOptions } = options.snapOptions ?? {};
        this.snapReferenceFeatures = referenceFeatures ? structuredClone(referenceFeatures) : null;
        this.snapIntersections = snapOptions.intersections === true;
        this.snapGrid = parseSnapGrid(grid) ?? null;
        const guideOptions = options.guideOptions || {};
        const { selectionBuffer, touchHitBuffer } = options;
        const snapMode = initialSnapMode(options);
        const sanitizedAxisGuideStyle = sanitizeAxisGuideStyle(guideOptions.style || options.axisGuideStyle);
        this.options = {
            ...options,
            snapOptions: options.snapOptions && snapOptions,
            displayControlsDefault: options.displayControlsDefault !== false,
            keybindings: options.keybindings !== false,
            selectionBuffer: typeof selectionBuffer === 'number' && Number.isFinite(selectionBuffer)
                ? Math.max(0, selectionBuffer) : 5,
            touchHitBuffer: typeof touchHitBuffer === 'number' && Number.isFinite(touchHitBuffer)
                ? Math.max(0, touchHitBuffer) : 16,
            snapMode,
            snapTargets: snapOptions.targets || options.snapTargets || 'all',
            snapEnabled: snapMode !== 'disabled',
            snapDistance: typeof snapOptions.distance === 'number' && Number.isFinite(snapOptions.distance)
                ? Math.max(1, snapOptions.distance)
                : (typeof options.snapDistance === 'number' && Number.isFinite(options.snapDistance) ? Math.max(1, options.snapDistance) : 12),
            singleFeatureMode: options.singleFeatureMode || false,
            sharedVertexEditing: options.sharedVertexEditing === true,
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
            mouseout: event => {
                if (!this.attachment?.touch.isTouchMouseEvent(event?.originalEvent)) this._cancelInteraction();
            },
            contextmenu: this._onContextMenu.bind(this),
            dblclick: this._onDblClick.bind(this),
            touchstart: this._onTouchStart.bind(this),
            touchmove: event => this.attachment?.touch.move(event),
            touchend: event => {
                const attachment = this.attachment;
                const mode = this.currentMode;
                const tap = attachment?.touch.end(event);
                if (!attachment || !tap || this.currentMode !== mode) return;
                this._activate(tap);
                if (mode?.getPendingPlacement()) attachment.touch.markPlacementTap();
            },
            touchcancel: event => { this.attachment?.touch.end(event); },
            remove: () => { this.remove(); },
            canvasFocus: this._syncKeyboardTarget.bind(this),
            canvasBlur: () => {
                this.attachment?.keyboard?.blur();
                this._cancelInteraction();
            },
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
        this._registerCustomModes(modes);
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

        const renderer = new Renderer(map, this.options.styles, this.options.sourcePrefix, this, () => {
            if (this.currentMode instanceof DrawTraceLineMode) this.currentMode.validateInteraction();
        });
        const canvas = map.getCanvas();
        const touch = new TouchInput(map, canvas.ownerDocument, () => this._cancelInteraction());
        const keyboard = this.options.keybindings ? new KeyboardInput(map.getContainer(), canvas) : null;
        this.attachment = {
            map, canvas, renderer, touch, keyboard, placementAnchor: null, cursor: null,
            suppressMouseClick: false, detaching: false
        };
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
            this._setDrawingCursor(attachment, false);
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
            this._notifyActionChange();
        }
        return this;
    }

    /**
     * Change drawing mode
     * @param {string} modeName - Mode name
     * @param {Object} options - Mode options
     */
    changeMode<M extends DrawModeName>(
        ...[modeName, options]: [modeName: M, options?: DrawModeOptions[M]] | CustomModeArguments<CustomOptions>
    ): this {
        const attachment = this.attachment;
        if (!attachment || attachment.detaching) return this;
        if (modeName === 'move_features' && this.getSelected().length === 0) return this;

        const createMode = this.modes.get(modeName);
        if (!createMode) {
            logger.error(`Mode "${modeName}" not found`);
            return this;
        }

        const previousMode = this.currentModeName;
        const previous = this.currentMode;
        attachment.touch.cancelInteraction();

        // Clear edge selection when switching away from DirectSelect mode
        if (previousMode === 'direct_select' && modeName !== 'direct_select') {
            this.selection.clearSelectedEdge();
        }
        if (this.attachment !== attachment || this.currentMode !== previous) return this;

        this.currentMode = null;
        previous?.onStop();
        if (this.attachment !== attachment || this.currentMode) return this;
        this.clearSnapIndicator();
        attachment.keyboard?.announce('');
        attachment.renderer.setPointOverlay('cursor-preview', null);

        const mode = createMode();
        this.currentModeName = modeName;
        this.currentMode = mode;
        this.placementClick = false;
        this._setDrawingCursor(attachment, usesDrawingCursor(modeName, mode) ? this.options.drawingCursor ?? 'crosshair' : false);
        try {
            mode.state = mode instanceof CustomMode
                ? mode.onSetup(options)
                : mode.onSetup(isBuiltInModeOptions(options) ? options : undefined);
        } catch (error) {
            if (mode instanceof CustomMode && this.currentMode === mode) {
                this.currentModeName = previousMode;
                try {
                    this.changeMode('simple_select');
                } catch (recoveryError) {
                    logger.error('Could not restore selection after custom mode setup failed', recoveryError);
                }
            }
            throw error;
        }
        if (this.currentMode !== mode) return this;

        // Fire mode change event
        this.events.fire('draw.modechange', {
            mode: modeName,
            previousMode
        });

        // Trigger re-render
        this._render();
        this._notifyActionChange();

        return this;
    }

    private _setDrawingCursor(attachment: DrawAttachment, cursor: string | false): void {
        const { style } = attachment.canvas;
        const current = attachment.cursor;
        if (current && style.cursor === current.applied && style.getPropertyPriority('cursor') === '') {
            style.setProperty('cursor', current.previous, current.priority);
        }
        attachment.cursor = null;
        if (cursor) {
            const previous = style.cursor;
            const priority = style.getPropertyPriority('cursor');
            style.setProperty('cursor', cursor);
            attachment.cursor = { previous, priority, applied: style.cursor };
        }
    }

    /**
     * Get current mode name
     * @returns {string}
     */
    getMode(): DrawModeName<CustomOptions> {
        return this.currentModeName;
    }

    getActionState(): DrawActionState {
        const mode = this.enabled ? this.currentMode : null;
        const placement = mode?.getPendingPlacement()?.step;
        const traceDirection = mode instanceof DrawTraceLineMode ? mode.getTraceDirection() : undefined;
        return {
            canFinish: mode?.canFinish() ?? false,
            canCancel: mode?.canCancel() ?? false,
            ...(placement ? { placement } : {}),
            ...(traceDirection ? { traceDirection } : {})
        };
    }

    finish(): boolean {
        const finished = this.enabled && (this.currentMode?.finish() ?? false);
        this._notifyActionChange();
        return finished;
    }

    cancel(): boolean {
        const canceled = this.enabled && (this.attachment?.touch.cancelInteraction() || (this.currentMode?.cancel() ?? false));
        this._notifyActionChange();
        return canceled;
    }

    reverseTrace(): boolean {
        const mode = this.currentMode;
        const reversed = this.enabled && mode instanceof DrawTraceLineMode && mode.reverseTrace();
        this._notifyActionChange();
        return reversed;
    }

    private _notifyActionChange(): void {
        this._syncKeyboardTarget();
        const state = this.getActionState();
        const previous = this.lastActionState;
        if (state.canFinish === previous.canFinish && state.canCancel === previous.canCancel &&
            state.placement === previous.placement && state.traceDirection === previous.traceDirection) return;
        this.lastActionState = state;
        this.events.fire('draw.actionchange', { ...state });
    }

    /**
     * Add a feature
     * @param {Object} feature - GeoJSON feature
     * @returns {Array<string>} - Array of added feature IDs
     */
    add(feature: Feature<Geometry> | FeatureCollection<Geometry>): FeatureId[] {
        const { ids } = this.store.edit(() => {
            const features = feature.type === 'FeatureCollection' ? feature.features : [feature];
            if (features.length > 1) this.store.reserveIds(features);
            const deletions: DrawFeature[][] = [];
            const ids = features.map(f => {
                if (this.options.singleFeatureMode && this.store.count() > 0) {
                    deletions.push(this.store.getAll().features);
                    this.store.deleteAll();
                }

                let properties: DrawProperties = f.properties ?? {};
                if (f.geometry?.type === 'Polygon' && properties.shapeType === 'circle' && 'circleCenter' in properties) {
                    properties = { ...properties };
                    delete properties.circleCenter;
                }
                return this.store.add({ ...f, properties });
            });
            return { ids, deletions };
        }, ({ deletions }) => {
            if (deletions.length) {
                this.selection.clearSelection();
                for (const deleted of deletions) this._notifyDeletedFeatures(deleted);
            }
            this._render();
        });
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
        this.store.edit(() => {
            const deletedFeatures: DrawFeature[] = [];
            for (const featureId of ids) {
                const feature = this.store.get(featureId);
                if (feature && this.store.delete(featureId)) deletedFeatures.push(feature);
            }
            return deletedFeatures;
        }, deletedFeatures => {
            this._notifyDeletedFeatures(deletedFeatures);
            this._render();
        });
        return this;
    }

    /**
     * Delete all features
     */
    deleteAll(): this {
        this.store.edit(() => {
            const features = this.store.getAll().features;
            this.store.deleteAll();
            return features;
        }, features => {
            this.selection.clearSelection();
            this._notifyDeletedFeatures(features);
            this._render();
        });
        return this;
    }

    private _notifyDeletedFeatures(features: DrawFeature[]): void {
        if (!features.length) return;
        this.selection.deselect(features.map(({ id }) => id));
        this.events.fire('draw.delete', { features });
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
        if (this.snapIntersections || this.snapGrid) this._getPlugin('snap')?.refreshIndicator();
        this.events.fire('draw.historychange', { canUndo: this.canUndo(), canRedo: this.canRedo() });
    }

    private _replayHistory(action: 'undo' | 'redo'): boolean {
        if (this.replayingHistory) return false;
        this.replayingHistory = true;
        try {
            const replay = this.store.replay(action);
            if (!replay) return false;

            const selectedIds = this.getSelectedIds().filter(id => this.store.has(id));
            this.selection.clearSelection();
            this.selection.clearSelectedEdge();
            this.selection.select(selectedIds);
            if (this.attachment && !this.attachment.detaching && this.getMode() !== 'static') {
                this.changeMode('simple_select', { featureIds: selectedIds });
            }
            this._render();

            const { deleted, created, updated } = replay;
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

    /** Check selection and mode eligibility for Combine polygons. */
    canCombineSelectedPolygons(): boolean {
        return this._selectedPolygonsForCombine() !== null;
    }

    /** Combine separated polygons in collection order and return the first feature's ID. */
    combineSelectedPolygons(): FeatureId | null {
        const selected = this._selectedPolygonsForCombine();
        if (!selected) return null;
        const byId = new Map(selected.map(feature => [feature.id, feature]));
        const ordered = this.store.getIds().flatMap(id => byId.get(id) ?? []);
        const geometry = combinePolygons(ordered.map(feature => feature.geometry));
        if (!geometry) return null;

        const [{ id }, ...removed] = ordered;
        try {
            this.store.edit(() => {
                this.store.update(id, { geometry });
                const updated = this.store.get(id);
                if (updated?.geometry !== geometry) throw new Error('Could not update the first polygon');
                for (const feature of removed) {
                    if (!this.store.delete(feature.id)) throw new Error('Could not remove a combined polygon');
                }
                return updated;
            }, updated => {
                this.selection.clearSelection();
                this.selection.select(id);
                if (this.selection.hasSelectedEdge()) this.selection.clearSelectedEdge();
                this.events.fire('draw.delete', { features: removed });
                this.events.fire('draw.update', { features: [updated], action: 'combine_polygons' });
                this._render();
            });
        } catch (error) {
            logger.warn('GPISDraw: Failed to combine polygons', error);
            return null;
        }
        return id;
    }

    private _selectedPolygonsForCombine(): PolygonFeature[] | null {
        if (this.getMode() !== 'simple_select' || this.getSingleFeatureMode()) return null;
        const ids = this.getSelectedIds();
        if (ids.length < 2) return null;
        const features = ids.map(id => this.store.get(id));
        return features.every(isOrdinaryPolygon) ? features : null;
    }

    /** Check selection and mode eligibility for Merge polygons. */
    canMergeSelectedPolygons(): boolean {
        if (this.getMode() !== 'simple_select' || this.getSingleFeatureMode()) return false;
        const ids = this.getSelectedIds();
        return ids.length >= 2 && ids.every(id => isPolygonAreaCandidate(this.store.get(id)));
    }

    /** Merge the selected areas and keep the survivor selected. */
    mergeSelectedPolygons(): FeatureId | null {
        return this.canMergeSelectedPolygons() ? this.mergePolygons(this.getSelectedIds()) : null;
    }

    /** Union the areas by exact ID and return the first input's ID in collection order. */
    mergePolygons(ids: readonly FeatureId[]): FeatureId | null {
        try {
            const { survivor } = this.store.edit(() => applyPolygonMerge(this.store, ids), ({ survivor, removed }) => {
                if (this.selection.isSelected(survivor.id) || removed.some(({ id }) => this.selection.isSelected(id))) {
                    this.selection.setSelectedPoints(null);
                }
                if (this.selection.getSelectedEdge()?.featureId === survivor.id) this.selection.clearSelectedEdge();
                this._notifyDeletedFeatures(removed);
                this.events.fire('draw.update', { features: [survivor], action: 'merge_polygons' });
                this._render();
            });
            return survivor.id;
        } catch {
            return null;
        }
    }

    /** Check whether Cut polygon is available for the two selected features. */
    canCutSelectedPolygons(): boolean {
        const ids = this._cutSelection();
        return ids !== null && ids.every(id => isPolygonArea(this.store.get(id)));
    }

    /** Cut the first selected feature with the second in simple-select mode. */
    cutSelectedPolygons(): boolean {
        const ids = this._cutSelection();
        return ids !== null && this.cutPolygon(...ids);
    }

    private _cutSelection(): [FeatureId, FeatureId] | null {
        const ids = this.getSelectedIds();
        return this.getMode() === 'simple_select' && ids.length === 2 ? [ids[0], ids[1]] : null;
    }

    /** Subtract the cutter from the subject by exact ID and return whether the subject changed. */
    cutPolygon(subjectId: FeatureId, cutterId: FeatureId): boolean {
        try {
            const result = this.store.edit(() => applyPolygonCut(this.store, subjectId, cutterId), result => {
                if (result.kind === 'unchanged') return;
                const { feature } = result;
                if (result.kind === 'removed') {
                    this._notifyDeletedFeatures([feature]);
                } else {
                    if (this.selection.getSelectedEdge()?.featureId === subjectId) this.selection.clearSelectedEdge();
                    this.events.fire('draw.update', { features: [feature], action: 'cut_polygon' });
                }
                this._render();
            });
            return result.kind !== 'unchanged';
        } catch {
            return false;
        }
    }

    /** Check for one eligible polygon and one eligible split line in simple-select mode. */
    canSplitSelectedPolygon(): boolean {
        return this._polygonSplitSelection() !== null;
    }

    /** Split the selected polygon and select both results. */
    splitSelectedPolygon(): FeatureId | null {
        const ids = this._polygonSplitSelection();
        return ids ? this._splitPolygon(...ids, true) : null;
    }

    private _polygonSplitSelection(): [subjectId: FeatureId, lineId: FeatureId] | null {
        const ids = this.getSelectedIds();
        if (this.getMode() !== 'simple_select' || ids.length !== 2) return null;
        const [first, second] = ids.map(id => this.store.get(id));
        if (!first || !second) return null;
        const [line, subject] = first.geometry?.type === 'LineString' ? [first, second] : [second, first];
        return isPolygonSplitLine(line) && isPolygonArea(subject) ? [subject.id, line.id] : null;
    }

    /** Keep the left side at subjectId and return the new right-side ID. */
    splitPolygon(subjectId: FeatureId, lineId: FeatureId): FeatureId | null {
        return this._splitPolygon(subjectId, lineId, false);
    }

    private _splitPolygon(subjectId: FeatureId, lineId: FeatureId, selectResults: boolean): FeatureId | null {
        try {
            const result = this.store.edit(() => applyPolygonSplit(this.store, subjectId, lineId), result => {
                if (!result) return;
                if (this.selection.getSelectedEdge()?.featureId === subjectId) this.selection.clearSelectedEdge();
                this.events.fire('draw.update', { features: [result.left], action: 'split_polygon' });
                this.events.fire('draw.create', { features: [result.right] });
                if (selectResults) this.select([subjectId, result.right.id]);
                else this._render();
            });
            return result?.right.id ?? null;
        } catch {
            return null;
        }
    }

    /** Rotate and scale the simple-select selection in Web Mercator as one edit. */
    transformSelectedFeatures(transform: GeometryTransform): boolean {
        if (this.getMode() !== 'simple_select') return false;
        const ids = new Set(this.getSelectedIds());
        if (!ids.size) return false;
        const features: DrawFeature[] = this.store.getAll().features;
        const selected = features.filter(({ id }) => ids.has(id));
        if (selected.length !== ids.size) return false;

        let updates: { feature: DrawFeature; geometry: Geometry }[];
        try {
            const apply = createGeometryTransform(transform);
            updates = selected.flatMap(feature => {
                const geometry = apply(feature);
                return geometry === feature.geometry ? [] : [{ feature, geometry }];
            });
        } catch {
            return false;
        }
        if (!updates.length) return false;

        this.store.edit(() => {
            for (const { feature, geometry } of updates) this.store.update(feature.id, { geometry });
        }, () => {
            this.events.fire('draw.update', { features: updates.map(({ feature }) => feature), action: 'transform' });
            this._render();
        });
        return true;
    }

    /**
     * Set a feature property
     * @param {string} id - Feature ID
     * @param {string} key - Property key
     * @param {*} value - Property value
     */
    setFeatureProperty(id: FeatureId, key: string, value: unknown): this {
        this.store.edit(() => this.store.setProperty(id, key, value), () => this._render());
        return this;
    }

    setSharedVertexEditing(enabled: boolean): this {
        this.options.sharedVertexEditing = enabled === true;
        return this;
    }

    /**
     * Set single feature mode
     * @param {boolean} enabled - Enable/disable single feature mode
     * @returns {GPISDraw}
     */
    setSingleFeatureMode(enabled: boolean): this {
        const singleFeatureMode = !!enabled;
        if (this.options.singleFeatureMode !== singleFeatureMode) {
            this.options.singleFeatureMode = singleFeatureMode;
            logger.info('GPISDraw: Single feature mode', enabled ? 'enabled' : 'disabled');
            this.events.fire('draw.singlefeaturemodechange', { singleFeatureMode });
        }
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
        const geometry = feature && removeHole(feature.geometry, index);
        if (!geometry) return false;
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
        return vertex.splitLineAtPoint(featureId, lng, lat);
    }

    /**
     * Register a built-in mode
     * @param {string} name - Mode name
     * @param {Class} ModeClass - Mode class
     */
    private addMode(name: DrawModeName, ModeClass: ModeConstructor): this {
        this.modes.set(name, () => new ModeClass(this));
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

    on<K extends keyof GPISDrawEventMap>(type: K, handler: (event: GPISDrawEventMap<CustomOptions>[K]) => void): this {
        this.events.on(type, handler);
        return this;
    }

    off<K extends keyof GPISDrawEventMap>(type: K, handler: (event: GPISDrawEventMap<CustomOptions>[K]) => void): this {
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
        attachment.touch.validateDrag();
        if (this.attachment !== attachment || attachment.detaching) return;
        const mode = this.currentMode;
        mode?.validateInteraction();
        if (this.currentMode !== mode) return;

        const anchor = mode?.getPendingPlacement()?.anchor ?? null;
        const placementChanged = attachment.placementAnchor !== anchor;
        if (placementChanged) {
            attachment.placementAnchor = anchor;
            attachment.renderer.setPointOverlay('placement-anchor', anchor ? {
                type: 'Feature',
                geometry: { type: 'Point', coordinates: [anchor.lng, anchor.lat] },
                properties: {}
            } : null);
        }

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
        const circleMarkers: Feature<Point, DrawProperties>[] = [];
        const enrichedFeatures = allFeatures.map(feature => {
            const isSelected = feature.id !== undefined && selectedIds.has(feature.id);
            const preview = previews.get(feature.id);
            for (const coordinates of circleCenters(preview ?? feature)) {
                circleMarkers.push({
                    type: 'Feature',
                    geometry: { type: 'Point', coordinates },
                    properties: { meta: 'circle-center' }
                });
            }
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
            features: [
                ...enrichedFeatures, ...modeFeatures, ...circleMarkers,
                ...this._holeMarkerFeatures(previews.get(this.holeMarkers?.featureId))
            ]
        });

        // Fire render event
        this.events.fire('draw.render');
        if (placementChanged) this._notifyActionChange();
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
        this.addMode('draw_freehand_line', DrawFreehandLineMode);
        this.modes.set('draw_trace_line', () => new DrawTraceLineMode(this, () => this.snapReferenceFeatures));
        this.addMode('extend_line', DrawLineStringMode);
        this.addMode('draw_rectangle', DrawRectangleMode);
        this.addMode('draw_circle', DrawCircleMode);
        this.addMode('draw_circle_hole', DrawCircleMode);
        this.addMode('resize_shape', ResizeShapeMode);
        this.addMode('move_features', MoveFeaturesMode);
        this.addMode('draw_point', DrawPointMode);
        this.addMode('simple_select', SimpleSelectMode);
        this.addMode('box_select', BoxSelectMode);
        this.addMode('lasso_select', LassoSelectMode);
        this.addMode('direct_select', DirectSelectMode);
        this.addMode('static', StaticMode);
    }

    private _registerCustomModes(catalog?: object): void {
        const entries: [string, unknown][] = Object.entries(catalog ?? {});
        for (const [name, factory] of entries) {
            if (this.modes.has(name)) throw new Error(`Custom mode "${name}" conflicts with a built-in mode`);
            if (typeof factory !== 'function') throw new TypeError(`Custom mode "${name}" requires a factory`);
            const create = (context: CustomModeContext<unknown>): unknown => Reflect.apply(factory, undefined, [context]);
            this.modes.set(name, () => new CustomMode(this, create));
        }
    }

    private _initializePlugins(): void {
        this.addPlugin('snap', new SnapPlugin({
            getQueryLayers: this.options.snapQueryLayers,
            getReferenceFeatures: () => this.snapReferenceFeatures,
            getIntersectionsEnabled: () => this.snapIntersections,
            getGrid: () => this.snapGrid,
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
        const { map, canvas, touch, keyboard } = this._requireAttachment();
        map.on('click', this.handlers.click);
        map.on('mousemove', this.handlers.mousemove);
        map.on('mousedown', this.handlers.mousedown);
        map.on('mouseup', this.handlers.mouseup);
        map.on('mouseout', this.handlers.mouseout);
        map.on('contextmenu', this.handlers.contextmenu);
        map.on('dblclick', this.handlers.dblclick);
        map.on('touchstart', this.handlers.touchstart);
        map.on('touchmove', this.handlers.touchmove);
        map.on('touchend', this.handlers.touchend);
        map.on('touchcancel', this.handlers.touchcancel);
        map.on('remove', this.handlers.remove);
        touch.attach();
        canvas.addEventListener('blur', this.handlers.canvasBlur);

        if (keyboard) {
            canvas.addEventListener('focus', this.handlers.canvasFocus);
            canvas.addEventListener('keydown', this.handlers.keydown, true);
            canvas.addEventListener('keyup', this.handlers.keyup, true);
        }
    }

    /**
     * Internal: Detach event listeners
     * @private
     */
    private _detachEventListeners(): void {
        const { map, canvas, touch, keyboard } = this._requireAttachment();
        touch.detach();
        map.off('click', this.handlers.click);
        map.off('mousemove', this.handlers.mousemove);
        map.off('mousedown', this.handlers.mousedown);
        map.off('mouseup', this.handlers.mouseup);
        map.off('mouseout', this.handlers.mouseout);
        map.off('contextmenu', this.handlers.contextmenu);
        map.off('dblclick', this.handlers.dblclick);
        map.off('touchstart', this.handlers.touchstart);
        map.off('touchmove', this.handlers.touchmove);
        map.off('touchend', this.handlers.touchend);
        map.off('touchcancel', this.handlers.touchcancel);
        map.off('remove', this.handlers.remove);
        canvas.removeEventListener('blur', this.handlers.canvasBlur);

        if (keyboard) {
            canvas.removeEventListener('focus', this.handlers.canvasFocus);
            canvas.removeEventListener('keydown', this.handlers.keydown, true);
            canvas.removeEventListener('keyup', this.handlers.keyup, true);
            keyboard.remove();
        }
    }

    /** @internal Cancel the current pointer interaction, including any claimed touch. */
    _cancelInteraction(): void {
        if (!this.attachment?.touch.cancelInteraction()) this.currentMode?.cancelInteraction();
        this.clearSnapIndicator();
        this.attachment?.renderer.setPointOverlay('cursor-preview', null);
        this._notifyActionChange();
    }

    /**
     * Internal: Handle click events
     * @private
     */
    private _onClick(e: MapMouseEvent): void {
        const attachment = this.attachment;
        if (!attachment?.suppressMouseClick && !attachment?.touch.isTouchMouseEvent(e.originalEvent)) this._activate(e);
    }

    private _activate(event: DrawPointerEvent, input: 'pointer' | 'keyboard' = 'pointer'): void {
        const mode = this.currentMode;
        if (!this.enabled || !mode) return;
        mode.validateInteraction();
        if (this.currentMode !== mode) return;
        const placing = mode.getPendingPlacement();
        if (input === 'keyboard') mode.onKeyboardPlace(event);
        else mode.onClick(event);
        if (input === 'pointer' && event.pointerType !== 'touch') {
            this.placementClick = Boolean(placing || this.currentMode?.getPendingPlacement());
        }
        this._notifyActionChange();
    }

    private _onTouchStart(event: MapTouchEvent): void {
        const mode = this.currentMode;
        if (!this.enabled || !mode) return;
        this.attachment?.touch.start(event, isPlacementMode(this.currentModeName, mode) || mode.getPendingPlacement() !== null, input => {
            if (this.currentMode !== mode) return null;
            const isValid = mode.onTouchStart(input);
            if (!isValid) return null;
            return {
                isValid,
                move: input => mode.onMouseMove(input),
                finish: input => {
                    mode.onMouseUp(input);
                    this._notifyActionChange();
                },
                cancel: () => {
                    mode.cancelInteraction();
                    this._notifyActionChange();
                }
            };
        });
        this._notifyActionChange();
    }

    /**
     * Internal: Handle mouse move events
     * @private
     */
    private _onMouseMove(e: MapMouseEvent): void {
        if (!this.enabled || !this.currentMode || this.attachment?.touch.isTouchMouseEvent(e.originalEvent)) return;
        return this.currentMode.onMouseMove(e);
    }

    /**
     * Internal: Handle mouse down events
     * @private
     */
    private _onMouseDown(e: MapMouseEvent): void {
        const attachment = this.attachment;
        if (!this.enabled || !this.currentMode || !attachment || attachment.touch.isTouchMouseEvent(e.originalEvent)) return;
        const suppressClick = this.currentMode.onMouseDown(e) === true;
        if (!e.originalEvent || e.originalEvent.button === 0) attachment.suppressMouseClick = suppressClick;
        this._notifyActionChange();
    }

    /**
     * Internal: Handle mouse up events
     * @private
     */
    private _onMouseUp(e: MapMouseEvent): void {
        if (!this.enabled || !this.currentMode || this.attachment?.touch.isTouchMouseEvent(e.originalEvent)) return;
        this.currentMode.onMouseUp(e);
        this._notifyActionChange();
    }

    /**
     * Internal: Handle context menu events
     * @private
     */
    private _onContextMenu(e: MapMouseEvent): void {
        const touch = this.attachment?.touch;
        if (touch?.isTouchMouseEvent(e.originalEvent)) {
            touch.cancelInteraction();
            e.originalEvent.preventDefault();
            return;
        }
        if (!this.enabled || !this.currentMode) return;
        this.currentMode.onContextMenu(e);
        this._notifyActionChange();
    }

    /**
     * Internal: Handle double-click events
     * @private
     */
    private _onDblClick(e: MapMouseEvent): void {
        if (!this.enabled || !this.currentMode) return;
        if (this.attachment?.suppressMouseClick || this.placementClick ||
            this.currentModeName === 'box_select' || this.currentModeName === 'move_features') {
            e.preventDefault();
            this.placementClick = false;
            return;
        }
        if (this.attachment?.touch.isTouchMouseEvent(e.originalEvent)) {
            if (usesDrawingCursor(this.currentModeName, this.currentMode) || this.currentMode.getPendingPlacement()) e.preventDefault();
            return;
        }
        return this.currentMode.onDblClick(e);
    }

    /**
     * Internal: Handle key down events
     * @private
     */
    private _onKeyDown(e: KeyboardEvent): void {
        const attachment = this.attachment;
        const keyboard = attachment?.keyboard;
        if (!keyboard || e.target !== attachment.canvas || e.defaultPrevented || e.isComposing) return;
        if (e.repeat && keyboard.isClaimed(e)) {
            keyboard.claim(e);
            return;
        }
        const mode = this.currentMode;
        if (!this.enabled || !mode) return;
        if ((this.currentModeName === 'simple_select' || this.currentModeName === 'direct_select' ||
            this.currentModeName === 'resize_shape' || this.currentModeName === 'move_features') &&
            (e.metaKey || e.ctrlKey) && !e.altKey) {
            const key = e.key.toLowerCase();
            if (key === 'z' || key === 'y') {
                e.preventDefault();
                if (key === 'y' || e.shiftKey) this.redo();
                else this.undo();
                return;
            }
        }
        if (e.key === 'Enter' && mode.canFinish()) {
            keyboard.claim(e);
            if (!e.repeat) this.finish();
            return;
        }
        if (e.key === 'Escape' && mode.canCancel()) {
            keyboard.claim(e);
            if (!e.repeat) this.cancel();
            return;
        }
        if (!e.repeat && !e.altKey && !e.ctrlKey && !e.metaKey && this._onCanvasShortcut(e, mode, keyboard)) return;
        mode.onKeyDown(e);
        this._notifyActionChange();
    }

    private _onCanvasShortcut(event: KeyboardEvent, mode: BaseMode, keyboard: KeyboardInput): boolean {
        const { key, shiftKey } = event;
        const offset = arrowOffsets.get(key);
        if (offset) {
            const step = shiftKey ? 10 : 1;
            if (!mode.onNudge({ x: offset.x * step, y: offset.y * step })) return false;
        } else if (key === ' ' && !shiftKey && this._canPlaceWithKeyboard()) {
            keyboard.claim(event);
            const point = keyboard.center;
            const lngLat = this.map.unproject([point.x, point.y]);
            this._activate({ point, lngLat, preventDefault() {} }, 'keyboard');
            return true;
        } else if ((key === '[' || key === ']') && !shiftKey) {
            const message = this._cycleKeyboardHandle(key === ']' ? 1 : -1);
            if (!message) return false;
            keyboard.announce(message);
        } else if (key === 'Escape' && this.currentModeName === 'simple_select' && this.selection.hasSelection()) {
            this.select([]);
        } else {
            return false;
        }
        keyboard.claim(event);
        return true;
    }

    private _cycleKeyboardHandle(direction: 1 | -1): string | null {
        if (this.currentModeName === 'simple_select') {
            if (this.currentMode?.canCancel()) return null;
            const selected = this.getSelected();
            if (selected.length !== 1) return null;
            const [feature] = selected;
            if (resizableShape(feature)) {
                this.changeMode('resize_shape', { featureId: feature.id });
            } else if (feature.geometry.type === 'LineString' || feature.geometry.type === 'Polygon' ||
                feature.geometry.type === 'MultiPolygon') {
                this.changeMode('direct_select', { featureId: feature.id });
            }
        }
        return this.currentMode?.cycleKeyboardHandle(direction) ?? null;
    }

    private _canPlaceWithKeyboard(): boolean {
        return this.enabled && this.currentMode !== null && (this.currentModeName === 'simple_select' ||
            isPlacementMode(this.currentModeName, this.currentMode) || this.currentMode.getPendingPlacement() !== null);
    }

    private _syncKeyboardTarget(): void {
        this.attachment?.keyboard?.syncTarget(this._canPlaceWithKeyboard());
    }

    /**
     * Internal: Handle key up events
     * @private
     */
    private _onKeyUp(e: KeyboardEvent): void {
        const attachment = this.attachment;
        const keyboard = attachment?.keyboard;
        if (!keyboard || e.target !== attachment.canvas) return;
        if (keyboard.release(e)) {
            e.preventDefault();
            e.stopPropagation();
            return;
        }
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
        const refreshed = (this.snapIntersections || this.snapGrid) && this._getPlugin('snap')?.refreshIndicator();
        if (!this.snapEnabled && !refreshed) this.clearSnapIndicator();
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
        if (this.snapIntersections || this.snapGrid) this._getPlugin('snap')?.refreshIndicator();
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
        const { distance, intersections, referenceFeatures } = options;
        const grid = parseSnapGrid(options.grid);
        if (grid !== undefined) this.snapGrid = grid;
        if (referenceFeatures !== undefined) {
            this.snapReferenceFeatures = referenceFeatures ? structuredClone(referenceFeatures) : null;
            if (!this._getPlugin('snap')?.refreshIndicator()) this.clearSnapIndicator();
            if (this.currentMode instanceof DrawTraceLineMode) this.currentMode.validateInteraction();
        }
        if (options.mode !== undefined) this.setSnapMode(options.mode);
        else if (options.enabled !== undefined) this.setSnapEnabled(options.enabled);
        if (options.targets !== undefined) this.setSnapTargets(options.targets);
        if (typeof distance === 'number' && Number.isFinite(distance)) {
            this.snapDistance = Math.max(1, distance);
            if (this.snapIntersections || this.snapGrid) this._getPlugin('snap')?.refreshIndicator();
        }
        if (intersections !== undefined) {
            this.snapIntersections = intersections === true;
        }
        if (intersections !== undefined || grid !== undefined) this._getPlugin('snap')?.refreshIndicator();
        return this;
    }
}
