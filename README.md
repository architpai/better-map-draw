# Better Map Draw

Better Map Draw adds GeoJSON drawing and editing to MapLibre GL JS. Use it to draw
points, lines, polygons, rectangles, circles, and holes. You can also move
features and edit existing MultiPolygons. Your app decides how to save the GeoJSON.

See the [changelog](CHANGELOG.md) for release notes and the [ISC license](LICENSE) for terms.

## Install the library

Better Map Draw ships as ESM with TypeScript declarations. Its npm peer range for
MapLibre GL JS is `^5.6.1 || ^6.0.0`.

In this checkout, use Node.js 24 to build the npm tarball.

```sh
npm ci
npm pack
```

In your app, install the tarball and MapLibre. Adjust the tarball path for
your checkout.

```sh
npm install /path/to/better-map-draw-0.1.0-beta.1.tgz maplibre-gl@5.7.0
```

## Draw a polygon

Pass your MapLibre map to `addTo(map)`. Use `on` to read the features when the
user finishes the polygon.

```ts
import type { Map } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import GPISDraw from 'better-map-draw';

export function startDrawing(map: Map) {
	const draw = new GPISDraw().addTo(map);
	draw.on('draw.create', ({ features }) => console.log(features));
	draw.changeMode('draw_polygon');
	return draw;
}
```

Place at least three vertices on the map. With the canvas focused, press
Space to place each vertex at the center marker. Use the arrows to pan the
map between placements. Press Enter to finish the polygon.
Call `draw.getAll()` to read the GeoJSON. Call `draw.remove()` to detach the
editor. You can call `draw.addTo(map)` again to show the stored features.

## Documentation

- Attach a toolbar, load and save features, and configure snapping. [Integration guide](docs/integration.md)
- Look up constructor options, methods, modes, and events. [API reference](docs/api.md)
- Create GeoJSON features in Node.js. [Headless API](docs/headless.md)

## Run the MapLibre demo

Run the demo from the project root after `npm ci`. The command builds Better Map Draw
and starts a local server with Python 3.

```sh
npm run demo
```

Open [the demo](http://127.0.0.1:4173/examples/vanilla/).

1. Choose **Polygon**. Click at least three points on the map and choose
   **Done** or press Enter. Choose **Cancel** or press Escape to discard
   a draft.
2. Choose **Edit vertices**. Click or tap a vertex, then choose its
   destination. Open **Stored GeoJSON** to see the result.
3. Choose **Add example polygon** to load a feature from the app. Choose
   **Move**, pick an anchor on the polygon, then pick its destination.
   Pan or pinch between picks, or press Escape to cancel.
4. With **Enable snapping** checked, start a line near a dashed reference line.
   Select **Snap to intersections** and move the pointer near the crossing.
   Choose **Switch map style**. The dark style keeps the reference lines and
   hides the reference points. Check that you can still snap to the crossing.
5. Choose **Detach editor**. Switch styles again. The map's reference layers
   remain visible. Choose **Attach editor** to restore your drawing.
6. Select **Use the MapLibre toolbar** to try **Done** and **Cancel** on the map.
   Clear the checkbox to return to the app's buttons. Your drawing stays in place.
7. Choose **Circle**. Click the center. Move the pointer to preview the radius,
   then click the edge. Open **Stored GeoJSON** to see the circle as a Polygon.
   With **Enable snapping** checked, place another feature near the center or outline.
8. Choose **Resize shape** on the selected circle. Click or tap the blue
   edge handle, then place it and check the radius. Choose **Undo** or
   **Redo** to replay the resize.
9. Select a polygon. Choose **Hole (circle)** and click the center and edge
   inside the polygon. Use **Hole (polygon)** to place each vertex of a hole.
   Choose **Done** or press Enter to finish the polygon hole.
10. Select a line and choose **Extend line**. Click either endpoint. Add at
    least one vertex, then choose **Done** or press Enter.
11. Choose **Select**. Cmd-click on macOS or Ctrl-click on Windows and Linux
    to add or remove features. To select by area, choose **Box select** and
    click or tap two opposite corners, or drag a box with no modifier key.
    Shift-drag zooms the map. Use **Move** or drag any selected feature to
    move the group. [Group selection guide](docs/integration.md#select-and-move-a-group)
12. On a touch screen, tap a feature to select it. Drag the body, a vertex,
    or a resize handle with one finger and lift to save. During another drag,
    put down a second finger and pinch. The map zooms and the editor discards
    the preview.
13. With the keyboard, choose **Box select** and press Space at each corner.
    Pan with the arrows between picks. Nudge the selected features with the
    arrows, or press `[` or `]` with one feature selected to choose a vertex
    or resize handle. Press Escape to leave handle editing or clear a selection.
    [Keyboard guide](docs/integration.md#draw-and-edit-with-the-keyboard)
14. Select an ordinary feature or group and switch to **Select**. Enter a
    **Clockwise angle (°)** and **Scale factor**, then choose **Apply about map
    center**. Undo restores the whole selection's geometry in one step.
    [Rotate and scale](docs/api.md#rotate-and-scale-a-selection)
15. Draw two overlapping polygons and choose **Select**. Clear the selection
    with Escape, then Cmd-click or Ctrl-click the subject first and the cutter
    second. Check the displayed order and choose **Cut polygon**.
    [Cut a polygon](docs/integration.md#cut-a-polygon)
16. Draw a two-point line that runs through an ordinary polygon. In
    **Select**, pick the polygon and line in either order. Choose **Split
    polygon** to select the two results. [Split a polygon](docs/integration.md#split-a-polygon)
17. In multi-feature mode, select two overlapping ordinary polygons and choose
    **Merge polygons**. The merged area stays selected. [Merge polygons](docs/integration.md#merge-polygons)
18. Choose **Freehand line**. Drag with the primary mouse button or one finger,
    then release to save. Undo removes the stroke in one step.
    [Draw a freehand line](docs/integration.md#draw-a-freehand-line)
19. Choose **Trace boundary**. Pick two points on the same dashed reference
    line or polygon ring. Review the route and choose **Done**. On a ring,
    try **Other route** before saving. [Trace a boundary](docs/integration.md#trace-a-boundary)

## Build and test the package

```sh
npm ci
npm run typecheck
npm test
npm run build
```

The build writes ESM and TypeScript declarations to `dist/`. Run
`npm run test:watch` to rerun tests as you edit the source.

The project started from MapReferencer `dev` at `215cd4a`.

## Check the packed package

Run these commands from the project root with Node.js 24.

```sh
npm ci
npm exec -- playwright install --only-shell chromium
npm run test:pack
```

The check packs the current checkout and installs the tarball into fresh
vanilla and Vite projects with MapLibre GL JS 5.6.1, 5.7.0, 5.24.1, 6.0.0, and 6.22.0.
It uses npm's default peer resolution. Vite 8.4.2 builds the production app.
For MapLibre 6, the Vite fixture passes the worker URL from a `?worker&url`
import to `setWorkerUrl`.

TypeScript checks each consumer in strict mode. The vanilla fixture uses
NodeNext with `skipLibCheck` because some MapLibre dependencies omit file
extensions in declaration imports. The Vite fixture uses bundler resolution
and checks dependency declarations. Node.js also imports both package entry
points and creates a feature through the headless API.

Chromium checks drawing and snapping, style replacement mid-draft, and
repeated toolbar attachments. It tests freehand strokes with a mouse and with
touch emulation, touch editing, and drawing, Box select, and keyboard nudging.
The fixtures use local GeoJSON and glyph-free styles and check that host
layers, sources, and map gestures still work after the editor is removed.
