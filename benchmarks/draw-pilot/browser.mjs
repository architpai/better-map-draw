import { Map, getVersion, setWorkerCount, setWorkerUrl } from 'maplibre-gl';
import { openEditor } from './editors.mjs';
import { camera, clicks, drag, featureCollection, style, tolerancePx } from './scenario.mjs';

setWorkerUrl(new URL('/maplibre-gl-worker.mjs', location.href).href);
setWorkerCount(2);

const container = document.getElementById('map');
const map = new Map({
    container,
    ...camera,
    style,
    pixelRatio: 1,
    attributionControl: false,
    dragPan: false,
    dragRotate: false,
    doubleClickZoom: false,
    scrollZoom: false,
    boxZoom: false,
    keyboard: false,
    touchZoomRotate: false,
    touchPitch: false,
    renderWorldCopies: false,
    fadeDuration: 0,
});

const mapErrors = [];
map.on('error', ({ error }) => mapErrors.push(error.message));

const createdIds = [];
const edits = [];
let observation;
let editor;
let scenario = { clicks, drag };
let finalRender;

function polygonFills(point) {
    return map.queryRenderedFeatures(point).filter(feature => feature.layer.type === 'fill' && feature.geometry.type === 'Polygon');
}

function project(coordinate) {
    const { x, y } = map.project(coordinate);
    return [x, y];
}

function observeFinalRender() {
    const renderedAtMs = performance.now();
    const found = polygonFills(scenario.renderProbe).find(feature => {
        const [ring] = feature.geometry.coordinates;
        if (feature.geometry.coordinates.length !== 1 || ring.length !== 4) return false;
        const vertices = ring.slice(0, -1).map(project);
        return scenario.finalVertices.every(([x, y]) =>
            vertices.some(([vx, vy]) => Math.hypot(x - vx, y - vy) <= tolerancePx));
    });
    const queryFinishedAtMs = performance.now();
    observation.renderQueries++;
    observation.renderQueryMs += queryFinishedAtMs - renderedAtMs;
    if (!found) return;

    map.off('render', observeFinalRender);
    finalRender.resolve({ renderedAtMs, queryFinishedAtMs, layer: found.layer.id, source: found.source });
}

function observePointer(event) {
    if (!observation || !event.isTrusted || event.pointerType !== 'mouse' || !event.composedPath().includes(container)) return;

    const { clicks, drag } = scenario;
    const { type, button, buttons, clientX, clientY } = event;
    const isAt = ([x, y]) => clientX === x && clientY === y;
    if (type === 'pointerdown' && button === 0 && isAt(clicks[drag.vertexIndex])) {
        observation.down = performance.now();
    } else if (type === 'pointermove' && buttons === 1 && observation.down !== undefined) {
        observation.moves++;
        if (isAt(drag.destination)) {
            observation.endpoint = performance.now();
            if (finalRender) map.on('render', observeFinalRender);
        }
    } else if (type === 'pointerup' && button === 0 && isAt(drag.destination)) {
        observation.up = performance.now();
    }
}

for (const name of ['pointerdown', 'pointermove', 'pointerup']) {
    window.addEventListener(name, observePointer, { capture: true, passive: true });
}

function onEdited(id) {
    const event = performance.now();
    const snapshot = editor.read();
    const inspected = performance.now();
    edits.push({ id, ...observation, event, inspected, snapshot });
}

window.initializePilot = async (id, busy) => {
    if (!map.loaded()) await map.once('load');
    if (busy) scenario = await import('./busy.mjs');
    if (id === 'maplibre') {
        map.addSource('parcels', { type: 'geojson', data: featureCollection(scenario.createMapLibreBaseline()) });
        map.addLayer({ id: 'parcels-fill', type: 'fill', source: 'parcels', paint: { 'fill-color': '#3887be', 'fill-opacity': 0.2 } });
        map.addLayer({ id: 'parcels-line', type: 'line', source: 'parcels', paint: { 'line-color': '#3887be' } });
    } else {
        editor = await openEditor[id](map, id => createdIds.push(id), onEdited, busy ? scenario.createBusyDrawing() : undefined);
    }
    window.pilot = {
        ...editor,
        createdIds,
        edits,
        mapErrors,
        camera: () => ({ center: map.getCenter().toArray(), zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() }),
        startDragObservation: () => {
            observation = { moves: 0 };
            if (busy) {
                observation.renderQueries = 0;
                observation.renderQueryMs = 0;
                finalRender = Promise.withResolvers();
            }
        },
        waitForFinalRender: () => finalRender.promise,
        settleForMemory: async () => {
            observation = finalRender = undefined;
            edits.length = 0;
            const idle = map.once('idle');
            map.triggerRepaint();
            await idle;
        },
        focusCanvas: () => map.getCanvas().focus(),
        project,
        hasVertex: point => map.loaded() && editor.hasVertex(point),
        hasPolygon: point => polygonFills(point).length > 0,
        renderedFixtures: () => [...new Set(polygonFills().map(feature => feature.properties.fixture).filter(Boolean))].sort(),
        loaded: () => map.loaded(),
    };

    const canvas = map.getCanvas();
    const gl = canvas.getContext('webgl2');
    const rendererInfo = gl.getExtension('WEBGL_debug_renderer_info');
    return {
        maplibre: getVersion(),
        devicePixelRatio,
        canvas: [canvas.width, canvas.height],
        renderer: gl.getParameter(rendererInfo?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER),
        crossOriginIsolated,
        hasUserAgentSpecificMemory: typeof performance.measureUserAgentSpecificMemory === 'function',
        hasLegacyHeapEstimate: 'memory' in performance,
    };
};
