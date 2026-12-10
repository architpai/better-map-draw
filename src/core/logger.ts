let enabled = false;

export function setDebugEnabled(value: unknown): void {
    enabled = value === true;
}

const logger = {
    get enabled() {
        return enabled;
    },
    debug(...args: unknown[]): void {
        if (enabled) console.debug('[GPIS Draw]', ...args);
    },
    info(...args: unknown[]): void {
        if (enabled) console.info('[GPIS Draw]', ...args);
    },
    warn(...args: unknown[]): void {
        console.warn('[GPIS Draw]', ...args);
    },
    error(...args: unknown[]): void {
        console.error('[GPIS Draw]', ...args);
    }
};

export default logger;
