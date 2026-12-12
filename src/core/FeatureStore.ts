/**
 * Feature store for managing GeoJSON features
 */
import type { Feature, FeatureCollection, Geometry } from 'geojson';

export type FeatureId = string | number;
export type DrawProperties = Record<string, unknown>;
export type DrawFeature = Feature<Geometry, DrawProperties> & { id: FeatureId };
export type DrawFeatureInput = Feature<Geometry, DrawProperties>;
export type FeatureUpdates = Partial<Pick<DrawFeature, 'geometry' | 'properties'>>;

export function isFeatureId(id: unknown): id is FeatureId {
    return typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id));
}

type Placement = { id: FeatureId; index: number };
type EditSide = { features: DrawFeature[]; placements: Placement[] };
type Edit = { before: EditSide; after: EditSide };
type OriginalFeature = Pick<DrawFeature, 'geometry' | 'properties'> & {
    feature: DrawFeature;
    snapshot: DrawFeature | undefined;
};
type PendingEdit = {
    originals: Map<FeatureId, OriginalFeature | undefined>;
    reservedIds?: Set<string>;
    featureCount: number;
    order: { ids: FeatureId[]; removed: Set<FeatureId> } | null;
    callbacks: Array<() => void>;
    failure: { error: unknown } | null;
};
type ReplayResult = { deleted: DrawFeature[]; created: DrawFeature[]; updated: DrawFeature[] };
const HISTORY_LIMIT = 50;

function inCollectionOrder(features: Map<FeatureId, DrawFeature>, ids: Iterable<FeatureId>): DrawFeature[] {
    if (features.size <= 1) return Array.from(features.values());
    const ordered: DrawFeature[] = [];
    for (const id of ids) {
        const feature = features.get(id);
        if (feature) ordered.push(feature);
        if (ordered.length === features.size) break;
    }
    return ordered;
}

function placementsFor(ids: FeatureId[], moved: Set<FeatureId>): Placement[] {
    const placements: Placement[] = [];
    ids.forEach((id, index) => {
        if (moved.has(id)) placements.push({ id, index });
    });
    return placements;
}

export class FeatureStore {
    readonly features = new Map<FeatureId, DrawFeature>();
    private nextId = 1;
    private readonly past: Edit[] = [];
    private readonly future: Edit[] = [];
    private pendingEdit: PendingEdit | null = null;

    constructor(
        private readonly historyChanged?: () => void,
        private readonly options: { restoreNextIdOnNoChange?: boolean } = {},
    ) {}

    /** Apply a synchronous edit and run its callbacks after the outermost write commits. */
    edit<T>(apply: () => T, afterCommit?: (result: T) => void): T {
        return this.transact(apply, afterCommit);
    }

    private transact<T>(apply: (pending: PendingEdit) => T, afterCommit?: (result: T) => void): T {
        const parent = this.pendingEdit;
        if (parent) {
            try {
                const result = apply(parent);
                if (afterCommit) parent.callbacks.push(() => afterCommit(result));
                return result;
            } catch (error) {
                parent.failure ??= { error };
                throw error;
            }
        }

        const nextId = this.nextId;
        const pending: PendingEdit = {
            originals: new Map(), featureCount: this.features.size, order: null, callbacks: [], failure: null
        };
        this.pendingEdit = pending;
        let result: T;
        let history: Edit | undefined;
        try {
            result = apply(pending);
            if (pending.failure) throw pending.failure.error;
            if (this.historyChanged) {
                history = this.createEdit(pending);
                if (!history && this.options.restoreNextIdOnNoChange) this.nextId = nextId;
            }
        } catch (error) {
            this.rollback(pending);
            this.nextId = nextId;
            throw error;
        } finally {
            this.pendingEdit = null;
        }

        if (history) {
            this.past.push(history);
            if (this.past.length > HISTORY_LIMIT) this.past.shift();
            this.future.length = 0;
        }
        try {
            for (const callback of pending.callbacks) callback();
            afterCommit?.(result);
        } finally {
            if (history) this.historyChanged?.();
        }
        return result;
    }

