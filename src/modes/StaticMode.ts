/**
 * StaticMode - View-only mode, no interaction
 */

import { BaseMode } from './BaseMode.js';
import type { DrawFeature, DrawPointerEvent } from '../core/types.js';

export class StaticMode extends BaseMode {
    onSetup(_opts: Record<string, unknown> = {}): Record<string, unknown> {
        return {};
    }

    // All interactions are no-ops in static mode
    onClick(_event: DrawPointerEvent): void { }
    onMouseMove(_event: DrawPointerEvent): void { }
    onMouseDown(_event: DrawPointerEvent): void { }
    onMouseUp(_event: DrawPointerEvent): void { }
    onKeyDown(_event: KeyboardEvent): void { }
    onContextMenu(_event: DrawPointerEvent): void { }
    onDblClick(_event: DrawPointerEvent): void { }

    toDisplayFeatures(): DrawFeature[] {
        return [];
    }
}
