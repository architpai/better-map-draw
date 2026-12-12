/**
 * Default styles for GPISDraw
 * Matches the custom styles from your current implementation
 */
import type { LayerSpecification } from 'maplibre-gl';

export type DrawStyle = LayerSpecification extends infer Layer
    ? Layer extends LayerSpecification ? Omit<Layer, 'source'> : never
    : never;

export const defaultStyles = [
    {
        id: 'gpis-draw-line-endpoint',
        type: 'circle',
        filter: ['==', 'meta', 'line-endpoint'],
        paint: { 'circle-radius': 8, 'circle-color': '#007bff', 'circle-stroke-width': 2, 'circle-stroke-color': '#fff' }
    },
    {
        id: 'gpis-draw-circle-center',
        type: 'circle',
        filter: ['==', 'meta', 'circle-center'],
        paint: { 'circle-radius': 4, 'circle-color': '#fff', 'circle-stroke-width': 2, 'circle-stroke-color': '#007bff' }
    },
    {
        id: 'gpis-draw-resize-handle',
        type: 'circle',
        filter: ['==', 'meta', 'resize-handle'],
        paint: {
            'circle-radius': 7,
            'circle-color': ['case', ['==', ['get', 'keyboardSelected'], true], '#f97316', '#007bff'],
            'circle-stroke-width': 2,
            'circle-stroke-color': '#fff'
        }
    },
    // Inactive polygon fill
    {
        id: 'gpis-draw-polygon-fill-inactive',
        type: 'fill',
        filter: ['all', ['==', 'active', 'false'], ['==', '$type', 'Polygon'], ['!=', 'mode', 'static'], ['!=', 'moveOnly', true]],
        paint: {
            'fill-color': '#007bff',
            'fill-outline-color': '#007bff',
            'fill-opacity': 0.1
        }
    },
    // Active polygon fill
    {
        id: 'gpis-draw-polygon-fill-active',
        type: 'fill',
        filter: ['all', ['==', 'active', 'true'], ['==', '$type', 'Polygon'], ['!=', 'moveOnly', true], ['!=', 'holeDraft', true]],
        paint: {
            'fill-color': '#007bff',
            'fill-outline-color': '#007bff',
            'fill-opacity': 0.3
        }
    },
    // Hover point
    {
        id: 'gpis-draw-polygon-hover-point',
        type: 'circle',
        filter: ['all', ['==', '$type', 'Point'], ['==', 'meta', 'hover-point']],
        paint: {
            'circle-radius': 7,
            'circle-color': '#ff0000', // Red
            'circle-opacity': 0.8
        }
    },
    // Midpoints
    {
        id: 'gpis-draw-polygon-midpoint',
        type: 'circle',
        filter: ['all', ['==', '$type', 'Point'], ['==', 'meta', 'midpoint']],
        paint: {
            'circle-radius': 10,
            'circle-color': '#007bff',
            'circle-opacity': 0.5
        }
    },
    // Inactive polygon stroke
    {
        id: 'gpis-draw-polygon-stroke-inactive',
        type: 'line',
        filter: ['all', ['==', 'active', 'false'], ['==', '$type', 'Polygon'], ['!=', 'mode', 'static'], ['!=', 'moveOnly', true]],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#007bff', 'line-width': 2 }
    },
    // Active polygon stroke
    {
        id: 'gpis-draw-polygon-stroke-active',
        type: 'line',
        filter: ['all', ['==', 'active', 'true'], ['==', '$type', 'Polygon'], ['!=', 'moveOnly', true], ['!=', 'holeDraft', true]],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#007bff', 'line-dasharray': [0.2, 2], 'line-width': 2 }
    },
    // Inactive lines
    {
        id: 'gpis-draw-line-inactive',
        type: 'line',
        filter: ['all', ['==', 'active', 'false'], ['==', '$type', 'LineString'], ['!=', 'mode', 'static']],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#007bff', 'line-width': 2 }
    },
    // Active lines
    {
        id: 'gpis-draw-line-active',
        type: 'line',
        filter: ['all', ['==', '$type', 'LineString'], ['==', 'active', 'true'], ['!=', 'holeDraft', true]],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#007bff', 'line-dasharray': [0.2, 2], 'line-width': 2 }
    },
    {
        id: 'gpis-draw-trace-preview',
        type: 'line',
        filter: ['==', 'meta', 'trace-preview'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#f97316', 'line-width': 4 }
    },
    // Hole drawing preview
    {
        id: 'gpis-draw-hole-draft',
        type: 'line',
        filter: ['all', ['==', 'holeDraft', true]],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#f97316', 'line-dasharray': [2, 2], 'line-width': 3 }
    },
    // Vertex stroke (inactive)
    {
        id: 'gpis-draw-polygon-and-line-vertex-stroke-inactive',
        type: 'circle',
        filter: ['all', ['==', 'meta', 'vertex'], ['==', '$type', 'Point'], ['!=', 'mode', 'static']],
        paint: {
            'circle-radius': 15,
            'circle-color': ['case', ['==', ['get', 'keyboardSelected'], true], '#f97316', '#1fca80ff'],
            'circle-opacity': ['case', ['==', ['get', 'keyboardSelected'], true], 1, 0.5],
            'circle-stroke-width': ['case', ['==', ['get', 'keyboardSelected'], true], 2, 0],
            'circle-stroke-color': '#fff'
        }
    },
    // // Vertex (inactive)
    // {
    //     id: 'gpis-draw-polygon-and-line-vertex-inactive',
    //     type: 'circle',
    //     filter: ['all', ['==', 'meta', 'vertex'], ['==', '$type', 'Point'], ['!=', 'mode', 'static']],
    //     paint: {
    //         'circle-radius': 0,
    //         'circle-color': '#007bff',
    //         'circle-opacity': 0
    //     }
    // },
    // Point stroke (inactive)
    {
        id: 'gpis-draw-point-point-stroke-inactive',
        type: 'circle',
        filter: ['all', ['==', 'active', 'false'], ['==', '$type', 'Point'],
            ['!in', 'meta', 'vertex', 'circle-center'], ['!=', 'mode', 'static']],
        paint: {
            'circle-radius': 5,
            'circle-color': '#fff',
            'circle-opacity': 0.5
        }
    },
    // Point (inactive)
    // {
    //     id: 'gpis-draw-point-inactive',
    //     type: 'circle',
    //     filter: ['all', ['==', 'active', 'false'], ['==', '$type', 'Point'], ['!=', 'meta', 'vertex'], ['!=', 'mode', 'static']],
    //     paint: {
    //         'circle-radius': 13,
    //         'circle-color': '#007bff',
    //         'circle-opacity': 0.5
    //     }
    // },
    // Point stroke (active)
    {
        id: 'gpis-draw-point-stroke-active',
        type: 'circle',
        filter: ['all', ['==', 'active', 'true'], ['==', '$type', 'Point']],
        paint: {
            'circle-radius': 5,
            'circle-color': '#fff',
            'circle-opacity': 0.5
        }
    },
    // Point (active)
    {
        id: 'gpis-draw-point-active',
        type: 'circle',
        filter: ['all', ['==', 'active', 'true'], ['==', '$type', 'Point']],
        paint: {
            'circle-radius': 3,
            'circle-color': '#007bff',
            'circle-opacity': 0.5
        }
    },
    // Static polygon fill
    {
        id: 'gpis-draw-polygon-fill-static',
        type: 'fill',
        filter: ['all', ['==', 'mode', 'static'], ['==', '$type', 'Polygon']],
        paint: {
            'fill-color': '#404040',
            'fill-outline-color': '#404040',
            'fill-opacity': 0.1
        }
    },
    // Static polygon stroke
    {
        id: 'gpis-draw-polygon-stroke-static',
        type: 'line',
        filter: ['all', ['==', 'mode', 'static'], ['==', '$type', 'Polygon']],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#404040', 'line-width': 2 }
    },
    // Static line
    {
        id: 'gpis-draw-line-static',
        type: 'line',
        filter: ['all', ['==', 'mode', 'static'], ['==', '$type', 'LineString']],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#404040', 'line-width': 2 }
    },
    // Static point
    {
        id: 'gpis-draw-point-static',
        type: 'circle',
        filter: ['all', ['==', 'mode', 'static'], ['==', '$type', 'Point']],
        paint: { 'circle-radius': 13, 'circle-color': '#404040' }
    },
    // Move-only polygon fill (active) - orange for SimpleSelectMode move-only
    {
        id: 'gpis-draw-polygon-fill-moveonly-active',
        type: 'fill',
        filter: ['all', ['==', '$type', 'Polygon'], ['==', 'moveOnly', true]],
        paint: {
            'fill-color': '#ff9800',
            'fill-outline-color': '#ff9800',
            'fill-opacity': 0.35
        }
    },
    // Move-only polygon stroke (active) - orange for SimpleSelectMode move-only
    {
        id: 'gpis-draw-polygon-stroke-moveonly-active',
        type: 'line',
        filter: ['all', ['==', '$type', 'Polygon'], ['==', 'moveOnly', true]],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#ff9800', 'line-width': 2.25 }
    },
    // Move mode polygon fill - yellow for DirectSelectMode move mode
    {
        id: 'gpis-draw-polygon-fill-movemode',
        type: 'fill',
        filter: ['all', ['==', '$type', 'Polygon'], ['==', 'moveMode', true]],
        paint: {
            'fill-color': '#ffeb3b',
            'fill-outline-color': '#ffeb3b',
            'fill-opacity': 0.4
        }
    },
    // Move mode polygon stroke - yellow for DirectSelectMode move mode
    {
        id: 'gpis-draw-polygon-stroke-movemode',
        type: 'line',
        filter: ['all', ['==', '$type', 'Polygon'], ['==', 'moveMode', true]],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#fdd835', 'line-width': 2.5 }
    },
    // Angle display layer
    {
        id: 'gpis-draw-angle-display',
        type: 'symbol',
        filter: ['all', ['==', '$type', 'Point'], ['==', 'meta', 'angle']],
        layout: {
            'text-font': ['Roboto Regular'],
            'text-field': ['concat', ['number-format', ['get', 'angle'], { 'min-fraction-digits': 0, 'max-fraction-digits': 1 }], '°'],
            'text-size': 12,
            'text-anchor': 'center',
            'text-offset': [0, 0],
            'text-allow-overlap': true,
            'icon-allow-overlap': true
        },
        paint: {
            'text-color': [
                'case',
                ['==', ['get', 'isValid'], false],
                '#ff0000', // Red for invalid angles
                '#000000'  // Black for valid angles
            ],
            'text-halo-color': '#ffffff',
            'text-halo-width': 2
        }
    },
    // Edge length display layer
    {
        id: 'gpis-draw-edge-length-display',
        type: 'symbol',
        filter: ['all', ['==', '$type', 'Point'], ['==', 'meta', 'edge-length']],
        layout: {
            'text-font': ['Roboto Regular'],
            'text-field': ['concat', ['number-format', ['get', 'length'], { 'min-fraction-digits': 0, 'max-fraction-digits': 1 }], ' ', ['get', 'unit']],
            'text-size': 11,
            'text-anchor': 'center',
            'text-offset': [0, 0],
            'text-allow-overlap': true,
            'icon-allow-overlap': true,
            'text-rotation-alignment': 'map'
        },
        paint: {
            'text-color': '#0066cc',
            'text-halo-color': '#ffffff',
            'text-halo-width': 2
        }
    },
    // Selected edge overlay
    {
        id: 'gpis-draw-selected-edge',
        type: 'line',
        filter: ['all', ['==', 'meta', 'selected-edge']],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
            'line-color': '#ff0000',
            'line-width': 4
        }
    },
    // Axis guide X (horizontal)
    {
        id: 'gpis-draw-axis-guide-x',
        type: 'line',
        filter: ['all', ['==', 'meta', 'axis-guide-x']],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
            'line-color': '#00FFFF',
            'line-width': 2,
            'line-dasharray': [5, 5]
        }
    },
    // Axis guide Y (vertical)
    {
        id: 'gpis-draw-axis-guide-y',
        type: 'line',
        filter: ['all', ['==', 'meta', 'axis-guide-y']],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
            'line-color': '#00FFFF',
            'line-width': 2,
            'line-dasharray': [5, 5]
        }
    },
    // Axis guide snap preview circle
    {
        id: 'gpis-draw-axis-guide-preview-circle',
        type: 'circle',
        filter: ['all', ['==', 'meta', 'axis-guide-preview']],
        paint: {
            'circle-color': '#8000ff',
            'circle-radius': 6,
            'circle-opacity': 0.85
        }
    },
    // Axis guide snap preview label
    {
        id: 'gpis-draw-axis-guide-preview-label',
        type: 'symbol',
        filter: ['all', ['==', 'meta', 'axis-guide-preview']],
        layout: {
            'text-field': ['coalesce', ['get', 'label'], 'A'],
            'text-font': ['Roboto Regular'],
            'text-size': 12,
            'text-offset': [0, 0.75],
            'text-anchor': 'bottom'
        },
        paint: {
            'text-color': '#8000ff',
            'text-halo-color': '#ffffff',
            'text-halo-width': 1.5
        }
    },
    // Hole chosen in the draw panel's delete list
    {
        id: 'gpis-draw-hole-selected',
        type: 'line',
        filter: ['all', ['==', 'meta', 'hole-selected']],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#f97316', 'line-width': 4 }
    },
    // Hole numbers matching the draw panel's 穴 N list
    {
        id: 'gpis-draw-hole-label',
        type: 'symbol',
        filter: ['all', ['==', 'meta', 'hole-label']],
        layout: {
            'text-field': ['get', 'label'],
            'text-font': ['Roboto Regular'],
            'text-size': 16,
            'text-allow-overlap': true
        },
        paint: {
            'text-color': ['case', ['get', 'selected'], '#f97316', '#1f2937'],
            'text-halo-color': '#ffffff',
            'text-halo-width': 2
        }
    }
] satisfies DrawStyle[];

