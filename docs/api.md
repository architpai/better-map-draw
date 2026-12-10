# GPIS Draw API reference

Import `GPISDraw` as the default export from `gpis-draw-lib_exp`.
`GPISDrawControl` is a named export. Type exports include `GPISDrawOptions`,
`DrawModeName`, `DrawModeOptions`, `FeatureId`, and `GPISDrawEventMap`.

## Editor setup

| Call | Behavior |
| --- | --- |
| `new GPISDraw(options?)` | Creates an editor with an empty feature store. |
| `draw.addTo(map)` | Attaches to a MapLibre map and enters `simple_select`. Calling it again with the same map keeps the current attachment. Remove the editor before attaching it to a different map. |
| `draw.remove()` | Detaches the editor and releases its map resources. Stored features and subscriptions stay on the instance. |
| `new GPISDrawControl(draw)` | Creates a MapLibre `IControl` for a detached editor. Use `map.addControl(control)` to attach it and `map.removeControl(control)` to remove it. |

### Constructor options

| Option | Default | Behavior |
| --- | --- | --- |
| `keybindings` | `true` | Enables editor shortcuts on the map canvas. |
| `selectionBuffer` | `5` | Sets the tolerance for selection and whole-feature drag starts in CSS pixels per side of the pointer. |
| `singleFeatureMode` | `false` | Replaces stored features when you add a feature. Adding a collection leaves its last feature in the store. |
| `sourcePrefix` | Unique prefix per editor | Names the editor's sources and layers. Use a different prefix for each editor on a shared map. |
| `styles` | Built-in draw layers | Supplies the main draw layers. Pass MapLibre layer specifications without `source`. GPIS Draw sets the source and applies the editor prefix to the layer IDs. |
| `snapOptions` | Snapping off | Sets the snap mode, targets, and distance. |
| `snapQueryLayers` | No reference layers | Returns the IDs of rendered MapLibre layers to include in snap queries. |
| `snapFilterFn` | Includes eligible reference features | Filters features from the named reference layers. |
| `guideOptions` | Guides off, 8 px tolerance | Sets axis guides and their color, line type, and width. |
| `measurementOptions` | Angles and edge lengths shown in supported modes, lengths in metres | Sets angle and edge-length labels. Length units are `cm`, `m`, and `km`. |
| `debug` | `false` | Enables GPIS Draw debug logs. |

## Features and selection

GPIS Draw checks for a feature under the pointer first. On a miss, it
searches a square centered on the pointer. A drag starts on a selected
feature, and an exact vertex hit takes priority during editing.
`selectionBuffer: 0` requires a direct hit. Finite negative values count as
`0`. Non-finite values use the default.

Feature IDs are strings or numbers. Adding a feature without an ID assigns
one. Adding a feature with an existing ID replaces that feature.

| Method | Behavior |
| --- | --- |
| `add(featureOrCollection)` | Stores a GeoJSON feature or feature collection. Returns the IDs in input order. |
| `get(id)` | Returns the feature or `null`. |
| `canResize(id)` | Reports whether the feature is a circle or rectangle that the shape resize tool can edit. |
| `getAll()` | Returns the stored features as a GeoJSON `FeatureCollection`. Draw drafts and rendered handles stay outside this collection. |
| `delete(idOrIds)` | Deletes one feature or an array of features by ID. |
| `deleteAll()` | Deletes all stored features. |
| `select(idOrIds)` | Replaces the selection. Pass `[]` to clear it. |
| `getSelectedIds()` | Returns the selected IDs. |
| `getSelected()` | Returns the selected features. |
| `getSelectedPoints()` | Returns the selected vertex collection or `null`. |
| `setFeatureProperty(id, key, value)` | Sets a property on an existing feature. |
| `trash()` | Deletes the selected features. |
| `undo()`, `redo()` | Restores or reapplies one completed edit. Returns `true` if it applies an edit. |
| `canUndo()`, `canRedo()` | Reports whether the editor can undo or redo an edit. |
| `clearHistory()` | Clears undo and redo history. The current features become the starting point for new edits. |
| `setSingleFeatureMode(enabled)` | Sets the replacement behavior for future additions. |
| `getSingleFeatureMode()` | Reports the current single-feature setting. |
| `removeHole(id, index)` | Removes a hole from a Polygon or MultiPolygon. Returns `true` if it removes a hole. Hole indices start at zero and count across MultiPolygon parts in order. |
| `setHoleMarkers(id, selected?)` | Displays numbered hole markers for a feature. Pass `null` to hide them. The index for the selected marker starts at zero. |
| `splitLineAtPoint(id, lng, lat)` | While attached, replaces a LineString with two features at the nearest point on the line. Returns two new IDs or `null`. |

Treat returned features as read-only. Use `structuredClone()` if your app
needs to keep a copy or change the data outside the editor.

History holds up to 50 edits, including additions, deletions, property changes,
and completed geometry edits. A new edit clears redo history. Undo and redo
restore the feature IDs and order, and return an attached editor to selection.
On the map canvas in selection or vertex-edit mode, use Ctrl or Command + Z
to undo. Add Shift to redo, or use Ctrl + Y.

## Modes

Call `changeMode(name, options?)` on an attached editor. Call `getMode()` to
read its current mode. The canvas needs focus for keyboard shortcuts.

