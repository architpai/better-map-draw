# Draw features in Node

Import `drawFeature` from `gpis-draw-lib_exp/headless` in a server or agent tool. Pass a stable feature ID, a shape, and optional properties. The result is a GeoJSON feature that a MapLibre source or a GPIS Draw editor can load.

```ts
import { drawFeature } from 'gpis-draw-lib_exp/headless';

const meetingPoint = drawFeature('meet', {
    kind: 'pin', at: [139.79414, 35.62819]
}, { name: 'Meeting point' });
```

Use `pin` with `at`, `line` with ordered `points`, or `polygon` with an outer list of `points` and optional `holes`. The library closes and winds polygon rings and checks hole placement. Lines and polygon edges follow the nearest longitude across the antimeridian.

A `rectangle` takes `bounds` in west, south, east, north order. Unwrap east across the antimeridian. A `circle` takes a `center` and positive `radiusMeters`. It uses the same 64-edge ring as the interactive circle tool and supports circles that fit between the poles. Coordinates use longitude, latitude order.
