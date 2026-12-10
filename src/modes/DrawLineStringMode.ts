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
import type { Feature, LineString, Point, Position } from 'geojson';
import type { DrawFeature, DrawPointerEvent } from '../core/types.js';

type LinePreview = Feature<LineString | Point, Record<string, unknown>>;

interface DrawLineStringState {
    line: LinePreview | null;
    vertices: Position[];
    currentMousePos: Position | null;
}

export class DrawLineStringMode extends BaseMode<DrawLineStringState> {
    onSetup(): DrawLineStringState {
        this.state = {
            line: null,
            vertices: [],
            currentMousePos: null
        };

        return this.state;
    }

    onStop(): void {
        showDrawingSnap(this.draw, null);
    }

    onClick(e: DrawPointerEvent): void {
        const { coordinates, snap } = resolveDrawingInput(this.draw, e);
        this.state.vertices.push(coordinates);
        this.state.currentMousePos = null;
        showDrawingSnap(this.draw, snap);
        this._updatePreview();
        this.draw._render();
    }

    onMouseMove(e: DrawPointerEvent): void {
        const { coordinates, snap } = resolveDrawingInput(this.draw, e);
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
        } else if ((e.key === 'Delete' || e.key === 'Backspace') && this.state.vertices.length > 0) {
            e.preventDefault();
            this.state.vertices.pop();
            this._updatePreview(this.state.currentMousePos ? true : false);
            this.draw._render();
        }
    }

    toDisplayFeatures(): DrawFeature[] {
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
