import GPISDraw, { GPISDrawControl } from 'better-map-draw';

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
		{
			type: 'Feature',
			properties: {},
			geometry: {
				type: 'LineString',
				coordinates: [[-0.001, -0.0035], [0.001, 0.0032]],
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
map.getCanvas().setAttribute('aria-describedby', 'keyboard-help');

const draw = new GPISDraw({
	sourcePrefix: 'example-draw',
	snapOptions: {
		enabled: true,
		referenceFeatures: { ...referenceData, features: referenceData.features.filter(feature => feature.geometry.type === 'LineString') },
	},
	snapQueryLayers: () => ['reference-points'],
});
const drawControl = new GPISDrawControl(draw);

const modeHints = {
	simple_select: 'Tap or click a feature to select it. Choose Move or drag a selected feature. Cmd-click on Mac or Ctrl-click on Windows and Linux to toggle features.',
	box_select: 'Drag a box or tap or click the first corner. Shift-drag zooms the map.',
	lasso_select: 'Trace a loop with the primary mouse button or one finger. Release to select.',
	move_features: 'Tap or click an anchor on the selection.',
	direct_select: 'Drag a vertex or tap or click it, then choose its destination. Drag the feature body to move the whole feature.',
	resize_shape: 'Drag the circle edge handle or a rectangle corner. You can also tap or click the handle, then choose its destination.',
	draw_point: 'Tap or click to place a point.',
	draw_line_string: 'Tap or click at least two vertices. Choose Done or press Enter to finish.',
	draw_freehand_line: 'Drag with the primary mouse button or one finger. Release to save the line.',
	draw_trace_line: 'Pick the start on a reference path.',
	extend_line: 'Tap or click either endpoint. Add at least one new vertex, then choose Done or press Enter.',
	draw_polygon: 'Tap or click at least three vertices. Choose Done or press Enter to finish.',
	draw_rectangle: 'Place the two ends of one edge. Then tap or click on the opposite edge.',
	draw_circle: 'Tap or click the center, then the edge. Choose Cancel or press Escape to discard the draft.',
	draw_hole: 'Place at least three vertices inside the polygon. Choose Done or press Enter to finish.',
	draw_circle_hole: 'Place the center inside the polygon. Tap or click the edge to finish the hole.',
};

const placementHints = {
	move_destination: 'Tap or click the destination.',
	vertex_destination: 'Tap or click to place the vertex.',
	resize_destination: 'Tap or click to place the handle.',
	box_second_corner: 'Tap or click the opposite corner.',
	trace_end: 'Pick the end on the same path.',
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
const combinePolygons = document.querySelector('#combine-polygons');
const mergePolygons = document.querySelector('#merge-polygons');
const cutPolygon = document.querySelector('#cut-polygon');
const splitPolygon = document.querySelector('#split-polygon');
const otherRoute = document.querySelector('#other-trace-route');
const transformControls = document.querySelector('#numeric-transform');
const rotationDegrees = document.querySelector('#rotation-degrees');
const scaleFactor = document.querySelector('#scale-factor');
const applyTransform = document.querySelector('#apply-transform');
const done = document.querySelector('#done');
const cancel = document.querySelector('#cancel');
const deleteSelected = document.querySelector('#delete-selected');
const undo = document.querySelector('#undo');
const redo = document.querySelector('#redo');
const sharedVertexEditing = document.querySelector('#shared-vertex-editing');
const snap = document.querySelector('#snap');
const snapIntersections = document.querySelector('#snap-intersections');
const snapGrid = document.querySelector('#snap-grid');
const gridSpacing = document.querySelector('#snap-grid-spacing');
const selectionBuffer = document.querySelector('#selection-buffer');
const mapToolbar = document.querySelector('#map-toolbar');
const switchStyle = document.querySelector('#switch-style');
const toggleEditor = document.querySelector('#toggle-editor');

let attached = false;
let darkStyle = false;
let gridSpacingMeters = gridSpacing.valueAsNumber;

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
	const { canFinish, canCancel, placement, traceDirection } = draw.getActionState();
	for (const button of modeButtons) {
		const tool = button.dataset.mode;
		button.setAttribute('aria-pressed', String(mode === tool));
		button.hidden = mapToolbarActive && button.hasAttribute('data-map-toolbar-tool');
		button.disabled = !attached || (holeModes.has(tool) && type !== 'Polygon') ||
			(tool === 'move_features' && !selected) ||
			(tool === 'direct_select' && !vertexTypes.has(type)) ||
			(tool === 'extend_line' && type !== 'LineString') ||
			(tool === 'resize_shape' && (selection.length !== 1 || !draw.canResize(selected.id)));
	}
	addExample.disabled = !attached || Boolean(draw.get(examplePolygon.id));
	combinePolygons.hidden = mapToolbarActive;
	combinePolygons.disabled = !attached || !draw.canCombineSelectedPolygons();
	mergePolygons.hidden = mapToolbarActive;
	mergePolygons.disabled = !attached || mapToolbarActive || !draw.canMergeSelectedPolygons();
	cutPolygon.hidden = mapToolbarActive;
	const canCut = attached && !mapToolbarActive && draw.canCutSelectedPolygons();
	cutPolygon.disabled = !canCut;
	splitPolygon.hidden = mapToolbarActive;
	const canSplit = attached && !mapToolbarActive && draw.canSplitSelectedPolygon();
	splitPolygon.disabled = !canSplit;
	otherRoute.hidden = !attached || mapToolbarActive || !traceDirection;
	transformControls.disabled = mode !== 'simple_select' || !selected;
	done.hidden = mapToolbarActive;
	cancel.hidden = mapToolbarActive;
	done.disabled = !attached || !canFinish;
	cancel.disabled = !attached || !canCancel;
	deleteSelected.hidden = mapToolbarActive;
	deleteSelected.disabled = !attached || !selected;
	deleteSelected.textContent = selection.length > 1 ? `Delete ${selection.length} selected` : 'Delete selected';
	undo.disabled = !attached || !draw.canUndo();
	redo.disabled = !attached || !draw.canRedo();
	sharedVertexEditing.disabled = !attached;
	sharedVertexEditing.checked = draw.options.sharedVertexEditing;
	snap.disabled = !attached;
	snap.checked = draw.snapEnabled;
	snapIntersections.disabled = !attached;
	snapGrid.disabled = !attached;
	gridSpacing.disabled = !attached;
	toggleEditor.textContent = attached ? 'Detach editor' : 'Attach editor';
	const status = `${attached ? 'Attached' : 'Detached'} · ${count} ${count === 1 ? 'feature' : 'features'}`;
	if (editorStatus.textContent !== status) editorStatus.textContent = status;
	const pendingHint = placement && `${placementHints[placement]} Pan or pinch the map as needed. Use Cancel or Escape to discard the pick.`;
	const [subjectId, cutterId] = draw.getSelectedIds();
	const cutHint = canCut && `Cut ${JSON.stringify(subjectId)} using ${JSON.stringify(cutterId)}.`;
	const splitHint = canSplit && 'Use a two-point line that spans every crossing.';
	const traceHint = mode === 'draw_trace_line' && canFinish && 'Review the route, then choose Done or press Enter.';
	const message = attached ? pendingHint || traceHint || cutHint || splitHint || modeHints[mode] : 'Attach the editor to draw or edit.';
	if (hint.textContent !== message) hint.textContent = message;
	if (mode !== 'resize_shape') resizeRadius.hidden = true;
	geojson.textContent = JSON.stringify(collection, null, 2);
}

for (const type of ['draw.modechange', 'draw.selectionchange', 'draw.singlefeaturemodechange', 'draw.create', 'draw.update', 'draw.delete', 'draw.historychange', 'draw.actionchange']) {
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

combinePolygons.addEventListener('click', () => {
	const id = draw.combineSelectedPolygons();
	error.textContent = id === null ? 'Select separate polygons with valid rings and holes.' : '';
	map.getCanvas().focus({ preventScroll: true });
});

mergePolygons.addEventListener('click', () => {
	const id = draw.mergeSelectedPolygons();
	error.textContent = id === null ? 'Select polygons with valid rings and holes in the same longitude world.' : '';
	map.getCanvas().focus({ preventScroll: true });
});

cutPolygon.addEventListener('click', () => {
	const changed = draw.cutSelectedPolygons();
	error.textContent = changed ? '' : 'No geometry changed. Check that the selected polygons overlap.';
	map.getCanvas().focus({ preventScroll: true });
});

splitPolygon.addEventListener('click', () => {
	const id = draw.splitSelectedPolygon();
	error.textContent = id === null ? 'Draw a line that spans every crossing of the polygon.' : '';
	map.getCanvas().focus({ preventScroll: true });
});

transformControls.addEventListener('input', () => {
	const angle = rotationDegrees.valueAsNumber;
	const scale = scaleFactor.valueAsNumber;
	applyTransform.disabled = !Number.isFinite(angle) || !Number.isFinite(scale) || scale <= 0 ||
		(angle % 360 === 0 && scale === 1);
});

applyTransform.addEventListener('click', () => {
	const changed = draw.transformSelectedFeatures({
		pivot: map.getCenter().toArray(), rotationDegrees: rotationDegrees.valueAsNumber, scale: scaleFactor.valueAsNumber,
	});
	error.textContent = changed ? '' : 'No geometry changed. Check the latitude limits and use the shape tools for circles or rectangles.';
	map.getCanvas().focus({ preventScroll: true });
});

for (const [button, action] of [[done, () => draw.finish()], [cancel, () => draw.cancel()], [otherRoute, () => draw.reverseTrace()]]) {
	button.addEventListener('click', () => {
		error.textContent = '';
		action();
		map.getCanvas().focus({ preventScroll: true });
	});
}

deleteSelected.addEventListener('click', () => draw.trash());
undo.addEventListener('click', () => draw.undo());
redo.addEventListener('click', () => draw.redo());

sharedVertexEditing.addEventListener('change', () => draw.setSharedVertexEditing(sharedVertexEditing.checked));
snap.addEventListener('change', () => draw.setSnapOptions({ enabled: snap.checked }));
snapIntersections.addEventListener('change', () => draw.setSnapOptions({ intersections: snapIntersections.checked }));

function applySnapGrid() {
	draw.setSnapOptions({ grid: snapGrid.checked ? { spacingMeters: gridSpacingMeters } : null });
}

snapGrid.addEventListener('change', applySnapGrid);
gridSpacing.addEventListener('change', () => {
	const value = gridSpacing.valueAsNumber;
	if (Number.isFinite(value) && value > 0) gridSpacingMeters = value;
	gridSpacing.value = String(gridSpacingMeters);
	if (snapGrid.checked) applySnapGrid();
});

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
