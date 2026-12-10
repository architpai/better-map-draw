import type { IControl, Map } from 'maplibre-gl';
import type GPISDraw from './GPISDraw.js';

const tools = [
    { mode: 'draw_point', label: 'Point' },
    { mode: 'draw_line_string', label: 'Line' },
    { mode: 'draw_polygon', label: 'Polygon' },
    { mode: 'draw_rectangle', label: 'Rectangle' },
    { mode: 'draw_circle', label: 'Circle' },
] as const;

const syncEvents = ['draw.modechange', 'draw.selectionchange', 'draw.delete'] as const;

interface ControlMount {
    map: Map;
    dispose(): void;
}

/** An optional MapLibre toolbar for an existing GPISDraw editor. */
export class GPISDrawControl implements IControl {
    private mount: ControlMount | null = null;

    constructor(private readonly draw: GPISDraw) {}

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

        const modeButtons = tools.map(({ mode, label }) => ({
            mode,
            button: addButton(label, `Draw ${label.toLowerCase()}`, () => {
                this.draw.changeMode(this.draw.getMode() === mode ? 'simple_select' : mode);
            })
        }));
        const deleteButton = addButton('Delete', 'Delete selected features', () => this.draw.trash());
        const sync = () => {
            const attached = this.draw._getAttachment() === attachment;
            const mode = attached ? this.draw.getMode() : null;
            for (const { mode: toolMode, button } of modeButtons) {
                const active = toolMode === mode;
                button.setAttribute('aria-pressed', String(active));
                button.style.fontWeight = active ? 'bold' : '';
                button.disabled = !attached;
            }
            deleteButton.disabled = !attached || this.draw.getSelected().length === 0;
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
                deleteButton.onclick = null;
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
