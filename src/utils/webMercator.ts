export const RADIANS_PER_DEGREE = Math.PI / 180;
export const MAX_MERCATOR_LATITUDE = unprojectMercatorLatitude(Math.PI);

/** Web Mercator northing in units of the projection radius. */
export function projectMercatorLatitude(latitude: number): number {
    const northing = Math.asinh(Math.tan(latitude * RADIANS_PER_DEGREE));
    // Clamp roundoff at the two already validated latitude limits.
    return Math.max(-Math.PI, Math.min(Math.PI, northing));
}

export function unprojectMercatorLatitude(northing: number): number {
    return Math.atan(Math.sinh(northing)) / RADIANS_PER_DEGREE;
}
