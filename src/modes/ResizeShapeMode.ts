import type { Polygon, Position } from 'geojson';
import { nudgePosition } from '../core/KeyboardInput.js';
import type { DrawEngine, DrawFeature, DrawPointerEvent, ScreenPoint } from '../core/types.js';
import type { FeatureId } from '../core/FeatureStore.js';
import { calculateGeodesicDistance, createCirclePolygon } from '../utils/geometry.js';
import { circleProperties, keepHoles, resizableShape, resizeRectangle } from '../utils/resizableShape.js';
import type { ResizableShape } from '../utils/resizableShape.js';
import { BaseMode, isUnmodifiedPrimaryInput } from './BaseMode.js';
import type { PendingPlacement } from './BaseMode.js';
import { GeometryDraft } from './GeometryDraft.js';
import { nearestTouchHandle, queryDrawFeatures } from './featureHits.js';
import { resolveDrawingInput, showDrawingSnap } from './drawingSnap.js';

interface ResizeEdit {
    shape: ResizableShape;
    original: Polygon;
    index: number;
    input: ResizeDrag | { kind: 'placement'; anchor: DrawPointerEvent['lngLat'] };
    radiusMeters: number | null;
}

interface ResizeDrag {
    kind: 'drag';
    start: ScreenPoint;
    offset: ScreenPoint;
    restorePan: boolean;
    moved: boolean;
}

function isHandleIndex(index: unknown, maxIndex: number): index is number {
    return typeof index === 'number' && Number.isInteger(index) && index >= 0 && index <= maxIndex;
}

function resizeGeometry(map: DrawEngine['map'], { shape, original, index }: Pick<ResizeEdit, 'shape' | 'original' | 'index'>,
    coordinates: Position, point: ScreenPoint): { geometry: Polygon; radiusMeters: number | null } | null {
    if (shape.kind === 'rectangle') {
        const geometry = resizeRectangle(map, original, index, point);
        return geometry ? { geometry, radiusMeters: null } : null;
    }
    const circle = createCirclePolygon(shape.center, coordinates);
    const geometry = circle && keepHoles(circle.coordinates[0], original.coordinates.slice(1));
    return geometry ? { geometry, radiusMeters: calculateGeodesicDistance(shape.center, geometry.coordinates[0][0]) } : null;
}

export class ResizeShapeMode extends BaseMode<{ featureId: FeatureId | null }> {
    private readonly draft = new GeometryDraft(this.draw);
    private edit: ResizeEdit | null = null;
    private keyboardHandle: number | null = null;

    onSetup({ featureId }: Record<string, unknown> = {}): { featureId: FeatureId | null } {
        const id = typeof featureId === 'number' || typeof featureId === 'string' ? featureId : null;
        const shape = id === null ? null : resizableShape(this.draw.get(id));
        const state = { featureId: shape ? id : null };
        this.state = state;
        if (state.featureId !== null) this.draw.select(state.featureId);
        this.showRadius(shape?.kind === 'circle' ? shape.radiusMeters : null);
        return state;
    }

    onStop(): void {
        this.release();
    }

    cancelInteraction(): void {
        if (this.edit?.input.kind === 'drag') this.discardEdit();
    }

    getPendingPlacement(): PendingPlacement | null {
        const input = this.edit?.input;
        return input?.kind === 'placement' ? { anchor: input.anchor, step: 'resize_destination' } : null;
    }

    validateInteraction(): void {
        if (this.edit?.input.kind === 'placement' && !this.hasValidTarget(this.state.featureId)) {
            this.release();
            this.showStoredRadius();
        }
    }

    getFeaturePreviews(): DrawFeature[] {
        const preview = this.draft.preview;
        return preview ? [preview] : [];
    }

    onClick(event: DrawPointerEvent): void {
        if (!isUnmodifiedPrimaryInput(event)) return;
        if (!this.edit) {
            if (this.startEdit(event, 'placement') !== null) this.draw._render();
        } else if (this.edit.input.kind === 'placement') {
            if (this.updateResize(event)) {
                this.commitEdit();
            } else {
                const preview = this.draft.preview;
                if (preview) {
                    preview.geometry = this.edit.original;
                    this.edit.radiusMeters = null;
                    this.showStoredRadius();
                    showDrawingSnap(this.draw, null);
                    this.draw._render();
                }
            }
        }
    }

