import type { Feature, FeatureCollection, Geometry, Position } from 'geojson';
import { FeatureStore, isFeatureId } from './core/FeatureStore.js';
import type { DrawFeature, FeatureId } from './core/FeatureStore.js';
import { listHoles } from './utils/geometry.js';
import type { CoordPath } from './utils/geometry.js';
import {
    addPolygonHole, deleteVertex, extendLine, insertVertex, removeHole, setVertex, translateFeature,
} from './utils/geometryEdits.js';
import { createGeometryTransform } from './utils/geometryTransform.js';
import type { GeometryTransform } from './utils/geometryTransform.js';
import { splitLineAtSegment } from './utils/lineSplit.js';
import { applyPolygonCut } from './utils/polygonCut.js';
import { applyPolygonMerge } from './utils/polygonMerge.js';
import { applyPolygonSplit } from './utils/polygonSplit.js';

type EditPosition = Readonly<Position>;

export interface VertexAddress {
    part: number;
    ring: number;
    vertex: number;
}

export type EditCommand =
    | { kind: 'add'; feature: Feature }
    | { kind: 'delete'; id: FeatureId }
    | { kind: 'translate'; id: FeatureId; offset: { lng: number; lat: number } }
    | { kind: 'transform'; id: FeatureId; transform: GeometryTransform }
    | { kind: 'setVertex'; id: FeatureId; address: VertexAddress; position: readonly [longitude: number, latitude: number] }
    | { kind: 'insertVertex'; id: FeatureId; after: VertexAddress; position: EditPosition }
    | { kind: 'deleteVertex'; id: FeatureId; address: VertexAddress }
    | { kind: 'extendLine'; id: FeatureId; endpoint: 'start' | 'end'; positions: readonly EditPosition[] }
    | { kind: 'splitLine'; id: FeatureId; segmentIndex: number; fraction: number }
    | { kind: 'addHole'; id: FeatureId; positions: readonly EditPosition[] }
    | { kind: 'removeHole'; id: FeatureId; address: Omit<VertexAddress, 'vertex'> }
    | { kind: 'cutPolygon'; id: FeatureId; cutterId: FeatureId }
    | { kind: 'mergePolygons'; ids: readonly FeatureId[] }
    | { kind: 'splitPolygon'; id: FeatureId; lineId: FeatureId };

export type EditResult =
    | { kind: 'committed' }
    | { kind: 'unchanged' }
    | { kind: 'rejected'; commandIndex: number; reason: string };

export interface EditSession {
    getAll(): FeatureCollection & { features: DrawFeature[] };
    apply(commands: readonly EditCommand[]): EditResult;
    canUndo(): boolean;
    undo(): boolean;
    canRedo(): boolean;
    redo(): boolean;
}

type VertexCommand = Extract<EditCommand, { kind: 'setVertex' | 'insertVertex' | 'deleteVertex' }>;

