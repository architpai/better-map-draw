import type { Polygon } from 'geojson';
import type { DrawFeature, DrawPointerEvent, ScreenPoint } from '../core/types.js';
import type { FeatureId } from '../core/FeatureStore.js';
import { calculateGeodesicDistance, createCirclePolygon } from '../utils/geometry.js';
import { circleProperties, keepHoles, resizableShape, resizeRectangle } from '../utils/resizableShape.js';
import type { ResizableShape } from '../utils/resizableShape.js';
import { BaseMode } from './BaseMode.js';
import { GeometryDraft } from './GeometryDraft.js';
import { queryDrawFeatures } from './featureHits.js';
import { resolveDrawingInput, showDrawingSnap } from './drawingSnap.js';

interface ResizeDrag {
    shape: ResizableShape;
    original: Polygon;
    index: number;
    start: ScreenPoint;
    offset: ScreenPoint;
    restorePan: boolean;
    moved: boolean;
    radiusMeters: number | null;
}

export class ResizeShapeMode extends BaseMode<{ featureId: FeatureId | null }> {
    private readonly draft = new GeometryDraft(this.draw);
    private drag: ResizeDrag | null = null;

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
        if (!this.drag) return;
        const { shape } = this.drag;
        this.release();
        this.showRadius(shape.kind === 'circle' ? shape.radiusMeters : null);
        this.draw._render();
    }

    getFeaturePreviews(): DrawFeature[] {
        const preview = this.draft.preview;
        return preview ? [preview] : [];
    }

    onMouseDown(event: DrawPointerEvent): void {
        const id = this.state.featureId;
        if (id === null || this.drag || (event.originalEvent && event.originalEvent.button !== 0)) return;
        const feature = this.draw.get(id);
        if (feature?.geometry.type !== 'Polygon') return;
        const shape = resizableShape(feature);
        if (!shape) return;
        const handle = queryDrawFeatures(this.draw, event.point).find(item => item.properties?.meta === 'resize-handle');
        const index = handle?.properties.handleIndex;
        if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 ||
            index > (shape.kind === 'circle' ? 0 : 3)) return;
        if (!this.draft.start(id)) return;

        const [lng, lat] = feature.geometry.coordinates[0][index];
        const point = this.map.project([lng, lat]);
        const restorePan = this.map.dragPan.isEnabled();
        if (restorePan) this.map.dragPan.disable();
        this.drag = {
            shape, original: feature.geometry, index, start: event.point,
            offset: { x: point.x - event.point.x, y: point.y - event.point.y },
            restorePan, moved: false, radiusMeters: null
        };
        event.preventDefault();
    }

    onMouseMove(event: DrawPointerEvent): void {
        const drag = this.drag;
        const preview = this.draft.preview;
        if (!drag || !preview) return;
        if (!drag.moved && Math.hypot(event.point.x - drag.start.x, event.point.y - drag.start.y) < 3) return;
        drag.moved = true;
        const point = { x: event.point.x + drag.offset.x, y: event.point.y + drag.offset.y };
        const lngLat = this.map.unproject([point.x, point.y]);
        const { coordinates, snap } = resolveDrawingInput(this.draw, { ...event, point, lngLat }, preview.id);
        showDrawingSnap(this.draw, snap);

        if (drag.shape.kind === 'circle') {
            const circle = createCirclePolygon(drag.shape.center, coordinates);
            if (!circle) return;
            const geometry = keepHoles(circle.coordinates[0], drag.original.coordinates.slice(1));
            if (!geometry) return;
            preview.geometry = geometry;
            drag.radiusMeters = calculateGeodesicDistance(drag.shape.center, geometry.coordinates[0][0]);
            this.showRadius(drag.radiusMeters);
        } else {
            const [lng, lat] = coordinates;
            const geometry = resizeRectangle(this.map, drag.original, drag.index, snap ? this.map.project([lng, lat]) : point);
            if (!geometry) return;
            preview.geometry = geometry;
        }
        this.draw._render();
    }

    onMouseUp(event: DrawPointerEvent): void {
        const drag = this.drag;
        if (!drag || (event.originalEvent && event.originalEvent.button !== 0)) return;
        this.onMouseMove(event);
        const properties = drag.shape.kind === 'circle' && drag.radiusMeters !== null
            ? circleProperties(drag.shape.center, drag.radiusMeters) : undefined;
        const feature = this.draft.commit(properties);
        this.release();
        if (feature) this.draw.events.fire('draw.update', { features: [feature], action: 'resize' });
        this.draw._render();
    }

    onKeyDown(event: KeyboardEvent): void {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        if (this.drag) this.cancelInteraction();
        else this.draw.changeMode('simple_select', { featureIds: this.draw.getSelectedIds() });
    }

    toDisplayFeatures(): DrawFeature[] {
        const id = this.state.featureId;
        if (id === null) return [];
        const feature = this.draft.preview ?? this.draw.get(id);
        const shape = this.drag?.shape ?? resizableShape(feature);
        if (!shape || feature?.geometry.type !== 'Polygon') return [];

        const points = feature.geometry.coordinates[0].slice(0, shape.kind === 'circle' ? 1 : 4);
        const handles: DrawFeature[] = points.map((coordinates, handleIndex) => ({
            type: 'Feature',
            geometry: { type: 'Point', coordinates },
            properties: { meta: 'resize-handle', handleIndex }
        }));
        if (shape.kind === 'circle') handles.unshift({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: shape.center },
            properties: { meta: 'resize-center' }
        });
        return handles;
    }

    private showRadius(radiusMeters: number | null): void {
        this.draw.events.fire('draw.resizepreview', { featureId: this.state.featureId, radiusMeters });
    }

    private release(): void {
        if (this.drag?.restorePan) this.map.dragPan.enable();
        this.drag = null;
        this.draft.cancel();
        showDrawingSnap(this.draw, null);
    }
}
