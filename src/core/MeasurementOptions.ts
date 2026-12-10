export type EdgeLengthUnit = 'cm' | 'm' | 'km';

export interface MeasurementSettings {
    showAngle: boolean;
    showEdgeLength: boolean;
    edgeLengthUnit: EdgeLengthUnit;
}

const DEFAULTS: MeasurementSettings = {
    showAngle: true,
    showEdgeLength: true,
    edgeLengthUnit: 'm'
};

const UNITS = new Set<EdgeLengthUnit>(['cm', 'm', 'km']);
const CONVERSIONS: Record<EdgeLengthUnit, number> = { cm: 100, m: 1, km: 0.001 };

export class MeasurementOptions {
    private settings: MeasurementSettings;

    constructor(options: Partial<MeasurementSettings> = {}) {
        this.settings = { ...DEFAULTS };
        this.update(options);
    }

    update(options: Partial<MeasurementSettings> = {}): MeasurementSettings {
        if (typeof options.showAngle === 'boolean') this.settings.showAngle = options.showAngle;
        if (typeof options.showEdgeLength === 'boolean') this.settings.showEdgeLength = options.showEdgeLength;
        if (options.edgeLengthUnit && UNITS.has(options.edgeLengthUnit)) this.settings.edgeLengthUnit = options.edgeLengthUnit;
        return this.getSettings();
    }

    getSettings(): MeasurementSettings {
        return { ...this.settings };
    }

    isAngleDisplayEnabled(): boolean {
        return this.settings.showAngle;
    }

    isEdgeLengthDisplayEnabled(): boolean {
        return this.settings.showEdgeLength;
    }

    getEdgeLengthUnit(): EdgeLengthUnit {
        return this.settings.edgeLengthUnit;
    }

    convertLength(meters: number, unit: EdgeLengthUnit = this.settings.edgeLengthUnit): number {
        return meters * CONVERSIONS[unit];
    }
}
