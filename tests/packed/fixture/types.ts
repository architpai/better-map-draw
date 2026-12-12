import type { FeatureCollection, Geometry } from 'geojson';
import type { Map } from 'maplibre-gl';
import GPISDraw, {
    GPISDrawControl,
    type DrawActionChangeEvent,
    type DrawActionState,
    type DrawErrorCode,
    type DrawModeChangeEvent,
    type DrawModeName,
    type DrawPlacement,
    type FeatureId,
    type GeometryTransform,
    type GPISDrawOptions,
    type SnapGridOptions,
    type SnapOptions,
    type TraceDirection,
} from 'better-map-draw';
import {
    createEditSession,
    drawFeature,
    type DrawShape,
    type EditCommand,
    type EditResult,
    type EditSession,
    type VertexAddress,
} from 'better-map-draw/headless';
import { createDraw, type AppModes } from './customMode.js';

export function attach(map: Map, referenceFeatures: FeatureCollection<Geometry | null>): FeatureCollection {
    const grid: SnapGridOptions = { spacingMeters: 50, origin: [139.75, 35.68] as const };
    const snapOptions: SnapOptions = { enabled: false, intersections: true, grid, referenceFeatures };
    const options: GPISDrawOptions = { touchHitBuffer: 16, sharedVertexEditing: false, snapOptions };
    const draw = new GPISDraw(options);
    map.addControl(new GPISDrawControl(draw));
    draw.setSnapOptions({ intersections: false, grid: null, referenceFeatures: null });
    draw.setSharedVertexEditing(true);

    const shape: DrawShape = { kind: 'pin', at: [139.75, 35.68] };
    draw.add(drawFeature('packed-pin', shape));
    draw.on('draw.create', ({ features }) => {
        draw.select(features.map(feature => feature.id).filter(id => id !== undefined));
    });
    return draw.getAll();
}

export function attachCustomMode(map: Map) {
    const draw = createDraw({ keybindings: true });
    map.addControl(new GPISDrawControl(draw));
    draw.changeMode('draw_rectangle', { angleTolerance: 5 });
    draw.changeMode('direct_select', { featureId: 0 });
    const args: Parameters<GPISDraw<AppModes>['changeMode']> = ['app_line', { id: 'app-route', label: 'Route' }];
    draw.changeMode(...args);

    const mode: DrawModeName<AppModes> = draw.getMode();
    const onModeChange = ({ mode, previousMode }: DrawModeChangeEvent<AppModes>) => mode === previousMode;
    draw.on('draw.modechange', onModeChange).off('draw.modechange', onModeChange);
    draw.on('draw.modechange', event => {
        const name: DrawModeName<AppModes> = event.mode;
        return name === 'app_line';
    });

    // @ts-expect-error The app mode needs its activation options.
    draw.changeMode('app_line');
    // @ts-expect-error The label is required.
    draw.changeMode('app_line', { id: 'app-route' });
    // @ts-expect-error The label is a string.
    draw.changeMode('app_line', { id: 'app-route', label: 7 });
    // @ts-expect-error Built-in mode options retain their types.
    draw.changeMode('draw_rectangle', { angleTolerance: '5' });
    // @ts-expect-error The mode is outside this editor's catalog.
    draw.changeMode('app_unknown');
    // @ts-expect-error The built-in mode name type excludes custom modes by default.
    const builtIn: DrawModeName = mode;
    return builtIn;
}

export function checkModeCatalogs(defaultDraw: GPISDraw, mode: 'app_idle' | 'app_count') {
    const idle = new GPISDraw<{ app_idle: undefined; app_count: { count: number } }>({
        modes: { app_idle: () => ({}), app_count: () => ({}) },
    });
    idle.changeMode('app_idle').changeMode('app_count', { count: 2 });

    // @ts-expect-error The options must match the mode, including when a name is a union.
    idle.changeMode(mode, { count: 2 });
    // @ts-expect-error Every custom mode needs a factory.
    new GPISDraw<AppModes>({ keybindings: false });
    // @ts-expect-error A custom catalog cannot override a built-in.
    new GPISDraw<{ simple_select: undefined }>({ modes: { simple_select: () => ({}) } });
    // @ts-expect-error A built-in name cannot be inferred as a custom mode.
    new GPISDraw({ modes: { draw_point: () => ({}) } });
    // @ts-expect-error Custom modes require opting in.
    defaultDraw.changeMode('app_idle');
    defaultDraw.on('draw.modechange', event => {
        const name: DrawModeName = event.mode;
        return name === 'draw_point';
    });
}