    onMouseDown(event: DrawPointerEvent): void {
        this.startEdit(event, 'drag');
    }

    onTouchStart(event: DrawPointerEvent): (() => boolean) | null {
        const id = this.startEdit(event, 'drag');
        return id === null ? null : () => this.hasValidTarget(id);
    }

    private hasValidTarget(id: FeatureId | null): boolean {
        return id !== null && this.edit !== null && this.draft.preview !== null &&
            this.draw.selection.isSelected(id) && this.draw.get(id)?.properties.shapeType === this.edit.shape.kind;
    }

    private startEdit(event: DrawPointerEvent, kind: ResizeEdit['input']['kind']): FeatureId | null {
        const id = this.state.featureId;
        if (id === null || this.edit || !isUnmodifiedPrimaryInput(event)) return null;
        const touch = event.pointerType === 'touch';
        if ((touch || kind === 'placement') && !this.draw.selection.isSelected(id)) return null;
        const feature = this.draw.get(id);
        if (feature?.geometry.type !== 'Polygon') return null;
        const shape = resizableShape(feature);
        if (!shape) return null;

        const maxIndex = shape.kind === 'circle' ? 0 : 3;
        const outer = feature.geometry.coordinates[0];
        const nearest = touch ? nearestTouchHandle(this.draw, event, ({ properties }) => {
            if (properties?.meta !== 'resize-handle' || properties.parent !== id) return null;
            const index = properties.handleIndex;
            return isHandleIndex(index, maxIndex) ? { handle: index, coordinates: outer[index] } : null;
        }) : null;
        const index = touch ? nearest?.handle : queryDrawFeatures(this.draw, event.point)
            .find(item => item.properties?.meta === 'resize-handle')?.properties.handleIndex;
        if (!isHandleIndex(index, maxIndex) || !this.draft.start(id)) return null;

        const [lng, lat] = outer[index];
        let input: ResizeEdit['input'] = { kind: 'placement', anchor: { lng, lat } };
        if (kind === 'drag') {
            const point = nearest?.point ?? this.map.project([lng, lat]);
            const restorePan = this.map.dragPan.isEnabled();
            if (restorePan) this.map.dragPan.disable();
            input = {
                kind, start: event.point, offset: { x: point.x - event.point.x, y: point.y - event.point.y },
                restorePan, moved: false
            };
            event.preventDefault();
        }
        this.edit = { shape, original: feature.geometry, index, input, radiusMeters: null };
        return id;
    }

    onMouseMove(event: DrawPointerEvent): void {
        if (this.updateResize(event)) this.draw._render();
    }

    private updateResize(event: DrawPointerEvent): boolean {
        const edit = this.edit;
        const preview = this.draft.preview;
        if (!edit || !preview) return false;
        const { input, shape } = edit;
        if (input.kind === 'drag') {
            if (!input.moved && Math.hypot(event.point.x - input.start.x, event.point.y - input.start.y) < 3) return false;
            input.moved = true;
            const point = { x: event.point.x + input.offset.x, y: event.point.y + input.offset.y };
            event = { ...event, point, lngLat: this.map.unproject([point.x, point.y]) };
        }
        const { coordinates, snap } = resolveDrawingInput(this.draw, event, preview.id);
        showDrawingSnap(this.draw, snap);

        const [lng, lat] = coordinates;
        const worldOffset = input.kind === 'placement' ? 360 * Math.round((input.anchor.lng - lng) / 360) : 0;
        const point = shape.kind === 'rectangle' && (snap || worldOffset)
            ? this.map.project([lng + worldOffset, lat]) : event.point;
        const resized = resizeGeometry(this.map, edit, coordinates, point);
        if (!resized) return false;
        preview.geometry = resized.geometry;
        edit.radiusMeters = resized.radiusMeters;
        if (resized.radiusMeters !== null) this.showRadius(resized.radiusMeters);
        return true;
    }

