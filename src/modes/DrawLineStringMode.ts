/**
 * DrawLineStringMode - draw a LineString vertex-by-vertex.
 *
 * Mirrors DrawPolygonMode (snap on click/move, live rubber-band preview, finish
 * on Enter / right-click) but for open LineStrings: >= 2 vertices to finish, no
 * ring closure. On finish it hands off to direct_select (single-feature mode) so
 * the new line is immediately vertex-editable — see VertexPlugin/DirectSelectMode
 * LineString support.
 */

import { BaseMode } from './BaseMode.js';
import { commitLine } from './commitLine.js';
import { resolveDrawingInput, showDrawingPreview, showDrawingSnap } from './drawingSnap.js';
import { queryDrawFeatures } from './featureHits.js';
import { extendLine } from '../utils/geometryEdits.js';
import type { Feature, LineString, Point, Position } from 'geojson';
import type { DrawFeature, DrawPointerEvent } from '../core/types.js';
import type { DrawFeature as StoredFeature } from '../core/FeatureStore.js';

type LinePreview = Feature<LineString | Point, Record<string, unknown>>;
type Endpoint = 'start' | 'end';
type LineTarget =
    | { kind: 'new' }
    | { kind: 'missing' }
    | { kind: 'extension'; feature: StoredFeature; original: LineString; endpoint: Endpoint | null };

interface DrawLineStringState {
    line: LinePreview | null;
    vertices: Position[];
    currentMousePos: Position | null;
}

export class DrawLineStringMode extends BaseMode<DrawLineStringState> {
    private target: LineTarget = { kind: 'new' };

    onSetup({ featureId, endpoint }: Record<string, unknown> = {}): DrawLineStringState {
        this.state = {
            line: null,
            vertices: [],
            currentMousePos: null
        };

        if (this.draw.getMode() === 'extend_line') {
            const feature = typeof featureId === 'number' || typeof featureId === 'string'
                ? this.draw.store.get(featureId) : null;
            if (feature?.geometry.type !== 'LineString' || feature.geometry.coordinates.length < 2) {
                this.target = { kind: 'missing' };
                this.draw.events.fire('draw.error', { code: 'line_target_missing' });
            } else {
                this.target = { kind: 'extension', feature, original: feature.geometry, endpoint: null };
                if (endpoint === 'start' || endpoint === 'end') this.chooseEndpoint(endpoint);
                this.draw.select(feature.id);
            }
        }
        return this.state;
    }

    onStop(): void {
        showDrawingSnap(this.draw, null);
    }

    onClick(e: DrawPointerEvent): void {
        const target = this.target;
        if (target.kind === 'missing') return;
        if (target.kind === 'extension' && target.endpoint === null) {
            const endpoint = this.hitEndpoint(e, target.original.coordinates);
            if (endpoint) {
                this.chooseEndpoint(endpoint);
                this.draw._render();
            }
            return;
        }

        const { coordinates, snap } = resolveDrawingInput(this.draw, e, target.kind === 'extension' ? target.feature.id : undefined);
        const previous = this.state.vertices[this.state.vertices.length - 1];
        if (target.kind === 'extension' && previous &&
            previous[0] === coordinates[0] && previous[1] === coordinates[1]) return;
        this.state.vertices.push(coordinates);
        this.state.currentMousePos = null;
        showDrawingPreview(this.draw, coordinates, snap);
        this._updatePreview();
        this.draw._render();
    }

    private hitEndpoint(event: DrawPointerEvent, coordinates: Position[]): Endpoint | null {
        const touch = event.pointerType === 'touch';
        const hits = queryDrawFeatures(this.draw, event.point, touch ? this.draw.options.touchHitBuffer : 0);
        let nearest: Endpoint | null = null;
        let nearestDistance = Infinity;
        for (const { properties } of hits) {
            const endpoint = properties?.endpoint;
            if (properties?.meta !== 'line-endpoint' || (endpoint !== 'start' && endpoint !== 'end')) continue;
            if (!touch) return endpoint;

            const [lng, lat] = coordinates[endpoint === 'start' ? 0 : coordinates.length - 1];
            const projected = this.map.project([lng, lat]);
            const distance = Math.hypot(event.point.x - projected.x, event.point.y - projected.y);
            if (distance < nearestDistance) {
                nearest = endpoint;
                nearestDistance = distance;
            }
        }
        return nearest;
    }

