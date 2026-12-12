import type { Feature, Geometry, FeatureCollection, Position } from 'geojson';
import type { DrawEngine, DrawFeature, DrawPointerEvent, ScreenPoint } from '../core/types.js';
import type { TraceDirection } from '../public-types.js';
import { snapRadius } from '../utils/snapGeometry.js';
import { closestTraceHit, resolveTraceAnchor, reviewTrace, sameTracePosition } from '../utils/tracePath.js';
import type { TraceAnchor, TraceHit, TracePath, TraceReview } from '../utils/tracePath.js';
import { BaseMode, isUnmodifiedPrimaryInput, type PendingPlacement } from './BaseMode.js';
import { commitLine } from './commitLine.js';
import { showDrawingSnap } from './drawingSnap.js';

type ReadReferences = () => FeatureCollection<Geometry | null> | null;

interface PathSlot {
    kind: TracePath['kind'];
    read(): Position[] | undefined;
}

interface SourceHit {
    path: TracePath;
    hit: TraceHit;
    isCurrent(): boolean;
}

type TraceSource = Omit<SourceHit, 'hit'>;

type TraceDraft =
    | { kind: 'start' }
    | { kind: 'end'; source: TraceSource; start: TraceAnchor; placement: PendingPlacement }
    | { kind: 'review'; source: TraceSource; review: TraceReview };

function* pathSlots(geometry: Geometry | null): Iterable<PathSlot> {
    switch (geometry?.type) {
        case 'LineString':
            yield { kind: 'line', read: () => geometry.coordinates };
            break;
        case 'MultiLineString':
            for (const index of geometry.coordinates.keys()) {
                yield { kind: 'line', read: () => geometry.coordinates?.[index] };
            }
            break;
        case 'Polygon':
            for (const ring of geometry.coordinates.keys()) {
                yield { kind: 'ring', read: () => geometry.coordinates?.[ring] };
            }
            break;
        case 'MultiPolygon':
            for (const [part, polygon] of geometry.coordinates.entries()) {
                for (const ring of polygon.keys()) {
                    yield { kind: 'ring', read: () => geometry.coordinates?.[part]?.[ring] };
                }
            }
            break;
    }
}

export class DrawTraceLineMode extends BaseMode<TraceDraft> {
    constructor(draw: DrawEngine, private readonly readReferences: ReadReferences) {
        super(draw);
    }

    onSetup(): TraceDraft {
        return { kind: 'start' };
    }

    onStop(): void {
        this.state = { kind: 'start' };
    }

    getPendingPlacement(): PendingPlacement | null {
        return this.state.kind === 'end' ? this.state.placement : null;
    }

    getTraceDirection(): TraceDirection | undefined {
        const draft = this.state;
        if (draft.kind === 'review' && draft.review.kind === 'ring') return draft.review.direction;
    }

    reverseTrace(): boolean {
        if (!this.validateInteraction()) return false;
        const draft = this.state;
        if (draft.kind !== 'review' || draft.review.kind !== 'ring') return false;
        const review = draft.review;
        review.direction = review.direction === 'forward' ? 'reverse' : 'forward';
        this.draw._render();
        return true;
    }

    canFinish(): boolean {
        return this.state.kind === 'review';
    }

    canCancel(): boolean {
        return true;
    }

    finish(): boolean {
        if (!this.validateInteraction()) return false;
        const coordinates = this.reviewCoordinates;
        if (!coordinates) return false;
        // Adding in single-feature mode can remove the source and render synchronously.
        this.state = { kind: 'start' };
        commitLine(this.draw, coordinates);
        return true;
    }

    cancel(): boolean {
        this.draw.changeMode('simple_select');
        return true;
    }

    validateInteraction(): boolean {
        if (this.state.kind === 'start' || this.state.source.isCurrent()) return true;
        this.cancel();
        this.draw.events.fire('draw.error', { code: 'trace_source_changed' });
        return false;
    }

