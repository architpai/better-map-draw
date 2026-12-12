import type { Geometry, Position } from 'geojson';
import type { DrawFeature, FeatureId } from '../core/FeatureStore.js';
import type { DrawEngine, DrawPointerEvent, ScreenPoint } from '../core/types.js';
import { nudgePosition } from '../core/KeyboardInput.js';
import { translateFeature } from '../utils/geometryEdits.js';
import { circleShape } from '../utils/resizableShape.js';
import { isUnmodifiedPrimaryInput } from './BaseMode.js';

interface DragTarget {
    feature: DrawFeature;
    original: Parameters<typeof translateFeature>[0];
}

interface Move {
    targets: DragTarget[];
    ids: FeatureId[];
    anchor: DrawPointerEvent['lngLat'];
    input: { kind: 'drag'; start: ScreenPoint; restorePan: boolean } | { kind: 'placement' };
    moved: boolean;
    drafts: MoveDraft[] | null;
}

type MoveDraft = NonNullable<ReturnType<typeof translateFeature>>;

const DRAG_TOLERANCE = 3;

function firstPosition(geometry: Geometry): Position | undefined {
    switch (geometry.type) {
        case 'Point': return geometry.coordinates;
        case 'MultiPoint':
        case 'LineString': return geometry.coordinates[0];
        case 'MultiLineString':
        case 'Polygon': return geometry.coordinates.find(line => line.length > 0)?.[0];
        case 'MultiPolygon': return geometry.coordinates.find(polygon => polygon[0]?.length > 0)?.[0][0];
        case 'GeometryCollection':
            for (const member of geometry.geometries) {
                const position = firstPosition(member);
                if (position) return position;
            }
    }
}

export class FeatureDrag {
    private drag: Move | null = null;
    private skipClick = false;

    constructor(private readonly draw: DrawEngine) {}

    get active(): boolean {
        return this.drag !== null;
    }

    get moving(): boolean {
        return this.drag?.moved ?? false;
    }

    get placementAnchor(): DrawPointerEvent['lngLat'] | null {
        return this.drag?.input.kind === 'placement' ? this.drag.anchor : null;
    }

    get hasValidTargets(): boolean {
        const drag = this.drag;
        return drag !== null && this.matchesStore(drag.targets) && drag.ids.every(id => this.draw.selection.isSelected(id));
    }

    get previews(): DrawFeature[] {
        const drag = this.drag;
        const drafts = drag?.drafts;
        if (!drag || !drafts || !this.matchesStore(drag.targets)) return [];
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

    start(selection: FeatureId | FeatureId[], event: DrawPointerEvent, kind: Move['input']['kind'] = 'drag'): boolean {
        if (this.drag || !isUnmodifiedPrimaryInput(event)) return false;

        const ids = Array.isArray(selection) ? [...new Set(selection)] : [selection];
        const targets = this.getTargets(ids);
        if (!targets) return false;

        const restorePan = kind === 'drag' && this.draw.map.dragPan.isEnabled();
        if (restorePan) this.draw.map.dragPan.disable();
        this.drag = {
            targets,
            ids,
            anchor: { ...event.lngLat },
            input: kind === 'drag' ? { kind, start: { ...event.point }, restorePan } : { kind },
            moved: false,
            drafts: null,
        };
        if (kind === 'drag') event.preventDefault();
        return true;
    }

    private getTargets(ids: FeatureId[]): DragTarget[] | null {
        if (ids.length === 0) return null;
        const targets: DragTarget[] = [];
        for (const id of ids) {
            const feature = this.draw.store.get(id);
            if (!feature) return null;
            const original = { geometry: feature.geometry, properties: { shapeType: feature.properties.shapeType } };
            targets.push({ feature, original });
        }
        return targets;
    }

    nudge(ids: FeatureId[], offset: ScreenPoint): boolean {
        if (this.drag) return false;
        const targets = this.getTargets(ids);
        if (!targets) return false;
        const anchor = targets.map(({ original }) => circleShape(original)?.center ?? firstPosition(original.geometry))
            .find(position => position !== undefined);
        if (!anchor) return false;
        const destination = nudgePosition(this.draw.map, anchor, offset);
        if (destination) {
            const { lng, lat } = destination.lngLat;
            const drafts = this.translateTargets(targets, lng - anchor[0], lat - anchor[1]);
            if (this.commit(targets, drafts)) this.draw._render();
        }
        return true;
    }

    move(event: DrawPointerEvent): boolean {
        const drag = this.drag;
        if (!drag) return false;
        const { input } = drag;
        if (input.kind === 'drag' && !drag.moved &&
            Math.hypot(event.point.x - input.start.x, event.point.y - input.start.y) < DRAG_TOLERANCE) {
            return false;
        }

        drag.moved = true;
        const snap = this.draw.snapEnabled
            ? this.draw.querySnapTarget(event.point, this.draw.snapDistance,
                drag.ids.length === 1 ? { excludeFeatureId: drag.ids[0] } : { excludeFeatureIds: drag.ids })
            : null;
        this.draw._getPlugin('snap')?.setTargetIndicator(snap);

        const cursor = snap?.lngLat ?? event.lngLat;
        // Keep snapped targets in the world copy under the pointer.
        const worldOffset = 360 * Math.round((event.lngLat.lng - cursor.lng) / 360);
        const deltaLng = cursor.lng + worldOffset - drag.anchor.lng;
        const deltaLat = cursor.lat - drag.anchor.lat;
        drag.drafts = this.translateTargets(drag.targets, deltaLng, deltaLat);
        return true;
    }

    finish(event: DrawPointerEvent): boolean {
        const drag = this.drag;
        if (!drag || (event.originalEvent && event.originalEvent.button !== 0)) return false;
        this.move(event);
        this.release(drag);
        this.commit(drag.targets, drag.drafts);
        return true;
    }

    cancel(): boolean {
        const drag = this.drag;
        if (!drag) return false;
        this.release(drag);
        return true;
    }

    private translateTargets(targets: DragTarget[], deltaLng: number, deltaLat: number): MoveDraft[] | null {
        if (!deltaLng && !deltaLat) return null;
        const offset = { lng: deltaLng, lat: deltaLat };
        const drafts = targets.map(({ original }) => translateFeature(original, offset));
        return drafts.every(draft => draft !== null) ? drafts : null;
    }

    private commit(targets: DragTarget[], drafts: MoveDraft[] | null): boolean {
        if (!drafts || !this.matchesStore(targets)) return false;
        this.draw.store.edit(() => targets.forEach(({ feature }, index) => this.draw.store.update(feature.id, drafts[index])));
        this.draw.events.fire('draw.update', { features: targets.map(({ feature }) => feature), action: 'move' });
        return true;
    }

    private matchesStore(targets: DragTarget[]): boolean {
        return targets.every(({ feature, original }) =>
            this.draw.store.get(feature.id) === feature && feature.geometry === original.geometry);
    }

    private release(drag: Move): void {
        this.drag = null;
        if (drag.input.kind === 'drag') {
            this.skipClick = drag.moved;
            if (drag.input.restorePan) this.draw.map.dragPan.enable();
        }
        if (drag.moved) this.draw._getPlugin('snap')?.clearIndicator();
    }
}