export function bindActions(draw: GPISDraw, done: HTMLButtonElement, cancel: HTMLButtonElement) {
    const sync = ({ canFinish, canCancel }: DrawActionState) => {
        done.disabled = !canFinish;
        cancel.disabled = !canCancel;
    };
    const onActionChange = (event: DrawActionChangeEvent) => sync(event);
    done.onclick = (): boolean => draw.finish();
    cancel.onclick = (): boolean => draw.cancel();
    draw.on('draw.actionchange', onActionChange);
    sync(draw.getActionState());
    return () => draw.off('draw.actionchange', onActionChange);
}

export function startMove(draw: GPISDraw): DrawPlacement | undefined {
    draw.changeMode('move_features');
    return draw.getActionState().placement;
}

export function startFreehandLine(draw: GPISDraw): GPISDraw {
    const args: Parameters<GPISDraw['changeMode']> = ['draw_freehand_line'];
    return draw.changeMode(...args);
}

export function bindTrace(draw: GPISDraw, otherRoute: HTMLButtonElement, report: (code: DrawErrorCode) => void) {
    const sync = ({ traceDirection }: { traceDirection?: TraceDirection }) => {
        otherRoute.hidden = traceDirection === undefined;
    };
    draw.on('draw.actionchange', sync);
    draw.on('draw.error', ({ code }) => {
        if (code === 'trace_source_changed') report(code);
    });
    otherRoute.onclick = (): boolean => draw.reverseTrace();
    draw.changeMode('draw_trace_line');
    sync(draw.getActionState());
    return () => draw.getActionState().placement === ('trace_end' satisfies DrawPlacement);
}

export function startLassoSelect(draw: GPISDraw): GPISDraw {
    return draw.changeMode('lasso_select');
}

export function combineSelection(draw: GPISDraw): FeatureId | null {
    return draw.canCombineSelectedPolygons() ? draw.combineSelectedPolygons() : null;
}

export function mergeFeatures(draw: GPISDraw, ids: readonly FeatureId[]) {
    const session = createEditSession(draw.getAll());
    const survivingId: FeatureId | null = draw.mergePolygons(ids);
    return { survivingId, result: session.apply([{ kind: 'mergePolygons', ids }]) };
}

export function editFeatures(initial: FeatureCollection): FeatureCollection {
    const session: EditSession = createEditSession(initial);
    const line = drawFeature(0, { kind: 'line', points: [[0, 0], [1, 1]] });
    const address: VertexAddress = { part: 0, ring: 0, vertex: 1 };
    const commands = [
        { kind: 'add', feature: line },
        { kind: 'setVertex', id: line.id, address, position: [2, 1] },
    ] as const satisfies readonly EditCommand[];
    const result: EditResult = session.apply(commands);
    if (result.kind === 'rejected') throw new Error(`Command ${result.commandIndex} failed. ${result.reason}`);
    if (session.canUndo()) session.undo();
    if (session.canRedo()) session.redo();
    return session.getAll();
}

export function transformFeature(draw: GPISDraw, id: FeatureId, transform: GeometryTransform): EditResult {
    const session = createEditSession(draw.getAll());
    draw.select(id).transformSelectedFeatures(transform);
    return session.apply([{ kind: 'transform', id, transform }]);
}

export function cutFeature(draw: GPISDraw, id: FeatureId, cutterId: FeatureId): EditResult {
    const session = createEditSession(draw.getAll());
    draw.cutPolygon(id, cutterId);
    return session.apply([{ kind: 'cutPolygon', id, cutterId }]);
}

export function splitFeature(draw: GPISDraw, id: FeatureId, lineId: FeatureId) {
    const session = createEditSession(draw.getAll());
    const rightId: FeatureId | null = draw.splitPolygon(id, lineId);
    return { rightId, result: session.apply([{ kind: 'splitPolygon', id, lineId }]) };
}
