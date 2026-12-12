# Better Map Draw API reference

Import `GPISDraw` as the default export from `better-map-draw`.
`GPISDrawControl` is a named export. Type exports include `GPISDrawOptions`,
`DrawModeName`, `DrawModeOptions`, `DrawActionState`, `DrawActionChangeEvent`,
`DrawPlacement`, `FeatureId`, and `GPISDrawEventMap`.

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
| `keybindings` | `true` | Enables editor shortcuts and the Space placement marker on the focused map canvas. MapLibre's own shortcuts remain available when the editor leaves a key unclaimed. |
| `drawingCursor` | `'crosshair'` | CSS cursor for drawing, line continuation, Move, and Box select. Pass `false` to keep the map's cursor. |
| `selectionBuffer` | `5` | Sets the tolerance for mouse selection, Move anchors, and whole-feature drag starts in CSS pixels per side of the pointer. |
| `touchHitBuffer` | `16` | Sets the tolerance for touch selection, anchors and handles, edit drag starts, and line continuation endpoints in CSS pixels per side of the contact. |
| `singleFeatureMode` | `false` | Replaces stored features when you add a feature. Adding a collection leaves its last feature in the store. |
| `sharedVertexEditing` | `false` | Moves vertices with identical stored longitude and latitude together in `direct_select`. |
| `sourcePrefix` | Unique prefix per editor | Names the editor's sources and layers. Use a different prefix for each editor on a shared map. |
| `styles` | Built-in draw layers | Supplies the main draw layers. Pass MapLibre layer specifications without `source`. Better Map Draw sets the source and applies the editor prefix to the layer IDs. |
| `snapOptions` | Snapping off | Sets the snap mode, targets, distance, reference features, and grid. |
| `snapQueryLayers` | No reference layers | Returns the IDs of rendered MapLibre layers to include in snap queries. |
| `snapFilterFn` | Includes eligible reference features | Filters features from the named reference layers. |
| `guideOptions` | Guides off, 8 px tolerance | Sets axis guides and their color, line type, and width. |
| `measurementOptions` | Angles and edge lengths shown in supported modes, lengths in metres | Sets angle and edge-length labels. Length units are `cm`, `m`, and `km`. |
| `debug` | `false` | Enables Better Map Draw debug logs. |

## Features and selection

Better Map Draw checks for a feature under the click or tap first. On a miss, it
searches a square centered on that point. A drag can start on a selected
feature. During vertex editing, a mouse drag starts on a vertex if the
pointer hits it. For touch drags, Better Map Draw checks the nearest eligible
handle within the buffer before checking the feature body.
For either buffer, `0` requires a direct hit, finite negative values count as
`0`, and non-finite values use the default. If a tap hits both endpoints of
a line in `extend_line`, Better Map Draw chooses the nearer endpoint on screen.
Placement snapping uses `snapOptions.distance` for both clicks and taps.

