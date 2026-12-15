/**
 * Drawing elements must be created in it; `createElement` makes
 * inert HTML ones.
 */
export const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * An area of the drawing, in drawing units.
 */
export interface ViewBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The area every whiteboard shows as it opens.  Panning moves it, but no view
 * is stored, so every board opens on the same area, and its paths where
 * they were drawn.
 */
export const DEFAULT_VIEW_BOX: Readonly<ViewBox> = {
  x: 0,
  y: 0,
  width: 1600,
  height: 900,
};

/**
 * @param viewBox - the area
 * @returns the attribute value, e.g. `0 0 1600 900`
 */
export function formatViewBox(viewBox: ViewBox): string {
  const { x, y, width, height } = viewBox;
  return `${x} ${y} ${width} ${height}`;
}

/**
 * Strokes use `currentColor`, colored by class, so they follow the theme and
 * dark mode.  Classes are written out in full so Tailwind compiles them.
 */
export const COLORS = [
  { label: 'Default', swatch: 'bg-foreground', stroke: 'text-foreground' },
  { label: 'Red', swatch: 'bg-danger-500', stroke: 'text-danger-500' },
  { label: 'Yellow', swatch: 'bg-warning-500', stroke: 'text-warning-500' },
  { label: 'Green', swatch: 'bg-success-500', stroke: 'text-success-500' },
  { label: 'Blue', swatch: 'bg-primary-500', stroke: 'text-primary-500' },
] as const;

/**
 * A color class from `COLORS`.
 */
export type StrokeColor = (typeof COLORS)[number]['stroke'];

/**
 * Stroke widths in drawing units; `dot` sizes the picker's preview,
 * matching but not equal.
 */
export const SIZES = [
  { label: 'Fine', width: 2, dot: 'size-1.5' },
  { label: 'Medium', width: 4, dot: 'size-3' },
  { label: 'Bold', width: 8, dot: 'size-4.5' },
  { label: 'Extra bold', width: 16, dot: 'size-6' },
] as const;

/**
 * A width from `SIZES`.
 */
export type StrokeWidth = (typeof SIZES)[number]['width'];

/**
 * A drawn path, as the editor takes and reports it.
 */
export interface Path {
  id: string;
  strokeColor: StrokeColor;
  strokeWidth: StrokeWidth;
  d: string;
  /**
   * The groups it's in, outermost first (see `itemOf`).  The editor leaves it
   * out for a path in none, so such a path is sent as it was before groups;
   * the API returns it empty.
   */
  groupIds?: readonly string[];
}

/**
 * An edit to a path:  the fields it changes.
 */
export type PathChanges = Partial<Omit<Path, 'id'>>;

/**
 * For values from outside the app, such as a clipboard.
 *
 * @param value - anything
 * @returns whether it's a color class from `COLORS`
 */
export function isStrokeColor(value: unknown): value is StrokeColor {
  return COLORS.some(({ stroke }) => stroke === value);
}

/**
 * For values from outside the app, such as a clipboard.
 *
 * @param value - anything
 * @returns whether it's a width from `SIZES`
 */
export function isStrokeWidth(value: unknown): value is StrokeWidth {
  return SIZES.some(({ width }) => width === value);
}
