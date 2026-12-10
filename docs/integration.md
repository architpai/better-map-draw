# Use GPIS Draw in an app

The app provides the map, its business rules, and storage. GPIS Draw manages
the features you give it, the drawing tools, and the editor's map layers.

## Attach and remove the editor

If your app provides the toolbar, create a `GPISDraw` instance and call
`draw.addTo(map)`. You can attach while the map style is loading. Call
`draw.remove()` when the app closes the editor. This removes the editor's
layers and input listeners. The editor keeps its GeoJSON and event handlers.

If your app offers drawing buttons, call `draw.changeMode(mode)` from the
button handler. Then call `map.getCanvas().focus()` so Enter and Escape go to
the map.

### Add the MapLibre toolbar

Pass a detached editor to `GPISDrawControl`. The toolbar has Point, Line,
Polygon, Rectangle, Circle, and Delete buttons.

```ts
import type { Map } from 'maplibre-gl';
import GPISDraw, { GPISDrawControl } from 'gpis-draw-lib_exp';

export function mountToolbar(map: Map) {
	const draw = new GPISDraw();
	const control = new GPISDrawControl(draw);
	map.addControl(control, 'top-left');
	return { draw, remove: () => map.removeControl(control) };
}
```

Choose the active tool again to return to selection. Remove the toolbar with
`map.removeControl(control)` to detach its editor.

## Load and edit GeoJSON

Give `draw.add()` a GeoJSON feature or feature collection. The method returns
the feature IDs. Use those IDs to select or edit the features.

```ts
import type { FeatureCollection } from 'geojson';
import type GPISDraw from 'gpis-draw-lib_exp';

export function loadAndSelect(draw: GPISDraw, collection: FeatureCollection) {
	const ids = draw.add(collection);
	draw.select(ids);
	return ids;
}
```

- To move a feature, select it and drag its body. Release the mouse to save
  the move. Press Escape during the drag to keep the original coordinates.
- To move or delete several features, enter `simple_select`. Shift-click
  features to add or remove them. Shift-drag a box to replace the selection.
  Drag any selected feature to move the group. Press Delete to delete it.
- To edit individual vertices, call
  `draw.changeMode('direct_select', { featureId })` on a line, polygon, or
  existing MultiPolygon. Drag a vertex handle.
- To continue an existing line, call `draw.changeMode('extend_line', { featureId })`.
  Click either endpoint, then add vertices. Press Enter to save the extension.
- To draw a circle, call `draw.changeMode('draw_circle')`. Click the center.
  Move the pointer to preview the radius, then click the edge. GPIS Draw
  saves a GeoJSON Polygon. To change its radius, enter
  `draw.changeMode('resize_shape', { featureId })`. Drag the edge handle.
  For a rectangle, enter the same mode and drag a corner.
- To draw a polygon hole, call
  `draw.changeMode('draw_hole', { featureId })`. Click at least three vertices
  strictly inside the outer ring, away from existing holes. Press Enter to
  finish.
- To draw a circular hole, call `draw.changeMode('draw_circle_hole', { featureId })`.
  Click the center, then click the edge. Keep the circle inside the outer ring
  and clear of other holes.
- To remove a hole, call `draw.removeHole(featureId, index)`. The first hole
  has index `0`. For a MultiPolygon, count holes across its parts in order.

### Adjust the selection buffer

Set `selectionBuffer` when you create the editor to control how close the
pointer needs to be to select a feature or start moving it. The default is
5 CSS pixels per side, which gives a 10 × 10 px square. For a 3 × 3 px
square, use `new GPISDraw({ selectionBuffer: 1.5 })`.

## Save drawing and editing changes

After you load saved GeoJSON with `draw.add()`, call `draw.clearHistory()`
to start a new editing history. Call `draw.undo()` or `draw.redo()` from your
toolbar. Subscribe to `draw.historychange` to refresh the buttons.

Subscribe to `draw.create`, `draw.update`, and `draw.delete` for drawing and
editing changes. Read `draw.getAll()` to save a feature collection. Copy the
collection if your app needs a snapshot for later use.

```ts
import type { FeatureCollection } from 'geojson';
import type GPISDraw from 'gpis-draw-lib_exp';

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

## Snap to your app's reference layers

Enable snapping in `snapOptions`. To include reference data, return the
MapLibre **layer IDs** from `snapQueryLayers`. The app owns those layers.
GPIS Draw reads them as snap targets and edits the features in its own store.

```ts
import type { Map } from 'maplibre-gl';
import GPISDraw from 'gpis-draw-lib_exp';

export function attachSnappingEditor(map: Map) {
	return new GPISDraw({
		snapOptions: { enabled: true, targets: 'vertices', distance: 12 },
		snapQueryLayers: () => ['reference-points', 'reference-lines'],
	}).addTo(map);
}
```

Use `targets: 'all'` to include edges. The snap distance is in screen
pixels. When the current style omits a reference layer, GPIS Draw skips
that layer. To turn snapping off, call
`draw.setSnapOptions({ enabled: false })`.

## Switch styles and share a map

Call `map.setStyle()` as usual. GPIS Draw restores its drawing, selection,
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