Feature IDs are strings or numbers. A collection import reserves its explicit
IDs before assigning missing ones. Adding a feature with an existing ID
replaces that feature. The IDs `0`, `"0"`, and `""` are distinct.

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
| `canCombineSelectedPolygons()` | Checks whether the mode and selected feature types allow Combine polygons. |
| `combineSelectedPolygons()` | Combines the selected Polygons into one editable MultiPolygon. Returns the surviving ID or `null`. |
| `canMergeSelectedPolygons()` | Checks mode, selection count, shape tags, and two-dimensional coordinates for Merge polygons. |
| `mergeSelectedPolygons()` | Merges the selected areas and keeps the survivor selected. Returns its ID or `null`. |
| `mergePolygons(ids)` | Unions areas by exact ID, with or without a map. Returns the surviving ID or `null`. |
| `canCutSelectedPolygons()` | Checks for exactly two eligible polygons in `simple_select`. |
| `cutSelectedPolygons()` | Cuts the first selected feature using the second. Returns `true` if the subject changes. |
| `cutPolygon(subjectId, cutterId)` | Subtracts the cutter from the subject by exact ID, with or without a map. Returns `true` if the subject changes. |
| `canSplitSelectedPolygon()` | Checks for one eligible polygon and one eligible line in `simple_select`. |
| `splitSelectedPolygon()` | Splits the selected polygon, selects the two results, and returns the new ID or `null`. |
| `splitPolygon(subjectId, lineId)` | Splits the subject with the stored line by exact ID, with or without a map. Returns the new ID or `null`. |
| `transformSelectedFeatures(transform)` | Rotates and scales the `simple_select` selection as one edit. Returns `true` if any geometry changes. |
| `setFeatureProperty(id, key, value)` | Sets a property on an existing feature. |
| `trash()` | Deletes the selected features. |
| `undo()`, `redo()` | Restores or reapplies one completed edit. Returns `true` if it applies an edit. |
| `canUndo()`, `canRedo()` | Reports whether the editor can undo or redo an edit. |
| `clearHistory()` | Clears undo and redo history. The current features become the starting point for new edits. |
| `setSingleFeatureMode(enabled)` | Sets the replacement behavior for future additions and disables the Combine polygons and Merge polygons toolbar actions while enabled. |
| `getSingleFeatureMode()` | Reports the current single-feature setting. |
| `setSharedVertexEditing(enabled)` | Enables or disables shared vertex moves for subsequent gestures. Returns the editor. |
| `removeHole(id, index)` | Removes a hole from a Polygon or MultiPolygon. Returns `true` if it removes a hole. Hole indices start at zero and count across MultiPolygon parts in order. |
| `setHoleMarkers(id, selected?)` | Displays numbered hole markers for a feature. Pass `null` to hide them. The index for the selected marker starts at zero. |
| `splitLineAtPoint(id, lng, lat)` | While attached, replaces a LineString with two features at the nearest point on the line. Returns two new IDs or `null`. |

Treat returned features as read-only. Use `structuredClone()` if your app
needs to keep a copy or change the data outside the editor.

History holds up to 50 edits, including additions, deletions, property changes,
and completed geometry edits. Entries record the affected feature values and
positions needed to restore the collection. A change to feature values or
collection order clears redo. Failed edits and edits that leave both unchanged
preserve redo.

Undo and redo restore the collection order and exact feature IDs, including
the IDs generated by a line split. An attached editor in an editable mode
returns to selection.
On the map canvas in selection or vertex-edit mode, use Ctrl or Command + Z
to undo. Add Shift to redo, or use Ctrl + Y.

### Combine polygons

`canCombineSelectedPolygons()` requires `simple_select`, multi-feature mode,
and at least two selected IDs. Every ID must resolve to a `Polygon`. A
`shapeType` of `circle` or `rectangle` makes a Polygon ineligible.

`combineSelectedPolygons()` validates the stored coordinates. Each ring must
be simple, enclose an area, and close with identical ordinates. Topology uses
longitude and latitude. Holes must lie strictly inside their outer ring and be
disjoint from each other. The command rejects outer rings that overlap, touch,
or nest, even when one polygon lies inside a hole of another.

The first selected feature in collection order keeps its exact ID, position,
properties, and selection. Each polygon becomes one part in collection order.
The parts retain their winding, hole order, and all coordinate ordinates. The
new geometry contains only the `MultiPolygon` type and coordinates.

Combine adds one undo entry. Undo restores the inputs and their original
positions. Redo uses the same surviving ID. A rejected selection, invalid
geometry, or failed write returns `null` and preserves the collection,
selection, and redo history.

### Merge polygons

```ts
const survivingId = draw.mergePolygons(['parcel-a', 'parcel-b']);
```

Pass at least two distinct, existing IDs. IDs match exactly, so `0` and `'0'`
refer to different features. Each feature must be a Polygon or MultiPolygon
with valid rings and either no shape tag or `shapeType: 'polygon'`. Use two
finite ordinates per position and latitudes between −90° and 90°. Merge uses
stored longitude and latitude in degrees as planar coordinates. Put the
features in the same longitude world copy.

The union dissolves overlaps and shared edges. It preserves uncovered holes.
Areas that meet only at a point or are disjoint form separate parts. The
result is a Polygon for one part and a MultiPolygon for multiple parts.

The earliest input in collection order keeps its exact ID, position, and
properties. The edit removes the other inputs and deselects their IDs.
The **Merge polygons** toolbar action requires `simple_select`, multi-feature
mode, and at least two eligible selected features. It keeps the survivor
selected. The button checks coordinates and shape tags. The command validates
ring and part topology before committing.

