# Run the draw editor pilot comparison

Run these commands from the repository root with Node.js 24 and npm 11. The runner verifies the tarball against the SHA-512 integrity entry in the pilot lockfile before installation and records the SHA-256 in each report. It uses `npm ci` in a temporary directory and installs Playwright's pinned Chromium headless shell into the Playwright cache if needed. The fixture runs on a temporary loopback port. Browser requests are limited to the fixture.

```sh
umask 077
npm ci
npm pack
pilot_rc="$PWD/better-map-draw-0.1.0-beta.1.tgz"
node benchmarks/draw-pilot/run.mjs --tarball "$pilot_rc" > /tmp/gpis-draw-pilot-correctness.json
```

When intentionally testing a new release candidate, refresh the pilot lockfile
from the new tarball and review the dependency changes before running the pilot.

```sh
cp "$pilot_rc" benchmarks/draw-pilot/
(cd benchmarks/draw-pilot && npm install --package-lock-only --ignore-scripts "./$(basename "$pilot_rc")")
```

When the host is quiet after the app pilots, collect the latency samples.

```sh
node benchmarks/draw-pilot/run.mjs --tarball "$pilot_rc" --timings > /tmp/gpis-draw-pilot-timings.json
```

The runner logs progress to stderr and writes the report to stdout. All three preflight trials must pass before the interleaved trials start. Each of the six possible editor orders runs once, with a fresh browser context per trial. The report includes failures, preflight GeoJSON, the environment, and host load averages. Any failed trial sets exit status 1. In timing mode, the report includes raw samples from successful trials. Median, minimum, and maximum appear only when all trials pass.

## Workflow and editor setup

The fixture imports one synthetic seed polygon at the same coordinates for every editor. It then uses three trusted pointer clicks to draw a second polygon. It verifies that a native event reports the committed polygon and that MapLibre renders it. The runner moves the same existing vertex with eight trusted mouse moves and verifies the native edit event and public GeoJSON result. The polygon must keep its ID, close its ring, and land within 0.5 CSS pixels of the configured vertices. The two untouched vertices and the seed keep their coordinates. MapLibre must render the area added by the edit.

| Installed editor | Seed and edit API | Polygon finish | GeoJSON read |
| --- | --- | --- | --- |
| Better Map Draw `0.1.0-beta.1` | `add()` and `changeMode('direct_select', { featureId })` | Enter | `getAll()` |
| Terra Draw `1.40.0` with MapLibre adapter `1.5.0` | `addFeatures()` and `selectFeature()` | Enter | `getSnapshot()` |
| Geoman Free `0.10.10` | `features.importGeoJson()` and `enableGlobalEditMode()` | Click the first vertex | `features.exportGeoJson()` |

Every editor uses MapLibre GL JS `6.22.0` with a local background style, a fixed camera, two MapLibre workers, and a `960 × 640` CSS pixel viewport at device scale 1. Playwright `1.66.0` pins Chromium `160.0.8195.19` at revision `1259`. Chromium uses SwiftShader. The common fixture and editor modules are bundled with esbuild `0.28.2` in production mode.

Better Map Draw disables snapping, guides, measurements, and shared-vertex editing. Terra Draw loads polygon and select modes with draggable vertices, midpoint handles, no snapping, nine decimal places, and drag-event throttling disabled. Geoman Free disables its toolbar, snapping, and throttling. It uses `polygonAsPolygon: true` and reads its feature store with `awaitDataUpdatesOnEvents: false`. Each editor retains its own layers, handle implementation, and history behavior. Terra Draw includes guide points in `getSnapshot()`. The geometry check filters those points after capture.

Geoman Free preflight checks that Enter leaves the polygon draft open and that `draw.finish()` returns `unsupported_shape`. Polygon creation counts toward correctness. The differing finish gestures exclude creation from the latency comparison.

## Two-polygon latency markers

Both metrics use `performance.now()` on the page. They end after the public API returns GeoJSON within the editor's native edit completion event. The runner validates that snapshot and checks rendered geometry on every trial.

- `pointerReleaseToGeoJsonMs` starts at trusted `pointerup` capture. It includes release handling, native edit completion, and the GeoJSON read. Vertex updates completed during earlier moves fall outside this interval.
- `dragEndpointToGeoJsonMs` starts when the final trusted `pointermove` reaches the destination. It also includes final move handling and the time until Playwright dispatches `pointerup`.

Mode selection, drawing, and MapLibre rendering checks run outside these intervals. The measures apply to this fixture's edit and read workflow.

## Run the busy drawing

Use the same `pilot_rc` path from above. Run the smoke checks first. Each smoke command runs one trial per editor, with a MapLibre-only baseline in memory mode.

