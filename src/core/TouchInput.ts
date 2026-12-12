import type { Map, MapTouchEvent } from 'maplibre-gl';
import type { DrawPointerEvent, ScreenPoint } from './types.js';

const TAP_DURATION = 400;
const TAP_MOVEMENT = 3;
const COMPATIBILITY_DELAY = 700;
const COMPATIBILITY_MOVEMENT = 5;
const TAP_DRAG_INTERVAL = 500;
const TAP_DRAG_DISTANCE = 30;

interface TouchDrag {
    isValid(event?: DrawPointerEvent): boolean;
    move(event: DrawPointerEvent): void;
    finish(event: DrawPointerEvent): void;
    cancel(): void;
}

type Gesture = { kind: 'tap' } | { kind: 'drag'; edit: TouchDrag; moved: boolean } | { kind: 'ignored' };

interface Contact {
    id: number;
    start: ScreenPoint;
    clientStart: ScreenPoint;
    time: number;
    gesture: Gesture;
}

function clientPoint({ clientX, clientY }: Pick<MouseEvent, 'clientX' | 'clientY'>): ScreenPoint {
    return { x: clientX, y: clientY };
}

function distance(a: ScreenPoint, b: ScreenPoint): number {
    return Math.hypot(a.x - b.x, a.y - b.y);
}

function touchPointer(event: MapTouchEvent, index: number): DrawPointerEvent {
    return {
        pointerType: 'touch',
        point: event.points[index],
        lngLat: event.lngLats[index],
        preventDefault: () => {
            if (event.type === 'touchstart') event.preventDefault();
            else event.originalEvent.preventDefault();
        }
    };
}

function touchOrigin(event: MouseEvent): boolean | undefined {
    if ('pointerType' in event && event.pointerType === 'touch') return true;
    if ('sourceCapabilities' in event) {
        const capabilities = event.sourceCapabilities;
        if (typeof capabilities === 'object' && capabilities && 'firesTouchEvents' in capabilities &&
            typeof capabilities.firesTouchEvents === 'boolean') return capabilities.firesTouchEvents;
    }
    if ('pointerType' in event && (event.pointerType === 'mouse' || event.pointerType === 'pen')) return false;
}

export class TouchInput {
    private contact: Contact | null = null;
    private release: { start: ScreenPoint; end: ScreenPoint; time: number; placement: boolean } | null = null;
    private mouseSinceTouch = false;
    private zoomSuspended = false;

    constructor(
        private readonly map: Map,
        private readonly document: Document,
        private readonly onFocusLost: () => void
    ) {}

    attach(): void {
        this.document.addEventListener('pointerdown', this.onPointer, true);
        this.document.addEventListener('pointermove', this.onPointer, true);
        this.document.addEventListener('touchstart', this.onTouchStartCapture, { capture: true, passive: true });
        this.document.addEventListener('visibilitychange', this.onVisibilityChange);
        this.document.defaultView?.addEventListener('blur', this.onFocusLost);
        this.document.defaultView?.addEventListener('pagehide', this.onFocusLost);
    }

    detach(): void {
        this.cancelInteraction();
        this.contact = null;
        this.release = null;
        this.document.removeEventListener('pointerdown', this.onPointer, true);
        this.document.removeEventListener('pointermove', this.onPointer, true);
        this.document.removeEventListener('touchstart', this.onTouchStartCapture, true);
        this.document.removeEventListener('visibilitychange', this.onVisibilityChange);
        this.document.defaultView?.removeEventListener('blur', this.onFocusLost);
        this.document.defaultView?.removeEventListener('pagehide', this.onFocusLost);
    }

    start(event: MapTouchEvent, placing: boolean, claim: (event: DrawPointerEvent) => TouchDrag | null): void {
        this.cancelInteraction();
        const original = event.originalEvent;
        if (original.touches.length !== 1 || original.changedTouches.length !== 1) return;
        const touch = original.changedTouches[0];
        const contact: Contact = {
            id: touch.identifier,
            start: event.points[0],
            clientStart: clientPoint(touch),
            time: original.timeStamp,
            gesture: { kind: 'tap' }
        };
        this.contact = contact;
        this.release = null;
        this.mouseSinceTouch = false;

        // Skipping touchstart in TapZoom leaves MapLibre's pan and pinch handlers active.
        if (placing && this.map.doubleClickZoom.isEnabled()) {
            this.map.doubleClickZoom.disable();
            this.zoomSuspended = true;
        }

        const edit = claim(touchPointer(event, 0));
        if (edit) {
            if (this.contact === contact && contact.gesture.kind === 'tap') {
                contact.gesture = { kind: 'drag', edit, moved: false };
                this.validateDrag();
            } else edit.cancel();
        }
    }