One undo restores all the inputs and their original positions. Redo uses the
same surviving ID. Invalid inputs or failed writes return `null` and preserve
the collection, selection, and redo history.

### Cut a polygon

```ts
draw.cutPolygon('parcel', 'easement');
```

Pass two distinct, existing IDs. The number `0` and the string `'0'` address
different features. Each feature must be an ordinary Polygon or MultiPolygon
with no shape tag or `shapeType: 'polygon'`. Use two finite ordinates per
position and latitudes between −90° and 90°. The cut closes rings for validation.
It uses stored longitude and latitude as planar coordinates, so put both
features in the same longitude world copy.

A partial cut replaces the subject at its current collection position and
keeps its ID, properties, and selection. One remaining part becomes a Polygon.
Multiple remaining parts become a MultiPolygon. Full coverage deletes the
subject. The cutter stays in the collection in both cases. Undo restores the
original features in one step.

A cut returns `false` for invalid input, a failed write, or zero area overlap.
Disjoint features and features that only touch at a boundary have zero area
overlap. These cases preserve the original coordinates, selection, and redo.

The **Cut polygon** toolbar action requires exactly two eligible features in
`simple_select`. The first selected ID is the subject and the second is the
cutter. Eligibility checks the features and their rings. The cut determines
whether their covered areas overlap.

### Split a polygon

```ts
const rightId = draw.splitPolygon('parcel', 'survey-line');
```

Pass two distinct, existing IDs. The subject must be a Polygon or MultiPolygon
with valid rings and either no shape tag or `shapeType: 'polygon'`. The line
must be a LineString with exactly two distinct positions. Use two finite
ordinates per position and latitudes between −90° and 90°. The split uses
stored longitude and latitude as planar coordinates. Put both features in
the same longitude world copy.

The segment must span every interior interval of the straight line through
its endpoints. Endpoints can lie on the boundary. A segment that ends inside
a crossing, only touches an edge or vertex, or runs between separate parts
leaves the collection unchanged.

Facing from the first line position to the second, the left side keeps the
subject's ID, collection position, and properties. The right side appends
with a fresh ID and a copy of the subject's properties. Each side becomes a
Polygon for one part or a MultiPolygon for multiple parts. The line stays
in the collection. Undo restores the original subject in one step. Redo
restores the same new ID.

The method returns the right side's ID on success or `null` for an unchanged
split, invalid input, or a failed write. The **Split polygon** toolbar action
requires one eligible area and one eligible line in `simple_select`. You can
select them in either order. After a successful toolbar split, both results
are selected.

### Rotate and scale a selection

```ts
draw.transformSelectedFeatures({ pivot: [180, 0], rotationDegrees: 30, scale: 1.25 });
```

`GeometryTransform` takes a `pivot` in `[longitude, latitude]` degrees,
`rotationDegrees`, and a finite, positive `scale`. A positive angle turns
clockwise, so 90° turns east towards south. Use scale `1` for rotation alone
or angle `0` for scaling alone. The transform uses Web Mercator and is
independent of map bearing, pitch, and zoom. A scale of `2` doubles projected
distances from the pivot. Ground distances depend on latitude and may change
by a different factor.

The transform uses stored longitudes directly, including values outside
±180°. Choose a pivot longitude in the same world copy as the geometry.
For example, use `180` for a pivot between stored longitudes `179` and `181`.
The pivot and all input and output latitudes must be within the Web Mercator
limit of about ±85.05112878°. All position ordinates and the angle must be
finite.

The command supports ordinary GeoJSON geometry types, including MultiPolygons
and GeometryCollections. Features tagged with `shapeType: 'circle'` or
`shapeType: 'rectangle'` use their shape tools. Either tag anywhere in the
selection rejects the full transform. Each feature keeps its ID and properties.
The result preserves feature, part, ring, and position order, including ring
closure and trailing ordinates. Changed geometries drop their `bbox`.

A committed transform keeps the selection and adds one undo step. The
command returns `false` for an invalid selection, invalid input or output,
or unchanged coordinates. These cases preserve the selection and redo history.
An angle that is a multiple of 360 with scale `1` leaves coordinates unchanged.

## Modes

Call `changeMode(name, options?)` on an attached editor. Call `getMode()` to
read its current mode. The canvas needs focus for keyboard shortcuts.