function isIndex(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function hasGeometry(geometry: Geometry | undefined): boolean {
    switch (geometry?.type) {
        case 'GeometryCollection': return Array.isArray(geometry.geometries);
        case 'Point':
        case 'MultiPoint':
        case 'LineString':
        case 'MultiLineString':
        case 'Polygon':
        case 'MultiPolygon': return Array.isArray(geometry.coordinates);
        default: return false;
    }
}

function addFeature(store: FeatureStore, input: Feature): void {
    const feature = structuredClone(input);
    if (feature?.type !== 'Feature' || !hasGeometry(feature.geometry))
        throw new Error('Expected a GeoJSON Feature with a geometry.');
    if (feature.id !== undefined && !isFeatureId(feature.id))
        throw new Error('Use a string or finite number for the feature ID.');
    const properties = feature.properties ?? {};
    if (typeof properties !== 'object' || Array.isArray(properties))
        throw new Error('Feature properties must be a JSON object or null.');
    // Check serializability here so the batch can report the index of an invalid add.
    JSON.stringify([feature.geometry, properties]);
    store.add({ ...feature, properties });
}

function copyPosition(position: EditPosition): Position {
    if (!Array.isArray(position) || position.length < 2)
        throw new Error('Expected a position with longitude and latitude.');
    const copy = [...position];
    if (!copy.every(Number.isFinite) || Math.abs(copy[1]) > 90)
        throw new Error('Use finite ordinates and a latitude between -90 and 90.');
    return copy;
}

function copyPositions(positions: readonly EditPosition[]): Position[] {
    if (!Array.isArray(positions)) throw new Error('Expected an array of positions.');
    return Array.from(positions, copyPosition);
}

function vertexPath(geometry: Geometry, address: VertexAddress, allowClosure: boolean): CoordPath {
    if (!address || !isIndex(address.part) || !isIndex(address.ring) || !isIndex(address.vertex))
        throw new Error('Use zero-based integer part, ring, and vertex indices.');
    const { part, ring, vertex } = address;
    let positions: Position[] | undefined;
    switch (geometry.type) {
        case 'LineString':
            if (part === 0 && ring === 0) positions = geometry.coordinates;
            break;
        case 'Polygon':
            if (part === 0) positions = geometry.coordinates[ring];
            break;
        case 'MultiPolygon':
            positions = geometry.coordinates[part]?.[ring];
            break;
    }
    if (!Array.isArray(positions) || !Array.isArray(positions[vertex]))
        throw new Error('Vertex address is outside the feature geometry.');
    if (!allowClosure && geometry.type !== 'LineString' && vertex === positions.length - 1)
        throw new Error('Use a vertex before the closing position of the ring.');
    return { poly: part, ring, index: vertex };
}

function editVertex(geometry: Geometry, command: VertexCommand): Geometry {
    const address = command.kind === 'insertVertex' ? command.after : command.address;
    const path = vertexPath(geometry, address, command.kind === 'setVertex');
    switch (command.kind) {
        case 'setVertex': {
            const position = copyPosition(command.position);
            if (position.length !== 2) throw new Error('Set a vertex with longitude and latitude only.');
            const updated = setVertex(geometry, path, [position[0], position[1]]);
            if (updated) return updated;
            break;
        }
        case 'insertVertex': {
            const updated = insertVertex(geometry, path, copyPosition(command.position));
            if (updated) return updated;
            break;
        }
        case 'deleteVertex': {
            const updated = deleteVertex(geometry, path);
            if (!updated) throw new Error('Deleting this vertex would leave too few vertices.');
            return updated;
        }
    }
    throw new Error('Unable to edit the addressed vertex.');
}

function applyCommand(store: FeatureStore, command: EditCommand): void {
    if (!command || typeof command !== 'object') throw new Error('Expected an edit command.');
    const { kind } = command;
    if (kind === 'add') {
        addFeature(store, command.feature);
        return;
    }
    if (kind === 'mergePolygons') {
        applyPolygonMerge(store, command.ids);
        return;
    }
    const { id } = command;
    if (!isFeatureId(id)) throw new Error('Use a string or finite number for the feature ID.');
    if (kind === 'delete') {
        store.delete(id);
        return;
    }
    if (kind === 'cutPolygon') {
        applyPolygonCut(store, id, command.cutterId);
        return;
    }
    if (kind === 'splitPolygon') {
        applyPolygonSplit(store, id, command.lineId);
        return;
    }
    const feature = store.get(id);
    if (!feature) throw new Error('Feature ID does not exist.');
    const { geometry } = feature;
    switch (kind) {
        case 'translate': {
            const { offset } = command;
            if (!offset || !Number.isFinite(offset.lng) || !Number.isFinite(offset.lat))
                throw new Error('Use finite longitude and latitude offsets in degrees.');
            const moved = translateFeature(feature, offset);
            if (!moved) throw new Error(feature.properties.shapeType === 'circle'
                ? 'Circle could not be translated at this offset.'
                : 'Translation requires finite coordinates and latitude between -90 and 90.');
            if (moved.geometry !== geometry) store.update(id, moved);
            return;
        }
        case 'transform': {
            const transformed = createGeometryTransform(command.transform)(feature);
            if (transformed !== geometry) store.update(id, { geometry: transformed });
            return;
        }
        case 'setVertex':
        case 'insertVertex':
        case 'deleteVertex':
            store.update(id, { geometry: editVertex(geometry, command) });
            return;
        case 'extendLine': {
            if (geometry.type !== 'LineString' || geometry.coordinates.length < 2)
                throw new Error('Line extension requires a LineString with at least two vertices.');
            const { endpoint } = command;
            if (endpoint !== 'start' && endpoint !== 'end')
                throw new Error('Use "start" or "end" for the line endpoint.');
            const positions = copyPositions(command.positions);
            if (positions.length) store.update(id, { geometry: extendLine(geometry, endpoint, positions) });
            return;
        }
        case 'splitLine': {
            if (geometry.type !== 'LineString') throw new Error('Line splitting requires a LineString.');
            const { segmentIndex, fraction } = command;
            if (!isIndex(segmentIndex) || segmentIndex >= geometry.coordinates.length - 1 ||
                !Number.isFinite(fraction) || fraction < 0 || fraction > 1)
                throw new Error('Use an existing segment index and a fraction between 0 and 1.');
            const pieces = splitLineAtSegment(geometry, { segmentIndex, fraction });
            if (!pieces) throw new Error('Unable to split the addressed line segment.');
            // Generate both IDs while the source ID is still in the store, as in the editor.
            for (const piece of pieces)
                store.add({ type: 'Feature', geometry: piece, properties: { ...feature.properties } });
            store.delete(id);
            return;
        }
        case 'addHole': {
            if (geometry.type !== 'Polygon') throw new Error('Adding a hole requires a Polygon.');
            const result = addPolygonHole(geometry, copyPositions(command.positions));
            if (!result.valid) throw new Error(result.reason);
            store.update(id, { geometry: result.geometry });
            return;
        }
        case 'removeHole': {
            const { address } = command;
            if (!address || !isIndex(address.part) || !isIndex(address.ring) || address.ring === 0)
                throw new Error('Use a zero-based part index and a positive hole ring index.');
            const index = listHoles(geometry).findIndex(({ part, ring }) => part === address.part && ring === address.ring);
            const updated = index === -1 ? null : removeHole(geometry, index);
            if (!updated) throw new Error('Hole address is outside the feature geometry.');
            store.update(id, { geometry: updated });
            return;
        }
        default: {
            const unknownKind: never = kind;
            throw new Error(`Unknown edit command: ${unknownKind}.`);
        }
    }
}

/** Open an in-memory GeoJSON editing session with the initial features as its undo baseline. */
export function createEditSession(initial?: FeatureCollection): EditSession {
    let revision = 0;
    const store = new FeatureStore(() => { revision++; }, { restoreNextIdOnNoChange: true });
    if (initial !== undefined) {
        if (initial?.type !== 'FeatureCollection' || !Array.isArray(initial.features))
            throw new Error('Expected an initial GeoJSON FeatureCollection.');
        store.edit(() => {
            store.reserveIds(initial.features);
            for (const feature of initial.features) addFeature(store, feature);
        });
        store.clearHistory();
    }
    return {
        getAll: () => structuredClone(store.getAll()),
        apply(commands) {
            if (!Array.isArray(commands))
                return { kind: 'rejected', commandIndex: 0, reason: 'Expected an array of edit commands.' };
            if (!commands.length) return { kind: 'unchanged' };

            const previousRevision = revision;
            let commandIndex = 0;
            try {
                store.edit(() => {
                    if (commands.length > 1) {
                        store.reserveIds(commands.flatMap(command => command?.kind === 'add' ? [command.feature] : []));
                    }
                    for (let index = 0; index < commands.length; index++) {
                        commandIndex = index;
                        applyCommand(store, commands[index]);
                    }
                });
                return { kind: revision === previousRevision ? 'unchanged' : 'committed' };
            } catch (error) {
                const reason = error instanceof Error ? error.message : 'Edit command failed.';
                return { kind: 'rejected', commandIndex, reason };
            }
        },
        canUndo: () => store.canUndo(),
        undo: () => store.replay('undo') !== null,
        canRedo: () => store.canRedo(),
        redo: () => store.replay('redo') !== null,
    };
}
