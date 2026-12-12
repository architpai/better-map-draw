import logger from '../core/logger.js';
import type { DrawEngine, DrawPointerEvent } from '../core/types.js';
import type { CustomModeCallbacks, CustomModeContext, MeasurementSettingsData } from '../public-types.js';
import { BaseMode } from './BaseMode.js';

export class CustomMode extends BaseMode {
    private callbacks: object = {};
    private readonly cleanups: (() => void)[] = [];
    private stopped = false;

    constructor(draw: DrawEngine, private readonly create: (context: CustomModeContext<unknown>) => unknown) {
        super(draw);
    }

    onSetup(options: unknown): object {
        const callbacks = this.create({
            map: this.map,
            options,
            measurements: this.measurements.getSettings(),
            onCleanup: cleanup => {
                if (this.stopped) this.runCleanup(cleanup);
                else this.cleanups.push(cleanup);
            }
        });
        if (typeof callbacks !== 'object' || callbacks === null) {
            throw new TypeError('A custom mode factory must return a callback object');
        }
        if (!this.stopped) this.callbacks = callbacks;
        return {};
    }

    onStop(): void {
        this.stopped = true;
        this.callbacks = {};
        for (const cleanup of this.cleanups.splice(0).reverse()) this.runCleanup(cleanup);
    }

    private runCleanup(cleanup: () => void): void {
        try {
            cleanup();
        } catch (error) {
            logger.error('Could not clean up a GPISDraw custom mode', error);
        }
    }

    private dispatch<Name extends keyof CustomModeCallbacks>(
        name: Name,
        ...args: Parameters<NonNullable<CustomModeCallbacks[Name]>>
    ): unknown {
        const callback: unknown = Reflect.get(this.callbacks, name);
        if (typeof callback === 'function') return Reflect.apply(callback, this.callbacks, args);
    }

    onClick(event: DrawPointerEvent): void {
        this.dispatch('onClick', event);
    }

    onMouseDown(event: DrawPointerEvent): boolean {
        return this.dispatch('onMouseDown', event) === true;
    }

    onMouseMove(event: DrawPointerEvent): void {
        this.dispatch('onMouseMove', event);
    }

    onMouseUp(event: DrawPointerEvent): void {
        this.dispatch('onMouseUp', event);
    }

    onContextMenu(event: DrawPointerEvent): void {
        this.dispatch('onContextMenu', event);
    }

    onDblClick(event: DrawPointerEvent): void {
        this.dispatch('onDblClick', event);
    }

    onKeyDown(event: KeyboardEvent): void {
        this.dispatch('onKeyDown', event);
    }

    onKeyUp(event: KeyboardEvent): void {
        this.dispatch('onKeyUp', event);
    }

    cancelInteraction(): void {
        this.dispatch('onCancelInteraction');
    }

    onMeasurementOptionsChange(settings: MeasurementSettingsData): void {
        this.dispatch('onMeasurementOptionsChange', settings);
    }
}
