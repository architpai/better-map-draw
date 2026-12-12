import logger from './logger.js';

export type DrawEventData = Record<string, unknown>;
export type DrawEvent = DrawEventData & { type: string; target: EventMap | null };
export type DrawEventHandler<Event = DrawEvent> = (event: Event) => void;

interface EventMap {
    fire(type: string, event: DrawEvent): unknown;
}

/**
 * Event emitter for GPISDraw
 * Manages custom events for draw operations
 */
export class EventEmitter {
    private map: EventMap | null;
    private listeners = new Map<string, Function[]>();

    constructor(map: EventMap | null = null) {
        this.map = map;
    }

    setMap(map: EventMap | null): void {
        this.map = map;
    }

    /**
     * Fire an event on the map
     * @param {string} type - Event type (e.g., 'draw.create')
     * @param {Object} data - Event data
     */
    fire(type: string, data: DrawEventData = {}): void {
        const event = {
            type,
            ...data,
            target: this.map || null
        };

        // Emit on map instance (MapLibre style) when available
        if (this.map && typeof this.map.fire === 'function') {
            try {
                this.map.fire(type, event);
            } catch (err) {
                logger.warn(`Error in MapLibre ${type} handler`, err);
            }
        }

        // Also call internal listeners
        const handlers = this.listeners.get(type) || [];
        handlers.forEach(handler => {
            try {
                handler(event);
            } catch (err) {
                logger.error(`Error in ${type} handler`, err);
            }
        });
    }

    /**
     * Add event listener
     * @param {string} type - Event type
     * @param {Function} handler - Event handler
     */
    on<Event = DrawEvent>(type: string, handler: DrawEventHandler<Event>): void {
        if (!this.listeners.has(type)) {
            this.listeners.set(type, []);
        }
        this.listeners.get(type)?.push(handler);
    }

    /**
     * Remove event listener
     * @param {string} type - Event type
     * @param {Function} handler - Event handler
     */
    off<Event = DrawEvent>(type: string, handler: DrawEventHandler<Event>): void {
        const handlers = this.listeners.get(type);
        if (!handlers) return;

        const index = handlers.indexOf(handler);
        if (index > -1) {
            handlers.splice(index, 1);
        }
    }

    /**
     * Clear all listeners
     */
    clear(): void {
        this.listeners.clear();
    }
}
