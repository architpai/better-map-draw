import GPISDraw, { GPISDrawControl } from 'gpis-draw-lib_exp';

const referenceLayers = ['reference-line', 'reference-points'];

const referenceData = {
	type: 'FeatureCollection',
	features: [
		{
			type: 'Feature',
			properties: {},
			geometry: {
				type: 'LineString',
				coordinates: [[-0.0057, -0.0015], [-0.002, 0.0012], [0.0018, 0.0012], [0.0057, 0.0036]],
			},
		},
		...[[0.0018, 0.0012], [-0.0057, -0.0015], [0.004, -0.002]].map(coordinates => ({
			type: 'Feature',
			properties: {},
			geometry: { type: 'Point', coordinates },
		})),
	],
};

const examplePolygon = {
	type: 'Feature',
	id: 'example-polygon',
	properties: { name: 'Example polygon' },
	geometry: {
		type: 'Polygon',
		coordinates: [[[-0.002, -0.001], [0.001, -0.001], [0.001, -0.003], [-0.002, -0.003], [-0.002, -0.001]]],
	},
};

function makeStyle(dark) {
	const layers = [
		{ id: 'background', type: 'background', paint: { 'background-color': dark ? '#23312f' : '#e9e8dc' } },
		{
			id: 'reference-line',
			type: 'line',
			source: 'example-reference',
			filter: ['==', ['geometry-type'], 'LineString'],
			paint: { 'line-color': dark ? '#c8e7d0' : '#3b695c', 'line-width': 2, 'line-dasharray': [3, 2] },
		},
	];
	if (!dark) {
		layers.push({
			id: 'reference-points',
			type: 'circle',
			source: 'example-reference',
			filter: ['==', ['geometry-type'], 'Point'],
			paint: { 'circle-color': '#3b695c', 'circle-radius': 5, 'circle-stroke-color': '#fffdf1', 'circle-stroke-width': 1.5 },
		});
	}
	return { version: 8, sources: { 'example-reference': { type: 'geojson', data: referenceData } }, layers };
}

const map = new window.maplibregl.Map({
	container: 'map',
	style: makeStyle(false),
	bounds: [[-0.006, -0.004], [0.006, 0.004]],
	fitBoundsOptions: { padding: 44, maxZoom: 16 },
	attributionControl: false,
});

const draw = new GPISDraw({
	sourcePrefix: 'example-draw',
	snapOptions: { mode: 'disabled' },
	snapQueryLayers: () => referenceLayers,
});
const drawControl = new GPISDrawControl(draw);

const modeHints = {
	simple_select: 'Shift-click features or Shift-drag a box to select several. Drag any selected feature to move the group.',
	direct_select: 'Drag a vertex to edit it or drag the feature body to move it. Press Escape during a move to cancel.',
	resize_shape: 'Drag the circle edge handle or a rectangle corner. Press Escape to cancel a resize.',
	draw_point: 'Click the map to place a point.',
	draw_line_string: 'Click at least two vertices. Press Enter to finish the line.',
	extend_line: 'Click either endpoint, then add vertices. Press Enter to save the extension.',
	draw_polygon: 'Click at least three vertices. Press Enter to finish the polygon.',
	draw_rectangle: 'Click the two ends of one edge. Then click on the opposite edge.',
	draw_circle: 'Click the center. Move to set the radius, then click the edge. Press Escape to cancel.',
	draw_hole: 'Click at least three vertices inside the polygon. Press Enter to finish the hole.',
	draw_circle_hole: 'Click the center inside the polygon. Click the edge to finish the hole.',
};

const vertexTypes = new Set(['LineString', 'Polygon', 'MultiPolygon']);
const holeModes = new Set(['draw_hole', 'draw_circle_hole']);

const modeButtons = [...document.querySelectorAll('button[data-mode]')];
const editorStatus = document.querySelector('#editor-status');
const hint = document.querySelector('#mode-hint');
const resizeRadius = document.querySelector('#resize-radius');
const error = document.querySelector('#error');
const geojson = document.querySelector('#geojson');
const addExample = document.querySelector('#import-example');
const deleteSelected = document.querySelector('#delete-selected');
const undo = document.querySelector('#undo');
const redo = document.querySelector('#redo');
const snap = document.querySelector('#snap');
const selectionBuffer = document.querySelector('#selection-buffer');
const mapToolbar = document.querySelector('#map-toolbar');
const switchStyle = document.querySelector('#switch-style');
const toggleEditor = document.querySelector('#toggle-editor');

let attached = false;
let darkStyle = false;

function attachEditor() {
	if (mapToolbar.checked) map.addControl(drawControl, 'top-right');
	else draw.addTo(map);
	attached = true;
}

