import './maplibre-setup.js';
import { Map, getVersion } from 'maplibre-gl';
import GPISDraw, { GPISDrawControl } from 'better-map-draw';
import { createEditSession } from 'better-map-draw/headless';
import { createDraw } from './customMode.js';

const reference = [0.006, 0.004];
const point = (id, coordinates) => ({
    type: 'Feature',
    id,
    geometry: { type: 'Point', coordinates },
    properties: {},
});

function makeStyle(background) {
    return {
        version: 8,
        sources: { 'host-reference': { type: 'geojson', data: point('reference', reference) } },
        layers: [
            { id: 'host-background', type: 'background', paint: { 'background-color': background } },
            { id: 'host-point', type: 'circle', source: 'host-reference', paint: { 'circle-radius': 5 } },
        ],
    };
}

const map = new Map({
    container: 'map',
    style: makeStyle('#eef3f0'),
    center: [0, 0],
    zoom: 14,
    attributionControl: false,
    fadeDuration: 0,
    scrollZoom: false,
});
const primary = createDraw({
    sourcePrefix: 'primary',
    snapOptions: { enabled: true },
    snapQueryLayers: () => ['host-point', 'host-crossing-line'],
});
const control = new GPISDrawControl(primary);
map.addControl(control);

const secondary = new GPISDraw({ sourcePrefix: 'secondary', keybindings: false });
secondary.addTo(map).changeMode('static').add(point('secondary', [-0.008, 0.006]));

const created = [];
primary.on('draw.create', ({ features }) => created.push(...features.map(feature => feature.id)));
window.fixture = { map, makeStyle, primary, secondary, control, reference, created, createEditSession, version: getVersion() };
