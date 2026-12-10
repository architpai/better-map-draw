import type { BBox, Geometry, Position } from 'geojson';
import type { DrawFeature, DrawProperties, FeatureId } from '../core/FeatureStore.js';
import type { DrawEngine, DrawPointerEvent, ScreenPoint } from '../core/types.js';
import { resizableShape, translateCircle } from '../utils/resizableShape.js';
import type { CircleShape } from '../utils/resizableShape.js';

interface DragTarget {
    feature: DrawFeature;
    original: Geometry;
    circle: CircleShape | null;
}

interface Drag {
    targets: DragTarget[];
    ids: FeatureId[];
    anchor: DrawPointerEvent['lngLat'];
    start: ScreenPoint;
    restorePan: boolean;
    moved: boolean;
    drafts: { geometry: Geometry; properties?: DrawProperties }[] | null;
}

const DRAG_TOLERANCE = 3;

function translateBox(box: BBox, deltaLng: number, deltaLat: number): BBox {
    return box.length === 4
        ? [box[0] + deltaLng, box[1] + deltaLat, box[2] + deltaLng, box[3] + deltaLat]
        : [box[0] + deltaLng, box[1] + deltaLat, box[2], box[3] + deltaLng, box[4] + deltaLat, box[5]];
}

function translateGeometry(geometry: Geometry, deltaLng: number, deltaLat: number): Geometry {
    const position = ([lng, lat, ...rest]: Position): Position => [lng + deltaLng, lat + deltaLat, ...rest];
    const line = (coordinates: Position[]): Position[] => coordinates.map(position);
    const polygon = (coordinates: Position[][]): Position[][] => coordinates.map(line);
    const bbox = geometry.bbox ? { bbox: translateBox(geometry.bbox, deltaLng, deltaLat) } : {};

    switch (geometry.type) {
        case 'Point': return { ...geometry, coordinates: position(geometry.coordinates), ...bbox };
        case 'MultiPoint':
        case 'LineString': return { ...geometry, coordinates: line(geometry.coordinates), ...bbox };
        case 'MultiLineString':
        case 'Polygon': return { ...geometry, coordinates: polygon(geometry.coordinates), ...bbox };
        case 'MultiPolygon': return { ...geometry, coordinates: geometry.coordinates.map(polygon), ...bbox };
        case 'GeometryCollection': return {
            ...geometry, geometries: geometry.geometries.map(item => translateGeometry(item, deltaLng, deltaLat)), ...bbox
        };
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

    get previews(): DrawFeature[] {
        const drag = this.drag;
        const drafts = drag?.drafts;
        if (!drag || !drafts || !this.matchesStore(drag)) return [];
        return drag.targets.map(({ feature }, index) => ({
            ...feature, ...drafts[index], properties: { ...feature.properties, ...drafts[index].properties }
        }));
    }

    resetClick(): void {
        this.skipClick = false;
    }

    consumeClick(): boolean {
        const skip = this.skipClick;
        this.skipClick = false;
        return skip;
    }

    start(selection: FeatureId | FeatureId[], event: DrawPointerEvent): boolean {
        const mouse = event.originalEvent;
        if (this.drag || (mouse && (mouse.button !== 0 || mouse.shiftKey || mouse.ctrlKey || mouse.altKey || mouse.metaKey))) {
            return false;
        }

        const ids = Array.isArray(selection) ? [...new Set(selection)] : [selection];
        if (ids.length === 0) return false;
        const targets: DragTarget[] = [];
        for (const id of ids) {
            const feature = this.draw.store.get(id);
            if (!feature) return false;
            const shape = resizableShape(feature);
            targets.push({ feature, original: feature.geometry, circle: shape?.kind === 'circle' ? shape : null });
        }

        const restorePan = this.draw.map.dragPan.isEnabled();
        if (restorePan) this.draw.map.dragPan.disable();
        this.drag = {
            targets,
            ids,
            anchor: { ...event.lngLat },
            start: { ...event.point },
            restorePan,
            moved: false,
            drafts: null,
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
            ? this.draw.querySnapTarget(event.point, this.draw.snapDistance,
                drag.ids.length === 1 ? { excludeFeatureId: drag.ids[0] } : { excludeFeatureIds: drag.ids })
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
            const drafts = drag.targets.map(({ original, circle }) => original.type === 'Polygon' && circle
                ? translateCircle(original, circle, deltaLng, deltaLat)
                : { geometry: translateGeometry(original, deltaLng, deltaLat) });
            drag.drafts = drafts.every(draft => draft !== null) ? drafts : null;
        } else {
            drag.drafts = null;
        }
        return true;
    }

    finish(event: DrawPointerEvent): boolean {
        const drag = this.drag;
        if (!drag || (event.originalEvent && event.originalEvent.button !== 0)) return false;
        this.move(event);
        this.release(drag);
        const drafts = drag.drafts;
        if (drafts && this.matchesStore(drag)) {
            this.draw.store.edit(() => drag.targets.forEach(({ feature }, index) => this.draw.store.update(feature.id, drafts[index])));
            this.draw.events.fire('draw.update', { features: drag.targets.map(({ feature }) => feature), action: 'move' });
        }
        return true;
    }

    cancel(): boolean {
        const drag = this.drag;
        if (!drag) return false;
        this.release(drag);
        return true;
    }

    private matchesStore(drag: Drag): boolean {
        return drag.targets.every(({ feature, original }) =>
            this.draw.store.get(feature.id) === feature && feature.geometry === original);
    }

    private release(drag: Drag): void {
        this.drag = null;
        this.skipClick = drag.moved;
        if (drag.restorePan) this.draw.map.dragPan.enable();
        if (drag.moved) this.draw._getPlugin('snap')?.clearIndicator();
    }
}