    private remember(pending: PendingEdit, id: FeatureId): OriginalFeature | undefined {
        if (!pending.originals.has(id)) {
            const feature = this.features.get(id);
            pending.originals.set(id, feature && {
                feature,
                geometry: feature.geometry,
                properties: feature.properties,
                snapshot: this.historyChanged ? structuredClone(feature) : undefined
            });
        }
        return pending.originals.get(id);
    }

    private rememberRemoval(pending: PendingEdit, id: FeatureId): void {
        if (!this.remember(pending, id)) return;
        if (!pending.order) {
            const ids = this.getIds();
            // Any IDs added before the first original is removed are at the end.
            ids.length = pending.featureCount;
            pending.order = { ids, removed: new Set() };
        }
        pending.order.removed.add(id);
    }

    private createEdit(pending: PendingEdit): Edit | undefined {
        const before = new Map<FeatureId, DrawFeature>();
        const after = new Map<FeatureId, DrawFeature>();
        for (const [id, original] of pending.originals) {
            const previous = original?.snapshot;
            const current = this.features.get(id);
            if (JSON.stringify(previous) === JSON.stringify(current)) continue;
            if (previous) before.set(id, previous);
            if (current) after.set(id, structuredClone(current));
        }

        let beforePlacements: Placement[] = [];
        let afterPlacements: Placement[] = [];
        const order = pending.order;
        const currentIds = order ? this.getIds() : undefined;
        if (order && currentIds && (order.ids.length !== currentIds.length ||
            order.ids.some((id, index) => !Object.is(id, currentIds[index])))) {
            // New IDs append in collection order. Only removed originals need explicit positions.
            beforePlacements = placementsFor(order.ids, order.removed);
            afterPlacements = placementsFor(currentIds, order.removed);
        }

        if (!before.size && !after.size && !beforePlacements.length) return;
        return {
            before: { features: inCollectionOrder(before, order?.ids ?? this.features.keys()), placements: beforePlacements },
            after: { features: inCollectionOrder(after, currentIds ?? this.features.keys()), placements: afterPlacements }
        };
    }

    private rollback(pending: PendingEdit): void {
        for (const [id, original] of pending.originals) {
            if (!original) {
                this.features.delete(id);
                continue;
            }
            const { feature, geometry, properties } = original;
            if (feature.geometry !== geometry) feature.geometry = geometry;
            if (feature.properties !== properties) feature.properties = properties;
            this.features.set(id, feature);
        }
        if (pending.order) this.restorePlacements(placementsFor(pending.order.ids, pending.order.removed));
    }

    private restorePlacements(placements: Placement[]): void {
        if (!placements.length) return;
        const byIndex = new Map(placements.map(({ id, index }) => [index, id]));
        const moved = new Set(byIndex.values());
        const remaining = this.getIds().filter(id => !moved.has(id));
        const ordered = new Map<FeatureId, DrawFeature>();
        let next = 0;
        for (let index = 0; index < this.features.size; index++) {
            const id = byIndex.get(index) ?? remaining[next++];
            const feature = this.features.get(id);
            if (feature) ordered.set(id, feature);
        }
        this.features.clear();
        for (const [id, feature] of ordered) this.features.set(id, feature);
    }

    canUndo(): boolean {
        return this.past.length > 0;
    }

    canRedo(): boolean {
        return this.future.length > 0;
    }

    clearHistory(): void {
        if (this.pendingEdit || (!this.canUndo() && !this.canRedo())) return;
        this.past.length = 0;
        this.future.length = 0;
        this.historyChanged?.();
    }

