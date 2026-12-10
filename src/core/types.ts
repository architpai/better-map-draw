import type { Feature, FeatureCollection, Geometry, Point, Position } from 'geojson';
import type { Map, MapGeoJSONFeature } from 'maplibre-gl';
import type { EventEmitter } from './EventEmitter.js';
import type { FeatureId, FeatureStore } from './FeatureStore.js';
import type { MeasurementOptions } from './MeasurementOptions.js';
import type { SelectionManager } from './SelectionManager.js';

export type DrawProperties = Record<string, unknown>;
export type DrawFeature = Feature<Geometry, DrawProperties>;

export interface ScreenPoint {
    x: number;
    y: number;
}

export interface DrawPointerEvent {
    point: ScreenPoint;
    lngLat: { lng: number; lat: number };
    preventDefault(): void;
    originalEvent?: MouseEvent;
}

export type PointOverlay = 'active-vertex' | 'snap-indicator';

export interface RendererControl {
    getLayerIds(): string[];
    ownsSource(id: string): boolean;
    setLayerVisibility(layerId: string, visible: boolean): void;
    setOverlayPrimitives(features?: DrawFeature[]): void;
    setPointOverlay(name: PointOverlay, feature: Feature<Point, DrawProperties> | null): void;
}

export interface SnapTarget {
    lngLat?: { lng: number; lat: number };
    screenPoint?: ScreenPoint;
    type?: string;
    feature?: MapGeoJSONFeature;
    effD2?: number;
}

export interface SnapControl extends DrawPlugin {
    clearIndicator(): void;
    setIndicator(lngLat: { lng: number; lat: number }, targetType?: string): void;
    findSnapTarget(point: ScreenPoint, distance?: number, options?: Record<string, unknown>): SnapTarget | null;
}

export interface ActiveVertexMove {
    featureId: FeatureId;
    coordPath: string;
    method?: string | null;
    [key: string]: unknown;
}

export interface VertexControl extends DrawPlugin {
    state: { activeMove: ActiveVertexMove | null };
    clearActiveMoveState(): void;
    clearActiveVertexHighlight(): void;
    setActiveMoveState(state: ActiveVertexMove | null): void;
    setActiveVertexHighlight(lng: number, lat: number): void;
    updateVertexPosition(featureId: FeatureId, coordPath: string, lng: number, lat: number, options?: { screenPoint?: ScreenPoint; preview?: DrawFeature }): Position | null;
    deleteVertex(featureId: FeatureId, coordPath: string, preview?: DrawFeature): boolean;
    insertVertex(featureId: FeatureId, coordPath: string, lng: number, lat: number, t?: number, preview?: DrawFeature): boolean;
    updateFromSelection(): void;
    splitLineAtPoint(featureId: FeatureId, lng: number, lat: number): FeatureId[] | null;
}

export interface DrawPlugin {
    initialize?(draw: DrawEngine): void;
    destroy?(): void;
    clearIndicator?(): void;
    findSnapTarget?(point: ScreenPoint, distance?: number, options?: Record<string, unknown>): SnapTarget | null;
    updateFromSelection?(): void;
}

export interface DrawEngine {
    map: Map;
    options: {
        selectionBuffer: number;
        singleFeatureMode?: boolean;
    };
    measurements: MeasurementOptions;
    events: EventEmitter;
    store: FeatureStore;
    selection: SelectionManager;
    renderer: RendererControl;
    snapDistance: number;
    snapEnabled: boolean;
    snapMode: string;
    snapTargets: string;
    axisGuidesEnabled: boolean;
    axisGuideTolerance: number;
    add(feature: DrawFeature | FeatureCollection): FeatureId[];
    get(id: FeatureId): DrawFeature | null;
    delete(id: FeatureId | FeatureId[]): DrawEngine;
    changeMode(name: string, options?: Record<string, unknown>): DrawEngine;
    getMode(): string;
    setFeatureProperty(id: FeatureId, key: string, value: unknown): DrawEngine;
    getSelectedIds(): FeatureId[];
    getSelectedPoints(): FeatureCollection<Point> | null;
    select(ids: FeatureId | FeatureId[]): DrawEngine;
    querySnapTarget(point: ScreenPoint, distance?: number, options?: Record<string, unknown>): SnapTarget | null;
    _getPlugin(name: 'snap'): SnapControl | null;
    _getPlugin(name: 'vertex'): VertexControl | null;
    _getPlugin(name: string): DrawPlugin | null;
    _render(): void;
}

export type Coordinate = Position;
