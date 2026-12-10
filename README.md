# GPIS Draw

GPIS Draw adds GeoJSON drawing and editing to MapLibre GL JS. Use it to draw
points, lines, polygons, rectangles, circles, and holes. You can also move
features and edit existing MultiPolygons. Your app decides how to save the GeoJSON.

## Install the library

GPIS Draw ships as ESM with TypeScript declarations. It requires MapLibre GL JS
5.7 or later in the 5.x series.

In this checkout, use Node.js 24 to build the npm tarball.

```sh
npm ci
npm pack
```

In your app, install the tarball and MapLibre. Adjust the tarball path for
your checkout.

```sh
npm install ../gpis-draw-lib_exp/gpis-draw-lib_exp-0.1.0.tgz maplibre-gl@5.7.0
```

## Draw a polygon

Pass your MapLibre map to `addTo(map)`. Use `on` to read the features when the
user finishes the polygon.

```ts
import type { Map } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import GPISDraw from 'gpis-draw-lib_exp';

export function startDrawing(map: Map) {
	const draw = new GPISDraw().addTo(map);
	draw.on('draw.create', ({ features }) => console.log(features));
	draw.changeMode('draw_polygon');
	return draw;
}
```

Click at least three vertices on the map. Press Enter to finish the polygon.
Call `draw.getAll()` to read the GeoJSON. Call `draw.remove()` to detach the
editor. You can call `draw.addTo(map)` again to show the stored features.

## Documentation

- Attach a toolbar, load and save features, and configure snapping. [Integration guide](docs/integration.md)
- Look up constructor options, methods, modes, and events. [API reference](docs/api.md)

## Run the MapLibre demo

Run the demo from the project root after `npm ci`. The command builds GPIS Draw
and starts a local server with Python 3.

```sh
npm run demo
```

Open [the demo](http://127.0.0.1:4173/examples/vanilla/).

1. Choose **Polygon**. Click at least three points on the map and press Enter.
2. Choose **Edit vertices**, then drag a vertex. Open **Stored GeoJSON** to see
   the result.
3. Choose **Add example polygon** to load a feature from the app. Drag from
   inside the polygon to move it. The editor updates the GeoJSON when you
   release the mouse. Press Escape during a move to keep the original position.
4. Select **Enable snapping** and start a line near the dashed reference line.
   Choose **Switch map style**. The dark style keeps the reference line and
   hides the reference points. Check that you can still snap to the line.
5. Choose **Detach editor**. Switch styles again. The map's reference layers
   remain visible. Choose **Attach editor** to restore your drawing.
6. Select **Use the MapLibre toolbar** to try the package's own controls.
   Clear the checkbox to return to the app's buttons. Your drawing stays in place.
7. Choose **Circle**. Click the center. Move the pointer to preview the radius,
   then click the edge. Open **Stored GeoJSON** to see the circle as a Polygon.
8. Choose **Resize shape** on the selected circle. Drag the blue edge handle
   and check the radius. Choose **Undo** or **Redo** to replay the resize.
9. Select a polygon. Choose **Hole (circle)** and click the center and edge
   inside the polygon. Use **Hole (polygon)** to place each vertex of a hole.
10. Select a line and choose **Extend line**. Click either endpoint. Add
    vertices, then press Enter.
11. Choose **Select** and Shift-click multiple features. You can also hold
    Shift and drag a box. Drag any selected feature to move the group.

## Build and test the package

```sh
npm ci
npm run typecheck
npm test
npm run build
```

The build writes ESM and TypeScript declarations to `dist/`. Run
`npm run test:watch` to rerun tests as you edit the source.

The experimental package started from MapReferencer `dev` at `215cd4a`.

## Check the packed package

Run these commands from the project root. They pack the library and install it
with MapLibre 5.7.0 in a fresh npm project.

```sh
consumer_dir=$(mktemp -d)
npm pack --pack-destination "$consumer_dir"
cd "$consumer_dir"
npm init -y
npm pkg set type=module
npm install ./*.tgz maplibre-gl@5.7.0
npm install --save-dev typescript@5.9.3
```

Save the following code as `index.ts` in the temporary project.

```ts
import GPISDraw, { type GPISDrawOptions } from 'gpis-draw-lib_exp';
import type { Map } from 'maplibre-gl';

export function attach(map: Map) {
	const options: GPISDrawOptions = { snapOptions: { enabled: false } };
	const draw = new GPISDraw(options).addTo(map);
	draw.changeMode('draw_polygon');
	draw.on('draw.create', event => {
		console.log(event.features.map(feature => feature.geometry.type));
	});
	return draw.getAll();
}
```

Check the types and import the package in Node.js. The import check prints
`FeatureCollection`.

```sh
npx tsc --module NodeNext --target ES2020 --strict --noEmit index.ts
node --input-type=module -e "import GPISDraw from 'gpis-draw-lib_exp'; console.log(new GPISDraw().getAll().type)"
```
