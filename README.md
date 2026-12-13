# Better Map Draw

Draw and edit GeoJSON on a **MapLibre GL JS** map, or run geometry edits in **Node.js**. Trace a boundary, split a parcel, and move shared vertices together. Your app controls where the finished GeoJSON goes.

[Try the demo](#try-the-demo) · [Integration guide](docs/integration.md) · [API reference](docs/api.md) · [Headless API](docs/headless.md) · [Changelog](CHANGELOG.md)

![A survey line splits one parcel into two. The left polygon keeps its original ID and the right polygon gets a new ID.](docs/parcel-split.svg)

A split updates the original parcel and creates a second feature with a copy of its properties. The survey line stays in the collection. One undo restores the original parcel. [Run this example in Node.js](#split-a-parcel-in-nodejs).

## Try the demo

With Node.js 24 and Python 3 installed, run these commands from a terminal.

```sh
git clone https://github.com/architpai/better-map-draw.git
cd better-map-draw
npm ci
npm run demo
```

Open [the local demo](http://127.0.0.1:4173/examples/vanilla/). The demo uses local GeoJSON and needs no map token.

1. Choose **Add example polygon**. Draw a two-point **Line** across it, starting and ending outside the polygon. Choose **Done**.
2. Choose **Select**. Click the polygon, then Cmd-click the line on macOS or Ctrl-click it on Windows or Linux.
3. Choose **Split polygon**. Open **Stored GeoJSON** to inspect the two parcels. Try **Undo** and **Redo**.

The [demo walkthrough](docs/demo.md) also covers snapping, touch gestures, keyboard editing, and switching map styles mid-draft.

## What you can build

| Workflow | Tools |
| --- | --- |
| Collect features in the field | Draw points, lines, freehand strokes, polygons, rectangles, circles, and holes with mouse or touch. [Keyboard controls](docs/api.md#canvas-keyboard-shortcuts) support placement and editing. |
| Follow existing boundaries | [Trace a path](docs/integration.md#trace-a-boundary), snap to vertices, edges, intersections, or a grid, and [move shared vertices](docs/api.md#shared-vertex-moves) together. |
| Edit parcels | [Merge](docs/api.md#merge-polygons), [cut](docs/api.md#cut-a-polygon), or [split](docs/api.md#split-a-polygon) polygons. Combine disjoint areas into an editable MultiPolygon. |
| Adjust a selection | Box-select or lasso features, move the group, or [rotate and scale](docs/api.md#rotate-and-scale-a-selection) around a pivot. |
| Process GeoJSON in Node.js | Apply [batches of edits](docs/headless.md#edit-a-feature-collection). A failed command rolls back the batch. A successful change takes one undo step. |

## Install the beta

**0.1.0-beta.1** ships as ESM with TypeScript declarations. The supported MapLibre GL JS range is `^5.6.1 || ^6.0.0`. Build the package from this checkout with Node.js 24.

```sh
npm ci
npm pack
```

In your application directory, install the resulting tarball and MapLibre. Adjust the path to your checkout. If you already have a compatible MapLibre version, omit the second package.

```sh
npm install ../better-map-draw/better-map-draw-0.1.0-beta.1.tgz maplibre-gl@5.7.0
```

## Add a toolbar to an existing map

```ts
import type { Map } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import GPISDraw, { GPISDrawControl } from 'better-map-draw';

export function mountEditor(map: Map) {
    const draw = new GPISDraw({
        snapOptions: { enabled: true },
        sharedVertexEditing: true,
    });
    const toolbar = new GPISDrawControl(draw);
    map.addControl(toolbar, 'top-left');

    draw.on('draw.create', ({ features }) => console.log('Created', features));

    return {
        draw,
        exportGeoJSON: () => draw.getAll(),
        remove: () => map.removeControl(toolbar),
    };
}
```

Call `mountEditor(map)`, choose **Polygon**, place at least three vertices, then press Enter or choose **Done**. Call `exportGeoJSON()` on the returned object to get a GeoJSON FeatureCollection. Drafts and editing handles stay out of the export.

For a [custom toolbar](docs/integration.md#add-done-and-cancel-to-your-toolbar), attach the editor with `draw.addTo(map)` and start a tool with `draw.changeMode('draw_polygon')`.

## Split a parcel in Node.js

Run this example as an ES module after installing the beta. Coordinates are in longitude, latitude order.

```js
import { createEditSession, drawFeature } from 'better-map-draw/headless';

const parcel = drawFeature('parcel', {
    kind: 'polygon',
    points: [[1, 1], [6, 1], [8, 3], [7, 6], [1, 5]],
}, { zone: 'residential' });
const line = drawFeature('survey', { kind: 'line', points: [[4, 0], [4, 7]] });
const session = createEditSession({ type: 'FeatureCollection', features: [parcel, line] });

const result = session.apply([{ kind: 'splitPolygon', id: 'parcel', lineId: 'survey' }]);
if (result.kind === 'rejected') throw new Error(result.reason);

const parcels = session.getAll().features.filter(f => f.geometry.type === 'Polygon');
console.log(parcels.map(f => f.id)); // ['parcel', 'gpis-draw-1']
session.undo();
```

The side to the left of the directed line keeps the original ID. Reverse the line to keep the ID on the other side. See the [split rules](docs/headless.md#split-a-polygon-in-a-batch) for geometry requirements.

## Development

```sh
npm ci
npm run typecheck
npm test
npm run build
```

The build writes ESM and TypeScript declarations to `dist/`. Use `npm run test:watch` while editing. To check the actual tarball in Chromium, run the packed consumer tests.

```sh
npm exec -- playwright install --only-shell chromium
npm run test:pack
```

The suite installs the tarball into vanilla and Vite apps with MapLibre GL JS 5.6.1, 5.7.0, 5.24.1, 6.0.0, and 6.22.0. It checks both entry points, TypeScript declarations, drawing, snapping, touch and keyboard input, style changes, and editor teardown. The Vite fixture loads the MapLibre 6 worker via `?worker&url` and `setWorkerUrl`.

## License

[ISC](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.txt)

The project started from MapReferencer `dev` at `215cd4a`.