| Mode | Options and interactions |
| --- | --- |
| `simple_select` | Pass optional `featureIds` to select features. Shift-click toggles a feature in the selection. Shift-drag selects all drawn features that intersect the box. Drag a selected feature to move the selection together. |
| `direct_select` | Pass `featureId` or `featureIds` to edit a line, polygon, or MultiPolygon. Drag a handle to edit a vertex. Drag the feature body to move the whole feature. |
| `draw_point` | Click once to finish a point. |
| `draw_line_string` | Click at least two vertices, then press Enter or right-click to finish. |
| `extend_line` | Pass a LineString `featureId`. Click either endpoint and add vertices. Pass `endpoint: 'start'` or `'end'` to choose the endpoint in code. Finish with Enter or right-click. |
| `draw_polygon` | Click at least three vertices, then press Enter or right-click to finish. |
| `draw_rectangle` | Click the ends of the first edge. Click a point on the opposite edge to finish a rectangle. The result is a Polygon. Optional `angleTolerance` sets the angle tolerance in degrees. Pass `featureId` to make a rectangular hole in an existing Polygon. |
| `draw_circle` | Click the center, then click the edge. Saves a 64-segment Polygon with `shapeType: 'circle'`, `circleCenter`, and `circleRadiusMeters` in its properties. |
| `resize_shape` | Pass a circle or rectangle `featureId`. Drag the circle's edge handle or a rectangle corner. The opposite rectangle corner stays fixed. The original holes must fit inside the resized shape. |
| `draw_hole` | Pass the `featureId` of an existing Polygon. Use the same finish actions as `draw_polygon` to add an interior ring. |
| `draw_circle_hole` | Pass the `featureId` of an existing Polygon. Click the center, then the edge. The circular interior ring must fit inside the Polygon and avoid its existing holes. |
| `static` | Displays stored features without interactive edits. |

Escape cancels a drawing draft or active whole-feature move. Dragging a whole
feature keeps its ID, properties, and all of its rings and parts.

If the circle radius reaches a pole, choose a closer edge.

## Snapping, guides, and measurements

`setSnapOptions(options)` changes the snap settings. You can also set the mode
with `setSnapMode(mode)`, the candidates with `setSnapTargets(targets)`, or
turn snapping on or off with `setSnapEnabled(enabled)`.

| Setting | Values |
| --- | --- |
| `enabled` | Snapping starts off. Enabling it selects normal mode from the disabled state. An explicit `mode` takes priority over `enabled`. |
| `mode` | `normal` uses the target coordinate. `offset` uses an offset from eligible targets. `disabled` turns snapping off. |
| `targets` | `all` includes vertices and edges. `vertices` selects vertices only. The default is `all`. |
| `distance` | Search distance in screen pixels. The default is 12. |

`querySnapTarget(point, distance?, options?)` accepts `{ x, y }` or `[x, y]`
in screen pixels. It returns `null` or a result with `lngLat` and `type`.
When the result comes from a rendered reference layer, it includes a MapLibre
`feature`.

By default, a query considers stored features and the layers from
`snapQueryLayers`. Pass `options.layers` to query only those rendered layers.
Pass `excludeFeatureId` or `excludeFeatureIds` to skip particular IDs.
Use `snapMode` or `snapTargets` to override the editor's settings for one
query.
The per-query `shouldIncludeFeature` filter applies to reference features,
along with the constructor's `snapFilterFn`.

| Method | Behavior |
| --- | --- |
| `setSnapIndicator(lngLat, targetType?)` | Displays a snap marker at a location. |
| `clearSnapIndicator()` | Clears the snap marker. |
| `setGuideOptions(options)` | Sets axis guide enablement, pixel tolerance, or style. The style accepts a hex `color`, a `lineWidth` in pixels, and `solid`, `dashed`, or `dotted` as the `lineType`. |
| `setAxisGuidesEnabled(enabled)`, `setAxisGuideTolerance(tolerance)`, `setAxisGuideStyle(style)` | Change one part of the guide settings. `setAxisGuideStyle` returns the resulting style. |
| `setMeasurementOptions(options)` | Changes `showAngle`, `showEdgeLength`, or `edgeLengthUnit`. |
| `alignSelectedEdgeX()`, `alignSelectedEdgeY()` | Rotates the map so a selected Polygon or LineString edge appears vertical or horizontal, respectively. |

## Events

Use `draw.on(type, handler)` to subscribe. Pass the same handler to
`draw.off(type, handler)` to unsubscribe. All events include `type` and
`target`. The target is the attached MapLibre map, or `null` for an event
while the editor is detached.

| Event | Payload and timing |
| --- | --- |
| `draw.create` | `features` created by a drawing tool or a line split, or restored by undo or redo. An app call to `add()` returns IDs directly. |
| `draw.update` | Updated `features` and an `action`. Actions include `change_coordinates`, `move`, `resize`, `add_hole`, `delete_hole`, `undo`, and `redo`. |
| `draw.delete` | `features` removed by a delete operation. A line split reports deletion of the original feature before creation of the two new features. |
| `draw.selectionchange` | The `features` in the reported selection. |
| `draw.modechange` | The new `mode` and `previousMode`. |
| `draw.historychange` | `canUndo` and `canRedo` after history changes. |
| `draw.resizepreview` | `featureId` and the current `radiusMeters` as a circle resizes. The radius is `null` for rectangles. |
| `draw.error` | A `DrawErrorCode` when the editor rejects a hole or the line to extend is unavailable. |

For examples of using these methods together, see the [integration guide](integration.md).
