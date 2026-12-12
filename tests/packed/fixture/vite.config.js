import { defineConfig } from 'vite';

// MapLibre ships as one prebuilt module (up to 1,077 kB minified in the test matrix).
// Cache it separately and check the editor and fixture together against their own budget.
const mapLibreGroup = { name: 'maplibre', test: /\/maplibre-gl\/dist\/maplibre-gl\.m?js$/ };
const appLimitKB = 300;

export default defineConfig({
    build: {
        chunkSizeWarningLimit: 1100,
        rolldownOptions: {
            output: { codeSplitting: { groups: [mapLibreGroup] } },
        },
    },
    plugins: [{
        name: 'check-packed-app-size',
        generateBundle(_, bundle) {
            let appBytes = 0;
            for (const chunk of Object.values(bundle)) {
                if (chunk.type === 'chunk' && chunk.name !== mapLibreGroup.name) {
                    appBytes += Buffer.byteLength(chunk.code);
                }
            }
            if (appBytes > appLimitKB * 1000) {
                this.error(`Packed app and editor total ${appBytes} bytes, exceeding ${appLimitKB} kB.`);
            }
        },
    }],
});
