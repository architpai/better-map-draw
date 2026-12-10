import type { FeatureId } from '../core/FeatureStore.js';
import type { DrawEngine, DrawPointerEvent, ScreenPoint } from '../core/types.js';
import { boxFeatureHits } from './featureHits.js';

export class SelectionBox {
    private drag: { start: ScreenPoint; element: HTMLDivElement | null } | null = null;

    constructor(private readonly draw: DrawEngine) {}

    get active(): boolean {
        return this.drag !== null;
    }

    start(event: DrawPointerEvent): boolean {
        const mouse = event.originalEvent;
        if (!mouse?.shiftKey || mouse.button !== 0 || mouse.metaKey || mouse.ctrlKey || mouse.altKey) return false;
        this.cancel();
        this.drag = { start: { ...event.point }, element: null };
        event.preventDefault();
        return true;
    }

    move(point: ScreenPoint): void {
        const drag = this.drag;
        if (!drag) return;
        const dx = point.x - drag.start.x;
        const dy = point.y - drag.start.y;
        if (!drag.element && Math.hypot(dx, dy) < 3) return;
        if (!drag.element) {
            const container = this.draw.map.getCanvasContainer();
            drag.element = container.ownerDocument.createElement('div');
            drag.element.className = 'maplibregl-boxzoom';
            drag.element.style.pointerEvents = 'none';
            drag.element.setAttribute('aria-hidden', 'true');
            container.append(drag.element);
        }
        const style = drag.element.style;
        style.transform = `translate(${Math.min(drag.start.x, point.x)}px, ${Math.min(drag.start.y, point.y)}px)`;
        style.width = `${Math.abs(dx)}px`;
        style.height = `${Math.abs(dy)}px`;
    }

    finish(event: DrawPointerEvent): FeatureId[] | null {
        const drag = this.drag;
        if (!drag || (event.originalEvent && event.originalEvent.button !== 0)) return null;
        this.move(event.point);
        this.cancel();
        return drag.element ? [...new Set(boxFeatureHits(this.draw, drag.start, event.point).map(feature => feature.id))] : null;
    }

    cancel(): void {
        this.drag?.element?.remove();
        this.drag = null;
    }
}
