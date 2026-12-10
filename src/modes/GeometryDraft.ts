import type { Geometry } from 'geojson';
import type { DrawFeature, DrawEngine, DrawProperties } from '../core/types.js';
import type { DrawFeature as StoredFeature, FeatureId } from '../core/FeatureStore.js';

export class GeometryDraft {
    private edit: { source: DrawFeature; original: Geometry; feature: StoredFeature } | null = null;

    constructor(private readonly draw: DrawEngine) {}

    get preview(): StoredFeature | null {
        const edit = this.edit;
        return edit && this.draw.get(edit.feature.id) === edit.source && edit.source.geometry === edit.original
            ? edit.feature : null;
    }

    start(id: FeatureId): StoredFeature | null {
        if (this.edit) return this.preview?.id === id ? this.preview : null;
        const source = this.draw.get(id);
        if (!source) return null;
        const feature = { ...source, id };
        this.edit = { source, original: source.geometry, feature };
        return feature;
    }

    commit(properties?: DrawProperties): DrawFeature | null {
        const feature = this.preview;
        const original = this.edit?.original;
        this.cancel();
        if (!feature || feature.geometry === original || JSON.stringify(feature.geometry) === JSON.stringify(original)) return null;
        this.draw.store.update(feature.id, { geometry: feature.geometry, properties });
        return this.draw.get(feature.id);
    }

    cancel(): boolean {
        const active = this.edit !== null;
        this.edit = null;
        return active;
    }
}
