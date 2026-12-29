import { assert } from '@ember/debug';
import type { Point } from 'whiteboard-frontend/utils/path-data';

/**
 * A pointer's position on screen.
 */
export interface ScreenPoint {
  clientX: number;
  clientY: number;
}

/**
 * Between drags, for showing what a press would do (see `boxCursor`).
 */
export interface Hover extends ScreenPoint {
  target: EventTarget | null;
}

/**
 * Read fresh, as scrolling, resizing and panning all change it.
 *
 * @param svg - the rendered drawing
 * @returns the matrix from its coordinates to the screen's
 */
export function screenMatrix(svg: SVGSVGElement): DOMMatrix {
  const matrix = svg.getScreenCTM();
  assert('The drawing must be rendered to map pointer positions', matrix);
  // Browsers may return a legacy `SVGMatrix`.
  return DOMMatrix.fromMatrix(matrix);
}

/**
 * @param at - a pointer's position
 * @param inverse - the inverse of the drawing's screen matrix
 * @returns the position, in drawing coordinates
 */
export function toDrawing(at: ScreenPoint, inverse: DOMMatrix): Point {
  const { x, y } = new DOMPoint(at.clientX, at.clientY).matrixTransform(
    inverse,
  );
  return { x, y };
}

/**
 * @param pointers - two fingers
 * @returns their midpoint, on screen
 */
export function midpoint(
  pointers: readonly [ScreenPoint, ScreenPoint],
): ScreenPoint {
  const [a, b] = pointers;
  return {
    clientX: (a.clientX + b.clientX) / 2,
    clientY: (a.clientY + b.clientY) / 2,
  };
}

/**
 * @param pointers - two fingers
 * @returns how far apart they are, in screen px
 */
export function spread(pointers: readonly [ScreenPoint, ScreenPoint]): number {
  const [a, b] = pointers;
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
}
