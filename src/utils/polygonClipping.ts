import polygonClipping from 'polygon-clipping';

export type ClippingPolygon = [number, number][][];
type ClippingOperation = (first: ClippingPolygon[], ...others: ClippingPolygon[][]) => ClippingPolygon[];

export const { difference, intersection, union }: Record<'difference' | 'intersection' | 'union', ClippingOperation> =
    polygonClipping;
