# Use Better Map Draw in an app

The app provides the map, its business rules, and storage. Better Map Draw manages
the features you give it, the drawing tools, and the editor's map layers.

## Attach and remove the editor

If your app provides the toolbar, create a `GPISDraw` instance and call
`draw.addTo(map)`. You can attach while the map style is loading. Call
`draw.remove()` when the app closes the editor. This removes the editor's
layers and input listeners. The editor keeps its GeoJSON and event handlers.

If your app offers drawing buttons, call `draw.changeMode(mode)` from the
button handler. Then call `map.getCanvas().focus()` to send drawing shortcuts
to the map.

### Add the MapLibre toolbar

Pass a detached editor to `GPISDrawControl`. The toolbar has Point, Line,
Freehand line, Polygon, Rectangle, Circle, Box select, Move, Combine polygons,
Merge polygons, Cut polygon, Split polygon, Done, Cancel, and Delete buttons.

```ts
import type { Map } from 'maplibre-gl';
import GPISDraw, { GPISDrawControl } from 'better-map-draw';

export function mountToolbar(map: Map) {
	const draw = new GPISDraw();
	const control = new GPISDrawControl(draw);
	map.addControl(control, 'top-left');
	return { draw, remove: () => map.removeControl(control) };
}
```

Choose the active tool again to return to selection. Remove the toolbar with
`map.removeControl(control)` to detach its editor.

### Add Done and Cancel to your toolbar

Use two native buttons with `type="button"`. Set their initial disabled state
with `getActionState()` and update it on `draw.actionchange`. These buttons
work when you disable the editor's keyboard shortcuts.

```ts
import type { Map } from 'maplibre-gl';
import type GPISDraw from 'better-map-draw';

export function bindDrawActions(draw: GPISDraw, map: Map, done: HTMLButtonElement, cancel: HTMLButtonElement) {
	const sync = () => {
		const { canFinish, canCancel } = draw.getActionState();
		done.disabled = !canFinish;
		cancel.disabled = !canCancel;
	};
	const finish = () => {
		draw.finish();
		map.getCanvas().focus();
	};
	const discard = () => {
		draw.cancel();
		map.getCanvas().focus();
	};
	done.addEventListener('click', finish);
	cancel.addEventListener('click', discard);
	draw.on('draw.actionchange', sync);
	sync();

	return () => {
		draw.off('draw.actionchange', sync);
		done.removeEventListener('click', finish);
		cancel.removeEventListener('click', discard);
	};
}
```

**Done** saves a line, line extension, polygon, or polygon hole after you
place enough vertices. It also saves a reviewed trace. Points, rectangles,
circles, and circular holes save on the final placement.

On a touch screen, tap with one finger to place points and vertices or to
select features. Pan and pinch as usual while a draft is open. Use **Done**
or **Cancel** to finish or discard the draft. A long press leaves it open.

### Draw a freehand line

Choose **Freehand line** or call `draw.changeMode('draw_freehand_line')`.
Drag with the primary mouse button and no modifiers, or drag with one finger.
Release to save and select the line. A click or tap leaves the tool ready
for another stroke.

Press Escape or call `draw.cancel()` during a stroke to discard it and keep
the tool active. Use **Cancel** or Escape between strokes to return to
selection. To switch from a touch stroke to panning or zooming, put down a
second finger and pinch. Lift both fingers before starting a new stroke.
Use **Line** to place vertices with the keyboard.

### Trace a boundary

Use a flat Web Mercator map. To trace app data, pass the complete GeoJSON
collection in `snapOptions.referenceFeatures`. You can also trace paths
already in the editor's store. A polygon's shell and each hole are separate
paths. Set `snapOptions.distance` to adjust the pick radius in CSS pixels.

1. Choose **Trace boundary** or call `draw.changeMode('draw_trace_line')`.
2. Click or tap near the start of the route. With the canvas focused, pan the
   path under the center marker and press Space.
3. Pick the end on the same path. You can pan or pinch between picks.
4. Review the highlighted line. For a ring, choose **Other route** to switch
   to the other arc.
