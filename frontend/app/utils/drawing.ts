import type { Point } from 'whiteboard-frontend/utils/path-data';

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
 * The area a whiteboard shows as this browser first opens it.  Panning moves
 * it and zooming sizes it, and the browser keeps that for its next visit
 * (see `saveView`), but the API doesn't, so everyone starts on the same area.
 */
export const DEFAULT_VIEW_BOX: Readonly<ViewBox> = {
  x: 0,
  y: 0,
  width: 1600,
  height: 900,
};

/**
 * The farthest out a view zooms (see `zoomOf`):  a tenth, showing 16,000 by
 * 9,000 units, room for a hundred screenfuls of sketches at a glance,
 * while a bold stroke still shows as a hairline.  Further out,
 * strokes fade to nothing.
 */
export const MIN_ZOOM = 0.1;

/**
 * The farthest in a view zooms (see `zoomOf`):  tenfold, where a unit spans
 * about 10px on a laptop.  Paths are stored to hundredths of a unit
 * (see `PRECISION`), still a tenth of a pixel there, so strokes drawn zoomed
 * in stay smooth; much further in, they'd step.  The same range as most
 * whiteboards (Excalidraw and tldraw go from 10%).
 */
export const MAX_ZOOM = 10;

/**
 * As the screen sees it, whatever the window's size.
 *
 * @param view - an area shown, with `DEFAULT_VIEW_BOX`'s proportions
 * @returns how far it's zoomed:  1 for `DEFAULT_VIEW_BOX`'s size, 2 for half
 *          its width and height
 */
export function zoomOf(view: ViewBox): number {
  return DEFAULT_VIEW_BOX.width / view.width;
}

/**
 * @param zoom - a zoom (see `zoomOf`)
 * @returns it, within `MIN_ZOOM` and `MAX_ZOOM`
 */
export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/**
 * Zooms a view so a drawing point stays under the pointer, even as
 * the pointer moves, as the midpoint of a pinch's fingers does:
 * pinching zooms and pans at once.  With the pointer still, the point it's
 * over stays put, as a wheel zooms.  Exact however the canvas letterboxes
 * the view, as zooming keeps the view's proportions, so its frame on
 * screen stays put.
 *
 * @param start - the view as the zoom started
 * @param zoom - the zoom to show (see `zoomOf`), clamped (see `clampZoom`)
 * @param anchor - the drawing point under the pointer as it started
 * @param to - where the pointer is now, in `start`'s drawing coordinates
 * @returns the zoomed view
 */
export function zoomView(
  start: ViewBox,
  zoom: number,
  anchor: Point,
  to: Point = anchor,
): ViewBox {
  const zoomed = clampZoom(zoom);
  const width = DEFAULT_VIEW_BOX.width / zoomed;
  const height = DEFAULT_VIEW_BOX.height / zoomed;
  // Each start unit from the view's corner is this many units now.
  const ratio = width / start.width;
  return {
    x: anchor.x - (to.x - start.x) * ratio,
    y: anchor.y - (to.y - start.y) * ratio,
    width,
    height,
  };
}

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