    move(event: MapTouchEvent): void {
        const contact = this.contact;
        if (!contact || contact.gesture.kind === 'ignored') return;
        const { touches } = event.originalEvent;
        if (touches.length !== 1 || touches[0].identifier !== contact.id) {
            this.cancelInteraction();
            return;
        }

        const moved = distance(contact.start, event.points[0]) >= TAP_MOVEMENT;
        const gesture = contact.gesture;
        if (gesture.kind === 'tap') {
            if (moved) this.cancelInteraction();
        } else {
            const input = touchPointer(event, 0);
            if (!this.validateDrag(input)) return;
            input.preventDefault();
            gesture.moved ||= moved;
            if (gesture.moved) gesture.edit.move(input);
        }
    }

    end(event: MapTouchEvent): DrawPointerEvent | null {
        const contact = this.contact;
        if (!contact) return null;
        const original = event.originalEvent;
        const index = Array.from(original.changedTouches).findIndex(touch => touch.identifier === contact.id);
        if (index < 0) {
            this.cancelInteraction();
            if (original.touches.length === 0) this.contact = null;
            return null;
        }

        const touch = original.changedTouches[index];
        this.contact = null;
        this.release = { start: contact.clientStart, end: clientPoint(touch), time: original.timeStamp, placement: false };
        this.restoreZoom();

        const gesture = contact.gesture;
        if (gesture.kind === 'ignored') return null;
        if (event.type === 'touchcancel' || original.touches.length !== 0 || original.changedTouches.length !== 1) {
            if (gesture.kind === 'drag') gesture.edit.cancel();
            return null;
        }

        // MapLibre's touchend points and coordinates are indexed by changedTouches.
        const input = touchPointer(event, index);
        const moved = distance(contact.start, input.point) >= TAP_MOVEMENT;
        if (gesture.kind === 'drag') {
            if (!gesture.edit.isValid(input)) {
                gesture.edit.cancel();
                return null;
            }
            if (gesture.moved || moved) {
                gesture.edit.finish(input);
                return null;
            }
            gesture.edit.cancel();
        }

        return !moved && original.timeStamp - contact.time < TAP_DURATION ? input : null;
    }

    markPlacementTap(): void {
        if (this.release) this.release.placement = true;
    }

    validateDrag(event?: DrawPointerEvent): boolean {
        const gesture = this.contact?.gesture;
        if (gesture?.kind !== 'drag') return false;
        if (gesture.edit.isValid(event)) return true;
        this.cancelInteraction();
        return false;
    }

    cancelInteraction = (): boolean => {
        const contact = this.contact;
        const gesture = contact?.gesture;
        if (contact) contact.gesture = { kind: 'ignored' };
        this.restoreZoom();
        if (gesture?.kind !== 'drag') return false;
        gesture.edit.cancel();
        return true;
    };

    isTouchMouseEvent(event?: MouseEvent): boolean {
        if (!event) return false;
        const origin = touchOrigin(event);
        if (origin !== undefined) return origin;

        const point = clientPoint(event);
        // MapLibre 6's long press forwards an undispatched MouseEvent at the contact's start.
        if (event.type === 'contextmenu' && this.contact &&
            (!this.mouseSinceTouch || event.target === null) &&
            distance(this.contact.clientStart, point) <= COMPATIBILITY_MOVEMENT) return true;

        const release = this.release;
        if (!release || this.mouseSinceTouch) return false;
        const elapsed = event.timeStamp - release.time;
        return elapsed >= 0 && elapsed <= COMPATIBILITY_DELAY && (
            distance(release.start, point) <= COMPATIBILITY_MOVEMENT ||
            distance(release.end, point) <= COMPATIBILITY_MOVEMENT
        );
    }

    private onPointer = (event: PointerEvent): void => {
        if (event.pointerType === 'mouse' || event.pointerType === 'pen') this.mouseSinceTouch = true;
    };

    private onTouchStartCapture = (event: TouchEvent): void => {
        const release = this.release;
        if (release?.placement && event.composedPath().includes(this.map.getCanvasContainer())) {
            release.placement = false;
            const elapsed = event.timeStamp - release.time;
            const first = event.touches[0];
            // A nearby touch could continue MapLibre's tap-drag zoom gesture. Reset it before the gesture starts.
            if (first && elapsed >= 0 && elapsed < TAP_DRAG_INTERVAL && distance(release.end, clientPoint(first)) < TAP_DRAG_DISTANCE) {
                this.map.stop();
            }
        }
        // Capture a second contact before MapLibre's touchstart handlers see it.
        if (event.touches.length > 1) this.cancelInteraction();
    };

    private onVisibilityChange = (): void => {
        if (this.document.hidden) this.onFocusLost();
    };

    private restoreZoom(): void {
        if (!this.zoomSuspended) return;
        this.zoomSuspended = false;
        this.map.doubleClickZoom.enable();
    }
}