5. Choose **Done** or press Enter to save the preview. Choose **Cancel** or
   press Escape to discard it.

In a custom toolbar, show **Other route** when `getActionState().traceDirection`
is present and call `draw.reverseTrace()` when the user chooses it. Update
the button on `draw.actionchange`. Switching styles keeps the draft while
the complete source stays valid. [Trace API and source rules](api.md#trace-boundary)

## Add an app-owned mode

Give `GPISDraw` a type that maps your mode names to their activation options.
Use `undefined` for a mode that takes no options. Built-in names are reserved.

```ts
import type { Map } from 'maplibre-gl';
import GPISDraw from 'better-map-draw';

type AppModes = {
	place_label: { id: string; label: string };
};

export function mountLabelTool(map: Map) {
	const draw = new GPISDraw<AppModes>({
		modes: {
			place_label({ map, options, onCleanup }) {
				const canvas = map.getCanvas();
				onCleanup(() => canvas.classList.remove('placing-label'));
				canvas.classList.add('placing-label');
				return {
					onClick({ lngLat }) {
						draw.add({
							type: 'Feature',
							id: options.id,
							properties: { label: options.label },
							geometry: { type: 'Point', coordinates: [lngLat.lng, lngLat.lat] },
						});
						draw.changeMode('simple_select');
					},
				};
			},
		},
	});
	draw.addTo(map);
	return {
		draw,
		start: (options: AppModes['place_label']) => draw.changeMode('place_label', options),
	};
}
```

The editor calls the factory on every activation, including when you select
the same mode again. Keep draft state in the factory closure and call public
editor commands for edits. In this example, `draw.add()` records one undo step.
The app owns its MapLibre layers, business rules, and persistence.

`onClick` receives mouse clicks and touch taps. Keyboard callbacks use the
editor's `keybindings` option and run on the focused map canvas. Read the
current measurement settings in `measurements` and use
`onMeasurementOptionsChange` to receive updates.

Register cleanup as you acquire resources. The editor runs cleanup functions
in reverse order when you change modes, detach, or throw from a factory.
On a setup error, `changeMode()` restores `simple_select` and throws the error.
Reattaching also starts in `simple_select`.

## Load and edit GeoJSON

Give `draw.add()` a GeoJSON feature or feature collection. The method returns
the feature IDs. Use those IDs to select or edit the features.

```ts
import type { FeatureCollection } from 'geojson';
import type GPISDraw from 'better-map-draw';

export function loadAndSelect(draw: GPISDraw, collection: FeatureCollection) {
	const ids = draw.add(collection);
	draw.select(ids);
	return ids;
}
```

- To move a feature, select it and drag its body. Release the pointer to save
  the move. Press Escape during the drag to keep the original coordinates.
- To edit individual vertices, call
  `draw.changeMode('direct_select', { featureId })` on a line, polygon, or
  existing MultiPolygon. Drag a vertex handle, or click or tap the handle
  and then its destination.
- To move coincident vertices together, enable **Move shared vertices** in
  the demo or call `draw.setSharedVertexEditing(true)`. Drag or place an
  existing vertex, or select its handle and nudge it with the arrow keys.
  Vertices that share the same stored longitude and latitude move together
  in one undo step. [Shared vertex moves](api.md#shared-vertex-moves)
- To continue an existing line, call `draw.changeMode('extend_line', { featureId })`.
  Click either endpoint, then add at least one vertex. Choose **Done** or press
  Enter to save the extension.
- To draw a circle, call `draw.changeMode('draw_circle')`. Click the center.
  Move the pointer to preview the radius, then click the edge. Better Map Draw
  saves a GeoJSON Polygon and shows its center on the map. Enable snapping
  to use the center as a placement target. To change the radius, enter
  `draw.changeMode('resize_shape', { featureId })`. Drag the circle's edge
  handle or a rectangle corner. You can also click or tap the handle and
  then its destination.
- To draw a polygon hole, call
  `draw.changeMode('draw_hole', { featureId })`. Click at least three vertices
  strictly inside the outer ring, away from existing holes. Choose **Done**
  or press Enter to finish. Choose **Cancel** to return to the parent polygon.
- To draw a circular hole, call `draw.changeMode('draw_circle_hole', { featureId })`.
  Click the center, then click the edge. Keep the circle inside the outer ring
  and clear of other holes.
- To remove a hole, call `draw.removeHole(featureId, index)`. The first hole
  has index `0`. For a MultiPolygon, count holes across its parts in order.

On a touch screen, tap to select, then drag the selected feature, vertex,
or resize handle with one finger. Lift to save the edit. Start on empty map
space or an unselected feature to pan the map. To discard an edit preview
and pinch the map, put down a second finger. Lift both fingers before you
start another edit.

### Select and move a group

In `simple_select`, hold Cmd on macOS or Ctrl on Windows and Linux and click
each feature you want to select. Click a selected feature with the same key
to remove it from the group.

To select by area, choose **Box select** in the MapLibre toolbar. From your
own toolbar, call `draw.changeMode('box_select')`. Drag a box across the map
with no modifier key, or click or tap two opposite corners. The drawn
features that intersect the box replace the selection. The editor returns
to `simple_select`. Shift-drag uses MapLibre's box zoom when enabled.

For an irregular area, choose **Lasso select** or call
`draw.changeMode('lasso_select')`. Drag with one finger or the primary
mouse button with no modifier keys. The preview shows the closing edge as
you trace. Release to select. The loop needs at least three distinct points,
an enclosed area, and a boundary that never crosses or touches itself.

The lasso checks the stored geometry of features rendered in its bounding
rectangle. It projects each part and its world copies into screen space
and joins the projected vertices with straight segments. Points on or
inside the loop count. Lines, filled polygon areas, and ring boundaries
count if they intersect or touch the loop's enclosed area. A loop inside
a hole selects the polygon only if it touches the hole's rim.

A completed loop replaces the selection in collection order and returns to
`simple_select`. A loop with no hits clears the selection. Undo still
targets the last feature edit. If the loop is too short, invalid, or the
rendered query fails, you can try again with the current selection.

Press Escape or choose **Cancel** during a stroke to discard the trace.
Between strokes, either action returns to selection. To pinch during a
touch stroke, add a second finger to discard the trace and then pinch.
Use **Box select** to select an area with the keyboard.

To move the selection, choose **Move** or call `draw.changeMode('move_features')`.
Click or tap an anchor on any selected feature, then click or tap its
destination. You can also drag any selected feature to move the group.
A completed move creates one undo entry.

Pan or pinch between picks as needed. Choose **Cancel** or press Escape to
clear the first pick. To display the next step in your own toolbar, read
`getActionState().placement` and subscribe to `draw.actionchange`. Listen
for `draw.selectionchange` to enable **Move** when there is a selection.
To delete the group, press Delete in selection mode or call `draw.trash()`.

### Combine separate polygons

Select two or more ordinary polygons with **Box select** or Ctrl-click on
Windows and Linux or Cmd-click on macOS. On a touch screen, tap both corners
with **Box select**. In multi-feature mode, choose **Combine polygons** to
keep the group as one editable MultiPolygon. Circle and rectangle tags make
the whole selection ineligible.

For your own toolbar, use `draw.canCombineSelectedPolygons()` to set the
button's enabled state and call `draw.combineSelectedPolygons()` on activation.
Refresh the button on `draw.modechange`, `draw.selectionchange`,
`draw.singlefeaturemodechange`, and `draw.historychange`. The eligibility
check reads the selection. The command validates rings and holes, and returns
`null` if the geometry fails validation. Leave a gap between the outer rings.

The first selected polygon in collection order supplies the combined feature's
ID, position, and properties. Its part comes first. To edit vertices in any
part, click or tap the combined feature. One Undo restores the originals.
See [Combine polygons in the API reference](api.md#combine-polygons).

### Merge polygons

In multi-feature mode, select at least two ordinary area features in **Select**
or with **Box select**. Choose **Merge polygons** to union the covered area.
The earliest input in collection order keeps its ID and stays selected.

For a custom toolbar, enable the button with `draw.canMergeSelectedPolygons()`
and call `draw.mergeSelectedPolygons()` on activation. See
[Merge polygons in the API reference](api.md#merge-polygons).

### Cut a polygon

In **Select**, Ctrl-click on Windows and Linux or Cmd-click on macOS to
select the subject first and the cutter second. You can also use **Box
select** to pick the pair. Check the IDs shown with **Cut polygon** before
choosing it. The second feature stays in the collection.

For a custom toolbar, enable the button with `draw.canCutSelectedPolygons()`
and call `draw.cutSelectedPolygons()` on activation. To set the order from
your app, pass `[subjectId, cutterId]` to `draw.select()` in `simple_select`.
See [Cut a polygon in the API reference](api.md#cut-a-polygon).

### Split a polygon

Draw a line with two points that spans every interior crossing of the polygon.
The line can begin or end at the polygon boundary. In **Select**, pick the
polygon and line in either order with Ctrl-click on Windows and Linux or
Cmd-click on macOS. You can also pick the pair with **Box select**.
Choose **Split polygon** to split the area and select both results.

For a custom toolbar, enable the button with `draw.canSplitSelectedPolygon()`
and call `draw.splitSelectedPolygon()` on activation. The polygon on the left
as you face along the line keeps the original ID. The polygon on the right
gets a new ID. See [Split a polygon in the API reference](api.md#split-a-polygon).

### Draw and edit with the keyboard

1. Tab to the map canvas, or activate a tool in the MapLibre toolbar to
   focus the canvas automatically.
2. Press Space to place at the center marker. Pan with the arrow keys to
   reach the next position. Drawing uses the tool's snap settings. Press
   Enter or choose **Done** when the tool is ready. Press Escape or choose
   **Cancel** to discard the draft.
3. In **Select**, pan a feature under the center marker and press Space to
   select it. In **Box select**, press Space at each of two opposite corners
   to select a group.
4. Use the arrow keys to move the selection in 1 CSS pixel steps. Hold
   Shift for 10 CSS pixel steps. With one feature selected, press `]` or
   `[` to choose the next or previous vertex or resize handle. The chosen
   handle turns orange with the default styles. Arrow keys now move that handle.
5. Press Escape to return from a handle to the feature selection. Press
   Escape in **Select** to clear the selection and use the arrows to pan again.

Each successful nudge saves one undo entry. Cmd+Z on macOS or Ctrl+Z on
Windows and Linux undoes the last edit. Add Shift to redo it.

### Adjust the selection buffer

Set `selectionBuffer` when you create the editor to control how close the
mouse needs to be to select a feature or start moving it. The default is
5 CSS pixels per side, which gives a 10 × 10 px square. For a 3 × 3 px
square, use `new GPISDraw({ selectionBuffer: 1.5 })`.

Set `touchHitBuffer` to adjust how close a finger needs to be to select a
feature, pick an edit handle or anchor, or choose a line continuation endpoint. It
defaults to 16 CSS pixels per side. Set `snapOptions.distance` to adjust
how close a placement needs to be to snap.

## Save drawing and editing changes

After you load saved GeoJSON with `draw.add()`, call `draw.clearHistory()`
to start a new editing history. Call `draw.undo()` or `draw.redo()` from your
toolbar. Subscribe to `draw.historychange` to refresh the buttons.

Subscribe to `draw.create`, `draw.update`, and `draw.delete` for drawing and
editing changes. Read `draw.getAll()` to save a feature collection. Copy the
collection if your app needs a snapshot for later use.

A line split calls the save handler for `draw.delete` and then `draw.create`.
Combine polygons calls it for `draw.delete` and then `draw.update` with
action `combine_polygons`. Merge polygons uses the same sequence with action
`merge_polygons`. Split polygon calls it for `draw.update` with
action `split_polygon` and then `draw.create`. Both notifications for each
command read the completed result from `getAll()`.

```ts
import type { FeatureCollection } from 'geojson';
import type GPISDraw from 'better-map-draw';

export function watchEdits(
	draw: GPISDraw,
	save: (collection: FeatureCollection) => void,
) {
	const saveEdits = () => save(structuredClone(draw.getAll()));
	draw.on('draw.create', saveEdits);
	draw.on('draw.update', saveEdits);
	draw.on('draw.delete', saveEdits);

	return () => {
		draw.off('draw.create', saveEdits);
		draw.off('draw.update', saveEdits);
		draw.off('draw.delete', saveEdits);
	};
}
```

When your app calls `add()` or `setFeatureProperty()`, handle the save in the
same code that makes the change. A completed whole-feature move emits one
`draw.update` with action `move`.

## Snap to your app's reference data

### Snap to a GeoJSON collection

Pass `referenceFeatures` when your app has a GeoJSON collection to use for
snapping. The collection can be independent of the map style.

```ts
import type { FeatureCollection, Geometry } from 'geojson';
import type { Map } from 'maplibre-gl';
import GPISDraw from 'better-map-draw';

export function attachReferenceEditor(map: Map, referenceFeatures: FeatureCollection<Geometry | null>) {
	return new GPISDraw({
		snapOptions: { enabled: true, targets: 'vertices', referenceFeatures },
	}).addTo(map);
}
```

Supply longitude and latitude in the same world copy as your editable features.
Normal mode uses the supplied longitude and latitude for vertex snaps. Set
`targets: 'all'` to include edges, or `mode: 'offset'` to snap at a screen-pixel
offset from a target.

Better Map Draw copies the collection when you configure it. To update the targets,
call `draw.setSnapOptions({ referenceFeatures: nextCollection })`. Pass
`{ referenceFeatures: null }` to clear them. The collection persists across
style changes and reattachments. Add editable features with `draw.add()`.

### Snap to rendered layers

Enable snapping in `snapOptions`. To include reference data, return the
MapLibre **layer IDs** from `snapQueryLayers`. The app owns those layers.
Better Map Draw reads them as snap targets and edits the features in its own store.

```ts
import type { Map } from 'maplibre-gl';
import GPISDraw from 'better-map-draw';

export function attachSnappingEditor(map: Map) {
	return new GPISDraw({
		snapOptions: { enabled: true, targets: 'vertices', distance: 12 },
		snapQueryLayers: () => ['reference-points', 'reference-lines'],
	}).addTo(map);
}
```

Use `targets: 'all'` to include edges. The snap distance is in screen
pixels. When the current style omits a reference layer, Better Map Draw skips
that layer. To turn snapping off, call
`draw.setSnapOptions({ enabled: false })`.

In normal mode with `targets: 'all'`, call
`draw.setSnapOptions({ intersections: true })` to snap to segment crossings.
A crossing can use edges from your editable drawings, a GeoJSON reference
collection, or rendered layers. The snap marker shows `I` on styles with glyphs.

## Snap to a projected grid

Set `grid` in `snapOptions` at construction or update it on the editor.

```ts
draw.setSnapOptions({ mode: 'normal', grid: { spacingMeters: 50, origin: [0, 0] } });
```

`spacingMeters` is the spacing in EPSG:3857 projected metres. You can omit
`origin` to use `[0, 0]`. The grid applies in normal mode with either target
setting. If no feature snap is available, the nearest grid node can snap
within the same CSS-pixel radius. Pass `{ grid: null }` to clear the grid.

## Switch styles and share a map

Call `map.setStyle()` as usual. Better Map Draw restores its drawing, selection,
and overlays when the new style is ready. The app supplies its own layers
in the new style.

Every editor gets its own layer and source IDs. If you supply a
`sourcePrefix`, choose a different prefix for each editor on the map. Use
`draw.changeMode('static')` for an editor that should display features while
another editor handles input.

The built-in measurement, hole, and snap labels use `Roboto Regular`. To
display those labels, use a map style whose glyph endpoint serves that font.
The editor can draw with a glyph-free style.

Look up options, modes, and event payloads in the [API reference](api.md).
