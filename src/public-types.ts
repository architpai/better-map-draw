import type { FeatureCollection, Geometry } from 'geojson';
import type { LayerSpecification, Map, MapGeoJSONFeature } from 'maplibre-gl';
import type GPISDraw from './GPISDraw.js';
import type { DrawPointerEvent } from './core/types.js';

export type { DrawPointerEvent } from './core/types.js';

export type DrawStyle = LayerSpecification extends infer Layer
  ? Layer extends LayerSpecification ? Omit<Layer, 'source'> : never
  : never;

export type FeatureId = string | number;
export type DrawModeName<CustomOptions extends object = object> =
  keyof DrawModeOptions | Extract<keyof CustomOptions, string>;
export type SnapMode = 'normal' | 'offset' | 'disabled';
export type SnapTargets = 'all' | 'vertices';
export type TraceDirection = 'forward' | 'reverse';
export type AxisGuideLineType = 'solid' | 'dashed' | 'dotted';
export type EdgeLengthUnit = 'cm' | 'm' | 'km';

export interface SnapGridOptions {
  /** Finite, positive spacing in EPSG:3857 projected metres. */
  spacingMeters: number;
  /** Grid origin in degrees. Defaults to [0, 0]. */
  origin?: readonly [longitude: number, latitude: number];
}

export interface SnapOptions {
  enabled?: boolean;
  mode?: SnapMode;
  targets?: SnapTargets;
  distance?: number;
  /** Include segment crossings in normal mode with all targets. Defaults to false. */
  intersections?: boolean;
  /** Fall back to a grid node in normal mode. Pass null to clear the grid. */
  grid?: SnapGridOptions | null;
  /** GeoJSON to snapshot for snapping and tracing. Pass null to clear the collection. */
  referenceFeatures?: FeatureCollection<Geometry | null> | null;
}

export interface LngLat {
  lng: number;
  lat: number;
}

export interface ScreenPoint {
  x: number;
  y: number;
}

export interface AxisGuideStyle {
  color: string;
  lineType: AxisGuideLineType;
  lineWidth: number;
}

export interface MeasurementSettingsData {
  showAngle: boolean;
  showEdgeLength: boolean;
  edgeLengthUnit: EdgeLengthUnit;
}

export interface GuideOptions {
  enabled?: boolean;
  tolerance?: number;
  style?: Partial<AxisGuideStyle>;
}

export interface GuideSettings {
  enabled: boolean;
  tolerance: number;
  style: AxisGuideStyle;
}

export interface SnapTarget {
  feature?: MapGeoJSONFeature;
  /** Built-in results are vertex, edge, intersection, grid, offset-vertex, and offset-edge. */
  type?: string;
  lngLat?: LngLat;
  effD2?: number;
}

export interface SnapTargetOptions extends Record<string, unknown> {
  snapMode?: SnapMode;
  snapTargets?: SnapTargets;
  layers?: string[];
  shouldIncludeFeature?: (feature: MapGeoJSONFeature) => boolean;
  excludeFeatureId?: FeatureId;
  excludeFeatureIds?: FeatureId[];
}

interface DrawOptions {
  displayControlsDefault?: boolean;
  keybindings?: boolean;
  /** CSS cursor for drawing, line continuation, Move, Box select, and Lasso select. Defaults to crosshair. Pass false to keep the map's cursor. */
  drawingCursor?: string | false;
  /** CSS pixels per side for mouse selection, Move anchors, and drag starts. Defaults to 5. Set to 0 for direct hits only. */
  selectionBuffer?: number;
  /** CSS pixels per side for touch selection, anchors and handles, edit drag starts, and line endpoints. Defaults to 16. Set to 0 for direct hits only. */
  touchHitBuffer?: number;
  snapMode?: SnapMode;
  snapTargets?: SnapTargets;
  snapEnabled?: boolean;
  snapDistance?: number;
  singleFeatureMode?: boolean;
  /** Move existing editable vertices with identical stored longitude and latitude. Defaults to false. */
  sharedVertexEditing?: boolean;
  userProperties?: boolean;
  styles?: DrawStyle[];
  sourcePrefix?: string;
  axisGuidesEnabled?: boolean;
  axisGuideTolerance?: number;
  axisGuideStyle?: Partial<AxisGuideStyle>;
  snapQueryLayers?: () => string[] | undefined;
  snapFilterFn?: (feature: MapGeoJSONFeature) => boolean;
  snapOptions?: SnapOptions;
  guideOptions?: GuideOptions;
  measurementOptions?: Partial<MeasurementSettingsData>;
  debug?: boolean;
}

export type GPISDrawOptions<CustomOptions extends object = object> = DrawOptions & (
  keyof CustomOptions extends never
    ? { modes?: Record<string, never> }
    : {
      modes: {
        [Name in keyof CustomOptions]-?: Name extends string ? CustomModeFactory<CustomOptions[Name]> : never;
      } & Partial<Record<DrawModeName, never>>;
    }
);

export interface CustomModeContext<Options> {
  readonly map: Map;
  readonly options: Options;
  readonly measurements: Readonly<MeasurementSettingsData>;
  /** Run when this activation ends, including when the factory throws. */
  onCleanup(cleanup: () => void): void;
}