| Command | Behavior |
| --- | --- |
| `finish(): boolean` | Attempts to commit a line, trace, line extension, polygon, or polygon hole. Returns `true` when it commits an edit. |
| `cancel(): boolean` | Returns `true` when it discards a draft or drag, or exits a tool. |
| `getActionState(): DrawActionState` | Returns `canFinish` and `canCancel`. Includes `placement` while a second pick is pending and `traceDirection` during ring review. Both flags are `false` while detached. |
| `reverseTrace(): boolean` | Switches the ring route under review and returns `true` when the route changes. |

The MapLibre toolbar's **Done** and **Cancel** buttons call `finish()` and
`cancel()`. The commands and buttons also work with `keybindings: false`.
A failed command returns `false` and leaves undo and redo history intact.

`canFinish` becomes `true` when the draft has enough placed vertices.
Finishing a polygon requires a simple ring with nonzero area. Repeated
clicks on the last or first vertex do not add a vertex. For a rectangle,
place two distinct corners and choose a third point off the first edge.
An invalid draft leaves stored features untouched, including in single-feature mode.
Finishing a polygon hole validates its ring. A rejected hole fires
`draw.error` and keeps the draft open.

In placement modes, the blue marker shows where a click places the next point.
When snapping finds a target, the yellow snap marker shows the placement.

| Mode | Options and interactions |
| --- | --- |
| `simple_select` | Click or tap a feature to select it. Pass optional `featureIds` to preselect features. Cmd-click on macOS or Ctrl-click on Windows and Linux toggles a feature. Drag a selected feature to move the group. |
| `move_features` | Uses the current selection. Click or tap an anchor on a selected feature, then click or tap its destination. All selected features move together and the editor returns to `simple_select`. An empty selection leaves the current mode in place. |
| `box_select` | Click or tap two opposite corners, or use an unmodified mouse drag. The drawn features that intersect the box replace the selection and the editor returns to `simple_select`. The first corner stays at its geographic location if the camera changes. Cancel or Escape exits the tool and preserves the selection. |
| `direct_select` | Pass `featureId` or `featureIds` to edit a line, polygon, or MultiPolygon. Drag a vertex or click or tap it and then place it at its destination. Drag the feature body to move the whole feature. |
| `draw_point` | Click or tap once to finish a point. |
| `draw_line_string` | Place at least two vertices, then choose **Done**, press Enter, or right-click to finish. |
| `draw_freehand_line` | Drag with an unmodified primary mouse press or one finger. Release to save one LineString and select it. A click or tap keeps the mode active. Cancel or Escape discards an active stroke or exits when idle. |
| `draw_trace_line` | Pick two anchors on the same reference path. Review the route, then choose **Done** or press Enter to save a LineString. |
| `extend_line` | Pass a LineString `featureId`. Click or tap either endpoint and place at least one new vertex. Pass `endpoint: 'start'` or `'end'` to choose the endpoint in code. Choose **Done**, press Enter, or right-click to finish. |
| `draw_polygon` | Place at least three vertices, then choose **Done**, press Enter, or right-click to finish. |
| `draw_rectangle` | Place the ends of the first edge. Place a point on the opposite edge to finish a rectangle. The result is a Polygon. Optional `angleTolerance` sets the angle tolerance in degrees. Pass `featureId` to make a rectangular hole in an existing Polygon. |
| `draw_circle` | Place the center, then the edge. Saves a 64-segment Polygon with `shapeType: 'circle'` and `circleRadiusMeters` in its properties. |
| `resize_shape` | Pass a circle or rectangle `featureId`. Drag the circle's edge handle or a rectangle corner, or click or tap the handle and then place it. The opposite rectangle corner stays fixed. The original holes must fit inside the resized shape. |
| `draw_hole` | Pass the `featureId` of an existing Polygon. Use the same finish actions as `draw_polygon` to add an interior ring. |
| `draw_circle_hole` | Pass the `featureId` of an existing Polygon. Place the center, then the edge. The circular interior ring must fit inside the Polygon and avoid its existing holes. |
| `static` | Displays stored features without interactive edits. |

