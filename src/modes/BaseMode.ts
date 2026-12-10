/**
 * Base mode class for GPISDraw
 * All modes should extend this class
 */
import { MeasurementOptions } from '../core/MeasurementOptions.js';
import type { DrawEngine, DrawFeature, DrawPointerEvent } from '../core/types.js';

export type ModeState = object;

export class BaseMode<State extends ModeState = ModeState> {
    protected draw: DrawEngine;
    protected map: DrawEngine['map'];
    protected measurements: MeasurementOptions;
    state: State;

    constructor(draw: DrawEngine) {
        this.draw = draw;
        this.map = draw.map;
        this.measurements = draw.measurements || new MeasurementOptions();
        this.state = {} as State;
    }

    /**
     * Called when the mode is activated
     * @param {Object} opts - Mode options
     * @returns {Object} - Initial state
     */
    onSetup(_opts: Record<string, unknown> = {}): State {
        return {} as State;
    }

    /**
     * Called when the mode is deactivated
     */
    onStop(): void {
        // Cleanup
    }

    onMeasurementOptionsChange(_settings?: unknown): void {}

    onGuideOptionsChange(_options?: unknown): void {}

    cancelInteraction(): void {}

    getFeaturePreview(): DrawFeature | null {
        return null;
    }

    /**
     * Called on map click
     * @param {Object} e - Map event
     */
    onClick(_event: DrawPointerEvent): void {
        // Override in subclass
    }

    /**
     * Called on mouse move
     * @param {Object} e - Map event
     */
    onMouseMove(_event: DrawPointerEvent): void {
        // Override in subclass
    }

    /**
     * Called on mouse down
     * @param {Object} e - Map event
     */
    onMouseDown(_event: DrawPointerEvent): void {
        // Override in subclass
    }

    /**
     * Called on mouse up
     * @param {Object} e - Map event
     */
    onMouseUp(_event: DrawPointerEvent): void {
        // Override in subclass
    }

    /**
     * Called on key down
     * @param {KeyboardEvent} e - Keyboard event
     */
    onKeyDown(_event: KeyboardEvent): void {
        // Override in subclass
    }

    /**
     * Called on key up
     * @param {KeyboardEvent} e - Keyboard event
     */
    onKeyUp(_event: KeyboardEvent): void {
        // Override in subclass
    }

    /**
     * Called on context menu (right-click)
     * @param {Object} e - Map event
     */
    onContextMenu(_event: DrawPointerEvent): void {
        // Override in subclass
    }

    /**
     * Called on double-click
     * @param {Object} e - Map event
     */
    onDblClick(_event: DrawPointerEvent): void {
        // Override in subclass
    }

    /**
     * Called on drag
     * @param {Object} e - Map event
     */
    onDrag(_event: DrawPointerEvent): void {
        // Override in subclass
    }

    /**
     * Get features to render for this mode
     * @returns {Array<Object>} - Array of GeoJSON features
     */
    toDisplayFeatures(): DrawFeature[] {
        // Override in subclass if mode needs to render temporary features
        return [];
    }

    /**
     * Get the mode's state
     * @returns {Object}
     */
    getState(): State {
        return this.state;
    }

    /**
     * Update the mode's state
     * @param {Object} updates - State updates
     */
    setState(updates: Partial<State>): void {
        this.state = { ...this.state, ...updates };
    }
}
