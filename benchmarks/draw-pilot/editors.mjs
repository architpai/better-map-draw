import { featureCollection, seed } from './scenario.mjs';

export const editors = {
    gpis: { finish: 'Enter', createEvent: 'draw.create', editEvent: 'draw.update (change_coordinates)', read: 'getAll()' },
    terra: { finish: 'Enter', createEvent: 'finish (draw)', editEvent: 'finish (dragCoordinate)', read: 'getSnapshot()' },
    geoman: { finish: 'first vertex', createEvent: 'gm:create', editEvent: 'gm:editend', read: 'features.exportGeoJson()' },
};

async function openGpis(map, created, edited, imported) {
    const { default: GPISDraw } = await import('better-map-draw');
    const draw = new GPISDraw({
        snapMode: 'disabled',
        axisGuidesEnabled: false,
        sharedVertexEditing: false,
        measurementOptions: { showAngle: false, showEdgeLength: false },
    }).addTo(map);
    draw.add(imported ? featureCollection(imported) : seed);
    draw.on('draw.create', ({ features }) => features.forEach(({ id }) => created(id)));
    draw.on('draw.update', ({ action, features }) => {
        if (action === 'change_coordinates') features.forEach(({ id }) => edited(id));
    });
    return {
        startDrawing: () => draw.changeMode('draw_polygon'),
        startEditing: id => draw.changeMode('direct_select', { featureId: id }),
        read: () => draw.getAll(),
        hasVertex: point => map.queryRenderedFeatures(point).some(feature => feature.properties.meta === 'vertex'),
    };
}

async function openTerra(map, created, edited, imported = [seed]) {
    const [{ TerraDraw, TerraDrawPolygonMode, TerraDrawSelectMode }, { TerraDrawMapLibreGLAdapter }] = await Promise.all([
        import('terra-draw'),
        import('terra-draw-maplibre-gl-adapter'),
    ]);
    const draw = new TerraDraw({
        adapter: new TerraDrawMapLibreGLAdapter({ map, coordinatePrecision: 9 }),
        modes: [
            new TerraDrawPolygonMode(),
            new TerraDrawSelectMode({
                dragEventThrottle: 0,
                flags: { polygon: { feature: { coordinates: { draggable: true, snappable: false, midpoints: true } } } },
            }),
        ],
    });
    const ready = new Promise(resolve => draw.on('ready', resolve));
    draw.start();
    await ready;
    const results = draw.addFeatures(imported.map(feature => ({ ...feature, properties: { ...feature.properties, mode: 'polygon' } })));
    const rejected = results.find(result => !result.valid);
    if (rejected || results.length !== imported.length) {
        throw new Error(`Terra Draw import returned ${results.length} results for ${imported.length} polygons. First rejection: ${JSON.stringify(rejected)}`);
    }
    draw.on('finish', (id, { action }) => {
        if (action === 'draw') created(id);
        if (action === 'dragCoordinate') edited(id);
    });
    return {
        startDrawing: () => draw.setMode('polygon'),
        startEditing: id => draw.selectFeature(id),
        read: () => featureCollection(draw.getSnapshot()),
        hasVertex: point => map.queryRenderedFeatures(point).some(feature => feature.properties.selectionPoint === true),
    };
}

async function openGeoman(map, created, edited, imported) {
    const { Geoman } = await import('@geoman-io/maplibre-geoman-free');
    const draw = new Geoman(map, {
        settings: {
            useControlsUi: false,
            polygonAsPolygon: true,
            awaitDataUpdatesOnEvents: false,
            throttlingDelay: 0,
        },
        controls: { helper: { snapping: { active: false } } },
    });
    if (!await draw.waitForGeomanLoaded()) throw new Error('Geoman did not load');
    const withId = feature => ({ ...feature, properties: { ...feature.properties, fixtureId: feature.id } });
    const input = imported ? featureCollection(imported.map(withId)) : withId(seed);
    const result = await draw.features.importGeoJson(input, { idPropertyName: 'fixtureId' });
    if (result.stats.success !== (imported?.length ?? 1) || result.stats.failed !== 0) {
        throw new Error(`Geoman import did not accept every polygon: ${JSON.stringify(result.stats)}`);
    }
    map.on('gm:create', ({ feature }) => created(feature.id));
    map.on('gm:editend', ({ feature }) => edited(feature.id));
    return {
        startDrawing: () => draw.enableDraw('polygon'),
        startEditing: async () => {
            await draw.disableDraw();
            await draw.enableGlobalEditMode();
        },
        read: () => draw.features.exportGeoJson(),
        draftCount: () => draw.draw.getDraft()?.coordinates.length ?? 0,
        finishDraft: () => draw.draw.finish(),
        hasVertex: point => map.queryRenderedFeatures(point).some(feature => feature.geometry.type === 'Point'),
    };
}

export const openEditor = { gpis: openGpis, terra: openTerra, geoman: openGeoman };