Freehand line starts sampling at 3 CSS pixels from the press. It keeps the
first point, samples at least 3 CSS pixels apart, and keeps a release point
distinct from the last sample. The preview stays in a temporary canvas until
release. A successful stroke fires one `draw.create` and saves one undo entry.
The editor returns to `simple_select`, or to `direct_select` in single-feature
mode. Use `draw_line_string` for snapping and Space placement.

The optional `placement` field reports `move_destination`, `vertex_destination`,
`resize_destination`, `box_second_corner`, or `trace_end` after the first pick. A marker
shows the first pick on the map. The user can pan and pinch before the second
pick. Cancel or Escape clears the pick and any preview.

Move, vertex placement, and resize apply snapping at the chosen destination
and save a geometry change as one undo entry. Box select changes the selection
only. A whole-feature move keeps the feature IDs, properties, rings, and parts.
If any coordinate would become non-finite or exceed ±90° latitude, the entire
selection stays in place and the editor records no undo step.
Canceling a hole draft returns to editing the parent polygon.

A single finger can drag a selected feature or an edit handle. Lift to
commit the change as one undo entry. A stationary tap follows the mode's tap
behavior. Adding a second finger discards the edit preview and hands the
gesture to MapLibre. Lift all fingers before starting another edit.

If MapLibre's box zoom is enabled, Shift-drag zooms the map in
`simple_select`, `box_select`, `move_features`, `direct_select`, and `resize_shape`.

If the circle radius reaches a pole, choose a closer edge.

Better Map Draw derives the centers of circles and circular holes from their rings.
Each center appears as a marker and serves as a point target when snapping is
enabled. Imported circles use the same calculation and discard the former
`circleCenter` property. Custom draw layers can style the marker with
`meta: 'circle-center'`.

### Shared vertex moves

Set `sharedVertexEditing: true` at construction or call
`setSharedVertexEditing(true)` to move shared vertices in `direct_select`.
When a move starts, Better Map Draw finds existing vertices with exactly the same
stored longitude and latitude in editable LineStrings, Polygons, and
MultiPolygons. Longitudes that differ by 360 degrees identify separate
vertices. Each vertex keeps its own trailing ordinates, and a ring's closing
coordinate moves with its first vertex.

The option applies to mouse and touch drags, two-pick vertex placement, and
keyboard nudges of a specific vertex. It applies only to existing vertex
moves. Circle and rectangle handles use the shape resize tool. App reference
features remain available as read-only snap targets.

Pointer moves resolve one destination using the selected vertex's guides
and snapping. The participating feature IDs are excluded from snap queries.
Keyboard nudges use the selected vertex's screen position and bypass guides
and snapping.

All affected features preview together while `get()` and `getAll()` return
the stored geometries. A successful move saves one undo entry and emits one
`draw.update` with action `change_coordinates` and the updated features in
collection order. If a participating feature's geometry changes before
commit, the move is discarded.

### Trace boundary

Trace picks use a flat Web Mercator map without terrain. The search uses
`snapDistance` in CSS pixels for unmodified primary clicks, one-finger taps,
and Space on the focused canvas. It ranks vertices and segments by screen
distance with the same preference for vertices as normal snapping. Trace
uses this search with any general snap mode or target setting.

The first anchor locks a complete `LineString`, `MultiLineString` member,
or individual exterior or interior ring of a `Polygon` or `MultiPolygon`.
Eligible paths come from the store and the current `referenceFeatures`
snapshot. Stored paths win exact ranking ties. The second pick searches only
the locked path. Rendered tile fragments, grid nodes, and computed crossings
are excluded from trace lookup.

The saved coordinates follow the order of the picks and retain the source
longitude world. A segment from `179` to `181` stays continuous through
`180`. The trace keeps the exact source vertices and intervening positions.
For an anchor inside a segment, it resolves the screen hit in Web Mercator
and interpolates the trailing ordinates present at both endpoints.
Zero-length segments are skipped in the search, and coincident picks leave
`trace_end` pending.

A ring starts with the shorter Web Mercator arc. Equal lengths use forward
stored order. During review `traceDirection` is `'forward'` or `'reverse'`.
The **Other route** button calls `reverseTrace()` to switch arcs while keeping
both anchors fixed. A line has one route and omits `traceDirection`.