function detachEditor() {
	attached = false;
	if (map.hasControl(drawControl)) map.removeControl(drawControl);
	else draw.remove();
}

function syncControls() {
	const collection = draw.getAll();
	const count = collection.features.length;
	const selection = draw.getSelected();
	const [selected] = selection;
	const mode = attached ? draw.getMode() : null;
	const type = selection.length === 1 ? selected.geometry.type : null;
	const mapToolbarActive = map.hasControl(drawControl);
	for (const button of modeButtons) {
		const tool = button.dataset.mode;
		button.setAttribute('aria-pressed', String(mode === tool));
		button.hidden = mapToolbarActive && button.hasAttribute('data-map-toolbar-tool');
		button.disabled = !attached || (holeModes.has(tool) && type !== 'Polygon') ||
			(tool === 'direct_select' && !vertexTypes.has(type)) ||
			(tool === 'extend_line' && type !== 'LineString') ||
			(tool === 'resize_shape' && (selection.length !== 1 || !draw.canResize(selected.id)));
	}
	addExample.disabled = !attached || Boolean(draw.get(examplePolygon.id));
	deleteSelected.hidden = mapToolbarActive;
	deleteSelected.disabled = !attached || !selected;
	deleteSelected.textContent = selection.length > 1 ? `Delete ${selection.length} selected` : 'Delete selected';
	undo.disabled = !attached || !draw.canUndo();
	redo.disabled = !attached || !draw.canRedo();
	snap.disabled = !attached;
	toggleEditor.textContent = attached ? 'Detach editor' : 'Attach editor';
	const status = `${attached ? 'Attached' : 'Detached'} · ${count} ${count === 1 ? 'feature' : 'features'}`;
	if (editorStatus.textContent !== status) editorStatus.textContent = status;
	hint.textContent = attached ? modeHints[mode] : 'Attach the editor to draw or edit.';
	if (mode !== 'resize_shape') resizeRadius.hidden = true;
	geojson.textContent = JSON.stringify(collection, null, 2);
}

for (const type of ['draw.modechange', 'draw.selectionchange', 'draw.create', 'draw.update', 'draw.delete', 'draw.historychange']) {
	draw.on(type, syncControls);
}

draw.on('draw.error', ({ code }) => {
	error.textContent = `Drawing error (${code})`;
});

draw.on('draw.resizepreview', ({ radiusMeters }) => {
	resizeRadius.hidden = radiusMeters === null;
	if (radiusMeters !== null) resizeRadius.value = `Radius ${radiusMeters.toFixed(1)} m`;
});

map.on('error', ({ error: mapError }) => {
	error.textContent = mapError.message;
});

for (const button of modeButtons) {
	button.addEventListener('click', () => {
		error.textContent = '';
		const mode = button.dataset.mode;
		const [featureId] = draw.getSelectedIds();
		if (mode === 'direct_select' || mode === 'resize_shape' || mode === 'extend_line' || holeModes.has(mode)) {
			draw.changeMode(mode, { featureId });
		}
		else draw.changeMode(mode);
		map.getCanvas().focus({ preventScroll: true });
	});
}

addExample.addEventListener('click', () => {
	const featureIds = draw.add(examplePolygon);
	draw.changeMode('simple_select', { featureIds });
});

deleteSelected.addEventListener('click', () => draw.trash());
undo.addEventListener('click', () => draw.undo());
redo.addEventListener('click', () => draw.redo());

snap.addEventListener('change', () => draw.setSnapOptions({ enabled: snap.checked }));

selectionBuffer.value = String(draw.options.selectionBuffer);
selectionBuffer.addEventListener('input', () => {
	const value = selectionBuffer.valueAsNumber;
	if (Number.isFinite(value) && selectionBuffer.validity.valid) draw.options.selectionBuffer = value;
});
selectionBuffer.addEventListener('blur', () => {
	selectionBuffer.value = String(draw.options.selectionBuffer);
});

mapToolbar.addEventListener('change', () => {
	if (attached) {
		detachEditor();
		attachEditor();
	}
	syncControls();
});

switchStyle.addEventListener('click', () => {
	darkStyle = !darkStyle;
	map.setStyle(makeStyle(darkStyle), { diff: false });
	if (attached) map.getCanvas().focus({ preventScroll: true });
});

toggleEditor.addEventListener('click', () => {
	if (attached) detachEditor();
	else attachEditor();
	syncControls();
});

attachEditor();
selectionBuffer.disabled = false;
switchStyle.disabled = false;
toggleEditor.disabled = false;
syncControls();