```sh
umask 077
pilot_results=$(mktemp -d /tmp/gpis-draw-busy.XXXXXXXX)
node benchmarks/draw-pilot/run.mjs --tarball "$pilot_rc" --workload busy --smoke > "$pilot_results/busy-smoke.json"
node benchmarks/draw-pilot/run.mjs --tarball "$pilot_rc" --workload busy --memory --smoke > "$pilot_results/busy-memory-smoke.json"
```

Run the comparisons sequentially on a quiet host.

```sh
node benchmarks/draw-pilot/run.mjs --tarball "$pilot_rc" --workload busy --timings > "$pilot_results/busy-timings.json"
node benchmarks/draw-pilot/run.mjs --tarball "$pilot_rc" --workload busy --memory > "$pilot_results/busy-memory.json"
```

The latency mode runs all six editor orders once. The memory mode runs eight rounds and places each editor and the baseline twice in each position. Every sample has a correctness check. The runner writes raw samples, failure counts, and the host load averages before preflight, before sampling, and after sampling. Each mode reports the median and range only after every trial passes. Smoke mode produces one preflight record per case and omits the comparison summaries.

`busy.mjs` generates 963 editable parcels on a 36 by 29 grid with a 9 by 9 block reserved for drawing. Each parcel has eight exterior vertices, for 7,704 vertices before drawing and 7,707 after drawing the triangle. Both counts exclude ring closures. Each editor receives the same parcel IDs, properties, and coordinates, and the report includes the SHA-256 of the input GeoJSON. Every trial checks that MapLibre can query all 963 parcel fills before and after the edit. The editor's public GeoJSON must preserve every parcel, including its properties, through creation and editing. The drawn triangle must keep its ID and its two untouched vertices and match the settled geometry from the native edit event.

### Time the final drag preview

`dragEndpointToRenderMs` runs from the final trusted `pointermove` at `[714, 490]` to entry into the first qualifying MapLibre `render` listener. MapLibre dispatches `render` after the painter submits draw calls. The listener queries the fill at `[710, 488]`, a point in the final triangle beyond the reach of the first seven moves. The query must find a polygon with all three expected vertices within 0.5 CSS pixels. The reserved block and the pre-drag vacancy check isolate that fill from the imported drawing.

The clock starts in the page capture listener after input delivery. After the final move, Playwright awaits the page's render promise. The browser takes the end timestamp before running the qualifying query. Queries on earlier render events can consume time inside the interval. The report records the query count, total query time, and qualifying query end timestamp. MapLibre's rendered-feature index verifies submitted geometry. Physical display presentation and GPU completion are outside the measurement.

Playwright dispatches `pointerup` after the qualifying query resolves and the promise result reaches Node. That wait and the release occur after the primary interval. `pointerReleaseToGeoJsonMs` starts at trusted release capture and ends after the public GeoJSON read in the native completion handler. The raw markers show the automation gap between the qualifying query and release. This protocol holds the final drag position through a render and measures commit and read separately.

### Sample Chromium process-tree RSS

The busy fixture serves all assets from the loopback origin with COOP `same-origin` and COEP `require-corp`. The memory mode first calls `performance.measureUserAgentSpecificMemory()` in a separate MapLibre-only browser. The pinned headless shell reports `crossOriginIsolated: true` and exposes the method, but the call rejects with `SecurityError`. The report records the probe outcome. The legacy `performance.memory` JavaScript heap estimate covers a narrower scope than the browser process tree.

For each RSS sample, the runner starts a fresh Chromium and opens one fixture page. Editor trials run the full workflow, drop the retained GeoJSON observation, and wait for MapLibre idle plus one second. The baseline uses the same map, camera, workers, and 964 final polygons in a GeoJSON source with fill and line layers. It loads no editor and uses the same idle wait. Each sample is one post-workflow snapshot. Import and drag peaks fall outside the measurement. Memory sampling and the page memory API probe run only with `--memory`.

The browser-level DevTools `SystemInfo.getProcessInfo` census identifies the Chromium main PID and checks for renderer and GPU processes. `/bin/ps -A -o pid=,ppid=,rss=` supplies macOS resident set size in KiB for the main PID and every descendant. The runner requires every PID in the DevTools census to appear in the sampled tree. The report includes PID, parent PID, role, and RSS for each process. The aggregate includes resident pages in the browser, renderers, GPU process, and services. This scope captures resident JavaScript and native allocations, the MapLibre workers in Chromium's processes, and mapped resident SwiftShader allocations. Disk-backed mappings, shared libraries, and buffers shared by multiple processes can contribute to more than one RSS value. Compressed or swapped pages, unmapped GPU and driver allocations, kernel allocations, and the Node driver and fixture server are outside the metric. RSS includes allocator slack and varies with garbage collection and residency. The per-round difference from the baseline is an arithmetic difference between process-tree totals.

The reports describe the pinned software-rendered setup and synthetic parcel drawing. Rendering, worker updates, browser scheduling, and driver dispatch can all affect the intervals. Smoke samples verify correctness and the measurement path. Attributing a timing difference to a bottleneck requires profiling in a separate run.