    onMouseMove(e: DrawPointerEvent): void {
        const target = this.target;
        if (target.kind === 'missing' || (target.kind === 'extension' && target.endpoint === null)) return;
        const { coordinates, snap } = resolveDrawingInput(this.draw, e, target.kind === 'extension' ? target.feature.id : undefined);
        this.state.currentMousePos = coordinates;
        showDrawingPreview(this.draw, coordinates, snap, { replayPreview: () => this.onMouseMove(e) });
        if (this.state.vertices.length === 0) return;
        this._updatePreview(true);
        this.draw._render();
    }

    onContextMenu(e: DrawPointerEvent): void {
        e.preventDefault();
        if (this.canFinish()) this.finish();
        else this.cancel();
    }

    onKeyDown(e: KeyboardEvent): void {
        if ((e.key === 'Delete' || e.key === 'Backspace') &&
            this.state.vertices.length > (this.target.kind === 'extension' ? 1 : 0)) {
            e.preventDefault();
            this.state.vertices.pop();
            this._updatePreview(this.state.currentMousePos ? true : false);
            this.draw._render();
        }
    }

    toDisplayFeatures(): DrawFeature[] {
        const target = this.target;
        if (target.kind === 'extension' && target.endpoint === null) {
            const coordinates = target.original.coordinates;
            return [
                { type: 'Feature', geometry: { type: 'Point', coordinates: coordinates[0] }, properties: { meta: 'line-endpoint', endpoint: 'start' } },
                { type: 'Feature', geometry: { type: 'Point', coordinates: coordinates[coordinates.length - 1] }, properties: { meta: 'line-endpoint', endpoint: 'end' } }
            ];
        }
        const features: DrawFeature[] = [];

        if (this.state.line) {
            features.push({
                ...this.state.line,
                properties: {
                    ...this.state.line.properties,
                    active: 'true'
                }
            });
        }

        return features;
    }

    private chooseEndpoint(endpoint: Endpoint): void {
        if (this.target.kind !== 'extension') return;
        this.target.endpoint = endpoint;
        const coordinates = this.target.original.coordinates;
        this.state.vertices = [coordinates[endpoint === 'start' ? 0 : coordinates.length - 1]];
        this._updatePreview();
    }

    private _updatePreview(includeMouse = false): void {
        const vertices = this.state.vertices;

        if (vertices.length === 0) {
            this.state.line = null;
            return;
        }

        const coords = [...vertices];

        if (includeMouse && this.state.currentMousePos && vertices.length >= 1) {
            coords.push(this.state.currentMousePos);
        }

        if (coords.length >= 2) {
            this.state.line = {
                type: 'Feature',
                id: 'preview-line',
                geometry: {
                    type: 'LineString',
                    coordinates: coords
                },
                properties: {}
            };
        } else if (coords.length === 1) {
            this.state.line = {
                type: 'Feature',
                id: 'preview-line',
                geometry: {
                    type: 'Point',
                    coordinates: coords[0]
                },
                properties: {}
            };
        }
    }

    canFinish(): boolean {
        // An extension starts with the chosen endpoint as its first vertex.
        return this.state.vertices.length >= 2;
    }

    canCancel(): boolean {
        return true;
    }

    finish(): boolean {
        if (!this.canFinish()) return false;
        const target = this.target;
        if (target.kind === 'extension') {
            const { feature, original, endpoint } = target;
            if (this.draw.store.get(feature.id) !== feature || feature.geometry !== original) {
                this.draw.events.fire('draw.error', { code: 'line_target_missing' });
                this.cancel();
                return false;
            }
            if (endpoint === null) return false;
            const geometry = extendLine(original, endpoint, this.state.vertices.slice(1));
            this.draw.store.update(feature.id, { geometry });
            this.draw.events.fire('draw.update', { features: [this.draw.get(feature.id)], action: 'change_coordinates' });
            this.draw.changeMode('direct_select', { featureId: feature.id });
            return true;
        }

        this.state.line = null;
        commitLine(this.draw, this.state.vertices);
        return true;
    }

    cancel(): boolean {
        this.state.vertices = [];
        this.state.line = null;
        this.state.currentMousePos = null;

        this.draw._render();
        this.draw.changeMode('simple_select');
        return true;
    }
}