The preview survives pan, pinch, and style replacement while the source is
valid. A stored source is locked by its typed ID, feature and geometry
identity, and path positions. An app reference is locked by the collection
snapshot and its feature and path slots. Editing the locked path, replacing
or deleting the stored source, or replacing or clearing the locked app
snapshot discards the draft and fires one `draw.error` with code
`trace_source_changed`. Finishing saves the reviewed line in one undo entry,
including any single-feature replacement.

### Canvas keyboard shortcuts

| Key | Action |
| --- | --- |
| Space | Places at the center marker while drawing or picking a position. In `simple_select`, selects a feature under the marker. |
| `]` or `[` | Selects the next or previous handle on a single selected feature. From `simple_select`, this opens vertex editing for a line or polygon, or resize for a circle or rectangle. |
| Arrows | Nudges the selected feature, group, or chosen handle by 1 CSS pixel. Shift+arrow steps 10 CSS pixels. With no edit target, MapLibre handles the arrow keys. |
| Enter | Runs `finish()` when the editor can finish. |
| Escape | Cancels the current edit or exits handle editing. In `simple_select`, clears the selection when no drag is active. |

A whole-feature nudge uses the first selected feature with coordinates as
its anchor. It uses the circle's center for a circle and the first position
for other geometries. The group shares the resulting geographic offset.
Handle nudges use the handle's projected position. Nudges bypass pointer
snapping and axis guides. A successful nudge emits one `draw.update` and
creates one undo entry. Rejected nudges and held-key repeats leave geometry
and history as they were.

## Snapping, guides, and measurements

Set `snapOptions` at construction or call `setSnapOptions(options)` to change
the snap settings. You can also set the mode
with `setSnapMode(mode)`, the candidates with `setSnapTargets(targets)`, or
turn snapping on or off with `setSnapEnabled(enabled)`.

| Setting | Values |
| --- | --- |
| `enabled` | Snapping starts off. Enabling it selects normal mode from the disabled state. An explicit `mode` takes priority over `enabled`. |
| `mode` | `normal` uses the target coordinate. `offset` uses an offset from eligible targets. `disabled` turns snapping off. |
| `targets` | For feature snaps, `all` includes vertices, edges, and enabled intersections. `vertices` selects vertices only. The default is `all`. |
| `distance` | Search radius in CSS pixels. The default is 12. |
| `intersections` | Includes proper segment crossings in `normal` mode with `targets: 'all'`. The default is `false`. |
| `grid` | A `SnapGridOptions` object with `spacingMeters` and an optional `origin`. Pass `null` to clear the grid. The default is `null`. |
| `referenceFeatures` | A GeoJSON `FeatureCollection` for snap queries and tracing. Pass `null` to clear it. The default is `null`. |

Better Map Draw takes a snapshot of `referenceFeatures` at construction and whenever
you pass a collection to `setSnapOptions()`. Each collection replaces the
previous one. Omit the option to keep the current collection. You can set it
before attaching to a map, and it persists across detachments and style changes.

App-provided references are available only to snapping. Feature storage,
selection, the drawing sources, and edit history use the editable data. GPIS
Draw skips features with `null` geometry and checks the parts of multipart
geometries and `GeometryCollection` members. Use longitude and latitude in
degrees in the same world copy as the drawing. Better Map Draw projects the
coordinates as supplied. In `normal` mode, a vertex match returns the exact
longitude and latitude from the reference. Edge matches use the nearest point
on the projected segment. `offset` mode applies the same screen-pixel offset
rules as for other snap targets.

When `intersections` is enabled, Better Map Draw finds crossings in the interior of
both projected segments. Shared endpoints and collinear overlaps use vertex
and edge snapping. Within the radius, the nearest crossing takes priority over
edge projections. A vertex at the same distance or closer wins. An intersection
match returns `type: 'intersection'` and the unprojected crossing coordinate.
The snap marker shows `I` when the map style supplies glyphs.

Grid spacing is a finite, positive number in EPSG:3857 projected metres.
The origin is a `[longitude, latitude]` pair in degrees and defaults to `[0, 0]`.
Better Map Draw copies the configuration. Omitting `grid` or passing an invalid
configuration keeps the current grid.

In normal mode, a grid node can win with either target setting when no feature
snap qualifies. Better Map Draw finds the nearest node in Web Mercator in the
pointer's continuous longitude world. It accepts the node within `distance`
CSS pixels after projecting it back to the map. Both the pointer and the
node must lie within the Web Mercator latitude limit (about ±85.051129°).
A grid match returns `type: 'grid'` and the snap marker shows `G` when the
map style supplies glyphs.

