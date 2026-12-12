import type { DrawPointerEvent, ScreenPoint } from '../core/types.js';
import { BaseMode, isUnmodifiedPrimaryInput } from './BaseMode.js';
import type { PendingPlacement } from './BaseMode.js';
import { boxFeatureHits } from './featureHits.js';

interface BoxDrag {
    start: ScreenPoint;
    element: HTMLDivElement | null;
}

function hasDragged(drag: BoxDrag, point: ScreenPoint): boolean {
    return drag.element !== null || Math.hypot(point.x - drag.start.x, point.y - drag.start.y) >= 3;
}

export class BoxSelectMode extends BaseMode {
    private drag: BoxDrag | null = null;
    private firstCorner: DrawPointerEvent['lngLat'] | null = null;

    getPendingPlacement(): PendingPlacement | null {
        return this.firstCorner ? { anchor: this.firstCorner, step: 'box_second_corner' } : null;
    }

    onClick(event: DrawPointerEvent): void {
        if (!isUnmodifiedPrimaryInput(event)) return;
        if (this.firstCorner) {
            this.selectBox(this.map.project(this.firstCorner), event.point);
        } else {
            this.firstCorner = { ...event.lngLat };
            this.draw._render();
        }
    }

    onMouseDown(event: DrawPointerEvent): void {
        if (this.firstCorner || this.drag || !isUnmodifiedPrimaryInput(event)) return;
        this.drag = { start: { ...event.point }, element: null };
        event.preventDefault();
    }

    onMouseMove({ point }: DrawPointerEvent): void {
        const drag = this.drag;
        if (!drag || !hasDragged(drag, point)) return;
        if (!drag.element) {
            const container = this.map.getCanvasContainer();
            drag.element = container.ownerDocument.createElement('div');
            drag.element.className = 'maplibregl-boxzoom gpis-draw-selection-box';
            drag.element.style.pointerEvents = 'none';
            drag.element.setAttribute('aria-hidden', 'true');
            container.append(drag.element);
        }
        const style = drag.element.style;
        style.transform = `translate(${Math.min(drag.start.x, point.x)}px, ${Math.min(drag.start.y, point.y)}px)`;
        style.width = `${Math.abs(point.x - drag.start.x)}px`;
        style.height = `${Math.abs(point.y - drag.start.y)}px`;
    }

    onMouseUp(event: DrawPointerEvent): void {
        const drag = this.drag;
        if (!drag || (event.originalEvent && event.originalEvent.button !== 0)) return;
        this.cancelInteraction();
        if (!hasDragged(drag, event.point)) return;
        this.selectBox(drag.start, event.point);
    }

    private selectBox(start: ScreenPoint, end: ScreenPoint): void {
        const ids = [...new Set(boxFeatureHits(this.draw, start, end).map(({ id }) => id))];
        this.draw.changeMode('simple_select', { suppressClick: true }).select(ids);
    }

    canCancel(): boolean {
        return true;
    }

    cancel(): boolean {
        this.draw.changeMode('simple_select', { suppressClick: this.drag !== null });
        return true;
    }

    onStop(): void {
        this.cancelInteraction();
        this.firstCorner = null;
    }

    cancelInteraction(): void {
        this.drag?.element?.remove();
        this.drag = null;
    }
}
