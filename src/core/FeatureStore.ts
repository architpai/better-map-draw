/**
 * Feature store for managing GeoJSON features
 */
import type { Feature, FeatureCollection, Geometry } from 'geojson';

export type FeatureId = string | number;
export type DrawProperties = Record<string, unknown>;
export type DrawFeature = Feature<Geometry, DrawProperties> & { id: FeatureId };
export type DrawFeatureInput = Feature<Geometry, DrawProperties>;
export type FeatureUpdates = Partial<Pick<DrawFeature, 'geometry' | 'properties'>>;

type Edit = { before: DrawFeature[]; after: DrawFeature[] };
const HISTORY_LIMIT = 50;

export class FeatureStore {
    readonly features = new Map<FeatureId, DrawFeature>();
    private nextId = 1;
    private readonly past: Edit[] = [];
    private readonly future: Edit[] = [];
    private editing = false;

    constructor(private readonly historyChanged?: () => void) {}

    edit<T>(apply: () => T): T {
        if (!this.historyChanged || this.editing) return apply();
        const before = structuredClone(this.getAll().features);
        this.editing = true;
        try {
            return apply();
        } finally {
            this.editing = false;
            const after = this.getAll().features;
            if (JSON.stringify(before) !== JSON.stringify(after)) {
                this.past.push({ before, after: structuredClone(after) });
                if (this.past.length > HISTORY_LIMIT) this.past.shift();
                this.future.length = 0;
                this.historyChanged();
            }
        }
    }

    canUndo(): boolean {
        return this.past.length > 0;
    }

    canRedo(): boolean {
        return this.future.length > 0;
    }

    clearHistory(): void {
        if (this.editing || (!this.canUndo() && !this.canRedo())) return;
        this.past.length = 0;
        this.future.length = 0;
        this.historyChanged?.();
    }

    replay(direction: 'undo' | 'redo'): Edit | null {
        if (this.editing) return null;
        const stack = direction === 'undo' ? this.past : this.future;
        const edit = stack.pop();
        if (!edit) return null;

        const before = this.getAll().features;
        const after = structuredClone(direction === 'undo' ? edit.before : edit.after);
        this.features.clear();
        for (const feature of after) this.features.set(feature.id, feature);
        (direction === 'undo' ? this.future : this.past).push(edit);
        return { before, after };
    }

    /**
     * Generate a unique ID for a feature
     * @returns {string}
     */
    generateId(): string {
        let id = `gpis-draw-${this.nextId++}`;
        while (this.features.has(id)) {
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
        const id = feature.id ?? this.generateId();
        const enrichedFeature: DrawFeature = {
            type: 'Feature',
            id,
            properties: feature.properties || {},
            geometry: feature.geometry
        };

        this.edit(() => this.features.set(id, enrichedFeature));
        return id;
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

        this.edit(() => {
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
        return this.edit(() => this.features.delete(id));
    }

    /**
     * Delete all features
     */
    deleteAll(): void {
        if (this.features.size > 0) this.edit(() => this.features.clear());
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
