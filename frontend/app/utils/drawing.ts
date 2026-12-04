/**
 * Drawing elements must be created in it; `createElement` makes
 * inert HTML ones.
 */
export const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * The area every whiteboard shows, in drawing units.  Not stored, so paths
 * saved under one area mustn't be shown in another.
 */
export const VIEW_BOX = '0 0 1600 900';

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
  { label: 'Fine', width: 2, dot: 'size-1' },
  { label: 'Medium', width: 4, dot: 'size-2' },
  { label: 'Bold', width: 8, dot: 'size-3' },
  { label: 'Extra bold', width: 16, dot: 'size-4' },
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
}

/**
 * An edit to a path:  the fields it changes.
 */
export type PathChanges = Partial<Omit<Path, 'id'>>;
