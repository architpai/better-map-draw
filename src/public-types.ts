import type { LayerSpecification, Map, MapGeoJSONFeature } from 'maplibre-gl';
import type GPISDraw from './GPISDraw.js';
import type { DrawPointerEvent } from './core/types.js';

export type { DrawPointerEvent } from './core/types.js';

export type DrawStyle = LayerSpecification extends infer Layer
  ? Layer extends LayerSpecification ? Omit<Layer, 'source'> : never
  : never;

export type FeatureId = string | number;
export type DrawModeName =
  | 'draw_polygon'
  | 'draw_hole'
  | 'draw_circle_hole'
  | 'draw_rectangle'
  | 'draw_circle'
  | 'draw_line_string'
  | 'extend_line'
  | 'draw_point'
  | 'resize_shape'
  | 'simple_select'
  | 'direct_select'
  | 'static';
export type SnapMode = 'normal' | 'offset' | 'disabled';
export type SnapTargets = 'all' | 'vertices';
export type AxisGuideLineType = 'solid' | 'dashed' | 'dotted';
export type EdgeLengthUnit = 'cm' | 'm' | 'km';

export interface SnapOptions {
  enabled?: boolean;
  mode?: SnapMode;
  targets?: SnapTargets;
  distance?: number;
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
  type?: 'vertex' | 'edge' | string;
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

export interface GPISDrawOptions {
  displayControlsDefault?: boolean;
  keybindings?: boolean;
  /** CSS pixels per side for selection and drag starts. Defaults to 5. Set to 0 for direct hits only. */
  selectionBuffer?: number;
  snapMode?: SnapMode;
  snapTargets?: SnapTargets;
  snapEnabled?: boolean;
  snapDistance?: number;
  singleFeatureMode?: boolean;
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
  extend_line: { featureId: FeatureId; endpoint?: 'start' | 'end' };
  draw_point: Record<string, never>;
  resize_shape: { featureId: FeatureId };
  simple_select: SimpleSelectModeOptions;
  direct_select: DirectSelectModeOptions;
  static: Record<string, never>;
}

export interface DrawModeChangeEvent {
  type: 'draw.modechange';
  mode: DrawModeName;
  previousMode: DrawModeName;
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
  action: 'change_coordinates' | 'move' | 'resize' | 'add_hole' | 'delete_hole' | 'undo' | 'redo';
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
  | 'line_target_missing';

export interface DrawErrorEvent {
  type: 'draw.error';
  code: DrawErrorCode;
  target: Map | null;
}

export interface GPISDrawEventMap {
  'draw.modechange': DrawModeChangeEvent;
  'draw.create': DrawFeaturesEvent;
  'draw.delete': DrawFeaturesEvent;
  'draw.selectionchange': DrawFeaturesEvent;
  'draw.update': DrawUpdateEvent;
  'draw.error': DrawErrorEvent;
  'draw.historychange': { type: 'draw.historychange'; canUndo: boolean; canRedo: boolean; target: Map | null };
  'draw.resizepreview': { type: 'draw.resizepreview'; featureId: FeatureId | null; radiusMeters: number | null; target: Map | null };
}

export type GpisDrawInstance = GPISDraw;
