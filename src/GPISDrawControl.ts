import type { IControl, Map } from 'maplibre-gl';
import type GPISDraw from './GPISDraw.js';
import type { DrawPlacement } from './public-types.js';

const tools = [
    { mode: 'draw_point', label: 'Point' },
    { mode: 'draw_line_string', label: 'Line' },
    { mode: 'draw_freehand_line', label: 'Freehand line' },
    { mode: 'draw_trace_line', label: 'Trace boundary' },
    { mode: 'draw_polygon', label: 'Polygon' },
    { mode: 'draw_rectangle', label: 'Rectangle' },
    { mode: 'draw_circle', label: 'Circle' },
    { mode: 'box_select', label: 'Box select' },
    { mode: 'lasso_select', label: 'Lasso select' },
    { mode: 'move_features', label: 'Move' },
] as const;

const syncEvents = [
    'draw.modechange', 'draw.selectionchange', 'draw.singlefeaturemodechange',
    'draw.delete', 'draw.actionchange', 'draw.historychange',
] as const;

const placementHints: Record<DrawPlacement, string> = {
    move_destination: 'Click or tap the destination.',
    vertex_destination: 'Click or tap to place the vertex.',
    resize_destination: 'Click or tap to place the handle.',
    box_second_corner: 'Click or tap the opposite corner.',
    trace_end: 'Pick the end on the same path.',
};

interface ControlMount {
    map: Map;
    dispose(): void;
}

/** An optional MapLibre toolbar for an existing GPISDraw editor. */
export class GPISDrawControl<CustomOptions extends object = object> implements IControl {
    private mount: ControlMount | null = null;

    constructor(private readonly draw: GPISDraw<CustomOptions>) {}

    onAdd(map: Map): HTMLElement {
        if (this.mount || this.draw._getAttachment()) {
            throw new Error('GPISDrawControl requires a detached GPISDraw instance');
        }

        const ownerDocument = map.getContainer().ownerDocument;
        const canvas = map.getCanvas();
        const container = ownerDocument.createElement('div');
        container.className = 'maplibregl-ctrl maplibregl-ctrl-group';
        container.setAttribute('role', 'group');
        container.setAttribute('aria-label', 'Drawing tools');

        const addButton = (label: string, name: string, action: () => void): HTMLButtonElement => {
            const button = ownerDocument.createElement('button');
            button.type = 'button';
            button.textContent = label;
            button.style.width = '100%';
            button.style.paddingInline = '8px';
            button.setAttribute('aria-label', name);
            button.onclick = () => {
                if (this.draw._getAttachment() !== attachment) return;
                action();
                canvas.focus();
            };
            container.append(button);
            return button;
        };

        const modeButtons = tools.map(({ mode, label }) => {
            const name = mode.startsWith('draw_') && mode !== 'draw_trace_line' ? `Draw ${label.toLowerCase()}` : label;
            const button = addButton(label, name, () => {
                this.draw.changeMode(this.draw.getMode() === mode ? 'simple_select' : mode);
            });
            return { mode, button };
        });
        const combineButton = addButton('Combine polygons', 'Combine polygons', () => this.draw.combineSelectedPolygons());
        const mergeButton = addButton('Merge polygons', 'Merge polygons', () => this.draw.mergeSelectedPolygons());
        mergeButton.title = 'Merge the area covered by the selected polygons.';
        const cutButton = addButton('Cut polygon', 'Cut polygon', () => this.draw.cutSelectedPolygons());
        cutButton.title = 'Cut the first selected polygon using the second.';
        const splitButton = addButton('Split polygon', 'Split polygon', () => this.draw.splitSelectedPolygon());
        splitButton.title = 'Split the selected polygon with a two-point line that crosses it.';
        const otherRouteButton = addButton('Other route', 'Other route', () => this.draw.reverseTrace());
        const doneButton = addButton('Done', 'Done', () => this.draw.finish());
        const cancelButton = addButton('Cancel', 'Cancel', () => this.draw.cancel());
        const deleteButton = addButton('Delete', 'Delete selected features', () => this.draw.trash());
        const hint = ownerDocument.createElement('div');
        hint.setAttribute('role', 'status');
        hint.style.maxWidth = '9rem';
        hint.style.padding = '6px 8px';
        container.append(hint);
        const sync = () => {
            const attached = this.draw._getAttachment() === attachment;
            const mode = attached ? this.draw.getMode() : null;
            const { canFinish, canCancel, placement, traceDirection } = this.draw.getActionState();
            const hasSelection = attached && this.draw.getSelected().length > 0;
            for (const { mode: toolMode, button } of modeButtons) {
                const active = toolMode === mode;
                button.setAttribute('aria-pressed', String(active));
                button.style.fontWeight = active ? 'bold' : '';
                button.disabled = !attached || (toolMode === 'move_features' && !hasSelection);
            }
            combineButton.disabled = !attached || !this.draw.canCombineSelectedPolygons();
            mergeButton.disabled = !attached || !this.draw.canMergeSelectedPolygons();
            cutButton.disabled = !attached || !this.draw.canCutSelectedPolygons();
            splitButton.disabled = !attached || !this.draw.canSplitSelectedPolygon();
            otherRouteButton.style.display = attached && traceDirection ? '' : 'none';
            doneButton.disabled = !attached || !canFinish;
            cancelButton.disabled = !attached || !canCancel;
            deleteButton.disabled = !hasSelection;
            const [subjectId, cutterId] = this.draw.getSelectedIds();
            const message = attached && placement ? placementHints[placement]
                : mode === 'move_features' ? 'Click or tap an anchor on the selection.'
                : mode === 'box_select' ? 'Drag a box or click or tap the first corner.'
                : mode === 'lasso_select' ? 'Drag a loop. Release to select.'
                : mode === 'draw_freehand_line' ? 'Drag to draw. Release to save.'
                : mode === 'draw_trace_line' ? (canFinish ? 'Review the route, then choose Done.' : 'Pick the start on a reference path.')
                : !cutButton.disabled ? `Cut ${JSON.stringify(subjectId)} using ${JSON.stringify(cutterId)}.`
                : '';
            hint.hidden = !message;
            if (hint.textContent !== message) hint.textContent = message;
        };

        const attachment = this.draw.addTo(map)._getAttachment();
        if (attachment?.map !== map) {
            throw new Error('GPISDrawControl could not attach the editor to its map');
        }
        for (const event of syncEvents) this.draw.on(event, sync);
        this.mount = {
            map,
            dispose: () => {
                for (const event of syncEvents) this.draw.off(event, sync);
                for (const { button } of modeButtons) button.onclick = null;
                for (const button of [combineButton, mergeButton, cutButton, splitButton, otherRouteButton, doneButton, cancelButton, deleteButton]) {
                    button.onclick = null;
                }
                container.remove();
                if (this.draw._getAttachment() === attachment) this.draw.remove();
            }
        };
        sync();
        return container;
    }

    onRemove(map: Map): void {
        const mount = this.mount;
        if (!mount || mount.map !== map) return;

        this.mount = null;
        mount.dispose();
    }
}
