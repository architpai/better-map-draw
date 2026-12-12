import type { DrawPointerEvent, ScreenPoint } from '../core/types.js';
import { BaseMode, isUnmodifiedPrimaryInput } from './BaseMode.js';

const SAMPLE_DISTANCE = 3;

interface Preview {
    context: CanvasRenderingContext2D;
    view: Window;
    frame: number | null;
}

interface Stroke {
    pointerType: DrawPointerEvent['pointerType'];
    points: [ScreenPoint, ...ScreenPoint[]];
    preview: Preview | null;
}

function distance(a: ScreenPoint, b: ScreenPoint): number {
    return Math.hypot(a.x - b.x, a.y - b.y);
}

export abstract class StrokeMode extends BaseMode {
    protected readonly closePreview: boolean = false;
    private stroke: Stroke | null = null;

    onSetup(): object {
        this.map.on('move', this.cancelOnViewChange);
        this.map.on('resize', this.cancelOnViewChange);
        return {};
    }

    onStop(): void {
        this.map.off('move', this.cancelOnViewChange);
        this.map.off('resize', this.cancelOnViewChange);
        this.cancelInteraction();
    }

    onMouseDown(event: DrawPointerEvent): boolean {
        return this.start(event) !== null;
    }

    onTouchStart(event: DrawPointerEvent): ((input?: DrawPointerEvent) => boolean) | null {
        const stroke = this.start(event);
        return stroke ? input => this.stroke === stroke && (!input || this.contains(input.point)) : null;
    }

    onMouseMove({ point, pointerType }: DrawPointerEvent): void {
        const stroke = this.stroke;
        if (!stroke || stroke.pointerType !== pointerType) return;
        if (!this.contains(point)) {
            this.draw._cancelInteraction();
            return;
        }
        const { points } = stroke;
        if (distance(points[points.length - 1], point) < SAMPLE_DISTANCE) return;
        points.push({ ...point });
        this.paint(stroke);
    }

    onMouseUp({ point, pointerType, originalEvent }: DrawPointerEvent): void {
        const stroke = this.stroke;
        if (!stroke || stroke.pointerType !== pointerType || (originalEvent && originalEvent.button !== 0)) return;
        this.cancelInteraction();
        if (!this.contains(point)) return;

        const { points } = stroke;
        const offset = distance(points[points.length - 1], point);
        if (points.length === 1 && offset < SAMPLE_DISTANCE) return;
        if (offset > 0) points.push({ ...point });
        this.onStroke(points);
    }

    canCancel(): boolean {
        return true;
    }

    cancel(): boolean {
        if (this.stroke) this.cancelInteraction();
        else this.draw.changeMode('simple_select');
        return true;
    }

    cancelInteraction(): void {
        const preview = this.stroke?.preview;
        this.stroke = null;
        if (!preview) return;
        if (preview.frame !== null) preview.view.cancelAnimationFrame(preview.frame);
        preview.context.canvas.remove();
    }

    protected abstract onStroke(points: readonly ScreenPoint[]): void;

    private readonly cancelOnViewChange = (): void => {
        if (this.stroke) this.draw._cancelInteraction();
    };

    private start(event: DrawPointerEvent): Stroke | null {
        if (this.stroke || !isUnmodifiedPrimaryInput(event) || !this.contains(event.point)) return null;
        const stroke: Stroke = { pointerType: event.pointerType, points: [{ ...event.point }], preview: null };
        this.stroke = stroke;
        event.preventDefault();
        return stroke;
    }

    private contains({ x, y }: ScreenPoint): boolean {
        const canvas = this.map.getCanvas();
        return x >= 0 && x < canvas.clientWidth && y >= 0 && y < canvas.clientHeight;
    }

    private paint(stroke: Stroke): void {
        const preview = stroke.preview ??= this.createPreview();
        if (!preview || preview.frame !== null) return;
        const { context, view } = preview;
        preview.frame = view.requestAnimationFrame(() => {
            preview.frame = null;
            const { points } = stroke;
            context.clearRect(0, 0, context.canvas.width, context.canvas.height);
            context.beginPath();
            context.moveTo(points[0].x, points[0].y);
            for (let index = 1; index < points.length; index++) {
                const { x, y } = points[index];
                context.lineTo(x, y);
            }
            if (this.closePreview) context.closePath();
            context.stroke();
        });
    }

    private createPreview(): Preview | null {
        const { clientWidth: width, clientHeight: height } = this.map.getCanvas();
        const container = this.map.getCanvasContainer();
        const document = container.ownerDocument;
        const view = document.defaultView;
        if (!view) return null;

        const canvas = document.createElement('canvas');
        canvas.className = 'gpis-draw-stroke-preview';
        canvas.setAttribute('aria-hidden', 'true');
        Object.assign(canvas.style, {
            position: 'absolute', top: '0', left: '0', width: `${width}px`, height: `${height}px`,
            pointerEvents: 'none', zIndex: '1'
        });
        canvas.width = Math.round(width * view.devicePixelRatio);
        canvas.height = Math.round(height * view.devicePixelRatio);
        const context = canvas.getContext('2d');
        if (!context) return null;

        context.scale(canvas.width / width, canvas.height / height);
        context.lineWidth = 2;
        context.strokeStyle = '#007bff';
        context.lineCap = 'round';
        context.lineJoin = 'round';
        container.append(canvas);
        return { context, view, frame: null };
    }
}