    onClick(event: DrawPointerEvent): void {
        const draft = this.state;
        if (!isUnmodifiedPrimaryInput(event) || draft.kind === 'review') return;
        const match = this.hitAt(event.point);
        const anchor = match && resolveTraceAnchor(this.map, match.path, match.hit);
        if (!match || !anchor) return;
        if (draft.kind === 'start') {
            const original = match.path.positions;
            const positions = original.map(position => [...position]);
            const source: TraceSource = {
                path: { kind: match.path.kind, positions },
                isCurrent: () => match.isCurrent() && original.length === positions.length &&
                    positions.every((position, index) => sameTracePosition(position, original[index])),
            };
            const [lng, lat] = anchor.position;
            this.state = { kind: 'end', source, start: anchor, placement: { step: 'trace_end', anchor: { lng, lat } } };
        } else {
            const { source, start } = draft;
            const review = reviewTrace(source.path, start, anchor);
            if (!review) return;
            this.state = { kind: 'review', source, review };
        }
        showDrawingSnap(this.draw, null);
        this.draw._render();
    }

    onMouseMove({ point }: DrawPointerEvent): void {
        if (!this.validateInteraction() || this.state.kind === 'review') return;
        const match = this.hitAt(point);
        const anchor = match && resolveTraceAnchor(this.map, match.path, match.hit);
        if (match && anchor) {
            const [lng, lat] = anchor.position;
            showDrawingSnap(this.draw, { lngLat: { lng, lat }, type: match.hit.kind });
        } else showDrawingSnap(this.draw, null);
    }

    toDisplayFeatures(): DrawFeature[] {
        const coordinates = this.reviewCoordinates;
        if (!coordinates) return [];
        const endpoints: DrawFeature[] = [coordinates[0], coordinates[coordinates.length - 1]].map(position => ({
            type: 'Feature', properties: { meta: 'line-endpoint' }, geometry: { type: 'Point', coordinates: position },
        }));
        return [{
            type: 'Feature', properties: { meta: 'trace-preview', active: 'true' }, geometry: { type: 'LineString', coordinates },
        }, ...endpoints];
    }

    private get reviewCoordinates(): Position[] | undefined {
        const draft = this.state;
        if (draft.kind !== 'review') return undefined;
        return draft.review.kind === 'line' ? draft.review.coordinates : draft.review.routes[draft.review.direction];
    }

    private canPick(): boolean {
        try {
            const projection = this.map.getProjection()?.type;
            return (projection === undefined || projection === 'mercator') && !this.map.getTerrain();
        } catch {
            // MapLibre can be between styles.
            return false;
        }
    }

    private hitAt(point: ScreenPoint): SourceHit | null {
        if (!this.canPick()) return null;
        const radiusSq = snapRadius(this.draw.snapDistance) ** 2;
        if (this.state.kind === 'end') {
            const source = this.state.source;
            const hit = closestTraceHit(this.map, point, source.path, radiusSq);
            return hit ? { ...source, hit } : null;
        }

        let best: SourceHit | null = null;
        const consider = (feature: Feature<Geometry | null>, isOwned: () => boolean) => {
            const geometry = feature.geometry;
            const geometryType = geometry?.type;
            for (const slot of pathSlots(geometry)) {
                const positions = slot.read();
                if (!positions) continue;
                const path = { kind: slot.kind, positions };
                const hit = closestTraceHit(this.map, point, path, radiusSq, best?.hit.effD2);
                if (hit) {
                    best = {
                        path, hit,
                        isCurrent: () => isOwned() && feature.geometry === geometry && geometry?.type === geometryType &&
                            slot.read() === positions,
                    };
                }
            }
        };

        // Strict distance comparisons keep stored features ahead of app references on ties.
        for (const [id, feature] of this.draw.store.features) {
            consider(feature, () => this.draw.store.get(id) === feature && Object.is(feature.id, id));
        }
        const references = this.readReferences();
        references?.features.forEach((feature, index) => {
            consider(feature, () => this.readReferences() === references && references.features[index] === feature);
        });
        return best;
    }
}
