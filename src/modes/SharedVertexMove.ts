import type { Geometry, Position } from 'geojson';
import logger from '../core/logger.js';
import type { DrawFeature, FeatureId } from '../core/FeatureStore.js';
import type { DrawEngine } from '../core/types.js';
import { matchingVertexPaths, setSharedVertices } from '../utils/geometryEdits.js';
import type { CoordPath } from '../utils/geometry.js';

interface VertexTarget {
    id: FeatureId;
    source: DrawFeature;
    original: Geometry;
    snapshot: string;
    paths: CoordPath[];
}

type VertexDraft = Pick<VertexTarget, 'id' | 'source'> & { geometry: Geometry };

function isOrdinaryFeature({ geometry, properties }: DrawFeature): boolean {
    switch (geometry?.type) {
        case 'LineString':
        case 'MultiPolygon':
            return true;
        case 'Polygon':
            return properties.shapeType !== 'circle' && properties.shapeType !== 'rectangle';
        default:
            return false;
    }
}

export class SharedVertexMove {
    readonly ids: readonly FeatureId[];
    private drafts: VertexDraft[] = [];

    private constructor(
        private readonly draw: DrawEngine,
        private readonly primaryId: FeatureId,
        readonly anchor: [lng: number, lat: number],
        private readonly targets: VertexTarget[],
    ) {
        this.ids = targets.map(({ id }) => id);
    }

    static start(draw: DrawEngine, id: FeatureId, [lng, lat]: Position): SharedVertexMove | null {
        const primary = draw.store.get(id);
        if (!primary || !isOrdinaryFeature(primary) || !draw.selection.isSelected(id) ||
            !Number.isFinite(lng) || !Number.isFinite(lat)) return null;

        const anchor: [number, number] = [lng, lat];
        const targets: VertexTarget[] = [];
        for (const [id, source] of draw.store.features) {
            if (!isOrdinaryFeature(source)) continue;
            const original = source.geometry;
            const paths = matchingVertexPaths(original, anchor);
            if (paths.length) targets.push({ id, source, original, snapshot: JSON.stringify(original), paths });
        }
        return new SharedVertexMove(draw, id, anchor, targets);
    }

    get isCurrent(): boolean {
        return this.draw.selection.isSelected(this.primaryId) && this.targets.every(({ id, source, original }) =>
            this.draw.store.get(id) === source && source.id === id && source.geometry === original && isOrdinaryFeature(source));
    }

    get previews(): DrawFeature[] {
        return this.isCurrent ? this.drafts.map(({ source, geometry }) => ({ ...source, geometry })) : [];
    }

    previewFor(id: FeatureId): DrawFeature | undefined {
        const draft = this.drafts.find(draft => draft.id === id);
        if (draft && this.isCurrent) return { ...draft.source, geometry: draft.geometry };
    }

    matchesPosition([lng, lat]: Position): boolean {
        return lng === this.anchor[0] && lat === this.anchor[1];
    }

    move(position: [number, number]): boolean {
        this.drafts = [];
        if (!position.every(Number.isFinite) || !this.matchesStartingGeometry()) return false;
        if (this.matchesPosition(position)) return true;

        const drafts: VertexDraft[] = [];
        for (const { id, source, original, paths } of this.targets) {
            const geometry = setSharedVertices(original, paths, position);
            if (!geometry) return false;
            drafts.push({ id, source, geometry });
        }
        this.drafts = drafts;
        return true;
    }

    commit(): void {
        const drafts = this.drafts;
        if (drafts.length === 0) return;
        this.drafts = [];

        try {
            this.draw.store.edit(() => {
                if (!this.matchesStartingGeometry()) return [];
                for (const { id, geometry } of drafts) {
                    this.draw.store.update(id, { geometry });
                }
                if (drafts.some(({ id, source, geometry }) => this.draw.store.get(id) !== source || source.geometry !== geometry)) {
                    throw new Error('A shared vertex geometry write did not apply');
                }
                const ids = new Set(this.ids);
                return Array.from(this.draw.store.features.values()).filter(({ id }) => ids.has(id));
            }, features => {
                if (features.length) this.draw.events.fire('draw.update', { features, action: 'change_coordinates' });
            });
        } catch (error) {
            logger.warn('DirectSelectMode: failed to move shared vertices', error);
        }
    }

    private matchesStartingGeometry(): boolean {
        try {
            return this.isCurrent &&
                this.targets.every(({ original, snapshot }) => JSON.stringify(original) === snapshot);
        } catch {
            return false;
        }
    }
}
