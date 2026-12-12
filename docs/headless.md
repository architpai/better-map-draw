# Draw and edit features in Node

## Draw a feature

Import `drawFeature` from `better-map-draw/headless` in a server or agent tool. Pass a stable feature ID, a shape, and optional properties. The result is a GeoJSON feature that a MapLibre source or a Better Map Draw editor can load.

```ts
import { drawFeature } from 'better-map-draw/headless';

const meetingPoint = drawFeature('meet', {
    kind: 'pin', at: [139.79414, 35.62819]
}, { name: 'Meeting point' });
```

Use `pin` with `at`, `line` with ordered `points`, or `polygon` with an outer list of `points` and optional `holes`. The library closes and winds polygon rings and checks hole placement. Lines and polygon edges follow the nearest longitude across the antimeridian.

A `rectangle` takes `bounds` in west, south, east, north order. Unwrap east across the antimeridian. A `circle` takes a `center` and positive `radiusMeters`. It uses the same 64-edge ring as the interactive circle tool and supports circles that fit between the poles. Coordinates use longitude, latitude order.

## Edit a feature collection

`createEditSession(initial)` opens a synchronous, in-memory session with the initial GeoJSON `FeatureCollection` as its undo baseline. Omit the collection to start empty. Use valid GeoJSON with a geometry on each feature and JSON-compatible properties. The session copies the inputs it stores and returns an independent copy from `getAll()`.

```js
import { createEditSession, drawFeature } from 'better-map-draw/headless';

const route = drawFeature('route', {
	kind: 'line', points: [[139.75, 35.68], [139.76, 35.69]],
});
const session = createEditSession({ type: 'FeatureCollection', features: [route] });
const result = session.apply([
	{ kind: 'extendLine', id: 'route', endpoint: 'end', positions: [[139.77, 35.7]] },
	{ kind: 'setVertex', id: 'route', address: { part: 0, ring: 0, vertex: 1 }, position: [139.765, 35.69] },
]);

if (result.kind === 'rejected') {
	throw new Error(`Command ${result.commandIndex} failed. ${result.reason}`);
}
console.log(session.getAll().features[0].geometry.coordinates);
// [[139.75, 35.68], [139.765, 35.69], [139.77, 35.7]]
session.undo(); // The route has its original two positions.
session.redo(); // Both edits are back.
```

`apply(commands)` accepts a read-only array of `EditCommand` values and runs them in order. Each command sees the changes from earlier commands in the batch.

| Result `kind` | Meaning |
| --- | --- |
| `committed` | The batch changed the collection and added one undo step. |
| `unchanged` | The batch produced the same serialized GeoJSON in the same feature order, or the array was empty. |
| `rejected` | The batch rolled back. The result contains the zero-based `commandIndex` and a `reason`. |

An unchanged or rejected batch preserves redo and the next generated ID. `undo()` and `redo()` return whether they replayed a step, and restore the feature IDs and order for that step. Use `canUndo()` and `canRedo()` to check for available steps. A new commit clears redo. The session keeps up to 50 undo steps.

### Commands

IDs are exact. The number `0`, the string `"0"`, and the empty string are three different IDs. Geometry edits require an existing ID. Read generated IDs from `getAll()`.
When generating IDs, the session skips explicit IDs anywhere in the initial
collection or in the current batch's `add` commands. Commands still run in input order.

| Command `kind` | Fields and behavior |
| --- | --- |
| `add` | Pass a GeoJSON `feature`. An existing ID replaces that feature in place. The session assigns an ID if you omit it. |
| `delete` | Pass an `id`. Deleting an absent ID is a no-op. |
| `translate` | Pass an `id` and a finite `offset` with `lng` and `lat` in degrees. The session rejects the batch if any result is non-finite or outside ±90° latitude. Recognized circles keep their radius and move with their holes. |
| `transform` | Pass an `id` and a `transform` with `pivot`, `rotationDegrees`, and `scale`. The session rotates and scales the feature in Web Mercator. |
| `setVertex` | Pass an `id`, an `address`, and a longitude and latitude pair as `position`. Extra ordinates on the existing vertex are preserved. |
| `insertVertex` | Pass an `id`, an `after` address, and a `position` with all ordinates for the new vertex. |
| `deleteVertex` | Pass an `id` and an `address`. A line must retain two positions. A polygon ring must retain three vertices plus its closing position. |
| `extendLine` | Pass a LineString `id`, an `endpoint` of `'start'` or `'end'`, and `positions` ordered outward from the endpoint. Omit the existing endpoint from `positions`. |
| `splitLine` | Pass a LineString `id`, a zero-based `segmentIndex` for the first vertex of the segment, and a `fraction` from 0 to 1. The session replaces the source with two appended pieces, each with a fresh ID and the source properties. |
| `addHole` | Pass a Polygon `id` and the hole's `positions`. The session closes and winds the ring and checks it against the exterior and existing holes. |
| `removeHole` | Pass a Polygon or MultiPolygon `id` and an `address` with `part` and `ring`. Use a ring index of at least 1. |
| `mergePolygons` | Pass `ids` for at least two area features. The earliest input in collection order keeps its ID and properties. |
| `cutPolygon` | Pass the subject's `id` and the `cutterId`. The session subtracts the cutter and keeps it in the collection. |
| `splitPolygon` | Pass the subject's `id` and the `lineId`. The session splits the subject and keeps the line in the collection. |