    onMouseUp(event: DrawPointerEvent): void {
        if (this.edit?.input.kind !== 'drag' || (event.originalEvent && event.originalEvent.button !== 0)) return;
        const id = this.state.featureId;
        if (this.hasValidTarget(id) && this.updateResize(event) && this.hasValidTarget(id)) this.commitEdit();
        else this.discardEdit();
    }

    private commitEdit(radius = this.edit?.radiusMeters): void {
        const properties = radius == null ? undefined : circleProperties(radius);
        const feature = this.draft.commit(properties);
        this.release();
        if (feature) this.draw.events.fire('draw.update', { features: [feature], action: 'resize' });
        this.draw._render();
    }

    private keyboardTarget() {
        const id = this.state.featureId;
        if (id === null || this.edit || !this.draw.selection.isSelected(id)) return null;
        const feature = this.draw.get(id);
        const shape = resizableShape(feature);
        if (!shape || feature?.geometry.type !== 'Polygon') return null;
        return { id, original: feature.geometry, shape, count: shape.kind === 'circle' ? 1 : 4 };
    }

    cycleKeyboardHandle(direction: 1 | -1): string | null {
        const target = this.keyboardTarget();
        if (!target) return null;
        const { count } = target;
        const current = this.keyboardHandle;
        this.keyboardHandle = current === null || current >= count ? (direction === 1 ? 0 : count - 1)
            : (current + direction + count) % count;
        this.draw._render();
        return `Resize handle ${this.keyboardHandle + 1} of ${count} selected.`;
    }

    onNudge(offset: ScreenPoint): boolean {
        const target = this.keyboardTarget();
        const index = this.keyboardHandle;
        if (!target || !isHandleIndex(index, target.count - 1)) return false;
        const destination = nudgePosition(this.map, target.original.coordinates[0][index], offset);
        if (!destination) return true;
        const { point, lngLat: { lng, lat } } = destination;
        const resized = resizeGeometry(this.map, { ...target, index }, [lng, lat], point);
        const preview = resized && this.draft.start(target.id);
        if (resized && preview) {
            preview.geometry = resized.geometry;
            this.commitEdit(resized.radiusMeters);
            if (resized.radiusMeters !== null) this.showStoredRadius();
        }
        return true;
    }

    canCancel(): boolean {
        return true;
    }

    cancel(): boolean {
        if (this.edit) this.discardEdit();
        else this.draw.changeMode('simple_select', { featureIds: this.draw.getSelectedIds() });
        return true;
    }

    toDisplayFeatures(): DrawFeature[] {
        const id = this.state.featureId;
        if (id === null) return [];
        const feature = this.draft.preview ?? this.draw.get(id);
        const shape = this.edit?.shape ?? resizableShape(feature);
        if (!shape || feature?.geometry.type !== 'Polygon') return [];

        const points = feature.geometry.coordinates[0].slice(0, shape.kind === 'circle' ? 1 : 4);
        return points.map((coordinates, handleIndex) => ({
            type: 'Feature',
            geometry: { type: 'Point', coordinates },
            properties: {
                meta: 'resize-handle', parent: id, handleIndex,
                ...(handleIndex === this.keyboardHandle && this.draw.selection.isSelected(id) ? { keyboardSelected: true } : {})
            }
        }));
    }

    private showRadius(radiusMeters: number | null): void {
        this.draw.events.fire('draw.resizepreview', { featureId: this.state.featureId, radiusMeters });
    }

    private release(): void {
        const input = this.edit?.input;
        this.edit = null;
        if (input?.kind === 'drag' && input.restorePan) this.map.dragPan.enable();
        this.draft.cancel();
        showDrawingSnap(this.draw, null);
    }

    private discardEdit(): void {
        this.release();
        this.showStoredRadius();
        this.draw._render();
    }

    private showStoredRadius(): void {
        const id = this.state.featureId;
        const shape = id === null ? null : resizableShape(this.draw.get(id));
        this.showRadius(shape?.kind === 'circle' ? shape.radiusMeters : null);
    }
}
