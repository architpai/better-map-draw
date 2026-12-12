export const viewport = { width: 960, height: 640 };
export const camera = { center: [0, 0], zoom: 13, bearing: 0, pitch: 0 };
export const style = {
    version: 8,
    sources: {},
    layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#f0f1ed' } }],
};

const seedRing = [[-0.032, 0.013], [-0.023, 0.013], [-0.026, 0.022], [-0.032, 0.013]];
export const seed = {
    type: 'Feature',
    id: '00000000-0000-4000-8000-000000000001',
    properties: { fixture: 'seed' },
    geometry: { type: 'Polygon', coordinates: [seedRing] },
};
export const seedInterior = [-0.027, 0.016];

export const clicks = [[330, 405], [700, 405], [520, 210]];
export const drawnInterior = [520, 340];
export const drag = { vertexIndex: 1, destination: [790, 470], steps: 8 };
export const editedInterior = [680, 430];
export const tolerancePx = 0.5;

export function featureCollection(features) {
    return { type: 'FeatureCollection', features };
}