Vertex and hole addresses use zero-based integer `part` and `ring` indices. A vertex address also contains a zero-based integer `vertex` index. Use part 0 and ring 0 for a LineString. Use part 0 for a Polygon. For a MultiPolygon, index the polygon by `part`. In each polygon, ring 0 is the exterior and later rings are holes. The closing position of a ring aliases vertex 0 for `setVertex`. For insertion and deletion, address a vertex before the closing position.

Use finite ordinates with latitude between -90 and 90 for new positions. When editing vertices, keep the rings simple and holes inside their exterior. Add holes using the same unwrapped longitude range as the exterior.

Splits follow the original coordinate order, including on closed lines. The cut interpolates ordinates shared by the two endpoints of the segment. Fractions 0 and 1 can produce a repeated position at the cut.

### Merge polygons in a batch

```js
session.apply([{ kind: 'mergePolygons', ids: ['parcel-a', 'parcel-b'] }]);
```

Use distinct IDs for ordinary two-dimensional Polygon or MultiPolygon features
in the same stored longitude world copy. The union uses longitude and latitude
in degrees as planar coordinates. The earliest input keeps its ID, properties,
and collection position. The batch removes the other inputs. Invalid input
rejects the entire batch and reports the merge command's index.
See [Merge polygons](api.md#merge-polygons) for the geometry rules.

### Cut a polygon in a batch

```js
session.apply([{ kind: 'cutPolygon', id: 'parcel', cutterId: 'easement' }]);
```

Use two distinct IDs for ordinary two-dimensional Polygon or MultiPolygon
features in the same stored longitude world copy. The subject keeps its ID,
properties, and collection position after a partial cut. Full coverage
removes the subject. Disjoint features or features that only touch a boundary
leave the collection unchanged. Invalid inputs reject the batch at the cut
command. See [Cut a polygon](api.md#cut-a-polygon) for the geometry rules.

### Split a polygon in a batch

```js
session.apply([{ kind: 'splitPolygon', id: 'parcel', lineId: 'survey-line' }]);
```

Use distinct IDs for an ordinary two-dimensional Polygon or MultiPolygon and
a two-point LineString in the same stored longitude world copy. The segment
must span every interior crossing. Endpoints on the boundary are allowed.
The left side in the line's direction keeps the subject's ID, position, and
properties. The right side appends with a fresh ID and a copy of the
properties. Read the appended ID from `session.getAll()`.

A command with a valid line that makes no split leaves the collection
unchanged. Invalid input rejects the batch at that command. See
[Split a polygon](api.md#split-a-polygon) for the geometry rules.

### Rotate and scale in a batch

```js
const transform = { pivot: [139.75, 35.68], rotationDegrees: 30, scale: 1.25 };
session.apply([{ kind: 'transform', id: 'route', transform }]);
```

The pivot is `[longitude, latitude]` in degrees. Positive angles turn
clockwise. Scale is a positive multiplier of Web Mercator projected distances.
Ground distances depend on latitude and may change by a different factor.
Use the stored longitude world copy for the pivot. The transform uses
continuous longitudes, including values outside ±180°. Input, pivot, and output
latitudes must be within about ±85.05112878°.

The command supports ordinary geometries, including MultiPolygons and
GeometryCollections. A feature tagged `shapeType: 'circle'` or
`shapeType: 'rectangle'` rejects the batch. Pass multiple `transform`
commands to `apply()` to edit a group in one undo step. See the [editor
transform reference](api.md#rotate-and-scale-a-selection) for the shared
geometry rules.
