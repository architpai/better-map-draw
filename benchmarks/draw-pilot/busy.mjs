import { camera, viewport } from './scenario.mjs';

export const clicks = [[530, 456], [660, 456], [585, 352]];
export const drawnInterior = [588, 425];
export const drag = { vertexIndex: 1, destination: [714, 490], steps: 8 };
export const editedInterior = [690, 482];
export const renderProbe = [710, 488];
export const finalVertices = clicks.with(drag.vertexIndex, drag.destination);

function toLngLat([x, y]) {
    const worldSize = 512 * 2 ** camera.zoom;
    const lon = (x - viewport.width / 2) * 360 / worldSize;
    const lat = Math.atan(Math.sinh((viewport.height / 2 - y) * 2 * Math.PI / worldSize)) * 180 / Math.PI;
    return [Number(lon.toFixed(9)), Number(lat.toFixed(9))];
}

function polygon(index, points) {
    const ring = points.map(toLngLat);
    return {
        type: 'Feature',
        id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
        properties: { fixture: `parcel-${index}` },
        geometry: { type: 'Polygon', coordinates: [[...ring, ring[0]]] },
    };
}

export function createBusyDrawing() {
    const features = [];
    for (let row = 0; row < 29; row++) {
        for (let col = 0; col < 36; col++) {
            if (col >= 19 && col <= 27 && row >= 15 && row <= 23) continue;
            const x = 42 + 25 * col;
            const y = 38 + 20 * row;
            const w = 8 + (row + col) % 3;
            const h = 6 + (row + 2 * col) % 3;
            features.push(polygon(features.length + 1, [
                [x - w + 2, y - h], [x - w, y - h + 3], [x - w, y + h - 2], [x - w + 3, y + h],
                [x + w - 2, y + h], [x + w, y + h - 3], [x + w, y - h + 2], [x + w - 3, y - h],
            ]));
        }
    }
    return features;
}

export function createMapLibreBaseline() {
    const features = createBusyDrawing();
    return [...features, polygon(features.length + 1, finalVertices)];
}
