import type { Position } from 'geojson';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { DrawPointerEvent, ScreenPoint } from './types.js';

export class KeyboardInput {
    private readonly target: HTMLElement;
    private readonly status: HTMLElement;
    private readonly claimedKeys = new Set<string>();

    constructor(container: HTMLElement, private readonly canvas: HTMLCanvasElement) {
        const target = container.ownerDocument.createElement('div');
        target.className = 'gpis-draw-keyboard-target';
        target.hidden = true;
        target.setAttribute('aria-hidden', 'true');
        Object.assign(target.style, {
            position: 'absolute', top: '50%', left: '50%', zIndex: '1',
            transform: 'translate(-50%, -50%)', pointerEvents: 'none',
            width: '18px', height: '18px', boxSizing: 'border-box',
            border: '2px solid white', borderRadius: '50%',
            boxShadow: '0 0 0 1px #222, inset 0 0 0 1px #222'
        });

        const status = container.ownerDocument.createElement('div');
        status.setAttribute('role', 'status');
        Object.assign(status.style, {
            position: 'absolute', width: '1px', height: '1px',
            overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap'
        });
        container.append(target, status);
        this.target = target;
        this.status = status;
    }

    syncTarget(available: boolean): void {
        this.target.hidden = !available || !this.canvas.matches(':focus');
    }

    get center(): ScreenPoint {
        return { x: this.canvas.clientWidth / 2, y: this.canvas.clientHeight / 2 };
    }

    announce(message: string): void {
        if (this.status.textContent !== message) this.status.textContent = message;
    }

    claim(event: KeyboardEvent): void {
        this.claimedKeys.add(event.code || event.key);
        event.preventDefault();
        event.stopPropagation();
    }

    isClaimed(event: KeyboardEvent): boolean {
        return this.claimedKeys.has(event.code || event.key);
    }

    release(event: KeyboardEvent): boolean {
        return this.claimedKeys.delete(event.code || event.key);
    }

    blur(): void {
        this.claimedKeys.clear();
        this.target.hidden = true;
    }

    remove(): void {
        this.target.remove();
        this.status.remove();
    }
}

export const arrowOffsets: ReadonlyMap<string, ScreenPoint> = new Map([
    ['ArrowLeft', { x: -1, y: 0 }],
    ['ArrowRight', { x: 1, y: 0 }],
    ['ArrowUp', { x: 0, y: -1 }],
    ['ArrowDown', { x: 0, y: 1 }]
]);

export function nudgePosition(map: MapLibreMap, [lng, lat]: Position, offset: ScreenPoint):
    Pick<DrawPointerEvent, 'point' | 'lngLat'> | null {
    if (!Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lat) > 90) return null;
    const projected = map.project([lng, lat]);
    const point = { x: projected.x + offset.x, y: projected.y + offset.y };
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
    const target = map.unproject([point.x, point.y]);
    if (!Number.isFinite(target.lng) || !Number.isFinite(target.lat)) return null;
    const worldOffset = 360 * Math.round((lng - target.lng) / 360);
    return { point, lngLat: { lng: target.lng + worldOffset, lat: target.lat } };
}