export interface CustomModeCallbacks {
  /** Called for a mouse click or a touch tap. */
  onClick?(event: DrawPointerEvent): void;
  /** Return true to suppress the click following a primary mouse press. */
  onMouseDown?(event: DrawPointerEvent): boolean | void;
  onMouseMove?(event: DrawPointerEvent): void;
  onMouseUp?(event: DrawPointerEvent): void;
  onContextMenu?(event: DrawPointerEvent): void;
  onDblClick?(event: DrawPointerEvent): void;
  onKeyDown?(event: KeyboardEvent): void;
  onKeyUp?(event: KeyboardEvent): void;
  onCancelInteraction?(): void;
  onMeasurementOptionsChange?(settings: Readonly<MeasurementSettingsData>): void;
}

export type CustomModeFactory<Options> = (context: CustomModeContext<Options>) => CustomModeCallbacks;

export interface DirectSelectModeOptions extends Record<string, unknown> {
  featureId?: FeatureId;
  featureIds?: FeatureId[];
  coordPath?: string;
  enterMoveMode?: boolean;
  moveAnchor?: DrawPointerEvent;
}

export interface SimpleSelectModeOptions extends Record<string, unknown> {
  featureIds?: FeatureId[];
}

export interface DrawRectangleModeOptions extends Record<string, unknown> {
  angleTolerance?: number;
  featureId?: FeatureId;
}

export interface DrawModeOptions {
  draw_polygon: Record<string, never>;
  draw_hole: { featureId: FeatureId };
  draw_circle_hole: { featureId: FeatureId };
  draw_rectangle: DrawRectangleModeOptions;
  draw_circle: Record<string, never>;
  draw_line_string: Record<string, never>;
  draw_freehand_line: Record<string, never>;
  draw_trace_line: Record<string, never>;
  extend_line: { featureId: FeatureId; endpoint?: 'start' | 'end' };
  draw_point: Record<string, never>;
  resize_shape: { featureId: FeatureId };
  move_features: Record<string, never>;
  simple_select: SimpleSelectModeOptions;
  box_select: Record<string, never>;
  lasso_select: Record<string, never>;
  direct_select: DirectSelectModeOptions;
  static: Record<string, never>;
}

export interface DrawModeChangeEvent<CustomOptions extends object = object> {
  type: 'draw.modechange';
  mode: DrawModeName<CustomOptions>;
  previousMode: DrawModeName<CustomOptions>;
  target: Map | null;
}

export type DrawPlacement = 'move_destination' | 'vertex_destination' | 'resize_destination' | 'box_second_corner' | 'trace_end';

export interface DrawActionState {
  canFinish: boolean;
  canCancel: boolean;
  /** The next pick when an anchor, handle, or first corner is set. */
  placement?: DrawPlacement;
  /** Direction along the source ring from the first anchor to the second during review. */
  traceDirection?: TraceDirection;
}

export interface DrawActionChangeEvent extends DrawActionState {
  type: 'draw.actionchange';
  target: Map | null;
}

export interface DrawFeaturesEvent {
  type: 'draw.create' | 'draw.delete' | 'draw.selectionchange';
  features: GeoJSON.Feature[];
  target: Map | null;
}

export interface DrawUpdateEvent {
  type: 'draw.update';
  features: GeoJSON.Feature[];
  action: 'change_coordinates' | 'move' | 'resize' | 'add_hole' | 'delete_hole' | 'combine_polygons' | 'merge_polygons' | 'cut_polygon' | 'split_polygon' | 'transform' | 'undo' | 'redo';
  target: Map | null;
}

export type DrawErrorCode =
  | 'hole_too_few_vertices'
  | 'hole_invalid'
  | 'hole_outside_polygon'
  | 'hole_touches_boundary'
  | 'hole_self_intersects'
  | 'hole_overlaps_hole'
  | 'hole_target_missing'
  | 'line_target_missing'
  | 'trace_source_changed';

export interface DrawErrorEvent {
  type: 'draw.error';
  code: DrawErrorCode;
  target: Map | null;
}

export interface GPISDrawEventMap<CustomOptions extends object = object> {
  'draw.modechange': DrawModeChangeEvent<CustomOptions>;
  'draw.actionchange': DrawActionChangeEvent;
  'draw.create': DrawFeaturesEvent;
  'draw.delete': DrawFeaturesEvent;
  'draw.selectionchange': DrawFeaturesEvent;
  'draw.singlefeaturemodechange': { type: 'draw.singlefeaturemodechange'; singleFeatureMode: boolean; target: Map | null };
  'draw.update': DrawUpdateEvent;
  'draw.error': DrawErrorEvent;
  'draw.historychange': { type: 'draw.historychange'; canUndo: boolean; canRedo: boolean; target: Map | null };
  'draw.resizepreview': { type: 'draw.resizepreview'; featureId: FeatureId | null; radiusMeters: number | null; target: Map | null };
}

export type GpisDrawInstance<CustomOptions extends object = object> = GPISDraw<CustomOptions>;
