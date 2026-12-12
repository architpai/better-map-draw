# Better Map Draw changelog

## 0.1.0-beta.1

The npm package is now `better-map-draw`. Update imports to `better-map-draw`
or `better-map-draw/headless`. The public class and type names are unchanged.

### Added

- Draw and edit GeoJSON with MapLibre GL JS 5 and 6 using a mouse, touch, or keyboard.
- Select groups, edit shared vertices, trace boundaries, and combine, merge, cut, or split polygons.
- Create features and apply batches of edits with undo and redo in Node.js.

### Fixed

- Importing a collection preserves anonymous features when later IDs match the generated ID sequence.
- Invalid polygon and rectangle drafts leave existing geometry and undo history intact.
- Moving features rejects the entire edit if a coordinate would become non-finite or cross a pole.
- Direct editing preserves empty string and numeric IDs, including zero.
- Small polygons keep their winding away from the coordinate origin.
