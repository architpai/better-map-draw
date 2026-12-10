import type { BBox, Geometry, Position } from 'geojson';
import type { DrawFeature, FeatureId, FeatureUpdates } from '../core/FeatureStore.js';
import type { DrawEngine, DrawPointerEvent, ScreenPoint } from '../core/types.js';
import { resizableShape, translateCircle } from '../utils/resizableShape.js';
import type { CircleShape } from '../utils/resizableShape.js';

type MoveGeometry = Extract<Geometry, { type: 'Point' | 'LineString' | 'Polygon' | 'MultiPolygon' }>;

interface Drag {
    feature: DrawFeature;
    original: MoveGeometry;
    circle: CircleShape | null;
    anchor: DrawPointerEvent['lngLat'];
    start: ScreenPoint;
    restorePan: boolean;
    moved: boolean;
    draft: FeatureUpdates | null;
}

const DRAG_TOLERANCE = 3;

function canMove(geometry: Geometry): geometry is MoveGeometry {
    return geometry.type === 'Point' || geometry.type === 'LineString' ||
        geometry.type === 'Polygon' || geometry.type === 'MultiPolygon';
}

function translateBox(box: BBox, deltaLng: number, deltaLat: number): BBox {
    return box.length === 4
        ? [box[0] + deltaLng, box[1] + deltaLat, box[2] + deltaLng, box[3] + deltaLat]
        : [box[0] + deltaLng, box[1] + deltaLat, box[2], box[3] + deltaLng, box[4] + deltaLat, box[5]];
}

function translateGeometry(geometry: MoveGeometry, deltaLng: number, deltaLat: number): MoveGeometry {
    const position = ([lng, lat, ...rest]: Position): Position => [lng + deltaLng, lat + deltaLat, ...rest];
    const line = (coordinates: Position[]): Position[] => coordinates.map(position);
    const polygon = (coordinates: Position[][]): Position[][] => coordinates.map(line);
    const bbox = geometry.bbox ? { bbox: translateBox(geometry.bbox, deltaLng, deltaLat) } : {};

    switch (geometry.type) {
        case 'Point': return { ...geometry, coordinates: position(geometry.coordinates), ...bbox };
        case 'LineString': return { ...geometry, coordinates: line(geometry.coordinates), ...bbox };
        case 'Polygon': return { ...geometry, coordinates: polygon(geometry.coordinates), ...bbox };
        case 'MultiPolygon': return { ...geometry, coordinates: geometry.coordinates.map(polygon), ...bbox };
    }
}

export class FeatureDrag {
    private drag: Drag | null = null;
    private skipClick = false;

    constructor(private readonly draw: DrawEngine) {}

    get active(): boolean {
        return this.drag !== null;
    }

    get moving(): boolean {
        return this.drag?.moved ?? false;
    }

    get preview(): DrawFeature | null {
        const drag = this.drag;
        if (!drag?.draft || this.draw.store.get(drag.feature.id) !== drag.feature || drag.feature.geometry !== drag.original) {
            return null;
        }
        return { ...drag.feature, ...drag.draft, properties: { ...drag.feature.properties, ...drag.draft.properties } };
    }

    resetClick(): void {
        this.skipClick = false;
    }

    consumeClick(): boolean {
        const skip = this.skipClick;
        this.skipClick = false;
        return skip;
    }

    start(featureId: FeatureId, event: DrawPointerEvent): boolean {
        const mouse = event.originalEvent;
        if (this.drag || (mouse && (mouse.button !== 0 || mouse.shiftKey || mouse.ctrlKey || mouse.altKey || mouse.metaKey))) {
            return false;
        }

        const feature = this.draw.store.get(featureId);
        if (!feature || !canMove(feature.geometry)) return false;
        const shape = resizableShape(feature);

        const restorePan = this.draw.map.dragPan.isEnabled();
        if (restorePan) this.draw.map.dragPan.disable();
        this.drag = {
            feature,
            original: feature.geometry,
            circle: shape?.kind === 'circle' ? shape : null,
            anchor: { ...event.lngLat },
            start: { ...event.point },
            restorePan,
            moved: false,
            draft: null,
        };
        event.preventDefault();
        return true;
    }

    move(event: DrawPointerEvent): boolean {
        const drag = this.drag;
        if (!drag) return false;
        if (!drag.moved && Math.hypot(event.point.x - drag.start.x, event.point.y - drag.start.y) < DRAG_TOLERANCE) {
            return false;
        }

        drag.moved = true;
        const snap = this.draw.snapEnabled
            ? this.draw.querySnapTarget(event.point, this.draw.snapDistance, { excludeFeatureId: drag.feature.id })
            : null;
        const indicator = this.draw._getPlugin('snap');
        if (snap?.lngLat) indicator?.setIndicator(snap.lngLat, snap.type);
        else indicator?.clearIndicator();

        const cursor = snap?.lngLat ?? event.lngLat;
        // Keep snapped targets in the world copy under the pointer.
        const worldOffset = 360 * Math.round((event.lngLat.lng - cursor.lng) / 360);
        const deltaLng = cursor.lng + worldOffset - drag.anchor.lng;
        const deltaLat = cursor.lat - drag.anchor.lat;
        if (deltaLng || deltaLat) {
            drag.draft = drag.original.type === 'Polygon' && drag.circle
                ? translateCircle(drag.original, drag.circle, deltaLng, deltaLat)
                : { geometry: translateGeometry(drag.original, deltaLng, deltaLat) };
        } else {
            drag.draft = null;
        }
        return true;
    }

    finish(event: DrawPointerEvent): boolean {
        const drag = this.drag;
        if (!drag || (event.originalEvent && event.originalEvent.button !== 0)) return false;
        this.move(event);
        this.release(drag);
        const current = this.draw.store.get(drag.feature.id);
        if (drag.draft && current === drag.feature && current.geometry === drag.original) {
            this.draw.store.update(current.id, drag.draft);
            this.draw.events.fire('draw.update', { features: [current], action: 'move' });
        }
        return true;
    }

    cancel(): boolean {
        const drag = this.drag;
        if (!drag) return false;
        this.release(drag);
        return true;
    }

    private release(drag: Drag): void {
        this.drag = null;
        this.skipClick = drag.moved;
        if (drag.restorePan) this.draw.map.dragPan.enable();
        if (drag.moved) this.draw._getPlugin('snap')?.clearIndicator();
    }
}
