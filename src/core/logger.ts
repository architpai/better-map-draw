let enabled = false;

export function setDebugEnabled(value: unknown): void {
    enabled = value === true;
}

const logger = {
    get enabled() {
        return enabled;
    },
    debug(...args: unknown[]): void {
        if (enabled) console.debug('[Better Map Draw]', ...args);
    },
    info(...args: unknown[]): void {
        if (enabled) console.info('[Better Map Draw]', ...args);
    },
    warn(...args: unknown[]): void {
        console.warn('[Better Map Draw]', ...args);
    },
    error(...args: unknown[]): void {
        console.error('[Better Map Draw]', ...args);
    }
};

export default logger;