    replay(direction: 'undo' | 'redo'): ReplayResult | null {
        if (this.pendingEdit) return null;
        const stack = direction === 'undo' ? this.past : this.future;
        const edit = stack[stack.length - 1];
        if (!edit) return null;

        const { before, after } = direction === 'undo' ? { before: edit.after, after: edit.before } : edit;
        const restored = structuredClone(after.features);
        const beforeIds = new Set(before.features.map(({ id }) => id));
        const afterIds = new Set(restored.map(({ id }) => id));
        const deleted: DrawFeature[] = [];
        const created: DrawFeature[] = [];
        const updated: DrawFeature[] = [];
        for (const { id } of before.features) {
            if (afterIds.has(id)) continue;
            const feature = this.features.get(id);
            if (feature) deleted.push(feature);
            this.features.delete(id);
        }
        for (const feature of restored) {
            this.features.set(feature.id, feature);
            (beforeIds.has(feature.id) ? updated : created).push(feature);
        }
        this.restorePlacements(after.placements);
        stack.pop();
        (direction === 'undo' ? this.future : this.past).push(edit);
        return { deleted, created, updated };
    }

    /** Reserve explicit IDs for this edit without changing insertion order or replacing existing features. */
    reserveIds(features: Iterable<Pick<Feature, 'id'>>): void {
        const pending = this.pendingEdit;
        if (!pending) throw new Error('Reserve feature IDs inside an edit.');
        for (const feature of features) {
            if (typeof feature?.id === 'string') (pending.reservedIds ??= new Set()).add(feature.id);
        }
    }

    generateId(): string {
        let id = `gpis-draw-${this.nextId++}`;
        while (this.features.has(id) || this.pendingEdit?.reservedIds?.has(id)) {
            id = `gpis-draw-${this.nextId++}`;
        }
        return id;
    }

    /**
     * Add a feature to the store
     * @param {Object} feature - GeoJSON feature
     * @returns {string} - Feature ID
     */
    add(feature: DrawFeatureInput): FeatureId {
        return this.transact(pending => {
            const id = feature.id ?? this.generateId();
            this.remember(pending, id);
            this.features.set(id, {
                type: 'Feature',
                id,
                properties: feature.properties || {},
                geometry: feature.geometry
            });
            return id;
        });
    }

    /**
     * Get a feature by ID
     * @param {string} id - Feature ID
     * @returns {Object|null}
     */
    get(id: FeatureId): DrawFeature | null {
        return this.features.get(id) || null;
    }

    /**
     * Get all features
     * @returns {Object} - GeoJSON FeatureCollection
     */
    getAll(): FeatureCollection<Geometry, DrawProperties> & { features: DrawFeature[] } {
        return {
            type: 'FeatureCollection',
            features: Array.from(this.features.values())
        };
    }

    /**
     * Update a feature
     * @param {string} id - Feature ID
     * @param {Object} updates - Updates to apply
     */
    update(id: FeatureId, updates: FeatureUpdates): void {
        const feature = this.features.get(id);
        if (!feature) return;

        this.transact(pending => {
            this.remember(pending, id);
            if (updates.geometry) feature.geometry = updates.geometry;
            if (updates.properties) feature.properties = { ...feature.properties, ...updates.properties };
        });
    }

    /**
     * Set a property on a feature
     * @param {string} id - Feature ID
     * @param {string} key - Property key
     * @param {*} value - Property value
     */
    setProperty(id: FeatureId, key: string, value: unknown): void {
        const feature = this.features.get(id);
        if (!feature) return;

        this.update(id, { properties: { [key]: value } });
    }

    /**
     * Delete a feature
     * @param {string} id - Feature ID
     * @returns {boolean}
     */
    delete(id: FeatureId): boolean {
        if (!this.has(id)) return false;
        return this.transact(pending => {
            this.rememberRemoval(pending, id);
            return this.features.delete(id);
        });
    }

    /**
     * Delete all features
     */
    deleteAll(): void {
        if (this.features.size === 0) return;
        this.transact(pending => {
            for (const id of this.features.keys()) this.rememberRemoval(pending, id);
            this.features.clear();
        });
    }

    /**
     * Check if a feature exists
     * @param {string} id - Feature ID
     * @returns {boolean}
     */
    has(id: FeatureId): boolean {
        return this.features.has(id);
    }

    /**
     * Get all feature IDs
     * @returns {Array<string>}
     */
    getIds(): FeatureId[] {
        return Array.from(this.features.keys());
    }

    /**
     * Get feature count
     * @returns {number}
     */
    count(): number {
        return this.features.size;
    }
}
