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
import { resolveDrawingInput, showDrawingSnap } from './drawingSnap.js';
import { queryDrawFeatures } from './featureHits.js';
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
            const hit = queryDrawFeatures(this.draw, e.point).find(feature => feature.properties?.meta === 'line-endpoint');
            const endpoint = hit?.properties.endpoint;
            if (endpoint === 'start' || endpoint === 'end') {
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
        showDrawingSnap(this.draw, snap);
        this._updatePreview();
        this.draw._render();
    }

    onMouseMove(e: DrawPointerEvent): void {
        const target = this.target;
        if (target.kind === 'missing' || (target.kind === 'extension' && target.endpoint === null)) return;
        const { coordinates, snap } = resolveDrawingInput(this.draw, e, target.kind === 'extension' ? target.feature.id : undefined);
        this.state.currentMousePos = coordinates;
        showDrawingSnap(this.draw, snap);
        if (this.state.vertices.length === 0) return;
        this._updatePreview(true);
        this.draw._render();
    }

    onContextMenu(e: DrawPointerEvent): void {
        e.preventDefault();
        if (this.state.vertices.length >= 2) {
            this._finishLine();
        } else {
            this._cancelDrawing();
        }
    }

    onKeyDown(e: KeyboardEvent): void {
        if (e.key === 'Escape') {
            e.preventDefault();
            this._cancelDrawing();
        } else if (e.key === 'Enter' && this.state.vertices.length >= 2) {
            e.preventDefault();
            this._finishLine();
        } else if ((e.key === 'Delete' || e.key === 'Backspace') &&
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

    private _finishLine(): void {
        if (this.state.vertices.length < 2) return;
        const target = this.target;
        if (target.kind === 'extension') {
            const { feature, original } = target;
            if (this.draw.store.get(feature.id) !== feature || feature.geometry !== original) {
                this.draw.events.fire('draw.error', { code: 'line_target_missing' });
                this._cancelDrawing();
                return;
            }
            const added = this.state.vertices.slice(1);
            const coordinates = target.endpoint === 'start'
                ? [...added.reverse(), ...original.coordinates]
                : [...original.coordinates, ...added];
            this.draw.store.update(feature.id, { geometry: { type: 'LineString', coordinates } });
            this.draw.events.fire('draw.update', { features: [this.draw.get(feature.id)], action: 'change_coordinates' });
            this.draw.changeMode('direct_select', { featureId: feature.id });
            return;
        }

        const feature: Feature<LineString, Record<string, unknown>> = {
            type: 'Feature',
            geometry: {
                type: 'LineString',
                coordinates: this.state.vertices
            },
            properties: {}
        };

        this.state.line = null;

        const ids = this.draw.add(feature);
        this.draw.events.fire('draw.create', {
            features: [{ ...feature, id: ids[0] }]
        });

        // In single-feature mode go straight to direct_select for immediate editing,
        // matching DrawPolygonMode.
        if (this.draw.options.singleFeatureMode) {
            this.draw.changeMode('direct_select', { featureId: ids[0] });
        } else {
            this.draw.changeMode('simple_select', { featureIds: ids });
        }
    }

    private _cancelDrawing(): void {
        this.state.vertices = [];
        this.state.line = null;
        this.state.currentMousePos = null;

        this.draw._render();
        this.draw.changeMode('simple_select');
    }
}