`querySnapTarget(point, distance?, options?)` accepts `{ x, y }` or `[x, y]`
in screen pixels. It returns `null` or a result with `lngLat` and `type`.
A vertex or edge match from a rendered reference layer includes its MapLibre
`feature`. Intersection and grid results have no `feature`.

By default, a query considers stored features, `referenceFeatures`, and the
layers from `snapQueryLayers`. Equal scores favor stored features first, then
app-provided references, then rendered layers. Pass `options.layers` to query
only those rendered layers. An empty list or a list of missing layers returns
`null`. Pass `excludeFeatureId` or `excludeFeatureIds` to skip IDs in any
candidate source. IDs match by value and type.
Use `snapMode` or `snapTargets` to override the editor's settings for one
query.
The per-query `shouldIncludeFeature` filter and the constructor's `snapFilterFn`
receive only features from rendered MapLibre layers.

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
| `draw.create` | `features` created by a drawing tool, a line split, or a polygon split, or restored by undo or redo. An app call to `add()` returns IDs directly. |
| `draw.update` | Updated `features` and an `action`. Actions include `change_coordinates`, `move`, `resize`, `add_hole`, `delete_hole`, `combine_polygons`, `merge_polygons`, `cut_polygon`, `split_polygon`, `transform`, `undo`, and `redo`. |
| `draw.delete` | `features` removed by a delete operation, a single-feature replacement, a line split, Combine polygons, or full coverage by a polygon cut. Undo and redo also report removed features. |
| `draw.selectionchange` | The `features` in the reported selection. |
| `draw.singlefeaturemodechange` | The new `singleFeatureMode` value when `setSingleFeatureMode()` changes it. |
| `draw.modechange` | The new `mode` and `previousMode`. |
| `draw.actionchange` | The current `canFinish`, `canCancel`, `placement`, and `traceDirection` whenever any of them changes. |
| `draw.historychange` | `canUndo` and `canRedo` after history changes. |
| `draw.resizepreview` | `featureId` and the current `radiusMeters` as a circle resizes. The radius is `null` for rectangles. |
| `draw.error` | A `DrawErrorCode` when the editor rejects a hole, the line to extend is unavailable, or the locked trace source changes. |

Grouped deletions, single-feature replacements, and line splits publish events
after the edit commits. Each deletion handler sees the full result in
`getAll()`. A single-feature collection addition still reports each removal
in input order. A line split publishes `draw.delete` before `draw.create`, and
both handlers see the two new features. The editor clears the selected edge
after commit if its feature was deleted.

Combine polygons publishes one `draw.delete` with the removed Polygons in
collection order, then one `draw.update` with the survivor and the action
`combine_polygons`. Both handlers see the completed edit in `getAll()`.

Merge polygons publishes one `draw.delete` with the removed originals in
collection order, then one `draw.update` with the survivor and the action
`merge_polygons`. Both handlers see the committed collection and selection.

A partial cut publishes one `draw.update` with action `cut_polygon` and the
updated subject. Full coverage publishes one `draw.delete` with the removed
subject. The handler sees the completed edit in `getAll()`.

A polygon split publishes `draw.update` with the left side and action
`split_polygon`, then `draw.create` with the right side. Both handlers see
the completed edit in `getAll()`.

A numeric transform publishes one `draw.update` with action `transform`
and the changed features in collection order. The handler sees the completed
edit in `getAll()`.

Undo and redo publish `draw.delete`, `draw.create`, and `draw.update` in that
sequence when each applies. Deletion payloads follow the collection order
before replay. Creation and update payloads follow the restored order.

For `add()`, `delete()`, `deleteAll()`, `setFeatureProperty()`, line splits,
polygon combines, polygon cuts, and numeric transforms, `draw.historychange` follows the
other notifications. Calls to `canUndo()` and `canRedo()` already reflect the
new history during those notifications. If a write fails, the previous features,
selection, and history stay in place.

The editor logs exceptions from MapLibre event delivery and continues with
handlers registered through `draw.on()`.

For examples of using these methods together, see the [integration guide](integration.md).
