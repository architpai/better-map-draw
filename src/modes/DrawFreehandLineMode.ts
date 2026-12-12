import type { Position } from 'geojson';
import type { ScreenPoint } from '../core/types.js';
import { commitLine } from './commitLine.js';
import { StrokeMode } from './StrokeMode.js';

export class DrawFreehandLineMode extends StrokeMode {
    protected onStroke(points: readonly ScreenPoint[]): void {
        const coordinates: Position[] = [];
        for (const { x, y } of points) {
            const { lng, lat } = this.map.unproject([x, y]);
            const previous = coordinates[coordinates.length - 1];
            const longitude = previous ? lng + 360 * Math.round((previous[0] - lng) / 360) : lng;
            if (!Number.isFinite(longitude) || !Number.isFinite(lat)) return;
            if (!previous || previous[0] !== longitude || previous[1] !== lat) coordinates.push([longitude, lat]);
        }
        if (coordinates.length >= 2) commitLine(this.draw, coordinates);
    }
}