export const vertexHighlightStyles = [{
    id: 'gpis-draw-active-vertex-layer',
    type: 'circle',
    paint: {
        'circle-radius': 3,
        'circle-color': '#FFD000',
        'circle-opacity': 0.3,
        'circle-stroke-color': '#333333',
        'circle-stroke-width': 2,
        'circle-stroke-opacity': 0.3
    }
}] satisfies DrawStyle[];

export const cursorPreviewStyles = [{
    id: 'gpis-draw-cursor-preview-layer',
    type: 'circle',
    paint: {
        'circle-radius': 6,
        'circle-color': '#0877d5',
        'circle-opacity': 0.45,
        'circle-stroke-width': 2,
        'circle-stroke-color': '#ffffff'
    }
}] satisfies DrawStyle[];

export const placementAnchorStyles = [{
    id: 'gpis-draw-placement-anchor-layer',
    type: 'circle',
    paint: {
        'circle-radius': 9,
        'circle-color': '#ffffff',
        'circle-opacity': 0.45,
        'circle-stroke-color': '#174ea6',
        'circle-stroke-width': 3
    }
}] satisfies DrawStyle[];

export const snapIndicatorStyles = [{
    id: 'gpis-draw-snap-indicator-layer',
    type: 'circle',
    paint: {
        'circle-radius': 7,
        'circle-color': '#FFD000',
        'circle-opacity': 0.8,
        'circle-stroke-color': '#333333',
        'circle-stroke-width': 2,
        'circle-stroke-opacity': 1.0
    }
}, {
    id: 'gpis-draw-snap-label',
    type: 'symbol',
    layout: {
        'text-field': ['get', 'label'],
        'text-size': 12,
        'text-font': ['Roboto Regular'],
        'text-offset': [0, -1.5],
        'text-anchor': 'bottom'
    },
    paint: {
        'text-color': '#000000',
        'text-halo-color': '#ffffff',
        'text-halo-width': 2
    }
}] satisfies DrawStyle[];
